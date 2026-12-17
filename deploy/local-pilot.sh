#!/usr/bin/env bash
set -euo pipefail
umask 077
unset PGHOSTADDR PGSERVICE
cd "$(dirname "$0")/.."
root="$HOME/Library/Application Support/AirfreightPilot"
mkdir -p "$root"
chmod 700 "$root"
export PGHOST="$root" PGPORT=55198 PGUSER=pilot_owner PGDATABASE=postgres
if [[ ! -f "$root/data/PG_VERSION" ]]; then
  initdb -D "$root/data" --locale=C --encoding=UTF8 --auth-local=trust --auth-host=reject --username="$PGUSER" --no-instructions >/dev/null
fi
if ! pg_ctl -D "$root/data" status >/dev/null; then
  pg_ctl -D "$root/data" -l "$root/postgres.log" -o "-c listen_addresses='' -k '$root' -p $PGPORT" -w start
fi
if [[ ! -e "$root/initialized" ]]; then
  psql -X -v ON_ERROR_STOP=1 -c 'CREATE ROLE pilot_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
  createdb airfreight_pilot
  for sql in db/migrations/000[1-5]_*.sql; do
    psql -X -v ON_ERROR_STOP=1 -d airfreight_pilot -v runtime_role=pilot_runtime -f "$sql" >/dev/null
  done
  touch "$root/initialized"
fi
if [[ ! -f "$root/accounts.json" ]]; then
  python3 - "$root" <<'PY'
import pathlib,sys,secrets,hashlib,json
root=pathlib.Path(sys.argv[1])
keys={}
for number in range(1,4):
    code=secrets.token_hex(24)
    with (root/f'Acces-{number}.txt').open('x') as out:
        out.write(code+'\n')
    keys['local-pilot-'+str(number)]=hashlib.sha256(code.encode()).hexdigest()
(root/'accounts.json').write_text(json.dumps(keys))
PY
fi
if [[ ! -f "$root/api/Tms.Api.dll" || "${1:-}" == "--build" ]]; then
  package=$(bash deploy/package-pilot.sh | tail -1)
  unzip -qo "$package" -d "$root/api"
fi
export ASPNETCORE_ENVIRONMENT=LocalPilot DOTNET_ENVIRONMENT=LocalPilot
export Pilot__Enabled=true Pilot__Accounts="$root/accounts.json"
export ConnectionStrings__Tms="Host=$root;Port=$PGPORT;Database=airfreight_pilot;Username=pilot_runtime;Pooling=false"
export Logging__LogLevel__Default=Warning
cd "$root/api"
exec dotnet Tms.Api.dll
