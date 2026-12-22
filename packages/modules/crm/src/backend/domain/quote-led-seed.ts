import type { CrmOpportunityStatusKind } from '../entities/crm-opportunity-status.entity.js';
import type { BuiltInQuoteTrigger } from './quote-triggers.js';

/**
 * The quote-led defaults seeded on the first switch-on (`specs/209-quote-led-crm/` FR-049,
 * research R-05) — pure. Stages are recognised **by code**; one that exists is used and never
 * touched, and one that exists with another kind is used for nothing (its trigger stays unmapped,
 * the seed names it as a kind mismatch).
 */
export const QUOTE_LED_SEED_KEY = 'quote_led_defaults';

/** The seeded stages, in the order they are appended. */
export const QUOTE_LED_SEED_STAGES: ReadonlyArray<{ code: string; kind: CrmOpportunityStatusKind }> = [
  { code: 'shared', kind: 'open' },
  { code: 'won', kind: 'won' },
  { code: 'lost', kind: 'lost' },
  { code: 'expired', kind: 'lost' },
  { code: 'superseded', kind: 'closed' },
  { code: 'discarded', kind: 'closed' },
];

/**
 * The mapping each built-in trigger gets when it has none. `specs/219-quote-base-document/`
 * (FR-033) maps the `superseded` trigger to the stage seeded under that code; an installation
 * already seeded before it keeps the trigger unmapped (the seed mark makes seeding once-only).
 */
export const QUOTE_LED_SEED_MAPPINGS: Readonly<Record<BuiltInQuoteTrigger, string>> = {
  shared: 'shared',
  accepted: 'won',
  converted: 'won',
  rejected: 'lost',
  canceled: 'lost',
  draft_discarded: 'discarded',
  superseded: 'superseded',
  expired: 'expired',
};

/**
 * The names of the seeded stages, copied into the stage at seed time — `seed.stage.<code>` of
 * this module's bundles; `quote-led-seed.test.ts` holds the table equal to them.
 */
export const QUOTE_LED_SEED_NAMES: Readonly<Record<'en' | 'pl', Readonly<Record<string, string>>>> = {
  en: {
    shared: 'Quote shared',
    won: 'Won',
    lost: 'Lost',
    expired: 'Quote expired',
    superseded: 'Superseded',
    discarded: 'Draft discarded',
  },
  pl: {
    shared: 'Oferta udostępniona',
    won: 'Wygrana',
    lost: 'Przegrana',
    expired: 'Oferta wygasła',
    superseded: 'Zastąpiona',
    discarded: 'Szkic odrzucony',
  },
};

export interface SeedWorkflow {
  readonly stages: ReadonlyArray<{ code: string; kind: string }>;
  /** Trigger codes that have a mapping row. */
  readonly mappedTriggers: ReadonlySet<string>;
  /** Existing edges, `from>to`. */
  readonly edges: ReadonlySet<string>;
}

export interface SeedPlan {
  readonly createStages: ReadonlyArray<{ code: string; kind: CrmOpportunityStatusKind }>;
  readonly recognised: readonly string[];
  readonly kindMismatch: readonly string[];
  readonly mappings: ReadonlyArray<{ triggerCode: string; opportunityStatusCode: string }>;
  readonly edges: ReadonlyArray<{ fromStatusCode: string; toStatusCode: string }>;
}

export function planQuoteLedSeed(workflow: SeedWorkflow): SeedPlan {
  const byCode = new Map(workflow.stages.map((stage) => [stage.code, stage.kind]));
  const createStages: Array<{ code: string; kind: CrmOpportunityStatusKind }> = [];
  const recognised: string[] = [];
  const kindMismatch: string[] = [];
  const usable = new Set<string>();
  for (const seed of QUOTE_LED_SEED_STAGES) {
    const kind = byCode.get(seed.code);
    if (kind === undefined) {
      createStages.push(seed);
      usable.add(seed.code);
    } else if (kind === seed.kind) {
      recognised.push(seed.code);
      usable.add(seed.code);
    } else {
      kindMismatch.push(seed.code);
    }
  }

  const mappings: Array<{ triggerCode: string; opportunityStatusCode: string }> = [];
  const targets = new Set<string>();
  for (const [triggerCode, opportunityStatusCode] of Object.entries(QUOTE_LED_SEED_MAPPINGS)) {
    if (!usable.has(opportunityStatusCode)) continue;
    targets.add(opportunityStatusCode);
    if (!workflow.mappedTriggers.has(triggerCode)) mappings.push({ triggerCode, opportunityStatusCode });
  }
  if (usable.has('superseded')) targets.add('superseded');

  // Hole H-4: without edges every trigger would be refused as not permitted on a stock workflow.
  const openStages = [
    ...workflow.stages.filter((stage) => stage.kind === 'open').map((stage) => stage.code),
    ...createStages.filter((stage) => stage.kind === 'open').map((stage) => stage.code),
  ];
  const edges: Array<{ fromStatusCode: string; toStatusCode: string }> = [];
  for (const fromStatusCode of openStages) {
    for (const toStatusCode of targets) {
      if (fromStatusCode === toStatusCode || workflow.edges.has(`${fromStatusCode}>${toStatusCode}`)) continue;
      edges.push({ fromStatusCode, toStatusCode });
    }
  }
  return { createStages, recognised, kindMismatch, mappings, edges };
}
