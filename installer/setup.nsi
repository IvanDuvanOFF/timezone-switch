Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
CRCCheck force

!include "MUI2.nsh"
!include "x64.nsh"
!include "Win\COM.nsh"

!define NAME "Timezone Switch"
!ifndef VERSION
  !error "Provide VERSION using scripts/build-installer.ps1"
!endif
!define EXE "TimezoneSwitch.exe"
!define HOME "$LOCALAPPDATA\Programs\${NAME}"
!define LINK "$SMPROGRAMS\${NAME}.lnk"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\local.timezone.switcher"
!define RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define WV "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define SITE "https://developer.microsoft.com/microsoft-edge/webview2/"

Name "${NAME} ${VERSION}"
OutFile "${ROOT}\dist-native\${VERSION}\TimezoneSwitch-${VERSION}-Setup.exe"
InstallDir "${HOME}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${NAME}"
VIAddVersionKey "FileDescription" "${NAME} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Timezone Switch"
!define MUI_ICON "${ROOT}\src-tauri\icons\icon.ico"
!define MUI_UNICON "${ROOT}\src-tauri\icons\icon.ico"
!define MUI_ABORTWARNING
!define MUI_LANGDLL_ALLLANGUAGES
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION Launch
!define MUI_FINISHPAGE_RUN_TEXT "$(LaunchText)"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
!insertmacro MUI_RESERVEFILE_LANGDLL

LangString LaunchText ${LANG_ENGLISH} "Start Timezone Switch in the system tray"
LangString LaunchText ${LANG_RUSSIAN} "Запустить Timezone Switch в трее"
LangString CloseText ${LANG_ENGLISH} "Timezone Switch is running. Right-click its tray icon, select Exit and click Retry."
LangString CloseText ${LANG_RUSSIAN} "Timezone Switch уже работает. Щёлкните правой кнопкой по значку в трее, выберите «Выход» и нажмите «Повторить»."
LangString RuntimeText ${LANG_ENGLISH} "Microsoft Edge WebView2 Runtime is required. Install it and restart Setup.$\r$\n${SITE}$\r$\n$\r$\nOpen the Microsoft website?"
LangString RuntimeText ${LANG_RUSSIAN} "Требуется Microsoft Edge WebView2 Runtime. Установите среду и запустите мастер снова.$\r$\n${SITE}$\r$\n$\r$\nОткрыть сайт Microsoft?"
LangString WrongOS ${LANG_ENGLISH} "Timezone Switch requires Windows x64."
LangString WrongOS ${LANG_RUSSIAN} "Для Timezone Switch нужна Windows x64."
LangString Conflict ${LANG_ENGLISH} "The destination contains another application or shortcut. No files have been replaced."
LangString Conflict ${LANG_RUSSIAN} "В месте установки есть другое приложение или ярлык. Файлы не заменены."
LangString Failed ${LANG_ENGLISH} "The operation could not be completed. Check access to your Programs folder and try again."
LangString Failed ${LANG_RUSSIAN} "Не удалось завершить операцию. Проверьте доступ к папке программ и повторите попытку."

!macro Common PREFIX
; The compiler produces an x86 installer. PROCESSENTRY32W is 556 bytes
; with szExeFile starting at byte 36, including on 64-bit Windows.
Function ${PREFIX}CheckRunning
  StrCpy $5 2
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.r0'
  StrCmp $0 -1 done
  System::Alloc 556
  Pop $1
  StrCmp $1 0 close
  System::Call '*$1(i 556)'
  IntOp $2 $1 + 36
  System::Call 'kernel32::Process32FirstW(p r0,p r1)i.r4'
  StrCmp $4 0 free
  loop:
    System::Call '*$2(&w260 .r3)'
    StrCmp $3 "${EXE}" running
    StrCmp $3 "timezone-switch.exe" running
    System::Call 'kernel32::Process32NextW(p r0,p r1)i.r4'
    StrCmp $4 0 finished loop
  running:
    StrCpy $5 1
    Goto free
  finished:
    StrCpy $5 0
  free:
    System::Free $1
  close:
    System::Call 'kernel32::CloseHandle(p r0)'
  done:
FunctionEnd

Function ${PREFIX}RequireClosed
  retry:
    Call ${PREFIX}CheckRunning
    StrCmp $5 0 done
    StrCmp $5 2 fail
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseText)" /SD IDCANCEL IDRETRY retry
    SetErrorLevel 10
    Abort
  fail:
    MessageBox MB_OK|MB_ICONSTOP "$(Failed)" /SD IDOK
    SetErrorLevel 11
    Abort
  done:
FunctionEnd

; A replacement shortcut owned by another app must not be deleted or overwritten.
Function ${PREFIX}ReadShortcut
  StrCpy $4 ""
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    StrCpy $1 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("${LINK}",0).r2'
      ${If} $2 = 0
        ${IShellLink::GetPath} $0 '(.r4,${NSIS_MAX_STRLEN},0,4).r2'
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
FunctionEnd
!macroend
!insertmacro Common ""
!insertmacro Common "un."

Function .onInit
  SetShellVarContext current
  IfSilent preflight
    !insertmacro MUI_LANGDLL_DISPLAY
  preflight:
  ${IfNot} ${IsNativeAMD64}
    MessageBox MB_ICONSTOP|MB_OK "$(WrongOS)" /SD IDOK
    SetErrorLevel 12
    Abort
  ${EndIf}
  !macro Runtime ROOTKEY VIEW
    SetRegView ${VIEW}
    ReadRegStr $0 ${ROOTKEY} "${WV}" "pv"
    ${If} $0 != ""
    ${AndIf} $0 != "0.0.0.0"
      Goto found
    ${EndIf}
  !macroend
  !insertmacro Runtime HKCU 32
  !insertmacro Runtime HKLM 32
  !insertmacro Runtime HKCU 64
  !insertmacro Runtime HKLM 64
  MessageBox MB_YESNO|MB_ICONEXCLAMATION "$(RuntimeText)" /SD IDNO IDNO missing
  ExecShell "open" "${SITE}"
  missing:
    SetErrorLevel 13
    Abort
  found:
    SetRegView 64
FunctionEnd

Function Launch
  Call CheckRunning
  StrCmp $5 0 0 done
  Exec '"$INSTDIR\${EXE}"'
  done:
FunctionEnd

Section "Timezone Switch"
  ; Never honor a /D override that could redirect installation into a portable folder.
  StrCpy $INSTDIR "${HOME}"
  SetRegView 64
  SetShellVarContext current
  Call RequireClosed
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  StrCmp $0 "$INSTDIR" shortcut
  StrCmp $0 "" 0 conflict
  IfFileExists "$INSTDIR\${EXE}" conflict
  IfFileExists "$INSTDIR\Uninstall.exe" conflict
  shortcut:
    IfFileExists "${LINK}" 0 install
    Call ReadShortcut
    StrCmp $4 "$INSTDIR\${EXE}" install
  conflict:
    MessageBox MB_OK|MB_ICONSTOP "$(Conflict)" /SD IDOK
    SetErrorLevel 14
    Abort
  install:
    ClearErrors
    SetOutPath "$INSTDIR"
    IfErrors failed
    SetOverwrite on
    File "${ROOT}\dist-native\${VERSION}\${EXE}"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    CreateShortcut "${LINK}" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
    WriteRegStr HKCU "${ARP}" "DisplayName" "${NAME}"
    WriteRegStr HKCU "${ARP}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\${EXE}"
    WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${ARP}" "NoModify" 1
    WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
    WriteRegDWORD HKCU "${ARP}" "EstimatedSize" 14580
    WriteRegStr HKCU "${ARP}" "Language" "$LANGUAGE"
    IfErrors failed done
  failed:
    MessageBox MB_OK|MB_ICONSTOP "$(Failed)" /SD IDOK
    SetErrorLevel 15
    Abort
  done:
SectionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${ARP}" "Language"
  StrCmp $0 "" +2
  StrCpy $LANGUAGE $0
FunctionEnd

Section "Uninstall"
  SetRegView 64
  SetShellVarContext current
  StrCpy $INSTDIR "${HOME}"
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  StrCmp $0 "$INSTDIR" 0 failed
  ReadRegStr $0 HKCU "${ARP}" "UninstallString"
  StrCmp $0 '"$INSTDIR\Uninstall.exe"' 0 failed
  Call un.RequireClosed
  Call un.ReadShortcut
  ClearErrors
  Delete "$INSTDIR\${EXE}"
  IfErrors failed
  StrCmp $4 "$INSTDIR\${EXE}" 0 startup
  Delete "${LINK}"
  startup:
    ReadRegStr $0 HKCU "${RUN}" "${NAME}"
    StrCmp $0 '"$INSTDIR\${EXE}"' 0 finish
    DeleteRegValue HKCU "${RUN}" "${NAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${NAME}"
  finish:
    ClearErrors
    Delete "$INSTDIR\Uninstall.exe"
    IfErrors failed
    DeleteRegKey HKCU "${ARP}"
    RMDir "$INSTDIR"
    Goto done
  failed:
    MessageBox MB_OK|MB_ICONSTOP "$(Failed)" /SD IDOK
    SetErrorLevel 16
    Abort
  done:
SectionEnd
