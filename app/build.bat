@echo off
cd /d "%~dp0"
call npm install || goto fail
call npm run build || goto fail
echo.
echo DONE: dist\ColorSwatch.exe
pause
exit /b 0
:fail
echo.
echo BUILD FAILED. Check the messages above.
pause
exit /b 1
