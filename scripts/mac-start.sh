#!/bin/bash
set -euo pipefail
cd "$(cd "$(dirname "$0")/.." && pwd)"
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != x86_64 ]; then
  echo 'Для Intel Mac. На других системах: bash start.sh (Node.js 22+).'
  exit 1
fi
if [ "$(sw_vers -productVersion | cut -d. -f1)" -lt 11 ]; then
  echo 'Нужна macOS 11 или новее.'
  exit 1
fi
export PATH="$HOME/.local/share/learn-with-me/node22/bin:$HOME/LearnWithMe/node/bin:$PATH"
if ! command -v node >/dev/null 2>&1 ||
   ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' ||
   ! command -v npm >/dev/null 2>&1; then
  echo 'Устанавливаю Node.js 22 без sudo...'
  TEMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TEMP_DIR"' EXIT
  BASE='https://nodejs.org/dist/latest-v22.x'
  curl -fL --retry 3 "$BASE/SHASUMS256.txt" -o "$TEMP_DIR/SHASUMS256.txt"
  ARCHIVE="$(awk '$2 ~ /^node-v22\..*-darwin-x64\.tar\.gz$/ {print $2; exit}' "$TEMP_DIR/SHASUMS256.txt")"
  [ -n "$ARCHIVE" ] || { echo 'Не найден Node.js для Intel Mac.'; exit 1; }
  curl -fL --retry 3 "$BASE/$ARCHIVE" -o "$TEMP_DIR/$ARCHIVE"
  (
    cd "$TEMP_DIR"
    awk -v name="$ARCHIVE" '$2 == name' SHASUMS256.txt | shasum -a 256 -c -
  )
  RUNTIME="$HOME/.local/share/learn-with-me/node22"
  mkdir -p "$TEMP_DIR/node" "$RUNTIME"
  tar -xzf "$TEMP_DIR/$ARCHIVE" -C "$TEMP_DIR/node" --strip-components=1
  cp -R "$TEMP_DIR/node/." "$RUNTIME/"
fi
# One-time migration; never overwrite existing settings or rooms.
LEGACY="$HOME/LearnWithMe/ai-study-room"
if [ ! -e .env ] && [ -f "$LEGACY/.env" ]; then
  cp "$LEGACY/.env" .env
  echo 'Настройки API перенесены из прежней установки.'
fi
if [ ! -e data ] && [ -d "$LEGACY/data" ]; then
  cp -R "$LEGACY/data" data
  echo 'Комнаты перенесены из прежней установки.'
fi
[ -f .env ] || cp .env.example .env
chmod 600 .env
if ! grep -Eq '^GIGACHAT_AUTH_KEY=.+$' .env &&
   grep -Eq '^AI_PROVIDER=gigachat$' .env && [ -t 0 ]; then
  echo 'Authorization Key GigaChat (ввод скрыт). Enter — запуск без ИИ.'
  read -r -s -p 'Ключ: ' SETUP_KEY
  echo
  if [ -n "$SETUP_KEY" ]; then
    GIGACHAT_SETUP_KEY="$SETUP_KEY" node --input-type=module <<'JS'
import fs from 'node:fs';
const text = fs.readFileSync('.env', 'utf8');
fs.writeFileSync('.env', text.replace(/^GIGACHAT_AUTH_KEY=.*$/m,
  () => 'GIGACHAT_AUTH_KEY=' + process.env.GIGACHAT_SETUP_KEY));
JS
    unset SETUP_KEY
  fi
fi
echo 'Сайт: http://localhost:3000 (или PORT из .env). Остановка: Ctrl+C.'
bash start.sh
