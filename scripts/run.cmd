@echo off
rem 后台常驻：崩溃 5 秒后自动拉起
rem 由 start-backend.cmd 调用，不要直接双击（会缺少环境变量）
cd /d "%~dp0.."
if not exist logs mkdir logs

:loop
echo [%date% %time%] 启动 node >> "logs\supervisor.log"
node src/server/index.mjs >> "logs\server.log" 2>&1
echo [%date% %time%] 退出 code=%ERRORLEVEL%，5 秒后重启 >> "logs\supervisor.log"
timeout /t 5 /nobreak >nul
goto loop
