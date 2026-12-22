# JAR Auris preview

Voice dictation for every app on macOS, Windows and Linux. Hold a key, speak, let go, and the text appears where
your cursor is. Speech is transcribed by the J.A.R. Medical transcription API. No language model rewrites your words.

Download the installer for your system from [GitHub Releases](https://github.com/JAR-medical/jar-compute/releases)
and sign in with your J.A.R. Medical account, or paste an API key. Dictation needs version 1.6.0 or later.

> Recordings are sent to the J.A.R. Medical transcription service, which can store the audio and the text.
> Don't dictate confidential information such as patient data. This is not a medical device.

## Dictation

| | macOS | Windows | Linux (X11) | Linux (Wayland) |
| --- | --- | --- | --- | --- |
| Hold to dictate, tap twice for hands-free | `fn` | `Ctrl` `Win` | `Ctrl` `Super` | `Ctrl` `Super` `Space` |
| Hands-free | `fn` `Space` | `Ctrl` `Win` `Space` | `Ctrl` `Super` `Space` | `Ctrl` `Shift` `Space` |
| Paste the last dictation | `⌃` `⌘` `V` | `Alt` `Shift` `Z` | `Alt` `Shift` `Z` | `Ctrl` `Super` `V` |
| Scratchpad | `⌥` `S` | `Alt` `Win` `S` | `Ctrl` `Alt` `N` | `Ctrl` `Super` `N` |

- History with search, corrections and export, plus statistics and API usage under Insights.
- A dictionary for names, snippets for text you often need, and a writing style for each kind of app.
- Filler words are removed, and “new line”, “new paragraph” and optionally “press enter” work as commands.
- History, dictionary, snippets and notes stay on your computer.

macOS asks for access to the microphone, and to Accessibility for inserting the text. The shortcuts work without Accessibility,
and the text is then copied. Until the Mac app has an Apple Developer ID signature, macOS forgets the Accessibility switch with
each update: press Allow on Home and switch JAR Auris on again.
On Wayland, your desktop asks once about the shortcuts and about using the keyboard. If it has no shortcuts for apps,
create one in its keyboard settings with the command `jar-auris --dictate`, which starts and stops a dictation.

## iPhone and Android

JAR Auris is the dictation part as a phone app, without compute: the same history, dictionary, snippets, styles,
notes and insights, and dictation in other apps.

- **iPhone (iOS 17 or later):** a keyboard with a dictation key. Add it in the settings of iOS and allow full access,
  which it needs for the microphone and to reach the transcription service. If iOS doesn't let the keyboard record,
  the app opens and records instead, and the keyboard inserts the text when you come back.
- **Android (13 or later):** a floating button that appears while you are in a text field. Tap it, or hold it while
  you speak. Drag it to another place, or to the bottom to hide it for 10 minutes. It is an accessibility service,
  because only those can write into other apps, and it leaves password and number fields alone.

There is no store release yet. To install the apps yourself:

- **iPhone:** you need a Mac with a recent Xcode (tested with 27.3). Create `mobile/ios/Support/Local.xcconfig` as described in
  `Config.xcconfig` next to it, open `mobile/ios/JARVoice.xcodeproj`, connect the iPhone and press Run.
- **Android:** download `JAR-Auris-Android` from the latest successful run of the
  [Phones workflow](https://github.com/JAR-medical/jar-compute/actions/workflows/mobile.yml) (GitHub asks you to sign in) and open the APK on the
  phone. If Android refuses to switch the service on, open the app info of JAR Auris, tap the menu at the top right
  and choose “Allow restricted settings”. Each build is signed with a new test key, so uninstall the old one first.

## Compute

The installer opens JAR Auris in preview. An API key only connects dictation.
Signing in with a confirmed JAR Medical account requests administrator review.
The JAR Compute tab appears only after account sign-in. Opening it after approval downloads signed control
labels for this session. Choose Activate to download the separate signed dashboard and run a local
diagnostic on synthetic data. Private models stay on managed infrastructure.
After restarting, use Settings → JAR Compute to check your access again.

## Updates

Starting with v1.7.1, the desktop checks for signed stable updates at startup and every 30 minutes. Versions 1.5.0 through 1.7.0 check every six hours.
Choose Settings → System → Check for updates or use the tray menu. Windows and Linux can restart and
install from Settings, or install on full quit. On Mac, show the verified disk image in Finder and install it manually.
Keep routine patches on 1.7.x. Reserve a new minor or major series for substantial changes.
Linux package installation may request system authorization. Older installations need a one-time manual upgrade.

## Development

Use Node.js 22, run `npm ci`, then `npm run build:voice` and `npm start`.
`build:voice` compiles the native dictation helper. It needs the Xcode command line tools on macOS, a Visual Studio
developer prompt on Windows, and the libx11, libxi, libxtst and glib 2 development packages on Linux.
The release workflow builds the native helpers for each target before testing.

The phone apps are in `mobile/`: `core` runs the same dictation code as the desktop app, `ui` has the pages, and `ios`
and `android` are the native parts. Run `npm run build:mobile` after changing any of the shared code, because the phone
projects use the bundled files in `mobile/www`. For Android, run `gradle :app:assembleDebug` in `mobile/android`.

Development builds without a pinned update public key have automatic updates disabled.
Never commit credentials, server code, model files, clinical data or private keys.
