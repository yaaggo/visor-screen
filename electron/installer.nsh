; Desinstalar o Visor tambem remove o visor-service (avisos de administrador e tela de bloqueio), que fica fora da pasta
; do app. O Windows pede permissao. Numa atualizacao ele continua.
!macro customUnInit
  ${ifNot} ${isUpdated}
    ${if} ${FileExists} "$PROGRAMFILES64\Visor Control\visor-service.exe"
      ExecShellWait "runas" "$INSTDIR\resources\bin\visor-service.exe" "uninstall"
    ${endif}
  ${endif}
!macroend
