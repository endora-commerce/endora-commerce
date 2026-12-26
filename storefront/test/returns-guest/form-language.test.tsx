import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { tForLocale } from '../../lib/i18n/messages';
import { LocalePathProvider } from '../../lib/i18n/localized-link';
import { GuestLinkRequestForm } from '../../components/returns/GuestLinkRequestForm';

/**
 * Issue #3365 — an address without a language is redirected to the browser's language, so a form
 * that posts to one answers in another language than the page it is on.
 */
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const sources = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => join(dir, name));

describe('the forms of the returns area', () => {
  it('post to the address in the page’s language', () => {
    const state = {
      languages: [
        { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
        { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
      ],
      aliases: [],
      current: 'en-US',
    };
    const html = renderToString(
      <LocalePathProvider value={state as never}>
        <GuestLinkRequestForm t={tForLocale('en-US')} origin="entry" submit="returns.guest.invalid.send" />
      </LocalePathProvider>,
    );
    expect(html).toContain('action="/en/returns/guest/request"');
  });

  it.each([...sources('app/returns'), ...sources('app/(account)/returns'), ...sources('components/returns')])(
    '%s has no plain form with an address without a language',
    (file) => {
      expect(readFileSync(join(ROOT, file), 'utf8')).not.toMatch(/<form\b[^>]*action=("\/|\{action\})/);
    },
  );

  it('uploads a file to the address in the page’s language', () => {
    expect(readFileSync(join(ROOT, 'components/returns/AttachmentField.tsx'), 'utf8')).toContain("xhr.open('POST', localize(uploadAction))");
  });
});
