#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

examples=contracts/examples
index="$examples/README.md"
if [[ ! -f "$index" ]]; then
  printf 'Missing examples index: %s\n' "$index" >&2
  exit 1
fi

shopt -s nullglob dotglob
status=0
for directory in "$examples"/*/; do
  readme="${directory}README.md"
  link="${readme#"$examples/"}"
  if [[ ! -f "$readme" ]]; then
    printf 'Missing README: %s\n' "$readme" >&2
    status=1
  fi
  if ! grep -Fq -e "]($link)" -e "](./$link)" -- "$index"; then
    printf 'Missing link in %s: %s\n' "$index" "$link" >&2
    status=1
  fi
done

if (( status == 0 )); then
  printf 'All examples have a README and an index link.\n'
fi
exit "$status"
