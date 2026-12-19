#!/usr/bin/env bash
set -euo pipefail

PROJECT_NAME="${COMPOSE_PROJECT_NAME:-cinebook}"
TIMEOUT_SECONDS="${WAIT_TIMEOUT_SECONDS:-90}"
DEADLINE=$(( $(date +%s) + TIMEOUT_SECONDS ))

echo "Waiting up to ${TIMEOUT_SECONDS}s for containers in project '${PROJECT_NAME}' to become healthy..."

while true; do
  container_ids="$(docker compose -p "$PROJECT_NAME" ps -q)"

  if [[ -z "$container_ids" ]]; then
    echo "No containers found for project '${PROJECT_NAME}'." >&2
    exit 1
  fi

  all_healthy=true
  while IFS= read -r id; do
    [[ -z "$id" ]] && continue
    name="$(docker inspect --format '{{.Name}}' "$id" | sed 's|^/||')"
    state="$(docker inspect --format '{{.State.Status}}' "$id")"
    health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id")"

    if [[ "$state" == "exited" || "$state" == "dead" ]]; then
      echo "Container '${name}' is in state '${state}'." >&2
      docker compose -p "$PROJECT_NAME" ps >&2
      exit 1
    fi

    if [[ "$health" == "unhealthy" ]]; then
      echo "Container '${name}' reported unhealthy." >&2
      docker compose -p "$PROJECT_NAME" ps >&2
      exit 1
    fi

    if [[ "$health" != "healthy" && !( "$health" == "none" && "$state" == "running" ) ]]; then
      all_healthy=false
    fi
  done <<< "$container_ids"

  if [[ "$all_healthy" == true ]]; then
    echo "All containers are healthy."
    docker compose -p "$PROJECT_NAME" ps
    exit 0
  fi

  if [[ $(date +%s) -ge $DEADLINE ]]; then
    echo "Timed out waiting for containers to become healthy." >&2
    docker compose -p "$PROJECT_NAME" ps >&2
    exit 1
  fi

  sleep 2
done
