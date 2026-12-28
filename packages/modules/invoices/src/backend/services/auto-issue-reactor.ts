import type { EntityManager } from '@mikro-orm/postgresql';
import { z } from 'zod';
import { Invoice } from '../entities/invoice.entity.js';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import {
  SettingNotRegistered,
  SettingOutOfScopeForChannel,
} from '@endora-commerce/platform/kernel';
import { ERROR_CODES, type InvoiceDetail } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { InvoiceService } from './invoice-service.js';
import type { InvoiceEmailDispatcher, InvoiceEmailLog } from './invoice-email-dispatch.js';
import type { SettingsReader } from './seller-settings.js';
import type { DeferredInvoices } from './deferred-invoices.js';
import { INVOICES_SETTING_CODES } from '../../manifest.js';

export interface AutoIssueReactorDeps {
  emFactory: () => EntityManager;
  invoiceService: InvoiceService;
  /** Issue #2903 — the invoices that wait for a return to be settled. */
  deferred: Pick<DeferredInvoices, 'defer' | 'refused' | 'withdraw' | 'find' | 'forEachWaiting'>;
  settingsService: SettingsReader;
  /** Absent when this composition wired no transactional-email sender. */
  emailDispatcher?: InvoiceEmailDispatcher | undefined;
  /**
   * Where an auto-issue that did not reach the customer is reported. Injectable
   * so a test can read it; defaults to `console.warn`, which is what the rest of
   * this layer uses.
   */
  log?: InvoiceEmailLog;
}

/** The message every non-delivery below is written under. */
const NOT_EMAILED = '[invoices] the auto-issued invoice was not e-mailed';

/**
 * FR-002 — issue an invoice when an order reaches the configured status.
 *
 * The **subscription** lives in this module's `backend.ts` and goes through
 * `ctx.subscribe` (issue #107). It was a bare `eventBus.on` in the plugin body,
 * and of the twenty-two such registrations this was the heaviest write: a
 * switched-off `invoices` module still issued a numbered legal document, took a
 * number out of the invoice sequence and e-mailed the PDF to the customer, while
 * the admin surface that would have shown it refused.
 *
 * Idempotent on `(orderId, kind='invoice')`, and still best-effort: a failed
 * automatic attempt leaves manual issuance available. It is no longer *silent*
 * (issue #115). This subscriber has no caller to answer, so "observed" means
 * written to the log with the context only the reactor knows — which order
 * triggered the issuance, and which number it drew. Three things were swallowed
 * here and each now has a distinct outcome:
 *
 *   - a **non-sent dispatch**: `{ sent, reason }` was discarded exactly as the
 *     plugin-body closure it was lifted out of discarded it, so an invoice that
 *     was issued and never delivered read as success. The reason is recorded.
 *   - a **switched-off module**: the outer `catch {}` absorbed
 *     `ModuleDisabledError`, which is fail-closed turned into fail-open. It is
 *     re-thrown; the EventBus isolates and logs handler throws, so the presence
 *     answer surfaces instead of being confused with a transient failure.
 *   - a **defective settings read**: `catch { trigger = '' }` made every failure
 *     read as "no trigger configured" — the same `''` sentinel D-43 removed from
 *     the dispatcher. Only the two conditions that genuinely mean "not
 *     configured" degrade now.
 *
 * An operator who switched send-on-issue off is *not* a loss and is not logged:
 * that is a configured choice, not an undelivered message.
 *
 * **An invoice that waits is not lost** (issue #2903). While a return of the
 * order has a settlement started and not finished, or one is running, the
 * issuance is refused; the order is recorded as waiting and `resume` issues it
 * the same way — e-mail included — once the return is finished. `resumeAll` is
 * the scheduled pass behind it, for a return that ended without an event and
 * for an event that was lost. What was due once stays due: neither asks the
 * trigger status again. A waiting invoice refused for another reason keeps
 * waiting with that reason, which is logged once, and never holds back the
 * other orders' — nor does its e-mail, which is a step of its own.
 */
export function createAutoIssueReactor(deps: AutoIssueReactorDeps): {
  onOrderStatusChanged: (payload: unknown) => Promise<void>;
  /** Issue the order's waiting invoice, when it has one. */
  resume: (orderId: string) => Promise<void>;
  /** {@link resume} for every order that waits. */
  resumeAll: () => Promise<void>;
} {
  const log: InvoiceEmailLog = deps.log ?? ((message, context): void => console.warn(message, context));

  /**
   * The trigger status, or `''` when the operator has not configured one. The
   * two conditions that degrade, and no others: the setting is not registered
   * yet, or it is scoped to a subset of channels this read is not inside.
   * Anything else — including a `ModuleDisabledError` from the settings port —
   * propagates.
   */
  async function readTrigger(salesChannelId: string): Promise<string> {
    try {
      return await deps.settingsService.get(
        INVOICES_SETTING_CODES.AUTO_ISSUE_TRIGGER_STATUS,
        salesChannelId,
        z.string(),
      );
    } catch (error) {
      if (error instanceof SettingNotRegistered) return '';
      if (error instanceof SettingOutOfScopeForChannel) return '';
      throw error;
    }
  }

  /**
   * Issue the order's VAT invoice and answer it, or record why it was not
   * issued. `waiting`: the order already waits, and keeps the reason.
   */
  async function issueFor(orderId: string, waiting: boolean): Promise<InvoiceDetail | null> {
    const em = deps.emFactory();
    const existing = await em.findOne(Invoice, { orderId, kind: 'invoice' });
    if (existing) {
      // Idempotent. A document imported while the order waited ends the wait.
      await deps.deferred.withdraw(orderId, 'invoiced');
      return null;
    }

    try {
      return await deps.invoiceService.issue(orderId, 'invoice', { issuedBy: 'system' });
    } catch (error) {
      // Narrow and after the fact: the order has already moved status and
      // manual issuance stays available, so a failed automatic attempt must
      // not take the subscriber down. A switched-off module is not that — it
      // is a presence answer about the whole operation and is re-thrown; for an
      // order that waits, one that is not this module's is a reason it waits.
      if (error instanceof ModuleDisabledError && (!waiting || isThisModuleOff(error))) throw error;
      const waitsFor = unfinishedReturnOf(error);
      if (waitsFor) {
        // The settlement can finish between the refusal and the record of the
        // wait, and its event then finds none: asked once more after writing.
        return (await deps.deferred.defer({ orderId, ...waitsFor })) ? issueFor(orderId, true) : null;
      }
      // Another attempt issued it in the meantime: nothing was lost.
      if (
        error instanceof HttpError &&
        error.code === ERROR_CODES.VERSION_CONFLICT &&
        (await deps.emFactory().findOne(Invoice, { orderId, kind: 'invoice' }))
      ) {
        return null;
      }
      // An order refunded in full before it was invoiced is not invoiced at
      // all (owner ruling of 2026-10-24), nor is one returned in full
      // (product-owner ruling on F4, review of PR #865): skipped, and the log
      // says why, and which of the two.
      if (error instanceof HttpError && error.code === ERROR_CODES.INVOICE_ORDER_REFUNDED) {
        await deps.deferred.withdraw(orderId, ERROR_CODES.INVOICE_ORDER_REFUNDED);
        const cause = (error.details as { reason?: unknown } | undefined)?.reason;
        log('[invoices] the order was not auto-invoiced: it was refunded or returned in full', {
          orderId,
          reason: ERROR_CODES.INVOICE_ORDER_REFUNDED,
          ...(typeof cause === 'string' ? { cause } : {}),
        });
        return null;
      }
      const code = error instanceof HttpError ? error.code : ERROR_CODES.INTERNAL;
      if (waiting && !(await deps.deferred.refused(orderId, code))) return null;
      log('[invoices] the order was not auto-invoiced', {
        orderId,
        error: error instanceof Error ? error.message : error,
      });
      return null;
    }
  }

  /** E-mail the issued invoice, or record why it was not sent. */
  async function send(detail: InvoiceDetail, orderId: string): Promise<void> {
    const dispatcher = deps.emailDispatcher;
    if (!dispatcher) {
      // Same situation the dispatcher names `no_sender`, one layer earlier:
      // there is no dispatcher to name it, so the reactor does.
      log(NOT_EMAILED, {
        invoiceId: detail.id,
        orderId,
        number: detail.number,
        reason: 'no_sender',
      });
      return;
    }
    if (detail.status === 'pending') return;

    // Nothing catches here: `issued` contains its own failures and names
    // them in the result (FR-029), and the one thing it re-throws is a
    // presence answer that must reach the bus. `null`: the setting is off, or
    // the queue has it (issue #3513), and its job logs what becomes of it.
    const result = await dispatcher.issued(detail.id);
    if (result === null || result.sent) return;
    log(NOT_EMAILED, {
      invoiceId: detail.id,
      orderId,
      number: detail.number,
      reason: result.reason,
    });
  }

  async function resume(orderId: string): Promise<void> {
    if (!(await deps.deferred.find(orderId))) return;
    const detail = await issueFor(orderId, true);
    if (!detail) return;
    try {
      await send(detail, orderId);
    } catch (error) {
      if (isThisModuleOff(error)) throw error;
      log(NOT_EMAILED, {
        invoiceId: detail.id,
        orderId,
        number: detail.number,
        error: error instanceof Error ? error.message : error,
      });
    }
  }

  /** One order that fails is logged and tried again on the next pass; the others are not held back. */
  async function resumeOne(orderId: string): Promise<void> {
    try {
      await resume(orderId);
    } catch (error) {
      if (isThisModuleOff(error)) throw error;
      log('[invoices] the waiting invoice was not looked at', {
        orderId,
        error: error instanceof Error ? error.message : error,
      });
    }
  }

  return {
    async onOrderStatusChanged(payload: unknown): Promise<void> {
      const p = payload as { orderId?: string; salesChannelId?: string; to?: string };
      if (!p.orderId || !p.salesChannelId || !p.to) return;
      const trigger = await readTrigger(p.salesChannelId);
      if (!trigger || trigger !== p.to) return;
      const detail = await issueFor(p.orderId, false);
      if (detail) await send(detail, p.orderId);
    },
    resume,
    resumeAll: () => deps.deferred.forEachWaiting(resumeOne),
  };
}

/** `invoices` itself is off, which ends the work; any other module's absence is one order's reason. */
const isThisModuleOff = (error: unknown): boolean =>
  error instanceof ModuleDisabledError && error.moduleId === 'invoices';

/** The return the refusal says the invoice waits for, or `null` when it was refused for another reason. */
function unfinishedReturnOf(error: unknown): { returnCaseId: string | null; returnReference: string | null } | null {
  if (!(error instanceof HttpError)) return null;
  const details = (error.details ?? {}) as { code?: unknown; returnCaseId?: unknown; reference?: unknown };
  if (error.code === ERROR_CODES.INVOICE_RETURN_UNFINISHED) {
    return { returnCaseId: String(details.returnCaseId), returnReference: String(details.reference) };
  }
  // A settlement held the order's returns lock for longer than issuing waits.
  if (error.code === ERROR_CODES.VERSION_CONFLICT && details.code === 'settlement_in_progress') {
    return { returnCaseId: null, returnReference: null };
  }
  return null;
}
