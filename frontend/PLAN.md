# PLAN — Call-Sync Android app (Flutter), with a Windows test mode

Status: **approved 2026-12-07, with one change.** The app has its own **Dialer**: the user enters
the number in the app, the phone's dialer places and records the call, and the app shows a live
"Recording" screen. See [ARCHITECTURE.md](ARCHITECTURE.md). The open decisions below use the
recommended defaults until answered.

**Implementation notes (changes from this draft):**

- Encryption at rest uses Dart AES-256-GCM (`cryptography`) on both platforms, with the key in
  secure storage, instead of Tink. This is one shared code path.
- SQLCipher comes from `sqlite3`'s build hooks (`sqlcipher_flutter_libs` is end-of-life), using
  raw SQL with no drift code generation.
- On Windows, `--flavor dev` selects the dev assets.

**Progress:**

- **Done:** Phases 1–4. That covers setup, the Windows target, auth/approval, the encrypted
  cache, simulated calls, the upload engine and offline/resume. Phase 2's PIN lock was not built
  and moves to Phase 6.
- **Done in Phase 5:** the in-app dialer and call-state events (Kotlin).
- **Still open in Phase 5:** the recorder-folder watcher and testing on a real phone.

## Context

Agents' calls are recorded on Android phones. This app finds each new call recording,
encrypts it on the phone right away, and uploads it in resumable 5 MiB chunks to the
call-sync backend (`../mobile Recording app acron`, the backend repo). The backend stores
it encrypted and creates a WorkHub24 card.

So that the app can be tested on a Windows laptop before any phone is involved, all
phone-only features sit behind one Dart interface, `NativePlatform`. A **Windows test
mode** (dev builds only) fakes those features, and everything else is the same shared
Dart code on both platforms.

## Decisions needed before or during the build (Q1–Q7)

| # | Question | Recommendation, used until you decide |
|---|----------|---------------------------------------|
| Q1 | The exact Acorn Travels brand blue (hex code). | The brand colour is one constant, `AcornColors.primary`, used as the `ColorScheme` seed. It holds a placeholder until you send the hex. |
| Q2 | **Forgot password + OTP.** The backend has no password-reset endpoints and no way to send email. | Add backend endpoints for forgot password, verify OTP and reset, with a 6-digit random code, 10-minute expiry, 5 attempts and rate limits. Delivery needs an email provider (AWS SES or SMTP), which needs credentials from you. The test code **1234** works only when the backend runs with `DEV_FIXED_OTP=1234`; the backend refuses to start with that setting in production, and prod app builds have no special handling for it. Until the backend part is approved, the app's screens run against a mock in dev builds only. |
| Q3 | After a recording is imported and encrypted, delete the original from the phone's call-recorder folder? | **Yes**, after the encrypted copy is verified (hash match), so no plaintext copy stays on the phone. This can be a setting if some managers need the originals kept. |
| Q4 | How is the app installed: Play Store or private (APK / MDM)? | **Private.** Google Play restricts `READ_CALL_LOG` and "all files access", which this app needs, so a Play Store listing would likely be rejected. |
| Q5 | Which phone brands and models do agents use? | Built-in call recorders save files in different folders per brand. The plan supports Samsung, Xiaomi/Redmi/POCO, OnePlus/Oppo/Realme and Google Pixel, plus a "choose folder" fallback. A list of the actual models would let me test those. |
| Q6 | Read the phone's contacts to fill in `contactName`? | Optional: off by default and asks for permission only when enabled. |
| Q7 | Production certificate pinning approach. | Pin the server's public key (SPKI), with a backup pin. That needs certbot to renew with `--reuse-key`, which is one line in backend Phase 6. |

## Stack

- **Flutter** (stable, 3.50.x) / Dart 3.14, Material 3. Versions are pinned exactly in `pubspec.yaml`, and each package must be at least two weeks old when it's added.
- **State and navigation:** `flutter_riverpod`, `go_router`.
- **HTTP:** `dio`, with interceptors for auth refresh, retry with backoff, the offline-test switch, and certificate pinning or trust.
- **Local database:** `drift`, encrypted with **SQLCipher** (`sqlcipher_flutter_libs`). The database key is random, created on first run and kept in `flutter_secure_storage` (Android Keystore on Android, DPAPI on Windows).
- **Secrets:** `flutter_secure_storage` holds the refresh token, database key, encryption keyset handle and PIN hash. The access token is kept in memory only.
- **Android native side:** a Kotlin plugin in `android/` covering folder watching, call detection, a foreground service, and **Tink** `StreamingAead` (AES-256-GCM-HKDF) with the keyset wrapped by the Android Keystore. Background scheduling uses `workmanager`.
- **Windows test side:** `cryptography` (AES-256-GCM), `file_picker`, `connectivity_plus`, and an in-app `Timer`.
- **Tests:** `flutter_test`, `mocktail`, an in-memory drift database, and integration tests that run on Windows.

## Architecture

```
lib/
  main_dev.dart          dev entry point: may register the Windows test mode
  main_prod.dart         prod entry point: Android only, never imports lib/dev/
  app/                   theme (Acorn blue), router, app-lock gate
  core/
    platform/native_platform.dart    the NativePlatform interface (below)
    api/                 dio client, interceptors, API models (match the backend)
    db/                  drift tables + DAOs (SQLCipher)
    upload/              upload engine: queue, resume, backoff, 507 handling
    security/            PIN lock, secure storage, wipe
  features/
    auth/                login, awaiting approval, forgot password + OTP (Q2)
    recordings/          list, details, upload status, retry
    settings/            profile, logout, about; dev settings only in dev builds
  platform_android/      AndroidNativePlatform (MethodChannel to the Kotlin plugin)
  dev/                   DEV ONLY: DesktopTestPlatform, "Simulate call", offline switch
android/app/src/main/kotlin/...   the Kotlin plugin
```

### `NativePlatform`: the only boundary between shared code and the phone

```dart
abstract interface class NativePlatform {
  Stream<CapturedRecording> newRecordings();  // a call was recorded and encrypted locally
  Future<void> startBackgroundSync();         // WorkManager + foreground service / Timer
  Future<int> encryptedSize(String localId);
  Future<Uint8List> readDecryptedChunk(String localId, int index); // in memory, max 5 MiB
  Future<void> deleteLocal(String localId);
  Future<void> wipeAll();                     // files, DB, secure storage
  Future<PermissionState> permissions();
  Future<void> requestPermissions();
}
```

| Feature | AndroidNativePlatform (real) | DesktopTestPlatform (Windows, dev only) |
|---|---|---|
| New recordings | Watches the recorder folders (Q5) and matches each file to the call log (number, direction, start time, duration) | The **Simulate call** screen: pick an audio file, enter number, direction and duration. It creates a recording exactly as the real path does. |
| Encryption at rest | Tink StreamingAead, keyset wrapped by the Android Keystore | `cryptography` AES-256-GCM in 1 MiB segments. The key is in `flutter_secure_storage` (DPAPI). |
| `readDecryptedChunk` | Decrypts only the segments for that chunk, in memory | Same API, same behaviour |
| Background sync | `workmanager` (network constraint) + a foreground service while uploading | A 30-second `Timer` + `connectivity_plus` change events |
| Wipe | Deletes files, the database and secure storage | Same |

Everything else is identical shared Dart code: login, the approval screen, the PIN lock,
the drift + SQLCipher database, the dio client, chunked upload with resume, 507 handling,
and all UI.

## Backend contract (from the backend as built, Phases 2–3)

| Call | Success | Errors the app handles |
|---|---|---|
| `POST /auth/login` `{email, password, deviceId, deviceModel}` | `200 {tokenType, accessToken, accessTokenExpiresIn, refreshToken, refreshTokenExpiresAt, agent, device}` | `403 DEVICE_PENDING_APPROVAL` → awaiting-approval screen. `403 DEVICE_REVOKED {wipe:true}` → wipe. `401 INVALID_CREDENTIALS`. `429` → wait. |
| `POST /auth/refresh` `{refreshToken}` | a new pair (rotation) | `401` → log in again (a reused token kills the session) |
| `POST /auth/logout`, `GET /auth/me` | `204`, `{deviceStatus}` | `401`, `403 DEVICE_REVOKED` |
| `POST /recordings/init` `{recordingId, mimeType, fileSize, totalChunks, sha256, phoneNumber?, direction?, startTime?, durationSec?, contactName?, consentNotified?}` | `201`, or `200` on resume: `{receivedChunks, missingChunks}` | `409` (id reused with different params), `507` (server storage full) |
| `PUT /recordings/:id/chunks/:i`, octet-stream, header `X-Chunk-SHA256` | `201` stored, `200` already stored | `422` (hash mismatch → re-read and resend), `400` (size), `507` |
| `GET /recordings/:id/chunks` | `{receivedChunks, missingChunks}` | |
| `POST /recordings/:id/complete` | `{status:"UPLOADED"}` (repeatable) | `409 CHUNKS_MISSING {missing}`, `422` (whole-file hash mismatch) |
| `POST /recordings/:id/abort` | `204` | |

- **Chunk size** is exactly `5 * 1024 * 1024`, one shared constant, the same as the backend's. The maximum file size is 200 MiB.
- **Recording ids** are UUID v4, generated on the phone when the recording is captured, so a retried upload reuses the same id.
- **Mime types** allowed: `audio/mp4, audio/m4a, audio/amr, audio/mpeg, audio/aac, audio/ogg`.
- **Device id:** a random UUID created on first run and kept in secure storage. It is not ANDROID_ID, so a reinstall shows up as a new device needing approval.

## Behaviour

**Login and approval** (matches the backend README):
- Email and password with a show/hide toggle, clear inline errors and large touch targets.
- On `DEVICE_PENDING_APPROVAL`, the app shows an **"Awaiting approval"** screen. While that screen is open it keeps the credentials **in memory only**, never on disk. It retries every **30 s** and has a **"Check again"** button, which is disabled for 5 s after each tap.
- If the app is closed while waiting, the user logs in again.

**App lock:**
- A 4–6 digit PIN is set after the first login. It is hashed (PBKDF2-HMAC-SHA256, 210k iterations, random salt) and stored in secure storage.
- The lock shows on start and after 2 minutes in the background.
- After 5 wrong PINs the app waits 30 s, and the wait doubles each time. After 10 wrong PINs it logs out and wipes. Biometric unlock is optional later.

**Recordings screen:**
- A list of calls showing the contact (or "Unknown"), the masked number `07******51`, the direction icon, the duration, the date, and a status chip: *Queued · Uploading 45 % · Uploaded ✓ · Waiting for network · Server full, retrying · Failed (Retry)*.
- Pull to refresh, plus an empty state with a short explanation.
- The details screen shows the per-chunk progress and the last error, in plain language.

**Upload engine** (shared code):
- Recordings are uploaded oldest first, one at a time.
- Steps per recording: `init`, then `chunks` (resume), then `PUT` each missing chunk, then `complete`.
- Retry delays use exponential backoff with jitter, capped at 15 minutes.
- On `507` the queue pauses for 15 minutes and the UI shows "Server storage full, will retry". On `401` the app refreshes the token once, then sends the user to login.
- On `DEVICE_REVOKED` the app wipes everything and returns to login.
- The local copy is deleted only after `complete` returns UPLOADED.

**Offline test switch** (dev settings, dev builds only):
- A dio interceptor fails every request as "no network", so you can test the path: queue builds up → back online → upload resumes from the missing chunks.

## Dev vs prod builds

| | dev | prod |
|---|---|---|
| Entry point | `lib/main_dev.dart` | `lib/main_prod.dart` |
| Platforms | Android + **Windows** | Android only |
| Backend | the local docker compose stack (`https://localhost` on Windows, the laptop's LAN IP on a phone) | the production domain |
| TLS | trusts **only** the backend's dev certificate, bundled as a dev-only asset | normal system trust **plus** SPKI pinning (Q7); no user-installed CAs |
| Windows test mode, Simulate call, Offline switch | yes | **absent** |

**Build check:** `tool/check_prod_build.dart` runs in CI and in `make release`, and fails the build if any of these is true:
1. Any file under `lib/dev/`, or the dev certificate asset, can be reached through the imports of `lib/main_prod.dart`.
2. The prod `pubspec`/flavor bundles the dev certificate.
3. The built prod APK contains the strings `DesktopTestPlatform` or `Simulate call`.

Android uses product flavors (`--flavor dev|prod`). Windows has no flavors, so it uses the
entry point: `flutter run -d windows -t lib/main_dev.dart`.

## Phases (each ends with `flutter analyze`, tests, a commit and a short summary)

1. **Setup and Windows target.**
   - Create the project with `--platforms=android,windows` and enable the Windows desktop target.
   - Add the dev/prod entry points and Android flavors, the `NativePlatform` interface, a `DesktopTestPlatform` skeleton, the theme (Acorn blue placeholder), the router, the prod build check, and CI.
   - From this phase on, you can run the app on the laptop.
2. **Auth.** Login, awaiting approval (the 30 s retry and "Check again"), token storage and single-flight refresh, logout, revoked-device wipe, PIN lock, and dev trust for the local backend certificate.
3. **Local storage and capture.** drift + SQLCipher, encryption at rest on both platforms, `readDecryptedChunk`, the **Simulate call** screen, and the recordings list and details UI.
4. **Upload engine.** Chunked upload with resume, the error handling above, background sync (Timer and connectivity on Windows), the offline test switch, and an end-to-end test against the real local backend.
5. **Android native plugin.** Recorder folder watching (Q5), call-log matching, the foreground service, WorkManager, Tink, permissions onboarding, and testing on a real phone.
6. **Forgot password + OTP** (needs Q2), pinning (Q7), accessibility (TalkBack, large text) and polish.
7. **Wrap-up.** README with step-by-step "Test on laptop" and "Install on a phone" sections, release build, and a security self-review.

## README section "Test on laptop" (written in Phase 1, extended each phase)

1. Start the backend with
   `docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file <local.env> up -d --build --wait`.
   The self-signed certificate needs `localhost` and the laptop's LAN IP in its SAN.
2. Create a test user and approve the device:
   - Create the user with `docker compose exec api node dist/scripts/createUser.js …`.
   - Log in once in the app; it shows "Awaiting approval".
   - Approve the device. That's the admin endpoint once backend Phase 5 exists; until then, the documented SQL.
3. Run `C:\src\flutter\bin\flutter.bat run -d windows -t lib/main_dev.dart` (plain `flutter` once it's on PATH).
4. Unlock with the PIN, then open **Simulate call**, pick an audio file and save.
5. Turn **Offline test** on, simulate another call and watch it queue. Turn it off and check that the upload resumes from the missing chunks.
6. Check the WorkHub24 card (or the mock in backend Phase 4) and play the recording at `/r/:id` (backend Phase 5).

## Security notes

- Plaintext audio never stays on disk. Imported recordings are encrypted right away, and with Q3 the originals are deleted. Upload reads decrypt one 5 MiB chunk at a time, in memory only.
- Nothing sensitive is logged: no tokens, passwords, PINs, keys or audio, and phone numbers are masked.
- Screens holding call data use `FLAG_SECURE` on Android, which blocks screenshots and the app switcher preview.
- Release builds use obfuscation (`--obfuscate --split-debug-info`). `android:allowBackup="false"` keeps app data out of cloud backups.
