package tech.jar_medical.voice.tests

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Instrumentation
import android.app.UiAutomation
import android.content.Intent
import android.graphics.Rect
import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Uses the app and its button in other apps like a person does, with an artificial voice and mobile/tests/server.mjs
 * as the service: adb shell am instrument -w tech.jar_medical.voice.tests/.Driver
 */
class Driver : Instrumentation() {
    private lateinit var ui: UiAutomation
    private val problems = mutableListOf<String>()
    private var passed = 0
    private var pictures = 0

    override fun onCreate(arguments: Bundle?) { super.onCreate(arguments); start() }

    override fun onStart() {
        super.onStart()
        // Other accessibility services, like the one to be tested, stay on.
        ui = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES)
        ui.serviceInfo = ui.serviceInfo.apply { flags = flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS or AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS }
        shell("mkdir -p $PICTURES")
        shell("settings put secure show_ime_with_hard_keyboard 1")
        val step = { name: String, run: () -> Unit ->
            try { run() } catch (error: Throwable) {
                problems += "$name: ${error.message ?: error.stackTraceToString().take(600)}\n    ${services()}"
                picture("problem $name")
            }
        }
        step("setup", ::setup)
        step("app", ::inTheApp)
        step("other app", ::inAnotherApp)
        step("moving", ::moving)
        step("password", ::password)
        step("microphone", ::microphone)
        val result = "$passed passed, ${problems.size} failed\n${problems.joinToString("\n")}"
        finish(if (problems.isEmpty()) -1 else 1, Bundle().apply { putString("stream", "\n$result\n") })
    }

    // ---- What is tested -----------------------------------------------------------------------------

    private fun setup() {
        launch(new = true)
        wait("Before you dictate", 40_000)
        picture("setup conditions")
        tap(wait("Yes, accept"))
        wait("Write with your voice")
        picture("setup account")
        for (name in listOf("microphone", "service", "languages", "try")) {
            tap(find("Later") ?: wait("Continue"))
            pause(900)
            picture("setup $name")
        }
        back()
        pause(800)
        check("back goes one step back", find("Which languages do you speak?") != null)
        tap(wait("Continue"))
        tap(wait("Finish"))
        wait("Recent dictations")
    }

    private fun inTheApp() {
        launch()
        hear("Um, we meet at nine. New paragraph. Bring the camera.")
        wait("Recent dictations", 40_000)
        pause(800)
        open("Notes", "New note")
        tap(wait("Dictate"))
        pause(1800)
        picture("app recording")
        tap(wait("Finish"))
        check("a note is dictated", until { all().any { it.isEditable && it.text?.toString() == "We meet at nine.\n\nBring the camera. " } })
        picture("app note")
        open("Home", "Recent dictations")
        hear("", status = 500)
        tap(wait("Dictate"))
        pause(1500)
        tap(wait("Finish"))
        val retry = wait("Retry", 20_000)
        picture("app error")
        hear("Now it works.")
        tap(retry)
        wait("Now it works.")
        check("retry in the app", true)
        tap(wait("Settings"))
        pause(800)
        picture("app settings")
        back()
        check("back leads home", until { find("Recent dictations") != null })
    }

    /** Android switches the service off whenever the app is stopped by force, as launch() does. */
    private fun turnOn() {
        shell("settings put secure enabled_accessibility_services none")
        pause(500)
        shell("settings put secure enabled_accessibility_services tech.jar_medical.voice/tech.jar_medical.voice.VoiceService")
        shell("settings put secure accessibility_enabled 1")
        check("the service starts", until { "JAR Auris" in shell("dumpsys accessibility").lines().first { it.trim().startsWith("Bound services") } })
    }

    private fun contact() {
        shell("am start -W -f 0x10008000 -a android.intent.action.INSERT -t vnd.android.cursor.dir/contact")
        val name = wait("First name", 25_000)
        tap(name)
    }

    private fun inAnotherApp() {
        launch()
        wait("Recent dictations", 40_000)
        turnOn()
        contact()
        val button = wait(BUTTON, 15_000)
        picture("button")

        hear("We meet at nine.")
        tap(button)
        pause(1800)
        picture("button recording")
        tap(wait("Finish dictation"))
        check("text is inserted in another app", until { editable()?.text?.toString() == "We meet at nine. " })
        picture("button inserted")

        hear("In front of the main entrance.")
        hold(wait(BUTTON), 2000) { picture("button held") }
        check("holding the button works", until { editable()?.text?.toString() == "We meet at nine. In front of the main entrance. " })

        tap(wait(BUTTON))
        pause(1200)
        tap(wait("Cancel dictation"))
        hear("", status = 500)
        val undo = wait("Undo")
        picture("button cancelled")
        tap(undo)
        val retry = wait("Retry", 20_000)
        picture("button error")
        hear("Second try.")
        tap(retry)
        check("undo, error and retry", until { editable()?.text?.toString()?.endsWith("entrance. Second try. ") == true })

        launch(keep = true)
        wait("Second try.", 20_000)
        check("the history names the app", find("Contacts") != null)
        picture("app history")
    }

    private fun moving() {
        contact()
        val before = bounds(wait(BUTTON, 15_000))
        val screen = Rect().also { ui.rootInActiveWindow.getBoundsInScreen(it) }
        drag(before, screen.width() * 0.2f, before.exactCenterY() + 250)
        pause(700)
        val after = bounds(wait(BUTTON))
        check("the button moves to the other edge", after.left < screen.width() / 4 && after.top > before.top + 100)
        picture("button moved")
        drag(after, screen.width() / 2f, screen.height() - 300f)
        pause(700)
        picture("button hidden")
        check("the button can be hidden", find(BUTTON) == null)
    }

    private fun password() {
        launch(new = true) // also ends the ten minutes
        tap(wait("Yes, accept", 40_000))
        wait("Password")
        turnOn()
        val fields = all().filter { it.isEditable }.toList().takeLast(2)
        tap(fields[0])
        wait(BUTTON, 15_000)
        tap(fields[1])
        check("the button stays away from passwords", until { find(BUTTON) == null })
    }

    /** With Android's own recorder, over another app. An emulator hears nothing, but it must not be muted by Android. */
    private fun microphone() {
        launch(voice = false)
        wait("Recent dictations", 40_000)
        turnOn()
        contact()
        tap(wait(BUTTON, 15_000))
        pause(2500)
        val state = shell("dumpsys audio").lines().filter { "tech.jar_medical.voice" in it && "rec" in it }
        picture("microphone")
        println("Recorder: ${state.takeLast(4)}")
        check("Android lets the service record: ${state.takeLast(2)}", state.isNotEmpty() && "not silenced" in state.last())
        tap(wait("Finish dictation"))
        check("silence is explained", until { all().any { it.text?.contains("No speech") == true } })
    }

    private fun services() = shell("dumpsys accessibility").lines().map(String::trim)
        .filter { line -> listOf("Bound services", "Enabled services", "Binding services", "Crashed services", "installedServiceCount", "Ui Automation").any(line::startsWith) }.joinToString(" | ").take(900)

    // ---- Helpers ----------------------------------------------------------------------------------------

    private fun check(what: String, ok: Boolean) {
        if (ok) passed++ else { problems += "$what. Text: “${editable()?.text}”"; picture("problem ${problems.size}") }
    }

    private fun launch(new: Boolean = false, keep: Boolean = false, voice: Boolean = true) {
        if (keep) { shell("am start -W -n tech.jar_medical.voice/.MainActivity"); return }
        val test = JSONObject().put("server", SERVER).put("voice", voice).put("files", JSONObject())
        if (!new) test.put("key", "jar_sk_" + "a".repeat(64)).getJSONObject("files").put("voice/voice.json",
            """{"settings":{"onboarded":true,"conditions":{"version":1,"at":1},"shareRecordings":true,"languages":["en"]},"account":{"email":"demo@example.org","prefix":"jar_sk_aaa","source":"sign-in"}}""")
        shell("am force-stop tech.jar_medical.voice")
        targetContext.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setClassName("tech.jar_medical.voice", "tech.jar_medical.voice.MainActivity")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("JAR_TEST", test.toString()))
    }

    private fun hear(text: String, status: Int = 200) {
        val connection = URL("$SERVER/reply").openConnection() as HttpURLConnection
        connection.requestMethod = "PUT"
        connection.doOutput = true
        connection.outputStream.use { it.write(JSONObject().put("text", text).put("status", status).toString().toByteArray()) }
        check(connection.responseCode == 200)
    }

    private fun shell(command: String) = android.os.ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes().decodeToString() }
    private fun pause(ms: Long) = SystemClock.sleep(ms)
    private fun picture(name: String) { shell("screencap -p $PICTURES/${"%02d".format(++pictures)}-${name.replace(' ', '-')}.png") }
    private fun back() { shell("input keyevent BACK") }

    private fun all(): Sequence<AccessibilityNodeInfo> = sequence {
        ui.clearCache() // web pages tell about changes late
        for (window in ui.windows) window.root?.let { yieldAll(below(it)) }
    }
    private fun below(node: AccessibilityNodeInfo): Sequence<AccessibilityNodeInfo> = sequence {
        yield(node)
        for (i in 0 until node.childCount) node.getChild(i)?.let { yieldAll(below(it)) }
    }
    private fun find(name: String) = all().filter { it.isVisibleToUser && (it.text?.startsWith(name) == true || it.contentDescription?.startsWith(name) == true || it.hintText?.startsWith(name) == true) }.lastOrNull()
    private fun editable() = all().firstOrNull { it.isEditable && it.isFocused } ?: all().firstOrNull { it.isEditable && it.isVisibleToUser }

    private fun until(ms: Long = 15_000, done: () -> Boolean): Boolean {
        val end = SystemClock.uptimeMillis() + ms
        while (SystemClock.uptimeMillis() < end) { if (runCatching(done).getOrDefault(false)) return true; pause(150) }
        return false
    }
    private fun wait(name: String, ms: Long = 12_000): AccessibilityNodeInfo {
        var node: AccessibilityNodeInfo? = null
        if (!until(ms) { node = find(name); node != null }) error("“$name” is missing. Visible: ${all().mapNotNull { it.text ?: it.contentDescription }.take(60).toList()}")
        return node!!
    }

    /** The tabs move while Android's keyboard opens or closes, so a tap can miss them. */
    private fun open(tab: String, shows: String) {
        repeat(4) {
            if (!until(3_000) { find(tab) != null }) back() // the tabs hide while the keyboard is open
            tap(wait(tab))
            if (until(4_000) { find(shows) != null }) return
        }
        error("“$tab” doesn’t open")
    }

    private fun bounds(node: AccessibilityNodeInfo) = Rect().also(node::getBoundsInScreen)
    private fun touch(action: Int, x: Float, y: Float, down: Long) {
        val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
        ui.injectInputEvent(event, true)
    }
    private fun tap(node: AccessibilityNodeInfo) = hold(node, 60) {}
    private fun hold(node: AccessibilityNodeInfo, ms: Long, meanwhile: () -> Unit) {
        val at = bounds(node)
        val down = SystemClock.uptimeMillis()
        touch(MotionEvent.ACTION_DOWN, at.exactCenterX(), at.exactCenterY(), down)
        pause(ms)
        meanwhile()
        touch(MotionEvent.ACTION_UP, at.exactCenterX(), at.exactCenterY(), down)
        pause(600)
    }
    private fun drag(from: Rect, x: Float, y: Float) {
        val down = SystemClock.uptimeMillis()
        val (startX, startY) = from.exactCenterX() to from.exactCenterY()
        touch(MotionEvent.ACTION_DOWN, startX, startY, down)
        for (i in 1..12) { touch(MotionEvent.ACTION_MOVE, startX + (x - startX) * i / 12, startY + (y - startY) * i / 12, down); pause(16) }
        picture("button dragged")
        touch(MotionEvent.ACTION_UP, x, y, down)
    }

    private companion object {
        const val SERVER = "http://127.0.0.1:8898" // the computer, through adb reverse
        const val PICTURES = "/data/local/tmp/pictures"
        const val BUTTON = "Dictate with JAR Auris"
    }
}
