package tech.jar_medical.voice

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.WindowInsets
import android.view.accessibility.AccessibilityManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import org.json.JSONObject

/** Shows the pages. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var export: Export? = null
    private var picked: ValueCallback<Array<Uri>>? = null
    private var allowed: ((Any?) -> Unit)? = null
    var visible = false
        private set

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        Testing.set(intent.getStringExtra("JAR_TEST"))
        Core.pages?.finish()
        Core.pages = this
        Core.start()
        web = WebView(this).apply {
            @SuppressLint("SetJavaScriptEnabled")
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.textZoom = (100 * resources.configuration.fontScale.coerceAtMost(1.3f)).toInt()
            overScrollMode = WebView.OVER_SCROLL_NEVER
            setBackgroundColor(getColor(R.color.paper))
            addJavascriptInterface(Bridge(), "JarPhone")
            webViewClient = Client()
            webChromeClient = Files()
            WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        }
        val frame = FrameLayout(this).apply { addView(web) }
        setContentView(frame)
        window.setDecorFitsSystemWindows(false)
        frame.setOnApplyWindowInsetsListener { view, insets ->
            val edges = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
            WindowInsets.CONSUMED
        }
        onBackInvokedDispatcher.registerOnBackInvokedCallback(0) {
            web.evaluateJavascript("JarPage.back()") { if (it != "true") moveTaskToBack(true) }
        }
        web.loadUrl("$ORIGIN/index.html")
        openPage(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openPage(intent)
    }
    private fun openPage(intent: Intent) {
        intent.getStringExtra("page")?.let { Core.run("open", JSONObject().put("page", it)) }
    }

    override fun onResume() {
        super.onResume()
        visible = true
        Core.run("prune")
        sendPermissions()
    }
    override fun onPause() {
        visible = false
        super.onPause()
    }
    override fun onDestroy() {
        if (Core.pages === this) {
            Core.pages = null
            Core.run("pages-closed")
        }
        web.destroy()
        super.onDestroy()
    }

    fun event(json: String) = web.evaluateJavascript("JarPage.event($json)", null)
    fun reply(json: String) = web.evaluateJavascript("JarPage.reply($json)", null)

    private inner class Bridge {
        @JavascriptInterface fun call(id: Int, name: String, json: String) { runOnUiThread { Core.page(id, name, json) } }
    }

    private inner class Client : WebViewClient() {
        /** The pages come from the app itself, and nothing else can be loaded. */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            val name = request.url.path.orEmpty().removePrefix("/")
            val type = mapOf("html" to "text/html", "js" to "text/javascript", "css" to "text/css")[name.substringAfterLast('.')]
            val file = if ("${request.url.scheme}://${request.url.host}" == ORIGIN && type != null) runCatching { assets.open(name) }.getOrNull() else null
            return WebResourceResponse(type ?: "text/plain", "utf-8", if (file == null) 404 else 200, if (file == null) "Not found" else "OK", emptyMap(), file)
        }
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Core.run("pages-closed")
            recreate()
            return true
        }
    }

    /** Android's own picker for a file that the pages read, like a backup. */
    private inner class Files : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, done: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            picked?.onReceiveValue(null)
            picked = done
            val open = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            @Suppress("DEPRECATION") startActivityForResult(open, OPEN_FILE)
            return true
        }
    }

    // ---- For the shared code ---------------------------------------------------------------------

    fun ask(name: String, arg: JSONObject, reply: (Any?) -> Unit, fail: (Throwable) -> Unit) {
        when (name) {
            "refresh" -> { sendPermissions(); reply(null) }
            "permission" -> permission(arg.optString("kind"), reply)
            "open-url" -> {
                val url = Uri.parse(arg.getString("url"))
                if (url.scheme == "https") startActivity(Intent(Intent.ACTION_VIEW, url))
                reply(null)
            }
            "save-file" -> {
                val name = arg.getString("name")
                export = Export(name, arg.getString("text"), reply, fail)
                val type = mapOf("csv" to "text/csv", "md" to "text/markdown", "json" to "application/json")[name.substringAfterLast('.')] ?: "text/plain"
                val create = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name)
                @Suppress("DEPRECATION") startActivityForResult(create, SAVE_FILE)
            }
            else -> throw Problem("Not available on Android")
        }
    }

    private fun permission(kind: String, reply: (Any?) -> Unit) {
        val asked = getPreferences(MODE_PRIVATE)
        when {
            // After two refusals Android doesn't ask any more.
            kind == "microphone" && (shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO) || !asked.getBoolean("asked", false)) -> {
                asked.edit().putBoolean("asked", true).apply()
                allowed = reply
                requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
                return
            }
            kind == "service" -> {
                val service = ComponentName(this, VoiceService::class.java).flattenToString()
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).putExtra(":settings:fragment_args_key", service)
                    .putExtra(":settings:show_fragment_args", Bundle().apply { putString(":settings:fragment_args_key", service) }))
            }
            else -> startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        }
        reply(null)
    }

    private fun sendPermissions() {
        val asked = getPreferences(MODE_PRIVATE).getBoolean("asked", false)
        val microphone = when {
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> "granted"
            asked && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO) -> "denied"
            else -> "not-determined"
        }
        val service = getSystemService(AccessibilityManager::class.java).getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            .any { it.resolveInfo.serviceInfo.packageName == packageName }
        Core.run("permissions", JSONObject().put("microphone", microphone).put("service", service))
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        sendPermissions()
        allowed?.invoke(null)
        allowed = null
    }

    @Deprecated("Simple enough for one file")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        val file = data?.data?.takeIf { result == RESULT_OK }
        if (code == OPEN_FILE) {
            picked?.onReceiveValue(file?.let { arrayOf(it) })
            picked = null
            return
        }
        val (name, text, reply, fail) = export ?: return
        export = null
        if (file == null) return reply(null)
        runCatching { contentResolver.openOutputStream(file, "wt")!!.use { it.write(text.toByteArray()) } }
            .onSuccess { reply(name) }.onFailure { fail(Problem("The file could not be saved there.")) }
    }

    private data class Export(val name: String, val text: String, val reply: (Any?) -> Unit, val fail: (Throwable) -> Unit)

    private companion object {
        const val ORIGIN = "https://jar.invalid"
        const val SAVE_FILE = 1
        const val OPEN_FILE = 2
    }
}
