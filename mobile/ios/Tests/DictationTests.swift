import XCTest

/// Uses the app and its keyboard like a person does, with an artificial voice and mobile/tests/server.mjs as the service.
/// Needs microphone access for the app: xcrun simctl privacy booted grant microphone tech.jar-medical.voice
final class DictationTests: XCTestCase {
    private let app = XCUIApplication()
    private let settingsApp = XCUIApplication(bundleIdentifier: "com.apple.Preferences")

    private lazy var front = app // what a failure describes

    override func setUp() { continueAfterFailure = false }
    private let english = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"] // whatever the phone speaks

    private func hear(_ text: String, status: Int = 200, delay: Int = 600) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:8898/reply")!)
        request.httpMethod = "PUT"
        request.httpBody = try! JSONSerialization.data(withJSONObject: ["text": text, "status": status, "delay": delay])
        let done = expectation(description: "reply set")
        URLSession.shared.dataTask(with: request) { _, _, error in XCTAssertNil(error); done.fulfill() }.resume()
        wait(for: [done], timeout: 10)
    }

    private func launch(new: Bool = false, _ more: [String: Any] = [:]) {
        var test: [String: Any] = ["server": "http://127.0.0.1:8898", "voice": true]
        if !new {
            test["key"] = "jar_sk_" + String(repeating: "a", count: 64)
            test["files"] = ["voice/voice.json": #"{"settings":{"onboarded":true,"conditions":{"version":1,"at":1},"shareRecordings":true,"languages":["en"]},"account":{"email":"demo@example.org","prefix":"jar_sk_aaa","source":"sign-in"}}"#]
        }
        test.merge(more) { $1 }
        app.launchEnvironment["JAR_TEST"] = String(decoding: try! JSONSerialization.data(withJSONObject: test), as: UTF8.self)
        app.launch()
    }

    private func picture(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
    @discardableResult
    private func tap(_ element: XCUIElement, _ timeout: TimeInterval = 12, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        if !element.waitForExistence(timeout: timeout) {
            picture("missing")
            XCTFail("Not found: \(element)\n\(front.debugDescription.prefix(9000))", file: file, line: line)
        }
        element.tap()
        return element
    }
    private func text(_ part: String, in element: XCUIElement, _ timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        let found = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", part), object: element)
        if XCTWaiter.wait(for: [found], timeout: timeout) != .completed {
            picture("missing text")
            XCTFail("“\(part)” is not in “\(element.value ?? "")”", file: file, line: line)
        }
    }

    func test1Setup() {
        launch(new: true)
        XCTAssert(app.staticTexts["Before you dictate"].waitForExistence(timeout: 20), app.debugDescription)
        picture("setup conditions")
        tap(app.buttons["Yes, accept"])
        XCTAssert(app.staticTexts["Write with your voice, in every app"].waitForExistence(timeout: 20), app.debugDescription)
        sleep(1)
        picture("setup account")
        for name in ["setup microphone", "setup keyboard", "setup languages", "setup try"] {
            let next = app.buttons["Later"].exists ? app.buttons["Later"] : app.buttons["Continue"]
            tap(next)
            sleep(1)
            picture(name)
        }
        tap(app.buttons["Finish"])
        XCTAssert(app.staticTexts["Recent dictations"].waitForExistence(timeout: 10))
        picture("home empty")
    }

    func test2InTheApp() {
        launch()
        hear("Um, we meet at nine. New paragraph. Bring the camera.")
        tap(app.buttons["Notes"])
        tap(app.buttons["Dictate"])
        sleep(2)
        picture("app recording")
        tap(app.buttons["Finish"])
        let note = app.textViews["Note"]
        XCTAssert(note.waitForExistence(timeout: 10))
        text("We meet at nine.\n\nBring the camera.", in: note)
        picture("app note")
        hear("", status: 500)
        tap(app.buttons["All notes"])
        tap(app.buttons["Home"])
        tap(app.buttons["Dictate"])
        sleep(2)
        tap(app.buttons["Finish"])
        XCTAssert(app.buttons["Retry"].firstMatch.waitForExistence(timeout: 20))
        picture("app error")
        hear("Now it works.")
        app.buttons["Retry"].firstMatch.tap()
        XCTAssert(app.staticTexts["Now it works."].waitForExistence(timeout: 15))
        picture("app retried")
        tap(app.buttons["Settings"])
        sleep(1)
        picture("app settings")
    }

    /// Adds the keyboard in the settings of iOS. The button in the app leads to its own page there, but a simulator only
    /// shows the start page, so this goes the other way: General, Keyboard, Keyboards.
    private func addKeyboard() {
        let open = app.buttons["Open settings"], settings = app.buttons["Settings"]
        XCTAssert(settings.waitForExistence(timeout: 60), app.debugDescription) // GitHub's Macs are slow
        for _ in 0..<4 where !open.waitForExistence(timeout: 5) { if settings.exists { settings.tap() } }
        tap(open)
        XCTAssert(settingsApp.wait(for: .runningForeground, timeout: 15))
        front = settingsApp
        settingsApp.terminate()
        settingsApp.launchArguments = english
        settingsApp.launch()
        tap(settingsApp.staticTexts["General"].firstMatch)
        let keyboard = settingsApp.staticTexts["Keyboard"].firstMatch
        for _ in 0..<5 where !(keyboard.exists && keyboard.isHittable) { settingsApp.swipeUp() }
        tap(keyboard)
        tap(settingsApp.cells.staticTexts["Keyboards"].firstMatch) // not the title
        let ours = settingsApp.cells.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'JAR Auris'")).firstMatch
        if !ours.waitForExistence(timeout: 3) {
            tap(settingsApp.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Add New Keyboard'")).firstMatch)
            for _ in 0..<5 where !(ours.waitForExistence(timeout: 3) && ours.isHittable) { settingsApp.swipeUp() }
            picture("ios new keyboard")
            tap(ours)
            sleep(2)
        }
        tap(ours)
        sleep(1)
        picture("ios keyboards")
        let access = settingsApp.switches.matching(NSPredicate(format: "label CONTAINS 'Full Access'")).firstMatch
        XCTAssert(access.waitForExistence(timeout: 10), settingsApp.debugDescription)
        if access.value as? String == "0" {
            press(access)
            let allow = settingsApp.alerts.buttons["Allow"]
            if allow.waitForExistence(timeout: 6) { allow.tap() }
        }
        sleep(1)
        picture("ios full access")
        XCTAssertEqual(access.value as? String, "1")
        front = app
    }
    /// The middle of a switch is its label.
    private func press(_ element: XCUIElement) {
        let inner = element.switches.firstMatch
        if inner.exists { inner.tap() } else { element.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap() }
        sleep(1)
    }

    /// Goes through the keyboards until ours is there.
    private func chooseKeyboard(in host: XCUIApplication) -> XCUIElement {
        let start = host.buttons["jar-dictate"].firstMatch
        for _ in 0..<5 where !start.waitForExistence(timeout: 4) {
            for name in ["Continue", "Next keyboard", "Next Keyboard"] where host.buttons[name].firstMatch.exists { host.buttons[name].firstMatch.tap(); break }
        }
        if !start.exists { picture("no keyboard"); XCTFail(host.debugDescription) }
        return start
    }

    func test3KeyboardInAnotherApp() {
        launch()
        addKeyboard()
        app.activate()
        picture("app keyboard added")

        let contacts = XCUIApplication(bundleIdentifier: "com.apple.MobileAddressBook")
        contacts.launchArguments = english
        contacts.launch()
        front = contacts
        tap(contacts.buttons["Add"], 25)
        let field = contacts.textFields["First name"]
        tap(field)
        let dictate = chooseKeyboard(in: contacts)
        sleep(2) // the hidden page loads
        picture("keyboard idle")

        hear("We meet at nine.")
        dictate.tap()
        sleep(3)
        picture("keyboard recording")
        tap(contacts.buttons["Finish"])
        text("We meet at nine.", in: field)
        picture("keyboard inserted")

        hear("In front of the main entrance.")
        tap(contacts.buttons["jar-dictate"])
        sleep(2)
        tap(contacts.buttons["Finish"])
        text("We meet at nine. In front of the main entrance.", in: field)
        tap(contacts.buttons["Undo dictation"])
        sleep(1)
        XCTAssertFalse((field.value as? String ?? "").contains("entrance"))
        for key in ["1", "2", "Delete"] { contacts.buttons[key].firstMatch.tap() }
        text("1", in: field)

        tap(contacts.buttons["jar-dictate"])
        sleep(1)
        tap(contacts.buttons["Cancel"])
        XCTAssert(contacts.buttons["Undo"].waitForExistence(timeout: 6))
        picture("keyboard cancelled")
        hear("", status: 500)
        tap(contacts.buttons["Undo"])
        XCTAssert(contacts.buttons["Retry"].waitForExistence(timeout: 20))
        picture("keyboard error")
        hear("Second try.")
        contacts.buttons["Retry"].tap()
        text("Second try.", in: field)

        app.activate()
        front = app
        if app.buttons["Back"].waitForExistence(timeout: 4) { app.buttons["Back"].tap() } // iOS may have restarted the app
        XCTAssert(app.staticTexts["Second try."].waitForExistence(timeout: 10), "The dictations of the keyboard are missing in the app")
        XCTAssert(app.staticTexts["We meet at nine."].exists)
        picture("app history from keyboard")
    }

    /// If iOS doesn't let the keyboard record, the app does it.
    func test4KeyboardWithTheApp() {
        launch(["noWebMicrophone": true])
        let contacts = XCUIApplication(bundleIdentifier: "com.apple.MobileAddressBook")
        contacts.launchArguments = english
        contacts.launch()
        front = contacts
        tap(contacts.buttons["Add"], 25)
        let field = contacts.textFields["First name"]
        tap(field)
        hear("The app recorded this.")
        chooseKeyboard(in: contacts).tap()
        XCTAssert(app.wait(for: .runningForeground, timeout: 15), "The app didn’t open")
        XCTAssert(app.staticTexts["Speak now, and go back to your app"].waitForExistence(timeout: 10))
        sleep(2)
        picture("app records for keyboard")
        contacts.activate()
        if !contacts.buttons["Finish"].waitForExistence(timeout: 20) { field.tap() } // GitHub's Macs are slow
        picture("keyboard while the app records")
        tap(contacts.buttons["Finish"], 30)
        text("The app recorded this.", in: field)
        picture("keyboard text from the app")
    }
}
