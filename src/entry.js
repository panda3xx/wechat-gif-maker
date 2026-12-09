'use strict';

/**
 * 统一可执行文件入口：
 *   - 直接双击或无参数运行：启动本地服务并自动在默认浏览器打开 Web UI
 *   - 传 `cli ...` 参数运行：进入命令行批量转换模式
 *   - 传 `--version` / `-v`：打印版本号
 */

const { startServer } = require('./server');
const { runCli } = require('./cli');

const args = process.argv.slice(2);
if (args[0] === '--version' || args[0] === '-v') {
  console.log('WeChat GIF Maker v1.0.0');
  process.exit(0);
}

if (args[0] === 'cli') {
  runCli(args.slice(1)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  startServer();
}
