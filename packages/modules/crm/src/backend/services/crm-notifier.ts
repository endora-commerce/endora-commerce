import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminNotificationMessage, AdminNotificationRecordPort, OpportunityDocumentKind, RecordAdminNotificationInput } from '@endora-commerce/contracts';
import { effectiveState, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { OpportunityLinkTargetOf, OpportunityQuoteTarget } from './opportunity-link-target.js';

/** `not-present` is the operator's choice — the bell is switched off — never a failure. */
export type CrmNotificationOutcome = 'recorded' | 'not-present';

export type CrmNotificationKind =
  | 'crm.opportunity.assigned'
  | 'crm.opportunity.message'
  | 'crm.opportunity.mention'
  | 'crm.opportunity.event_reminder'
  /**
   * `specs/224-crm-stalled-opportunities/` — a stay passed its status's idle threshold: told to
   * the assignee (`stalled`) or, with nobody usable assigned, to the Organization's default
   * representative (`stalled_unassigned`), or many at once as one summary (`stalled_digest`).
   */
  | 'crm.opportunity.stalled'
  | 'crm.opportunity.stalled_unassigned'
  | 'crm.opportunity.stalled_digest'
  /**
   * `specs/193-admin-form-extensions/` D-300.60 — a field rule refused the
   * Opportunity a placed document was owed. About the document: it carries no
   * Opportunity.
   */
  | 'opportunity_auto_create_refused';

/**
 * What a bell entry says, twice over: the finished English sentence, and the
 * address of its template in this module's bundle with the params that fill it.
 *
 * An entry is one row read by several administrators, each in a language of
 * their own, so it cannot be translated when it is written
 * (`specs/conventions/module-i18n.md`): the Admin UI resolves `titleMessage`
 * in the reader's language and shows `title` whenever it cannot — this module
 * switched off, a consumer that predates the field.
 */
export interface CrmNotificationText {
  title: string;
  titleMessage: AdminNotificationMessage;
  /** A second sentence, for an entry that has one (the refused automatic creation). */
  body?: string;
  bodyMessage?: AdminNotificationMessage;
}

const message = (
  key: string,
  params: Record<string, string>,
  part: 'title' | 'body' = 'title',
): AdminNotificationMessage => ({
  scope: 'crm',
  key: `notifications.${key}.${part}`,
  params,
});

/**
 * Every sentence this module records in the bell, each beside its key.
 *
 * A sentence names an Opportunity **by its number** and a colleague by their
 * name, and nothing else: a bell is read outside the tenant scope, so never a
 * title and never a text. The params are held to the same rule by
 * construction — `crm-notifier.test.ts` proves that the English template
 * filled with them is the sentence, so they cannot say more than it does.
 *
 * A mention with no known author is a sentence of its own rather than the
 * other one with a blank: a template cannot drop a clause.
 *
 * **One sentence departs from that rule, and says so** (research N-CAL7, the
 * owner's open question OQ-5): the reminder of an Event names the Event and
 * when it starts, because a reminder has to say of what. Never the Event's
 * description and never the Opportunity's title — the function takes neither.
 * The recipient's reach to the Opportunity is established at the moment of
 * sending, and the name is a short line a colleague wrote in order to be shown
 * at that moment. `when` arrives already worded (`domain/event-time.ts`): a
 * bell param is a string and the bell knows nothing of the Event's zone. Two
 * keys, timed and all-day, for the reason a mention has two.
 */
export const crmNotificationText = {
  assigned: (number: string): CrmNotificationText => ({
    title: `Opportunity ${number} was assigned to you`,
    titleMessage: message('assigned', { number }),
  }),
  message: (number: string): CrmNotificationText => ({
    title: `New message on opportunity ${number}`,
    titleMessage: message('message', { number }),
  }),
  mention: (number: string, authorName: string | null): CrmNotificationText =>
    authorName === null
      ? {
          title: `You were mentioned in opportunity ${number}`,
          titleMessage: message('mention', { number }),
        }
      : {
          title: `${authorName} mentioned you in opportunity ${number}`,
          titleMessage: message('mentionByAuthor', { author: authorName, number }),
        },
  /**
   * D-300.60 — a field rule refused the Opportunity a placed document was
   * owed. **The one sentence that names a document's number rather than an
   * Opportunity's**, and nothing else: there is no Opportunity to name, and a
   * number is still never a name or a text.
   */
  opportunityAutoCreateRefused: (documentNumber: string): CrmNotificationText => ({
    title: `No opportunity was created for ${documentNumber}`,
    titleMessage: message('opportunityAutoCreateRefused', { documentNumber }),
    body: `A field rule refused the opportunity created automatically for ${documentNumber}. Create it by hand once the rule allows it.`,
    bodyMessage: message('opportunityAutoCreateRefused', { documentNumber }, 'body'),
  }),
  /**
   * `specs/224-crm-stalled-opportunities/` — a stay passed its threshold. The number, the status's
   * name and the threshold, nothing else (FR-027). `days` is the threshold; `d` reads in both
   * languages, as a bell param cannot carry a pre-worded plural.
   */
  stalled: (stall: { number: string; status: string; days: number }): CrmNotificationText => ({
    title: `Opportunity ${stall.number} has passed the alert threshold of ${stall.status} (${stall.days} d)`,
    titleMessage: message('stalled', { number: stall.number, status: stall.status, days: String(stall.days) }),
  }),
  /** The same, told to the default representative because nobody usable is assigned (owner ruling on OQ-3). */
  stalledUnassigned: (stall: { number: string; status: string; days: number }): CrmNotificationText => ({
    title: `Opportunity ${stall.number} has passed the alert threshold of ${stall.status} (${stall.days} d) and nobody usable is assigned to it`,
    titleMessage: message('stalledUnassigned', { number: stall.number, status: stall.status, days: String(stall.days) }),
  }),
  /** FR-026 — more than five at once for one person: one summary, saying how many reached them as default representative. */
  stalledDigest: (digest: { count: number; unassigned: number }): CrmNotificationText =>
    digest.unassigned > 0
      ? {
          title: `${digest.count} opportunities have stalled; nobody usable is assigned to ${digest.unassigned} of them`,
          titleMessage: message('stalledDigestUnassigned', {
            count: String(digest.count),
            unassigned: String(digest.unassigned),
          }),
        }
      : {
          title: `${digest.count} opportunities have stalled`,
          titleMessage: message('stalledDigest', { count: String(digest.count) }),
        },
  /** What a reminder says once the Event's name was removed (issue #3914). */
  eventReminderErased: (number: string): CrmNotificationText => ({
    title: `Reminder of an event — opportunity ${number}`,
    titleMessage: message('eventReminderErased', { number }),
  }),
  eventReminder: (event: { name: string; when: string; number: string; allDay: boolean }): CrmNotificationText => {
    const { name, when, number } = event;
    return event.allDay
      ? {
          title: `Reminder: ${name}, all day on ${when} — opportunity ${number}`,
          titleMessage: message('eventReminderAllDay', { name, when, number }),
        }
      : {
          title: `Reminder: ${name}, ${when} — opportunity ${number}`,
          titleMessage: message('eventReminder', { name, when, number }),
        };
  },
};

/** A bell entry about an Opportunity. */
export interface CrmOpportunityNotification extends CrmNotificationText {
  kind: Exclude<CrmNotificationKind, 'opportunity_auto_create_refused' | 'crm.opportunity.stalled_digest'>;
  /** The administrator the bell entry is for. */
  targetAdminUserId: string;
  opportunityId: string;
  /** The Event the entry is about: the link then opens the Opportunity on its Events tab, with that Event marked. */
  eventId?: string;
}

/**
 * D-300.60 — the bell entry about a placed document a field rule left without
 * its Opportunity. It links to the document while the document's module is
 * present.
 */
export interface CrmDocumentNotification extends CrmNotificationText {
  kind: 'opportunity_auto_create_refused';
  targetAdminUserId: string;
  documentKind: OpportunityDocumentKind;
  documentId: string;
  documentNumber: string;
  organizationId: string;
  /** There is no Opportunity: the document has none (stated, so a reader of either kind may ask). */
  opportunityId?: never;
}

/**
 * `specs/224-crm-stalled-opportunities/` FR-026 — one summary of many stalled Opportunities for
 * one recipient. It names no Opportunity: it is about its recipient, and leads to the stalled
 * opportunities its reader may see, in either mode — `/crm/opportunities/stalled`, which in
 * quote-led mode opens the Quotes board with *Stalled only* on.
 */
export interface CrmStallDigestNotification extends CrmNotificationText {
  kind: 'crm.opportunity.stalled_digest';
  targetAdminUserId: string;
  opportunityId?: never;
}

export type CrmNotification = CrmOpportunityNotification | CrmDocumentNotification | CrmStallDigestNotification;

/** Where a document's admin page is, and the module it belongs to. */
const DOCUMENT_PAGES: Readonly<Record<OpportunityDocumentKind, { readonly module: string; readonly path: (id: string) => string }>> = {
  order: { module: 'orders', path: (id) => `/orders/${id}` },
  quote_request: { module: 'quote_requests', path: (id) => `/quote-requests/${id}` },
};

/** Takes an Event's name out of the reminders the bell keeps, on the caller's transaction (issue #3914). */
export interface CrmReminderNames {
  /** With the bell off its entries cannot be reached: a later pass does them. */
  isPresent(): boolean;
  eraseWithin(em: EntityManager, opportunity: { readonly id: string; readonly number: string }): Promise<number>;
}

export function createCrmReminderNames(
  adminNotifications: AdminNotificationRecordPort<EntityManager>,
  isPresent: (moduleId: string) => boolean = (moduleId) => effectiveState.isPresent(moduleId),
): CrmReminderNames {
  return {
    isPresent: () => isPresent('admin_notifications'),
    eraseWithin: (em, opportunity) =>
      adminNotifications.rewordBySubjectWithin(em, {
        subjectType: 'crm_opportunity',
        subjectId: opportunity.id,
        kind: 'crm.opportunity.event_reminder',
        sourceModuleId: 'crm',
        ...crmNotificationText.eventReminderErased(opportunity.number),
      }),
  };
}

export interface CrmNotifier {
  /** With `em` an entry about an Opportunity is written on the caller's transaction, and commits with it. */
  notify(notification: CrmNotification, em?: EntityManager): Promise<CrmNotificationOutcome>;
}

/**
 * Where a bell entry about an Opportunity leads: its detail screen in the
 * Admin UI — on the Events tab with one Event marked, when the entry is about
 * an Event. A tab id is part of an address (`src/admin/pages/opportunity-detail/tabs.ts`).
 *
 * `specs/209-quote-led-crm/` research R-13 — an active quote's Opportunity
 * (`quote`, resolved by `opportunity-link-target.ts`) is shown on its quote's
 * page, on the quote's CRM events tab for an Event; for a reader who may not
 * open quotes there is no link at all (`null`, A-4). Pure: the caller resolves.
 */
export function opportunityLinkPath(
  opportunityId: string,
  about: { eventId?: string } = {},
  quote: OpportunityQuoteTarget | null = null,
): string | null {
  if (quote) {
    if (!quote.mayOpen) return null;
    const page = `/quote-requests/${quote.quoteRequestId}`;
    return about.eventId ? `${page}?tab=crm.events&event=${about.eventId}` : page;
  }
  const path = `/crm/opportunities/${opportunityId}`;
  return about.eventId ? `${path}?tab=events&event=${about.eventId}` : path;
}

/** The longest sentence `admin_notifications` stores as an entry's `title`. */
export const BELL_TITLE_MAX_LENGTH = 255;

/**
 * The finished sentence, cut to what a bell entry holds.
 *
 * Only a reminder can be too long — it is the one sentence that carries a text
 * somebody typed, an Event's name of up to 200 characters — and the bell
 * refuses an over-long title with an error, which for a reminder meant a claim
 * given back every minute for a day and then *missed* (research N-CALR6). The
 * cut is to the stored English sentence alone: the `titleMessage` params, which
 * are what the Admin UI words the entry from, keep the name whole.
 */
export function bellTitle(sentence: string): string {
  return sentence.length <= BELL_TITLE_MAX_LENGTH
    ? sentence
    : `${sentence.slice(0, BELL_TITLE_MAX_LENGTH - 1)}…`;
}

/**
 * Bell entries about an Opportunity, through `admin_notifications`' own port.
 *
 * That module is operator-switchable and this module only *degrades* without
 * it (the manifest's `degrades-without` edge): an assignment or a message
 * succeeds either way, and with the bell off nobody is told. So presence is
 * **decided first**, outside any `try` — a closed gate throws rather than
 * answering, and a refusal caught afterwards would be indistinguishable from a
 * defect. Nothing here catches anything.
 *
 * A function rather than an object literal at the composition site, as
 * `catalog`'s recorder is and for its reason: `check:port-catches` follows the
 * port through the value.
 */
export function createCrmNotifier(
  adminNotifications: AdminNotificationRecordPort<EntityManager>,
  /** Whether a module is present — the platform's effective state; a test's own. */
  isPresent: (moduleId: string) => boolean = (moduleId) => effectiveState.isPresent(moduleId),
  /** `specs/209-quote-led-crm/` R-13 — where a link leads for the entry's recipient; absent, the CRM's page. */
  linkTarget: OpportunityLinkTargetOf = async () => null,
): CrmNotifier {
  return {
    async notify(notification: CrmNotification, em?: EntityManager): Promise<CrmNotificationOutcome> {
      if (!isPresent('admin_notifications')) return 'not-present';
      const text = {
        title: bellTitle(notification.title),
        titleMessage: notification.titleMessage,
        ...(notification.body === undefined ? {} : { body: notification.body }),
        ...(notification.bodyMessage === undefined ? {} : { bodyMessage: notification.bodyMessage }),
      };
      if (notification.kind === 'opportunity_auto_create_refused') {
        const page = DOCUMENT_PAGES[notification.documentKind];
        await adminNotifications.record({
          audience: 'admin_user',
          targetAdminUserId: notification.targetAdminUserId,
          kind: notification.kind,
          subjectType: notification.documentKind,
          subjectId: notification.documentId,
          ...text,
          linkPath: isPresent(page.module) ? page.path(notification.documentId) : null,
        });
        return 'recorded';
      }
      if (notification.kind === 'crm.opportunity.stalled_digest') {
        await adminNotifications.record({
          audience: 'admin_user',
          targetAdminUserId: notification.targetAdminUserId,
          kind: notification.kind,
          subjectType: 'crm_opportunity_stall',
          subjectId: notification.targetAdminUserId,
          ...text,
          linkPath: '/crm/opportunities/stalled',
        });
        return 'recorded';
      }
      const entry: RecordAdminNotificationInput = {
        audience: 'admin_user',
        targetAdminUserId: notification.targetAdminUserId,
        kind: notification.kind,
        subjectType: 'crm_opportunity',
        subjectId: notification.opportunityId,
        ...text,
        linkPath: opportunityLinkPath(
          notification.opportunityId,
          notification.eventId ? { eventId: notification.eventId } : {},
          await linkTarget(notification.opportunityId, notification.targetAdminUserId),
        ),
      };
      if (em) adminNotifications.recordWithin(em, entry);
      else await adminNotifications.record(entry);
      return 'recorded';
    },
  };
}

/**
 * Tell somebody about a write **that has already committed**
 * (`specs/143-crm-sales-opportunities/research.md` N-R12).
 *
 * The assignment, or the message, is stored by the time anybody is told. If
 * telling fails — the bell's store, or the reach lookup that precedes it — the
 * request would answer 500 for a write that happened, and a client that
 * retries would post the message twice. So the failure is tolerated here,
 * narrowly and on purpose: it is logged and the caller goes on to answer what
 * it wrote. A module switched off is not a failure of this kind and is thrown
 * as it is.
 */
export async function tellAfterCommit(opportunityId: string, tell: () => Promise<void>): Promise<void> {
  try {
    await tell();
  } catch (error) {
    rethrowIfModuleDisabled(error);
    console.warn('crm: a notification about a committed change could not be written', {
      opportunityId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
