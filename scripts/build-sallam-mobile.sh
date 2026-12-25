#!/usr/bin/env bash
set -euo pipefail
mkdir -p sallam/public
bun node_modules/tailwindcss-legacy/lib/cli.js \
  -c sallam/tailwind.config.ts \
  -i sallam/src/index.css \
  -o sallam/public/sallam.css \
  --content './sallam/src/**/*.{js,ts,jsx,tsx},./sallam/index.mobile.html' \
  --minify
bun node_modules/vite/bin/vite.js build --config sallam/vite.config.mobile.ts
test -s sallam/dist/index.html
test -s sallam/dist/sallam.css
