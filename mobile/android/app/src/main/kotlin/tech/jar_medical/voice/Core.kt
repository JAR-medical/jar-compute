package tech.jar_medical.voice

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

class Problem(message: String) : Exception(message)

/**
 * Runs the shared dictation code (core.js) in a web view that is never shown, and gives it what mobile/core/host.mjs
 * describes. The activity and the accessibility service use the same instance. Everything here runs on the main
 * thread, except for the functions of [Host].
 */
@SuppressLint("StaticFieldLeak") // the application lives as long as this object
object Core {
    lateinit var context: Context
    val main = Handler(Looper.getMainLooper())
    val folder by lazy { File(context.filesDir, "data").apply { mkdirs() } }
    val recorder by lazy {
        Recorder(onLevel = { level -> pages?.event("""{"event":"level","value":$level}"""); service?.onLevel(level) }, onInterruption = { dictate("finish") })
    }

    var pages: MainActivity? = null
    var service: VoiceService? = null
    private var web: WebView? = null
    private val early = mutableListOf<String>() // commands from before the code was loaded
    private var loaded = false

    /** What the pages show about the phone. */
    var permissions = JSONObject()

    fun start() {
        if (web != null) return
        loaded = false
        Testing.apply()
        web = WebView(context).apply {
            @SuppressLint("SetJavaScriptEnabled")
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
            addJavascriptInterface(Host(), "JarHost")
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                    Log.w("JARVoice", "core.js:${message.lineNumber()} ${message.message()}")
                    return true
                }
            }
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) {
                    if (view !== web || loaded) return
                    loaded = true
                    val start = JSONObject().put("role", "app").put("platform", "android").put("device", Build.MODEL).put("version", BuildConfig.VERSION_NAME)
                    Testing.server?.let { start.put("baseUrl", it).put("accountUrl", it) }
                    js("JarCore.start(${quote(start)})")
                    early.forEach(::js)
                    early.clear()
                }
                // Android took the memory back. Start again, the lists and the history are in files.
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    recorder.stop()
                    web = null
                    view.destroy()
                    service?.onDictation("idle", "")
                    pages?.recreate()
                    start()
                    return true
                }
            }
        }
        val code = context.assets.open("core.js").bufferedReader().readText()
        web?.loadDataWithBaseURL("https://core.invalid/", "<script>$code</script>", "text/html", "utf-8", null)
    }

    private fun js(code: String) { web?.evaluateJavascript(code, null) }
    private fun quote(value: Any) = JSONObject.quote(value.toString())
    private fun later(code: String) { if (loaded) js(code) else early.add(code) }

    fun run(command: String, arg: JSONObject = JSONObject()) = later("JarCore.run('$command', ${quote(arg)})")
    fun page(id: Int, name: String, json: String) = later("JarCore.page($id, ${quote(name)}, ${quote(json)})")
    fun dictate(action: String, id: String? = null) = run("dictate", JSONObject().put("action", action).put("id", id))

    // ---- Called by the shared code, on another thread ------------------------------------------

    class Host {
        private fun file(path: String) = File(folder, path)

        @JavascriptInterface fun read(path: String): String? = runCatching { file(path).readText() }.getOrNull()
        @JavascriptInterface fun write(path: String, text: String) = runCatching { file(path).writeText(text) }.isSuccess
        @JavascriptInterface fun move(from: String, to: String) = runCatching {
            Files.move(file(from).toPath(), file(to).toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        }.isSuccess
        @JavascriptInterface fun remove(path: String) { file(path).delete() }
        @JavascriptInterface fun exists(path: String) = file(path).exists()
        @JavascriptInterface fun list(path: String) = JSONArray(file(path).list().orEmpty()).toString()
        @JavascriptInterface fun makeFolder(path: String) { file(path).mkdirs() }
        @JavascriptInterface fun uuid() = UUID.randomUUID().toString()
        @JavascriptInterface fun getKey() = Secrets.key
        @JavascriptInterface fun setKey(key: String) { Secrets.key = key }
        @JavascriptInterface fun timer(id: Int, ms: Int) { main.postDelayed({ js("JarCore.timer($id)") }, ms.toLong()) }
        @JavascriptInterface fun ask(id: Int, name: String, json: String) { main.post { Core.ask(id, name, JSONObject(json)) } }
        @JavascriptInterface fun emit(name: String, json: String) { main.post { Core.emit(name, json) } }
    }

    private fun emit(name: String, json: String) {
        when (name) {
            "page" -> pages?.event(json)
            "page-reply" -> pages?.reply(json)
            "settings" -> service?.onSettings(JSONObject(json))
            "dictation" -> JSONObject(json).let { service?.onDictation(it.getString("phase"), it.optString("mode")) }
            "notice" -> if (pages?.visible != true) service?.onNotice(JSONObject(json))
        }
    }

    private fun ask(id: Int, name: String, arg: JSONObject) {
        val reply: (Any?) -> Unit = { value -> main.post { js("JarCore.answer($id, null, ${quote(if (value is String) quote(value) else JSONObject.wrap(value) ?: "null")})") } }
        val fail: (Throwable) -> Unit = { error -> main.post { js("JarCore.answer($id, ${quote(error.message ?: "Error")}, null)") } }
        try {
            when (name) {
                "http" -> Web.send(id, arg, reply, fail)
                "http-abort" -> { Web.abort(arg.getInt("id")); reply(null) }
                "record" -> { recorder.start(File(folder, arg.getString("file"))); reply(null) }
                // A moment later, so the last syllable isn't cut off.
                "record-stop" -> main.postDelayed({ reply(recorder.stop()) }, 150)
                "app" -> reply(service?.app())
                "cursor" -> reply(service?.cursor())
                "insert" -> reply(JSONObject().put("pasted", service?.insert(arg.getString("text"), arg.optBoolean("pressEnter")) == true))
                "copy" -> {
                    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("JAR Auris", arg.getString("text")))
                    reply(null)
                }
                else -> (pages ?: throw Problem("Open the app first.")).ask(name, arg, reply, fail)
            }
        } catch (error: Exception) { fail(error) }
    }
}

/** Test builds use another server and an artificial voice, passed to the activity as JSON. */
object Testing {
    private var values = JSONObject()
    val server get() = values.optString("server").ifEmpty { null }
    val voice get() = values.optBoolean("voice")

    fun set(json: String?) { if (BuildConfig.DEBUG && json != null) values = JSONObject(json) }

    fun apply() {
        if (!values.has("files")) return
        Core.folder.deleteRecursively()
        Core.folder.mkdirs()
        val files = values.getJSONObject("files")
        for (path in files.keys()) File(Core.folder, path).apply { parentFile?.mkdirs() }.writeText(files.getString(path))
        Secrets.key = values.optString("key")
    }
}
