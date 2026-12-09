'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { OUTPUT_MODES, resolveModeSpec, formatBytes } = require('../src/core/spec');
const { evenAligned, centeredMax, fitLongSide } = require('../src/core/cropMath');
const { createPlan, createInitialState, evaluate } = require('../src/core/gifPlan');
const { buildRoundMaskPng } = require('../src/core/pngMask');
const { createZip } = require('../src/core/zipWriter');
const { checkTools, runFfmpeg } = require('../src/media/ffmpegTools');
const { probeMedia, inspectGifHeader } = require('../src/media/mediaProbe');
const { encodeWechatGif } = require('../src/media/gifEncoder');
const { createAppServer } = require('../src/server');

async function runTests() {
  console.log('=== 1. 单元测试 (spec / cropMath / gifPlan / pngMask / zipWriter) ===');

  // cropMath
  const aligned = evenAligned({ x: 3.7, y: 5.2, width: 101.9, height: 99.1 }, { width: 320, height: 240 });
  assert.equal(aligned.x % 2, 0);
  assert.equal(aligned.y % 2, 0);
  assert.equal(aligned.width % 2, 0);
  assert.equal(aligned.height % 2, 0);

  const sq = centeredMax({ width: 640, height: 360 }, 1.0);
  assert.equal(sq.width, 360);
  assert.equal(sq.height, 360);
  assert.equal(sq.x, 140);

  const fitted = fitLongSide({ width: 1920, height: 1080 }, 300);
  assert.equal(fitted.width, 300);
  assert.equal(fitted.height, 168);

  // gifPlan & evaluate
  const plan = createPlan({
    source: { width: 640, height: 480 },
    sourceFps: 30,
    duration: 3.0,
    isAnimated: true,
    mode: 'wechat_open',
    preset: 'quality',
    needsAlpha: true,
  });
  assert.equal(plan.canvas.width, 240);
  assert.equal(plan.canvas.height, 240);
  assert.equal(plan.limitBytes, 500 * 1024);

  const st = createInitialState(plan);
  const dOver = evaluate(plan, st, 760 * 1024);
  assert.equal(dOver.verdict, 'retry');
  assert.ok(st.colors < plan.initialColors || st.fps < plan.initialFps || st.dither !== plan.initialDither);

  const dOk = evaluate(plan, st, 420 * 1024);
  assert.equal(dOk.verdict, 'accept');

  // pngMask
  const pngBuf = buildRoundMaskPng(64, 64, 1.0);
  assert.deepEqual(pngBuf.slice(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(pngBuf.readUInt32BE(16), 64);
  assert.equal(pngBuf.readUInt32BE(20), 64);

  // zipWriter
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wgm-test-'));
  try {
    const zipPath = path.join(tmpDir, 'test.zip');
    const zipLen = createZip(
      [
        { name: '001_测试表情.gif', data: Buffer.from('GIF89a') },
        { name: 'manifest.json', data: Buffer.from('{"ok":true}') },
      ],
      zipPath
    );
    assert.ok(zipLen > 50);
    const zipBuf = fs.readFileSync(zipPath);
    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);
    console.log('  ✅ 核心单元测试全部通过');

    console.log('\n=== 2. FFmpeg 真实端到端转换测试 ===');
    const tools = checkTools();
    assert.ok(tools.ffmpeg && tools.ffprobe, '需要系统安装 ffmpeg 和 ffprobe');
    console.log(`  检测到: ${tools.ffmpegVersion}`);

    // 生成测试动态视频（带运动图案，3.2秒，480x360，30fps）
    const testVideo = path.join(tmpDir, 'sample.mp4');
    const genVideo = await runFfmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=480x360:rate=30:duration=3.2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '22',
      testVideo,
    ]);
    assert.ok(genVideo.ok, `生成测试视频失败: ${genVideo.errorSummary}`);

    // 生成测试静态 PNG
    const testPng = path.join(tmpDir, 'sample.png');
    const genPng = await runFfmpeg([
      '-f', 'lavfi', '-i', 'smptebars=size=400x300:duration=0.1',
      '-frames:v', '1', testPng,
    ]);
    assert.ok(genPng.ok, `生成测试 PNG 失败: ${genPng.errorSummary}`);

    // 探测验证
    const probedV = await probeMedia(testVideo);
    assert.ok(probedV.ok, probedV.error);
    assert.equal(probedV.info.width, 480);
    assert.equal(probedV.info.height, 360);
    assert.equal(probedV.info.isVideo, true);

    const probedP = await probeMedia(testPng);
    assert.ok(probedP.ok, probedP.error);
    assert.equal(probedP.info.isVideo, false);
    console.log('  ✅ MediaProbe 视频与静图探测通过');

    // 测试 A: 微信聊天表情模式 (wechat_chat: 300px, <= 980KB)
    const outChat = path.join(tmpDir, 'out_chat.gif');
    const resChat = await encodeWechatGif({
      task: {
        inputPath: testVideo,
        info: probedV.info,
        outputName: 'out_chat.gif',
        startTime: 0.2,
        endTime: 2.2,
      },
      outputFile: outChat,
      workDir: path.join(tmpDir, 'work_chat'),
      mode: 'wechat_chat',
      preset: 'quality',
    });
    assert.ok(resChat.ok, `wechat_chat 转换失败: ${resChat.statusText}`);
    assert.ok(resChat.size <= OUTPUT_MODES.wechat_chat.limitBytes, `体积超限: ${resChat.size}`);
    const gifChat = inspectGifHeader(outChat);
    assert.ok(gifChat && gifChat.animated, '输出应为动画 GIF');
    assert.equal(gifChat.width, 300);
    console.log(`  ✅ wechat_chat 通过: ${gifChat.width}×${gifChat.height}, ${gifChat.frames} 帧, ${formatBytes(resChat.size)}`);

    // 测试 B: 微信表情开放平台模式 (240x240 透明正方形, <= 500KB) + 裁切 + 圆角 + 白色描边 + 镜像 + 倍速 + 配字 + PNG 缩略图
    const outOpen = path.join(tmpDir, 'out_open.gif');
    const outOpenThumb = path.join(tmpDir, 'out_open_thumb.png');
    const resOpen = await encodeWechatGif({
      task: {
        inputPath: testVideo,
        info: probedV.info,
        outputName: 'out_open.gif',
        startTime: 0.0,
        endTime: 2.4,
        crop: { x: 60, y: 0, width: 360, height: 360 },
        cropRadius: 0.35,
        mirror: true,
        speed: 1.25,
        caption: '微信表情测试',
      },
      outputFile: outOpen,
      thumbFile: outOpenThumb,
      workDir: path.join(tmpDir, 'work_open'),
      mode: 'wechat_open',
      preset: 'anime',
      whiteOutline: true,
      outlineWidth: 2,
    });
    assert.ok(resOpen.ok, `wechat_open 转换失败: ${resOpen.statusText}`);
    assert.ok(resOpen.size <= OUTPUT_MODES.wechat_open.limitBytes, `体积超限: ${resOpen.size}`);
    const gifOpen = inspectGifHeader(outOpen);
    assert.ok(gifOpen && gifOpen.animated && gifOpen.hasAlpha, '开放平台 GIF 应为透明动画');
    assert.equal(gifOpen.width, 240);
    assert.equal(gifOpen.height, 240);
    assert.ok(fs.existsSync(outOpenThumb) && fs.statSync(outOpenThumb).size > 0, '应同时导出 PNG 缩略图');
    console.log(
      `  ✅ wechat_open (圆角+白边+镜像+倍速+配字+缩略图) 通过: ${gifOpen.width}×${gifOpen.height}, ${formatBytes(resOpen.size)}, 缩略图 ${formatBytes(resOpen.thumbSize)}`
    );

    // 测试 C: 极严 100KB 限制自适应重压测试 (wechat_strict)
    const outStrict = path.join(tmpDir, 'out_strict.gif');
    const resStrict = await encodeWechatGif({
      task: {
        inputPath: testVideo,
        info: probedV.info,
        outputName: 'out_strict.gif',
        startTime: 0.0,
        endTime: 2.0,
      },
      outputFile: outStrict,
      workDir: path.join(tmpDir, 'work_strict'),
      mode: 'wechat_strict',
      preset: 'quality',
    });
    assert.ok(resStrict.ok, `wechat_strict 压缩失败: ${resStrict.statusText}`);
    assert.ok(resStrict.size <= OUTPUT_MODES.wechat_strict.limitBytes, `未压进 100KB: ${resStrict.size}`);
    console.log(`  ✅ wechat_strict (≤100KB 自适应重压) 通过: ${formatBytes(resStrict.size)} (${resStrict.meta.summary})`);

    // 测试 D: 静态图片转圆形白边 GIF
    const outStatic = path.join(tmpDir, 'out_static.gif');
    const resStatic = await encodeWechatGif({
      task: {
        inputPath: testPng,
        info: probedP.info,
        outputName: 'out_static.gif',
        cropRadius: 1.0,
      },
      outputFile: outStatic,
      workDir: path.join(tmpDir, 'work_static'),
      mode: 'wechat_open',
      preset: 'quality',
      whiteOutline: true,
      outlineWidth: 2,
    });
    assert.ok(resStatic.ok, `静图转 GIF 失败: ${resStatic.statusText}`);
    const gifStatic = inspectGifHeader(outStatic);
    assert.equal(gifStatic.width, 240);
    assert.equal(gifStatic.height, 240);
    assert.equal(gifStatic.hasAlpha, true);
    console.log(`  ✅ 静态图转圆形白边 240×240 GIF 通过: ${formatBytes(resStatic.size)}`);

    // 测试 E: HTTP API 冒烟测试
    console.log('\n=== 3. HTTP 服务接口冒烟测试 ===');
    const { server } = createAppServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
      const stateRes = await fetch(`http://127.0.0.1:${port}/api/state`);
      assert.equal(stateRes.status, 200);
      const stateJson = await stateRes.json();
      assert.equal(stateJson.tools.ffmpeg, true);
      assert.ok(stateJson.modes.wechat_chat);
      assert.ok(stateJson.modes.wechat_open);

      const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.ok(html.includes('WeChat GIF Maker'));
      console.log(`  ✅ HTTP 服务 (/api/state + 静态 UI) 在端口 ${port} 冒烟测试通过`);
    } finally {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }

    console.log('\n🎉 全部测试通过！');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('\n❌ 测试失败:', err);
  process.exit(1);
});
