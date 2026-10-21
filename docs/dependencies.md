# Dependencies: Local Study Assistant

Direct third-party dependencies, with the versions installed on 2026-10-20 and the license each package declares in its own metadata (`package.json` or `cargo metadata`). Transitive dependencies are not listed. All licenses below are permissive.

## Runtime

| Package | Version | License | Purpose |
| :---- | :---- | :---- | :---- |
| `tauri` (crate) | 2.12.4 | Apache-2.0 OR MIT | Desktop shell and window |
| `tauri-plugin-global-shortcut` (crate and npm) | 2.4.1 | Apache-2.0 OR MIT | Show/hide hotkey |
| `tauri-plugin-window-state` (crate) | 2.5.0 | Apache-2.0 OR MIT | Restores window position and size |
| `serde_json` (crate) | 1.0.154 | MIT OR Apache-2.0 | JSON for the backend bridge |
| `tokio` (crate) | 1.54.0 | MIT | One-shot channels in the bridge |
| `windows` (crate) | 0.62.2 | MIT OR Apache-2.0 | Screen capture (GDI), window lookup, Windows OCR. Already used by Tauri |
| `image` (crate, PNG and JPEG only) | 0.25.10 | MIT OR Apache-2.0 | Scaling captures, encoding PNG, decoding imported images for OCR |
| `base64` (crate) | 0.22.1 | MIT OR Apache-2.0 | Encoding captures for the frontend and the model |
| `tauri-plugin-dialog` (crate) | 2.8.3 | Apache-2.0 OR MIT | Native open and save dialogs, used only from Rust |
| `serde` (crate) | 1.0.229 | MIT OR Apache-2.0 | Capture results and region boxes passed to and from the frontend |
| `@tauri-apps/api` | 2.12.4 | Apache-2.0 OR MIT | Frontend calls into the shell |
| `react`, `react-dom` | 19.3.1 | MIT | UI |
| `react-markdown` | 10.1.0 | MIT | Renders answers as Markdown without raw HTML |
| `remark-gfm` | 4.0.1 | MIT | Tables and lists in answers |
| `remark-math`, `rehype-katex` | 6.0.0, 7.0.1 | MIT | Math in answers |
| `katex` | 0.19.0 | MIT | Math rendering, fonts bundled locally |

`katex` is pinned to 0.19 and forced on the math plugins with an npm `overrides` entry, because 0.16 is affected by advisory GHSA-238p-pmpm-9mq7. `npm audit` reported 0 vulnerabilities after the change.

The Python backend uses the standard library plus `pypdfium2` 5.14.0 (BSD-3-Clause or Apache-2.0; it bundles the PDFium library) and `sympy` 1.14.0 (BSD, with its dependency `mpmath` 1.3.0, BSD), pinned in `backend/requirements.txt`. PyMuPDF was not used because it is licensed under AGPL-3.0, which would apply to the whole app if it were ever distributed. `pypdf` was used once, outside the project, to create the password-protected test PDF; it is not a dependency.

## Development Only

| Package | Version | License |
| :---- | :---- | :---- |
| `@tauri-apps/cli` | 2.12.3 | Apache-2.0 OR MIT |
| `tauri-build` (crate) | 2.7.3 | Apache-2.0 OR MIT |
| `vite` | 8.3.4 | MIT |
| `@vitejs/plugin-react` | 6.1.2 | MIT |
| `typescript` | 5.9.3 | Apache-2.0 |
| `vitest` | 5.0.4 | MIT |
| `jsdom` | 30.1.2 | MIT |
| `@testing-library/react` | 16.3.3 | MIT |

## External Programs

| Program | Used for | Notes |
| :---- | :---- | :---- |
| Ollama | Local inference | Installed separately; MIT licensed |
| Model weights (`qwen3.5:4b`) | Answers | Downloaded by you with `ollama pull`; check the model's license on its Ollama page |
| Microsoft Edge WebView2 | Renders the sidebar | Part of Windows 11 |
