use crate::models::{AppSettings, CustomMode, SettingsPatch, StickerTask};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoreFile {
    settings: AppSettings,
    #[serde(default)]
    tasks: Vec<StickerTask>,
}

pub struct AppStore {
    file_path: PathBuf,
    default_output_dir: PathBuf,
    pub settings: AppSettings,
    pub tasks: Vec<StickerTask>,
}

impl AppStore {
    pub fn load(data_root: PathBuf, default_output_dir: PathBuf) -> Self {
        let file_path = data_root.join("store.json");
        let default_settings = AppSettings {
            output_dir: default_output_dir.to_string_lossy().to_string(),
            mode: "wechat_chat".to_string(),
            preset: "quality".to_string(),
            white_outline: false,
            outline_width: 2,
            export_thumb: true,
            theme: "light".to_string(),
            custom_mode: CustomMode::default(),
        };

        let mut store = Self {
            file_path,
            default_output_dir,
            settings: default_settings,
            tasks: Vec::new(),
        };

        if let Ok(raw) = fs::read_to_string(&store.file_path) {
            if let Ok(parsed) = serde_json::from_str::<StoreFile>(&raw) {
                store.settings = parsed.settings;
                store.tasks = parsed.tasks;
            }
        }

        if store.settings.output_dir.trim().is_empty() {
            store.settings.output_dir = store.default_output_dir.to_string_lossy().to_string();
        }
        if !matches!(
            store.settings.mode.as_str(),
            "wechat_chat" | "wechat_open" | "wechat_hd" | "wechat_safe" | "custom"
        ) {
            store.settings.mode = "wechat_chat".to_string();
        }
        if !matches!(store.settings.preset.as_str(), "quality" | "anime" | "fast") {
            store.settings.preset = "quality".to_string();
        }
        if !matches!(store.settings.theme.as_str(), "light" | "dark") {
            store.settings.theme = "light".to_string();
        }
        store.settings.outline_width = store.settings.outline_width.clamp(1, 4);

        for t in &mut store.tasks {
            if t.status == "running" {
                t.status = "pending".to_string();
                t.progress = 0;
                t.status_text.clear();
            }
        }

        let _ = store.save();
        store
    }

    pub fn save(&self) -> Result<(), String> {
        if let Some(parent) = self.file_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
        }
        let payload = StoreFile {
            settings: self.settings.clone(),
            tasks: self.tasks.clone(),
        };
        let text = serde_json::to_string_pretty(&payload)
            .map_err(|e| format!("序列化配置失败: {e}"))?;
        fs::write(&self.file_path, text).map_err(|e| format!("保存配置失败: {e}"))?;
        Ok(())
    }

    pub fn update_settings(&mut self, patch: SettingsPatch) -> Result<AppSettings, String> {
        if let Some(dir) = patch.output_dir {
            let trimmed = dir.trim();
            self.settings.output_dir = if trimmed.is_empty() {
                self.default_output_dir.to_string_lossy().to_string()
            } else {
                trimmed.to_string()
            };
        }
        if let Some(m) = patch.mode {
            if matches!(
                m.as_str(),
                "wechat_chat" | "wechat_open" | "wechat_hd" | "wechat_safe" | "custom"
            ) {
                self.settings.mode = m;
            }
        }
        if let Some(p) = patch.preset {
            if matches!(p.as_str(), "quality" | "anime" | "fast") {
                self.settings.preset = p;
            }
        }
        if let Some(wo) = patch.white_outline {
            self.settings.white_outline = wo;
        }
        if let Some(ow) = patch.outline_width {
            self.settings.outline_width = ow.clamp(1, 4);
        }
        if let Some(et) = patch.export_thumb {
            self.settings.export_thumb = et;
        }
        if let Some(th) = patch.theme {
            if matches!(th.as_str(), "light" | "dark") {
                self.settings.theme = th;
            }
        }
        if let Some(cm) = patch.custom_mode {
            self.settings.custom_mode = cm;
        }
        self.save()?;
        Ok(self.settings.clone())
    }
}
