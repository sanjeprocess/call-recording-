@echo off
rem DELETES the local test database and recordings, then you can start fresh.
cd /d "%~dp0.."
set ENVFILE=%USERPROFILE%\.callsync-dev\local.env
set DC=docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file "%ENVFILE%"
set /p OK=This erases ALL local test data. Type YES to continue: 
if /i not "%OK%"=="YES" exit /b 1
%DC% down -v
pause
