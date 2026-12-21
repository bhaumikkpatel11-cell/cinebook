#!/usr/bin/env bash
set -euo pipefail

SCENARIO="${1:-}"
if [[ -z "$SCENARIO" ]]; then
  echo "Usage: bash scripts/loadtest.sh <browse|booking-flow|hot-seat|soak>" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
RESULTS_DIR="${ROOT_DIR}/load-tests/results"
RESULTS_MD="${ROOT_DIR}/load-tests/RESULTS.md"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SUMMARY_JSON="${RESULTS_DIR}/${SCENARIO}-${STAMP}.json"
HTML_REPORT="${RESULTS_DIR}/${SCENARIO}-${STAMP}.html"
STATS_CSV="${RESULTS_DIR}/${SCENARIO}-${STAMP}-docker-stats.csv"

mkdir -p "$RESULTS_DIR"

compose_files=()
while IFS= read -r file; do
  compose_files+=(-f "$file")
done < <(find "${ROOT_DIR}/infra/compose" -maxdepth 1 -type f -name '*.yml' | LC_ALL=C sort)

compose_args=(-p cinebook --env-file "${ROOT_DIR}/.env" "${compose_files[@]}")

restore_gateway() {
  echo "=== Restoring gateway with default rate limits ==="
  unset GATEWAY_GLOBAL_RATE_LIMIT AUTH_SIGNUP_RATE_LIMIT AUTH_LOGIN_RATE_LIMIT
  COMPOSE_PROFILES=app docker compose "${compose_args[@]}" up -d --no-deps --force-recreate gateway >/dev/null
  "${ROOT_DIR}/scripts/wait-for-healthy.sh" >/dev/null
}
trap restore_gateway EXIT

echo "=== Temporarily raising gateway rate limits for load test: ${SCENARIO} ==="
GATEWAY_GLOBAL_RATE_LIMIT=200000 \
AUTH_SIGNUP_RATE_LIMIT=50000 \
AUTH_LOGIN_RATE_LIMIT=50000 \
COMPOSE_PROFILES=app docker compose "${compose_args[@]}" up -d --no-deps --force-recreate gateway >/dev/null
"${ROOT_DIR}/scripts/wait-for-healthy.sh" >/dev/null

# Optional docker stats sampler for soak test
STATS_PID=""
if [[ "$SCENARIO" == "soak" ]]; then
  echo "timestamp,container,cpu_perc,mem_usage,mem_perc" > "$STATS_CSV"
  (
    while true; do
      ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      docker stats --no-stream --format "${ts},{{.Name}},{{.CPUPerc}},{{.MemUsage}},{{.MemPerc}}" >> "$STATS_CSV" 2>/dev/null || true
      sleep 30
    done
  ) &
  STATS_PID="$!"
fi

cleanup_stats() {
  if [[ -n "$STATS_PID" ]]; then
    kill "$STATS_PID" 2>/dev/null || true
    wait "$STATS_PID" 2>/dev/null || true
  fi
}

# Build Docker path safely for Git Bash on Windows (MSYS_NO_PATHCONV prevents /work rewriting)
HOST_LOADTESTS="$ROOT_DIR/load-tests"
if command -v cygpath >/dev/null 2>&1; then
  HOST_LOADTESTS="$(cygpath -w "$HOST_LOADTESTS")"
fi

K6_ENV_ARGS=(-e "BASE_URL=http://gateway:8080")
if [[ -n "${HOT_SEAT_USERS:-}" ]]; then K6_ENV_ARGS+=(-e "HOT_SEAT_USERS=${HOT_SEAT_USERS}"); fi
if [[ -n "${SEAT_CODE:-}" ]]; then K6_ENV_ARGS+=(-e "SEAT_CODE=${SEAT_CODE}"); fi
if [[ -n "${SOAK_DURATION:-}" ]]; then K6_ENV_ARGS+=(-e "SOAK_DURATION=${SOAK_DURATION}"); fi
if [[ -n "${SOAK_VUS:-}" ]]; then K6_ENV_ARGS+=(-e "SOAK_VUS=${SOAK_VUS}"); fi
if [[ -n "${USER_POOL_SIZE:-}" ]]; then K6_ENV_ARGS+=(-e "USER_POOL_SIZE=${USER_POOL_SIZE}"); fi

OUT_JSON_ARGS=()
if [[ "$SCENARIO" == "browse" || "$SCENARIO" == "booking-flow" ]]; then
  OUT_JSON_ARGS=(--out "json=/work/results/${SCENARIO}-${STAMP}-raw.json")
fi

echo "=== Running grafana/k6 ${SCENARIO}.js ==="
set +e
MSYS_NO_PATHCONV=1 docker run --rm \
  --network cinebook \
  -v "${HOST_LOADTESTS}:/work" \
  -w /work \
  -e "K6_WEB_DASHBOARD=true" \
  -e "K6_WEB_DASHBOARD_EXPORT=/work/results/${SCENARIO}-${STAMP}.html" \
  "${K6_ENV_ARGS[@]}" \
  grafana/k6:latest run \
  --summary-trend-stats="avg,min,med,max,p(90),p(95),p(99)" \
  --summary-export="/work/results/${SCENARIO}-${STAMP}.json" \
  "${OUT_JSON_ARGS[@]}" \
  "${SCENARIO}.js"
K6_EXIT=$?
set -e

cleanup_stats

echo "=== Running invariant checker ==="
set +e
INV_OUT="$(node "${ROOT_DIR}/scripts/invariants/check.mjs" --settle-ms 4000 2>&1)"
INV_EXIT=$?
set -e
echo "$INV_OUT"

# Append summary to load-tests/RESULTS.md
HOST_CPU="$(docker info --format '{{.NCPU}}' 2>/dev/null || echo 'unknown')"
HOST_MEM="$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 'unknown')"

node -e "
const fs = require('fs');
const path = process.argv[1];
const scenario = process.argv[2];
const stamp = process.argv[3];
const mdPath = process.argv[4];
const invOut = process.argv[5];
const k6Exit = Number(process.argv[6]);
const cpu = process.argv[7];
const memBytes = Number(process.argv[8]) || 0;
const memGiB = memBytes ? (memBytes / (1024**3)).toFixed(2) + ' GiB' : 'unknown';

const exists = fs.existsSync(mdPath);
let header = exists ? '' : '# CineBook Load Test Results\\n\\n';
let section = '\\n## ' + scenario + ' (' + stamp + ')\\n\\n';
section += '- **Environment:** Docker ' + cpu + ' CPUs, ' + memGiB + ' RAM limit\\n';
section += '- **k6 exit code:** ' + k6Exit + '\\n';

if (fs.existsSync(path)) {
  const j = JSON.parse(fs.readFileSync(path, 'utf8'));
  const m = j.metrics || {};
  const fmt = (obj, k) => (obj && obj[k] !== undefined ? (Math.round(obj[k] * 100) / 100) : 'n/a');
  const reqs = m.http_reqs || {};
  const fail = m.http_req_failed || {};
  const dur = m.http_req_duration || {};
  const vus = m.vus_max || {};
  section += '- **VUs max:** ' + fmt(vus, 'max') + '\\n';
  section += '- **Requests:** ' + fmt(reqs, 'count') + ' (' + fmt(reqs, 'rate') + ' req/s)\\n';
  section += '- **HTTP failed rate:** ' + (fail.value !== undefined ? (fail.value * 100).toFixed(2) + '%' : 'n/a') + '\\n';
  section += '- **HTTP latency:** p50=' + fmt(dur, 'med') + ' ms · p95=' + fmt(dur, 'p(95)') + ' ms · p99=' + fmt(dur, 'p(99)') + ' ms\\n';
  for (const key of ['catalog_duration', 'seat_map_duration', 'hold_duration', 'payment_duration', 'hold_to_confirmed_duration', 'unexpected_errors', 'seat_conflicts_409', 'bookings_confirmed', 'hot_seat_201', 'hot_seat_409', 'hot_seat_other']) {
    if (m[key]) {
      if (m[key].count !== undefined && m[key]['p(95)'] === undefined) {
        section += '- **' + key + ':** count=' + m[key].count + '\\n';
      } else if (m[key].value !== undefined) {
        section += '- **' + key + ':** ' + (m[key].value * 100).toFixed(2) + '%\\n';
      } else {
        section += '- **' + key + ':** p50=' + fmt(m[key], 'med') + ' ms · p95=' + fmt(m[key], 'p(95)') + ' ms · p99=' + fmt(m[key], 'p(99)') + ' ms\\n';
      }
    }
  }
} else {
  section += '- *(no summary JSON produced)*\\n';
}

section += '\\n### Invariants\\n\\n\`\`\`text\\n' + invOut.trim() + '\\n\`\`\`\\n';
fs.appendFileSync(mdPath, header + section);
" "$SUMMARY_JSON" "$SCENARIO" "$STAMP" "$RESULTS_MD" "$INV_OUT" "$K6_EXIT" "$HOST_CPU" "$HOST_MEM"

echo "=== Saved: ${SUMMARY_JSON} and ${HTML_REPORT} ==="
echo "=== Appended summary to load-tests/RESULTS.md ==="
exit $(( K6_EXIT != 0 ? K6_EXIT : INV_EXIT ))
