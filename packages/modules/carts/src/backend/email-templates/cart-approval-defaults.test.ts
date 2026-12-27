import { describe, expect, it } from 'vitest';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import { CART_APPROVAL_REQUESTED_DEFAULT, CART_APPROVED_DEFAULT, CART_REJECTED_DEFAULT } from './cart-approval-defaults.js';

/** Issue #3372 — each cart-approval e-mail leads to the cart it is about. */
const LANGUAGES = ['en-US', 'pl-PL'];
const LINK = 'https://shop.example.com/page-1';

/** Both parts of a default body as they are sent, the shared header and footer left out. */
function renderBody(defaults: { defaultContent: Record<string, unknown> }, language: string, context: Record<string, unknown>) {
  const tree = (defaults.defaultContent as { languages: Record<string, PuckDataTree> }).languages[language]!;
  return { html: renderDirectives(renderEmailHtml(tree), context), text: renderDirectives(renderEmailText(tree), context) };
}

describe('the link to the cart is a button (#3372)', () => {
  it.each([
    ['cart_approval_requested', CART_APPROVAL_REQUESTED_DEFAULT],
    ['cart_approved', CART_APPROVED_DEFAULT],
    ['cart_rejected', CART_REJECTED_DEFAULT],
  ])('%s', (_code, defaults) => {
    for (const language of LANGUAGES) {
      const { html, text } = renderBody(defaults, language, { cart: { url: LINK } });
      const links = [...html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)];
      expect(links.map((link) => link[1])).toEqual([LINK]);
      expect(links[0]![2]).toMatch(/^\p{L}[\p{L} ]+$/u);
      expect(html.replace(/<[^>]+>/g, '')).not.toContain(LINK);
      expect(text).toContain(LINK);
    }
  });
});
