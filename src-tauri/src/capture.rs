//! Screen capture and Windows OCR. Runs only when the user asks for a capture.
//!
//! Captures copy what is visible on screen (GDI BitBlt), so hidden or scrolled-off content is
//! never included. Images stay in memory; nothing here writes to disk.

use base64::Engine as _;
use image::{imageops, ImageBuffer, Rgba};
use serde::{Deserialize, Serialize};
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::WindowsAndMessaging::*;

/// Long side of the image sent to the model and shown as a preview.
// shortcut: fixed size; make it a per-machine setting if the desktop GPU handles larger images well.
pub const MODEL_MAX_SIDE: u32 = 1280;

/// A captured image in BGRA order, top row first.
pub struct Shot {
    pub w: u32,
    pub h: u32,
    pub bgra: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

pub struct Target {
    pub title: String,
    pub rect: Rect,
    pub hwnd: HWND,
}

#[derive(Serialize)]
pub struct Capture {
    pub source: String,
    pub width: u32,
    pub height: u32,
    /// PNG, base64, scaled to at most MODEL_MAX_SIDE.
    pub image_png: String,
    pub text: String,
    pub line_count: usize,
    pub warnings: Vec<String>,
}

fn rect_of(r: RECT) -> Rect {
    Rect { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }
}

/// The window the user is reading: the foreground window, or, when the sidebar itself has
/// focus, the next suitable window below it.
pub fn target_window() -> Option<Target> {
    unsafe {
        let own = GetCurrentProcessId();
        let mut h = GetForegroundWindow();
        for _ in 0..500 {
            if h.is_invalid() {
                return None;
            }
            if let Some(t) = suitable(h, own) {
                return Some(t);
            }
            h = GetWindow(h, GW_HWNDNEXT).unwrap_or_default();
        }
    }
    None
}

unsafe fn suitable(h: HWND, own_pid: u32) -> Option<Target> {
    if !IsWindowVisible(h).as_bool() || IsIconic(h).as_bool() {
        return None;
    }
    let mut pid = 0u32;
    GetWindowThreadProcessId(h, Some(&mut pid));
    if pid == own_pid {
        return None;
    }
    let mut cloaked = 0u32;
    let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as _, 4);
    if cloaked != 0 || (GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0) != 0 {
        return None;
    }
    let mut class = [0u16; 64];
    let n = GetClassNameW(h, &mut class) as usize;
    let class = String::from_utf16_lossy(&class[..n]);
    if ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"].contains(&class.as_str()) {
        return None;
    }
    let mut title = [0u16; 512];
    let n = GetWindowTextW(h, &mut title) as usize;
    if n == 0 {
        return None;
    }
    let mut r = RECT::default();
    if DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as _, size_of::<RECT>() as u32).is_err() {
        GetWindowRect(h, &mut r).ok()?;
    }
    let rect = rect_of(r);
    if rect.w < 200 || rect.h < 150 {
        return None;
    }
    Some(Target { title: String::from_utf16_lossy(&title[..n]), rect, hwnd: h })
}

/// The full rectangle of the display that shows `hwnd`, or the one under the cursor.
pub fn monitor_rect(hwnd: Option<HWND>) -> Rect {
    unsafe {
        let mon = match hwnd {
            Some(h) => MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST),
            None => {
                let mut p = POINT::default();
                let _ = GetCursorPos(&mut p);
                MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST)
            }
        };
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        let _ = GetMonitorInfoW(mon, &mut info);
        rect_of(info.rcMonitor)
    }
}

pub fn virtual_screen() -> Rect {
    unsafe {
        Rect {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            w: GetSystemMetrics(SM_CXVIRTUALSCREEN),
            h: GetSystemMetrics(SM_CYVIRTUALSCREEN),
        }
    }
}

/// Intersection of two rectangles, or None if they don't overlap.
pub fn clamp(r: Rect, to: Rect) -> Option<Rect> {
    let x0 = r.x.max(to.x);
    let y0 = r.y.max(to.y);
    let x1 = (r.x + r.w).min(to.x + to.w);
    let y1 = (r.y + r.h).min(to.y + to.h);
    (x1 > x0 && y1 > y0).then(|| Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
}

/// Copy a rectangle of the screen (physical pixels).
pub fn grab(r: Rect) -> Result<Shot, String> {
    unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let bmp = CreateCompatibleBitmap(screen, r.w, r.h);
        let old = SelectObject(mem, bmp.into());
        let blit = BitBlt(mem, 0, 0, r.w, r.h, Some(screen), r.x, r.y, SRCCOPY | CAPTUREBLT);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: r.w,
                biHeight: -r.h, // top-down rows
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bgra = vec![0u8; (r.w * r.h * 4) as usize];
        let rows = GetDIBits(mem, bmp, 0, r.h as u32, Some(bgra.as_mut_ptr() as _), &mut info, DIB_RGB_COLORS);
        SelectObject(mem, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        blit.map_err(|e| format!("Screen capture failed: {e}"))?;
        if rows != r.h {
            return Err("Screen capture failed: could not read the pixels.".into());
        }
        for px in bgra.chunks_exact_mut(4) {
            px[3] = 255; // GDI leaves alpha at 0
        }
        Ok(Shot { w: r.w as u32, h: r.h as u32, bgra })
    }
}

pub fn crop(s: &Shot, r: Rect) -> Option<Shot> {
    let r = clamp(r, Rect { x: 0, y: 0, w: s.w as i32, h: s.h as i32 })?;
    let mut out = Vec::with_capacity((r.w * r.h * 4) as usize);
    for row in r.y..r.y + r.h {
        let start = ((row as u32 * s.w + r.x as u32) * 4) as usize;
        out.extend_from_slice(&s.bgra[start..start + (r.w * 4) as usize]);
    }
    Some(Shot { w: r.w as u32, h: r.h as u32, bgra: out })
}

/// Scale factor that fits (w, h) inside max_side on its long side, never enlarging.
pub fn fit_scale(w: u32, h: u32, max_side: u32) -> f64 {
    (max_side as f64 / w.max(h) as f64).min(1.0)
}

fn resized(s: &Shot, scale: f64) -> Shot {
    if (scale - 1.0).abs() < 1e-9 {
        return Shot { w: s.w, h: s.h, bgra: s.bgra.clone() };
    }
    let (w, h) = (((s.w as f64 * scale).round() as u32).max(1), ((s.h as f64 * scale).round() as u32).max(1));
    // Resizing doesn't care about channel order, so BGRA passes through an Rgba buffer unchanged.
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(s.w, s.h, s.bgra.clone()).expect("buffer size");
    let out = imageops::resize(&img, w, h, imageops::FilterType::Triangle);
    Shot { w, h, bgra: out.into_raw() }
}

pub fn png_base64(s: &Shot, max_side: u32) -> Result<String, String> {
    let small = resized(s, fit_scale(s.w, s.h, max_side));
    let mut rgba = small.bgra;
    for px in rgba.chunks_exact_mut(4) {
        px.swap(0, 2);
    }
    let mut png = Vec::new();
    // Fast compression: the frozen display shown under the region selector must appear at once.
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Adaptive)
        .write_image(&rgba, small.w, small.h, image::ExtendedColorType::Rgba8)
        .map_err(|e| format!("Could not encode the image: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(png))
}

use image::ImageEncoder as _;

/// Bounding box of one recognised word, in the coordinates of the captured image.
#[derive(Clone, Copy, Debug)]
pub struct WordBox {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

pub struct OcrOut {
    pub text: String,
    pub line_count: usize,
    pub words: Vec<WordBox>,
}

pub fn ocr(s: &Shot) -> Result<OcrOut, String> {
    let max_dim = OcrEngine::MaxImageDimension().unwrap_or(10000);
    // Small captures are enlarged: Windows OCR misses text under about 10 pixels tall.
    let scale = if s.w.max(s.h) < 1200 { 2.0 } else { fit_scale(s.w, s.h, max_dim) };
    let img = resized(s, scale);
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED); // already initialised is fine
    }
    let run = || -> windows::core::Result<OcrOut> {
        let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
        let writer = DataWriter::new()?;
        writer.WriteBytes(&img.bgra)?;
        let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
            &writer.DetachBuffer()?,
            BitmapPixelFormat::Bgra8,
            img.w as i32,
            img.h as i32,
            BitmapAlphaMode::Premultiplied,
        )?;
        let result = engine.RecognizeAsync(&bitmap)?.join()?;
        let mut lines = Vec::new();
        let mut words = Vec::new();
        for line in result.Lines()? {
            lines.push(line.Text()?.to_string());
            for word in line.Words()? {
                let b = word.BoundingRect()?;
                let k = 1.0 / scale as f32;
                words.push(WordBox { x: b.X * k, y: b.Y * k, w: b.Width * k, h: b.Height * k });
            }
        }
        Ok(OcrOut { text: lines.join("\n"), line_count: lines.len(), words })
    };
    run().map_err(|e| format!("Windows OCR failed: {}. Check that a Windows language pack with OCR is installed.", e.message()))
}

/// Plain-language warnings about text that is missing, small or cut off at an edge.
pub fn warnings(words: &[WordBox], w: u32, h: u32) -> Vec<String> {
    if words.is_empty() {
        return vec!["No readable text was found. If the question is an image or handwriting, the vision model can still look at it; otherwise select a smaller region or zoom in.".into()];
    }
    let mut out = Vec::new();
    let mut heights: Vec<f32> = words.iter().map(|b| b.h).collect();
    heights.sort_by(|a, b| a.total_cmp(b));
    let median = heights[heights.len() / 2];
    if median < 11.0 {
        out.push(format!("The text is small (about {median:.0} pixels tall), so OCR may misread it. Zoom in and capture again if the extracted text looks wrong."));
    }
    let m = 3.0;
    let mut edges = Vec::new();
    if words.iter().any(|b| b.y <= m) {
        edges.push("top");
    }
    if words.iter().any(|b| b.y + b.h >= h as f32 - m) {
        edges.push("bottom");
    }
    if words.iter().any(|b| b.x <= m) {
        edges.push("left");
    }
    if words.iter().any(|b| b.x + b.w >= w as f32 - m) {
        edges.push("right");
    }
    if !edges.is_empty() {
        out.push(format!("Text touches the {} edge, so part of the question may be cut off.", edges.join(" and ")));
    }
    out
}

pub fn process(shot: &Shot, source: String, mut extra: Vec<String>) -> Result<Capture, String> {
    let o = ocr(shot)?;
    extra.extend(warnings(&o.words, shot.w, shot.h));
    Ok(Capture {
        source,
        width: shot.w,
        height: shot.h,
        image_png: png_base64(shot, MODEL_MAX_SIDE)?,
        text: o.text,
        line_count: o.line_count,
        warnings: extra,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wb(x: f32, y: f32, w: f32, h: f32) -> WordBox {
        WordBox { x, y, w, h }
    }

    #[test]
    fn clamp_and_crop() {
        let screen = Rect { x: 0, y: 0, w: 100, h: 50 };
        assert_eq!(clamp(Rect { x: -10, y: 10, w: 30, h: 100 }, screen), Some(Rect { x: 0, y: 10, w: 20, h: 40 }));
        assert_eq!(clamp(Rect { x: 200, y: 0, w: 10, h: 10 }, screen), None);
        let s = Shot { w: 3, h: 2, bgra: (0..24).collect() };
        let c = crop(&s, Rect { x: 1, y: 1, w: 2, h: 1 }).unwrap();
        assert_eq!((c.w, c.h), (2, 1));
        assert_eq!(c.bgra, (16..24).collect::<Vec<u8>>());
    }

    #[test]
    fn fit_scale_never_enlarges() {
        assert_eq!(fit_scale(640, 480, 1280), 1.0);
        assert_eq!(fit_scale(2560, 1440, 1280), 0.5);
    }

    #[test]
    fn warns_about_missing_small_and_cut_off_text() {
        assert!(warnings(&[], 100, 100)[0].starts_with("No readable text"));
        let ok = warnings(&[wb(20.0, 20.0, 40.0, 16.0)], 200, 100);
        assert!(ok.is_empty(), "{ok:?}");
        let small = warnings(&[wb(20.0, 20.0, 40.0, 7.0)], 200, 100);
        assert!(small[0].contains("small"));
        let cut = warnings(&[wb(0.0, 40.0, 40.0, 16.0), wb(50.0, 90.0, 40.0, 10.5)], 200, 100);
        assert!(cut.iter().any(|w| w.contains("bottom and left")), "{cut:?}");
    }

    #[test]
    fn png_has_signature_and_is_scaled() {
        let s = Shot { w: 2000, h: 10, bgra: vec![200; 2000 * 10 * 4] };
        let b64 = png_base64(&s, 1000).unwrap();
        let png = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 1000); // IHDR width
    }

    /// Real Windows OCR on a checked-in screenshot of tests/fixtures/question.html.
    #[test]
    fn windows_ocr_reads_fixture() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/fixtures/question.png");
        let img = image::open(path).expect("fixture").to_rgba8();
        let (w, h) = img.dimensions();
        let mut bgra = img.into_raw();
        for px in bgra.chunks_exact_mut(4) {
            px.swap(0, 2);
        }
        let out = ocr(&Shot { w, h, bgra }).unwrap();
        let text = out.text.to_lowercase();
        for expected in ["train", "240", "kilometers", "average speed"] {
            assert!(text.contains(expected), "missing {expected:?} in {text:?}");
        }
    }
}
