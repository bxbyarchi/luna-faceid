#!/usr/bin/env bash
# Luna Garden Face ID — install or update on an Ubuntu/Debian server. Run as root from the repository folder:
#   ./install.sh                         → address https://<your-ip>.sslip.io (no domain needed)
#   DOMAIN=faceid.example.kg ./install.sh → your own domain (its A record must point to this server)
set -euo pipefail
cd "$(dirname "$0")"
say() { printf '\n\033[1;31m▶\033[0m %s\n' "$*"; }

if ! command -v docker >/dev/null 2>&1; then
  say "Устанавливаю Docker…"
  curl -fsSL https://get.docker.com | sh
fi
# Small servers (1–2 GB) can run out of memory while building: add a 2 GB swap file once.
mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$mem_mb" -lt 2500 ] && ! swapon --show | grep -q . && [ ! -f /swapfile ]; then
  say "Памяти ${mem_mb} МБ — добавляю файл подкачки 2 ГБ…"
  (fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048) && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
docker compose version >/dev/null 2>&1 || { echo "Нужен Docker Compose v2 (docker compose). Обновите Docker."; exit 1; }

if [ ! -f .env ]; then
  domain=${DOMAIN:-}
  if [ -z "$domain" ]; then
    ip=$(curl -fsS4 --max-time 10 https://api.ipify.org || hostname -I | awk '{print $1}')
    domain="$(echo "$ip" | tr . -).sslip.io"
  fi
  pw=$(openssl rand -hex 24 2>/dev/null || head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  cat > .env <<ENV
# Created by install.sh. Keep this file private: it holds the database password.
DOMAIN=$domain
POSTGRES_PASSWORD=$pw
COMPOSE_PROFILES=https
APP_PORT=3010
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
ENV
  chmod 600 .env
  say "Создан файл настроек .env (адрес: https://$domain)"
elif [ -n "${DOMAIN:-}" ]; then
  sed -i "s/^DOMAIN=.*/DOMAIN=$DOMAIN/" .env
fi
set -a; . ./.env; set +a

# Ports 80/443 must be free for automatic HTTPS (unless another proxy already serves this server).
if [ "${COMPOSE_PROFILES:-}" = "https" ] && ! docker compose ps --status running caddy 2>/dev/null | grep -q caddy; then
  for p in 80 443; do
    if ss -ltnH "sport = :$p" 2>/dev/null | grep -q .; then
      echo
      echo "Порт $p уже занят другой программой на этом сервере:"
      ss -ltnpH "sport = :$p" || true
      echo
      echo "Варианты: остановить её, или убрать строку COMPOSE_PROFILES=https из .env и настроить"
      echo "свой прокси (nginx/Caddy) на адрес http://127.0.0.1:${APP_PORT:-3010}. Затем запустите ./install.sh снова."
      exit 1
    fi
  done
fi

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
fi

say "Собираю и запускаю (первый раз 3–7 минут)…"
mkdir -p backups
docker compose up -d --build --remove-orphans

say "Жду, пока приложение запустится…"
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${APP_PORT:-3010}/api/healthz" >/dev/null 2>&1; then
    echo
    echo "✅ Готово. Откройте: https://$DOMAIN"
    echo "   При первом входе создайте главного администратора."
    echo "   Если сайт открывается не сразу — подождите минуту, пока выпускается сертификат https."
    exit 0
  fi
  sleep 3
done
echo "Приложение не ответило. Журнал:"; docker compose logs --tail 60 app; exit 1
