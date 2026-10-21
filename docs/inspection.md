# Hardware Inspection: Local Study Assistant

This page records what was actually detected on each target computer and the compatibility decisions that follow from it. A computer listed as "not inspected" has not been checked by running anything on it; its row repeats the owner's stated baseline only.

## Target Computers

| Field | Laptop | Desktop |
| :---- | :---- | :---- |
| Inspected | Yes, 2026-10-20 | Not inspected (not reachable from the development session) |
| OS | Windows 11 Pro, build 26200 | Stated: Windows 10 Home, build 19045 |
| CPU | Intel Core i7-10510U, 4 cores / 8 threads | Stated: AMD Ryzen 5 3600, 6 cores / 12 threads |
| RAM | 15.8 GB usable | Stated: 32 GB |
| GPU | Intel UHD Graphics, driver 30.0.101.1122 | Stated: AMD Radeon RX 5600 XT, 6 GB |
| Free disk | C: 61 GB, D: 931 GB | Stated: about 466 GB SSD and 932 GB HDD in total |
| Displays | One display, 1536 × 864 logical pixels (scaled) | Stated: one 2560 × 1440 and two 1920 × 1080 monitors |

## Installed Software on the Laptop

| Tool | Version | Use in this project |
| :---- | :---- | :---- |
| Node.js | 24.21.0 | Frontend build |
| npm | 11.19.0 | Frontend dependencies |
| Rust (cargo, rustc) | 1.99.0 | Tauri shell |
| Python | 3.14.7, SQLite 3.50.4 with FTS5 | Backend, storage, search |
| Ollama | 0.40.6 | Local inference |
| Git | 2.55.0 | Version control |
| Tesseract | Not installed | See [OCR Engine Choice](#ocr-engine-choice) |

Installed Ollama models, as reported by `ollama` `/api/tags` and `/api/show`:

| Model | Size | Capabilities |
| :---- | :---- | :---- |
| `qwen3.5:4b-q4_K_M` | 3.1 GB | completion, vision, tools, thinking |
| `huihui_ai/qwen3.5-abliterated:9b-q4_K` | 6.1 GB | completion, vision, tools, thinking |
| `GFalcon-UA/dolphin3-r1-mistral:latest` | 12.6 GB | not checked |

## Compatibility Findings

- **Rust builds work.** An earlier project on this laptop was blocked by Smart App Control (linker error LNK1104). On 2026-10-20 a test `cargo run` succeeded and the Smart App Control policy state is off, so Tauri can be built here.
- **No Python libraries are installed globally.** The backend for the sidebar and text solver uses only the Python standard library. Later stages (PDF, SymPy) install their packages into a project virtual environment. OCR uses the Windows engine through Rust and needs no Python package.
- **GPU acceleration on the laptop is not assumed.** The Intel UHD GPU has no supported Ollama backend that has been tested here. The app reads the share of the loaded model that sits in GPU memory from Ollama's `/api/ps` and shows it, so CPU-only inference is visible rather than guessed.
- **AMD GPU acceleration on the desktop is untested.** It stays unconfirmed until the desktop is inspected with the installed Ollama version and driver.

## OCR Engine Choice

Tesseract is not installed. Windows 10 and 11 include a built-in OCR engine (`Windows.Media.Ocr`) that needs no installation; on the laptop it reports `en-US` as its only recognizer language and a maximum image size of 10,000 pixels. Stage C uses it. It read ordinary printed text without errors in testing but lost math notation, so equations go to the vision model (see [Benchmark Results](benchmarks.md#screen-reading-laptop-2026-10-20)). Tesseract was not needed.

## Benchmarks

See [Benchmark Results](benchmarks.md).
