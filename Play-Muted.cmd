@echo off
cd /d "%~dp0"
node "play-muted.cjs" %*
if errorlevel 1 pause
