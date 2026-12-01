@echo off
cd /d "%~dp0"
if not exist .env copy .env.example .env >nul
call npm ci --no-audit --no-fund
if errorlevel 1 goto end
call npm run build
if errorlevel 1 goto end
call npm start
:end
pause
