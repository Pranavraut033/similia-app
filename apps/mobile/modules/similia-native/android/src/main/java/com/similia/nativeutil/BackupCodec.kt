package com.similia.nativeutil

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * Passphrase-encrypted backup, SIMB version 2. No Android imports, so it can be tested on a plain JVM.
 *
 * header: "SIMB" | 0x02 | iterations u32 | salt 16 | nonce prefix 8
 * body:   chunks of [length u32 | AES-256-GCM ciphertext + tag], nonce = prefix | counter,
 *         AAD = header | last-chunk flag (so a cut or extended file fails)
 * plaintext: a zip of keys.json, similia.db and audio/…
 *
 * Chunked because one GCM message over hours of audio would have to sit in memory.
 */
object BackupCodec {
  private const val VERSION = 2
  private const val ITERATIONS = 600_000
  private const val CHUNK = 1 shl 20
  private const val HEADER_BYTES = 4 + 1 + 4 + 16 + 8
  private val MAGIC = "SIMB".toByteArray(Charsets.US_ASCII)
  private const val WRONG = "Wrong passphrase, or the backup file is damaged"

  fun write(out: OutputStream, passphrase: String, keysJson: String, db: File, audioDir: File) {
    val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
    val prefix = ByteArray(8).also { SecureRandom().nextBytes(it) }
    val header = java.nio.ByteBuffer.allocate(HEADER_BYTES)
      .put(MAGIC).put(VERSION.toByte()).putInt(ITERATIONS).put(salt).put(prefix).array()
    out.write(header)
    val sealed = Sealer(DataOutputStream(out), deriveKey(passphrase, salt, ITERATIONS), header, prefix)
    ZipOutputStream(sealed).use { zip ->
      zip.putNextEntry(ZipEntry("keys.json"))
      zip.write(keysJson.toByteArray(Charsets.UTF_8))
      zip.closeEntry()
      add(zip, "similia.db", db)
      if (audioDir.isDirectory) {
        audioDir.walkTopDown().filter { it.isFile }.sortedBy { it.path }.forEach {
          add(zip, "audio/" + it.relativeTo(audioDir).invariantSeparatorsPath, it)
        }
      }
    }
  }

  /** Unpacks into an empty [staging] directory. On any failure the directory is removed. */
  fun read(input: InputStream, passphrase: String, staging: File) {
    staging.deleteRecursively()
    try {
      val data = DataInputStream(input)
      val header = ByteArray(HEADER_BYTES)
      data.readFully(header)
      require(header.copyOfRange(0, 4).contentEquals(MAGIC)) { "This is not a Similia backup" }
      require(header[4].toInt() == VERSION) { "This backup was made by a different version of Similia" }
      val iterations = java.nio.ByteBuffer.wrap(header, 5, 4).int
      require(iterations in 100_000..5_000_000) { WRONG }
      val key = deriveKey(passphrase, header.copyOfRange(9, 25), iterations)
      val opened = Opener(data, key, header, header.copyOfRange(25, 33))

      staging.mkdirs()
      val root = staging.canonicalPath + File.separator
      val zip = ZipInputStream(opened)
      var entry = zip.nextEntry
      while (entry != null) {
        val target = File(staging, entry.name)
        require(target.canonicalPath.startsWith(root)) { WRONG }
        target.parentFile?.mkdirs()
        target.outputStream().use { zip.copyTo(it) }
        entry = zip.nextEntry
      }
      // The zip reader stops early; read to the end so the last chunk is authenticated too.
      val rest = ByteArray(8192)
      while (opened.read(rest) >= 0) Unit
      require(File(staging, "keys.json").isFile && File(staging, "similia.db").isFile) { WRONG }
    } catch (e: Exception) {
      staging.deleteRecursively()
      // A full disk must not read as a bad backup, so other I/O errors pass through as they are.
      if (e is GeneralSecurityException || e is java.io.EOFException || e is java.util.zip.ZipException) {
        throw IllegalArgumentException(WRONG, e)
      }
      throw e
    }
  }

  private fun add(zip: ZipOutputStream, name: String, file: File) {
    zip.putNextEntry(ZipEntry(name))
    file.inputStream().use { it.copyTo(zip) }
    zip.closeEntry()
  }

  private fun deriveKey(passphrase: String, salt: ByteArray, iterations: Int): SecretKeySpec {
    val spec = PBEKeySpec(passphrase.toCharArray(), salt, iterations, 256)
    return SecretKeySpec(SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded, "AES")
  }

  private fun cipher(mode: Int, key: SecretKeySpec, header: ByteArray, prefix: ByteArray, counter: Int, last: Boolean): Cipher {
    val nonce = java.nio.ByteBuffer.allocate(12).put(prefix).putInt(counter).array()
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(mode, key, GCMParameterSpec(128, nonce))
    c.updateAAD(header)
    c.updateAAD(byteArrayOf(if (last) 1 else 0))
    return c
  }

  private class Sealer(
    private val out: DataOutputStream,
    private val key: SecretKeySpec,
    private val header: ByteArray,
    private val prefix: ByteArray,
  ) : OutputStream() {
    private val buf = ByteArray(CHUNK)
    private var used = 0
    private var counter = 0

    override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)

    override fun write(b: ByteArray, off: Int, len: Int) {
      var from = off
      var left = len
      while (left > 0) {
        // Flush only when more is coming, so the final chunk is always known at close().
        if (used == CHUNK) emit(false)
        val n = minOf(left, CHUNK - used)
        System.arraycopy(b, from, buf, used, n)
        used += n
        from += n
        left -= n
      }
    }

    private fun emit(last: Boolean) {
      val sealed = cipher(Cipher.ENCRYPT_MODE, key, header, prefix, counter++, last).doFinal(buf, 0, used)
      out.writeInt(sealed.size)
      out.write(sealed)
      used = 0
    }

    override fun close() {
      emit(true)
      out.close()
    }
  }

  private class Opener(
    private val input: DataInputStream,
    private val key: SecretKeySpec,
    private val header: ByteArray,
    private val prefix: ByteArray,
  ) : InputStream() {
    private var buf = ByteArray(0)
    private var pos = 0
    private var counter = 0
    private var done = false
    private var nextLength = readLength() ?: throw IllegalArgumentException(WRONG)

    private fun readLength(): Int? {
      val first = input.read()
      if (first < 0) return null
      val rest = ByteArray(3)
      input.readFully(rest)
      val n = (first shl 24) or ((rest[0].toInt() and 255) shl 16) or ((rest[1].toInt() and 255) shl 8) or (rest[2].toInt() and 255)
      require(n in 16..CHUNK + 16) { WRONG }
      return n
    }

    private fun fill(): Boolean {
      while (pos == buf.size) {
        if (done) return false
        val sealed = ByteArray(nextLength)
        input.readFully(sealed)
        val following = readLength()
        buf = cipher(Cipher.DECRYPT_MODE, key, header, prefix, counter++, following == null).doFinal(sealed)
        pos = 0
        if (following == null) done = true else nextLength = following
      }
      return true
    }

    override fun read(): Int = if (fill()) buf[pos++].toInt() and 255 else -1

    override fun read(b: ByteArray, off: Int, len: Int): Int {
      if (len == 0) return 0
      if (!fill()) return -1
      val n = minOf(len, buf.size - pos)
      System.arraycopy(buf, pos, b, off, n)
      pos += n
      return n
    }
  }
}
