#!/usr/bin/env bash
# Glacier Align AI TEST instance (separate from live /workspace/glacier-align-host).
#   ./run.sh start | stop | restart-server | status | keepalive
# Port 18760, data in ./data, its own cloudflared quick tunnel (bin/cloudflared-aitest).
set -u
ROOT=/workspace/glacier-align-ai
PORT=18760
LOGS=$ROOT/logs
mkdir -p "$LOGS" "$ROOT/data"
SPID=$LOGS/server.pid; TPID=$LOGS/tunnel.pid; KPID=$LOGS/keepalive.pid

alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

secret() {
  local f=$ROOT/data/reset-secret
  [ -s "$f" ] || { (umask 077; head -c 24 /dev/urandom | base64 | tr -d '/+=' > "$f"); }
  cat "$f"
}

tunnel_url() { grep -ao 'https://[a-z0-9-]*\.trycloudflare\.com' "$LOGS/tunnel.log" 2>/dev/null | tail -1; }

start_server() {
  alive "$SPID" && { echo "server up pid $(cat $SPID)"; return; }
  local base; base=$(cat "$LOGS/tunnel-url.txt" 2>/dev/null || echo "http://127.0.0.1:$PORT")
  ( cd "$ROOT/app" && PORT=$PORT \
    ALIGN_DATA_PATH=$ROOT/data/state.json \
    ALIGN_LINKS_PATH=$ROOT/data/links.txt \
    ALIGN_RESET_SECRET="$(secret)" \
    ALIGN_BASE_URL="$base" \
    ALIGN_SELF_RESET_PLAYERS=crow-test \
    ALIGN_AI_PROVIDER=ollama \
    ALIGN_AI_MODEL=qwen2.5:7b-instruct \
    ALIGN_AI_TIMEOUT_MS=150000 \
    ALIGN_AI_THREADS=6 \
    ALIGN_AI_TEST_HOOKS=1 \
    setsid nohup nice -n 5 node server/server.js --aitest-18760 >> "$LOGS/server.log" 2>&1 < /dev/null &
  )
  sleep 1.5; pgrep -f 'server/server.js --aitest-18760' | head -1 > "$SPID"
  echo "server started pid $(cat $SPID)"
}

start_tunnel() {
  alive "$TPID" && { echo "tunnel up pid $(cat $TPID) $(tunnel_url)"; return 0; }
  : > "$LOGS/tunnel.log"
  setsid nohup nice -n 5 "$ROOT/bin/run-cloudflared-aitest.sh" tunnel --url http://127.0.0.1:$PORT \
    --no-autoupdate --edge-ip-version 4 >> "$LOGS/tunnel.log" 2>&1 < /dev/null &
  echo $! > "$TPID"
  local u=""
  for i in $(seq 1 60); do
    u=$(tunnel_url)
    [ -n "$u" ] && grep -q "Registered tunnel connection" "$LOGS/tunnel.log" && break
    if grep -q "status 429\|Tunnelstore request failed" "$LOGS/tunnel.log"; then
      echo "tunnel rate-limited (429)"; kill "$(cat $TPID)" 2>/dev/null; rm -f "$TPID"; return 3
    fi
    sleep 1
  done
  [ -n "$u" ] || { echo "no tunnel url"; return 1; }
  echo "$u" > "$LOGS/tunnel-url.txt"
  echo "tunnel started pid $(cat $TPID) $u"
}

# Start the tunnel, backing off on 429: 1, 2, 4, 8, 15, 15... minutes.
tunnel_with_backoff() {
  local wait=60
  until start_tunnel; do
    echo "$(date '+%F %T') retry tunnel in ${wait}s"; sleep $wait
    wait=$(( wait * 2 )); [ $wait -gt 900 ] && wait=900
  done
}

keepalive_loop() {
  while true; do
    alive "$SPID" || { echo "$(date '+%F %T') server down, starting" >> "$LOGS/keepalive.log"; start_server >> "$LOGS/keepalive.log"; }
    alive "$TPID" || { echo "$(date '+%F %T') tunnel down, starting (URL will change)" >> "$LOGS/keepalive.log"; tunnel_with_backoff >> "$LOGS/keepalive.log" 2>&1; restart_server >> "$LOGS/keepalive.log"; }
    sleep 20
  done
}

stop_server() { pkill -f 'server/server.js --aitest-18760'; sleep 1; rm -f "$SPID"; }
restart_server() { stop_server; sleep 1; start_server; }

case "${1:-status}" in
  start) start_server
         alive "$KPID" || { setsid nohup "$0" keepalive >/dev/null 2>&1 < /dev/null & echo $! > "$KPID"; } ;;
  keepalive) keepalive_loop ;;
  restart-server) restart_server ;;
  stop) alive "$KPID" && kill "$(cat $KPID)"; rm -f "$KPID"; stop_server
        alive "$TPID" && kill "$(cat $TPID)"; rm -f "$TPID" ;;
  status) for f in $SPID $TPID $KPID; do printf '%s: ' "$(basename $f)"; alive $f && echo "up $(cat $f)" || echo down; done
          echo "url: $(cat $LOGS/tunnel-url.txt 2>/dev/null)" ;;
esac
