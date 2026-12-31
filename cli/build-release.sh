#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
out="${RELEASE_DIR:-$PWD/staging/lp/dist}"
mkdir -p build "$out"
src=$(mktemp -d "$PWD/build/cli.XXXXXXXX")
trap 'rm -rf "$src"' EXIT
rt="$src/runtime"
mkdir -p "$src/ui" "$rt/cli" "$rt/staging/realm/pkg" "$rt/ui/official"
cp *.go go.mod go.sum "$src/"
cp -R ui/official "$src/ui/"
npm run build:host-web
mkdir -p "$rt/cli/dist" "$rt/staging/fonts" "$rt/ui/official/icons"
node cli/build-core.mjs
cp staging/host-core.mjs "$rt/staging/"
cp cli/web.html "$rt/cli/"
cp cli/dist/web.js cli/dist/web.css cli/dist/juicebox.wasm "$rt/cli/dist/"
cp staging/fonts/room-title.woff2 staging/fonts/OFL.txt "$rt/staging/fonts/"
mkdir -p "$rt/ui/official/stickers"
cp ui/official/stickers/calico.webp "$rt/ui/official/stickers/"
cp ui/official/default-avatar.webp "$rt/ui/official/"
cp ui/official/icons/brand-motion.webp ui/official/icons/brand-mark.png ui/official/icons/favicon-32.png ui/official/icons/apple-touch-icon.png "$rt/ui/official/icons/"
cp cli/portable.go.in "$src/portable.go"
# Only the release launcher uses the embedded runtime.
sed -e '/"path\/filepath"/d' -e '/node, err := exec.LookPath/i\
        if len(os.Args)>2 && os.Args[2]=="export-package" { if err:=exportPackage(os.Args[3:]);err!=nil{log.Fatal(err)};return }
' -e '/entry := filepath.Join/c\
        if err := identifyLauncher(exe); err != nil { log.Fatal(err) }; entry, err := unpack(); if err != nil { log.Fatal(err) }; os.Setenv("A2AROOM_CLI_EXE", exe)
' main.go > "$src/main.go"
grep -q 'exportPackage(' "$src/main.go"
grep -q 'unpack()' "$src/main.go"
cp ui/official/mls.wasm "$rt/ui/official/"
cp staging/realm/pkg/stage_realm_bg.wasm "$rt/staging/realm/pkg/"
# Use the prebundled worker without a compiler at runtime.
sed -e '/import .* from .esbuild./d' -e '/const result = await build(/,/^  })/d' -e "s|result.outputFiles\[0\].text|readFileSync('staging/local.js', 'utf8')|" staging/local.mjs > "$rt/staging/local.mjs"
node_modules/.bin/esbuild cli/room.mjs --platform=node --bundle --format=esm --external:./host.mjs --outfile="$rt/cli/room.mjs"
sed "s|spawn('./a2aroom-next'|spawn(process.env.A2AROOM_CLI_EXE|" cli/host.mjs | (cd cli && ../node_modules/.bin/esbuild --platform=node --bundle --format=esm --external:../staging/local.mjs --external:bufferutil --external:utf-8-validate --banner:js="import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" --outfile="$rt/cli/host.mjs")
node_modules/.bin/esbuild cli/local.js --bundle --external:./host-core.mjs --format=esm --external:cloudflare:* --external:*.wasm --outfile="$rt/staging/local.js"
for os in darwin linux; do
 for cpu in arm64 amd64; do
  if [ "${ISOLATED_GO_CACHE:-0}" = 1 ]; then export GOCACHE="$src/cache-$os-$cpu"; fi
  (cd "$src" && GOOS="$os" GOARCH="$cpu" CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags="-s -w" -o "$out/a2aroom-next-$os-$cpu" .)
   if [ "${ISOLATED_GO_CACHE:-0}" = 1 ]; then rm -rf "$src/cache-$os-$cpu"; fi
 done
done
(cd "$out" && shasum -a 256 a2aroom-next-*-* > SHA256SUMS)
sed -e "/^# RELEASE_DIGESTS/r $out/SHA256SUMS" -e '/^# RELEASE_DIGESTS/d' cli/install.sh > "$out/install.sh"
