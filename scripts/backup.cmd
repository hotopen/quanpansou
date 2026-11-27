@echo off
rem 每日备份入口，任务计划指向这个文件
cd /d "%~dp0.."
if not exist logs mkdir logs
node scripts\backup.mjs >> "logs\backup.log" 2>&1
