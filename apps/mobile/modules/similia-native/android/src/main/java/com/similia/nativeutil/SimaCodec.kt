package com.similia.nativeutil

import java.io.Closeable
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Recordings, SIMA version 2 (docs/sync-contract.md). No Android imports, so it can be tested on a plain JVM.
 *
 * header: "SIMA" | 0x02 | nonce prefix 8
 * body:   chunks of [length u32 | AES-256-GCM ciphertext + tag] over raw 16-bit little-endian mono PCM at 16 kHz.
 *         nonce = prefix | counter, AAD = header | last-chunk flag. Every chunk but the last has the same size.
 */
object SimaCodec {
  const val BYTES_PER_MS = 32 // 16 kHz, one channel, 16 bits
  const val CHUNK = 1 shl 16
  private const val HEADER_BYTES = 13
  private const val TAG_BYTES = 16
  private const val V1_HEADER_BYTES = 17
  private const val WAV_HEADER_BYTES = 44
  private val MAGIC_V2 = byteArrayOf(0x53, 0x49, 0x4d, 0x41, 2)
  private val MAGIC_V1 = byteArrayOf(0x53, 0x49, 0x4d, 0x41, 1)
  private const val DAMAGED = "The recording is damaged"

  private fun cipher(mode: Int, key: ByteArray, header: ByteArray, counter: Int, last: Boolean): Cipher {
    require(key.size == 32) { "AES-256 key must be 32 bytes" }
    val nonce = ByteBuffer.allocate(12).put(header, 5, 8).putInt(counter).array()
    return Cipher.getInstance("AES/GCM/NoPadding").apply {
      init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
      updateAAD(header)
      updateAAD(byteArrayOf(if (last) 1 else 0))
    }
  }

  /** Encrypts as it goes: readable sound exists only in memory, at most two seconds of it. */
  class Writer(file: File, private val key: ByteArray) : Closeable {
    private val header = MAGIC_V2 + ByteArray(8).also { SecureRandom().nextBytes(it) }
    private val out: RandomAccessFile
    private val buf = ByteArray(CHUNK)
    private var used = 0
    private var counter = 0
    private var done = false
    var pcmBytes = 0L
      private set

    init {
      file.parentFile?.mkdirs()
      require(file.createNewFile()) { "That recording already exists" }
      out = RandomAccessFile(file, "rw")
      out.write(header)
      out.fd.sync()
    }

    fun write(pcm: ByteArray, length: Int) {
      var from = 0
      while (from < length) {
        // Only when more is coming, so the last chunk is always known at finish().
        if (used == CHUNK) emit(false)
        val n = minOf(length - from, CHUNK - used)
        System.arraycopy(pcm, from, buf, used, n)
        used += n
        from += n
        pcmBytes += n
      }
    }

    private fun emit(last: Boolean) {
      val sealed = cipher(Cipher.ENCRYPT_MODE, key, header, counter++, last).doFinal(buf, 0, used)
      // One write call, so a crash cannot leave a length without its chunk behind it.
      out.write(ByteBuffer.allocate(4 + sealed.size).putInt(sealed.size).put(sealed).array())
      // A power cut then loses about ten seconds at most.
      if (last || counter % 5 == 0) out.fd.sync()
      used = 0
    }

    fun finish() {
      if (done) return
      done = true
      try {
        emit(true)
      } finally {
        close()
      }
    }

    /** Leaves the file unfinished, for recover(). */
    override fun close() {
      buf.fill(0)
      out.close()
    }
  }

  /** Reads any part of a recording, holding one chunk at a time. */
  class Reader(file: File, private val key: ByteArray) : Closeable {
    private val input = RandomAccessFile(file, "r")
    private val header = ByteArray(HEADER_BYTES)
    private var v1: ByteArray? = null
    private var chunkSize = 0
    private var chunks = 0
    private var loaded = -1
    private var plain = ByteArray(0)
    val pcmBytes: Long
    val durationMs: Long get() = pcmBytes / BYTES_PER_MS

    init {
      try {
        require(input.length() >= HEADER_BYTES) { DAMAGED }
        input.readFully(header)
        if (startsWith(header, MAGIC_V1)) {
          // First builds: one sealed WAV. They were short, so opening one whole is fine.
          val all = ByteArray(input.length().toInt())
          input.seek(0)
          input.readFully(all)
          require(all.size >= V1_HEADER_BYTES + TAG_BYTES + WAV_HEADER_BYTES) { DAMAGED }
          val c = Cipher.getInstance("AES/GCM/NoPadding")
          c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, all, 5, 12))
          val wav = c.doFinal(all, V1_HEADER_BYTES, all.size - V1_HEADER_BYTES)
          v1 = wav.copyOfRange(WAV_HEADER_BYTES, wav.size)
          wav.fill(0)
          pcmBytes = v1!!.size.toLong()
        } else {
          require(startsWith(header, MAGIC_V2)) { "This is not a Similia recording" }
          val body = input.length() - HEADER_BYTES
          require(body >= 4 + TAG_BYTES) { DAMAGED }
          val first = input.readInt()
          require(first in TAG_BYTES..CHUNK + TAG_BYTES) { DAMAGED }
          chunkSize = first - TAG_BYTES
          val stride = first + 4L
          chunks = ((body + stride - 1) / stride).toInt()
          pcmBytes = body - chunks.toLong() * (4 + TAG_BYTES)
          // Opening the last chunk proves the file was not cut short.
          load(chunks - 1)
        }
      } catch (e: Exception) {
        close()
        throw if (e is GeneralSecurityException) IllegalArgumentException(DAMAGED, e) else e
      }
    }

    private fun load(index: Int) {
      if (index == loaded) return
      input.seek(HEADER_BYTES + index.toLong() * (chunkSize + TAG_BYTES + 4L))
      val sealed = ByteArray(input.readInt().also { require(it in TAG_BYTES..chunkSize + TAG_BYTES) { DAMAGED } })
      input.readFully(sealed)
      plain.fill(0)
      plain = try {
        cipher(Cipher.DECRYPT_MODE, key, header, index, index == chunks - 1).doFinal(sealed)
      } catch (e: GeneralSecurityException) {
        throw IllegalArgumentException(DAMAGED, e)
      }
      loaded = index
    }

    /** Fills [out] from byte [at] of the sound; returns how much there was, 0 at the end. */
    fun read(at: Long, out: ByteArray): Int {
      var done = 0
      while (done < out.size && at + done < pcmBytes) {
        val pos = at + done
        val from: ByteArray
        val offset: Int
        val whole = v1
        if (whole != null) {
          from = whole
          offset = pos.toInt()
        } else {
          load((pos / chunkSize).toInt())
          from = plain
          offset = (pos % chunkSize).toInt()
        }
        val n = minOf(out.size - done, from.size - offset)
        require(n > 0) { DAMAGED }
        System.arraycopy(from, offset, out, done, n)
        done += n
      }
      return done
    }

    override fun close() {
      plain.fill(0)
      v1?.fill(0)
      input.close()
    }
  }

  /**
   * Finishes a recording that was cut off, and returns how many bytes of sound it holds. Safe to run on one
   * that is already finished. 0 means nothing was recorded.
   */
  fun recover(file: File, key: ByteArray): Long {
    if (!file.isFile || file.length() < HEADER_BYTES) return 0
    RandomAccessFile(file, "rw").use { f ->
      val header = ByteArray(HEADER_BYTES)
      f.readFully(header)
      require(startsWith(header, MAGIC_V2)) { "This is not a Similia recording" }
      val starts = ArrayList<Long>()
      var at = HEADER_BYTES.toLong()
      while (at + 4 <= f.length()) {
        f.seek(at)
        val n = f.readInt()
        if (n !in TAG_BYTES..CHUNK + TAG_BYTES || at + 4 + n > f.length()) break
        starts.add(at)
        at += 4 + n
      }
      fun open(index: Int, last: Boolean): Int? {
        f.seek(starts[index])
        val sealed = ByteArray(f.readInt())
        f.readFully(sealed)
        return try {
          cipher(Cipher.DECRYPT_MODE, key, header, index, last).doFinal(sealed).size
        } catch (_: GeneralSecurityException) {
          null
        }
      }
      if (starts.isNotEmpty() && at == f.length() && open(starts.size - 1, true) != null) {
        return f.length() - HEADER_BYTES - starts.size * (4L + TAG_BYTES)
      }
      // A power cut can leave the right length with the wrong bytes, so the last chunks are checked too.
      var good = starts.size
      while (good > 0 && open(good - 1, false) == null) good--
      // Every chunk unreadable is a wrong key, not a crash: leave the file as it is.
      require(good > 0 || starts.isEmpty()) { DAMAGED }
      val end = if (good == starts.size) at else starts[good]
      f.setLength(end)
      f.seek(end)
      f.writeInt(TAG_BYTES)
      f.write(cipher(Cipher.ENCRYPT_MODE, key, header, good, true).doFinal())
      f.fd.sync()
      return end - HEADER_BYTES - good * (4L + TAG_BYTES)
    }
  }

  fun sha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buf = ByteArray(1 shl 16)
    file.inputStream().use { input ->
      while (true) {
        val n = input.read(buf)
        if (n < 0) break
        digest.update(buf, 0, n)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  private fun startsWith(data: ByteArray, magic: ByteArray) = magic.indices.all { data[it] == magic[it] }
}
