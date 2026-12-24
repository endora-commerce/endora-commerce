import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Who reads the consent texts, and where the public sign-up is offered. */
const apiGet = vi.fn();
const apiGetForViewer = vi.fn();
vi.mock('../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api/client')>()),
  apiGet: (...args: unknown[]) => apiGet(...args),
  apiGetForViewer: (...args: unknown[]) => apiGetForViewer(...args),
}));

const { getAccountNewsletterConsents, getNewsletterConsents, offersNewsletterSignup } = await import('../../lib/api/newsletter');

const CTX = { salesChannelCode: 'trade', locale: 'pl-PL', viewerSession: 'session' };
const present = { isPresent: () => true };
const answer = { data: { items: [{ code: 'newsletter_marketing' }] } };

beforeEach(() => {
  apiGet.mockReset().mockResolvedValue(answer);
  apiGetForViewer.mockReset().mockResolvedValue(answer);
});

describe('the consents of the customer account', () => {
  it('are the public ones on an open channel, read without the session', async () => {
    expect(await getAccountNewsletterConsents(CTX, true)).toEqual(answer.data.items);
    expect(apiGet.mock.calls[0]![1]).toEqual({ salesChannelCode: 'trade', locale: 'pl-PL' });
    expect(apiGetForViewer).not.toHaveBeenCalled();
  });

  it('are read as the customer on a closed channel', async () => {
    expect(await getAccountNewsletterConsents(CTX, false)).toEqual(answer.data.items);
    expect(apiGetForViewer).toHaveBeenCalledWith('/api/v1/newsletter/consents?language=pl-PL', CTX);
    expect(apiGet).not.toHaveBeenCalled();
  });
});

describe('offersNewsletterSignup', () => {
  it('offers it where the consents are readable, none included', async () => {
    apiGet.mockResolvedValue({ data: { items: [] } });
    expect(await offersNewsletterSignup(CTX, { anonymousAccess: true, modules: present })).toBe(true);
  });

  it('does not where the read fails, which leaves the other surfaces with no consent to show', async () => {
    apiGet.mockRejectedValue(new Error('down'));
    expect(await offersNewsletterSignup(CTX, { anonymousAccess: true, modules: present })).toBe(false);
    expect(await getNewsletterConsents(CTX)).toEqual([]);
  });

  it('asks nothing on a closed channel or while the newsletter is off', async () => {
    expect(await offersNewsletterSignup(CTX, { anonymousAccess: false, modules: present })).toBe(false);
    expect(await offersNewsletterSignup(CTX, { anonymousAccess: true, modules: { isPresent: () => false } })).toBe(false);
    expect(apiGet).not.toHaveBeenCalled();
  });
});
