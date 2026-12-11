import { describe, expect, it, vi } from 'vitest';
import { followQuoteProject, type CrmProjectLinks } from './crm-project-links.js';

function links(state: { project: string | null; link: { projectId: string; linkId: string } | null; present?: boolean }) {
  return {
    isPresent: () => state.present ?? true,
    projectOfQuote: vi.fn(async () => state.project),
    linkOfOpportunity: vi.fn(async () => state.link),
    linkOpportunity: vi.fn(async () => undefined),
    unlink: vi.fn(async () => undefined),
  } satisfies CrmProjectLinks;
}
const pair = { quoteRequestId: 'q', opportunityId: 'o' };

/** `specs/209-quote-led-crm/` T041 (research R-08) — the Opportunity follows its quote's Project. */
describe('followQuoteProject', () => {
  it('links the Opportunity to the quote’s Project', async () => {
    const l = links({ project: 'p', link: null });
    expect(await followQuoteProject(l, pair)).toBe('linked');
    expect(l.linkOpportunity).toHaveBeenCalledWith('p', 'o');
  });

  it('unlinks it when the quote left its Project', async () => {
    const l = links({ project: null, link: { projectId: 'p', linkId: 'l' } });
    expect(await followQuoteProject(l, pair)).toBe('unlinked');
    expect(l.unlink).toHaveBeenCalledWith('p', 'l');
  });

  it('moves it with the quote, and leaves it where the quote is', async () => {
    const moved = links({ project: 'p2', link: { projectId: 'p1', linkId: 'l' } });
    expect(await followQuoteProject(moved, pair)).toBe('moved');
    expect(moved.unlink).toHaveBeenCalledWith('p1', 'l');
    expect(moved.linkOpportunity).toHaveBeenCalledWith('p2', 'o');
    const same = links({ project: 'p', link: { projectId: 'p', linkId: 'l' } });
    expect(await followQuoteProject(same, pair)).toBe('unchanged');
    expect(same.linkOpportunity).not.toHaveBeenCalled();
  });

  it('does nothing with projects off', async () => {
    const l = links({ project: 'p', link: null, present: false });
    expect(await followQuoteProject(l, pair)).toBe('unchanged');
    expect(l.projectOfQuote).not.toHaveBeenCalled();
  });
});
