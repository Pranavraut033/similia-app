package com.similia.nativeutil

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import java.io.File

/** Plays a recording straight from its encrypted file, a fraction of a second at a time. */
object Player {
  private class Run { @Volatile var stopped = false }

  @Volatile private var run: Run? = null
  @Volatile var listener: ((Map<String, Any>) -> Unit)? = null

  fun stop() {
    run?.stopped = true
  }

  /** Starts at [fromMs]. Pausing is stopping; carrying on is playing from where it stopped. */
  fun play(context: Context, id: String, file: File, key: ByteArray, fromMs: Long) {
    stop()
    // Opened here, so a damaged file or a wrong key is told to the caller.
    val reader = SimaCodec.Reader(file, key)
    val mine = Run()
    run = mine
    Thread({ loop(context, id, reader, mine, fromMs.coerceIn(0, reader.durationMs)) }, "similia-player").start()
  }

  private fun loop(context: Context, id: String, reader: SimaCodec.Reader, mine: Run, fromMs: Long) {
    val audio = context.getSystemService(AudioManager::class.java)
    val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes)
      .setOnAudioFocusChangeListener { if (it < 0) mine.stopped = true }.build()
    // Headphones pulled out: a patient's voice must not come out of the speaker.
    val unplugged = object : BroadcastReceiver() {
      override fun onReceive(c: Context, i: Intent) { mine.stopped = true }
    }
    var track: AudioTrack? = null
    var at = fromMs * SimaCodec.BYTES_PER_MS
    var ended = false
    var failed = false
    fun position() = minOf(reader.durationMs, fromMs + ((track?.playbackHeadPosition?.toLong() ?: 0L) and 0xffffffffL) / 16)
    fun tell(state: String) = listener?.invoke(mapOf("id" to id, "state" to state, "ms" to position().toDouble()))
    try {
      context.registerReceiver(unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
      audio.requestAudioFocus(focus)
      val format = AudioFormat.Builder().setSampleRate(16000).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
      val min = AudioTrack.getMinBufferSize(16000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
      track = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format).setBufferSizeInBytes(maxOf(min, 12800)).build()
      track.play()
      val buf = ByteArray(6400)
      while (!mine.stopped) {
        val n = reader.read(at, buf)
        if (n == 0) break
        var written = 0
        while (written < n && !mine.stopped) {
          val w = track.write(buf, written, n - written)
          check(w >= 0)
          written += w
        }
        at += n
        tell("playing")
      }
      buf.fill(0)
      if (!mine.stopped) {
        track.stop() // lets what is buffered play out
        val until = System.currentTimeMillis() + 2000
        while (!mine.stopped && position() < reader.durationMs && System.currentTimeMillis() < until) Thread.sleep(40)
        ended = !mine.stopped
      }
    } catch (_: Exception) {
      failed = true
    } finally {
      val last = if (ended) "ended" else if (failed) "failed" else "paused"
      // A newer run has already told its own story.
      if (run === mine || run == null) tell(last)
      if (run === mine) run = null
      try { track?.pause(); track?.flush() } catch (_: Exception) {}
      track?.release()
      audio.abandonAudioFocusRequest(focus)
      try { context.unregisterReceiver(unplugged) } catch (_: Exception) {}
      reader.close()
    }
  }
}
