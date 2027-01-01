; Lets phones reach this computer, on networks marked Private or Domain only, never Public.
; With these rules in place Windows does not ask about the firewall. "Cancel" there would block Similia for good.
; TCP 47821 is DEFAULT_SYNC_PORT in sync_server.rs. UDP 5353 is mDNS, how a phone finds the computer again.
; Needs the administrator rights that installMode "perMachine" asks for.

!macro SIMILIA_REMOVE_RULES
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Similia sync"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Similia discovery"'
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro SIMILIA_REMOVE_RULES
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Similia sync" dir=in action=allow program="$INSTDIR\${MAINBINARYNAME}.exe" protocol=TCP localport=47821 profile=private,domain'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Similia discovery" dir=in action=allow program="$INSTDIR\${MAINBINARYNAME}.exe" protocol=UDP localport=5353 profile=private,domain'
  Pop $0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro SIMILIA_REMOVE_RULES
!macroend
