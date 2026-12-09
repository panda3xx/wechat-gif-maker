# WeChat GIF Maker · 微信 GIF 表情包批量制作工具

把视频、动图、图片批量做成**微信 GIF 表情包**的独立桌面软件（Windows / macOS），参考 [cvEvth/telegram-sticker-maker](https://github.com/cvEvth/telegram-sticker-maker) 的交互体验与智能画质规划设计。

![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue)
![Windows 10 / 11](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-0078d4)
![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-000000)
![WeChat GIF](https://img.shields.io/badge/WeChat-GIF%20Sticker-07c160)
[![Built with Antigravity](https://img.shields.io/badge/Built%20with-Google%20Antigravity-4285F4)](https://github.com/google-antigravity)
[![Inspired by telegram-sticker-maker](https://img.shields.io/badge/Inspired%20by-telegram--sticker--maker-26A5E4)](https://github.com/cvEvth/telegram-sticker-maker)

## ✨ 核心特性

- **原生桌面软件体验**：独立窗口运行，无浏览器地址栏、无黑框终端；内置 FFmpeg，开箱即用；拖拽文件或整个文件夹零拷贝秒导入
- **全面适配微信 GIF 规范**
  - 💬 **微信聊天表情（默认推荐）**：长边 `300px`（保持比例），严格压在 `980 KB`（< 1MB）以内，微信聊天自动播放且可直接「添加到表情」
  - 🏪 **微信表情开放平台**：严格 `240×240` 正方形透明画布、循环播放、`≤ 500 KB`，并可自动导出配套 `240×240 PNG` 缩略图
  - ⚡ **小巧稳妥模式**：长边 `240px`，`≤ 480 KB`，全端秒发秒加载
  - ✨ **高清大表情**：长边 `400px`，`≤ 980 KB`，在 1MB 红线内尽可能高清
  - 🪶 **极轻单品**：`240×240` 正方形透明画布，`≤ 100 KB`
  - ⚙️ **自定义规格**：自由指定最大边长、体积上限、最高帧率与是否强制正方形透明画布
- **智能画质规划 + 自适应阶梯重压引擎**
  - 结合画面运动量分析、单程 `palettegen + paletteuse (diff_mode=rectangle)` 调色板优化与可选时域降噪（`atadenoise`）
  - 超出微信体积红线时自动按 **切换高压缩 Bayer 抖动 → 阶梯降色数 → 阶梯降帧率 → 温和降尺寸** 重压，最多重试 6 轮；画质充裕时自动上调一次填满预算
- **可视化剪辑与裁切弹窗**
  - 支持从同一段视频在时间轴上切出**多个片段**，空格播放/暂停、`[` / `]` 设起止点，自动片段循环预览
  - 可视化 8 手柄裁切框（支持 `1:1` / 自由 / 原比例 / `16:9` / `4:3` / `9:16` 比例锁定）
  - 抗锯齿圆角 / 圆形遮罩、水平镜像、倍速播放（`0.75x ~ 2.5x`）、底部配字（白字黑描边）
- **微信专属实用功能**
  - ⬜ **微信白色描边（1~3px）**：解决透明/圆角表情在微信深色模式下边缘模糊的问题
  - 💬 **微信聊天气泡实时预览**：一键切换微信浅色/深色聊天背景检查效果，自动核验微信规范清单
  - 📦 **一键打包 ZIP**（含 `manifest.json` 与可选缩略图）+ 列表与设置自动持久化保存

## 📦 下载安装

前往 **Releases** 页面下载（内置运行库与 FFmpeg，无需额外安装任何环境）：

| 文件 | 适用平台与说明 |
|---|---|
| `WeChatGifMaker-x.y.z-win64-setup.exe` | Windows 安装程序，默认安装到当前用户，无需管理员权限 |
| `WeChatGifMaker-x.y.z-win64-portable.zip` | Windows 绿色便携版，解压后双击 `WeChatGifMaker.exe` 即可运行 |
| `WeChatGifMaker-x.y.z-macos-arm64.dmg` | macOS Apple Silicon（M1/M2/M3/M4 芯片），打开后拖入「应用程序」 |
| `WeChatGifMaker-x.y.z-macos-x64.dmg` | macOS Intel 芯片，打开后拖入「应用程序」 |

> **macOS 首次打开提示**：由于本开源软件未购买 Apple 开发者公证证书，macOS 首次打开可能提示无法验证开发者或已损坏。在「系统设置 → 隐私与安全性」点击「仍要打开」，或在终端执行一次：
> ```bash
> xattr -dr com.apple.quarantine "/Applications/WeChat GIF Maker.app"
> ```

## 📐 微信 GIF 表情包规格参考

| 预设模式 | 画面尺寸 | 体积上限 | 适用场景 |
|---|---|---|---|
| 微信聊天表情 | 长边 300px（等比） | ≤ 980 KB | 微信直接发送自动播放、长按添加到个人自定义表情 |
| 微信表情开放平台 | 240×240（透明居中） | ≤ 500 KB | 微信表情开放平台专辑/单品主图投稿（可选导出 PNG 缩略图） |
| 小巧稳妥 | 长边 240px（等比） | ≤ 480 KB | 极速收发，兼容各类老版本与弱网环境 |
| 高清大表情 | 长边 400px（等比） | ≤ 980 KB | 1~3 秒短视频片段，追求高清晰度且保持自动播放 |
| 极轻单品 | 240×240（透明居中） | ≤ 100 KB | 极严 100KB 体积要求 |

## 🛠️ 开发与构建

环境要求：Node.js ≥ 18 + FFmpeg / FFprobe。

```bash
# 安装 Electron 与打包工具
npm install

# 开发模式直接启动桌面窗口
npm start

# 运行单元测试与 FFmpeg 端到端测试
npm test

# 构建 Windows 安装包 (setup.exe) 与便携版压缩包 (portable.zip)
npm run dist:win

# 也可作为命令行工具使用
node src/cli.js ./clips --mode wechat_chat --radius 0.2 --outline
```

## 🤖 GitHub Actions 自动发版

仓库已内置 [`.github/workflows/release.yml`](.github/workflows/release.yml)。推送到 GitHub 后，只需打标签即可在云端自动编译并发布 Release：

```bash
git tag v1.0.0
git push origin v1.0.0
```

## 🙏 致谢与共创

<table>
  <tr>
    <td align="center">
      <a href="https://github.com/panda3xx">
        <img src="https://github.com/panda3xx.png?size=100" width="64" height="64" alt="panda3xx" /><br />
        <sub><b>panda3xx</b></sub>
      </a><br />
      <sub>项目发起与维护</sub>
    </td>
    <td align="center">
      <a href="https://github.com/OnonokiYotsuki">
        <img src="https://github.com/OnonokiYotsuki.png?size=100" width="64" height="64" alt="OnonokiYotsuki" /><br />
        <sub><b>OnonokiYotsuki</b></sub>
      </a><br />
      <sub>原项目 <a href="https://github.com/cvEvth/telegram-sticker-maker">telegram-sticker-maker</a> 作者</sub>
    </td>
    <td align="center">
      <a href="https://github.com/google-antigravity">
        <img src="https://github.com/google-antigravity.png?size=100" width="64" height="64" alt="Google Antigravity" /><br />
        <sub><b>Google Antigravity</b></sub>
      </a><br />
      <sub>AI 协作开发</sub>
    </td>
  </tr>
</table>

- 交互布局、剪辑工作流与自适应画质规划思想参考自开源项目 [cvEvth/telegram-sticker-maker](https://github.com/cvEvth/telegram-sticker-maker)（GPL-3.0）
- 本项目使用 [Google Antigravity](https://github.com/google-antigravity) 协作完成架构设计、编码实现与跨平台打包配置
- 底层依赖 [Electron](https://www.electronjs.org/)（MIT）、[Node.js](https://nodejs.org/)（MIT）与 [FFmpeg](https://ffmpeg.org/)（GPL/LGPL），详见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)
- 本项目以 **[GPL-3.0](LICENSE)** 许可证开源
