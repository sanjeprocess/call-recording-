@echo off
rem Builds the app for the browser (Chrome) and puts it where the local backend serves it:
rem   https://localhost/app/   (start the backend first: backend\dev\start.bat)
cd /d "%~dp0"
set FLUTTER=flutter
where flutter >nul 2>nul || set FLUTTER=C:\src\flutter\bin\flutter.bat
call %FLUTTER% pub get || goto failed
call %FLUTTER% build web -t lib/main_dev.dart --base-href /app/ --no-web-resources-cdn %* || goto failed
rem Web builds have no flavors: place the dev-only sample call next to the app.
if not exist build\web\dev mkdir build\web\dev
copy /y assets\dev\sample_call.m4a build\web\dev\ >nul
echo.
echo Built. Open https://localhost/app/ in Chrome (the backend must be running).
echo After rebuilding, refresh the page (Ctrl+F5).
start "" https://localhost/app/
exit /b 0
:failed
echo Build failed - see the messages above.
pause
exit /b 1
