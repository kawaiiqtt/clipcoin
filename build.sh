#!/bin/sh
# Bundles src/app.js into app.js for GitHub Pages (Node built-ins used by Irys are swapped for browser versions),
# then stamps index.html with the bundle's hash so browsers never mix a cached old app.js with a new page.
set -e
npx esbuild src/app.js --bundle --minify --format=iife --target=es2020 --define:global=globalThis --inject:src/shim.js \
  --alias:crypto=crypto-browserify --alias:stream=stream-browserify --outfile=app.js
# the version covers the code and the page (minus its own stamp), so any change makes open copies reload
v=$( (cat app.js; sed -E 's#app\.js\?v=[a-z0-9]*##' index.html) | sha1sum | cut -c1-10)
sed -i -E "s#<script src=\"app\.js[^\"]*\"></script>#<script src=\"app.js?v=$v\"></script>#" index.html
echo "stamped app.js?v=$v"
