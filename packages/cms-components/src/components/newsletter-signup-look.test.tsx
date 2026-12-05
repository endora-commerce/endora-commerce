// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToString } from 'react-dom/server';
import { Render, type Config, type Data } from '@puckeditor/core';
import { describe, expect, it, vi } from 'vitest';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import { defaultPageBuilderConfig } from '../index.js';
import { blockDataKey, newsletterConsentsDataRequest } from '../utils/block-data.js';
import { CatalogPreviewProvider } from './catalog-preview-context.js';
import { CmsRenderProvider } from './render-context.js';

// Puck's drag-and-drop layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * `specs/199-page-builder-instance-batch/` US4 — `newsletter.Signup` fits the
 * page it stands on: the labels' and the topics' size and weight, the consent
 * and footnote text's size and italics, and an outlined e-mail field. Every
 * option unset renders today's markup.
 */

const config = defaultPageBuilderConfig as Config;
const defaults = (config.components['newsletter.Signup']?.defaultProps ?? {}) as Record<string, unknown>;
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../styles/cms-components.css'), 'utf8').replace(/\s+/g, '');

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const CONSENT: PublicNewsletterConsent = {
  code: 'newsletter_marketing',
  type: 'marketing',
  required: true,
  position: 0,
  text: doc('I agree') as PublicNewsletterConsent['text'],
  language: 'en-US',
};

const BASE = {
  topics: [{ label: 'Offers', tagCode: 'offers' }],
  attributes: [{ key: 'company', type: 'text', label: 'Company' }],
  footnote: doc('We process your data.'),
};

function dom(props: Record<string, unknown>): HTMLElement {
  const signup = { type: 'newsletter.Signup', props: { ...defaults, id: 'signup-1', ...BASE, ...props } };
  const data = { [blockDataKey(newsletterConsentsDataRequest())]: { items: [CONSENT] } };
  const host = document.createElement('div');
  host.innerHTML = renderToString(
    <CmsRenderProvider embeds={{ blocks: {}, templates: {} }}>
      <CatalogPreviewProvider data={data}>
        <Render config={config} data={{ root: { props: {} }, content: [signup] as Data['content'] }} />
      </CatalogPreviewProvider>
    </CmsRenderProvider>,
  );
  return host;
}

const q = (host: HTMLElement, selector: string) => host.querySelector<HTMLElement>(selector)!;
const emailLabel = (host: HTMLElement) => q(host, '.cmsc-pb-signup__row .cmsc-pb-signup__label');
const attributeLabel = (host: HTMLElement) => q(host, '.cmsc-pb-signup__attributes .cmsc-pb-signup__label');
const legend = (host: HTMLElement) => q(host, '.cmsc-pb-signup__legend');
const topicLabel = (host: HTMLElement) => q(host, '.cmsc-pb-signup__topics .cmsc-pb-signup__check label');
const consentLabel = (host: HTMLElement) => q(host, '.cmsc-pb-signup__consent label');
const footnote = (host: HTMLElement) => q(host, '.cmsc-pb-signup__footnote');
const rootOf = (host: HTMLElement) => q(host, '.cmsc-pb-signup');

async function fieldKeys(props: Record<string, unknown>): Promise<string[]> {
  const component = config.components['newsletter.Signup']!;
  const fields = await component.resolveFields!(
    { props: { ...defaults, id: 's', ...props } } as never,
    { fields: component.fields, changed: {}, lastFields: null, lastData: null, appState: {}, parent: null } as never,
  );
  return Object.keys(fields);
}

describe('newsletter.Signup look', () => {
  it('unset: no style on the texts and no look class, as today', () => {
    const host = dom({});
    for (const element of [emailLabel(host), attributeLabel(host), legend(host), topicLabel(host), consentLabel(host), footnote(host)]) {
      expect(element.getAttribute('style')).toBeNull();
    }
    expect(rootOf(host).className).toBe('cmsc-pb-signup cmsc-pb-signup--boxed');
    for (const key of ['labelSize', 'labelWeight', 'topicSize', 'topicWeight', 'noteSize', 'noteItalic', 'fieldStyle']) {
      expect(defaults[key]).toBeUndefined();
    }
  });

  it('the labels\' size and weight apply to the e-mail label, the fields\' labels and the topics legend', () => {
    const host = dom({ labelSize: 'custom', labelSizePx: 13, labelWeight: 700 });
    for (const element of [emailLabel(host), attributeLabel(host), legend(host)]) {
      expect(element.style.fontSize).toBe('13px');
      expect(element.style.fontWeight).toBe('700');
    }
    expect(topicLabel(host).getAttribute('style')).toBeNull();
  });

  it('the topics\' size and weight apply to the topic labels only', () => {
    const host = dom({ topicSize: 'custom', topicSizePx: 15, topicWeight: 500 });
    expect(topicLabel(host).style.fontSize).toBe('15px');
    expect(topicLabel(host).style.fontWeight).toBe('500');
    expect(legend(host).getAttribute('style')).toBeNull();
    expect(consentLabel(host).getAttribute('style')).toBeNull();
  });

  it('the note size applies to the consents and the footnote; italics is a class the stylesheet reads', () => {
    const host = dom({ noteSize: 'custom', noteSizePx: 12, noteItalic: true });
    expect(consentLabel(host).style.fontSize).toBe('12px');
    expect(footnote(host).style.fontSize).toBe('12px');
    expect(rootOf(host).classList.contains('cmsc-pb-signup--notes-italic')).toBe(true);
    expect(css).toContain('.cmsc-pb-signup--notes-italic:is(.cmsc-pb-signup__consentlabel,.cmsc-pb-signup__footnote){font-style:italic;}');
  });

  it('the outlined e-mail field: a class, a transparent fill and the text colour for the border, text and placeholder', () => {
    const host = dom({ fieldStyle: 'outline' });
    expect(rootOf(host).classList.contains('cmsc-pb-signup--field-outline')).toBe(true);
    expect(css).toContain('.cmsc-pb-signup--field-outline:is(.cmsc-pb-signup__input,.cmsc-pb-signup__control){border-color:currentColor;background:transparent;color:inherit;}');
    expect(css).toContain('.cmsc-pb-signup--field-outline.cmsc-pb-signup__input::placeholder{color:currentColor;opacity:0.7;}');
    expect(dom({ fieldStyle: 'filled' }).querySelector('.cmsc-pb-signup--field-outline')).toBeNull();
  });

  it('offers the px size with Custom only, and the topics\' fields with topics only', async () => {
    const plain = await fieldKeys({ topics: [] });
    expect(plain).toEqual(expect.arrayContaining(['labelSize', 'labelWeight', 'noteSize', 'noteItalic', 'fieldStyle']));
    expect(plain).not.toContain('labelSizePx');
    expect(plain).not.toContain('topicSize');
    expect(plain).not.toContain('noteSizePx');
    const custom = await fieldKeys({ labelSize: 'custom', noteSize: 'custom', topicSize: 'custom', topics: [{ label: 'A', tagCode: 'a' }] });
    expect(custom).toEqual(expect.arrayContaining(['labelSizePx', 'noteSizePx', 'topicSize', 'topicSizePx', 'topicWeight']));
  });
});
