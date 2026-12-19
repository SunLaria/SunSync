import { describe, expect, it } from 'vitest';
import { extractDocumentTitle, isRtlDocument } from '../pdfUtils';

describe('PDF document helpers', () => {
  it('takes the title from the first heading', () => {
    expect(extractDocumentTitle('intro\n## **סיכום** פרק 3\ntext')).toBe('סיכום פרק 3');
    expect(extractDocumentTitle('', 'fallback')).toBe('fallback');
  });

  it('detects right-to-left documents, ignoring code', () => {
    expect(isRtlDocument('# סיכום\nזהו טקסט עם TCP\n```js\nconst abcdefghijklmnop = 1;\n```')).toBe(true);
    expect(isRtlDocument('# Summary of chapter three')).toBe(false);
  });
});
