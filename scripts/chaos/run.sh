#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
source "${SCRIPT_DIR}/common.sh"
TARGET="${1:-all}"

compose_files=()
while IFS= read -r file; do
  compose_files+=(-f "$file")
done < <(find "${ROOT_DIR}/infra/compose" -maxdepth 1 -type f -name '*.yml' | LC_ALL=C sort)
compose_args=(-p cinebook --env-file "${ROOT_DIR}/.env" "${compose_files[@]}")

export CHAOS_HIGH_LIMITS=1
GATEWAY_GLOBAL_RATE_LIMIT=200000 \
AUTH_SIGNUP_RATE_LIMIT=50000 \
AUTH_LOGIN_RATE_LIMIT=50000 \
COMPOSE_PROFILES=app docker compose "${compose_args[@]}" up -d --no-deps --force-recreate gateway >/dev/null
wait_healthy

restore_gateway() {
  echo "=== Restoring gateway default rate limits ==="
  unset CHAOS_HIGH_LIMITS GATEWAY_GLOBAL_RATE_LIMIT AUTH_SIGNUP_RATE_LIMIT AUTH_LOGIN_RATE_LIMIT
  COMPOSE_PROFILES=app docker compose "${compose_args[@]}" up -d --no-deps --force-recreate gateway >/dev/null 2>&1 || true
  ensure_stack_healthy >/dev/null 2>&1 || true
}
trap restore_gateway EXIT

run_one() {
  local script="$1"
  echo ""
  echo ">>> Running ${script}"
  ensure_stack_healthy
  bash "${SCRIPT_DIR}/${script}"
}

case "$TARGET" in
  all)
    FAILED=0
    for s in 01-redis-kill.sh 02-booking-replica-kill.sh 03-payment-service-kill.sh 04-provider-down.sh 05-notification-kill.sh 06-postgres-restart.sh 07-realtime-kill.sh; do
      if ! run_one "$s"; then
        echo "!!! ${s} reported FAIL (continuing so all 7 experiments record results)"
        FAILED=1
      fi
    done
    exit $FAILED
    ;;
  01|redis) run_one 01-redis-kill.sh ;;
  02|booking) run_one 02-booking-replica-kill.sh ;;
  03|payment) run_one 03-payment-service-kill.sh ;;
  04|provider) run_one 04-provider-down.sh ;;
  05|notification) run_one 05-notification-kill.sh ;;
  06|postgres) run_one 06-postgres-restart.sh ;;
  07|realtime) run_one 07-realtime-kill.sh ;;
  *)
    echo "Usage: bash scripts/chaos/run.sh {all|01|02|03|04|05|06|07}" >&2
    exit 1
    ;;
esac
