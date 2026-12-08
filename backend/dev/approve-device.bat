@echo off
rem Approves phones/PCs waiting for approval (asks for an ADMIN login).
cd /d "%~dp0"
set NODE_EXTRA_CA_CERTS=%USERPROFILE%\.callsync-dev\certs\live\localhost\fullchain.pem
node approve-device.mjs
pause
