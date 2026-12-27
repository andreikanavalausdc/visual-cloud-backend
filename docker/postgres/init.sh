#!/usr/bin/env bash

(
  set -euo pipefail

  psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv users_database USERS_DB_DATABASE
\getenv users_role USERS_DB_USERNAME
\getenv users_password USERS_DB_PASSWORD
\getenv auth_database AUTH_DB_DATABASE
\getenv auth_role AUTH_DB_USERNAME
\getenv auth_password AUTH_DB_PASSWORD

SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'users_role', :'users_password') \gexec
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'auth_role', :'auth_password') \gexec
SELECT format('CREATE DATABASE %I', :'users_database') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'auth_database', :'auth_role') \gexec
SELECT format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', :'users_database') \gexec
SELECT format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', :'auth_database') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'users_database', :'users_role') \gexec
SQL

  psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$USERS_DB_DATABASE" \
    --single-transaction --set "users_role=$USERS_DB_USERNAME" \
    --file /opt/visual-cloud/postgres/users.sql \
    --file /opt/visual-cloud/postgres/install-registration.sql \
    --file /opt/visual-cloud/postgres/install-email-verification.sql --file - <<'SQL'
GRANT USAGE ON SCHEMA app TO :"users_role";
GRANT SELECT ON app.users TO :"users_role";
SQL
)
