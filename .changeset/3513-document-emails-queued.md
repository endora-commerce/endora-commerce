---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-invoices': patch
'@endora-commerce/mod-returns': patch
---

The e-mails about an issued document are no longer lost when the backend restarts or the mail server does not answer for a moment (issue #3513).

- `invoices`: the e-mail about an invoice issued automatically, an invoice whose number the accounting system assigned, and a correction leaves from the new queue `invoices.issued.email`. A failed sending is tried up to five times; whoever was already told is left out, except when the process stops right after the mail server took the message. A process that stops between storing the document and queuing its e-mail sends none; for an invoice numbered by the accounting system, the system's repeated report of the number then sends it, within seven days of the invoice's creation. `invoices.email.send_on_issue` is read when the job runs. Without a queue connection the e-mail is sent at once, as before.
- `returns`: the debit note's e-mail is a job of `returns-notifications`, which decides at each attempt whether the buyer may open the return. Without a queue connection, or while `invoices` is off when the job runs, the e-mail is not sent and the log says so.
- `debitNotePort.emailForReturn` is asked from that job. It answers once the e-mail is sent and fails when the sending is worth another attempt; in a replaced port, let the mail server's error through.
