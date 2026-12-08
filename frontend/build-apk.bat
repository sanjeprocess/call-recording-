@echo off
rem Builds the SMALL release APK that agents install (about 8-12 MB).
rem
rem   build-apk.bat https://calls.yourcompany.com
rem
rem Size savings:
rem   --target-platform android-arm64   only 64-bit ARM (every Android phone from about 2017 on)
rem   --obfuscate --split-debug-info    smaller Dart code; the debug symbols stay on this PC
rem   R8 shrinking of Java/Kotlin code  on by default in Flutter release builds
rem
rem Output: build\app\outputs\flutter-apk\app-prod-release.apk
rem Keep build\symbols (needed to read crash reports from this exact build). Never share it.
cd /d "%~dp0"
if "%~1"=="" (
  echo Usage: build-apk.bat https://YOUR-SERVER-DOMAIN
  exit /b 1
)
set FLUTTER=flutter
where flutter >nul 2>nul || set FLUTTER=C:\src\flutter\bin\flutter.bat
set DART=dart
where dart >nul 2>nul || set DART=C:\src\flutter\bin\dart.bat
call %FLUTTER% pub get || exit /b 1
call %DART% run tool/check_prod_build.dart || exit /b 1
call %FLUTTER% build apk --release --flavor prod -t lib/main_prod.dart ^
  --target-platform android-arm64 --obfuscate --split-debug-info=build\symbols ^
  --dart-define=API_BASE_URL=%~1 || exit /b 1
call %DART% run tool/check_prod_build.dart build\app\outputs\flutter-apk\app-prod-release.apk || exit /b 1
for %%A in (build\app\outputs\flutter-apk\app-prod-release.apk) do echo APK size: %%~zA bytes
