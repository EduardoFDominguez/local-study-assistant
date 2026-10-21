//! Tauri shell: the sidebar window plus a bridge to the Python backend.
//!
//! The backend is a child process that speaks line-delimited JSON over stdin/stdout, so it
//! opens no network port. The frontend can only reach it through `backend_call`, which
//! forwards the allowlisted methods below and nothing else.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, RunEvent, State, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_window_state::StateFlags;
use tokio::sync::oneshot;

mod capture;
mod files;

const METHODS: &[&str] = &[
    "health",
    "solve",
    "cancel",
    "council",
    "settings.set",
    "solutions.save",
    "solutions.list",
    "solutions.delete",
    "solutions.update",
    "solutions.star",
    "solutions.clear_history",
    "documents.list",
    "documents.page",
    "documents.search",
    "documents.delete",
    "notes.list",
    "notes.save",
    "notes.delete",
    "search.all",
];

type Reply = Result<Value, String>;
type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Reply>>>>;

struct Proc {
    child: Child,
    stdin: ChildStdin,
    pending: Pending,
}

#[derive(Default)]
struct Bridge {
    proc: Mutex<Option<Proc>>,
    next_id: AtomicU64,
}

fn allowed(method: &str) -> bool {
    METHODS.contains(&method)
}

fn backend_dir(app: &AppHandle) -> PathBuf {
    if let Ok(dir) = std::env::var("STUDY_ASSISTANT_BACKEND_DIR") {
        return dir.into();
    }
    if let Ok(res) = app.path().resource_dir() {
        let dir = res.join("backend");
        if dir.join("study_backend").exists() {
            return dir;
        }
    }
    // shortcut: dev builds use the source checkout; packaging (Stage G) must bundle backend/ as a resource.
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("backend")
}

fn python_exe(dir: &PathBuf) -> PathBuf {
    if let Ok(py) = std::env::var("STUDY_ASSISTANT_PYTHON") {
        return py.into();
    }
    let venv = dir.join(".venv").join("Scripts").join("python.exe");
    if venv.exists() {
        venv
    } else {
        "python".into()
    }
}

fn spawn(app: &AppHandle) -> Result<Proc, String> {
    let dir = backend_dir(app);
    let py = python_exe(&dir);
    let mut cmd = Command::new(&py);
    cmd.args(["-X", "utf8", "-m", "study_backend"])
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not start the Python backend ({}): {e}", py.display()))?;
    let stdout = child.stdout.take().ok_or("backend has no stdout")?;
    let stdin = child.stdin.take().ok_or("backend has no stdin")?;
    let pending: Pending = Arc::default();
    let (app2, pending2) = (app.clone(), pending.clone());
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if v.get("event").is_some() {
                let _ = app2.emit("backend-event", v);
                continue;
            }
            let Some(id) = v.get("id").and_then(Value::as_u64) else { continue };
            if let Some(tx) = pending2.lock().unwrap().remove(&id) {
                let reply = match v.get("error") {
                    Some(e) => Err(e.as_str().unwrap_or("Backend error").to_string()),
                    None => Ok(v.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = tx.send(reply);
            }
        }
        for (_, tx) in pending2.lock().unwrap().drain() {
            let _ = tx.send(Err("The Python backend stopped. Try again to restart it.".into()));
        }
    });
    Ok(Proc { child, stdin, pending })
}

fn hide_sidebar(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("sidebar") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            std::thread::sleep(Duration::from_millis(250)); // let the desktop repaint without it
        }
    }
}

fn show_sidebar(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("sidebar") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> impl std::future::Future<Output = Result<T, String>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("Capture failed: {e}"))? }
}

/// Capture the window the user is reading (not the whole desktop) and run OCR on it.
#[tauri::command]
async fn capture_window(app: AppHandle) -> Result<capture::Capture, String> {
    if app.get_webview_window("region").is_some() {
        return Err("A region selection is already open.".into());
    }
    blocking(move || {
        let t = capture::target_window().ok_or(
            "No window to read was found. Click the window with your question, then press Read screen or the capture hotkey.",
        )?;
        let r = capture::clamp(t.rect, capture::virtual_screen()).ok_or("That window is off-screen.")?;
        let mut warnings = vec![];
        if r != t.rect {
            warnings.push("Part of the window is off-screen and was not captured.".to_string());
        }
        hide_sidebar(&app);
        let shot = capture::grab(r);
        show_sidebar(&app);
        capture::process(&shot?, format!("Window: {}", t.title), warnings)
    })
    .await
}

#[derive(Default)]
struct Region {
    shot: Mutex<Option<capture::Shot>>,
    tx: Mutex<Option<oneshot::Sender<Option<capture::Rect>>>>,
}

/// Freeze the display showing the study window, let the user drag a box over it in a
/// full-screen overlay, then OCR the box. Returns None if the user cancels.
#[tauri::command]
async fn capture_region(app: AppHandle) -> Result<Option<capture::Capture>, String> {
    if app.get_webview_window("region").is_some() {
        return Err("A region selection is already open.".into());
    }
    let a = app.clone();
    let mon = blocking(move || {
        let target = capture::target_window();
        let mon = capture::monitor_rect(target.as_ref().map(|t| t.hwnd));
        hide_sidebar(&a);
        match capture::grab(mon) {
            Ok(shot) => {
                *a.state::<Region>().shot.lock().unwrap() = Some(shot);
                Ok(mon)
            }
            Err(e) => {
                show_sidebar(&a);
                Err(e)
            }
        }
    })
    .await?;

    let (tx, rx) = oneshot::channel();
    *app.state::<Region>().tx.lock().unwrap() = Some(tx);
    let overlay = WebviewWindowBuilder::new(&app, "region", WebviewUrl::default())
        .title("Select a region")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .build();
    let overlay = match overlay {
        Ok(w) => w,
        Err(e) => {
            app.state::<Region>().shot.lock().unwrap().take();
            show_sidebar(&app);
            return Err(format!("Could not open the region selector: {e}"));
        }
    };
    let a = app.clone();
    overlay.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e {
            if let Some(tx) = a.state::<Region>().tx.lock().unwrap().take() {
                let _ = tx.send(None); // closed without a selection
            }
        }
    });
    let _ = overlay.set_position(PhysicalPosition::new(mon.x, mon.y));
    let _ = overlay.set_size(PhysicalSize::new(mon.w as u32, mon.h as u32));
    let _ = overlay.show();
    let _ = overlay.set_focus();

    let picked = rx.await.unwrap_or(None);
    let _ = overlay.destroy();
    let shot = app.state::<Region>().shot.lock().unwrap().take();
    let result = match (picked, shot) {
        (Some(r), Some(s)) => blocking(move || {
            let c = capture::crop(&s, r).ok_or("The selected region is empty.")?;
            let source = format!("Screen region ({} × {} pixels)", c.w, c.h);
            capture::process(&c, source, vec![])
        })
        .await
        .map(Some),
        _ => Ok(None),
    };
    show_sidebar(&app);
    result
}

/// The frozen display image shown under the region selector.
#[tauri::command]
fn region_image(region: State<'_, Region>) -> Result<String, String> {
    let guard = region.shot.lock().unwrap();
    let shot = guard.as_ref().ok_or("No capture is waiting for a selection.")?;
    Ok(format!("data:image/png;base64,{}", capture::png_base64(shot, u32::MAX)?))
}

/// Called by the region selector with the chosen box in image pixels, or null to cancel.
#[tauri::command]
fn region_done(region: State<'_, Region>, rect: Option<capture::Rect>) {
    if let Some(tx) = region.tx.lock().unwrap().take() {
        let _ = tx.send(rect);
    }
}

/// Frontend entry point: only allowlisted methods. File-path methods are reached through the
/// dialog commands in `files.rs` instead.
#[tauri::command]
async fn backend_call(app: AppHandle, method: String, params: Value) -> Result<Value, String> {
    if !allowed(&method) {
        return Err(format!("Method not allowed: {method}"));
    }
    call(&app, &method, params).await
}

/// Send one request to the backend and wait for its reply. Starts the backend if needed.
pub(crate) async fn call(app: &AppHandle, method: &str, params: Value) -> Result<Value, String> {
    let bridge = app.state::<Bridge>();
    let id = bridge.next_id.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = oneshot::channel();
    {
        let mut guard = bridge.proc.lock().unwrap();
        let alive = matches!(guard.as_mut().map(|p| p.child.try_wait()), Some(Ok(None)));
        if !alive {
            *guard = Some(spawn(app)?);
        }
        let p = guard.as_mut().unwrap();
        p.pending.lock().unwrap().insert(id, tx);
        let line = json!({ "id": id, "method": method, "params": params }).to_string();
        if let Err(e) = writeln!(p.stdin, "{line}").and_then(|_| p.stdin.flush()) {
            p.pending.lock().unwrap().remove(&id);
            return Err(format!("Could not reach the Python backend: {e}"));
        }
    }
    rx.await.map_err(|_| "The Python backend stopped.".to_string())?
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::POSITION | StateFlags::SIZE)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .manage(Bridge::default())
        .manage(Region::default())
        .manage(files::ImportState::default())
        .invoke_handler(tauri::generate_handler![
            backend_call,
            capture_window,
            capture_region,
            region_image,
            region_done,
            files::import_documents,
            files::cancel_import,
            files::export_notes,
            files::backup_data,
            files::restore_data,
            files::open_workspace,
            files::show_dock,
            files::dock_ready,
        ])
        .build(tauri::generate_context!())
        .expect("error while building the app");
    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(mut p) = handle.state::<Bridge>().proc.lock().unwrap().take() {
                let _ = p.child.kill();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn only_allowlisted_methods_pass() {
        assert!(allowed("solve"));
        assert!(!allowed("shell"));
        assert!(!allowed("solve; rm"));
        assert!(!allowed(""));
    }

    #[test]
    fn file_path_methods_are_not_reachable_from_the_frontend() {
        for m in ["documents.import", "documents.set_page_text", "notes.export", "backup.create", "backup.restore"] {
            assert!(!allowed(m), "{m} must only be called from Rust");
        }
    }
}
