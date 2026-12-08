#!/usr/bin/env bash
# Installs what CI uses: Rust with the wasm32v1-none target, the Stellar CLI
# version from .github/workflows/ci.yml and just, then the npm workspace.
set -euo pipefail

STELLAR_CLI_VERSION=30.0.1 # keep in step with stellar/stellar-cli@v... in ci.yml

case "$(uname -m)" in
  x86_64) arch=x86_64 ;;
  aarch64 | arm64) arch=aarch64 ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

rustup target add wasm32v1-none
rustup component add rustfmt clippy

bin="${CARGO_HOME:-$HOME/.cargo}/bin" # already on PATH
curl -fsSL "https://github.com/stellar/stellar-cli/releases/download/v${STELLAR_CLI_VERSION}/stellar-cli-${STELLAR_CLI_VERSION}-${arch}-unknown-linux-gnu.tar.gz" |
  tar -xz -C "$bin" stellar
curl -fsSL "https://github.com/casey/just/releases/download/1.40.0/just-1.40.0-${arch}-unknown-linux-musl.tar.gz" |
  tar -xz -C "$bin" just

npm ci

stellar --version
just --version
