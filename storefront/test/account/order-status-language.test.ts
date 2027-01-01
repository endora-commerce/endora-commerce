import { describe, expect, it } from 'vitest';
import { resolveOrderStatusLabel } from '../../lib/api/orders';

/**
 * The names of an order status are stored per language, and the platform seeds them as
 * `{ en: 'New', pl: 'Nowy' }`, while a page's language is `pl-PL`: the buyer read "New" on a Polish page.
 */
const seeded = { status: 'new', statusName: { en: 'New', pl: 'Nowy' }, statusDefaultName: 'New' };

describe('the order status a buyer reads', () => {
  it('is in the language of the page', () => {
    expect(resolveOrderStatusLabel(seeded, 'pl-PL')).toBe('Nowy');
    expect(resolveOrderStatusLabel(seeded, 'en-US')).toBe('New');
    expect(resolveOrderStatusLabel(seeded, 'en-GB')).toBe('New');
  });

  it('prefers a name stored for exactly this language', () => {
    const order = { ...seeded, statusName: { pl: 'Nowy', 'pl-PL': 'Przyjęte' } };
    expect(resolveOrderStatusLabel(order, 'pl-PL')).toBe('Przyjęte');
  });

  it('is the default name, then the code, for a language without one', () => {
    expect(resolveOrderStatusLabel(seeded, 'de-DE')).toBe('New');
    expect(resolveOrderStatusLabel({ status: 'new', statusName: { pl: '' } }, 'pl-PL')).toBe('new');
    expect(resolveOrderStatusLabel({ status: 'new' }, 'pl-PL')).toBe('new');
  });
});
