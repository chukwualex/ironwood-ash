@echo off
setlocal
set "NODE=C:\Users\king\tools\node\node.exe"
if not exist "%NODE%" set "NODE=node"

cd /d "%~dp0"
if not exist "node_modules" (
  echo Installing dependencies...
  call npm install --omit=dev --no-audit --no-fund || goto :fail
)

echo.
echo   IRONWOOD ^& ASH
echo   http://localhost:8080
echo.
"%NODE%" server.js
goto :eof

:fail
echo.
echo   npm install failed. Is Node on PATH?
pause
