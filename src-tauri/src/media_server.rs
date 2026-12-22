use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use serde::Deserialize;
use std::collections::HashSet;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::RwLock;

#[derive(Clone)]
pub struct MediaServerState {
    pub allowed_files: Arc<RwLock<HashSet<PathBuf>>>,
    pub cache_dir: PathBuf,
}

#[derive(Deserialize)]
struct FileQuery {
    path: String,
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4" | "m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("ogv") => "video/ogg",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        Some("gif") => "image/gif",
        Some("png" | "apng") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("bmp") => "image/bmp",
        _ => "application/octet-stream",
    }
}

async fn serve_file(
    State(state): State<MediaServerState>,
    Query(q): Query<FileQuery>,
    headers: HeaderMap,
) -> Response {
    let req_path = PathBuf::from(&q.path);
    let Ok(canonical) = std::fs::canonicalize(&req_path) else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from("Not found"))
            .unwrap();
    };

    let in_cache = std::fs::canonicalize(&state.cache_dir)
        .map(|c| canonical.starts_with(&c))
        .unwrap_or(false);
    let allowed = if in_cache {
        true
    } else {
        let guard = state.allowed_files.read().await;
        guard.contains(&canonical)
    };

    if !allowed {
        return Response::builder()
            .status(StatusCode::FORBIDDEN)
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from("Forbidden"))
            .unwrap();
    }

    let Ok(mut file) = tokio::fs::File::open(&canonical).await else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from("Open failed"))
            .unwrap();
    };
    let Ok(meta) = file.metadata().await else {
        return Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from("Metadata failed"))
            .unwrap();
    };
    let total = meta.len();
    let mime = content_type_for(&canonical);

    if let Some(range_str) = headers.get("range").and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_str.strip_prefix("bytes=") {
            let mut parts = spec.split('-');
            let start = parts
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            let max_chunk: u64 = 4 * 1024 * 1024;
            let requested_end = parts
                .next()
                .filter(|s| !s.is_empty())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or_else(|| (start + max_chunk - 1).min(total.saturating_sub(1)));
            let end = requested_end.min(total.saturating_sub(1));

            if start < total && start <= end {
                let len = (end - start + 1) as usize;
                let mut buf = vec![0u8; len];
                if file.seek(SeekFrom::Start(start)).await.is_ok()
                    && file.read_exact(&mut buf).await.is_ok()
                {
                    return Response::builder()
                        .status(StatusCode::PARTIAL_CONTENT)
                        .header("Content-Type", mime)
                        .header("Content-Length", len.to_string())
                        .header("Content-Range", format!("bytes {start}-{end}/{total}"))
                        .header("Accept-Ranges", "bytes")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(Body::from(buf))
                        .unwrap();
                }
            }
        }
    }

    let Ok(bytes) = tokio::fs::read(&canonical).await else {
        return Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from("Read failed"))
            .unwrap();
    };
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", mime)
        .header("Content-Length", bytes.len().to_string())
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-cache")
        .header("Access-Control-Allow-Origin", "*")
        .body(Body::from(bytes))
        .unwrap()
}

pub async fn start_media_server(state: MediaServerState) -> Result<u16, String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("启动本地媒体预览服务失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取本地端口失败: {e}"))?
        .port();
    let app = Router::new()
        .route("/file", get(serve_file))
        .with_state(state);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(port)
}
