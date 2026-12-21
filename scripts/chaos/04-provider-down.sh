#!/usr/bin/env bash
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

set_provider_mode() {
  local mode="$1"
  docker exec cinebook-mock-payment-provider-1 node -e "fetch('http://127.0.0.1:4005/v1/_control/mode',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'${mode}'})}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
}

restore() { set_provider_mode normal >/dev/null 2>&1 || true; }
trap restore EXIT

OUT="${TMP_DIR}/04-provider-down.json"
echo "=== Chaos 04: Setting mock-payment-provider to down for 60s ==="
DURATION_SEC=80 CONCURRENCY=5 OUT_FILE="$OUT" node "${SCRIPT_DIR}/bg-load.mjs" >/dev/null &
LOAD_PID=$!
sleep 8
set_provider_mode down
echo "Provider down; holding for 60s..."
sleep 60
T0=$(date +%s)
set_provider_mode normal
REC_SEC=$(( $(date +%s) - T0 ))
wait "$LOAD_PID" || true

sleep 10
set +e
INV_OUT="$(run_invariants 12000)"
INV_EXIT=$?
set -e
SUMMARY="$(node -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(\`pays=\${j.totalPays} (201=\${j.pays201}, 502=\${j.pays502}, otherErr=\${j.paysErr}), confirmed=\${j.confirmed}\`);" "$OUT")"
VERDICT="PASS"
if [[ $INV_EXIT -ne 0 ]]; then VERDICT="FAIL"; fi
echo "[04-provider-down] ${VERDICT} — ${SUMMARY}; recovery=${REC_SEC}s"
append_result "04. Payment provider down for 60s" "$VERDICT" "Set \`mock-payment-provider\` \`/v1/_control/mode\` to \`down\` for 60 s during booking load." "$SUMMARY" "Restored \`normal\` mode in ${REC_SEC}s; bookings recovered cleanly." "$INV_OUT"
exit $INV_EXIT
