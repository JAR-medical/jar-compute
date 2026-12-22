# JAR Voice preview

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

macOS asks for access to the microphone and to Accessibility, which the shortcut and inserting text need.
On Wayland, your desktop asks once about the shortcuts and about using the keyboard. If it has no shortcuts for apps,
create one in its keyboard settings with the command `jar-compute --dictate`, which starts and stops a dictation.

## Compute

The installer opens JAR Voice in preview. An API key only connects dictation.
Signing in with a confirmed JAR Medical account requests administrator review.
When approved, select Compute in the sidebar to download a signed dashboard and run a local
diagnostic on synthetic data. Private models stay on managed infrastructure.
After restarting, use Settings → Account → Verify account to check your access again.

## Updates

The desktop checks the signed release manifest at startup and every six hours.
Use the tray menu to check manually. Quit from the tray to apply a Windows or Linux update.
Macs on v1.6.0 download and verify the next disk image automatically. Finish installation in Finder.
This version ships without a Windows publisher certificate or Apple notarization. Your OS may
show a warning or block installation. Keep security protections enabled.
Linux package installation may request system authorization. Older installations need a one-time manual upgrade.

## Development

Use Node.js 22, run `npm ci`, then `npm run build:voice` and `npm start`.
`build:voice` compiles the native dictation helper. It needs the Xcode command line tools on macOS, a Visual Studio
developer prompt on Windows, and the libx11, libxi, libxtst and glib 2 development packages on Linux.
The release workflow builds the native helpers for each target before testing.
Development builds without a pinned update public key have automatic updates disabled.
Never commit credentials, server code, model files, clinical data or private keys.
