<#
.SYNOPSIS
Installa un watcher in background (Task Scheduler Windows all'accesso utente) che avvia
automaticamente SpoolSplit quando viene aperto AnycubicSlicerNext.exe (anche facendo doppio clic su un .3mf/.stl).

.PARAMETER SpoolSplitExe
Percorso completo a spoolsplit.exe (opzionale: rileva automaticamente se omesso).
#>
param(
    [string]$SpoolSplitExe = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($SpoolSplitExe)) {
    $candidates = @(
        "$PSScriptRoot\..\src-tauri\target\release\spoolsplit.exe",
        "$env:LOCALAPPDATA\SpoolSplit\spoolsplit.exe",
        "$env:ProgramFiles\SpoolSplit\spoolsplit.exe"
    )
    $SpoolSplitExe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}

if (-not $SpoolSplitExe -or -not (Test-Path $SpoolSplitExe)) {
    Write-Error "Impossibile trovare spoolsplit.exe. Passa -SpoolSplitExe 'C:\percorso\spoolsplit.exe'."
    exit 1
}

$SpoolSplitExe = (Resolve-Path $SpoolSplitExe).Path
$scriptDir = Join-Path $env:LOCALAPPDATA "SpoolSplit"
New-Item -ItemType Directory -Path $scriptDir -Force | Out-Null
$watcherScript = Join-Path $scriptDir "slicer-autostart-watcher.ps1"

$watcherContent = @"
`$exePath = "$SpoolSplitExe"
Register-CimIndicationEvent -Query "SELECT * FROM Win32_ProcessStartTrace WHERE ProcessName = 'AnycubicSlicerNext.exe'" -SourceIdentifier "SpoolSplitSlicerStart" | Out-Null
while (`$true) {
    `$evt = Wait-Event -SourceIdentifier "SpoolSplitSlicerStart" -Timeout 30
    if (`$evt) {
        `$slicerPid = `$evt.SourceEventArgs.NewEvent.ProcessID
        Remove-Event -EventIdentifier `$evt.EventIdentifier
        Start-Process -FilePath `$exePath -ArgumentList "--linked-slicer-pid", "`$slicerPid"
    }
}
"@

Set-Content -Path $watcherScript -Value $watcherContent -Encoding UTF8

$taskName = "SpoolSplit-AnycubicSlicerWatcher"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$watcherScript`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

Write-Host "Task '$taskName' installato e avviato." -ForegroundColor Green
Write-Host "Quando apri AnycubicSlicerNext.exe (anche via .3mf/.stl), SpoolSplit partira collegato al suo PID."
