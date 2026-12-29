---
"@endora-commerce/mod-quote-requests": patch
---

On the *New quote* page, a line whose price could not be fetched no longer looks like a product without a price (issue #3742). When the server refuses a price request because too many requests were made (429), the page waits as long as the server asks (`Retry-After`) and asks again; a server fault or a lost connection is asked again after a short, growing pause. Each line is asked at most four more times. A line that still has no price then says that its price could not be loaded and offers *Try again*. A refusal of any other kind goes straight to that state. *Create and share* stays disabled while a line has no price, and its reason now says when prices could not be loaded. Adding 1,000 lines at once now prefills every line instead of leaving the last ones empty.
