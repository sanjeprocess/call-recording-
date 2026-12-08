@echo off
rem Creates a user in the local backend. The password is typed hidden.
cd /d "%~dp0.."
set ENVFILE=%USERPROFILE%\.callsync-dev\local.env
set DC=docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file "%ENVFILE%"
set /p EMAIL=Email: 
set /p NAME=Full name: 
set /p ROLE=Role (AGENT, SUPERVISOR or ADMIN): 
set SUP=
if /i "%ROLE%"=="AGENT" set /p SUP=Supervisor email (optional, press Enter to skip): 
echo Choose a password (at least 12 characters). Typing is hidden:
if "%SUP%"=="" (
  %DC% exec api node dist/scripts/createUser.js --email "%EMAIL%" --name "%NAME%" --role %ROLE%
) else (
  %DC% exec api node dist/scripts/createUser.js --email "%EMAIL%" --name "%NAME%" --role %ROLE% --supervisor-email "%SUP%"
)
pause
