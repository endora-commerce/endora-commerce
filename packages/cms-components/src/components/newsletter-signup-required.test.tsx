// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { Render, type Config, type Data } from '@puckeditor/core';
import { describe, expect, it, vi } from 'vitest';
import { defaultPageBuilderConfig } from '../index.js';
import { blockDataKey, newsletterConsentsDataRequest } from '../utils/block-data.js';
import { CatalogPreviewProvider } from './catalog-preview-context.js';
import { CmsRenderProvider, type CmsNewsletterSignupText } from './render-context.js';

// Puck's drag-and-drop layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * `specs/200-carousel-bleed-signup-required/` US2 — with **A topic must be
 * chosen** on, the topics heading carries the same red asterisk as a required
 * consent or field. The asterisk is hidden from screen readers; they hear the
 * page language's "required" in the group's name, the legend, instead. With
 * the option off or no topics, nothing changes.
 */

const config = defaultPageBuilderConfig as Config;
const defaults = (config.components['newsletter.Signup']?.defaultProps ?? {}) as Record<string, unknown>;
const TOPICS = [
  { label: 'Offers', tagCode: 'offers' },
  { label: 'Events', tagCode: 'events' },
];

function legend(props: Record<string, unknown>, text?: CmsNewsletterSignupText): HTMLElement | null {
  const signup = { type: 'newsletter.Signup', props: { ...defaults, id: 'signup-1', topicsLegend: 'Pick a topic:', ...props } };
  const host = document.createElement('div');
  host.innerHTML = renderToString(
    <CmsRenderProvider embeds={{ blocks: {}, templates: {} }} {...(text ? { newsletterSignupText: text } : {})}>
      <CatalogPreviewProvider data={{ [blockDataKey(newsletterConsentsDataRequest())]: { items: [] } }}>
        <Render config={config} data={{ root: { props: {} }, content: [signup] as Data['content'] }} />
      </CatalogPreviewProvider>
    </CmsRenderProvider>,
  );
  return host.querySelector<HTMLElement>('.cmsc-pb-signup__legend');
}

describe('newsletter.Signup required topics', () => {
  it('a required topic choice puts the red asterisk after the legend, hidden from screen readers', () => {
    const element = legend({ topics: TOPICS, topicsRequired: true })!;
    const star = element.querySelector('.cmsc-pb-signup__required')!;
    expect(star.getAttribute('aria-hidden')).toBe('true');
    expect(star.textContent).toBe(' *');
    expect(element.firstChild?.textContent).toBe('Pick a topic:');
  });

  it('screen readers hear "required" in the legend, in the page language, English without one', () => {
    expect(legend({ topics: TOPICS, topicsRequired: true })!.querySelector('.cmsc-sr-only')!.textContent).toBe(' (required)');
    const polish = legend({ topics: TOPICS, topicsRequired: true }, { required: 'wymagane' })!;
    expect(polish.querySelector('.cmsc-sr-only')!.textContent).toBe(' (wymagane)');
  });

  it('no asterisk and no extra words when a topic is optional', () => {
    const element = legend({ topics: TOPICS, topicsRequired: false })!;
    expect(element.querySelector('.cmsc-pb-signup__required')).toBeNull();
    expect(element.textContent).toBe('Pick a topic:');
  });

  it('no topics, no legend at all', () => {
    expect(legend({ topics: [], topicsRequired: true })).toBeNull();
  });

  it('the heading is in the page language where the block keeps its English default or none (issue #3179)', () => {
    const polish = { topicsLegend: 'Tematy' };
    for (const topicsLegend of ['Topics', '', undefined]) {
      expect(legend({ topics: TOPICS, topicsLegend }, polish)!.textContent).toBe('Tematy');
      expect(legend({ topics: TOPICS, topicsLegend })!.textContent).toBe('Topics');
    }
    expect(legend({ topics: TOPICS }, polish)!.textContent).toBe('Pick a topic:');
  });
});
