import { UnrecoverableError } from 'bullmq';
import { describeEmailFailure } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';

/**
 * What a job that sends an e-mail fails with. Redis keeps the error of a failed job, so it names the
 * code and the SMTP status and never quotes the mail server, whose answer holds the address
 * (`describeEmailFailure`). A switched-off module and a refusal for good fail the job for good; the
 * retries take the rest.
 */
export function emailJobError(error: unknown): Error {
  if (error instanceof ModuleDisabledError) return new UnrecoverableError(error.message);
  const { text, permanent } = describeEmailFailure(error);
  const message = `the e-mail was not sent: ${text}`;
  return permanent ? new UnrecoverableError(message) : new Error(message);
}
