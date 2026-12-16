import { describe, expect, it } from 'vitest';
import { sanitizeSvg, svgToDataUrl } from '../diagramUtils';

describe('SVG diagram sanitizer', () => {
  it('preserves valid clean vector diagrams and adds xmlns if missing', () => {
    const input = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="blue" /></svg>';
    const clean = sanitizeSvg(input);
    expect(clean).not.toBeNull();
    expect(clean).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(clean).toContain('<circle');
    expect(svgToDataUrl(clean!)).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
  });

  it('strips scripts, event handlers, foreignObject, and javascript URIs', () => {
    const malicious = `
      <svg onload="alert(1)" viewBox="0 0 100 100">
        <script>alert("xss")</script>
        <foreignObject><div>evil</div></foreignObject>
        <a xlink:href="javascript:alert(2)" onclick="steal()">
          <rect width="50" height="50" />
        </a>
      </svg>
    `;
    const clean = sanitizeSvg(malicious);
    expect(clean).not.toBeNull();
    expect(clean!.toLowerCase()).not.toContain('<script');
    expect(clean!.toLowerCase()).not.toContain('foreignobject');
    expect(clean!.toLowerCase()).not.toContain('onload');
    expect(clean!.toLowerCase()).not.toContain('onclick');
    expect(clean!.toLowerCase()).not.toContain('javascript:');
    expect(clean).toContain('<rect');
  });

  it('returns null for non-SVG input', () => {
    expect(sanitizeSvg('')).toBeNull();
    expect(sanitizeSvg('<div>hello</div>')).toBeNull();
  });
});
