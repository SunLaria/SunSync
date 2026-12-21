import { isTauriRuntime, tauriApi } from '@/lib/tauri';

/** Base64 of any text (UTF-8 safe). */
export function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function dataUrlToBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  const meta = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  return meta.includes(';base64') ? body : textToBase64(decodeURIComponent(body));
}

/** Rasterizes any image data URL (PNG, JPEG, WebP, SVG) to a PNG data URL. */
async function toPngDataUrl(dataUrl: string): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Image load failed'));
    el.src = dataUrl;
  });
  const w = Math.max(1, img.naturalWidth || img.width || 800);
  const h = Math.max(1, img.naturalHeight || img.height || 600);
  // Upscale small SVGs (2x) so pasted diagrams look razor sharp in Word/OneNote/WhatsApp
  const scale = dataUrl.startsWith('data:image/svg+xml') && w < 900 ? 2 : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

/** Copies any image data URL to the Windows clipboard, even while the panel has no focus. */
export async function copyImageDataUrlToClipboard(dataUrl: string): Promise<boolean> {
  if (!dataUrl) return false;
  try {
    await tauriApi.copyImageToClipboard(dataUrlToBase64(await toPngDataUrl(dataUrl)));
    return true;
  } catch {
    return false;
  }
}

/** Saves to the phone's own downloads: the companion page has no access to the PC's dialogs. */
async function downloadInBrowser(src: string, suggestedName: string): Promise<void> {
  // Phone galleries cannot open SVG files, so diagrams are saved as PNG
  const isSvg = src.startsWith('data:image/svg+xml');
  const blob = await (await fetch(isSvg ? await toPngDataUrl(src) : src)).blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = isSvg ? suggestedName.replace(/\.svg$/, '.png') : suggestedName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Opens a "Save As" dialog on the PC, or downloads the picture on the phone companion. */
export async function saveImageDataUrl(dataUrl: string, suggestedName: string): Promise<void> {
  if (!dataUrl) return;
  if (!isTauriRuntime()) {
    await downloadInBrowser(dataUrl, suggestedName).catch(console.error);
    return;
  }
  await tauriApi.saveFile(dataUrlToBase64(dataUrl), suggestedName).catch(console.error);
}
