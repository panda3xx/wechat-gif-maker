use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub file_name: String,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    pub fps: f64,
    pub is_animated: bool,
    pub has_alpha: bool,
    #[serde(default)]
    pub video_codec: String,
    pub file_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StickerTask {
    pub id: String,
    pub input_path: String,
    pub output_name: String,
    pub thumb_path: String,
    pub info: MediaInfo,
    #[serde(default)]
    pub start_time: f64,
    #[serde(default)]
    pub end_time: Option<f64>,
    #[serde(default)]
    pub crop: Option<CropRect>,
    #[serde(default)]
    pub crop_radius: f64, // 0.0 .. 0.5
    #[serde(default)]
    pub mirror: bool,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default)]
    pub white_outline: Option<bool>,
    #[serde(default)]
    pub outline_width: Option<u32>,
    #[serde(default)]
    pub caption: String,
    #[serde(default = "default_status")]
    pub status: String, // "pending" | "running" | "done" | "error" | "cancelled"
    #[serde(default)]
    pub progress: u8,
    #[serde(default)]
    pub status_text: String,
    #[serde(default)]
    pub output_path: String,
    #[serde(default)]
    pub output_size: u64,
    #[serde(default)]
    pub output_width: u32,
    #[serde(default)]
    pub output_height: u32,
    #[serde(default)]
    pub output_summary: String,
    #[serde(default)]
    pub exported_thumb_path: String,
}

fn default_speed() -> f64 {
    1.0
}

fn default_status() -> String {
    "pending".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskPatch {
    pub output_name: String,
    pub start_time: f64,
    pub end_time: Option<f64>,
    pub crop: Option<CropRect>,
    pub crop_radius: f64,
    pub mirror: bool,
    pub speed: f64,
    pub white_outline: Option<bool>,
    #[serde(default)]
    pub outline_width: Option<u32>,
    #[serde(default)]
    pub caption: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomMode {
    pub max_side: u32,
    pub limit_kb: u32,
    pub max_fps: u32,
    pub square_canvas: bool,
    pub export_thumb: bool,
}

impl Default for CustomMode {
    fn default() -> Self {
        Self {
            max_side: 300,
            limit_kb: 980,
            max_fps: 20,
            square_canvas: false,
            export_thumb: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub output_dir: String,
    pub mode: String,   // "wechat_chat" | "wechat_open" | "wechat_hd" | "wechat_safe" | "custom"
    pub preset: String, // "quality" | "anime" | "fast"
    pub white_outline: bool,
    pub outline_width: u32,
    pub export_thumb: bool,
    pub theme: String, // "light" | "dark"
    #[serde(default)]
    pub custom_mode: CustomMode,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub output_dir: Option<String>,
    pub mode: Option<String>,
    pub preset: Option<String>,
    pub white_outline: Option<bool>,
    pub outline_width: Option<u32>,
    pub export_thumb: Option<bool>,
    pub theme: Option<String>,
    pub custom_mode: Option<CustomMode>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStateView {
    pub settings: AppSettings,
    pub tasks: Vec<StickerTask>,
    pub media_port: u16,
    pub is_running: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub added: usize,
    pub skipped: usize,
    pub tasks: Vec<StickerTask>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgressEvent {
    pub task_id: String,
    pub status: String,
    pub progress: u8,
    pub status_text: String,
    pub output_path: String,
    pub output_size: u64,
    pub output_width: u32,
    pub output_height: u32,
    pub output_summary: String,
    pub exported_thumb_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipExportResult {
    pub path: String,
    pub dir: String,
    pub count: usize,
    pub size: u64,
}
