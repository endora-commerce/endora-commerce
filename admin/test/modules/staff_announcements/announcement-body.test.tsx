import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { MODULE_BUNDLE, en } from './fixtures';
import { AnnouncementBody } from '../../../../packages/modules/staff_announcements/src/admin/components/AnnouncementBody';

/**
 * The announcement's text — plain text with links (A-7, R-15;
 * `contracts/admin-ui.md` §3.7 — task T065). Never HTML, never markdown.
 */

function renderBody(text: string) {
  return renderWithI18n(<AnnouncementBody text={text} />, { staff_announcements: MODULE_BUNDLE });
}

describe('AnnouncementBody', () => {
  it('splits paragraphs on a blank line and keeps single line breaks', () => {
    const { container } = renderBody('First line\nsecond line\n\nSecond paragraph');
    const paragraphs = container.querySelectorAll('p');
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]?.querySelectorAll('br')).toHaveLength(1);
    expect(paragraphs[0]?.textContent).toBe('First linesecond line');
    expect(paragraphs[1]?.textContent).toBe('Second paragraph');
  });

  it('turns http and https addresses into links that open safely in a new tab', () => {
    const { container } = renderBody('See https://example.com/policy?a=1. Or http://intranet.local/x, please.');
    const links = [...container.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/policy?a=1', 'http://intranet.local/x']);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(link.textContent).toContain(en('body.newTab'));
    }
    // Trailing sentence punctuation stays text.
    expect(container.textContent).toContain('policy?a=1 ' + en('body.newTab') + '. Or');
  });

  it('leaves an address carrying a user name or password as plain text (review B10)', () => {
    const { container } = renderBody(
      'Log in at https://user:secret@intranet.example.com/x or https://admin@intranet.example.com/y, then https://example.com/ok.',
    );
    expect([...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://example.com/ok']);
    expect(container.textContent).toContain('https://user:secret@intranet.example.com/x or https://admin@intranet.example.com/y,');
  });

  it('lets a long address or an unbroken word wrap anywhere rather than widen its container (review B1)', () => {
    const { container } = renderBody(`https://example.com/${'a'.repeat(200)} ${'b'.repeat(200)}`);
    expect(container.firstElementChild?.className).toContain('[overflow-wrap:anywhere]');
    expect(container.firstElementChild?.className).toContain('min-w-0');
  });

  it('renders markup and script-like addresses as text, never as elements or links', () => {
    const { container } = renderBody('<script>alert(1)</script> <b>bold</b> javascript:alert(1) data:text/html,x <a href=javascript:alert(2)>x</a> ftp://files.local/a');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).toContain('<script>alert(1)</script>');
    expect(container.textContent).toContain('javascript:alert(1)');
  });

  it('is written without dangerouslySetInnerHTML', () => {
    const source = readFileSync(
      resolve(process.cwd(), '../packages/modules/staff_announcements/src/admin/components/AnnouncementBody.tsx'),
      'utf8',
    );
    expect(source).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
  });
});
