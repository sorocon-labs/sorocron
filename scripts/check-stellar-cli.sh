#!/usr/bin/env bash
# Fails unless the installed Stellar CLI is at least the version CI installs.
#
# The required version is the `stellar/stellar-cli@v...` pin in
# .github/workflows/ci.yml, so there is no second copy to keep in step. An
# older CLI can't read the contracts' specs and only says "xdr value max
# length exceeded".
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
workflow="$root/.github/workflows/ci.yml"

# First X.Y.Z on stdin.
first_version() { sed -n '/[0-9]\.[0-9]/{s/[^0-9]*\([0-9]*\.[0-9]*\.[0-9]*\).*/\1/p;q;}'; }

required="$(grep 'stellar/stellar-cli@v' "$workflow" | first_version || true)"
if [ -z "$required" ]; then
  echo "No stellar/stellar-cli@vX.Y.Z in .github/workflows/ci.yml to read the required Stellar CLI version from." >&2
  exit 1
fi

fail() {
  echo "$1" >&2
  echo "This repository needs Stellar CLI $required or newer. Install it with:" >&2
  echo >&2
  echo "    cargo install --locked stellar-cli --version $required" >&2
  exit 1
}

command -v stellar >/dev/null 2>&1 || fail "The Stellar CLI ('stellar') is not installed or not on PATH."

# Only the first line is the CLI's own version; the XDR version follows it.
installed="$(stellar --version 2>/dev/null | sed -n 1p | first_version || true)"
[ -n "$installed" ] || fail "Could not read a version from 'stellar --version'."

IFS=. read -r r1 r2 r3 <<<"$required"
IFS=. read -r i1 i2 i3 <<<"$installed"
if ((i1 < r1 || (i1 == r1 && (i2 < r2 || (i2 == r2 && i3 < r3))))); then
  fail "Stellar CLI $installed is too old."
fi
