$ErrorActionPreference = 'Stop'
$taskProject = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskNode = (Get-Command node -ErrorAction Stop).Source
Set-Location -LiteralPath $taskProject
& $taskNode (Join-Path $taskProject 'apps/api/scripts/backup-scheduled.mjs')
exit $LASTEXITCODE
