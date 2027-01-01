---
"@endora-commerce/mod-promotions": patch
---

Saving a promotion in the admin panel keeps a discount the form cannot edit. A promotion created through the API or an import with the older `kind` and `value` was opened as *X% off the whole cart, 10* and saved that way, so its customers got 10% off the whole cart instead of its own discount. The form now names the stored discount and saves it unchanged until an action type is chosen, and it says what choosing one replaces. The same holds for an action type that another module registered. A promotion that links a saved rule keeps the link, and when the saved rules cannot be loaded the form says so instead of saving "every cart".
