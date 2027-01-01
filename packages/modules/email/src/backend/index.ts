import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CustomerAccountReadPort,
  EmailBlockRendererRegistryPort,
  EmailDeliveryAnonymizationPort,
  EmailDeliveryErasurePort,
  EmailDeliveryMessageErasurePort,
  EmailDeliveryRecorder,
  EmailMailerPort,
} from '@endora-commerce/contracts';
import { effectiveState, lazyPort, type AuditPort, type ModuleContext } from '@endora-commerce/platform/kernel';

import { assertProductionMailTransport } from './production-transport.js';
import { resolveSmtpUrlFromEnv } from './resolve-smtp-url.js';
import { EmailBlockRendererRegistry } from './services/email-block-renderer-registry.js';
import { ConsoleMailer } from './services/mailer.js';
import { PersistentEmailDeliveryRecorder } from './services/email-delivery-recorder.js';
import { EmailDeliveryAnonymizationService, EmailDeliveryErasure } from './services/email-delivery-anonymization-service.js';
import { RecordingMailer } from './services/recording-mailer.js';
import { SmtpMailer } from './services/smtp-mailer.js';
import { EmailDelivery } from './entities/email-delivery.entity.js';

/**
 * The Email module's backend entry point — converted to feature 072's
 * `registerModule` contract (T079).
 *
 * `email` owns no route and no worker: it is the platform's mailer seam, and
 * everything it contributes is three registrations. Before this conversion the
 * *driver decision* — SMTP when the environment configures one, console
 * otherwise — lived in `composition.ts`, while the test harness and two other
 * modules each carried their own `new ConsoleMailer()` fallback. Four places
 * decided which mailer the platform uses; now the module does.
 *
 * It owns one entity since D-59: the transport is where a message's fate is
 * decided, so it is where the record of that fate belongs.
 */

/** What `email` resolves from the container, and the names it owns. */
export interface EmailCradle {
  /**
   * The nodemailer connection URL, or `null` for the console driver. A
   * registration rather than an inline `process.env` read so a composition
   * root can pin it — the test harness relies on the environment carrying no
   * SMTP configuration, and a name is something it can assert on.
   */
  readonly emailSmtpUrl: string | null;
  readonly emFactory: () => EntityManager;
  /** The platform's audit writer: the anonymisation step records what it changed. */
  readonly auditLogService: AuditPort;
  /**
   * The driver — SMTP or console. Separated from `emailMailer` by D-59 so the
   * delivery record wraps *the driver*, which is what makes the record
   * unforgettable: a module resolves `emailMailer` and gets the recording one,
   * with no way to reach the bare transport by accident.
   */
  readonly emailTransport: EmailMailerPort;
  /** Where every delivery decision is written (D-59). */
  readonly emailDeliveryRecorder: EmailDeliveryRecorder;
  /**
   * This module's step in `customers`' anonymisation sweep (issue #928): the
   * records of the e-mails sent to the anonymised address lose what they hold
   * about the person.
   */
  readonly emailDeliveryAnonymizationPort: EmailDeliveryAnonymizationPort;
  readonly emailDeliveryErasurePort: EmailDeliveryErasurePort;
  /**
   * Issue #3755 — the delivery records of one message lose what they hold
   * about the person: a message sent to an address after its erasure.
   */
  readonly emailDeliveryMessageErasurePort: EmailDeliveryMessageErasurePort;
  /**
   * The platform's transactional mailer. Consumed by every sending module,
   * against the `EmailMailerPort` contract since feature 075's Phase P.
   *
   * Still `ctx.di.register` rather than `providePort`: this module's manifest
   * declares it non-deactivatable, so a gate on its effective state could never
   * close, and a port advertising a 503 the platform cannot produce is worse
   * than no port. The contract type says the same thing where a consumer reads
   * it — which is the whole of what Phase P changes here.
   */
  readonly emailMailer: EmailMailerPort;
  /**
   * E-mail block renderers the composed modules contribute (feature 141). A
   * contribution registry: registered, never provided as a port. The policy
   * for an absent contributor is stated at the class.
   */
  readonly emailBlockRendererRegistry: EmailBlockRendererRegistryPort;
}

export function registerModule(ctx: ModuleContext): void {
  // Issue #1393 — a production instance with no mail transport does not boot,
  // rather than delivering every message to the log.
  assertProductionMailTransport();

  // Issue #928 — the anonymisation's step over the records of sent e-mails. A published port since issue #3955:
  // `customer_accounts` acknowledges the edge, and an acknowledged edge needs a gate to answer for it.
  ctx.di.providePort<EmailDeliveryAnonymizationPort>(
    'emailDeliveryAnonymizationPort',
    ctx
      .asFunction(
        ({ emFactory, auditLogService }: EmailCradle): EmailDeliveryAnonymizationPort =>
          new EmailDeliveryAnonymizationService(emFactory, auditLogService),
      )
      .singleton(),
  );

  ctx.di.register({
    emailSmtpUrl: ctx.asFunction((): string | null => resolveSmtpUrlFromEnv()).singleton(),

    // Singleton, matching what the composition root constructed once at boot:
    // `SmtpMailer` holds a nodemailer transport with its own connection pool,
    // and `ConsoleMailer` deduplicates on `messageId`, so both are wrong as
    // per-resolution instances.
    emailTransport: ctx
      .asFunction(
        ({ emailSmtpUrl }: EmailCradle): EmailMailerPort =>
          emailSmtpUrl ? new SmtpMailer(emailSmtpUrl) : new ConsoleMailer(),
      )
      .singleton(),

    // Resolved by `transactional_emails` as well, for the three outcomes it
    // decides before the transport is ever reached. An ordinary registration
    // rather than a `providePort`, exactly like `emailMailer`: `email` is
    // non-deactivatable (074, C3), so a gate over it could never close.
    emailDeliveryRecorder: ctx
      .asFunction(
        ({ emFactory }: EmailCradle): EmailDeliveryRecorder =>
          new PersistentEmailDeliveryRecorder(emFactory),
      )
      .singleton(),

    // Issue #3915 — what other modules' erasure passes may ask, marked in `erasurePorts.grants`.
    emailDeliveryErasurePort: ctx
      .asFunction(
        (): EmailDeliveryErasurePort =>
          new EmailDeliveryErasure(
            lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            lazyPort<EmailDeliveryAnonymizationPort>(ctx, 'emailDeliveryAnonymizationPort'),
          ),
      )
      .singleton(),

    // Issue #3755 — the same scrub for the records of one message id, for a
    // message sent to an address erased just before it. Plain, as above.
    emailDeliveryMessageErasurePort: ctx
      .asFunction(
        ({ emFactory, auditLogService }: EmailCradle): EmailDeliveryMessageErasurePort =>
          new EmailDeliveryAnonymizationService(emFactory, auditLogService),
      )
      .singleton(),

    emailMailer: ctx
      .asFunction(
        ({ emailTransport, emailDeliveryRecorder }: EmailCradle): EmailMailerPort =>
          new RecordingMailer(emailTransport, emailDeliveryRecorder),
      )
      .singleton(),

    /**
     * `specs/141-module-block-renderers/` — the contributed e-mail block
     * seam, a **contribution registry** and a plain `di.register` on purpose:
     * a contributor pushes its renderers from `ctx.onBoot`, which runs whatever
     * any module's effective state is. Presence is answered per render, keyed
     * on the contributor recorded with each block — `presenceOf` rather than
     * `isPresent`, because an overlay module's id is one no manifest declares
     * and collapsing "unknown" into "absent" would filter the seam away.
     */
    emailBlockRendererRegistry: ctx
      .asFunction(
        (): EmailBlockRendererRegistryPort =>
          new EmailBlockRendererRegistry((moduleId) => effectiveState.presenceOf(moduleId), ctx.log),
      )
      .singleton(),
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  EmailDelivery,
];
