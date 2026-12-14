#!/bin/sh
# Builds the belt router to frontend/route.wasm (needs Rust: rustup target add wasm32-unknown-unknown).
# The built file is committed: the planner runs without Rust; only changing the router needs it.
set -e
cd "$(dirname "$0")/route"
cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/route.wasm ../../frontend/route.wasm
ls -l ../../frontend/route.wasm
