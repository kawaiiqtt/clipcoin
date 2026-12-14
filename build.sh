#!/bin/sh
# Bundles src/app.js into app.js for GitHub Pages (Node built-ins used by Irys are swapped for browser versions),
# then stamps index.html with the bundle's hash so browsers never mix a cached old app.js with a new page.
set -e
npx esbuild src/app.js --bundle --minify --format=iife --target=es2020 --define:global=globalThis --inject:src/shim.js \
  --alias:crypto=crypto-browserify --alias:stream=stream-browserify --outfile=app.js
v=$(sha1sum app.js | cut -c1-10)
sed -i -E "s#<script src=\"app\.js[^\"]*\"></script>#<script src=\"app.js?v=$v\"></script>#" index.html
echo "stamped app.js?v=$v"
