use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::{imageops, DynamicImage, ImageEncoder, RgbaImage};
use serde::{Deserialize, Serialize};
use std::io::Cursor;
use self::monitor::Monitor;

use crate::window_utils::{MonitorRect, VirtualScreenBounds};

/// Thin wrapper so the rest of the file does not care that xcap 0.2 (Windows) returns plain
/// values while xcap 0.10 (macOS) returns `Result`s for every getter.
mod monitor {
    use image::RgbaImage;

    pub struct Monitor(xcap::Monitor);

    impl Monitor {
        pub fn all() -> Result<Vec<Monitor>, String> {
            xcap::Monitor::all()
                .map(|v| v.into_iter().map(Monitor).collect())
                .map_err(|e| e.to_string())
        }
        pub fn capture_image(&self) -> Result<RgbaImage, String> {
            self.0.capture_image().map_err(|e| e.to_string())
        }
    }

    #[cfg(windows)]
    impl Monitor {
        pub fn id(&self) -> u32 { self.0.id() }
        pub fn name(&self) -> String { self.0.name().to_string() }
        pub fn x(&self) -> i32 { self.0.x() }
        pub fn y(&self) -> i32 { self.0.y() }
        pub fn width(&self) -> u32 { self.0.width() }
        pub fn height(&self) -> u32 { self.0.height() }
        pub fn scale_factor(&self) -> f32 { self.0.scale_factor() }
        pub fn is_primary(&self) -> bool { self.0.is_primary() }
    }

    #[cfg(not(windows))]
    impl Monitor {
        pub fn id(&self) -> u32 { self.0.id().unwrap_or(0) }
        pub fn name(&self) -> String { self.0.name().unwrap_or_default() }
        pub fn x(&self) -> i32 { self.0.x().unwrap_or(0) }
        pub fn y(&self) -> i32 { self.0.y().unwrap_or(0) }
        pub fn width(&self) -> u32 { self.0.width().unwrap_or(0) }
        pub fn height(&self) -> u32 { self.0.height().unwrap_or(0) }
        pub fn scale_factor(&self) -> f32 { self.0.scale_factor().unwrap_or(1.0) }
        pub fn is_primary(&self) -> bool { self.0.is_primary().unwrap_or(false) }
    }
}

/// In-memory frozen capture of the entire virtual desktop.
pub struct CapturedVirtualScreen {
    pub image: RgbaImage,
    pub bounds: VirtualScreenBounds,
    pub monitors: Vec<MonitorRect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSessionPayload {
    /// Compressed preview of the frozen virtual screen, or `None` in Live Screen mode.
    pub preview_base64: Option<String>,
    pub preview_mime: Option<String>,
    pub frozen: bool,
    pub bounds: VirtualScreenBounds,
    pub monitors: Vec<MonitorRect>,
    /// Lets the overlay match a late-arriving preview to the capture it belongs to.
    #[serde(default)]
    pub session_id: u64,
    /// Pointer position (physical px, virtual-screen coordinates) when the capture started.
    #[serde(default)]
    pub cursor: Option<(f64, f64)>,
}

/// Sent separately (after the overlay is already visible) once the frozen backdrop is encoded.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePreviewPayload {
    pub session_id: u64,
    pub preview_base64: String,
    pub preview_mime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessedScreenshot {
    pub mime_type: String,
    pub data_base64: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedRegion {
    /// Fractions in [0.0, 1.0] relative to the virtual screen overlay.
    /// Using normalized coordinates makes cropping 100% immune to mixed-DPI CSS/physical mismatches!
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Captures every connected monitor and stitches them into a single RGBA virtual canvas
/// aligned to the exact monitor coordinates (handles negative coordinates & mixed DPI).
pub fn capture_virtual_screen() -> Result<CapturedVirtualScreen, String> {
    let raw_monitors =
        Monitor::all().map_err(|e| format!("Failed to enumerate monitors: {e}"))?;
    if raw_monitors.is_empty() {
        return Err("No displays detected".to_string());
    }

    struct CapturedMon {
        rect: MonitorRect,
        img: RgbaImage,
        /// Pixels per layout unit: 1.0 on Windows (layout is physical pixels); the Retina
        /// factor on macOS (layout is in points while captured images are in pixels).
        px_per_unit: f64,
    }

    let mut captured: Vec<CapturedMon> = Vec::with_capacity(raw_monitors.len());
    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;

    // Grab every monitor at the same time: the GDI copy of each screen is the slowest step and
    // the monitors are independent (this also makes the frozen frames more simultaneous).
    // The monitor holds a raw HMONITOR handle (process-global, valid on any thread), so it is
    // not auto-Send; every capture builds its own device context.
    struct SharedMonitor<'a>(&'a Monitor);
    unsafe impl Send for SharedMonitor<'_> {}

    let grabbed: Vec<Result<RgbaImage, String>> = std::thread::scope(|scope| {
        let handles: Vec<_> = raw_monitors
            .iter()
            .map(|mon| {
                let shared = SharedMonitor(mon);
                scope.spawn(move || {
                    let shared = shared; // move the whole wrapper, not just its field
                    shared.0.capture_image()
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap_or_else(|_| Err("capture thread panicked".to_string())))
            .collect()
    });

    for (mon, img) in raw_monitors.into_iter().zip(grabbed) {
        let img =
            img.map_err(|e| format!("Failed to capture monitor '{}': {e}", mon.name()))?;
        let x = mon.x();
        let y = mon.y();
        #[cfg(target_os = "macos")]
        let (width, height, px_per_unit) = {
            let w = mon.width().max(1);
            let h = mon.height().max(1);
            (w, h, (img.width() as f64 / w as f64).max(1.0))
        };
        #[cfg(not(target_os = "macos"))]
        let (width, height, px_per_unit) = (img.width(), img.height(), 1.0f64);

        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + width as i32);
        max_y = max_y.max(y + height as i32);

        captured.push(CapturedMon {
            rect: MonitorRect {
                id: mon.id(),
                name: mon.name(),
                x,
                y,
                width,
                height,
                scale_factor: mon.scale_factor(),
                is_primary: mon.is_primary(),
            },
            img,
            px_per_unit,
        });
    }

    let total_w = (max_x - min_x).max(1) as u32;
    let total_h = (max_y - min_y).max(1) as u32;
    // Canvas resolution: the sharpest monitor wins (always 1.0 on Windows)
    let canvas_scale = captured.iter().map(|c| c.px_per_unit).fold(1.0f64, f64::max);
    let canvas_w = ((total_w as f64) * canvas_scale).round().max(1.0) as u32;
    let canvas_h = ((total_h as f64) * canvas_scale).round().max(1.0) as u32;
    let mut canvas = RgbaImage::from_pixel(canvas_w, canvas_h, image::Rgba([10, 12, 16, 255]));

    let mut monitors_meta = Vec::with_capacity(captured.len());
    for item in captured {
        let offset_x = ((item.rect.x - min_x) as f64 * canvas_scale).round() as i64;
        let offset_y = ((item.rect.y - min_y) as f64 * canvas_scale).round() as i64;
        let target_w = ((item.rect.width as f64) * canvas_scale).round().max(1.0) as u32;
        let target_h = ((item.rect.height as f64) * canvas_scale).round().max(1.0) as u32;
        if item.img.width() != target_w || item.img.height() != target_h {
            let resized =
                imageops::resize(&item.img, target_w, target_h, imageops::FilterType::Triangle);
            imageops::replace(&mut canvas, &resized, offset_x, offset_y);
        } else {
            imageops::replace(&mut canvas, &item.img, offset_x, offset_y);
        }
        monitors_meta.push(item.rect);
    }

    Ok(CapturedVirtualScreen {
        image: canvas,
        bounds: VirtualScreenBounds {
            x: min_x,
            y: min_y,
            width: total_w,
            height: total_h,
        },
        monitors: monitors_meta,
    })
}

/// Encodes a DynamicImage in-memory with smart max-dimension downscaling & crisp encoding
/// to preserve razor-sharp math/code legibility while keeping AI payload size fast.
pub fn compress_in_memory(
    img: DynamicImage,
    max_dimension: u32,
    jpeg_quality: u8,
) -> Result<ProcessedScreenshot, String> {
    let (w, h) = (img.width(), img.height());
    let resized = if w > max_dimension || h > max_dimension {
        // CatmullRom bicubic preserves sharp math/text edges while staying ~3x faster than Lanczos3
        img.resize(max_dimension, max_dimension, imageops::FilterType::CatmullRom)
    } else {
        img
    };

    let final_w = resized.width();
    let final_h = resized.height();
    let rgb = resized.to_rgb8();

    let mut buf = Vec::with_capacity(64 * 1024);
    let mut encoder = JpegEncoder::new_with_quality(Cursor::new(&mut buf), jpeg_quality);
    encoder
        .encode_image(&rgb)
        .map_err(|e| format!("Failed to encode JPEG in memory: {e}"))?;

    Ok(ProcessedScreenshot {
        mime_type: "image/jpeg".to_string(),
        data_base64: BASE64.encode(&buf),
        width: final_w,
        height: final_h,
    })
}

/// Largest base64 image sent to an AI provider. A conversation re-sends its recent images with every
/// question, so this keeps a whole request under the strictest provider limits.
const MAX_IMAGE_B64_CHARS: usize = 3_000_000;

/// User-selected capture quality (Settings -> Capture).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureQuality {
    Economy,
    Balanced,
    High,
    Original,
}

impl CaptureQuality {
    pub fn from_setting(value: Option<&str>) -> Self {
        match value {
            Some("economy") => Self::Economy,
            Some("high") => Self::High,
            Some("original") => Self::Original,
            _ => Self::Balanced,
        }
    }

    /// Longest side in pixels. "Original" only shrinks beyond what vision APIs accept at all.
    fn max_dimension(self) -> u32 {
        match self {
            Self::Economy => 1280,
            Self::Balanced => 2048,
            Self::High => 3072,
            Self::Original => 7680,
        }
    }

    /// (max pixels, max bytes) for which a lossless PNG is used instead of JPEG.
    fn lossless_limits(self) -> (u64, usize) {
        match self {
            Self::Economy | Self::Balanced => (1_100_000, 900 * 1024),
            Self::High => (4_000_000, 1_800 * 1024),
            Self::Original => (u64::MAX, 2_190 * 1024),
        }
    }

    fn jpeg_quality(self) -> u8 {
        match self {
            Self::Economy => 85,
            Self::Balanced => 94,
            Self::High => 95,
            Self::Original => 97,
        }
    }
}

/// Encodes a capture for AI vision at the chosen quality: lossless PNG while it stays small (zero
/// blur on dark-mode text, code and tiny formulas), otherwise crisp JPEG. An image that would be
/// too big to send is compressed further instead of failing.
pub fn encode_capture(
    img: DynamicImage,
    quality: CaptureQuality,
) -> Result<ProcessedScreenshot, String> {
    let max = quality.max_dimension();
    let mut img = if img.width() > max || img.height() > max {
        img.resize(max, max, imageops::FilterType::CatmullRom)
    } else {
        img
    };

    let (max_pixels, max_bytes) = quality.lossless_limits();
    if (img.width() as u64) * (img.height() as u64) <= max_pixels {
        let rgb = img.to_rgb8();
        let mut buf = Vec::with_capacity(96 * 1024);
        let encoder = PngEncoder::new_with_quality(
            Cursor::new(&mut buf),
            CompressionType::Fast,
            PngFilterType::Sub,
        );
        if encoder
            .write_image(
                rgb.as_raw(),
                rgb.width(),
                rgb.height(),
                image::ExtendedColorType::Rgb8,
            )
            .is_ok()
            && buf.len() <= max_bytes
        {
            return Ok(ProcessedScreenshot {
                mime_type: "image/png".to_string(),
                data_base64: BASE64.encode(&buf),
                width: rgb.width(),
                height: rgb.height(),
            });
        }
    }

    let mut jpeg_quality = quality.jpeg_quality();
    loop {
        let side = img.width().max(img.height());
        let shot = compress_in_memory(img.clone(), side, jpeg_quality)?;
        if shot.data_base64.len() <= MAX_IMAGE_B64_CHARS || side <= 1024 {
            return Ok(shot);
        }
        if jpeg_quality > 80 {
            jpeg_quality = jpeg_quality.saturating_sub(8).max(80);
        } else {
            let smaller = side * 4 / 5;
            img = img.resize(smaller, smaller, imageops::FilterType::CatmullRom);
        }
    }
}

/// Quickly reads virtual desktop bounds & monitor rects without freezing/capturing pixels
/// (used when the user prefers Live Screen capture mode).
pub fn get_virtual_screen_layout() -> Result<(VirtualScreenBounds, Vec<MonitorRect>), String> {
    let raw_monitors =
        Monitor::all().map_err(|e| format!("Failed to enumerate monitors: {e}"))?;
    if raw_monitors.is_empty() {
        return Err("No displays detected".to_string());
    }

    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;
    let mut monitors_meta = Vec::with_capacity(raw_monitors.len());

    for mon in raw_monitors {
        let x = mon.x();
        let y = mon.y();
        let width = mon.width();
        let height = mon.height();

        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + width as i32);
        max_y = max_y.max(y + height as i32);

        monitors_meta.push(MonitorRect {
            id: mon.id(),
            name: mon.name(),
            x,
            y,
            width,
            height,
            scale_factor: mon.scale_factor(),
            is_primary: mon.is_primary(),
        });
    }

    let bounds = VirtualScreenBounds {
        x: min_x,
        y: min_y,
        width: (max_x - min_x).max(1) as u32,
        height: (max_y - min_y).max(1) as u32,
    };

    Ok((bounds, monitors_meta))
}

/// Encodes the frozen-backdrop preview (downscaled to at most 2560px, JPEG) for the overlay.
/// The box-filter `thumbnail` is several times faster than a Triangle resize on a multi-monitor
/// canvas; this image is only a dimmed backdrop (the real crop always comes from the full-res
/// capture kept in memory).
pub fn encode_preview(image: &RgbaImage) -> Result<ProcessedScreenshot, String> {
    let (w, h) = image.dimensions();
    let max_dim: u32 = 2560;
    let preview_dyn = if w > max_dim || h > max_dim {
        let scale = (max_dim as f64 / w as f64).min(max_dim as f64 / h as f64);
        let nw = ((w as f64 * scale).round() as u32).max(1);
        let nh = ((h as f64 * scale).round() as u32).max(1);
        DynamicImage::ImageRgba8(imageops::thumbnail(image, nw, nh))
    } else {
        DynamicImage::ImageRgba8(image.clone())
    };
    compress_in_memory(preview_dyn, max_dim, 85)
}

/// Crops a normalized region from the virtual screen in memory at full lossless resolution.
pub fn crop_rgba(
    captured: &CapturedVirtualScreen,
    region: NormalizedRegion,
) -> Result<RgbaImage, String> {
    let img_w = captured.image.width() as f64;
    let img_h = captured.image.height() as f64;

    let x = (region.x.clamp(0.0, 1.0) * img_w).floor() as u32;
    let y = (region.y.clamp(0.0, 1.0) * img_h).floor() as u32;
    let mut w = (region.width.clamp(0.0, 1.0) * img_w).round() as u32;
    let mut h = (region.height.clamp(0.0, 1.0) * img_h).round() as u32;

    if x + w > captured.image.width() {
        w = captured.image.width().saturating_sub(x);
    }
    if y + h > captured.image.height() {
        h = captured.image.height().saturating_sub(y);
    }
    if w < 8 || h < 8 {
        return Err("Selected region is too small".to_string());
    }

    Ok(imageops::crop_imm(&captured.image, x, y, w, h).to_image())
}

/// Crops a normalized region from the frozen virtual screen in memory and encodes it crisply for AI vision.
pub fn crop_and_compress(
    captured: &CapturedVirtualScreen,
    region: NormalizedRegion,
    quality: CaptureQuality,
) -> Result<ProcessedScreenshot, String> {
    let cropped = crop_rgba(captured, region)?;
    encode_capture(DynamicImage::ImageRgba8(cropped), quality)
}

/// Builds a standard Windows `CF_DIB` buffer (40-byte BITMAPINFOHEADER + bottom-up 32-bit BGRA pixels)
/// for lossless pasting into OneNote, Word, WhatsApp, Discord, PowerPoint, Paint, and browsers.
pub fn rgba_to_dib_bytes(img: &RgbaImage) -> Vec<u8> {
    let (w, h) = img.dimensions();
    let pixel_bytes = (w as usize) * (h as usize) * 4;
    let mut dib = Vec::with_capacity(40 + pixel_bytes);

    // BITMAPINFOHEADER (40 bytes, little-endian)
    dib.extend_from_slice(&40u32.to_le_bytes()); // biSize
    dib.extend_from_slice(&(w as i32).to_le_bytes()); // biWidth
    dib.extend_from_slice(&(h as i32).to_le_bytes()); // biHeight (positive = bottom-up)
    dib.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    dib.extend_from_slice(&32u16.to_le_bytes()); // biBitCount (32-bit BGRA)
    dib.extend_from_slice(&0u32.to_le_bytes()); // biCompression = BI_RGB
    dib.extend_from_slice(&(pixel_bytes as u32).to_le_bytes()); // biSizeImage
    dib.extend_from_slice(&0i32.to_le_bytes()); // biXPelsPerMeter
    dib.extend_from_slice(&0i32.to_le_bytes()); // biYPelsPerMeter
    dib.extend_from_slice(&0u32.to_le_bytes()); // biClrUsed
    dib.extend_from_slice(&0u32.to_le_bytes()); // biClrImportant

    // Bottom-up BGRA scanlines
    for y in (0..h).rev() {
        for x in 0..w {
            let p = img.get_pixel(x, y).0;
            dib.push(p[2]); // B
            dib.push(p[1]); // G
            dib.push(p[0]); // R
            dib.push(p[3]); // A
        }
    }
    dib
}

/// Copies a cropped lossless RGBA image directly into the Windows System Clipboard (`CF_DIB`).
pub fn copy_rgba_to_windows_clipboard(img: &RgbaImage) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{GlobalFree, HANDLE};
        use windows::Win32::System::DataExchange::{
            CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
        };
        use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

        const CF_DIB: u32 = 8;
        let dib = rgba_to_dib_bytes(img);

        unsafe {
            let mut opened = false;
            for _ in 0..6 {
                if OpenClipboard(None).is_ok() {
                    opened = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
            if !opened {
                return Err("Could not open Windows clipboard (busy)".to_string());
            }

            let res = (|| -> Result<(), String> {
                EmptyClipboard().map_err(|e| format!("EmptyClipboard failed: {e}"))?;
                let hmem = GlobalAlloc(GMEM_MOVEABLE, dib.len())
                    .map_err(|e| format!("GlobalAlloc failed: {e}"))?;
                let ptr = GlobalLock(hmem);
                if ptr.is_null() {
                    let _ = GlobalFree(hmem);
                    return Err("GlobalLock failed".to_string());
                }
                std::ptr::copy_nonoverlapping(dib.as_ptr(), ptr.cast::<u8>(), dib.len());
                let _ = GlobalUnlock(hmem);

                if let Err(e) = SetClipboardData(CF_DIB, HANDLE(hmem.0)) {
                    let _ = GlobalFree(hmem);
                    return Err(format!("SetClipboardData failed: {e}"));
                }
                Ok(())
            })();

            let _ = CloseClipboard();
            res
        }
    }
    #[cfg(target_os = "macos")]
    {
        crate::mac_utils::copy_image_to_clipboard(img)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = img;
        Err("Clipboard image copy is only supported on Windows and macOS".to_string())
    }
}

/// Opens a native Windows "Save As" dialog and writes the cropped lossless image (PNG or JPEG).
/// Returns `Ok(Some(saved_path))` on save, or `Ok(None)` if the user cancelled the dialog.
pub fn save_rgba_with_dialog(img: &RgbaImage) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        use windows::core::{PCWSTR, PWSTR};
        use windows::Win32::UI::Controls::Dialogs::{
            GetSaveFileNameW, OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST,
            OPENFILENAMEW,
        };

        let timestamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S");
        let default_name = format!("SunSync_{timestamp}.png");
        let mut file_buf = vec![0u16; 1024];
        for (i, ch) in default_name.encode_utf16().enumerate() {
            if i + 1 < file_buf.len() {
                file_buf[i] = ch;
            }
        }

        let filter: Vec<u16> = "PNG Image (*.png)\0*.png\0JPEG Image (*.jpg)\0*.jpg\0\0"
            .encode_utf16()
            .collect();
        let def_ext: Vec<u16> = "png\0".encode_utf16().collect();
        let title: Vec<u16> = "Save SunSync Screenshot\0".encode_utf16().collect();

        let initial_dir_wide: Option<Vec<u16>> = std::env::var_os("USERPROFILE").map(|home| {
            let pics = std::path::PathBuf::from(&home).join("Pictures");
            let chosen = if pics.exists() { pics } else { std::path::PathBuf::from(home) };
            let mut v: Vec<u16> = chosen.to_string_lossy().encode_utf16().collect();
            v.push(0);
            v
        });

        let mut ofn = OPENFILENAMEW {
            lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
            lpstrFilter: PCWSTR(filter.as_ptr()),
            nFilterIndex: 1,
            lpstrFile: PWSTR(file_buf.as_mut_ptr()),
            nMaxFile: file_buf.len() as u32,
            lpstrInitialDir: initial_dir_wide
                .as_ref()
                .map(|v| PCWSTR(v.as_ptr()))
                .unwrap_or(PCWSTR::null()),
            lpstrTitle: PCWSTR(title.as_ptr()),
            Flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
            lpstrDefExt: PCWSTR(def_ext.as_ptr()),
            ..Default::default()
        };

        let accepted = unsafe { GetSaveFileNameW(&mut ofn).as_bool() };
        if !accepted {
            return Ok(None);
        }

        let nul_pos = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
        let saved_path = String::from_utf16_lossy(&file_buf[..nul_pos]);
        if saved_path.trim().is_empty() {
            return Ok(None);
        }

        let lower = saved_path.to_ascii_lowercase();
        if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
            let rgb = DynamicImage::ImageRgba8(img.clone()).to_rgb8();
            let mut file = std::fs::File::create(&saved_path)
                .map_err(|e| format!("Failed creating image file: {e}"))?;
            let mut encoder = JpegEncoder::new_with_quality(&mut file, 92);
            encoder
                .encode_image(&rgb)
                .map_err(|e| format!("Failed encoding JPEG file: {e}"))?;
        } else {
            img.save(&saved_path)
                .map_err(|e| format!("Failed saving PNG file: {e}"))?;
        }

        Ok(Some(saved_path))
    }
    #[cfg(target_os = "macos")]
    {
        let timestamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S");
        let default_name = format!("SunSync_{timestamp}.png");
        let Some(path) = crate::mac_utils::save_dialog(&default_name) else {
            return Ok(None);
        };
        let lower = path.to_string_lossy().to_ascii_lowercase();
        if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
            let rgb = DynamicImage::ImageRgba8(img.clone()).to_rgb8();
            let mut file = std::fs::File::create(&path)
                .map_err(|e| format!("Failed creating image file: {e}"))?;
            JpegEncoder::new_with_quality(&mut file, 92)
                .encode_image(&rgb)
                .map_err(|e| format!("Failed encoding JPEG file: {e}"))?;
        } else {
            img.save(&path)
                .map_err(|e| format!("Failed saving PNG file: {e}"))?;
        }
        Ok(Some(path.to_string_lossy().to_string()))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = img;
        Err("Save dialog is only supported on Windows and macOS".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::RgbaImage;

    /// Worst case for compression: random noise.
    fn noise(w: u32, h: u32) -> DynamicImage {
        let mut seed = 0x9E37_79B9_u32;
        DynamicImage::ImageRgba8(RgbaImage::from_fn(w, h, |_, _| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let [r, g, b, _] = seed.to_le_bytes();
            image::Rgba([r, g, b, 255])
        }))
    }

    #[test]
    fn capture_quality_controls_the_resolution() {
        for (setting, width) in [
            ("economy", 1280),
            ("balanced", 2048),
            ("high", 3072),
            ("original", 4000),
            ("??", 2048),
        ] {
            let wide = RgbaImage::from_pixel(4000, 500, image::Rgba([9, 60, 180, 255]));
            let quality = CaptureQuality::from_setting(Some(setting));
            let shot = encode_capture(DynamicImage::ImageRgba8(wide), quality).unwrap();
            assert_eq!(shot.width, width, "{setting}");
        }
        assert_eq!(CaptureQuality::from_setting(None), CaptureQuality::Balanced);
    }

    #[test]
    fn oversized_captures_are_compressed_instead_of_rejected() {
        let shot = encode_capture(noise(2000, 1200), CaptureQuality::Original).unwrap();
        assert!(shot.data_base64.len() <= MAX_IMAGE_B64_CHARS);
        assert!(shot.width >= 1024);
    }

    #[test]
    fn crop_and_compress_clamps_normalized_coords_and_rejects_tiny_regions() {
        let img = RgbaImage::from_pixel(200, 100, image::Rgba([24, 60, 180, 255]));
        let screen = CapturedVirtualScreen {
            image: img,
            bounds: VirtualScreenBounds {
                x: -200,
                y: 0,
                width: 200,
                height: 100,
            },
            monitors: vec![],
        };

        let tiny = NormalizedRegion {
            x: 0.1,
            y: 0.1,
            width: 0.01,
            height: 0.01,
        };
        assert!(crop_and_compress(&screen, tiny, CaptureQuality::Balanced).is_err());

        let clamped = NormalizedRegion {
            x: 0.5,
            y: 0.5,
            width: 1.5,
            height: 1.5,
        };
        let shot = crop_and_compress(&screen, clamped, CaptureQuality::Balanced).unwrap();
        assert_eq!(shot.width, 100);
        assert_eq!(shot.height, 50);
        assert!(!shot.data_base64.is_empty());
    }

    #[test]
    fn rgba_to_dib_bytes_produces_valid_header_and_bottom_up_bgra() {
        let mut img = RgbaImage::new(2, 2);
        img.put_pixel(0, 0, image::Rgba([10, 20, 30, 255])); // top-left
        img.put_pixel(0, 1, image::Rgba([100, 110, 120, 255])); // bottom-left

        let dib = rgba_to_dib_bytes(&img);
        assert_eq!(dib.len(), 40 + 2 * 2 * 4);
        assert_eq!(u32::from_le_bytes(dib[0..4].try_into().unwrap()), 40);
        assert_eq!(i32::from_le_bytes(dib[4..8].try_into().unwrap()), 2);
        assert_eq!(i32::from_le_bytes(dib[8..12].try_into().unwrap()), 2);
        assert_eq!(u16::from_le_bytes(dib[14..16].try_into().unwrap()), 32);
        // Bottom-left pixel (row y=1) must appear first in BGRA order
        assert_eq!(&dib[40..44], &[120, 110, 100, 255]);
    }
}
