#!/usr/bin/env bash
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

restore() { docker start cinebook-booking-1-1 >/dev/null 2>&1 || true; wait_healthy || true; }
trap restore EXIT

OUT="${TMP_DIR}/02-booking-replica.json"
echo "=== Chaos 02: Killing booking-1 during load ==="
DURATION_SEC=50 CONCURRENCY=6 OUT_FILE="$OUT" node "${SCRIPT_DIR}/bg-load.mjs" >/dev/null &
LOAD_PID=$!
sleep 8
docker stop cinebook-booking-1-1 >/dev/null
echo "booking-1 stopped; holding for 30s..."
sleep 30
T0=$(date +%s)
docker start cinebook-booking-1-1 >/dev/null
wait_healthy
REC_SEC=$(( $(date +%s) - T0 ))
wait "$LOAD_PID" || true

set +e
INV_OUT="$(run_invariants 12000)"
INV_EXIT=$?
set -e
ERR_OK="$(node -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(j.holdErrorRatePct < 1 ? 'yes' : 'no');" "$OUT")"
SUMMARY="$(node -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(\`holds=\${j.totalHolds} (201=\${j.holds201}, 409=\${j.holds409}, err=\${j.holdsErr} [\${j.holdErrorRatePct}%], p95=\${j.holdP95Ms}ms), confirmed=\${j.confirmed}\`);" "$OUT")"
VERDICT="PASS"
if [[ $INV_EXIT -ne 0 || "$ERR_OK" != "yes" ]]; then VERDICT="FAIL"; fi
echo "[02-booking-replica-kill] ${VERDICT} — ${SUMMARY}; recovery=${REC_SEC}s"
append_result "02. One booking replica killed" "$VERDICT" "Stopped \`cinebook-booking-1-1\` for 30 s during concurrent booking load." "$SUMMARY" "Gateway failed over to booking-2/3; booking-1 healthy again in ${REC_SEC}s." "$INV_OUT"
[[ "$VERDICT" == "PASS" ]]
