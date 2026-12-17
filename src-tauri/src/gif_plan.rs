use crate::models::{CropRect, CustomMode, Size};

pub const FPS_TIERS: &[f64] = &[24.0, 20.0, 18.0, 16.0, 15.0, 12.0, 10.0, 8.0, 6.0];
pub const COLOR_TIERS: &[u32] = &[256, 224, 192, 160, 128, 96, 64, 48, 32];
pub const SCALE_FACTORS: &[f64] = &[1.0, 0.9, 0.8, 0.72, 0.62, 0.52];
pub const MAX_RETRIES: usize = 6;

const STILL_MOTION: f64 = 0.008;
const MEDIUM_MOTION: f64 = 0.018;

#[derive(Debug, Clone)]
pub struct ModeSpec {
    pub max_side: u32,
    pub square_canvas: bool,
    pub limit_bytes: u64,
    pub target_bytes: u64,
    pub max_fps: f64,
    pub export_thumb: bool,
}

#[derive(Debug, Clone)]
pub struct EncodePreset {
    pub id: &'static str,
    pub denoise: bool,
    pub initial_dither: &'static str,
    pub stats_mode: &'static str,
}

pub fn resolve_mode_spec(mode: &str, custom: &CustomMode, export_thumb_override: bool) -> ModeSpec {
    match mode {
        "wechat_open" => ModeSpec {
            max_side: 240,
            square_canvas: true,
            limit_bytes: 500 * 1024,
            target_bytes: 470 * 1024,
            max_fps: 18.0,
            export_thumb: export_thumb_override,
        },
        "wechat_hd" => ModeSpec {
            max_side: 400,
            square_canvas: false,
            limit_bytes: 980 * 1024,
            target_bytes: 920 * 1024,
            max_fps: 20.0,
            export_thumb: false,
        },
        "wechat_safe" => ModeSpec {
            max_side: 240,
            square_canvas: false,
            limit_bytes: 480 * 1024,
            target_bytes: 450 * 1024,
            max_fps: 18.0,
            export_thumb: false,
        },
        "custom" => {
            let max_side = custom.max_side.clamp(80, 512);
            let limit_kb = custom.limit_kb.clamp(50, 5120) as u64;
            let limit_bytes = limit_kb * 1024;
            ModeSpec {
                max_side,
                square_canvas: custom.square_canvas,
                limit_bytes,
                target_bytes: (limit_bytes as f64 * 0.94) as u64,
                max_fps: custom.max_fps.clamp(5, 30) as f64,
                export_thumb: custom.export_thumb,
            }
        }
        _ => ModeSpec {
            // wechat_chat (default)
            max_side: 300,
            square_canvas: false,
            limit_bytes: 980 * 1024,
            target_bytes: 920 * 1024,
            max_fps: 20.0,
            export_thumb: false,
        },
    }
}

pub fn resolve_preset(preset: &str) -> EncodePreset {
    match preset {
        "anime" => EncodePreset {
            id: "anime",
            denoise: true,
            initial_dither: "bayer:bayer_scale=3",
            stats_mode: "diff",
        },
        "fast" => EncodePreset {
            id: "fast",
            denoise: false,
            initial_dither: "bayer:bayer_scale=4",
            stats_mode: "diff",
        },
        _ => EncodePreset {
            id: "quality",
            denoise: true,
            initial_dither: "sierra2_4a",
            stats_mode: "diff",
        },
    }
}

pub fn fit_long_side(source: Size, max_side: u32) -> Size {
    let sw = source.width.max(2) as f64;
    let sh = source.height.max(2) as f64;
    let scale = (max_side as f64 / sw.max(sh)).min(1.0);
    let mut w = ((sw * scale).round() as u32).max(16);
    let mut h = ((sh * scale).round() as u32).max(16);
    if w % 2 == 1 {
        w = (w + 1).min(max_side.max(16));
    }
    if h % 2 == 1 {
        h = (h + 1).min(max_side.max(16));
    }
    Size {
        width: w.max(16),
        height: h.max(16),
    }
}

pub fn even_aligned_crop(crop: CropRect, frame: Size) -> Option<CropRect> {
    if frame.width < 16 || frame.height < 16 {
        return None;
    }
    let x = (crop.x.min(frame.width.saturating_sub(16))) & !1;
    let y = (crop.y.min(frame.height.saturating_sub(16))) & !1;
    let max_w = frame.width.saturating_sub(x);
    let max_h = frame.height.saturating_sub(y);
    let mut w = crop.width.min(max_w) & !1;
    let mut h = crop.height.min(max_h) & !1;
    if w < 16 {
        w = max_w.min(16);
    }
    if h < 16 {
        h = max_h.min(16);
    }
    if x == 0 && y == 0 && w >= frame.width.saturating_sub(1) && h >= frame.height.saturating_sub(1) {
        return None;
    }
    Some(CropRect {
        x,
        y,
        width: w.max(16),
        height: h.max(16),
    })
}

pub fn compute_sizes(source: Size, mode: &ModeSpec, scale_factor: f64, outline_px: u32) -> (Size, Size) {
    let eff_long = ((mode.max_side as f64 * scale_factor).round() as u32).max(80);
    let pad = outline_px * 2;
    let inner_max = eff_long.saturating_sub(pad).max(64);
    let content = fit_long_side(source, inner_max);
    let with_outline = Size {
        width: content.width + pad,
        height: content.height + pad,
    };
    let canvas = if mode.square_canvas {
        Size {
            width: mode.max_side,
            height: mode.max_side,
        }
    } else {
        with_outline
    };
    (content, canvas)
}

fn bppf(target_bytes: u64, duration: f64, content: Size, fps: f64) -> f64 {
    let frames = (duration * fps).max(1.0);
    let pixels = (content.width as f64) * (content.height as f64) * frames;
    if pixels > 0.0 {
        target_bytes as f64 / pixels
    } else {
        0.0
    }
}

fn next_lower_f64(tiers: &[f64], cur: f64) -> f64 {
    for &t in tiers {
        if t < cur - 0.01 {
            return t;
        }
    }
    cur
}

fn next_higher_f64(tiers: &[f64], cur: f64, cap: f64) -> f64 {
    for &t in tiers.iter().rev() {
        if t > cur + 0.01 {
            return t.min(cap);
        }
    }
    cur.min(cap)
}

fn next_lower_u32(tiers: &[u32], cur: u32) -> u32 {
    for &t in tiers {
        if t < cur {
            return t;
        }
    }
    cur
}

pub fn format_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else {
        format!("{:.2} MB", bytes as f64 / (1024.0 * 1024.0))
    }
}

#[derive(Debug, Clone)]
pub struct GifPlan {
    pub mode: ModeSpec,
    pub preset: EncodePreset,
    pub source: Size,
    pub is_animated: bool,
    pub needs_alpha: bool,
    pub outline_px: u32,
    pub speed: f64,
    pub effective_duration: f64,
    pub fps_cap: f64,
    pub initial_fps: f64,
    pub initial_colors: u32,
}

#[derive(Debug, Clone)]
pub struct EncodeState {
    pub fps: f64,
    pub colors: u32,
    pub dither: String,
    pub stats_mode: String,
    pub scale_index: usize,
    pub denoise: bool,
    pub retries: usize,
    pub overshoots: usize,
    pub raised: bool,
}

pub enum Verdict {
    Accept,
    Retry(String),
    Fail(String),
}

pub fn create_plan(
    source: Size,
    source_fps: f64,
    raw_duration: f64,
    speed: f64,
    is_animated: bool,
    needs_alpha: bool,
    outline_px: u32,
    motion: Option<f64>,
    mode: ModeSpec,
    preset: EncodePreset,
) -> GifPlan {
    let speed = speed.clamp(0.25, 4.0);
    let eff_dur = if is_animated {
        (raw_duration / speed).max(0.1)
    } else {
        0.0
    };
    let (content, _) = compute_sizes(source, &mode, 1.0, outline_px);
    let src_fps = if source_fps > 0.0 {
        source_fps * speed
    } else {
        mode.max_fps
    };
    let fps_cap = mode.max_fps.min(src_fps.max(1.0));

    let initial_fps = if !is_animated {
        1.0
    } else if fps_cap <= 10.0 {
        fps_cap
    } else {
        let mut chosen = 0.0;
        for &tier in FPS_TIERS {
            if tier > fps_cap + 0.01 {
                continue;
            }
            if bppf(mode.target_bytes, eff_dur, content, tier) >= 0.16 {
                chosen = tier;
                break;
            }
        }
        if chosen == 0.0 {
            let b12 = bppf(mode.target_bytes, eff_dur, content, 12.0);
            chosen = (if b12 >= 0.09 { 12.0_f64 } else { 10.0_f64 }).min(fps_cap);
        }
        if let Some(m) = motion {
            if eff_dur > 2.5 {
                if m < STILL_MOTION {
                    chosen = chosen.max(18.0_f64.min(fps_cap)).min(fps_cap);
                } else if m < MEDIUM_MOTION {
                    chosen = next_higher_f64(FPS_TIERS, chosen, fps_cap);
                }
            }
        }
        chosen
    };

    let max_colors = if needs_alpha { 255 } else { 256 };
    let initial_colors = if !is_animated {
        max_colors
    } else {
        let b = bppf(mode.target_bytes, eff_dur, content, initial_fps);
        if b >= 0.18 {
            max_colors
        } else if b >= 0.12 {
            192.min(max_colors)
        } else if b >= 0.08 {
            128.min(max_colors)
        } else {
            96.min(max_colors)
        }
    };

    GifPlan {
        mode,
        preset,
        source,
        is_animated,
        needs_alpha,
        outline_px,
        speed,
        effective_duration: eff_dur,
        fps_cap,
        initial_fps,
        initial_colors,
    }
}

impl GifPlan {
    pub fn initial_state(&self) -> EncodeState {
        EncodeState {
            fps: self.initial_fps,
            colors: self.initial_colors,
            dither: self.preset.initial_dither.to_string(),
            stats_mode: self.preset.stats_mode.to_string(),
            scale_index: 0,
            denoise: self.preset.denoise,
            retries: 0,
            overshoots: 0,
            raised: false,
        }
    }

    pub fn describe(&self, state: &EncodeState) -> String {
        let scale = SCALE_FACTORS.get(state.scale_index).copied().unwrap_or(1.0);
        let (_, canvas) = compute_sizes(self.source, &self.mode, scale, self.outline_px);
        if self.is_animated {
            format!(
                "{:.1}s · {}×{} · {:.0}fps · {}色",
                self.effective_duration, canvas.width, canvas.height, state.fps, state.colors
            )
        } else {
            format!("静图 · {}×{} · {}色", canvas.width, canvas.height, state.colors)
        }
    }

    pub fn evaluate(&self, state: &mut EncodeState, actual_bytes: u64) -> Verdict {
        if actual_bytes <= self.mode.limit_bytes {
            let underfilled = (actual_bytes as f64) < (self.mode.target_bytes as f64) * 0.55;
            if underfilled
                && self.is_animated
                && self.preset.id != "fast"
                && !state.raised
                && state.overshoots == 0
                && state.retries < MAX_RETRIES
                && actual_bytes > 0
            {
                let max_colors = if self.needs_alpha { 255 } else { 256 };
                let can_fps = state.fps < self.fps_cap - 0.5;
                let can_colors = state.colors < max_colors;
                if can_fps || can_colors {
                    if can_fps {
                        state.fps = next_higher_f64(FPS_TIERS, state.fps, self.fps_cap);
                    }
                    if can_colors {
                        state.colors = max_colors;
                    }
                    state.raised = true;
                    state.retries += 1;
                    return Verdict::Retry(format!(
                        "预算充裕，提升至 {:.0}fps / {}色",
                        state.fps, state.colors
                    ));
                }
            }
            return Verdict::Accept;
        }

        if state.retries >= MAX_RETRIES {
            return Verdict::Fail(format!(
                "无法压缩至 {} 以内（当前 {}）",
                format_bytes(self.mode.limit_bytes),
                format_bytes(actual_bytes)
            ));
        }

        let ratio = actual_bytes as f64 / self.mode.limit_bytes.max(1) as f64;
        let mut changes: Vec<String> = Vec::new();

        if !self.is_animated {
            if state.dither == "sierra2_4a" {
                state.dither = "bayer:bayer_scale=3".to_string();
                changes.push("Bayer抖动".to_string());
            }
            let next_c = next_lower_u32(COLOR_TIERS, state.colors);
            if next_c < state.colors {
                changes.push(format!("{}色", next_c));
                state.colors = next_c;
            } else if state.scale_index + 1 < SCALE_FACTORS.len() {
                state.scale_index += 1;
                changes.push(format!("缩放{}%", (SCALE_FACTORS[state.scale_index] * 100.0) as u32));
            }
            state.overshoots += 1;
            state.retries += 1;
            return Verdict::Retry(format!("超限重压：{}", changes.join(" / ")));
        }

        if !state.denoise {
            state.denoise = true;
            changes.push("降噪".to_string());
        }
        if state.dither == "sierra2_4a" {
            state.dither = if ratio > 1.5 {
                "bayer:bayer_scale=5"
            } else {
                "bayer:bayer_scale=3"
            }
            .to_string();
            changes.push("Bayer".to_string());
        } else if state.dither == "bayer:bayer_scale=3" && (ratio > 1.35 || state.overshoots >= 2) {
            state.dither = "bayer:bayer_scale=5".to_string();
            changes.push("强Bayer".to_string());
        } else if state.dither == "bayer:bayer_scale=5" && state.overshoots >= 3 {
            state.dither = "none".to_string();
            changes.push("无抖动".to_string());
        }

        let color_steps = if ratio > 2.0 { 2 } else { 1 };
        let mut new_c = state.colors;
        for _ in 0..color_steps {
            new_c = next_lower_u32(COLOR_TIERS, new_c);
        }
        if new_c < state.colors {
            changes.push(format!("{}色", new_c));
            state.colors = new_c;
        }

        if ratio > 1.2 || state.overshoots >= 1 {
            let fps_steps = if ratio > 2.2 { 2 } else { 1 };
            let mut new_f = state.fps;
            for _ in 0..fps_steps {
                new_f = next_lower_f64(FPS_TIERS, new_f);
            }
            if new_f < state.fps {
                changes.push(format!("{:.0}fps", new_f));
                state.fps = new_f;
            }
        }

        if (ratio > 1.65 || state.overshoots >= 2 || (state.fps <= 10.0 && state.colors <= 96))
            && state.scale_index + 1 < SCALE_FACTORS.len()
        {
            let step = if ratio > 2.8 && state.scale_index + 2 < SCALE_FACTORS.len() {
                2
            } else {
                1
            };
            state.scale_index += step;
            changes.push(format!("{}%", (SCALE_FACTORS[state.scale_index] * 100.0) as u32));
        }

        if changes.is_empty() {
            return Verdict::Fail(format!(
                "已达最低参数仍超限（{} > {}），建议截短或提速",
                format_bytes(actual_bytes),
                format_bytes(self.mode.limit_bytes)
            ));
        }

        state.overshoots += 1;
        state.retries += 1;
        Verdict::Retry(format!("超限重压：{}", changes.join(" / ")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_plan_and_overshoot_ladder() {
        let mode = resolve_mode_spec("wechat_chat", &CustomMode::default(), false);
        let preset = resolve_preset("quality");
        let plan = create_plan(
            Size { width: 1080, height: 1080 },
            30.0,
            2.5,
            1.0,
            true,
            false,
            0,
            None,
            mode,
            preset,
        );
        let mut st = plan.initial_state();
        assert!(st.fps <= 20.0);
        // Overshoot 1.8x -> should drop colors, fps, dither, scale
        let v = plan.evaluate(&mut st, 1800 * 1024);
        assert!(matches!(v, Verdict::Retry(_)));
        assert!(st.colors < 256);
        // Under limit -> accept
        let v2 = plan.evaluate(&mut st, 720 * 1024);
        assert!(matches!(v2, Verdict::Accept));
    }

    #[test]
    fn test_open_platform_square_canvas() {
        let mode = resolve_mode_spec("wechat_open", &CustomMode::default(), true);
        let (content, canvas) = compute_sizes(Size { width: 640, height: 360 }, &mode, 1.0, 2);
        assert_eq!(canvas, Size { width: 240, height: 240 });
        assert!(content.width <= 236);
    }
}
