export type MobilePlatform = 'ios' | 'android' | 'other';

export function detectMobilePlatform(): MobilePlatform {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'other';
}

function copyOnIOS(text: string): boolean {
  const prevActive = document.activeElement as HTMLElement | null;
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;

  // Primary iOS Safari strategy: visible 16px textarea + Range selection (avoids Safari auto-zoom)
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.contentEditable = 'true';
  textarea.readOnly = false;
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.width = '1px';
  textarea.style.height = '1px';
  textarea.style.padding = '0';
  textarea.style.margin = '0';
  textarea.style.border = '0';
  textarea.style.opacity = '0.01';
  textarea.style.fontSize = '16px';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);

  let ok = false;
  try {
    textarea.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(textarea);
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    textarea.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
    selection?.removeAllRanges();
  } catch {
    ok = false;
  } finally {
    textarea.blur();
    document.body.removeChild(textarea);
  }

  // Secondary iOS fallback: contenteditable span if textarea copy failed
  if (!ok) {
    const span = document.createElement('span');
    span.textContent = text;
    span.contentEditable = 'true';
    span.style.position = 'fixed';
    span.style.top = '0';
    span.style.left = '0';
    span.style.whiteSpace = 'pre';
    span.style.opacity = '0.01';
    span.style.fontSize = '16px';
    span.style.userSelect = 'text';
    (span.style as unknown as Record<string, string>).webkitUserSelect = 'text';
    document.body.appendChild(span);

    try {
      const range = document.createRange();
      range.selectNodeContents(span);
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      ok = document.execCommand('copy');
      selection?.removeAllRanges();
    } catch {
      ok = false;
    } finally {
      document.body.removeChild(span);
    }
  }

  if (prevActive && typeof prevActive.focus === 'function') {
    try {
      prevActive.focus({ preventScroll: true });
    } catch {
      // ignore
    }
  }
  window.scrollTo(scrollX, scrollY);
  return ok;
}

function copyOnAndroidOrLegacy(text: string): boolean {
  const prevActive = document.activeElement as HTMLElement | null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  // readonly prevents Android soft keyboard from popping open while still allowing select + copy
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '-9999px';
  textarea.style.width = '1px';
  textarea.style.height = '1px';
  textarea.style.opacity = '0';
  textarea.style.fontSize = '16px';
  document.body.appendChild(textarea);

  let ok = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    textarea.blur();
    document.body.removeChild(textarea);
  }

  if (prevActive && typeof prevActive.focus === 'function') {
    try {
      prevActive.focus({ preventScroll: true });
    } catch {
      // ignore
    }
  }
  return ok;
}

/**
 * Cross-platform clipboard copy that works reliably on:
 * - Desktop / HTTPS / localhost (Async Clipboard API)
 * - iOS Safari & Android Chrome over plain HTTP LAN (synchronous execCommand fallback
 *   invoked immediately inside the tap gesture without losing user activation)
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  const platform = detectMobilePlatform();

  // On HTTP LAN URLs (e.g. http://192.168.x.x:17842), navigator.clipboard is unavailable
  // or rejects asynchronously (which loses iOS user gesture). Run sync fallback immediately!
  if (!window.isSecureContext || !navigator.clipboard?.writeText) {
    return platform === 'ios' ? copyOnIOS(text) : copyOnAndroidOrLegacy(text);
  }

  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return platform === 'ios' ? copyOnIOS(text) : copyOnAndroidOrLegacy(text);
  }
}
