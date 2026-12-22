package tech.jar_medical.voice

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.InputMethod
import android.content.Intent
import android.graphics.Rect
import android.text.InputType
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityWindowInfo
import android.view.inputmethod.EditorInfo
import org.json.JSONObject

/** Notices text fields in other apps, shows the dictation button there and inserts the text. */
class VoiceService : AccessibilityService() {
    private val bubble by lazy { Bubble(this) }
    private var field: EditorInfo? = null // the text field in use, unless it is a password or a number
    private var settings = JSONObject()
    private var phase = "idle"
    private var keyboard: Rect? = null

    private inner class Input : InputMethod(this) {
        override fun onStartInput(info: EditorInfo, restarting: Boolean) {
            super.onStartInput(info, restarting)
            field = info.takeIf(::isText)
            update()
        }
        override fun onFinishInput() {
            super.onFinishInput()
            field = null
            update()
        }
    }
    override fun onCreateInputMethod(): InputMethod = Input()

    override fun onServiceConnected() {
        super.onServiceConnected()
        Core.service = this
        Core.start()
        Core.run("settings")
    }
    override fun onUnbind(intent: Intent?): Boolean {
        if (Core.service === this) Core.service = null
        if (phase == "recording") Core.dictate("cancel")
        bubble.remove()
        return super.onUnbind(intent)
    }
    override fun onInterrupt() = Unit

    override fun onAccessibilityEvent(event: AccessibilityEvent) = update()

    private fun isText(info: EditorInfo): Boolean {
        // Google Contacts leaves out the class of its text fields. No type at all means that the app takes no text.
        val kind = info.inputType and InputType.TYPE_MASK_CLASS
        if (info.inputType == InputType.TYPE_NULL || (kind != 0 && kind != InputType.TYPE_CLASS_TEXT)) return false
        return (info.inputType and InputType.TYPE_MASK_VARIATION) !in SECRET
    }

    /** The button is there while the user types text, and until a dictation is finished. */
    private fun update() {
        keyboard = windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }?.let { Rect().apply(it::getBoundsInScreen) }?.takeIf { it.height() > 0 }
        val own = field?.packageName == packageName && settings.optBoolean("onboarded") // the app has its own button
        val typing = field != null && keyboard != null && !own && settings.optBoolean("showBubble", true)
        bubble.show(typing || phase != "idle", keyboard?.top)
    }

    fun onSettings(next: JSONObject) {
        settings = next
        bubble.size = next.optDouble("bubbleSize", 0.85).toFloat()
        bubble.haptics = next.optBoolean("haptics", true)
        update()
    }
    fun onDictation(next: String, mode: String) {
        phase = next
        bubble.setPhase(next, mode)
        update()
    }
    fun onNotice(notice: JSONObject) = bubble.message(notice)
    fun onLevel(level: Float) = bubble.push(level)

    fun openApp(page: String) = startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("page", page))

    // ---- For the shared code --------------------------------------------------------------------

    fun app(): JSONObject? {
        val id = field?.packageName ?: return null
        val name = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(id, 0)).toString() }.getOrDefault("")
        return JSONObject().put("id", id).put("name", name)
    }

    fun cursor(): JSONObject? {
        val around = inputMethod?.currentInputConnection?.getSurroundingText(20, 1, 0) ?: return null
        val text = around.text.toString()
        return JSONObject().put("before", text.take(around.selectionStart)).put("after", text.drop(around.selectionEnd))
    }

    fun insert(text: String, enter: Boolean): Boolean {
        val connection = inputMethod?.currentInputConnection
        val info = field
        if (connection == null || info == null) return false
        connection.commitText(text, 1, null)
        if (enter) {
            val action = info.imeOptions and EditorInfo.IME_MASK_ACTION
            val sends = action != EditorInfo.IME_ACTION_NONE && action != EditorInfo.IME_ACTION_UNSPECIFIED && info.imeOptions and EditorInfo.IME_FLAG_NO_ENTER_ACTION == 0
            if (sends) connection.performEditorAction(action) else connection.commitText("\n", 1, null)
        }
        return true
    }

    private companion object {
        val SECRET = setOf(InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)
    }
}
