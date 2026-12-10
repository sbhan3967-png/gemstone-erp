; Gemstone ERP custom NSIS include (electron-builder 25.1.8).
; electron-builder's installer template calls !insertmacro customInit
; inside .onInit, and the uninstaller template calls
; !insertmacro customUnInit inside un.onInit.
;
; WHY THIS EXISTS: v1.0.1-v1.0.7 shipped no custom NSIS script, so the
; installer never tried to close a running Gemstone ERP itself. When the
; old version was still open (or lingering in Task Manager after its
; window was closed), NSIS showed:
;   "Gemstone ERP cannot be closed. Please close it manually and click
;    Retry to continue."
; and Retry kept failing because the process was still there.
;
; This script kills any running "Gemstone ERP.exe" (with its child
; processes, /T) BEFORE the installer copies files, and again before
; uninstall, so the Retry dialog can no longer appear. taskkill.exe is
; a Windows system tool. If no process is running, taskkill exits
; non-zero and NSIS simply continues. Sleep gives the process time to
; release its file locks before installation starts.

!macro customInit
  ExecWait '"$SYSDIR\taskkill.exe" /F /IM "Gemstone ERP.exe" /T'
  Sleep 1500
!macroend

!macro customUnInit
  ExecWait '"$SYSDIR\taskkill.exe" /F /IM "Gemstone ERP.exe" /T'
  Sleep 1500
!macroend
