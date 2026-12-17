# WeChat GIF Maker（v2.0 · Rust + Tauri 2）

跨平台微信 GIF 表情包批量制作客户端（Windows / macOS），基于 **Rust + Tauri 2** 重写并精简，参考 [cvEvth/telegram-sticker-maker](https://github.com/cvEvth/telegram-sticker-maker) 的自适应画质规划与剪辑工作流设计。

## 功能

- **微信规范预设**：
  - **聊天表情（默认）**：长边 `300px`，严格 `≤ 980 KB`（满足微信 `< 1 MB` 自动播放与添加表情）
  - **开放平台**：`240×240` 正方形透明画布，`≤ 500 KB`，可选导出 `240×240 PNG` 缩略图
  - **高清大表情**：长边 `400px`，`≤ 980 KB`
  - **小巧稳妥**：长边 `240px`，`≤ 480 KB`
  - **自定义规格**：自由指定最大边长、体积上限、最高帧率与画布模式
- **智能自适应压缩**：运动量检测 + 单程 `palettegen/paletteuse (diff_mode=rectangle)` + 阶梯降色/降帧/降尺寸自动重压，预算充裕时自动提升画质。
- **剪辑与微信专属细节**：时间轴多段截取（支持拆段）、可视化比例裁切、纯 Rust 抗锯齿圆角/圆形遮罩、微信白色描边（`1~3px`）、水平镜像、倍速、底部配字、微信浅/深色聊天气泡预览、一键打包 ZIP。
- **零拷贝拖放**：支持拖入单个或多个视频、动图、图片及文件夹。

## 安装包下载

前往 [Releases](https://github.com/panda3xx/wechat-gif-maker/releases) 下载（内置 FFmpeg，开箱即用）：

- **Windows (x64)**：NSIS 安装包（`.exe`，支持直接覆盖升级）或绿色便携包（`.zip`）
- **macOS**：Apple Silicon (`arm64`) / Intel (`x64`) `.dmg`

> macOS 首次打开若提示无法验证开发者，在终端执行一次：
> ```bash
> xattr -dr com.apple.quarantine "/Applications/WeChatGifMaker.app"
> ```

## 本地构建

依赖：Rust stable、`@tauri-apps/cli@2.13.1`、FFmpeg（放入 `src-tauri/bin/`）。

```bash
cd src-tauri
tauri icon ../build/icon.png
cargo test
tauri build
```

## 致谢与协议

- 交互布局、剪辑工作流与自适应画质规划参考自 [cvEvth/telegram-sticker-maker](https://github.com/cvEvth/telegram-sticker-maker)（原作者 [@OnonokiYotsuki](https://github.com/OnonokiYotsuki)，GPL-3.0）。
- 使用 [Google Antigravity](https://github.com/google-antigravity) 协作完成 Rust + Tauri 2 重构与跨平台构建配置。
- 第三方组件声明见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。
- 本项目采用 [GPL-3.0](LICENSE) 协议开源。
