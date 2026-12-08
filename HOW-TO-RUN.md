# How to run it on your laptop

Every script here can be double-clicked in File Explorer, or run from any folder.

## One-time setup (only the first time)

1. **Install and open Docker Desktop.** It is already installed on this laptop.
2. **Turn on Windows Developer Mode** (Flutter needs it to build Windows apps):
   Start → type **Developer settings** → switch **Developer Mode** to **On**.
   (`frontend\run-windows.bat` opens this page for you if it is off.)

## Part 1: start the backend (server)

**Step 1.** Double-click `backend\dev\start.bat`.

- It starts Docker Desktop if needed, and the first time it creates your private local settings
  in `%USERPROFILE%\.callsync-dev`.
- Then it builds and starts the server. The first run takes a few minutes.
- When you see **Backend is running**, it's ready.
- Check it: open <https://localhost/health> in a browser. The browser warns about the
  certificate once (it's a local test certificate); continue, and you should see `{"status":"ok"}`.

**Step 2.** Create two users. Double-click `backend\dev\create-user.bat` twice:

| | Email (example) | Role |
|---|---|---|
| 1st run | `admin@test.local` | `ADMIN` |
| 2nd run | `agent@test.local` | `AGENT` |

Type a password of **at least 12 characters**. The typing is hidden; that's normal.

## Part 2: start the app (frontend)

You can run the app in **Chrome** (easiest, no Developer Mode needed) or as a **Windows app**.

**Option A: in Chrome.** Double-click `frontend\build-web.bat`.

- The first build takes about 3 minutes. Then Chrome opens **https://localhost/app/**.
- Accept the local certificate warning once (*Advanced → Proceed to localhost*).
- The app opens in phone view. Use the mouse as your finger.
- After changing code, run `build-web.bat` again and press Ctrl+F5.
- In the browser, recordings are kept in memory until they're uploaded, and a page reload
  clears ones that aren't uploaded yet. Your sign-in is kept.

**Option A2: on your Android phone (same Wi-Fi as the laptop).**

1. Run `frontend\build-web.bat` once, as in option A.
2. Double-click `backend\dev\allow-phone.bat`. It shows an address like
   `https://192.168.1.7/app/`.
3. On the phone, open **Chrome** at that address. Tap **Advanced → Proceed** once.
4. Sign in.

If the laptop's Wi-Fi address changes, run `allow-phone.bat` again. If the phone can't load the
page, check that both devices are on the same Wi-Fi network.

This is the browser test mode on the phone: calls are simulated, as on the laptop. The installed
Android app, which places real calls, is a separate build.

**Option B: as a Windows app** (needs Developer Mode, one-time setup step 2).

**Step 3.** Double-click `frontend\run-windows-fast.bat`. (Use `run-windows.bat` instead if you
want hot reload while changing code.)
The first build takes a few minutes; then the app window opens.

The app opens in **phone view**: a phone-shaped window showing the app at a real phone
screen size (390 × 844) with a status bar, sized to fit your screen. Use the mouse like a
finger: click to tap, and drag to scroll or pull down to refresh. For a normal desktop window,
run `run-windows.bat --dart-define=PHONE_VIEW=false`.

**Step 4.** In the app, sign in as the **agent** (`agent@test.local`). You go straight in: new
devices don't need an admin's approval.

**Step 5 (only if approval is switched on).** With `REQUIRE_DEVICE_APPROVAL=true` in
`%USERPROFILE%\.callsync-dev\local.env` (then run `start.bat` again), a new device shows
**Awaiting approval**. Double-click `backend\dev\approve-device.bat`, sign in as the **admin**
and type `all`.

## Part 3: try it

**Step 6. Outgoing call:** open the **Dialer** tab, type a number, and press the green button.

- The live call screen shows **REC** and the moving sound wave.
- Press the red button to hang up.
- On **Calls** you'll see "Saving recording…", then the call with **Uploaded ✓**.

**Step 7. Incoming call:** open **Settings → Developer → Simulate incoming**. The call screen
opens by itself and shows **Record call**.

- Incoming calls are recorded **only if you press Record call**, either while it rings or after
  you answer. Then you see **REC** and the sound wave.
- If you don't press it, the call isn't recorded or uploaded.
- Outgoing calls from the Dialer are always recorded.

**Step 8. Offline and resume:**

1. Switch on **Settings → Developer → Offline test**, then make a call. It shows *Waiting for
   network*.
2. Switch it off. The upload continues by itself.

**Step 9. Listen on the server:** sign in at <https://localhost/viewer/login> as the **admin**.
Then open `https://localhost/r/<recording id>` and press play.

- To find the recording id, run `approve-device.bat`, or check the admin API:
  `GET /admin/recordings`.
- The WorkHub24 card link uses the same `/r/` address.

## Stopping and resetting

| Task | Do this |
|---|---|
| Stop the app | Close its window (or press `q` in its console). |
| Stop the backend | Double-click `backend\dev\stop.bat`. Your test data is kept. |
| Start from scratch | Double-click `backend\dev\reset-local.bat`. This erases all local test data. |

## If something goes wrong

| You see | Fix |
|---|---|
| `Target file "lib/main_dev.dart" not found` | You ran Flutter in the wrong folder. Use `frontend\run-windows.bat`. |
| "Please enable Developer Mode" | One-time setup, step 2. |
| App says "Cannot reach the server" | Start the backend (step 1) and check <https://localhost/health>. |
| App stays on "Awaiting approval" | Approval is switched on: run `approve-device.bat` (step 5). |
| Upload says "Server storage full" | Free some space on C: (the server needs at least 10% free). |
