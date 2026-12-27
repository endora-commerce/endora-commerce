import { describe, expect, it } from 'vitest';
import type { PuckDataTree } from '@endora-commerce/email-components/schema/envelope';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import { renderEmailHtml } from '@endora-commerce/email-components/render/render-email-html';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import { RELATED_PAYER_INVITATION_RECEIVED_DEFAULT, RELATED_PAYER_INVITATION_TO_REGISTER_DEFAULT } from './invitation-defaults.js';
import { RELATED_PAYER_ORDER_CANCELLED_DEFAULT, RELATED_PAYER_ORDER_PLACED_DEFAULT } from './payer-order-defaults.js';
import {
  RELATED_PAYER_REQUEST_DECIDED_DEFAULT,
  RELATED_PAYER_REQUEST_EXPIRED_DEFAULT,
  RELATED_PAYER_REQUEST_RECEIVED_DEFAULT,
} from './request-defaults.js';

/** Issue #3372 — each e-mail that asks the reader to act leads to where they act. */
const LANGUAGES = ['en-US', 'pl-PL'];
const LINK = 'https://shop.example.com/page-1';

/** Both parts of a default body as they are sent, the shared header and footer left out. */
function renderBody(defaults: { defaultContent: Record<string, unknown> }, language: string, context: Record<string, unknown>) {
  const tree = (defaults.defaultContent as { languages: Record<string, PuckDataTree> }).languages[language]!;
  return { html: renderDirectives(renderEmailHtml(tree), context), text: renderDirectives(renderEmailText(tree), context) };
}

describe('the link of a payer e-mail is a button (#3372)', () => {
  it.each([
    ['related_payer_invitation_to_register', RELATED_PAYER_INVITATION_TO_REGISTER_DEFAULT],
    ['related_payer_invitation_received', RELATED_PAYER_INVITATION_RECEIVED_DEFAULT],
    ['related_payer_request_received', RELATED_PAYER_REQUEST_RECEIVED_DEFAULT],
    ['related_payer_request_decided', RELATED_PAYER_REQUEST_DECIDED_DEFAULT],
    ['related_payer_request_expired', RELATED_PAYER_REQUEST_EXPIRED_DEFAULT],
    ['related_payer_order_placed', RELATED_PAYER_ORDER_PLACED_DEFAULT],
    ['related_payer_order_cancelled', RELATED_PAYER_ORDER_CANCELLED_DEFAULT],
  ])('%s', (_code, defaults) => {
    for (const language of LANGUAGES) {
      const { html, text } = renderBody(defaults, language, {
        registration: { url: LINK },
        payers: { url: LINK },
        order: { url: LINK },
      });
      const links = [...html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)];
      expect(links.map((link) => link[1])).toEqual([LINK]);
      expect(links[0]![2]).toMatch(/^\p{L}[\p{L} ]+$/u);
      expect(html.replace(/<[^>]+>/g, '')).not.toContain(LINK);
      expect(text).toContain(LINK);
    }
  });
});
