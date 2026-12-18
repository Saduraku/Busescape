# Android APK

Gridlock Depot runs on Android inside a small native wrapper. The wrapper is a single Java `Activity` that hosts a `WebView` and loads the bundled web build from the APK's assets. It has no AndroidX, Kotlin, ads, analytics or network permission. The app has no internet access at all.

- Package: `io.github.saduraku.gridlockdepot`, label "Gridlock Depot"
- Android 7.0 (API 24) or newer; targets API 35
- Portrait, fullscreen (immersive), keeps the screen on while you play

## Installing on your phone

1. On the phone, open the repository's **Releases** page and find **"Gridlock Depot (latest build)"**. It's the pre-release tagged `latest-apk`:
   `https://github.com/Saduraku/Busescape/releases/tag/latest-apk`
2. Under *Assets*, tap **`GridlockDepot-1.0.N.apk`** to download it. N is the build number.
3. Open the downloaded file, from the browser's download notification or the *Files* app.
4. Android will ask permission to install apps from that source. Tap **Settings**, turn on **Allow from this source**, then go back and tap **Install**. On some phones this is under *Settings → Apps → Special app access → Install unknown apps → (your browser) → Allow*.
5. Google Play Protect may warn that the app is from an unknown developer. Tap **More details → Install anyway**. If it offers to scan the app, you can let it.

**Updating:** install a newer APK the same way. Every build is signed with the same key, so it installs over the old one and keeps your progress, which is stored in the app's WebView `localStorage`.

**Troubleshooting**
- *"App not installed" / "package conflicts with an existing package"*: a copy signed with a different key is installed, for example one you built with another keystore. Uninstall it first. This deletes its progress.
- *"There was a problem parsing the package"*: the phone runs Android older than 7.0.
- *A message saying the game needs Android System WebView*: enable or update "Android System WebView" in the Play Store or under *Settings → Apps*.
- If the Releases page has no `latest-apk` entry yet, open the latest successful run under the **Actions** tab and download the `GridlockDepot-1.0.N` artifact. You need to be signed in to GitHub for this. Artifacts are zipped, so unzip it to get the APK.

## How CI builds it

Workflow: [`.github/workflows/android.yml`](../.github/workflows/android.yml). It runs on every push to any branch, on pull requests, and on manual dispatch (*Actions → Android APK → Run workflow*).

| Step | What it does |
|---|---|
| checkout, setup-node 22 (npm cache) | |
| `npm ci` | install exact dev dependencies |
| `npm run typecheck`, `npm test` | TypeScript check and vitest suite; a failure stops the build |
| `npm run build` | bundle the game into `dist/` (classic script, works from `file://`) |
| `npm run android:sync` | copy `dist/` into `android/app/src/main/assets/www/` (checked non-empty) |
| setup-java (Temurin 17), setup-gradle | toolchain and Gradle cache; setup-gradle also validates the wrapper jar |
| `./gradlew assembleRelease` | `-PversionCode=<run number> -PversionName=1.0.<run number>` |
| rename and check | `GridlockDepot-1.0.N.apk`; asserts the web assets are inside; `apksigner verify` |
| upload-artifact | the APK, kept for 30 days |
| publish (push events only) | deletes the previous `latest-apk` release and tag, then runs `gh release create latest-apk --prerelease --target <sha>` with notes naming the commit and branch |

**Failures are reported as annotations.** Each command step runs through a small helper that writes the full output to a log with `tee`. If the command fails, the helper emits `::error::` annotations: one with the error-looking lines from anywhere in the log, then the last 60 lines split into three parts of about 20 lines. A final step names which step(s) failed. All of this shows in the run's summary and in the commit's check annotations, so you can diagnose a failure without opening the raw logs. A successful build adds `::notice::` annotations with the APK name and size and, for pushes, the release URL.

The version code is the workflow run number, so later builds always have higher codes and install as upgrades. Concurrent runs on the same branch cancel older ones.

## Signing key (deliberately public)

`android/keystore/sideload.jks` is a throwaway PKCS#12 keystore committed to the repository on purpose:

- alias `sideload`, store and key password `gridlock`, RSA 2048, valid until 2054
- certificate `CN=Gridlock Depot Sideload`

Debug and release builds both use it, so any build from CI or from your machine installs over any other, as long as its version code is not lower.

**This key is public and only for sideloading.** Anyone can sign an APK with it, so only install builds from this repository's Releases or Actions pages. Never use it for a Play Store upload. Publishing on a store would need a new private upload key, kept outside the repo and supplied through CI secrets.

## Building locally

Prerequisites: Node.js 22, JDK 17, and an Android SDK with platform `android-35`. The SDK can come from Android Studio or the command-line tools. Point Gradle at the SDK with `ANDROID_HOME`, or create `android/local.properties` containing `sdk.dir=/path/to/Android/sdk` (the file is git-ignored). AGP downloads missing SDK components if their licences are accepted (`sdkmanager --licenses`).

```bash
npm ci
npm run build          # web bundle -> dist/
npm run android:sync   # dist/ -> android/app/src/main/assets/www/
cd android
./gradlew assembleDebug                      # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease -PversionCode=1000 -PversionName=1.0.local
adb install -r app/build/outputs/apk/release/app-release.apk
```

Without `-P` flags the build uses versionCode 1 and versionName 1.0.1. Android refuses to install a lower version code over a higher one. To install a local build over a CI build, pass a larger `-PversionCode` or use `adb install -r -d` (debug builds only).

Re-run `npm run build && npm run android:sync` whenever the game changes. The Gradle build only packages what is in `assets/www/`.

**Debugging:** debug builds enable WebView remote debugging. Open `chrome://inspect` on a desktop Chrome with the phone connected over USB. Page `console` output goes to logcat under the tag `GridlockDepot`.

## Wrapper ↔ game contract

The wrapper (`android/app/src/main/java/io/github/saduraku/gridlockdepot/MainActivity.java`) provides:

| Direction | API | Behaviour |
|---|---|---|
| page → native | `window.GDNative.vibrate(ms)` | one-shot vibration, clamped to 1..1000 ms |
| page → native | `window.GDNative.hasVibrator()` | `true` if the device can vibrate |
| page → native | `window.GDNative.platform()` | `"android"` |
| native → page | `window.gdBack()` | called on Back (API 33+ `OnBackInvokedCallback`, older `onBackPressed`). The activity finishes unless it returns exactly `true` |
| native → page | `window.gdPause()` / `window.gdResume()` | called from `onPause` / `onResume`; JS timers are paused while in the background |
| native → page | CSS vars `--sat --sab --sal --sar` | safe-area insets in CSS px (inset px ÷ density), set on `document.documentElement` when the page commits, when it finishes loading and whenever insets change, followed by a `resize` event |

The insets are the display cutout plus any system bars that are actually visible, for example in split-screen. In normal immersive play the bars are hidden and only the cutout counts. API 24-27 has no cutout API, so all four values are `0px` there.

Other wrapper behaviour:
- Immersive fullscreen: `WindowInsetsController` on API 30+, legacy system-UI flags below. Bars reappear briefly when you swipe from the edge.
- Draws into display cutouts on the short edges (API 28+) and is locked to portrait.
- The WebView has JavaScript and DOM storage on, no zoom, `textZoom` 100, no overscroll glow and background `#1f2a36`. Long-press selection is suppressed, and media can play without a user gesture.
- Only `file:///android_asset/` pages load inside the app. `http(s)` and `mailto` links open in the system browser or mail app.
- If the WebView renderer process dies, the activity rebuilds itself once. If that happens twice within 10 seconds, it closes instead of looping.
- Configuration changes (dark mode, font scale, keyboard, locale and so on) are handled in place, so the game is never reloaded mid-level.

## Project layout

```
android/
  settings.gradle, build.gradle, gradle.properties   AGP 8.7.3, Groovy DSL
  gradlew, gradlew.bat, gradle/wrapper/              Gradle 8.11.1 wrapper
  keystore/sideload.jks                              public sideload key (see above)
  app/build.gradle                                   compileSdk/targetSdk 35, minSdk 24, Java 17
  app/src/main/AndroidManifest.xml
  app/src/main/java/io/github/saduraku/gridlockdepot/MainActivity.java
  app/src/main/res/
    values/, values-v28/        theme (no action bar, fullscreen, #1f2a36), strings, colours
    drawable/ic_launcher_*.xml  adaptive icon layers: background, foreground, monochrome
    mipmap-anydpi-v26/          adaptive icon (API 26+, themed icon on API 33+)
    mipmap/                     plain vector icons for API 24-25
  app/src/main/assets/www/      generated by `npm run android:sync` (git-ignored)
```

The launcher icon is original vector artwork: a friendly bus front with headlight "eyes" and a grille smile, in the game's yellow on the depot's slate-blue tarmac.
