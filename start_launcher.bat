@echo off
:loop
launcher_app.exe
echo Application crashed with exit code %errorlevel%.
echo Restarting in 5 seconds...
timeout /t 5 /nobreak > nul
goto loop
