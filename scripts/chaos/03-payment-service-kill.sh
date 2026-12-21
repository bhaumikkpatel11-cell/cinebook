#!/usr/bin/env bash
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

restore() { docker start cinebook-payment-service-1 >/dev/null 2>&1 || true; wait_healthy || true; }
trap restore EXIT

OUT="${TMP_DIR}/03-payment-service.json"
echo "=== Chaos 03: Killing payment-service for 60s mid-saga ==="
DURATION_SEC=80 CONCURRENCY=5 OUT_FILE="$OUT" node "${SCRIPT_DIR}/bg-load.mjs" >/dev/null &
LOAD_PID=$!
sleep 8
docker stop cinebook-payment-service-1 >/dev/null
echo "payment-service stopped; holding for 60s..."
sleep 60
T0=$(date +%s)
docker start cinebook-payment-service-1 >/dev/null
wait_healthy
REC_SEC=$(( $(date +%s) - T0 ))
wait "$LOAD_PID" || true

sleep 12
set +e
INV_OUT="$(run_invariants 12000)"
INV_EXIT=$?
set -e
SUMMARY="$(node -e "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(\`holds=\${j.totalHolds} (201=\${j.holds201}, err=\${j.holdsErr}), pays=\${j.totalPays} (201=\${j.pays201}, err=\${j.paysErr}), confirmed=\${j.confirmed}\`);" "$OUT")"
VERDICT="PASS"
if [[ $INV_EXIT -ne 0 ]]; then VERDICT="FAIL"; fi
echo "[03-payment-service-kill] ${VERDICT} — ${SUMMARY}; recovery=${REC_SEC}s"
append_result "03. payment-service killed for 60s" "$VERDICT" "Stopped \`cinebook-payment-service-1\` for 60 s mid-saga during booking load." "$SUMMARY" "payment-service restarted & healthy in ${REC_SEC}s; reconciliation & outbox caught up." "$INV_OUT"
exit $INV_EXIT
