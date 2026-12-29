import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/** Issue #3558 — the operator sets the variant of a quote line that has none, and nothing else. */
const getSpy = vi.fn();
const putSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { get: (...a: unknown[]) => getSpy(...a), put: (...a: unknown[]) => putSpy(...a) },
}));

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { LineVariantDialog } = await import('../../../../packages/modules/quote_requests/src/admin/components/LineVariantDialog');
const bundle = JSON.parse(
  readFileSync(resolve(process.cwd(), '..', 'packages/modules/quote_requests/i18n/en.json'), 'utf8'),
) as Record<string, string>;

const onSaved = vi.fn();
const show = (expiresAt: string | null = null) =>
  render(
    <TranslationProvider language="en" initialBundle={{ quote_requests: bundle }}>
      <LineVariantDialog quoteRequestId="q1" version={4} expiresAt={expiresAt} line={{ id: 'l1', productName: 'Shirt' }} onClose={vi.fn()} onSaved={onSaved} />
    </TranslationProvider>,
  );

describe('LineVariantDialog (#3558)', () => {
  beforeEach(() => {
    getSpy.mockReset().mockResolvedValue({ data: [{ id: 'r', sku: 'S-RED', label: 'color=Red' }, { id: 'b', sku: 'S-BLUE', label: 'S-BLUE' }] });
    putSpy.mockReset().mockResolvedValue({ data: {} });
    onSaved.mockReset();
  });

  it('saves only the chosen variant, on the version the operator saw', async () => {
    show();
    expect(await screen.findByRole('dialog', { name: 'Variant of Shirt' })).toBeInTheDocument();
    const select = await screen.findByRole('combobox', { name: 'Variant' });
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose a variant', 'color=Red (S-RED)', 'S-BLUE']);
    const save = screen.getByRole('button', { name: 'Save variant' });
    expect(save).toBeDisabled();
    await userEvent.selectOptions(select, 'r');
    await userEvent.click(save);
    expect(putSpy).toHaveBeenCalledWith(
      '/api/v1/admin/quote-requests/q1/items/l1/variant',
      { variantId: 'r' },
      { headers: { 'If-Match': '"4"' } },
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('keeps the dialog open and says the server’s reason when it refuses', async () => {
    putSpy.mockRejectedValue(new ApiError(409, { error: { code: 'VERSION_CONFLICT', message: 'Changed meanwhile.' } } as never));
    show();
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Variant' }), 'b');
    await userEvent.click(screen.getByRole('button', { name: 'Save variant' }));
    expect(await screen.findByText('Changed meanwhile.')).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });

  const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();
  const answerDefaults = (validityDays: number | null): void => {
    getSpy.mockImplementation((path: string) =>
      Promise.resolve({ data: path.endsWith('/create-defaults') ? { validityDays } : [{ id: 'r', sku: 'S-RED', label: 'S-RED' }] }),
    );
  };

  it.each([
    ['passed', -2, 30, '30'],
    ['is near, and the store has no default', 3, null, '14'],
    ['is near, and the default would not move it on', 6, 5, '8'],
  ])('proposes a later date when the present one %s', async (_name, days, storeDefault, proposed) => {
    answerDefaults(storeDefault);
    show(inDays(days));
    const field = await screen.findByRole('textbox', { name: 'Extend the quote: valid for (days from today)' });
    await waitFor(() => expect(field).toHaveValue(proposed));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Variant' }), 'r');
    await userEvent.click(screen.getByRole('button', { name: 'Save variant' }));
    expect(putSpy.mock.calls[0]![1]).toEqual({ variantId: 'r', expiresInDays: Number(proposed) });
  });

  it('leaves a distant date alone, and refuses an earlier one', async () => {
    answerDefaults(30);
    show(inDays(40));
    const field = await screen.findByRole('textbox', { name: 'Extend the quote: valid for (days from today)' });
    expect(field).toHaveValue('');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Variant' }), 'r');
    await userEvent.type(field, '5');
    expect(screen.getByRole('button', { name: 'Save variant' })).toBeDisabled();
    expect(screen.getByText(/can only be moved later than/)).toBeInTheDocument();
    await userEvent.clear(field);
    await userEvent.click(screen.getByRole('button', { name: 'Save variant' }));
    expect(putSpy.mock.calls[0]![1]).toEqual({ variantId: 'r' });
  });

  it('a quote without a date offers none', async () => {
    show();
    await screen.findByRole('combobox', { name: 'Variant' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('says so when the product has no variant to choose', async () => {
    getSpy.mockResolvedValue({ data: [] });
    show();
    expect(await screen.findByText(/no variant you can choose/)).toBeInTheDocument();
  });
});
