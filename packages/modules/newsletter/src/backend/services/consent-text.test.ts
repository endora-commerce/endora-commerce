import { describe, expect, it } from 'vitest';
import type { InlineRichText, InlineRichNode } from '@endora-commerce/contracts';
import { normaliseConsentText } from './consent-text.js';

/**
 * `specs/196-newsletter-consents/` T012 — "sanitised on save" (FR-001,
 * research R-1). A consent text keeps its words, line breaks, bold, italic and
 * safe links; presentation (inline icons, emphasis) and unsafe link targets are
 * dropped before the document is stored, shown or snapshotted.
 */

function doc(content: InlineRichNode[]): InlineRichText {
  return { type: 'doc', content: [{ type: 'paragraph', content }] };
}

function link(href: string) {
  return { type: 'link' as const, attrs: { href, target: null } };
}

describe('normaliseConsentText (T012)', () => {
  it('keeps text, hard breaks, bold, italic and a safe link', () => {
    const input = doc([
      { type: 'text', text: 'I agree ', marks: [{ type: 'bold' }] },
      { type: 'hardBreak' },
      { type: 'text', text: 'to the ', marks: [{ type: 'italic' }] },
      { type: 'text', text: 'policy', marks: [link('https://example.test/privacy')] },
    ]);
    expect(normaliseConsentText(input)).toEqual(input);
  });

  it('drops inline icons and emphasis marks', () => {
    const output = normaliseConsentText(
      doc([
        { type: 'inlineIcon', attrs: { name: 'heart' } },
        { type: 'text', text: 'Yes', marks: [{ type: 'emphasis', attrs: { variant: 'highlight' } }, { type: 'bold' }] },
      ] as InlineRichNode[]),
    );
    expect(output).toEqual(doc([{ type: 'text', text: 'Yes', marks: [{ type: 'bold' }] }]));
  });

  it.each(['javascript:alert(1)', '//evil.test/x', 'data:text/html,hi', ' JavaScript:alert(1)', 'vbscript:x', 'ftp://x'])(
    'removes a link mark whose href is %s and keeps its text',
    (href) => {
      const output = normaliseConsentText(doc([{ type: 'text', text: 'policy', marks: [link(href)] }]));
      expect(output).toEqual(doc([{ type: 'text', text: 'policy' }]));
    },
  );

  it.each(['https://example.test/p', 'http://example.test/p', 'mailto:dpo@example.test', '/privacy-policy'])(
    'keeps a link to %s',
    (href) => {
      const input = doc([{ type: 'text', text: 'policy', marks: [link(href)] }]);
      expect(normaliseConsentText(input)).toEqual(input);
    },
  );

  it('keeps only the link href and target, not arbitrary attributes', () => {
    const output = normaliseConsentText(
      doc([
        {
          type: 'text',
          text: 'policy',
          marks: [{ type: 'link', attrs: { href: '/p', target: '_blank', onclick: 'x', class: 'y' } }],
        },
      ] as InlineRichNode[]),
    );
    expect(output).toEqual(
      doc([{ type: 'text', text: 'policy', marks: [{ type: 'link', attrs: { href: '/p', target: '_blank' } }] }]),
    );
  });

  it('refuses a document with no visible text', () => {
    expect(normaliseConsentText(doc([]))).toBeNull();
    expect(normaliseConsentText(doc([{ type: 'hardBreak' }, { type: 'text', text: '   ' }]))).toBeNull();
    expect(normaliseConsentText({ type: 'doc', content: [{ type: 'paragraph' }] })).toBeNull();
    expect(normaliseConsentText(doc([{ type: 'inlineIcon', attrs: { name: 'heart' } }] as InlineRichNode[]))).toBeNull();
  });

  it('drops paragraph attributes', () => {
    const output = normaliseConsentText({
      type: 'doc',
      content: [{ type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: 'Yes' }] }],
    });
    expect(output).toEqual(doc([{ type: 'text', text: 'Yes' }]));
  });
});
