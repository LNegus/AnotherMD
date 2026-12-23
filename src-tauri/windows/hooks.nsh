; The Windows installer's hooks (tauri.windows.conf.json,
; bundle.windows.nsis.installerHooks): what makes the app one Windows can
; set as the default for Markdown files, and what puts .md and .markdown
; back as they were when it's uninstalled.
;
; Tauri's installer template (tauri-bundler's installer.nsi) includes this
; file before it defines its names, and inserts the four NSIS_HOOK_ macros
; in its Install and Uninstall sections. Its FileAssociation.nsh registers
; the file class named in bundle.fileAssociations: APP_ASSOCIATE points
; each extension at it and keeps, as `<class>_backup` on the extension, the
; class the extension named before; APP_UNASSOCIATE writes that kept class
; back and deletes the class. Around that, these hooks:
;
; - register the app with Windows' Default apps (RegisteredApplications,
;   pointing at a Capabilities key under the template's own key for the
;   app, Software\<publisher>\<name>), and list the class in each
;   extension's OpenWithProgids, so Open with offers the app;
; - make an install over the app's own (the updater's /UPDATE, or a
;   reinstall over the top) leave each extension naming what it named, and
;   keep the class from before the app first took it. APP_ASSOCIATE alone
;   would take the extension back from another app, and keep the app's own
;   class as the one to put back, so an uninstall left the extension naming
;   a class that's gone;
; - make the uninstall put back, for an extension still naming the app's
;   class, the class it named before the app first took it, or none, and
;   leave any other class an extension names as it is; then remove the
;   kept class, the OpenWithProgids entry and the registration.
;
; Never a user's own choice of default (Explorer's FileExts\.ext\UserChoice,
; which Windows protects): only the user picks a default. Windows is told
; the associations changed, with the template's UPDATEFILEASSOC.
;
; Everything goes where the template's associations go (SHCTX: this user's
; HKCU, for installMode currentUser). Every name comes from the template's
; defines (PRODUCTNAME, MANUFACTURER, MAINBINARYNAME, MANUPRODUCTKEY), so
; nothing here spells the app's name. The class, the extensions and the
; description must match tauri.windows.conf.json and tauri.conf.json:
; src-tauri/tests/packaging.rs holds them to it.

!include LogicLib.nsh

; The file class: bundle.fileAssociations' name in tauri.windows.conf.json.
; The template defines PRODUCTNAME after including this file; NSIS expands
; a define where it's used, by then.
!define DEFAULT_APP_CLASS "${PRODUCTNAME}.Markdown"
; The app's description, bundle.shortDescription in tauri.conf.json:
; Default Programs lists no app without one.
!define DEFAULT_APP_DESCRIPTION "A Markdown editor that formats as you type."
; Where the registration points, under the key the template keeps the
; install folder in.
!define DEFAULT_APP_CAPABILITIES "${MANUPRODUCTKEY}\Capabilities"

; Inserts MACRO once for each extension bundle.fileAssociations lists.
!macro DEFAULT_APP_EXTENSIONS MACRO
  !insertmacro ${MACRO} "md"
  !insertmacro ${MACRO} "markdown"
!macroend

; What each extension held before the template's own registry work, read
; by the hooks that run first.
!macro DEFAULT_APP_DECLARE EXT
  Var DefaultAppDefault_${EXT}
  Var DefaultAppHadDefault_${EXT}
  Var DefaultAppBackup_${EXT}
  Var DefaultAppHadBackup_${EXT}
!macroend
!insertmacro DEFAULT_APP_EXTENSIONS DEFAULT_APP_DECLARE
Var DefaultAppRegistered

; Reads, and changes nothing: the template may still stop (the app running)
; before it writes anything.
!macro DEFAULT_APP_READ EXT
  ClearErrors
  ReadRegStr $DefaultAppDefault_${EXT} SHCTX "Software\Classes\.${EXT}" ""
  ${If} ${Errors}
    StrCpy $DefaultAppHadDefault_${EXT} 0
  ${Else}
    StrCpy $DefaultAppHadDefault_${EXT} 1
  ${EndIf}
  ClearErrors
  ReadRegStr $DefaultAppBackup_${EXT} SHCTX "Software\Classes\.${EXT}" "${DEFAULT_APP_CLASS}_backup"
  ${If} ${Errors}
    StrCpy $DefaultAppHadBackup_${EXT} 0
  ${Else}
    StrCpy $DefaultAppHadBackup_${EXT} 1
  ${EndIf}
  ; A kept class that is the app's own means none: it's gone once the app is.
  ${If} $DefaultAppBackup_${EXT} == "${DEFAULT_APP_CLASS}"
    StrCpy $DefaultAppBackup_${EXT} ""
  ${EndIf}
!macroend

!macro DEFAULT_APP_REGISTER EXT
  ${If} $DefaultAppHadBackup_${EXT} = 1
    ; An install over the app's own: the extension names what it named
    ; before this install, and the kept class stays the one from before the
    ; first, never the app's own.
    ${If} $DefaultAppHadDefault_${EXT} = 0
      DeleteRegValue SHCTX "Software\Classes\.${EXT}" ""
    ${ElseIf} $DefaultAppDefault_${EXT} != "${DEFAULT_APP_CLASS}"
      WriteRegStr SHCTX "Software\Classes\.${EXT}" "" $DefaultAppDefault_${EXT}
    ${EndIf}
    WriteRegStr SHCTX "Software\Classes\.${EXT}" "${DEFAULT_APP_CLASS}_backup" $DefaultAppBackup_${EXT}
  ${ElseIf} $DefaultAppDefault_${EXT} == "${DEFAULT_APP_CLASS}"
    ; The first install, with the extension already naming the class (left
    ; by something else): APP_ASSOCIATE kept the app's own class.
    WriteRegStr SHCTX "Software\Classes\.${EXT}" "${DEFAULT_APP_CLASS}_backup" ""
  ${EndIf}
  ; Open with, and Default apps, list the programs of the classes here.
  WriteRegNone SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${DEFAULT_APP_CLASS}"
  WriteRegStr SHCTX "${DEFAULT_APP_CAPABILITIES}\FileAssociations" ".${EXT}" "${DEFAULT_APP_CLASS}"
!macroend

!macro DEFAULT_APP_UNREGISTER EXT
  ${If} $DefaultAppDefault_${EXT} == "${DEFAULT_APP_CLASS}"
    ; Still the app's: back to the class from before the app first took it.
    ${If} $DefaultAppBackup_${EXT} == ""
      DeleteRegValue SHCTX "Software\Classes\.${EXT}" ""
    ${Else}
      WriteRegStr SHCTX "Software\Classes\.${EXT}" "" $DefaultAppBackup_${EXT}
    ${EndIf}
  ${ElseIf} $DefaultAppHadDefault_${EXT} = 1
    ; Another app's class: APP_UNASSOCIATE wrote the kept class over it.
    WriteRegStr SHCTX "Software\Classes\.${EXT}" "" $DefaultAppDefault_${EXT}
  ${Else}
    DeleteRegValue SHCTX "Software\Classes\.${EXT}" ""
  ${EndIf}
  DeleteRegValue SHCTX "Software\Classes\.${EXT}" "${DEFAULT_APP_CLASS}_backup"
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${DEFAULT_APP_CLASS}"
  ; Only if nothing else is left in them, another app's entry included.
  DeleteRegKey /ifempty SHCTX "Software\Classes\.${EXT}\OpenWithProgids"
  DeleteRegKey /ifempty SHCTX "Software\Classes\.${EXT}"
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro DEFAULT_APP_EXTENSIONS DEFAULT_APP_READ
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Written whole each time, so an update leaves nothing of an older one.
  DeleteRegKey SHCTX "${DEFAULT_APP_CAPABILITIES}"
  WriteRegStr SHCTX "${DEFAULT_APP_CAPABILITIES}" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${DEFAULT_APP_CAPABILITIES}" "ApplicationDescription" "${DEFAULT_APP_DESCRIPTION}"
  WriteRegStr SHCTX "${DEFAULT_APP_CAPABILITIES}" "ApplicationIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  !insertmacro DEFAULT_APP_EXTENSIONS DEFAULT_APP_REGISTER
  ; The value's name must be ApplicationName (Default Programs).
  WriteRegStr SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}" "${DEFAULT_APP_CAPABILITIES}"
  !insertmacro UPDATEFILEASSOC
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro DEFAULT_APP_EXTENSIONS DEFAULT_APP_READ
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro DEFAULT_APP_EXTENSIONS DEFAULT_APP_UNREGISTER
  ReadRegStr $DefaultAppRegistered SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}"
  ${If} $DefaultAppRegistered == "${DEFAULT_APP_CAPABILITIES}"
    DeleteRegValue SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}"
  ${EndIf}
  DeleteRegKey /ifempty SHCTX "Software\RegisteredApplications"
  DeleteRegKey SHCTX "${DEFAULT_APP_CAPABILITIES}"
  !insertmacro UPDATEFILEASSOC
!macroend
