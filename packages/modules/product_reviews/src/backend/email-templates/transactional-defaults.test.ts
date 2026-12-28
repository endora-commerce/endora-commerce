import { describe, expect, it } from 'vitest';
import { renderDirectives } from '@endora-commerce/email-components/directives/directive-engine';
import { renderEmailText } from '@endora-commerce/email-components/render/render-email-text';
import { manifest } from '../../manifest.js';
import { REVIEW_REQUEST_EMAIL_CODE, REVIEW_REQUEST_EMAIL_DEFAULT } from './transactional-defaults.js';

/** `specs/215-product-reviews/` T101 — the review-request e-mail the module ships, in both languages. */
describe('the review-request e-mail', () => {
  it('has a subject and a body in each language, each body with the product links and the withdrawal link', () => {
    const { defaultSubject, defaultContent } = REVIEW_REQUEST_EMAIL_DEFAULT;
    expect(Object.keys(defaultSubject)).toEqual(['en-US', 'pl-PL']);
    expect(Object.keys(defaultContent.languages)).toEqual(['en-US', 'pl-PL']);
    for (const language of ['en-US', 'pl-PL'] as const) {
      expect(defaultSubject[language]).toContain('{{var order.businessId}}');
      const body = JSON.stringify(defaultContent.languages[language]);
      expect(body).toContain('{{for product in products}}');
      expect(body).toContain('{{var product.url}}');
      expect(body).toContain('{{var withdrawalUrl}}');
    }
  });

  it.each(['en-US', 'pl-PL'] as const)('gives its links words, and the text part their addresses (issue #3180, %s)', (language) => {
    const tree = REVIEW_REQUEST_EMAIL_DEFAULT.defaultContent.languages[language];
    expect(JSON.stringify(tree)).not.toMatch(/>\{\{var [\w.]*[uU]rl\}\}</);
    const text = renderDirectives(renderEmailText(tree, { language }), {
      products: [{ name: 'Drill', url: 'https://shop.test/p/drill' }],
      withdrawalUrl: 'https://shop.test/withdraw?t=1',
    });
    expect(text).toContain('Drill: https://shop.test/p/drill');
    expect(text).toContain(': https://shop.test/withdraw?t=1');
  });

  it('uses no variable the manifest does not declare, and leaves none out', () => {
    const [email] = manifest.transactionalEmails ?? [];
    expect(email?.code).toBe(REVIEW_REQUEST_EMAIL_CODE);
    const used = JSON.stringify(REVIEW_REQUEST_EMAIL_DEFAULT).matchAll(/\{\{(?:var|if|for product in) ([\w.]+)\}\}/g);
    const names = new Set([...used].map((match) => match[1]!).filter((name) => !name.startsWith('product.')));
    expect([...names].sort()).toEqual((email?.variables ?? []).map((variable) => variable.key).sort());
  });
});
