import type { ReactElement, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { AdminZoneProps, SettingDto } from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import {
  SettingRowEditor,
  parseDraft,
  type SettingDraft,
} from '../../../../packages/modules/settings/src/admin/components/SettingRowEditor';

/**
 * `settings.setting.input` — the control of a reference setting
 * (`specs/208-quote-line-editing/` Q-11, Q-17, T024): a `string` or
 * `string_list` setting whose manifest declares `referenceSource` is edited
 * through the source module's contribution, never as typed keys.
 *
 * The contributor here is a stand-in under a module id unrelated to settings,
 * so the host's test names no real contributor. It reports what it was given
 * and offers one button that calls `onChange`.
 */

type ZoneProps = AdminZoneProps<'settings.setting.input'>;

function Probe(props: ZoneProps): ReactNode {
  const { onChange, ...rest } = props;
  return (
    <div data-testid="input-probe">
      <pre data-testid="input-probe-props">{JSON.stringify(rest)}</pre>
      <button
        type="button"
        onClick={() => onChange(props.multiple ? ['size', 'colour', 'weight'] : 'colour')}
      >
        probe-change
      </button>
    </div>
  );
}

const contribution: AdminContributions = {
  zones: [
    zoneComponent('settings.setting.input', () => Promise.resolve({ default: Probe }), {
      match: { referenceSource: 'demo_source.thing' },
      requiredPermission: 'probe:read',
    }),
  ],
};

const BUNDLE = passthroughBundle('settings', [
  'actions.copyCode.label',
  'actions.copyCode.copied',
  'actions.reset',
  'actions.resetToDefault',
  'editor.dirty',
  'editor.defaultPrefix',
  'editor.globalPrefix',
  'editor.perChannelOverrides',
  'context.inheritsGlobal',
  'settingReference.count',
  'settingReference.none',
  'settingReference.unavailableReason',
  'settingReference.allChannelsOnly',
  'settingReference.readOnlyNoWrite',
]);

function setting(overrides: Partial<SettingDto> = {}): SettingDto {
  return {
    id: '7e0c8de2-72e8-4d0e-bb16-7a40f87b97e1',
    code: 'demo.columns',
    name: 'Columns',
    description: null,
    valueType: 'string_list',
    ownerModule: 'demo',
    salesChannelCodes: [],
    defaultValue: [],
    globalValue: ['colour', 'size'],
    valuesByChannel: [],
    version: '2026-12-11T10:00:00.000Z',
    editable: true,
    activationControl: false,
    referenceSource: 'demo_source.thing',
    referenceFilter: null,
    ...overrides,
  } as SettingDto;
}

interface RenderOptions {
  readonly setting?: SettingDto;
  readonly draft?: SettingDraft;
  readonly channelContext?: string | null;
  readonly permissions?: readonly string[];
  readonly present?: readonly string[];
  readonly onChange?: (patch: Partial<SettingDraft>) => void;
}

function row(options: RenderOptions): ReactElement {
  return (
    <SettingRowEditor
      setting={options.setting ?? setting()}
      draft={options.draft ?? { text: '["colour","size"]', initialText: '["colour","size"]' }}
      channelContext={options.channelContext ?? null}
      isCopied={false}
      resetting={false}
      onChange={options.onChange ?? vi.fn()}
      onCopyCode={vi.fn()}
      onReset={vi.fn()}
    />
  );
}

function renderRow(options: RenderOptions = {}): HTMLElement {
  cleanup();
  const { container } = renderWithI18n(
    withSession(row(options), {
      session: adminSession({
        permissions: [...(options.permissions ?? ['settings:read', 'settings:write', 'probe:read'])],
      }),
      presence: modulePresence({ present: [...(options.present ?? ['settings', 'blog'])] }),
      contributions: [{ moduleId: 'blog', contributions: contribution }],
    }),
    BUNDLE,
  );
  return container;
}

async function probeProps(): Promise<Omit<ZoneProps, 'onChange'>> {
  const node = await screen.findByTestId('input-probe-props');
  return JSON.parse(node.textContent ?? '') as Omit<ZoneProps, 'onChange'>;
}

afterEach(() => cleanup());

describe('SettingRowEditor — a reference setting', () => {
  it('mounts the zone for a string_list with multiple: true, the parsed list, the source and the filter', async () => {
    const container = renderRow();
    expect(await probeProps()).toMatchObject({
      settingCode: 'demo.columns',
      ownerModule: 'demo',
      referenceSource: 'demo_source.thing',
      referenceFilter: null,
      multiple: true,
      value: ['colour', 'size'],
      readOnly: false,
    });
    // No text field: keys are never typed.
    expect(container.querySelector('input[type="text"]')).toBeNull();
  });

  it('mounts it for a string with multiple: false and the key', async () => {
    renderRow({
      setting: setting({
        code: 'demo.kind',
        valueType: 'string',
        defaultValue: '',
        globalValue: 'colour',
        referenceFilter: 'single_select',
      }),
      draft: { text: 'colour', initialText: 'colour' },
    });
    expect(await probeProps()).toMatchObject({ multiple: false, value: 'colour', referenceFilter: 'single_select' });
  });

  it('makes the row dirty through onChange, and the draft saves as the array (or the string)', async () => {
    const onChange = vi.fn();
    renderRow({ onChange });
    fireEvent.click(await screen.findByRole('button', { name: 'probe-change' }));
    expect(onChange).toHaveBeenCalledWith({ text: '["size","colour","weight"]' });
    expect(parseDraft({ valueType: 'string_list', referenceSource: 'demo_source.thing' }, '["size","colour","weight"]')).toEqual([
      'size',
      'colour',
      'weight',
    ]);
    expect(parseDraft({ valueType: 'string', referenceSource: 'demo_source.thing' }, 'colour')).toBe('colour');
    // A plain string_list keeps its typed, comma-separated form.
    expect(parseDraft({ valueType: 'string_list', referenceSource: null }, 'a, b')).toEqual(['a', 'b']);

    const single = vi.fn();
    renderRow({
      setting: setting({ valueType: 'string', defaultValue: '', globalValue: '' }),
      draft: { text: '', initialText: '' },
      onChange: single,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'probe-change' }));
    expect(single).toHaveBeenCalledWith({ text: 'colour' });
  });

  it('without settings:write: read-only, says why, and the zone is described by the reason', async () => {
    renderRow({ permissions: ['settings:read', 'probe:read'] });
    const props = await probeProps();
    expect(props.readOnly).toBe(true);
    const reason = screen.getByText('settingReference.readOnlyNoWrite');
    const describer = reason.closest('[id]');
    expect(describer?.id).toBeTruthy();
    expect(props.describedById?.split(' ')).toContain(describer!.id);
  });

  it('with settings:write says no read-only reason', async () => {
    renderRow();
    await probeProps();
    expect(screen.queryByText('settingReference.readOnlyNoWrite')).toBeNull();
  });

  it('is read-only in a sales-channel view, says why, and offers no Reset', async () => {
    renderRow({ channelContext: 'pl' });
    expect((await probeProps()).readOnly).toBe(true);
    expect(screen.getByText('settingReference.allChannelsOnly')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /actions\.reset/ })).toBeNull();
  });

  it('without a contribution shows the stored count and the reason, with no input and no Reset', async () => {
    const container = renderRow({ permissions: ['settings:read', 'settings:write'] });
    await waitFor(() => expect(screen.getByText('settingReference.unavailableReason')).toBeTruthy());
    expect(screen.queryByTestId('input-probe')).toBeNull();
    expect(container.querySelector('[data-reference-count]')?.textContent).toBe('settingReference.count');
    expect(container.querySelector('input, textarea, select')).toBeNull();
    expect(screen.queryByRole('button', { name: /actions\.reset/ })).toBeNull();

    renderRow({
      permissions: ['settings:read'],
      draft: { text: '[]', initialText: '[]' },
      setting: setting({ globalValue: [] }),
    });
    await waitFor(() => expect(screen.getByText('settingReference.none')).toBeTruthy());
  });

  it('never renders a stored key containing markup as HTML in the fallback', async () => {
    const container = renderRow({
      permissions: ['settings:read'],
      setting: setting({ valueType: 'string', defaultValue: '', globalValue: '<b>x</b>' }),
      draft: { text: '<b>x</b>', initialText: '<b>x</b>' },
    });
    await waitFor(() => expect(screen.getByText('settingReference.unavailableReason')).toBeTruthy());
    expect(container.querySelector('b')).toBeNull();
  });

  it('leaves a row without referenceSource on today’s input', async () => {
    const container = renderRow({
      setting: setting({ referenceSource: null }),
      draft: { text: 'a, b', initialText: 'a, b' },
    });
    expect(container.querySelector('input')).not.toBeNull();
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.queryByTestId('input-probe')).toBeNull();
  });
});
