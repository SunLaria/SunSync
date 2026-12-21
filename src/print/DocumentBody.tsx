import React, { useEffect, useId, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { katexOptions } from '@shared/mathConfig';
import { normalizeMath } from '@shared/mathMarkdown';
import { sanitizeSvg, svgToDataUrl } from '@shared/diagramUtils';
import 'katex/dist/katex.min.css';
import './document.css';

/** The document exactly as it is printed to PDF; also used for the in-app preview. */
/** Diagrams render asynchronously — printing waits until this drops back to zero. */
let pendingDiagrams = 0;
export const diagramsPending = () => pendingDiagrams > 0;

const Diagram: React.FC<{ kind: string; code: string }> = ({ kind, code }) => {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [svg, setSvg] = useState<string | null>(() => (kind === 'svg' ? sanitizeSvg(code) : null));

  useEffect(() => {
    if (kind !== 'mermaid') return;
    let cancelled = false;
    pendingDiagrams += 1;
    void (async () => {
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'default',
          // Plain SVG text: HTML labels live in <foreignObject>, which the sanitizer strips
          htmlLabels: false,
          flowchart: { htmlLabels: false },
        });
        const out = await mermaid.render(`print-mmd-${id}`, code.trim());
        if (!cancelled) setSvg(sanitizeSvg(out.svg));
      } catch {
        // invalid syntax: the source stays visible instead
      } finally {
        pendingDiagrams -= 1;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, code, id]);

  if (!svg) {
    return (
      <pre>
        <code>{code}</code>
      </pre>
    );
  }
  return (
    <figure dir="ltr">
      <img src={svgToDataUrl(svg)} alt="Diagram" />
    </figure>
  );
};

function textOf(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement(node)) {
    return textOf((node.props as { children?: React.ReactNode }).children);
  }
  return '';
}

/** Every text block picks its own direction so mixed Hebrew / English reads correctly. */
function autoDir(Tag: 'p' | 'li' | 'h1' | 'h2' | 'h3' | 'h4' | 'td' | 'th' | 'blockquote') {
  return function AutoDir({ children }: { children?: React.ReactNode }) {
    return <Tag dir="auto">{children}</Tag>;
  };
}

const components: Components = {
  p: autoDir('p'),
  li: autoDir('li'),
  h1: autoDir('h1'),
  h2: autoDir('h2'),
  h3: autoDir('h3'),
  h4: autoDir('h4'),
  td: autoDir('td'),
  th: autoDir('th'),
  blockquote: autoDir('blockquote'),
  pre: ({ children }) => {
    const child = React.Children.toArray(children)[0];
    if (React.isValidElement(child)) {
      const props = child.props as { className?: string; children?: React.ReactNode };
      const lang = /language-([\w-]+)/.exec(props.className || '')?.[1];
      if (lang === 'mermaid' || lang === 'svg') {
        return <Diagram kind={lang} code={textOf(props.children).replace(/\n$/, '')} />;
      }
    }
    return <pre>{children}</pre>;
  },
};

export const DocumentBody: React.FC<{ markdown: string }> = ({ markdown }) => (
  <ReactMarkdown
    remarkPlugins={[remarkGfm, remarkMath]}
    rehypePlugins={[[rehypeKatex, katexOptions], rehypeHighlight]}
    components={components}
  >
    {normalizeMath(markdown)}
  </ReactMarkdown>
);
