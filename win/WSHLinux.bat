@echo off
rem WSHLinux launcher: Windows XP .. Windows 11 and Wine.
cd /d "%~dp0.."
if not exist "dist\wshlinux.js" goto nobuild
cscript //nologo "dist\wshlinux.js" %*
set RC=%ERRORLEVEL%
if not "%RC%"=="0" pause
exit /b %RC%
:nobuild
echo dist\wshlinux.js not found. Build it on a dev machine with: node tools\build.js
pause
exit /b 1
