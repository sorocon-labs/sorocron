#!/usr/bin/env bash
# Tests check-stellar-cli.sh, and that contract-snapshots.sh runs it first,
# with a fake `stellar` on PATH.
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# A copy with its own ci.yml, so the cases don't change when CI's version does.
mkdir -p "$tmp/repo/scripts" "$tmp/repo/.github/workflows" "$tmp/bin"
cp "$scripts/check-stellar-cli.sh" "$scripts/contract-snapshots.sh" "$tmp/repo/scripts/"
echo "      - uses: stellar/stellar-cli@v30.0.1" >"$tmp/repo/.github/workflows/ci.yml"

failed=0
# expect <case> <script> <exit code> <text in the output>
expect() {
  local out code=0
  out="$(PATH="$tmp/bin:$PATH" bash "$tmp/repo/scripts/$2" 2>&1)" || code=$?
  if [ "$code" -eq "$3" ] && [[ "$out" == *"$4"* ]]; then
    echo "ok: $1"
  else
    echo "FAILED: $1 (exit $code): $out" >&2
    failed=1
  fi
}

fake_stellar() {
  printf '#!/bin/sh\necho "%s"\necho "stellar-xdr 99.0.0"\n' "$1" >"$tmp/bin/stellar"
  chmod +x "$tmp/bin/stellar"
}

install="cargo install --locked stellar-cli --version 30.0.1"
for old in 25.2.0 29.9.9 30.0.0 9.10.11; do
  fake_stellar "stellar $old (0123456789abcdef)"
  expect "$old is refused" check-stellar-cli.sh 1 "Stellar CLI $old is too old."
  expect "$old prints the install command" check-stellar-cli.sh 1 "$install"
done
expect "snapshots stop on an old CLI" contract-snapshots.sh 1 "too old"

for new in 30.0.1 30.0.10 30.1.0 31.0.0 100.0.0; do
  fake_stellar "stellar $new (0123456789abcdef)"
  expect "$new is accepted" check-stellar-cli.sh 0 ""
done
expect "snapshots go on with a new CLI" contract-snapshots.sh 1 "No WASM"

fake_stellar "unknown"
expect "an unreadable version is refused" check-stellar-cli.sh 1 "Could not read a version"

# Without `stellar`: only the tools the check itself uses are on PATH.
rm "$tmp/bin/stellar"
code=0
out="$(
  command() { if [ "${2:-}" = stellar ]; then return 1; fi; builtin command "$@"; }
  export -f command
  bash "$tmp/repo/scripts/contract-snapshots.sh" 2>&1
)" || code=$?
if [ "$code" -eq 1 ] && [[ "$out" == *"not installed"*"$install"* ]]; then
  echo "ok: a missing CLI is reported"
else
  echo "FAILED: a missing CLI is reported (exit $code): $out" >&2
  failed=1
fi

exit "$failed"
