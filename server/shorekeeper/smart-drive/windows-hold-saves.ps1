# Run by the Windows installer. Makes an existing smart NAS drive hold saves
# until Heroic releases them. Does nothing on a PC without the NasDrive task.
$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask NasDrive -ErrorAction SilentlyContinue
if (-not $task) { exit 0 }
$action = $task.Actions[0]
$arguments = $action.Arguments -replace '"?--vfs-write-back[ =]"?[^\s"]+"?', '--vfs-write-back 87600h'
if ($arguments -notmatch '--vfs-write-back') { $arguments += ' --vfs-write-back 87600h' }
if ($arguments -ceq $action.Arguments) { exit 0 }
$action.Arguments = $arguments
Set-ScheduledTask NasDrive -Action $action | Out-Null

# A game still open from the drive keeps it; the change then applies at the
# next sign-in and Heroic uses the normal share until then.
$drive = if ($arguments -match '(?:^|\s)"?([A-Z]:)\\?"?(?:\s|$)') { $Matches[1] }
if ($drive -and (Get-Process | Where-Object { $_.Path -like "$drive\*" })) { exit 0 }
Stop-ScheduledTask NasDrive
for ($i = 0; $i -lt 20; $i++) {
  if ((Get-ScheduledTask NasDrive).State -ne 'Running' -and -not ($drive -and (Test-Path "$drive\"))) { break }
  Start-Sleep -Milliseconds 500
}
Start-ScheduledTask NasDrive
