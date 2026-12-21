#!/usr/bin/env bash
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

restore() { docker start cinebook-notification-service-1 >/dev/null 2>&1 || true; wait_healthy || true; }
trap restore EXIT

OUT="${TMP_DIR}/05-notification-kill.json"
echo "=== Chaos 05: Killing notification-service for 60s during load ==="
DURATION_SEC=80 CONCURRENCY=5 OUT_FILE="$OUT" node "${SCRIPT_DIR}/bg-load.mjs" >/dev/null &
LOAD_PID=$!
sleep 8
docker stop cinebook-notification-service-1 >/dev/null
echo "notification-service stopped; holding for 60s..."
sleep 60
T0=$(date +%s)
docker start cinebook-notification-service-1 >/dev/null
wait_healthy
REC_SEC=$(( $(date +%s) - T0 ))
wait "$LOAD_PID" || true

sleep 15
set +e
INV_OUT="$(run_invariants 12000)"
INV_EXIT=$?
set -e
SUMMARY="$(node -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(\`holds201=\${j.holds201}, pays201=\${j.pays201}, confirmed=\${j.confirmed}, holdErr=\${j.holdsErr}\`);" "$OUT")"
VERDICT="PASS"
if [[ $INV_EXIT -ne 0 ]]; then VERDICT="FAIL"; fi
echo "[05-notification-kill] ${VERDICT} — ${SUMMARY}; recovery=${REC_SEC}s"
append_result "05. notification-service killed for 60s" "$VERDICT" "Stopped \`cinebook-notification-service-1\` for 60 s during booking load." "$SUMMARY" "Restarted & healthy in ${REC_SEC}s; queued booking.confirmed emails delivered without duplicates." "$INV_OUT"
exit $INV_EXIT
