import { describe, expect, it } from 'vitest';
import { listUnsubscribeHeaders } from './list-unsubscribe-headers.js';

describe('the unsubscribe headers of a message (issue #3029)', () => {
  it('offer the one-click button for an https address', () => {
    expect(listUnsubscribeHeaders({ url: 'https://shop.example/consent/withdraw/one-click?token=t' })).toEqual({
      'List-Unsubscribe': '<https://shop.example/consent/withdraw/one-click?token=t>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('only name the address where it is not https, as RFC 8058 asks', () => {
    expect(listUnsubscribeHeaders({ url: 'http://localhost:3000/consent/withdraw/one-click?token=t' })).toEqual({
      'List-Unsubscribe': '<http://localhost:3000/consent/withdraw/one-click?token=t>',
    });
  });

  it.each([undefined, { url: '' }, { url: '/consent/withdraw/one-click' }, { url: 'mailto:x@example.com' }, { url: 'javascript:alert(1)' }])(
    'give no header for %j',
    (given) => {
      expect(listUnsubscribeHeaders(given)).toEqual({});
    },
  );

  it('write an address so that nothing in it ends the header', () => {
    const headers = listUnsubscribeHeaders({ url: 'https://shop.example/u?token=a>b\r\nBcc: x@example.com' });
    expect(headers['List-Unsubscribe']).toBe('<https://shop.example/u?token=a%3EbBcc:%20x@example.com>');
  });
});
