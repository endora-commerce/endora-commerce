import { aggregateCommandSourceSchema } from '@endora-commerce/contracts';

/**
 * The caller code a hook's `assign` inside the buyer's submission records as
 * its audit entry's `callerSource` (issue #2672): the hook's module id, mapped
 * to a code {@link aggregateCommandSourceSchema} admits.
 *
 * A module id may start with `_` and has no length limit, while the Command Bus
 * refuses a `callerSource` outside the schema with `422 VALIDATION_FAILED` —
 * which, on a child of the buyer's create, would roll the submission back. So
 * a valid id is passed through unchanged; any other is lowercased, every
 * character outside `[a-z0-9_.-]` becomes `_`, leading characters are dropped
 * until it starts with a letter (`module` when nothing is left), and it is cut
 * to 64 characters.
 */
export function callerSourceOfHookModule(moduleId: string): string {
  if (aggregateCommandSourceSchema.safeParse(moduleId).success) return moduleId;
  const code = moduleId
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '_')
    .replace(/^[^a-z]+/, '');
  return (code === '' ? 'module' : code).slice(0, 64);
}
