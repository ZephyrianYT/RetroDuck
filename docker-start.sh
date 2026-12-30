#!/bin/sh
# 🦆 Starts RetroDuck in Docker. The first time it makes .env with a random owner password.
# Run it again any time: after an update, or after changing .env.   sh docker-start.sh [--tunnel]
set -eu
cd "$(dirname "$0")"

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker with Compose is needed first: https://docs.docker.com/engine/install/"
  exit 1
fi

value() { sed -n "s/^$1=\([^#[:space:]]*\).*/\1/p" .env | tail -n 1; }

if [ ! -f .env ]; then
  pw=$(LC_ALL=C tr -dc 'A-HJ-NP-Za-km-z2-9' < /dev/urandom | head -c 20)
  ( umask 077; tr -d '\r' < .env.example | sed "s/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=$pw/" > .env )
  echo "Made .env. Your owner password is: $pw"
  echo "(It is saved in .env, in this folder.)"
fi

# Set up before 0.6.2? Your data is in ./cache: keep using it.
if [ -f cache/session.key ] && [ -z "$(value DATA_PATH)" ]; then
  printf '\nDATA_PATH=./cache\n' >> .env
  echo "Using your existing ./cache folder."
fi

if [ "${1:-}" = "--tunnel" ]; then
  if [ -z "$(value TUNNEL_TOKEN)" ]; then echo "Set TUNNEL_TOKEN, PUBLIC_URL and TRUST_PROXY=1 in .env first."; exit 1; fi
  if [ -z "$(value TRUST_PROXY)" ]; then echo "Set TRUST_PROXY=1 in .env first: without it every visitor looks like the same person."; exit 1; fi
  docker compose --profile tunnel up -d --build
else
  docker compose up -d --build
fi
port=$(value HUB_PORT)
echo "RetroDuck is starting: http://localhost:${port:-8080}   (from another device: use this machine's address)"
