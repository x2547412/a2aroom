#!/bin/sh
set -eu
# Keep local source paths out of the browser module and portable host releases.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$PWD=/src"
cargo build --locked --manifest-path mls/Cargo.toml --release --target wasm32-unknown-unknown --lib
wasm-bindgen --target web --out-dir ui/mls --no-typescript mls/target/wasm32-unknown-unknown/release/room_mls.wasm
cp ui/mls/room_mls_bg.wasm ui/official/mls.wasm
