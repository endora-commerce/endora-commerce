import { describe, expect, it } from 'vitest';
import { unsubscribeHeaders } from './unsubscribe-headers.js';

describe('the unsubscribe headers of an e-mail (issue #3175)', () => {
  it('offer the one-click button for an https address', () => {
    expect(unsubscribeHeaders('https://api.example/u?token=t')).toEqual({
      'List-Unsubscribe': '<https://api.example/u?token=t>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('only name the address where it is not https, as RFC 8058 asks', () => {
    expect(unsubscribeHeaders('http://localhost:3001/u?token=t')).toEqual({
      'List-Unsubscribe': '<http://localhost:3001/u?token=t>',
    });
  });
});
