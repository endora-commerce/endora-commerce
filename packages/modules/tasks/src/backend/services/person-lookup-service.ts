import {
  foldDiacritics,
  type AdminUserReadPort,
  type AdminUserRecord,
  type TaskPerson,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { taskVisibilitySql, uuidArray, type TaskVisibility } from './task-visibility.js';

/** How many people one answer names. */
export const PERSON_LOOKUP_LIMIT = 20;

export interface TaskPersonLookupServiceDeps {
  emFactory: () => EntityManager;
  visibility: Pick<TaskVisibility, 'scope'>;
  adminUsers: Pick<AdminUserReadPort, 'findByIds' | 'listAll'>;
  /** A sentence of this module's bundle in the reader's language. */
  translate: (key: string, language: TranslationLanguage) => Promise<string>;
}

/**
 * `GET /tasks/lookups/people` — whom the Tasks list may be filtered by (issue
 * #502): the assignees and Creators of the Tasks the caller may see, so the
 * answer tells nobody anything the list does not. Somebody deactivated since is
 * among them, because their Tasks are still listed.
 *
 * It answers an id and a display name and **never an e-mail address**: the
 * search does not look at one, and a person without a name gets a neutral label
 * where the other lookups fall back to the address. Hence a route of its own
 * beside `mentionable`, which answers who may be mentioned, by address too.
 */
export class TaskPersonLookupService {
  constructor(private readonly deps: TaskPersonLookupServiceDeps) {}

  /** By name, at most {@link PERSON_LOOKUP_LIMIT}; with `id`, those people — one nobody is, or not among them, is left out. */
  async people(
    query: { q?: string | undefined; id?: readonly string[] | undefined },
    language: TranslationLanguage,
  ): Promise<TaskPerson[]> {
    const needle = foldDiacritics(query.q ?? '').trim().toLowerCase();
    const admins = query.id !== undefined ? await this.deps.adminUsers.findByIds(query.id) : await this.deps.adminUsers.listAll();
    const named = admins
      .map((admin) => ({ id: admin.id, name: displayName(admin) }))
      .filter((person) => needle === '' || foldDiacritics(person.name).toLowerCase().includes(needle));
    const onTasks = await this.#onVisibleTasks(named.map((person) => person.id));
    const found = named.filter((person) => onTasks.has(person.id));
    const unnamed = found.some((person) => person.name === '')
      ? await this.deps.translate('person.unnamed', language)
      : '';
    return found
      .map((person) => ({ id: person.id, name: person.name || unnamed }))
      .sort((a, b) => a.name.localeCompare(b.name, language) || a.id.localeCompare(b.id))
      .slice(0, PERSON_LOOKUP_LIMIT);
  }

  /** Which of `ids` created, or are assigned to, a Task the caller may see — by the list's own pre-filter. */
  async #onVisibleTasks(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const visible = taskVisibilitySql(await this.deps.visibility.scope(), 't');
    const condition = visible ? `where ${visible.sql}` : '';
    const params = visible?.params ?? [];
    const rows = (await this.deps.emFactory().execute(
      `select p."id" from unnest(?::uuid[]) as p("id")
        where p."id" in (select t."created_by_admin_user_id" from "tasks" t ${condition})
           or p."id" in (select a."admin_user_id" from "task_assignees" a join "tasks" t on t."id" = a."task_id" ${condition})`,
      [uuidArray(ids), ...params, ...params],
    )) as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  }
}

function displayName(person: Pick<AdminUserRecord, 'firstName' | 'lastName'>): string {
  return `${person.firstName} ${person.lastName}`.trim();
}
