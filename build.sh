#!/bin/sh
# Bundles src/app.js into app.js for GitHub Pages.
npx esbuild src/app.js --bundle --minify --format=iife --target=es2020 --define:global=globalThis --inject:src/shim.js --outfile=app.js
