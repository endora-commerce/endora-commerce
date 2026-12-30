# Notification matrix: amendment to 179

One row is added to `specs/179-rfq-and-customer-notifications/contracts/notification-matrix.md`. It is the row of `offer_rejected` with another source.

| Change | When | Source event | Customer e-mail | Customer centre | Customer push | Admin bell | Admin e-mail |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `change_requested` | a buyer asks for a change | `change-requested` | C | C − actor | C − actor | O | – |

| E-mail code | Change | Variables beside the shared ones |
| --- | --- | --- |
| `quote_request_customer_change_requested` | `change_requested` | `actor.name`, `comment` |

The customer's comment is in the e-mail only. The bell, the centre and push name the quote's number.
