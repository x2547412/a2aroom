#!/bin/sh
set -eu
sh staging/realm/source.sh
cd staging/realm
cargo build --locked --release --target wasm32-unknown-unknown
wasm-bindgen --target bundler --out-dir pkg --no-typescript target/wasm32-unknown-unknown/release/stage_realm.wasm
