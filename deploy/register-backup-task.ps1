param([string]$DailyAt = '03:00')
$ErrorActionPreference = 'Stop'
$taskScript = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'backup-task.ps1'))
$taskIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$taskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -File "' + $taskScript + '"')
$taskTrigger = New-ScheduledTaskTrigger -Daily -At $DailyAt
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $taskIdentity -LogonType Interactive -RunLevel Limited
$taskSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20)
Register-ScheduledTask -TaskName 'CopilotoDigital-Backup' -Action $taskAction -Trigger $taskTrigger -Principal $taskPrincipal -Settings $taskSettings -Description 'Copia PostgreSQL verificada y retencion en destino independiente; requiere sesion y Docker disponibles.' -Force | Out-Null
Write-Output 'Tarea CopilotoDigital-Backup registrada para el usuario actual. Requiere sesion iniciada y Docker disponible.'
