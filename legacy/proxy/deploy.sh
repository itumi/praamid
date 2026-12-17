#!/bin/bash
# Run this once on your Ubuntu server to install everything and start the proxy.
# Usage: bash deploy.sh

set -e

DOMAIN="itumi.duckdns.org"
# Resolve to the parent of the proxy/ directory, wherever the project lives
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"

echo "==> App directory: $APP_DIR"

echo "==> Installing Node.js 20..."
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

echo "==> Installing pm2..."
sudo npm install -g pm2

echo "==> Installing npm dependencies..."
cd "$APP_DIR/proxy"
npm install

echo "==> Starting proxy with pm2..."
PROXY_ORIGIN="https://$DOMAIN" pm2 start server.js --name praamid --update-env
pm2 startup | tail -1 | sudo bash   # register pm2 to start on boot
pm2 save

echo "==> Installing Caddy..."
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy

echo "==> Configuring Caddy..."
sudo cp "$APP_DIR/proxy/Caddyfile" /etc/caddy/Caddyfile
sudo systemctl reload caddy

echo ""
echo "Done! Open https://$DOMAIN/portal/ticket/departure?direction=KV"
