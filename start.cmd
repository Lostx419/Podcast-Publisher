@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

set "NODE_EXE="
set "NODE_DEFAULT=%ProgramFiles%\nodejs\node.exe"
set "NODE_X86=%ProgramFiles(x86)%\nodejs\node.exe"
set "NODE_USER=%LocalAppData%\Programs\nodejs\node.exe"

call :find_node
if defined NODE_EXE goto :run

echo.
echo 未检测到 Node.js 22 或更新版本。
if /i "%PODCAST_PUBLISHER_NO_AUTO_INSTALL%"=="1" goto :manual
echo 正在尝试通过 winget 自动安装 Node.js LTS...
echo 安装时可能会弹出 Windows 权限确认，请选择“是”。

set "WINGET_EXE="
for /f "delims=" %%I in ('where winget 2^>nul') do if not defined WINGET_EXE set "WINGET_EXE=%%~I"
if not defined WINGET_EXE if exist "%LocalAppData%\Microsoft\WindowsApps\winget.exe" set "WINGET_EXE=%LocalAppData%\Microsoft\WindowsApps\winget.exe"
if not defined WINGET_EXE goto :no_winget

"%WINGET_EXE%" install --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto :install_failed

call :find_node
if defined NODE_EXE goto :run

echo.
echo Node.js 安装命令已结束，但当前窗口还没有拿到新的 PATH。
echo 请关闭本窗口，然后重新双击 start.cmd。
pause
exit /b 1

:run
"%NODE_EXE%" server.mjs %*
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" pause
exit /b %EXIT_CODE%

:find_node
set "NODE_EXE="
for /f "delims=" %%I in ('where node 2^>nul') do call :try_node "%%~I"
if defined NODE_EXE exit /b 0
call :try_node "%NODE_DEFAULT%"
call :try_node "%NODE_USER%"
call :try_node "%NODE_X86%"
exit /b 1

:try_node
if defined NODE_EXE exit /b 0
if not exist "%~1" exit /b 0
"%~1" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" >nul 2>nul
if errorlevel 1 exit /b 0
set "NODE_EXE=%~1"
exit /b 0

:manual
echo 请安装 Node.js 22 或更新版本：https://nodejs.org/
pause
exit /b 1

:no_winget
echo 未找到 winget。正在打开 Node.js 官网，请手动安装 LTS 版本后重新双击 start.cmd。
start "" "https://nodejs.org/"
pause
exit /b 1

:install_failed
echo Node.js 自动安装未完成。正在打开官网，请手动安装 LTS 版本后重新双击 start.cmd。
start "" "https://nodejs.org/"
pause
exit /b 1
