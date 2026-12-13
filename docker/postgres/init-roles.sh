#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "postgres" <<-EOSQL
  SELECT 'CREATE DATABASE ' || quote_ident('${POSTGRES_TEST_DB}')
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${POSTGRES_TEST_DB}')\gexec

  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_DB_USER}') THEN
      EXECUTE format(
        'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
        '${APP_DB_USER}',
        '${APP_DB_PASSWORD}'
      );
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${OUTBOX_DB_USER:-stacksign_outbox_runner}') THEN
      EXECUTE format(
        'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
        '${OUTBOX_DB_USER:-stacksign_outbox_runner}',
        '${OUTBOX_DB_PASSWORD:-stacksign_outbox_dev_pass}'
      );
    END IF;
  END
  \$\$;

  GRANT CONNECT ON DATABASE "${POSTGRES_DB}" TO "${APP_DB_USER}";
  GRANT CONNECT ON DATABASE "${POSTGRES_TEST_DB}" TO "${APP_DB_USER}";
  GRANT CONNECT ON DATABASE "${POSTGRES_DB}" TO "${OUTBOX_DB_USER:-stacksign_outbox_runner}";
  GRANT CONNECT ON DATABASE "${POSTGRES_TEST_DB}" TO "${OUTBOX_DB_USER:-stacksign_outbox_runner}";
EOSQL
