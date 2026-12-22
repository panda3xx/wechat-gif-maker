mod ffmpeg;
mod gif_plan;
mod media_server;
mod models;
mod png_mask;
mod store;

use media_server::MediaServerState;
use models::{
    AppSettings, AppStateView, ImportResult, SettingsPatch, StickerTask, TaskPatch,
    TaskProgressEvent, ZipExportResult,
};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use store::AppStore;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{Mutex, RwLock, Semaphore};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

static ID_SEQ: AtomicU64 = AtomicU64::new(1);

pub struct AppState {
    pub store: Arc<Mutex<AppStore>>,
    pub ffmpeg_bin: PathBuf,
    pub cache_dir: PathBuf,
    pub work_root: PathBuf,
    pub media_port: u16,
    pub allowed_files: Arc<RwLock<HashSet<PathBuf>>>,
    pub is_running: Arc<AtomicBool>,
    pub cancel_flag: Arc<AtomicBool>,
}

fn next_id() -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("t_{ts}_{seq}")
}

fn sanitize_stem(name: &str, max_chars: usize) -> String {
    let mut s = String::with_capacity(name.len());
    for ch in name.chars() {
        if ch.is_control() || matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            s.push('_');
        } else {
            s.push(ch);
        }
    }
    let trimmed: String = s.trim().trim_matches('.').chars().take(max_chars).collect();
    if trimmed.trim().is_empty() {
        "sticker".to_string()
    } else {
        trimmed.trim().to_string()
    }
}

fn collect_media_files(paths: &[String], out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 5 {
        return;
    }
    for raw in paths {
        let p = PathBuf::from(raw);
        if p.is_file() {
            if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                if ffmpeg::is_supported_extension(ext) {
                    out.push(p);
                }
            }
        } else if p.is_dir() {
            if let Ok(entries) = fs::read_dir(&p) {
                let mut children: Vec<String> = entries
                    .flatten()
                    .map(|e| e.path().to_string_lossy().to_string())
                    .collect();
                children.sort();
                collect_media_files(&children, out, depth + 1);
            }
        }
    }
}

async fn register_allowed(allowed: &Arc<RwLock<HashSet<PathBuf>>>, p: &Path) {
    if let Ok(c) = fs::canonicalize(p) {
        let mut g = allowed.write().await;
        g.insert(c);
    }
}

async fn import_paths_inner(state: &AppState, paths: Vec<String>) -> Result<ImportResult, String> {
    let mut files = Vec::new();
    collect_media_files(&paths, &mut files, 0);

    let mut added = 0usize;
    let mut skipped = 0usize;
    let mut new_tasks = Vec::new();

    for file in files {
        match ffmpeg::probe_media(&state.ffmpeg_bin, &file).await {
            Ok(info) => {
                let id = next_id();
                let stem = file
                    .file_stem()
                    .map(|s| sanitize_stem(&s.to_string_lossy(), 48))
                    .unwrap_or_else(|| "sticker".to_string());
                let thumb_path = state.cache_dir.join(format!("thumb_{id}.jpg"));
                let thumb_str = if ffmpeg::generate_thumbnail(&state.ffmpeg_bin, &file, &thumb_path)
                    .await
                    .is_ok()
                {
                    thumb_path.to_string_lossy().to_string()
                } else {
                    String::new()
                };
                register_allowed(&state.allowed_files, &file).await;
                let end_time = if info.is_animated && info.duration > 0.0 {
                    Some(info.duration)
                } else {
                    None
                };
                new_tasks.push(StickerTask {
                    id,
                    input_path: file.to_string_lossy().to_string(),
                    output_name: stem,
                    thumb_path: thumb_str,
                    info,
                    start_time: 0.0,
                    end_time,
                    crop: None,
                    crop_radius: 0.0,
                    mirror: false,
                    speed: 1.0,
                    white_outline: None,
                    outline_width: None,
                    caption: String::new(),
                    status: "pending".to_string(),
                    progress: 0,
                    status_text: String::new(),
                    output_path: String::new(),
                    output_size: 0,
                    output_width: 0,
                    output_height: 0,
                    output_summary: String::new(),
                    exported_thumb_path: String::new(),
                });
                added += 1;
            }
            Err(_) => {
                skipped += 1;
            }
        }
    }

    let tasks = {
        let mut guard = state.store.lock().await;
        guard.tasks.extend(new_tasks);
        let _ = guard.save();
        guard.tasks.clone()
    };

    Ok(ImportResult {
        added,
        skipped,
        tasks,
    })
}

#[tauri::command]
async fn get_state(state: State<'_, AppState>) -> Result<AppStateView, String> {
    let guard = state.store.lock().await;
    Ok(AppStateView {
        settings: guard.settings.clone(),
        tasks: guard.tasks.clone(),
        media_port: state.media_port,
        is_running: state.is_running.load(Ordering::Relaxed),
    })
}

#[tauri::command]
async fn update_settings(
    state: State<'_, AppState>,
    patch: SettingsPatch,
) -> Result<AppSettings, String> {
    let mut guard = state.store.lock().await;
    guard.update_settings(patch)
}

#[tauri::command]
async fn import_paths(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<ImportResult, String> {
    import_paths_inner(&state, paths).await
}

#[tauri::command]
async fn pick_files(app: AppHandle, state: State<'_, AppState>) -> Result<ImportResult, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择视频、动图或图片")
        .add_filter(
            "媒体文件",
            &[
                "mp4", "mkv", "webm", "mov", "avi", "flv", "m4v", "wmv", "ts", "gif", "apng",
                "webp", "png", "jpg", "jpeg", "bmp", "heic", "avif",
            ],
        )
        .pick_files(move |files| {
            let paths: Vec<String> = files
                .unwrap_or_default()
                .into_iter()
                .filter_map(|f| f.into_path().ok())
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            let _ = tx.send(paths);
        });

    let paths = rx.await.map_err(|_| "已取消".to_string())?;
    if paths.is_empty() {
        let guard = state.store.lock().await;
        return Ok(ImportResult {
            added: 0,
            skipped: 0,
            tasks: guard.tasks.clone(),
        });
    }
    import_paths_inner(&state, paths).await
}

#[tauri::command]
async fn pick_folder(app: AppHandle, state: State<'_, AppState>) -> Result<ImportResult, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择包含素材的文件夹")
        .pick_folder(move |folder| {
            let p = folder
                .and_then(|f| f.into_path().ok())
                .map(|p| p.to_string_lossy().to_string());
            let _ = tx.send(p);
        });

    let Some(dir) = rx.await.map_err(|_| "已取消".to_string())? else {
        let guard = state.store.lock().await;
        return Ok(ImportResult {
            added: 0,
            skipped: 0,
            tasks: guard.tasks.clone(),
        });
    };
    import_paths_inner(&state, vec![dir]).await
}

#[tauri::command]
async fn pick_output_dir(
    app: AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut builder = app.dialog().file().set_title("选择输出目录");
    if let Some(p) = default_path.filter(|s| !s.trim().is_empty()) {
        let pb = PathBuf::from(&p);
        if pb.exists() {
            builder = builder.set_directory(pb);
        }
    }
    builder.pick_folder(move |folder| {
        let res = folder
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(res);
    });
    rx.await.map_err(|_| "已取消".to_string())
}

#[tauri::command]
async fn update_task(
    state: State<'_, AppState>,
    id: String,
    patch: TaskPatch,
) -> Result<StickerTask, String> {
    let mut guard = state.store.lock().await;
    let task = guard
        .tasks
        .iter_mut()
        .find(|t| t.id == id)
        .ok_or_else(|| "任务不存在".to_string())?;

    task.output_name = sanitize_stem(&patch.output_name, 48);
    task.start_time = patch.start_time.max(0.0);
    task.end_time = patch.end_time;
    task.crop = patch.crop;
    task.crop_radius = patch.crop_radius.clamp(0.0, 0.5);
    task.mirror = patch.mirror;
    task.speed = patch.speed.clamp(0.25, 4.0);
    task.white_outline = patch.white_outline;
    task.outline_width = patch.outline_width.map(|v| v.clamp(1, 4));
    task.caption = patch.caption;

    task.status = "pending".to_string();
    task.progress = 0;
    task.status_text.clear();

    let updated = task.clone();
    guard.save()?;
    Ok(updated)
}

#[tauri::command]
async fn duplicate_task(state: State<'_, AppState>, id: String) -> Result<Vec<StickerTask>, String> {
    let mut guard = state.store.lock().await;
    let pos = guard
        .tasks
        .iter()
        .position(|t| t.id == id)
        .ok_or_else(|| "任务不存在".to_string())?;
    let mut copy = guard.tasks[pos].clone();
    copy.id = next_id();
    copy.output_name = sanitize_stem(&format!("{}_clip", copy.output_name), 48);
    copy.status = "pending".to_string();
    copy.progress = 0;
    copy.status_text.clear();
    copy.output_path.clear();
    copy.output_size = 0;
    copy.output_summary.clear();
    copy.exported_thumb_path.clear();
    guard.tasks.insert(pos + 1, copy);
    guard.save()?;
    Ok(guard.tasks.clone())
}

#[tauri::command]
async fn remove_task(state: State<'_, AppState>, id: String) -> Result<Vec<StickerTask>, String> {
    let mut guard = state.store.lock().await;
    guard.tasks.retain(|t| t.id != id);
    guard.save()?;
    Ok(guard.tasks.clone())
}

#[tauri::command]
async fn clear_tasks(state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.store.lock().await;
    guard.tasks.clear();
    guard.save()
}

fn unique_out_file(dir: &Path, stem: &str, ext: &str, used: &mut HashSet<String>) -> PathBuf {
    let base = sanitize_stem(stem, 52);
    let mut name = format!("{base}{ext}");
    let mut n = 2usize;
    while used.contains(&name.to_ascii_lowercase()) {
        name = format!("{base}_{n}{ext}");
        n += 1;
    }
    used.insert(name.to_ascii_lowercase());
    dir.join(name)
}

#[tauri::command]
async fn start_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    force_all: Option<bool>,
) -> Result<usize, String> {
    if state
        .is_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("正在转换中".to_string());
    }
    state.cancel_flag.store(false, Ordering::SeqCst);

    let (settings, targets, mut used_names) = {
        let mut guard = state.store.lock().await;
        if guard.tasks.is_empty() {
            state.is_running.store(false, Ordering::SeqCst);
            return Err("列表为空，请先拖入素材".to_string());
        }
        let all_done = guard.tasks.iter().all(|t| t.status == "done");
        let redo_all = force_all.unwrap_or(false) || all_done;
        let mut picked = Vec::new();
        let mut existing: HashSet<String> = HashSet::new();
        for t in &mut guard.tasks {
            if redo_all || t.status != "done" {
                t.status = "pending".to_string();
                t.progress = 0;
                t.status_text = "排队中".to_string();
                picked.push(t.clone());
            } else if !t.output_path.is_empty() {
                if let Some(fname) = Path::new(&t.output_path).file_name() {
                    existing.insert(fname.to_string_lossy().to_ascii_lowercase());
                }
            } else {
                existing.insert(
                    format!("{}.gif", sanitize_stem(&t.output_name, 52)).to_ascii_lowercase(),
                );
            }
        }
        let _ = guard.save();
        (guard.settings.clone(), picked, existing)
    };

    let count = targets.len();
    if count == 0 {
        state.is_running.store(false, Ordering::SeqCst);
        return Ok(0);
    }

    let out_dir = PathBuf::from(&settings.output_dir);
    let _ = fs::create_dir_all(&out_dir);

    let jobs: Vec<(StickerTask, PathBuf, PathBuf)> = targets
        .into_iter()
        .map(|t| {
            let gif_path = unique_out_file(&out_dir, &t.output_name, ".gif", &mut used_names);
            let stem = gif_path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| t.output_name.clone());
            let thumb_path = out_dir.join(format!("{stem}_thumb.png"));
            (t, gif_path, thumb_path)
        })
        .collect();

    let store_arc = state.store.clone();
    let ffmpeg_bin = state.ffmpeg_bin.clone();
    let work_root = state.work_root.clone();
    let allowed = state.allowed_files.clone();
    let is_running = state.is_running.clone();
    let cancel_flag = state.cancel_flag.clone();

    tokio::spawn(async move {
        let sem = Arc::new(Semaphore::new(2));
        let mut handles = Vec::new();

        for (task, gif_path, thumb_path) in jobs {
            let permit = sem.clone().acquire_owned().await.unwrap();
            let app_c = app.clone();
            let store_c = store_arc.clone();
            let ffmpeg_c = ffmpeg_bin.clone();
            let work_dir = work_root.join(&task.id);
            let allowed_c = allowed.clone();
            let cancel_c = cancel_flag.clone();
            let settings_c = settings.clone();

            let h = tokio::spawn(async move {
                let _permit = permit;
                let tid = task.id.clone();

                let emit_state = |status: &str, pct: u8, text: &str| {
                    let _ = app_c.emit(
                        "task-progress",
                        TaskProgressEvent {
                            task_id: tid.clone(),
                            status: status.to_string(),
                            progress: pct,
                            status_text: text.to_string(),
                            output_path: String::new(),
                            output_size: 0,
                            output_width: 0,
                            output_height: 0,
                            output_summary: String::new(),
                            exported_thumb_path: String::new(),
                        },
                    );
                };

                if cancel_c.load(Ordering::Relaxed) {
                    emit_state("cancelled", 0, "已取消");
                    return;
                }

                emit_state("running", 4, "准备编码...");

                let res = ffmpeg::encode_wechat_gif(
                    &ffmpeg_c,
                    &task,
                    &settings_c,
                    &gif_path,
                    Some(&thumb_path),
                    &work_dir,
                    &cancel_c,
                    |pct, msg| {
                        emit_state("running", pct, &msg);
                    },
                )
                .await;

                let _ = fs::remove_dir_all(&work_dir);

                match res {
                    Ok(ok) => {
                        register_allowed(&allowed_c, Path::new(&ok.output_path)).await;
                        if !ok.exported_thumb_path.is_empty() {
                            register_allowed(&allowed_c, Path::new(&ok.exported_thumb_path)).await;
                        }
                        let status_text = format!(
                            "{} · {}",
                            gif_plan::format_bytes(ok.output_size),
                            ok.summary
                        );
                        {
                            let mut g = store_c.lock().await;
                            if let Some(t) = g.tasks.iter_mut().find(|x| x.id == tid) {
                                t.status = "done".to_string();
                                t.progress = 100;
                                t.status_text = status_text.clone();
                                t.output_path = ok.output_path.clone();
                                t.output_size = ok.output_size;
                                t.output_width = ok.width;
                                t.output_height = ok.height;
                                t.output_summary = ok.summary.clone();
                                t.exported_thumb_path = ok.exported_thumb_path.clone();
                            }
                            let _ = g.save();
                        }
                        let _ = app_c.emit(
                            "task-progress",
                            TaskProgressEvent {
                                task_id: tid,
                                status: "done".to_string(),
                                progress: 100,
                                status_text,
                                output_path: ok.output_path,
                                output_size: ok.output_size,
                                output_width: ok.width,
                                output_height: ok.height,
                                output_summary: ok.summary,
                                exported_thumb_path: ok.exported_thumb_path,
                            },
                        );
                    }
                    Err(err_msg) => {
                        let st = if err_msg == "已取消" {
                            "cancelled"
                        } else {
                            "error"
                        };
                        {
                            let mut g = store_c.lock().await;
                            if let Some(t) = g.tasks.iter_mut().find(|x| x.id == tid) {
                                t.status = st.to_string();
                                t.progress = 0;
                                t.status_text = err_msg.clone();
                            }
                            let _ = g.save();
                        }
                        emit_state(st, 0, &err_msg);
                    }
                }
            });
            handles.push(h);
        }

        for h in handles {
            let _ = h.await;
        }
        is_running.store(false, Ordering::SeqCst);
        let _ = app.emit("batch-finished", true);
    });

    Ok(count)
}

#[tauri::command]
async fn cancel_batch(state: State<'_, AppState>) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
async fn export_zip(state: State<'_, AppState>) -> Result<ZipExportResult, String> {
    let (out_dir, done_tasks) = {
        let guard = state.store.lock().await;
        let done: Vec<StickerTask> = guard
            .tasks
            .iter()
            .filter(|t| t.status == "done" && !t.output_path.is_empty() && Path::new(&t.output_path).exists())
            .cloned()
            .collect();
        (PathBuf::from(&guard.settings.output_dir), done)
    };

    if done_tasks.is_empty() {
        return Err("没有已完成的可打包 GIF".to_string());
    }

    fs::create_dir_all(&out_dir).map_err(|e| format!("创建目录失败: {e}"))?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let zip_path = out_dir.join(format!("WeChat_GIFs_{ts}.zip"));
    let file = File::create(&zip_path).map_err(|e| format!("创建 ZIP 失败: {e}"))?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let mut count = 0usize;
    let mut buf = Vec::new();
    for t in &done_tasks {
        let gp = Path::new(&t.output_path);
        if let Some(fname) = gp.file_name().and_then(|s| s.to_str()) {
            buf.clear();
            if File::open(gp).and_then(|mut f| f.read_to_end(&mut buf)).is_ok() {
                zip.start_file(fname, opts)
                    .map_err(|e| format!("写入 ZIP 项失败: {e}"))?;
                zip.write_all(&buf)
                    .map_err(|e| format!("写入 ZIP 数据失败: {e}"))?;
                count += 1;
            }
        }
        if !t.exported_thumb_path.is_empty() {
            let tp = Path::new(&t.exported_thumb_path);
            if tp.exists() {
                if let Some(tname) = tp.file_name().and_then(|s| s.to_str()) {
                    buf.clear();
                    if File::open(tp).and_then(|mut f| f.read_to_end(&mut buf)).is_ok() {
                        zip.start_file(tname, opts)
                            .map_err(|e| format!("写入缩略图失败: {e}"))?;
                        zip.write_all(&buf)
                            .map_err(|e| format!("写入缩略图数据失败: {e}"))?;
                    }
                }
            }
        }
    }

    zip.finish().map_err(|e| format!("完成 ZIP 失败: {e}"))?;
    let size = fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
    Ok(ZipExportResult {
        path: zip_path.to_string_lossy().to_string(),
        dir: out_dir.to_string_lossy().to_string(),
        count,
        size,
    })
}

#[tauri::command]
async fn open_path(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<(), String> {
    let target = match path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => {
            let guard = state.store.lock().await;
            PathBuf::from(&guard.settings.output_dir)
        }
    };
    if target.extension().is_none() {
        let _ = fs::create_dir_all(&target);
    }
    app.opener()
        .open_path(target.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("打开路径失败: {e}"))
}

fn resolve_dirs(app: &tauri::App) -> (PathBuf, PathBuf) {
    let app_data = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("wechat-gif-maker"));
    let default_out = app
        .path()
        .download_dir()
        .unwrap_or_else(|_| app_data.clone())
        .join("WeChatGIFs");

    #[cfg(windows)]
    {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                let probe = exe_dir.join(".portable_write_test");
                if fs::write(&probe, b"ok").is_ok() {
                    let _ = fs::remove_file(&probe);
                    return (exe_dir.join("data"), exe_dir.join("output"));
                }
            }
        }
    }

    (app_data.join("data"), default_out)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let (data_root, default_out) = resolve_dirs(app);
            let cache_dir = data_root.join("cache");
            let work_root = data_root.join("work");
            let _ = fs::create_dir_all(&cache_dir);
            let _ = fs::create_dir_all(&work_root);

            let resource_dir = app.path().resource_dir().ok();
            let ffmpeg_bin = ffmpeg::resolve_ffmpeg_path(resource_dir.as_deref());
            let app_store = AppStore::load(data_root, default_out);

            let allowed_files = Arc::new(RwLock::new(HashSet::new()));
            {
                let mut set = HashSet::new();
                for t in &app_store.tasks {
                    if let Ok(c) = fs::canonicalize(&t.input_path) {
                        set.insert(c);
                    }
                    if !t.output_path.is_empty() {
                        if let Ok(c) = fs::canonicalize(&t.output_path) {
                            set.insert(c);
                        }
                    }
                }
                let af = allowed_files.clone();
                tauri::async_runtime::block_on(async move {
                    *af.write().await = set;
                });
            }

            let media_port = tauri::async_runtime::block_on(media_server::start_media_server(
                MediaServerState {
                    allowed_files: allowed_files.clone(),
                    cache_dir: cache_dir.clone(),
                },
            ))
            .unwrap_or(0);

            app.manage(AppState {
                store: Arc::new(Mutex::new(app_store)),
                ffmpeg_bin,
                cache_dir,
                work_root,
                media_port,
                allowed_files,
                is_running: Arc::new(AtomicBool::new(false)),
                cancel_flag: Arc::new(AtomicBool::new(false)),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            update_settings,
            import_paths,
            pick_files,
            pick_folder,
            pick_output_dir,
            update_task,
            duplicate_task,
            remove_task,
            clear_tasks,
            start_batch,
            cancel_batch,
            export_zip,
            open_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
