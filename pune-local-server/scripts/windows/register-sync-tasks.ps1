# Registers the two scheduled sync tasks on the client Windows machine.
# Run once from an elevated PowerShell (Run as Administrator):
#   powershell -ExecutionPolicy Bypass -File scripts\windows\register-sync-tasks.ps1
#
#   PuneStockSync-Full  every night at 01:00   today + last SYNC_LOOKBACK_DAYS + any gaps
#   PuneStockSync-Heal  every 2 hours, and 5 min after login   today + failed/missing days only (fast)
#   PuneStockServer     at login, always running   API + /monitor dashboard
#
# Keep SCHEDULER_ENABLED=false in .env on this machine: these tasks do the syncing.
#
# If the PC or a store server was off, the next Heal run (max 2h later)
# picks the missed days up automatically.

$ErrorActionPreference = 'Stop'
$ProjectDir = (Resolve-Path "$PSScriptRoot\..\..").Path
$Node = (Get-Command node -ErrorAction Stop).Source
$Script = Join-Path $ProjectDir 'src\scripts\syncStockBalanceDaily.js'
$LogDir = Join-Path $ProjectDir 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Register-SyncTask($Name, $Arguments, $Trigger) {  # $Trigger may be an array of triggers
  $action = New-ScheduledTaskAction -Execute 'cmd.exe' `
    -Argument "/c `"`"$Node`" `"$Script`" $Arguments >> `"$LogDir\task_$($Name).log`" 2>&1`"" `
    -WorkingDirectory $ProjectDir
  $settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Hours 4) `
    -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 15)
  Register-ScheduledTask -TaskName $Name -Action $action -Trigger $Trigger -Settings $settings `
    -User $env:USERNAME -RunLevel Highest -Force | Out-Null
  Write-Host "Registered $Name"
}

# -StartWhenAvailable: if the PC was off at 01:00, the run happens as soon as it is back on.
Register-SyncTask 'PuneStockSync-Full' '' (New-ScheduledTaskTrigger -Daily -At '01:00')

$heal = New-ScheduledTaskTrigger -Once -At '07:00' `
  -RepetitionInterval (New-TimeSpan -Hours 2) -RepetitionDuration (New-TimeSpan -Days 3650)
# Also run 5 minutes after the user logs in (i.e. after the PC was switched
# back on), so days missed while the PC was off are caught up right away.
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$atLogon.Delay = 'PT5M'
Register-SyncTask 'PuneStockSync-Heal' '--heal' @($heal, $atLogon)

# The API server + /monitor dashboard: started at login, kept running with no
# time limit, restarted automatically if it crashes.
$Server = Join-Path $ProjectDir 'src\server.js'
$serverAction = New-ScheduledTaskAction -Execute 'cmd.exe' `
  -Argument "/c `"`"$Node`" `"$Server`" >> `"$LogDir\task_PuneStockServer.log`" 2>&1`"" `
  -WorkingDirectory $ProjectDir
$serverSettings = New-ScheduledTaskSettingsSet `
  -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
$serverTrigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
Register-ScheduledTask -TaskName 'PuneStockServer' -Action $serverAction -Trigger $serverTrigger `
  -Settings $serverSettings -User $env:USERNAME -RunLevel Highest -Force | Out-Null
Write-Host 'Registered PuneStockServer (dashboard at http://localhost:<PORT>/monitor)'
Start-ScheduledTask -TaskName 'PuneStockServer'

Write-Host ''
Write-Host 'Done. Check with:  Get-ScheduledTask PuneStock* | Get-ScheduledTaskInfo'
