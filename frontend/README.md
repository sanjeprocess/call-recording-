# Call Sync (Flutter app)

The app records calls, encrypts them on the phone, and uploads them to the call-sync backend.
The design is in [ARCHITECTURE.md](ARCHITECTURE.md), and the plan and open decisions are in
[PLAN.md](PLAN.md).

## Test on laptop (Windows test mode)

Everything except the real phone features runs on Windows. Calls are simulated.

**One-time setup**

1. Turn on **Windows Developer Mode**, which Flutter needs to build Windows plugins:
   `start ms-settings:developers`, then switch **Developer Mode** on.
2. Flutter is at `C:\src\flutter\bin\flutter.bat` (plain `flutter` once it is on PATH).
3. Nothing else: the run scripts below fetch the packages themselves.

**1. Start the backend** (from the `backend` folder next to this one):

```
docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file <local.env> up -d --build --wait
```

The app trusts only this backend's self-signed certificate, which is copied to
`assets/dev/dev_server_cert.pem`. If you make a new certificate, copy it there again. Its SAN must
include `localhost`, plus your laptop's LAN IP if you will test on a phone.

**2. Create a test agent and an admin.** The password is typed on stdin, never on the command line:

```
docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file <local.env> exec -T api node dist/scripts/createUser.js --email agent@example.test --name "Test Agent" --role AGENT
docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file <local.env> exec -T api node dist/scripts/createUser.js --email admin@example.test --name "Admin" --role ADMIN
```

**3. Run the app.** Double-click one of these in the `frontend` folder (they work from any
folder):

- `run-windows.bat`: debug mode, with hot reload (press `r` in the console after a code
  change). Slower.
- `run-windows-fast.bat`: release mode, fast and smooth. Use it to judge speed.

The command they run, if you prefer typing it **inside the `frontend` folder**:

```
C:\src\flutter\bin\flutter.bat run -d windows --flavor dev -t lib/main_dev.dart
```

> "Target file lib/main_dev.dart not found" means the command ran from the wrong folder (for
> example `C:\src\flutter`). Run it from `frontend`, or just use the scripts.

**4. Sign in and approve the device.** Sign in as the agent. The app shows **Awaiting approval**.
Approve the device as the admin, using the admin API (or Postman):

```
POST https://localhost/auth/web/login      {email, password, deviceId: "admin-tool", deviceModel: "curl"}
GET  https://localhost/admin/devices?status=PENDING_APPROVAL   (Authorization: Bearer <accessToken>)
POST https://localhost/admin/devices/<id>/approve
```

Within 30 seconds, or straight away with **Check again**, the app opens.

**5. Make a call.**

- Open **Dialer**, type a number and press the green button. You'll see the live call screen
  with **REC** and the sound wave.
- Press the red button to hang up. The recording appears under **Calls** and uploads by itself.
- For an incoming call, use **Settings › Developer › Simulate incoming**.
- To use your own audio file instead of the built-in sample, use **Audio used for simulated
  calls**.

**6. Test offline and resume.** Turn on **Settings › Developer › Offline test**, make a call, and
watch it say *Waiting for network*. Turn the switch off; the upload resumes from the chunks the
server already has.

**7. Check the server side.** The worker creates the WorkHub24 card (locally the mock in
`docker-compose.local.yml`). Sign in as a supervisor or admin at
`https://localhost/r/<recording id>` and play the recording.

## Tests

```
C:\src\flutter\bin\flutter.bat analyze
C:\src\flutter\bin\flutter.bat test                         # unit + widget tests (fake backend)
C:\src\flutter\bin\dart.bat run tool/check_prod_build.dart  # prod must not contain the test mode
```

End-to-end against the real local backend (needs a test agent and admin): set `CALLSYNC_E2E=1`,
`CALLSYNC_AGENT_EMAIL`, `CALLSYNC_AGENT_PASSWORD`, `CALLSYNC_ADMIN_EMAIL` and
`CALLSYNC_ADMIN_PASSWORD`, then run `flutter test test/e2e`.

## Android

```
flutter run -d <phone> --flavor dev -t lib/main_dev.dart --dart-define=API_BASE_URL=https://<laptop-LAN-ip>
flutter build apk --flavor prod -t lib/main_prod.dart --dart-define=API_BASE_URL=https://<server>
dart run tool/check_prod_build.dart build/app/outputs/flutter-apk/app-prod-release.apk
```

- The phone's own dialer must have **auto-record calls** switched on. Android does not let other
  apps capture call audio.
- The recorder-folder watcher (which picks up the finished recording on a real phone) is PLAN
  phase 5. Until then, Android shows the live call screen, but recordings come only from the
  Windows test mode.

### Device approval

- Logging in on a new phone returns `DEVICE_PENDING_APPROVAL`, and the app shows **Awaiting
  approval**.
- While that screen is open, the app keeps the email and password **in memory only**, never on
  disk.
- It retries every 30 s, and **Check again** retries straight away.
- If the app is closed, the user signs in again.
- A revoked phone (`DEVICE_REVOKED`) is wiped: its recordings, local cache and session are erased.
