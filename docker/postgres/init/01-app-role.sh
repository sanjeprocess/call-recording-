#!/bin/bash
# Runs once, on first initialisation of the Postgres data directory.
# Creates the least-privilege application role. Table grants are applied by
# Prisma migrations (prisma/migrations/*_security).
set -euo pipefail
: "${APP_DB_PASSWORD:?APP_DB_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_pw="$APP_DB_PASSWORD" <<'EOSQL'
CREATE ROLE callsync_app LOGIN PASSWORD :'app_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 50;
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO callsync_app', current_database()) \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
EOSQL
