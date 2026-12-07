-- Security hardening that Prisma cannot express in schema.prisma.
-- Requires the least-privilege role "callsync_app" (created by docker/postgres/init/01-app-role.sh).

-- 1. audit_logs is append-only, enforced in the database itself.
CREATE OR REPLACE FUNCTION audit_logs_block_modify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER audit_logs_no_update_delete
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_block_modify();

CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_block_modify();

-- 2. Defence-in-depth data constraints (mirror zod validation).
ALTER TABLE "recordings"
  ADD CONSTRAINT "recordings_file_size_chk"    CHECK ("fileSize" > 0 AND "fileSize" <= 209715200),
  ADD CONSTRAINT "recordings_total_chunks_chk" CHECK ("totalChunks" BETWEEN 1 AND 40),
  ADD CONSTRAINT "recordings_sha256_chk"       CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "recordings_duration_chk"     CHECK ("durationSec" IS NULL OR "durationSec" >= 0),
  ADD CONSTRAINT "recordings_retry_chk"        CHECK ("retryCount" >= 0);

ALTER TABLE "agents"
  ADD CONSTRAINT "agents_email_lower_chk" CHECK ("email" = lower("email")),
  ADD CONSTRAINT "agents_not_own_supervisor_chk" CHECK ("supervisorId" IS NULL OR "supervisorId" <> "id");

-- 3. Least-privilege grants for the application role.
GRANT USAGE ON SCHEMA public TO callsync_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON "agents", "devices", "refresh_tokens", "recordings", "deleted_recordings"
  TO callsync_app;
GRANT SELECT, INSERT ON "audit_logs" TO callsync_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "audit_logs" FROM callsync_app;
