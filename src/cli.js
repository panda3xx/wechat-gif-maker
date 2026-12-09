#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { OUTPUT_MODES, ENCODE_PRESETS, ALL_SUPPORTED_EXTS, formatBytes } = require('./core/spec');
const { probeMedia } = require('./media/mediaProbe');
const { encodeWechatGif } = require('./media/gifEncoder');

function printHelp() {
  console.log(`
微信 GIF 表情包命令行转换工具 (WeChat GIF Maker CLI)

用法:
  node src/cli.js <文件或目录...> [选项]

选项:
  -m, --mode <id>       输出规格 (默认: wechat_chat)
                        wechat_chat   微信聊天表情 (长边 300px, ≤ 980KB, 自动播放)
                        wechat_open   微信表情开放平台 (240×240 正方形透明, ≤ 500KB)
                        wechat_safe   小巧稳妥 (长边 240px, ≤ 480KB)
                        wechat_hd     高清大表情 (长边 400px, ≤ 980KB)
                        wechat_strict 极轻单品 (240×240 正方形透明, ≤ 100KB)
  -p, --preset <id>     编码预设: quality (默认) | anime | fast
  -o, --out <dir>       输出目录 (默认: ./output_cli)
  --start <sec>         截取起点（秒）
  --end <sec>           截取终点（秒）
  --speed <num>         倍速 (默认 1.0，例如 1.5)
  --radius <0..1>       圆角比例 (0=直角, 0.3=圆角, 1=圆形)
  --mirror              水平镜像
  --outline [px]        添加微信白色描边 (默认 2px)
  --caption <text>      底部添加表情包配字
  --thumb               同时导出 240×240 PNG 缩略图（开放平台模式默认开启）
  -h, --help            显示帮助

示例:
  node src/cli.js demo.mp4 --mode wechat_chat --start 1.0 --end 3.5 --radius 0.2 --outline
  node src/cli.js ./clips --mode wechat_open --preset anime --out ./wechat_pack
`);
}

function parseArgs(argv) {
  const opts = {
    inputs: [],
    mode: 'wechat_chat',
    preset: 'quality',
    outDir: path.resolve(process.cwd(), 'output_cli'),
    startTime: null,
    endTime: null,
    speed: 1.0,
    cropRadius: 0,
    mirror: false,
    whiteOutline: false,
    outlineWidth: 2,
    caption: '',
    exportThumb: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if ((a === '-m' || a === '--mode') && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if ((a === '-p' || a === '--preset') && argv[i + 1]) {
      opts.preset = argv[++i];
    } else if ((a === '-o' || a === '--out') && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (a === '--start' && argv[i + 1]) {
      opts.startTime = Number(argv[++i]);
    } else if (a === '--end' && argv[i + 1]) {
      opts.endTime = Number(argv[++i]);
    } else if (a === '--speed' && argv[i + 1]) {
      opts.speed = Number(argv[++i]) || 1.0;
    } else if (a === '--radius' && argv[i + 1]) {
      opts.cropRadius = Number(argv[++i]) || 0;
    } else if (a === '--mirror') {
      opts.mirror = true;
    } else if (a === '--outline') {
      opts.whiteOutline = true;
      if (argv[i + 1] && /^\d+$/.test(argv[i + 1])) {
        opts.outlineWidth = Number(argv[++i]);
      }
    } else if (a === '--caption' && argv[i + 1]) {
      opts.caption = argv[++i];
    } else if (a === '--thumb') {
      opts.exportThumb = true;
    } else if (!a.startsWith('-')) {
      opts.inputs.push(a);
    }
  }
  return opts;
}

function expandInputs(inputs) {
  const files = [];
  const walk = (p) => {
    const abs = path.resolve(p);
    if (!fs.existsSync(abs)) {
      console.error(`跳过不存在的路径: ${p}`);
      return;
    }
    const st = fs.statSync(abs);
    if (st.isFile()) {
      const ext = path.extname(abs).slice(1).toLowerCase();
      if (ALL_SUPPORTED_EXTS.has(ext)) files.push(abs);
    } else if (st.isDirectory()) {
      for (const name of fs.readdirSync(abs)) walk(path.join(abs, name));
    }
  };
  inputs.forEach(walk);
  return files;
}

async function runCli(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help || opts.inputs.length === 0) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }
  if (!OUTPUT_MODES[opts.mode]) {
    console.error(`未知模式: ${opts.mode}`);
    process.exit(1);
  }
  if (!ENCODE_PRESETS[opts.preset]) {
    console.error(`未知预设: ${opts.preset}`);
    process.exit(1);
  }

  const files = expandInputs(opts.inputs);
  if (files.length === 0) {
    console.error('未找到任何支持的媒体文件。');
    process.exit(1);
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  let okCount = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const base = path.basename(file, path.extname(file));
    const num = String(i + 1).padStart(3, '0');
    const outName = `${num}_${base}.gif`;
    const outFile = path.join(opts.outDir, outName);
    const exportThumb =
      opts.exportThumb === true ||
      opts.mode === 'wechat_open' ||
      opts.mode === 'wechat_strict';
    const thumbFile = exportThumb ? path.join(opts.outDir, 'thumbs', `${num}_${base}_thumb.png`) : '';

    console.log(`\n[${i + 1}/${files.length}] ${path.basename(file)} -> ${outName}`);
    const probed = await probeMedia(file);
    if (!probed.ok) {
      console.error(`  ❌ 探测失败: ${probed.error}`);
      continue;
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wgm-'));
    try {
      const res = await encodeWechatGif(
        {
          task: {
            inputPath: file,
            info: probed.info,
            outputName: outName,
            startTime: opts.startTime,
            endTime: opts.endTime,
            cropRadius: opts.cropRadius,
            mirror: opts.mirror,
            speed: opts.speed,
            caption: opts.caption,
          },
          outputFile: outFile,
          thumbFile,
          workDir,
          mode: opts.mode,
          customMode: { exportThumb },
          preset: opts.preset,
          whiteOutline: opts.whiteOutline,
          outlineWidth: opts.outlineWidth,
        },
        {
          onLog: (msg) => console.log(`  ${msg}`),
        }
      );

      if (res.ok) {
        okCount += 1;
        console.log(`  ✅ 完成: ${outFile} (${formatBytes(res.size)})`);
        if (res.thumbPath) {
          console.log(`  🖼️ 缩略图: ${res.thumbPath} (${formatBytes(res.thumbSize)})`);
        }
      } else {
        console.error(`  ❌ 失败: ${res.statusText}`);
      }
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  console.log(`\n全部完成: ${okCount}/${files.length} 成功，输出目录: ${opts.outDir}`);
  process.exit(okCount === files.length ? 0 : 1);
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  runCli,
};
