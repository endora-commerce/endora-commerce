/**
 * Pages whose address carries a bearer credential (`specs/181-guest-complaints/` design review
 * F-2): the guest's tracking page, `/returns/track/<token>`, which reads a case's personal
 * data and writes to it, and the verification page, `/returns/guest/verify?token=…`. And the
 * withdrawal link of an e-mail, `/consent/withdraw/link?token=…` (spec 215): it renders no page of
 * its own, but the outage notice is answered at the address asked for. And `/verify?token=…`,
 * the page that verifies an e-mail address (issue #3174).
 *
 * No such address may reach a third party. The root layout renders no analytics script on
 * such a document, and a client-side navigation into one — where the scripts are already
 * loaded — reports the redacted path (`PageViewTracker`, `sendPageView`). FR-040's
 * `Referrer-Policy: no-referrer` alone does not stop a tag from reading `location`.
 *
 * Pure, so the server layout and the client tracker share one answer. A path may carry the
 * channel's language prefix: one leading segment of a prefix's form is
 * allowed, and no other: `/c/invitations/…` is a category.
 */
const LANGUAGE = '(?:/[a-z]{2,3}(?:-[a-z0-9]{1,8})*)?';
const TRACK = new RegExp(`^(${LANGUAGE}/returns/track)/[^?#]*`);
const VERIFY = new RegExp(`^(${LANGUAGE}/(?:returns/guest/verify|consent/withdraw/link|verify))(?=$|[/?#])`);

/** Whether `path` (path, optional query) is one of them. */
export function isSecretBearingPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return TRACK.test(path) || VERIFY.test(path) || mailedPage(path) !== null;
}

/** `path` with the token replaced by `[token]` and the query dropped; any other path unchanged. */
export function redactSecretPath(path: string): string {
  const track = TRACK.exec(path);
  if (track) return `${track[1]}/[token]`;
  const verify = VERIFY.exec(path);
  if (verify) return verify[1]!;
  return mailedPage(path) ?? path;
}

/**
 * The other pages an e-mail links to: a password reset, an invitation to a company, the
 * newsletter's unsubscribe page, the older address of the e-mail verification, and the
 * registration form when an invitation to register opened it.
 */
const MAILED_PATH = new RegExp(
  `^(${LANGUAGE}/(?:password-reset/confirm|newsletter/unsubscribe|auth/email-verification))(?=$|[/?#])`,
);
const INVITATION = new RegExp(`^(${LANGUAGE}/invitations)/[^?#]*`);
const INVITED_REGISTRATION = new RegExp(`^(${LANGUAGE}/register)/?\\?(?:[^#]*&)?payerInvitation=`);

/** What such a page is reported as; `null` for any other path. */
function mailedPage(path: string): string | null {
  const invitation = INVITATION.exec(path);
  if (invitation) return `${invitation[1]}/[token]`;
  return (MAILED_PATH.exec(path) ?? INVITED_REGISTRATION.exec(path))?.[1] ?? null;
}
