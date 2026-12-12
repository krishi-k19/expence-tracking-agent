# Persistence verification (TEST-MATRIX 0.8 / 5.3)
# Verifies data survives container recreation: down -> up -> check.
# Usage: powershell -File scripts/persistence.ps1
$ErrorActionPreference = "Stop"
$env:Path = "C:\Program Files\Docker\Docker\resources\bin;" + $env:Path
Set-Location (Join-Path $PSScriptRoot "..")

function Login($email) {
  $res = Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:3000/api/auth/login" `
    -Method Post -ContentType "application/json" -Body "{`"email`":`"$email`"}" `
    -SessionVariable session
  return $session
}

"1. capturing pre-state..."
function DbCount($sql) {
  $out = ($sql | docker compose exec -T db psql -U expense -d expense -t -A) | Where-Object { "$_".Trim() -ne "" } | Select-Object -Last 1
  return [int]("$out".Trim())
}
$preUsers = DbCount 'SELECT count(*) FROM "User";'
$prePolicies = DbCount 'SELECT count(*) FROM "PolicyRule";'
"   users=$preUsers policies=$prePolicies"

"2. docker compose down (containers kept volumes)..."
docker compose down | Out-Null

"3. docker compose up..."
docker compose up -d | Out-Null
$healthy = $false
foreach ($i in 1..60) {
  Start-Sleep -Seconds 5
  $s = (docker compose ps app --format "{{.Status}}" 2>$null) -join ""
  if ("$s" -match "healthy") { $healthy = $true; break }
}
if (-not $healthy) { throw "app did not become healthy" }

"4. verifying data survived..."
$postUsers = DbCount 'SELECT count(*) FROM "User";'
$postPolicies = DbCount 'SELECT count(*) FROM "PolicyRule";'
if ($postUsers -ne $preUsers -or $postPolicies -ne $prePolicies) { throw "data lost: users $preUsers->$postUsers, policies $prePolicies->$postPolicies" }

$session = Login "alex@demo.dev"
$me = Invoke-RestMethod -Uri "http://localhost:3000/api/auth/me" -WebSession $session
if ($me.email -ne "alex@demo.dev") { throw "login after recreation failed" }

"5. full report + receipt persistence..."
$headers = @{ }
$report = Invoke-RestMethod -Uri "http://localhost:3000/api/reports" -Method Post -ContentType "application/json" -Body '{"title":"Persistence check"}' -WebSession $session
$png = [Convert]::FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
$boundary = [Guid]::NewGuid().ToString()
$lf = [byte[]][char[]]"`r`n"
$bodyParts = @()
$bodyParts += [Text.Encoding]::ASCII.GetBytes("--$boundary`r`nContent-Disposition: form-data; name=`"file`"; filename=`"r.png`"`r`nContent-Type: image/png`r`n`r`n")
$bodyParts += $png
$bodyParts += [Text.Encoding]::ASCII.GetBytes("`r`n--$boundary--`r`n")
$ms = New-Object System.IO.MemoryStream
foreach ($p in $bodyParts) { $ms.Write($p, 0, $p.Length) }
$upload = Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:3000/api/reports/$($report.id)/receipts" -Method Post -ContentType "multipart/form-data; boundary=$boundary" -Body $ms.ToArray() -WebSession $session
if ($upload.StatusCode -ne 201) { throw "receipt upload failed: $($upload.StatusCode)" }
$receiptId = ($upload.Content | ConvertFrom-Json).id

docker compose down | Out-Null
docker compose up -d | Out-Null
$healthy = $false
foreach ($i in 1..60) {
  Start-Sleep -Seconds 5
  $s = (docker compose ps app --format "{{.Status}}" 2>$null) -join ""
  if ("$s" -match "healthy") { $healthy = $true; break }
}
if (-not $healthy) { throw "app did not become healthy after recreate" }

$session2 = Login "alex@demo.dev"
$report2 = Invoke-RestMethod -Uri "http://localhost:3000/api/reports/$($report.id)" -WebSession $session2
if ($report2.title -ne "Persistence check") { throw "report lost" }
$file2 = Invoke-WebRequest -UseBasicParsing -Uri "http://localhost:3000/api/receipts/$receiptId/file" -WebSession $session2
if ($file2.Content.Length -ne $png.Length) { throw "receipt file bytes lost" }

"PERSISTENCE OK: users=$postUsers policies=$postPolicies, report + receipt file survive recreation"
