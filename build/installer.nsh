; Extra steps for DORK's Windows installer (electron-builder NSIS include).
; Everything is written for the current user only (HKCU), so no admin rights are needed.
;  - "Open with → DORK" for .pdf files
;  - registration under Settings → Apps → Default apps, so DORK can be made the default PDF app
;    (Windows only lets the user choose the default; DORK can't set itself as the default)

!macro dorkRegister
  StrCpy $0 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  StrCpy $1 "$INSTDIR\resources\icon.ico,0"

  ; file type
  WriteRegStr HKCU "Software\Classes\Dork.pdf" "" "PDF Document (DORK)"
  WriteRegStr HKCU "Software\Classes\Dork.pdf\DefaultIcon" "" "$1"
  WriteRegStr HKCU "Software\Classes\Dork.pdf\shell\open\command" "" "$0"
  WriteRegStr HKCU "Software\Classes\.pdf\OpenWithProgids" "Dork.pdf" ""

  ; "Open with" list
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}" "FriendlyAppName" "DORK"
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\shell\open\command" "" "$0"
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".pdf" ""

  ; Settings → Default apps
  WriteRegStr HKCU "Software\Dork\Capabilities" "ApplicationName" "DORK"
  WriteRegStr HKCU "Software\Dork\Capabilities" "ApplicationDescription" "DORK - Document Organizer & Reading Kit"
  WriteRegStr HKCU "Software\Dork\Capabilities" "ApplicationIcon" "$1"
  WriteRegStr HKCU "Software\Dork\Capabilities\FileAssociations" ".pdf" "Dork.pdf"
  WriteRegStr HKCU "Software\RegisteredApplications" "Dork" "Software\Dork\Capabilities"

  ; Earlier builds were called Folio. If the user made it their default PDF app, Windows remembers
  ; the "Folio.pdf" file type, so keep that working by pointing it at DORK.
  ReadRegStr $2 HKCU "Software\Classes\Folio.pdf\shell\open\command" ""
  ${If} $2 != ""
    WriteRegStr HKCU "Software\Classes\Folio.pdf" "" "PDF Document (DORK)"
    WriteRegStr HKCU "Software\Classes\Folio.pdf\DefaultIcon" "" "$1"
    WriteRegStr HKCU "Software\Classes\Folio.pdf\shell\open\command" "" "$0"
  ${EndIf}
  DeleteRegKey HKCU "Software\Classes\Applications\Folio.exe"
  DeleteRegKey HKCU "Software\Folio"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Folio"

  ; tell Explorer that file associations changed
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customInstall
  !insertmacro dorkRegister
!macroend

!macro customUnInstall
  ; an update runs the old uninstaller first: keep the registration in that case
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\Dork.pdf"
    DeleteRegKey HKCU "Software\Classes\Folio.pdf"
    DeleteRegValue HKCU "Software\Classes\.pdf\OpenWithProgids" "Dork.pdf"
    DeleteRegValue HKCU "Software\Classes\.pdf\OpenWithProgids" "Folio.pdf"
    DeleteRegKey HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
    DeleteRegKey HKCU "Software\Dork"
    DeleteRegValue HKCU "Software\RegisteredApplications" "Dork"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${endIf}
!macroend
