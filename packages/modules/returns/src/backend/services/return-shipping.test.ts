import { describe, expect, it, vi } from 'vitest';
import { manifest, RETURNS_SETTING_CODES } from '../../manifest.js';
import {
  createReturnAddressReader,
  createReturnAddressValidator,
  createReturnCostSettingReader,
  formatReturnAddress,
  returnShippingOf,
  returnShippingVariables,
  type ReturnShippingCase,
} from './return-shipping.js';

/**
 * Issues #3777 and #3896 — where the goods go back to and who pays for sending them: the two
 * settings, their reader, the one-line address of the e-mails, and when each is shown.
 */

const ADDRESS = {
  name: 'Returns desk',
  company: 'Acme Sp. z o.o.',
  street: 'Magazynowa 1',
  postalCode: '00-001',
  city: 'Warszawa',
  countryCode: 'PL',
};

/** The bundle sentence a refusal is marked with (`localizableError`), or `undefined`. */
function localizableMessageRef(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  return (error as Record<symbol, unknown>)[Symbol.for('endora-commerce.platform.localizable-detail')];
}

/** A settings reader holding a platform-wide value and channel values, as the settings store resolves them. */
function settings(values: { global?: unknown; channels?: Record<string, unknown> }) {
  return {
    get: async <T,>(code: string, salesChannelId: string | null, schema: { parse(v: unknown): T }): Promise<T> => {
      if (code !== RETURNS_SETTING_CODES.RETURN_ADDRESS && code !== RETURNS_SETTING_CODES.RETURN_SHIPPING_COST_BEARER) {
        throw new Error(`not registered: ${code}`);
      }
      const channel = values.channels ?? {};
      const value = salesChannelId !== null && salesChannelId in channel ? channel[salesChannelId] : values.global;
      return schema.parse(value);
    },
  };
}

describe('the settings', () => {
  const declared = (code: string) => manifest.settings?.settings.find((s) => s.code === code);

  it('declares the return address as json, unset by default', () => {
    expect(RETURNS_SETTING_CODES.RETURN_ADDRESS).toBe('returns.return_address');
    // `{}`, not `null`: a null default does not survive the settings reconciler's round trip.
    expect(declared('returns.return_address')).toMatchObject({ groupCode: 'returns', valueType: 'json', defaultValue: {} });
  });

  it('declares who pays for sending the goods back, nothing stated by default', () => {
    expect(RETURNS_SETTING_CODES.RETURN_SHIPPING_COST_BEARER).toBe('returns.return_shipping_cost_bearer');
    expect(declared('returns.return_shipping_cost_bearer')).toMatchObject({
      groupCode: 'returns',
      valueType: 'string',
      defaultValue: 'unstated',
      enumOptions: ['unstated', 'customer', 'shop'],
    });
  });

  it('no longer declares the bearer outside the free-return window', () => {
    expect(declared('returns.default_cost_bearer_outside_window')).toBeUndefined();
    expect(Object.values(RETURNS_SETTING_CODES)).not.toContain('returns.default_cost_bearer_outside_window');
  });
});

describe('createReturnAddressReader', () => {
  it('answers the address of the channel, else the shop-wide one', async () => {
    const other = { ...ADDRESS, city: 'Kraków', street: 'Składowa 2' };
    const read = createReturnAddressReader(settings({ global: ADDRESS, channels: { 'ch-2': other } }));
    expect(await read('ch-1')).toEqual(ADDRESS);
    expect(await read('ch-2')).toEqual(other);
  });

  it('answers null while it is not set', async () => {
    expect(await createReturnAddressReader(settings({ global: {} }))('ch-1')).toBeNull();
    expect(await createReturnAddressReader(settings({ global: null }))('ch-1')).toBeNull();
  });

  it('counts an invalid value as not set, and logs it', async () => {
    const log = vi.fn();
    const read = createReturnAddressReader(settings({ global: { ...ADDRESS, postalCode: '' } }), log);
    expect(await read('ch-1')).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('returns.return_address'), expect.objectContaining({ salesChannelId: 'ch-1' }));
  });

  it('counts an unreadable setting as not set', async () => {
    const read = createReturnAddressReader({ get: async () => Promise.reject(new Error('down')) }, () => undefined);
    expect(await read('ch-1')).toBeNull();
  });
});

describe('createReturnCostSettingReader', () => {
  it('answers the channel value, and nothing stated for anything else', async () => {
    const read = createReturnCostSettingReader(settings({ global: 'shop', channels: { 'ch-2': 'customer', 'ch-3': 'nobody' } }));
    expect(await read('ch-1')).toBe('shop');
    expect(await read('ch-2')).toBe('customer');
    expect(await read('ch-3')).toBe('unstated');
  });
});

describe('formatReturnAddress', () => {
  it('writes the address on one line, the country named in the language', () => {
    expect(formatReturnAddress(ADDRESS, 'en-US')).toBe('Returns desk, Acme Sp. z o.o., Magazynowa 1, 00-001 Warszawa, Poland');
    expect(formatReturnAddress(ADDRESS, 'pl-PL')).toBe('Returns desk, Acme Sp. z o.o., Magazynowa 1, 00-001 Warszawa, Polska');
  });

  it('leaves out a company that is not given, and never the telephone', () => {
    const { company: _company, ...plain } = ADDRESS;
    expect(formatReturnAddress({ ...plain, phone: '+48 22 000 00 00' }, 'en-US')).toBe('Returns desk, Magazynowa 1, 00-001 Warszawa, Poland');
  });
});

describe('createReturnAddressValidator', () => {
  const validator = createReturnAddressValidator();
  const input = (proposedValue: unknown) => ({
    code: 'returns.return_address',
    ownerModuleId: 'returns',
    proposedValue,
    projection: [],
    targetedChannelIds: [],
  });

  it('answers for the return address only', () => {
    expect(validator).toMatchObject({ contributorModuleId: 'returns', codes: ['returns.return_address'] });
  });

  it('takes an address, and {} or null for none', async () => {
    await expect(validator.validate(input(ADDRESS))).resolves.toBeUndefined();
    await expect(validator.validate(input({}))).resolves.toBeUndefined();
    await expect(validator.validate(input(null))).resolves.toBeUndefined();
  });

  it.each([
    ['postalCode', { ...ADDRESS, postalCode: ' ' }],
    ['countryCode', { ...ADDRESS, countryCode: 'Poland' }],
    ['city', (({ city: _city, ...rest }) => rest)(ADDRESS)],
  ])('refuses an address without a valid %s, and names it', async (field, value) => {
    await expect(validator.validate(input(value))).rejects.toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining(field),
      details: [expect.objectContaining({ path: field })],
    });
  });

  it('refuses what is no address at all', async () => {
    await expect(validator.validate(input('Magazynowa 1, Warszawa'))).rejects.toMatchObject({ statusCode: 422 });
  });

  it.each([
    [{ ...ADDRESS, name: '' }, 'settingRefusals.returnAddress.name'],
    [{ ...ADDRESS, company: 'x'.repeat(201) }, 'settingRefusals.returnAddress.company'],
    [{ ...ADDRESS, street: '' }, 'settingRefusals.returnAddress.street'],
    [{ ...ADDRESS, postalCode: ' ' }, 'settingRefusals.returnAddress.postalCode'],
    [{ ...ADDRESS, city: '' }, 'settingRefusals.returnAddress.city'],
    [{ ...ADDRESS, countryCode: 'Poland' }, 'settingRefusals.returnAddress.countryCode'],
    [{ ...ADDRESS, phone: 'x'.repeat(41) }, 'settingRefusals.returnAddress.phone'],
    ['Magazynowa 1, Warszawa', 'settingRefusals.returnAddress.shape'],
  ])('refuses in the panel language, naming the first bad field (%#)', async (value, key) => {
    const refusal = await validator.validate(input(value)).then(
      () => null,
      (error: unknown) => error,
    );
    expect(localizableMessageRef(refusal)).toEqual({ moduleId: 'returns', key });
  });
});

/** A consumer's withdrawal just filed, goods still to send: the address is due at once. */
const CASE: ReturnShippingCase = {
  kind: 'return',
  consumerWithdrawal: true,
  authorizedAt: null,
  statedCostBearer: null,
  returnDeliveryMethodId: null,
  goodsNotExpected: false,
  goodsReceivedAt: null,
  returnProofAt: null,
};

describe('returnShippingVariables', () => {
  it('gives the address and what was stated', () => {
    expect(returnShippingVariables({ ...CASE, statedCostBearer: 'shop' }, ADDRESS, 'en-US')).toEqual({
      returnAddress: 'Returns desk, Acme Sp. z o.o., Magazynowa 1, 00-001 Warszawa, Poland',
      costByShop: 'yes',
      costByCustomer: '',
    });
    expect(returnShippingVariables({ ...CASE, statedCostBearer: 'customer' }, ADDRESS, 'en-US')).toMatchObject({
      costByShop: '',
      costByCustomer: 'yes',
    });
  });

  it('says nothing of the cost when nothing was stated', () => {
    expect(returnShippingVariables(CASE, ADDRESS, 'en-US')).toMatchObject({ costByShop: '', costByCustomer: '' });
  });

  it('gives no address while it is not set', () => {
    expect(returnShippingVariables({ ...CASE, statedCostBearer: 'shop' }, null, 'en-US')).toEqual({
      returnAddress: '',
      costByShop: 'yes',
      costByCustomer: '',
    });
  });

  it('gives neither the address nor the cost when no goods come back', () => {
    const none = { returnAddress: '', costByShop: '', costByCustomer: '' };
    expect(returnShippingVariables({ ...CASE, goodsNotExpected: true, statedCostBearer: 'customer' }, ADDRESS, 'en-US')).toEqual(none);
    expect(returnShippingVariables({ ...CASE, statedCostBearer: 'shop' }, ADDRESS, 'en-US', false), 'as the caller knows it').toEqual(none);
  });

  it('gives neither once the goods are back or proven on their way', () => {
    const none = { returnAddress: '', costByShop: '', costByCustomer: '' };
    const stated = { ...CASE, statedCostBearer: 'customer' as const };
    expect(returnShippingVariables({ ...stated, goodsReceivedAt: new Date() }, ADDRESS, 'en-US')).toEqual(none);
    expect(returnShippingVariables({ ...stated, returnProofAt: new Date() }, ADDRESS, 'en-US', true)).toEqual(none);
  });

  it('gives no address when a return delivery method fetches the goods, and still states the cost', () => {
    expect(returnShippingVariables({ ...CASE, returnDeliveryMethodId: 'm-1', statedCostBearer: 'customer' }, ADDRESS, 'en-US')).toEqual({
      returnAddress: '',
      costByShop: '',
      costByCustomer: 'yes',
    });
  });

  it('never states the cost of a complaint, and gives its address', () => {
    expect(returnShippingVariables({ ...CASE, kind: 'complaint', statedCostBearer: 'shop' }, ADDRESS, 'pl-PL')).toEqual({
      returnAddress: 'Returns desk, Acme Sp. z o.o., Magazynowa 1, 00-001 Warszawa, Polska',
      costByShop: '',
      costByCustomer: '',
    });
  });
});

describe('returnShippingOf, for the page of the case', () => {
  it('carries the address and the stated bearer', () => {
    expect(returnShippingOf({ ...CASE, statedCostBearer: 'customer' }, ADDRESS, { closed: false })).toEqual({
      address: ADDRESS,
      costBearer: 'customer',
    });
  });

  it('leaves out each key with nothing to show, and is absent with neither', () => {
    expect(returnShippingOf(CASE, ADDRESS, { closed: false })).toEqual({ address: ADDRESS });
    expect(returnShippingOf({ ...CASE, statedCostBearer: 'shop' }, null, { closed: false })).toEqual({ costBearer: 'shop' });
    expect(returnShippingOf(CASE, null, { closed: false })).toBeNull();
  });

  it('is absent on a closed or resolved case', () => {
    expect(returnShippingOf({ ...CASE, statedCostBearer: 'shop' }, ADDRESS, { closed: true })).toBeNull();
  });

  it('follows the e-mails: no address for a delivery method or no goods, no cost for a complaint', () => {
    expect(returnShippingOf({ ...CASE, returnDeliveryMethodId: 'm-1', statedCostBearer: 'shop' }, ADDRESS, { closed: false })).toEqual({
      costBearer: 'shop',
    });
    expect(returnShippingOf({ ...CASE, goodsNotExpected: true, statedCostBearer: 'shop' }, ADDRESS, { closed: false })).toBeNull();
    expect(returnShippingOf({ ...CASE, kind: 'complaint', statedCostBearer: 'shop' }, ADDRESS, { closed: false })).toEqual({
      address: ADDRESS,
    });
  });

  it('is absent once the goods are back or proven on their way', () => {
    const stated = { ...CASE, statedCostBearer: 'customer' as const };
    expect(returnShippingOf({ ...stated, goodsReceivedAt: new Date() }, ADDRESS, { closed: false })).toBeNull();
    expect(returnShippingOf({ ...stated, returnProofAt: new Date() }, ADDRESS, { closed: false })).toBeNull();
  });

  it('names the address of an ordinary return or a complaint only once it is authorized', () => {
    const ordinary = { ...CASE, consumerWithdrawal: false, statedCostBearer: 'customer' as const };
    expect(returnShippingOf(ordinary, ADDRESS, { closed: false })).toEqual({ costBearer: 'customer' });
    expect(returnShippingOf({ ...ordinary, authorizedAt: new Date() }, ADDRESS, { closed: false })).toEqual({
      address: ADDRESS,
      costBearer: 'customer',
    });
    const complaint = { ...CASE, kind: 'complaint' as const, consumerWithdrawal: null };
    expect(returnShippingOf(complaint, ADDRESS, { closed: false })).toBeNull();
    expect(returnShippingOf({ ...complaint, authorizedAt: new Date() }, ADDRESS, { closed: false })).toEqual({ address: ADDRESS });
  });
});
