import { defineUrlErrors } from '../url-errors';

/**
 * `specs/191-membership-join-requests/` — what the account home says about a
 * refused withdrawal (`/account?joinRequestError=<code>`). A code travels,
 * never a sentence (issue #740).
 */
export const JOIN_REQUEST_NOTICE_ERRORS = defineUrlErrors({
  api: { ORGANIZATION_JOIN_REQUEST_DECIDED: 'account.joinRequest.error.decided' },
  own: { FAILED: 'account.joinRequest.error.failed' },
  generic: 'FAILED',
});
