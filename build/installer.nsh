; Регистрация Nova как браузера: после неё Windows показывает Nova в «Приложениях по умолчанию».
; Этот файл electron-builder подключает к установщику сам. SHCTX: текущий пользователь или весь компьютер.
!define BROWSER_KEY "Software\Clients\StartMenuInternet\${PRODUCT_NAME}"
!define BROWSER_CLASS "${PRODUCT_NAME}HTML"
; После «--» Chromium не считает ключами ничего: ссылка не сможет подсунуть браузеру свои параметры.
!define BROWSER_OPEN '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- "%1"'
!define BROWSER_ICON "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"

!macro browserFile EXT
  WriteRegStr SHCTX "${BROWSER_KEY}\Capabilities\FileAssociations" "${EXT}" "${BROWSER_CLASS}"
  WriteRegStr SHCTX "Software\Classes\${EXT}\OpenWithProgids" "${BROWSER_CLASS}" ""
!macroend

!macro browserChanged
  ; Проводник перечитывает список программ сразу, а не после перезагрузки.
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)"
!macroend

!macro customInstall
  WriteRegStr SHCTX "Software\Classes\${BROWSER_CLASS}" "" "Страница ${PRODUCT_NAME}"
  WriteRegStr SHCTX "Software\Classes\${BROWSER_CLASS}" "URL Protocol" ""
  WriteRegStr SHCTX "Software\Classes\${BROWSER_CLASS}\DefaultIcon" "" "${BROWSER_ICON}"
  WriteRegStr SHCTX "Software\Classes\${BROWSER_CLASS}\shell\open\command" "" '${BROWSER_OPEN}'

  WriteRegStr SHCTX "${BROWSER_KEY}" "" "${PRODUCT_NAME}"
  WriteRegStr SHCTX "${BROWSER_KEY}\DefaultIcon" "" "${BROWSER_ICON}"
  WriteRegStr SHCTX "${BROWSER_KEY}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  WriteRegStr SHCTX "${BROWSER_KEY}\Capabilities" "ApplicationName" "${PRODUCT_NAME}"
  WriteRegStr SHCTX "${BROWSER_KEY}\Capabilities" "ApplicationDescription" "Браузер ${PRODUCT_NAME}"
  WriteRegStr SHCTX "${BROWSER_KEY}\Capabilities" "ApplicationIcon" "${BROWSER_ICON}"
  WriteRegStr SHCTX "${BROWSER_KEY}\Capabilities\StartMenu" "StartMenuInternet" "${PRODUCT_NAME}"
  WriteRegStr SHCTX "${BROWSER_KEY}\Capabilities\URLAssociations" "http" "${BROWSER_CLASS}"
  WriteRegStr SHCTX "${BROWSER_KEY}\Capabilities\URLAssociations" "https" "${BROWSER_CLASS}"
  !insertmacro browserFile ".htm"
  !insertmacro browserFile ".html"
  !insertmacro browserFile ".shtml"
  !insertmacro browserFile ".xhtml"
  WriteRegStr SHCTX "Software\RegisteredApplications" "${PRODUCT_NAME}" "${BROWSER_KEY}\Capabilities"
  !insertmacro browserChanged
!macroend

!macro customUnInstall
  ; При обновлении прежняя версия тоже удаляется: тогда запись остаётся, чтобы Nova не перестала быть основной.
  ${ifNot} ${isUpdated}
    DeleteRegValue SHCTX "Software\RegisteredApplications" "${PRODUCT_NAME}"
    DeleteRegKey SHCTX "${BROWSER_KEY}"
    DeleteRegKey SHCTX "Software\Classes\${BROWSER_CLASS}"
    DeleteRegValue SHCTX "Software\Classes\.htm\OpenWithProgids" "${BROWSER_CLASS}"
    DeleteRegValue SHCTX "Software\Classes\.html\OpenWithProgids" "${BROWSER_CLASS}"
    DeleteRegValue SHCTX "Software\Classes\.shtml\OpenWithProgids" "${BROWSER_CLASS}"
    DeleteRegValue SHCTX "Software\Classes\.xhtml\OpenWithProgids" "${BROWSER_CLASS}"
    !insertmacro browserChanged
  ${endIf}
!macroend
