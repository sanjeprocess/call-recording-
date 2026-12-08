@echo off
rem Starts the backend locally (https://localhost). Run it from anywhere.
cd /d "%~dp0.."
set ENVFILE=%USERPROFILE%\.callsync-dev\local.env
set DC=docker compose -f docker-compose.yml -f docker-compose.local.yml --env-file "%ENVFILE%"

docker info >/dev/null 2>nul
if not errorlevel 1 goto dockerok
echo Starting Docker Desktop, please wait...
start "" "%LOCALAPPDATA%\Programs\DockerDesktop\Docker Desktop.exe"
:waitdocker
timeout /t 5 /nobreak >nul
docker info >/dev/null 2>nul
if errorlevel 1 goto waitdocker
:dockerok

if exist "%ENVFILE%" goto setupok
echo First run: creating the local setup...
"C:\Program Files\Git\bin\bash.exe" "%~dp0setup-local.sh"
if errorlevel 1 goto failed
:setupok

echo Building and starting the backend (the first time takes a few minutes)...
%DC% up -d --build --wait
if errorlevel 1 goto failed
echo.
echo Backend is running:
echo   API and viewer: https://localhost   (self-signed certificate: the browser warns once)
echo   Health check:   https://localhost/health
echo Next: backend\dev\create-user.bat
pause
exit /b 0

:failed
echo Something went wrong. Is Docker Desktop running? See the messages above.
pause
exit /b 1
