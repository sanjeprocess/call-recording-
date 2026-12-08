# PLAN — Call-Recording Sync Backend (single EC2)

## Context

An Android app records calls and uploads them in resumable chunks. This backend receives the chunks, stores the audio encrypted on an encrypted EBS volume, keeps metadata in Postgres, and creates a WorkHub24 card with a secure `/r/:id` viewer link. It runs entirely on one EC2 host (Ubuntu 24.04) under docker-compose. The only AWS services used are EBS snapshots (via DLM) and SSM. The working directory is empty, so this is a greenfield build. After approval, this plan is copied into the repo as `PLAN.md`, and `CONTRIBUTING.md` is created next.

**Decisions already confirmed with you**

- Teams: `agents.supervisorId` (nullable FK to a SUPERVISOR). A supervisor sees their own recordings and those of agents where `supervisorId = self`.
- WorkHub24 auth is pluggable through an `AuthProvider` interface with two implementations: `ApiKeyAuth` and `OAuthClientCredentials/Cognito` (token cached in memory, refreshed 60 s before expiry). `WH24_AUTH_MODE` selects which one.
- Shell access is through SSM Session Manager only. Port 22 is closed in both the security group and ufw. sshd is still hardened as defence in depth.
- Alerts go out as WorkHub24 cards (disk > 80 %, `WH24_FAILED`, backup failure), using a separate `WH24_ALERT_WORKFLOW_ID`. If WorkHub24 itself is down, the fallback is an error-level log line.

**Approved amendments (round 2)**

1. **Snapshots and key backups.** The DLM snapshot policy covers both the root volume and the `/data` volume. New `infra/backup-keys.md` explains how to export the master keys and JWT keys to an offline backup, with a prominent warning that recordings cannot be recovered without the master keys.
2. **Restore runbook** in the README: restore an EBS snapshot, then restore the pg_dump, then verify by playing one recording.
3. **Postgres data on `/data`.** The Postgres data directory is a bind mount at `/data/postgres` on the encrypted volume, not a named Docker volume.
4. **Only nginx publishes ports**, because Docker bypasses ufw. The api, worker and postgres containers have no `ports:` entries. The smoke test (`infra/smoke-check.sh`) asserts that `docker ps` shows published ports only for nginx (80, 443) and that `ss -tlnp` shows nothing else listening on 0.0.0.0 apart from loopback.
5. **Tmp chunk cleanup window is 6 hours.** The env value is `TMP_CHUNK_MAX_AGE_HOURS=6`.
6. **Chunk size is exactly 5 MiB** (`CHUNK_SIZE = 5 * 1024 * 1024`) as a single shared constant. It is used by init validation, the raw body limit, the per-index size check and the Postman script. The 200 MB cap is also expressed in MiB (`200 * 1024 * 1024`).
7. **`/health/ready` is internal only.** nginx returns 404 for it from outside; the docker healthcheck and an internal network allow-list still reach it. `/health` stays public and minimal (`{status:"ok"}`).
8. **`audit_logs.resourceId` is a plain string column**, not a foreign key, so audit rows survive when recordings are deleted.
9. **Expired recordings page (authorization-gated).** `/r/:id` and `/r/:id/audio` return 410 "Recording expired" **only** when the logged-in user would have been authorized to view that recording: they are the owner, the owner's supervisor, or an ADMIN. To make that check possible after a recording is deleted, retention keeps a minimal **tombstone** row (`deleted_recordings`: id, agentId, deletedAt — no PII, no file data). Anyone else gets the same 404 page as for unknown ids, so ids can't be probed. That includes users who aren't logged in (after login the request is re-evaluated), users who aren't the owner, a supervisor who isn't the owner's, and any unknown id. The 404 and 410 responses have identical timing paths: always one DB lookup, then the authorization check.
10. **Certbot failure alert.** A certbot renewal failure sends a WorkHub24 alert card. A wrapper script `infra/certbot-renew.sh` runs from a systemd timer, and on a non-zero exit it calls `node dist/scripts/sendAlert.js` inside the worker container.

**Stack adjustments (approved 2026-12-07)**

- **Node 24 LTS** replaces Node 20. Node 20 reached end of life on 2026-04-30; Node 24 is supported until 2028-04. The image is `node:24-bookworm-slim`.
- **ESM throughout** (`"type": "module"`, TS `module: nodenext`), because pg-boss 12 ships as ESM only. Jest runs in ESM mode (`ts-jest` `default-esm` preset with `--experimental-vm-modules`). Dependencies are injected so tests don't need ESM module mocking.
- **TypeScript 6.0.x**, because ts-jest and typescript-eslint do not support TS 7 yet. **Prisma 7.10.x** (stable) with `@prisma/adapter-pg`; Prisma 8 is still an RC. **Express 5**, which handles async errors natively.

**Remaining placeholders.** These are config only and do not block the build: `DOMAIN`, `WORKHUB24_API_BASE_URL`, `WORKHUB24_WORKFLOW_ID`, field-mapping keys, `RETENTION_DAYS` (default 90) and `ALERT_EMAIL`. They live in `config/workhub24.json` and `.env`, and I will not guess real values.

---

## Folder structure

```
/
├─ src/
│  ├─ api/               server.ts, app.ts, routes/{auth,recordings,viewer,admin,health}.ts
│  │  ├─ middleware/     authBearer, authCookie, csrf, deviceActive, rbac, rateLimits, validate(zod), errorHandler, requestId
│  │  └─ views/          viewer login + player (server-rendered template strings, escaped)
│  ├─ worker/            index.ts, jobs/{wh24Send,tmpCleanup,retention,diskCheck}.ts
│  ├─ shared/
│  │  ├─ config.ts       zod-parsed env + config file; fails fast on startup
│  │  ├─ logger.ts       pino with redact paths + phone masking serializer
│  │  ├─ db.ts           Prisma client
│  │  ├─ crypto/         envelope.ts (data-key wrap/unwrap), segmentedGcm.ts (encrypt/decrypt streams, range)
│  │  ├─ storage/        paths.ts (UUID-only path builder + containment check), disk.ts (statfs)
│  │  ├─ auth/           passwords (argon2id), jwt (RS256), refreshTokens, access (RBAC/ownership helpers)
│  │  ├─ wh24/           client.ts, authProviders/, mapping.ts
│  │  ├─ audit.ts        append-only writer
│  │  └─ queue.ts        pg-boss bootstrap + job names
│  └─ scripts/           createAdmin.ts, rotateMasterKey.ts, genJwtKeys.ts
├─ prisma/               schema.prisma, migrations/, sql/audit_append_only.sql
├─ config/workhub24.example.json
├─ tests/                unit/, integration/ (supertest + real Postgres), helpers/, fixtures/
├─ docker/               Dockerfile (multi-stage: build → runtime, targets api|worker), nginx/{nginx.conf, conf.d/app.conf, snippets/}
├─ docker-compose.yml, docker-compose.test.yml
├─ infra/                00-bootstrap.sh, 10-harden-ssh.sh, 20-firewall.sh, 30-fail2ban.sh, 40-unattended-upgrades.sh,
│                        50-mount-data-volume.sh, 60-secrets.sh, 70-certbot.sh, 80-backups.sh (pg_dump cron),
│                        90-logrotate.sh, rotate-master-key.sh, dlm-policy.json, iam-ssm-role.md, security-group.md
├─ postman/call-sync.postman_collection.json
├─ .github/workflows/ci.yml   lint, typecheck, test, npm audit --audit-level=high
├─ .env.example, README.md, SECURITY.md, CONTRIBUTING.md, PLAN.md
```

The api and worker containers share one image built from one package. Only the entrypoint differs.

## Data model (Prisma)

- **agents**: id, email (unique, lowercased), passwordHash, role `AGENT|SUPERVISOR|ADMIN`, isActive, failedLoginCount, lockedUntil, **supervisorId?**, displayName, timestamps.
- **devices**: id, agentId, deviceId (client-supplied, unique per agent), model, **kind `MOBILE|WEB`**, status `PENDING_APPROVAL|ACTIVE|REVOKED`, lastSeenAt, approvedBy?, timestamps.
- **refresh_tokens**: id, familyId, tokenHash (SHA-256, unique), deviceId FK, expiresAt, revokedAt?, replacedById?, createdAt.
- **recordings**: all spec columns, plus **uploadedChunks** (tracked on disk; DB holds `receivedCount` only for status), **keyId** (which master key wrapped the data key), **mimeType**, **contactName?**. Indexes on (agentId, createdAt), status, deleteAfter.
- **audit_logs**: id, actorId?, action (enum), resourceId?, ip, userAgent, metadata JSONB (no PII), createdAt. **Append-only is enforced in Postgres**: the app DB role has only INSERT/SELECT on this table, and a trigger rejects UPDATE/DELETE. A separate migrator role owns the schema.
- pg-boss creates its own schema (`pgboss`).

## Key design choices to flag

1. **Encryption format is segmented AES-256-GCM.** A single GCM stream over the whole file cannot be authenticated before plaintext is released, and it cannot seek for HTTP Range requests. I will therefore encrypt the plaintext in 64 KiB segments. Each segment has nonce = 8-byte random prefix ‖ 4-byte counter, and the AAD = recordingId ‖ segment index ‖ final-flag. This stops reordering, truncation and file swapping. Range requests decrypt only the segments they need, and no plaintext is released unverified. The file header carries magic, version, keyId and nonce prefix. DB `iv` holds the nonce prefix and `authTag` holds the final segment's tag, used as an integrity anchor.
2. **Envelope encryption.** Each file gets a random 32-byte data key. That key is wrapped with AES-256-GCM under the master key, identified by `keyId`. Master keys live at `/etc/call-sync/keys/<keyId>.key`, and `master.key` points to the current one. The rotation script re-wraps the data keys only, never the files, in batched transactions, then retires the old key.
3. **Master key permissions.** The host file is mode 0600. Containers run as non-root uid 10001, so the file is owned by a no-login, no-shell system user `callsync` (uid 10001) rather than root. It is bind-mounted read-only to `/run/secrets/master.key`. No other host user can read it. `/etc/call-sync/.env` stays root:root 0600 and is read by docker compose (`env_file`).
4. **Viewer sessions and SameSite=Strict.** A WorkHub24 → `/r/:id` click is a cross-site navigation, so Strict cookies are not sent on it. `/r/:id` therefore first returns a tiny same-origin bounce page that re-requests itself. The request is then same-site, the cookies arrive, and the page renders (or the login page is shown). The CSRF token uses a double-submit pattern with an HMAC-bound token on every POST (login, logout).
5. **Web logins and device binding.** Viewer and admin web logins create a `kind=WEB` device row tied to the session. These rows are auto-ACTIVE, but only for SUPERVISOR/ADMIN, and the login is audited. MOBILE devices of every role start `PENDING_APPROVAL`. Every authenticated request still checks that the device is ACTIVE. Revocation kills all of a device's refresh families, and access tokens fail on their next request through a `devices.status` lookup with a ~5 s in-process cache. A revoked mobile device gets `403 {code:"DEVICE_REVOKED", wipe:true}`.
6. **Rate limits** use express-rate-limit with its memory store. That is fine because there is exactly one api process. nginx applies a coarser `limit_req` in front.
7. **No duplicate WorkHub24 cards.**
   - There is one pg-boss job per recording (`singletonKey=recordingId`).
   - The worker takes a row lock (`SELECT … FOR UPDATE SKIP LOCKED`) and exits if `wh24CardId` is already set.
   - The recordingId is written into a WorkHub24 card field. If the API supports search, the worker looks it up before creating a card (config `WH24_DEDUP_LOOKUP`), which covers a crash between card creation and saving `wh24CardId`.
8. **Retries are custom rather than pg-boss's built-in ones**, for deterministic tests. The delay is `min(cap, base·2^n)` with full jitter, and a retry is rescheduled with `startAfter`. After the 8th failure the status becomes `WH24_FAILED`, `lastError` is saved (sanitised) and an alert card is sent. Admin retry resets `retryCount` and re-enqueues.

## Phases (each one ends with lint, tsc --noEmit, jest, then a commit)

**Phase 1 — Setup.** `git init`, package.json with pinned exact versions, tsconfig strict, eslint and prettier, the zod config loader, pino logger with redaction, Prisma schema plus the initial migration and the append-only SQL, `/health` (liveness) and `/health/ready` (DB + disk), Dockerfile, docker-compose (with internal network, `read_only`, `tmpfs /tmp`, `cap_drop: ALL`, `no-new-privileges`, healthchecks, `restart: unless-stopped`, and postgres with no published port), `.env.example`, the CI workflow, and CONTRIBUTING.md.

**Phase 2 — Auth.** argon2id hashing; lockout after 5 failures for 15 min, with a dummy hash compared for unknown emails to equalise timing; RS256 JWT (access 15 m, carrying sub/role/deviceId/sid); refresh-token rotation with SHA-256 hashing and family revocation on reuse; logout; device registration; the `requireAuth → requireActiveDevice → requireRole` chain; the `canAccessRecording(actor, rec)` ownership helper; the createAdmin and genJwtKeys scripts; and the login rate limit (5/min keyed on IP+email).

**Phase 3 — Upload and storage.**

- **init:** idempotent on recordingId, rejects the request if the same id is reused with different params, checks the mime allowlist, enforces ≤ 200 MB, requires `totalChunks == ceil(size/5MB)`, returns 507 when the disk is below 10 % free, and checks the owner.
- **chunk PUT:** uses `express.raw` with a 5 MB limit, verifies `X-Chunk-SHA256`, writes atomically (`.tmp` then rename), treats an existing chunk as a no-op, and enforces the expected size for each chunk index.
- **GET chunks, abort and status.**
- **complete:** streams the assembled chunks through a sha256 hasher and the segmented-GCM encryptor into `{agentId}/{yyyy}/{mm}/{id}.enc.tmp`. It then verifies the hash and size and renames the file into place. On a mismatch it deletes the file and returns 422. It also cleans up tmp chunks and, in a single transaction, sets the status to UPLOADED and enqueues the job.
- The path builder accepts only validated UUIDs (lowercase or uppercase) and asserts that the resolved path stays under `DATA_DIR`.

**Phase 4 — Worker.** pg-boss consumer, the WorkHub24 client with pluggable auth, field mapping from config, the optional attachment flag (default OFF; decrypts as a stream into the multipart upload, never to disk), retries with backoff, and statuses `SENT_TO_WH24 → DONE`. Tests run against a nock-mocked WorkHub24.

**Phase 5 — Viewer, admin and jobs.**

- **Viewer:** login form, `/r/:id` page with escaped output and a strict CSP (no inline script except a nonce'd bounce), and `/r/:id/audio` with Range support (206, single range, 416 on bad ranges). Every play is audited.
- **Admin endpoints:** as specified, with paginated, zod-validated queries.
- **Jobs:** tmp cleanup (every 30 min, folders older than 6 h), retention (daily: deletes the file and the DB row and writes an audit entry), and the disk check (every 15 min).

**Phase 6 — Infra.**

- **Host scripts:** the `/infra` scripts listed above, run idempotently with `set -euo pipefail`.
- **Firewall:** ufw allows only 80 and 443. fail2ban covers sshd and nginx (`limit_req`, 4xx scans).
- **nginx:** TLS 1.2/1.3 with the Mozilla intermediate ciphers, HSTS, `server_tokens off`, `client_max_body_size 6m` and `limit_req` zones. A certbot webroot with a deploy hook reloads nginx.
- **Backups and logs:** nightly `pg_dump -Fc` to `/data/backups` with 7-day pruning, logrotate, and Docker json-file log size caps.
- **AWS setup docs:** DLM policy JSON plus CLI and console steps (daily, keep 14), and the SSM IAM role.

**Phase 7 — Wrap-up.** Fill test gaps, add the Postman collection (with env variables and a pre-request script that hashes chunks), write the README (step-by-step EC2 deployment), and finish with a security self-review and SECURITY.md (control → file/line).

## Security controls → where they live (summary)

| Control                                             | Location                                                                    |
| --------------------------------------------------- | --------------------------------------------------------------------------- |
| argon2id, lockout, timing-safe login                | `shared/auth/passwords.ts`, `routes/auth.ts`                                |
| RS256 JWT, refresh rotation and reuse detection     | `shared/auth/jwt.ts`, `shared/auth/refreshTokens.ts`                        |
| Device binding, RBAC, IDOR protection               | `middleware/deviceActive.ts`, `middleware/rbac.ts`, `shared/auth/access.ts` |
| Cookies and CSRF                                    | `middleware/authCookie.ts`, `middleware/csrf.ts`                            |
| helmet, HSTS, CORS allowlist, body limits           | `api/app.ts`, nginx `app.conf`                                              |
| zod `.strict()` on body, params and query           | `middleware/validate.ts`, per-route schemas                                 |
| Generic errors, no stack traces                     | `middleware/errorHandler.ts`                                                |
| Path safety                                         | `shared/storage/paths.ts`                                                   |
| Envelope and segmented GCM encryption, key rotation | `shared/crypto/*`, `scripts/rotateMasterKey.ts`                             |
| Log redaction and phone masking                     | `shared/logger.ts`                                                          |
| Append-only audit log                               | `shared/audit.ts`, `prisma/sql/audit_append_only.sql`                       |
| Host hardening                                      | `infra/*`, `docker-compose.yml`, `docker/nginx/*`                           |
| Supply chain                                        | `ci.yml` (npm audit, `npm ci`), exact-pinned versions                       |

## Verification

- **Every phase:** `npm run lint && npm run typecheck && npm test`. Integration tests use `docker-compose.test.yml` (Postgres 16 on tmpfs) with a temp `DATA_DIR` and a test master key.
- **Required tests:**
  - **Auth:** lockout; refresh rotation; reuse revokes the family; a revoked device is rejected.
  - **IDOR:** agent A cannot reach B's recording through status, chunks, complete, `/r` or audio.
  - **Upload:** idempotent init and chunk; resume; chunk hash mismatch; full-file mismatch → 422; bad mime; low disk → 507 (statfs mocked).
  - **Crypto:** round-trip, range decrypt, tampered byte, truncated file, swapped file → auth failure.
  - **Worker:** backoff schedule, 8 attempts → `WH24_FAILED`, a second run makes no duplicate card.
  - **Path traversal:** `../`, encoded `%2e%2e`, non-UUID ids → 400.
- **End-to-end smoke:**
  1. `docker compose up` locally with a self-signed cert.
  2. Use the Postman collection to log in, approve the device, upload chunks, complete, and confirm the mock WorkHub24 receives a card.
  3. Open `/r/:id` in a browser, play the audio and seek.
- **On EC2:** follow the README, then check SSL Labs (A or better), `ufw status`, and that `ss -tlnp` shows only 80 and 443 exposed.

## Prerequisites on your machine

Node 24 LTS, Docker Desktop (needed for the Postgres integration tests) and Git.
