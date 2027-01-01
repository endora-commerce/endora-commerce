import type { ReactElement, ReactNode } from 'react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { AdminZoneProps, SettingDto } from '@endora-commerce/contracts';
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { passthroughBundle, renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import {
  SettingRowEditor,
  type SettingDraft,
} from '../../../../packages/modules/settings/src/admin/components/SettingRowEditor';

/**
 * `settings.setting.editor` — the form a module contributes for one of its
 * structured (`json`) settings, in place of the JSON text (issue #3777).
 *
 * The contributor is a stand-in under a module id unrelated to settings, so the
 * host's test names no real contributor. It reports what it was given, offers a
 * button that calls `onChange`, and one that says it cannot show the value.
 */

type ZoneProps = AdminZoneProps<'settings.setting.editor'>;

function Probe(props: ZoneProps): ReactNode {
  const { onChange, onUnsupportedValue, ...rest } = props;
  return (
    <div data-testid="editor-probe">
      <pre data-testid="editor-probe-props">{JSON.stringify(rest)}</pre>
      <button type="button" onClick={() => onChange({ name: 'Returns desk' })}>
        probe-change
      </button>
      <button type="button" onClick={onUnsupportedValue}>
        probe-unsupported
      </button>
    </div>
  );
}

/** A contributor that cannot show what it is given, and says so as it mounts. */
function Refusing({ onUnsupportedValue }: ZoneProps): ReactNode {
  useEffect(() => onUnsupportedValue(), [onUnsupportedValue]);
  return null;
}

function contributions(component: (props: ZoneProps) => ReactNode, match?: Record<string, string>): AdminContributions {
  return {
    zones: [
      zoneComponent('settings.setting.editor', () => Promise.resolve({ default: component }), {
        ...(match === undefined ? {} : { match }),
      }),
    ],
  };
}

const BUNDLE = passthroughBundle('settings', [
  'actions.copyCode.label',
  'actions.copyCode.copied',
  'actions.reset',
  'actions.resetToDefault',
  'editor.dirty',
  'editor.defaultPrefix',
  'editor.globalPrefix',
  'editor.perChannelOverrides',
  'editor.emptyValue',
  'editor.placeholder.json',
  'editor.placeholder.secretSet',
  'editor.placeholder.secretUnset',
  'context.inheritsGlobal',
]);

const ADDRESS = { name: 'Returns desk', street: 'Magazynowa 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' };

function setting(overrides: Partial<SettingDto> = {}): SettingDto {
  return {
    id: '7e0c8de2-72e8-4d0e-bb16-7a40f87b9777',
    code: 'demo.address',
    name: 'Address',
    description: null,
    valueType: 'json',
    ownerModule: 'demo',
    salesChannelCodes: [],
    defaultValue: {},
    globalValue: ADDRESS,
    valuesByChannel: [],
    version: '2026-12-31T10:00:00.000Z',
    editable: true,
    activationControl: false,
    referenceSource: null,
    referenceFilter: null,
    ...overrides,
  } as SettingDto;
}

const STORED = JSON.stringify(ADDRESS);

interface RenderOptions {
  readonly setting?: SettingDto;
  readonly draft?: SettingDraft;
  readonly channelContext?: string | null;
  readonly readOnly?: boolean;
  readonly saveErrors?: Readonly<Record<string, string>>;
  readonly component?: (props: ZoneProps) => ReactNode;
  readonly match?: Record<string, string>;
  readonly contributed?: boolean;
  readonly onChange?: (patch: Partial<SettingDraft>) => void;
}

function row(options: RenderOptions): ReactElement {
  return (
    <SettingRowEditor
      setting={options.setting ?? setting()}
      draft={options.draft ?? { text: STORED, initialText: STORED }}
      channelContext={options.channelContext ?? null}
      isCopied={false}
      resetting={false}
      readOnly={options.readOnly ?? false}
      {...(options.saveErrors === undefined ? {} : { saveErrors: options.saveErrors })}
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
      session: adminSession({ permissions: ['settings:read', 'settings:write'] }),
      presence: modulePresence({ present: ['settings', 'blog'] }),
      contributions:
        options.contributed === false
          ? []
          : [
              {
                moduleId: 'blog',
                contributions: contributions(options.component ?? Probe, options.match ?? { settingCode: 'demo.address' }),
              },
            ],
    }),
    BUNDLE,
  );
  return container;
}

async function probeProps(): Promise<Omit<ZoneProps, 'onChange' | 'onUnsupportedValue'>> {
  const node = await screen.findByTestId('editor-probe-props');
  return JSON.parse(node.textContent ?? '') as Omit<ZoneProps, 'onChange' | 'onUnsupportedValue'>;
}

/** The lazy contribution has had its chance to render. */
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 20));

afterEach(() => cleanup());

describe('SettingRowEditor — a structured setting with a contributed editor', () => {
  it('mounts the zone for a json setting with the parsed value, and no JSON text', async () => {
    const container = renderRow();
    expect(await probeProps()).toEqual({
      settingCode: 'demo.address',
      ownerModule: 'demo',
      channelCode: null,
      value: ADDRESS,
      readOnly: false,
      errors: {},
    });
    expect(container.querySelector('textarea')).toBeNull();
    // A composite control: the row is a group named by the setting.
    expect(screen.getByRole('group', { name: /Address/ })).toBeTruthy();
  });

  it('hands nothing stored over as null, and the sales channel being viewed', async () => {
    renderRow({ draft: { text: '', initialText: '' }, channelContext: 'pl' });
    expect(await probeProps()).toMatchObject({ value: null, channelCode: 'pl', readOnly: false });
  });

  it('is read-only when the row is', async () => {
    renderRow({ readOnly: true });
    expect((await probeProps()).readOnly).toBe(true);
  });

  it('makes the row dirty with what the editor reports, as JSON text', async () => {
    const onChange = vi.fn();
    renderRow({ onChange });
    fireEvent.click(await screen.findByRole('button', { name: 'probe-change' }));
    expect(onChange).toHaveBeenCalledWith({ text: '{"name":"Returns desk"}' });
  });

  it('reports nothing while the row is read-only', async () => {
    const onChange = vi.fn();
    renderRow({ onChange, readOnly: true });
    fireEvent.click(await screen.findByRole('button', { name: 'probe-change' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('passes the errors of the last refused save, keyed by path', async () => {
    renderRow({ saveErrors: { name: 'Required', countryCode: 'ISO 3166-1 alpha-2' } });
    expect((await probeProps()).errors).toEqual({ name: 'Required', countryCode: 'ISO 3166-1 alpha-2' });
  });

  it('is not mounted for a setting of another type, nor for a secret', async () => {
    for (const valueType of ['string', 'secret', 'string_list', 'number'] as const) {
      const container = renderRow({
        setting: setting({ valueType, defaultValue: '', globalValue: 'x' }),
        draft: { text: 'x', initialText: 'x' },
        // Unnarrowed: only the host's own rule keeps it out.
        component: Probe,
        match: {},
      });
      await settle();
      expect(screen.queryByTestId('editor-probe'), valueType).toBeNull();
      expect(container.querySelector('input, textarea'), valueType).not.toBeNull();
    }
  });

  it('is not mounted for a json setting the contribution does not match', async () => {
    const container = renderRow({ setting: setting({ code: 'demo.other' }) });
    await settle();
    expect(screen.queryByTestId('editor-probe')).toBeNull();
    expect(container.querySelector('textarea')?.value).toBe(STORED);
  });
});

describe('SettingRowEditor — the JSON text stays where no editor can show the value', () => {
  it('with nothing contributed', async () => {
    const container = renderRow({ contributed: false });
    await settle();
    expect(container.querySelector('textarea')?.value).toBe(STORED);
  });

  it('when the stored text is not JSON', async () => {
    const container = renderRow({ draft: { text: '{"name": "Ret', initialText: '{"name": "Ret' } });
    await settle();
    expect(screen.queryByTestId('editor-probe')).toBeNull();
    expect(container.querySelector('textarea')?.value).toBe('{"name": "Ret');
  });

  it('when the stored value is not an object', async () => {
    for (const text of ['[1,2]', '"Returns desk"', '42', 'true']) {
      const container = renderRow({ draft: { text, initialText: text } });
      await settle();
      expect(screen.queryByTestId('editor-probe'), text).toBeNull();
      expect(container.querySelector('textarea')?.value, text).toBe(text);
    }
  });

  it('when the editor says it cannot show the value, and the text is left as stored', async () => {
    const stored = '{"name":"Returns desk","floor":3}';
    const onChange = vi.fn();
    const container = renderRow({ component: Refusing, draft: { text: stored, initialText: stored }, onChange });
    await waitFor(() => expect(container.querySelector('textarea')).not.toBeNull());
    expect(container.querySelector('textarea')?.value).toBe(stored);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('when a probe says so after it showed the value', async () => {
    const container = renderRow();
    fireEvent.click(await screen.findByRole('button', { name: 'probe-unsupported' }));
    await waitFor(() => expect(container.querySelector('textarea')?.value).toBe(STORED));
    expect(screen.queryByTestId('editor-probe')).toBeNull();
  });
});
