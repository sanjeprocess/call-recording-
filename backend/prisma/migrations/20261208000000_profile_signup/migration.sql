-- Self sign-up and agent profiles (phone numbers + photo).

ALTER TYPE "AuditAction" ADD VALUE 'ACCOUNT_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'PROFILE_UPDATED';

ALTER TABLE "agents"
  ADD COLUMN "phoneNumbers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "avatar" BYTEA,
  ADD COLUMN "avatarMime" TEXT;

-- Defence in depth (mirrors zod validation). callsync_app already has
-- SELECT/INSERT/UPDATE on "agents" (20261207000100_security); no new grants needed.
ALTER TABLE "agents"
  ADD CONSTRAINT "agents_phone_numbers_chk" CHECK (cardinality("phoneNumbers") <= 3),
  ADD CONSTRAINT "agents_avatar_size_chk" CHECK ("avatar" IS NULL OR octet_length("avatar") <= 307200),
  ADD CONSTRAINT "agents_avatar_mime_chk" CHECK ("avatarMime" IS NULL OR "avatarMime" IN ('image/png', 'image/jpeg')),
  ADD CONSTRAINT "agents_avatar_pair_chk" CHECK (("avatar" IS NULL) = ("avatarMime" IS NULL));
