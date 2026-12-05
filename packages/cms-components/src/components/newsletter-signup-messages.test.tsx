// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { Render, type Config, type Data } from '@puckeditor/core';
import { describe, expect, it, vi } from 'vitest';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import { defaultPageBuilderConfig } from '../index.js';
import { blockDataKey, newsletterConsentsDataRequest } from '../utils/block-data.js';
import { CatalogPreviewProvider } from './catalog-preview-context.js';
import { CmsRenderProvider, type CmsNewsletterSignupText, type CmsRenderLocation } from './render-context.js';

// Puck's drag-and-drop layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * `specs/200-carousel-bleed-signup-required/` US3 — the sign-up's messages
 * (subscribed, confirmation sent, consent missing, invalid e-mail, no topic,
 * unavailable) read the page's language. A block's own text wins. Before,
 * only the fields and the consents-changed messages did: a block stored its
 * English defaults, and a block without messages read English, so a Polish
 * page showed English errors. A stored text equal to the English default is
 * the default, not the editor's own text.
 */

const config = defaultPageBuilderConfig as Config;
const defaults = (config.components['newsletter.Signup']?.defaultProps ?? {}) as Record<string, unknown>;
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const CONSENT: PublicNewsletterConsent = {
  code: 'newsletter_marketing',
  type: 'marketing',
  required: true,
  position: 0,
  text: doc('I agree') as PublicNewsletterConsent['text'],
  language: 'pl-PL',
};
const POLISH: CmsNewsletterSignupText = {
  pending: 'Prawie gotowe: sprawdź skrzynkę.',
  active: 'Dziękujemy, zapis jest aktywny.',
  consent: 'Zaznacz zgodę, aby się zapisać.',
  email: 'Podaj prawidłowy adres e-mail.',
  topics: 'Wybierz co najmniej jeden temat.',
  unavailable: 'Zapis jest teraz niedostępny.',
};

function dom(props: Record<string, unknown>, location: CmsRenderLocation, text?: CmsNewsletterSignupText): HTMLElement {
  const signup = {
    type: 'newsletter.Signup',
    props: { ...defaults, id: 'signup-1', topics: [{ label: 'Offers', tagCode: 'offers' }], topicsRequired: true, ...props },
  };
  const data = { [blockDataKey(newsletterConsentsDataRequest())]: { items: [CONSENT] } };
  const host = document.createElement('div');
  host.innerHTML = renderToString(
    <CmsRenderProvider embeds={{ blocks: {}, templates: {} }} location={location} {...(text ? { newsletterSignupText: text } : {})}>
      <CatalogPreviewProvider data={data}>
        <Render config={config} data={{ root: { props: {} }, content: [signup] as Data['content'] }} />
      </CatalogPreviewProvider>
    </CmsRenderProvider>,
  );
  return host;
}

const status = (host: HTMLElement) => host.querySelector('[role="status"]')?.textContent?.trim();
const errors = (host: HTMLElement) => [...host.querySelectorAll('.cmsc-pb-signup__error')].map((e) => e.textContent?.trim());
const at = (query: Record<string, string>): CmsRenderLocation => ({ path: '/landing', query });

describe('newsletter.Signup messages in the page language', () => {
  it('a block that stored the English defaults reads the page language', () => {
    expect(status(dom({}, at({ newsletter: 'pending' }), POLISH))).toBe(POLISH.pending);
    expect(status(dom({}, at({ newsletter: 'active' }), POLISH))).toBe(POLISH.active);
    expect(errors(dom({}, at({ newsletter: 'error', reason: 'email' }), POLISH))).toContain(POLISH.email);
    expect(errors(dom({}, at({ newsletter: 'error', reason: 'topics' }), POLISH))).toContain(POLISH.topics);
    expect(errors(dom({}, at({ newsletter: 'error', reason: 'consent' }), POLISH))).toContain(POLISH.consent);
    expect(status(dom({}, at({ newsletter: 'error', reason: 'unavailable' }), POLISH))).toBe(POLISH.unavailable);
  });

  it('a block without messages reads the page language too', () => {
    expect(status(dom({ messages: undefined }, at({ newsletter: 'pending' }), POLISH))).toBe(POLISH.pending);
    expect(errors(dom({ messages: {} }, at({ newsletter: 'error', reason: 'email' }), POLISH))).toContain(POLISH.email);
  });

  it("the block's own text wins", () => {
    const own = { messages: { pending: 'Sprawdź pocztę!', email: 'Zły e-mail.' } };
    expect(status(dom(own, at({ newsletter: 'pending' }), POLISH))).toBe('Sprawdź pocztę!');
    expect(errors(dom(own, at({ newsletter: 'error', reason: 'email' }), POLISH))).toContain('Zły e-mail.');
  });

  it('without the page language (the editor), English', () => {
    expect(status(dom({ messages: undefined }, at({ newsletter: 'pending' })))).toBe(
      (defaults['messages'] as Record<string, string>)['pending'],
    );
  });
});
