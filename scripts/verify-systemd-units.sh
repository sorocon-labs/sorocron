#!/usr/bin/env bash
# Issue #240: run `systemd-analyze verify` on every unit in deploy/systemd.
# The units reference /usr/bin/node, /usr/local/bin/sorocron-keeper and the
# sorocron user, which a CI runner doesn't have, so this runs in a throwaway
# Debian container with stand-ins for them.
set -euo pipefail
cd "$(dirname "$0")/.."
docker run --rm -v "$PWD/deploy/systemd:/units:ro" debian:bookworm-slim bash -euo pipefail -c '
  apt-get update -qq >/dev/null && apt-get install -y -qq systemd >/dev/null 2>&1
  useradd --system sorocron
  mkdir -p /opt/sorocron/keeper-bot /etc/sorocron
  touch /etc/sorocron/keeper.env /etc/sorocron/job-monitor.env
  for bin in /usr/bin/node /usr/local/bin/sorocron-keeper; do
    [ -e "$bin" ] || { printf "#!/bin/sh\n" > "$bin"; chmod +x "$bin"; }
  done
  status=0
  for unit in /units/*.service; do
    cp "$unit" /etc/systemd/system/
    name=$(basename "$unit")
    if out=$(systemd-analyze verify "/etc/systemd/system/$name" 2>&1) && [ -z "$out" ]; then
      echo "ok   $name"
    else
      echo "FAIL $name"; echo "$out"; status=1
    fi
  done
  exit $status
'
