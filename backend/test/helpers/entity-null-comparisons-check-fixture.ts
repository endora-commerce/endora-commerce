/**
 * A made-up entity and one file that reads it, for `check-entity-null-comparisons`
 * (issue #3257). The files exist only in memory; they sit under this directory's
 * path so that the compiler finds its own `lib` and nothing else.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import {
  checkEntityNullComparisons,
  type EntityNullComparisonResult,
} from '../../scripts/check-entity-null-comparisons.js';

const ROOT = fileURLToPath(new URL('./made-up-entity/', import.meta.url));

export const ROW_ENTITY = 'export class Row { title!: string; groupId!: string | null; }\n';

/** The analysis over `body`, which may use `row`, `maybe` (a `Row` or nothing) and `use`. */
export function entityNullOver(body: string, more: Readonly<Record<string, string>> = {}): EntityNullComparisonResult {
  const reader =
    "import type { Row } from './row.entity.js'; declare const row: Row; declare const maybe: Row | undefined;\n" +
    `declare function use(value: unknown): void;\n${body}\n`;
  const files = { 'row.entity.ts': ROW_ENTITY, 'reader.ts': reader, ...more };
  return checkEntityNullComparisons({
    sources: new Map(Object.entries(files).map(([name, text]) => [join(ROOT, name), text])),
    options: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
}
