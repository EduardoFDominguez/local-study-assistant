# Feature Status: Local Study Assistant

Status of each part of the project plan as of 2026-10-20. **Done** means implemented and checked on the laptop. **Partial** means part of it works; the gap is stated. **Planned** means not started.

## Stages

| Stage | Status | Notes |
| :---- | :---- | :---- |
| A. Inspect and plan | Partial | Laptop inspected ([Hardware Inspection](inspection.md)). Desktop not reachable, not inspected |
| B. Core application | Done | Sidebar, backend, SQLite, Ollama integration, health checks, text solver |
| C. Screen reading | Done | Checked on the laptop with a browser page; PDFs, multiple monitors and other scaling settings not tested yet |
| D. Documents and notes | Partial | Built and covered by automated tests; the import-and-ask flow has not been checked by hand in the running app |
| E. Flashcards and quizzes | Planned | |
| F. Optimize both computers | Planned | Laptop baseline measured ([Benchmark Results](benchmarks.md)) |
| G. Package and validate | Planned | No installer yet |

## Sidebar

| Feature | Status | Notes |
| :---- | :---- | :---- |
| Header with app name, model status, pin control | Done | |
| Stay on top, toggle | Done | Checked by hand |
| Resize, collapse, move | Done | Collapse keeps the conversation |
| Remember size and position | Done | Checked by quitting and restarting |
| Global show/hide hotkey, configurable | Done | Default `Ctrl+Shift+Space` |
| Question input, streamed answer with math and numbered steps | Done | |
| Follow-up questions | Done | Free text plus three fixed follow-up buttons |
| Copy answer, save solution | Done | Replaced by automatic History with stars |
| Answer-first card with step-by-step cards | Done | Checked in a browser preview with a simulated backend and by unit tests; not yet seen with a live model answer in the app |
| Crop a question as the main action | Done | The capture hotkey now starts a crop |
| Light theme with dark toggle | Done | Shared by the sidebar and workspace |
| History: every answer kept, stars, clear unstarred | Done | Existing saved solutions were migrated as starred |
| Solvely-style layout: dark default, Final Answer and titled steps, Solve card with the capture, bottom bar, header icons | Done | Seen in screenshots of the running app; no live answer in the new layout yet |
| Edge buttons: Solve this page, Crop, open sidebar | Partial | Shown on the sidebar's display, never take focus; clicking them was not tested by hand |
| Solve immediately after a capture (setting) | Done | On by default |
| Double-check (AI Council): independent solver, SymPy comparison, judge on disagreement, confidence, checks, expandable experts | Done | Tested with scripted answers and real SymPy; see [Benchmark Results](benchmarks.md) for a real run |
| Fast, Balanced and Thorough council modes | Planned | One Double-check mode for now |
| Desktop as the target | Partial | Not inspected or tested yet |
| New question | Done | |
| Collapsible source/context section | Done | Holds pasted text or the editable OCR text |
| Multi-monitor placement and mixed scaling | Partial | Uses the window-state plugin; tested only on the laptop's single 125% display |
| Laptop and desktop layouts | Partial | Layout widens above 560 px; not checked on the desktop |
| Read current screen, select region | Done | See [Screen Reading](#screen-reading) |
| Open full study workspace | Done | The four-squares button in the sidebar header opens the Study Workspace window |

## Screen Reading

| Feature | Status | Notes |
| :---- | :---- | :---- |
| Global capture hotkey, configurable | Done | Default `Ctrl+Alt+Q` |
| Capture the window being read, not the desktop | Done | Foreground window, or the window behind the sidebar |
| Region selection with cancel | Done | Frozen screenshot overlay; Esc, right-click or **Cancel** |
| Visible capture indicator | Done | Overlay banner during selection; capture card while a capture is held |
| OCR with Windows OCR | Done | Ordinary text read correctly in tests; math notation is lost |
| Vision-model processing of the screenshot | Done | Read an integral and a fraction correctly that OCR had garbled |
| Editable OCR text before solving | Done | |
| Warnings for no text, small text, text at an edge | Done | Heuristics on word boxes; Windows OCR gives no confidence scores |
| Extracted text kept apart from AI output | Done | Labelled "what OCR read, not an AI interpretation" |
| Answers tied to their capture | Done | Each turn and saved solution shows its source; follow-ups only use turns about the same capture |
| Screenshots never written to disk | Done | Saving a screenshot on request is not implemented |
| Off-screen part of a window | Partial | Clipped and reported; overlapping windows are not detected |
| Multi-monitor and mixed scaling | Partial | Code uses physical pixels and per-display placement; only tested on one 125% display |
| Direct browser-page extraction | Planned | Would be a separate, opt-in integration |

## Models and Solver

| Feature | Status | Notes |
| :---- | :---- | :---- |
| Detect Ollama installed and running | Done | |
| Detect installed models and capabilities | Done | Vision support decides whether a screenshot can be sent |
| Automatic model choice by RAM; model selector | Done | |
| Cloud models excluded, loopback-only Ollama | Done | Covered by tests |
| Progress (streaming) and cancel | Done | |
| Timeout, out-of-memory and missing-model errors | Done | Tested with a fake Ollama server |
| Step-by-step prompt that reports missing information | Done | Behavior depends on the model |
| Verification with SymPy | Planned | Every answer is labelled **Unverified** until then |
| GPU detection | Partial | Laptop: Ollama reports 0% on the GPU. AMD desktop untested |
| Image input to the vision model | Done | One PNG per question, at most 1280 pixels on the long side |

## Study Data

| Feature | Status | Notes |
| :---- | :---- | :---- |
| Saved solutions: save, list, full-text search, delete | Done | |
| SQLite migrations | Done | `PRAGMA user_version` |
| Saved solutions: edit | Done | |
| Notes: create, edit, search, delete; subject, course, tags; link to a document page | Done | Automated tests |
| Notes: Markdown export | Done | Automated tests; the save dialog was not exercised |
| PDF and image import, copied into the data folder | Done | Automated tests for the backend; dialog not exercised by hand |
| Text-layer extraction with OCR for pages without text | Partial | Text extraction and OCR are each tested; the import loop that joins them was not run in the app |
| Page previews, navigation, search within a document | Partial | Built; not checked by hand |
| Questions about a page, a range or the whole document | Partial | Retrieval and citation checks tested; not run against the model yet |
| Citations with document name and page; invented citations flagged | Done | A cited label must be one of the passages given to the model |
| Encrypted, damaged, oversized and unsupported files | Done | Refused with a message; tested |
| Search across pages, notes and solutions | Done | |
| Flashcards with spaced repetition, quizzes | Planned | Stage E |
| Backup, restore, export/import between computers | Done | One .zip; restore replaces (no merge) and saves the current data first; tested |
| Delete documents | Done | Removes the copied file and its text |
