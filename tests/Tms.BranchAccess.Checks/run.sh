#!/usr/bin/env bash
set -euo pipefail

for tool in dotnet initdb pg_ctl psql; do
    command -v "$tool" >/dev/null || { printf 'Missing required command: %s\n' "$tool" >&2; exit 1; }
done

cd -- "$(dirname -- "$0")/../.."
# A private Unix socket lets parallel runs use the same port without sharing a server.
work=$(mktemp -d /tmp/tms-m1.XXXXXX)
cleanup() {
    if pg_ctl -D "$work/data" status >/dev/null 2>&1; then
        pg_ctl -D "$work/data" -m fast -w stop >/dev/null || return 1
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

initdb -D "$work/data" --locale=C --encoding=UTF8 --auth-local=trust --auth-host=reject \
    --username=tms_owner --no-instructions >/dev/null
if ! pg_ctl -D "$work/data" -l "$work/postgres.log" \
    -o "-c listen_addresses='' -k $work -p 5432" -w -t 25 start >/dev/null; then
    cat "$work/postgres.log" >&2
    exit 1
fi

# libpq hostaddr (including via a service) can override the private socket.
unset PGHOSTADDR PGSERVICE
owner=(psql -X -h "$work" -p 5432 -U tms_owner -v ON_ERROR_STOP=1)
"${owner[@]}" -d postgres -c 'CREATE ROLE tms_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
"${owner[@]}" -d postgres -c 'CREATE DATABASE tms_m1_fixture'
"${owner[@]}" -d tms_m1_fixture -v runtime_role=tms_runtime -f docs/fixtures/m1-branch-access.sql

export TMS_BRANCH_FIXTURE_CONNECTION="Host=$work;Port=5432;Database=tms_m1_fixture;Username=tms_owner"
export TMS_BRANCH_RUNTIME_CONNECTION="Host=$work;Port=5432;Database=tms_m1_fixture;Username=tms_runtime"
if [[ "${1:-}" == --review ]]; then
    npm --prefix src/web ci
    npm --prefix src/web run build
    dotnet run --project tests/Tms.BranchAccess.Checks --configuration Release -- --review "$PWD/src/web/dist"
else
    dotnet run --project tests/Tms.BranchAccess.Checks --configuration Release
fi
