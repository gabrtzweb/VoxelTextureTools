@echo off
setlocal
cd /d "%~dp0"

set "IDE_AGY_NEW=%LOCALAPPDATA%\Programs\Antigravity IDE\Antigravity IDE.exe"
set "IDE_AGY_OLD=%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe"

if exist "%IDE_AGY_NEW%" (
    start "" "%IDE_AGY_NEW%" "%~dp0."
    exit /b 0
)
if exist "%IDE_AGY_OLD%" (
    start "" "%IDE_AGY_OLD%" "%~dp0."
    exit /b 0
)

where code >nul 2>&1
if %errorlevel%==0 (
    start "" code "%~dp0."
    exit /b 0
)

call "%~dp0launch_voxel_tools.bat"
