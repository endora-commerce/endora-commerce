import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { DateInput, FormField } from '@endora-commerce/admin-kit/ui';
import { calendarPlacement } from '../../../packages/admin-kit/src/ui/date-calendar';

/**
 * Issue #1881, PR B — where `DateInput`'s calendar opens.
 *
 * The calendar is drawn inline (never portalled, so it stays inside a `ModalDialog`'s
 * layer and trap), and so a container that clips — a dialog body, a record's tab panel
 * with `overflow-hidden`, a table's scroller — can cut it off. It opens over the field when
 * there is no room under it, is shifted left to end inside the visible area, and where
 * neither side has room inside the clipping containers it is placed `fixed` against the
 * viewport, which no ancestor's `overflow` clips. jsdom lays nothing out: the rule is held
 * as a pure function, and the component is held to it with measured boxes stubbed in.
 */

const VIEWPORT = { top: 0, left: 0, bottom: 768, right: 1024 };
const PANEL = { width: 280, height: 320 };

describe('calendarPlacement', () => {
  it('opens under a field with room under it, at the field’s left edge', () => {
    expect(calendarPlacement({ top: 100, bottom: 136, left: 40, right: 240 }, PANEL, VIEWPORT, VIEWPORT)).toEqual({
      strategy: 'absolute',
      vertical: 'below',
      left: 0,
    });
  });

  it('opens over a field near the bottom of what is visible', () => {
    expect(
      calendarPlacement({ top: 700, bottom: 736, left: 40, right: 240 }, PANEL, VIEWPORT, VIEWPORT),
    ).toEqual({ strategy: 'absolute', vertical: 'above', left: 0 });
  });

  it('measures against the clipping container, not only the viewport', () => {
    const card = { top: 200, left: 100, bottom: 520, right: 700 };
    expect(calendarPlacement({ top: 440, bottom: 476, left: 120, right: 320 }, PANEL, card, VIEWPORT).vertical).toBe(
      'above',
    );
  });

  it('shifts left just enough to end inside the visible area, never past its left edge', () => {
    const field = { top: 100, bottom: 136, left: 900, right: 1000 };
    expect(calendarPlacement(field, PANEL, VIEWPORT, VIEWPORT).left).toBe(-156);
    const narrow = { top: 0, left: 850, bottom: 768, right: 1024 };
    expect(calendarPlacement(field, PANEL, narrow, VIEWPORT).left).toBe(-50);
  });

  it('is placed against the viewport where a container leaves no room either side, under the field', () => {
    const panelBox = { top: 24, left: 24, bottom: 190, right: 912 };
    expect(calendarPlacement({ top: 57, bottom: 93, left: 41, right: 241 }, PANEL, panelBox, VIEWPORT)).toEqual({
      strategy: 'fixed',
      vertical: 'below',
      top: 97,
      left: 41,
    });
  });

  it('is placed against the viewport over the field when only the screen above has room, kept inside its width', () => {
    const panelBox = { top: 500, left: 0, bottom: 740, right: 1024 };
    expect(calendarPlacement({ top: 600, bottom: 636, left: 900, right: 1000 }, PANEL, panelBox, VIEWPORT)).toEqual({
      strategy: 'fixed',
      vertical: 'above',
      top: 276,
      left: 744,
    });
  });

  it('stays in the field’s box, on the roomier side, when even the viewport has no room — the page scrolls to it', () => {
    const short = { top: 0, left: 0, bottom: 400, right: 1024 };
    expect(calendarPlacement({ top: 120, bottom: 156, left: 40, right: 240 }, PANEL, short, short)).toEqual({
      strategy: 'absolute',
      vertical: 'below',
      left: 0,
    });
    expect(calendarPlacement({ top: 250, bottom: 286, left: 40, right: 240 }, PANEL, short, short).vertical).toBe(
      'above',
    );
  });
});

const REPO_ROOT = resolve(process.cwd(), '..');
const EN: Bundle = {
  core: JSON.parse(readFileSync(join(REPO_ROOT, 'packages/modules/_i18n/i18n/en.json'), 'utf8')) as Record<string, string>,
};

function Field(): ReactNode {
  const [value, setValue] = useState('2026-11-25');
  return (
    <FormField label="Valid from">
      <DateInput value={value} onChange={setValue} />
    </FormField>
  );
}

function renderField(clip = false): void {
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language="en" initialBundle={EN}>
      {clip ? <div style={{ overflow: 'hidden' }} data-testid="clip">{children}</div> : <>{children}</>}
    </TranslationProvider>
  );
  render(<Field />, { wrapper });
}

function box(top: number, left: number, width: number, height: number): DOMRect {
  return { top, left, width, height, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

describe('DateInput calendar placement', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens under the field where there is room', () => {
    renderField();
    fireEvent.click(screen.getByRole('button', { name: /Change date/ }));
    expect(screen.getByRole('dialog').getAttribute('data-placement')).toBe('below');
  });

  it('opens over a field at the bottom of the viewport, shifted to end inside it', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'dialog') return box(0, 0, PANEL.width, PANEL.height);
      if (this.querySelector(':scope > input')) return box(700, 900, 120, 36);
      return box(0, 0, 0, 0);
    });
    renderField();
    fireEvent.click(screen.getByRole('button', { name: /Change date/ }));
    const panel = screen.getByRole('dialog');
    expect(panel.getAttribute('data-placement')).toBe('above');
    expect(panel.className).toMatch(/\bbottom-full\b/);
    expect(panel.style.left).toBe('-156px');
    expect(panel.getAttribute('data-strategy')).toBe('absolute');
  });

  it('is placed fixed, over a short panel that hides its overflow, at the field’s viewport position', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'dialog') {
        return box(Number.parseFloat(this.style.top || '0'), Number.parseFloat(this.style.left || '0'), PANEL.width, PANEL.height);
      }
      if (this.dataset['testid'] === 'clip') return box(24, 24, 888, 166);
      if (this.querySelector(':scope > input')) return box(57, 41, 200, 36);
      return box(0, 0, 0, 0);
    });
    renderField(true);
    fireEvent.click(screen.getByRole('button', { name: /Change date/ }));
    const panel = screen.getByRole('dialog');
    expect(panel.getAttribute('data-strategy')).toBe('fixed');
    expect(panel.getAttribute('data-placement')).toBe('below');
    expect(panel.className).toMatch(/\bfixed\b/);
    expect(panel.className).not.toMatch(/\babsolute\b|\btop-full\b/);
    expect([panel.style.top, panel.style.left]).toEqual(['97px', '41px']);
  });

  it('takes a transformed ancestor’s offset off a fixed panel, so it lands where it was placed', () => {
    // A transformed ancestor makes `fixed` relative to itself: here it sits 50 px down, 20 px right.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'dialog') {
        return box(Number.parseFloat(this.style.top || '0') + 50, Number.parseFloat(this.style.left || '0') + 20, PANEL.width, PANEL.height);
      }
      if (this.dataset['testid'] === 'clip') return box(24, 24, 888, 166);
      if (this.querySelector(':scope > input')) return box(57, 41, 200, 36);
      return box(0, 0, 0, 0);
    });
    renderField(true);
    fireEvent.click(screen.getByRole('button', { name: /Change date/ }));
    const panel = screen.getByRole('dialog');
    expect([panel.style.top, panel.style.left]).toEqual(['47px', '21px']);
  });

  it('follows its field when the page scrolls while it is fixed', () => {
    let fieldTop = 57;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') === 'dialog') {
        return box(Number.parseFloat(this.style.top || '0'), Number.parseFloat(this.style.left || '0'), PANEL.width, PANEL.height);
      }
      if (this.dataset['testid'] === 'clip') return box(fieldTop - 33, 24, 888, 166);
      if (this.querySelector(':scope > input')) return box(fieldTop, 41, 200, 36);
      return box(0, 0, 0, 0);
    });
    renderField(true);
    fireEvent.click(screen.getByRole('button', { name: /Change date/ }));
    fieldTop = 17;
    fireEvent.scroll(window);
    expect(screen.getByRole('dialog').style.top).toBe('57px');
  });
});
