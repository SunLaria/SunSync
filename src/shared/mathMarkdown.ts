/**
 * Every AI vendor writes math a little differently: `$$` glued to a multi-line formula, `\( \)` and
 * `\[ \]`, bare `\begin{align}` blocks, ```latex fences. remark-math only understands `$…$` and
 * `$$` on lines of their own, and swallows the rest of the answer when a fence never closes.
 * This rewrites all of those to the one form it reads reliably, leaving code untouched.
 *
 * No regex lookbehind here: the phone companion runs on older Safari versions too.
 */

const DISPLAY_ENVS = new Set([
  'equation', 'align', 'alignat', 'gather', 'multline', 'eqnarray', 'flalign', 'aligned', 'alignedat',
  'gathered', 'split', 'cases', 'rcases', 'dcases', 'array', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix',
  'vmatrix', 'Vmatrix', 'smallmatrix', 'CD',
]);

/** Commands that mean "this is a LaTeX document to copy", not a formula to show. */
const LATEX_DOCUMENT =
  /\\(documentclass|usepackage|begin\{(document|itemize|enumerate|figure|table|tabular|tikzpicture)\}|section|subsection|chapter|title|item|newcommand|includegraphics)/;

/** Environments KaTeX does not know, mapped to the closest one it does. */
function supportedEnvs(tex: string): string {
  return tex
    .replace(/\\(begin|end)\{eqnarray(\*?)\}/g, '\\$1{align$2}')
    .replace(/&\s*(=|\\leq?|\\geq?|\\approx|\\equiv|<|>)\s*&/g, (all, op: string) =>
      tex.includes('{eqnarray') ? `&${op} ` : all
    )
    .replace(/\\(begin|end)\{multline(\*?)\}/g, '\\$1{gather$2}')
    .replace(/\\(begin|end)\{flalign(\*?)\}/g, '\\$1{align$2}');
}

/** Index of `close` at or after `from`, skipping escaped characters such as `\\` and `\$`. */
function findClose(text: string, close: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text.startsWith(close, i)) return i;
    if (text[i] === '\\') i++;
  }
  return -1;
}

/** `$5 and $10` is money, `$x$` is math. */
function isInlineMath(body: string, next: string): boolean {
  if (!body.trim() || /\n[ \t]*\n/.test(body)) return false;
  if (/^\d[\d,.]*[kKmMbB%+]?(?=[\s–-])/.test(body) && /\d/.test(next)) return false;
  if (/[\\^_=]/.test(body)) return true;
  return !/^\s|\s$/.test(body) && !/\d/.test(next);
}

function convertText(text: string, before: string, streaming: boolean): string {
  let out = '';

  // The line being written, found without joining everything written so far on each formula:
  // copying a long message once per formula made big answers take quadratic time
  const currentLine = () => {
    const nl = out.lastIndexOf('\n');
    if (nl >= 0) return out.slice(nl + 1);
    return before.slice(before.lastIndexOf('\n') + 1) + out;
  };

  const inline = (body: string) => `$${body.trim()}$`;

  const display = (body: string) => {
    const tex = supportedEnvs(body);
    const line = currentLine();
    // Table rows and headings live on one line, so a block would break them
    if (/^\s*(\||#{1,6}\s)/.test(line)) {
      return inline(`\\displaystyle ${tex.replace(/\s*\n\s*/g, ' ').trim()}`);
    }
    // Stay inside the quote / list item the formula was written in
    const m = /^([ \t]*(?:>[ \t]?)*)([ \t]*(?:[-*+]|\d+[.)])[ \t]+)?/.exec(line);
    const prefix = (m?.[1] ?? '') + ' '.repeat(m?.[2]?.length ?? 0);
    const rows = tex
      .split('\n')
      .map((r) => r.replace(/^[ \t]*(?:>[ \t]?)*/, '').trimEnd())
      .filter(Boolean);
    const lead = line.trim() === '' ? line.slice(prefix.length) && '\n' + prefix : '\n' + prefix;
    return `${lead}$$\n${rows.map((r) => prefix + r).join('\n')}\n${prefix}$$\n${prefix}`;
  };

  /** A formula that has not closed yet: hidden while it is being written, plain text otherwise. */
  const unclosed = (raw: string) => (streaming && !/\n[ \t]*\n/.test(raw) ? '…' : null);

  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const two = text.slice(i, i + 2);

    if (two === '\\[' || two === '\\(') {
      const isBlock = two === '\\[';
      const end = findClose(text, isBlock ? '\\]' : '\\)', i + 2);
      const body = end < 0 ? '' : text.slice(i + 2, end);
      if (end >= 0 && body.trim() && (isBlock || !/\n[ \t]*\n/.test(body))) {
        out += isBlock ? display(body) : inline(body);
        i = end + 2;
        continue;
      }
      const hidden = end < 0 ? unclosed(text.slice(i)) : null;
      if (hidden) return out + hidden;
    } else if (c === '\\') {
      const env = /^\\begin\{([A-Za-z]+)(\*?)\}/.exec(text.slice(i, i + 24));
      if (env && DISPLAY_ENVS.has(env[1])) {
        const closeTag = `\\end{${env[1]}${env[2]}}`;
        const end = text.indexOf(closeTag, i);
        if (end >= 0) {
          out += display(text.slice(i, end + closeTag.length));
          i = end + closeTag.length;
          continue;
        }
        const hidden = unclosed(text.slice(i));
        if (hidden) return out + hidden;
      }
      out += two;
      i += 2;
      continue;
    } else if (two === '$$') {
      const end = findClose(text, '$$', i + 2);
      if (end >= 0 && text.slice(i + 2, end).trim()) {
        out += display(text.slice(i + 2, end));
        i = end + 2;
        continue;
      }
      const hidden = end < 0 ? unclosed(text.slice(i)) : null;
      if (hidden) return out + hidden;
      out += '\\$\\$';
      i += 2;
      continue;
    } else if (c === '$') {
      const end = findClose(text, '$', i + 1);
      if (end > 0 && isInlineMath(text.slice(i + 1, end), text[end + 1] ?? '')) {
        out += inline(text.slice(i + 1, end));
        i = end + 1;
        continue;
      }
      out += '\\$';
      i += 1;
      continue;
    }

    out += c;
    i += 1;
  }
  return out;
}

/** A ```latex fence that only holds a formula becomes a formula; real documents stay code. */
function convertFence(block: string): string {
  const m = /^([ \t>]*)(?:`{3,}|~{3,})[ \t]*(latex|tex|katex)[ \t]*\n([\s\S]*?)\n[ \t>]*(?:`{3,}|~{3,})[ \t]*$/i.exec(block);
  if (!m || LATEX_DOCUMENT.test(m[3])) return block;
  const body = m[3]
    .trim()
    .replace(/^(\$\$|\\\[)/, '')
    .replace(/(\$\$|\\\])$/, '')
    .trim();
  if (!body || body.includes('$') || body.includes('%') || body.includes('\\[')) return block;
  const rows = supportedEnvs(body).split('\n').filter((r) => r.trim());
  return `${m[1]}$$\n${rows.map((r) => m[1] + r.trim()).join('\n')}\n${m[1]}$$`;
}

export function normalizeMath(markdown: string, streaming = false): string {
  if (!/[$\\]/.test(markdown)) return markdown;

  let out = '';
  let text = '';
  const flush = (isLast: boolean) => {
    if (text) out += convertText(text, out, streaming && isLast);
    text = '';
  };

  const lines = markdown.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const eol = n < lines.length - 1 ? '\n' : '';
    const fence = /^[ \t>]*(?:[-*+][ \t]+|\d+[.)][ \t]+)?(`{3,}|~{3,})([^`]*)$/.exec(lines[n]);
    if (fence) {
      flush(false);
      const block = [lines[n]];
      const closing = new RegExp(`^[ \\t>]*${fence[1][0]}{${fence[1].length},}[ \\t]*$`);
      while (++n < lines.length) {
        block.push(lines[n]);
        if (closing.test(lines[n])) break;
      }
      out += convertFence(block.join('\n')) + (n < lines.length - 1 ? '\n' : '');
      continue;
    }
    // Inline code keeps its dollars and backslashes
    const line = lines[n] + eol;
    let at = 0;
    const ticks = /(`+)([\s\S]*?[^`])\1(?!`)/g;
    for (let m = ticks.exec(line); m; m = ticks.exec(line)) {
      text += line.slice(at, m.index);
      flush(false);
      out += m[0];
      at = m.index + m[0].length;
    }
    text += line.slice(at);
  }
  flush(true);
  return out;
}
