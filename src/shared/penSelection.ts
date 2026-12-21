/** Text selection helpers for the pen (see usePenScroll). */

export interface TextCaret {
  node: Node;
  offset: number;
}

export interface TextRange {
  node: Node;
  start: number;
  end: number;
}

type CaretDocument = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

/** The text position under a point, or null when it is outside `box`. */
export function caretFromPoint(box: Element, x: number, y: number): TextCaret | null {
  const doc = document as CaretDocument;
  let caret: TextCaret | null = null;
  if (doc.caretPositionFromPoint) {
    const pos = doc.caretPositionFromPoint(x, y);
    caret = pos && { node: pos.offsetNode, offset: pos.offset };
  } else if (doc.caretRangeFromPoint) {
    // Older Safari and WebView2
    const range = doc.caretRangeFromPoint(x, y);
    caret = range && { node: range.startContainer, offset: range.startOffset };
  }
  return caret && box.contains(caret.node) ? caret : null;
}

/** Start and end of the word touching `offset`; empty when there is no word there. */
export function wordBounds(text: string, offset: number): [number, number] {
  const isWord = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{M}\p{N}_'"׳״]/u.test(ch);
  let start = offset;
  let end = offset;
  while (start > 0 && isWord(text[start - 1])) start--;
  while (end < text.length && isWord(text[end])) end++;
  return [start, end];
}

export function wordAt(caret: TextCaret | null): TextRange | null {
  if (!caret) return null;
  if (caret.node.nodeType !== Node.TEXT_NODE) {
    return { node: caret.node, start: caret.offset, end: caret.offset };
  }
  const [start, end] = wordBounds(caret.node.textContent ?? '', caret.offset);
  return { node: caret.node, start, end };
}

/**
 * The selected text, with every formula written as its LaTeX source (`$…$`, `$$…$$`) instead of
 * the letters KaTeX draws it with. A formula touched by the selection is copied whole.
 */
export function selectedText(selection: Selection | null): string {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return '';
  const range = selection.getRangeAt(0).cloneRange();
  const formulaAt = (node: Node) => {
    const el = node instanceof Element ? node : node.parentElement;
    const katex = el?.closest('.katex');
    return katex ? (katex.closest('.katex-display') ?? katex) : null;
  };
  const startFormula = formulaAt(range.startContainer);
  if (startFormula) range.setStartBefore(startFormula);
  const endFormula = formulaAt(range.endContainer);
  if (endFormula) range.setEndAfter(endFormula);

  const box = document.createElement('div');
  box.appendChild(range.cloneContents());
  box.querySelectorAll('.katex').forEach((katex) => {
    const tex = katex.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    const display = Boolean(katex.closest('.katex-display'));
    const text = tex ? (display ? `\n$$${tex}$$\n` : `$${tex}$`) : (katex.textContent ?? '');
    (katex.closest('.katex-display') ?? katex).replaceWith(document.createTextNode(text));
  });
  // innerText keeps the line breaks between paragraphs, but only for laid-out elements
  box.style.cssText = 'position:fixed;left:-99999px;top:0;white-space:normal;';
  document.body.appendChild(box);
  const text = box.innerText;
  box.remove();
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/** Selects from the anchor to the caret, always keeping the whole anchor word inside. */
export function extendSelection(anchor: TextRange, caret: TextCaret) {
  // An answer that is still being written can replace its text nodes under the pen
  if (!anchor.node.isConnected) return;
  const range = document.createRange();
  range.setStart(anchor.node, anchor.start);
  range.setEnd(anchor.node, anchor.end);
  const side = range.comparePoint(caret.node, caret.offset);
  const selection = window.getSelection();
  if (side < 0) selection?.setBaseAndExtent(anchor.node, anchor.end, caret.node, caret.offset);
  else if (side > 0) selection?.setBaseAndExtent(anchor.node, anchor.start, caret.node, caret.offset);
  else selection?.setBaseAndExtent(anchor.node, anchor.start, anchor.node, anchor.end);
}
