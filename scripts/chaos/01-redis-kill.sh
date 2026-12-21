#!/usr/bin/env bash
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

restore() { docker start cinebook-redis-1 >/dev/null 2>&1 || true; wait_healthy || true; }
trap restore EXIT

OUT="${TMP_DIR}/01-redis.json"
echo "=== Chaos 01: Killing Redis for 60s during load ==="
DURATION_SEC=80 CONCURRENCY=5 OUT_FILE="$OUT" node "${SCRIPT_DIR}/bg-load.mjs" >/dev/null &
LOAD_PID=$!
sleep 8
docker stop cinebook-redis-1 >/dev/null
echo "Redis stopped; holding for 60s..."
sleep 60
T0=$(date +%s)
docker start cinebook-redis-1 >/dev/null
wait_healthy || true
REC_SEC=$(( $(date +%s) - T0 ))
wait "$LOAD_PID" || true
EXITED="$(docker ps -a --filter 'name=cinebook-' --filter 'status=exited' --format '{{.Names}}' | tr '\n' ' ' | sed 's/ *$//')"

sleep 15
set +e
INV_OUT="$(run_invariants 12000)"
INV_EXIT=$?
set -e
SUMMARY="$(node -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(\`holds=\${j.totalHolds} (201=\${j.holds201}, 409=\${j.holds409}, err=\${j.holdsErr} [\${j.holdErrorRatePct}%], p95=\${j.holdP95Ms}ms), confirmed=\${j.confirmed}\`);" "$OUT")"
VERDICT="PASS"
if [[ $INV_EXIT -ne 0 || -n "$EXITED" ]]; then VERDICT="FAIL"; fi
NOTE="Redis restarted in ${REC_SEC}s."
if [[ -n "$EXITED" ]]; then NOTE="${NOTE} Crashed containers (missing pool.on('error') / idle tx timeout): ${EXITED}"; fi
echo "[01-redis-kill] ${VERDICT} — ${SUMMARY}; ${NOTE}"
append_result "01. Redis killed for 60s" "$VERDICT" "Stopped \`cinebook-redis-1\` for 60 s during concurrent booking load." "$SUMMARY" "$NOTE" "$INV_OUT"
[[ "$VERDICT" == "PASS" ]]
