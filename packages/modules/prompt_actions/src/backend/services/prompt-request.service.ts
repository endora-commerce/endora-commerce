import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  PROMPT_ACTION_PLAN_TTL_MINUTES,
  type BulkProgressSnapshot,
  type ToolAuditContext,
  type ToolContext,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  makePromptActionCompleteCommand,
  makePromptActionExecuteCommand,
  makePromptActionRefusedCommand,
} from '../commands/prompt-action-commands.js';
import { PromptActionRequest } from '../entities/prompt-action-request.entity.js';
import type { InterpreterService, StoredConversation } from './interpreter.service.js';
import { PermissionRevoked, type PlanExecutorService } from './plan-executor.service.js';

/**
 * PromptRequestService — feature 043 lifecycle (data-model §2).
 *
 * Owns the `prompt_action_requests` state machine: submit (interpretation in
 * the request path), idempotent confirm with lazy 10-minute expiry, cancel,
 * the single clarify round-trip, owner-scoped reads, and the seen-marker
 * queries behind the FR-018 completion notice.
 *
 * Three writes are audited, each as a Command whose entry the Command Bus
 * records on the write's own transaction (issue #2474):
 * `prompt_action.execute`, `prompt_action.complete` and
 * `prompt_action.refused`. The LLM call, the plan execution and confirm's claim
 * run before them, outside any transaction. The other transitions — submit,
 * clarify, cancel, the seen-marker, expiry, a failed or unsupported outcome —
 * are request-queue state and write no entry.
 */

export interface OperatorVisibilityFactory {
  (adminUserId: string): {
    hasPermission(permission: string): Promise<boolean>;
    isModuleInstalled(moduleId: string): Promise<boolean>;
  };
}

export interface PromptRequestServiceDeps {
  emFactory: () => EntityManager;
  interpreter: InterpreterService;
  executor: PlanExecutorService;
  /** Runs the audited writes: execute, complete, refused. */
  commandBus: Pick<CommandBus, 'run'>;
  visibilityFor: OperatorVisibilityFactory;
  /**
   * US2: reads live progress for a delegated bulk operation from whichever
   * module started it.
   *
   * Data in, data out (D-76). It used to be handed the request row and the
   * `EntityManager` and left to mutate both, which put this module's state
   * machine in a contributor's hands; the fold and the terminal-status decision
   * live in {@link foldBulkProgress} now.
   */
  bulkProgressReader?: (bulkOperationId: string) => Promise<BulkProgressSnapshot | null>;
  ttlMinutes?: number;
  now?: () => Date;
}

export interface OperatorContext {
  adminUserId: string;
  language?: string | null;
  auditCtx: ToolAuditContext;
}

const IN_FLIGHT_STATUSES = ['interpreting', 'executing'] as const;

export class PromptRequestService {
  constructor(private readonly deps: PromptRequestServiceDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private ttlMs(): number {
    return (this.deps.ttlMinutes ?? PROMPT_ACTION_PLAN_TTL_MINUTES) * 60_000;
  }

  expiresAt(row: PromptActionRequest): Date | null {
    if (row.status !== 'awaiting_confirmation') return null;
    return new Date(row.updatedAt.getTime() + this.ttlMs());
  }

  // --------------------------------------------------------------------
  // Submit (interpretation)
  // --------------------------------------------------------------------

  async submit(op: OperatorContext, prompt: string): Promise<PromptActionRequest> {
    // command-coverage-ignore: prompt-action request-queue lifecycle — the executed
    // admin action is audited by its target service; this is queue state.
    const em = this.deps.emFactory();

    const inFlight = await em.count(PromptActionRequest, {
      adminUserId: op.adminUserId,
      status: { $in: [...IN_FLIGHT_STATUSES] },
    });
    if (inFlight > 0) {
      throw new HttpError(
        429,
        ERROR_CODES.PROMPT_REQUEST_IN_FLIGHT,
        'Another prompt is still being processed for this operator.',
      );
    }

    const row = em.create(PromptActionRequest, {
      adminUserId: op.adminUserId,
      prompt,
      language: op.language ?? null,
      status: 'interpreting',
    });
    await em.flush();

    await this.runInterpretation(em, row, op, { resume: false });
    return row;
  }

  // --------------------------------------------------------------------
  // Clarify (single round-trip, US3)
  // --------------------------------------------------------------------

  async clarify(
    op: OperatorContext,
    id: string,
    answer: { selectedCandidateId?: string; text?: string },
  ): Promise<PromptActionRequest> {
    // command-coverage-ignore: prompt-action request-queue lifecycle — the executed
    // admin action is audited by its target service; this is queue state.
    const em = this.deps.emFactory();
    const row = await this.loadOwned(em, id, op.adminUserId);
    if (row.status !== 'needs_clarification') {
      throw new HttpError(
        409,
        ERROR_CODES.PROMPT_REQUEST_INVALID_STATE,
        `Request is "${row.status}", not awaiting clarification.`,
      );
    }

    const candidate = answer.selectedCandidateId
      ? row.clarification?.candidates?.find((c) => c.id === answer.selectedCandidateId)
      : undefined;
    if (answer.selectedCandidateId && !candidate) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        'selectedCandidateId does not match any offered candidate.',
      );
    }
    const answerText = candidate
      ? `The operator chose: ${candidate.label} (id: ${candidate.id}).`
      : (answer.text ?? '');

    row.status = 'interpreting';
    row.clarification = null;
    await em.flush();

    await this.runInterpretation(em, row, op, { resume: true, answerText });
    return row;
  }

  private async runInterpretation(
    em: EntityManager,
    row: PromptActionRequest,
    op: OperatorContext,
    opts: { resume: boolean; answerText?: string },
  ): Promise<void> {
    const toolCtx: ToolContext = {
      adminUserId: op.adminUserId,
      requestId: row.id,
      auditCtx: op.auditCtx,
    };

    // The LLM call: outside any transaction, before the outcome is written.
    const outcome = await this.deps.interpreter.interpret({
      prompt: row.prompt,
      toolCtx,
      visibility: this.deps.visibilityFor(op.adminUserId),
      resumeConversation: opts.resume ? (row.conversation as StoredConversation | null) : null,
      clarificationAnswer: opts.answerText ?? null,
    });

    if (outcome.kind === 'refused') {
      await this.deps.commandBus.run(
        makePromptActionRefusedCommand(row, {
          phase: 'interpretation',
          error: outcome.detail,
          finishedAt: this.now(),
        }),
      );
      await em.refresh(row);
      return;
    }

    // Every other outcome is request-queue state, written without an entry.
    switch (outcome.kind) {
      case 'plan':
        row.status = 'awaiting_confirmation';
        row.plan = outcome.plan;
        row.conversation = outcome.conversation;
        row.provider = outcome.provider;
        row.model = outcome.model;
        break;
      case 'clarification':
        if (opts.resume) {
          // Second clarification round → unsupported (data-model §2).
          row.status = 'unsupported';
          row.error =
            'The instruction stayed ambiguous after one clarification — please rephrase it.';
          row.finishedAt = this.now();
          break;
        }
        row.status = 'needs_clarification';
        row.clarification = outcome.clarification;
        row.conversation = outcome.conversation;
        row.provider = outcome.provider;
        row.model = outcome.model;
        break;
      case 'unsupported':
        row.status = 'unsupported';
        row.error = outcome.detail;
        row.finishedAt = this.now();
        break;
      case 'blocked_bulk_limit':
        row.status = 'unsupported';
        row.error = `The prompt would affect ${outcome.affectedCount} records — the configured limit is ${outcome.limit}. Narrow the instruction.`;
        row.finishedAt = this.now();
        break;
      case 'failed':
        row.status = 'failed';
        row.error = outcome.detail;
        row.finishedAt = this.now();
        break;
    }
    await em.flush();
  }

  // --------------------------------------------------------------------
  // Confirm → execute
  // --------------------------------------------------------------------

  async confirm(op: OperatorContext, id: string): Promise<PromptActionRequest> {
    const em = this.deps.emFactory();
    const row = await this.loadOwned(em, id, op.adminUserId);

    // Idempotency (FR-006): a repeat confirm returns the current state.
    if (
      row.status === 'executing' ||
      row.status === 'completed' ||
      row.status === 'completed_with_errors'
    ) {
      return row;
    }
    if (row.status !== 'awaiting_confirmation') {
      throw new HttpError(
        409,
        ERROR_CODES.PROMPT_REQUEST_INVALID_STATE,
        `Request is "${row.status}" and cannot be confirmed.`,
      );
    }

    // Lazy expiry (research §R5): no sweeper — checked exactly here.
    const expiresAt = this.expiresAt(row);
    if (expiresAt && this.now().getTime() > expiresAt.getTime()) {
      row.status = 'expired';
      row.finishedAt = this.now();
      await em.flush();
      throw new HttpError(
        409,
        ERROR_CODES.PROMPT_PLAN_EXPIRED,
        'The plan expired before confirmation — submit the prompt again.',
      );
    }

    // Atomic claim: only one confirm transitions to `executing`.
    const claimed = await em.nativeUpdate(
      PromptActionRequest,
      { id: row.id, status: 'awaiting_confirmation' },
      { status: 'executing', confirmedAt: this.now(), updatedAt: this.now() },
    );
    if (claimed === 0) {
      em.clear();
      return this.loadOwned(this.deps.emFactory(), id, op.adminUserId);
    }
    row.status = 'executing';
    row.confirmedAt = this.now();

    const toolCtx: ToolContext = {
      adminUserId: op.adminUserId,
      requestId: row.id,
      auditCtx: op.auditCtx,
    };

    let execution: Awaited<ReturnType<PlanExecutorService['execute']>>;
    try {
      // The plan runs through the contributing modules' own services, each
      // with its own Commands — outside this module's transaction.
      execution = await this.deps.executor.execute(
        row.plan!,
        toolCtx,
        this.deps.visibilityFor(op.adminUserId),
      );
    } catch (err) {
      if (err instanceof PermissionRevoked) {
        await this.deps.commandBus.run(
          makePromptActionRefusedCommand(row, {
            phase: 'execution',
            error: err.message,
            finishedAt: this.now(),
          }),
        );
        await em.refresh(row);
        throw new HttpError(403, ERROR_CODES.PROMPT_PERMISSION_REVOKED, err.message);
      }
      row.status = 'failed';
      row.error = (err as Error).message ?? 'Execution failed.';
      row.finishedAt = this.now();
      await em.flush();
      throw err;
    }

    // Delegated bulk work stays `executing`; GET folds live progress in and
    // records the completion.
    await this.deps.commandBus.run(
      makePromptActionExecuteCommand(row, {
        result: execution.result,
        bulkOperationId: execution.bulkOperationId ?? null,
        finishedAt: this.now(),
      }),
    );
    await em.refresh(row);
    return row;
  }

  // --------------------------------------------------------------------
  // Cancel / read / seen
  // --------------------------------------------------------------------

  async cancel(op: OperatorContext, id: string): Promise<PromptActionRequest> {
    // command-coverage-ignore: prompt-action request-queue lifecycle — the executed
    // admin action is audited by its target service; this is queue state.
    const em = this.deps.emFactory();
    const row = await this.loadOwned(em, id, op.adminUserId);
    if (row.status !== 'awaiting_confirmation' && row.status !== 'needs_clarification') {
      throw new HttpError(
        409,
        ERROR_CODES.PROMPT_REQUEST_INVALID_STATE,
        `Request is "${row.status}" and cannot be cancelled.`,
      );
    }
    row.status = 'cancelled';
    row.finishedAt = this.now();
    await em.flush();
    return row;
  }

  async get(op: OperatorContext, id: string): Promise<PromptActionRequest> {
    const em = this.deps.emFactory();
    const row = await this.loadOwned(em, id, op.adminUserId);
    if (row.status === 'executing' && row.bulkOperationId && this.deps.bulkProgressReader) {
      const snapshot = await this.deps.bulkProgressReader(row.bulkOperationId);
      if (snapshot) this.foldBulkProgress(row, snapshot);
      if (row.status !== 'executing') {
        // The fold ran outside any transaction; the Command's conditional
        // update on `status = 'executing'` is the claim, so of two polls that
        // fold the same finished run only one writes it and records it. Either
        // way the row is re-read as committed.
        await this.deps.commandBus.run(
          makePromptActionCompleteCommand(row, {
            status: row.status,
            result: row.result,
            error: snapshot?.error ?? null,
            bulkOperationId: row.bulkOperationId,
            finishedAt: row.finishedAt ?? this.now(),
          }),
        );
        await em.refresh(row);
      }
    }
    return row;
  }

  /**
   * Fold one contributor's snapshot into the request, and rule on the request's
   * own terminal status (D-76, FR-011/FR-018).
   *
   * Both halves used to live in `catalog/prompt-tools.ts`, which meant a
   * contributing module decided whether *this* module's request was
   * `completed`, `failed` or `completed_with_errors`. The mapping is unchanged
   * — it is moved, not rewritten: a run that ended with no failures completed,
   * one with no successes failed, and anything between is
   * `completed_with_errors`.
   *
   * `snapshot.terminal` says only that the bulk run ended. What it ended *as*
   * for the request is read from the counts, which is what the previous
   * implementation did too — it tested `op.status` for "ended" and then ignored
   * it.
   */
  private foldBulkProgress(row: PromptActionRequest, snapshot: BulkProgressSnapshot): void {
    if (!row.result || !row.bulkOperationId) return;
    const summary = {
      total: snapshot.total,
      succeeded: snapshot.succeeded,
      failed: snapshot.failed,
      failures: snapshot.failures,
    };
    row.result = {
      ...row.result,
      operations: row.result.operations.map((operation) =>
        operation.bulkOperationId === row.bulkOperationId ? { ...operation, summary } : operation,
      ),
    };

    if (snapshot.terminal === null) return;
    const outcome =
      snapshot.failed === 0
        ? 'completed'
        : snapshot.succeeded === 0
          ? 'failed'
          : 'completed_with_errors';
    row.result = { ...row.result, outcome };
    row.status = outcome;
    if (snapshot.error) row.error = snapshot.error;
  }

  async listUnseenFinished(op: OperatorContext, limit: number): Promise<PromptActionRequest[]> {
    const em = this.deps.emFactory();
    return em.find(
      PromptActionRequest,
      {
        adminUserId: op.adminUserId,
        status: { $in: ['completed', 'completed_with_errors', 'failed'] },
        seenAt: null,
      },
      { orderBy: { createdAt: 'desc' }, limit },
    );
  }

  async markSeen(op: OperatorContext, id: string): Promise<void> {
    // command-coverage-ignore: prompt-action request-queue lifecycle — the executed
    // admin action is audited by its target service; this is queue state.
    const em = this.deps.emFactory();
    const row = await this.loadOwned(em, id, op.adminUserId);
    if (!row.seenAt) {
      row.seenAt = this.now();
      await em.flush();
    }
  }

  // --------------------------------------------------------------------
  // Internals
  // --------------------------------------------------------------------

  private async loadOwned(
    em: EntityManager,
    id: string,
    adminUserId: string,
  ): Promise<PromptActionRequest> {
    if (!isUuidShape(id)) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Prompt request not found.');
    }
    const row = await em.findOne(PromptActionRequest, { id });
    // Foreign requests 404 (not 403) to avoid existence leaks (contract §1).
    if (!row || row.adminUserId !== adminUserId) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Prompt request not found.');
    }
    return row;
  }
}
