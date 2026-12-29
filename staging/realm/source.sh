#!/bin/sh
set -eu
rev=2e0f544e3fd0bd0997a034f73c8efb6fade3690c
dest=build/juicebox-$rev
if ! test -f "$dest/Cargo.toml"; then
  mkdir -p "$dest"
  git -C "$dest" init -q
  git -C "$dest" fetch -q --no-recurse-submodules --depth=1 https://github.com/juicebox-systems/juicebox-sdk.git "$rev"
  git -C "$dest" checkout -q --detach "$rev"
fi
test "$(git -C "$dest" rev-parse HEAD)" = "$rev"
git -C "$dest" diff --exit-code HEAD -- rust Cargo.toml
