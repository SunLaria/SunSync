use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::{imageops, DynamicImage, RgbaImage};
use serde::{Deserialize, Serialize};
use std::io::Cursor;
use xcap::Monitor;

use crate::window_utils::{MonitorRect, VirtualScreenBounds};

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
    }

    let mut captured: Vec<CapturedMon> = Vec::with_capacity(raw_monitors.len());
    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;

    for mon in raw_monitors {
        let img = mon
            .capture_image()
            .map_err(|e| format!("Failed to capture monitor '{}': {e}", mon.name()))?;
        let x = mon.x();
        let y = mon.y();
        let width = img.width();
        let height = img.height();

        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + width as i32);
        max_y = max_y.max(y + height as i32);

        captured.push(CapturedMon {
            rect: MonitorRect {
                id: mon.id(),
                name: mon.name().to_string(),
                x,
                y,
                width,
                height,
                scale_factor: mon.scale_factor(),
                is_primary: mon.is_primary(),
            },
            img,
        });
    }

    let total_w = (max_x - min_x).max(1) as u32;
    let total_h = (max_y - min_y).max(1) as u32;
    let mut canvas = RgbaImage::from_pixel(total_w, total_h, image::Rgba([10, 12, 16, 255]));

    let mut monitors_meta = Vec::with_capacity(captured.len());
    for item in captured {
        let offset_x = (item.rect.x - min_x) as i64;
        let offset_y = (item.rect.y - min_y) as i64;
        imageops::replace(&mut canvas, &item.img, offset_x, offset_y);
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

/// Encodes a DynamicImage in-memory with smart max-dimension downscaling & JPEG quality
/// to keep AI latency and token usage minimal while preserving sharp math/text legibility.
pub fn compress_in_memory(
    img: DynamicImage,
    max_dimension: u32,
    jpeg_quality: u8,
) -> Result<ProcessedScreenshot, String> {
    let (w, h) = (img.width(), img.height());
    let resized = if w > max_dimension || h > max_dimension {
        img.resize(max_dimension, max_dimension, imageops::FilterType::Lanczos3)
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
            name: mon.name().to_string(),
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

/// Builds the frozen backdrop payload for the Region Select overlay window
/// without cloning the full uncompressed multi-monitor RGBA buffer.
pub fn build_overlay_preview(captured: &CapturedVirtualScreen) -> Result<CaptureSessionPayload, String> {
    let (w, h) = captured.image.dimensions();
    let max_dim: u32 = 2560;
    let preview_dyn = if w > max_dim || h > max_dim {
        let scale = (max_dim as f64 / w as f64).min(max_dim as f64 / h as f64);
        let nw = ((w as f64 * scale).round() as u32).max(1);
        let nh = ((h as f64 * scale).round() as u32).max(1);
        let resized = image::imageops::resize(
            &captured.image,
            nw,
            nh,
            image::imageops::FilterType::Triangle,
        );
        DynamicImage::ImageRgba8(resized)
    } else {
        DynamicImage::ImageRgba8(captured.image.clone())
    };
    let preview = compress_in_memory(preview_dyn, max_dim, 78)?;
    Ok(CaptureSessionPayload {
        preview_base64: Some(preview.data_base64),
        preview_mime: Some(preview.mime_type),
        frozen: true,
        bounds: captured.bounds,
        monitors: captured.monitors.clone(),
    })
}

/// Crops a normalized region from the frozen virtual screen in memory and compresses it for AI vision.
pub fn crop_and_compress(
    captured: &CapturedVirtualScreen,
    region: NormalizedRegion,
    max_dimension: u32,
) -> Result<ProcessedScreenshot, String> {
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

    let cropped = imageops::crop_imm(&captured.image, x, y, w, h).to_image();
    compress_in_memory(DynamicImage::ImageRgba8(cropped), max_dimension, 84)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::RgbaImage;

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
        assert!(crop_and_compress(&screen, tiny, 1600).is_err());

        let clamped = NormalizedRegion {
            x: 0.5,
            y: 0.5,
            width: 1.5,
            height: 1.5,
        };
        let shot = crop_and_compress(&screen, clamped, 1600).unwrap();
        assert_eq!(shot.width, 100);
        assert_eq!(shot.height, 50);
        assert!(!shot.data_base64.is_empty());
    }
}
