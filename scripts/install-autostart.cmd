@echo off
rem 安装开机自启（需要管理员 cmd）
rem 用 onlogon 而不是 onstart：夸克 CLI 路径依赖 os.homedir()，
rem SYSTEM 账号下会变成 systemprofile，找不到 CLI 也读不到授权。
setlocal

rem 项目根目录 = 本脚本所在目录的上一级，换机器不用改这里
for %%i in ("%~dp0..") do set "ROOT=%%~fi"

schtasks /create /tn "QuanPan-Server" ^
  /tr "\"%ROOT%\scripts\start-backend.cmd\"" ^
  /sc onlogon /rl highest /f

schtasks /create /tn "QuanPan-Backup" ^
  /tr "\"%ROOT%\scripts\backup.cmd\"" ^
  /sc daily /st 04:00 /rl highest /f

echo.
echo 已注册。现在立刻启动服务：
schtasks /run /tn "QuanPan-Server"

echo.
echo 检查状态：
schtasks /query /tn "QuanPan-Server" /fo LIST
