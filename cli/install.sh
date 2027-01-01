#!/bin/sh
# a2aroom-update: 1 miniflare@5.20261217.1
set -eu
umask 077
: "${HOME:?HOME is required}"
command -v npm >/dev/null || { echo 'Install Node.js 24+ and npm first.' >&2; exit 1; }
# Run from the folder containing the downloaded binary, or pass the LP base URL.
case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "Unsupported OS" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) cpu=arm64 ;;
  x86_64|amd64) cpu=amd64 ;;
  *) echo "Unsupported architecture" >&2; exit 1 ;;
esac
name=a2aroom-next-$os-$cpu
expected=$(awk -v name="$name" '$2==name {print $1}' <<'SUMS'
# RELEASE_DIGESTS
SUMS
)
[ "${#expected}" = 64 ] || exit 1
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || {
  echo 'Node.js 24+ required' >&2; exit 1
}
dir=$HOME/.local/bin
check_storage() {
  marker="$dir/.a2aroom-federation-v1"
  if [ -e "$marker" ] || [ -L "$marker" ]; then
    echo 'Protected federation storage. Use the installed CLI update command instead.' >&2
    exit 1
  fi
}
check_storage
mkdir -p "$dir"
tmp=$(mktemp "$dir/.a2aroom.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
case "${1:-}" in
  '') if [ -t 0 ] && [ -f "./$name" ]; then
        cp "./$name" "$tmp"
      else
        curl --proto '=https' --proto-redir '=https' -fsSL "https://github.com/x2547412/a2aroom/releases/download/v2.15.0/$name" -o "$tmp"
      fi ;;
  --local) cp "./$name" "$tmp" ;;
  https://*) curl --proto '=https' --proto-redir '=https' -fsSL "${1%/}/$name" -o "$tmp" ;;
  http://127.0.0.1:*|http://localhost:*) curl -fsS "${1%/}/$name" -o "$tmp" ;;
  *) echo 'Use HTTPS or loopback' >&2; exit 1 ;;
esac
if command -v sha256sum >/dev/null; then
  actual=$(sha256sum < "$tmp")
else
  actual=$(shasum -a 256 < "$tmp")
fi
[ "${actual%% *}" = "$expected" ] || { echo 'SHA-256 mismatch' >&2; exit 1; }
runtime="$HOME/.a2aroom-next/runtime"
mkdir -p "$runtime"
npm install --prefix "$runtime" --include=optional --omit=dev --ignore-scripts --no-audit --no-fund --save-exact miniflare@5.20261217.1
chmod 700 "$tmp"
"$tmp" cli --help
check_storage
mv -f "$tmp" "$dir/a2aroom-next"
echo "Installed $dir/a2aroom-next"
echo "Start a public host with $dir/a2aroom-next cli host --production"
