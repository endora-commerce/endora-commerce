import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AdminZoneProps, SettingDto } from '@endora-commerce/contracts';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import ordersEn from '../../../../packages/modules/orders/i18n/en.json';
import ordersPl from '../../../../packages/modules/orders/i18n/pl.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { renderWithI18n } from '../../helpers/render-with-i18n';

/**
 * Issue #3133 — `orders`' contribution to `settings.setting.input`: the list of a reference setting
 * whose source is `orders.status`. It reports through `onChange` and never saves; the host does.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: (...args: unknown[]) => getSpy(...args) } };
});

const { default: OrderStatusReferenceInput } = await import(
  '../../../../packages/modules/orders/src/admin/zones/OrderStatusReferenceInput'
);
const { SettingRowEditor } = await import('../../../../packages/modules/settings/src/admin/components/SettingRowEditor');
const { contributions } = await import('../../../../packages/modules/orders/src/admin/index');

type Props = AdminZoneProps<'settings.setting.input'>;
const EN = ordersEn as Record<string, string>;
const PL = ordersPl as Record<string, string>;

const STATUSES = [
  { code: 'new', name: { en: 'New', pl: 'Nowe' }, defaultName: 'New' },
  { code: 'shipped_out', name: { en: 'Shipped', pl: 'Wysłane' }, defaultName: 'Shipped' },
  { code: 'completed', name: { en: 'Completed', pl: 'Zrealizowane' }, defaultName: 'Completed' },
];

function Harness(props: Partial<Props> & { readonly onReport?: (next: unknown) => void }): ReactElement {
  const { onReport, ...rest } = props;
  const [value, setValue] = useState<string | readonly string[]>(rest.value ?? 'completed');
  return (
    <OrderStatusReferenceInput
      settingCode="demo.status"
      ownerModule="demo"
      referenceSource="orders.status"
      referenceFilter={null}
      multiple={false}
      readOnly={false}
      describedById={undefined}
      {...rest}
      value={value}
      onChange={(next) => {
        onReport?.(next);
        setValue(next);
      }}
    />
  );
}

function renderInput(props: Parameters<typeof Harness>[0] = {}, language: 'en' | 'pl' = 'en') {
  return render(
    <AppLanguageContext.Provider value={{ language, setLanguage: (): void => undefined }}>
      <TranslationProvider language={language} initialBundle={{ orders: language === 'pl' ? PL : EN }}>
        <Harness {...props} />
      </TranslationProvider>
    </AppLanguageContext.Provider>,
  );
}

const options = (select: HTMLElement): string[] => [...(select as HTMLSelectElement).options].map((option) => option.text);

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockResolvedValue({ data: { statuses: STATUSES, transitions: [] } });
});
afterEach(() => cleanup());

describe('OrderStatusReferenceInput', () => {
  it('offers the configured statuses by name in the admin\'s language and reports the code', async () => {
    const onReport = vi.fn();
    renderInput({ onReport }, 'pl');
    const select = await screen.findByRole('combobox', { name: PL['settingsStatusInput.label'] as string });
    expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/orders/statuses');
    expect(options(select)).toEqual(['Nowe', 'Wysłane', 'Zrealizowane']);
    expect(select).toHaveDisplayValue('Zrealizowane');
    fireEvent.change(select, { target: { value: 'shipped_out' } });
    expect(onReport.mock.calls).toEqual([['shipped_out']]);
  });

  it('keeps a stored code no status has, shown as unknown with what follows, until another is chosen', async () => {
    const onReport = vi.fn();
    const { container } = renderInput({ value: 'wyslane', onReport });
    const select = await screen.findByRole('combobox');
    expect(select).toHaveValue('wyslane');
    expect(select).toHaveDisplayValue(EN['settingsStatusInput.unknown'] as string);
    expect(select).toHaveAccessibleDescription(EN['settingsStatusInput.unknownHint'] as string);
    expect(container.textContent).not.toContain('wyslane');
    expect(onReport).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: 'completed' } });
    expect(onReport.mock.calls).toEqual([['completed']]);
    expect(options(select)).toEqual(['New', 'Shipped', 'Completed']);
    expect(screen.queryByText(EN['settingsStatusInput.unknownHint'] as string)).toBeNull();
  });

  it('says that nothing is chosen for an empty value', async () => {
    renderInput({ value: '' });
    expect(await screen.findByRole('combobox')).toHaveDisplayValue(EN['settingsStatusInput.none'] as string);
  });

  it('leaves the stored value alone when the statuses cannot be read, and tries again', async () => {
    const onReport = vi.fn();
    getSpy.mockRejectedValueOnce(new Error('down'));
    renderInput({ value: 'wyslane', onReport });
    expect(await screen.findByText(EN['settingsStatusInput.loadFailed'] as string)).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText(EN['settingsStatusInput.unknown'] as string)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: EN['settingsStatusInput.retry'] as string }));
    expect(await screen.findByRole('combobox')).toHaveValue('wyslane');
    expect(onReport).not.toHaveBeenCalled();
  });

  it('shows the name, or that it is unknown, when read-only', async () => {
    renderInput({ readOnly: true });
    expect(await screen.findByText('Completed')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    cleanup();
    renderInput({ readOnly: true, value: 'wyslane' });
    expect(await screen.findByText(EN['settingsStatusInput.unknown'] as string)).toBeInTheDocument();
    expect(screen.getByText(EN['settingsStatusInput.unknownHint'] as string)).toBeInTheDocument();
  });
});

describe('the Settings row of the order status that asks for a review', () => {
  const setting = {
    id: '00000000-0000-4000-8000-000000003133',
    code: 'product_reviews.request_trigger_status',
    name: 'Order status that asks for a review',
    description: null,
    valueType: 'string',
    ownerModule: 'product_reviews',
    salesChannelCodes: [],
    defaultValue: 'completed',
    globalValue: 'wyslane',
    valuesByChannel: [],
    version: '2026-12-24T00:00:00.000Z',
    editable: true,
    referenceSource: 'orders.status',
    referenceFilter: null,
  } as SettingDto;

  function renderRow(present: string[], permissions: string[]) {
    const onChange = vi.fn();
    const view = renderWithI18n(
      withSession(
        <SettingRowEditor
          setting={setting}
          draft={{ text: 'wyslane', initialText: 'wyslane' }}
          channelContext={null}
          isCopied={false}
          resetting={false}
          onChange={onChange}
          onCopyCode={vi.fn()}
          onReset={vi.fn()}
        />,
        {
          session: adminSession({ permissions }),
          presence: modulePresence({ present }),
          contributions: [{ moduleId: 'orders', contributions }],
        },
      ),
      { orders: EN },
    );
    return { onChange, ...view };
  }

  it('gets the list', async () => {
    renderRow(['settings', 'orders'], ['settings:read', 'settings:write', 'orders:read']);
    expect(await screen.findByRole('combobox')).toHaveValue('wyslane');
  });

  it.each([
    ['orders is off', ['settings'], ['settings:read', 'settings:write', 'orders:read']],
    ['the administrator may not read orders', ['settings', 'orders'], ['settings:read', 'settings:write']],
  ])('opens and leaves the saved value as it is while %s', async (_case, present, permissions) => {
    const { onChange, container } = renderRow(present, permissions);
    await waitFor(() => expect(container.querySelector('[data-reference-count]')).not.toBeNull());
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(getSpy).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });
});
