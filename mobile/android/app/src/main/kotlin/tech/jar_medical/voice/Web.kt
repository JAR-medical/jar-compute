package tech.jar_medical.voice

import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

/** Requests of the shared code. Never follows redirects, because they could send the key somewhere else. */
object Web {
    private val open = ConcurrentHashMap<Int, HttpURLConnection>()

    fun send(id: Int, arg: JSONObject, reply: (Any?) -> Unit, fail: (Throwable) -> Unit) = thread(name = "web") {
        try {
            val connection = URL(arg.getString("url")).openConnection() as HttpURLConnection
            open[id] = connection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 250_000 // the shared code gives up earlier
            connection.requestMethod = arg.getString("method")
            val headers = arg.getJSONObject("headers")
            for (name in headers.keys()) connection.setRequestProperty(name, headers.getString(name))
            if (arg.has("parts")) upload(connection, arg) else arg.optString("body").takeIf { it.isNotEmpty() }?.let {
                connection.doOutput = true
                connection.outputStream.use { out -> out.write(it.toByteArray()) }
            }
            val status = connection.responseCode
            val body = (if (status < 400) connection.inputStream else connection.errorStream)?.use { it.readBytes().decodeToString() }.orEmpty()
            val answered = JSONObject()
            for ((name, values) in connection.headerFields) if (name != null) answered.put(name.lowercase(), values.joinToString(", "))
            reply(JSONObject().put("status", status).put("headers", answered).put("body", body))
        } catch (error: Exception) { fail(error) } finally { open.remove(id)?.disconnect() }
    }

    fun abort(id: Int) { open[id]?.let { thread { it.disconnect() } } }

    private fun upload(connection: HttpURLConnection, arg: JSONObject) {
        val parts = arg.getJSONArray("parts")
        val boundary = "jar-${UUID.randomUUID()}"
        val pieces = mutableListOf<Any>() // text or files
        for (i in 0 until parts.length()) {
            val part = parts.getJSONObject(i)
            val head = "--$boundary\r\nContent-Disposition: form-data; name=\"${part.getString("name")}\""
            if (part.has("path")) {
                pieces += "$head; filename=\"${part.getString("filename")}\"\r\nContent-Type: ${part.getString("type")}\r\n\r\n".toByteArray()
                pieces += File(Core.folder, part.getString("path"))
                pieces += "\r\n".toByteArray()
            } else pieces += "$head\r\n\r\n${part.getString("value")}\r\n".toByteArray()
        }
        pieces += "--$boundary--\r\n".toByteArray()
        connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
        connection.doOutput = true
        connection.setFixedLengthStreamingMode(pieces.sumOf { if (it is File) it.length() else (it as ByteArray).size.toLong() })
        connection.outputStream.use { out ->
            for (piece in pieces) if (piece is File) piece.inputStream().use { it.copyTo(out) } else out.write(piece as ByteArray)
        }
    }
}
