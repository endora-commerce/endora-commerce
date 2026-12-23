---
title: Filter landing pages
description: Chosen filter combinations of a category, each served as a page of its own per sales channel and language
---

# Filter landing pages (`filter_landing_pages`)

A filter landing page is a chosen filter combination of a category — for example *Drills* filtered
to the brand *Bosch* — served at an address of its own, with its own title, description, heading and
content, on one sales channel and in each of the channel's languages.

Saving or deleting a landing page cannot be undone. Each save and delete is in the audit log, which
records the size and a hash of the content, not the content itself.

## Changed addresses and URL redirects

A landing page's address is made of its category's URL key and the page's own URL key, so it changes
when either changes. While the URL redirects module is on, the old address then redirects
permanently (`308`) to the new one, in one hop, in the same language — also after several changes,
and for every landing page of a category whose key changed. The redirect applies only while the old
address is not in use, so a page that later takes that address is served there. URL redirects picks
up a change within seconds, and within 15 minutes at the latest.

No redirect is made for a change saved while URL redirects is off, and none from the addresses of a
deleted landing page or of a removed language version: those answer "not found". To send their
visitors elsewhere, add a rule in URL redirects.

A landing page that is not served — inactive, with a filter value that no longer exists, or under a
category visitors cannot reach — is not reported to URL redirects as a page in use. A rule an operator set
up for its address, for example to send visitors to the category, then applies. Its old addresses
keep their redirects, which lead to the page again once it is served.

A redirect rule may also target a landing page: in a rule file, `target_type` `filter_landing_page`
and `target` `<sales channel code>/<landing page code>`.

When a save would give a landing page an address where a URL redirects rule starts — a rule made
by hand or one made automatically — the editor names each such address and says what the rule does
there: a rule that always redirects keeps visitors from the page, and a rule that redirects only when
no page is found gives way to it. The page is saved only once you confirm; cancelled, nothing is
saved. An address the page already had is not asked about again. While URL redirects is off there is
no such question.

This page grows with the feature; the storefront, sitemap and file sections follow as they ship.
