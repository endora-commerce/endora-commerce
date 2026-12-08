import { createHmac } from 'crypto';
import { UnrecoverableError, type Job } from 'bullmq';
import {
  OutboundDestinationRefusedError,
  outboundFetchLike,
  type OutboundGuardOptions,
} from '@endora-commerce/platform/http';
import type { WebhookJobData } from './webhook-queue.js';

/**
 * Worker-side processor: signs the payload with HMAC-SHA-256, POSTs it to the
 * receiver URL, and throws on non-2xx so BullMQ retries (R-13).
 *
 * The POST goes through the platform's outbound guard: the receiver's host is
 * resolved and every address checked when the connection is made, and the
 * connection goes to the address that was checked. A refused destination is
 * recorded with the neutral reason {@link DESTINATION_NOT_ALLOWED} — never the
 * address the name resolved to — and is not retried, because a retry would be
 * refused the same way.
 */

/** The `lastError` of a delivery whose destination was refused. */
export const DESTINATION_NOT_ALLOWED = 'destination not allowed';

export interface DeliveryRecordInput {
  webhookId: string;
  eventId: string;
  eventType: string;
  payload: unknown;
  status: 'succeeded' | 'failed' | 'dead_lettered';
  attemptCount: number;
  lastResponseStatus?: number;
  lastError?: string;
}

export interface ProcessorDependencies {
  /** Injectable for tests; defaults to the guarded outbound request. */
  fetchFn?: typeof fetch;
  /** How the default request judges a destination; the deployment's resolver and allow-list unless given. */
  destination?: OutboundGuardOptions;
  /** Per-attempt timeout in ms. */
  timeoutMs?: number;
  /** Logger for failed deliveries (pino.Logger compatible). */
  onFailure?: (err: unknown, job: Job<WebhookJobData>) => void;
  /**
   * Feature 062 — persistence hook for the `webhook_deliveries` audit trail
   * (typically `WebhookService.recordDelivery`). One row per attempt outcome:
   * `succeeded` on 2xx, `failed` on a retryable attempt, `dead_lettered` on
   * the final exhausted attempt. Best-effort: a bookkeeping failure never
   * changes the delivery outcome.
   */
  recordDelivery?: (input: DeliveryRecordInput) => Promise<unknown>;
}

export function createDeliveryProcessor(deps: ProcessorDependencies = {}) {
  const { fetchFn, timeoutMs = 10_000, onFailure, recordDelivery, destination } = deps;
  const guardedFetch = outboundFetchLike({ ...destination, timeoutMs });

  const record = async (input: DeliveryRecordInput): Promise<void> => {
    if (!recordDelivery) return;
    try {
      await recordDelivery(input);
    } catch {
      // Bookkeeping is best-effort — never let it mask the delivery outcome.
    }
  };

  return async function process(job: Job<WebhookJobData>): Promise<void> {
    const doFetch = fetchFn ?? guardedFetch;
    const { webhookId, url, secret, payload, eventId, eventType } = job.data;
    const body = JSON.stringify(payload);
    const signature = createHmac('sha256', secret).update(body, 'utf8').digest('hex');
    const attemptCount = job.attemptsMade + 1;
    const maxAttempts = job.opts?.attempts ?? 1;

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    let responseStatus: number | undefined;
    try {
      const response = await doFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Event-Id': eventId,
          'X-Webhook-Event-Type': eventType,
          'X-Webhook-Signature-256': signature,
          'X-Webhook-Attempt': String(attemptCount),
        },
        body,
        signal: abort.signal,
      });
      responseStatus = response.status;
      if (!response.ok) {
        throw new Error(`webhook receiver returned ${response.status}`);
      }
      await record({
        webhookId,
        eventId,
        eventType,
        payload,
        status: 'succeeded',
        attemptCount,
        lastResponseStatus: response.status,
      });
    } catch (err) {
      const refused = err instanceof OutboundDestinationRefusedError;
      onFailure?.(refused ? new Error(DESTINATION_NOT_ALLOWED) : err, job);
      await record({
        webhookId,
        eventId,
        eventType,
        payload,
        status: refused || attemptCount >= maxAttempts ? 'dead_lettered' : 'failed',
        attemptCount,
        lastError: refused ? DESTINATION_NOT_ALLOWED : err instanceof Error ? err.message : String(err),
        ...(responseStatus !== undefined ? { lastResponseStatus: responseStatus } : {}),
      });
      if (refused) throw new UnrecoverableError(DESTINATION_NOT_ALLOWED);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
}
