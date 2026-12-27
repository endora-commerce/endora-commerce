import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape, type AutomationStep, type CreateAutomationRequest } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterAutomation } from '../entities/newsletter-automation.entity.js';
import { positionAfterEdit, withStepIds } from '../services/automation-steps.js';
import { ChangedFields, automationSnapshot } from './content-audit-state.js';

/**
 * The automation Commands (feature 048 US4, issue #1395, Principle XIII).
 * objectType `newsletter_automation`, objectId the automation id; one entry
 * each, naming the status, trigger, re-entry policy, step count, version and,
 * for a change, the changed fields — never the name or a step's subject or
 * content.
 *
 * `steps` arrive cleaned: the service stores them as the sent e-mail renders
 * them before the Command runs.
 */

const OBJECT_TYPE = 'newsletter_automation';

type StoredSteps = Array<Record<string, unknown>>;

export type CreateAutomationInput = Omit<CreateAutomationRequest, 'steps'> & {
  readonly id: string;
  readonly steps: StoredSteps;
};

export interface UpdateAutomationInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly name?: string | undefined;
  readonly triggerType?: NewsletterAutomation['triggerType'] | undefined;
  readonly triggerTagIds?: string[] | undefined;
  readonly salesChannelId?: string | null | undefined;
  readonly language?: string | undefined;
  readonly reentryPolicy?: NewsletterAutomation['reentryPolicy'] | undefined;
  readonly steps?: StoredSteps | undefined;
}

/** Validation issues that block activation (FR-022). Empty ⇒ valid. */
export function automationIssues(triggerType: string, triggerTagIds: string[], steps: AutomationStep[]): string[] {
  const issues: string[] = [];
  if ((triggerType === 'tag' || triggerType === 'tag_list') && triggerTagIds.length === 0) {
    issues.push('Trigger requires at least one tag.');
  }
  if (steps.length === 0) issues.push('Automation has no steps.');
  if (!steps.some((s) => s.type === 'send')) issues.push('Automation must contain at least one send step.');
  if (steps.length > 0 && steps[steps.length - 1]?.type !== 'send') {
    issues.push('The last step must be a send (no trailing wait).');
  }
  for (const [i, s] of steps.entries()) {
    if (s.type === 'send' && (!s.subject || s.subject.trim().length === 0)) {
      issues.push(`Send step ${i + 1} has an empty subject.`);
    }
  }
  return issues;
}

export function makeCreateAutomationCommand(input: CreateAutomationInput): Command<NewsletterAutomation> {
  return {
    action: 'newsletter_automation.create',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const automation = em.create(NewsletterAutomation, {
        id: input.id,
        name: input.name,
        triggerType: input.triggerType,
        triggerTagIds: input.triggerTagIds ?? [],
        salesChannelId: input.salesChannelId ?? null,
        language: input.language,
        reentryPolicy: input.reentryPolicy,
        steps: withStepIds(input.steps),
      });
      await em.flush();
      return { result: automation, before: null, after: automationSnapshot(automation) };
    },
  };
}

export function makeUpdateAutomationCommand(input: UpdateAutomationInput): Command<NewsletterAutomation> {
  return {
    action: 'newsletter_automation.update',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const a = await loadAutomation(em, input.id);
      assertVersion(a, input.expectedVersion);
      if (a.status === 'active') {
        throw new HttpError(422, ERROR_CODES.NEWSLETTER_AUTOMATION_ACTIVE, 'Pause the automation before editing.', {
          automationId: a.id,
          status: a.status,
        });
      }
      const before = automationSnapshot(a);
      const changed = new ChangedFields();
      if (input.name !== undefined) {
        changed.note('name', a.name, input.name);
        a.name = input.name;
      }
      if (input.triggerType !== undefined) {
        changed.note('triggerType', a.triggerType, input.triggerType);
        a.triggerType = input.triggerType;
      }
      if (input.triggerTagIds !== undefined) {
        changed.note('triggerTagIds', a.triggerTagIds, input.triggerTagIds);
        a.triggerTagIds = input.triggerTagIds;
      }
      if (input.salesChannelId !== undefined) {
        changed.note('salesChannelId', a.salesChannelId, input.salesChannelId ?? null);
        a.salesChannelId = input.salesChannelId ?? null;
      }
      if (input.language !== undefined) {
        changed.note('language', a.language, input.language);
        a.language = input.language;
      }
      if (input.reentryPolicy !== undefined) {
        changed.note('reentryPolicy', a.reentryPolicy, input.reentryPolicy);
        a.reentryPolicy = input.reentryPolicy;
      }
      const stepsBefore = a.steps;
      if (input.steps !== undefined) {
        const steps = withStepIds(input.steps, stepsBefore);
        changed.note('steps', stepsBefore, steps);
        a.steps = steps;
      }
      a.version += 1;
      // The automation first: its row lock is what a step being processed waits for.
      await em.flush();
      if (a.steps !== stepsBefore) await moveWaitingRuns(em, a.id, stepsBefore, a.steps);
      return { result: a, before, after: { ...automationSnapshot(a), changedFields: changed.sorted } };
    },
  };
}

export function makeActivateAutomationCommand(input: {
  readonly id: string;
  readonly expectedVersion: number;
}): Command<NewsletterAutomation> {
  return {
    action: 'newsletter_automation.activate',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const a = await loadAutomation(em, input.id);
      assertVersion(a, input.expectedVersion);
      const issues = automationIssues(a.triggerType, a.triggerTagIds, a.steps as unknown as AutomationStep[]);
      if (issues.length > 0) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Automation is invalid.', {
          code: 'automation_invalid',
          issues,
        });
      }
      const before = automationSnapshot(a);
      const wasPaused = a.status === 'paused';
      a.status = 'active';
      a.version += 1;
      await em.flush();
      if (wasPaused) await makeDueNow(em, a.id);
      return { result: a, before, after: automationSnapshot(a) };
    },
  };
}

export function makePauseAutomationCommand(input: {
  readonly id: string;
  readonly expectedVersion: number;
}): Command<NewsletterAutomation> {
  return {
    action: 'newsletter_automation.pause',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const a = await loadAutomation(em, input.id);
      assertVersion(a, input.expectedVersion);
      const before = automationSnapshot(a);
      a.status = 'paused';
      a.version += 1;
      await em.flush();
      return { result: a, before, after: automationSnapshot(a) };
    },
  };
}

/**
 * Keeps the subscribers waiting in a paused automation at their step after its
 * list was edited (issue #3169), in the edit's own transaction. One statement
 * for every position that moves, so that no run is moved twice.
 */
async function moveWaitingRuns(em: EntityManager, automationId: string, before: StoredSteps, after: StoredSteps): Promise<void> {
  const waiting = (await em
    .getConnection()
    .execute(
      `select distinct current_step from newsletter_automation_runs where automation_id = ? and status = 'active'`,
      [automationId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ current_step: number }>;
  const moves = waiting
    .map((row) => row.current_step)
    .map((from) => ({ from, to: positionAfterEdit(before, after, from) }))
    .filter((move) => move.from !== move.to);
  if (moves.length === 0) return;
  await em.getConnection().execute(
    `update newsletter_automation_runs r
        set current_step = move."to", updated_at = now()
       from (values ${moves.map(() => '(?::int, ?::int)').join(', ')}) as move("from", "to")
      where r.automation_id = ? and r.status = 'active' and r.current_step = move."from"`,
    [...moves.flatMap((move) => [move.from, move.to]), automationId],
    'run',
    em.getTransactionContext(),
  );
}

/**
 * A step that fell due during the pause is due from the activation: the pause
 * held it, so it does not count as late (issue #3185).
 */
async function makeDueNow(em: EntityManager, automationId: string): Promise<void> {
  const now = new Date();
  await em.getConnection().execute(
    `update newsletter_automation_runs set next_step_at = ?, updated_at = now()
      where automation_id = ? and status = 'active' and coalesce(next_step_at, created_at) < ?`,
    [now, automationId, now],
    'run',
    em.getTransactionContext(),
  );
}

async function loadAutomation(em: EntityManager, id: string): Promise<NewsletterAutomation> {
  const a = isUuidShape(id) ? await em.findOne(NewsletterAutomation, { id }) : null;
  if (!a) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Automation not found.');
  return a;
}

function assertVersion(a: NewsletterAutomation, expected: number): void {
  if (a.version !== expected) {
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Automation was modified.');
  }
}
