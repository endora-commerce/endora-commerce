import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CommunicationConsentProof, CommunicationConsentProofLookupResult } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import en from '../../../../packages/modules/customer_accounts/i18n/en.json';
import core from '../../../../packages/modules/_i18n/i18n/en.json';

/**
 * The search of the proof archive (issue #3020, `specs/215-product-reviews/contracts/consent-proofs.md` §5):
 * no list, a reason with every search, and an answer that says when it may be incomplete.
 */
const searchOptions = vi.fn();
const lookup = vi.fn();

vi.mock('../../../../packages/modules/customer_accounts/src/admin/api/consent-proofs-client', () => ({
  consentProofsClient: {
    searchOptions: () => searchOptions(),
    lookup: (body: unknown) => lookup(body),
  },
}));

const { ConsentProofsPage } = await import(
  '../../../../packages/modules/customer_accounts/src/admin/pages/ConsentProofsPage'
);

const PROOF: CommunicationConsentProof = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'account',
  purposeCode: 'product_reviews.review_invitation',
  consentType: null,
  textRich: null,
  confirmedAt: null,
  shopName: 'Shop',
  label: 'Review requests',
  grantedAt: '2026-02-01T10:00:00.000Z',
  source: 'checkout',
  salesChannelId: '00000000-0000-4000-8000-000000000002',
  language: 'pl-PL',
  text: 'Zgadzam się na e-maile',
  notice: 'Możesz wycofać zgodę',
  senderName: 'Shop Ltd.',
  privacyPolicyUrl: 'https://shop.example/privacy',
  lastEmailAt: null,
  endedAt: '2026-12-01T10:00:00.000Z',
  ending: 'anonymized',
  provenanceKind: 'order',
  provenanceId: '00000000-0000-4000-8000-000000000003',
  archivedAt: '2026-12-01T10:00:00.000Z',
  deleteAfter: '2033-01-01T12:00:00.000Z',
  addressKept: true,
};
/** Issue #3755 — a newsletter subscriber's consent, which records no sender, notice or policy link. */
const NEWSLETTER_PROOF: CommunicationConsentProof = {
  ...PROOF,
  id: '00000000-0000-4000-8000-000000000004',
  kind: 'newsletter',
  purposeCode: 'marketing_email',
  consentType: 'marketing',
  label: null,
  shopName: null,
  salesChannelId: null,
  source: 'cms-block',
  text: 'Chcę dostawać newsletter',
  textRich: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Chcę dostawać newsletter' }] }] },
  confirmedAt: '2026-02-01T10:05:00.000Z',
  senderName: null,
  notice: null,
  privacyPolicyUrl: null,
  ending: 'subscriber_deleted',
  provenanceKind: null,
  provenanceId: null,
};
const found = (own: Partial<CommunicationConsentProofLookupResult> = {}): CommunicationConsentProofLookupResult => ({
  proofs: [PROOF],
  truncated: false,
  unreadable: 0,
  withoutAddress: 0,
  ...own,
});
const mount = () => renderWithI18n(<ConsentProofsPage />, { customer_accounts: en, core });
const button = () => screen.findByRole('button', { name: en['proofs.search.submit'] });

async function search(typed = 'ada@example.com'): Promise<void> {
  const user = userEvent.setup();
  mount();
  await user.type(await screen.findByRole('textbox', { name: /E-mail address/ }), typed);
  await user.selectOptions(screen.getByRole('combobox', { name: /Reason/ }), 'complaint');
  await user.click(await button());
}

beforeEach(() => {
  searchOptions.mockReset().mockResolvedValue({ byAddress: true, byOrder: true });
  lookup.mockReset().mockResolvedValue(found());
});

describe('Proofs of e-mail consents', () => {
  it('shows no proof before a search, and asks for what is searched for and why', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await button());
    expect(lookup).not.toHaveBeenCalled();
    expect(screen.getByText(en['proofs.search.addressRequired'])).toBeInTheDocument();
    expect(screen.getByText(en['proofs.search.reasonRequired'])).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('finds by the address, and shows the text in its own language and that the address is kept', async () => {
    await search();
    const item = await screen.findByRole('listitem');
    expect(lookup).toHaveBeenCalledExactlyOnceWith({ by: 'address', address: 'ada@example.com', reason: 'complaint' });
    expect(within(item).getByRole('heading', { name: 'Review requests' })).toBeInTheDocument();
    expect(within(item).getByText(PROOF.text)).toHaveAttribute('lang', 'pl-PL');
    expect(item).toHaveTextContent(en['proofs.field.addressEncrypted']);
    expect(item).toHaveTextContent(en['proofs.ending.anonymized']);
    expect(screen.getByRole('status')).toHaveTextContent('Proofs found: 1');
    expect(window.location.href).not.toContain('ada');
  });

  it('says which kind a proof is, and shows a newsletter consent with its type and confirmation', async () => {
    lookup.mockResolvedValue(found({ proofs: [PROOF, NEWSLETTER_PROOF] }));
    await search();
    const [account, newsletter] = await screen.findAllByRole('listitem');
    expect(account).toHaveTextContent(en['proofs.kind.account']);
    expect(account).not.toHaveTextContent(en['proofs.field.confirmed']);
    expect(within(newsletter!).getByRole('heading', { name: 'marketing_email' })).toBeInTheDocument();
    expect(newsletter).toHaveTextContent(en['proofs.kind.newsletter']);
    expect(newsletter).toHaveTextContent(en['proofs.type.marketing']);
    expect(newsletter).toHaveTextContent(en['proofs.field.confirmed']);
    expect(newsletter).toHaveTextContent(en['proofs.source.cmsBlock']);
    expect(newsletter).toHaveTextContent(en['proofs.ending.subscriberDeleted']);
    expect(within(newsletter!).getByText(NEWSLETTER_PROOF.text)).toHaveAttribute('lang', 'pl-PL');
    expect(screen.getByRole('status')).toHaveTextContent('Proofs found: 2');
  });

  it('says "not recorded" for a sender, a notice or a policy link the proof does not have', async () => {
    lookup.mockResolvedValue(found({ proofs: [NEWSLETTER_PROOF] }));
    await search();
    const item = await screen.findByRole('listitem');
    for (const field of ['proofs.field.sender', 'proofs.field.notice', 'proofs.field.privacyPolicy'] as const) {
      expect(within(item).getByText(en[field])).toBeInTheDocument();
    }
    // The sender, the notice, the policy link and, here, the sales channel too.
    expect(within(item).getAllByText(en['proofs.field.notRecorded'])).toHaveLength(4);
    expect(within(item).queryByText(en['proofs.field.noneShown'])).toBeNull();
  });

  it('says "none shown" for an account’s notice or policy link that was empty when the consent was given', async () => {
    lookup.mockResolvedValue(found({ proofs: [{ ...PROOF, notice: '', privacyPolicyUrl: '' }] }));
    await search();
    const item = await screen.findByRole('listitem');
    expect(within(item).getAllByText(en['proofs.field.noneShown'])).toHaveLength(2);
    expect(within(item).queryByText(en['proofs.field.notRecorded'])).toBeNull();
  });

  it('finds by the order number, and drops what was typed for the other search', async () => {
    const user = userEvent.setup();
    mount();
    await user.type(await screen.findByRole('textbox', { name: /E-mail address/ }), 'ada@example.com');
    await user.click(screen.getByRole('radio', { name: en['proofs.search.byOrder'] }));
    const field = screen.getByRole('textbox', { name: /Order number/ });
    expect(field).toHaveValue('');
    await user.type(field, 'ORD-7');
    await user.selectOptions(screen.getByRole('combobox', { name: /Reason/ }), 'legal_claim');
    await user.click(await button());
    expect(lookup).toHaveBeenCalledExactlyOnceWith({ by: 'order', orderNumber: 'ORD-7', reason: 'legal_claim' });
  });

  it('says when nothing was found, and when the answer may be incomplete', async () => {
    lookup.mockResolvedValue(found({ proofs: [], unreadable: 3, withoutAddress: 2 }));
    await search();
    expect(await screen.findByText(en['proofs.results.none'])).toBeInTheDocument();
    expect(screen.getByText(en['proofs.results.unreadable'].replace('{count}', '3'))).toBeInTheDocument();
    expect(screen.getByText(en['proofs.results.withoutAddress'].replace('{count}', '2'))).toBeInTheDocument();
  });

  it('says that a search failed, and keeps what was typed', async () => {
    lookup.mockRejectedValue(new Error('network'));
    await search();
    expect(await screen.findByRole('alert')).toHaveTextContent(en['proofs.error.search']);
    expect(screen.getByRole('textbox', { name: /E-mail address/ })).toHaveValue('ada@example.com');
  });

  it.each([
    [{ byAddress: false, byOrder: true }, 'proofs.search.noKey', /Order number/],
    [{ byAddress: true, byOrder: false }, 'proofs.search.noOrders', /E-mail address/],
  ] as const)('offers the one search there is, and says why the other is not (%o)', async (options, reason, field) => {
    searchOptions.mockResolvedValue(options);
    mount();
    expect(await screen.findByText(en[reason])).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: field })).toBeInTheDocument();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('offers no form when neither search is available', async () => {
    searchOptions.mockResolvedValue({ byAddress: false, byOrder: false });
    mount();
    expect(await screen.findByText(en['proofs.search.none'])).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en['proofs.search.submit'] })).toBeNull();
  });
});
