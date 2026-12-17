#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d "${TMPDIR:-/tmp}/airfreight-release.XXXXXX")
dotnet publish src/server/Tms.Api -c Release --no-self-contained -o "$out/api"
# Never replace the live anonymous demo bundle with the account-enabled client.
VITE_PILOT=true npm --prefix src/web run build -- --outDir "$out/api/wwwroot"
(cd "$out/api" && zip -q -r "$out/airfreight-pilot.zip" .)
unzip -tq "$out/airfreight-pilot.zip"
echo "$out/airfreight-pilot.zip"
