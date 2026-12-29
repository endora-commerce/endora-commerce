import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';

const POLISH = [
  { code: 'PL', label: 'Polska', sortOrder: 0 },
  { code: 'DE', label: 'Niemcy', sortOrder: 210 },
  { code: 'LV', label: 'Łotwa', sortOrder: 260 },
  { code: 'LT', label: 'Litwa', sortOrder: 270 },
  { code: 'LU', label: 'Luksemburg', sortOrder: 280 },
  { code: 'MT', label: 'Malta', sortOrder: 290 },
];

const apiGet = vi.fn(async () => ({ data: { countries: POLISH } }));
vi.mock('../../lib/api/client', () => ({ apiGet }));
vi.mock('../../lib/dictionary/DictionaryProvider', () => ({
  useDictionary: () => ({ locale: 'pl-PL', countries: POLISH, resolveByCode: async () => null }),
}));

const { countriesInOrder } = await import('../../lib/dictionary/country-order');
const { listCountries } = await import('../../lib/api/dictionary');
const { CountryPicker } = await import('../../lib/dictionary/pickers/CountryPicker');
const { AddressSection } = await import('../../components/checkout/AddressSection');

/** The country lists a buyer chooses from read alphabetically in the page's language. */
describe('the order of a country list', () => {
  const expected = ['PL', 'LT', 'LU', 'LV', 'MT', 'DE'];

  it("follows the page's language, with Łotwa after Luksemburg and before Malta", () => {
    expect(countriesInOrder(POLISH, 'pl-PL').map((c) => c.code)).toEqual(expected);
    // The shipped order numbers follow the English names, whatever the page's language.
    expect([...POLISH].sort((a, b) => a.sortOrder - b.sortOrder).map((c) => c.code)).not.toEqual(expected);
  });

  it('keeps the countries numbered below 100 first, in the order of their numbers', () => {
    const pinned = POLISH.map((c) => (c.code === 'DE' ? { ...c, sortOrder: 10 } : c));
    expect(countriesInOrder(pinned, 'pl-PL').map((c) => c.code)).toEqual(['PL', 'DE', 'LT', 'LU', 'LV', 'MT']);
  });

  it('is the order of the checkout and of the picker in registration and the address book', async () => {
    expect((await listCountries({ locale: 'pl-PL' })).map((c) => c.code)).toEqual(expected);
    const html = renderToString(<CountryPicker />);
    expect([...html.matchAll(/value="([A-Z]{2})"/g)].map((m) => m[1])).toEqual(expected);
  });

  it("asks the dictionary for the names in the page's language, which it reads from the query alone", async () => {
    apiGet.mockClear();
    await listCountries({ locale: 'en-US' });
    expect(apiGet).toHaveBeenCalledWith('/api/v1/dictionary?locale=en-US', { locale: 'en-US' }, expect.anything());
  });

  it("names the checkout's empty choice as a choice, not as a code to type", () => {
    const select = (locale: string): string =>
      /<label[^>]*>[^<]*<\/label><select[^>]*name="delivery_country".*?<\/option>/s.exec(
        renderToString(<AddressSection deliveryAddresses={[]} billingAddresses={[]} locale={locale} countries={[]} />),
      )?.[0] ?? '';
    expect(select('pl-PL')).toContain('>Kraj</label>');
    expect(select('pl-PL')).toContain('>Wybierz kraj</option>');
    expect(select('en-US')).toContain('>Country</label>');
    expect(select('en-US')).toContain('>Choose a country</option>');
  });
});
