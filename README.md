# Local Study Assistant

A study sidebar for Windows that stays beside your browser, PDF reader or slides and answers coursework questions step by step with a model running on your own computer. It is built for one desktop PC (AMD Ryzen 5 3600, 32 GB RAM, Radeon RX 5600 XT, three monitors); development and testing so far happened on a laptop. It is a Tauri 2 desktop shell with a React sidebar and a Python backend that talks to Ollama. All inference is local: there are no accounts, API keys, paid services or cloud fallbacks.

## Status

Early development. Stages A (inspection), B (sidebar and text solver), C (screen reading) and D (documents and notes) are built. Stage D is covered by automated tests, but the import-and-ask flow has not been checked by hand in the running app yet. A Solvely-style interface (edge buttons, one-click solve, Final Answer first) and an optional Double-check (AI Council) are built. Nothing has been run on the target desktop yet. Flashcards and quizzes are not built yet. See [Feature Status](docs/feature-status.md).

## Requirements

Versions used during development (Windows 11, 2026-10-20):

| Tool | Version | Needed for |
| :---- | :---- | :---- |
| Windows | 10 or 11, 64-bit | Running the app |
| Node.js | 24.21.0 | Building the frontend |
| Rust | 1.99.0 (MSVC toolchain) | Building the Tauri shell |
| Python | 3.14.7 | The backend; `pypdfium2` 5.14.0 (PDFs) and `sympy` 1.14.0 (Double-check) in `backend/.venv` |
| Ollama | 0.40.6 | Local inference |
| Microsoft Edge WebView2 Runtime | Included with Windows 11 | Rendering the sidebar |

You also need one local chat model in Ollama. The app picks one automatically (see [Model Selection](#model-selection)); `qwen3.5:4b` is the default for machines with 8 to 24 GB of RAM.

## Setup

Run these in PowerShell from the repository root.

1. Install the frontend dependencies (downloads packages from the npm registry):

   ```powershell
   npm install
   ```

2. Create the backend's virtual environment and install `pypdfium2` and `sympy` (downloads from PyPI):

   ```powershell
   npm run setup:backend
   ```

   The app runs the backend with `backend\.venv\Scripts\python.exe` when it exists, and with `python` from `PATH` otherwise. Without `pypdfium2`, PDF import fails; without `sympy`, Double-check reports the SymPy comparison as failed.

3. Download a model if you don't have one (about 3 GB; the app itself never downloads models):

   ```powershell
   ollama pull qwen3.5:4b
   ```

4. Make sure Ollama is running (it starts from the Start menu and sits in the system tray).

5. Start the app in development mode. The first run compiles the Rust shell, which takes several minutes:

   ```powershell
   npm run app:dev
   ```

The sidebar opens in the top-left corner. Close it with the **×** button; that also stops the dev server and the Python backend.

## Usage

### Solve a Question on Your Screen

The workflow follows the Solvely browser extension's: buttons on the screen edge, one click to capture and solve, and the final answer first. The implementation is this project's own.

1. Open the page, PDF or slide with the question.
2. Use one of the edge buttons on the right side of the screen that shows the sidebar:
   - **S** (Solve this page) captures the window you are on and solves it.
   - The scissors button (Crop a question) shows a frozen, dimmed copy of that display; drag a box around the question. **Esc**, right-click or **Cancel** stops without capturing.
   - The tab below them opens or hides the sidebar.

   The same actions are in the sidebar's bottom bar (crop icon, **Solve this page**), and `Ctrl+Alt+Q` starts a crop from any app.
3. The capture appears in a **Solve** card in the sidebar and is solved at once. The answer shows **Final Answer** first, then **Explanation** with numbered, titled steps. If the model's reply has no `Answer:` line, the reply is shown as written.
4. The bar above the question box names the current capture. **Edit text** shows what Windows OCR read; correct misread symbols and ask again. **Send the screenshot to the model** (on for vision models) lets the model read equations and diagrams itself and makes answers slower. Warnings appear there when text touches an edge (it may be cut off), is very small or is missing. **✕** forgets the capture.
5. To check the extracted text before anything is solved, turn off **Solve immediately after a capture** in **Settings**.

Captures are kept in memory only and are never written to disk; History stores the extracted text and the source label, not the image.

### Double-Check an Answer (AI Council)

**Double-check** under an answer asks the same local model to act as a small council:

1. **Independent Solver** solves the question again without seeing the first answer.
2. **SymPy comparison** checks whether the two final answers are mathematically equal, when both are plain math (numbers, fractions, roots, simple expressions). Words, units and choice letters are compared as text instead, and the panel says SymPy was not available.
3. **Final Judge** runs only if the answers disagree or could not be compared. It reviews both solutions and gives its own answer.

The panel shows whether the solvers agree, a confidence level and every check with its status (ran, not available, skipped or failed). Each expert's full reasoning can be expanded.

| Confidence | Meaning |
| :---- | :---- |
| High | Both solutions agree and SymPy confirmed the final answers are equal. The steps themselves were not machine-checked |
| Medium | Both final answers read the same, but no tool checked the math |
| Low | The solutions disagreed (the judge's answer is shown) or could not be compared |

Double-check runs the model one or two more times, so it takes two to three times as long as the first answer.

### Study With Documents and Notes

Press the workspace button (four squares) in the sidebar header to open the Study Workspace window.

1. **Library → Import PDF or image…** opens a file picker. PDF, PNG and JPEG files are copied into the app's data folder. Pages without a text layer (scans, photos) are read with Windows OCR; **Stop OCR** stops after the current page.
2. Pick a document to see its pages. Use the arrows or page box to move, **Search this document** to jump to matching pages, and **Extracted text** to see what was extracted and how (PDF text layer or OCR).
3. Under **Ask about this document**, choose **This page**, a page range or **Whole document**, type a question and press **Ask in sidebar** (or **Summarize**). The answer appears in the sidebar with numbered sources like [S1]; **Open** next to a source shows that page. If the answer cites a source the model was never given, the sidebar says so.
4. **Notes** holds notes with a subject, course and tags, linked to a document page if you want. Notes are written in Markdown. **Export list…** writes the notes shown to one Markdown file. **Save as note** under any sidebar answer creates a note from it.
5. **Search** looks through document pages, notes and saved solutions at once.
6. **Backup** saves everything (documents, notes, solutions) to one .zip file and restores from one; see [Data and Privacy](#data-and-privacy).

### Ask a Typed Question

1. Type or paste a question in **Ask me any questions** and press **Enter** or the send button (**Shift+Enter** adds a new line).
2. To give source material, press the page icon in the bottom bar and paste it. The model is told to treat it as data, not instructions.
3. The answer streams in. The send button turns into a stop button while it runs; the partial answer stays if you stop.
4. Under a finished answer: **Copy**, **☆ Star** (keep it in History), **Save as note**, **Double-check**, and follow-up buttons about the same problem. **New Chat** clears the conversation and source text.
5. Every finished answer goes to **History** (the clock button in the header) automatically. History searches, edits, stars and deletes answers; **★ Starred** shows only starred ones. **Clear history** deletes every answer that is not starred, after a confirmation.

Every answer is marked **Unverified** unless a Double-check says otherwise: no local tool checks the steps. The footer shows the model, total time, tokens per second and whether the model ran on the CPU or GPU.

### Sidebar Controls

| Control | Action |
| :---- | :---- |
| Drag the title bar | Move the sidebar to any position or monitor |
| Drag a window edge | Resize |
| Clock, four squares, gear | History, workspace, Settings |
| Sun or moon button | Switch between dark (default) and light mode; the workspace follows |
| Pin button | Keep the sidebar above other windows (on by default) |
| Chevron button | Collapse to the title bar and back; the conversation is kept |
| Minus button | Hide the sidebar; the hotkey or the edge tab shows it again |
| `Ctrl+Shift+Space` | Show or hide the sidebar from any app (change it in **Settings**) |
| `Ctrl+Alt+Q` | Start **Crop a question** from any app (change it in **Settings**) |

**Settings** also turns the edge buttons and **Solve immediately after a capture** on or off. The edge buttons appear on the display that shows the sidebar when the app starts.

Position and size are restored on the next start.

## Configuration

Settings are per computer and live in `%LOCALAPPDATA%\LocalStudyAssistant\config.json`. The **Settings** tab edits the first six; the others can only be changed in the file.

| Setting | Default | Description |
| :---- | :---- | :---- |
| `model` | `""` | Model name. Empty means automatic selection |
| `think` | `false` | Let the model reason before answering. More accurate, much slower without a GPU |
| `hotkey` | `Ctrl+Shift+Space` | Global show/hide hotkey |
| `capture_hotkey` | `Ctrl+Alt+Q` | Global hotkey that starts **Crop a question** |
| `timeout_s` | `300` | Seconds to wait for the next piece of output from Ollama before giving up |
| `num_ctx` | `8192` | Context window passed to Ollama, in tokens |
| `ollama_url` | `http://127.0.0.1:11434` | Ollama address. Only loopback addresses are accepted |
| `model_preferences` | See below | Ordered list of preferred models with the minimum RAM for each |

### Model Selection

When `model` is empty, the app uses the first entry in `model_preferences` that is installed and fits the computer's RAM:

| Model Prefix | Minimum RAM |
| :---- | :---- |
| `qwen3.5:9b` | 24 GB |
| `qwen3.5:4b` | 8 GB |
| `qwen3.5:2b` | 4 GB |

A name matches by prefix, so `qwen3.5:4b` matches `qwen3.5:4b-q4_K_M`. If none is installed, the first installed chat model is used. Ollama cloud models are never listed or used.

## Testing

| Command | Covers |
| :---- | :---- |
| `npm run test:backend` | Runs with `backend/.venv` (PDF and SymPy tests are skipped without `pypdfium2` and `sympy`). Double-check: final-answer and choice extraction, reducing answers to plain math, refusing anything that is not plain math, real SymPy comparisons, the council flow with scripted answers (judge skipped on agreement, run on disagreement, second solver never sees the first answer). Library: text and scanned PDF import, image import, duplicate files, encrypted, damaged, empty, oversized and unsupported files, page rendering, document search, passage retrieval, page-range checks, citation checking, document deletion. Notes: create, edit, filter, search, delete, Markdown export. Backup: round trip, unsafe or foreign zip files refused with data kept, newer schema refused. Python backend: settings validation, loopback-only Ollama URL, cloud-model filtering, model choice, prompt building, image validation, database migrations, storage and search, and the stdin/stdout protocol against a fake Ollama server (streaming, cancel, out-of-memory, Ollama not running, image refused for a text-only model, unknown methods refused) |
| `npm test` | Frontend: the Double-check panel (disagreement, unknown agreement, SymPy not available), step numbering, splitting answers into final answer and explanation, math rendering, model links/images/HTML not rendered as live elements, run summary text, region-selection coordinates |
| `cargo test` (in `src-tauri`) | The bridge's method allowlist; capture cropping, scaling, PNG encoding and OCR warnings; real Windows OCR on [tests/fixtures/question.png](tests/fixtures/question.png) |
| `npm run build` | TypeScript type check and production build |
| `python bench.py` (in `backend`) | Runs the [evaluation set](evals/questions.json) against the real model and prints timings. Takes several minutes on a CPU |

The sidebar itself (pin, hotkeys, collapse, drag, restored position, Stop, window capture, region selection and cancel) was checked by hand on the laptop before the Solvely-style redesign. After the redesign, the sidebar and edge buttons were checked by screenshots of the running app and in a browser preview with a simulated backend; clicking the edge buttons was not tested by hand. There are no automated UI tests. Results are in [Benchmark Results](docs/benchmarks.md).

## Project Layout

| Path | Contents |
| :---- | :---- |
| `src/` | React sidebar: `App.tsx` (header, views, hotkeys, edge-button events), `Solve.tsx`, `Council.tsx` (Double-check panel), `History.tsx`, `SettingsPanel.tsx`, `Answer.tsx` (answer card), `theme.ts`, `prefs.ts`; `Dock.tsx` (edge buttons); `RegionSelect.tsx` (region overlay); `Workspace.tsx`, `Library.tsx`, `Notes.tsx` (workspace window) |
| `src-tauri/` | Tauri shell: the bridge to the Python backend (`src/lib.rs`), screen capture with Windows OCR (`src/capture.rs`), file dialogs, import, export and backup (`src/files.rs`) |
| `backend/study_backend/` | Python backend: protocol server, Ollama client, model manager, solver prompt, Double-check (`council.py`, `mathcheck.py`), SQLite store, library, backup, hardware detection |
| `backend/tests/` | Backend tests |
| `scripts/py.mjs` | Runs the backend's virtual-environment Python for the npm scripts |
| `tests/` | Frontend tests; `fixtures/` holds the test pages, the OCR test image and test PDFs (text, scanned, password-protected, damaged) |
| `evals/` | Evaluation questions with expected answers |
| `docs/` | Architecture, inspection, benchmarks, feature status, dependencies |

## Data and Privacy

- Saved solutions, notes and extracted document text are stored in `%LOCALAPPDATA%\LocalStudyAssistant\study.db`. Imported files are copied to `library\` in the same folder. Restoring a backup first saves the current data to `backups\`.
- Backups contain the database and the library files, not settings. Restoring replaces all study data; it does not merge.
- Every finished answer is stored in History (question, source text, answer, model). **Clear history** removes the unstarred ones. The conversation thread itself is kept in memory only.
- The light/dark choice is stored in the app's browser storage on this computer.
- The screen is captured only when you press **Crop a question**, **Read whole window** or the capture hotkey. There is no background capture. Screenshots stay in memory, go only to the local model, and are never written to disk.
- The backend log (`backend.log` in the same folder) records method timings and errors, not questions or answers.
- Nothing leaves the computer at run time. Network use happens only during setup (`npm install`, `cargo` crate downloads, `ollama pull`). Details are in [Architecture](docs/architecture.md#trust-boundaries).

To remove all stored data, quit the app and delete `%LOCALAPPDATA%\LocalStudyAssistant`.

## Troubleshooting

| Message | Cause | Fix |
| :---- | :---- | :---- |
| `Ollama is installed but not running.` | The Ollama service is stopped | Start Ollama from the Start menu, then press **Retry** |
| `Ollama is not installed.` | No `ollama.exe` found | Install Ollama from the official download page, then press **Retry** |
| `No local model is installed. Run: ollama pull qwen3.5:4b` | Ollama has no chat model | Run the command shown |
| `Not enough memory to run <model>. …` | Free RAM is lower than the model needs | Close other programs or pick a smaller model in **Settings** |
| `Ollama sent nothing for 300 seconds (timeout)` | The model is loading or generating very slowly | Wait and retry, or raise the timeout in **Settings** |
| `The hotkey … could not be registered` | Another app uses the same key combination | Choose another hotkey in **Settings** |
| `No window to read was found. …` | The sidebar had focus and no other window was behind it, or the window is minimised | Click the window with the question, then press the capture hotkey |
| `Windows OCR failed: … Check that a Windows language pack with OCR is installed.` | No OCR language is installed for your Windows display language | Add a language with OCR support in Windows **Settings → Time & language → Language & region** |
| `… cannot read images. Turn off "Send screenshot" …` | The selected model has no vision support | Clear **Send screenshot to the model**, or choose a vision model in **Settings** |
| `Could not start the Python backend (python): …` | `python` is not on `PATH` | Install Python, or set `STUDY_ASSISTANT_PYTHON` to the full path of `python.exe` |

## Known Limitations

- The target desktop has not been inspected or tested. Answer speed on its Radeon RX 5600 XT, multi-monitor placement and the edge buttons on its displays are untested. Getting an answer in about 8 seconds depends on GPU acceleration there.
- On the development laptop the model runs on the CPU only, at 3 to 5 tokens per second, so an answer takes about 75 to 165 seconds (see [Benchmark Results](docs/benchmarks.md)). The laptop is not a target.
- With a screenshot attached, an answer took 147 to 269 seconds on the laptop.
- Windows OCR reads ordinary text well but loses math notation (integral signs, limits, fraction bars, "≠"). Use the screenshot option, or correct the extracted text by hand.
- A capture shows what is on screen in the window's area. If another window overlaps it, that window appears in the capture. Content that is scrolled off or hidden is never captured.
- **Crop a question** opens on the display that shows your study window, and covers one display at a time.
- Stage D was checked with automated tests only. Importing through the file dialog, OCR of scanned pages, and asking about a document from the workspace have not been exercised by hand in the running app.
- Questions about a long document send only the passages whose words best match the question (keyword search, up to about 8,000 characters). A passage that answers the question in different words can be missed.
- Citations are checked only for being one of the passages given to the model, not for whether the passage supports the claim.
- PDF import is limited to 200 MB and 2,000 pages; images to 50 MB. Password-protected PDFs must be unlocked first.
- Double-check uses the same model for every expert, so it can repeat the same mistake twice; agreement raises confidence but is not proof. SymPy compares only final answers, not steps.
- Answers are not verified by any tool. They can be wrong.
- There is no installer yet. The app runs from source with `npm run app:dev`, and a release build would still look for the backend in the source folder.
- Two copies of the app can be started at once; they share one database.

## Further Documentation

- [Architecture](docs/architecture.md): components, data flow, trust boundaries, decisions.
- [Feature Status](docs/feature-status.md): what is done, partial and planned.
- [Hardware Inspection](docs/inspection.md): detected hardware and compatibility findings.
- [Benchmark Results](docs/benchmarks.md): timings and evaluation results.
- [Dependencies](docs/dependencies.md): third-party packages and licenses.

## License

No license has been chosen yet. All rights reserved until one is added.
