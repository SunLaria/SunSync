import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { describe, expect, it } from 'vitest';
import { katexOptions } from '../mathConfig';
import { normalizeMath } from '../mathMarkdown';

const render = (md: string, streaming = false) =>
  renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      { remarkPlugins: [remarkGfm, remarkMath], rehypePlugins: [[rehypeKatex, katexOptions]] },
      normalizeMath(md, streaming)
    )
  );
const formulas = (html: string) => (html.match(/class="katex"/g) ?? []).length;
const blocks = (html: string) => (html.match(/katex-display/g) ?? []).length;
const broken = (html: string) => /katex-error|cc0000|currentColor/i.test(html);

describe('math from every AI vendor', () => {
  it('renders the reported answer: $$ glued to a multi-line formula', () => {
    const html = render(
      '## המשוואות\n\n$$\\begin{aligned}\n&(1)\\ -2x=2\\lambda x-\\mu\\\\\n&(2)\\ 0=2\\lambda y+\\mu\\\\\n&(3)\\ 0=2\\lambda z\n\\end{aligned}$$\nועוד שני האילוצים: $y=x$ ו-$x^2+y^2+z^2=4$.\n\n## פתרון\n\n**מקרה א: $\\lambda=0$** נקבל $\\mu=0$.\n\n$$\\boxed{\\max f=4\\ \\text{ב-}(0,0,\\pm2)}$$'
    );
    expect(broken(html)).toBe(false);
    expect(blocks(html)).toBe(2);
    expect(formulas(html)).toBe(6);
    expect(html.match(/<h2/g)).toHaveLength(2);
    expect(html).toContain('<strong>');
  });

  it.each([
    ['\\( \\)', 'a \\(x^2\\) b', 1, 0],
    ['\\[ \\]', 'text\n\\[\nx^2 \\\\[4pt] y\n\\]\nmore', 1, 1],
    ['one-line $$', '$$x^2$$', 1, 1],
    ['$$ after text', 'לכן $$x^2$$ וזהו', 1, 1],
    ['bare align', '\\begin{align}\na&=b\\\\\nc&=d\n\\end{align}', 1, 1],
    ['bare align*', 'x\n\\begin{align*}\na&=b\n\\end{align*}\ny', 1, 1],
    ['eqnarray', '\\begin{eqnarray}\na&=&b\n\\end{eqnarray}', 1, 1],
    ['multline', '\\begin{multline}\na+b\\\\ +c\n\\end{multline}', 1, 1],
    ['latex fence', '```latex\n\\frac{a}{b}\n```', 1, 1],
    ['fence with $$', '```latex\n$$\nx\n$$\n```', 1, 1],
    ['spaced dollars', 'a $ x_1 $ b', 1, 0],
    ['in a list', '- one\n- $$x^2$$\n- \\[y\\]', 2, 2],
    ['numbered list', '1. first: $$x$$\n2. second', 1, 1],
    ['in a quote', '> \\[\n> x^2\n> \\]\n> end', 1, 1],
    ['in a table', '| a | b |\n|---|---|\n| $$x^2$$ | \\(y\\) |', 2, 0],
    ['in a heading', '## $$x^2$$', 1, 0],
  ])('%s', (_name, md, count, display) => {
    const html = render(md);
    expect(broken(html)).toBe(false);
    expect(formulas(html)).toBe(count);
    expect(blocks(html)).toBe(display);
  });

  it('keeps list numbering and table structure around display math', () => {
    expect(render('1. first: $$x$$\n2. second').match(/<li/g)).toHaveLength(2);
    expect(render('| a | b |\n|---|---|\n| $$x^2$$ | \\(y\\) |').match(/<td/g)).toHaveLength(2);
  });

  it.each([
    '\\ce{2H2 + O2 -> 2H2O}', '\\dv{x}', '\\dv{f}{x}', '\\dv[2]{f}{x}', '\\pdv{f}{x}', '\\qty(\\frac{a}{b})',
    '\\qty{5}{m}', '\\abs{x}', '\\norm{\\vec v}', '\\grad f', '\\curl F', '\\SI{5}{\\meter\\per\\second\\squared}',
    '\\unit{kg}', '\\label{eq1} x', '\\eqref{eq1}', '\\hdots', '20\\textdegree', '\\mathds{1}', '\\mathbbm{R}',
    '\\sgn x', '\\tr A', '\\mathbb{R}', '\\mathcal{L}', '\\mathfrak{g}', '\\mathscr{F}', '\\bm{x}',
  ])('knows %s', (tex) => {
    const html = render(`$${tex}$`);
    expect(broken(html)).toBe(false);
    expect(formulas(html)).toBe(1);
  });

  it('leaves money alone', () => {
    for (const md of ['costs $5 and $10 total', 'between $5M and $10M', 'מחיר 10$ או 20$', '$5 per item']) {
      expect(formulas(render(md))).toBe(0);
      expect(render(md)).toContain('$');
    }
    expect(formulas(render('$5 per item, while $x$ grows'))).toBe(1);
  });

  it('never touches code', () => {
    for (const md of [
      '```python\nprint("$$a$$ \\(b\\)")\n```',
      '```bash\necho $HOME $PATH\n```',
      '```latex\n\\documentclass{article}\n\\begin{document}\n$x$\n\\end{document}\n```',
      'use `$x$` and `\\(y\\)`',
      '```pdf\n# T\n\\[x\\]\n```',
    ]) {
      expect(normalizeMath(md)).toBe(md);
    }
  });

  it('shows broken or unknown commands without red', () => {
    for (const md of ['$\\notacommand{x}$', '$\\frac{1$', '$$\\begin{aligned} x$$\n\nafter **bold**']) {
      const html = render(md);
      expect(html).not.toMatch(/cc0000/i);
    }
    expect(render('$$\\begin{aligned} x$$\n\nafter **bold**')).toContain('<strong>bold</strong>');
  });

  it('hides a half-written formula while streaming, and recovers when it never closes', () => {
    expect(normalizeMath('so $$\\frac{a', true)).toBe('so …');
    expect(normalizeMath('so \\[\\frac{a', true)).toBe('so …');
    expect(render('open $$ x\n\nnext **bold**')).toContain('<strong>bold</strong>');
  });
});
