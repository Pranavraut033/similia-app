// Run by test/native.test.ts on a plain JVM: java ... SimaCodecTestKt <fixtures folder> <empty folder>
import com.similia.nativeutil.SimaCodec
import java.io.File
import java.io.RandomAccessFile

private fun check(name: String, ok: Boolean) {
  if (!ok) throw AssertionError(name)
  println("ok $name")
}

private fun fails(work: () -> Unit) = try { work(); false } catch (_: IllegalArgumentException) { true }

private fun all(file: File, key: ByteArray) = SimaCodec.Reader(file, key).use { r ->
  ByteArray(r.pcmBytes.toInt()).also { require(r.read(0, it) == it.size) }
}

fun main(args: Array<String>) {
  val key = ByteArray(32) { 0x42 }
  val dir = File(args[1])

  // The same file the computer's tests read.
  val fixture = File(args[0], "recording-v2.sima")
  check("fixture opens", all(fixture, key).size == 100)
  check("wrong key is refused", fails { all(fixture, ByteArray(32)) })

  // Sizes around the chunk edge.
  for (size in listOf(0, 1, SimaCodec.CHUNK - 1, SimaCodec.CHUNK, SimaCodec.CHUNK + 1, SimaCodec.CHUNK * 3 + 500)) {
    val pcm = ByteArray(size) { (it * 31).toByte() }
    val f = File(dir, "s$size")
    SimaCodec.Writer(f, key).run { pcm.toList().chunked(5000).forEach { write(it.toByteArray(), it.size) }; finish() }
    check("round trip $size", all(f, key).contentEquals(pcm))
    val before = SimaCodec.sha256(f)
    check("recovering a finished file changes nothing $size", SimaCodec.recover(f, key) == size.toLong() && SimaCodec.sha256(f) == before)
  }

  // A crash: the writer stops without finish(), at every awkward place.
  val pcm = ByteArray(SimaCodec.CHUNK * 3 + 500) { (it * 7).toByte() }
  for (cut in listOf(0, 1, 3, 4, 5, 1000)) {
    val f = File(dir, "crash$cut")
    SimaCodec.Writer(f, key).run { write(pcm, pcm.size); close() }
    RandomAccessFile(f, "rw").use { it.setLength(it.length() - cut) }
    val kept = SimaCodec.recover(f, key)
    check("crash, $cut bytes missing", kept == SimaCodec.CHUNK * (if (cut == 0) 3L else 2L) && all(f, key).contentEquals(pcm.copyOf(kept.toInt())))
    check("recovering twice is safe, $cut", SimaCodec.recover(f, key) == kept)
  }
  val scrambled = File(dir, "scrambled")
  SimaCodec.Writer(scrambled, key).run { write(pcm, pcm.size); close() }
  RandomAccessFile(scrambled, "rw").use { it.seek(it.length() - 100); it.write(ByteArray(100)) }
  check("a last chunk of rubbish is dropped", SimaCodec.recover(scrambled, key) == SimaCodec.CHUNK * 2L)
  check("a wrong key does not destroy a recording", fails { SimaCodec.recover(File(dir, "crash0").also { f -> RandomAccessFile(f, "rw").use { it.setLength(it.length() - 20) } }, ByteArray(32)) } && SimaCodec.recover(File(dir, "crash0"), key) == SimaCodec.CHUNK * 3L)
  check("a file without sound", SimaCodec.recover(File(dir, "tiny").also { it.writeBytes(ByteArray(3)) }, key) == 0L)

  // Reading from the middle, across chunks, as playback from a mark does.
  val f = File(dir, "crash1")
  SimaCodec.Reader(f, key).use { r ->
    val part = ByteArray(3000)
    r.read(SimaCodec.CHUNK - 1000L, part)
    check("reads across a chunk edge", part.contentEquals(pcm.copyOfRange(SimaCodec.CHUNK - 1000, SimaCodec.CHUNK + 2000)))
  }

  // One hour, in 64 MB of memory (see -Xmx in native.test.ts).
  val hour = File(dir, "hour")
  val second = ByteArray(32000) { it.toByte() }
  SimaCodec.Writer(hour, key).run { repeat(3600) { write(second, second.size) }; finish() }
  SimaCodec.Reader(hour, key).use { r ->
    check("one hour long", r.durationMs == 3_600_000L)
    var at = 0L
    val part = ByteArray(9999)
    while (true) { val n = r.read(at, part); if (n == 0) break; at += n }
    check("one hour reads through", at == r.pcmBytes)
  }
  check("no readable sound in the file", !hour.inputStream().use { it.readNBytes(1 shl 16) }.toList().windowed(16).any { w -> (1 until 16).all { w[it] == (w[it - 1] + 1).toByte() } })
}
