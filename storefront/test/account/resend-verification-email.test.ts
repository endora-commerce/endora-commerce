import { afterEach, expect, it, vi } from 'vitest';
import { resendVerificationEmail } from '../../lib/api/account';

afterEach(() => vi.unstubAllGlobals());

/** The endpoint answers `202` with no body, which is a success. */
it('takes the accepted request for a success, and a refusal for a failure', async () => {
  const answer = vi.fn(async () => new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', answer);
  await expect(resendVerificationEmail('sess')).resolves.toBeUndefined();
  expect(answer).toHaveBeenCalledWith(expect.stringContaining('/api/v1/me/email-verification/resend'), expect.anything());

  vi.stubGlobal('fetch', async () => Response.json({ error: { code: 'FORBIDDEN', message: 'No.' } }, { status: 403 }));
  await expect(resendVerificationEmail('sess')).rejects.toThrow();
});
