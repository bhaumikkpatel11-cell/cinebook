#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
COMPOSE_DIR="${ROOT_DIR}/infra/compose"
PROJECT_NAME="cinebook"

compose_files=()
while IFS= read -r file; do
  compose_files+=(-f "$file")
done < <(find "$COMPOSE_DIR" -maxdepth 1 -type f -name '*.yml' | LC_ALL=C sort)

if [[ ${#compose_files[@]} -eq 0 ]]; then
  echo "No compose files found in ${COMPOSE_DIR}" >&2
  exit 1
fi

compose_args=(-p "$PROJECT_NAME")
if [[ -f "${ROOT_DIR}/.env" ]]; then
  compose_args+=(--env-file "${ROOT_DIR}/.env")
fi
compose_args+=("${compose_files[@]}")

cmd="${1:-}"
shift || true

case "$cmd" in
  up)
    docker compose "${compose_args[@]}" up -d --remove-orphans "$@"
    ;;
  down)
    docker compose "${compose_args[@]}" down "$@"
    ;;
  logs)
    docker compose "${compose_args[@]}" logs -f "$@"
    ;;
  ps)
    docker compose "${compose_args[@]}" ps "$@"
    ;;
  reset)
    read -r -p "This will stop all containers and DELETE all CineBook Docker volumes. Continue? [y/N] " confirm
    if [[ "$confirm" =~ ^[Yy]$ ]]; then
      docker compose "${compose_args[@]}" down -v
    else
      echo "Reset cancelled."
    fi
    ;;
  *)
    echo "Usage: ./scripts/dev.sh {up|down|logs [service]|ps|reset}" >&2
    exit 1
    ;;
esac
