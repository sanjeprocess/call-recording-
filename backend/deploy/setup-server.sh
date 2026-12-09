#!/usr/bin/env bash
# Sets up call-sync on a fresh Ubuntu 24.04 EC2 host (single server, docker compose).
#
#   sudo -i
#   git clone https://github.com/<org>/<repo>.git /opt/call-sync
#   bash /opt/call-sync/backend/deploy/setup-server.sh calls.example.com
#
# Before running it, create (as root, never in git):
#   /etc/call-sync/workhub24.json   WorkHub24 paths and field mapping (config/workhub24.example.json)
#   /etc/call-sync/wh24.env         WH24_AUTH_MODE, WORKHUB24_API_BASE_URL, WORKHUB24_WORKFLOW_ID,
#                                   WH24_ALERT_WORKFLOW_ID, WH24_CLIENT_ID, WH24_ATTACH_AUDIO
# The WorkHub24 client secret is asked for (hidden) the first time.
#
# Safe to run again: existing keys, passwords, certificates and data are kept.
# Run it again after `git pull` to rebuild and restart with the new code.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

DOMAIN="${1:-}"
S=/etc/call-sync
BACKEND="$(cd "$(dirname "$0")/.." && pwd)"
step() { printf '\n==> %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root (type: sudo -i)"
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
  die "usage: $0 <domain>   (for example calls.example.com, lowercase; or the server's IP for testing)"
# IP mode (no domain yet, TESTING ONLY): self-signed certificate for the IP. Only an app
# built to trust exactly that certificate (dev flavor) can connect. Run again with the
# domain later to switch to a real Let's Encrypt certificate.
IPMODE=0
[[ "$DOMAIN" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] && IPMODE=1
[[ -f $S/workhub24.json && -f $S/wh24.env ]] ||
  die "create $S/workhub24.json and $S/wh24.env first (see the comment at the top of this script)"

step "Packages and Docker"
apt-get update -q
apt-get install -y -q ca-certificates curl git ufw certbot openssl
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc]" \
    "https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi
systemctl enable --now docker >/dev/null

step "Swap (2 GB, helps the build on a small server)"
if ! swapon --show | grep -q '^/swapfile'; then
  [[ -f /swapfile ]] || { fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null; }
  swapon /swapfile
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab

step "Firewall: only 80 and 443 (shell access is through AWS Session Manager)"
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

step "DNS check"
MYIP="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')"
if [[ $IPMODE == 1 ]]; then DNSIP="$DOMAIN"; else
  DNSIP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)"
fi
[[ "$DNSIP" == "$MYIP" ]] ||
  die "$DOMAIN points to '${DNSIP:-nothing}' but this server is $MYIP. Fix the DNS A record, wait a few minutes, run again."
echo "$DOMAIN -> $MYIP  OK"

step "Folders and keys"
mkdir -p $S/keys $S/wh24 /data/postgres /data/recordings /data/backups \
  /var/log/call-sync/nginx /var/www/certbot
chmod 700 $S /data/backups
[[ -f $S/jwt_private.pem ]] ||
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out $S/jwt_private.pem 2>/dev/null
if [[ -f $S/.env ]] && grep -q '^MASTER_KEY_ID=.' $S/.env; then
  KEYID="$(grep '^MASTER_KEY_ID=' $S/.env | cut -d= -f2)"
else
  KEYID="k-$(date +%Y-%m)"
fi
[[ "$KEYID" =~ ^[A-Za-z0-9._-]+$ ]] || die "bad MASTER_KEY_ID in $S/.env"
[[ -s $S/keys/$KEYID.key ]] || { umask 077; openssl rand -base64 32 > "$S/keys/$KEYID.key"; umask 022; }

if [[ ! -s $S/wh24/client_secret ]]; then
  read -rsp "Paste the WorkHub24 client secret (nothing shows while pasting), then Enter: " SECRET
  echo
  [[ -n "$SECRET" ]] || die "no secret entered"
  (umask 077; printf '%s' "$SECRET" > $S/wh24/client_secret)
  unset SECRET
fi

# Containers run as uid 10001; only they (and root) can read these.
chown -R 10001:10001 $S/keys $S/wh24 $S/jwt_private.pem $S/workhub24.json /data/recordings
chmod 700 $S/keys $S/wh24
chmod 600 $S/keys/* $S/wh24/* $S/jwt_private.pem $S/workhub24.json $S/wh24.env

step "Settings file $S/.env"
if [[ ! -f $S/.env ]]; then
  (
    umask 077
    {
      echo "DOMAIN=$DOMAIN"
      echo "OWNER_DB_PASSWORD=$(openssl rand -hex 32)"
      echo "APP_DB_PASSWORD=$(openssl rand -hex 32)"
      echo "SECRETS_DIR=$S"
      echo "MASTER_KEY_ID=$KEYID"
      echo "DATA_ROOT=/data"
      echo "LOG_ROOT=/var/log/call-sync"
      echo "CERTS_DIR=/etc/letsencrypt"
      echo "ACME_WEBROOT=/var/www/certbot"
      echo "REQUIRE_DEVICE_APPROVAL=false"
      echo "ALLOW_SIGNUP=true"
      echo "LOG_LEVEL=info"
      echo "MIN_FREE_DISK_PERCENT=10"
      echo "TMP_CHUNK_MAX_AGE_HOURS=6"
      echo "RETENTION_DAYS=30"
      echo "APP_VERSION=prod"
      grep -E '^(WH24_[A-Z_]+|WORKHUB24_[A-Z_]+)=' $S/wh24.env
    } > $S/.env
  )
  echo "created (new random database passwords)"
else
  sed -i "s/^DOMAIN=.*/DOMAIN=$DOMAIN/" $S/.env
  echo "kept the existing file"
fi
chmod 600 $S/.env

# One short command for later: callsync ps | logs worker | restart ...
COMPOSE_FILES="-f docker-compose.yml"
grep -q '^WH24_ATTACH_AUDIO=true' $S/.env && COMPOSE_FILES="$COMPOSE_FILES -f docker-compose.attachments.yml"
if [[ $IPMODE == 1 ]]; then
  # Clients send no TLS server name for an IP, so drop the "reject unknown hostnames"
  # default server; the main server (server_name = the IP) then answers.
  mkdir -p $S/nginx-empty
  cat > $S/compose-ip.yml <<EOF
services:
  nginx:
    volumes:
      - $S/nginx-empty:/etc/nginx/snippets/default-server:ro
EOF
  COMPOSE_FILES="$COMPOSE_FILES -f $S/compose-ip.yml"
fi
# App download link: an APK copied to /data/download/CallSync.apk is served at
# https://<server>/download/CallSync.apk (nothing else in that folder is reachable).
mkdir -p /data/download $S/nginx-download
chmod 755 /data/download
cat > $S/nginx-download/download.conf <<'EOF'
location = /download/CallSync.apk {
  root /usr/share/nginx;
  types { }
  default_type application/vnd.android.package-archive;
  include /etc/nginx/snippets/security-headers.conf;
  add_header Content-Disposition 'attachment; filename="CallSync.apk"' always;
  add_header Cache-Control "no-cache" always;
}
EOF
cat > $S/compose-download.yml <<EOF
services:
  nginx:
    volumes:
      - $S/nginx-download:/etc/nginx/snippets/local:ro
      - /data/download:/usr/share/nginx/download:ro
EOF
COMPOSE_FILES="$COMPOSE_FILES -f $S/compose-download.yml"
cat > /usr/local/bin/callsync <<EOF
#!/usr/bin/env bash
cd "$BACKEND" && exec docker compose $COMPOSE_FILES --env-file $S/.env "\$@"
EOF
chmod 755 /usr/local/bin/callsync

if [[ $IPMODE == 1 ]]; then
  step "Self-signed certificate for $DOMAIN (testing only)"
  L=/etc/letsencrypt/live/$DOMAIN
  if [[ ! -f $L/fullchain.pem ]]; then
    mkdir -p "$L"
    (umask 077; openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=$DOMAIN" \
      -addext "subjectAltName=IP:$DOMAIN" -keyout "$L/privkey.pem" -out "$L/fullchain.pem" 2>/dev/null)
    chmod 644 "$L/fullchain.pem"
  fi
  openssl x509 -in "$L/fullchain.pem" -noout -fingerprint -sha256
else
step "HTTPS certificate (Let's Encrypt)"
if [[ ! -f /etc/letsencrypt/live/$DOMAIN/fullchain.pem ]]; then
  callsync stop nginx >/dev/null 2>&1 || true # frees port 80 for the first request
  certbot certonly --standalone -d "$DOMAIN" --non-interactive --agree-tos \
    --register-unsafely-without-email
fi
# Renewals go through nginx (webroot), then nginx reloads the new certificate.
RENEWAL=/etc/letsencrypt/renewal/$DOMAIN.conf
if grep -q '^authenticator = standalone' "$RENEWAL"; then
  sed -i 's|^authenticator = standalone|authenticator = webroot\nwebroot_path = /var/www/certbot,|' "$RENEWAL"
  printf '[[webroot_map]]\n%s = /var/www/certbot\n' "$DOMAIN" >> "$RENEWAL"
fi
install -d /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh <<'EOF'
#!/bin/sh
docker exec call-sync-nginx-1 nginx -s reload
EOF
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
fi

step "Build and start (the first build takes about 10 minutes)"
callsync up -d --build --wait

step "Daily database backup (kept 7 days, in /data/backups)"
cat > /etc/cron.daily/call-sync-backup <<'EOF'
#!/bin/sh
set -e
umask 077
docker exec call-sync-postgres-1 pg_dump -U callsync_owner -Fc callsync > /data/backups/callsync-$(date +%F).dump
find /data/backups -name 'callsync-*.dump' -mtime +7 -delete
EOF
chmod 755 /etc/cron.daily/call-sync-backup

step "Checks"
callsync ps
if [[ $IPMODE == 1 ]]; then
  curl -fsSk "https://$DOMAIN/health" && echo "  <- health check OK (self-signed, testing only)"
  echo "Later, with a domain:  bash $0 calls.example.com"
else
  curl -fsS "https://$DOMAIN/health" && echo "  <- public health check OK"
  certbot renew --dry-run >/dev/null 2>&1 && echo "Certificate auto-renewal: OK" ||
    echo "WARNING: certificate renewal test failed (run: certbot renew --dry-run)"
fi

cat <<EOF

Done. The server is running at https://$DOMAIN

Next, create your admin account (you choose the password, typing is hidden):
  callsync exec api node dist/scripts/createUser.js --email you@company.com --name "Your Name" --role ADMIN

Useful:  callsync ps    callsync logs --tail 50 worker    callsync restart
IMPORTANT: back up $S/keys/ offline. Without it no recording can ever be played.
EOF
