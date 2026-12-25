---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

URL redirects: one spelling of an accented address, one answer to "is this rule on a live page", and a tester that tells its results apart (#3147, #2896, #3131).

- **Accented letters.** An address whose accented letters are written as a base letter followed by its accent (Unicode NFD) and the same address in composed letters (NFC) are one address. Both reach the redirect, and two old addresses that differ only in this are one: the second is refused as taken, an import updates the stored rule. The same form is used by loops and chains, automatic redirects, the not-found log and the tester. A rule stored in the decomposed form matches both spellings after its channel's next compile. Targets are sent as they were typed.
- **Live pages.** The rule form, the import, the compile and `rulesAtSources` decide by one function whether a rule is on a live page, and it follows the request-time matcher. A rule without a language at a prefixed address (`/en/lamps`) is now reported over that page when it is saved, not only on *Status per channel*. A rule at an address the storefront only redirects from is no longer reported as hiding the page; an *only if not found* rule there does not apply while the page exists, and the form warns with the new `BEHIND_REDIRECT_TO_LIVE_PAGE`.
- **Rule form.** It warns with the new `TARGET_NOT_A_PAGE` when no page is at the target path; the rule can still be saved. A loop is described once, a refused save does not repeat a refusal already listed, and the option for chains is named as in the import: *Point chains at their final page*.
- **Tester.** An address without an expected one is no longer *Passed*: it is *Redirected*, *Removed (410)*, *No redirect rule* or, in a live run, *Not redirected*. A line that is not an address is reported as such, and a live run sends no request for it.
- `@endora-commerce/contracts`: `urlRedirectSimulateResponseSchema` adds the outcomes `redirected`, `gone`, `no_rule` and `not_an_address`, and the counts `redirected`, `gone`, `noRule` and `notAddresses`; live results add `redirected` and `not_redirected`; new exports `isTestableAddress`, `URL_REDIRECT_TEST_NOT_AN_ADDRESS` and `STOREFRONT_PAGE_SEGMENTS`.
