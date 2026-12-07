#!/bin/bash
# ============================================================
# YouTube Wallgarden — Build & Deploy to Synology NAS
#
# Thin wrapper — all logic lives in ../../../deploy-kit/lib.sh
# ============================================================

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
IMAGE_NAME="youtube-wallgarden"
DISPLAY_NAME="🌿 YouTube Wallgarden"

PRE_BUILD() {
  local CENTRAL_ENV="${DEPLOY_KIT_DIR}/.env.deploy"
  if [ -f "$CENTRAL_ENV" ]; then
    set -a; source "$CENTRAL_ENV"; set +a
    info "Loaded deploy-kit/.env.deploy"
  fi
}

EXTRA_SSH_SYNC() {
  local key_file="${DEPLOY_COMPOSE_ROOT:-/volume1/docker}/scraper-service/scraper-api.key"
  local env_file="${DEPLOY_COMPOSE_DIR}/.env"
  local q_key="'${key_file//\'/\'\\\'\'}'"
  local q_env="'${env_file//\'/\'\\\'\'}'"
  local status
  status=$(ssh "$DEPLOY_SSH_HOST" "sh -s -- ${q_key} ${q_env}" <<'EOF'
set -eu
key_file="$1"
env_file="$2"
if [ ! -s "$key_file" ]; then
  printf 'missing\n'
  exit 0
fi
umask 077
key=$(tr -d '\r\n' < "$key_file")
if [ -z "$key" ]; then
  printf 'empty\n'
  exit 0
fi
case "$key" in
  *"\""*|*";"*|*"\\"*|*"$"*)
    printf 'ERROR: scraper-api.key contains unsafe characters\n' >&2
    exit 1
    ;;
esac
tmp="${env_file}.tmp.$$"
trap 'rm -f "$tmp"' EXIT HUP INT TERM
if [ -f "$env_file" ]; then
  awk '!/^SCRAPER_API_KEY=/ { print }' "$env_file" > "$tmp"
else
  : > "$tmp"
fi
printf 'SCRAPER_API_KEY=%s\n' "$key" >> "$tmp"
chmod 600 "$tmp"
mv -f "$tmp" "$env_file"
chmod 600 "$env_file"
trap - EXIT HUP INT TERM
printf 'synced\n'
EOF
  ) || return $?
  case "$status" in
    synced)  ok "SCRAPER_API_KEY synced into remote .env" ;;
    missing) warn "No scraper-api.key at ${key_file} — SCRAPER_API_KEY left unset" ;;
    empty)   warn "scraper-api.key at ${key_file} is empty after stripping CR/LF — SCRAPER_API_KEY left unset" ;;
    *)       warn "Unexpected scraper-api.key sync status: ${status}" ;;
  esac
}

source "${SCRIPT_DIR}/../../../deploy-kit/lib.sh"
