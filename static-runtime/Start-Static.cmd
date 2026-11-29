@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
    echo Node.js is needed only for this local static-file launcher.
    echo Alternatively host this folder on a localhost or HTTPS static server with byte-range support.
    pause
    exit /b 1
)
node "static-server.cjs" --open %*
if errorlevel 1 pause
