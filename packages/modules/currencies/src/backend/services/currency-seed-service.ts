import type { CurrencySeedPort, CurrencySeedRow } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * The seeding face of `currencies` (feature 077, D-87 drain).
 *
 * `dictionaries` owns the catalogue — it exists so that
 * `countries.default_currency_code` is satisfiable on a fresh install — and
 * this module owns the table. Before this port the reconciler wrote the table
 * directly, with an `insert into "currencies"` that named another module's
 * table in a string no import-level check can see.
 *
 * Raw SQL on **this module's own** table, deliberately, and the same shape
 * `blog`'s default-category seed uses: a boot seed that went through the admin
 * write path would record 53 audit rows for something no operator did.
 */
export class CurrencySeedService implements CurrencySeedPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async ensureSeeded(rows: readonly CurrencySeedRow[]): Promise<number> {
    const em = this.emFactory();
    const existing = (await em.execute('select "code" from "currencies"')) as Array<{
      code: string;
    }>;
    const present = new Set(existing.map((row) => row.code));

    const missing: CurrencySeedRow[] = [];
    for (const row of rows) {
      if (present.has(row.code)) continue;
      present.add(row.code);
      missing.push(row);
    }
    if (missing.length === 0) return 0;

    // One statement for the whole catalogue, and `on conflict do nothing` on
    // top of the filter above — the shape of `languages`' `ensureSeeded`. The
    // filter keeps a settled boot to a single `select`; the conflict clause is
    // what makes two backends booting side by side safe (issue #2130): the API
    // and the worker both read "missing", both insert, and without it the
    // slower one dies on the primary key and aborts its boot. `returning`
    // counts what this call inserted, not what it proposed. The rows go in
    // code order, so two concurrent statements wait on each other's keys in the
    // same order rather than deadlocking.
    //
    // The rows travel as one JSON parameter, so the statement stays a literal
    // `check:command-coverage` can read as a write to `currencies`.
    //
    // command-coverage-ignore: idempotent lifecycle reconciler/seed — a system-
    // owned insert of shipped reference data with no actor behind it. It runs
    // at boot, inserts only codes that are absent and never touches a row an
    // operator has edited, so there is nothing to audit and nothing to undo.
    const inserted = (await em.execute(
      `insert into "currencies"
         ("code","label","symbol","symbol_position","decimal_places",
          "is_default","is_active","sort_order","created_at","updated_at")
       select t."code", t."label", t."symbol", t."symbolPosition", t."decimalPlaces",
              false, true, 0, now(), now()
         from jsonb_to_recordset(?::jsonb)
           as t("code" text, "label" text, "symbol" text, "symbolPosition" text,
                "decimalPlaces" int)
       on conflict ("code") do nothing
       returning "code"`,
      [
        JSON.stringify(
          [...missing]
            .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
            .map((row) => ({
              code: row.code,
              label: row.label,
              symbol: row.symbol,
              symbolPosition: row.symbolPosition ?? 'suffix',
              decimalPlaces: row.decimalPlaces ?? 2,
            })),
        ),
      ],
    )) as Array<{ code: string }>;
    return inserted.length;
  }
}
