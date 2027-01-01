import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { en, renderProjects, summary } from './projects-fixtures';

/**
 * `specs/219-quote-base-document/` T044 (FR-004; research R-10) — the Project panel on a quote based
 * on another one. The quote screen hands the zone `baseQuoteRequestId` only when the reader may read
 * the base. When the quote is in no Project and the base is in one the reader may see, the panel says
 * the link was not copied; when the reader may not see the base's Project, it says nothing, since
 * naming it would disclose a Project.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { get: (...args: unknown[]) => getSpy(...args), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { QuoteRequestProjectPanel } = await import('../../../../packages/modules/projects/src/admin/zones/QuoteRequestProjectPanel');

const QUOTE = '00000000-0000-4000-8000-0000000000b0';
const BASE = '00000000-0000-4000-8000-0000000000a0';
const ofRecord = (id: string): string => `/api/v1/admin/projects/records/quote_request/${id}/project`;
const noProject = (): Promise<unknown> => Promise.resolve({ data: null });
const refused = (status: number) => (): Promise<never> =>
  Promise.reject(new ApiError(status, { error: { code: 'X', message: 'Refused.' } } as never));

let answers: Record<string, () => Promise<unknown>>;

beforeEach(() => {
  getSpy.mockReset();
  answers = {};
  getSpy.mockImplementation((path: string) => (answers[path] ?? (() => Promise.reject(new Error(`unexpected GET ${path}`))))());
});

describe('QuoteRequestProjectPanel — a quote based on another one (spec 219, T044)', () => {
  it('the base in a Project the reader may see, the quote in none: says the link was not copied, naming that Project', async () => {
    answers[ofRecord(QUOTE)] = noProject;
    answers[ofRecord(BASE)] = () => Promise.resolve({ data: summary({ number: 'PRJ-000042' }) });
    renderProjects(<QuoteRequestProjectPanel quoteRequestId={QUOTE} baseQuoteRequestId={BASE} />);
    expect(await screen.findByText(en('panel.baseNotLinked'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'PRJ-000042' })).toBeInTheDocument();
  });

  it('the base’s Project out of the reader’s sight: nothing at all', async () => {
    answers[ofRecord(QUOTE)] = noProject;
    answers[ofRecord(BASE)] = noProject;
    const { container } = renderProjects(<QuoteRequestProjectPanel quoteRequestId={QUOTE} baseQuoteRequestId={BASE} />);
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(ofRecord(BASE)));
    await waitFor(() => expect(container.textContent).toBe(''));
  });

  it('without a base id (no base, or one the reader may not read) the base is never asked about', async () => {
    answers[ofRecord(QUOTE)] = noProject;
    const { container } = renderProjects(<QuoteRequestProjectPanel quoteRequestId={QUOTE} />);
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(ofRecord(QUOTE)));
    expect(getSpy).not.toHaveBeenCalledWith(ofRecord(BASE));
    expect(container.textContent).toBe('');
  });

  it('the quote in its own Project: the usual panel, and no sentence about the base', async () => {
    answers[ofRecord(QUOTE)] = () => Promise.resolve({ data: summary({ number: 'PRJ-000007' }) });
    renderProjects(<QuoteRequestProjectPanel quoteRequestId={QUOTE} baseQuoteRequestId={BASE} />);
    expect(await screen.findByRole('link', { name: 'PRJ-000007' })).toBeInTheDocument();
    expect(screen.queryByText(en('panel.baseNotLinked'))).toBeNull();
    expect(getSpy).not.toHaveBeenCalledWith(ofRecord(BASE));
  });

  it.each([403, 503])('a refused read (%i) shows nothing; another failure is said', async (status) => {
    answers[ofRecord(QUOTE)] = refused(status);
    const { container, unmount } = renderProjects(<QuoteRequestProjectPanel quoteRequestId={QUOTE} />);
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(ofRecord(QUOTE)));
    expect(container.textContent).toBe('');
    unmount();
    answers[ofRecord(QUOTE)] = refused(500);
    renderProjects(<QuoteRequestProjectPanel quoteRequestId={QUOTE} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(en('panel.error'));
  });
});
