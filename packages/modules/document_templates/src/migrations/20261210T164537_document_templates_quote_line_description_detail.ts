import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/208-quote-line-editing/` (FR-002 as amended, research R-12) — a stored
 * quote template prints the representative's line description.
 *
 * The quote document type's built-in layout now carries the description in the
 * Line items table's detail row, after the customer's line note. A stored
 * template is a snapshot of the layout it started from, so only a data rewrite
 * reaches it. In every language tree (`content` and every `zones` entry) of
 * every `quote_requests.quote_request` row, a `document_templates.ItemsTable`
 * node bound to the `lines` collection (or to none, which the quote type reads
 * as `lines`) gains the entry
 *
 *   `{ field: 'lineDescription', label: <label>, visibleWhen: { op: 'has_value' } }`
 *
 * right after its `lineNote` entry, or at the end when there is none — **only
 * when its detail row is switched on and has room**:
 *
 * - an entry for `lineDescription` already there → unchanged (a re-run, or an
 *   operator who added it);
 * - no `detailRow`, or `detailRow.enabled` not `true` → unchanged: the operator
 *   turned the row off, or never had one, and that choice stands;
 * - 8 entries (`ITEMS_TABLE_LIMITS.maxDetailEntries`) → unchanged.
 *
 * The ids of the templates left unchanged for those three reasons are raised as
 * a `NOTICE`, so whoever runs the upgrade can add the entry by hand; the
 * release note says the same.
 *
 * **The label is frozen here**: the built-in layout's own words when this was
 * written, `'Opis'` for a language tree whose tag starts with `pl`, else
 * `'Description'`. A later copy edit of the layout must not change what this
 * migration writes.
 *
 * `version` advances and `updated_at` moves on a changed row only, so an editor
 * holding the old version cannot save over the change unnoticed. A second run
 * changes nothing.
 *
 * **Why this module owns it.** The rows are this module's (`document_templates`
 * creates and writes the table); `quote_requests` owns the field. A migration
 * may not write another module's table (`module-migrations.md` item 4a, R2),
 * so the rewrite sits with the table's owner and names the field itself, as
 * `20261107T110328_document_templates_invoice_seeded_labels.ts` does. A block
 * type and a field path are strings inside a JSONB document, not table
 * references, so no manifest edge follows.
 *
 * `down()` restores nothing: an entry after the upgrade cannot be told apart
 * from one an operator added, and it prints only on a line that has a
 * description.
 */

const ADD = 'add_quote_line_description_document_templates';
const SKIPS = 'skips_quote_line_description_document_templates';
const DOCUMENT_TYPE = 'quote_requests.quote_request';

/** Whether a node is the quote's Line items table (its `collection` absent or `lines`). */
const IS_LINES_TABLE = `coalesce((
  jsonb_typeof(node) = 'object'
  and node ->> 'type' = 'document_templates.ItemsTable'
  and jsonb_typeof(node -> 'props') = 'object'
  and coalesce(node -> 'props' ->> 'collection', 'lines') = 'lines'
), false)`;

/**
 * Whether the table's detail row already names the description. Each test is
 * wrapped in `coalesce(…, false)`: a missing `detailRow` reads as SQL null, and
 * `not null` would hide the table from both the rewrite and the notice.
 */
const HAS_DESCRIPTION = `coalesce((
  jsonb_typeof(node -> 'props' -> 'detailRow' -> 'entries') = 'array'
  and exists (
    select 1 from jsonb_array_elements(node -> 'props' -> 'detailRow' -> 'entries') as e(entry)
     where jsonb_typeof(e.entry) = 'object' and e.entry ->> 'field' = 'lineDescription'
  )
), false)`;

/** Whether the row can take the entry: switched on, an entry list, fewer than 8 entries. */
const HAS_ROOM = `coalesce((
  jsonb_typeof(node -> 'props' -> 'detailRow') = 'object'
  and node -> 'props' -> 'detailRow' -> 'enabled' = 'true'::jsonb
  and jsonb_typeof(node -> 'props' -> 'detailRow' -> 'entries') = 'array'
  and jsonb_array_length(node -> 'props' -> 'detailRow' -> 'entries') < 8
), false)`;

function createAddFunctionSql(): string {
  return `
    create function pg_temp.${ADD}(nodes jsonb, label text) returns jsonb language plpgsql immutable as $$
    declare
      node jsonb;
      entry jsonb;
      added jsonb;
      entries jsonb;
      inserted boolean;
      out jsonb := '[]'::jsonb;
    begin
      if jsonb_typeof(nodes) <> 'array' then
        return nodes;
      end if;
      added := jsonb_build_object('field', 'lineDescription', 'label', label, 'visibleWhen', jsonb_build_object('op', 'has_value'));
      for node in select value from jsonb_array_elements(nodes) loop
        if ${IS_LINES_TABLE} and not (${HAS_DESCRIPTION}) and ${HAS_ROOM} then
          entries := '[]'::jsonb;
          inserted := false;
          for entry in select value from jsonb_array_elements(node -> 'props' -> 'detailRow' -> 'entries') loop
            entries := entries || jsonb_build_array(entry);
            if not inserted and jsonb_typeof(entry) = 'object' and entry ->> 'field' = 'lineNote' then
              entries := entries || jsonb_build_array(added);
              inserted := true;
            end if;
          end loop;
          if not inserted then
            entries := entries || jsonb_build_array(added);
          end if;
          node := jsonb_set(node, array['props', 'detailRow', 'entries'], entries);
        end if;
        out := out || jsonb_build_array(node);
      end loop;
      return out;
    end
    $$;
  `;
}

function createSkipsFunctionSql(): string {
  return `
    create function pg_temp.${SKIPS}(nodes jsonb) returns boolean language sql immutable as $$
      select jsonb_typeof(nodes) = 'array' and exists (
        select 1 from jsonb_array_elements(nodes) as n(node)
         where ${IS_LINES_TABLE} and not (${HAS_DESCRIPTION}) and not (${HAS_ROOM})
      )
    $$;
  `;
}

/** One language tree: its `content`, and each array under `zones`. */
function treeSql(tree: string, label: string): string {
  return `
    case when jsonb_typeof(${tree}) <> 'object' then ${tree} else
      ${tree}
      || case when (${tree} -> 'content') is not null
           then jsonb_build_object('content', pg_temp.${ADD}(${tree} -> 'content', ${label})) else '{}'::jsonb end
      || case when jsonb_typeof(${tree} -> 'zones') = 'object' then jsonb_build_object('zones', (
           select coalesce(jsonb_object_agg(zone.key, pg_temp.${ADD}(zone.value, ${label})), '{}'::jsonb)
             from jsonb_each(${tree} -> 'zones') as zone
         )) else '{}'::jsonb end
    end
  `;
}

/** The ids of the quote templates a table of which keeps no description for want of an on, roomy row. */
function noticeSql(): string {
  return `
    do $$
    declare
      skipped text;
    begin
      select string_agg(t."id"::text, ', ' order by t."id") into skipped
        from "document_templates" t
       where t."document_type" = '${DOCUMENT_TYPE}'
         and jsonb_typeof(t."content" -> 'languages') = 'object'
         and exists (
           select 1 from jsonb_each(t."content" -> 'languages') as lang
            where jsonb_typeof(lang.value) = 'object'
              and (
                pg_temp.${SKIPS}(lang.value -> 'content')
                or (jsonb_typeof(lang.value -> 'zones') = 'object' and exists (
                  select 1 from jsonb_each(lang.value -> 'zones') as zone where pg_temp.${SKIPS}(zone.value)
                ))
              )
         );
      if skipped is not null then
        raise notice 'document_templates: quote template(s) left without the line description (detail row off, absent or full): %', skipped;
      end if;
    end
    $$;
  `;
}

function applySql(): string {
  const label = `case when lang.key like 'pl%' then 'Opis' else 'Description' end`;
  return `
    with rewritten as (
      select t."id",
             jsonb_set(t."content", '{languages}', (
               select coalesce(jsonb_object_agg(lang.key, ${treeSql('lang.value', label)}), '{}'::jsonb)
                 from jsonb_each(t."content" -> 'languages') as lang
             )) as content
        from "document_templates" t
       where t."document_type" = '${DOCUMENT_TYPE}'
         and jsonb_typeof(t."content" -> 'languages') = 'object'
    )
    update "document_templates" d
       set "content" = r.content,
           "version" = d."version" + 1,
           "updated_at" = now()
      from rewritten r
     where d."id" = r."id"
       and d."content" is distinct from r.content;
  `;
}

export class Migration20261210T164537DocumentTemplatesQuoteLineDescriptionDetail extends Migration {
  override async up(): Promise<void> {
    this.addSql(createAddFunctionSql());
    this.addSql(createSkipsFunctionSql());
    this.addSql(noticeSql());
    this.addSql(applySql());
    this.addSql(`drop function pg_temp.${SKIPS}(jsonb);`);
    this.addSql(`drop function pg_temp.${ADD}(jsonb, text);`);
  }

  override async down(): Promise<void> {
    // Nothing to restore — see the header.
  }
}
