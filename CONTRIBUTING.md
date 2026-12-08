# CONTRIBUTING — call-sync (backend + Flutter app)

One repo, two projects:

- `backend/`: Node/TypeScript API, worker and infrastructure. The design is in `backend/PLAN.md`;
  the security controls are listed in `backend/SECURITY.md`. **Run every backend command
  (npm, docker compose) from `backend/`.**
- `frontend/`: the Flutter app (Android, plus a Windows test mode). See `frontend/PLAN.md`,
  `frontend/ARCHITECTURE.md` and `frontend/README.md`. **Run Flutter commands from
  `frontend/`.** Flutter lives at `C:\src\flutter\bin\flutter.bat` until it is on PATH; the
  `frontend/run-windows*.bat` scripts handle that. Material comes from `package:material_ui`.
  Heavy crypto runs in background isolates; never do file crypto on the UI isolate.

The rules below apply to the backend. The app follows the same spirit: no secrets in code,
no logging of tokens or audio, phone numbers masked, and prod must not contain the test mode
(`dart run tool/check_prod_build.dart`).

## Stack

- Node 24 LTS, TypeScript 6 (strict), ESM (`"type": "module"`; relative imports end in `.js`)
- Express 5, zod 4, pino, helmet, express-rate-limit, argon2, jsonwebtoken (RS256)
- PostgreSQL 16 + Prisma 7 (`@prisma/adapter-pg`), pg-boss 12 (queue in Postgres)
- Node `crypto` for AES-256-GCM (segmented, envelope-encrypted)
- Jest 30 (ESM, ts-jest) + supertest
- docker-compose: nginx, api, worker, postgres — single EC2, Ubuntu 24.04

## Commands

| Task                     | Command                                                                                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install                  | `npm ci`                                                                                                                                                        |
| Lint                     | `npm run lint`                                                                                                                                                  |
| Type-check               | `npm run typecheck`                                                                                                                                             |
| Unit tests               | `npm run test:unit`                                                                                                                                             |
| All tests (needs Docker) | `npm run test:db:up && npm test && npm run test:db:down`                                                                                                        |
| Generate Prisma client   | `npm run prisma:generate`                                                                                                                                       |
| New migration (dev)      | `npx prisma migrate dev --name <name>`                                                                                                                          |
| Build                    | `npm run build`                                                                                                                                                 |
| Run locally (smoke)      | `docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file <local.env> up -d --build --wait` (self-signed cert in `CERTS_DIR/live/<DOMAIN>/`) |

## Workflow rules

- Work phase by phase as laid out in PLAN.md. Every phase ends with lint, typecheck and tests all green, then a git commit.
- Ask instead of guessing when a requirement is unclear. Never invent WorkHub24 field keys, URLs or credentials.
- Pin dependency versions exactly (`--save-exact`). Add a package only when the code uses it.

## Security rules (non-negotiable)

- **Secrets:** never hardcode them or commit them. Config comes from env, validated by zod in `src/shared/config.ts`, plus files under `/etc/call-sync/`. `.env.example` holds placeholders only.
- **Logging:** never log tokens, passwords, keys, cookies, Authorization headers or audio bytes. Phone numbers are always masked (`07******51`) by `maskPhone` / the logger serializers.
- **File paths:** never build one from client input. Use only the helpers in `src/shared/storage/paths.ts`, which accept only validated UUIDs and assert the resolved path stays inside `DATA_DIR`.
- **Input validation:** every route handler is wrapped in `handle({ body, params, query }, fn)` from `src/api/validate.ts`. It validates each part against a zod `.strict()` schema; omitted parts must be empty.
- **Database privileges:** the app connects as `callsync_app` (least privilege). Any migration that creates a table must also `GRANT` the minimum privileges to `callsync_app`.
- **Authorization:** every `:id` route calls `canAccessRecording` (ownership/RBAC) before doing anything else.
- **Errors:** clients get generic messages and an error code only. No stack traces or internal details in production responses.
- **Decrypted audio** never touches disk; it is streamed only.
- **audit_logs** is append-only. Never UPDATE or DELETE it from application code.
- **Responses that reveal whether an id exists:** unknown and unauthorized ids get the same 404. A 410 "expired" goes only to users who would have been authorized.
- **Containers:** non-root, read-only root filesystem, `cap_drop: ALL`. Only nginx publishes ports.
- **Chunk size** is the single constant `CHUNK_SIZE = 5 * 1024 * 1024` from `src/shared/constants.ts`.
