package app.minidiscord

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

class ApiError(val status: Int, message: String) : IOException(message)

object Api {
    private lateinit var prefs: android.content.SharedPreferences

    fun init(context: Context) {
        prefs = context.getSharedPreferences("minidiscord", Context.MODE_PRIVATE)
    }

    var server: String
        get() = prefs.getString("server", "") ?: ""
        set(value) = prefs.edit().putString("server", value).apply()

    var token: String
        get() = prefs.getString("token", "") ?: ""
        set(value) = prefs.edit().putString("token", value).apply()

    private val device: String
        get() = prefs.getString("device", null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString("device", it).apply()
        }

    fun normalize(value: String): String? {
        var text = value.filter { it.code in 33..126 }.replace(',', '.').trimEnd('/', '.')
        if (text.isEmpty()) return null
        if (!text.contains("://")) {
            val local = text.startsWith("127.0.0.1") || text.startsWith("localhost", ignoreCase = true)
            text = (if (local) "http://" else "https://") + text
        }
        val url = try { URL(text) } catch (error: Exception) { return null }
        val host = url.host.lowercase()
        if (host.isEmpty()) return null
        val protocol = url.protocol.lowercase()
        val local = host == "127.0.0.1" || host == "localhost"
        if (protocol != "https" && !(protocol == "http" && local)) return null
        val port = if (url.port == -1) "" else ":${url.port}"
        return "$protocol://$host$port"
    }

    private fun open(path: String, method: String, body: ByteArray?, type: String?, headers: Map<String, String>): ByteArray {
        val connection = URL(server + path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 10_000
            connection.readTimeout = 20_000
            connection.setRequestProperty("X-Device", device)
            if (token.isNotEmpty()) connection.setRequestProperty("Authorization", "Bearer $token")
            headers.forEach { (key, value) -> connection.setRequestProperty(key, value) }
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", type ?: "application/json")
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            val status = connection.responseCode
            if (status in 200..299) return connection.inputStream.use { it.readBytes() }
            val text = connection.errorStream?.use { it.readBytes().decodeToString() } ?: ""
            val message = try { JSONObject(text).optString("error") } catch (error: Exception) { "" }
            throw ApiError(status, message.ifEmpty { "Erro $status no servidor." })
        } finally {
            connection.disconnect()
        }
    }

    private fun json(bytes: ByteArray): JSONObject = try {
        JSONObject(bytes.decodeToString())
    } catch (error: Exception) {
        throw IOException("Esse endereço não respondeu como um servidor do Mini Discord.")
    }

    suspend fun get(path: String): JSONObject = withContext(Dispatchers.IO) {
        json(open(path, "GET", null, null, emptyMap()))
    }

    suspend fun post(path: String, body: JSONObject = JSONObject()): JSONObject = withContext(Dispatchers.IO) {
        json(open(path, "POST", body.toString().toByteArray(), "application/json", emptyMap()))
    }

    suspend fun upload(path: String, body: ByteArray, type: String, headers: Map<String, String> = emptyMap()): JSONObject =
        withContext(Dispatchers.IO) { json(open(path, "POST", body, type, headers)) }

    suspend fun bytes(path: String): ByteArray = withContext(Dispatchers.IO) {
        open(path, "GET", null, null, emptyMap())
    }
}
