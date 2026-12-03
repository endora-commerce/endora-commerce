import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `specs/196-newsletter-consents/` contracts/storefront-and-block.md §1 *Editor* — the canvas of
 * `newsletter.Signup` (and of a contact form's newsletter opt-in) shows the consents the storefront
 * would show: the editor reads the newsletter's public consent read through the admin's API client.
 * A failed read (the newsletter off) answers nothing, and the block shows a neutral line per code.
 */

const get = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (path: string) => get(path), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const { fetchAdminNewsletterConsents } = await import(
  '../../../../packages/modules/cms/src/admin/components/AdminCatalogPreviewProvider'
);

afterEach(() => {
  get.mockReset();
});

const ITEM = {
  code: 'newsletter_marketing',
  type: 'marketing',
  required: true,
  position: 0,
  text: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Yes, please' }] }] },
  language: 'en-US',
};

describe('the editor’s read of the newsletter consents (feature 196)', () => {
  it('reads the public consent read, in the editor’s content language when one is given', async () => {
    get.mockResolvedValue({ data: { items: [ITEM] } });
    expect(await fetchAdminNewsletterConsents('pl-PL')).toEqual({ items: [ITEM] });
    expect(get).toHaveBeenCalledWith('/api/v1/newsletter/consents?language=pl-PL');
    await fetchAdminNewsletterConsents(undefined);
    expect(get).toHaveBeenLastCalledWith('/api/v1/newsletter/consents');
  });

  it('propagates a failed read, which leaves the block without data', async () => {
    get.mockRejectedValue(new Error('503'));
    await expect(fetchAdminNewsletterConsents(undefined)).rejects.toThrow();
  });
});
