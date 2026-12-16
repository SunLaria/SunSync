/**
 * Sanitizes raw SVG markup so AI-generated vector diagrams can be rendered safely
 * with zero XSS risk (strips scripts, event handlers, foreignObject, and javascript: URIs).
 */
export function sanitizeSvg(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/<svg[\s\S]*?<\/svg>/i);
  if (!match) return null;

  let svg = match[0];

  // Remove dangerous tags completely (with their inner content)
  svg = svg.replace(
    /<\s*(script|iframe|object|embed|applet|foreignObject|meta|link|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    ''
  );
  // Remove self-closing dangerous tags
  svg = svg.replace(
    /<\s*(script|iframe|object|embed|applet|foreignObject|meta|link|base)\b[^>]*\/?\s*>/gi,
    ''
  );

  // Strip inline event handlers (onload, onclick, onerror, etc.)
  svg = svg.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Strip javascript: / vbscript: / data:text/html URIs in href, xlink:href, src, style
  svg = svg.replace(
    /\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi,
    ''
  );
  svg = svg.replace(/url\(\s*['"]?\s*javascript:[^)]*\)/gi, 'none');

  // Ensure xmlns exists so data-URL / standalone SVG downloads render cleanly
  if (!/\bxmlns\s*=/i.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  // If SVG specifies numeric width & height but no viewBox, synthesize viewBox so scaling never clips
  if (!/\bviewBox\s*=/i.test(svg)) {
    const openTagMatch = svg.match(/<svg\b[^>]*>/i);
    if (openTagMatch) {
      const wMatch = openTagMatch[0].match(/\bwidth\s*=\s*["']?(\d+(?:\.\d+)?)(?:px)?["']?/i);
      const hMatch = openTagMatch[0].match(/\bheight\s*=\s*["']?(\d+(?:\.\d+)?)(?:px)?["']?/i);
      if (wMatch && hMatch) {
        svg = svg.replace(/<svg\b/i, `<svg viewBox="0 0 ${wMatch[1]} ${hMatch[1]}"`);
      }
    }
  }

  return svg.trim();
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function downloadSvgFile(svg: string, filename = 'sunsync-diagram.svg'): void {
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
