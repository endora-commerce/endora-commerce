import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { PROJECT_ACCESS_READERS } from './services/project-access.js';

/**
 * The `ProjectAccess` seam (`specs/163-projects-and-tasks/research.md` R-2).
 *
 * Every Project-owned entity is `@RuleScoped`, and **no ORM filter backs that
 * class**: a forgotten `em.findOne(Project, id)` would hand any `projects:read`
 * holder a Project out of their Organization reach or visibility, and no other
 * test would notice until the route that does it is covered by a cross-tenant
 * case. This file is the guard against the forgotten path: it parses every
 * source under `routes/` and `services/` and fails on any read of a
 * `@RuleScoped` table outside `services/project-access.ts` and the files that
 * file allow-lists, each with its reason, in `PROJECT_ACCESS_READERS`.
 *
 * A read is an entity-manager call naming a rule-scoped class (`find`,
 * `findOne`, `findOneOrFail`, `findAndCount`, `findAll`, `count`,
 * `getReference`, `getRepository`), or SQL text selecting or joining a
 * rule-scoped table. The rule-scoped set is derived from the entity
 * declarations, never written down.
 */

const BACKEND = dirname(fileURLToPath(import.meta.url));
const ACCESS_FILE = 'services/project-access.ts';

const ENTITY_READS = new Set([
  'find',
  'findOne',
  'findOneOrFail',
  'findAndCount',
  'findAll',
  'findByCursor',
  'count',
  'getReference',
  'getRepository',
  'nativeUpdate',
  'nativeDelete',
  'upsert',
  'upsertMany',
  'stream',
  'populate',
]);

/** Every way into SQL the detector cannot read: a statement may be built from anything. */
const RAW_SQL_ENTRIES = new Set(['execute', 'getConnection', 'getKnex', 'raw', 'createQueryBuilder', 'qb']);

/**
 * Files that run SQL but read no rule-scoped table — each with why. The test
 * holds both halves: they do run SQL (no stale entry) and read no rule-scoped
 * table (else they belong in `PROJECT_ACCESS_READERS`).
 */
const SQL_WITHOUT_RULE_SCOPED_TABLES: Readonly<Record<string, string>> = {
  'services/dictionary-service.ts':
    'Project Roles and loss reasons — global dictionaries (`@GlobalEntity`); whether one is in use is asked of ' +
    '`role-service` / `loss-reason-service`.',
  'services/organization-role-history.ts':
    'The names of Organization roles, a global dictionary (`@GlobalEntity`), as a change of role records them — ' +
    'no row of any Project.',
  'services/project-number.ts': 'Draws the next Project number from its sequence — no row of any Project.',
  'services/project-list-view-service.ts':
    "An administrator's saved list views (`@GlobalEntity`, issue #1734): the per-owner advisory lock and the " +
    'name probe of `project_list_saved_views` — no row of any Project.',
  'services/role-locks.ts':
    'Advisory locks keyed by a Role id and the existence check of Project Roles, a global dictionary ' +
    '(`@GlobalEntity`) — no row of any Project (issue #453).',
  'services/template-service.ts': 'Templates and their Stages are global configuration (`@GlobalEntity`).',
  'services/scheduled-work-probe.ts':
    'Answers one bit — does any row exist — over a statement its caller hands in; the Stage-alert store, an allowed ' +
    'reader, is that caller.',
};

/**
 * How many reads of a rule-scoped table each allowed file makes. A change that
 * adds or removes one moves its count here, in the same change, after the read
 * has been checked to compose `visibleProjectSql` or to be keyed by an id
 * `ProjectAccess` handed out.
 */
const RULE_SCOPED_READ_LEDGER: Readonly<Record<string, number>> = {
  'services/analytics-service.ts': 16,
  'services/attachment-service.ts': 5,
  // 12 since issue #1905: `listNotes`, the notes listing of `projectReadPort`, is one statement
  // over `project_comments` joined to `projects p` carrying `visibleProjectSql`, and reads
  // `project_organizations` (the Organization filter and the record's ids) only for that `p`.
  'services/comment-service.ts': 12,
  'services/history-service.ts': 1,
  'services/link-service.ts': 4,
  'services/loss-reason-service.ts': 1,
  'services/move-service.ts': 4,
  // 8, `specs/223-project-value-and-parties/` research R-3: the subscriber's insert and its check on
  // `project_links` and `project_organizations` (3), the probe's row source and the pass's select of due
  // rows (2), the settling every link and unlink of an order runs in its own transaction (1), and the
  // pass's give-up and put-off (2) — all but the check on `project_order_joins` alone. 12 with the unlink's
  // settled `by_hand` row, written under the subscriber's own check (3), and the pass's read of the Organizations
  // of the Project holding the order's quote, keyed by that Project's id, while an Organization merge runs (1).
  'services/order-project-link-service.ts': 12,
  'services/organization-role-service.ts': 1,
  'services/project-access.ts': 18,
  'services/project-asset-references.ts': 5,
  'services/project-audit-references.ts': 1,
  'services/project-read-service.ts': 29,
  // 18 since `specs/223-project-value-and-parties/` FR-028: `organization_role_set` reads and writes
  // the role of one pair of the Project the parent Command loaded through `ProjectAccess` and locked.
  'services/project-service.ts': 18,
  'services/record-project-service.ts': 1,
  'services/role-service.ts': 3,
  // 13 since issue #462: `interruptedClaims` (the probe's row source) and `expire` (its update) read
  // `project_stage_alert_deliveries` alone — the system sweep's own bookkeeping, platform-wide in the
  // scope its worker enters, with no administrator to ask `ProjectAccess` for, like claim/settle/release.
  'services/stage-alert-service.ts': 13,
  'services/stage-service.ts': 4,
  'services/stage-task-service.ts': 12,
  'services/task-context-descriptor.ts': 2,
};

interface RuleScopedEntity {
  className: string;
  tableName: string;
}

function parse(file: string, text = readFileSync(file, 'utf8')): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function decoratorName(decorator: ts.Decorator): string | null {
  const expression = decorator.expression;
  if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) return expression.expression.text;
  if (ts.isIdentifier(expression)) return expression.text;
  return null;
}

/** Every class under `entities/` decorated `@RuleScoped()`, with its table. */
function ruleScopedEntities(): RuleScopedEntity[] {
  const found: RuleScopedEntity[] = [];
  const dir = join(BACKEND, 'entities');
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.entity.ts')).sort()) {
    const source = parse(join(dir, name));
    for (const statement of source.statements) {
      if (!ts.isClassDeclaration(statement) || !statement.name) continue;
      const decorators = ts.getDecorators(statement) ?? [];
      if (!decorators.some((d) => decoratorName(d) === 'RuleScoped')) continue;
      const entity = decorators.find((d) => decoratorName(d) === 'Entity');
      let tableName: string | null = null;
      if (entity && ts.isCallExpression(entity.expression)) {
        const options = entity.expression.arguments[0];
        if (options && ts.isObjectLiteralExpression(options)) {
          for (const property of options.properties) {
            if (
              ts.isPropertyAssignment(property) &&
              ts.isIdentifier(property.name) &&
              property.name.text === 'tableName' &&
              ts.isStringLiteralLike(property.initializer)
            ) {
              tableName = property.initializer.text;
            }
          }
        }
      }
      if (!tableName) throw new Error(`${name}: @RuleScoped class ${statement.name.text} declares no tableName`);
      found.push({ className: statement.name.text, tableName });
    }
  }
  return found;
}

/** The sources the seam scans: `routes/`, `services/`, `workers/`, and the module's root files that touch data. */
function scanned(): string[] {
  return [
    ...sources('routes'),
    ...sources('services'),
    ...sources('workers'),
    'index.ts',
    'admin-search-provider.ts',
  ].sort();
}

/** Every `.ts` source under `dir`, tests excluded, relative to the backend root. */
function sources(dir: string): string[] {
  const root = join(BACKEND, dir);
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sources(join(dir, entry)));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.d.ts')) {
      out.push(relative(BACKEND, path).split(sep).join('/'));
    }
  }
  return out.sort();
}

/**
 * The reads of a rule-scoped table in one source, as `line: what` strings.
 * Exported shape for the detector's own cases below.
 */
function readsIn(source: ts.SourceFile, entities: readonly RuleScopedEntity[]): string[] {
  const classes = new Set(entities.map((e) => e.className));
  const tables = new Set(entities.map((e) => e.tableName));
  const sqlTable = /\b(?:from|join|update|insert\s+into)\s+"?([a-z_]+)"?/gi;
  const found: string[] = [];
  const at = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const first = node.arguments[0];
      if (ENTITY_READS.has(method) && first) {
        const named = ts.isIdentifier(first) ? first.text : ts.isStringLiteralLike(first) ? first.text : null;
        if (named && classes.has(named)) found.push(`${at(node)}: ${method}(${named})`);
      }
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      for (const match of node.text.matchAll(sqlTable)) {
        const table = match[1]!.toLowerCase();
        if (tables.has(table)) found.push(`${at(node)}: SQL reads "${table}"`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The calls into raw SQL in one source, as `line: name` strings. */
function rawSqlIn(source: ts.SourceFile): string[] {
  const found: string[] = [];
  const at = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isIdentifier(callee)
          ? callee.text
          : null;
      if (name && RAW_SQL_ENTRIES.has(name)) found.push(`${at(node)}: ${name}(`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('the ProjectAccess seam (R-2)', () => {
  const entities = ruleScopedEntities();

  it('derives the rule-scoped set from the entity declarations — every Project-owned table of the data model', () => {
    expect(entities.map((e) => e.tableName).sort()).toEqual(
      [
        'project_attachments',
        'project_comments',
        'project_links',
        'project_member_roles',
        'project_members',
        'project_message_reads',
        'project_order_joins',
        'project_organizations',
        'project_references',
        'project_stage_alert_deliveries',
        'project_stage_entries',
        'project_stage_moves',
        'project_stage_tasks',
        'project_stages',
        'project_value_changes',
        'project_viewers',
        'projects',
      ].sort(),
    );
  });

  const allowed = (file: string) => file === ACCESS_FILE || file in PROJECT_ACCESS_READERS;

  it('nothing the module runs reads a rule-scoped table outside ProjectAccess and its allow-list', () => {
    const offenders: string[] = [];
    for (const file of scanned()) {
      if (allowed(file)) continue;
      for (const read of readsIn(parse(join(BACKEND, file)), entities)) offenders.push(`${file}:${read}`);
    }
    expect(offenders, 'read the Project through ProjectAccess (loadVisible / visibleProjectSql)').toEqual([]);
  });

  it('no other file reaches raw SQL at all — a statement built from a variable is not a literal the scan can see', () => {
    const offenders: string[] = [];
    for (const file of scanned()) {
      if (allowed(file) || file in SQL_WITHOUT_RULE_SCOPED_TABLES) continue;
      for (const call of rawSqlIn(parse(join(BACKEND, file)))) offenders.push(`${file}:${call}`);
    }
    expect(offenders, 'run SQL in ProjectAccess or an allowed reader, or name the file with its reason').toEqual([]);
  });

  it('every file that runs SQL without a rule-scoped table exists, says why, runs SQL and reads no such table', () => {
    const all = new Set(scanned());
    for (const [file, reason] of Object.entries(SQL_WITHOUT_RULE_SCOPED_TABLES)) {
      expect(all.has(file), `${file} is listed but is not a scanned source`).toBe(true);
      expect(file in PROJECT_ACCESS_READERS, `${file} is on both lists`).toBe(false);
      expect(reason.trim().length, `${file} is listed without a reason`).toBeGreaterThan(20);
      const source = parse(join(BACKEND, file));
      expect(rawSqlIn(source), `${file} is listed but runs no SQL — remove the entry`).not.toEqual([]);
      expect(readsIn(source, entities), `${file} reads a rule-scoped table — it is a reader, with a reason`).toEqual([]);
    }
  });

  it('every allow-listed file exists, says why, and does read a rule-scoped table — no stale entry', () => {
    const all = new Set(scanned());
    for (const [file, reason] of Object.entries(PROJECT_ACCESS_READERS)) {
      expect(all.has(file), `${file} is allow-listed but is not a scanned source`).toBe(true);
      expect(reason.trim().length, `${file} is allow-listed without a reason`).toBeGreaterThan(20);
      expect(
        readsIn(parse(join(BACKEND, file)), entities),
        `${file} is allow-listed but reads no rule-scoped table — remove the entry`,
      ).not.toEqual([]);
    }
  });

  it('the reads of each allowed file are counted — a new one is a reviewed bump of the ledger', () => {
    const counted: Record<string, number> = {};
    for (const file of [ACCESS_FILE, ...Object.keys(PROJECT_ACCESS_READERS)].sort()) {
      counted[file] = readsIn(parse(join(BACKEND, file)), entities).length;
    }
    expect(counted).toEqual(RULE_SCOPED_READ_LEDGER);
  });

  describe('the detector itself', () => {
    const probe = [{ className: 'Project', tableName: 'projects' }, { className: 'ProjectStage', tableName: 'project_stages' }];
    const check = (text: string) => readsIn(parse('probe.ts', text), probe);

    it('finds an entity-manager read naming a rule-scoped class', () => {
      expect(check(`await em.findOne(Project, { id });`)).toEqual(['1: findOne(Project)']);
      expect(check(`await this.deps.em().find(ProjectStage, {});`)).toEqual(['1: find(ProjectStage)']);
      expect(check(`em.findOneOrFail('Project', id)`)).toEqual(['1: findOneOrFail(Project)']);
      expect(check(`em.getRepository(Project)`)).toEqual(['1: getRepository(Project)']);
    });

    it('finds SQL selecting or joining a rule-scoped table, quoted or not', () => {
      expect(check('execute(`select * from "projects" p where p.id = ?`)')).toEqual(['1: SQL reads "projects"']);
      expect(check(`execute('select 1 from x join project_stages s on true')`)).toEqual(['1: SQL reads "project_stages"']);
      expect(check('execute(`select ${cols} from "project_stages" s`)')).toEqual(['1: SQL reads "project_stages"']);
    });

    it('finds a write that hands rows back, and the entity-manager writes, as reads', () => {
      expect(check('execute(`update "projects" set "title" = ? where "id" = ? returning *`)')).toEqual([
        '1: SQL reads "projects"',
      ]);
      expect(check(`execute('insert into "project_stages" ("id") values (?) returning "id"')`)).toEqual([
        '1: SQL reads "project_stages"',
      ]);
      expect(check(`em.nativeUpdate(Project, { id }, { title }); em.nativeDelete(ProjectStage, {});`)).toEqual([
        '1: nativeUpdate(Project)',
        '1: nativeDelete(ProjectStage)',
      ]);
      expect(check(`em.upsert(Project, row); em.findByCursor(Project, {}); em.stream(ProjectStage)`)).toEqual([
        '1: upsert(Project)',
        '1: findByCursor(Project)',
        '1: stream(ProjectStage)',
      ]);
    });

    it('leaves alone what is not a read of a rule-scoped table', () => {
      expect(check(`em.findOne(ProjectRole, id); em.persist(project); execute('select 1 from "project_roles"');`)).toEqual([]);
      expect(check(`commandBus.run({ action: 'projects.project.update' })`)).toEqual([]);
    });

    it('finds every way into raw SQL, whatever the statement is built from', () => {
      const raw = (text: string) => rawSqlIn(parse('probe.ts', text));
      expect(raw('await em.execute(statement, params);')).toEqual(['1: execute(']);
      expect(raw('em.getConnection().execute(sql)')).toEqual(['1: execute(', '1: getConnection(']);
      expect(raw('em.getKnex().raw(sql); em.createQueryBuilder(Project); em.qb(Project); qb(x)')).toEqual([
        '1: raw(',
        '1: getKnex(',
        '1: createQueryBuilder(',
        '1: qb(',
        '1: qb(',
      ]);
      expect(raw('em.find(ProjectRole, {}); em.persist(x)')).toEqual([]);
    });
  });
});
