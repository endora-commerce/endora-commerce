/**
 * `check:merge-participation` — every persisted reference to a mergeable record
 * is declared by its owner (`specs/192-organization-merge/` FR-045, SC-008,
 * research R-9, `contracts/merge-participation-check.md`).
 *
 * The platform merges two Organizations (or two Projects) by asking every
 * module that holds a reference to the loser to move its own rows. A module
 * that adds such a reference and declares nothing would leave rows pointing at
 * an archived record the day it ships — so the population is derived, never
 * listed: every property of a persisted entity named `organizationId`,
 * `organizationIds`, `*OrganizationId(s)`, or `projectId` / `*ProjectId`
 * outside `projects`, plus whatever a declaration names as polymorphic. Each is
 * held to exactly one `merge.participates` reference of its **own** module.
 *
 * One analysis, two hosts — and here it is three: the coverage itself is
 * `analyseMergeCoverage` in `@endora-commerce/contracts`, which the platform's
 * runtime twin also runs over the ORM's metadata to refuse a merge start while
 * a present module is uncovered. This file adds what a source walk needs: the
 * entity classes and their persisted properties, read from TypeScript source
 * as AST nodes.
 *
 * Findings (exit 1): `undeclared-reference`, `declared-missing-property`,
 * `foreign-declaration`, `double-coverage`, `stale-pending`,
 * `unmapped-side-table`. A walk that read no entity at all is exit 2.
 *
 * A side table (`extends`) on a mergeable host is a reference whatever its key
 * property is called, so every host hands this file the manifests' `extends`
 * too (issue #1984).
 *
 * One advisory, which never moves the exit code (issue #2070):
 * `undeclared-polymorphic-reference`, a `<p>Type` / `<p>Kind` beside a
 * string-typed `<p>Id` / `<p>Key` / `<p>Ref` that no participation of the
 * module names. The population above cannot see a reference held behind a
 * discriminator or as text, and the runtime twin cannot either; only the
 * owner knows what the discriminator's values mean.
 */
import ts from 'typescript';
import {
  RECORD_MERGE_HOST_TYPES,
  analyseMergeCoverage,
  type MergeCoverageFinding,
  type MergeDeclarationWithModule,
  type MergePendingEntry,
  type MergePopulationEntity,
  type MergeSideTable,
} from '@endora-commerce/contracts';

import { manifestPropertyOf, unwrapLiteral } from '../lib/overlay-boundary.js';

export const PREFIX = '[merge-participation]';

/** The decorators that make a class property a persisted column or relation. */
const PERSISTED_DECORATORS = new Set([
  'Property',
  'PrimaryKey',
  'ManyToOne',
  'OneToOne',
  'Enum',
  'Embedded',
  'Formula',
  'SerializedPrimaryKey',
]);

/** A cheap pre-filter: a file that never says `@Entity(` declares no entity. */
export const ENTITY_HINT = /@Entity\s*\(/;

function decoratorName(decorator: ts.Decorator): string | null {
  const expression = decorator.expression;
  if (ts.isCallExpression(expression)) {
    const callee = expression.expression;
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  }
  if (ts.isIdentifier(expression)) return expression.text;
  return null;
}

/** The `const NAME = <literal>` declarations at a file's top level. */
function topLevelConstants(source: ts.SourceFile): ReadonlyMap<string, ts.Expression> {
  const constants = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined) {
        constants.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  return constants;
}

/** What an expression is written as: itself, or the same file's constant it names. */
function writtenAs(node: ts.Expression, constants: ReadonlyMap<string, ts.Expression>, depth = 0): ts.Expression {
  const value = unwrapLiteral(node);
  const named = ts.isIdentifier(value) && depth < 4 ? constants.get(value.text) : undefined;
  return named === undefined ? value : writtenAs(named, constants, depth + 1);
}

function propertyOf(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  return object.properties.find(
    (member): member is ts.PropertyAssignment =>
      ts.isPropertyAssignment(member) &&
      (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
      member.name.text === name,
  )?.initializer;
}

/** One persisted entity class, as a source walk reads it. */
export interface PersistedEntity {
  readonly entity: string;
  readonly properties: string[];
  /** Its table, or absent when `tableName` is not written so this file can read it. */
  readonly table?: string;
  readonly primaryKeys: string[];
}

/** Every `@Entity()` class in one source file, with its persisted property names. */
export function persistedEntitiesFromSource(text: string, file: string): PersistedEntity[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const constants = topLevelConstants(source);
  const out: PersistedEntity[] = [];
  const tableOf = (decorator: ts.Decorator, className: string): string | undefined => {
    const options = ts.isCallExpression(decorator.expression) ? decorator.expression.arguments[0] : undefined;
    if (options === undefined) return snake(className);
    const literal = writtenAs(options, constants);
    if (!ts.isObjectLiteralExpression(literal)) return undefined;
    const name = propertyOf(literal, 'tableName');
    if (name === undefined) return snake(className);
    const value = writtenAs(name, constants);
    return ts.isStringLiteralLike(value) ? value.text : undefined;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      const entityDecorator = (ts.getDecorators(node) ?? []).find((decorator) => decoratorName(decorator) === 'Entity');
      if (entityDecorator !== undefined) {
        const properties: string[] = [];
        const primaryKeys: string[] = [];
        for (const member of node.members) {
          if (!ts.isPropertyDeclaration(member) || member.name === undefined) continue;
          const memberDecorators = ts.getDecorators(member) ?? [];
          if (!memberDecorators.some((decorator) => PERSISTED_DECORATORS.has(decoratorName(decorator) ?? ''))) continue;
          if (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name)) continue;
          properties.push(member.name.text);
          if (memberDecorators.some((decorator) => decoratorName(decorator) === 'PrimaryKey')) primaryKeys.push(member.name.text);
        }
        const table = tableOf(entityDecorator, node.name.text);
        out.push({ entity: node.name.text, properties, ...(table !== undefined ? { table } : {}), primaryKeys });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

// --- a manifest's declarations, read without running it --------------------------

/** What a manifest source says about merges. `null` is written in a form this file cannot read. */
export interface ManifestMergeDeclarations {
  /** `merge.participates`; `[]` when the manifest has none. */
  readonly participations: readonly Omit<MergeDeclarationWithModule, 'moduleId'>[] | null;
  /** `extends`; `[]` when the manifest has none. */
  readonly sideTables: readonly Omit<MergeSideTable, 'moduleId'>[] | null;
}

/**
 * A manifest's `merge.participates` and `extends`, read as literal AST nodes
 * from its source or its emitted JavaScript. A name is followed to a constant
 * of the same file and no further: a declaration written any other way is
 * `null`, never a guess.
 */
export function mergeDeclarationsFromManifest(text: string, file: string): ManifestMergeDeclarations {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const constants = topLevelConstants(source);
  const as = (node: ts.Expression | undefined): ts.Expression | undefined =>
    node === undefined ? undefined : writtenAs(node, constants);
  const literal = (node: ts.Expression | undefined): string | null => {
    const value = as(node);
    return value !== undefined && ts.isStringLiteralLike(value) ? value.text : null;
  };
  const objects = (node: ts.Expression | undefined): ts.ObjectLiteralExpression[] | null => {
    const list = as(node);
    if (list === undefined || !ts.isArrayLiteralExpression(list)) return null;
    const elements = list.elements.map((element) => as(element)!);
    return elements.every(ts.isObjectLiteralExpression) ? (elements as ts.ObjectLiteralExpression[]) : null;
  };

  const readParticipations = (node: ts.Expression): ManifestMergeDeclarations['participations'] => {
    const out: Omit<MergeDeclarationWithModule, 'moduleId'>[] = [];
    for (const element of objects(node) ?? [null]) {
      const host = element && literal(propertyOf(element, 'host'));
      const key = element && literal(propertyOf(element, 'key'));
      const written = element && objects(propertyOf(element, 'references'));
      if (!element || !host || !key || !written) return null;
      const references: MergeDeclarationWithModule['references'][number][] = [];
      for (const reference of written) {
        const entity = literal(propertyOf(reference, 'entity'));
        const property = literal(propertyOf(reference, 'property'));
        const disposition = literal(propertyOf(reference, 'disposition'));
        if (entity === null || property === null || disposition === null) return null;
        let polymorphic: { discriminator: string; value: string } | undefined;
        const behind = as(propertyOf(reference, 'polymorphic'));
        if (behind !== undefined) {
          const discriminator = ts.isObjectLiteralExpression(behind) ? literal(propertyOf(behind, 'discriminator')) : null;
          const value = ts.isObjectLiteralExpression(behind) ? literal(propertyOf(behind, 'value')) : null;
          if (discriminator === null || value === null) return null;
          polymorphic = { discriminator, value };
        }
        references.push({
          entity,
          property,
          disposition: disposition as MergeDeclarationWithModule['references'][number]['disposition'],
          ...(polymorphic !== undefined ? { polymorphic } : {}),
        });
      }
      const phase = literal(propertyOf(element, 'phase'));
      out.push({
        host: host as MergeDeclarationWithModule['host'],
        key,
        ...(phase !== null ? { phase: phase as NonNullable<MergeDeclarationWithModule['phase']> } : {}),
        references,
      });
    }
    return out;
  };

  let participations: ManifestMergeDeclarations['participations'] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const written = propertyOf(node, 'merge');
      const merge = as(written);
      if (merge !== undefined && ts.isObjectLiteralExpression(merge)) {
        const participates = propertyOf(merge, 'participates');
        if (participates !== undefined) {
          const read = readParticipations(participates);
          participations = read === null || participations === null ? null : [...participations, ...read];
          return;
        }
      }
    }
    node.forEachChild(visit);
  };
  source.forEachChild(visit);

  let sideTables: ManifestMergeDeclarations['sideTables'] = [];
  const extended = manifestPropertyOf(text, file, 'extends');
  if (extended !== null) {
    // A constant of the file is looked up by name: the two reads parse the file apart.
    const list = objects(extended)?.map((entry) => ({
      entity: literal(propertyOf(entry, 'entity')),
      table: literal(propertyOf(entry, 'table')),
    }));
    sideTables =
      list === undefined || list.some((entry) => entry.entity === null || entry.table === null)
        ? null
        : (list as { entity: string; table: string }[]);
  }
  return { participations, sideTables };
}

// --- FR-047: a reference set outside an ORM flush ------------------------------

/** One entity's table and the column of each persisted property, read from its decorators. */
export interface EntityTable {
  readonly entity: string;
  readonly table: string;
  readonly columns: Readonly<Record<string, string>>;
}

const snake = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

function objectLiteralString(node: ts.Expression | undefined, key: string): string | undefined {
  if (node === undefined || !ts.isObjectLiteralExpression(node)) return undefined;
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const name = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined;
    if (name === key && ts.isStringLiteralLike(property.initializer)) return property.initializer.text;
  }
  return undefined;
}

/**
 * Every `@Entity()` class with its table (`tableName`, else the class name in
 * snake case) and its persisted properties' columns (`fieldName`, else the
 * property in snake case — the ORM's underscore naming).
 */
export function entityTablesFromSource(text: string, file: string): EntityTable[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out: EntityTable[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      const entityDecorator = (ts.getDecorators(node) ?? []).find((decorator) => decoratorName(decorator) === 'Entity');
      if (entityDecorator !== undefined) {
        const call = ts.isCallExpression(entityDecorator.expression) ? entityDecorator.expression : undefined;
        const table = objectLiteralString(call?.arguments[0], 'tableName') ?? snake(node.name.text);
        const columns: Record<string, string> = {};
        for (const member of node.members) {
          if (!ts.isPropertyDeclaration(member) || member.name === undefined) continue;
          const decorator = (ts.getDecorators(member) ?? []).find((d) => PERSISTED_DECORATORS.has(decoratorName(d) ?? ''));
          if (decorator === undefined) continue;
          if (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name)) continue;
          const options = ts.isCallExpression(decorator.expression) ? decorator.expression.arguments[0] : undefined;
          columns[member.name.text] = objectLiteralString(options, 'fieldName') ?? snake(member.name.text);
        }
        out.push({ entity: node.name.text, table, columns });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

export interface ReferenceWriteFinding {
  readonly kind: 'unguarded-reference-write';
  readonly moduleId: string;
  readonly entity: string;
  readonly property: string;
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export interface ReferenceWriteInput {
  /** Every entity's table, attributed to its module. */
  readonly tables: readonly (EntityTable & { readonly moduleId: string })[];
  readonly declarations: readonly MergeDeclarationWithModule[];
  /** Every non-test source file, attributed to its module. */
  readonly files: readonly { readonly file: string; readonly moduleId: string; readonly text: string }[];
}

/** The merge's own writes: its commands and participants, which run inside the merge's scope. */
const MERGE_CODE = /(^|\/)merge\/|merge[^/]*\.ts$|\/migrations\//;
const GUARD_CALL = /\b(?:assertMergeWritable|mergeWriteRefusal)\s*\(/;
const NATIVE_DATA_ARGUMENT: Readonly<Record<string, number>> = {
  nativeUpdate: 2,
  nativeInsert: 1,
  insert: 1,
  insertMany: 1,
  upsert: 1,
  upsertMany: 1,
};

/** Does `node` (a write's data argument) set `property`? Anything but a literal might, so it counts. */
function dataSets(node: ts.Expression | undefined, property: string): boolean {
  if (node === undefined) return false;
  if (ts.isArrayLiteralExpression(node)) return node.elements.some((element) => dataSets(element as ts.Expression, property));
  if (!ts.isObjectLiteralExpression(node)) return true;
  return node.properties.some((member) => {
    if (ts.isSpreadAssignment(member)) return true;
    const name = member.name;
    return name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === property;
  });
}

/**
 * FR-047 — every site that sets a declared (not `kept`) reference outside an
 * ORM flush: a SQL `insert into "<table>" (…)` naming its column, an
 * `update "<table>" set …` naming it before `where`, and a `native*`,
 * `insert*` or `upsert*` call on the entity whose data sets it. Each is a
 * finding unless the participation declares `freeze: 'guarded'` **and** the
 * file asks the freeze — `assertMergeWritable`, or `mergeWriteRefusal` where a
 * site skips the write rather than refuse it. The merge's own code is exempt: it runs
 * inside the merge's scope and moves rows to the survivor.
 */
export function referenceWriteFindings(input: ReferenceWriteInput): ReferenceWriteFinding[] {
  const findings: ReferenceWriteFinding[] = [];
  const tableOf = new Map(input.tables.map((table) => [`${table.moduleId}:${table.entity}`, table]));
  for (const declaration of input.declarations) {
    const guarded = declaration.freeze === 'guarded';
    for (const reference of declaration.references) {
      if (reference.disposition === 'kept') continue;
      const table = tableOf.get(`${declaration.moduleId}:${reference.entity}`);
      const column = table?.columns[reference.property];
      if (table === undefined || column === undefined) continue;
      for (const { file, moduleId, text } of input.files) {
        if (moduleId !== declaration.moduleId || MERGE_CODE.test(file)) continue;
        if (guarded && GUARD_CALL.test(text)) continue;
        const lines = new Set<number>();
        const lineAt = (offset: number): number => text.slice(0, offset).split('\n').length;
        const quoted = `"${column}"`;
        for (const match of text.matchAll(new RegExp(`insert\\s+into\\s+"${table.table}"\\s*\\(([^)]*)\\)`, 'gi'))) {
          if (match[1]!.includes(quoted)) lines.add(lineAt(match.index!));
        }
        for (const match of text.matchAll(new RegExp(`update\\s+"${table.table}"(?:\\s+(?:as\\s+)?"?\\w+"?)?\\s+set\\b([\\s\\S]*?)(?:\\bwhere\\b|\\bfrom\\b|\\breturning\\b|\`|$)`, 'gi'))) {
          if (match[1]!.includes(quoted)) lines.add(lineAt(match.index!));
        }
        if (text.includes(reference.entity)) {
          const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
          const visit = (node: ts.Node): void => {
            if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
              const index = NATIVE_DATA_ARGUMENT[node.expression.name.text];
              const target = node.arguments[0];
              if (
                index !== undefined &&
                target !== undefined &&
                ts.isIdentifier(target) &&
                target.text === reference.entity &&
                dataSets(node.arguments[index], reference.property)
              ) {
                lines.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
              }
            }
            ts.forEachChild(node, visit);
          };
          visit(source);
        }
        for (const line of [...lines].sort((a, b) => a - b)) {
          findings.push({
            kind: 'unguarded-reference-write',
            moduleId: declaration.moduleId,
            entity: reference.entity,
            property: reference.property,
            file,
            line,
            message:
              `${file}:${line} sets ${reference.entity}.${reference.property} outside an ORM flush, which the platform's merge ` +
              `freeze cannot see (FR-047). Declare the participation "${declaration.key}" with freeze: 'guarded' and call ` +
              `assertMergeWritable('${declaration.host}', …) before the write, in this file.`,
          });
        }
      }
    }
  }
  return findings;
}

export interface MergeParticipationInput {
  /** Every persisted entity read, attributed to its module (`core` for the platform). */
  readonly population: readonly MergePopulationEntity[];
  readonly declarations: readonly MergeDeclarationWithModule[];
  /** The repository's pending ledger; a package host passes none. */
  readonly pending?: readonly MergePendingEntry[];
  /** Every manifest's `extends`, with its module. */
  readonly sideTables?: readonly MergeSideTable[];
}

export interface MergeParticipationResult {
  readonly findings: readonly MergeCoverageFinding[];
  /** Entity classes read. */
  readonly entities: number;
  /** Host references read (the population this rule judges). */
  readonly sites: number;
}

export function checkMergeParticipation(input: MergeParticipationInput): MergeParticipationResult {
  const result = analyseMergeCoverage({
    population: input.population,
    declarations: input.declarations,
    ...(input.pending !== undefined ? { pending: input.pending } : {}),
    ...(input.sideTables !== undefined ? { sideTables: input.sideTables } : {}),
  });
  return { findings: result.findings, entities: input.population.length, sites: result.sites };
}

/** One finding, as both hosts print it. */
export function describeFinding(finding: MergeCoverageFinding): string {
  const at = finding.property === '' ? finding.entity : `${finding.entity}.${finding.property}`;
  return `[${finding.kind}] ${finding.moduleId} ${at}: ${finding.message}`;
}

// --- issue #2070: a reference behind a discriminator ---------------------------
//
// The population above is derived from property *names*, so a mergeable record
// referred to behind a discriminator (`targetType = 'organization'`,
// `targetId`) is invisible to it, and so is one held as text in a column of any
// other name. Neither can be decided from source: what a discriminator's values
// mean is the owner's knowledge. So this half is an **advisory** — printed, never
// a finding, never an exit code — over the one shape a source walk can see
// with little noise: a persisted `<p>Type` / `<p>Kind` beside a string-typed
// `<p>Id` / `<p>Key` / `<p>Ref` of the same entity.

/** A discriminator-like property: `entityType`, `<p>Type`, `<p>Kind` (bare `type` / `kind` are not). */
const DISCRIMINATOR = /^([a-z][A-Za-z0-9]*)(Type|Kind)$/;
/** The suffixes of the column a discriminator qualifies. */
const PARTNER_SUFFIXES = ['Id', 'Key', 'Ref'] as const;
/** A decorator `type` / `columnType` that can hold another record's id or key. */
const STRING_COLUMN = /^(uuid|string|text|varchar|character varying|char|character)\b/i;
/** The opt-out, with its reason, in a comment on the discriminator or its partner. */
const NO_HOST_REFERENCE = /merge-participation:\s*no-host-reference\s*[—–-]+\s*\S/;

/** One discriminator / partner pair of an `@Entity()` class. */
export interface PolymorphicCandidate {
  readonly entity: string;
  /** The column holding the referenced record's id or key. */
  readonly property: string;
  readonly discriminator: string;
}

interface MemberFacts {
  readonly decorator: string;
  /** `type` or `columnType` from the decorator's options, if a literal. */
  readonly columnType: string | undefined;
  readonly annotation: ts.TypeNode | undefined;
  readonly optedOut: boolean;
}

/** The string literals a type node is a union of, or `null` when it is anything else. */
function stringLiteralUnion(node: ts.TypeNode | undefined, aliases: ReadonlyMap<string, ts.TypeNode>, depth = 0): string[] | null {
  if (node === undefined || depth > 4) return null;
  if (ts.isParenthesizedTypeNode(node)) return stringLiteralUnion(node.type, aliases, depth + 1);
  if (ts.isLiteralTypeNode(node)) {
    if (ts.isStringLiteral(node.literal)) return [node.literal.text];
    if (node.literal.kind === ts.SyntaxKind.NullKeyword) return [];
    return null;
  }
  if (node.kind === ts.SyntaxKind.UndefinedKeyword) return [];
  if (ts.isUnionTypeNode(node)) {
    const out: string[] = [];
    for (const member of node.types) {
      const values = stringLiteralUnion(member, aliases, depth + 1);
      if (values === null) return null;
      out.push(...values);
    }
    return out;
  }
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && node.typeArguments === undefined) {
    return stringLiteralUnion(aliases.get(node.typeName.text), aliases, depth + 1);
  }
  return null;
}

/** Does the type annotation admit a string (or say nothing at all)? */
function admitsString(node: ts.TypeNode | undefined): boolean {
  if (node === undefined) return true;
  if (node.kind === ts.SyntaxKind.StringKeyword) return true;
  if (ts.isLiteralTypeNode(node)) return ts.isStringLiteral(node.literal);
  if (ts.isUnionTypeNode(node)) return node.types.some(admitsString);
  if (ts.isParenthesizedTypeNode(node)) return admitsString(node.type);
  // A named type with no decorator `type` cannot be told from an entity class.
  return false;
}

/**
 * Every discriminator / partner pair of every `@Entity()` class in one source
 * file, in source order. A pair is dropped when the partner is a relation, is
 * not string-typed, when the discriminator's values are written as string
 * literals (inline or a same-file alias) and none is a mergeable host's type,
 * or when either property carries a `merge-participation: no-host-reference —
 * <reason>` comment.
 */
export function polymorphicCandidatesFromSource(text: string, file: string): PolymorphicCandidate[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const aliases = new Map<string, ts.TypeNode>();
  for (const statement of source.statements) {
    if (ts.isTypeAliasDeclaration(statement) && statement.typeParameters === undefined) {
      aliases.set(statement.name.text, statement.type);
    }
  }
  const hosts: readonly string[] = RECORD_MERGE_HOST_TYPES;
  const out: PolymorphicCandidate[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      if ((ts.getDecorators(node) ?? []).some((decorator) => decoratorName(decorator) === 'Entity')) {
        const members = new Map<string, MemberFacts>();
        for (const member of node.members) {
          if (!ts.isPropertyDeclaration(member) || member.name === undefined) continue;
          if (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name)) continue;
          const decorator = (ts.getDecorators(member) ?? []).find((d) => PERSISTED_DECORATORS.has(decoratorName(d) ?? ''));
          if (decorator === undefined) continue;
          const options = ts.isCallExpression(decorator.expression) ? decorator.expression.arguments[0] : undefined;
          const comments = text.slice(member.getFullStart(), member.getStart(source));
          members.set(member.name.text, {
            decorator: decoratorName(decorator) ?? '',
            columnType: objectLiteralString(options, 'columnType') ?? objectLiteralString(options, 'type'),
            annotation: member.type,
            optedOut: NO_HOST_REFERENCE.test(comments),
          });
        }
        for (const [name, facts] of members) {
          const match = DISCRIMINATOR.exec(name);
          if (match === null) continue;
          const values = stringLiteralUnion(facts.annotation, aliases);
          if (values !== null && !values.some((value) => hosts.includes(value))) continue;
          for (const suffix of PARTNER_SUFFIXES) {
            const property = `${match[1]}${suffix}`;
            const partner = members.get(property);
            if (partner === undefined || facts.optedOut || partner.optedOut) continue;
            if (partner.decorator !== 'Property' && partner.decorator !== 'PrimaryKey') continue;
            if (partner.columnType !== undefined ? !STRING_COLUMN.test(partner.columnType) : !admitsString(partner.annotation)) continue;
            out.push({ entity: node.name.text, property, discriminator: name });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

export interface PolymorphicAdvisory {
  readonly kind: 'undeclared-polymorphic-reference';
  readonly moduleId: string;
  readonly entity: string;
  readonly property: string;
  readonly discriminator: string;
  readonly message: string;
}

/**
 * The pairs no participation of their own module names — by the partner
 * property, under any host and any disposition. Sorted by module, entity and
 * property, so two runs over one tree print the same lines.
 */
export function polymorphicReferenceAdvisories(input: {
  readonly candidates: readonly (PolymorphicCandidate & { readonly moduleId: string })[];
  readonly declarations: readonly MergeDeclarationWithModule[];
}): PolymorphicAdvisory[] {
  const declared = new Set<string>();
  for (const declaration of input.declarations) {
    for (const reference of declaration.references) {
      declared.add(`${declaration.moduleId}:${reference.entity}.${reference.property}`);
    }
  }
  const seen = new Set<string>();
  const out: PolymorphicAdvisory[] = [];
  for (const candidate of input.candidates) {
    const key = `${candidate.moduleId}:${candidate.entity}.${candidate.property}`;
    if (declared.has(key) || seen.has(`${key}:${candidate.discriminator}`)) continue;
    seen.add(`${key}:${candidate.discriminator}`);
    out.push({
      kind: 'undeclared-polymorphic-reference',
      moduleId: candidate.moduleId,
      entity: candidate.entity,
      property: candidate.property,
      discriminator: candidate.discriminator,
      message:
        `${candidate.entity}.${candidate.property} sits behind ${candidate.discriminator}, and a reference to a mergeable ` +
        'record held that way is not detected. If a value of the discriminator names an Organization or a Project, ' +
        `declare it in \`merge.participates\` with polymorphic: { discriminator: '${candidate.discriminator}', value: '<host>' } ` +
        "and a disposition (re_point, survivor_wins, kept, …). If none ever does, say so with a " +
        "'merge-participation: no-host-reference — <reason>' comment on either property. Advisory only.",
    });
  }
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return out.sort(
    (a, b) =>
      compare(a.moduleId, b.moduleId) ||
      compare(a.entity, b.entity) ||
      compare(a.property, b.property) ||
      compare(a.discriminator, b.discriminator),
  );
}

/** One advisory, as both hosts print it. */
export function describeAdvisory(advisory: PolymorphicAdvisory): string {
  return `[advisory] ${advisory.moduleId} ${advisory.entity}.${advisory.property} (discriminator ${advisory.discriminator}): ${advisory.message}`;
}
