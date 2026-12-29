---
"@endora-commerce/mod-quote-requests": patch
---

Typing on a quote request's edit form (the *Modify* tab) answers faster on a long quote (issue #3700). A keystroke in a line's quantity or agreed price now redraws that line alone, and a keystroke in the header note or the validity days redraws none of the lines; before, every keystroke redrew every line, which at 1,000 lines took about a tenth of a second a key. What the form shows, checks and saves is unchanged.
