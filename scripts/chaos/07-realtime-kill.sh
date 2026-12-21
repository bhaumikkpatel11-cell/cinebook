#!/usr/bin/env bash
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

restore() { docker start cinebook-realtime-1-1 >/dev/null 2>&1 || true; wait_healthy || true; }
trap restore EXIT

echo "=== Chaos 07: Killing realtime-1 while socket.io client is connected ==="
set +e
PROBE_OUT="$(node "${SCRIPT_DIR}/realtime-probe.mjs" 2>&1)"
PROBE_EXIT=$?
set -e
echo "$PROBE_OUT"

T0=$(date +%s)
docker start cinebook-realtime-1-1 >/dev/null
wait_healthy
REC_SEC=$(( $(date +%s) - T0 ))

set +e
INV_OUT="$(run_invariants 8000)"
INV_EXIT=$?
set -e
VERDICT="PASS"
if [[ $PROBE_EXIT -ne 0 || $INV_EXIT -ne 0 ]]; then VERDICT="FAIL"; fi
LAST_LINE="$(echo "$PROBE_OUT" | tail -n 1)"
echo "[07-realtime-kill] ${VERDICT} — ${LAST_LINE}; realtime-1 restart=${REC_SEC}s"
append_result "07. Realtime instance killed" "$VERDICT" "Stopped \`cinebook-realtime-1-1\` while a Socket.IO client was connected through the gateway." "$LAST_LINE" "realtime-1 restarted & healthy in ${REC_SEC}s." "$INV_OUT"
[[ "$VERDICT" == "PASS" ]]
