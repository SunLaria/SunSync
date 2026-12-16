import React, { useEffect, useId, useState } from 'react';
import { Check, Code2, Copy, Download, Eye, Maximize2 } from 'lucide-react';
import { copyTextToClipboard } from '@shared/clipboard';
import { downloadSvgFile, sanitizeSvg, svgToDataUrl } from '@shared/diagramUtils';
import { useAppStore } from '@/store/useAppStore';

let mermaidPromise: Promise<typeof import('mermaid')> | null = null;
const loadMermaid = () => (mermaidPromise ??= import('mermaid'));

interface DiagramBlockProps {
  kind: 'svg' | 'mermaid';
  code: string;
}

export const DiagramBlock: React.FC<DiagramBlockProps> = ({ kind, code }) => {
  const isHe = useAppStore((s) => s.settings.language === 'he');
  const theme = useAppStore((s) => s.settings.theme);
  const setLightboxImage = useAppStore((s) => s.setLightboxImage);

  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [renderedSvg, setRenderedSvg] = useState<string | null>(() =>
    kind === 'svg' ? sanitizeSvg(code) : null
  );
  const [renderFailed, setRenderFailed] = useState(false);
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  useEffect(() => {
    if (kind === 'svg') {
      const clean = sanitizeSvg(code);
      setRenderedSvg(clean);
      setRenderFailed(!clean);
      return;
    }

    let cancelled = false;
    const trimmed = code.trim();
    if (!trimmed) {
      setRenderedSvg(null);
      setRenderFailed(false);
      return;
    }

    const timer = window.setTimeout(async () => {
      try {
        const { default: mermaid } = await loadMermaid();
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: theme === 'dark' ? 'dark' : 'default',
          fontFamily: 'Inter, Heebo, Segoe UI, system-ui, sans-serif',
        });
        const uniqueId = `sunsync-mmd-${reactId}-${Date.now().toString(36)}`;
        const { svg } = await mermaid.render(uniqueId, trimmed);
        if (!cancelled) {
          const clean = sanitizeSvg(svg);
          setRenderedSvg(clean);
          setRenderFailed(!clean);
        }
      } catch {
        if (!cancelled) setRenderFailed(true);
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, kind, theme, reactId]);

  const handleCopy = () => {
    void copyTextToClipboard(code).then((ok) => {
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    });
  };

  const handleDownload = () => {
    if (renderedSvg) downloadSvgFile(renderedSvg, `sunsync-${kind}-diagram.svg`);
  };

  const handleZoom = () => {
    if (renderedSvg) setLightboxImage(svgToDataUrl(renderedSvg));
  };

  return (
    <div
      dir="ltr"
      className="my-2.5 overflow-hidden rounded-xl border border-black/10 bg-[#0b0d12] text-left shadow-sm dark:border-white/12"
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-slate-400">
        <span className="font-mono uppercase tracking-wider">{kind}</span>
        <div className="flex items-center gap-1">
          {renderedSvg && (
            <>
              <button
                type="button"
                onClick={handleZoom}
                className="inline-flex items-center rounded-md px-1.5 py-0.5 text-slate-300 transition hover:bg-white/10 hover:text-white"
                title={isHe ? 'הגדל תרשים' : 'Zoom diagram'}
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center rounded-md px-1.5 py-0.5 text-slate-300 transition hover:bg-white/10 hover:text-white"
                title={isHe ? 'הורד SVG' : 'Download SVG'}
              >
                <Download className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowCode((v) => !v)}
                className="inline-flex items-center rounded-md px-1.5 py-0.5 text-slate-300 transition hover:bg-white/10 hover:text-white"
                title={showCode ? (isHe ? 'הצג תרשים' : 'Show diagram') : (isHe ? 'קוד מקור' : 'View source')}
              >
                {showCode ? <Eye className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span>{isHe ? 'הועתק' : 'Copied'}</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>{isHe ? 'העתק' : 'Copy'}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {!showCode && renderedSvg ? (
        <div
          onClick={handleZoom}
          title={isHe ? 'לחץ להגדלה' : 'Click to zoom'}
          className={`flex cursor-zoom-in items-center justify-center overflow-hidden p-3 ${
            theme === 'dark' ? 'bg-[#0f121a]' : 'bg-white'
          }`}
        >
          <img
            src={svgToDataUrl(renderedSvg)}
            alt={kind === 'mermaid' ? 'Mermaid diagram' : 'SVG diagram'}
            className="mx-auto block max-h-[360px] w-full object-contain"
          />
        </div>
      ) : (
        <pre className="overflow-x-auto p-3 text-[12.5px] leading-relaxed text-slate-200">
          <code>{code}</code>
          {renderFailed && !showCode && (
            <div className="mt-2 text-[10.5px] text-amber-400/90">
              {isHe
                ? 'מציג קוד מקור (התרשים עדיין נכתב או מכיל תחביר לא תקין).'
                : 'Showing source (diagram still streaming or syntax invalid).'}
            </div>
          )}
        </pre>
      )}
    </div>
  );
};
