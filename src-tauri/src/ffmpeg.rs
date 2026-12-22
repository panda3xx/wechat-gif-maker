use crate::gif_plan::{
    compute_sizes, create_plan, even_aligned_crop, format_bytes, resolve_mode_spec, resolve_preset,
    Verdict, SCALE_FACTORS,
};
use crate::models::{AppSettings, CropRect, MediaInfo, Size, StickerTask};
use crate::png_mask::write_round_mask;
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::process::Command;

const FAST_SEEK_THRESHOLD: f64 = 10.0;
const FAST_SEEK_LEAD: f64 = 4.0;
const MOTION_SAMPLES: usize = 14;
const MOTION_SIDE: usize = 64;

pub fn is_supported_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp4"
            | "mkv"
            | "webm"
            | "mov"
            | "avi"
            | "flv"
            | "m4v"
            | "wmv"
            | "ts"
            | "ogv"
            | "3gp"
            | "gif"
            | "apng"
            | "webp"
            | "png"
            | "jpg"
            | "jpeg"
            | "bmp"
            | "tif"
            | "tiff"
            | "heic"
            | "heif"
            | "avif"
    )
}

pub fn resolve_ffmpeg_path(resource_dir: Option<&Path>) -> PathBuf {
    if let Ok(env_path) = std::env::var("FFMPEG_PATH") {
        let p = PathBuf::from(env_path.trim());
        if p.exists() {
            return p;
        }
    }
    let bin_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    if let Some(res_dir) = resource_dir {
        for c in [res_dir.join("bin").join(bin_name), res_dir.join(bin_name)] {
            if c.exists() {
                return c;
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            for c in [
                exe_dir.join("bin").join(bin_name),
                exe_dir.join(bin_name),
                exe_dir.join("..").join("Resources").join("bin").join(bin_name),
            ] {
                if c.exists() {
                    return c;
                }
            }
        }
    }
    PathBuf::from(bin_name)
}

pub fn find_chinese_font() -> Option<String> {
    let candidates: &[&str] = if cfg!(windows) {
        &[
            "C:/Windows/Fonts/msyh.ttc",
            "C:/Windows/Fonts/msyhbd.ttc",
            "C:/Windows/Fonts/simhei.ttf",
            "C:/Windows/Fonts/simsun.ttc",
        ]
    } else if cfg!(target_os = "macos") {
        &[
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/STHeiti Medium.ttc",
            "/System/Library/Fonts/STHeiti Light.ttc",
            "/Library/Fonts/Arial Unicode.ttf",
        ]
    } else {
        &[
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ]
    };

    for &c in candidates {
        if Path::new(c).exists() {
            return Some(c.to_string());
        }
    }
    None
}

async fn run_ffmpeg_raw(ffmpeg_bin: &Path, args: &[String]) -> Result<(bool, Vec<u8>, String), String> {
    let mut cmd = Command::new(ffmpeg_bin);
    cmd.args(args);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    let output = cmd
        .output()
        .await
        .map_err(|e| format!("启动 FFmpeg 失败: {e}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    Ok((output.status.success(), output.stdout, stderr))
}

pub async fn probe_media(ffmpeg_bin: &Path, path: &Path) -> Result<MediaInfo, String> {
    let meta = fs::metadata(path).map_err(|e| format!("读取文件失败: {e}"))?;
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "media".to_string());
    let ext = path
        .extension()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    let args = vec![
        "-hide_banner".to_string(),
        "-i".to_string(),
        path.to_string_lossy().to_string(),
    ];
    let (_, _, stderr) = run_ffmpeg_raw(ffmpeg_bin, &args).await?;

    let re_dur = Regex::new(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)").unwrap();
    let duration = re_dur
        .captures(&stderr)
        .map(|c| {
            let h: f64 = c[1].parse().unwrap_or(0.0);
            let m: f64 = c[2].parse().unwrap_or(0.0);
            let s: f64 = c[3].parse().unwrap_or(0.0);
            h * 3600.0 + m * 60.0 + s
        })
        .unwrap_or(0.0);

    let video_line = stderr
        .lines()
        .find(|l| l.contains("Video:"))
        .ok_or_else(|| "未检测到有效的视频或图像流".to_string())?;

    let re_dim = Regex::new(r",\s*(\d{2,5})x(\d{2,5})(?:[\s,\[]|$)").unwrap();
    let (width, height) = re_dim
        .captures(video_line)
        .map(|c| {
            (
                c[1].parse::<u32>().unwrap_or(0),
                c[2].parse::<u32>().unwrap_or(0),
            )
        })
        .unwrap_or((0, 0));
    if width == 0 || height == 0 {
        return Err("无法识别画面尺寸".to_string());
    }

    let re_fps = Regex::new(r"(\d+(?:\.\d+)?)\s*(?:fps|tbr)").unwrap();
    let raw_fps = re_fps
        .captures(video_line)
        .and_then(|c| c[1].parse::<f64>().ok())
        .unwrap_or(0.0);
    let fps = if (raw_fps - 29.97).abs() < 0.08 {
        30.0
    } else if (raw_fps - 23.976).abs() < 0.08 {
        24.0
    } else if (raw_fps - 59.94).abs() < 0.12 {
        60.0
    } else {
        raw_fps
    };

    let re_codec = Regex::new(r"Video:\s*([a-zA-Z0-9_]+)").unwrap();
    let video_codec = re_codec
        .captures(video_line)
        .map(|c| c[1].to_ascii_lowercase())
        .unwrap_or_default();

    let has_alpha = video_line.contains("rgba")
        || video_line.contains("bgra")
        || video_line.contains("yuva")
        || video_line.contains("argb")
        || video_line.contains("pal8")
        || video_line.contains("alpha_mode");

    let is_video_ext = matches!(
        ext.as_str(),
        "mp4" | "mkv" | "webm" | "mov" | "avi" | "flv" | "m4v" | "wmv" | "ts" | "ogv" | "3gp"
    );
    let is_anim_ext = matches!(ext.as_str(), "gif" | "apng" | "webp");
    let is_animated = is_video_ext || (is_anim_ext && duration > 0.12);

    Ok(MediaInfo {
        file_name,
        width,
        height,
        duration: if is_animated { duration } else { 0.0 },
        fps: if is_animated { fps } else { 0.0 },
        is_animated,
        has_alpha,
        video_codec,
        file_size: meta.len(),
    })
}

pub async fn generate_thumbnail(
    ffmpeg_bin: &Path,
    input_path: &Path,
    out_path: &Path,
) -> Result<(), String> {
    if let Some(parent) = out_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let args = vec![
        "-y".to_string(),
        "-i".to_string(),
        input_path.to_string_lossy().to_string(),
        "-vf".to_string(),
        "scale='min(240,iw)':'min(240,ih)':force_original_aspect_ratio=decrease".to_string(),
        "-frames:v".to_string(),
        "1".to_string(),
        "-q:v".to_string(),
        "4".to_string(),
        out_path.to_string_lossy().to_string(),
    ];
    let (ok, _, _) = run_ffmpeg_raw(ffmpeg_bin, &args).await?;
    if ok && out_path.exists() {
        Ok(())
    } else {
        Err("缩略图生成失败".to_string())
    }
}

async fn measure_motion(
    ffmpeg_bin: &Path,
    task: &StickerTask,
    start: f64,
    duration: f64,
) -> Option<f64> {
    let sample_rate = MOTION_SAMPLES as f64 / duration.max(0.1);
    let mut args: Vec<String> = Vec::new();
    if start > 0.0 {
        args.extend(["-ss".to_string(), format!("{start:.3}")]);
    }
    if task.info.has_alpha && task.info.video_codec == "vp9" {
        args.extend(["-c:v".to_string(), "libvpx-vp9".to_string()]);
    } else if task.info.has_alpha && task.info.video_codec == "vp8" {
        args.extend(["-c:v".to_string(), "libvpx".to_string()]);
    }
    args.extend([
        "-i".to_string(),
        task.input_path.clone(),
        "-t".to_string(),
        format!("{duration:.3}"),
        "-vf".to_string(),
        format!("fps={sample_rate:.4},scale={MOTION_SIDE}:{MOTION_SIDE}:flags=area,format=gray"),
        "-frames:v".to_string(),
        MOTION_SAMPLES.to_string(),
        "-an".to_string(),
        "-f".to_string(),
        "rawvideo".to_string(),
        "-".to_string(),
    ]);

    let Ok((ok, stdout, _)) = run_ffmpeg_raw(ffmpeg_bin, &args).await else {
        return None;
    };
    let frame_bytes = MOTION_SIDE * MOTION_SIDE;
    let frames = stdout.len() / frame_bytes;
    if !ok || frames < 2 {
        return None;
    }

    let mut total = 0.0;
    for f in 1..frames {
        let a = &stdout[(f - 1) * frame_bytes..f * frame_bytes];
        let b = &stdout[f * frame_bytes..(f + 1) * frame_bytes];
        let diff: u64 = a
            .iter()
            .zip(b.iter())
            .map(|(&x, &y)| x.abs_diff(y) as u64)
            .sum();
        total += (diff as f64 / frame_bytes as f64) / 255.0;
    }
    Some(total / (frames - 1) as f64)
}

fn escape_drawtext(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace(':', "\\:")
        .replace('\'', "\\'")
        .replace('%', "\\%")
        .replace(['\r', '\n'], " ")
}

fn escape_font_path(p: &str) -> String {
    p.replace('\\', "/").replace(':', "\\:").replace('\'', "\\'")
}

struct FilterSpec<'a> {
    trim_start: Option<f64>,
    trim_duration: Option<f64>,
    mirror: bool,
    crop: Option<CropRect>,
    content_size: Size,
    canvas_size: Size,
    fps: f64,
    speed: f64,
    denoise: bool,
    is_animated: bool,
    round_mask: bool,
    source_alpha: bool,
    outline_px: u32,
    caption: &'a str,
    is_png: bool,
    needs_alpha: bool,
    colors: u32,
    stats_mode: &'a str,
    dither: &'a str,
}

fn build_filter_graph(spec: &FilterSpec<'_>) -> String {
    let mut chain: Vec<String> = Vec::new();
    let has_trim_start = spec.trim_start.map(|s| s > 0.0005).unwrap_or(false);
    let has_trim_dur = spec.trim_duration.map(|d| d > 0.0).unwrap_or(false);
    if has_trim_start || has_trim_dur {
        chain.push("setpts=PTS-STARTPTS".to_string());
        let mut parts: Vec<String> = Vec::new();
        if let Some(s) = spec.trim_start {
            if s > 0.0005 {
                parts.push(format!("start={s:.3}"));
            }
        }
        if let Some(d) = spec.trim_duration {
            if d > 0.0 {
                parts.push(format!("duration={d:.3}"));
            }
        }
        chain.push(format!("trim={}", parts.join(":")));
        chain.push("setpts=PTS-STARTPTS".to_string());
    }
    if let Some(c) = spec.crop {
        chain.push(format!("crop={}:{}:{}:{}", c.width, c.height, c.x, c.y));
    }
    if spec.mirror {
        chain.push("hflip".to_string());
    }
    chain.push(format!(
        "scale={}:{}:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp",
        spec.content_size.width, spec.content_size.height
    ));
    if spec.is_animated && spec.denoise {
        chain.push("atadenoise=0a=0.02:0b=0.04:1a=0.02:1b=0.04:2a=0.02:2b=0.04:s=5".to_string());
    }
    if spec.is_animated && (spec.speed - 1.0).abs() > 0.005 {
        chain.push(format!("setpts=(PTS-STARTPTS)/{:.3}", spec.speed));
    }
    if spec.is_animated && spec.fps > 0.0 {
        chain.push(format!("fps={:.3}", spec.fps));
    }
    chain.push("format=rgba".to_string());

    let mut graph: Vec<String> = Vec::new();
    let mut cur = "[base]";
    graph.push(format!("[0:v]{}{}", chain.join(","), cur));

    if spec.round_mask {
        graph.push(format!(
            "[1:v]format=gray,scale={}:{}:flags=bicubic[mask]",
            spec.content_size.width, spec.content_size.height
        ));
        if spec.source_alpha {
            graph.push(format!("{cur}split[rgb][src]"));
            graph.push("[src]alphaextract[srca]".to_string());
            graph.push("[srca][mask]blend=all_mode=multiply[malpha]".to_string());
            graph.push("[rgb][malpha]alphamerge[shaped]".to_string());
        } else {
            graph.push(format!("{cur}[mask]alphamerge[shaped]"));
        }
        cur = "[shaped]";
    }

    if spec.outline_px > 0 {
        let p = spec.outline_px.clamp(1, 6);
        let dilations = vec!["dilation"; p as usize].join(",");
        graph.push(format!(
            "{cur}pad=iw+{}:ih+{}:{p}:{p}:color=black@0,split[ofg][obg]",
            p * 2,
            p * 2
        ));
        graph.push(format!("[obg]alphaextract,{dilations}[odil]"));
        graph.push("[ofg]split[ofg_top][ofg_c]".to_string());
        graph.push("[ofg_c]lutrgb=r=255:g=255:b=255,format=rgba[ocolor]".to_string());
        graph.push("[ocolor][odil]alphamerge[olayer]".to_string());
        graph.push("[olayer][ofg_top]overlay=0:0:shortest=1:format=auto[outlined]".to_string());
        cur = "[outlined]";
    }

    let after_w = spec.content_size.width + spec.outline_px * 2;
    let after_h = spec.content_size.height + spec.outline_px * 2;
    if spec.canvas_size.width != after_w || spec.canvas_size.height != after_h {
        graph.push(format!(
            "{cur}pad={}:{}:(ow-iw)/2:(oh-ih)/2:color=black@0[padded]",
            spec.canvas_size.width, spec.canvas_size.height
        ));
        cur = "[padded]";
    }

    let trimmed_cap = spec.caption.trim();
    if !trimmed_cap.is_empty() {
        let ref_h = spec.canvas_size.height.max(after_h);
        let font_size = ((ref_h as f64 * 0.135).round() as u32).clamp(16, 42);
        let border_w = ((font_size as f64 * 0.12).round() as u32).max(2);
        let bottom_pad = ((ref_h as f64 * 0.04).round() as u32).max(6);
        let font_part = find_chinese_font()
            .map(|fp| format!("fontfile='{}':", escape_font_path(&fp)))
            .unwrap_or_default();
        graph.push(format!(
            "{cur}drawtext={font_part}text='{}':fontsize={font_size}:fontcolor=white:borderw={border_w}:bordercolor=black@0.9:x=(w-text_w)/2:y=h-text_h-{bottom_pad}[captioned]",
            escape_drawtext(trimmed_cap)
        ));
        cur = "[captioned]";
    }

    if spec.is_png {
        graph.push(format!("{cur}null[out]"));
        return graph.join(";");
    }

    let max_c = spec.colors.clamp(16, if spec.needs_alpha { 255 } else { 256 });
    let reserve_t = if spec.needs_alpha { 1 } else { 0 };
    let alpha_arg = if spec.needs_alpha { ":alpha_threshold=128" } else { "" };

    graph.push(format!("{cur}split[gs0][gs1]"));
    if spec.is_animated {
        graph.push(format!(
            "[gs0]palettegen=max_colors={max_c}:stats_mode={}:reserve_transparent={reserve_t}[pal]",
            spec.stats_mode
        ));
        graph.push(format!(
            "[gs1][pal]paletteuse=dither={}:diff_mode=rectangle{alpha_arg}[out]",
            spec.dither
        ));
    } else {
        graph.push(format!(
            "[gs0]palettegen=max_colors={max_c}:reserve_transparent={reserve_t}[pal]"
        ));
        graph.push(format!(
            "[gs1][pal]paletteuse=dither={}{alpha_arg}[out]",
            spec.dither
        ));
    }
    graph.join(";")
}

pub struct EncodeResult {
    pub output_path: String,
    pub output_size: u64,
    pub width: u32,
    pub height: u32,
    pub summary: String,
    pub exported_thumb_path: String,
}

pub async fn encode_wechat_gif<F>(
    ffmpeg_bin: &Path,
    task: &StickerTask,
    settings: &AppSettings,
    output_file: &Path,
    thumb_file: Option<&Path>,
    work_dir: &Path,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<EncodeResult, String>
where
    F: FnMut(u8, String),
{
    if !Path::new(&task.input_path).exists() {
        return Err("源文件不存在".to_string());
    }
    fs::create_dir_all(work_dir).map_err(|e| format!("创建临时目录失败: {e}"))?;

    let frame = Size {
        width: task.info.width,
        height: task.info.height,
    };
    let crop_rect = task.crop.and_then(|c| even_aligned_crop(c, frame));
    let source = crop_rect
        .map(|c| Size {
            width: c.width,
            height: c.height,
        })
        .unwrap_or(frame);

    let is_animated = task.info.is_animated;
    let start = if is_animated {
        task.start_time.max(0.0)
    } else {
        0.0
    };
    let raw_end = if is_animated {
        match task.end_time {
            Some(e) if e > start => e,
            _ => {
                if task.info.duration > 0.0 {
                    task.info.duration
                } else {
                    3.0
                }
            }
        }
    } else {
        0.0
    };
    let raw_duration = if is_animated {
        (raw_end - start).max(0.1)
    } else {
        0.0
    };

    let white_outline = task.white_outline.unwrap_or(settings.white_outline);
    let outline_px = if white_outline {
        task.outline_width.unwrap_or(settings.outline_width).clamp(1, 4)
    } else {
        0
    };
    let crop_radius = task.crop_radius.clamp(0.0, 0.5);
    let speed = task.speed.clamp(0.25, 4.0);

    let mode = resolve_mode_spec(&settings.mode, &settings.custom_mode, settings.export_thumb);
    let preset = resolve_preset(&settings.preset);
    let needs_alpha = task.info.has_alpha
        || crop_radius > 0.0
        || mode.square_canvas
        || (white_outline && (task.info.has_alpha || crop_radius > 0.0));

    let mut motion = None;
    if is_animated && raw_duration / speed > 2.5 {
        on_progress(6, "分析运动量...".to_string());
        motion = measure_motion(ffmpeg_bin, task, start, raw_duration).await;
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("已取消".to_string());
        }
    }

    let plan = create_plan(
        source,
        task.info.fps,
        raw_duration,
        speed,
        is_animated,
        needs_alpha,
        outline_px,
        motion,
        mode,
        preset,
    );
    let mut state = plan.initial_state();
    on_progress(12, format!("编码 {}", plan.describe(&state)));

    let mut best_file: Option<PathBuf> = None;
    let mut best_size: u64 = 0;
    let mut best_dims = Size { width: 0, height: 0 };
    let mut best_summary = String::new();

    for attempt in 0..=8usize {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("已取消".to_string());
        }
        let scale = SCALE_FACTORS.get(state.scale_index).copied().unwrap_or(1.0);
        let (content, canvas) = compute_sizes(plan.source, &plan.mode, scale, plan.outline_px);

        let mask_path = if crop_radius > 0.0 {
            let mp = work_dir.join(format!("mask_{}x{}.png", content.width, content.height));
            if !mp.exists() {
                write_round_mask(content.width, content.height, crop_radius, &mp)?;
            }
            Some(mp)
        } else {
            None
        };

        let attempt_file = work_dir.join(format!("attempt_{attempt}.gif"));
        let out_seek = if is_animated {
            if start > FAST_SEEK_THRESHOLD {
                FAST_SEEK_LEAD
            } else {
                start
            }
        } else {
            0.0
        };
        let fg = build_filter_graph(&FilterSpec {
            trim_start: if is_animated { Some(out_seek) } else { None },
            trim_duration: if is_animated { Some(raw_duration) } else { None },
            mirror: task.mirror,
            crop: crop_rect,
            content_size: content,
            canvas_size: canvas,
            fps: state.fps,
            speed: plan.speed,
            denoise: state.denoise,
            is_animated,
            round_mask: mask_path.is_some(),
            source_alpha: task.info.has_alpha,
            outline_px: plan.outline_px,
            caption: &task.caption,
            is_png: false,
            needs_alpha,
            colors: state.colors,
            stats_mode: &state.stats_mode,
            dither: &state.dither,
        });

        let mut args: Vec<String> = vec!["-y".to_string()];
        if is_animated && start > FAST_SEEK_THRESHOLD {
            args.extend(["-ss".to_string(), format!("{:.3}", start - FAST_SEEK_LEAD)]);
        }
        if task.info.has_alpha && task.info.video_codec == "vp9" {
            args.extend(["-c:v".to_string(), "libvpx-vp9".to_string()]);
        } else if task.info.has_alpha && task.info.video_codec == "vp8" {
            args.extend(["-c:v".to_string(), "libvpx".to_string()]);
        }
        args.extend(["-i".to_string(), task.input_path.clone()]);
        if let Some(ref mp) = mask_path {
            args.extend(["-i".to_string(), mp.to_string_lossy().to_string()]);
        }
        args.extend(["-filter_complex".to_string(), fg, "-map".to_string(), "[out]".to_string()]);
        if !is_animated {
            args.extend(["-frames:v".to_string(), "1".to_string()]);
        }
        args.extend([
            "-an".to_string(),
            "-sn".to_string(),
            "-dn".to_string(),
            "-map_metadata".to_string(),
            "-1".to_string(),
            "-loop".to_string(),
            "0".to_string(),
            "-f".to_string(),
            "gif".to_string(),
            attempt_file.to_string_lossy().to_string(),
        ]);

        let pct = (20 + attempt * 12).min(88) as u8;
        on_progress(pct, format!("生成中 ({})", plan.describe(&state)));

        let (ok, _, stderr) = run_ffmpeg_raw(ffmpeg_bin, &args).await?;
        if cancel_flag.load(Ordering::Relaxed) {
            return Err("已取消".to_string());
        }
        if !ok || !attempt_file.exists() {
            let tail = stderr
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("编码失败");
            return Err(format!("FFmpeg 错误: {tail}"));
        }

        let sz = fs::metadata(&attempt_file).map(|m| m.len()).unwrap_or(0);
        if sz == 0 {
            return Err("输出 GIF 为空".to_string());
        }

        if sz <= plan.mode.limit_bytes {
            best_file = Some(attempt_file.clone());
            best_size = sz;
            best_dims = canvas;
            best_summary = plan.describe(&state);
        } else if state.raised && best_file.is_some() {
            break;
        }

        match plan.evaluate(&mut state, sz) {
            Verdict::Accept => break,
            Verdict::Retry(note) => on_progress((pct + 6).min(90), note),
            Verdict::Fail(reason) => {
                if best_file.is_some() {
                    break;
                }
                return Err(reason);
            }
        }
    }

    let winner = best_file.ok_or_else(|| {
        format!(
            "无法压缩至 {} 以内",
            format_bytes(plan.mode.limit_bytes)
        )
    })?;

    if let Some(parent) = output_file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
    }
    fs::copy(&winner, output_file).map_err(|e| format!("保存 GIF 失败: {e}"))?;

    let mut exported_thumb = String::new();
    if let Some(tf) = thumb_file {
        if plan.mode.export_thumb {
            on_progress(95, "生成 240×240 PNG 缩略图...".to_string());
            let (content, canvas) = compute_sizes(plan.source, &plan.mode, 1.0, plan.outline_px);
            let mask_path = if crop_radius > 0.0 {
                let mp = work_dir.join(format!("mask_{}x{}.png", content.width, content.height));
                if !mp.exists() {
                    let _ = write_round_mask(content.width, content.height, crop_radius, &mp);
                }
                Some(mp)
            } else {
                None
            };
            let mid = if is_animated {
                start + raw_duration * 0.35
            } else {
                0.0
            };
            let out_s = if is_animated {
                if mid > FAST_SEEK_THRESHOLD {
                    FAST_SEEK_LEAD
                } else {
                    mid
                }
            } else {
                0.0
            };
            let fg = build_filter_graph(&FilterSpec {
                trim_start: if is_animated { Some(out_s) } else { None },
                trim_duration: None,
                mirror: task.mirror,
                crop: crop_rect,
                content_size: content,
                canvas_size: canvas,
                fps: 0.0,
                speed: 1.0,
                denoise: false,
                is_animated: false,
                round_mask: mask_path.is_some(),
                source_alpha: task.info.has_alpha,
                outline_px: plan.outline_px,
                caption: &task.caption,
                is_png: true,
                needs_alpha: true,
                colors: 256,
                stats_mode: "single",
                dither: "none",
            });
            let mut t_args: Vec<String> = vec!["-y".to_string()];
            if is_animated && mid > FAST_SEEK_THRESHOLD {
                t_args.extend(["-ss".to_string(), format!("{:.3}", mid - FAST_SEEK_LEAD)]);
            }
            t_args.extend(["-i".to_string(), task.input_path.clone()]);
            if let Some(ref mp) = mask_path {
                t_args.extend(["-i".to_string(), mp.to_string_lossy().to_string()]);
            }
            t_args.extend(["-filter_complex".to_string(), fg, "-map".to_string(), "[out]".to_string()]);
            t_args.extend([
                "-frames:v".to_string(),
                "1".to_string(),
                "-map_metadata".to_string(),
                "-1".to_string(),
                "-compression_level".to_string(),
                "9".to_string(),
                "-c:v".to_string(),
                "png".to_string(),
                tf.to_string_lossy().to_string(),
            ]);
            if let Ok((true, _, _)) = run_ffmpeg_raw(ffmpeg_bin, &t_args).await {
                if tf.exists() {
                    exported_thumb = tf.to_string_lossy().to_string();
                }
            }
        }
    }

    on_progress(100, format!("{} · {}", format_bytes(best_size), best_summary));
    Ok(EncodeResult {
        output_path: output_file.to_string_lossy().to_string(),
        output_size: best_size,
        width: best_dims.width,
        height: best_dims.height,
        summary: best_summary,
        exported_thumb_path: exported_thumb,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_filter_graph_trim_crop_mirror_order() {
        let fg = build_filter_graph(&FilterSpec {
            trim_start: Some(5.0),
            trim_duration: Some(6.0),
            mirror: true,
            crop: Some(CropRect {
                x: 10,
                y: 20,
                width: 200,
                height: 200,
            }),
            content_size: Size {
                width: 240,
                height: 240,
            },
            canvas_size: Size {
                width: 240,
                height: 240,
            },
            fps: 12.0,
            speed: 2.0,
            denoise: false,
            is_animated: true,
            round_mask: false,
            source_alpha: false,
            outline_px: 0,
            caption: "",
            is_png: false,
            needs_alpha: false,
            colors: 128,
            stats_mode: "diff",
            dither: "bayer:bayer_scale=3",
        });

        let trim_pos = fg.find("trim=start=5.000:duration=6.000").expect("missing trim");
        let crop_pos = fg.find("crop=200:200:10:20").expect("missing crop");
        let hflip_pos = fg.find("hflip").expect("missing hflip");
        let speed_pos = fg.find("setpts=(PTS-STARTPTS)/2.000").expect("missing speed");

        assert!(trim_pos < crop_pos, "trim must precede crop: {fg}");
        assert!(crop_pos < hflip_pos, "crop must precede hflip: {fg}");
        assert!(trim_pos < speed_pos, "trim must precede speed setpts: {fg}");
    }
}
