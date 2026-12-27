# JAR Auris

Voice dictation for every app on macOS, Windows and Linux, with notes and your J.A.R. Medical dashboard. Hold a key,
speak, let go, and the text appears where your cursor is. Speech is transcribed by the J.A.R. Medical transcription API.
No language model rewrites your words.

Download the installer for your system from [GitHub Releases](https://github.com/JAR-medical/jar-compute/releases)
and sign in with your J.A.R. Medical account, or paste an API key.

> Recordings are sent to the J.A.R. Medical transcription service. It stores recordings made with the general model and their texts, unless the user turns that off. Everybody has to accept the conditions before the first dictation.
> Don't dictate confidential information such as patient data. This is not a medical device.

## Dictation

| | macOS | Windows | Linux (X11) | Linux (Wayland) |
| --- | --- | --- | --- | --- |
| Hold to dictate, tap twice for hands-free | `fn` | `Ctrl` `Win` | `Ctrl` `Super` | `Ctrl` `Super` `Space` |
| Hands-free | `fn` `Space` | `Ctrl` `Win` `Space` | `Ctrl` `Super` `Space` | `Ctrl` `Shift` `Space` |
| Paste the last dictation | `⌃` `⌘` `V` | `Alt` `Shift` `Z` | `Alt` `Shift` `Z` | `Ctrl` `Super` `V` |
| Scratchpad | `⌥` `S` | `Alt` `Win` `S` | `Ctrl` `Alt` `N` | `Ctrl` `Super` `N` |

- History with search, corrections and export, plus statistics under Insights.
- A dictionary for names, snippets for text you often need (with `{date}` and `{time}`), and a writing style for each kind of app.
- Filler words are removed, and “new line”, “new paragraph”, “bullet point”, “checkbox” and optionally “press enter” work as commands.
- History, dictionary, snippets and notes stay on your computer. Settings → Data and privacy makes a backup and restores it.

macOS asks for access to the microphone, and to Accessibility for inserting the text. The shortcuts work without Accessibility,
and the text is then copied. Until the Mac app has an Apple Developer ID signature, macOS forgets the Accessibility switch with
each update: press Allow on Home and switch JAR Auris on again. After an update in the background, the window opens to say so.
On Wayland, your desktop asks once about the shortcuts and about using the keyboard. If it has no shortcuts for apps,
create one in its keyboard settings with the command `jar-auris --dictate`, which starts and stops a dictation.

## Speech models

Settings → General → Speech model. The general model understands many languages and detects them. It uses the included minutes first,
then credits (€1 is 10 credits). The app asks the service which other models are online and lists them with their price, so a new one can
be chosen without an update. They run on the public API (`api.jar-medical.tech`), only understand German and don't get the dictionary
words. If the chosen model is offline, the recording is kept and an error is shown. The app never uses another model instead, because each
has its own price.

Nobody can dictate before accepting the conditions. “Yes, accept” allows the service to store recordings from the general model with their
texts; under “Manage preferences”, and later in Settings → Data and privacy, that can be turned off. The app keeps the version and the time
(`app/voice/conditions.mjs`; a higher number asks everybody again) and sends the choice with every recording (`store=true` or `store=false`).
The service stores nothing without `true`, and never anything for the other models. Signing out clears the acceptance.

## Notes

Notes have titles, `#tags`, lists, checklists and templates. Dictate into them, search them, pin them, and find deleted ones in the
trash for 30 days. A recording becomes a note when you open the file or drop it on the page. Notes can be exported as PDF,
Markdown or text, one by one or all together, and text files can be imported. The Scratchpad opens the same notes in a small window.

## Dashboard

The dashboard from [dashboard.jar-medical.tech](https://dashboard.jar-medical.tech/) inside the app: requests, audio and errors per day,
split by API key, one for each device, the minutes and credits left, API keys, plan and profile. It needs a sign-in with a J.A.R. Medical account. With only
an API key, the app shows the usage of that account.

## iPhone and Android

JAR Auris as a phone app, without compute: the same history, dictionary, snippets, styles, notes, insights and
dashboard, and dictation in other apps.

- **iPhone (iOS 17 or later):** a keyboard with a dictation key. Add it in the settings of iOS and allow full access,
  which it needs for the microphone and to reach the transcription service. If iOS doesn't let the keyboard record,
  the app opens and records instead, and the keyboard inserts the text when you come back.
- **Android (13 or later):** a floating button that appears while you are in a text field. Tap it, or hold it while
  you speak. Drag it to another place, or to the bottom to hide it for 10 minutes. It is an accessibility service,
  because only those can write into other apps, and it leaves password and number fields alone.

The apps aren’t in the stores. To install them yourself:

- **iPhone:** you need a Mac with a recent Xcode (tested with 27.3). Create `mobile/ios/Support/Local.xcconfig` as described in
  `Config.xcconfig` next to it, open `mobile/ios/JARVoice.xcodeproj`, connect the iPhone and press Run.
- **Android:** download `JAR-Auris-Android` from the latest successful run of the
  [Phones workflow](https://github.com/JAR-medical/jar-compute/actions/workflows/mobile.yml) (GitHub asks you to sign in) and open the APK on the
  phone. If Android refuses to switch the service on, open the app info of JAR Auris, tap the menu at the top right
  and choose “Allow restricted settings”. Each build is signed with a new test key, so uninstall the old one first.

## Compute

Compute is separate from dictation and stays off until you activate it. An API key only connects dictation.
Signing in with a confirmed JAR Medical account requests administrator review.
The JAR Compute tab appears only after account sign-in. Opening it after approval downloads signed control
labels for this session. Choose Activate to download the separate signed dashboard and the speech model.
Private models stay on managed infrastructure.

A job can be a transcription, a training step or a script. Every job is signed. A script runs with the rights of your
user account and can therefore reach your files, unless it asks for Ubuntu and Docker is installed. The app says so before
you activate Compute, and you can pause and stop it at any time.

Transcriptions use whisper-cli, which comes with the app. If your computer has its own whisper-cli in the `PATH`, for example
one for NVIDIA graphics cards, that one is tried first. The self-test lets the program transcribe an 11-second recording.
Your computer only gets recordings if it understands the words and needs less than 11 seconds.
After restarting, use Settings → JAR Compute to check your access again.

## Updates

The desktop app checks for signed updates at startup and every 30 minutes.
It downloads them in the background and installs them by restarting itself while nobody uses the computer: after 2 minutes
without keyboard or mouse, or 30 minutes if the window is open. It never does this during a dictation or transcription, or while
JAR Compute runs. Quitting the app installs an update too, and so does Settings → System → Restart now.
The Linux package (.deb) only installs on quit, because the system asks for the password. So does the AppImage on Wayland, which
doesn't tell whether someone uses the computer.
On a Mac, the app replaces itself after it checked the signed manifest, the checksum and the code signature. If it can't change
its folder, or an update didn't work, it shows the disk image in Finder instead.
Mac versions up to 1.9.1 need one last manual update, and all versions before 1.5.0 a one-time manual upgrade.

People see “Version 1”. The number behind it (1.10.0) goes up with every update, because installed apps only accept a
higher one. To publish, raise it in `package.json`, `package-lock.json` and `mobile/ios/Support/Config.xcconfig`, and push the tag
`v` + number. Until there are Apple and Windows certificates, add the tag to `UNSIGNED_TAGS` in the release workflow.

## Development

Use Node.js 22, run `npm ci`, then `npm run build:voice` and `npm start`.
`npm run build:whisper` builds the speech program of JAR Compute from a fixed whisper.cpp commit. It needs git, CMake and a C++ compiler.
`build:voice` compiles the native dictation helper. It needs the Xcode command line tools on macOS, a Visual Studio
developer prompt on Windows, and the libx11, libxi, libxtst and glib 2 development packages on Linux.
The release workflow builds the native helpers for each target before testing.

The phone apps are in `mobile/`: `core` runs the same dictation code as the desktop app, `ui` has the pages, and `ios`
and `android` are the native parts. Run `npm run build:mobile` after changing any of the shared code, because the phone
projects use the bundled files in `mobile/www`. For Android, run `gradle :app:assembleDebug` in `mobile/android`.

Development builds without a pinned update public key have automatic updates disabled.
Never commit credentials, server code, model files, clinical data or private keys.
