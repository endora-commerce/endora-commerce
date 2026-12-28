---
title: Ceny dla programistów
sidebar_label: Ceny dla programistów
sidebar_position: 2
description: Jak cenniki są przechowywane i wyceniane, zbiorcza usługa wyceny, przez którą czyta każdy konsument, pamięć podręczna, powierzchnia cen stojąca za sortowaniem według ceny, API administracyjne, porty i konwersja ze starego modelu.
---

# Ceny dla programistów

Jak moduł `price_lists` przechowuje i wylicza ceny oraz na czym może polegać inny moduł — albo moduł
nakładkowy (overlay). Co reguły oznaczają dla operatora, opisano na
[głównej stronie modułu](../price_lists.md); ekrany panelu administracyjnego — na stronie
[Edytor cenników](./price-book-editor.md).

Normatywne dokumenty projektowe są w repozytorium: zapis decyzji o modelu
(`specs/pricing/decision-record.md`), jego wektory testowe (`specs/pricing/worked-examples.md`),
bieżący stan kodu (`specs/pricing/current-model.md`), każda ścieżka odczytu z jej zmierzonym kosztem
(`specs/pricing/read-paths-and-performance.md`) oraz zasady pracy przy każdej zmianie dotyczącej ceny
(`specs/conventions/pricing.md`).

## Gdzie jest kod

Ścieżki są względne wobec pakietu tego modułu, `@endora-commerce/mod-price-lists`, chyba że wskazują inny pakiet.

| Obszar | Ścieżka |
| --- | --- |
| Kształty (Zod) — cenniki, wiersze, wyjaśnienie, kolejność, ceny bazowe, port zapisu | `packages/contracts/src/price-books.ts` |
| Kształty — cena na liście, cena pozycji, publikowane porty wyceny | `packages/contracts/src/price-lists.ts` |
| Funkcje dziesiętne wspólne dla serwera i podglądów w panelu | `packages/contracts/src/price-book-decimal.ts` |
| Czysty, trzystopniowy algorytm wyceny | `src/backend/services/book-resolver.ts` |
| Ustawienia kolejności, niezmienniki, tabela rang | `src/backend/services/precedence.ts` |
| Wczytanie partii (cenniki, wiersze, dane katalogu) i mapowanie wyników | `src/backend/services/book-pricing.ts` |
| Profile cenowe | `src/backend/services/pricing-profile.ts` |
| Usługa wyceny — zbiorcze punkty wejścia | `src/backend/services/pricing-service.ts` (kontrakt: `pricing-service.interface.ts`) |
| Zapisy przez Command Bus | `src/backend/services/price-book-service.ts`, `price-book-batch.ts`, `price-book-rules.ts` |
| Odczyty panelu (lista, wiersze, linie, etykiety) | `src/backend/services/price-book-reads.ts` |
| Zakres handlowca | `src/backend/services/price-book-scope.ts` |
| Pamięć podręczna i unieważnianie między procesami | `src/backend/services/pricing-cache.ts`, `pricing-generation.ts` |
| Powierzchnia cen i jej worker | `src/backend/services/price-surface.ts`, `workers/price-surface-worker.ts`; co oznacza zapis: `surface-change.ts` |
| API administracyjne | `src/backend/routes.price-books.ts`; tryby prezentacji w `routes.ts` |
| API storefrontu | `src/backend/routes.storefront.ts` |
| Kompozycja — porty, worker, subskrypcje, powiązanie z kanałami | `src/backend/index.ts` |
| Ekrany panelu | `src/admin/`; komponent edytowalnej siatki w `packages/admin-kit/src/components/editable-grid/` |
| Cenniki demonstracyjne (E1–E3) | `src/backend/demo/` |

## Model danych

Właścicielem każdej tabeli jest `price_lists`, chyba że podano inaczej. Cennik w obecnym kształcie to
rozwinięcie dawnego cennika, dlatego tabele zachowały stare nazwy.

| Tabela | Zawiera |
| --- | --- |
| `price_lists` | Nagłówek cennika: `name`, `type` (`regular`, `sale`), `status` (`draft`, `scheduled`, `active`, `expired`), `starts_at`, `ends_at`, `currency_code` (niezmienne), `audience_kind` (`everyone`, `customer_groups`, `organizations`; niezmienne od `ever_activated`), `priority`, `is_system` (prawda tylko dla cenników cen bazowych; unikalne dla waluty), `version` (zmienia się przy każdym zapisie cennika). |
| `sales_channel_price_lists` | Zbiór kanałów — zarejestrowane powiązanie z kanałami sprzedaży (typ encji `price-list`), czytane i zapisywane wyłącznie przez `SalesChannelMembershipService` (zasada XII). Powiązanie, którego kanał przestaje oferować walutę, zostaje i jest *uśpione*. Cenniki cen bazowych nie mają powiązań. |
| `price_list_audience_members` | Zbiór odbiorców: `organization_id` albo `customer_group_id`, dokładnie jedno w wierszu, wszystkie rodzaju z nagłówka; klucze obce kasują wiersz przy trwałym usunięciu. |
| `price_list_matrix_entries` | Wiersze: wybór (`variant_id` z jego `product_id`; `product_id`; `category_id`; `attribute_key` + `attribute_value`; kategoria ∩ atrybut; albo nic = wszystkie produkty), `min_quantity`, `max_quantity`, `price_type` (`fixed`, `percent`, `amount`) z `amount` (numeric 14,4) albo `percent` (numeric 7,2 ze znakiem). |
| `price_list_product_lines` | Jeden wiersz na produkt mający wiersz w cenniku — stronicowanie siatki według linii. |
| `price_list_precedence` | Wersjonowana kolejność: dwanaście kodów komórek, `category_before_attribute`, `depth_mode`, `state`. Wersja 1 = HY jest instalowana jako aktywna; ścieżki zapisu jeszcze nie ma. |
| `price_profiles`, `price_profile_prices`, `price_profile_stale_products` | Powierzchnia cen i jej znaczniki odświeżenia (niżej). |
| `price_display_mode_overrides` | Tryby prezentacji dla organizacji, kategorii i produktu. |
| `price_list_value_changes`, `price_list_row_value_changes` | Własna historia zmian cen cennika (zgłoszenie #470): jeden wiersz na każde polecenie, które zmieniło wartości — akcja, autor, czas, zmienione wartości nagłówka i liczba linii — i jedna linia na każdy wiersz ceny, który dodało, zmieniło lub usunęło, z wyborem wiersza, jego przedziałem ilości i obiema stronami ceny. Obie są `@RuleScoped` jak cennik i usuwane kaskadowo razem z nim, więc usunięcie cennika usuwa jego historię. Zapisuje je każde polecenie cennika, które zmienia wartości, we własnej transakcji; API administracyjne je odczytuje (*Historia cen*, niżej). |
| `price_book_list_saved_views` | Zapisane widoki listy cenników (zgłoszenie #408): właściciel, `name` (niepowtarzalna u właściciela, bez względu na wielkość liter), `shared`, `filters`. Własny wiersz administratora, `@GlobalEntity`; zawiera wartości filtrów, a nie cenniki. |
| `cart_items.price_source` (`carts`), `order_items.price_source` (`orders`) | Który krok wycenił pozycję: `agreed`, `base`, `catalogue`, `buyer`, `sale`; `null` dla pozycji wycenionej przed tym wydaniem. |

Produkt nie ma własnej ceny: cena produktu to jego wiersze w cenniku cen bazowych każdej waluty. Pola
katalogu usunięte przez to wydanie wymieniono niżej, w sekcji *Aktualizacja ze starego modelu*.

Zasady zapisu (`price-book-rules.ts`, `price-book-batch.ts`): żadne dwa wiersze jednego cennika z tym
samym wyborem nie mogą mieć nachodzących na siebie zakresów ilości; cena stała wymaga wyboru innego
niż *wszystkie*; wiersz atrybutu tylko dla atrybutu z `isPriceRule` typu wyboru albo logicznego,
niezależnego od języka i kanału (sprawdzane ponownie przy wycenie, więc atrybut, który przestaje się
kwalifikować, po cichu przestaje wyceniać); cennik cen bazowych zawiera tylko wiersze produktów
(stałe) i wariantów (stałe, procentowe, kwotowe); najwyżej `PRICE_BOOK_MAX_ROWS` (5 000) wierszy na
cennik inny niż cennik cen bazowych i na partię.

## Wycena

### Dane wejściowe

Wycena wskazuje produkt (`id`, `attributeValues`), opcjonalny wariant, ilość, kanał sprzedaży (`id`,
`defaultCurrency`), opcjonalną walutę (domyślnie walutę kanału) i kupującego: organizację oraz — dla
zalogowanego klienta — `customerAccountId`. **Wywołujący wskazuje kupującego; nie wylicza grupy.**
Mechanizm stosuje wszędzie jedną regułę (`customer-group-rule.ts`, `effectiveCustomerGroupId`): jawne
`customerGroupId`, w przeciwnym razie własna grupa konta klienta, gdy konto należy do organizacji, a w
przeciwnym razie grupa organizacji. Łańcuch organizacji (od najbliższej) pochodzi z
`organizationInheritancePort.priceListOrgChain` modułu `organizations`.

Waluta, której kanał nie oferuje, niczego nie wycenia, także cen bazowych — zabezpieczenie odmawia w
razie wątpliwości i nigdy nie przelicza walut.

### Cenniki, które biorą udział

Jedno zapytanie wczytuje cenniki, które partia może napotkać (`book-pricing.ts`): cennik cen bazowych
waluty oraz każdy cennik niesystemowy ze `status in ('active', 'scheduled')`,
`starts_at <= now() < ends_at` (sprawdzane w zapytaniu, więc harmonogram działa dokładnie w swojej
chwili, a nie przy następnej aktualizacji statusów), w tej walucie, powiązany z kanałem przez
dozwolone podzapytanie powiązania (`entityIdsInChannelSubquery`), gdy kanał oferuje walutę, i którego
odbiorcami są wszyscy albo członek łańcucha kupującego lub jego efektywna grupa. **Identyfikator
cennika nigdy nie pochodzi od klienta** — ta klauzula `where` jest zabezpieczeniem izolacji
(zasada XI).

### Algorytm

`createBookResolver` (`book-resolver.ts`) jest czysty: czyta tylko to, co wczytała partia.

```text
1. BASE       the base book's variant row covering q (fixed, or a percent/amount
              of the product's base at q), else the product's fixed row      → b
2. CATALOGUE  best row of the regular *everyone* books, ranked by selection kind
              (variant > product > category ∩ attribute > category > attribute > all,
              category/attribute per the toggle); percent/amount off b        → C, else b
3. BUYER      best row of the regular organization-set and group-set books,
              ranked by the precedence's rank table; percent/amount off C     → R, else C
4. SALE       best row of the sale books — buyer cells by the rank table, then
              everyone rows by selection kind; percent/amount off C           → S
5. CHARGE     S when S < R (R becomes compareAt), else R; nothing → unpriced
```

W obrębie kroku klucz porządku jest pełny i leksykograficzny: **ranga komórki → głębokość w łańcuchu
→ priorytet (malejąco) → ilość początkowa (malejąco) → wynikowa kwota (rosnąco) → id cennika → id
wiersza**. Przy ustawieniu AF-N głębokość wyprzedza komórkę dla komórek organizacji. Wiersz, któremu
brakuje odniesienia (procent bez ceny bazowej), albo którego wynik jest poniżej zera, nie wycenia, a
sprawdzany jest następny kandydat; zero jest ceną. Wiersz produktu pasuje do każdego wariantu
produktu; linia wariantu dopasowuje wiersze atrybutów po wartościach produktu nałożonych przez
wartości osi wariantu; wiersz kategorii pasuje do własnych przypisań produktu do kategorii. Procenty
są stosowane z zaokrągleniem połówkowym w górę do czterech miejsc po przecinku, w arytmetyce
całkowitej (`matrix-decimal.ts`). Gdy żaden krok regularny nie wycenia pozycji, ale wycenia ją stały
wiersz promocyjny, naliczana jest cena promocyjna bez ceny porównawczej.

### Kolejność cen i jej tabela rang

**Komórka** to odbiorcy × rodzaj wyboru — `org.variant`, `org.product`, `org.category_attribute`,
`org.category`, `org.attribute`, `org.all` oraz sześć komórek `group.*` (`PRICE_BOOK_CELL_CODES`).
Aktywna wersja `price_list_precedence` porządkuje te dwanaście; `buildRankTable` zamienia porządek na
rangę każdej komórki, pierwszy składnik klucza porządku. `validatePrecedence` pilnuje niezmienników: w
obrębie jednych odbiorców porządek wyboru jest stały (I1); `org.<rodzaj>` przed `group.<rodzaj>` (I2);
przełącznik kategorii/atrybutu jest wszędzie taki sam (I3); głębokość „najpierw najbliższa
organizacja” tylko z porządkiem AF (I5). Te niezmienniki spełnia dokładnie 266 konfiguracji, a
`precedence.test.ts` sprawdza wszystkie.

| Ustawienie | Porządek | Głębokość |
| --- | --- | --- |
| **HY** (instalowane jako wersja 1) | `org.variant`…`org.attribute`, `group.variant`…`group.attribute`, `org.all`, `group.all` | w obrębie komórki |
| AF | sześć komórek `org.*`, potem sześć komórek `group.*` | w obrębie komórki |
| SF | `org.variant`, `group.variant`, `org.product`, `group.product`, … | w obrębie komórki |
| AF-N | jak AF | najpierw najbliższa organizacja |

`PrecedenceStore` czyta aktywną wersję raz na generację cen i odmawia wyceny z brakującej albo
nieprawidłowej wersji, zamiast po cichu przyjąć zastępczą. `GET /api/v1/admin/price-books/precedence`
ją zwraca; każdy zapis pod `…/precedence` odpowiada `409 PRECEDENCE_CHANGE_UNAVAILABLE`, dopóki nie
powstanie proces zmiany.

### Wyjaśnienie

Każda wycena niesie swoje wyjaśnienie (`BookExplanation`): krok, komórkę, cennik i wiersz, użytą cenę
odniesienia, wersję kolejności i dziesięciu pierwszych uszeregowanych kandydatów kroku, który
zdecydował. Jest wewnętrzne dla kontraktu modułu; publikuje je `POST /api/v1/admin/price-books/resolve`.
Tylko ta trasa prosi algorytm o `explain`, który wymienia wszystkich uszeregowanych kandydatów i omija
pamięć podręczną odpowiedzi, a listę przycina do dziesięciu dopiero po pominięciu cenników spoza
zakresu wywołującego; każda inna wycena (listy, koszyki, budowa powierzchni) trafia do pamięci
podręcznej z dziesięcioma.

## Ceny jednostkowe dalej w łańcuchu: cztery miejsca, zaokrąglenie na wartości pozycji

Resolver odpowiada napisem dziesiętnym z czterema miejscami, a **konsument, który zapisuje lub
zwraca cenę jednostkową, zachowuje wszystkie cztery** (decyzja właściciela z 25.10.2026):
`unitPriceHalfUp` z `@endora-commerce/contracts` zapisuje ją tak, jak przechowuje ją
`numeric(14,4)`, a każda kolumna ceny jednostkowej od koszyka po fakturę — `cart_items.unit_price`,
`recomputed_unit_price`, `agreed_unit_price`, `order_items.unit_price`,
`quote_request_items.desired_unit_price`, `agreed_unit_price`, `reference_unit_price`,
`invoice_lines.unit_net_price` — ma typ `numeric(14,4)`. **Zaokrąglana jest wartość pozycji**:
`lineAmountHalfUp(unit, quantity)` zaokrągla `unit × quantity` raz, połówkowo w górę, do dwóch
miejsc, a VAT to `vatByRate` po zaokrąglonych wartościach netto pozycji. Nigdy nie zaokrąglaj ceny
jednostkowej do dwóch miejsc przy przyjęciu (`roundAmountHalfUp` służy powierzchni, której gramatyka
ma dwa miejsca — plikowi produktowemu). Wpisana cena jednostkowa używa `fourDecimalUnitPrice`
(`money-input`): piąte miejsce zwraca `400 UNIT_PRICE_PRECISION_EXCEEDED`. Cena jednostkowa jest
pokazywana według `unitPriceFractionDigits` — przez `formatMoney(…, { unitPrice: true })` w
admin-kit i w storefroncie albo wartość dokumentu `money` z `unitPrice: true` — a cena jednostkowa
brutto obok netto poniżej grosza według `grossUnitPriceHalfUp`. Wektory to §10.18 w
`specs/pricing/worked-examples.md`, a
`backend/test/integration/price_lists/worked-examples/money-agreement.test.ts` pilnuje z nimi
zgodności koszyka, zamówienia, faktury, płatności i zwrotów.

## Jedyna ścieżka odczytu

**Konsument wycenia partiami, przez usługę wyceny.** Punkty wejścia (`PricingServiceContract`,
`pricing-service.interface.ts`) kosztują stałą liczbę zapytań niezależnie od liczby produktów lub
pozycji — cenniki, które biorą udział, ich wiersze dla partii, wiersze bazowe oraz dane katalogu
(kategorie, warianty z wartościami osi, kwalifikujące się atrybuty) przez porty modułu `catalog`, po
jednym wywołaniu i tylko wtedy, gdy potrzebuje ich któryś wiersz:

| Metoda | Do czego | Zwraca |
| --- | --- | --- |
| `resolveListingPrices` | lista przy ilości 1; produkty z wariantami są wyceniane w zakresie swoich wariantów | `Map<productId, ListingPrice>` — `{ source: 'price_list', amount, currency, priceListId, isSale, priceSource, compareAtAmount?, variesByVariant?, maxAmount? }` albo `{ source: 'none' }` |
| `resolveListingPriceDetails` | powierzchnia, która pokazuje podział (strona produktu, karty na stronie głównej, podpowiedzi wyszukiwania) | `ListingPriceDetail` — cena na liście, `basePrice` (cena regularna), `salePrice`, `displayMode`, `tiers { base, catalogue, buyer, sale }` i `listPrice`, gdy jest pokazywana |
| `resolveLinePrices` | wiele pozycji, każda przy własnej ilości i wariancie (koszyk, kontrola przy składaniu zamówienia, ceny referencyjne zapytań, podgląd zamówienia w panelu, zewnętrzne przyjmowanie zamówień, feedy, zewnętrzne API katalogu) | `Map<key, PricingLineResult \| null>` — `amount`, `currency`, `priceListId`, `isSale`, `source`, `compareAt`, `bracketStartQuantity` (ilość początkowa wiersza, który wycenił pozycję), `displayMode` |
| `resolveEngine`, `resolveLinePrice` | jeden produkt albo pozycja | nakładki na partię jednoelementową; nigdy nie wywołuj ich w pętli |
| `orderByUnitPrice`, `pricedProductIds`, `pageDisplayMode` | sortowanie i zakres cen (`ListingPriceOrderPort`) | obsługiwane z powierzchni cen |
| `namedListPrices`, `namedListPublishability` | feed przypięty do jednego cennika | `namedListPrices`: wiersze cennika przy ilości 1, liczone od ceny katalogowej kanału **bez przypiętego cennika**, pod identyfikatorem produktu, a dla wariantów podanych w `variantIds` pod identyfikatorem wariantu; tego, czego cennik nie wycenia, nie ma w odpowiedzi, a dopóki cennik nie jest publikowany, mapa jest pusta. `namedListPublishability`: czy jest publikowany teraz — `{ publishable: true }` albo `{ publishable: false, reason }` |
| `listTierStarts` | drabina progów | ilości początkowe wierszy i progów bazowych, które mogą dotyczyć `(product, variant?, currency)` |

**Tryb prezentacji `none` wstrzymuje każdą kwotę — w tym module** (zgłoszenie #491). Gdy tryb
prezentacji oglądającego wynosi `none`, `resolveListingPriceDetails` odpowiada
`price: { source: 'none' }`, `basePrice` i `salePrice` równymi `null`, bez `listPrice` i z każdym
wpisem `tiers` równym `null`; `resolveListingPrices` odpowiada wariantem `none`; `resolveEngine`
(endpoint `resolved-price`) nie wskazuje cennika, progu, promocji ani źródła. `displayMode: 'none'`
zostaje, więc sklep nadal pokazuje „cena na zapytanie”. Reguła jest stosowana raz, tam, gdzie
`book-pricing.ts` odwzorowuje wycenę na te kształty (`listingPriceFromBook`,
`listingDetailFromBook`, `engineFromBook`), więc katalog, wyszukiwanie, porównania i powiązania
produktów nie mają czego przekazać dalej. **Pozycja** (`resolveLinePrices`) zachowuje kwotę obok
`displayMode: 'none'`: to ścieżka naliczania, a koszyk, podgląd zamówienia w panelu i przyjmowanie
zamówień odrzucają taką pozycję jako „tylko na zapytanie” właśnie po tym trybie. Konsument, który
publikuje kwotę pozycji oglądającemu — zewnętrzne API katalogu — wstrzymuje ją przez
`displayModeWithholdsAmounts` (`@endora-commerce/contracts`), jedyne sformułowanie tej reguły.

**Żaden konsument nie uzależnia cen od kanału sprzedaży** (issue #492). Flaga kanału `isPublic`,
którą katalog, wyszukiwanie, porównania, powiązania produktów i sprawdzenie kontrolek cenowych
czytały, by w ogóle pominąć wycenę, została wycofana, a jej kolumna usunięta: wstrzymywała ceny
także zalogowanym kupującym, obok łańcucha, który już wyrażał „ceny po zalogowaniu”. Kanał, który
ukrywa ceny przed anonimowymi odwiedzającymi, ma `pricing.unauthenticated_display_mode = none` jako
własną wartość ustawienia — migracja wycofująca (`…CoreSalesChannelsRetireIsPublic`) zapisała ją
dla każdego kanału, który miał flagę wyłączoną i nie miał własnej wartości. Pierwszeństwo w
łańcuchu się nie zmienia: nadpisanie produktu lub kategorii poprzedza końcówkę łańcucha
oglądającego, więc rozstrzyga także dla gościa (`specs/pricing/worked-examples.md` §10.19 W5,
§10.20 P4).

**Cennik przypięty do feedu jest publikowany tylko wtedy, gdy teraz wyceniałby anonimowego
kupującego w kanale feedu** (`BookPricing.namedBookPublishability`, `book-pricing.ts`): ma status
`active` albo `scheduled` i `starts_at ≤ now < ends_at`, sprawdzane w chwili wywołania, a nie przez
aktualizację statusów; jest przypisany do kanału feedu, a kanał oferuje jego walutę; jego odbiorcami
są wszyscy. W przeciwnym razie `namedListPublishability` zwraca pierwszy niespełniony warunek, w tej
kolejności — `not_found`, `currency_mismatch`, `not_active`, `outside_schedule`, `not_on_channel`,
`audience_restricted` (`pinnedPriceBookUnpublishableReasonSchema` w
`packages/contracts/src/price-lists.ts`) — a `namedListPrices` zwraca pustą mapę. Cennik cen
bazowych nie zależy od kanału i jest zawsze aktywny: jest publikowany zawsze, gdy jego waluta jest
walutą feedu, i zwraca swoje ceny bazowe. Dla każdego innego cennika punktem odniesienia dla jego
procentów i korekt kwotowych jest cena katalogowa gościa wyliczona z cenników kanału **bez
przypiętego**, więc przypięty cennik dla wszystkich nigdy nie obniża własnego wyniku.

Konsumenci rozwiązują wpis kontenera `pricingService` przez jego opublikowany wycinek z
`@endora-commerce/contracts` — `ListingPricePort`, `ListingPriceDetailPort`, `LinePricesPort`,
`ListingPriceOrderPort`, `OrgLinePricePort` — za pomocą `lazyPort`, więc brak właściciela kończy się
odmową `MODULE_DISABLED` przy wywołaniu, a nie odpowiedzią nieaktualnej instancji. Kto co czyta:

| Konsument | Punkt wejścia |
| --- | --- |
| `catalog` — listy, strona produktu, produkty powiązane, karty na stronie głównej | `resolveListingPrices` / `resolveListingPriceDetails`; odpowiedź niosą `ProductSummary.price` i `ProductSummary.resolvedPrice` |
| `catalog` — sortowanie i zakres cen (`?sort=price`, `?sort=-price`, `minPrice`, `maxPrice`) | `orderByUnitPrice`, `pricedProductIds`, `productPricedWithinCondition` |
| `catalog` — zewnętrzne API katalogu | `resolveLinePrices`; drabina progów przez `listTierStarts` |
| `search` — wyniki i podpowiedzi | `resolveListingPriceDetails` (indeks Meilisearch nie zawiera ceny) |
| `comparisons` | `resolveListingPrices` |
| `carts` — dodanie, łączenie, zmiana ilości, odczyt, kontrola przy składaniu zamówienia | `resolveLinePrices` wewnątrz `CartLinePricing.orderablePrices` |
| `orders` — składanie zamówienia, podgląd w panelu, zewnętrzne przyjmowanie | składanie kopiuje cenę pozycji koszyka i `price_source`; podgląd i przyjmowanie wywołują `resolveLinePrices` |
| `quote_requests` — ceny referencyjne | `BuyerLinePricePort.resolveForBuyer` (kontener `buyerLinePricePort`) |
| `product_feeds` | `resolveLinePrices` jako gość; `namedListPrices` i `namedListPublishability` dla feedu przypiętego do cennika |
| `organizations` — cenniki obowiązujące organizację | `PriceListReadPort.listForOrganization` (kontener `priceListReadPort`) |
| `carts` — odmowa dla produktu sprzedawanego wyłącznie na zapytanie | `ProductDisplayModePort` (kontener `productDisplayModePort`) |

`backend/test/integration/price_lists/pricing-surfaces-agree.test.ts` pilnuje, by każdy z nich
zwracał tę samą kwotę, walutę i źródło dla każdego kupującego z danych testowych, a testy tożsamości
`listing-prices-batch.test.ts` (partia = pojedyncze wywołanie), `line-prices-batch.test.ts` (partia =
jedno `resolveLinePrice` na klucz) i `price-surface-identity.test.ts` (porządek sortowania = ceny na
kartach) utrzymują ścieżki w zgodzie. Nowa ścieżka wyceny wymaga takiego samego testu tożsamości.

**Dekorowanie usługi wyceny z modułu nakładkowego.** Wdrożenie nadpisuje wycenę z własnego modułu
nakładkowego przez `ctx.di.decorate('pricingService', …)`. Dekoruj `resolveLinePrices` i
`resolveListingPrices` tak samo jak pojedyncze wywołania: koszyk, kontrola przy składaniu
zamówienia, ceny referencyjne zapytań i zewnętrzne API wyceniają partiami, więc nakładka tylko na
pojedyncze wywołanie zostawia je na rdzeniu. Wzorcem jest
`backend/src/apps/example/modules/example_overlay/backend.ts`.

## Pamięć podręczna i unieważnianie

- **W procesie**: `PricingCache`, LRU na 5 000 wpisów z TTL 60 s (`DEFAULT_PRICING_CACHE_TTL_MS`), z
  kluczem: profil cenowy, produkt, wariant i ilość; oraz zapamiętany profil dla łańcucha organizacji,
  grupy, kanału, waluty i wersji kolejności. Środowisko testowe ustawia TTL na 0. Wpis w pamięci
  podręcznej zawiera tylko to, o czym rozstrzyga profil: cenę oraz kroki produktu i kategorii w
  łańcuchu trybu wyświetlania. Kroki organizacji i ustawień nie wchodzą do wpisu, bo jeden profil
  dzielą widzowie o różnych trybach wyświetlania (gość i organizacja bez własnego cennika): są
  zapamiętywane osobno — dla kanału, gościa lub zalogowanego i (po zalogowaniu) organizacji — w tej
  samej generacji i z tym samym TTL, więc ponowne wyliczenie przy rozgrzanej pamięci nie czyta ani
  nadpisania, ani ustawień. Worker powierzchni cen, który wylicza profil bez konkretnego kupującego, nie czyta tej
  pamięci podręcznej ani do niej nie zapisuje.
- **Po zatwierdzeniu, wszędzie**: każdy audytowany zapis cennika przechodzi przez `CommandBus.run`, a
  po jego zatwierdzeniu `PricingGeneration.bump()` czyści warstwy tego procesu i publikuje
  komunikat na kanale Redis `b2b:price_lists:pricing-generation`; każdy proces API i workera
  subskrybuje go przy starcie i czyści własne warstwy. Podbicie przekazuje też powierzchni cen opis
  tego, co zapis zmienił (`SurfaceChange`, niżej), który oznacza to, co ta zmiana może przesunąć, i
  prosi workera o odświeżenie; podbicie bez opisu oznacza każdy profil. Publikowanie działa w miarę możliwości: gdy komunikat
  przepadnie, nieaktualność w innym procesie ogranicza TTL 60 s.
- **Co podbija generację**: każdy zapis cennika (nagłówek, kanały, odbiorcy, wiersze, aktywacja,
  duplikat, usunięcie, ceny bazowe), nadpisanie trybu wyświetlania, aktualizacja statusów, która
  zmienia stan cennika, oraz zdarzenia, które ten moduł subskrybuje — `product.created.v1`,
  `product.updated.v1`, `product.archived.v1`, `product.deleted.v1`, `category.updated.v1`,
  `attribute.updated.v1`, `sales_channels.identity_changed`, `sales_channels.lifecycle_changed` oraz
  `settings.value_changed` dla `pricing.default_display_mode` i `pricing.unauthenticated_display_mode`.

## Powierzchnia cen — sortowanie i zakres cen

Ceny dla konkretnego kupującego nie da się zindeksować w Meilisearch, a wycenianie całego katalogu
przy każdym żądaniu jest zbyt wolne, więc sortowanie według ceny i filtrowanie zakresem cen czytają
wstępnie wyliczoną **powierzchnię cen**.

- **Profil cenowy** (`price_profiles`) to kanał, waluta, wersja kolejności i posortowany wektor
  cenników dla kupujących, które obowiązują — `(cennik, rodzaj odbiorców, głębokość w łańcuchu)`.
  Kupujący z tymi samymi obowiązującymi cennikami współdzielą profil; goście i kupujący bez cennika
  dla kupującego współdzielą profil *dla wszystkich*.
- `price_profile_prices` przechowuje dla każdego profilu i generacji cenę każdego produktu przy
  ilości 1 (dla produktu z wariantami — najniższą cenę wariantu), najwyższą, cenę porównawczą i krok
  źródłowy. Profil dla wszystkich zawiera każdy wyceniony produkt; profil kupującego — tylko produkty,
  których odpowiedź się różni. Każdy wiersz jest wyliczany tym samym zbiorczym algorytmem, którego
  używają karty.
- Strona kupującego to **scalenie dwóch strumieni**: wiersze profilu kupującego, potem wiersze
  profilu dla wszystkich bez produktów, które ma pierwszy strumień — dwa strumienie w porządku
  indeksu niezależnie od liczby cenników.
- Zapisane ceny są cenami netto. **Gdy sklep pokazuje ceny brutto przy kilku stawkach VAT**, `catalog`
  podaje w `orderByUnitPrice` pole `gross` ze stawką każdego typu produktu, a strona jest uporządkowana
  według dokładnego `netto × (1 + stawka)`, przed zaokrągleniem. Każdy wiersz przechowuje typ swojego
  produktu (`price_profile_prices.product_type`): przy jednej stawce porządek netto jest porządkiem
  brutto, więc każdy typ jest czytany osobno przez indeks, a odczyty są scalane. Profil, którego wiersze
  powstały, zanim zapisywano typ (`price_profiles.product_types_stored` ma wartość false), odpowiada
  w porządku netto, dopóki worker go nie przebuduje, a przejście przez listę zachowuje porządek, w którym
  się zaczęło. Typu produktu nie można zmienić przez API produktów. Moduł lub import, który sam zmienia
  `products.type` w bazie, musi ogłosić dla tego produktu `product.updated.v1`: do tego czasu zapisany
  wiersz ma stary typ i błędne jest tylko miejsce produktu w porządku, nigdy pokazana cena.
- **Zakres cen w innym porządku**, jego suma i liczniki filtrów czytają te same wiersze przez
  `productPricedWithinCondition`: warunek dotyczący jednego produktu, który `catalog` wstawia do
  własnego zapytania obok swoich warunków widoczności. Do 1 000 pasujących produktów jest wymienianych
  po identyfikatorach; większa ich liczba jest zbierana raz i sprawdzana w pamięci, więc szybkość
  zapytania nie zależy od szacunku planisty, ile produktów pasuje. Własne wiersze
  kupującego mają pierwszeństwo przed wierszami dla wszystkich. Dopóki powierzchnia kupującego nie
  jest zbudowana, odpowiedzią jest `null`, a lista jest przechodzona według bieżących cen;
  powierzchnia dla wszystkich jej nie zastępuje, bo pominęłaby produkty, które do zakresu wprowadza
  własna cena kupującego. Produkt ukryty przed chwilą trybem wyświetlania `none` jest pomijany, zanim
  worker odświeży jego wiersz, więc nie pokazuje go żadna suma ani licznik.
- **Żadne żądanie nie buduje powierzchni.** Zapis oznacza to, co przesunął, a oznaczony profil nadal
  podaje swoje wiersze, dopóki worker ich nie odświeży w jednej transakcji. Profil nigdy niezbudowany jest rejestrowany, jego budowa jest zlecana, a żądanie dostaje odpowiedź
  od razu: zawężenie do najwyżej 5 000 produktów (kategoria, wynik wyszukiwania) jest porządkowane na
  podstawie bieżącej wyceny, strona bez zawężenia — z powierzchni dla wszystkich (przybliżenie), a
  gdy nie ma żadnej powierzchni, fragment jest `unordered` i katalog podaje swój domyślny porządek;
  przeglądanie rozpoczęte w ten sposób niesie kursor domyślnej listy i trwa w tym porządku do końca,
  także gdy powierzchnia zostanie w międzyczasie zbudowana. Przeglądanie rozpoczęte w porządku cen,
  którego powierzchnia potem znika (profil wycofany albo przebudowywany), nie zaczyna się od nowa:
  trwa od ostatniej podanej ceny, z produktami, które jeszcze nie padły — wycenionymi dalej w
  kierunku przeglądania według bieżącej ceny, potem bez ceny — w domyślnym porządku. Przeglądanie
  pokazuje dokładnie raz każdy produkt, którego cena nie zmienia się w jego trakcie; produkt, którego
  cena zmieni się w międzyczasie, może pojawić się dwa razy albo wcale, jak przy każdym
  stronicowaniu kursorem po bieżącej cenie. Strona, która wyczerpie swój limit odczytu, jest krótsza,
  może być pusta, a jej kursor prowadzi dalej od miejsca, w którym odczyt się zatrzymał, więc limit
  nigdy nie kończy przeglądania. To miejsce może być produktem, którego oglądający nie widzi, a przy
  sortowaniu według ceny zawiera cenę i identyfikator tego produktu, więc katalog pieczętuje każdy
  kursor przeglądania według ceny wartością platformy `cursorSeal` (AES-256-GCM, klucz wyprowadzony
  z `SESSION_COOKIE_SECRET`; zgłoszenie #497): klient nie może ani odczytać pozycji, ani jej
  podrobić, a kursor, którego nie da się otworzyć, zaczyna przeglądanie od początku.
  Ceny na kartach są zawsze wyliczane na bieżąco, więc opóźniać się może tylko porządek.
- **Zapis oznacza tylko to, co może przesunąć**, na dwóch poziomach szczegółowości. Każdy zapisujący
  opisuje swoją zmianę jako `SurfaceChange` (`src/backend/services/surface-change.ts`), a
  `PricingGeneration.bump` przekazuje ją po zatwierdzeniu do `PriceSurface.markChanged`, które zapisuje
  wszystkie znaczniki zmiany w jednej transakcji: **znacznik (profil, produkt)** — wiersz
  `price_profile_stale_products` — dla każdego produktu, którego zmiana dotyczy, w każdym profilu,
  do którego sięga, albo **znacznik całego profilu** (`price_profiles.stale`, `marked_at`), gdy
  dotyczy każdego produktu profilu. Zmiana cennika, który był albo jest `active` lub `scheduled`,
  dotyczy produktów wybieranych przez jego wiersze, w profilach, których wektor go zawiera (cennik
  dla kupujących), w profilach jego waluty w jego kanałach przed zmianą i po niej (cennik dla
  wszystkich) albo w każdym profilu jego waluty (cennik cen bazowych); cena bazowa i zdarzenie
  produktu dotyczą produktu w każdym profilu (dla ceny bazowej — w zapisanych walutach); zdarzenie
  atrybutu — produktów wybieranych przez wiersze z tym atrybutem. Zdarzenie kategorii nie dotyczy
  żadnej ceny, bo wiersz pasuje do własnych przypisań produktu, a nie do drzewa. Może jednak zmienić
  to, który tryb prezentacji wygrywa, więc oznacza produkty przypisane zarówno do kategorii z trybem
  `none`, jak i do kategorii z innym trybem, gdy zmieniona kategoria jest jedną z tych dwóch albo leży
  nad jedną z nich; gdy tryb prezentacji ma ponad 200 kategorii, oznacza produkty z poddrzewa
  zmienionej kategorii. Worker czyta tylko ceny rdzenia: nakładka, której własny krok ceny czyta
  drzewo kategorii i która dekoruje też `orderByUnitPrice`, sama odświeża swoją kolejność na podstawie
  `category.updated.v1`. Powierzchnia kupującego przechowuje tylko to, czym różni się od
  powierzchni dla wszystkich, więc zmiana na poziomie wszystkich oznacza produkt w profilu
  kupującego tylko wtedy, gdy jeden z cenników profilu może ten produkt wybrać albo powierzchnia
  profilu ma dla niego wiersz — każdy inny kupujący wycenia ten produkt cennikami profilu dla
  wszystkich i dostaje tę samą odpowiedź. Zmiana dotycząca ponad 10 000 produktów, wiersz wybierający
  tylko po atrybucie albo wszystkie produkty, zdarzenie kanału i kolejność cen oznaczają swoje profile
  w całości. Nowy albo zduplikowany cennik (szkic), nadpisanie trybu prezentacji dla organizacji,
  ustawienie trybu prezentacji `pricing.*` i przełącznik ceny katalogowej nie oznaczają niczego;
  nadpisanie trybu prezentacji dla produktu albo kategorii oznacza produkt albo produkty poddrzewa
  kategorii w każdym profilu, bo produkt, którego własny krok wynosi `none`, jest pomijany na
  powierzchni (niżej). Usunięcie cennika usuwa też profile kupujących, których wektor go zawiera.
  Gdy samo oznaczanie się nie powiedzie, każdy profil zostaje oznaczony w całości.
- **Cennik oznacza tylko wtedy, gdy jego zmiana może teraz przesunąć cenę** (`marksOf` w
  `surface-change.ts`). Cennik, który nie obowiązuje przed zapisem ani po nim, niczego nie oznacza:
  jego wiersze, daty, priorytet, odbiorcy i kanały czekają na aktualizację statusów, która go
  uruchomi. Gdy cennik obowiązuje przez cały czas, nowe daty i nowi odbiorcy też niczego nie
  oznaczają, a nowy zestaw kanałów oznacza tylko profile kanałów dodanych albo usuniętych. O tym, czy
  cennik obowiązuje, decyduje jego stan odczytany pod blokadą wiersza, a nie same daty, według zegara
  bazy danych. Cennik, którego początek albo koniec już minął, ale aktualizacja statusów
  jeszcze go nie objęła, albo wypada w ciągu minuty, jest niepewny i zostaje oznaczony w całości.
  Zapis cennika oznacza powierzchnię we własnej transakcji (`PriceSurface.markWithin`), bo późniejsza
  edycja nie naprawi utraconego znacznika.
  `SurfaceChange` jest zawsze pełny, więc `price_lists.catalogue_prices_changed` jest ogłaszane jak
  dotąd.
- **Worker** obsługuje kolejkę BullMQ `price_lists.surface` (jedno scalone zadanie, trzy próby z
  wykładniczo rosnącym odstępem), jest podłączony przez `ctx.worker`, więc zatrzymuje się razem z
  modułem, i działa tylko w procesie, który obsługuje kolejki (`BACKEND_ROLE` nieustawione, `all`
  albo `worker`), mającym połączenie Redis dla kolejek. Każdy przebieg czyta swoją pracę jednym
  zapytaniem: profil nigdy niezbudowany albo oznaczony w całości jest budowany w całości — następna
  generacja obok podawanej, podmieniona w jednej transakcji — a w profilu ze znacznikami (profil,
  produkt) ponownie wyceniane są tylko te produkty i ich wiersze w podawanej generacji są
  zastępowane w jednej transakcji, co zmienia `price_profiles.revision`. Każdy profil dla wszystkich
  w przebiegu jest obsługiwany przed każdym profilem kupującego, w obu grupach najpierw profile nigdy
  niezbudowane, bo powierzchnia kupującego jest porównywana z powierzchnią dla wszystkich, jaką
  zostawia przebieg. Przebieg usuwa tylko znaczniki, które przeczytał, według id, więc zapis, który
  nastąpi w trakcie przebiegu, obsłuży następny; przebiegi powtarzają się, dopóki jest praca.
  Budowa całego profilu, która zapisuje dużą część `price_profile_prices` albo zapisuje do tabeli bez
  statystyk, wykonuje na niej `ANALYZE` we własnej transakcji. Budowa całego profilu czyta katalog
  na swoim początku przez `catalogProductReadPort.listPricingRefs()`, jednym zapytaniem, bez
  tworzenia encji. Wiersze powierzchni wylicza `BookPricing.resolveProfileListing`, czyli wycena
  listingu bez końcowej, zależnej od oglądającego części łańcucha trybu prezentacji, której
  powierzchnia nie przechowuje. Produkt, którego własny krok — jego nadpisanie, a w braku go
  nadpisanie kategorii — wynosi `none`, jest wstrzymany dla każdego oglądającego, więc nie ma
  wiersza: sortowanie po cenie umieszcza go w ogonie produktów bez ceny, a zakres cen go pomija
  (zgłoszenie #491). Ten krok jest czytany tylko wtedy, gdy jakieś nadpisanie produktu albo
  kategorii wynosi `none` (`PriceListService.anyProductStepWithholds`, jedno zapytanie na partię).
  Oglądającemu, którego własna końcowa część łańcucha wynosi `none`, katalog odmawia sortowania i
  zakresu cen (`pageDisplayMode`), a ścieżki na żywo — `pricedProductIds` i kolejność profilu nigdy
  niezbudowanego — pomijają to, co tryb prezentacji oglądającego wstrzymuje. Budowa wycenia kolejną
  partię produktów, gdy poprzednia jest zapisywana, a błąd jednego albo drugiego niczego nie
  podmienia. Budowa, której zapis trafi na produkt usunięty po jej odczycie, wycofuje się i rusza
  ponownie na świeżym odczycie, najwyżej trzy razy. Jeśli produkty nadal znikają, przebieg kończy
  się błędem: wszystkie znaczniki zostają, żaden kolejny profil nie jest budowany, a zadanie
  ponawia sama kolejka. Zadanie, które ostatecznie się nie powiodło, jest usuwane i zapisywane w
  logu na poziomie `error`, więc następne żądanie uruchamia nowe (zgłoszenie #416). Bez działającego workera
  powierzchnia nigdy nie powstaje, a strony sortowane według ceny korzystają z opisanych wyżej
  rozwiązań zastępczych.

**Granica aktualności (SC-005).** Zmiana punktowa jest widoczna w sortowaniu w ciągu 60 s; zmiana
obejmująca cały katalog — taka, która oznacza swoje profile w całości: wiersz dla wszystkich
produktów albo tylko dla atrybutu w cenniku dla wszystkich lub cenniku cen bazowych, zdarzenie
`sales_channels.identity_changed` albo `lifecycle_changed`, zmiana ponad 10 000 produktów — w ciągu
150 s przy 200 zbudowanych profilach. Właściciel ustalił tę granicę na 300 s i zaostrzył ją do
150 s, gdy zgłoszenie #416 przyspieszyło pełną przebudowę (decyzje z 24.10.2026). Benchmark sprawdza
obie granice (drugą przez `PERF_SURFACE_CATALOGUE_WIDE_MS`, domyślnie 150 000). Przy 202 profilach
zmierzył 84,84 s dla wiersza dla wszystkich produktów i 83,23 s dla zdarzenia tożsamości kanału.
Przed zgłoszeniem #416, tego samego dnia, trwało to 275,64 s i 273,47 s.
Zmierzone z `PERF_RUN=true` w `backend/test/perf/price_lists/price-surface.bench.ts` (50 000
produktów, 1 000 organizacji): wyniki są w `specs/pricing/read-paths-and-performance.md` §7.

## Aktualizacja statusów

`PriceListStatusWorker.sweep()` działa co pięć minut w procesie API (interwał w procesie, pomijany,
gdy modułu nie ma) i zmienia **stan** cennika — `scheduled → active` w chwili początku,
`active → expired` w chwili końca — na potrzeby widoku w panelu. Nie decyduje o żadnej cenie:
obowiązywanie jest sprawdzane w chwili żądania. Aktualizacja, która zmienia stan cennika, podbija
generację cen. To ona oznacza powierzchnię cen w chwili początku i końca cennika, więc zapisuje
znaczniki w tej samej transakcji, w której zmienia stan: przerwana zostawia jedno i drugie następnej,
a początek albo koniec, który minął, gdy serwer nie działał, oznacza pierwsza aktualizacja po jego
starcie. Kieruje się zegarem bazy danych, tak jak ceny. Przy każdym uruchomieniu prosi też workera o
znaczniki, które wciąż czekają, na wypadek procesu, który zakończył się tuż po zatwierdzeniu, albo
kolejki, która odrzuciła prośbę. Moduł, który sam zapisuje stan cennika, musi też sam oznaczyć powierzchnię. Punktem wywołania dla testów jest `POST /api/v1/admin/price-books/internal/sweep`.
`PATCH`, który przesuwa daty cennika w stanie `active` albo `scheduled`, ustala jego stan od nowa tak
jak aktywacja (`expired` po końcu, `scheduled` przed początkiem, `active` w pozostałych przypadkach),
więc cennik przesunięty na przyszły początek jest `scheduled`, a aktualizacja statusów uruchamia go — i
oznacza powierzchnię cen — w chwili początku; szkic i cennik wygasły zachowują swój stan.

**Utrzymanie tabel po zapisach zbiorczych (zgłoszenie #409).** Partia wierszy cennika (zapis siatki
i jej import CSV), zapis cen bazowych (`priceBookWritePort`, import cen z PIM) i duplikat cennika
proszą kolejkę BullMQ `price_lists.table-maintenance` o `VACUUM (ANALYZE)` tabel
`price_list_matrix_entries` i `price_list_product_lines`: zadanie opóźnione o minutę i
deduplikowane dla każdej tabeli, więc seria zapisów kosztuje jedno odkurzanie na tabelę. Jego
konsument wykonuje jedno zadanie naraz w procesie, który obsługuje kolejki, i zatrzymuje się razem z
modułem; zapis nigdy na to nie czeka ani nie kończy się z tego powodu błędem. Bez procesu w tle
zapasowym rozwiązaniem pozostaje autovacuum.

## API administracyjne

Ścieżka bazowa `/api/v1/admin/price-books`. Odczyty wymagają `price_lists:read`, zapisy —
`price_lists:write`. Etykiety produktów, kategorii i atrybutów w odpowiedziach są w języku `?lang=`,
gdy go podano, a w przeciwnym razie w języku operatora, `request.responseLanguage()` — zapisanym
języku administratora, w którym wyświetla się panel (zgłoszenie #1011). Schematy są w `packages/contracts/src/price-books.ts`. Każdy zapis to jedno
`CommandBus.run` z jednym wpisem audytu na `objectType: 'price_list'`, zawierającym stan przed zmianą
i po niej; audytowane akcje to `price_list.create`, `update`, `channels_replace`, `activate`,
`draftify`, `expire`, `duplicate`, `delete`, `rows_replace`, `base_prices_set` i
`show_list_price_set`, a także `book_rows_set` i `book_rows_remove`, które zapisuje wyłącznie
`priceBookRowWritePort`.

**Wpis audytu zawiera nazwy, nie wartości** (zgłoszenie #470, `specs/conventions/audit-state.md`,
decyzja właściciela O-3). Cennik jest `@RuleScoped`, a dziennik audytu jest czytany bez zasięgu
organizacji, więc wpis `price_list.*` zapisuje identyfikator cennika, typ, status, walutę, rodzaj
odbiorców i liczbę odbiorców, daty, `isSystem`, `everActivated`, identyfikatory kanałów, `version`,
liczby wierszy (`addedCount`, `changedCount`, `removedCount`, `rowCount`), identyfikatory produktów i
wariantów, których dotknął zapis wierszy, `changedFields` (posortowane nazwy tego, co się zmieniło:
`name`, `priority`, `audience`, `startsAt`, `endsAt`, `status`, `channelIds`, `rows`,
`amountMultiplier`, `everActivated`) oraz `valueChangeId` (`valueChangeIds` według waluty dla
`base_prices_set`). Nigdy nie zapisuje nazwy cennika, jego priorytetu, identyfikatorów odbiorców,
mnożnika duplikatu ani ceny i przedziału ilości wiersza: te trafiają do historii cen cennika opisanej
niżej, zapisywanej w tym samym poleceniu. Listą dozwolonych kluczy jest `PRICE_LISTS_AUDIT_KEYS` w
`backend/services/price-book-audit-state.ts`. Wpisy zapisane przed wydaniem 0.115.0 zachowują
wartości, z którymi je zapisano. `show_list_price_set` zapisuje ustawienie całej platformy i
zapisuje jego wartość.

| Metoda i ścieżka | Do czego służy |
| --- | --- |
| `GET /` | Lista cenników: `type`, `status`, `currency`, `channelId`, `audienceKind`, `memberId`, `search`, `page`, `pageSize`; z `productId` (i `variantId`) tylko cenniki z wierszem wskazującym go bezpośrednio, każdy z `matches`. `meta.creatableAudienceKinds` mówi, jakiego rodzaju cenniki wywołujący może tworzyć. |
| `GET`, `POST /list-views`; `PATCH`, `DELETE /list-views/:id` | Zapisane widoki listy, na uprawnieniu `price_lists:read`: twoje własne i każdy udostępniony. Widok to `{ name, shared, filters }`; `filters` zawiera parametry adresu listy. |
| `POST /` | Utworzenie szkicu: `name`, `type`, `currencyCode`, `channelIds`, `audience { kind, memberIds }`, `priority`, `startsAt`, `endsAt`. |
| `GET /:id` | Jeden cennik: nagłówek, `channels[]` z `dormant`, odbiorcy, `version`, `everActivated`, `rowCount`, `tierStarts`, `writable`. |
| `PATCH /:id` | Nazwa, priorytet, daty, kanały, odbiorcy — z `expectedVersion` w treści albo nagłówkiem `If-Match`. Nie waluta ani typ; rodzaj odbiorców tylko przed pierwszą aktywacją; nic w cenniku cen bazowych. |
| `POST /:id/activate`, `POST /:id/draftify` | Zmiany stanu. |
| `POST /:id/duplicate` | `name`, `channelIds`, `currencyCode`, `audience`, `amountMultiplier` (ciąg dziesiętny, domyślnie `1`): kopia jako szkic; ceny stałe i korekty kwotowe mnożone z zaokrągleniem połówkowym w górę do 4 miejsc, procenty bez zmian. |
| `DELETE /:id` | Usunięcie cennika z wierszami, odbiorcami i kanałami; dla cennika cen bazowych `403`. |
| `GET /:id/rows` | Wiersze, stronicowane (`selectionKind`, `productId`, `variantId`, `categoryId`, `attributeKey`, `search`), każdy z `labels`, `naturalKey`, `inactiveReason` i `targetDeleted`. |
| `GET /:id/lines` | Strony siatki dzielone według linii (`kind`, `search`, `page`, `pageSize` ≤ 500), warianty zagnieżdżone pod produktem, `meta.totalLines`; koszt strony nie rośnie z cennikiem. |
| `GET /:id/product-lines?productIds=` | Które z najwyżej 200 produktów mają już linię w cenniku. |
| `GET /:id/price-history` | Historia zmian cen cennika, od najnowszych: `id`, `action`, `actor { kind, id, name }`, `at`, `headerBefore`, `headerAfter`, `lineCount`. Stronicowanie kluczem (`limit`, `cursor`). |
| `GET /:id/price-history/:changeId/lines` | Linie jednej zmiany w kolejności `seq`: `kind` (`added`, `changed`, `removed`), `selection`, `minQuantity`, `maxQuantity`, `before`, `after`, `labels`. |
| `GET /:id/price-history/products/:productId` | Linie jednego produktu i jego wariantów, od najnowszych, każda z `changeId`, `at`, `action` i `actor`. |
| `PUT /:id/rows` | Jedna partia, jedno audytowane polecenie: `{ expectedVersion, mode: 'merge' \| 'replace', upsert, delete }`, najwyżej 5 000 wierszy. Wiersz wskazuje wybór identyfikatorami (`selection`) albo kluczem naturalnym (`key`: `productSku`, `variantSku`, `categoryPath`, `attribute { key, valueCode }`). Wiersz bez id, którego wybór i `minQuantity` są równe zapisanemu wierszowi, zastępuje go. |
| `PUT /:id/rows?dryRun=true` | Ta sama treść, bez zapisu: `{ version, resolved, diff { added, changed, removed, unchangedCount }, errors }`. Zatwierdzenie to ta sama treść bez `dryRun`, z wersją zwróconą przez podgląd. |
| `GET /base-prices?productId=`, `PUT /base-prices/:productId` | Ceny bazowe produktu w każdej walucie, `{ byCurrency: { CODE: { product: Tier[], variants: { [variantId]: VariantBaseRow \| null } } } }`; jedno polecenie dla wszystkich walut, tworzące cennik cen bazowych waluty przy pierwszym użyciu. Handlowiec dostaje przy zapisie `403`. |
| `PUT /base-prices/:productId?dryRun=true` | Ta sama treść; stosowana jest każda reguła zapisu i nic nie jest zapisywane — bez polecenia i bez wpisu audytu: `{ data: { valid: true } }` albo odmowa, którą dałby zapis. Przycisk Zapisz edytora produktu wywołuje to przed zapisaniem czegokolwiek. |
| `GET /targets/organizations?search=` albo `?ids=`, `…/customer-groups`, `…/categories`, `…/attributes`, `…/sales-channels?currency=`, `…/currencies` | Listy wyboru. Organizacje są zawężone do zakresu wywołującego; atrybuty to tylko kwalifikujące się atrybuty z `isPriceRule`, z ich opcjami. |
| `POST /resolve` | Wyjaśnienie: `{ salesChannelId?, currencyCode?, buyer { organizationId?, customerAccountId? }, lines [{ key, productId, variantId?, quantity }] }` (≤ 200 pozycji; bez kanału = domyślny kanał systemu). Każda pozycja: `price { amount, currency, source, compareAt? }` albo `null` oraz `explanation { tier, cell, bookId, bookName, rowId, reference, precedenceVersion, candidates[] }`. Organizacja albo klient, których wywołujący nie może zobaczyć, dają ten sam `404` co nieznane. Cennik spoza zakresu wywołującego (na przykład cennik organizacji nadrzędnej, do którego handlowiec dociera przez łańcuch organizacji) nie jest wskazywany: jeśli to on ustalił cenę, cena, `tier`, `cell` i `reference` zostają, a `bookId`, `bookName` i `rowId` mają wartość `null`; jako przegrany kandydat jest pomijany w `candidates` przed przycięciem listy do dziesięciu, więc nie zajmuje miejsca widocznego kandydata. |
| `GET /precedence` | Aktywna wersja: `version`, `cells`, `categoryBeforeAttribute`, `depthMode`, `preset`. |
| `GET /settings/show-list-price`, `PUT /settings/show-list-price` | Ustawienie `pricing.show_list_price`, `{ value: boolean }`; zapis to jedno audytowane polecenie. |
| `POST /internal/sweep` | Tylko dla testów: jedno wykonanie aktualizacji statusów. |

Nadpisania trybów prezentacji mają własne ścieżki:
`GET /api/v1/admin/pricing/display-mode-overrides?scope=`, `GET` i
`PUT /api/v1/admin/pricing/display-mode-overrides/:scope/:targetId` (`{ mode }` albo
`{ mode: 'inherit' }`, aby usunąć nadpisanie).

**Wersje.** `version` zmienia się przy każdym zapisie cennika. `PATCH /:id` i `PUT /:id/rows` muszą
wskazać wersję, względem której powstały; bez niej odpowiadają `400`, a względem starszej —
`409 PRICE_BOOK_STALE` z `details.currentVersion`, niczego nie zapisując.

**Historia cen (zgłoszenie #470).** Trzy odczyty `price-history` zwracają własny zapis zmian wartości
cennika — nazwy, priorytetu, odbiorców, mnożnika duplikatu i wierszy cen; status, kanały i aktywacja
zostają w dzienniku audytu. Wymagają `price_lists:read`, a cennik jest wczytywany tak jak przez
`GET /:id`, więc cennik poza zakresem daje `404` jak nieznany, podobnie jak `changeId` innego
cennika. W odróżnieniu od pozostałych list są **stronicowane kluczem**: `{ data, pagination: {
cursor, hasMore, limit } }`, `limit` domyślnie 50 i najwyżej 200, nieprzezroczysty `cursor`, bez
sumy, bo historia rośnie od początku. Kwoty to zapisane ciągi dziesiętne, nigdy nie zaokrąglane.
Strona nagłówka zawiera tylko klucze zmienione przez polecenie, odbiorców jako `{ kind, memberIds }`;
dla wywołującego, którego zakres nie obejmuje wszystkich organizacji, identyfikatory organizacji
spoza niego są pomijane i liczone w `withheldMemberCount`. `id` i `name` autora są ustawione tylko
dla administratora. Każda linia zawiera `labels`, nazwane tak, jak siatka cen nazywa wiersz (nazwa i
SKU produktu, etykieta i SKU wariantu, ścieżka kategorii, etykieta i wartość atrybutu), w języku
administratora; produkt, którego nie ma już w katalogu, zachowuje linię z nazwami `null`. Strony
nagłówka zawierają identyfikatory. Historia zaczyna się od wydania, które pierwsze ją zapisało. Kontrakt: `specs/160-pricing-model-v2/contracts/admin-price-books-api.md`,
*Price history (#470)*.

**Odmowy.**

| Kod | Status | Kiedy |
| --- | --- | --- |
| `PRICE_BOOK_CHANNEL_CURRENCY` | 400 | kanał ze zbioru nie oferuje waluty cennika (szczegóły go wskazują) |
| `PRICE_BOOK_AUDIENCE_KIND` | 400 | odbiorcy dwóch rodzajów albo odbiorca, który nie istnieje lub jest innego rodzaju |
| `PRICE_BOOK_IMMUTABLE_FIELD` | 409 | zmiana waluty, typu, rodzaju odbiorców cennika, który był aktywny, albo nagłówka cennika cen bazowych |
| `PRICE_BOOK_NOT_APPLICABLE` | 409 | aktywacja cennika bez nieuśpionego kanału albo bez odbiorcy |
| `PRICE_BOOK_STALE` | 409 | zapis względem starszej wersji |
| `PRICE_BOOK_ROW_OVERLAP` | 409 | każdy odrzucony wiersz nachodzi na inny wiersz z tym samym wyborem |
| `PRICE_BOOK_ROW_SHAPE` | 400 | każdy inny odrzucony wiersz (kod koperty, gdy błędy są mieszane) |
| `PRICE_BOOK_ROW_TARGET`, `PRICE_BOOK_ROW_LIMIT` | — | kody poszczególnych wierszy w `details.errors` (`PRICE_BOOK_ROW_LIMIT` jest też kodem koperty, gdy każdy błąd dotyczy limitu) |
| `PRECEDENCE_CHANGE_UNAVAILABLE` | 409 | każdy zapis pod `…/precedence` |
| `PRICE_BOOK_BASE_PRICE_REQUIRED` | 400 | zapis cen bazowych, który zachowuje procentową lub kwotową korektę wariantu, ale zostawia produkt bez własnej ceny bazowej w tej walucie (`details.productId`, `currency` i tablica `issues`) |
| `PRICE_BOOK_BASE_HAS_NO_CHANNELS` | 400 | zbiór kanałów zapisywany dla cennika cen bazowych, który obowiązuje we wszystkich kanałach (`details.priceBookId`, `currency`) |
| `PRICE_BOOK_SAVED_VIEW_NAME_TAKEN` | 409 | zapisany widok listy cenników o nazwie, którą jego właściciel już ma |

Odrzucona partia wymienia **każdy** błędny wiersz w `details.errors: [{ index?, rowId?, field, code,
reason, message }]` — `index` to pozycja wiersza w `upsert`, `rowId` — zapisany wiersz. `reason` to
jedna z wartości `PRICE_BOOK_ROW_ERROR_REASONS` (`fixed_on_all`, `rows_overlap`, `product_unknown`,
`attribute_not_selectable`, `base_book_kind`, …); to ją tłumaczy klient — angielski `message` służy
dziennikom.

**Zakres handlowca.** Odczytywany z kontekstu izolacji żądania, nigdy z treści żądania
(`price-book-scope.ts`): cennik organizacji z jakimkolwiek odbiorcą spoza zakresu wywołującego albo
bez żadnego odbiorcy odpowiada na każdej trasie dokładnie tak jak brakujący cennik — `404`, bez
obecności na listach i w licznikach; cenniki dla wszystkich i grup klientów są tylko do odczytu
(`403`); handlowiec może tworzyć, duplikować i zmieniać (`PATCH`) tylko cenniki z odbiorcami typu
organizacje (`403` dla innego typu, także przy `PATCH`), wskazujące co najmniej jedną organizację
(`400 PRICE_BOOK_AUDIENCE_KIND`, gdy żadnej), wszystkie z jego zakresu. `writable` w cenniku i
`meta.creatableAudienceKinds` na liście mówią klientowi, co oferować.

## API storefrontu

| Metoda i ścieżka | Zwraca |
| --- | --- |
| `GET /api/v1/storefront/products/:id/resolved-price?quantity=&currency=&variantId=` | Dla oglądającego (organizacja i klient z sesji, w przeciwnym razie gość): `resolvedPrice { basePrice, salePrice, baseListId, saleListId, displayMode, currencyCode, quantityBracket, source, compareAt, listPrice? }`. `basePrice` to **regularna** cena oglądającego — kupującego, katalogowa albo bazowa — a `salePrice` jest ustawiona tylko wtedy, gdy naliczana jest cena promocyjna; `listPrice` — tylko przy włączonym `pricing.show_list_price`, gdy cena dla wszystkich jest wyższa od naliczanej. Kwoty są tekstami dziesiętnymi (`{ amount, currency }`). Produkt, którego żaden cennik nie wycenia dla oglądającego, jest **bez ceny**: `baseListId`, `basePrice` i `quantityBracket` mają wszystkie wartość `null`, nigdy pusty identyfikator (`resolvedPriceEngineSchema` w `packages/contracts/src/price-lists.ts` wymaga, by te trzy były razem `null` albo razem ustawione). Produkt, którego tryb prezentacji dla oglądającego wynosi `none`, odpowiada tak samo, z `salePrice`, `saleListId`, `source` i `compareAt` równymi `null`, bez `listPrice` i z `displayMode: 'none'` (zgłoszenie #491). |
| `GET /api/v1/storefront/pricing/display-mode/:productId` | Sam tryb prezentacji. |

Obie są wyceniane dla oglądającego, którego wyznacza jedna funkcja. Obie najpierw sprawdzają, czy
produkt jest dostępny w kanale sprzedaży i języku żądania, i odpowiadają `404`, gdy nie jest; językiem
są tagi `Accept-Language` żądania od największej wagi `q`, każdy dopasowany do języków kanału
(dokładnie, a potem po języku podstawowym), w przeciwnym razie język domyślny kanału —
`requestScopeLanguage` z `@endora-commerce/contracts` (zgłoszenie #1011). Odpowiedź wyceniona dla
organizacji ma `Cache-Control: private, no-store`; anonimowa nie jest oznaczana. Listy katalogu i
wyniki wyszukiwania niosą tę samą odpowiedź w `ProductSummary.resolvedPrice`, więc storefront nie
wywołuje `resolved-price` dla każdej karty.

## Porty dla innych modułów

| Nazwa w kontenerze | Kontrakt (`@endora-commerce/contracts`) | Do czego służy |
| --- | --- | --- |
| `pricingService` | `ListingPricePort`, `ListingPriceDetailPort`, `LinePricesPort`, `ListingPriceOrderPort`, `OrgLinePricePort` | każdy odczyt ceny (wyżej) |
| `buyerLinePricePort` | `BuyerLinePricePort.resolveForBuyer({ buyer, salesChannelId, currencyCode?, lines })` | cena jednostkowa netto, którą wskazany kupujący płaci teraz za każdą pozycję; bez sprawdzania uprawnień — wywołujący przekazuje kupującego, którego autoryzował. Kanał `null` wycenia w domyślnym kanale systemowym; gdy go brak, czego uruchomione wdrożenie nigdy nie ma, rzuca platformowy `NoSystemDefaultChannel` (`500 INTERNAL`) |
| `priceListReadPort` | `PriceListReadPort` — `findById`, `findByIds`, `listAll`, `listActive`, `listForOrganization({ organizationChain, customerGroupId })` | nagłówki cenników; cenniki obowiązujące organizację przez jej własne członkostwo, członkostwo przodka albo jej grupę, każdy z `reason` i `depth` w łańcuchu |
| `productDisplayModePort` | `ProductDisplayModePort.resolveDisplayMode` | tryb prezentacji produktu dla kupującego |
| `priceBookWritePort` | `PriceBookWritePort` | **ceny bazowe** produktu, dla importu cen z innego modułu |
| `priceBookRowWritePort` | `PriceBookRowWritePort` | wiersze produktu w jednym cenniku **innym niż cennik cen bazowych** — cena grupy klientów, organizacji, katalogowa albo promocyjna — dla importu cen z innego modułu |

### `priceBookWritePort`

Port wewnątrzprocesowy, przez który inny moduł — import cen konektora PIM — zapisuje ceny bazowe.
Wywołania, które zastąpił, zestawiono niżej, w sekcji *Aktualizacja ze starego modelu*.

```ts
interface PriceBookWritePort {
  basePrices(productId: string): Promise<ProductBasePrices>;
  replaceProductBaseTiers(productId: string, tiersByCurrency: Record<string, BasePriceTier[]>): Promise<ProductBasePrices>;
  replaceBasePrices(productId: string, write: BasePricesWrite): Promise<ProductBasePrices>;
  booksPricingProduct(productId: string, variantId?: string | null): Promise<PriceBookSummary[]>;
}
```

- Oba zapisy to polecenie cen bazowych z panelu (`PriceBookService.setBasePrices`): jedno wykonanie
  Command Bus (`price_list.base_prices_set`, jeden wpis audytu z wykonawcą, którego Command Bus
  ustala w zakresie wywołującego), zmiana wersji każdego dotkniętego cennika cen bazowych, podbicie
  generacji cen po zatwierdzeniu. `replaceProductBaseTiers` zastępuje progi produktu we wskazanych
  walutach i zachowuje wiersze wariantów; `replaceBasePrices` to dokładnie
  `PUT …/base-prices/:productId`.
- Cennik cen bazowych jest wskazywany przez **walutę**, nigdy przez id; waluta bez cennika cen
  bazowych dostaje go w tym samym poleceniu. Kwoty są ciągami dziesiętnymi.
- Walidacja i odmowy są takie jak w API administracyjnym: `400 VALIDATION_FAILED` z `details`,
  `404 NOT_FOUND` dla nieznanego produktu. `replaceProductBaseTiers` zachowuje wiersze wariantów,
  więc zapis, który zostawiłby procentową lub kwotową korektę wariantu bez własnej ceny bazowej
  produktu w tej walucie, daje `400 PRICE_BOOK_BASE_PRICE_REQUIRED` (`details.productId`,
  `currency`, `issues`).
- `booksPricingProduct` to lista z panelu przefiltrowana po `productId`, wszystkie strony, każdy
  cennik widoczny.
- Odmawia w razie wątpliwości: rozwiązanie go, gdy modułu `price_lists` nie ma, rzuca
  `ModuleDisabledError` (`503 MODULE_DISABLED`). Rozwiązuj go przy każdym użyciu przez `lazyPort`,
  nigdy nie przechowuj instancji.

Wiersze cenników innych niż cenniki cen bazowych zapisuje się przez `priceBookRowWritePort`, opisany
niżej.

### `priceBookRowWritePort`

Port wewnątrzprocesowy, przez który inny moduł — konektor ERP albo PIM, który mapuje zewnętrzny
cennik na cennik wybrany przez administratora — zapisuje wiersze **jednego produktu w jednym
cenniku innym niż cennik cen bazowych**: cenę grupy klientów, organizacji, katalogową albo
promocyjną. Nazwa w kontenerze jest eksportowana jako `PRICE_BOOK_ROW_WRITE_PORT`.

```ts
interface PriceBookRowWritePort {
  replaceBookRows(
    bookId: string,
    productId: string,
    write: { product: readonly BasePriceTier[]; variants?: Readonly<Record<string, VariantRowWrite | null>> },
  ): Promise<BookProductRows>;
  removeBookRows(bookId: string, productId: string): Promise<void>;
  bookRows(bookId: string, productId: string): Promise<BookProductRows | null>;
}
```

- **Tylko wiersze.** Port nie tworzy cenników i nie zmienia nagłówka — waluty, zestawu kanałów,
  odbiorców, okresu obowiązywania ani statusu. To administrator decyduje, jakie cenniki istnieją
  i kogo wyceniają; moduł wskazuje cennik po jego id.
- `replaceBookRows` zastępuje progi produktu (kwoty stałe, najwyżej 50, w jedynej walucie cennika)
  oraz, dla każdego wariantu wskazanego w `variants`, wiersze tego wariantu: jego własne progi stałe
  albo korektę procentową lub kwotową ceny odniesienia przy każdej ilości; `null` usuwa wiersze
  wariantu, a wariant niewskazany zachowuje swoje. Pozostałe wiersze cennika — inne produkty,
  kategorie, atrybuty — zostają bez zmian. `removeBookRows` usuwa te wiersze produktu i jego
  wariantów, które port potrafi wyrazić, a gdy ich nie ma, nic nie robi. `bookRows` zwraca wiersze
  w kształcie zapisu albo `null`, gdy produkt nie ma w cenniku żadnego wiersza.
- **Wiersze, których kształt zapisu nie wyraża, nigdy nie należą do portu.** Wiersz wprowadzony
  przez administratora, który nie jest ani progiem stałym, ani korektą wariantu przy każdej ilości —
  procent albo kwota na poziomie produktu, korekta ograniczona do przedziału ilości — nie jest ani
  zastępowany przez `replaceBookRows`, ani usuwany przez `removeBookRows` i nadal wycenia.
  `bookRows` sygnalizuje go przez `complete: false`. Próg, który nachodziłby na taki wiersz
  w przedziale ilości — także próg zaczynający się od tej samej ilości — jest odrzucany
  (`409 PRICE_BOOK_ROW_OVERLAP`, ze wskazaniem zachowanego wiersza), tak jak partia z panelu odrzuca
  nakładające się wiersze; port nigdy nie nadpisuje takiego wiersza.
- Każdy zapis to partia wierszy z panelu (`PUT …/:id/rows`, planowanie i polecenie
  `PriceBookService.writeRows`): te same reguły wierszy, jedno wykonanie Command Bus audytowane jako
  `price_list.book_rows_set` albo `price_list.book_rows_remove`, z wykonawcą, którego Command Bus
  ustala w zakresie wywołującego, zmiana wersji cennika oraz jedno
  podbicie generacji cen po zatwierdzeniu, którego zmiana powierzchni cen wskazuje cennik i produkt.
  Zapis, który niczego by nie zmienił, niczego nie zapisuje — bez wpisu audytu i bez podbicia.
- **Wpis audytu zawiera nazwy, nie wartości** (`specs/conventions/audit-state.md`, decyzja
  właściciela O-3): id produktu, id dotkniętych wariantów, `changedFields: ['rows']`, liczby
  wierszy dodanych, zmienionych i usuniętych, wersję oraz `valueChangeId`. Ceny i przedziały ilości
  trafiają do własnej historii zmian cen cennika (`price_list_value_changes` i jej wiersze),
  zapisywanej w tym samym poleceniu.
- Odmowy, zanim cokolwiek zostanie zapisane: nieznany cennik albo produkt — `404 NOT_FOUND`; cennik
  cen bazowych — `409 PRICE_BOOK_BASE_BOOK` (jego wiersze to ceny bazowe — użyj
  `priceBookWritePort`); cennik wygasły — `409 PRICE_BOOK_EXPIRED`; błędny zapis —
  `400 VALIDATION_FAILED`; progi łamiące reguły cennika — tak jak odmawia partia z panelu
  (`409 PRICE_BOOK_ROW_OVERLAP`, `400 PRICE_BOOK_ROW_SHAPE`, `400 PRICE_BOOK_ROW_LIMIT`), ze
  ścieżką każdego błędu w zapisie w `details.errors[].field` (`product.1.minQuantity`). Konektor może
  pominąć wartość, zgłaszając problem, i iść dalej.
- Odmawia w razie wątpliwości tak jak `priceBookWritePort`: rozwiązuj go przy każdym użyciu przez
  `lazyPort`.

## Stan wyłączenia, kanały i izolacja

- `price_lists` deklaruje `activation.nonDeactivatable`: operator nie może go wyłączyć. Wdrożenie,
  które go nie instaluje, sprawia, że każdy port wyceny odmawia z `MODULE_DISABLED`; worker i
  subskrypcje są podłączone przez `ctx.worker` i `ctx.subscribe`, więc nic z tego nie działa, gdy
  modułu nie ma, a wiersze powiązania z kanałami zostają.
- Zbiór kanałów jest czytany i zapisywany wyłącznie przez `SalesChannelMembershipService`; usunięcie
  kanału sprzedaży czyści jego powiązania przez ścieżkę usuwania kanału w jądrze, jak każde inne
  powiązanie.
- Usunięcie waluty pozostaje odrzucane, dopóki używa jej jakikolwiek cennik, także cennik cen
  bazowych (moduł zgłasza swój opis do `currencyReferenceRegistry`).

## Aktualizacja ze starego modelu (uwaga migracyjna) {#upgrading-from-the-old-model-migration-note}

To wydanie zastąpiło stary model cen w jednym kroku, bez okresu zgodności:

| Usunięte | Zastąpione przez |
| --- | --- |
| Reguła stosowania (Application rule) cennika | nagłówek cennika: jedna waluta, zbiór kanałów i zbiór odbiorców |
| Lista produktów i przedziały cenowe każdego cennika oraz cennik *Default* | cennik cen bazowych każdej waluty z wierszami produktów i wariantów |
| Zakładka macierzy cen i jej współrzędne organizacji i waluty | wiersze cennika, dla odbiorców i waluty cennika |
| *Default unit price* produktu (`defaultPrice` / `price` w `attributeValues`) | cena bazowa produktu, ustawiana w zakładce *Pricing* |
| Nadpisanie ceny wariantu (`product_variants.price_override`) | wiersz wariantu w cenniku cen bazowych albo w dowolnym innym cenniku |
| `/api/v1/admin/price-lists-engine/…`, `/api/v1/admin/pricing/rule-targets/…`, `/api/v1/admin/products/:id/price-lists`, `/api/v1/admin/products/:id/resolved-price` | `/api/v1/admin/price-books/…` (`GET ?productId=` dla cenników produktu, `POST /resolve` dla wyliczonej ceny) |
| `priceListAdminPort` | `priceBookWritePort` |
| `listBracketMinQuantities` | `listTierStarts` |

Migracje, które się wykonały:

1. **`price_lists`, rozszerzenie** (`20261021T165239_price_lists_price_books_expand.ts` i kolejne):
   nowe tabele i kolumny, powiązanie z kanałami i wersja kolejności 1 = HY.
2. **`catalog`** (`20261022T111811_catalog_price_fields_removed.ts`), wykonywana najpierw ze względu na
   kolejność modułów: usunęła `product_variants.price_override` i klucze `defaultPrice` oraz `price`
   z `attribute_values` każdego produktu. **Żadne z nich nie zostało przeniesione**: nadpisanie ceny
   wariantu nigdy nie było naliczane, a cena domyślna produktu miała znaczenie tylko dla produktów bez
   przedziału w cenniku *Default*.
3. **`price_lists`, konwersja** (`20261022T111815_price_lists_price_books_conversion.ts`), w jednej
   transakcji, czytająca tylko własne tabele i tabelę `sales_channels` jądra: jeden cennik cen
   bazowych na każdą walutę użytą w przedziale cennika *Default* oraz na domyślną walutę platformy
   (cennik domyślnej waluty zachowuje id `00000000-0000-4000-8000-00000000d51b`); każdy przedział
   cennika *Default* stał się stałym wierszem produktu w cenniku cen bazowych swojej waluty; każdy inny
   cennik został usunięty razem z listą produktów, przedziałami, regułą i pozycjami macierzy — poza
   cennikiem, do którego nadal odwoływała się inna tabela (przypięty feed produktowy): każdy cennik
   jest usuwany we własnym punkcie zapisu (savepoint), a ten, którego usunięcie zgłasza naruszenie
   klucza obcego, zostaje **wycofany z użycia** — usunięto jego wiersze, odbiorców, powiązania z
   kanałami i linie produktów, `status = 'expired'`, `audience_kind = 'everyone'`, bez dat, z tym
   samym id i nazwą `<old name> (removed by the 0.108.0 upgrade)`, przy czym dawna nazwa jest
   skracana tak, by całość mieściła się w 200 znakach (decyzja właściciela z 24.10.2026,
   `research.md` R4, odstępstwo od N13). Migracja `product_feeds`
   `20261023T234605_product_feeds_price_list_fk_dropped.ts`, wykonywana po konwersji, usuwa
   `product_feeds_price_list_fk`, więc wycofany cennik można później usunąć; feed do niego
   przypięty zgłasza do tego czasu `not_active`, a potem `not_found`; stare
   tabele i kolumny zostały usunięte; typ `base` zmienił nazwę na `regular`.
4. **`price_lists`, po konwersji**: `20261022T182527_price_lists_product_lines.ts` tworzy
   `price_list_product_lines` i wypełnia ją na podstawie zapisanych wierszy, a
   `20261023T152351_price_lists_price_surface_targeted_marks.ts` dodaje tabelę znaczników (profil,
   produkt) `price_profile_stale_products` i `price_profiles.revision` na potrzeby odświeżania
   powierzchni cen tylko tam, gdzie to potrzebne.

Dla opiekunów importu cen napisanego dla usuniętego `priceListAdminPort`:

| Usunięte wywołanie `priceListAdminPort` | Zamiennik w `priceBookWritePort` |
| --- | --- |
| `getById(priceListId)` | brak — cennik cen bazowych wskazuje się walutą |
| `listProducts(priceListId)` | `basePrices(productId)` → `byCurrency[code].product` i `.variants` |
| `addProduct(priceListId, productId)` | brak — cenniki nie mają listy produktów; wystarczy zapisać progi produktu |
| `replaceBrackets(priceListId, productId, bracketsByCurrency)` | `replaceProductBaseTiers(productId, tiersByCurrency)` albo `replaceBasePrices(productId, { byCurrency })` |
| `summarizeBracketsForProduct(productId)` | `booksPricingProduct(productId)` |

Co to oznacza dla instancji: ceny bazowe pochodzące z cennika *Default* zostały zachowane; **żadnego
innego cennika już nie ma** i trzeba je utworzyć ponownie jako cenniki (w instancji z danymi sklepu
demonstracyjnego jego cenniki przywraca `pnpm run cli demo reset`, a po nim `pnpm run cli demo seed`);
a produkt, który miał tylko *Default unit price* i nie miał przedziału w
cenniku *Default*, **nie ma ceny**, dopóki nie wpisze się dla niego ceny bazowej. Zapisy produktów i
wariantów oraz import produktów odrzucają teraz `defaultPrice`, `price` i `priceOverride` z kodem
`400 PRICE_SET_IN_PRICE_BOOKS`. Pliki changeset wydania wymieniają każde usunięte wywołanie razem z
jego zamiennikiem.

## Testy

| Co | Gdzie |
| --- | --- |
| Wektory przykładów (E1–E3, kolejność, promocje, priorytet, progi ilościowe, odbiorcy, kanały, narzuty, warianty) | `backend/test/integration/price_lists/worked-examples/` |
| Pełne sprawdzenie kolejności, klucz porządku algorytmu i jego własności | `src/backend/services/precedence.test.ts`, `book-resolver.test.ts` |
| Zgodność wszystkich powierzchni; partia = pojedyncze wywołanie; porządek sortowania = karty | `backend/test/integration/price_lists/pricing-surfaces-agree.test.ts`, `listing-prices-batch.test.ts`, `line-prices-batch.test.ts`, `price-surface-identity.test.ts` |
| Co oznacza zmieniony cennik, w porównaniu z pełną przebudową | `backend/test/integration/price_lists/price-surface-list-changes.test.ts`, `src/backend/services/surface-change.test.ts` |
| Odczyt koszyka = składanie zamówienia | `backend/test/integration/carts/cart-read-equals-placement.test.ts` |
| API administracyjne, zakres, wersje, podgląd bez zapisu, usunięte trasy | `backend/test/contract/price_lists/` |
| Porty zapisu dla modułów | `backend/test/integration/price_lists/price-book-write-port.test.ts`, `price-book-row-write-port.test.ts`, `src/backend/services/price-book-row-write.test.ts` |
| Konwersja; świeża instalacja; scenariusze demonstracyjne | `backend/test/integration/price_lists/conversion.test.ts`, `fresh-install.test.ts`, `demo-scenarios.test.ts` |
| Wydajność (`PERF_RUN=true`) | `backend/test/perf/price_lists/price-surface.bench.ts`, `book-resolver.bench.ts`, `book-lines-page.bench.ts`, `editor-import-save.bench.ts` |
