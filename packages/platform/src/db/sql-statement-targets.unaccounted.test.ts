import { describe, expect, it } from 'vitest';
import { refusalFor } from './module-write-guard.js';
import { unaccountedStatement } from './sql-statement-targets.js';

/** Issue #3915 — what a caller that refuses the unreadable must hear about. */
describe('unaccountedStatement', () => {
  it.each([
    'select "id" from "forms" where "x" = \'delete from y\' for update skip locked',
    'select 1 for no key update of "f"',
    '(select 1) union (select 2)',
    'select "update", "insert" from "t"',
    'update "forms" as "f" set "a" = 1 where "b" in (select 1)',
    'insert into "t" ("a") values (1) on conflict ("a") do update set "a" = 2 returning "a"',
    'with "gone" as (delete from "t" returning "id") select count(*) from "gone"',
    'truncate "a", "b"; set local lock_timeout = \'1s\'',
    'savepoint "x"',
    '-- a comment\n',
  ])('accounts for %s', (sql) => expect(unaccountedStatement(sql)).toBeNull());

  it.each([
    'call erase_all()',
    "do $$ begin perform 1; end $$",
    'copy "t" from stdin',
    'grant all on "t" to public',
    'refresh materialized view "v"',
    'explain analyze select 1',
    'select "a" into "t" from "b"',
    'select 1; vacuum "t"',
    'with "x" as (update "t" "a" "b" set "c" = 1) select 1',
  ])('names %s', (sql) => expect(unaccountedStatement(sql)).not.toBeNull());
});

/** The rest of the write guard needs a database: `erasure-pass-write-guard.test.ts` in the backend. */
it('the write guard refuses a truncate, a new table and a merge by a module that owns no table', () => {
  expect(refusalFor('widgets', 'truncate "orders", "carts"')).toMatchObject({ moduleId: 'widgets', table: 'orders', verb: 'truncate' });
  expect(refusalFor('widgets', 'create table "copy" ("id" int)')).toMatchObject({ table: 'copy', verb: 'create' });
  expect(refusalFor('widgets', 'merge into "orders" using "x" on true when matched then do nothing')).toMatchObject({ table: 'orders' });
  expect(refusalFor('widgets', 'select 1')).toBeNull();
});
