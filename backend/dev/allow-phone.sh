#!/usr/bin/env bash
# LOCAL TESTING ONLY. Lets a phone on the same Wi-Fi open the app at https://<laptop-ip>/app/.
# Re-issues the local HTTPS certificate so it covers localhost AND this laptop's current Wi-Fi
# address, copies it into the app's dev assets, and restarts nginx.
# Run it again whenever the laptop's Wi-Fi address changes.
set -euo pipefail
export MSYS_NO_PATHCONV=1

D="$(cygpath -m "$USERPROFILE")/.callsync-dev"
HERE="$(cd "$(dirname "$0")" && pwd -W)"
[ -f "$D/local.env" ] || { echo "Run backend\\dev\\start.bat first."; exit 1; }

IP=$(powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { \$_.IPAddress -notlike '127.*' -and \$_.IPAddress -notlike '169.254*' -and \$_.InterfaceAlias -notmatch 'vEthernet|WSL|Loopback|Docker' -and \$_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1).IPAddress" | tr -d '\r')
[ -n "$IP" ] || { echo "No Wi-Fi/LAN address found. Is the laptop connected to Wi-Fi?"; exit 1; }

CERT="$D/certs/live/localhost"
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:$IP" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -addext "extendedKeyUsage=serverAuth" \
  -keyout "$CERT/privkey.pem" -out "$CERT/fullchain.pem" 2>/dev/null
cp "$CERT/fullchain.pem" "$HERE/../../frontend/assets/dev/dev_server_cert.pem"

cd "$HERE/.."
docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file "$D/local.env" restart nginx >/dev/null

echo
echo "On your Android phone (same Wi-Fi as this laptop), open Chrome and go to:"
echo
echo "    https://$IP/app/"
echo
echo "Chrome warns about the certificate once: tap Advanced, then Proceed to $IP."
echo "If the page does not load, allow HTTPS through the Windows firewall (see HOW-TO-RUN.md)."
