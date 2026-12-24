!macro customInstall
  InitPluginsDir
  File "/oname=$PLUGINSDIR\hold-saves.ps1" "${PROJECT_DIR}\server\shorekeeper\smart-drive\windows-hold-saves.ps1"
  # Sysnative: this installer is 32-bit, the scheduled tasks are not.
  nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\hold-saves.ps1"'
  Pop $0
!macroend
