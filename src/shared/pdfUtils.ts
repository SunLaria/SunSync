/** Title of a generated document: its first Markdown heading, otherwise the first line of text. */
export function extractDocumentTitle(markdown: string, fallback = 'SunSync'): string {
  const lines = markdown.split('\n').map((l) => l.trim()).filter(Boolean);
  const heading = lines.find((l) => /^#{1,3}\s+/.test(l));
  const raw = (heading ?? lines[0] ?? '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/[*_`~$[\]]/g, '')
    .trim();
  return raw.slice(0, 80) || fallback;
}

/** A document is laid out right-to-left when Hebrew / Arabic letters rival the Latin ones. */
export function isRtlDocument(markdown: string): boolean {
  const prose = markdown.replace(/```[\s\S]*?```/g, '').replace(/\$[^$]*\$/g, '');
  const rtl = prose.match(/[\u0590-\u06FF]/g)?.length ?? 0;
  const latin = prose.match(/[A-Za-z]/g)?.length ?? 0;
  return rtl > 0 && rtl * 2 >= latin;
}
