import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import type { SettingDto } from '@endora-commerce/contracts';
import type { ReactElement } from 'react';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import settingsEn from '../../../../packages/modules/settings/i18n/en.json';

/**
 * Issue #3238 — an image URL setting and an asset setting are edited through
 * the Assets Library: an uploader with a drop target, or a picker that can
 * upload. On a locked row neither is offered: no drop target, no upload or
 * choose button, no remove, and a file dropped anywhere on the row sends no
 * upload request. The stored value is still shown.
 */

const { adminSession, modulePresence, withSession } = await import(
  '../../helpers/render-with-session'
);
const { SettingRowEditor, deriveDisplayValue } = await import(
  '../../../../packages/modules/settings/src/admin/components/SettingRowEditor'
);

const en = settingsEn as Record<string, string>;
const BUNDLE = { ...shippedCoreBundle('en'), settings: en };
const core = shippedCoreBundle('en')['core'] as Record<string, string>;

function setting(overrides: Partial<SettingDto>): SettingDto {
  return {
    id: '7e0c8de2-72e8-4d0e-bb16-7a40f87b97e1',
    code: 'demo.placeholder_image_url',
    name: 'Placeholder image',
    description: null,
    valueType: 'string',
    ownerModule: 'demo',
    salesChannelCodes: [],
    defaultValue: '',
    globalValue: null,
    valuesByChannel: [],
    version: '2026-12-01T10:00:00.000Z',
    editable: true,
    activationControl: false,
    ...overrides,
  } as SettingDto;
}

const imageRow = setting({ globalValue: 'https://cdn.example.test/placeholder.png' });
const assetRow = setting({ code: 'demo.logo_asset_id', name: 'Logo' });

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(async () =>
    new Response(JSON.stringify({ data: { id: 'asset-1', url: '/a.png', filename: 'a.png', label: null } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function uploadRequests(): unknown[][] {
  return fetchSpy.mock.calls.filter(([url, init]) => {
    const method = ((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase();
    return method === 'POST' && String(url).includes('/assets');
  });
}

function renderRow(row: SettingDto, readOnly: boolean, onChange = vi.fn()): HTMLElement {
  const text = deriveDisplayValue(row, null);
  const ui: ReactElement = withSession(
    <SettingRowEditor
      setting={row}
      draft={{ text, initialText: text }}
      channelContext={null}
      isCopied={false}
      resetting={false}
      readOnly={readOnly}
      onChange={onChange}
      onCopyCode={vi.fn()}
      onReset={vi.fn()}
    />,
    {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: ['settings', 'assets_library'] }),
    },
  );
  return renderWithI18n(ui, BUNDLE).container;
}

/** Drops an image on every element of the row: a drop does not travel down to a child's handler. */
async function dropEverywhere(container: HTMLElement): Promise<void> {
  const file = new File(['png'], 'logo.png', { type: 'image/png' });
  for (const element of Array.from(container.querySelectorAll('*'))) {
    fireEvent.dragOver(element, { dataTransfer: { files: [file], types: ['Files'] } });
    fireEvent.drop(element, { dataTransfer: { files: [file], types: ['Files'] } });
  }
  await act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });
}

describe('SettingRowEditor — a locked image URL row (issue #3238)', () => {
  it('shows the stored image and offers no drop target, upload or remove', () => {
    renderRow(imageRow, true);
    expect(screen.getByText('https://cdn.example.test/placeholder.png')).toBeInTheDocument();
    expect(screen.queryByLabelText(core['assetPicker.upload.dropAria']!)).toBeNull();
    expect(screen.queryByRole('button', { name: en['editor.image.upload']! })).toBeNull();
    expect(screen.queryByRole('button', { name: en['editor.image.remove']! })).toBeNull();
  });

  it('sends no upload request when a file is dropped on it', async () => {
    const container = renderRow(imageRow, true);
    await dropEverywhere(container);
    expect(uploadRequests()).toHaveLength(0);
  });

  it('still lets a reader open and read the full URL, which typing does not change', () => {
    const onChange = vi.fn();
    renderRow(imageRow, true, onChange);
    const toggle = screen.getByRole('button', { name: en['editor.image.toggleUrl']! });
    expect(toggle).toBeEnabled();
    fireEvent.click(toggle);
    const url = screen.getByDisplayValue('https://cdn.example.test/placeholder.png') as HTMLInputElement;
    expect(url).toHaveAttribute('readonly');
    expect(url).not.toBeDisabled();
    expect(screen.queryByRole('button', { name: en['editor.image.upload']! })).toBeNull();
    expect(screen.queryByRole('button', { name: en['editor.image.remove']! })).toBeNull();
    fireEvent.change(url, { target: { value: 'https://elsewhere.test/x.png' } });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('is the control: an editable row uploads a dropped file', async () => {
    const container = renderRow(imageRow, false);
    expect(screen.getByLabelText(core['assetPicker.upload.dropAria']!)).toBeInTheDocument();
    await dropEverywhere(container);
    expect(uploadRequests().length).toBeGreaterThan(0);
  });
});

describe('SettingRowEditor — a locked asset row (issue #3238)', () => {
  it('offers no way to choose, upload or clear an asset', () => {
    renderRow({ ...assetRow, globalValue: 'asset-1' } as SettingDto, true);
    expect(screen.queryByRole('button', { name: core['assetField.clear']! })).toBeNull();
    const change = screen.queryByRole('button', { name: core['assetField.change']! });
    if (change) expect(change).toBeDisabled();
  });

  it('sends no upload request when a file is dropped on it', async () => {
    const container = renderRow(assetRow, true);
    const choose = screen.queryByRole('button', { name: core['assetField.choose']! });
    if (choose) fireEvent.click(choose);
    await dropEverywhere(container);
    expect(screen.queryByLabelText(core['assetPicker.upload.dropAria']!)).toBeNull();
    expect(uploadRequests()).toHaveLength(0);
  });
});
