/**
 * `specs/199-quote-request-parties/` T044 — the answer the *Create quote request* screen reads for
 * the branch's payers and contacts (`GET /api/v1/admin/quote-requests/party-candidates`), for the
 * screen's tests that are not about the parties. The screen sends nothing until it has read them,
 * so these fixtures answer the branch as its own (preset) payer and the given customers of that
 * branch as eligible contacts.
 */

import { expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/** A customer row as the screen's tests already describe it. */
export interface FixtureCustomer {
  id: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  organizationId: string | null;
  organizationName?: string | null;
}

const PATH = /^\/api\/v1\/admin\/quote-requests\/party-candidates\?(.*)$/;

/**
 * The party-candidates answer for `path`, or `null` when `path` is another read. Customer ids must
 * be uuid-shaped: the screen reads the answer through the contract's schema.
 */
export function partyCandidatesAnswer(path: string, customers: readonly FixtureCustomer[]): Promise<unknown> | null {
  const match = PATH.exec(path);
  if (!match) return null;
  const organizationId = new URLSearchParams(match[1]).get('organizationId') ?? '';
  const own = customers.filter((c) => c.organizationId === organizationId);
  const name = own[0]?.organizationName ?? 'Branch';
  return Promise.resolve({
    data: {
      branch: { organizationId, name, taxId: null, isRoot: true },
      root: null,
      candidates: [{ organizationId, name, taxId: null, kind: 'self', address: null }],
      preset: organizationId,
      contacts: own.map((c) => ({
        customerAccountId: c.id,
        name: [c.firstName, c.lastName].filter((part) => part && part.trim() !== '').join(' ') || null,
        email: c.email,
        organizationId,
        role: 'branch',
        eligibility: 'eligible',
      })),
    },
  });
}

/**
 * The `GET /api/v1/admin/quote-requests/branch-search` answer for `path`: every Organization of
 * `customers` whose name contains the query, each its own head office. `null` for another read.
 */
export function branchSearchAnswer(path: string, customers: readonly FixtureCustomer[]): Promise<unknown> | null {
  const match = /^\/api\/v1\/admin\/quote-requests\/branch-search\?(.*)$/.exec(path);
  if (!match) return null;
  const query = (new URLSearchParams(match[1]).get('q') ?? '').toLowerCase();
  const seen = new Map<string, string>();
  for (const c of customers) {
    if (c.organizationId && c.organizationName && !seen.has(c.organizationId)) seen.set(c.organizationId, c.organizationName);
  }
  const items = [...seen]
    .filter(([, name]) => name.toLowerCase().includes(query))
    .map(([organizationId, name]) => ({
      organizationId,
      name,
      taxId: null,
      depth: 0,
      isRoot: true,
      root: { organizationId, name, taxId: null },
    }));
  return Promise.resolve({ data: { items } });
}

/**
 * Chooses the branch through the screen's branch search (`organizationName`), then the contact
 * (`customerId`) in its contact select — what choosing "the customer" is since spec 199.
 */
export async function chooseBranchAndContact(
  organizationName: string,
  customerId: string,
  user: { click: typeof userEvent.click; type: typeof userEvent.type; clear: typeof userEvent.clear; selectOptions: typeof userEvent.selectOptions } = userEvent,
): Promise<void> {
  const search = document.getElementById('organizationId');
  if (search === null) throw new Error('No branch search on the screen');
  await user.click(search);
  await user.clear(search);
  await user.type(search, organizationName.slice(0, 3));
  await user.click(await screen.findByRole('option', { name: new RegExp(organizationName) }));
  await waitFor(() => expect(document.getElementById('customerAccountId')).not.toBeNull());
  const contact = document.getElementById('customerAccountId') as HTMLSelectElement;
  await user.selectOptions(contact, customerId);
  await waitFor(() => expect((document.getElementById('customerAccountId') as HTMLSelectElement).value).toBe(customerId));
}

/** Waits until the contact select shows `customerId` (the screen opened with a customer). */
export async function waitForContact(customerId: string): Promise<void> {
  await waitFor(() => expect((document.getElementById('customerAccountId') as HTMLSelectElement | null)?.value).toBe(customerId));
}
