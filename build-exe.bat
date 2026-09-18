@echo off
setlocal

cd /d "%~dp0"

where.exe bun >nul 2>nul
if errorlevel 1 (
  echo Bun is not installed.
  choice /C YN /M "Install Bun with winget now"
  if errorlevel 2 exit /b 1
  winget install Oven-sh.Bun
  if errorlevel 1 exit /b 1
)

where.exe cargo >nul 2>nul
if errorlevel 1 (
  echo Rust/Cargo is not installed.
  choice /C YN /M "Install Rustup with winget now"
  if errorlevel 2 exit /b 1
  winget install Rustlang.Rustup
  if errorlevel 1 exit /b 1
  echo.
  echo Rust was installed. Close this terminal, open a new terminal, and run build-exe.bat again.
  exit /b 0
)

where.exe cargo-tauri >nul 2>nul
if errorlevel 1 (
  echo Tauri CLI is not installed.
  choice /C YN /M "Install Tauri CLI with cargo now"
  if errorlevel 2 exit /b 1
  cargo install tauri-cli --version "^2.0" --locked
  if errorlevel 1 exit /b 1
)

if not exist "src-tauri\binaries" mkdir "src-tauri\binaries"

echo [1/3] Installing sidecar dependencies...
pushd sidecar
bun install
if errorlevel 1 exit /b 1

echo [2/3] Building sidecar executable...
bun build --compile parser.mjs --outfile mydoo-parser.exe
if errorlevel 1 exit /b 1
popd

copy /Y "sidecar\mydoo-parser.exe" "src-tauri\binaries\mydoo-parser-x86_64-pc-windows-msvc.exe" >nul
if errorlevel 1 exit /b 1

echo [3/3] Building Tauri installer...
pushd src-tauri
cargo tauri build
if errorlevel 1 exit /b 1
popd

echo.
echo Done. Installer output:
echo src-tauri\target\release\bundle\nsis\

endlocal
