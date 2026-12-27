---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-invoices': patch
'@endora-commerce/mod-returns': patch
---

The e-mails about an issued document are no longer lost when the backend restarts or the mail server does not answer for a moment (issue #3513).

- `invoices`: the e-mail about an invoice issued automatically, an invoice whose number the accounting system assigned, and a correction leaves from the new queue `invoices.issued.email`. A failed sending is tried up to five times; whoever already got the e-mail does not get it again. `invoices.email.send_on_issue` is read when the job runs. Without a queue connection the e-mail is sent at once, as before.
- `returns`: the debit note's e-mail is a job of `returns-notifications`, which decides at each attempt whether the buyer may open the return.
- `debitNotePort.emailForReturn` is asked from that job. It answers once the e-mail is sent and fails when the sending is worth another attempt; in a replaced port, let the mail server's error through.
