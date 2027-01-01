// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AddressSection } from '../../components/checkout/AddressSection';
import type { MeResult } from '../../lib/api/account';
import type { AddressSummary } from '../../lib/api/organization';
import { offeredRegisteredAddress } from '../../lib/checkout/registered-address';

/** Issue #3822 — the company's registered address, offered for billing. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COUNTRIES = [{ code: 'PL', label: 'Poland' }];
const REGISTERED = { street: 'Siedziby 5', postalCode: '00-950', city: 'Warszawa', country: 'PL' };
const meOf = (organization: object = {}, permissions: string[] = ['addresses.manage']): MeResult =>
  ({
    customerAccount: { id: 'a', permissions },
    organization: { name: 'Acme', legalName: 'Acme Sp. z o.o.', isPersonal: false, registeredAddress: REGISTERED, ...organization },
  }) as unknown as MeResult;
const saved = (over: Partial<AddressSummary> = {}): AddressSummary => ({
  id: 'b1', organizationId: 'o', kind: 'billing', recipientName: 'Accounts', street: 'Other 1', city: 'Warszawa',
  postalCode: '00-001', country: 'PL', phone: null, isDefault: true, ...over,
});

describe('who is offered the registered address', () => {
  it('a member of a company who may add addresses, while it is not saved yet', () => {
    const offered = { recipientName: 'Acme Sp. z o.o.', ...REGISTERED };
    expect(offeredRegisteredAddress(meOf(), [saved()], COUNTRIES)).toEqual(offered);
    expect(offeredRegisteredAddress(meOf(), [saved({ ...REGISTERED, kind: 'delivery' })], COUNTRIES)).toEqual(offered);
  });

  it.each<[string, MeResult | null, AddressSummary[]]>([
    ['an unread account', null, []],
    ['a private person', meOf({ isPersonal: true }), []],
    ['a member who may not add addresses', meOf({}, []), []],
    ['an incomplete address', meOf({ registeredAddress: { ...REGISTERED, postalCode: ' ' } }), []],
    ['a country the shop does not take', meOf({ registeredAddress: { ...REGISTERED, country: 'DE' } }), []],
    ['an address already saved, however it is typed', meOf(), [saved({ ...REGISTERED, street: ' siedziby  5' })]],
  ])('not %s', (_name, me, addresses) => {
    expect(offeredRegisteredAddress(me, addresses, COUNTRIES)).toBeNull();
  });
});

describe('the choice on the checkout', () => {
  let root: Root;
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
  });
  const render = (billing: AddressSummary[]): HTMLFormElement => {
    const form = document.body.appendChild(document.createElement('form'));
    root = createRoot(form);
    act(() => root.render(
      <AddressSection deliveryAddresses={[saved({ id: 'd1', kind: 'delivery' })]} billingAddresses={billing} locale="en-US" countries={COUNTRIES}
        initialBillingSame={false} registeredAddress={{ recipientName: 'Acme Sp. z o.o.', ...REGISTERED }} />,
    ));
    return form;
  };
  const choice = (form: HTMLFormElement): HTMLInputElement =>
    [...form.querySelectorAll('label')].find((l) => l.textContent?.trim() === 'Registered address')!.querySelector('input')!;

  it.each([['with a saved address', [saved()]], ['with none saved', []]])('is never made beforehand, %s', (_name, billing) => {
    const form = render(billing);
    expect(choice(form).checked).toBe(false);
    expect(new FormData(form).has('billingRegisteredAddress')).toBe(false);
  });

  it('says what it is and that it will be saved, and sends only the choice', () => {
    const form = render([saved()]);
    act(() => choice(form).click());
    const said = document.getElementById(choice(form).getAttribute('aria-describedby')!)!;
    expect(said.hidden).toBe(false);
    expect(said.textContent).toContain('Siedziby 5, 00-950 Warszawa');
    expect(said.textContent).toContain("It is saved to your company's address book");
    const data = new FormData(form);
    expect(data.get('billingRegisteredAddress')).toBe('1');
    expect(data.get('billingAddressId')).toBeNull();
    expect(data.get('billing_street')).toBeNull();
  });
});
