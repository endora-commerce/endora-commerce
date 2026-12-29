---
"@endora-commerce/mod-quote-requests": patch
---

On the *New quote* page, the prices of added lines are now fetched in batches instead of one request per line (issue #3742). Lines added together, such as one confirm of *Browse products*, go in one request of up to 200 lines, with at most two requests at a time, so 1,000 lines take about five requests instead of 1,000. Each price is matched to its own line, so a line never gets another line's price, and a line the server returns no price for shows "no price yet". The rules for failed requests stay the same, but now apply to a whole batch: a failed batch is asked again as a batch, only for its lines that still need that price, and if it keeps failing only its own lines say that their price could not be loaded.
