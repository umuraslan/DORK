#!/usr/bin/env bash
# Builds Dork for Windows from WSL and installs it for the current Windows user:
#   %LOCALAPPDATA%\Programs\Dork\Dork.exe
#   + Desktop shortcut, Start Menu shortcut, "Open with → Dork" for .pdf files.
# The app used to be called Folio: an existing Folio install is replaced. The file type id
# "Folio.pdf" is kept on purpose, because Windows ties the user's default-app choice to it.
# Usage:  npm run install:windows        (build + install / update)
#         npm run uninstall:windows      (remove everything it added)
set -euo pipefail
cd "$(dirname "$0")/.."

command -v powershell.exe >/dev/null || { echo "Windows interop not available (powershell.exe not found)."; exit 1; }

UTF8='[Console]::OutputEncoding=[Text.Encoding]::UTF8;'   # keeps names like "Masaüstü" intact
ps() { powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$UTF8 $1" | tr -d '\r'; }

# Multi-line scripts go through a .ps1 file: quoting does not survive the WSL → Windows command line.
ps_file() {
  local tmp_win tmp_wsl rc
  tmp_win="$(ps '[IO.Path]::GetTempPath()')dork-setup-$$.ps1"
  tmp_wsl=$(wslpath "$tmp_win")
  { printf '\xEF\xBB\xBF'; printf '%s\n' "$UTF8" "$1"; } > "$tmp_wsl"
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$tmp_win" 2>&1 | tr -d '\r'
  rc=${PIPESTATUS[0]}
  rm -f "$tmp_wsl"
  return "$rc"
}

INSTALL_WIN="$(ps '$env:LOCALAPPDATA')\\Programs\\Dork"
INSTALL_WSL=$(wslpath "$INSTALL_WIN")
OLD_INSTALL_WSL=$(wslpath "$(ps '$env:LOCALAPPDATA')\\Programs\\Folio")
EXE_WIN="$INSTALL_WIN\\Dork.exe"
ICO_WIN="$INSTALL_WIN\\resources\\icon.ico"
DESKTOP_WSL=$(wslpath "$(ps "[Environment]::GetFolderPath('Desktop')")")
STARTMENU_WSL=$(wslpath "$(ps "[Environment]::GetFolderPath('Programs')")")
LNK_WIN="$(ps '[IO.Path]::GetTempPath()')Dork.lnk"
LNK_WSL=$(wslpath "$LNK_WIN")

# PowerShell builds the shortcut in %TEMP% and writes the registry (current user only).
# WSL then copies the shortcut to the Desktop, because Windows' ransomware protection
# ("Controlled folder access") can stop PowerShell from writing into the Desktop folder.
REGISTER_PS="
\$ErrorActionPreference = 'Stop'
\$exe = '$EXE_WIN'; \$ico = '$ICO_WIN'
\$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut('$LNK_WIN')
\$lnk.TargetPath = \$exe; \$lnk.WorkingDirectory = '$INSTALL_WIN'
\$lnk.IconLocation = \"\$ico,0\"; \$lnk.Description = 'Dork - Document Organizer & Reading Kit'; \$lnk.Save()
\$cls = 'HKCU:\\Software\\Classes'
\$open = '\"' + \$exe + '\" \"%1\"'
New-Item -Force \"\$cls\\Folio.pdf\\DefaultIcon\" | Out-Null
New-Item -Force \"\$cls\\Folio.pdf\\shell\\open\\command\" | Out-Null
Set-ItemProperty \"\$cls\\Folio.pdf\" -Name '(default)' -Value 'PDF Document (Dork)'
Set-ItemProperty \"\$cls\\Folio.pdf\\DefaultIcon\" -Name '(default)' -Value \"\$ico,0\"
Set-ItemProperty \"\$cls\\Folio.pdf\\shell\\open\\command\" -Name '(default)' -Value \$open
if (-not (Test-Path \"\$cls\\.pdf\\OpenWithProgids\")) { New-Item -Force \"\$cls\\.pdf\\OpenWithProgids\" | Out-Null }
New-ItemProperty -Force \"\$cls\\.pdf\\OpenWithProgids\" -Name 'Folio.pdf' -Value '' -PropertyType String | Out-Null
New-Item -Force \"\$cls\\Applications\\Dork.exe\\shell\\open\\command\" | Out-Null
New-Item -Force \"\$cls\\Applications\\Dork.exe\\SupportedTypes\" | Out-Null
Set-ItemProperty \"\$cls\\Applications\\Dork.exe\" -Name 'FriendlyAppName' -Value 'Dork'
Set-ItemProperty \"\$cls\\Applications\\Dork.exe\\shell\\open\\command\" -Name '(default)' -Value \$open
New-ItemProperty -Force \"\$cls\\Applications\\Dork.exe\\SupportedTypes\" -Name '.pdf' -Value '' -PropertyType String | Out-Null
# Register as a PDF app with Windows, so it appears under Settings > Apps > Default apps.
\$cap = 'HKCU:\\Software\\Dork\\Capabilities'
New-Item -Force \"\$cap\\FileAssociations\" | Out-Null
Set-ItemProperty \$cap -Name 'ApplicationName' -Value 'Dork'
Set-ItemProperty \$cap -Name 'ApplicationDescription' -Value 'Dork - Document Organizer & Reading Kit'
Set-ItemProperty \$cap -Name 'ApplicationIcon' -Value \"\$ico,0\"
Set-ItemProperty \"\$cap\\FileAssociations\" -Name '.pdf' -Value 'Folio.pdf'
if (-not (Test-Path 'HKCU:\\Software\\RegisteredApplications')) { New-Item -Force 'HKCU:\\Software\\RegisteredApplications' | Out-Null }
Set-ItemProperty 'HKCU:\\Software\\RegisteredApplications' -Name 'Dork' -Value 'Software\\Dork\\Capabilities'
# Leftovers from when the app was called Folio
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue \"\$cls\\Applications\\Folio.exe\", 'HKCU:\\Software\\Folio'
Remove-ItemProperty -Force -ErrorAction SilentlyContinue 'HKCU:\\Software\\RegisteredApplications' -Name 'Folio'
"

UNREGISTER_PS="
\$cls = 'HKCU:\\Software\\Classes'
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue \"\$cls\\Folio.pdf\", \"\$cls\\Applications\\Dork.exe\"
Remove-ItemProperty -Force -ErrorAction SilentlyContinue \"\$cls\\.pdf\\OpenWithProgids\" -Name 'Folio.pdf'
Remove-ItemProperty -Force -ErrorAction SilentlyContinue 'HKCU:\\Software\\RegisteredApplications' -Name 'Dork', 'Folio'
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue 'HKCU:\\Software\\Dork', 'HKCU:\\Software\\Folio', \"\$cls\\Applications\\Folio.exe\"
"

app_running() { tasklist.exe /FO CSV /NH 2>/dev/null | tr -d '\r' | grep -qiE '^"(Dork|Folio)\.exe"'; }
# Close the app politely (like clicking X), so it can ask about unsaved changes.
stop_running() {
  app_running || return 0
  echo "==> Dork is open; asking it to close (answer its 'save changes?' prompt if one appears)…"
  taskkill.exe /IM Dork.exe >/dev/null 2>&1 || true
  taskkill.exe /IM Folio.exe >/dev/null 2>&1 || true
  for _ in $(seq 1 120); do app_running || return 0; sleep 1; done
  echo "Dork is still open. Close it yourself, then run this again."; exit 1
}

# Opens Dork's page in Settings > Default apps, where the user clicks "Set default".
# (Windows protects the default-app choice; only the user can change it.)
open_default_settings() { powershell.exe -NoProfile -Command "Start-Process 'ms-settings:defaultapps?registeredAppUser=Dork'" >/dev/null 2>&1 || true; }

if [[ "${1:-}" == "--set-default" ]]; then
  ps_file "$REGISTER_PS"; rm -f "$LNK_WSL"
  open_default_settings
  echo "Settings opened: click 'Set default' next to Dork (or choose Dork for .pdf)."
  exit 0
fi

if [[ "${1:-}" == "--uninstall" ]]; then
  stop_running
  ps_file "$UNREGISTER_PS"
  rm -f "$DESKTOP_WSL/Dork.lnk" "$STARTMENU_WSL/Dork.lnk" "$DESKTOP_WSL/Folio.lnk" "$STARTMENU_WSL/Folio.lnk"
  rm -rf "$INSTALL_WSL" "$OLD_INSTALL_WSL"
  echo "Dork removed from Windows."
  exit 0
fi

echo "==> Building Windows app…"
rm -rf dist/win-unpacked
npx electron-builder --win dir --x64 >/dev/null

echo "==> Installing to $INSTALL_WIN"
stop_running
rm -rf "$INSTALL_WSL" "$OLD_INSTALL_WSL"
rm -f "$DESKTOP_WSL/Folio.lnk" "$STARTMENU_WSL/Folio.lnk"
mkdir -p "$INSTALL_WSL"
cp -r dist/win-unpacked/. "$INSTALL_WSL/"
cp build/icon.ico "$INSTALL_WSL/resources/icon.ico"

echo "==> Setting the program icon and version info"
VERSION=$(node -p 'require("./package.json").version')
cp node_modules/rcedit/bin/rcedit-x64.exe "$INSTALL_WSL/rcedit-tmp.exe"
( cd "$INSTALL_WSL" && ./rcedit-tmp.exe Dork.exe --set-icon 'resources\icon.ico' \
    --set-version-string FileDescription "Dork PDF Reader" --set-version-string ProductName "Dork" \
    --set-version-string OriginalFilename "Dork.exe" \
    --set-file-version "$VERSION" --set-product-version "$VERSION" ) || echo "   (icon step skipped)"
rm -f "$INSTALL_WSL/rcedit-tmp.exe"

echo "==> Creating shortcuts and the 'Open with' entry"
ps_file "$REGISTER_PS"
cp "$LNK_WSL" "$DESKTOP_WSL/Dork.lnk"
cp "$LNK_WSL" "$STARTMENU_WSL/Dork.lnk"
rm -f "$LNK_WSL"
echo "   Desktop:    $DESKTOP_WSL/Dork.lnk"
echo "   Start menu: $STARTMENU_WSL/Dork.lnk"
echo "Done. Start Dork from the Desktop or the Start menu."
