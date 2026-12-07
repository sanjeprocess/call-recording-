# Architecture

```
Phone (Flutter app)
  Dialer ──▶ Watcher ──▶ Encrypt ──▶ Local cache ──▶ Sync engine ──▶ EC2 server ──▶ WorkHub24
 (records)  (new file)  AES-256-GCM  files + SQLCipher  waits for net,   nginx, API,    card + play link
                                                        resumes           /data
```

## Layers (MVC, feature-first)

| Layer | What it holds | Where |
|---|---|---|
| **View** | Widgets only. They read state and call controller methods; no logic. | `lib/features/*/*_view.dart` |
| **Controller** | Riverpod `Notifier`s. They hold screen state and talk to the model layer. | `lib/features/*/*_controller.dart` |
| **Model** | Data classes and repositories (local database, API). | `lib/features/recordings/recording*.dart`, `lib/core/api/` |
| **Core services** | Shared by all features: crypto, storage, API client, capture and sync. | `lib/core/` |
| **Platform** | The only phone-specific boundary (`NativePlatform`). | `lib/core/platform/`, `lib/platform_android/`, `lib/dev/` |
| **App** | Wiring (`AppServices`), router, theme, start-up. | `lib/app/` |

Dependencies point one way: View → Controller → Model/Core → Platform. The views never touch the
database, HTTP or files.

```
lib/
  main_dev.dart            dev: Android (dev flavor) + Windows test mode
  main_prod.dart           prod: Android only, never reaches lib/dev/
  app/                     services.dart (DI), router.dart, theme.dart, home_shell.dart, bootstrap.dart
  core/
    api/                   api_client (dio: trust, auth, refresh, offline switch), backend_api, session
    crypto/file_cipher     AES-256-GCM in 1 MiB segments (encryption at rest)
    storage/               vault (secure storage), local_database (SQLCipher)
    sync/                  capture_service (Watcher -> Encrypt -> Cache), sync_engine (Cache -> server)
    platform/              NativePlatform interface
  features/
    auth/                  login, awaiting approval            (controller + views)
    dialer/                dialer keypad, live call + waveform (controller + views)
    recordings/            model, repository, list + details   (controller + views)
    settings/              account, sync, sign out
  platform_android/        AndroidNativePlatform -> Kotlin (MainActivity.kt)
  dev/                     DesktopTestPlatform, developer tools (dev builds only)
```

## The pipeline

1. **Dialer:** you type a number in the app. `placeCall` hands it to the phone's own dialer.
   Android 10+ does not let ordinary apps capture call audio, so the system dialer records the call
   (its auto-record setting must be on).
2. **Call state:** `TelephonyManager` reports ringing, active and ended, for incoming and outgoing
   calls. The app switches to the live call screen by itself, with a red REC badge, a sound-wave
   animation and a timer.
3. **Watcher:** when the call ends, the recording file is found (Android: the recorder-folder
   watcher, PLAN phase 5; Windows test mode: a simulated file).
4. **Encrypt:** `CaptureService` encrypts it at once into the cache with AES-256-GCM and deletes
   the plaintext source.
5. **Local cache:** the encrypted `.enc` file plus a row in the **SQLCipher** database. Both keys
   are random, 256-bit, and kept in secure storage (Android Keystore, Windows DPAPI).
6. **Sync engine:** runs every 30 s, whenever the network comes back, after each call, and on
   "Sync now". For each recording, oldest first:
   - It calls `init`; the server answers with the chunks it already has, so resuming is automatic.
   - It sends each missing 5 MiB chunk, decrypted in memory only and verified with SHA-256.
   - It calls `complete`. The local copy is deleted only after the server confirms.
   - No network: "Waiting for network". 507: the queue pauses 15 min. 5xx/429: backoff.
     Revoked phone: everything is wiped.
7. **Server → WorkHub24:** the backend stores the file encrypted and creates the card with the
   `/r/:id` play link.

## Dev vs prod

- `main_prod.dart` can't reach `lib/dev/`. `tool/check_prod_build.dart` (also run as a unit test)
  fails the build if it can, and can scan a built APK.
- The dev assets (the local server's certificate and the sample call) are in the `dev` flavor only.
- Dev builds trust only the local backend's certificate. Prod builds use normal trust; SPKI
  pinning comes later (PLAN Q7).
