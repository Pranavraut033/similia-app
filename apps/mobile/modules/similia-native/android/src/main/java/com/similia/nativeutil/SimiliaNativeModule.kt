package com.similia.nativeutil

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.launch
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

private const val SAVE_AS = 4712

class SimiliaNativeModule : Module() {
  private val context: Context get() = appContext.reactContext ?: throw IllegalStateException("App context unavailable")
  private var saving: Pair<File, Promise>? = null

  override fun definition() = ModuleDefinition {
    Name("SimiliaNative")
    Events("onRecorder", "onPlayer")
    Constant("deviceName") { "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}" }

    OnCreate {
      Recorder.listener = { sendEvent("onRecorder", it) }
      Player.listener = { sendEvent("onPlayer", it) }
    }
    OnDestroy {
      Recorder.listener = null
      Player.listener = null
      Player.stop()
    }

    // Slow work runs beside the module's own queue, so a backup or an upload never holds up "Stop".
    val slow = appContext.backgroundCoroutineScope

    // ---- recording ----

    AsyncFunction("startRecording") { id: String, path: String, keyHex: String, title: String, stopLabel: String ->
      Player.stop()
      Recorder.start(context, Recorder.Job(id, fileOf(path), hexToBytes(keyHex), title, stopLabel))
    }.runOnQueue(slow)

    AsyncFunction("stopRecording") { Recorder.stop("user") }.runOnQueue(slow)

    Function("recorderStatus") { Recorder.status() }
    Function("activeRecordingId") { Recorder.activeId() }

    /** Null when nothing was recorded. */
    AsyncFunction("finishRecording") { path: String, keyHex: String ->
      val file = fileOf(path)
      val bytes = SimaCodec.recover(file, hexToBytes(keyHex))
      if (bytes == 0L) null
      else mapOf("sha256" to SimaCodec.sha256(file), "sizeBytes" to file.length().toDouble(), "durationMs" to (bytes / SimaCodec.BYTES_PER_MS).toDouble())
    }.runOnQueue(slow)

    AsyncFunction("play") { id: String, path: String, keyHex: String, fromMs: Double ->
      check(Recorder.activeId() == null) { "already_recording" }
      Player.play(context, id, fileOf(path), hexToBytes(keyHex), fromMs.toLong())
    }.runOnQueue(slow)

    Function("stopPlaying") { Player.stop() }

    /** A piece of the sound as raw samples, for the speech model. Empty at the end. */
    AsyncFunction("readPcm") { path: String, keyHex: String, fromMs: Double, lengthMs: Double ->
      SimaCodec.Reader(fileOf(path), hexToBytes(keyHex)).use { r ->
        val at = fromMs.toLong() * SimaCodec.BYTES_PER_MS
        val out = ByteArray(minOf(lengthMs.toLong() * SimaCodec.BYTES_PER_MS, maxOf(0L, r.pcmBytes - at)).toInt())
        r.read(at, out)
        out
      }
    }.runOnQueue(slow)

    // ---- files ----

    AsyncFunction("sha256File") { path: String -> SimaCodec.sha256(fileOf(path)) }.runOnQueue(slow)

    /** Copies a picked file and returns its hash, so a model is checked before it is used. */
    AsyncFunction("copyAndHash") { sourceUri: String, destPath: String ->
      val digest = MessageDigest.getInstance("SHA-256")
      val dest = fileOf(destPath)
      dest.parentFile?.mkdirs()
      open(sourceUri).use { input ->
        dest.outputStream().use { out ->
          val buf = ByteArray(1 shl 16)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            digest.update(buf, 0, n)
            out.write(buf, 0, n)
          }
        }
      }
      bytesToHex(digest.digest())
    }.runOnQueue(slow)

    /** Asks where to save (Google Drive is one of the places) and copies the file there. False if cancelled. */
    AsyncFunction("saveFileAs") { path: String, name: String, promise: Promise ->
      val activity = appContext.currentActivity ?: throw IllegalStateException("No screen to ask from")
      check(saving == null) { "Another file is being saved" }
      saving = fileOf(path) to promise
      try {
        activity.startActivityForResult(
          Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, name),
          SAVE_AS,
        )
      } catch (e: Exception) {
        saving = null
        throw e
      }
    }

    OnActivityResult { _, result ->
      if (result.requestCode == SAVE_AS) {
        val (file, promise) = saving ?: return@OnActivityResult
        saving = null
        val target = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || target == null) {
          promise.resolve(false)
        } else {
          slow.launch {
            try {
              val out = context.contentResolver.openOutputStream(target, "w") ?: throw IllegalStateException("Cannot write there")
              out.use { o -> file.inputStream().use { it.copyTo(o) } }
              promise.resolve(true)
            } catch (e: Exception) {
              promise.reject("ERR_SAVE", e.message ?: "Could not save the file", e)
            }
          }
        }
      }
    }

    AsyncFunction("createBackup") { outPath: String, passphrase: String, keysJson: String, dbPath: String, audioDir: String ->
      val out = fileOf(outPath)
      out.parentFile?.mkdirs()
      // Write beside the target and rename, so a failed run never leaves a half backup.
      val partial = File(out.path + ".part")
      try {
        BackupCodec.write(partial.outputStream().buffered(), passphrase, keysJson, fileOf(dbPath), fileOf(audioDir))
        check(partial.renameTo(out)) { "Could not save the backup file" }
      } finally {
        partial.delete()
      }
      out.length().toDouble()
    }.runOnQueue(slow)

    AsyncFunction("readBackup") { sourceUri: String, passphrase: String, stagingDir: String ->
      open(sourceUri).buffered().use { BackupCodec.read(it, passphrase, fileOf(stagingDir)) }
    }.runOnQueue(slow)

    // PIN hashes, in the format packages/core/src/pin.ts defines.
    AsyncFunction("pbkdf2Sha256") { secret: String, saltHex: String, iterations: Int ->
      val spec = PBEKeySpec(secret.toCharArray(), hexToBytes(saltHex), iterations, 256)
      bytesToHex(SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded)
    }.runOnQueue(slow)

    // ---- the paired computer ----

    AsyncFunction("pinnedRequest") { url: String, method: String, certSha256: String, headers: Map<String, String>, body: String? ->
      Hub.request(url, method, certSha256, headers, body)
    }.runOnQueue(slow)

    AsyncFunction("putPiece") { url: String, certSha256: String, headers: Map<String, String>, path: String, offset: Double, length: Int ->
      Hub.putPiece(url, certSha256, headers, fileOf(path), offset.toLong(), length)
    }.runOnQueue(slow)

    AsyncFunction("getPiece") { url: String, certSha256: String, headers: Map<String, String>, path: String, offset: Double ->
      Hub.getPiece(url, certSha256, headers, fileOf(path), offset.toLong())
    }.runOnQueue(slow)

    AsyncFunction("findHub") { instance: String, timeoutMs: Double -> Hub.find(context, instance, timeoutMs.toLong()) }.runOnQueue(slow)
  }

  private fun open(uri: String): InputStream =
    if (uri.startsWith("content:")) context.contentResolver.openInputStream(Uri.parse(uri)) ?: throw IllegalArgumentException("Cannot open that file")
    else fileOf(uri).inputStream()

  // JS hands over file:// URIs; java.io.File needs plain paths.
  private fun fileOf(path: String): File =
    File(if (path.startsWith("file:")) Uri.parse(path).path ?: path else path)

  private fun hexToBytes(hex: String): ByteArray {
    val clean = hex.trim()
    require(clean.length % 2 == 0) { "Invalid hex length" }
    return ByteArray(clean.length / 2) { i -> clean.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
  }

  private fun bytesToHex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }
}
