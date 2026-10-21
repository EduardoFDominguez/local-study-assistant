//! Everything that touches a file the user picks: import, Markdown export, backup and restore.
//!
//! Paths come only from native file dialogs shown here and go straight to the backend's
//! file-path methods, which `backend_call` refuses. The frontend never supplies a path.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::{call, capture};

#[derive(Default)]
pub struct ImportState {
    running: AtomicBool,
    cancel: AtomicBool,
}

#[derive(Serialize, Default)]
pub struct ImportResult {
    file: String,
    doc_id: Option<i64>,
    title: String,
    duplicate: bool,
    pages: i64,
    ocr_pages: usize,
    ocr_empty: usize,
    error: Option<String>,
}

/// Run a blocking dialog off the main thread (blocking it there would freeze the app).
async fn dialog<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("The file dialog failed: {e}"))
}

fn to_path(f: FilePath) -> Result<PathBuf, String> {
    f.into_path().map_err(|e| format!("That location can't be used: {e}"))
}

fn progress(app: &AppHandle, file: &str, index: usize, files: usize, phase: &str, page: usize, pages: usize) {
    let _ = app.emit("import-progress", json!({ "file": file, "index": index, "files": files, "phase": phase, "page": page, "pages": pages }));
}

#[tauri::command]
pub async fn import_documents(app: AppHandle) -> Result<Vec<ImportResult>, String> {
    let state = app.state::<ImportState>();
    if state.running.swap(true, Ordering::SeqCst) {
        return Err("An import is already running.".into());
    }
    state.cancel.store(false, Ordering::SeqCst);
    let result = run_import(&app).await;
    state.running.store(false, Ordering::SeqCst);
    progress(&app, "", 0, 0, "done", 0, 0);
    result
}

#[tauri::command]
pub fn cancel_import(state: tauri::State<'_, ImportState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

async fn run_import(app: &AppHandle) -> Result<Vec<ImportResult>, String> {
    let a = app.clone();
    let picked = dialog(move || {
        a.dialog()
            .file()
            .set_title("Import PDFs or images")
            .add_filter("PDF or image", &["pdf", "png", "jpg", "jpeg"])
            .blocking_pick_files()
    })
    .await?;
    let Some(files) = picked else { return Ok(vec![]) };
    let total = files.len();
    let mut out = Vec::new();
    for (i, f) in files.into_iter().enumerate() {
        let path = to_path(f)?;
        let file = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let mut r = ImportResult { file: file.clone(), ..Default::default() };
        progress(app, &file, i + 1, total, "reading", 0, 0);
        let v = match call(app, "documents.import", json!({ "path": path.to_string_lossy() })).await {
            Ok(v) => v,
            Err(e) => {
                r.error = Some(e);
                out.push(r);
                continue;
            }
        };
        let id = v["doc"]["id"].as_i64().ok_or("The backend returned no document id.")?;
        r.doc_id = Some(id);
        r.title = v["doc"]["title"].as_str().unwrap_or_default().to_string();
        r.pages = v["doc"]["page_count"].as_i64().unwrap_or(0);
        r.duplicate = v["duplicate"].as_bool().unwrap_or(false);
        let ocr: Vec<i64> = v["ocr_pages"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
        // Pages with no text layer (scans, photos) are read with Windows OCR, one at a time.
        for (k, page) in ocr.iter().enumerate() {
            if app.state::<ImportState>().cancel.load(Ordering::SeqCst) {
                r.error = Some(format!("OCR was stopped; {} page(s) have no text.", ocr.len() - k));
                break;
            }
            progress(app, &file, i + 1, total, "ocr", k + 1, ocr.len());
            let text = match ocr_page(app, id, *page).await {
                Ok(t) => t,
                Err(e) => {
                    r.error = Some(format!("Page {page}: {e}"));
                    String::new()
                }
            };
            if text.trim().is_empty() {
                r.ocr_empty += 1;
            }
            call(app, "documents.set_page_text", json!({ "id": id, "page": page, "text": text })).await?;
            r.ocr_pages += 1;
        }
        out.push(r);
    }
    Ok(out)
}

async fn ocr_page(app: &AppHandle, id: i64, page: i64) -> Result<String, String> {
    let v = call(app, "documents.page", json!({ "id": id, "page": page, "scale": 2.5 })).await?;
    let b64 = v["image"].as_str().ok_or("no page image")?.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())?;
        let img = image::load_from_memory(&bytes).map_err(|e| format!("the image could not be decoded ({e})"))?.to_rgba8();
        let (w, h) = img.dimensions();
        let mut bgra = img.into_raw();
        for px in bgra.chunks_exact_mut(4) {
            px.swap(0, 2);
        }
        Ok(capture::ocr(&capture::Shot { w, h, bgra })?.text)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Export notes (all, or the given ids) to one Markdown file. None if the dialog was cancelled.
#[tauri::command]
pub async fn export_notes(app: AppHandle, ids: Option<Vec<i64>>) -> Result<Option<Value>, String> {
    let a = app.clone();
    // The Windows save dialog asks before replacing an existing file.
    let picked = dialog(move || {
        a.dialog().file().set_title("Export notes as Markdown").set_file_name("study-notes.md").add_filter("Markdown", &["md"]).blocking_save_file()
    })
    .await?;
    let Some(f) = picked else { return Ok(None) };
    let path = to_path(f)?;
    call(&app, "notes.export", json!({ "path": path.to_string_lossy(), "ids": ids })).await.map(Some)
}

#[tauri::command]
pub async fn backup_data(app: AppHandle) -> Result<Option<Value>, String> {
    let a = app.clone();
    let picked = dialog(move || {
        a.dialog().file().set_title("Save a backup of all study data").set_file_name("study-backup.zip").add_filter("Backup", &["zip"]).blocking_save_file()
    })
    .await?;
    let Some(f) = picked else { return Ok(None) };
    call(&app, "backup.create", json!({ "path": to_path(f)?.to_string_lossy() })).await.map(Some)
}

/// Replace all study data with a backup. The frontend asks for confirmation first, and the
/// backend saves the current data to `backups/` before replacing it.
#[tauri::command]
pub async fn restore_data(app: AppHandle) -> Result<Option<Value>, String> {
    let a = app.clone();
    let picked = dialog(move || a.dialog().file().set_title("Restore study data from a backup").add_filter("Backup", &["zip"]).blocking_pick_file()).await?;
    let Some(f) = picked else { return Ok(None) };
    call(&app, "backup.restore", json!({ "path": to_path(f)?.to_string_lossy() })).await.map(Some)
}

/// Show or hide the edge buttons: a small always-on-top strip on the right edge of the
/// display that shows the sidebar (Solve this page, Crop, open/close the sidebar).
#[tauri::command]
pub async fn show_dock(app: AppHandle, show: bool) -> Result<(), String> {
    // Two quick calls (React's dev mode runs effects twice) must not create two strips.
    static CREATING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = CREATING.lock().unwrap();
    if let Some(w) = app.get_webview_window("dock") {
        let _ = if show { w.show() } else { w.hide() };
        return Ok(());
    }
    if !show {
        return Ok(());
    }
    let w = WebviewWindowBuilder::new(&app, "dock", WebviewUrl::default())
        .title("Study edge buttons")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("Could not show the edge buttons: {e}"))?;
    let monitor = app
        .get_webview_window("sidebar")
        .and_then(|s| s.current_monitor().ok().flatten())
        .or_else(|| w.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let scale = m.scale_factor();
        let (dw, dh) = ((56.0 * scale) as u32, (164.0 * scale) as u32);
        let (pos, size) = (m.position(), m.size());
        let _ = w.set_size(PhysicalSize::new(dw, dh));
        let _ = w.set_position(PhysicalPosition::new(
            pos.x + size.width as i32 - dw as i32,
            pos.y + (size.height as i32 - dh as i32) / 2,
        ));
    }
    no_activate(&w, true);
    Ok(())
}

/// No-activate: clicking a button never takes focus from the study window, so "Solve this
/// page" captures the window the user was actually on. Applied again once the page has
/// loaded, because the webview resets the window style while it starts.
fn no_activate(w: &tauri::WebviewWindow, show: bool) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW, SetWindowLongW, ShowWindow, GWL_EXSTYLE, SW_SHOWNOACTIVATE, WS_EX_NOACTIVATE};
        unsafe {
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
            SetWindowLongW(hwnd, GWL_EXSTYLE, ex | WS_EX_NOACTIVATE.0 as i32);
            if show {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
        }
        return;
    }
    if show {
        let _ = w.show();
    }
}

#[tauri::command]
pub fn dock_ready(app: AppHandle) {
    if let Some(w) = app.get_webview_window("dock") {
        no_activate(&w, false);
    }
}

#[tauri::command]
pub async fn open_workspace(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("workspace") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "workspace", WebviewUrl::default())
        .title("Study Workspace")
        .inner_size(1100.0, 760.0)
        .min_inner_size(640.0, 480.0)
        .build()
        .map(|_| ())
        .map_err(|e| format!("Could not open the workspace: {e}"))
}
