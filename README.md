# Softly Forward

Softly Forward is a personal workspace for planning your day with less friction. Routines, tasks, agenda, habits, notes, and journal live in one app. It is local-first and works offline. Your data stays on your device by default; no account, app server, analytics, or cloud sync is required.

> **Release status:** The latest public GitHub release is `1.1.0`, with a Fedora Linux x86_64 RPM and an Android ARM64 preview APK. The Android APK uses the standard debug signing key and is intended for testing.

## Install on Fedora

1. Open this repository's **Releases** page.
2. Download the `.rpm` package and `SHA256SUMS` from the release you want.
3. From your downloads folder, verify and install the package:

   ```sh
   sha256sum -c SHA256SUMS
   sudo dnf install ./*.rpm
   ```

4. Open **Softly Forward** from your application menu.

The Fedora x86_64 package requires GTK 3, WebKitGTK 4.1, and libappindicator. DNF installs available dependencies from the Fedora repositories.

### Switching from Flow

Close the old Flow app before opening Softly Forward. The app keeps using the existing local storage so your tasks, routines, journal, and preferences remain available. Once Softly Forward opens successfully, you can remove the old package with:

```sh
sudo dnf remove flow
```

Removing the package does not delete personal data. The database and desktop profile folder retain their old internal paths so existing data remains readable. On first launch, old preferences are copied to the Softly Forward keys; the old data is not deleted. Softly Forward also continues to accept backups and note links created by the old app.

## Features

- **Today:** View routines, scheduled tasks, and events for a selected date. A completed day shows a summary.
- **Routines and Life Areas:** Organize routines by weekday, date, or rotation. Adjust time blocks; adaptive scheduling only reorders the remaining routines in the active block and takes calendar events into account.
- **Tasks and Projects:** Capture tasks in the Inbox, group work into projects and Life Areas, and manage goals, milestones, checklists, effort estimates, recurring schedules, and logged time.
- **Habits:** Track a count, duration, or both. Existing logs stay saved even when a routine or habit changes.
- **Calendar:** Manage your agenda, appointments, and outings.
- **Notes:** Create notebooks and notes, pin and tag them, search, and format their content with Markdown.
- **Journal and Finish Day:** Write daily reflections, record your mood, review completed or missed activities, and revisit previous days.
- **Settings:** Choose the system, light, dark, or Dracula theme; choose color palettes; and set reminders and the Finish Day time.
- **Recovery and backups:** Restore archived or deleted tasks, view earlier task versions, and export or restore all data with a JSON file.
- **Sidebar and search:** Resize or hide the sidebar and search tasks, projects, Life Areas, and note content.

## Data, privacy, sync, and backups

Softly Forward is local-first: workspace data is stored in IndexedDB, and you can keep making changes offline. Google sync is optional. After Firebase is configured and you sign in with the same Google account, workspace changes sync when the device is online. Cloud workspace data is restricted to the signed-in account by Firestore Security Rules; device preferences, notification permissions, and sounds stay local. JSON backups remain available and are never uploaded automatically.

When moving from the browser preview to the Linux or Android app, each app has a separate IndexedDB. Export a JSON backup from the preview that contains your data, restore it in the Linux app before your first sign-in and sync, then sign in on Android with the same Google account.

If the same note is edited on two devices while both are offline, both versions are preserved: the cloud version stays in the main note, and the local version is saved as a “conflict copy.” Changes to other records are merged based on their update times. Deleting local data that has already been synced sends a tombstone so the deletion syncs as well.

### Set up Firebase Spark

1. Create a Firebase project on the Spark plan, enable **Authentication → Google**, and create a **Cloud Firestore** database.
2. Register a web app in the project and copy its Firebase web configuration.
3. Copy `.env.example` to `.env.local`, then fill in `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_APP_ID` from that configuration. For native Android sign-in, also add `VITE_FIREBASE_WEB_CLIENT_ID` from Authentication → Google. Git ignores `.env.local`, and its values are bundled at build time.
4. Publish the contents of `firestore.rules` from the **Rules** tab in the Firebase Console. The rules restrict data to the signed-in user's UID path and reject physical deletion of cloud documents.
5. Restart or rebuild the app. On the first device, sign in from Settings to merge the local workspace into the cloud. Other devices download the same account's workspace.

To use the Firebase CLI, select the same project and run `firebase deploy --only firestore:rules`. Never put a service account key in the app. The Firebase web configuration key is used by the client; Security Rules protect access to data.

Enable Google OAuth in Authentication. The browser preview uses the Firebase Auth popup. The Android app uses Credential Manager and sends the Google ID token to Firebase Auth. The Tauri desktop app opens the system browser for sign-in, then receives a one-time token through a local loopback connection; the sign-in page is never opened in an embedded WebView.

Before testing Android sign-in, register the Android app in Firebase with package ID `app.softlyforward.productivity` and add the debug certificate SHA-1 `C9:21:12:3E:79:44:C1:0A:23:B0:EC:CB:AA:E6:85:43:F0:CD:20:16` under **Project settings → Your apps**. You can find the debug fingerprint with:

```sh
keytool -list -v -keystore "$HOME/.android/debug.keystore" -alias androiddebugkey -storepass android
```

To build a local APK on Linux, run `source scripts/android-env.sh`, then `pnpm android:build:apk`. A distributed release build requires its own release certificate, and that certificate's SHA-1 must also be added to Firebase.

Without Firebase configuration, data stays only on the device. To move data now, export a JSON backup from the source device and restore it on the destination. Restoring replaces data on the destination after confirmation. Backup files may contain personal data, so store them safely.

Softly Forward accepts backups made before the rename. The local database and desktop profile location retain their previous namespace; preferences are copied to the new keys without deleting the old keys. A new device starts with empty data until you restore a backup.

## Run from source

On Fedora, install Node.js 22.12+, pnpm 11, stable Rust, and the Tauri dependencies:

```sh
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel \
  gcc gcc-c++ make rpm-build
```

From the repository folder:

```sh
pnpm install
pnpm desktop:dev       # run the desktop app
pnpm build             # build the web UI and PWA
pnpm test              # unit and integration tests
pnpm test:e2e          # browser workflows
pnpm desktop:build:rpm # create a Fedora package
```

Local packages are created in `src-tauri/target/release/bundle/rpm/`. Releases use a `vX.Y.Z` Git tag matching the versions in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`. GitHub Actions runs checks, creates an RPM, and uploads a SHA-256 checksum.

### Windows and Android

The same UI and data layer are shared across targets. The system tray and minimize-on-close behavior are desktop-only.

- **Windows:** Run `pnpm desktop:build:windows` on Windows with stable Rust, Node.js/pnpm, Visual Studio C++ Build Tools, and WebView2. Tauri creates MSI and NSIS installers. A Windows build has not yet been published.
- **Android:** Install Android Studio, Android SDK/NDK, Java 17+, stable Rust, and the Android Rust target. Initialize once with `pnpm android:init -- --ci`, then create an APK with `pnpm android:build:apk` or an AAB with `pnpm android:build:aab`. The 1.1.0 preview APK is debug-signed; a production release requires a separately managed release keystore.

The Android preview APK still needs validation on target devices.

## Current limitations

- Cross-device sync is available after Firebase Spark is configured and you sign in with the same Google account on each device.
- Desktop reminders run while the app is open. They do not run after the app is closed or the computer is shut down.
- Mobile operating systems may suspend apps in the background; native Android reminders are not yet available.
- An active timer is restored to its last saved heartbeat if the app stops unexpectedly.
- Structured Weekly Review and evidence-based skill or competency tracking are not yet available.

## Version and feedback

Each public release uses a Git tag and GitHub Release containing installation packages and a checksum. Before creating a tag, set the same version in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`, then update `CHANGELOG.md`.

Report bugs or suggestions through **Issues**. Include the Softly Forward version and steps to reproduce the bug; do not attach personal backup files.
