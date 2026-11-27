@echo off
rem 生产环境启动入口。任务计划指向这个文件。
rem 需要改端口/开关，改这里，不要改 run.cmd。

set "PORT=8788"
rem 只监听本机：外面只有 cloudflared 能连，直连 IP 打不进来
set "HOST=127.0.0.1"
rem 前面有 cloudflared，才信任转发头（否则 ipOf 一律用 socket 地址）
set "TRUST_PROXY=1"
rem 走 HTTPS，后台 Cookie 带 Secure
set "COOKIE_SECURE=1"
rem 夸克风控余量：公网流量比自己用大得多
set "QUARK_MIN_GAP_MS=5000"
rem 自动回收：已开启。只删 sealed 桶，保留 BUCKETS_KEEP-1 个
set "CLEANUP_ENABLED=1"

call "%~dp0run.cmd"
