import { resolveSmtpUrlFromEnv } from './resolve-smtp-url.js';

/**
 * Issue #1393 — a production process refuses to boot with no mail transport.
 *
 * With no `SMTP_*` input the driver is the console mailer, which writes every
 * message to the log and delivers it to nobody. That is the development path,
 * and on a production instance it meant order confirmations, password resets
 * and invitations reached no mailbox while nothing told the operator — the
 * defect `newsletter` closed for campaign sends (#1374: never fall back on
 * production).
 *
 * So under `NODE_ENV=production` — what the platform treats as production, read
 * here as the boot-time refusals in `@endora-commerce/platform` read it — the
 * module refuses to register unless a connection resolves, or `MAIL_DRIVER=console`
 * chooses the log by name. The opt-out is the input that already meant
 * "do not deliver"; no new one is minted. Outside production nothing changes.
 *
 * Called from `registerModule`, so every composition of the platform inherits
 * it: the API process, the worker and the `module:*` commands.
 */
export class MailTransportNotConfiguredError extends Error {
  constructor(readonly problem: string) {
    super(
      `Refusing to start with NODE_ENV=production: ${problem} ` +
        'Without a mail transport every e-mail this instance sends is written to the log and ' +
        'delivered to nobody. Set SMTP_URL, or SMTP_HOST and SMTP_PORT (with SMTP_USER and ' +
        'SMTP_PASSWORD where the relay needs them). To write mail to the log on purpose, set ' +
        'MAIL_DRIVER=console.',
    );
    this.name = 'MailTransportNotConfiguredError';
  }
}

function present(value: string | undefined): boolean {
  return (value?.trim() ?? '') !== '';
}

/** What is missing, as one sentence naming the inputs. */
function missingTransport(): string {
  const host = present(process.env['SMTP_HOST']);
  const port = present(process.env['SMTP_PORT']);
  if (host && !port) return 'SMTP_HOST is set but SMTP_PORT is not.';
  if (port && !host) return 'SMTP_PORT is set but SMTP_HOST is not.';
  const driver = process.env['MAIL_DRIVER']?.trim();
  const named = driver ? ` MAIL_DRIVER is "${driver}", which is not "console".` : '';
  return `no mail transport is configured: SMTP_URL is not set, nor SMTP_HOST and SMTP_PORT.${named}`;
}

/**
 * Under `NODE_ENV=production`, refuse to boot when no SMTP connection resolves
 * and the console driver was not chosen explicitly.
 */
export function assertProductionMailTransport(): void {
  if (process.env['NODE_ENV'] !== 'production') return;
  if (resolveSmtpUrlFromEnv() !== null) return;
  if (process.env['MAIL_DRIVER'] === 'console') return;
  throw new MailTransportNotConfiguredError(missingTransport());
}
