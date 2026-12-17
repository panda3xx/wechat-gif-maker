use std::fs::File;
use std::io::BufWriter;
use std::path::Path;

/// 生成抗锯齿圆角/圆形灰度 PNG 遮罩（4×4 超采样，纯 Rust，无外部依赖）
pub fn write_round_mask(width: u32, height: u32, radius_ratio: f64, out_path: &Path) -> Result<(), String> {
    let w = width.max(2);
    let h = height.max(2);
    let r = (w.min(h) as f64) * radius_ratio.clamp(0.0, 0.5);

    let mut pixels = vec![255u8; (w * h) as usize];
    if r > 0.25 {
        let wf = w as f64;
        let hf = h as f64;
        let r2 = r * r;
        const SAMPLES: usize = 4;
        let step = 1.0 / SAMPLES as f64;
        let half = step * 0.5;

        for y in 0..h {
            let yf = y as f64;
            let in_y_corner = yf < r || yf + 1.0 > hf - r;
            if !in_y_corner {
                continue;
            }
            for x in 0..w {
                let xf = x as f64;
                let in_x_corner = xf < r || xf + 1.0 > wf - r;
                if !in_x_corner {
                    continue;
                }
                let mut inside = 0usize;
                for sy in 0..SAMPLES {
                    let py = yf + sy as f64 * step + half;
                    let dy = if py < r {
                        r - py
                    } else if py > hf - r {
                        py - (hf - r)
                    } else {
                        0.0
                    };
                    for sx in 0..SAMPLES {
                        let px = xf + sx as f64 * step + half;
                        let dx = if px < r {
                            r - px
                        } else if px > wf - r {
                            px - (wf - r)
                        } else {
                            0.0
                        };
                        if dx * dx + dy * dy <= r2 {
                            inside += 1;
                        }
                    }
                }
                let alpha = ((inside as f64 / (SAMPLES * SAMPLES) as f64) * 255.0).round() as u8;
                pixels[(y * w + x) as usize] = alpha;
            }
        }
    }

    let file = File::create(out_path).map_err(|e| format!("创建遮罩文件失败: {e}"))?;
    let writer = BufWriter::new(file);
    let mut encoder = png::Encoder::new(writer, w, h);
    encoder.set_color(png::ColorType::Grayscale);
    encoder.set_depth(png::BitDepth::Eight);
    let mut png_writer = encoder
        .write_header()
        .map_err(|e| format!("写入 PNG 遮罩头失败: {e}"))?;
    png_writer
        .write_image_data(&pixels)
        .map_err(|e| format!("写入 PNG 遮罩像素失败: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_write_round_mask_png() {
        let p = std::env::temp_dir().join("wechat_gif_maker_test_mask.png");
        write_round_mask(64, 64, 0.5, &p).unwrap();
        let bytes = std::fs::read(&p).unwrap();
        assert_eq!(&bytes[0..4], &[0x89, 0x50, 0x4E, 0x47]);
        let _ = std::fs::remove_file(&p);
    }
}
