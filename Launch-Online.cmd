@echo off
cd /d "%~dp0"
call "Launch-Local.cmd" --online %*
exit /b %errorlevel%
