# Runs ONLY the isolated reliability suite (concurrency, portal storage,
# agent scoping, confirmation, validation gaps, browser tests) against the
# dedicated test stack (own Postgres, app, portal volumes) — existing demo
# data is never touched.
#
# Usage: powershell -ExecutionPolicy Bypass -File scripts/test-isolated.ps1
$ErrorActionPreference = "Stop"
$env:Path = "C:\Program Files\Docker\Docker\resources\bin;" + $env:Path

docker compose up -d --build db-test app-test portal-test | Out-Null

$deadline = (Get-Date).AddSeconds(300)
$healthy = $false
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 5
  $status = (docker compose ps app-test --format "{{.Status}}" 2>$null) -join ""
  if ("$status" -match "healthy") { $healthy = $true; break }
}
if (-not $healthy) { throw "app-test did not become healthy in time" }

docker compose run --rm --no-deps --entrypoint sh test -c "npx prisma generate && npm run test:isolated"
exit $LASTEXITCODE
