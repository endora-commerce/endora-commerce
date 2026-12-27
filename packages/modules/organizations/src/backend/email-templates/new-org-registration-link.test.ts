import { describe, expect, it } from 'vitest';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import { NEW_ORG_REGISTRATION_DEFAULT } from './transactional-defaults.js';

/** Issue #3372 — the address is behind a button; only the plain text part spells it out. */
const LANGUAGES = ['en-US', 'pl-PL'];
const LINK = 'https://admin.example.com/page-1';

/** Both parts of a default body as they are sent, the shared header and footer left out. */
function renderBody(defaults: { defaultContent: Record<string, unknown> }, language: string, context: Record<string, unknown>) {
  const tree = (defaults.defaultContent as { languages: Record<string, PuckDataTree> }).languages[language]!;
  return { html: renderDirectives(renderEmailHtml(tree), context), text: renderDirectives(renderEmailText(tree), context) };
}

describe('the link to a new organization is a button (#3372)', () => {
  it.each([
    ['new_org_registration', NEW_ORG_REGISTRATION_DEFAULT],
  ])('%s', (_code, defaults) => {
    for (const language of LANGUAGES) {
      const { html, text } = renderBody(defaults, language, { adminUrl: LINK });
      const links = [...html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)];
      expect(links.map((link) => link[1])).toEqual([LINK]);
      expect(links[0]![2]).toMatch(/^\p{L}[\p{L} ]+$/u);
      expect(html.replace(/<[^>]+>/g, '')).not.toContain(LINK);
      expect(text).toContain(LINK);
    }
  });

  it('has no button and no address when the admin panel has none', () => {
    for (const language of LANGUAGES) {
      const { html, text } = renderBody(NEW_ORG_REGISTRATION_DEFAULT, language, { adminUrl: '', linkPath: '/organizations/org-1' });
      expect(html).not.toContain('<a ');
      expect(text).not.toContain('/organizations/');
    }
  });
});
