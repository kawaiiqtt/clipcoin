#!/bin/sh
# Bundles src/app.js into app.js for GitHub Pages (Node built-ins used by Irys are swapped for browser versions).
npx esbuild src/app.js --bundle --minify --format=iife --target=es2020 --define:global=globalThis --inject:src/shim.js \
  --alias:crypto=crypto-browserify --alias:stream=stream-browserify --outfile=app.js
