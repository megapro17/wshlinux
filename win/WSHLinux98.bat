@echo off
rem WSHLinux launcher for Windows 95/98/ME (COMMAND.COM, no %~dp0 needed).
cd ..
if not exist "dist\wshlinux.js" goto nobuild
cscript //nologo "dist\wshlinux.js" %*
set RC=%ERRORLEVEL%
if not "%RC%"=="0" pause
goto end
:nobuild
echo dist\wshlinux.js not found.
pause
set RC=1
:end
