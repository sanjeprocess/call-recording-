# call-sync backend

Backend for the call-recording Android app: chunked, resumable uploads; encrypted storage;
WorkHub24 cards with a secure `/r/:id` viewer link. Single EC2 host, docker-compose.

- Design: [PLAN.md](PLAN.md)
- Working rules for contributors: [CONTRIBUTING.md](../CONTRIBUTING.md)

> The full deployment guide, restore runbook and Postman walkthrough are added in Phase 7.

## Android app notes

### Device approval (optional)

By default (`REQUIRE_DEVICE_APPROVAL=false`), a new phone can upload straight after sign-in. Every
device is still audited and can be revoked; to block a person completely, deactivate their
account. With `REQUIRE_DEVICE_APPROVAL=true`, every new phone must be approved by an admin first,
and the following applies.

### Incoming calls

Outgoing calls placed from the app are always recorded. **Incoming calls are recorded only when
the user presses Record call** on the call screen, either while it rings or after answering.
Calls without it are not kept or uploaded.

- Logging in on a phone the server has not seen before returns
  `403 {"error":{"code":"DEVICE_PENDING_APPROVAL"}}`. **No tokens are issued** until an admin
  approves the device.
- The app then shows an **"Awaiting approval"** screen:
  - It keeps the email and password **in memory only** while that screen is open. They are
    never written to disk, shared preferences, the keystore or logs.
  - It retries the login automatically **every 30 seconds**.
  - It has a **"Check again"** button that retries immediately.
  - When the login succeeds (device approved), the credentials are dropped from memory and the
    app continues with the normal access and refresh tokens.
- If the app is closed or killed while waiting, the in-memory credentials are gone and the user
  simply logs in again. That second login lands on the same pending device record, not a new
  one.
- A device that is revoked later gets `403 {"error":{"code":"DEVICE_REVOKED","wipe":true}}`. The
  app must then delete its local recordings, database and stored tokens.
- Respect the login rate limit (5 attempts per minute per IP and email). The 30-second retry stays
  well inside it, so the "Check again" button should be disabled for a few seconds after each tap.
