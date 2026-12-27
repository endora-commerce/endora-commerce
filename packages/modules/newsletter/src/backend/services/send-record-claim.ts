import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * One run at a time sends a send record, of a campaign (issue #3471) or of an
 * automation's step (issue #3501). It takes the record for a while, and only
 * the run that has it writes what became of it. A finished record is never
 * written again, and one whose run stopped is free again when the time is over.
 */

/**
 * How long one run has a send record to itself. Longer than a send can take by
 * nodemailer's own limits: 2 minutes to connect, 30 seconds for the greeting,
 * 10 minutes of silence.
 */
const CLAIM_MINUTES = 15;

/** Which rows a statement is about, and the values of its placeholders. */
export interface SendRecordFilter {
  /** Put before the statement, e.g. `with unchanged as (…)`. */
  readonly with?: { readonly sql: string; readonly params: readonly unknown[] };
  readonly where: string;
  readonly params: readonly unknown[];
}

/** A send record this run has to itself. */
export interface TakenSendRecord {
  readonly id: string;
  readonly token: string;
  readonly campaignId: string | null;
  readonly subscriberId: string;
}

/** Another run is sending the record; ask again after `retryInMs`, in case that one stopped. */
export interface SendRecordTaken {
  readonly retryInMs: number;
}

export type SendResult =
  | { readonly status: 'sent'; readonly providerMessageId: string | null }
  | { readonly status: 'failed'; readonly error: string }
  | { readonly status: 'skipped' };

const WAITING = `status = 'queued' and (claimed_until is null or claimed_until <= clock_timestamp())`;

async function rowsOf<T>(em: EntityManager, sql: string, params: readonly unknown[]): Promise<T[]> {
  return (await em.getConnection().execute(sql, [...params], 'all', em.getTransactionContext())) as T[];
}

/** Takes the waiting record of `filter` for this run alone. `null`: it is finished, gone, or another run has it. */
export async function takeSendRecord(em: EntityManager, filter: SendRecordFilter): Promise<TakenSendRecord | null> {
  const token = randomUUID();
  const [row] = await rowsOf<{ id: string; campaign_id: string | null; subscriber_id: string }>(
    em,
    `${filter.with?.sql ?? ''}
     update newsletter_send_records
        set claim_token = ?, claimed_until = clock_timestamp() + interval '${CLAIM_MINUTES} minutes'
      where ${filter.where} and ${WAITING}
     returning id, campaign_id, subscriber_id`,
    [...(filter.with?.params ?? []), token, ...filter.params],
  );
  return row ? { id: row.id, token, campaignId: row.campaign_id, subscriberId: row.subscriber_id } : null;
}

/**
 * When a run that could not take the record of `filter` asks again; `null` when
 * the record is finished or gone. Also when it became free since: it still waits.
 */
export async function sendRecordTaken(em: EntityManager, filter: Omit<SendRecordFilter, 'with'>): Promise<SendRecordTaken | null> {
  const [row] = await rowsOf<{ retry_in_ms: number | null }>(
    em,
    `select (extract(epoch from claimed_until - clock_timestamp()) * 1000)::float8 as retry_in_ms
       from newsletter_send_records where ${filter.where} and status = 'queued'`,
    filter.params,
  );
  return row ? { retryInMs: Math.max(1_000, Math.ceil(row.retry_in_ms ?? 0)) } : null;
}

/**
 * Writes what became of a record and ends the claim, only while this run still
 * has it. A run that another one has replaced writes nothing.
 */
export async function finishSendRecord(em: EntityManager, record: TakenSendRecord, result: SendResult): Promise<void> {
  const rows = await rowsOf(
    em,
    `update newsletter_send_records
        set status = ?, provider_message_id = ?, error = ?, claim_token = null, claimed_until = null,
            sent_at = case when ? then clock_timestamp() end
      where id = ? and claim_token = ? and status = 'queued'
     returning id`,
    [
      result.status,
      result.status === 'sent' ? result.providerMessageId : null,
      result.status === 'failed' ? result.error : null,
      result.status === 'sent',
      record.id,
      record.token,
    ],
  );
  if (rows.length === 0) {
    console.warn('[newsletter] a send record was taken over before its result was written', {
      recordId: record.id,
      result: result.status,
    });
  }
}

/** Gives a record back that was not sent, so that the retry can take it at once. */
export async function giveBackSendRecord(em: EntityManager, record: TakenSendRecord): Promise<void> {
  await rowsOf(
    em,
    `update newsletter_send_records set claim_token = null, claimed_until = null where id = ? and claim_token = ? returning id`,
    [record.id, record.token],
  );
}

/** Marks the waiting record of `filter` failed, whose job was tried for the last time. `null`: it does not wait. */
export async function giveUpSendRecord(
  em: EntityManager,
  filter: SendRecordFilter,
  reason: string,
): Promise<{ readonly id: string; readonly campaignId: string | null } | null> {
  const [row] = await rowsOf<{ id: string; campaign_id: string | null }>(
    em,
    `${filter.with?.sql ?? ''}
     update newsletter_send_records
        set status = 'failed', error = ?, claim_token = null, claimed_until = null
      where ${filter.where} and ${WAITING}
     returning id, campaign_id`,
    [...(filter.with?.params ?? []), reason, ...filter.params],
  );
  return row ? { id: row.id, campaignId: row.campaign_id } : null;
}
