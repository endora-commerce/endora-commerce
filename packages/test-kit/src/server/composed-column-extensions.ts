/**
 * The column declarations of the modules one composition composes, out of
 * everything this process's ORM configuration recorded.
 *
 * In production the two agree by construction: `composeApp` and the ORM
 * configuration resolve the same deployment from the same environment. The
 * harness is different. The ORM is configured once per process, from the
 * process's `DEPLOYMENT`, while one test file may compose more than one
 * composition in that process, for instance bare core beside the example
 * deployment (`overlay-module-composition.test.ts`, T-D). Judging a recorded
 * column whose module the composition does not compose would refuse L6
 * (`undeclared-read-permission`): the permission is declared by a manifest that
 * composition left out on purpose. Such a column is not that composition's.
 *
 * The filter is the harness's alone. The registry's rules, and `composeApp`, are
 * unchanged. The reader is still called lazily, so `recordedSchemaExtensions`
 * still refuses a read made before any ORM configuration recorded the columns.
 */
export function columnsOfComposedModules<T extends { readonly module: string }>(
  read: () => readonly T[],
  composedModuleIds: Iterable<string>,
): () => readonly T[] {
  const composed = new Set(composedModuleIds);
  return () => read().filter((columns) => composed.has(columns.module));
}
