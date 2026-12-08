#!/usr/bin/env bash
# LOCAL TESTING ONLY. Creates everything the local docker stack needs, once, in
#   %USERPROFILE%\.callsync-dev   (outside the repo; never committed)
# - local.env with random database passwords
# - JWT signing key, master encryption key, WorkHub24 mock credentials + config
# - self-signed HTTPS certificate for localhost (copied to frontend/assets/dev/ so the
#   app trusts it) and one for the WorkHub24 mock
# Safe to run again: it does nothing if the folder already exists.
set -euo pipefail
export MSYS_NO_PATHCONV=1

HOME_WIN="$(cygpath -m "$USERPROFILE")"
D="$HOME_WIN/.callsync-dev"
HERE="$(cd "$(dirname "$0")" && pwd -W)"
FRONTEND_CERT="$HERE/../../frontend/assets/dev/dev_server_cert.pem"

if [ -f "$D/local.env" ]; then
  echo "Local setup already exists: $D"
  exit 0
fi

echo "Creating local setup in $D ..."
mkdir -p "$D/secrets/keys" "$D/secrets/wh24" "$D/certs/live/localhost" "$D/certs/wh24-mock" "$D/acme" "$D/logs/nginx"

# Signing key (RS256) and master encryption key.
node -e "const c=require('crypto');require('fs').writeFileSync(process.argv[1],c.generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({type:'pkcs8',format:'pem'}))" "$D/secrets/jwt_private.pem"
openssl rand -base64 32 > "$D/secrets/keys/k-local-1.key"

# HTTPS certificate for https://localhost (also valid for 127.0.0.1).
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
  -keyout "$D/certs/live/localhost/privkey.pem" -out "$D/certs/live/localhost/fullchain.pem" 2>/dev/null
cp "$D/certs/live/localhost/fullchain.pem" "$FRONTEND_CERT"

# WorkHub24 mock (only the worker trusts this certificate).
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=wh24-mock" \
  -addext "subjectAltName=DNS:wh24-mock" \
  -keyout "$D/certs/wh24-mock/privkey.pem" -out "$D/certs/wh24-mock/fullchain.pem" 2>/dev/null
openssl rand -hex 24 > "$D/secrets/wh24/client_secret"
cat > "$D/secrets/workhub24.json" <<'JSON'
{
  "_comment": "LOCAL TESTING ONLY - talks to the wh24-mock container",
  "cardsPath": "/api/wf/{workflowId}/cards",
  "cardIdPath": "id",
  "card": { "title": "Call {{direction}} {{phoneMasked}} - {{agentName}}", "link": "{{viewerUrl}}", "rid": "{{recordingId}}", "seconds": "{{durationSec}}" },
  "alertCard": { "title": "[call-sync] {{alertKind}}", "message": "{{alertMessage}}" },
  "oauth": { "tokenUrl": "https://wh24-mock:8443/oauth/token", "style": "json" },
  "dedupLookup": null,
  "attachment": null
}
JSON

cat > "$D/local.env" <<EOF
DOMAIN=localhost
OWNER_DB_PASSWORD=$(openssl rand -hex 32)
APP_DB_PASSWORD=$(openssl rand -hex 32)
SECRETS_DIR=$D/secrets
DATA_ROOT=$D/data
LOG_ROOT=$D/logs
CERTS_DIR=$D/certs
ACME_WEBROOT=$D/acme
LOG_LEVEL=info
APP_VERSION=local
MASTER_KEY_ID=k-local-1
WH24_AUTH_MODE=oauth
WORKHUB24_API_BASE_URL=https://wh24-mock:8443
WORKHUB24_WORKFLOW_ID=wlocal
WH24_ALERT_WORKFLOW_ID=wlocal-alerts
WH24_CLIENT_ID=local-client
EOF

echo "Done. The app's trusted certificate was updated: frontend/assets/dev/dev_server_cert.pem"
echo "NOTE: new database passwords were generated. If an old local database exists, run"
echo "      backend\\dev\\reset-local.bat once to start it fresh."
