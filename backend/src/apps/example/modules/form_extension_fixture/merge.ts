import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  MergeParticipant,
  MergeParticipantPreview,
  MergePreviewInput,
  MergeStepInput,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';

import { FORM_EXTENSION_FIXTURE_TABLE } from './manifest.js';

/** The manifest key of this module's Organization merge participation. */
export const FORM_EXTENSION_FIXTURE_MERGE_KEY = 'profiles';

/** The batch Command of that participation (`specs/192-organization-merge/` R-12). */
export const FORM_EXTENSION_FIXTURE_MERGE_REASSIGN_ACTION = 'form_extension_fixture.merge_reassign';

/** The survivor has no profile of its own: the only case in which the loser's moves. */
const SURVIVOR_HAS_NO_PROFILE = `not exists (select 1 from "${FORM_EXTENSION_FIXTURE_TABLE}" as "s" where "s"."organization_id" = ?)`;

/**
 * `form_extension_fixture.merge_reassign` — the Organization merge step of this
 * module (`specs/192-organization-merge/` FR-045, disposition
 * `survivor_wins_fill_gaps`), as `example_erp_keys`' is.
 *
 * An Organization has at most one profile (the table is keyed by
 * `organization_id`). A survivor with none takes the loser's, the same row
 * re-pointed; a survivor with one keeps it, and the loser's stays on the
 * archived loser. One row at most per loser, so one batch finishes the step.
 * The audit entry names the merge and the loser, never a value.
 */
export function makeFormExtensionFixtureMergeReassignCommand(input: MergeStepInput): Command<{ moved: number }> {
  return {
    action: FORM_EXTENSION_FIXTURE_MERGE_REASSIGN_ACTION,
    objectType: input.hostType,
    objectId: input.survivorId,
    run: async ({ em }) => {
      const rows = await em.execute<Array<{ organization_id: string }>>(
        `update "${FORM_EXTENSION_FIXTURE_TABLE}" set "organization_id" = ?
          where "organization_id" = ? and ${SURVIVOR_HAS_NO_PROFILE}
          returning "organization_id"`,
        [input.survivorId, input.loserId, input.survivorId],
      );
      if (rows.length === 0) return { result: { moved: 0 }, skipAudit: true };
      return {
        result: { moved: rows.length },
        before: null,
        after: { mergeId: input.mergeId, loserId: input.loserId, moved: rows.length },
      };
    },
  };
}

export interface FormExtensionFixtureMergeParticipantDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: () => Pick<CommandBus, 'run'>;
}

/**
 * The participant `registerModule` hands to `ctx.merge.participate`. Like every
 * participant it checks no permission and no presence: the merge does both
 * (`specs/192-organization-merge/contracts/merge-participant.md` §2).
 */
export function formExtensionFixtureMergeParticipant(deps: FormExtensionFixtureMergeParticipantDeps): MergeParticipant<'organization'> {
  return {
    host: 'organization',
    async preview(input: MergePreviewInput): Promise<MergeParticipantPreview> {
      const [row] = await deps.emFactory().execute<Array<{ moves: boolean }>>(
        `select ${SURVIVOR_HAS_NO_PROFILE} as "moves" from "${FORM_EXTENSION_FIXTURE_TABLE}" where "organization_id" = ?`,
        [input.survivorId, input.loserId],
      );
      return {
        counts: { 'FormExtensionFixtureProfile.organizationId': row?.moves === true ? 1 : 0 },
        conflicts: [],
        warnings: [],
        refusals: [],
      };
    },
    async applyBatch(input: MergeStepInput): Promise<{ moved: number }> {
      const { moved } = await deps.commandBus().run(makeFormExtensionFixtureMergeReassignCommand(input));
      return { moved };
    },
  };
}
