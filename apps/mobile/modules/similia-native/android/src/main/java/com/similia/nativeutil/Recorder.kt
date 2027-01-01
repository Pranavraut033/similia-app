package com.similia.nativeutil

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.IBinder
import android.os.PowerManager
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.sqrt

private const val SAMPLE_RATE = 16000
private const val STEP_BYTES = 3200 // a tenth of a second
private const val MIN_FREE_BYTES = 150L * 1024 * 1024

/**
 * The one recorder of the process. It outlives screens and the lock, and every ending (button, notification,
 * a call, a full disk) goes through the same few lines. Whatever it leaves behind, JS finishes and files.
 */
object Recorder {
  class Job(val id: String, val file: File, val key: ByteArray, val title: String, val stopLabel: String) {
    val started = CountDownLatch(1)
    val finished = CountDownLatch(1)
    @Volatile var hasSound = false
    @Volatile var stopReason: String? = null
    @Volatile var ms = 0L
    @Volatile var level = 0.0
  }

  @Volatile private var job: Job? = null
  @Volatile var listener: ((Map<String, Any>) -> Unit)? = null

  /** What the microphone is really doing: null unless sound is arriving. */
  fun status(): Map<String, Any>? = job?.takeIf { it.hasSound }?.let { describe(it, "recording") }

  /** The recording being written, even before its first sound: recovery must leave that file alone. */
  fun activeId(): String? = job?.id

  internal fun current(): Job? = job

  private fun describe(j: Job, state: String): Map<String, Any> =
    mapOf("id" to j.id, "state" to state, "ms" to j.ms.toDouble(), "level" to j.level, "reason" to (j.stopReason ?: ""))

  /** Returns once sound is arriving, or throws with a code JS turns into a sentence. */
  fun start(context: Context, next: Job) {
    synchronized(this) {
      check(job == null) { "already_recording" }
      next.file.parentFile?.mkdirs()
      check(next.file.parentFile!!.usableSpace > MIN_FREE_BYTES) { "storage" }
      job = next
    }
    try {
      context.startForegroundService(Intent(context, RecordingService::class.java))
    } catch (e: Exception) {
      end(next)
      throw IllegalStateException("mic_unavailable", e)
    }
    next.started.await(8, TimeUnit.SECONDS)
    if (!next.hasSound) {
      val reason = next.stopReason ?: "mic_unavailable"
      next.stopReason = reason
      next.finished.await(3, TimeUnit.SECONDS)
      end(next)
      context.stopService(Intent(context, RecordingService::class.java))
      throw IllegalStateException(reason)
    }
  }

  /** Waits until the file is closed. Stopping twice, or after it stopped by itself, is fine. */
  fun stop(reason: String) {
    val j = job ?: return
    if (j.stopReason == null) j.stopReason = reason
    j.finished.await(5, TimeUnit.SECONDS)
  }

  private fun end(j: Job) {
    synchronized(this) { if (job === j) job = null }
    j.started.countDown()
    j.finished.countDown()
  }

  @SuppressLint("MissingPermission")
  internal fun run(service: RecordingService, j: Job) {
    val audio = service.getSystemService(AudioManager::class.java)
    val wake = service.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "similia:recording")
    var mic: AudioRecord? = null
    var writer: SimaCodec.Writer? = null
    try {
      wake.acquire(12L * 60 * 60 * 1000)
      val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      mic = AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min * 2, SAMPLE_RATE * 4))
      check(mic.state == AudioRecord.STATE_INITIALIZED)
      mic.startRecording()
      check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
      val buf = ByteArray(STEP_BYTES)
      var steps = 0
      var silencedSeconds = 0
      while (j.stopReason == null) {
        val n = mic.read(buf, 0, buf.size)
        if (n <= 0) {
          // A dead microphone returns an error at once, every time: stop instead of spinning.
          j.stopReason = if (j.hasSound) "interrupted" else "mic_unavailable"
          break
        }
        val out = writer ?: SimaCodec.Writer(j.file, j.key).also { writer = it }
        out.write(buf, n)
        j.ms = out.pcmBytes / SimaCodec.BYTES_PER_MS
        j.level = loudness(buf, n)
        if (!j.hasSound) {
          j.hasSound = true
          j.started.countDown()
        }
        listener?.invoke(describe(j, "recording"))
        if (++steps % 10 == 0) {
          // During a call Android does not stop the recorder, it feeds it silence.
          val silenced = mic.activeRecordingConfiguration?.isClientSilenced == true ||
            audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION
          silencedSeconds = if (silenced) silencedSeconds + 1 else 0
          if (silencedSeconds >= 2) j.stopReason = "interrupted"
          if (j.file.usableSpace < MIN_FREE_BYTES / 3) j.stopReason = "storage"
        }
      }
      buf.fill(0)
    } catch (e: IOException) {
      j.stopReason = "storage"
    } catch (e: Exception) {
      if (j.stopReason == null) j.stopReason = if (j.hasSound) "interrupted" else "mic_unavailable"
    } finally {
      try { mic?.stop() } catch (_: Exception) {}
      mic?.release()
      // If the disk is too full even for the end mark, recover() adds it when the file is filed.
      try { writer?.finish() } catch (_: Exception) {}
      if (wake.isHeld) wake.release()
      service.leave()
      end(j)
      if (j.hasSound) listener?.invoke(describe(j, "stopped"))
    }
  }

  private fun loudness(buf: ByteArray, n: Int): Double {
    var sum = 0.0
    var i = 0
    while (i + 1 < n) {
      val s = ((buf[i + 1].toInt() shl 8) or (buf[i].toInt() and 255)) / 32768.0
      sum += s * s
      i += 2
    }
    // Speech at arm's length is quiet; the root spreads it over the meter.
    return minOf(1.0, sqrt(sqrt(sum / maxOf(1, n / 2))) * 1.4)
  }
}

/** Keeps the microphone alive with the screen off or another app open. */
class RecordingService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      Thread { Recorder.stop("notification") }.start()
      return START_NOT_STICKY
    }
    val job = Recorder.current()
    try {
      startForeground(NOTIFICATION_ID, notification(job?.title ?: "Similia", job?.stopLabel ?: "Stop"), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
    } catch (e: Exception) {
      job?.let { it.stopReason = "mic_unavailable"; it.started.countDown(); it.finished.countDown() }
      stopSelf()
      return START_NOT_STICKY
    }
    if (job == null || job.stopReason != null) {
      leave()
    } else {
      Thread({ Recorder.run(this, job) }, "similia-recorder").apply { priority = Thread.MAX_PRIORITY }.start()
    }
    return START_NOT_STICKY
  }

  internal fun leave() {
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  private fun notification(title: String, stopLabel: String): Notification {
    getSystemService(NotificationManager::class.java)
      .createNotificationChannel(NotificationChannel(CHANNEL, title, NotificationManager.IMPORTANCE_LOW))
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let { PendingIntent.getActivity(this, 0, it, flags) }
    val stop = PendingIntent.getService(this, 1, Intent(this, RecordingService::class.java).setAction(ACTION_STOP), flags)
    // Never the patient's name: this shows on a locked phone.
    return Notification.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.similia_mic)
      .setContentTitle(title)
      .setUsesChronometer(true)
      .setOngoing(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setForegroundServiceBehavior31()
      .setContentIntent(open)
      .addAction(Notification.Action.Builder(null, stopLabel, stop).build())
      .build()
  }

  private fun Notification.Builder.setForegroundServiceBehavior31(): Notification.Builder =
    if (android.os.Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) else this

  companion object {
    private const val ACTION_STOP = "com.similia.nativeutil.STOP"
    private const val CHANNEL = "recording"
    private const val NOTIFICATION_ID = 4711
  }
}
