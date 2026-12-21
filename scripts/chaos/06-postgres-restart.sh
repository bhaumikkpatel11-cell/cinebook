#!/usr/bin/env bash
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

echo "=== Chaos 06: Restarting Postgres ==="
BEFORE_CONFIRMED="$(docker exec cinebook-postgres-1 psql -U cinebook_admin -d cinebook_booking -tAc "SELECT count(*) FROM bookings WHERE status='CONFIRMED' AND show_id <> '00000000-0000-4000-8000-00000000de30';" | tr -d '[:space:]')"
T0=$(date +%s)
docker restart cinebook-postgres-1 >/dev/null
wait_healthy || true
REC_SEC=$(( $(date +%s) - T0 ))
EXITED="$(docker ps -a --filter 'name=cinebook-' --filter 'status=exited' --format '{{.Names}}' | tr '\n' ' ' | sed 's/ *$//')"
AFTER_CONFIRMED="$(docker exec cinebook-postgres-1 psql -U cinebook_admin -d cinebook_booking -tAc "SELECT count(*) FROM bookings WHERE status='CONFIRMED' AND show_id <> '00000000-0000-4000-8000-00000000de30';" | tr -d '[:space:]')"

set +e
INV_OUT="$(run_invariants 10000)"
INV_EXIT=$?
set -e
VERDICT="PASS"
if [[ $INV_EXIT -ne 0 || "$AFTER_CONFIRMED" -lt "$BEFORE_CONFIRMED" || "$REC_SEC" -gt 30 || -n "$EXITED" ]]; then
  VERDICT="FAIL"
fi
NOTE="Postgres restarted in ${REC_SEC}s (target <=30s)."
if [[ -n "$EXITED" ]]; then NOTE="${NOTE} Crashed containers (missing pool.on('error') on Postgres disconnect): ${EXITED}"; fi
echo "[06-postgres-restart] ${VERDICT} — confirmed=${BEFORE_CONFIRMED}->${AFTER_CONFIRMED}; ${NOTE}"
append_result "06. Postgres restarted" "$VERDICT" "Executed \`docker restart cinebook-postgres-1\`." "confirmed bookings before=${BEFORE_CONFIRMED}, after=${AFTER_CONFIRMED}." "$NOTE" "$INV_OUT"
[[ "$VERDICT" == "PASS" ]]
