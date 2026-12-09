@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 微信 GIF 表情包制作工具 (WeChat GIF Maker)...
echo [提示] 使用网页界面期间请勿关闭此黑框窗口（最小化即可）！
echo.
node src\server.js --open
pause
