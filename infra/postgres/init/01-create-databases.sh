#!/usr/bin/env bash
set -euo pipefail

create_service_db() {
  local db_name="$1"
  local role_name="$2"
  local role_password="$3"

  echo "Creating database '${db_name}' and role '${role_name}'..."

  psql -v ON_ERROR_STOP=1 \
    --username "$POSTGRES_USER" \
    --dbname postgres \
    -v db_name="$db_name" \
    -v role_name="$role_name" \
    -v role_password="$role_password" <<'EOSQL'
CREATE ROLE :"role_name" WITH LOGIN PASSWORD :'role_password';
CREATE DATABASE :"db_name" OWNER :"role_name";
REVOKE ALL ON DATABASE :"db_name" FROM PUBLIC;
GRANT ALL PRIVILEGES ON DATABASE :"db_name" TO :"role_name";
EOSQL

  psql -v ON_ERROR_STOP=1 \
    --username "$POSTGRES_USER" \
    --dbname "$db_name" \
    -v role_name="$role_name" <<'EOSQL'
ALTER SCHEMA public OWNER TO :"role_name";
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO :"role_name";
EOSQL
}

create_service_db "cinebook_auth" "cinebook_auth" "${AUTH_DB_PASSWORD:-cinebook_auth_dev}"
create_service_db "cinebook_catalog" "cinebook_catalog" "${CATALOG_DB_PASSWORD:-cinebook_catalog_dev}"
create_service_db "cinebook_booking" "cinebook_booking" "${BOOKING_DB_PASSWORD:-cinebook_booking_dev}"
create_service_db "cinebook_payment" "cinebook_payment" "${PAYMENT_DB_PASSWORD:-cinebook_payment_dev}"
create_service_db "cinebook_notification" "cinebook_notification" "${NOTIFICATION_DB_PASSWORD:-cinebook_notification_dev}"

echo "All CineBook service databases created."
