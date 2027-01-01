import { describe, expect, it } from 'vitest';
import { orderListChannelName } from './order-list-service.js';

/**
 * Issue #2602 — the admin order list names an order's sales channel in the language the
 * response is answered in, any enabled one, not English first whatever the admin reads.
 */
describe('orderListChannelName', () => {
  const name = { 'en-US': 'Retail', 'pl-PL': 'Detal', 'de-DE': 'Einzelhandel' };

  it('answers in the request language, German included', () => {
    expect(orderListChannelName(name, 'de')).toBe('Einzelhandel');
    expect(orderListChannelName(name, 'pl')).toBe('Detal');
  });

  it('falls back to English, then any name, then null', () => {
    expect(orderListChannelName(name, 'fr')).toBe('Retail');
    expect(orderListChannelName({ 'pl-PL': 'Detal' }, 'fr')).toBe('Detal');
    expect(orderListChannelName({}, 'de')).toBeNull();
  });

  it('answers English first without a request language, as before', () => {
    expect(orderListChannelName(name, undefined)).toBe('Retail');
  });
});
