import { useState, type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';

/** Issue #3558 — an administrator's order line names the variant it orders; nothing is preselected. */
const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: { get: (...a: unknown[]) => getSpy(...a) },
}));

const { OrderLineVariantSelect } = await import('../../../../packages/modules/orders/src/admin/components/OrderLineVariantSelect');

const bundle = (language: string) =>
  JSON.parse(readFileSync(resolve(process.cwd(), '..', 'packages/modules/orders/i18n', `${language}.json`), 'utf8')) as Record<string, string>;
const picked = vi.fn();

function Host(): ReactElement {
  const [value, setValue] = useState<string | null>(null);
  return (
    <OrderLineVariantSelect
      id="v"
      productId="shirt"
      productName="Shirt"
      value={value}
      disabled={false}
      onChange={(next) => {
        picked(next);
        setValue(next);
      }}
    />
  );
}
const show = (language = 'en') =>
  render(
    <TranslationProvider language={language} initialBundle={{ orders: bundle(language) }}>
      <Host />
    </TranslationProvider>,
  );

describe('OrderLineVariantSelect (#3558)', () => {
  beforeEach(() => {
    getSpy.mockReset();
    picked.mockReset();
  });

  it.each([
    ['en', 'Variant of Shirt', 'Choose a variant'],
    ['pl', 'Wariant produktu Shirt', 'Wybierz wariant'],
  ])('offers the product’s variants and preselects none (%s)', async (language, label, choose) => {
    getSpy.mockResolvedValue({
      data: [
        { id: 'r', sku: 'S-RED', variantAttributeValues: { color: 'Red', size: 'M' } },
        { id: 'b', sku: 'S-BLUE', variantAttributeValues: {} },
      ],
    });
    show(language);
    const select = await screen.findByRole('combobox', { name: label });
    expect(select).toHaveValue('');
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([choose, 'Red, M (S-RED)', 'S-BLUE']);
    expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/catalog/products/shirt/variants');
    await userEvent.selectOptions(select, 'r');
    expect(picked).toHaveBeenLastCalledWith('r');
    await userEvent.selectOptions(select, '');
    expect(picked).toHaveBeenLastCalledWith(null);
  });

  it('says that a product without variants cannot be ordered', async () => {
    getSpy.mockResolvedValue({ data: [] });
    show();
    expect(await screen.findByText('This product has no variants, so it cannot be ordered.')).toBeInTheDocument();
  });

  it('a failed read is said and can be repeated', async () => {
    getSpy.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ data: [{ id: 'b', sku: 'S-BLUE' }] });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('The variants could not be loaded.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('combobox')).toBeInTheDocument();
  });
});
