import {
  foldDiacritics,
  type TaskContextDescription,
  type TaskContextDescriptor,
  type TaskContextFilterLookupQuery,
  type TaskContextOption,
} from '@endora-commerce/contracts';
import type { TaskContextRegistry } from './task-context-registry.js';
import type { TaskVisibility } from './task-visibility.js';

/** How many contexts the picker offers for one search. */
export const CONTEXT_LOOKUP_LIMIT = 20;

/** How many contexts one `describe` call is asked about. */
const DESCRIBE_BATCH = 200;

function folded(text: string): string {
  return foldDiacritics(text).toLowerCase();
}

function option(contextType: string, id: string, description: TaskContextDescription): TaskContextOption {
  return {
    contextType,
    id,
    label: description.label,
    groups: [...description.groups].map(([groupId, label]) => ({ id: groupId, label })),
  };
}

/** The contexts among `ids` whose label holds `wanted` (folded; empty for all), by label. */
async function matching(descriptor: TaskContextDescriptor, ids: readonly string[], wanted: string): Promise<TaskContextOption[]> {
  const found: TaskContextOption[] = [];
  for (let start = 0; start < ids.length; start += DESCRIBE_BATCH) {
    for (const [id, description] of await descriptor.describe(ids.slice(start, start + DESCRIBE_BATCH))) {
      if (wanted === '' || folded(description.label).includes(wanted)) found.push(option(descriptor.contextType, id, description));
    }
  }
  return found.sort(byLabel);
}

function byLabel(a: TaskContextOption, b: TaskContextOption): number {
  return a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
}

/**
 * `GET /tasks/lookups/contexts?q=` — the Project/Stage picker
 * (`specs/165-task-management/` User Story 6 scenario 3, research R-16;
 * `contracts/admin-api.md` §3): every context of every present owner that the
 * caller may see **and may put a Task into** (`canChangeTasks`), whose label
 * holds `q`, by label, at most {@link CONTEXT_LOOKUP_LIMIT}, each with its
 * groups (a Project's Stages) in the owner's order.
 *
 * `tasks` names no owner: each is asked through the descriptor it registered,
 * and an owner that is off is not asked at all (the registry's fail-closed
 * enumeration).
 *
 * A descriptor that publishes `search` answers the page itself (issue #504):
 * one call per search, asked for no more than the page still lacks and only
 * for contexts the caller may change, so the cost is bounded by
 * {@link CONTEXT_LOOKUP_LIMIT} — never by how many contexts the caller may
 * see. Without it the label is matched here over what `describe` answers for
 * every context the caller may see, which is linear in that number.
 */
export async function lookupContexts(registry: TaskContextRegistry, q: string | undefined): Promise<TaskContextOption[]> {
  const wanted = folded((q ?? '').trim());
  const out: TaskContextOption[] = [];
  for (const descriptor of registry.present()) {
    if (descriptor.search) {
      const hits = await descriptor.search({
        q: (q ?? '').trim(),
        limit: CONTEXT_LOOKUP_LIMIT - out.length,
        changeableOnly: true,
      });
      const page = hits
        .slice(0, CONTEXT_LOOKUP_LIMIT - out.length)
        .map(({ id, description }) => option(descriptor.contextType, id, description));
      page.sort(byLabel);
      out.push(...page);
      if (out.length >= CONTEXT_LOOKUP_LIMIT) break;
      continue;
    }
    const found = await matching(descriptor, await descriptor.allVisibleContextIds(), wanted);
    // Asked a page at a time, and only until the answer is full.
    for (let start = 0; start < found.length && out.length < CONTEXT_LOOKUP_LIMIT; start += CONTEXT_LOOKUP_LIMIT) {
      const page = found.slice(start, start + CONTEXT_LOOKUP_LIMIT);
      const allowed = await Promise.all(page.map((option) => descriptor.canChangeTasks(option.id)));
      out.push(...page.filter((_, index) => allowed[index]));
    }
    if (out.length >= CONTEXT_LOOKUP_LIMIT) break;
  }
  return out.slice(0, CONTEXT_LOOKUP_LIMIT);
}

/**
 * `GET /tasks/lookups/context-filters` — the contexts the Tasks list may be
 * filtered by (issue #502), for a reader: at most {@link CONTEXT_LOOKUP_LIMIT}
 * by label, or the one asked for by id.
 *
 * Who may be told of a context is not decided here but by `TaskVisibility`, the
 * list's own rule: a search answers only from the ids the list's pre-filter
 * would let through, an id is asked of `canSeeContext`. So the picker never
 * names a record whose Tasks the list hides, and an owner that is off is not asked.
 */
export async function lookupFilterContexts(
  registry: Pick<TaskContextRegistry, 'present' | 'presentFor'>,
  visibility: Pick<TaskVisibility, 'scope' | 'canSeeContext'>,
  query: TaskContextFilterLookupQuery,
): Promise<TaskContextOption[]> {
  const { contextType, contextId } = query;
  if (contextType !== undefined && contextId !== undefined) {
    const descriptor = registry.presentFor(contextType);
    if (!descriptor || !(await visibility.canSeeContext({ contextType, contextId }))) return [];
    return [...(await descriptor.describe([contextId]))].map(([id, description]) => option(contextType, id, description));
  }
  const scope = await visibility.scope();
  // The route's caller is an administrator; the system has no list to filter.
  if (scope.unrestricted) return [];
  const q = (query.q ?? '').trim();
  const out: TaskContextOption[] = [];
  for (const { contextType: type, ids } of scope.contexts) {
    const left = CONTEXT_LOOKUP_LIMIT - out.length;
    const descriptor = registry.presentFor(type);
    if (left === 0) break;
    if (!descriptor || ids.length === 0) continue;
    if (!descriptor.search) {
      out.push(...(await matching(descriptor, ids, folded(q))).slice(0, left));
      continue;
    }
    const visible = new Set(ids);
    const hits = await descriptor.search({ q, limit: left, changeableOnly: false });
    out.push(
      ...hits
        .filter((hit) => visible.has(hit.id))
        .slice(0, left)
        .map((hit) => option(type, hit.id, hit.description))
        .sort(byLabel),
    );
  }
  return out;
}
