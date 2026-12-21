#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
CHAOS_MD="${ROOT_DIR}/load-tests/CHAOS.md"
TMP_DIR="${ROOT_DIR}/load-tests/results/chaos"
mkdir -p "$TMP_DIR"

ensure_chaos_header() {
  if [[ ! -f "$CHAOS_MD" ]]; then
    cat > "$CHAOS_MD" << 'EOF'
# CineBook Chaos Experiment Results

Each experiment runs real booking traffic against the 18-container Compose stack, injects a failure, observes errors/latency, restores the component, lets the system settle, and runs the 8-rule cross-database invariant checker.

EOF
  fi
}

append_result() {
  local title="$1"
  local verdict="$2"
  local what_done="$3"
  local observed="$4"
  local recovery="$5"
  local inv_out="$6"
  ensure_chaos_header
  {
    echo "## ${title} — **${verdict}**"
    echo ""
    echo "- **Injected:** ${what_done}"
    echo "- **Observed:** ${observed}"
    echo "- **Recovery:** ${recovery}"
    echo ""
    echo "### Invariants"
    echo ""
    echo '```text'
    echo "$inv_out"
    echo '```'
    echo ""
  } >> "$CHAOS_MD"
}

run_invariants() {
  local settle_ms="${1:-10000}"
  node "${ROOT_DIR}/scripts/invariants/check.mjs" --settle-ms "$settle_ms" 2>&1
}

wait_healthy() {
  "${ROOT_DIR}/scripts/wait-for-healthy.sh" >/dev/null
}

ensure_stack_healthy() {
  # Restart any container that exited during a prior chaos experiment while preserving high rate limits during chaos runs.
  if [[ "${CHAOS_HIGH_LIMITS:-0}" == "1" ]]; then
    GATEWAY_GLOBAL_RATE_LIMIT=200000 \
    AUTH_SIGNUP_RATE_LIMIT=50000 \
    AUTH_LOGIN_RATE_LIMIT=50000 \
    COMPOSE_PROFILES=app "${ROOT_DIR}/scripts/dev.sh" up >/dev/null
  else
    COMPOSE_PROFILES=app "${ROOT_DIR}/scripts/dev.sh" up >/dev/null
  fi
  wait_healthy
}
