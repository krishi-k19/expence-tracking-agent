# Failure-path verification (TEST-MATRIX 4.5): portal down -> run FAILED with
# log -> portal back. The script queues a run while the portal is stopped and
# then verifies that THE EXACT RUN IT QUEUED (by id) reaches FAILED with a
# non-empty log — not just that some older FAILED run exists.
$ErrorActionPreference = "Stop"
$env:Path = "C:\Program Files\Docker\Docker\resources\bin;" + $env:Path
Set-Location (Join-Path $PSScriptRoot "..")

"1. stopping portal..."
docker compose stop portal | Out-Null

"2. queueing an automation run while portal is down..."
$out = docker compose run --rm --entrypoint sh test -c "node scripts/queue-run.mjs"
$match = ($out | Select-String -Pattern "QUEUED (\S+)") | Select-Object -First 1
if (-not $match) { throw "queue-run.mjs did not report a queued run id" }
$runId = $match.Matches[0].Groups[1].Value
"   queued run $runId"

"3. waiting for that exact run to FAIL..."
$deadline = (Get-Date).AddSeconds(90)
$ok = $false
$row = ""
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 5
  $row = (@"
SELECT status, coalesce(log, '') FROM "AutomationRun" WHERE id = '$runId';
"@ | docker compose exec -T db psql -U expense -d expense -t -A -q 2>$null) -join " "
  if ($row -match "^FAILED\|") { $ok = $true; break }
  if ($row -match "^SUCCESS\|") { throw "run $runId unexpectedly succeeded while the portal was down" }
}
if (-not $ok) { if (-not $row) { throw "run $runId not found in the database" } else { throw "run $runId did not fail in time (last state: $row)" } }
$log = $row.Split("|", 2)[1]
if (-not $log -or -not $log.Trim()) { throw "run $runId failed but the failure log is empty" }

"4. restarting portal..."
docker compose start portal | Out-Null

"FAILURE-PATH OK: run $runId FAILED with log captured, portal restored"
