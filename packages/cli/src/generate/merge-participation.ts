/**
 * `endora generate`'s record-merge half (issue #1984): a deployment's overlay
 * module holding an Organization or a Project reference that no
 * `merge.participates` declares.
 *
 * A start of such a merge is refused with
 * `409 RECORD_MERGE_PARTICIPATION_INCOMPLETE`, and an instance has no check
 * estate that would say so before an operator meets it. This is the analysis
 * `check:merge-participation` runs, over `apps/` alone: an installed package is
 * its author's to declare. A warning, never a refusal: everything but a merge
 * works without the declaration.
 */
import { undeclaredReferenceSentence } from '@endora-commerce/contracts';

import { overlayModuleOf } from '../lib/overlay-boundary.js';
import {
  ENTITY_HINT,
  checkMergeParticipation,
  mergeDeclarationsFromManifest,
  persistedEntitiesFromSource,
} from '../rules/merge-participation.js';

/** One warning, about one overlay module of one deployment. */
export type OverlayMergeWarning =
  | {
      readonly kind: 'undeclared-reference';
      readonly manifest: string;
      readonly moduleId: string;
      readonly host: 'organization' | 'project';
      readonly entity: string;
      readonly property: string;
      /** It is the entity's primary key: one row per record, so both sides may hold one. */
      readonly perRecord: boolean;
    }
  | { readonly kind: 'unreadable'; readonly manifest: string; readonly moduleId: string; readonly detail: string };

/** Every warning over `sources`, keyed `apps/<deployment>/modules/<id>/…` as the overlay boundary reads them. */
export function overlayMergeWarnings(sources: ReadonlyMap<string, string>): readonly OverlayMergeWarning[] {
  const modules = new Map<string, { moduleId: string; files: [string, string][] }>();
  for (const [file, text] of [...sources].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const module = overlayModuleOf(file);
    if (module === null || /\.test\.tsx?$/.test(file)) continue;
    const entry = modules.get(module.dir) ?? { moduleId: module.id, files: [] };
    entry.files.push([file, text]);
    modules.set(module.dir, entry);
  }

  const warnings: OverlayMergeWarning[] = [];
  for (const [dir, { moduleId, files }] of modules) {
    const population = files
      .filter(([, text]) => ENTITY_HINT.test(text))
      .flatMap(([file, text]) => persistedEntitiesFromSource(text, file).map((entity) => ({ moduleId, ...entity })));
    if (population.length === 0) continue;
    const manifest = `${dir}/manifest.ts`;
    const { participations, sideTables } = mergeDeclarationsFromManifest(sources.get(manifest) ?? '', manifest);
    if (participations === null) {
      warnings.push({ kind: 'unreadable', manifest, moduleId, detail: '`merge.participates` is not written as literals' });
      continue;
    }
    if (sideTables === null) {
      warnings.push({ kind: 'unreadable', manifest, moduleId, detail: '`extends` is not written as literals' });
    }
    const { findings } = checkMergeParticipation({
      population,
      declarations: participations.map((participation) => ({ moduleId, ...participation })),
      sideTables: (sideTables ?? []).map((side) => ({ moduleId, ...side })),
    });
    for (const finding of findings) {
      if (finding.kind === 'undeclared-reference' && finding.host !== null) {
        const { host, entity, property } = finding;
        const perRecord = population.some((row) => row.entity === entity && row.primaryKeys[0] === property);
        warnings.push({ kind: 'undeclared-reference', manifest, moduleId, host, entity, property, perRecord });
      } else if (finding.kind === 'unmapped-side-table') {
        warnings.push({ kind: 'unreadable', manifest, moduleId, detail: `no entity was found for the side table \`${finding.entity}\`` });
      }
    }
  }
  return warnings;
}

/** The report lines: each reference, then once what to write. */
export function overlayMergeLines(warnings: readonly OverlayMergeWarning[]): readonly string[] {
  if (warnings.length === 0) return [];
  const undeclared = warnings.filter((warning) => warning.kind === 'undeclared-reference');
  const unreadable = warnings.filter((warning) => warning.kind === 'unreadable');
  const lines = ['warnings:'];
  for (const { manifest, moduleId, host, entity, property, perRecord } of undeclared) {
    lines.push(
      `  [merge-participation] ${manifest}: ${undeclaredReferenceSentence([{ module: moduleId, entity, property }])}, ` +
        `so a merge of two ${host}s cannot start while the module is on. Declare it in \`merge.participates\`: ` +
        `{ host: '${host}', key: '${moduleId}', phase: 'records', ` +
        `references: [{ entity: '${entity}', property: '${property}', disposition: '${perRecord ? 'survivor_wins_fill_gaps' : 're_point'}' }] }`,
    );
  }
  for (const { manifest, moduleId, detail } of unreadable) {
    lines.push(
      `  [merge-participation] ${manifest}: whether ${moduleId} declares its Organization and Project references could not ` +
        `be read: ${detail}. Write it as literals, or as constants of the same file`,
    );
  }
  if (undeclared.length > 0) {
    lines.push(
      '  Choose the disposition: `re_point` moves the rows to the record that stays, `survivor_wins_fill_gaps` moves them only',
      '  where that record has none, and `kept` leaves them on the archived one. The first two also need a participant that',
      '  `registerModule` hands to `ctx.merge.participate(…)`; `kept` needs neither that nor a `phase`.',
    );
  }
  return lines;
}
