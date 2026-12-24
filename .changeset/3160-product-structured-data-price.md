---
"@endora-commerce/mod-catalog": patch
---

The price in a product's structured data (`structuredDataJsonLd.offers` on `GET /api/v1/catalog/products/:idOrSlug`) is now the main price the product page shows: the gross in the display modes `gross_only` and `both`, the net in `net_only`. The offer says which one it is in `priceSpecification` (`UnitPriceSpecification` with `price`, `priceCurrency` and `valueAddedTaxIncluded`). The gross is the catalogue's net at the product's VAT rate for the viewer (`vatRate`), rounded as the page rounds it. Without a VAT rate, and in the external API, the offer carries the net with `valueAddedTaxIncluded: false`. Where the viewer is shown no price there is still no offer (issue #3160).

**Behaviour change for API clients:** on a channel that shows gross prices, `offers.price` is now the gross. It used to be the net in every mode.
