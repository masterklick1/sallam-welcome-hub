#!/usr/bin/env bash
set -euo pipefail
bun node_modules/tailwindcss-legacy/lib/cli.js -c sallam/tailwind.config.ts -i sallam/src/index.css -o public/sallam.css --content './sallam/src/**/*.{js,ts,jsx,tsx},./sallam/index.html' --minify
