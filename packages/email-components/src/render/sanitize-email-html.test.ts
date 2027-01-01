import { describe, expect, it } from 'vitest';
import { emailHtmlToPlainText, linksAsWords, sanitizeEmailHtml } from './sanitize-email-html.js';

describe('sanitizeEmailHtml', () => {
  it('keeps whitelisted tags and strips script/style', () => {
    const out = sanitizeEmailHtml(
      '<p>Hi <strong>Ada</strong></p><script>alert(1)</script><style>p{color:red}</style>',
    );
    expect(out).toContain('<p>Hi <strong>Ada</strong></p>');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('<style');
    expect(out).not.toContain('alert');
  });

  it('preserves directive markers in text and href', () => {
    const out = sanitizeEmailHtml('<p>Order {{var order.id}}</p><a href="{{var product.url}}">Go</a>');
    expect(out).toContain('{{var order.id}}');
    expect(out).toContain('href="{{var product.url}}"');
  });

  it('blocks javascript: hrefs', () => {
    const out = sanitizeEmailHtml('<a href="javascript:alert(1)">x</a>');
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('<a');
  });

  it('keeps img tags with safe src and email-safe styles', () => {
    const out = sanitizeEmailHtml(
      '<p><img src="https://cdn.example/a.png" alt="Logo" width="120" onclick="evil()" /></p>',
    );
    expect(out).toContain('<img src="https://cdn.example/a.png" alt="Logo" width="120"');
    expect(out).toContain('max-width:100%');
    expect(out).not.toContain('onclick');
  });

  it('keeps host-relative asset img src (absolutized later at bake time)', () => {
    const out = sanitizeEmailHtml('<p><img src="/assets/file/abc" alt="" /></p>');
    expect(out).toContain('src="/assets/file/abc"');
  });

  it('strips img with javascript or data src', () => {
    expect(sanitizeEmailHtml('<img src="javascript:alert(1)" alt="x" />')).not.toContain('<img');
    expect(sanitizeEmailHtml('<img src="data:image/png;base64,xxx" alt="x" />')).not.toContain('<img');
  });

  it.each([
    '<<x>img src=x onerror=alert(1)>',
    '<<x>script>alert(1)<</x>/script>',
    '<<x>script>alert(1)</script>',
    '<scr<script>ipt>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<a href="&#106;avascript:alert(1)">x</a>',
    '<svg onload=alert(1)>',
    '<!--><img src=x onerror=alert(1)>-->',
    '<p title="x>"><img src=x onerror=alert(1)></p>',
  ])('renders %s without any markup outside the allowlist', (payload) => {
    const out = sanitizeEmailHtml(payload);
    expect(out).not.toMatch(/<(?!\/?(p|br|strong|b|em|i|u|s|a|ul|ol|li|span|h1|h2|h3|img)[\s/>])/i);
    expect(out).not.toMatch(/<[^>]*\son\w+\s*=/i);
    expect(out).not.toMatch(/<[^>]*javascript:/i);
  });

  it('escapes a stray "<" in text rather than dropping or emitting it', () => {
    expect(sanitizeEmailHtml('<p>a < b and <<x>c</p>')).toBe('<p>a &lt; b and &lt;c</p>');
  });

  it('converts sanitized HTML to plain text without losing directives', () => {
    const text = emailHtmlToPlainText(
      '<p>Hello {{var subscriber.email}}</p><p><img src="https://x/a.png" alt="Photo" /></p><p>Bye</p>',
    );
    expect(text).toContain('Hello {{var subscriber.email}}');
    expect(text).toContain('[Photo]');
    expect(text).toContain('Bye');
  });
});

describe('an address with several parameters', () => {
  it('is kept as it is, however often it is sanitized', () => {
    const html = '<a href="https://shop.test/p?a=1&amp;b=2" target="_blank" rel="noreferrer">See it</a>';
    expect(sanitizeEmailHtml(html)).toBe(html);
    expect(sanitizeEmailHtml('<a href="https://shop.test/p?a=1&b=2">See it</a>')).toBe(html);
  });
});

describe('linksAsWords (issue #3180)', () => {
  it.each([
    ['a link with words', '<a href="https://shop.test/p?a=1&amp;b=2">See it</a>', 'See it: https://shop.test/p?a=1&b=2'],
    ['a link whose words are its address', '<a href="https://shop.test/">https://shop.test/</a>', 'https://shop.test/'],
    ['an e-mail address', '<a href="mailto:a@shop.test">a@shop.test</a>', 'a@shop.test'],
    ['an address that is a variable', '<a href="{{var url}}">{{var name}}</a>', '{{var name}}{{if url}}: {{var url}}{{/if}}'],
    ['a linked image', '<a href="https://shop.test/"><img src="https://shop.test/a.png" alt="Offer" /></a>', '[Offer]: https://shop.test/'],
  ])('%s', (_name, html, expected) => {
    expect(emailHtmlToPlainText(linksAsWords(sanitizeEmailHtml(html)))).toBe(expected);
  });
});
