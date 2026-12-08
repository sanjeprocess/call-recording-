@echo off
rem Stops the local backend (your data is kept).
cd /d "%~dp0.."
set ENVFILE=%USERPROFILE%\.callsync-dev\local.env
set DC=docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file "%ENVFILE%"
%DC% down
pause
