use std::path::{Path, PathBuf};
use std::process::Command;
use serde::Serialize;
use tauri::Manager;

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(Serialize)]
struct OpenedFile {
    path: String,
    kind: String,
    content: String,
    stamp: FileStamp,
}

#[derive(Serialize)]
struct FileStamp {
    modified_ms: u64,
    size: u64,
}

fn ext_kind(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "md" | "markdown" => Some("markdown"),
        "html" | "htm" => Some("html"),
        "txt" => Some("text"),
        "docx" => Some("docx"),
        "hwp" => Some("hwp"),
        "hwpx" => Some("hwpx"),
        _ => None,
    }
}

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("Not a directory: {}", path));
    }
    let mut entries: Vec<Entry> = Vec::new();
    let read = std::fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for item in read.flatten() {
        let p = item.path();
        let name = match item.file_name().to_str() {
            Some(s) => s.to_string(),
            None => continue,
        };
        if name.starts_with('.') {
            continue;
        }
        let is_dir = p.is_dir();
        if !is_dir {
            if ext_kind(&p).is_none() {
                continue;
            }
        }
        entries.push(Entry {
            name,
            path: p.to_string_lossy().to_string(),
            is_dir,
        });
    }
    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(entries)
}

#[tauri::command]
fn parent_dir(path: String) -> Option<String> {
    PathBuf::from(&path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn list_drives() -> Vec<Entry> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        for letter in b'A'..=b'Z' {
            let p = format!("{}:\\", letter as char);
            if std::path::Path::new(&p).is_dir() {
                out.push(Entry {
                    name: format!("{}:", letter as char),
                    path: p,
                    is_dir: true,
                });
            }
        }
    }
    #[cfg(not(windows))]
    {
        out.push(Entry {
            name: "/".into(),
            path: "/".into(),
            is_dir: true,
        });
    }
    out
}

#[tauri::command]
fn home_dir() -> Option<String> {
    std::env::var("USERPROFILE")
        .ok()
        .or_else(|| std::env::var("HOME").ok())
}

#[tauri::command]
fn file_stamp(path: String) -> Result<FileStamp, String> {
    file_stamp_for(&PathBuf::from(path))
}

fn file_stamp_for(path: &Path) -> Result<FileStamp, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let modified_ms = meta
        .modified()
        .map_err(|e| e.to_string())?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    Ok(FileStamp {
        modified_ms,
        size: meta.len(),
    })
}

#[derive(Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum LinkOpen {
    /// http/https/mailto 링크를 기본 앱(브라우저·메일)으로 열었다.
    External,
    /// 뷰어가 지원하는 로컬 문서 — 프론트엔드가 뷰어 안에서 연다.
    View { path: String },
}

enum LinkTarget {
    Url(String),
    Local(PathBuf),
}

#[tauri::command]
fn open_external_link(target: String, base_path: Option<String>) -> Result<LinkOpen, String> {
    let target = target.trim();
    if target.is_empty() {
        return Err("빈 링크입니다.".into());
    }

    match resolve_link_target(target, base_path.as_deref())? {
        LinkTarget::Url(url) => {
            open_with_default_app(&url)?;
            Ok(LinkOpen::External)
        }
        LinkTarget::Local(path) => {
            let path = validate_local_document(&path)?;
            Ok(LinkOpen::View { path })
        }
    }
}

fn resolve_link_target(target: &str, base_path: Option<&str>) -> Result<LinkTarget, String> {
    let base_dir = base_path.and_then(|p| Path::new(p).parent());

    if let Some(local_path) = tauri_localhost_path(target) {
        if let Some(base) = base_dir {
            return Ok(LinkTarget::Local(base.join(local_path)));
        }
        return Ok(LinkTarget::Local(PathBuf::from(local_path)));
    }

    if is_unc_like(target) {
        return Err("네트워크 경로(UNC) 링크는 열 수 없습니다.".into());
    }

    if !is_windows_drive_path(target) && has_uri_scheme(target) {
        let scheme = target.split(':').next().unwrap_or("").to_ascii_lowercase();
        return match scheme.as_str() {
            "http" | "https" | "mailto" => Ok(LinkTarget::Url(target.to_string())),
            "file" => file_url_to_path(target).map(LinkTarget::Local),
            _ => Err(format!("허용되지 않는 링크 형식입니다: {}:", scheme)),
        };
    }

    if looks_like_email(target) {
        return Ok(LinkTarget::Url(format!("mailto:{}", target)));
    }

    if let Some(base) = base_dir {
        let linked_path = base.join(target);
        if linked_path.exists() {
            return Ok(LinkTarget::Local(linked_path));
        }
    }

    if looks_like_web_url(target) {
        return Ok(LinkTarget::Url(format!("https://{}", target)));
    }

    let path = PathBuf::from(target);
    if path.is_absolute() {
        return Ok(LinkTarget::Local(path));
    }

    if let Some(base) = base_dir {
        return Ok(LinkTarget::Local(base.join(path)));
    }

    Ok(LinkTarget::Local(path))
}

/// `file:///C:/a/b.md`, `file:///home/a/b.md`, `file://localhost/...` 를 로컬 경로로 바꾼다.
/// 호스트가 붙은 file URL(`file://server/share/...`)은 UNC 경로이므로 거부한다.
fn file_url_to_path(target: &str) -> Result<PathBuf, String> {
    let rest = &target["file:".len()..];
    let rest = rest.strip_prefix("//").unwrap_or(rest);
    let rest = rest.split(['?', '#']).next().unwrap_or("");
    let rest = match rest.get(.."localhost/".len()) {
        Some(host) if host.eq_ignore_ascii_case("localhost/") => &rest["localhost".len()..],
        _ => rest,
    };
    if !rest.starts_with('/') {
        return Err("네트워크 경로(UNC) 링크는 열 수 없습니다.".into());
    }
    let decoded = percent_decode(rest);
    if is_unc_like(&decoded) {
        return Err("네트워크 경로(UNC) 링크는 열 수 없습니다.".into());
    }
    #[cfg(windows)]
    {
        let without_slash = &decoded[1..];
        if is_windows_drive_path(without_slash) {
            return Ok(PathBuf::from(without_slash));
        }
    }
    Ok(PathBuf::from(decoded))
}

/// 링크로 열 수 있는 로컬 파일인지 확인한다: UNC 아님, 실제 존재하는 파일, 뷰어 지원 확장자.
/// 실행 파일·스크립트·바로가기(.exe/.bat/.lnk 등)는 여기서 걸러진다.
fn validate_local_document(path: &Path) -> Result<String, String> {
    let shown = path.to_string_lossy().to_string();
    if is_unc_like(&shown) {
        return Err("네트워크 경로(UNC) 링크는 열 수 없습니다.".into());
    }
    if !path.is_file() {
        return Err(format!("파일을 찾을 수 없습니다: {}", shown));
    }
    if ext_kind(path).is_none() {
        return Err(format!(
            "뷰어가 지원하지 않는 파일 형식이라 열지 않았습니다: {}",
            shown
        ));
    }
    Ok(shown)
}

/// `\\server\share`, `//server/share`, `\\?\`, `\\.\` 처럼 구분자 두 개로 시작하는 경로.
fn is_unc_like(target: &str) -> bool {
    let mut chars = target.chars();
    matches!(
        (chars.next(), chars.next()),
        (Some('\\' | '/'), Some('\\' | '/'))
    )
}

/// `C:\...`, `C:/...`, `C:` 처럼 드라이브 문자로 시작하는 Windows 경로 (URI 스킴으로 오인하지 않기 위해).
fn is_windows_drive_path(target: &str) -> bool {
    let bytes = target.as_bytes();
    bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes.len() == 2 || matches!(bytes[2], b'\\' | b'/'))
}

fn tauri_localhost_path(target: &str) -> Option<String> {
    let path = target
        .strip_prefix("http://tauri.localhost/")
        .or_else(|| target.strip_prefix("https://tauri.localhost/"))?;
    let path = path.split(['?', '#']).next().unwrap_or("");
    Some(percent_decode(path).replace('/', std::path::MAIN_SEPARATOR_STR))
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(a), Some(b)) = (hex_value(bytes[i + 1]), hex_value(bytes[i + 2])) {
                out.push(a * 16 + b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn has_uri_scheme(target: &str) -> bool {
    target
        .find(':')
        .is_some_and(|idx| {
            target[..idx]
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        })
}

fn looks_like_email(target: &str) -> bool {
    if target.contains(char::is_whitespace) || target.contains('/') {
        return false;
    }
    let Some((local, domain)) = target.split_once('@') else {
        return false;
    };
    !local.is_empty() && looks_like_domain(domain)
}

fn looks_like_web_url(target: &str) -> bool {
    if target.contains(char::is_whitespace) || target.contains('\\') || target.contains('@') {
        return false;
    }
    let host = target
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    host.starts_with("www.") || looks_like_domain(host)
}

fn looks_like_domain(host: &str) -> bool {
    if host.is_empty() || host.starts_with('.') || host.ends_with('.') || !host.contains('.') {
        return false;
    }
    host.split('.').all(|part| {
        !part.is_empty()
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
    })
}

fn open_with_default_app(target: &str) -> Result<(), String> {
    #[cfg(windows)]
    let status = Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", target])
        .status();

    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(target).status();

    #[cfg(all(unix, not(target_os = "macos")))]
    let status = Command::new("xdg-open").arg(target).status();

    status
        .map_err(|e| e.to_string())
        .and_then(|s| {
            if s.success() {
                Ok(())
            } else {
                Err(format!("기본 앱 실행 실패: {}", s))
            }
        })
}

#[tauri::command]
async fn read_file(app: tauri::AppHandle, path: String) -> Result<OpenedFile, String> {
    let p = PathBuf::from(&path);
    let kind = ext_kind(&p).ok_or_else(|| format!("Unsupported file: {}", path))?;
    let stamp = file_stamp_for(&p)?;
    match kind {
        "markdown" | "html" | "text" => {
            let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
            let content = decode_text(&bytes);
            Ok(OpenedFile {
                path: path.clone(),
                kind: kind.to_string(),
                content,
                stamp,
            })
        }
        "docx" => {
            let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
            use base64::Engine;
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            Ok(OpenedFile {
                path: path.clone(),
                kind: "docx".into(),
                content: b64,
                stamp,
            })
        }
        "hwpx" => {
            let html = call_hwp_sidecar(&app, &path).await?;
            Ok(OpenedFile {
                path: path.clone(),
                kind: kind.to_string(),
                content: html,
                stamp,
            })
        }
        "hwp" => {
            let text = crate::hwp::extract_text(&p).map_err(|e| e.to_string())?;
            Ok(OpenedFile {
                path: path.clone(),
                kind: "hwp".into(),
                content: text,
                stamp,
            })
        }
        _ => Err("Unsupported".into()),
    }
}

async fn call_hwp_sidecar(app: &tauri::AppHandle, file_path: &str) -> Result<String, String> {
    use tauri_plugin_shell::ShellExt;
    let cmd = app
        .shell()
        .sidecar("mydoo-parser")
        .map_err(|e| format!("sidecar 위치 실패: {}", e))?
        .args([file_path]);
    let output = cmd
        .output()
        .await
        .map_err(|e| format!("sidecar 실행 실패: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("parser exit {:?}: {}", output.status.code(), stderr));
    }
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let parsed: serde_json::Value = serde_json::from_str(&stdout)
        .map_err(|e| format!("parser JSON 디코드 실패: {}", e))?;
    let html = parsed
        .get("html")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if !html.is_empty() {
        return Ok(html.to_string());
    }
    let text = parsed.get("text").and_then(|v| v.as_str()).unwrap_or("");
    Ok(format!("<pre>{}</pre>", text.replace('<', "&lt;").replace('>', "&gt;")))
}

fn decode_text(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return decode_utf16_le(&bytes[2..]);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return decode_utf16_be(&bytes[2..]);
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => {
            // CP949 (한글) 폴백 — euc-kr 호환
            match encoding_rs::EUC_KR.decode(bytes) {
                (cow, _, _) => cow.into_owned(),
            }
        }
    }
}

fn decode_utf16_le(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i + 1 < bytes.len() {
        units.push(u16::from_le_bytes([bytes[i], bytes[i + 1]]));
        i += 2;
    }
    String::from_utf16_lossy(&units)
}

fn decode_utf16_be(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i + 1 < bytes.len() {
        units.push(u16::from_be_bytes([bytes[i], bytes[i + 1]]));
        i += 2;
    }
    String::from_utf16_lossy(&units)
}

#[tauri::command]
async fn open_file_dialog(app: tauri::AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .file()
        .add_filter("문서", &["md", "markdown", "html", "htm", "txt", "docx", "hwp", "hwpx"])
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok().map(|pb| pb.to_string_lossy().to_string()))
}

#[tauri::command]
async fn open_dir_dialog(app: tauri::AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .file()
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok().map(|pb| pb.to_string_lossy().to_string()))
}

#[tauri::command]
fn initial_file(app: tauri::AppHandle) -> Option<String> {
    let state = app.state::<InitialArg>();
    state.0.lock().ok().and_then(|g| g.clone())
}

struct InitialArg(std::sync::Mutex<Option<String>>);

// hwpx는 Node sidecar(mydoo-parser, hwpxjs)가 처리하고,
// hwp(구형)는 Rust 자체 텍스트 추출로 처리한다 (node-hwp가 Bun 런타임 호환 이슈).
mod hwp;

pub fn run() {
    let initial = std::env::args()
        .skip(1)
        .find(|a| !a.starts_with("--"))
        .and_then(|p| {
            let pb = PathBuf::from(&p);
            if pb.exists() && ext_kind(&pb).is_some() {
                Some(pb.to_string_lossy().to_string())
            } else {
                None
            }
        });

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .manage(InitialArg(std::sync::Mutex::new(initial)))
        .invoke_handler(tauri::generate_handler![
            list_dir,
            parent_dir,
            list_drives,
            home_dir,
            read_file,
            file_stamp,
            open_external_link,
            open_file_dialog,
            open_dir_dialog,
            initial_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running mydoo-viewer");
}
