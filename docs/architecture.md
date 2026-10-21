# Architecture: Local Study Assistant

The app has three parts on one computer: a Tauri shell that owns the sidebar window, a React frontend inside it, and a Python backend that does the study work and talks to Ollama. This page covers what each part does, what crosses between them, and why it is built this way.

## Components

| Component | Responsibility | Location |
| :---- | :---- | :---- |
| Sidebar frontend | Window controls, global hotkeys, capture card and OCR review, question box, streamed answers, saved solutions, settings | `src/` |
| Region selector | Full-screen overlay window over a frozen screenshot of one display; returns the dragged box or a cancel | `src/RegionSelect.tsx` |
| Tauri shell | Creates the always-on-top sidebar window, restores its position and size, starts the backend and relays calls to it, runs captures | `src-tauri/src/lib.rs` |
| Screen capture | Finds the window being read, copies visible pixels (GDI), crops, scales, encodes PNG, runs Windows OCR, produces warnings | `src-tauri/src/capture.rs` |
| Protocol server | Reads requests from stdin, runs only the allowlisted methods, writes replies and stream events to stdout | `backend/study_backend/server.py` |
| Ollama client | Loopback-only HTTP client for Ollama; filters out cloud models; streaming with cancel | `backend/study_backend/ollama_client.py` |
| Model manager | Lists installed chat models and their capabilities, picks one from the configured preferences and the machine's RAM, reports GPU use | `backend/study_backend/models.py` |
| Solver | Builds the step-by-step prompt, wraps source text as data, streams the answer, reports timing | `backend/study_backend/solver.py` |
| Store | SQLite database with numbered migrations and full-text search over solutions, document passages and notes | `backend/study_backend/store.py` |
| Library | Validates and copies imported files, extracts PDF text per page, renders pages, splits text into passages | `backend/study_backend/library.py` |
| Transfer | Backup, restore and Markdown export | `backend/study_backend/transfer.py` |
| Council | Double-check: second independent solve, final-answer comparison, judge on disagreement, confidence | `backend/study_backend/council.py` |
| Math check | Compares two plain-math final answers with SymPy, run as a separate process | `backend/study_backend/mathcheck.py` |
| Edge buttons | Transparent, always-on-top, no-activate strip on the screen edge; sends button presses to the sidebar | `src/Dock.tsx`; `show_dock` in `src-tauri/src/files.rs` |
| File commands | Native file dialogs; import loop that sends pages without text to Windows OCR; workspace window | `src-tauri/src/files.rs` |
| Workspace | Library viewer, notes editor, search and backup screens in a second window | `src/Workspace.tsx`, `src/Library.tsx`, `src/Notes.tsx` |
| Hardware detection | RAM, CPU, GPU and free disk from Windows APIs and the registry, read-only | `backend/study_backend/hardware.py` |
| Settings | Per-machine `config.json` with validation | `backend/study_backend/config.py` |

## Data Flow

A question goes from the sidebar to the model and back like this:

```mermaid
flowchart LR
  UI[Sidebar frontend] -- "backend_call(method, params)" --> Shell[Tauri shell]
  Shell -- "JSON line on stdin" --> Server[Protocol server]
  Server -- "chat request" --> Ollama[(Ollama on 127.0.0.1)]
  Ollama -- "streamed tokens" --> Server
  Server -- "events and reply on stdout" --> Shell
  Shell -- "backend-event, reply" --> UI
  Server -- "save, search" --> DB[(study.db)]
```

1. The frontend calls the Tauri command `backend_call` with a method name and parameters.
2. The shell checks the method against its allowlist, starts the backend if it is not running, and writes one JSON line to the backend's stdin.
3. The backend runs the request in its own thread. For `solve`, it sends each piece of the answer as an event line on stdout, then a final reply with the full answer and timing.
4. The shell turns event lines into `backend-event` events for the frontend and resolves the matching call with the reply.
5. **Stop** sends `cancel` with the same stream ID. The backend closes the HTTP stream to Ollama and replies `{"cancelled": true}`.

The backend is stateless between questions. The frontend keeps the conversation and sends earlier turns as `history` with each follow-up. Only turns about the same capture are sent, so a follow-up never mixes two pages.

### Screen Capture Flow

Screen capture runs in the Tauri shell, not the Python backend, because the Windows OCR and capture APIs are available there through the `windows` crate that Tauri already uses.

1. **Read whole window** calls the shell command `capture_window`. It picks the foreground window, or, when the sidebar has focus, the next visible, titled, non-minimised window below it in the Z-order (the window you were just using).
2. The shell hides the sidebar for 250 ms, copies that window's on-screen rectangle with GDI `BitBlt`, and shows the sidebar again.
3. Windows OCR (`Windows.Media.Ocr`, using your Windows display languages) reads the image. Images with a long side under 1200 pixels are enlarged 2 times first.
4. The shell returns the source label, the OCR text, warnings and a PNG scaled to at most 1280 pixels on its long side, as base64.
5. If you send the question with **Send screenshot to the model** checked, the frontend passes that PNG to `solve` as `images`; the backend attaches it to the user message for Ollama.

**Crop a question** and the capture hotkey call `capture_region`. The shell captures the whole display that shows the study window, opens the `region` overlay window on it, and waits. The overlay fetches the frozen image with `region_image` and reports the dragged box (in image pixels) or a cancel with `region_done`. Closing the overlay any other way also counts as a cancel. The shell then crops the stored image and continues from step 3.

Captured images live in memory only: the shell drops the full-display copy when the selection ends, and the frontend drops its PNG on **Discard**, **New question** or quit.

## Backend Methods

| Method | Parameters | Result |
| :---- | :---- | :---- |
| `health` | none | Ollama state and version, hardware, installed chat models, chosen model and reason, GPU share, editable settings |
| `solve` | `stream_id`, `question`, `context`, `history`, `model`, `images` (optional, at most one base64 PNG) | Answer text, model, seconds, first-token seconds, tokens, tokens per second, stop reason, GPU share; or `{"cancelled": true}` |
| `council` | `stream_id`, `model`, `question`, `context`, `images`, `doc`, `first_answer` | Experts with their answers and final lines, comparison, checks with status, verdict, `agree` (true, false or null), confidence and reason; events with `event: "council"` stream the second solver and judge |
| `cancel` | `stream_id` | `{"cancelled": true}` if a matching generation was running |
| `settings.set` | Any of `model`, `think`, `hotkey`, `capture_hotkey`, `timeout_s`, `num_ctx` | The saved settings |
| `solutions.save` | `question`, `context`, `answer`, `model`, `source`, `starred` (optional) | New row ID. The sidebar calls this for every finished answer (History) |
| `solutions.list` | `query` (optional) | Matching saved solutions, newest first or by search rank |
| `solutions.delete` | `id` | Whether a row was deleted |

Errors come back as a message string, which the frontend shows as is.

The shell's own commands, called directly by the frontend, are `backend_call`, `capture_window`, `capture_region`, `region_image`, `region_done`, `import_documents`, `cancel_import`, `export_notes`, `backup_data`, `restore_data` and `open_workspace`.

The frontend can also call `solutions.star`, `solutions.clear_history`, `solutions.update`, `documents.list`, `documents.page`, `documents.search`, `documents.delete`, `notes.list`, `notes.save`, `notes.delete` and `search.all` through `backend_call`. The methods that take a file path (`documents.import`, `documents.set_page_text`, `notes.export`, `backup.create`, `backup.restore`) are called only by `files.rs`, after a native dialog; `backend_call` refuses them.

### Document Questions and Citations

1. **Ask in sidebar** in the workspace sends the document, page range and question to the sidebar (a Tauri event). `solve` receives `doc: {id, first, last}`.
2. The backend collects passages (about 1,000 characters each) from those pages. If they total 8,000 characters or less, all are used; otherwise the passages that best match the question's words in SQLite full-text search are used, best first, until the budget is reached.
3. Each passage is labelled `[S1]`, `[S2]` with its document title and page, and the model is told to cite only those labels.
4. After the answer, the backend lists the labels the answer cites and any cited label that was never given. The sidebar shows every source with an **Open** link and a warning for invented labels.

## Trust Boundaries

| Boundary | What crosses | How it is limited | Enforced in |
| :---- | :---- | :---- | :---- |
| Files to app | Files the user picks in a native dialog | Paths come only from the dialog in Rust; the frontend cannot pass a path. Imports are checked for type by content, size and page count, and copied into `library\` under their SHA-256 name; later reads use only that name. PDFs are read with PDFium, which does not run scripts. Restores accept only `manifest.json`, `study.db` and `library/<sha256>.<ext>` entries, check the database's integrity and version, and save the current data first | `files.rs`; `check_file`, `stored_path` in `library.py`; `check_backup`, `restore_backup` in `transfer.py` |
| Frontend to shell | Method name and JSON parameters; capture requests | `backend_call` forwards only the seven methods above; the capture commands take no parameters except the region box; no shell, file-system or HTTP plugin is enabled | `METHODS` and `generate_handler!` in `src-tauri/src/lib.rs`; `src-tauri/capabilities/default.json` |
| Screen to app | Pixels of one window or a user-drawn region | Captured only on a button press or the capture hotkey; the sidebar hides itself during the copy; the region overlay shows a "Screen capture in progress" banner with **Cancel**; images are never written to disk; no input is sent to the captured application | `capture_window`, `capture_region` in `lib.rs`; `capture.rs` |
| Model output to SymPy | Two final-answer strings | `to_math` keeps only digits, operators, parentheses and a short list of names (x, y, z, a, b, c, n, t, k, sqrt, sin, cos, tan, log, ln, exp, pi, e), at most 120 characters, two powers and 6-digit numbers; anything else is never parsed. The comparison runs in a separate `python -I` process that is killed after 5 seconds | `to_math`, `sympy_equal` in `council.py`; `mathcheck.py` |
| Image to model | One PNG per question | Sent only when **Send screenshot to the model** is checked; the backend accepts at most one base64 PNG under 16,000,000 characters and refuses it for a model without vision | `check_images` in `solver.py`; `h_solve` in `server.py` |
| Shell to backend | JSON lines over a pipe | No network port is opened; the backend runs the same allowlist and validates every parameter | `HANDLERS` in `server.py` |
| Backend to Ollama | Prompts and answers over HTTP | Only `http` URLs on a loopback address are accepted, from the default or `config.json`; cloud models are dropped from the model list and `solve` refuses any model not on it | `is_loopback_url` in `config.py`; `is_cloud_model` in `ollama_client.py`; `h_solve` in `server.py` |
| Model output to screen | Markdown with math | Rendered without raw HTML; links are shown as text and images are dropped; the content security policy blocks remote scripts, styles, fonts and connections | `Answer.tsx`; `csp` in `src-tauri/tauri.conf.json` |
| Source text to model | Pasted study material | Wrapped in `<source>` tags; the system prompt says to treat it only as data. This reduces but does not prevent prompt injection | `build_messages` in `solver.py` |
| Search text to database | Words typed in the search box | Each word is quoted before it reaches SQLite full-text search; all queries use parameters | `list_solutions` in `store.py` |

No code path runs commands, code or scripts from questions, source text or model output.

### Network Activity

At run time the only network connection is from the backend to Ollama on `127.0.0.1`. The frontend makes no requests; its production build was searched for remote URLs on 2026-10-20 and contained only XML namespace names and URLs inside error messages.

Network use outside normal operation:

- `npm install` and the first `cargo` build download packages from the npm registry and crates.io.
- `ollama pull` downloads models. The app never starts a download.
- Microsoft Edge WebView2 and Ollama have their own update mechanisms, which this app does not control.

## Decisions

| Decision | Reason | Trade-off | Alternatives Considered |
| :---- | :---- | :---- | :---- |
| Backend over stdin/stdout, started by the shell | Opens no port, so other programs and web pages cannot reach it | One extra process; the shell must relay streaming events | Local HTTP server with a token |
| Python standard library only for Stage B | Nothing to install for the core app; SQLite with FTS5 ships with Python 3.14 | The HTTP client is hand-written | `httpx`, `requests` |
| Ollama client adapted from the author's `local-ai-assistant` project | Already handles loopback checks, streaming and cancel | Two copies to maintain | Writing a new client |
| Automatic model choice by RAM, overridable per machine | The same build picks a model that fits the laptop or the desktop | RAM is a rough guide; actual speed depends on the GPU | Fixed model name |
| GPU use read from Ollama's `/api/ps` after loading | Shows what actually happened instead of guessing from the GPU name | Unknown until a model has been loaded | Checking driver or GPU vendor |
| `think` off by default | On the laptop CPU, thinking multiplies answer time | Lower accuracy on hard problems | Thinking always on |
| Capture and OCR in the Tauri shell with Windows OCR | Built into Windows 10 and 11, nothing to install; the `windows` crate was already in the dependency tree | English OCR quality only; math notation is lost; Windows-only | Tesseract (separate install), Python `winrt` packages |
| Capture the target window, not the desktop | Smaller, more relevant images and less private data | Overlapping windows appear in the capture | Whole-monitor capture, `PrintWindow` (can read hidden content, which the project rules out) |
| Region selection on a frozen screenshot | The selection matches exactly what was captured, and works the same at any display scaling | Covers one display per selection | Transparent overlay over the live screen |
| Model image capped at 1280 pixels | Keeps image processing on the CPU within minutes | Very small text may become unreadable to the model | Full-resolution images |
| Window position saved by `tauri-plugin-window-state` | Handles mixed DPI and multiple monitors | Only position and size are saved, not visibility | Saving coordinates manually |

## Failure Modes

| Failure | What the user sees | Data |
| :---- | :---- | :---- |
| Ollama not running or not installed | Red status, a message and a **Retry** button; **Solve** is disabled | Unchanged |
| Model not installed | `The model <name> is not installed in Ollama.` | Unchanged |
| Not enough memory | `Not enough memory to run <model>. …` with Ollama's message | Unchanged |
| No output for `timeout_s` seconds | `Ollama sent nothing for <n> seconds (timeout)` | Unchanged |
| Backend process exits | Waiting calls fail with `The Python backend stopped. Try again to restart it.`; the next call starts a new backend | Saved solutions are unaffected (SQLite transactions) |
| No window found to capture | `No window to read was found. Click the window with your question, then press Read screen or the capture hotkey.` | No capture is made |
| Windows OCR unavailable | `Windows OCR failed: … Check that a Windows language pack with OCR is installed.` | No capture is kept |
| No text, small text, text at an edge | Warnings on the capture card; the capture is still usable | Unchanged |
| Region selection cancelled | The sidebar returns with no new capture | The previous capture, if any, is kept |
| Image sent to a model without vision | `The model <name> cannot read images. …` | Unchanged |
| Unsupported, empty, oversized, damaged or password-protected file | A message per file under the import button, for example `<name>: the PDF is password-protected. Remove the password, then import it again.` | Nothing is imported for that file |
| Answer cites a passage it was not given | `The answer cites [S7], which the model was never given. Treat those claims as unsupported.` | Unchanged |
| Backup file is not valid | For example `The backup contains an unexpected file (…). Nothing was restored.` | Current data unchanged |
| Database from a newer app version | `The database was created by a newer version of the app.` | Not modified |
