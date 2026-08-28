#!/usr/bin/env bash
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
status=0
for t in "$HERE"/daemon-image-read.mjs "$HERE"/image-attachment.mjs "$HERE"/session-start-order.mjs; do
  echo "=== $(basename "$t") ==="
  node "$t" || status=1
  echo
done
exit "$status"
