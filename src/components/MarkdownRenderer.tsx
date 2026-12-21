import React, { useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { Check, Copy } from 'lucide-react';
import { copyTextToClipboard } from '@shared/clipboard';
import { katexOptions } from '@shared/mathConfig';
import { normalizeMath } from '@shared/mathMarkdown';
import { useAppStore } from '@/store/useAppStore';
import { DiagramBlock } from './DiagramBlock';
import { PdfCard } from './PdfCard';

interface MarkdownRendererProps {
  content: string;
  /** True while this message is still being generated. */
  streaming?: boolean;
}

const StreamingContext = React.createContext(false);

function extractNodeText(node: React.ReactNode): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    return extractNodeText(props.children);
  }
  return '';
}

function CodeBlock({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}) {
  const isHe = useAppStore((s) => s.settings.language === 'he');
  const [copied, setCopied] = useState(false);
  const streaming = React.useContext(StreamingContext);
  const match = /language-([\w-]+)/.exec(className || '');
  const lang = (match?.[1] || 'code').toLowerCase();

  if (lang === 'mermaid' || lang === 'svg') {
    const raw = extractNodeText(children).replace(/\n$/, '');
    return <DiagramBlock kind={lang} code={raw} />;
  }

  if (lang === 'pdf') {
    const raw = extractNodeText(children).replace(/\n$/, '');
    // The phone companion cannot write files on the PC, so it shows the document itself
    return '__TAURI_INTERNALS__' in window ? (
      <PdfCard markdown={raw} streaming={streaming} />
    ) : (
      <MarkdownRenderer content={raw} />
    );
  }

  const handleCopy = () => {
    const raw = extractNodeText(children).replace(/\n$/, '');
    void copyTextToClipboard(raw).then((ok) => {
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }
    });
  };

  return (
    <div
      dir="ltr"
      className="my-2.5 overflow-hidden rounded-xl border border-white/10 bg-[#0b0d12] text-left shadow-sm"
    >
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-slate-400">
        <span className="font-mono uppercase tracking-wider">{lang}</span>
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
      <pre className="overflow-x-auto p-3 text-[13px] leading-relaxed">
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

const markdownComponents: Components = {
  p: ({ children, ...props }) => (
    <p dir="auto" {...props}>
      {children}
    </p>
  ),
  li: ({ children, ...props }) => (
    <li dir="auto" {...props}>
      {children}
    </li>
  ),
  h1: ({ children, ...props }) => (
    <h1 dir="auto" {...props}>
      {children}
    </h1>
  ),
  h2: ({ children, ...props }) => (
    <h2 dir="auto" {...props}>
      {children}
    </h2>
  ),
  h3: ({ children, ...props }) => (
    <h3 dir="auto" {...props}>
      {children}
    </h3>
  ),
  blockquote: ({ children, ...props }) => (
    <blockquote dir="auto" {...props}>
      {children}
    </blockquote>
  ),
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children, ...props }) => {
    const isBlock = Boolean(className) || String(children).includes('\n');
    if (isBlock) {
      return <CodeBlock className={className}>{children}</CodeBlock>;
    }
    return (
      <code dir="ltr" className={className} {...props}>
        {children}
      </code>
    );
  },
};

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = React.memo(
  ({ content, streaming = false }) => {
    const markdown = useMemo(() => normalizeMath(content, streaming), [content, streaming]);
    return (
      <StreamingContext.Provider value={streaming}>
        <div className="studylens-prose select-text">
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[[rehypeKatex, katexOptions], rehypeHighlight]}
            components={markdownComponents}
          >
            {markdown}
          </ReactMarkdown>
        </div>
      </StreamingContext.Provider>
    );
  }
);

MarkdownRenderer.displayName = 'MarkdownRenderer';
