# Smoke test for the full Docker stack. Run after: docker compose up -d --build
# Exit code 1 if any check fails.
$failed = 0
function Check([string]$name, [scriptblock]$test) {
  try {
    if (& $test) { Write-Host "PASS  $name" } else { Write-Host "FAIL  $name"; $script:failed++ }
  } catch {
    Write-Host "FAIL  $name ($($_.Exception.Message))"; $script:failed++
  }
}

Check 'all services healthy' {
  $rows = docker compose ps --format '{{.Service}} {{.Health}}'
  @($rows | Where-Object { $_ -match '^(api|analytics|postgres|redis) ' -and $_ -notmatch 'healthy' }).Count -eq 0
}
Check 'API /health' { (Invoke-RestMethod http://127.0.0.1:4000/health).data.status -eq 'ok' }
Check 'API /ready (database reachable from the api container)' { (Invoke-RestMethod http://127.0.0.1:4000/ready).data.status -eq 'ready' }
Check 'api runs as non-root' { (docker compose exec -T api whoami).Trim() -ne 'root' }
Check 'worker runs as non-root' { (docker compose exec -T worker whoami).Trim() -ne 'root' }
Check 'analytics runs as non-root' { (docker compose exec -T analytics whoami).Trim() -ne 'root' }
Check 'api reaches analytics on the private network' { (docker compose exec -T api wget -qO- http://analytics:8000/health) -match '"ok"' }
Check 'analytics is NOT reachable from the host' {
  try { Invoke-RestMethod http://127.0.0.1:8000/health -TimeoutSec 3 | Out-Null; $false } catch { $true }
}
Check 'no .env file inside the backend image' {
  $found = docker run --rm --entrypoint sh fincore-backend:local -c "find / -name .env 2>/dev/null"
  [string]::IsNullOrWhiteSpace(($found -join ''))
}

if ($failed) { Write-Host "$failed check(s) failed"; exit 1 } else { Write-Host 'All checks passed'; exit 0 }