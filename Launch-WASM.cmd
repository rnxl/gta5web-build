@echo off
cd /d "%~dp0"
if not exist "standalone\Start-Static.cmd" (
    echo The standalone package has not been prepared.
    echo Run runtime\python.exe prepare_standalone.py --workers 64 first.
    pause
    exit /b 1
)
call "standalone\Start-Static.cmd" %*
exit /b %errorlevel%
