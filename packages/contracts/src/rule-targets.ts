import { z } from 'zod';

/** The most ids one request to a rule's picker names. */
export const RULE_TARGET_MAX_IDS = 100;

/**
 * What the pickers of a rule ask for (issue #3754): the matches of `search`, or the records whose
 * `ids` a stored rule holds, as a comma-separated list. An id that names nothing, or a record the
 * caller has no access to, is left out of the answer; the two are not told apart.
 */
export const ruleTargetLookupQuerySchema = z
  .object({
    search: z.string().max(200).optional(),
    ids: z
      .string()
      .transform((raw) => [...new Set(raw.split(',').map((id) => id.trim()).filter((id) => id !== ''))])
      .pipe(z.array(z.string()).max(RULE_TARGET_MAX_IDS))
      .optional(),
  })
  .refine((query) => query.ids === undefined || query.search === undefined, {
    message: 'Name records by ids or search them, not both.',
    path: ['ids'],
  });
export type RuleTargetLookupQuery = z.infer<typeof ruleTargetLookupQuerySchema>;
