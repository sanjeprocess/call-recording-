@echo off
rem Runs the Call Sync app on Windows (test mode) - release mode: fast and smooth, no hot reload.
rem Works from anywhere: it switches to this folder first.
cd /d "%~dp0"
set FLUTTER=flutter
where flutter >nul 2>nul || set FLUTTER=C:\src\flutter\bin\flutter.bat
reg query HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock /v AllowDevelopmentWithoutDevLicense 2>nul | find "0x1" >nul
if errorlevel 1 (
  echo Windows Developer Mode is OFF. Flutter needs it to build Windows apps.
  echo Opening Settings: switch Developer Mode ON, then run this file again.
  start ms-settings:developers
  pause
  exit /b 1
)
call %FLUTTER% pub get
call %FLUTTER% run -d windows --flavor dev -t lib/main_dev.dart --release %*
