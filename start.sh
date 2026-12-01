#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
[ -f .env ] || cp .env.example .env
npm ci --no-audit --no-fund
npm run build
npm start
