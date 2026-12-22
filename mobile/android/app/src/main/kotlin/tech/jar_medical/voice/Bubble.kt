package tech.jar_medical.voice

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The floating dictation button. Tap to start, or hold while speaking. It can be dragged along the edges of the
 * screen, or to the bottom to hide it for a while.
 */
@SuppressLint("ClickableViewAccessibility", "ViewConstructor")
class Bubble(private val service: VoiceService) {
    private val windows = service.getSystemService(WindowManager::class.java)
    private val saved = service.getSharedPreferences("bubble", Context.MODE_PRIVATE)
    private val density = service.resources.displayMetrics.density
    private fun dp(value: Float) = (value * density).toInt()

    var size = 0.85f // 1 = 56 dp
        set(value) { if (field != value) { field = value; if (shown) draw() } }
    var haptics = true

    private var phase = "idle"
    private var hold = false
    private var shown = false
    private var dragging = false
    private var hiddenUntil = 0L
    private var keyboardTop: Int? = null
    private var right = saved.getBoolean("right", true)
    private var height = saved.getFloat("height", 0.35f) // share of the screen

    private val microphone = icon(R.drawable.mic, "Dictate with J.A.R. Voice", Color.TRANSPARENT) {}
    private val cancel = icon(R.drawable.close, "Cancel dictation", 0x2EFFFFFF) { Core.dictate("cancel") }
    private val finish = icon(R.drawable.check, "Finish dictation", 0xFFF0483E.toInt()) { Core.dictate("finish") }
    private val wave = Wave(service, density)
    private val pill = LinearLayout(service).apply {
        gravity = Gravity.CENTER
        elevation = dp(4f).toFloat()
        for (view in listOf(microphone, cancel, wave, finish)) addView(view)
        setOnClickListener { if (phase == "idle") Core.dictate("toggle") } // for screen readers, touches go to the listener below
        setOnTouchListener(Touch())
    }
    private val place = params(WRAP_CONTENT, WRAP_CONTENT)

    private fun params(width: Int, height: Int) = WindowManager.LayoutParams(width, height, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT)
        .apply { gravity = Gravity.TOP or Gravity.START; title = "J.A.R. Voice" }

    private fun round(color: Int, radius: Float) = GradientDrawable().apply { setColor(color); cornerRadius = radius }
    private fun icon(image: Int, label: String, color: Int, run: () -> Unit) = ImageView(service).apply {
        setImageResource(image)
        contentDescription = label
        background = round(color, 999f * density)
        scaleType = ImageView.ScaleType.CENTER_INSIDE
        setOnClickListener { run() }
    }

    // ---- Showing ---------------------------------------------------------------------------------

    /** @param top the upper edge of the keyboard, which the button must not cover */
    fun show(on: Boolean, top: Int?) {
        keyboardTop = top
        val visible = on && (phase != "idle" || SystemClock.elapsedRealtime() > hiddenUntil)
        if (!visible) return hide()
        if (shown) return move()
        draw()
        windows.addView(pill, place)
        shown = true
    }
    private fun hide() {
        if (dragging) { dragging = false; target.hide() }
        if (shown) windows.removeView(pill)
        shown = false
    }

    fun remove() {
        hide()
        hideMessage()
    }

    fun setPhase(next: String, mode: String) {
        if (next != phase && next != "idle") tick()
        if (phase == "idle" && next != "idle") hideMessage() // it was about the dictation before
        phase = next
        hold = next == "recording" && mode == "hold"
        wave.mode = next
        draw()
    }
    fun push(level: Float) = wave.push(level)

    private fun tick() { if (haptics) pill.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK) }

    private fun draw() {
        val side = dp(56 * size)
        val idle = phase == "idle"
        val hands = phase == "recording" && !hold
        fun set(view: View, visible: Boolean, width: Int, height: Int, gap: Int) {
            view.visibility = if (visible) View.VISIBLE else View.GONE
            view.layoutParams = LinearLayout.LayoutParams(width, height).apply { setMargins(gap, 0, gap, 0) }
        }
        microphone.setPadding(side / 4, side / 4, side / 4, side / 4)
        set(microphone, idle, side, side, 0)
        val button = (side * 0.76f).toInt()
        for (view in listOf(cancel, finish)) view.setPadding(button / 4, button / 4, button / 4, button / 4)
        set(cancel, hands || phase == "processing", button, button, (side - button) / 2)
        set(wave, !idle, dp(58f), side, if (hold) dp(16f) else dp(2f))
        set(finish, hands, button, button, (side - button) / 2)
        pill.background = round(0xFF0D0D0F.toInt(), side / 2f).apply { setStroke(dp(1f), 0x40FFFFFF) }
        // The microphone is part of the button, so touches reach the listener of the whole.
        microphone.isClickable = false
        move()
    }

    private fun move() {
        if (dragging) return
        val (x, y, side) = listOf(place.x, place.y, pill.measuredWidth)
        val screen = windows.currentWindowMetrics.bounds
        pill.measure(0, 0)
        val margin = dp(8f)
        val bottom = min(keyboardTop ?: Int.MAX_VALUE, screen.height() - dp(40f)) - pill.measuredHeight - margin
        place.x = if (right) screen.width() - pill.measuredWidth - margin else margin
        place.y = (screen.height() * height).toInt().coerceIn(dp(48f), max(dp(48f), bottom))
        // Every change of a window is an event that leads here again.
        if (shown && (x != place.x || y != place.y || side != pill.measuredWidth)) windows.updateViewLayout(pill, place)
    }

    // ---- Touch ------------------------------------------------------------------------------------

    private inner class Touch : View.OnTouchListener {
        private var x = 0f
        private var y = 0f
        private var startX = 0
        private var startY = 0
        private var lastTap = 0L
        private val slop = ViewConfiguration.get(service).scaledTouchSlop * 1.5f
        private var held = false // recording was started, or is about to
        private val holding = Runnable { held = true; Core.dictate("hold") }

        override fun onTouch(view: View, event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    x = event.rawX; y = event.rawY; startX = place.x; startY = place.y
                    dragging = false
                    held = false
                    if (phase == "idle") Core.main.postDelayed(holding, HOLD_MS)
                }
                MotionEvent.ACTION_MOVE -> {
                    val moved = hypot(event.rawX - x, event.rawY - y) > slop
                    if (moved && !dragging && !held && phase == "idle") {
                        Core.main.removeCallbacks(holding)
                        dragging = true
                        target.show()
                    }
                    if (dragging) {
                        place.x = startX + (event.rawX - x).toInt()
                        place.y = startY + (event.rawY - y).toInt()
                        windows.updateViewLayout(pill, place)
                        target.near = overTarget()
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    Core.main.removeCallbacks(holding)
                    when {
                        dragging -> { dragging = false; drop() }
                        held || hold -> Core.dictate("release")
                        phase == "idle" && event.actionMasked == MotionEvent.ACTION_UP && event.eventTime - lastTap > 500 -> {
                            lastTap = event.eventTime
                            Core.dictate("toggle")
                        }
                    }
                }
            }
            return true
        }

        private fun overTarget(): Boolean {
            val screen = windows.currentWindowMetrics.bounds
            val center = place.x + pill.width / 2
            return place.y + pill.height / 2 > screen.height() - dp(170f) && abs(center - screen.width() / 2) < dp(90f)
        }
        private fun drop() {
            val screen = windows.currentWindowMetrics.bounds
            val hide = overTarget()
            target.hide()
            if (hide) {
                hiddenUntil = SystemClock.elapsedRealtime() + SNOOZE_MS
                hide()
                return message(JSONObject().put("text", "The button is hidden for 10 minutes.").put("ttl", 4000))
            }
            right = place.x + pill.width / 2 > screen.width() / 2
            height = place.y / screen.height().toFloat()
            saved.edit().putBoolean("right", right).putFloat("height", height).apply()
            move()
        }
    }

    /** Where the button can be dropped to hide it. */
    private val target = object {
        private val view = ImageView(service).apply { setImageResource(R.drawable.close); scaleType = ImageView.ScaleType.CENTER }
        private var visible = false
        var near = false
            set(value) { field = value; view.background = round(if (value) 0xFFF0483E.toInt() else 0xCC1D1C1A.toInt(), 999f * density) }

        fun show() {
            near = false
            visible = true
            windows.addView(view, params(dp(64f), dp(64f)).apply { gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL; y = dp(80f); flags = flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE })
        }
        fun hide() {
            if (visible) windows.removeView(view)
            visible = false
        }
    }

    // ---- Messages -----------------------------------------------------------------------------------

    private var note: View? = null
    private val hiding = Runnable { hideMessage() }

    fun message(notice: JSONObject) {
        hideMessage()
        val action = notice.optString("action")
        val label = mapOf("undo" to "Undo", "retry" to "Retry", "account" to "Sign in", "microphone" to "Open app")[action]
        fun text(value: String, color: Int) = TextView(service).apply { text = value; setTextColor(color); textSize = 15f }
        val row = LinearLayout(service).apply {
            gravity = Gravity.CENTER_VERTICAL
            background = round(0xFF1D1C1A.toInt(), dp(14f).toFloat())
            setPadding(dp(16f), dp(8f), dp(8f), dp(8f))
            addView(text(notice.getString("text"), Color.WHITE), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            if (label != null) addView(text(label, 0xFF1D1C1A.toInt()).apply {
                typeface = Typeface.DEFAULT_BOLD
                background = round(Color.WHITE, dp(10f).toFloat())
                setPadding(dp(14f), dp(8f), dp(14f), dp(8f))
                setOnClickListener {
                    hideMessage()
                    if (action == "account") service.openApp("settings") else if (action == "microphone") service.openApp("home") else Core.dictate(action, notice.optString("id"))
                }
            }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(10f) })
            addView(icon(R.drawable.close, "Close", Color.TRANSPARENT) { hideMessage() }.apply { setPadding(dp(10f), dp(10f), dp(10f), dp(10f)) }, LinearLayout.LayoutParams(dp(40f), dp(40f)))
        }
        val screen = windows.currentWindowMetrics.bounds
        windows.addView(row, params(min(screen.width() - dp(24f), dp(440f)), WRAP_CONTENT).apply {
            gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            y = dp(14f) + max(dp(40f), screen.height() - (keyboardTop ?: screen.height()))
        })
        note = row
        Core.main.postDelayed(hiding, notice.optLong("ttl", 4000))
    }
    private fun hideMessage() {
        Core.main.removeCallbacks(hiding)
        note?.let(windows::removeView)
        note = null
    }

    private companion object {
        const val HOLD_MS = 280L
        const val SNOOZE_MS = 10 * 60 * 1000L
    }
}

/** White bars that follow the voice, as in the app. */
private class Wave(context: Context, private val density: Float) : View(context) {
    var mode = "idle"
        set(value) { field = value; level = 0f; goal = 0f; if (value == "idle") clock.cancel() else if (!clock.isStarted) clock.start() }
    private var goal = 0f
    private var level = 0f
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
    private val clock = ValueAnimator.ofFloat(0f, 1f).apply { duration = 1000; repeatCount = ValueAnimator.INFINITE; addUpdateListener { invalidate() } }

    fun push(value: Float) { goal = min(1f, sqrt(max(0f, value - 0.003f)) * 3.2f) }

    override fun onDraw(canvas: Canvas) {
        level += (goal - level) * if (goal > level) 0.45f else 0.14f
        goal *= 0.94f
        val now = SystemClock.uptimeMillis() / 1000.0
        val count = 9
        val step = width / count.toFloat()
        for (i in 0 until count) {
            val shape = 1 - abs(i - count / 2) / (count / 2 + 1f) * 0.55f
            val move = (0.62 + 0.38 * sin(now * 11 + i * 1.7) * cos(now * 4.8 + i)).toFloat()
            val bar = (4 + if (mode == "recording") 22 * level * shape * move else 0f) * density
            paint.alpha = if (mode == "processing") (77 + 178 * max(0.0, sin(now * 5 - i * 0.6)).pow(3)).toInt() else 255
            val x = step * (i + 0.5f)
            canvas.drawRoundRect(x - 1.5f * density, (height - bar) / 2, x + 1.5f * density, (height + bar) / 2, 2 * density, 2 * density, paint)
        }
    }
}
