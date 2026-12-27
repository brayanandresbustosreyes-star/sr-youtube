@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Necesitas instalar Node.js primero: https://nodejs.org
  pause
  exit /b
)
if not exist node_modules (
  echo Instalando por primera vez, espera un momento...
  call npm install --omit=dev
)
start "" http://localhost:3000
node server.js
pause
