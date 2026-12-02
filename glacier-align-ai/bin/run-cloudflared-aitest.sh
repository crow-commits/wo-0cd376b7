#!/usr/bin/env bash
# Test-tunnel wrapper (copy of the live helper's approach, own binary + hosts copy).
set -euo pipefail
HOSTS=/workspace/glacier-align-ai/tmp/hosts-tunnel
BIN=/workspace/glacier-align-ai/bin/cloudflared-aitest
exec unshare --user --map-root-user --mount bash -c '
  set -euo pipefail
  mount --bind "'"$HOSTS"'" /etc/hosts
  exec "'"$BIN"'" "$@"
' bash "$@"
