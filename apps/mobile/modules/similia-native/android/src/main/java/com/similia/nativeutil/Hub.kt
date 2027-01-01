package com.similia.nativeutil

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.RandomAccessFile
import java.net.Inet4Address
import java.net.InetAddress
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/** Talks to the paired computer, and to nothing else: only its pinned certificate is accepted. */
object Hub {
  private val clients = ConcurrentHashMap<String, OkHttpClient>()

  private fun client(certSha256: String): OkHttpClient {
    val pin = certSha256.lowercase().replace(":", "")
    require(pin.length == 64) { "Invalid certificate fingerprint" }
    return clients.getOrPut(pin) {
      val trust = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException("Not a server")
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
          if (chain.isEmpty()) throw CertificateException("Empty certificate chain")
          val leaf = MessageDigest.getInstance("SHA-256").digest(chain[0].encoded).joinToString("") { "%02x".format(it) }
          if (leaf != pin) throw CertificateException("TLS pin mismatch: expected $pin got $leaf")
        }
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
      }
      val ssl = SSLContext.getInstance("TLSv1.3").apply { init(null, arrayOf(trust), SecureRandom()) }
      OkHttpClient.Builder()
        .sslSocketFactory(ssl.socketFactory, trust)
        .hostnameVerifier { _, _ -> true } // The pin above identifies the computer; its address changes.
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()
    }
  }

  private fun build(url: String, headers: Map<String, String>) = Request.Builder().url(url).apply { headers.forEach { (k, v) -> header(k, v) } }

  fun request(url: String, method: String, certSha256: String, headers: Map<String, String>, body: String?): Map<String, Any> {
    val payload: RequestBody? = if (method.equals("GET", true)) null else (body ?: "").toRequestBody("application/json; charset=utf-8".toMediaType())
    client(certSha256).newCall(build(url, headers).method(method.uppercase(), payload).build()).execute().use { res ->
      return mapOf("status" to res.code, "body" to (res.body?.string() ?: ""))
    }
  }

  /** Sends [length] bytes of [file] from [offset]. */
  fun putPiece(url: String, certSha256: String, headers: Map<String, String>, file: File, offset: Long, length: Int): Map<String, Any> {
    val piece = RandomAccessFile(file, "r").use { f ->
      require(offset in 0..f.length()) { "Past the end of the recording" }
      f.seek(offset)
      ByteArray(minOf(length.toLong(), f.length() - offset).toInt()).also { f.readFully(it) }
    }
    client(certSha256).newCall(build(url, headers).put(piece.toRequestBody("application/octet-stream".toMediaType())).build()).execute().use { res ->
      return mapOf("status" to res.code, "body" to (res.body?.string() ?: ""))
    }
  }

  /** Writes the answer into [file] at [offset]. total is the size of the whole recording, 0 if not said. */
  fun getPiece(url: String, certSha256: String, headers: Map<String, String>, file: File, offset: Long): Map<String, Any> {
    client(certSha256).newCall(build(url, headers).get().build()).execute().use { res ->
      if (res.code != 200) return mapOf("status" to res.code, "body" to (res.body?.string() ?: ""), "received" to 0.0, "total" to 0.0)
      val bytes = res.body?.bytes() ?: ByteArray(0)
      file.parentFile?.mkdirs()
      RandomAccessFile(file, "rw").use { f ->
        f.setLength(offset)
        f.seek(offset)
        f.write(bytes)
      }
      return mapOf("status" to 200, "body" to "", "received" to bytes.size.toDouble(), "total" to (res.header("x-audio-size")?.toDoubleOrNull() ?: 0.0))
    }
  }

  /** Looks the computer up on this Wi-Fi by its mDNS name. Null if it does not answer in time. */
  @Suppress("DEPRECATION")
  fun find(context: Context, instance: String, timeoutMs: Long): Map<String, Any>? {
    val nsd = context.getSystemService(NsdManager::class.java)
    val done = CountDownLatch(1)
    val resolving = AtomicBoolean(false)
    var found: Map<String, Any>? = null
    val discovery = object : NsdManager.DiscoveryListener {
      override fun onStartDiscoveryFailed(type: String, code: Int) = done.countDown()
      override fun onStopDiscoveryFailed(type: String, code: Int) {}
      override fun onDiscoveryStarted(type: String) {}
      override fun onDiscoveryStopped(type: String) {}
      override fun onServiceLost(info: NsdServiceInfo) {}
      override fun onServiceFound(info: NsdServiceInfo) {
        if (!info.serviceName.equals(instance, ignoreCase = true) || !resolving.compareAndSet(false, true)) return
        nsd.resolveService(info, object : NsdManager.ResolveListener {
          override fun onResolveFailed(i: NsdServiceInfo, code: Int) = resolving.set(false)
          override fun onServiceResolved(i: NsdServiceInfo) {
            val all: List<InetAddress> = if (Build.VERSION.SDK_INT >= 34) i.hostAddresses else listOfNotNull(i.host)
            val address = all.firstOrNull { it is Inet4Address } ?: all.firstOrNull()
            address?.hostAddress?.let { found = mapOf("host" to (if (it.contains(':')) "[${it.substringBefore('%')}]" else it), "port" to i.port) }
            done.countDown()
          }
        })
      }
    }
    nsd.discoverServices("_similia._tcp.", NsdManager.PROTOCOL_DNS_SD, discovery)
    done.await(timeoutMs, TimeUnit.MILLISECONDS)
    try { nsd.stopServiceDiscovery(discovery) } catch (_: IllegalArgumentException) {}
    return found
  }
}
