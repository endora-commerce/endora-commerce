import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { EmailFooterLegal, EmailRichText } from './config.js';
import { renderEmailHtml } from './render/render-email-html.js';

/**
 * The builder canvas draws a rich-text block and a footer block from the same
 * stored props the sent e-mail is rendered from, so the markup it shows is the
 * markup the e-mail carries: tags and attributes the e-mail drops are dropped
 * on the canvas too.
 */

/** The html the canvas element sets as its inner markup. */
function canvas(component: { render: unknown }, props: Record<string, unknown>): string {
  const element = (component.render as (p: Record<string, unknown>) => ReactElement)(props);
  const inner = (element.props as { dangerouslySetInnerHTML?: { __html?: unknown } }).dangerouslySetInnerHTML;
  return String(inner?.__html ?? '');
}

/** The inner markup of the one `<div>` a block renders into in the sent e-mail. */
function sentInner(type: string, props: Record<string, unknown>): string {
  const html = renderEmailHtml(
    { root: { props: {} }, content: [{ type, props: { id: 'b-1', ...props } }], zones: {} },
    { document: false },
  );
  const match = /<div style="[^"]*">([\s\S]*)<\/div><\/td><\/tr>/.exec(html);
  return match?.[1] ?? '';
}

const RICH_HTML = '<p>Hi</p><img src=x onerror="alert(1)"><p onclick="go()">There</p>';
const FOOTER_TEXT = 'Acme Ltd\n<img src=x onerror="alert(1)"><span onmouseover="go()">Street 1</span>';

describe('the e-mail builder canvas renders stored content the same way as the sent e-mail', () => {
  it('rich text: the canvas shows the markup the sent e-mail carries, without the dropped attributes', () => {
    const markup = canvas(EmailRichText, { html: RICH_HTML, align: 'left', content: null });
    expect(markup).not.toContain('onerror');
    expect(markup).not.toContain('onclick');
    expect(markup).not.toContain('<img');
    expect(markup).toContain('<p>Hi</p>');
    expect(markup).toBe(sentInner('transactional_emails.EmailRichText', { html: RICH_HTML, align: 'left' }));
  });

  it('rich text: an empty block still shows an empty paragraph on the canvas', () => {
    expect(canvas(EmailRichText, { html: '', align: 'left', content: null })).toBe('<p></p>');
  });

  it('footer: the canvas shows the markup the sent e-mail carries, without the dropped attributes', () => {
    const markup = canvas(EmailFooterLegal, { text: FOOTER_TEXT, align: 'center' });
    expect(markup).not.toContain('onerror');
    expect(markup).not.toContain('onmouseover');
    expect(markup).not.toContain('<img');
    expect(markup).toContain('Acme Ltd<br />');
    expect(markup).toBe(sentInner('transactional_emails.EmailFooterLegal', { text: FOOTER_TEXT, align: 'center' }));
  });

  it('footer: the unsubscribe link of the default footer is kept on the canvas', () => {
    const text = EmailFooterLegal.defaultProps!.text;
    const markup = canvas(EmailFooterLegal, { text, align: 'center' });
    expect(markup).toContain('<a href="{{var unsubscribeUrl}}" target="_blank" rel="noreferrer">Unsubscribe</a>');
    // The canvas shows the link the sent newsletter shows, not the directive wrapped around it.
    expect(markup).not.toContain('{{if');
  });
});
