import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyTextToClipboard } from '@shared/clipboard';
import { selectedText } from '@shared/penSelection';
import type { CopyBubblePosition } from '@shared/usePenScroll';

interface PenCopyBubbleProps {
  position: CopyBubblePosition | null;
  isHe: boolean;
  onDone: () => void;
}

/** "Copy" next to text selected with the pen, which gets no menu of its own. */
export const PenCopyBubble: React.FC<PenCopyBubbleProps> = ({ position, isHe, onDone }) => {
  const [copied, setCopied] = useState(false);
  if (!position) return null;

  const copy = async () => {
    const text = selectedText(window.getSelection());
    if (!text || !(await copyTextToClipboard(text))) return;
    setCopied(true);
    window.setTimeout(() => {
      setCopied(false);
      onDone();
    }, 900);
  };

  return (
    <button
      type="button"
      style={{ left: position.left, top: position.top }}
      // Keeps the selection: no mouse press reaches the page
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => void copy()}
      className="fixed z-[70] flex items-center gap-1.5 rounded-full border border-indigo-300/40 bg-[#2b2f66] px-3.5 py-2 text-xs font-semibold text-white shadow-[0_10px_30px_rgba(0,0,0,0.45)] animate-pop-in"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? (isHe ? 'הועתק' : 'Copied') : isHe ? 'העתק' : 'Copy'}
    </button>
  );
};
