@echo off
REM 悬译 XuanYi Web Server 启动脚本（供 Windows 服务调用）
REM 工作目录切到 server 目录，确保相对路径正常
cd /d "c:\Mousewordselectiontranslation\Web\server"
"C:\Program Files\nodejs\node.exe" "server.js"
