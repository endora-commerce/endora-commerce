import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { renderWithI18n } from '../helpers/render-with-i18n';

/**
 * One layout for every field the custom-field panel draws: the label above the
 * control with a gap, and the text, number, date and select controls at one
 * width, so a section mixing them reads as one column. Before, a text or number
 * input was an inline element with no width of its own and sat on its label's
 * line, glued to it, while a select took the whole row below its label.
 *
 * jsdom lays nothing out, so the layout is held where it is decided: the
 * classes of the field's row and of its control.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { CustomFieldValuesPanel } = await import('@endora-commerce/admin-kit/components');
const { Select } = await import('@endora-commerce/admin-kit/ui');

function definition(id: string, key: string, valueType: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `00000000-0000-4000-8000-00000000e00${id}`,
    entityType: 'organization',
    key,
    label: { en: key },
    labelDefault: key,
    valueType,
    required: false,
    sortOrder: 0,
    config: {},
    options: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

const OPTIONS = [{ id: 'o1', value: 'a', label: { en: 'A' }, labelDefault: 'A', sortOrder: 0 }];

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockResolvedValue({
    data: [
      definition('1', 'customer_no', 'text', {}),
      definition('2', 'bonus', 'number', {}),
      definition('3', 'since', 'date', {}),
      definition('4', 'group', 'select', { options: OPTIONS }),
      definition('5', 'active', 'boolean', {}),
    ],
  });
});

async function renderPanel(): Promise<void> {
  renderWithI18n(
    <CustomFieldValuesPanel entityType="organization" values={{}} save={async (): Promise<void> => {}} />,
    { core: {} },
  );
  await screen.findByLabelText('group');
}

describe('CustomFieldValuesPanel — one layout for every field', () => {
  it('stacks each label above its control, with a gap', async () => {
    await renderPanel();
    for (const name of ['customer_no', 'bonus', 'group', 'active']) {
      const control = screen.getByLabelText(name);
      const row = control.parentElement!;
      expect(row.className, name).toMatch(/\bgrid\b/);
      expect(row.className, name).toMatch(/\bgap-1\.5\b/);
      expect(row.firstElementChild?.tagName, name).toBe('LABEL');
    }
  });

  it('gives the text, number, date and select controls one width', async () => {
    await renderPanel();
    const widths = ['customer_no', 'bonus', 'since', 'group'].map((name) => {
      const classes = screen.getByLabelText(name).className.split(/\s+/);
      return [name, classes.filter((c) => /^(w-|max-w-)/.test(c)).sort().join(' ')];
    });
    expect(widths).toEqual([
      ['customer_no', 'max-w-md w-full'],
      ['bonus', 'max-w-md w-full'],
      ['since', 'max-w-md w-full'],
      ['group', 'max-w-md w-full'],
    ]);
  });

  it('keeps a checkbox its own size, at the start of its row', async () => {
    await renderPanel();
    const box = screen.getByLabelText('active');
    expect(box.className).toMatch(/\bjustify-self-start\b/);
    expect(box.className).not.toMatch(/\bw-full\b/);
  });
});

describe('Select — its chevron sits inside the frame', () => {
  it('draws its own chevron, inset from the right edge, with room kept for it', () => {
    render(
      <Select aria-label="probe">
        <option>One</option>
      </Select>,
    );
    const select = screen.getByRole('combobox', { name: 'probe' });
    // The native arrow is drawn by the browser against the border; replaced by a background chevron.
    expect(select.className).toMatch(/\bappearance-none\b/);
    expect(select.className).toMatch(/\bpr-9\b/);
    expect(select.className).toMatch(/bg-\[position:calc\(100%-1[0-9]px\)_50%/);
  });
});
