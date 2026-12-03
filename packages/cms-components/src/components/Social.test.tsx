// @vitest-environment jsdom
import { renderToString } from 'react-dom/server';
import { Render, type Config, type Data, type Fields } from '@puckeditor/core';
import { describe, expect, it, vi } from 'vitest';
import { defaultPageBuilderConfig } from '../index.js';

// Puck's drag-and-drop layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * `specs/195-page-builder-styling-gaps/` US3, FR-020 – FR-024 (research R-12):
 * the "Circles" layout, its circle colour, and the icon colour moved off the
 * SVG into a custom property, so a stylesheet can restyle it on hover.
 */

const config = defaultPageBuilderConfig as Config;
const defaults = (config.components['cms.Social']?.defaultProps ?? {}) as Record<string, unknown>;

function dom(props: Record<string, unknown>): HTMLElement {
  const data: Data = { root: { props: {} }, content: [{ type: 'cms.Social', props: { ...defaults, id: 'social-1', ...props } }] as Data['content'] };
  const host = document.createElement('div');
  host.innerHTML = renderToString(<Render config={config} data={data} />);
  return host;
}

const ITEMS = [
  { network: 'linkedin', label: '', url: 'https://www.linkedin.com/' },
  { network: 'facebook', label: 'Our page', url: 'https://www.facebook.com/' },
];

describe('cms.Social — the icon colour is a custom property, in every layout (FR-023)', () => {
  it.each(['icons-only', 'icons-with-labels', 'vertical-list', 'pills', 'circles'])('%s: no inline colour on the SVG', (layout) => {
    const host = dom({ items: ITEMS, layout, useBrandColors: false, color: '#123456' });
    for (const svg of Array.from(host.querySelectorAll('svg'))) {
      expect(svg.getAttribute('color')).toBeNull();
      expect(svg.getAttribute('style') ?? '').not.toContain('color');
      expect(svg.classList).toContain('cmsc-pb-social__icon');
    }
    for (const link of Array.from(host.querySelectorAll<HTMLElement>('.cmsc-pb-social__link'))) {
      // The own colour; `--cmsc-social-icon-c` stays free for a rule (hover, focus, custom CSS) to set.
      expect(link.style.getPropertyValue('--cmsc-social-icon-base')).toBe('#123456');
      expect(link.style.getPropertyValue('--cmsc-social-icon-c')).toBe('');
    }
  });

  it('carries the network colour with "Use brand colors"', () => {
    const host = dom({ items: ITEMS, layout: 'icons-only', useBrandColors: true });
    const colours = Array.from(host.querySelectorAll<HTMLElement>('.cmsc-pb-social__link')).map((link) =>
      link.style.getPropertyValue('--cmsc-social-icon-base'),
    );
    expect(colours.every((colour) => /^#[0-9a-f]{6}$/i.test(colour))).toBe(true);
    expect(new Set(colours).size).toBe(2);
  });
});

describe('cms.Social — the Circles layout (FR-020 – FR-022)', () => {
  it('renders icons only, each link keeping its accessible name', () => {
    const host = dom({ items: ITEMS, layout: 'circles' });
    expect(host.querySelector('.cmsc-pb-social--circles')).not.toBeNull();
    expect(host.querySelector('.cmsc-pb-social__label')).toBeNull();
    expect(Array.from(host.querySelectorAll('.cmsc-pb-social__link')).map((link) => link.getAttribute('aria-label'))).toEqual([
      'LinkedIn',
      'Our page',
    ]);
  });

  it('sizes the circle from the icon size and fills it with the circle colour', () => {
    const list = dom({ items: ITEMS, layout: 'circles', size: 22, circleColor: '#ffffff' }).querySelector<HTMLElement>('.cmsc-pb-social')!;
    expect(list.style.getPropertyValue('--cmsc-social-circle-d')).toBe('48px');
    expect(list.style.getPropertyValue('--cmsc-social-circle-c')).toBe('#ffffff');
  });

  it('writes no circle variables in the other layouts', () => {
    const list = dom({ items: ITEMS, layout: 'icons-only', circleColor: '#ffffff' }).querySelector<HTMLElement>('.cmsc-pb-social')!;
    expect(list.style.getPropertyValue('--cmsc-social-circle-d')).toBe('');
    expect(list.style.getPropertyValue('--cmsc-social-circle-c')).toBe('');
  });

  it('offers the layout and, for it only, the circle colour', async () => {
    const block = config.components['cms.Social']!;
    const layout = (block.fields as Record<string, { options?: Array<{ value: unknown }> }>)['layout']!;
    expect(layout.options!.map((option) => option.value)).toEqual(['icons-only', 'icons-with-labels', 'vertical-list', 'pills', 'circles']);
    const resolve = async (props: Record<string, unknown>) =>
      Object.keys(
        (await block.resolveFields!({ props: { ...defaults, id: 's', ...props } } as never, {
          fields: block.fields,
          lastFields: block.fields,
          changed: {},
          lastData: null,
          metadata: {},
          appState: {},
          parent: null,
        } as never)) as Fields,
      );
    expect(await resolve({ layout: 'circles' })).toContain('circleColor');
    expect(await resolve({ layout: 'pills' })).not.toContain('circleColor');
  });
});
