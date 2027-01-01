---
title: Katalog
sidebar_label: Katalog
description: Produkty, warianty, kategorie, atrybuty, kanały sprzedaży
---

# Katalog (`catalog`)

Katalog produktów: produkty (Products), warianty (ProductVariants), kategorie (Categories), atrybuty
(ProductAttributes) oraz ustawienia produktów w poszczególnych kanałach sprzedaży (sam kanał
sprzedaży należy do platformy). Odpowiada za wszystkie ścieżki odczytu, z
których korzysta storefront, oraz za edycję katalogu w panelu administracyjnym.

## API publiczne

Trasy administracyjne są chronione przez `catalog:read` (lista i odczyt) i `catalog:write` (zmiany).

Odczyty storefrontu, które zawierają cenę — lista produktów, szczegóły produktu i
`/products/:idOrSlug/links` — przyjmują `?currency=` (kod ISO 4217). Odpowiedź jest wyceniana w
tej walucie, jeśli kanał sprzedaży ją oferuje, a w przeciwnym razie w walucie domyślnej kanału;
w obu przypadkach każda cena podaje swoją walutę. Niepoprawny kod jest odrzucany z
`400 VALIDATION_FAILED`.

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/catalog/products` | storefront / klucz API | Lista, wyszukiwanie i filtrowanie produktów w aktywnym kanale sprzedaży; `?page=` odczytuje jedną numerowaną stronę w domyślnej kolejności — zob. [Numerowane strony](#numbered-pages) |
| `GET /api/v1/catalog/products/:idOrSlug` | storefront | Szczegóły produktu (bez kwoty, gdy tryb wyświetlania cen oglądającego to *Żaden*); `?include=content` dodaje treść Page Buildera produktu ([Treść produktu](./catalog/product-content.md)); `?formerSlug=accept` znajduje go także po kluczu globalnym, który miał wcześniej ([Bloki zachowują produkt](./catalog/url-keys-and-redirects.md#blocks-keep-the-product)) |
| `GET /api/v1/catalog/categories` | storefront | Zagnieżdżone drzewo kategorii |
| `GET /api/v1/catalog/categories/:id/content` | storefront | Treść strony jednej kategorii, dobrana do języka wywołującego |
| `GET /api/v1/catalog/filters?q&filter[category]&filter[attr.<key>]` | storefront | Atrybuty, po których można filtrować w aktywnym kanale sprzedaży, z liczbą produktów przy każdej opcji, liczoną wśród produktów pokazywanych przez listę obok: produktów widocznych dla wywołującego, zawężonych tymi samymi `q`, `filter[category]` i `filter[attr.<key>]` co w `GET /api/v1/catalog/products` — zob. [Liczniki filtrów](#facet-counts) |
| `GET /api/v1/catalog/product-count?filter[category]&filter[attr.<key>]` | storefront | Ile produktów ma dla wywołującego lista zawężona tymi samymi `filter[category]` i `filter[attr.<key>]`, wynik sprzed najwyżej pięciu minut: `{ totalItems }`, `null`, gdy nie dało się go policzyć na czas — zob. [Liczba produktów](#product-count) |
| `GET /api/v1/catalog/sitemap.xml` | sklep, roboty wyszukiwarek | Indeks map witryny, serwowany przez `seo` |
| `GET /api/v1/admin/catalog/products?status&archived&categoryId&salesChannelId&stock` | administrator | Lista produktów w panelu. `status` to `active` albo `inactive` (każda inna wartość: `400 VALIDATION_FAILED`); `archived` to `exclude` (domyślnie), `include` albo `only` — dawne `includeArchived=1` oznacza `include`. `counts` to `{ all, active, inactive, archived }` — zob. *Status produktu i archiwizacja*. `categoryId`, `salesChannelId`, `stock` i `filter[attr.<key>]` zawężają listę — zob. *Filtrowanie listy produktów* |
| `GET /api/v1/admin/catalog/products/:id` | administrator | Szczegóły produktu |
| `POST /api/v1/admin/catalog/products` | administrator | Utworzenie produktu (`type` nie można zmienić po utworzeniu; `sku` można edytować) |
| `PATCH /api/v1/admin/catalog/products/:id` | administrator | Aktualizacja (łącznie z `sku`); zapisuje wpis audytu ze stateBefore / stateAfter; odrzuca z `409 SKU_ALREADY_EXISTS` (token `held_by_product` albo `held_by_variant`, `details.sku`), gdy nowe SKU należy już do innego produktu albo wariantu |
| `DELETE /api/v1/admin/catalog/products/:id` | administrator | Usunięcie (miękkie) — to nie jest akcja Archiwizuj; zwalnia SKU produktu i jego wariantów ([niżej](#usunięty-produkt-zwalnia-swoje-sku)) |
| `POST /api/v1/admin/catalog/products/:id/archive` | administrator (`catalog:write`) | Archiwizacja jednego produktu — zob. *Status produktu i archiwizacja* |
| `POST /api/v1/admin/catalog/products/:id/restore` | administrator (`catalog:write`) | Przywrócenie jednego zarchiwizowanego produktu |
| `GET`, `POST /api/v1/admin/catalog/products/list-views`; `PATCH`, `DELETE …/list-views/:id` | administrator | Zapisane widoki listy produktów — zob. *Zapisane widoki* niżej |
| `GET /api/v1/admin/catalog/bulk-operations`, `GET …/bulk-operations/:id` | administrator (`catalog:read`) | Operacje zbiorcze w tle i wynik jednej operacji dla każdego produktu |
| `POST /api/v1/admin/catalog/bulk-operations/:id/undo` | administrator (`catalog:write`) | Cofnięcie zakończonej operacji zbiorczej; odrzucane z `409 BULK_OPERATION_RUNNING`, dopóki operacja czeka lub trwa, `409 BULK_OPERATION_ALREADY_REVERTED`, gdy została już cofnięta, i `409 BULK_OPERATION_NOT_REVERSIBLE`, gdy nie ma czego przywrócić albo edycja zmieniła kanały sprzedaży lub kategorie, których cofnięcie nie przywraca (do issue #501 wszystkie trzy były `409 VERSION_CONFLICT`) |
| `GET /api/v1/admin/catalog/attributes` | administrator | Lista atrybutów |
| `GET /api/v1/admin/catalog/attributes/by-flag?flag=isPromoRule\|isComparable\|...` | administrator | Dane do listy wyboru — wszystkie atrybuty z żądaną flagą: `id`, `key`, `label`, `labelDefault`, `valueType`, `isVariantAxis` oraz `options: [{ value, label, labelDefault }]` dla atrybutów typu select, multiselect i enum |
| `GET /api/v1/admin/catalog/attributes/:idOrKey` | administrator | Odczyt jednego atrybutu |
| `POST /api/v1/admin/catalog/attributes` | administrator | Utworzenie atrybutu (przyjmuje nowe flagi i `options[]` bezpośrednio w treści dla typów wyboru) |
| `PATCH /api/v1/admin/catalog/attributes/:key` | administrator | Natychmiastowa zmiana `isFilterable` / `isSearchable` / `isVariantAxis` / `isPromoRule` / `isPriceRule` / `isComparable` / `isVisibleOnProductPage` / `isRequired` / `filterPosition` (ponownie emituje `attribute.updated.v1`) |
| `GET /api/v1/admin/catalog/attributes/:idOrKey/usage` | administrator | Co napotka usunięcie atrybutu — przynależność do zestawów, wartości produktów, treść produktów ([Atrybuty](./catalog/attributes.md#usuwanie-atrybutu)) |
| `DELETE /api/v1/admin/catalog/attributes/:idOrKey` | administrator | Usunięcie atrybutu dowolnego typu; odrzucane z `409`, dopóki zawiera go zestaw atrybutów albo nieusunięty produkt ma jego wartość (na produkcie, w kanale sprzedaży lub na wariancie) |
| `GET /api/v1/admin/catalog/attributes/:idOrKey/options` | administrator | Lista opcji atrybutów typu select/enum/multiselect |
| `POST /api/v1/admin/catalog/attributes/:idOrKey/options` | administrator | Dodanie opcji |
| `PATCH /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` | administrator | Zmiana label / labelDefault / isDefault / sortOrder (wartości `value` opcji nie można zmienić) |
| `DELETE /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` | administrator | Usunięcie; odrzucane z `409 ATTRIBUTE_OPTION_IN_USE`, dopóki którykolwiek produkt ma tę wartość |
| `POST /api/v1/admin/catalog/products/:id/attribute-set-preview` | administrator (`catalog:write`) | Podgląd, które atrybuty będą edytowalne, a które ukryte, gdy operator zmieni zestaw atrybutów produktu |
| `GET /api/v1/admin/catalog/categories` | administrator | Płaska lista, z której panel buduje drzewo |
| `POST /api/v1/admin/catalog/categories` | administrator | Utworzenie (kategoria nadrzędna musi istnieć); slug, który ma już kategoria siostrzana, daje `409 CATEGORY_SLUG_TAKEN` (`details.slug`, `parentCategoryId`), przy tworzeniu i przy aktualizacji. `customFieldValues` są sprawdzane według definicji pól niestandardowych kategorii i zapisywane razem z kategorią; odrzucona wartość daje `422 CUSTOM_FIELD_VALUE_INVALID` (wpisy `details` `{ path, issue }`) i nic nie jest tworzone. **Wymagane** pole kategorii jest egzekwowane przy każdym utworzeniu, także gdy żądanie nie przesyła żadnych wartości |
| `PATCH /api/v1/admin/catalog/categories/:id` | administrator | Aktualizacja (także `customFieldValues`, odrzucanych jak przy tworzeniu); przy zmianie kategorii nadrzędnej sprawdzany jest łańcuch nowej kategorii nadrzędnej, aby odrzucić cykle (`409 CATEGORY_MOVE_CYCLE`, `details.categoryId`, `parentCategoryId`) |
| `DELETE /api/v1/admin/catalog/categories/:id` | administrator | Usunięcie miękkie; odrzucane z `409 CATEGORY_HAS_CHILDREN` (`details.categoryId`, `childCount`), gdy odwołuje się do niej aktywna kategoria podrzędna |
| `GET /api/v1/admin/catalog/categories/:id/content` | administrator | Treść strony kategorii — jeden dokument Page Buildera na język ([Treść strony kategorii](./catalog/category-content.md)) |
| `PUT /api/v1/admin/catalog/categories/:id/content` | administrator | Zastąpienie treści strony kategorii; `null` ją czyści |
| `GET /api/v1/admin/catalog/categories/:id/channel-visibility` | administrator | Kategoria w każdym kanale sprzedaży — zobacz [Kategorie w kanale sprzedaży](#category-sales-channels) |
| `GET /api/v1/admin/catalog/products/:id/content` | administrator | Atrybuty treści produktu z podsumowaniem dla każdego języka ([Treść produktu](./catalog/product-content.md)) |
| `GET /api/v1/admin/catalog/products/:id/content/:attributeKey` | administrator | Koperta jednego atrybutu treści — jeden dokument Page Buildera na język |
| `PUT /api/v1/admin/catalog/products/:id/content/:attributeKey` | administrator | Zastąpienie koperty jednego atrybutu treści; `null` ją czyści |
| `PUT /api/v1/catalog/products/by-sku/:sku` | klucz API | Idempotentne utworzenie lub aktualizacja (synchronizacja PIM); aktualizacja jest audytowana jako `product.update` ze wskazaniem klucza (`apiKeyId`) i nigdy nie podlega kontroli kompletności. Zobacz [Co może zawierać żądanie produktu](#product-request-fields) |

### Liczniki filtrów {#facet-counts}

Panel filtrów w storefroncie pokazuje przy każdej opcji atrybutu filtrowalnego, ile produktów klient
zobaczy z tą opcją. `GET /api/v1/catalog/filters` liczy je wśród produktów listy, obok której stoi
panel, dlatego przyjmuje te same parametry zawężające co lista i w tym samym znaczeniu co
`GET /api/v1/catalog/products`:

| Parametr | Zawęża liczniki do |
| --- | --- |
| `q` | Produktów pasujących do zapytania tekstowego |
| `filter[category]=<slug>` | Kategorii i jej aktywnych podkategorii, tak jak pokazuje je lista z PostgreSQL; tam, gdzie odpowiada indeks wyszukiwarki, tylko jej produktów przypisanych bezpośrednio — zob. *Znane ograniczenia* niżej. Slug, który nie wskazuje aktywnej kategorii, nie zostawia w odpowiedzi żadnego atrybutu |
| `filter[attr.<key>]=<value>`, powtarzalny | Wybranych wartości — zob. niżej |

Liczniki są zawsze liczone w aktywnym kanale sprzedaży, według wartości, które pokazuje tam karta
produktu (łącznie z nadpisaniami kanału), i tylko wśród produktów, które wywołujący może zobaczyć.
Produkt ograniczony do organizacji jest liczony dla zalogowanego kupującego z tej organizacji, a dla
gościa nie.

**Wybrane filtry są liczone dysjunkcyjnie.** Wartości jednego atrybutu są alternatywami (LUB), a
różne atrybuty muszą być spełnione jednocześnie (I), tak jak na liście. Każdy atrybut jest liczony
przy wszystkich wybranych filtrach **z wyjątkiem własnych**: wybranie koloru *czerwonego* zawęża liczniki
*rozmiaru* do czerwonych produktów, a pozostałe kolory zachowują swoje liczby i nadal można je
wybrać. Licznik opcji to liczba produktów, które ją mają, wśród produktów pasujących do wyborów we
wszystkich pozostałych atrybutach — czyli tyle, ile pokaże lista, gdy ta opcja będzie jedyną
wybraną wartością atrybutu.

- Wybrana wartość, której przy pozostałych wyborach nie ma już żaden produkt, nadal jest zwracana,
  z `count: 0`, więc panel pokazuje ją jako zaznaczoną i klient może ją odznaczyć — o ile atrybut
  może przyjąć tę wartość: jest to jedna z opcji zdefiniowanych dla atrybutu wyboru albo `true` lub
  `false` dla atrybutu tak/nie. Dla atrybutu bez listy opcji zwracanych jest najwyżej 50 takich
  wartości na atrybut, każda o długości najwyżej 200 znaków. Każda inna wybrana wartość jest
  pomijana w odpowiedzi: ciąg zapytania pochodzi od wywołującego, a odpowiedź anonimowa jest
  współdzielona ze wszystkimi odwiedzającymi.
- Opcje są uporządkowane według wartości, a liczby w porządku liczbowym (`2` przed `10`), więc nie
  zmieniają miejsc, gdy zmienia się wybór.
- Atrybut jest pomijany, gdy żadna z jego opcji nie ma produktu i żadna nie jest wybrana. Atrybut
  liczbowy, cenowy lub datowy (`range`) jest pomijany, gdy żaden liczony produkt nie ma jego
  wartości. Wartość opróżniona dla kanału lub języka to brak wartości, tak w opcjach, jak i w
  zakresach.
- Zakres cen (`minPrice`, `maxPrice`) zawęża liczniki tak samo jak listę, według cen wywołującego.
  Dopóki te ceny nie są zapisane (tuż po pierwszej wizycie w nowym kanale, walucie albo cenniku
  kupującego), liczniki pomijają zakres. Strona, która ukrywa ceny, odrzuca go z
  `400 PRICE_ORDERING_UNAVAILABLE`, tak jak lista.
- `filter[attr.<key>]` wskazujący atrybut, który nie jest filtrowalny, jest odrzucany z
  `400 FILTER_NOT_ALLOWED`, tak samo jak na liście.
- Bez żadnego z tych parametrów liczniki obejmują, jak dotąd, wszystkie produkty, które wywołujący
  może zobaczyć w kanale.

**Dla programistów.** Obie trasy odczytują parametry funkcją `parseListingFilterQuery`
(`src/backend/listing-filter-query.ts` w tym module). Liczeniem zajmuje się
`CatalogQueryService.getFilterDefinitions(ctx, narrowing)`. Liczy PostgreSQL, jednym zapytaniem
(`src/backend/services/facet-counts.sql.ts`) niezależnie od wybranych filtrów, i zwraca każdą różną
wartość z jej licznikiem, więc zużycie pamięci zależy od liczby opcji, a nie produktów. Funkcja
`facetResults` (`src/backend/services/facet-counts.ts`) zamienia to na opcje i zakresy. Gdy `q` obsługuje indeks wyszukiwarki — domyślnie,
o ile nie ustawiono `CATALOG_SEARCH_BACKEND=postgres` — trasa prosi moduł `search` o identyfikatory
pasujących produktów w kategorii (`matchingProductIds({ q, categorySlug })`, najwyżej
`SEARCH_MATCHING_IDS_MAX`) i liczy je w PostgreSQL. Filtry atrybutów nigdy nie trafiają do indeksu,
a odpowiedź ma nagłówek `x-search-backend`. Bez `q` liczniki zawsze pochodzą z PostgreSQL. Funkcja
`getFilters` storefrontu (`storefront/lib/api/catalog.ts`) wysyła te same parametry co
`listProducts` i pyta w imieniu oglądającego: odpowiedź dla anonimowego odwiedzającego jest
przechowywana w pamięci podręcznej dla danego adresu URL przez 60 sekund pod tagiem
`catalog:filters`, a odpowiedź dla zalogowanego kupującego nie jest przechowywana.

**Znane ograniczenia.** Zostają dwie różnice między indeksem wyszukiwarki a PostgreSQL, opisane w
osobnym zgłoszeniu:

- **Kategorie.** Indeks wyszukiwarki zapisuje tylko bezpośrednie kategorie produktu, a opisane
  wyżej liczniki obejmują aktywne poddrzewo kategorii tylko na ścieżce PostgreSQL. Zapytanie
  tekstowe obsłużone przez indeks bierze identyfikatory z indeksu, więc przy `q` i
  `filter[category]` zarówno lista, jak i liczniki obejmują tylko produkty przypisane do kategorii
  bezpośrednio, a kategoria nadrzędna bez własnych produktów nie pokazuje żadnego. Przy
  `CATALOG_SEARCH_BACKEND=meilisearch` strona kategorii bez `q` jest listowana z indeksu (tylko
  produkty bezpośrednie), a jej liczniki pochodzą z PostgreSQL (aktywne poddrzewo), więc w kategorii
  nadrzędnej liczniki mogą przekraczać to, co pokazuje lista.
- **Nadpisania kanału.** Tam, gdzie listę obsługuje indeks (`q` albo każda lista przy
  `CATALOG_SEARCH_BACKEND=meilisearch`), `filter[attr.<key>]` na liście porównuje bazowe wartości
  atrybutów produktu, a liczniki stosują wybór do wartości obowiązujących w kanale sprzedaży.
  Produkt, którego atrybut filtrowalny ma nadpisanie w kanale, może więc być policzony przy
  wartości, dla której lista go nie zwraca, i odwrotnie.

### Numerowane strony {#numbered-pages}

`GET /api/v1/catalog/products` stronicuje przez `cursor`: każda odpowiedź podaje kursor następnej
strony. Storefront, który pokazuje numery stron, prosi zamiast tego o stronę po numerze, przez
`?page=N`. Odpowiedź to strona N listy w jej domyślnej kolejności, od najnowszych, po `limit`
produktów na stronę.

| Parametr | Reguła |
| --- | --- |
| `page` | Liczba całkowita od 1 do 25 000. Bez niego lista odpowiada dokładnie tak jak wcześniej |
| `limit` przy `page` | Od 1 do 96. Bez niego 50. Bez `page` `limit` nadal przyjmuje do 200 |

`filter[category]` i `filter[attr.<key>]` zawężają numerowaną stronę tak, jak zawężają listę.
Odpowiedź jest odpowiedzią listy z dodanym `pageInfo`:

```jsonc
{
  "data": [ /* produkty strony */ ],
  "pagination": { "cursor": "…", "hasMore": true, "limit": 24 },
  "capabilities": { "priceOrdering": true, "priceDisplayMode": "net_only", "priceRangeBasis": "net", "ratingOrdering": true },
  "pageInfo": { "page": 3, "pageSize": 24 }
}
```

- `hasMore` mówi, czy po stronie jest jeszcze produkt, a `cursor` prowadzi dalej od jej ostatniego
  produktu, więc klient może stamtąd kontynuować stronami kursora.
- **Za ostatnią stroną** odpowiedź to `200` bez produktów, z `hasMore: false` i bez kursora.
- `capabilities.priceDisplayMode` mówi, jak ceny są pokazywane pytającemu (`net_only`,
  `both`, `gross_only` albo `none`), w każdej odpowiedzi listy. Pola nie ma, gdy nie odpowiada
  żaden moduł cenników.
- `capabilities.priceRangeBasis` mówi, które ceny porównują `minPrice` i `maxPrice`: `net` (netto)
  albo `gross` (brutto), więc strona może podpisać swoje pola. Zobacz
  `priceBasis` poniżej.
- `pageInfo` nie zawiera sumy. Liczba stron wynika z [liczby produktów](#product-count).
- **Odmowy.** Każda to `400 VALIDATION_FAILED` z `details: [{ path, issue }]`:

| Żądanie | `path` | `issue` |
| --- | --- | --- |
| `page`, które nie jest liczbą całkowitą, jest mniejsze niż 1 lub większe niż 25 000, jest puste albo powtórzone | `page` | `must be an integer between 1 and 25000` |
| `page` razem z `cursor`, `q`, `ids` lub `changedSince` | `page` | `cannot be combined with <name>` |
| `page` z `sort` innym niż `relevance` lub `-createdAt` albo z `minPrice` lub `maxPrice` | `page` | `is available with the default ordering only` |
| `page` z `limit` większym niż 96 | `limit` | `must be at most 96 with page` |

Strona jest odczytywana z PostgreSQL niezależnie od `CATALOG_SEARCH_BACKEND`, więc odpowiedź ma
`x-search-backend: postgres`. Jej zapytanie ma limit czasu 5 sekund. Strona, która go osiągnie,
jest odrzucana z [`503 CATALOG_LISTING_TIMED_OUT`](#listing-timed-out). Gdy
[liczba produktów](#product-count) dla wywołującego jest w pamięci podręcznej, a strona N zaczyna się
co najmniej jedną pełną stronę za nią, odpowiedzią jest pusta odpowiedź „za ostatnią stroną”,
udzielona bez odczytu produktów. Strona, która zaczyna się bliżej, jest odczytywana, więc lista,
która właśnie urosła, pokazuje swoją nową ostatnią stronę. Gdy liczby nie ma w pamięci podręcznej,
strona jest odczytywana jak każda inna i nigdy nie czeka na liczbę. Jak każdy publiczny odczyt
numerowana strona podlega globalnemu limitowi żądań platformy (`BACKEND_RATE_LIMIT_MAX`). Jej
własne ograniczenia: największy numer strony, największy rozmiar strony, limit czasu i zapamiętana
liczba produktów.

**Przesuwanie się stron.** Strony są wycinane według pozycji w chwili odczytu. Produkt dodany lub
usunięty między dwoma odczytami przesuwa każdy późniejszy produkt o jedną pozycję. Przy odczytach
strony N i strony N + 1 przez odwiedzającego jeden produkt może się wtedy pojawić dwa razy albo
wcale. Na liście od najnowszych każdy nowy produkt przesuwa pozostałe w dół. Każda strona jest
poprawna w chwili, w której jest odczytywana.

Po dużym imporcie lista może być dłuższa od zapamiętanej liczby produktów o więcej niż stronę. Nowe
najdalsze strony zwracają wtedy pustą odpowiedź, dopóki ta liczba nie wygaśnie, najwyżej pięć minut.

**Co strona N mówi wyszukiwarkom.** Storefront referencyjny numeruje stronę kategorii, stronę
docelową i `/catalog`, gdy nie działa żaden filtr, zapytanie tekstowe, przedział cen ani inna
kolejność, i podaje do nich odnośniki pod `?page=N`. Strona N od 2 wzwyż jest swoim własnym adresem
kanonicznym przy domyślnym rozmiarze strony 24, nie ma alternatyw językowych, a jej tytuł i opis
kończą się „ – strona N”. Przy innym rozmiarze strony jej adresem kanonicznym jest lista bez `page`.
Strona 1 nie ma `page` w adresie i żadna mapa witryny nie zawiera adresu z `page`.

**Dla programistów.** `CatalogQueryService.listProducts` odczytuje numerowaną stronę zapytaniem
domyślnej listy, z `offset (N − 1) × limit` i `limit + 1` wierszami. Ponieważ to zapytanie kończy
się na limicie, warunek dostępności jest użyty w postaci filtra sprawdzanego wiersz po wierszu.
Trasa sprawdza kombinacje przez `productListPageRefusals` z `@endora-commerce/contracts`, używając
`limit`, o który prosiło żądanie, przed obcięciem do 200. Zapamiętaną liczbę czyta przez
`ProductCountCache.knownTotalItems`, która nigdy jej nie liczy.

### Wyszukiwanie tekstu w PostgreSQL {#text-search-in-postgresql}

Na `GET /api/v1/catalog/products` z `q` odpowiada indeks wyszukiwania. PostgreSQL odpowiada, gdy indeks
jest niedostępny, gdy moduł Search jest wyłączony, przy `CATALOG_SEARCH_BACKEND=postgres` oraz na
żądanie, którego indeks nie obsługuje (`changedSince`, zakres cen, sortowanie po cenie albo po ocenie).
`GET /api/v1/external/catalog/products` zawsze czyta z PostgreSQL.

W kolejności domyślnej i po nazwie lista z `q` ma ten sam limit czasu zapytania 5 sekund co numerowana
strona. Lista, która go osiągnie, jest odrzucana z
[`503 CATALOG_LISTING_TIMED_OUT`](#listing-timed-out).

**Dla inżynierów.** W kategorii `gatheredProductsSql`
(`src/backend/services/gathered-products.sql.ts`) znajduje produkty kategorii, potem te, które pasują
do filtrów, i dopiero wtedy dołącza kanał. PostgreSQL nie potrafi oszacować, ile produktów pasuje do
tekstu, i w jednym zapytaniu porównywał każdy pasujący produkt z każdym produktem kanału.
[Liczby przy filtrach](#facet-counts) dla wyszukiwania tekstu i lista po nazwie są odczytywane tak
samo, a bez kategorii: z produktów kanału. Lista w kolejności domyślnej bez kategorii czyta zamiast
tego produkty od najnowszych i kończy, gdy strona jest pełna.

### Lista, która trwa zbyt długo {#listing-timed-out}

Numerowana strona, lista z `q` w kolejności domyślnej albo po nazwie oraz
[liczby przy filtrach](#facet-counts) mają w bazie danych po 5 sekund.
Gdy potrzebują więcej, odpowiedzią jest `503 CATALOG_LISTING_TIMED_OUT` z `Retry-After: 10` i
`Cache-Control: private, no-store`, bez `data` i bez `pagination`: lista się nie skończyła, a to samo
żądanie z tym samym `cursor` można po przerwie wysłać ponownie.

Referencyjny storefront sam nie ponawia żądania. Gdy zabraknie produktów, pokazuje „Nie udało się
wczytać tej strony” z przyciskiem „Spróbuj ponownie”, a nie pustą listę. Gdy zabraknie liczb, pokazuje
produkty, a w panelu filtrów „Nie udało się wczytać filtrów. Spróbuj ponownie za chwilę.”; wybrane już
filtry nadal obowiązują i można je wyczyścić. Tak samo postępuje, gdy odczyt liczb kończy się innym
błędem serwera albo trwa ponad 10 sekund.

### Liczba produktów {#product-count}

Storefront, który numeruje strony listy, musi wiedzieć, ile jest stron.
`GET /api/v1/catalog/product-count` odpowiada, ile produktów ma lista dla wywołującego, żeby
storefront mógł podać odnośnik do ostatniej strony. To osobny odczyt, więc strona listy nigdy na
niego nie czeka.

| Parametr | Zawęża liczbę do |
| --- | --- |
| `filter[category]=<slug>` | Kategorii i jej aktywnych podkategorii, o ile pokazuje je kanał sprzedaży. Slug, który nie wskazuje aktywnej kategorii pokazywanej w kanale, daje `0` |
| `filter[attr.<key>]=<value>`, powtarzalny | Wybranych wartości, w znaczeniu listy: wartości jednego atrybutu są alternatywami, różne atrybuty muszą pasować wszystkie |
| `minPrice`, `maxPrice`, `priceBasis` | Produktów, których cena dla wywołującego mieści się w zakresie, tak jak filtruje nimi lista |

Pozostałe parametry są pomijane. Strona, która ukrywa ceny, odrzuca zakres cen z
`400 PRICE_ORDERING_UNAVAILABLE`. `filter[attr.<key>]` wskazujący atrybut, który nie jest
filtrowalny, jest odrzucany z `400 FILTER_NOT_ALLOWED`, tak jak odrzuca go lista. Odpowiedź to
`{ "totalItems": 240 }`:

- **To liczba wywołującego.** Liczy produkty, które wywołujący może zobaczyć w aktywnym kanale
  sprzedaży i języku, według tych samych reguł co lista. Produkt ograniczony do organizacji jest
  liczony dla zalogowanego kupującego z tej organizacji i dla nikogo innego. Odpowiedź dla
  zalogowanego kupującego ma nagłówek `Cache-Control: private, no-store`.
- **Ma najwyżej pięć minut.** Liczba jest przechowywana przez pięć minut dla każdej listy, kanału
  sprzedaży, języka i grupy odbiorców. Grupa to gość, zalogowany kupujący albo jedna organizacja
  wskazana na liście dozwolonych. Nic jej wcześniej nie czyści: po dodaniu lub usunięciu produktów
  liczba, a z nią ostatnia strona, do której storefront podaje odnośnik, może się różnić od
  rzeczywistej przez najwyżej pięć minut. Same strony są odczytywane wtedy, gdy ktoś o nie prosi.
- **`null` oznacza, że nie dało się jej policzyć na czas.** Liczenie ma limit czasu zapytania
  5 sekund. Gdy go osiągnie, odpowiedź to `{ "totalItems": null }`, a ten wynik jest zapamiętywany
  na minutę, więc lista nie jest liczona od nowa przy każdym żądaniu. Storefront pokazuje wtedy
  odnośniki „poprzednia” i „następna” bez numerów stron.
- **Z zakresem cen jest liczona przy każdym żądaniu**, według cen wywołującego, i nie jest
  przechowywana. Zmiana ceny dociera do niej w ciągu około minuty. Dopóki ceny wywołującego nie są
  zapisane, odpowiedź to `null`.
- **Jest zawsze odczytywana z PostgreSQL**, niezależnie od `CATALOG_SEARCH_BACKEND`.

Jak każdy publiczny odczyt podlega globalnemu limitowi żądań platformy (`BACKEND_RATE_LIMIT_MAX`).
Jego własne ograniczenia: limit czasu, pięciominutowa pamięć podręczna i minutowe zapamiętanie
liczenia, które się nie skończyło.

**Dla programistów.** Trasa czyta parametry przez `parseListingFilterQuery`, tak jak lista i
liczniki filtrów. Liczenie przygotowuje `CatalogQueryService.prepareProductCount`. To `count(*)`
po zawężeniu samej listy, z warunkiem dostępności w postaci złączenia (`joined`,
`product-availability.sql.ts`), bo czyta każdy pasujący wiersz. Z filtrem
atrybutu produkty są najpierw zawężane w osobnej części zapytania, bo inaczej Postgres wybiera
złączenie, które w dużym katalogu trwa kilka sekund. `ProductCountCache`
(`src/backend/services/product-count-cache.ts`) przechowuje wynik w Redis pod
`b2b:catalog:product-count:v1:<sha-256>`. Skrót jest liczony z kanału, języka, grupy odbiorców,
posortowanych identyfikatorów kategorii i posortowanych filtrów atrybutów. Równoczesne żądania o
liczbę, której nie ma w pamięci podręcznej, dzielą w każdym procesie jedno liczenie. Bez Redis albo
gdy Redis zawodzi, liczba jest liczona przy każdym żądaniu i nic nie jest zapisywane. Organizacja
dostaje własną liczbę tylko wtedy, gdy wskazuje ją lista dozwolonych w kanale: na produkcie albo w
ustawieniach produktu dla kanału. Tylko lista dozwolonych pozwala organizacji zobaczyć więcej niż
dowolny zalogowany kupujący, więc każda inna organizacja dzieli liczbę zalogowanych kupujących.
Zbiór wskazanych organizacji jest przechowywany dla każdego kanału przez pięć minut pod
`b2b:catalog:allow-listed-orgs:v1:<channel>`, więc organizacja, którą lista dozwolonych dopiero
co wskazała, jest do tego czasu liczona jak zalogowany kupujący.

## Status produktu i archiwizacja

**Status** produktu to `active` albo `inactive` — globalnie oraz jako nadpisanie dla kanału
sprzedaży i dla pary kanał × język. `inactive` w dowolnym zakresie oznacza po prostu
**wyłączenie** w tym zakresie: produkt nie jest wyświetlany na listach, nie da się go wyszukać
ani zamówić, a jego strona odpowiada tak jak dla produktu, który nie istnieje. Wyłączenie
produktu nigdy go nie archiwizuje. Nowe i powielone produkty zaczynają jako `inactive`. Każda
inna wartość statusu jest odrzucana z `400 VALIDATION_FAILED` — w API panelu, przy zapisie
kluczem API `PUT /api/v1/catalog/products/by-sku/:sku` i w imporcie; archiwizacja nie jest
statusem.

**Archiwizacja** to osobna akcja obejmująca cały produkt, dostępna jako **Archiwizuj** i
**Przywróć** (`POST …/products/:id/archive`, `…/restore`) i wymagająca uprawnienia
`catalog:write`. Archiwizuj ustawia czas archiwizacji produktu i wycofuje go ze wszystkich
kanałów; Przywróć go czyści. Żadna z nich nie zmienia statusu w żadnym zakresie, a każda
zapisuje jeden wpis audytu z czasem archiwizacji przed i po. Archiwizacja produktu już
zarchiwizowanego albo przywrócenie produktu, który nie jest zarchiwizowany, odpowiada `200` i
niczego nie zmienia — bez wpisu audytu i bez zdarzenia.

- **Zbiorczo.** `POST /api/v1/admin/catalog/products/bulk-update` z
  `fields: { archived: true }` archiwizuje każdy zaznaczony produkt, a `false` je przywraca —
  każdy tą samą akcją i z własnym wpisem audytu. `archived` musi być jedynym polem żądania.
  Duże zaznaczenia działają jako zbiorcza operacja w tle, a jej cofnięcie przywraca każdy
  produkt do poprzedniego stanu. Operacja w tle zapisuje w audycie każdego produktu
  administratora, który jej zażądał, tak jak operacja wykonana od razu. Archiwizacja i
  przywracanie blokują produkt, więc dwie równoczesne archiwizacje jednego produktu
  archiwizują go raz.
- **Ustawienie `active` nigdy nie przywraca.** Zarchiwizowany produkt pozostaje zarchiwizowany
  niezależnie od statusu; przywraca go tylko Przywróć. Przywrócenie produktu `inactive`
  pozostawia go wyłączonym.
- **Produkty zarchiwizowane przed tą zmianą.** Do tego wydania produkt archiwizowało się,
  ustawiając go jako `inactive`. Każdy produkt, który w chwili aktualizacji jest `inactive`,
  pozostaje więc zarchiwizowany (z zachowanym czasem archiwizacji albo, gdy go nie miał, z
  czasem ostatniej zmiany) i **wymaga jawnego Przywróć**, aby wrócić — samo ustawienie `active`
  pozostawia go zarchiwizowanym.
- **Strona produktu.** Strona zarchiwizowanego produktu odpowiada `410 PRODUCT_ARCHIVED`
  („usunięty”), ale tylko kupującemu, który w przeciwnym razie mógłby go tam zobaczyć:
  sprawdzenie pomija archiwizację i czyta status globalny jako `active`, a wszystkie statusy
  kanału i pary kanał × język, przynależność do kanału, języki kanału, okres publikacji i
  odbiorcy nadal obowiązują. Wszędzie indziej, a także dla każdego produktu wyłączonego bez
  archiwizacji, strona odpowiada `404` dokładnie tak jak dla produktu, który nie istnieje.
- **Lista w panelu.** Zarchiwizowane produkty są domyślnie ukryte niezależnie od statusu;
  `archived=only` pokazuje tylko je, a `archived=include` pokazuje je obok pozostałych. Licznik
  i filtr `inactive` obejmują produkty wyłączone, ale niezarchiwizowane.
  Na liście produktów karta **Zarchiwizowane** ma własny adres, `/catalog/products/archived`,
  więc przycisk Wstecz przeglądarki i odświeżenie strony do niej wracają, a paleta poleceń
  (⌘K / CTRL+K) otwiera ją jako **Zarchiwizowane produkty** — wystarczy wpisać „archiwum” lub
  „archived”. Przy zaznaczeniu jej
  pasek oferuje Przywróć, Edycję zbiorczą i Usuń; na pozostałych kartach oferuje Edycję
  zbiorczą i Usuń. Ceny ustawia się w cennikach, nie na liście.
- **Z asystenta AI panelu.** Narzędzia asystenta `catalog.archive_product` i
  `catalog.restore_product` (`catalog:write`) archiwizują i przywracają produkty po
  zatwierdzeniu pokazanego planu — tą samą akcją i z tym samym wpisem audytu, z Tobą jako
  wykonawcą; większe zaznaczenia działają jako opisana wyżej operacja zbiorcza. Narzędzie
  statusu, `catalog.set_product_status`, tylko włącza i wyłącza produkty, nigdy ich nie
  archiwizuje ani nie przywraca, a wyszukiwanie produktów asystenta pokazuje także
  zarchiwizowane i oznacza je.

### Status dla kanału i języka, zbiorczo

`POST /api/v1/admin/catalog/products/bulk-update` z
`fields: { scopedStatus: { channelId, languageCode, value } }` ustawia status każdego
zaznaczonego produktu w jednym zakresie — kanale sprzedaży (`languageCode: null`) albo
jednej parze kanał × język — na `active` lub `inactive`, albo usuwa tam nadpisanie
wartością `inherit`. W każdym produkcie zmienia się tylko ten zakres; pozostałe zakresy
i status globalny zostają bez zmian. Produkt, który nie należy do kanału, albo język,
którego kanał nie oferuje, jest pomijany i raportowany jako `scope_invalid` — produkt
nigdy nie zostaje dodany do kanału. `scopedStatus` nie może wystąpić razem ze `status`
w jednym żądaniu. Zmiana każdego produktu to jeden wpis audytu z nazwą zakresu; duże
zaznaczenia wykonują się jako operacja zbiorcza w tle, której cofnięcie przywraca każdy
zakres i raportuje produkty zmienione w międzyczasie.

### Kontrola kompletności przy włączaniu produktu

Gdy **zmiana statusu** dokonana przez operatora włącza produkt w kanale sprzedaży i
języku — status globalny, status kanału albo pary kanał × język, pojedynczo lub
zbiorczo — produkt musi mieć w tym kanale i języku: niepustą obowiązującą **nazwę**
(kanał × język → kanał → globalna; celowo puste nadpisanie liczy się jako brak),
**klucz URL** (liczy się klucz globalny) oraz obowiązującą wartość każdego **wymaganego**
atrybutu ze swojego zestawu atrybutów. Ustawienie **Completeness check when switching a product on**
(`catalog.scope_completeness_gate`, jedna wartość dla całej platformy) decyduje, co się
dzieje, gdy czegoś brakuje:

- **`warn`** (domyślnie) — zmiana zostaje zapisana, a odpowiedź wymienia braki dla
  każdego kanału i języka (`warnings`, rodzaj `completeness`).
- **`refuse`** — zmiana nie zostaje zapisana: `422 SCOPE_INCOMPLETE` wymienia każdy
  kanał i język wraz z brakami. Zmiana, która włączyłaby produkt w kilku miejscach, jest
  odrzucana w całości, jeśli którekolwiek z nich nie spełnia warunków. W edycji
  zbiorczej produkty spełniające warunki zostają zmienione, a pozostałe są pomijane jako
  `completeness_gate`.

Sprawdzana jest wyłącznie zmiana statusu. Produkt, który staje się dostępny, bo
dołącza do kanału, kanał zyskuje język, zaczyna się jego okres publikacji, zmienia się
jego grupa odbiorców albo zostaje przywrócony z archiwum, nie jest sprawdzany — braki w
każdym kanale i języku pokazuje wtedy **mapa zakresów** w edytorze produktu.
Ustawienie `active` dla zarchiwizowanego produktu jest sprawdzane jak każda zmiana
statusu, choć produkt pozostaje zarchiwizowany. Importy, synchronizacja z PIM i upsert
przez klucz API nigdy nie są sprawdzane.

## Ceny

**Produkt nie ma własnej ceny.** Każda cena jest wierszem cennika modułu `price_lists`: cena bazowa
produktu w każdej walucie, ceny jego wariantów oraz każda cena katalogowa, cena kupującego i cena
promocyjna. Cenę bazową produktu ustawia się w zakładce **Pricing** edytora produktu — panel *Ceny
bazowe* i lista cenników ustalających cenę produktu pochodzą z modułu `price_lists` — albo w siatce
cennika cen bazowych. Ceny wariantów ustawia się w tych samych miejscach, nigdy w samym wariancie.
Na stronie modułu `price_lists` opisano, jak wybierana jest cena, którą płaci kupujący.

- **Karty na listach, strona produktu i produkty powiązane** pokazują własną cenę oglądającego —
  ceny jego organizacji i grupy klientów w kanale sprzedaży i walucie żądania. Produkt, którego
  warianty kosztują różnie, pokazuje najniższą cenę jako cenę *od* (`ProductSummary.price` niesie
  `variesByVariant` i `maxAmount`); naliczona cena promocyjna niesie zwykłą cenę kupującego jako cenę
  porównawczą; przy włączonym `pricing.show_list_price` niższa cena kupującego niesie cenę katalogową
  jako `listPrice`. Produkt, którego nic nie wycenia, nie ma ceny i prowadzi do zapytania ofertowego.
- **Sortowanie i filtrowanie według ceny** — `?sort=price`, `?sort=-price`, `minPrice`, `maxPrice`
  w `GET /api/v1/catalog/products` — porządkują i wybierają według tej samej ceny dla ilości 1, którą
  karty pokazują temu oglądającemu, a dla produktu z wariantami według ceny *od*. Produkty z ceną
  zawsze są przed produktami bez ceny. Porządek według ceny zawsze pochodzi z PostgreSQL, nigdy z
  indeksu wyszukiwania. Przechodzenie kursorem przez porządek według ceny pokazuje każdy produkt raz,
  o ile jego cena się w tym czasie nie zmienia; produkt, którego cena zmieni się w trakcie, może
  pojawić się dwa razy albo wcale, jak przy każdym kursorze po bieżącej cenie. Strona w porządku
  według ceny może być krótsza, a nawet pusta, i mimo to mieć dalszy ciąg (`hasMore: true`), gdy
  większość odczytanych wierszy jest ukryta przed oglądającym; wtedy należy podążyć za jej kursorem.
  Zakres cen w innym porządku odczytuje tylko pasujące produkty, więc strony są pełne aż do końca
  listy, a zakres, do którego nic nie pasuje, mówi to przy pierwszym żądaniu. Produkt, którego cena
  właśnie wyszła poza zakres, znika ze swojej strony. Zapisane ceny są odświeżane w ciągu około
  minuty od zmiany; do tego czasu może brakować produktu, którego cena właśnie weszła w zakres,
  a liczba produktów może się różnić od listy. Gdy wiele cen właśnie wyszło poza zakres albo ceny
  oglądającego nie są jeszcze zapisane, strona może być krótsza lub pusta i mimo to mieć dalszy ciąg;
  wtedy należy podążyć za jej kursorem.
  Kursor porządku według ceny i zakresu cen jest zapieczętowany: nie da się go odczytać ani zmienić,
  bo miejsce, od którego prowadzi dalej, może być produktem, którego oglądający nie widzi. Kursor,
  którego nie da się otworzyć — zmieniony, wydany przez wersję sprzed pieczętowania albo przed zmianą
  klucza sesji instancji — zaczyna listę od pierwszej strony.
- **Podstawa sortowania po cenie** — z `priceBasis=displayed` parametry `sort=price` i `sort=-price`
  porządkują według ceny brutto na stronie, która pokazuje tylko ceny brutto (`gross_only`), według
  stawki VAT każdego produktu. Bez niego, z `net` oraz na stronie, która pokazuje ceny netto albo obie,
  porządkują według ceny netto. Porównywana jest dokładna cena brutto, przed zaokrągleniem, więc dwie
  karty z tą samą pokazaną ceną mogą mieć różne miejsca. Po aktualizacji z wersji sprzed tej zmiany
  porządek pozostaje według cen netto, dopóki worker cen nie przebuduje zapisanych cen, co robi sam.
  Sklep wysyła `displayed`.
- **Sortowanie po ocenie** — `?sort=-rating` podaje najpierw produkty najlepiej oceniane;
  porządku rosnącego nie ma. Wyniki podaje moduł, do którego należą oceny, w platformie
  *Opinie o produktach*. Najpierw są produkty z oceną,
  a te z tym samym wynikiem w kolejności identyfikatora; po nich produkty bez oceny, od najnowszych.
  `capabilities.ratingOrdering` mówi, czy lista daje ten porządek. Gdy go nie daje (moduł jest wyłączony
  albo kanał nie pokazuje ocen na listach produktów), odpowiedź przychodzi w porządku domyślnym, a nie
  z odmową, więc zapisany adres dalej działa. Porządek zawsze pochodzi z PostgreSQL, także przy
  zapytaniu tekstowym, i jest liczony przy każdym żądaniu: koszt rośnie z liczbą ocenionych produktów.
  Opinia opublikowana w trakcie przeglądania kolejnych stron może przenieść swój produkt na inną stronę.
- **Podstawa zakresu cen** — `priceBasis` mówi, które ceny
  porównują `minPrice` i `maxPrice` na liście, w liczbie produktów i w licznikach filtrów. Bez niego,
  a także z `net`, porównują ceny netto. Z `displayed` porównują ceny, które widzi wywołujący: brutto
  na stronie, która pokazuje tylko ceny brutto (`gross_only`), według stawki VAT każdego produktu
  i zaokrąglone tak jak na karcie, a netto na stronie, która pokazuje ceny netto albo obie. Gdy stawek
  VAT nie da się odczytać, karty pokazują ceny netto i te ceny porównuje zakres. Podstawa dotyczy całej
  strony: produkt z własnym trybem wyświetlania jest porównywany tak jak pozostałe. Inna wartość jest
  odrzucana z `400 VALIDATION_FAILED`. Sklep wysyła `displayed` i nadaje filtrowi nagłówek *Cena
  brutto* albo *Cena netto* wszędzie tam, gdzie karty pokazują cenę brutto.
- **Stronicowanie i czas utworzenia** — domyślny porządek, a także porządek produktów bez ceny, które
  następują po porządku według ceny, to czas utworzenia produktu, od najnowszego. Jest on zapisywany
  z dokładnością do milisekundy: wartość zapisana przez SQL, na przykład `now()` importu lub wstawiania
  hurtowego, jest przy zapisie zaokrąglana do milisekundy. Dzięki temu przejście przez listę kursorem
  pokazuje każdy produkt raz, także produkty utworzone w tej samej milisekundzie.
- **Odczyt wskazanych produktów** — `?ids=<id>,<id>,…` w `GET /api/v1/catalog/products` zawęża
  listę do tych produktów: najwyżej 24 różne identyfikatory, każdy w formacie uuid, w przeciwnym
  razie `400 VALIDATION_FAILED`. Odpowiedź zawiera te z nich, które oglądający może zobaczyć,
  wycenione dokładnie tak jak każda karta na liście dla tego oglądającego, w kolejności samej listy —
  wywołujący, któremu zależy na własnej kolejności, porządkuje je według identyfikatorów. Ten
  parametr łączy się z pozostałymi filtrami, a odpowiedź zawsze pochodzi z PostgreSQL. W ten sposób
  są odczytywane produkty powiązane z wpisem na blogu.
- **Gdy tryb wyświetlania cen oglądającego to *Żaden*** — na przykład dla niezalogowanego
  odwiedzającego w kanale, który ukrywa ceny do czasu zalogowania — lista i szczegóły produktu nie
  zawierają kwoty, a sortowanie i zakres cen są dla tej strony odrzucane z `400 PRICE_ORDERING_UNAVAILABLE`. Kanały sprzedaży nie mają
  już własnej flagi widoczności cen: o tym, co widzi każdy oglądający, decyduje tryb wyświetlania.
- **Ceny brutto liczone są według stawki VAT danego produktu.** Każdy produkt na liście i w
  szczegółach produktu zawiera `vatRate` — stawkę VAT, którą oglądający płaci za ten produkt, jako
  ułamek (`0.08` = 8 %). To ta sama stawka, którą stosują koszyk i zamówienie: klasa podatkowa
  produktu (jego typ) zestawiona z organizacją oglądającego — jej statusem VAT i krajem siedziby.
  Organizacja zwolniona z VAT lub rozliczająca odwrotne obciążenie otrzymuje `0`; niezalogowany
  odwiedzający albo kupujący bez organizacji jest traktowany jak czynny podatnik VAT w Polsce.
  Sklep wylicza z tej stawki każdą cenę brutto produktu — na kartach, w wierszach listy i na stronie
  produktu. Gdy odpowiedź nie zawiera stawki (`null`, gdy nie udało się jej odczytać, albo brak pola
  w starszym backendzie), sklep pokazuje cenę netto z oznaczeniem „netto” i nigdy nie wylicza
  brutto według przyjętej z góry stawki.
- **Własną stawkę `vatRate` ma też każdy produkt powiązany, droższy zamiennik i pozycja zestawu.** W
  sklepie pokazującym tylko ceny brutto ich ceny na stronie produktu są cenami brutto, każda według
  własnej stawki. W sklepie pokazującym obie ceny te małe kafelki mają miejsce na jedną: cenę netto z
  oznaczeniem „netto”. Tak samo jest w blokach produktów na stronach z treścią, w podpowiedziach
  pod polem wyszukiwania, w porównaniu produktów i przy droższych zamiennikach w koszyku.

Dla programistów: ścieżki list wyceniają całą stronę jednym zbiorczym wywołaniem —
`resolveListingPrices` albo `resolveListingPriceDetails` tam, gdzie strona pokazuje podział
(`ProductSummary.resolvedPrice`: `basePrice`, `salePrice`, `listPrice`, `displayMode`) — przez
wycinki portu `pricingService` z `@endora-commerce/contracts`, przekazując organizację i konto
klienta oglądającego, a nie wyliczoną grupę. Porządek według ceny czyta `ListingPriceOrderPort`
(`orderByUnitPrice`, `pricedProductIds`) z wstępnie wyliczonej powierzchni cen modułu `price_lists`,
a końcówkę bez cen składa sam (`catalog-query.service.ts`). Zewnętrzne API katalogu wycenia przez
`resolveLinePrices` i buduje drabinę progów związanej organizacji z `listTierStarts`. Zapisy
produktów, kategorii i atrybutów publikują zdarzenia, które subskrybuje `price_lists`; czyszczą one
pamięć podręczną cen i oznaczają na powierzchni cen produkty, których dotyczy każde zdarzenie, do
odświeżenia przez workera powierzchni.

`vatRate` jest ustalana dla każdej odpowiedzi przez `createBuyerTaxRateReader`
(`@endora-commerce/contracts`), który odczytuje profil podatkowy kupującego raz na żądanie i stosuje tę
samą regułę, której używa koszyk — na podstawie
`organizationTaxProfilePort` modułu `organizations` i `taxService` modułu `taxes`. Zależy wyłącznie
od organizacji oglądającego, więc podlega tej samej regule pamięci podręcznej co cena: odpowiedź dla
oglądającego wskazującego organizację ma `Cache-Control: private, no-store`, a odpowiedzią, którą
można współdzielić, jest odpowiedź anonimowa, zawierająca stawkę gościa. Nieudane ustalenie stawki
daje `vatRate: null` przy każdym produkcie, zamiast odrzucać listę.

### Usunięte pola cen (uwaga migracyjna)

Wydanie, które wprowadziło cenniki w obecnym kształcie, usunęło *Default unit price* produktu
(klucze `defaultPrice` i `price` w `attributeValues` oraz pole edytora) oraz nadpisanie ceny wariantu
(`product_variants.price_override` i pole ceny w edytorze wariantu), bez konwersji żadnego z nich.
Tworzenie i aktualizacja produktu i wariantu oraz import produktów odrzucają te pola z kodem
`400 PRICE_SET_IN_PRICE_BOOKS` (`PRICE_FIELDS_REFUSED_ON_PRODUCTS`, `PRICE_FIELDS_REFUSED_ON_VARIANTS`
w `@endora-commerce/contracts`), informując, że ceny ustawia się w cennikach. Migracja katalogu
`20261022T111811_catalog_price_fields_removed.ts` usunęła kolumnę i klucze.

## Edycja kategorii

*Katalog → Kategorie* pokazuje drzewo kategorii. Każdy wiersz ma trzy elementy: **nazwę** kategorii, która otwiera
jej edytor w panelu obok drzewa; **+**, który otwiera w tym samym panelu formularz nowej podkategorii; oraz **menu
akcji** (⋮) z pozycjami **Edytuj**, **Treść**, **Aktywuj** / **Dezaktywuj** i na końcu **Usuń**, które prosi
o potwierdzenie. Wiersz pokazuje obraz główny kategorii jako małą miniaturę.

Edytor zawiera własne pola kategorii — nazwy, slug, rodzica i pola niestandardowe — a gdy moduł Cenniki jest włączony,
także **tryb prezentacji ceny** kategorii, dostarczany przez ten moduł i pokazywany nad przyciskami Zapisz i Anuluj.
Pod nimi są **obraz główny** i, gdy moduł Kanały sprzedaży jest włączony, sekcja **Kanały sprzedaży**; obie
zmieniają się od razu, poza przyciskiem Zapisz — zobacz [Kategorie w kanale sprzedaży](#category-sales-channels). W formularzu nowej kategorii slug
powstaje z nazwy w trakcie jej wpisywania; wpisanie własnego to wyłącza.

Pole slug nosi nazwę **Klucz URL**: to klucz globalny kategorii, ostatni segment jej adresu w sklepie `/c/<klucz>`,
unikalny wśród wszystkich nieusuniętych kategorii. Pod nim sekcja **Inny adres dla kanału sprzedaży lub języka**
nadaje kategorii własny klucz w kanale sprzedaży albo w jednym języku kanału; wszędzie indziej obowiązuje klucz
powyżej. Te klucze zapisuje ten sam przycisk Zapisz. Jak klucze są rozpoznawane w sklepie, dawne zapisy zachowane
przez aktualizację, kolumny pliku kategorii i port po stronie serwera opisuje strona [Klucze URL i
przekierowania](./catalog/url-keys-and-redirects.md), w części *Kategorie*.

Zmiana klucza URL zapisanej kategorii zmienia jej adres w sklepie (`/c/…`). Stary adres odpowiada
wtedy „nie znaleziono”: nie zostaje z niego żadne przekierowanie. Aby nadal działał, dodaj w
*Przekierowaniach URL* regułę ze starego adresu na kategorię.

Kategoria ma **nazwę w każdym języku, który oferują aktywne kanały sprzedaży** — po jednym polu na język, wszystkie
widoczne naraz. Nazwa zapisana w języku, którego żaden aktywny kanał już nie oferuje, zostaje w edytorze tylko do
odczytu, oznaczona jako **Poza kanałami**; zapisanie zachowuje ją bez zmian. Jeśli nie da się odczytać języków
kanałów, edytor o tym informuje i oferuje języki, które kategoria już ma, oraz język panelu.

Edytor ma **jeden przycisk Zapisz** dla wszystkiego. Zmiana trybu prezentacji ceny tylko czeka na zapis: nie jest
już zapisywana w chwili wyboru. Zapisz pokazuje „Zapisz”, gdy nie ma nic do zapisania, i „Zapisz 2 zmiany”, gdy jest,
licząc razem własne zmiany kategorii i tryb prezentacji.

- Zapisz najpierw wszystko sprawdza; jeśli cokolwiek zostanie odrzucone, nic nie jest zapisywane.
- Najpierw zapisywana jest kategoria, potem tryb prezentacji. Jeśli kategoria zostanie odrzucona — slug jest już
  zajęty, pole niestandardowe jest niepoprawne — tryb prezentacji też nie jest zapisywany.
- Jeśli kategoria zostanie zapisana, a tryb prezentacji nie, edytor zostaje otwarty, a podsumowanie mówi, co
  zapisano, a czego nie. Kolejne Zapisz zapisuje tylko tryb prezentacji.
- **Anuluj** odrzuca wszystkie niezapisane zmiany bez pytania.
- Otwarcie innej kategorii, formularza nowej kategorii albo zamknięcie panelu, gdy są niezapisane zmiany, najpierw
  pyta: **Zapisz i kontynuuj**, **Odrzuć zmiany** albo **Zostań tutaj**. Przejście linkiem w inne miejsce panelu albo zamknięcie lub odświeżenie karty przeglądarki
  też pyta. Otwarta kategoria nie jest częścią adresu strony, więc przycisk „Wstecz” przeglądarki opuszcza stronę bez
  pytania.

### Kategorie w kanale sprzedaży {#category-sales-channels}

Kanał sprzedaży bez żadnej przypisanej kategorii pokazuje wszystkie kategorie. Gdy kanał ma choć jedną, pokazuje
kategorię tylko wtedy, gdy ona **i każda kategoria nadrzędna nad nią** są przypisane do kanału i aktywne.
Przypisania usuniętych kategorii się nie liczą: kanał, którego wszystkie przypisane kategorie usunięto, znowu
pokazuje wszystkie kategorie. Reguła
obowiązuje w każdym odczycie sklepu: w drzewie, na stronie kategorii i pod jej adresem `/c/`, w `filter[category]`
listingu i jego facetach, w kategoriach wymienionych na kartach produktów i na stronie produktu, w megamenu, indeksie
wyszukiwarki, mapach witryny i w `GET /api/v1/external/catalog/categories`. Kategoria, której kanał nie pokazuje,
odpowiada `404 CATEGORY_NOT_FOUND`; jej adres nie dostaje automatycznego przekierowania, a reguła dodana dla
niego w module Przekierowania URL działa.

Sekcja **Kanały sprzedaży** edytora, dostarczana przez moduł Kanały sprzedaży, jest pod przyciskiem Zapisz, razem
z obrazem głównym, i zmienia się od razu. Wymienia kanały kategorii, dodaje je i usuwa oraz wymienia kanały z
przypisanymi kategoriami, do których ta kategoria nie jest przypisana („Nieprzypisana w kanałach: …”). Pod kanałem, do którego kategoria jest przypisana, ale jej kategoria nadrzędna nie, podaje te
kategorie nadrzędne, od głównej, najwyżej trzy, a dalej „i N innych”; każda nazwa otwiera tę kategorię w edytorze,
najpierw pytając o niezapisane zmiany. Dwie zmiany wymagają potwierdzenia, z nazwą kanału:

- dodanie kategorii do kanału, który nie ma jeszcze żadnej przypisanej kategorii, bo od tej chwili kanał pokazuje
  tylko przypisane kategorie;
- usunięcie jedynej kategorii przypisanej do kanału, bo kanał pokazuje wtedy znowu wszystkie kategorie.

Usunięcie kategorii z kanału ukrywa w nim także jej podkategorie, chyba że była jedyną kategorią przypisaną do
tego kanału. Nowa podkategoria, utworzona w edytorze albo
importem zbiorczym, trafia do tych samych kanałów co jej kategoria nadrzędna; nowa kategoria główna trafia do
systemowego kanału domyślnego. Usuniętych kategorii nie da się przywrócić; żeby ukryć kategorię we wszystkich
kanałach, dezaktywuj ją.

`GET /api/v1/admin/catalog/categories/:id/channel-visibility` (`catalog:read`) zwraca to, co pokazuje sekcja: dla
każdego kanału, czy kategoria jest do niego przypisana, czy i ile nieusuniętych kategorii kanał ma przypisanych oraz których
kategorii nadrzędnych w nim brakuje. Jest rejestrowany tylko wtedy, gdy moduł Kanały sprzedaży jest włączony.

## Encje

`Product`, `ProductVariant`, `Category`, `ProductAttribute` (encja `SalesChannel` należy do platformy), tabele łączące
`product_categories`, `sales_channel_products`, `product_assets` oraz `ProductListSavedView`
(`product_list_saved_views`, zapisane widoki listy produktów).

## Filtrowanie listy produktów

Obok pola wyszukiwania pasek narzędzi listy produktów ma do czterech filtrów:

- **Rodzaj** — prosty, konfigurowalny, grupowy, zestaw albo wirtualny.
- **Kategoria** — wybrana kategoria i wszystkie kategorie pod nią.
- **Kanał sprzedaży** — produkty przypisane do tego kanału. Widoczny tylko wtedy, gdy jest
  więcej niż jeden kanał.
- **Stan magazynowy** — **Niski stan** albo **Brak w magazynie**, w tym samym znaczeniu co na
  liście Magazyn. *Brak w magazynie* to produkt, którego stan jest śledzony, a łączna ilość na
  stanie we wszystkich magazynach wynosi 0. *Niski stan* to produkt, którego stan jest śledzony,
  a łączna ilość na stanie jest większa od 0 i nie większa niż jego próg niskiego stanu albo, gdy go
  nie ma, domyślny próg jego magazynów. Przy progach dla magazynów wystarczy jeden magazyn, którego stan
  nie przekracza jego progu. Produkt bez żadnego zapisu stanu nie należy do żadnej z tych grup. Widoczny tylko
  wtedy, gdy moduł Magazyn jest włączony.

Filtry łączą się ze sobą, z zakładkami statusu i z wyszukiwaniem. **Wyczyść filtry** przy pustym
wyniku zeruje je wszystkie poza zakładką.

**Zaznaczenie wszystkich pasujących korzysta z tych samych filtrów.** Gdy zaznaczysz wszystkie
pasujące produkty (pasek nad tabelą), edycja zbiorcza i usuwanie działają dokładnie na produktach,
które pokazuje przefiltrowana lista, nigdy na produktach spoza filtra.

Dla integracji `GET /api/v1/admin/catalog/products` i
`POST /api/v1/admin/catalog/products/resolve-ids` przyjmują te same trzy filtry: `categoryId`
(identyfikator kategorii), `salesChannelId` (identyfikator kanału sprzedaży) i `stock` (`low` albo
`out`) — na liście jako parametry zapytania, a w `resolve-ids` jako pola treści żądania. Błędna
wartość daje `400 VALIDATION_FAILED` ze wskazaniem pola. Lista zwraca obok strony pole
`stockFilterAvailable`: `false`, gdy moduł Magazyn jest wyłączony, a wtedy żądanie z `stock` daje
`503 MODULE_DISABLED` zamiast pominąć filtr. Sama lista przyjmuje też `slugs`: najwyżej 50 kluczy globalnych
oddzielonych przecinkami; zob. [Bloki zachowują produkt](./catalog/url-keys-and-redirects.md#blocks-keep-the-product).
Kształty to `adminProductListFiltersSchema`
i `resolveProductIdsRequestSchema` w `@endora-commerce/contracts`.

### Według wartości atrybutu {#by-attribute-value}

Lista filtruje też według wartości atrybutów, na potrzeby integracji przez API panelu; żaden
ekran panelu nie oferuje jeszcze tego filtra. W `GET /api/v1/admin/catalog/products` powtórz
`filter[attr.<key>]=<value>`, a do `resolve-ids` wyślij `attributeFilters: [{ key, values }]`,
aby zaznaczyć to samo.

- Kilka wartości jednego klucza pasuje, gdy pasuje **którakolwiek**; kilka kluczy musi pasować
  **wszystkie**, razem z każdym innym filtrem, zakładką statusu i wyszukiwaniem.
- Klucz musi być atrybutem filtrowalnym (*Filtrowalny* w atrybucie); każdy inny klucz, także
  nieznany, daje `400 FILTER_NOT_ALLOWED` ze wskazaniem `filter[attr.<key>]`. Wartość musi
  pasować do typu atrybutu: liczba musi być zwykłym zapisem dziesiętnym — opcjonalny znak, cyfry z
  opcjonalną częścią ułamkową po kropce, opcjonalny wykładnik, np. `12`, `-1.5` albo `2e3`; nie
  `0x10` ani `Infinity` — atrybut tak/nie przyjmuje `true` albo `false`, a wartość atrybutu wyboru
  jednokrotnego lub wielokrotnego musi być jedną z jego opcji; w przeciwnym razie
  `400 VALIDATION_FAILED` ze wskazaniem `filter[attr.<key>]`. Najwyżej 10 kluczy, 20 wartości na
  klucz i 50 wartości łącznie.
- Atrybut będący **osią wariantów** (rozmiar, kolor…) jest dopasowywany do aktywnych wariantów
  produktu, a wszystkie klucze osi wariantów z żądania muszą być spełnione przez **jeden i ten
  sam** wariant: *rozmiar L i kolor czerwony* pokaże produkt z wariantem L-czerwony, ale nie
  produkt z wariantami L-niebieski i M-czerwony. Produkt bez wariantów nigdy nie pasuje do filtra
  osi wariantów. Każdy inny atrybut jest dopasowywany do wartości samego produktu. Produkt pojawia
  się na liście raz.
- Filtr, który działa dłużej niż 5 sekund, jest przerywany i daje `400 VALIDATION_FAILED` ze
  szczegółem `{ path: 'filter', issue: 'attribute_filter_too_broad' }`. Zawęź go — dodaj frazę
  wyszukiwania, kategorię albo mniej wartości — zamiast wysyłać to samo żądanie ponownie.
- Filtr zawęża stronę i `pagination.total`. Liczniki zakładek go nie uwzględniają, tak jak nie
  uwzględniają żadnego innego filtra.
- Przy włączonym module *Reguły widoczności produktów* administrator widzi tylko widoczne dla
  siebie produkty, a ukryty przed nim wariant nigdy nie sprawia, że jego produkt pasuje.
- Filtr obsługują dwa indeksy (`products_attribute_values_gin`,
  `product_variants_variant_attribute_values_gin`). Ich utworzenie blokuje zapisy w `products` i
  `product_variants` na czas migracji; informacja o wydaniu podaje polecenia, które tworzą je
  wcześniej bez blokady.

## Zapisane widoki

Zapisany widok to nazwany zestaw filtrów listy produktów, który administrator może ponownie
zastosować jednym wyborem.

### Korzystanie z zapisanych widoków

Na pasku narzędzi listy produktów jest lista wyboru **Zapisane widoki**, której pierwsza pozycja to
**— Wybierz widok —**, a obok niej dwa przyciski: **Zapisz widok** i **Usuń widok**.

- **Co zapamiętuje widok.** Status, wyszukiwany tekst i wszystkie filtry: rodzaj, kategorię,
  kanał sprzedaży i stan magazynowy. Wybranie widoku ustawia je wszystkie na wartości z widoku
  (wartość, której lista już nie oferuje, wczytuje się jako *Wszystkie*), odrzuca to, co zmieniono
  i nie zapisano, czyści zaznaczenie wierszy i wraca na pierwszą stronę.
- **Zapisywanie.** **Zapisz widok** otwiera jedno okno z polem **Nazwa** i polem wyboru
  **Udostępnij wszystkim administratorom, którzy mają dostęp do tej listy**. Pole wyboru jest na
  początku odznaczone, więc nowy widok jest prywatny, dopóki go nie zaznaczysz. Nazwa jest
  wymagana, spacje na początku i na końcu są usuwane, a jej długość to najwyżej 160 znaków.
  Problemy są pokazywane przy polu i nic nie zostaje wysłane, dopóki ich nie poprawisz; odmowa
  serwera jest pokazywana w oknie, które pozostaje otwarte z wpisanymi danymi.
- **Prywatny czy udostępniony.** Widok prywatny widzisz tylko ty. Widok udostępniony widzi każdy
  administrator, który ma dostęp do listy produktów, z dopiskiem **(udostępniony)** po nazwie. Lista
  wyboru nie pokazuje, kto zapisał udostępniony widok.
- **Jedna nazwa na administratora.** Nie możesz mieć na tej liście dwóch widoków, których nazwy
  różnią się tylko wielkością liter albo spacjami na początku lub końcu. Okno odpowiada
  **Masz już widok o tej nazwie.**, zanim cokolwiek wyśle, a serwer także odrzuca taką nazwę.
  Litery ze znakami diakrytycznymi są innymi literami: *Wózki* i *Wozki* to dwie różne nazwy. Nazwy
  używane przez innych administratorów i nazwy z innych list się nie liczą.
- **Usuwanie.** **Usuń widok** jest aktywny tylko wtedy, gdy wybrany widok jest jednym z tych,
  które możesz usunąć. Prosi o potwierdzenie i podaje nazwę widoku — **Usunąć widok „…”?** — a dla
  widoku udostępnionego dodaje, że zniknie on dla wszystkich administratorów, którzy mają dostęp do
  tej listy. Nic nie zostaje usunięte, dopóki nie naciśniesz **Usuń**.
- **Kto może usunąć lub zmienić udostępniony widok.** Jego właściciel albo **każdy administrator,
  którego rola nie jest `sales_representative`** — nie tylko rola `platform_admin`: liczy się
  także rola niestandardowa, na przykład menedżer katalogu. **Takie usunięcie lub zmiana nie zostawia śladu audytu**: zapisane
  widoki nie trafiają do dziennika audytu. Weź to pod uwagę, przydzielając role, zanim zespół
  zacznie polegać na udostępnionych widokach. Opiekun handlowy może usuwać tylko własne widoki, a
  prywatnego widoku innego administratora nikt nie widzi i nikt nie może go usunąć.
- **Tylko zapis, wczytanie i usunięcie.** Panel administracyjny nie zmienia nazwy widoku, nie
  zmienia tego, czy jest udostępniony, i nie nadpisuje go bieżącymi filtrami; zamiast tego zapisz
  nowy widok i usuń stary. Liczba widoków nie jest ograniczona.

### API zapisanych widoków

| Metoda i ścieżka | Odpowiedź |
| --- | --- |
| `GET /api/v1/admin/catalog/products/list-views` | `200` — własne widoki wywołującego oraz wszystkie widoki udostępnione, posortowane po nazwie |
| `POST /api/v1/admin/catalog/products/list-views` | `201` — utworzony widok |
| `PATCH /api/v1/admin/catalog/products/list-views/:id` | `200` — zmieniony widok; dowolne z `name`, `shared`, `filters`. Panel administracyjny go nie wywołuje. Treść, która niczego nie zmienia — pusta albo z wartościami takimi jak zapisane — niczego nie zapisuje ani nie loguje i zwraca bieżący widok |
| `DELETE /api/v1/admin/catalog/products/list-views/:id` | `200` — `{ data: { deleted: <id> } }` |

- **Uprawnienie.** Wszystkie cztery trasy wymagają `catalog:read` — kodu, który chroni odczyt
  listy produktów; nie ma osobnego kodu uprawnienia. Żądanie bez aktora-administratora jest
  odrzucane z `401 UNAUTHORIZED`. Statyczny segment `list-views` ma pierwszeństwo przed
  `products/:id`.
- **Treść żądania.** `name` (po przycięciu 1–160 znaków, bez znaków sterujących ani formatujących
  Unicode), `shared` (wartość logiczna) i `filters` (obiekt, najwyżej 8192 bajty jako JSON
  w UTF-8). Lista produktów nie ma sortowania ani wyboru kolumn, więc widok nie przechowuje `sort`
  ani `visibleColumns`; te klucze są pomijane. Panel administracyjny zapisuje `filters` jako
  `{ status?, archived?, type?, q?, categoryId?, salesChannelId?, stock? }`, tylko te różne od
  domyślnych. Wszystko poza tymi granicami to
  `400 VALIDATION_FAILED`. Kształty to `createProductSavedViewRequestSchema` i
  `updateProductSavedViewRequestSchema` w `@endora-commerce/contracts`.
- **Dwie flagi zależne od wywołującego.** Każdy widok w odpowiedzi ma `ownedByCaller` i
  `canModify` — `true`, gdy wywołujący jest właścicielem widoku albo widok jest udostępniony, a
  wywołujący jest administratorem platformy w rozumieniu poniżej. Panel administracyjny włącza
  **Usuń widok** na podstawie `canModify`, a przed zapisem wstępnie, w miarę możliwości, sprawdza
  powtórzenie nazwy wśród wyświetlonych widoków z `ownedByCaller`. Rozstrzyga porównanie
  `lower(btrim(name))` po stronie serwera: nazwa przepuszczona przez to wstępne sprawdzenie nadal
  może zostać odrzucona z `409`.
- **Administrator platformy, na potrzeby zapisanych widoków,** to administrator, którego kontekst
  dzierżawy (tenant context) żądania ma `mode === 'all'` — każda rola poza `sales_representative`.
  Listy zamówień, produktów i zapytań ofertowych wyznaczają go tak samo, a w razie wątpliwości
  odmawiają: administrator, którego zasięgu nie da się ustalić, nie jest administratorem platformy.
- **Odmowy.** Nieistniejący widok i prywatny widok innego administratora to `404 NOT_FOUND` —
  nie da się ich odróżnić. Udostępniony widok, którego wywołujący nie jest właścicielem i którego
  nie może zmienić jako administrator platformy, to `403 FORBIDDEN`. Nazwa, której klucza
  właściciel widoku już używa na tej liście, to `409 PRODUCT_SAVED_VIEW_NAME_TAKEN`, *„Masz już zapisany widok o tej nazwie na liście produktów. Wybierz inną nazwę.”*, w języku żądania.
- **Klucz nazwy** to nazwa przycięta i zapisana małymi literami — bez usuwania znaków
  diakrytycznych. Zasada wiąże **właściciela** widoku: administrator platformy zmieniający nazwę
  udostępnionego widoku kolegi dostaje odmowę, gdy kolega już używa tego klucza. Utworzenie widoku
  i zmiana klucza nazwy biorą blokadę doradczą (advisory lock) w zakresie transakcji, kluczowaną
  właścicielem, a wspiera ją unikalny indeks na `(owner_admin_user_id, lower(name))`, więc dwa
  równoczesne zapisy pod jedną nazwą zostawiają dokładnie jeden widok.
- **Brak audytu.** Zapisane widoki to osobista konfiguracja interfejsu i nie przechodzą przez
  Command Bus. Gdy administrator zmienia lub usuwa widok, którego nie jest właścicielem, usługa
  zapisuje jeden wpis dziennika na poziomie `info`:
  `{ event: 'saved_view.updated' | 'saved_view.deleted', list: 'product_list_saved_views', viewId, ownerAdminUserId, actorAdminUserId }`.
  Ten wpis jest jedynym śladem.
- **Przechowywanie.** `product_list_saved_views` (`ProductListSavedView`) jest globalna dla
  platformy, a nie przypisana do organizacji: przechowuje wartości filtrów, nigdy wyniki listy, a
  każdy odczyt listy po zastosowaniu widoku odbywa się w zakresie osoby, która go wczytała.

## Emitowane zdarzenia

`product.created.v1`, `product.updated.v1`, `product.archived.v1`, `attribute.updated.v1`.
Odbiera je indeksowanie wyszukiwarki. Trzy zdarzenia produktów są też oferowane webhookom
wychodzącym (następna sekcja); `attribute.updated.v1` nie jest.

`category.created.v1`, `category.updated.v1`, `category.deleted.v1` i
`category.content.updated.v1` czyszczą pamięć podręczną kategorii w storefroncie.
`category.updated.v1` dodatkowo ponownie indeksuje produkty z poddrzewa zmienionej kategorii, a
`category.deleted.v1` produkty usuniętej kategorii, których dokumenty wyszukiwarki przestają
wtedy zawierać jej slug. Treścią każdego z nich jest identyfikator kategorii (`categoryId`);
schematy zdarzeń utworzenia i usunięcia to `categoryCreatedEventSchema` i
`categoryDeletedEventSchema` w `@endora-commerce/contracts`.

Nowa kategoria jest przypisywana do domyślnego kanału sprzedaży w tej samej transakcji, która ją
tworzy: nieudane utworzenie nie zostawia ani kategorii, ani przypisania, a ponowienie z tym samym
slugiem się udaje.

## Zdarzenia oferowane webhookom wychodzącym

Moduł wnosi trzy typy zdarzeń do rejestru `webhookEventRegistry` modułu `webhooks`, więc
subskrypcja webhooka może je wskazać, dopóki oba moduły są obecne. Treść zdarzenia jest wysyłana
w całości; ścisłe schematy to `CATALOG_WEBHOOK_EVENT_SCHEMAS` w `@endora-commerce/contracts`.

| Zdarzenie | Kiedy jest wysyłane | Treść, poza `eventId` i `occurredAt` |
| --- | --- | --- |
| `product.created.v1` | Utworzono produkt — w panelu administracyjnym, przez zapis kluczem API, przez import albo synchronizację z PIM, albo przez powielenie innego produktu. | `productId` (UUID), `sku` — SKU, z którym produkt utworzono; może się później zmienić, `productId` nie. |
| `product.updated.v1` | Zapisano produkt albo utworzono, zmieniono lub usunięto jeden z jego wariantów. | `productId`, `changedFields` — nazwy pól produktu, których zapisaną wartość zmienił zapis (`name`, `status`, `categoryIds`, …; `variants` przy zapisie wariantu). Same nazwy, lista otwarta, może być pusta. Aktualizacja produktu, która niczego nie zmienia, nie jest ogłaszana. |
| `product.archived.v1` | Produkt zarchiwizowano akcją Archiwizuj — pojedynczo albo zbiorczo. Raz na każdą taką zmianę: archiwizacja produktu już zarchiwizowanego niczego nie wysyła. Zmiana statusu nigdy go nie wysyła: `inactive` to zwykłe wyłączenie. | `productId` |

- **Kolejność.** Archiwizuj wysyła `product.updated.v1` (z `archivedAt` w `changedFields`), a
  potem `product.archived.v1` — dla pojedynczego produktu i dla każdego produktu archiwizacji
  zbiorczej.
- **Przywrócenie nie ma własnego zdarzenia.** Przywróć wysyła `product.updated.v1` z `archivedAt`
  w `changedFields` i nic więcej. Włączenie albo wyłączenie produktu wysyła `product.updated.v1`
  ze `status`. Aby je rozróżnić, odczytaj produkt: odpowiedzią są jego `status` i `archivedAt`.
- **Cofnięcie.** Cofnięcie edycji zbiorczej wysyła `product.updated.v1` dla każdego produktu,
  który przywróciło, z nazwami przywróconych pól, oraz `product.archived.v1` tam, gdzie ponownie
  archiwizuje produkt.
- **Usunięcie nie jest dostarczane.** Usunięcie produktu emituje `product.deleted.v1` wyłącznie na
  działającej w procesie szynie zdarzeń; webhookom się go nie oferuje i nie jest przy tym wysyłane
  `product.archived.v1`. Odbiorca odwzorowujący katalog dowiaduje się o usunięciu z odczytu: API
  przestaje zwracać produkt. Jeśli usunięcia są dla ciebie istotne, uzgadniaj stan z pełną listą.
- **Po zatwierdzeniu zapisu.** Każde zdarzenie jest wysyłane dla zapisu, który został
  zatwierdzony. Zapis odrzucony albo wycofany nie wysyła niczego.
- **Treść nie opuszcza instancji.** W żadnym zdarzeniu nie ma nazwy, opisu, ceny, wartości atrybutu
  ani listy dozwolonych organizacji. Odbiorca odczytuje produkt przez API własnym kluczem.
- **Tylko subskrypcje obejmujące całą platformę.** Produkt nie jest danymi jednej organizacji, więc
  zdarzenia nie niosą `organizationId`, a subskrypcja powiązana z organizacją nigdy nie dostaje
  zdarzenia produktu.
- **Liczba zdarzeń.** Jedno zdarzenie na zapisany produkt. Edycja zbiorcza, import albo
  synchronizacja z PIM zapisują produkty pojedynczo, więc wysyłają jedno `product.updated.v1` na
  produkt; nic nie jest łączone w paczki. Gdy żadna subskrypcja nie wskazuje danego typu, nic nie
  trafia do kolejki.

## Punkty rozszerzenia

- **Listy w poszczególnych kanałach sprzedaży** — usługa zapytań dostaje kontekst kanału sprzedaży,
  a każda pokazywana cena jest wyceniana dla tego kanału; nowe ograniczenia (np. katalogi dla
  segmentów klientów) dodaje się przez kompozycję w `catalog-query.service.ts`.
- **Strefy edytora produktu** — edytor montuje strefy panelu, do których dokładają się inne
  moduły; `product.editor.seo.after`, na końcu karty SEO (właściwości: `productId`), to miejsce,
  w którym moduł SEO umieszcza link do edytora metatagów, dzięki czemu katalog go nie wymienia.
- **Karty edytora produktu** — inne moduły mogą dodawać karty do edytora produktu przez
  strefę zakładek rekordu `product.editor.tabs` (właściwości: `productId`, `productType`, `scope`,
  `saveSession`). Dodane karty pojawiają się po **SEO**; karta może dołączyć do jednego
  przycisku Zapisz edytora i zadeklarować obsługiwane zakresy, a katalog nie wymienia żadnego
  modułu, który je dodaje. Jak to zrobić, wyjaśnia przewodnik *Zakładki rekordów w panelu* w części Architektura tej dokumentacji.
- **Selektor atrybutów w ustawieniach** — `catalog` dostarcza edytor każdego ustawienia
  zadeklarowanego z `referenceSource: 'catalog.attribute'` do strefy `settings.setting.input`,
  dla administratorów z uprawnieniem `catalog:read`. Atrybuty wybiera się po nazwie w języku
  panelu (wyszukiwanie dopasowuje też klucz). Ustawienie `string_list` jest listą uporządkowaną,
  którą zmienia się przeciąganiem lub przyciskami *Przesuń w górę* / *Przesuń w dół*, podającymi
  pozycję; ustawienie `string` z `referenceFilter: 'single_select'` oferuje tylko atrybuty
  jednokrotnego wyboru i ma akcję *Wyczyść*. Zapisany klucz, który nie wskazuje już atrybutu,
  zostaje na swoim miejscu jako *Niedostępny atrybut*, dopóki się go nie usunie. Selektor tylko
  zgłasza wybór; zapisuje go ekran ustawień.
- **Unikalność sluga** — slug jest domyślnie unikalny we wszystkich kanałach sprzedaży; jeśli kolizje
  między językami staną się problemem, nadpisz mechanizm tworzenia slugów w
  `catalog-admin.service.ts`.
- **Dostępność dla ścieżek zakupu zespołu sprzedaży** — `catalogProductAvailabilityPort.filterAvailable`
  podaje, które produkty są teraz dostępne w kanale sprzedaży i języku dla danych odbiorców. Z
  `admitRuleExcluded: true` w zakresie podaje także produkt, który jest poza kanałem tylko dlatego,
  że pomija go reguła witryny (`productRuleGovernancePort.excludedOnlyByRule` modułu reguł
  widoczności produktów). Taki produkt jest oceniany tak, jakby był w kanale: niezarchiwizowany i
  nieusunięty, z aktywnym statusem w kanale (wartość kanału, w przeciwnym razie własny status
  produktu; status ustawiony dla jednego z języków kanału nie jest odczytywany), w oknie publikacji
  i dopuszczony przez swoich odbiorców. Ustawiają go tylko ścieżki, które zachowują pozycje
  zaakceptowanej oferty, oraz ścieżki zamówień administratora. Bez tej flagi, z wyłączonym modułem
  albo w kanale, którym nie rządzi żadna reguła, odpowiedź się nie zmienia.
- **Zapisy statusu z hakami** — inny moduł może brać udział, w tej samej transakcji, w każdym zapisie
  katalogu, który może ponownie aktywować produkt, przez hak polecenia `beforeCommit` na referencjach
  z `CATALOG_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`), wymieniając `catalog` w
  `dependencies` swojego manifestu: `product.update`, `product.restore`, `product.bulk_update.undo`,
  `product.scopes.update`, `product.scoped_values.save` i `product.scoped_values.import` (ścieżka
  konektora i importu CSV). Edycja zbiorcza nie ma haków: zapis pól każdego produktu działa jako
  `product.bulk_update.item`, przywrócenie z archiwum jako `product.bulk_update.restore`, a status
  kanału jako `product.bulk_update.scoped_status` — żadnego z nich nie widzi hak modułu (jej
  cofnięcie, `product.bulk_update.undo`, ma haki); zbiorcza archiwizacja uruchamia
  `product.archive`. Pojedyncze przywrócenie i zapis zakresów z edytora produktu i z API pozostają
  zapisami z hakami `product.restore` i `product.scopes.update`. Aby żaden produkt nie został
  włączony tam, gdzie hak nie mógłby zadziałać, edycja zbiorcza, która włączyłaby produkt należący do
  kanału sprzedaży z regułą — status globalny z nieaktywnego na aktywny, przywrócenie produktu o
  statusie aktywnym albo status kanału na aktywny w tym kanale — kończy się dla tego produktu
  niepowodzeniem (`governed_reactivation`, `PRODUCT_REACTIVATION_GOVERNED`), a pozostałe zmienia;
  operator zmienia go w edytorze produktu. Gdy żaden moduł sterujący nie jest włączony, nic nie jest
  odrzucane. Dane haka
  (`ProductStatusHookData`) zawierają dla każdego wskazanego produktu jego status globalny oraz flagi
  archiwizacji i usunięcia przed zapisem i po nim, a także każdą komórkę statusu w zakresie kanału,
  którą zapis zmienił — wiersz kanału (`languageCode: null`) albo jeden język — z `null` dla komórki,
  która dziedziczy. Niosą wyłącznie identyfikatory, kody statusów i wartości logiczne.

## Zapisy po stronie serwera

Inny moduł, moduł nakładki albo proces integracyjny (konektor PIM lub ERP) zapisuje produkt przez
**`catalogProductCommandPort`**, port zapisu agregatu produktu, a definicje atrybutów przez
**`catalogAttributeCommandPort`** — zadeklarowane jako `CatalogProductCommandPort` i
`CatalogAttributeCommandPort` w `@endora-commerce/contracts`. Nigdy nie zapisuje sam tabel tego
modułu. Pobieraj każdy z nich przy każdym użyciu przez
`lazyPort<CatalogProductCommandPort>(ctx, 'catalogProductCommandPort')`, z `catalog` w
`dependencies` manifestu modułu wywołującego. Odczyty pozostają w `catalogProductReadPort` i
`catalogAttributeReadPort`.

| Metoda | Akcja audytu | Co w panelu robi to samo |
| --- | --- | --- |
| `create(req, options?)` | `product.create` | `POST /api/v1/admin/catalog/products` |
| `update(id, req, options?)` | `product.update` | `PATCH /api/v1/admin/catalog/products/:id` |
| `archive(id, options?)` / `restore(id, options?)` | `product.archive` / `product.restore` | `POST …/products/:id/archive`, `…/restore` |
| `delete(id, options?)` | `product.delete` | `DELETE …/products/:id` |
| `createVariant(productId, req, options?)` | `product_variant.create` | `POST …/products/:productId/variants` |
| `updateVariant(productId, variantId, req, options?)` | `product_variant.update` | `PATCH …/variants/:variantId` |
| `deleteVariant(productId, variantId, options?)` | `product_variant.delete` | `DELETE …/variants/:variantId` |
| `setCustomFieldValues(id, merge, options?)` | `product.update` | `PATCH …/products/:id` z `attributeValues` |
| `applyScopedValues(id, { cells }, options?)` | `product.scoped_values.import` | — (import produktów zapisuje tak samo) |

| Metoda `catalogAttributeCommandPort` | Akcja audytu | Endpoint panelu |
| --- | --- | --- |
| `create(req, options?)` | `catalog.attribute.create` | `POST /api/v1/admin/catalog/attributes` |
| `update(idOrKey, req, options?)` | `catalog.attribute.update` | `PATCH …/attributes/:idOrKey` |
| `delete(idOrKey, options?)` | `catalog.attribute.delete` | `DELETE …/attributes/:idOrKey` |
| `addOption(idOrKey, input, options?)` | `catalog.attribute_option.create` | `POST …/attributes/:idOrKey/options` |
| `updateOption(optionId, input, options?)` | `catalog.attribute_option.update` | `PATCH …/options/:optionId` |
| `deleteOption(optionId, options?)` | `catalog.attribute_option.delete` | `DELETE …/options/:optionId` |

### Co może zawierać żądanie produktu {#product-request-fields}

`POST` i `PATCH /api/v1/admin/catalog/products`, `PUT /api/v1/catalog/products/by-sku/:sku` oraz
metody `create` i `update` powyżej zapisują każde pole, które przyjmują, albo odrzucają je z nazwy:

| Pole | Co się dzieje |
| --- | --- |
| `downloadAssetId`, `downloadUrl` | Zapisywane. Sprawdzany jest produkt w stanie po zapisie: produkt `virtual` ma dokładnie jedno z tych dwóch pól, każdy inny typ żadnego. W przeciwnym razie `422 VALIDATION_FAILED` z `details.field` (przy tworzeniu `400`). Plik, który nie istnieje albo którego wywołujący nie może zobaczyć, daje `404 ASSET_NOT_FOUND`. W `PATCH` wyślij `null` dla pola, które zastępujesz; w `PUT` podanie jednego czyści drugie, a `PUT` dla istniejącego SKU może pominąć oba i wtedy zostaje to, co jest zapisane. Aktualizacja, która nie wysyła żadnego z nich, niczego tu nie sprawdza. |
| `assetIds` | `422 VALIDATION_FAILED`: użyj `POST /api/v1/admin/catalog/products/:productId/gallery`. Pusta lista albo `null` są przyjmowane i nic nie robią. |
| `initialStock` | `422 VALIDATION_FAILED`: użyj `PUT /api/v1/admin/inventory/levels`, dla wariantu z `variantId`. `null` jest przyjmowane i nic nie robi; `0` jest odrzucane, bo prosi o konkretną ilość. |
| `description` | `null` albo pusty tekst w aktualizacji usuwa opis. W `PATCH`, w porcie oraz w `PUT` dla istniejącego SKU żądanie bez tego pola zostawia opis. `PUT`, które tworzy produkt, też może je pominąć; produkt nie ma wtedy opisu. |
| `type` | Ustawiany przy tworzeniu. Aktualizacja może ponownie wysłać zapisany typ; inny daje `409 FIELD_IMMUTABLE`. |

Dwie odmowy, które wskazują inny endpoint, podają go w `details.endpoint`.

**Ograniczenie:** nazwa, której żądanie w ogóle nie zna, na przykład z literówką, jest pomijana bez
błędu, żeby klient mógł odesłać to, co odczytał. Budując integrację, porównaj odpowiedź z tym, co
zostało wysłane.

**Jedna ścieżka zapisu.** Każda metoda wywołuje tę samą metodę usługi, którą wywołuje endpoint
panelu, więc oba zapisy nie mogą się różnić: ten sam wpis audytu, te same zdarzenia `product.*` po
zatwierdzeniu — dzięki nim aktualne pozostają indeks wyszukiwania, strony sklepu i wychodzące
webhooki — nowy produkt przypisany do domyślnego kanału sprzedaży, odświeżone definicje atrybutów
i pełne przeindeksowanie wyszukiwania w kolejce, gdy zmienia się `isSearchable`. Dane wejściowe to
ciała żądań endpointów (`update` bez `version`), a odmowy to błędy endpointów z ich kodami. Jedyna
różnica: **sprawdzenie kompletności** nie działa — zmiana statusu przez `update` nigdy nie jest
odrzucana z powodu brakującej treści i nie zwraca ostrzeżeń, tak jak przy importach i konektorach.

**Wartości wariantu** są sprawdzane przy zapisie, zarówno przez te metody, jak i przez endpointy panelu:

- Każdy klucz to **oś wariantu** produktu: atrybut z jego zestawu atrybutów oznaczony jako oś. Inny klucz jest odrzucany z `400 ATTRIBUTE_VALUE_REJECTED`; `details.code` ma wartość `not_variant_axis`, a `details.attributeKeys` wymienia klucze. Produkt, którego zestaw atrybutów **nie ma żadnej osi wariantu**, odrzuca każdą wartość: najpierw nadaj mu zestaw, który ją ma.
- Każda wartość istnieje na swojej osi: to opcja atrybutu, wartość logiczna, liczba albo tekst, zależnie od typu atrybutu. Tekst, który jest dokładnie jedną liczbą (`"42"`, `"1.5"`), zapisuje się w atrybucie liczbowym jako liczba, a liczba w atrybucie tekstowym jako jej tekst. W przeciwnym razie `details.code` ma wartość `variant_value_not_allowed`, a `details.attributeKey` i `details.value` mówią, o co chodzi. Brakującą opcję najpierw utwórz (`addOption`) i wysyłaj jej `value`, nie etykietę.
- Osi może **brakować**. Można najpierw zapisać wariant, a jego wartości później.
- Dwa kompletne warianty o **tych samych wartościach**: endpointy odrzucają drugi z `409 VARIANT_COMBINATION_EXISTS`. Te metody go zapisują, bo dwa warianty, które w źródle zamieniają się wartościami, są w takim stanie między dwoma zapisami.
- Wartość już zapisaną można wysłać ponownie bez zmian, nawet jeśli teraz łamie regułę.

Zgłoś odmowę dla wariantu, którego dotyczy, i kontynuuj z pozostałymi. Zakładka *Warianty* oznacza warianty niekompletne, z wartością, której już nie ma, z kluczem, który nie jest osią wariantu (np. pozostałym po usuniętej osi), oraz o tych samych wartościach co inny; `GET …/products/:productId/variants` zwraca to samo w polu `problems`. Oznaczenia są wyliczane przy każdym odczycie i znikają razem z przyczyną.

Sklep nie proponuje wariantu niekompletnego ani takiego, który ma te same wartości co inny: kupujący nie wiedziałby, co wybiera. Gdyby produkt miał przez to zostać bez wyboru, sklep proponuje wszystkie warianty. Taki wariant nadal można zamówić po jego SKU, w szybkim zamówieniu albo przez API, i nadal można zmienić jego cenę. W odpowiedzi sklepu o produkcie mówi o tym pole `offered` każdego wariantu.

**Pola niestandardowe produktu to wartości jego atrybutów.** `setCustomFieldValues` przekazuje
Twojej funkcji `merge` bieżące `attributeValues` produktu i zapisuje to, co ona zwróci, w jednym
wpisie `product.update`; klucz, którego w wyniku nie ma, zostaje usunięty. W odróżnieniu od innych
encji katalog sam sprawdza wynik, regułami edycji w panelu: każdy zmieniony klucz, którego produkt
jeszcze nie ma, należy do jego zestawu atrybutów (`400 ATTRIBUTE_VALUE_REJECTED`), wymagane
atrybuty zestawu zachowują wartość (`400 ATTRIBUTE_VALUES_REQUIRED`), a ani cena
(`400 PRICE_SET_IN_PRICE_BOOKS`), ani atrybut treści Page Buildera (`400 ATTRIBUTE_VALUE_REJECTED`)
nie są przyjmowane. Klucz spoza zestawu, który produkt już ma zapisany — np. pozostały po zmianie
zestawu atrybutów — nadal można zmieniać.

**Wartości w zakresach.** `applyScopedValues` zapisuje komórki — pole w zakresie globalnym, kanału
albo kanału i języka — dokładnie tak, jak zawsze robił to port konektorów: zmieniają się tylko
wskazane komórki, każda odrzucona komórka jest zgłaszana, a pozostałe są stosowane, klucze URL
nigdy nie są przejmowane (zob. [Klucze URL i przekierowania](./catalog/url-keys-and-redirects.md)).
Jeden wpis audytu na wywołanie, wersja edytora produktu się zmienia, jedno `product.updated.v1`.

**Kto zapisał.** Aktor jest aktorem z bieżącego kontekstu, nigdy parametrem: administrator w
żądaniu panelu albo w `withSystemScopeActingFor`; aktor **system** w `withSystemScope` w procesie w
tle. Porty nie sprawdzają uprawnień — o dostępie decyduje wywołujący — więc nigdy nie pobieraj ich
dla trasy dostępnej dla klienta.

**Opcje** (ostatni parametr każdej metody):

- `source` — kod z małych liter nazywający integrację (`pim_akeneo`, `erp.sync`, co najwyżej
  64 znaki), zapisywany w polu `callerSource` wpisu audytu obok aktora. Każda inna wartość jest
  odrzucana z `422 VALIDATION_FAILED`, zanim cokolwiek zostanie odczytane lub zapisane.
- `expectedVersion` — odczytana wersja edytora produktu (`version` z
  `GET …/products/:id/scoped-values`); `update` i `setCustomFieldValues` odrzucają produkt, który
  zmienił się w międzyczasie, z `409 VERSION_CONFLICT`. Pozostałe metody ją pomijają.
- `extensions` — dane wejściowe dla hooków poleceń zapisu, z kluczami będącymi identyfikatorami
  modułów hooków (zob. *Akcje dostępne dla hooków* poniżej). `create`, `update`,
  `setCustomFieldValues` i `applyScopedValues` przekazują je dalej, a klucz, którego nie
  przejmuje żaden obecny moduł hooka, jest odrzucany z `422 COMMAND_EXTENSION_UNCLAIMED`, zanim
  cokolwiek zostanie zapisane. Pozostałe metody wykonują zapisy niedostępne dla hooków, więc
  odrzucają każdy klucz, zanim cokolwiek zostanie zapisane.

**Czego nie ma**: slotów zestawów, elementów produktów grupowanych, powiązań, galerii,
załączników, jednostek opakowania, kluczy URL i przekierowań (każde ma własny ekran w panelu),
duplikowania produktu, edycji masowej i importu masowego (`catalogBulkImportPort`) ani zapisu
jednego zakresu w edytorze zakresów. Kategorie są osobnym agregatem. Modułu `catalog` nie da się
wyłączyć, więc porty są zawsze dostępne.

**Usunięte w 0.114.0**, po wycofaniu w 0.113.0: `catalogProductWritePort` (każdy zapis to metoda
tej samej operacji powyżej; `listAttributes` i `listAttributesByFlag` należą do
`catalogAttributeReadPort`) oraz `catalogProductScopeWritePort.applyScopes` (teraz
`applyScopedValues`, z tymi samymi komórkami i `source`).

### Akcje dostępne dla hooków

Cztery zapisy produktu są zadeklarowane jako dostępne dla hooków, więc inny moduł — moduł
nakładki wdrożenia albo zainstalowany pakiet — może w nich uczestniczyć. Zarejestruj hook
polecenia na referencji z `PRODUCT_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`) i dopisz
`catalog` do `dependencies` w manifeście. Hook `beforeCommit` działa w transakcji zapisu i może go
odrzucić własnym kodem, co wycofuje zapis. Handler `afterCommit` jest dostarczany przez outbox
platformy po zatwierdzeniu, co najmniej raz. Sposób działania hooków opisuje strona architektury
*Command Bus*.

| Akcja | Referencja | Kto zapisuje |
| --- | --- | --- |
| `product.create` | `PRODUCT_HOOKABLE_ACTIONS.create` | `POST /api/v1/admin/catalog/products`, `PUT /api/v1/catalog/products/by-sku/:sku` dla nowego SKU oraz `catalogProductCommandPort.create` |
| `product.update` | `PRODUCT_HOOKABLE_ACTIONS.update` | `PATCH /api/v1/admin/catalog/products/:id`, `PUT /api/v1/catalog/products/by-sku/:sku` dla istniejącego SKU, `catalogProductCommandPort.update` i `catalogProductCommandPort.setCustomFieldValues` |
| `product.scoped_values.save` | `PRODUCT_HOOKABLE_ACTIONS.scopedValuesSave` | zapis jednego zakresu w edytorze produktu, `PUT /api/v1/admin/catalog/products/:id/scoped-values` |
| `product.scoped_values.import` | `PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport` | `catalogProductCommandPort.applyScopedValues` oraz każdy produkt importu produktów |

Wszystkie cztery oferują obie fazy. Hook `beforeCommit` dostaje:

- przy `product.create` — `product`, produkt w stanie po zapisie, jeszcze niezatwierdzony, w
  kształcie zwracanym przez `catalogProductReadPort`, oraz `categoryIds`, kategorie powiązane przy
  utworzeniu;
- przy `product.update` — `product` w stanie po zapisie, `changedFields`, nazwy pól, których
  wartość się zmieniła, oraz `categoryIds`, gdy zapis podał zestaw kategorii produktu;
- przy obu zapisach zakresów — `productId` i `scopes`: po jednym wpisie na każdy zapisany zakres,
  z `scope`, `after` (wartości pozostawione przez zapis w tym zakresie, według ścieżki pola —
  `name`, `attribute:<key>`, `seo:<field>` …, gdzie `null` to puste nadpisanie, a
  `{ inherit: true }` usunięte) oraz `changedFields`.

Wiersz outboxu zawiera wyłącznie `productId` i `changedFields`, nigdy wartości. Produkt nie należy
do żadnej Organizacji, więc jego handler działa w zakresie systemowym.

- **`product.update`, który niczego nie zmienia**, mimo to zatwierdza wersję edytora produktu,
  więc jego hooki `beforeCommit` działają raz z `changedFields: []`. Handler `afterCommit` dostaje
  powiadomienie tylko wtedy, gdy taki hook zgłosił własny zapis. Oba zapisy zakresów wycofują zapis, który niczego nie zmienia, i ich hooki
  nie działają.
- **Edycja masowa nie jest dostępna dla hooków.** Każdy produkt zapisywany przez edycję masową,
  w trybie bezpośrednim i w kolejce, przechodzi jako `product.bulk_update.item` (przywrócenie z
  archiwum jako `product.bulk_update.restore`, status kanału jako
  `product.bulk_update.scoped_status`), z których żadna nigdy nie jest deklarowana jako dostępna dla
  hooków, a jej cofnięcie nie zapisuje żadnej akcji produktu. Hook `product.update` nigdy więc nie
  widzi edycji masowej ani jej cofnięcia, a wpisy audytu edycji masowej dla poszczególnych
  produktów są zapisywane pod tymi akcjami obok podsumowania `product.bulk_update`. Aby reagować na edycje masowe, nasłuchuj
  `product.updated.v1`, które edycja masowa i jej cofnięcie emitują dla każdego zmienionego
  produktu.
- **Żaden inny zapis produktu nie jest dostępny dla hooków** — archiwizacja i przywrócenie,
  usunięcie, warianty, ustawienia według kanału sprzedaży, klucze URL, treść, media, załączniki,
  jednostki opakowania i kopiowanie wartości do innych kanałów. Hook zarejestrowany na którymś z
  nich jest odrzucany przy starcie.

### Formularz produktu i reguły jego pól

Pola edytora produktu to zestaw pól `product` i formularz `product.edit` (`PRODUCT_FIELD_SET` i
`PRODUCT_FORMS.edit` w `@endora-commerce/contracts`). Wdrożenie albo inny moduł może zmienić sposób,
w jaki formularz pokazuje pole, i zaostrzyć reguły, którym pole podlega, bez zmieniania `catalog`.

Edytor przechodzi na formularz sekcja po sekcji. Dziś przez formularz renderowane są cztery sekcje
zakładki **Szczegóły**: **Tożsamość** — **Rodzaj** i **Zestaw atrybutów** — **Treść** — **Nazwa**,
**Klucz URL** i **Opis** — **Dostępność** — **Status**, **Widoczność** i **Okres publikacji** — oraz
**Kategorie** — **Kategorie**. Nadpisanie jednego z tych pól działa tak samo na poziomie globalnym,
kanału oraz kanału i języka: nowa etykieta, tekst pomocy, nowa pozycja, ukryte pole (**Nazwy** i
**Rodzaju** nie można ukryć: produkt musi je mieć), pole tylko do odczytu i pole innego modułu
umieszczone obok nich. **Rodzaj** jest zawsze tylko do odczytu, więc przyjmuje tylko etykietę, tekst
pomocy i pozycję. **SKU** nie jest polem formularza: tak jak dotąd jest pierwsze w sekcji
**Tożsamość** i nie przyjmuje nadpisań. **Rodzaj**, **Zestaw atrybutów** i **Kategorie** ustawia się
tylko na poziomie **Global**, więc na poziomie kanału albo kanału i języka pokazują wartość produktu
tylko do odczytu, tak jak dotąd, z nową etykietą i bez tekstu pomocy. **Kategorie** tylko do odczytu
pokazują nazwy kategorii produktu, bez drzewa kategorii. Gdy wszystkie pola sekcji **Dostępność**
albo **Kategorie** są ukryte, sekcja nie jest pokazywana. Strefa `product.editor.field.after` nadal
renderuje się po
**Nazwie**, **Opisie** i **Kategoriach**, z tymi samymi właściwościami; sekcje **Tożsamość** i
**Dostępność**, tak jak dotąd, nie mają strefy. Ukryte pole ukrywa też swoją strefę: ukrycie
**Kategorii** albo **Opisu** ukrywa to, co inne moduły pokazują po nim.

Przez formularz renderowana jest też zakładka **Multimedia i pliki**. **Galeria** i **Załączniki**
to każde osobna, cała sekcja: nowa etykieta zastępuje nagłówek sekcji, tekst pomocy jest wierszem
pod nim, a pozycja ustawia jedną sekcję przed drugą. Zdjęcia, pliki i ich pola są takie jak dotąd, a
dodawanie, usuwanie i zmiana kolejności nadal działają od razu. Żadnej z nich nie można ustawić
tylko do odczytu. Ukryta sekcja nie jest pokazywana, podobnie jak strefa
`product.editor.field.after`, która renderuje się przed nią, z tymi samymi właściwościami co dotąd.
Gdy obie są ukryte, zakładka nie jest pokazywana, a link do niej otwiera **Szczegóły**.

Przez formularz renderowana jest też zakładka **Atrybuty**: jej atrybuty to jedno pole formularza,
`attributeValues.*`, a każdy atrybut jest jego elementem, `attributeValues.<kod>`. Nadpisanie całego
pola dodaje nad atrybutami nagłówek i wiersz pod nim; bez niego zakładka jest taka jak dotąd.
Nadpisanie jednego atrybutu, zapisane dla jego kodu, działa tak samo na poziomie globalnym, kanału
oraz kanału i języka: nowa etykieta, tekst pomocy oraz pozycja przed innym atrybutem albo po nim. Bez
pozycji atrybuty zachowują kolejność z zestawu atrybutów. Formularz nie może ukryć atrybutu ani
ustawić go tylko do odczytu: o tym, czy atrybut jest wymagany, decyduje jego definicja. Każdy atrybut
zachowuje swoją strefę `product.editor.field.after`, z tymi samymi właściwościami. Nadpisanie
atrybutu, którego nie ma w zestawie atrybutów tego produktu, niczego w tym produkcie nie zmienia. Gdy
atrybut już nie istnieje, powiadomienie zakładki podaje jego kod; gdy atrybut umieszczono obok
takiego, który już nie istnieje, zostaje on na swoim miejscu, a powiadomienie mówi dlaczego. Edytor
pyta, czy taki atrybut istnieje, jeden raz, dopóki jest otwarty, przez
`GET /api/v1/admin/catalog/attributes/:code`.

Pozycja przenosi pole tylko w obrębie jego własnej zakładki. Pole umieszczone na innej zakładce —
**Nazwa** na **Multimedia i pliki** albo **Galeria** w sekcji **Treść** — zostaje w swojej sekcji,
na swoim miejscu. Atrybuty jako całość zostają na zakładce **Atrybuty**, gdziekolwiek umieści je
pozycja. Pole innego modułu umieszczone na zakładce **Multimedia i pliki** albo **Atrybuty** — także
obok jednego atrybutu — albo obok pola tam przeniesionego, jest pokazywane na zakładce
**Szczegóły**, po ostatnim polu. Każda zakładka pokazuje jedno powiadomienie, które wymienia każde zatrzymane pole i
sekcję, w której umieścił je układ.

**Nazwa**, **Klucz URL** i **Opis** przyjmują też zaostrzoną regułę — krótszą długość maksymalną,
wzorzec, format — oraz uprawnienie potrzebne operatorowi do ich zmiany. Reguła wiąże każdy zapis
pola, na każdym poziomie, na którym jest zapisywane: utworzenie i edycję produktu, zapis w edytorze,
import, duplikowanie produktu (każdą wartość, którą kopia przejmuje na poziomie kanału albo kanału i
języka, oraz klucz URL, który dostaje), kopiowanie wartości do innych kanałów i zapis kluczy URL.
Zapis, który łamie regułę, jest odrzucany z `422 FIELD_RULE_VIOLATION` i nic nie zostaje zapisane.
Reguła, która czyni pole wymaganym, wiąże tylko wartość globalną. O uprawnienie pyta się tylko
osobę, która zmienia pole: zduplikowanie produktu nigdy go nie wymaga.

**Status** również przyjmuje zaostrzoną regułę — mniej dozwolonych wartości, na przykład tylko
**Nieaktywny** — oraz uprawnienie potrzebne operatorowi do jego zmiany. Reguła wiąże każdy zapis
statusu: utworzenie i edycję produktu, zapis w edytorze, import, edycję zbiorczą, duplikowanie
produktu oraz status kanału sprzedaży albo kanału i języka (`PATCH …/products/:id/scopes` oraz
zbiorczą edycję statusu w kanale, która zapisuje przez niego). Zapis, który łamie regułę, jest
odrzucany z `422 FIELD_RULE_VIOLATION` i nic z niego nie zostaje zapisane; zapis bez uprawnienia
jest odrzucany z `403 FIELD_WRITE_FORBIDDEN`. Zbiorcza edycja statusu w kanale nie jest jednym
zapisem: odmowa dotyczy w niej pojedynczego produktu i tylko zapisu jego statusu. Ten produkt jest
zgłaszany jako nieudany, pozostałe produkty nadal się zmieniają, a to, co to samo żądanie zmieniło
w nim wcześniej — jego własne pola i kanały sprzedaży — jest już zapisane i zostaje. Status
ustawiony przed wprowadzeniem reguły pozostaje, dopóki ktoś go nie zmieni. **Widoczność** i **Okres publikacji** przyjmują tylko nadpisania
prezentacji, podobnie jak **Rodzaj**, **Zestaw atrybutów**, **Kategorie**, **Galeria** i
**Załączniki**.

Każdy atrybut również przyjmuje zaostrzoną regułę, zapisaną dla jego kodu
(`product.attributeValues.<kod>`) — krótszą długość maksymalną, wzorzec albo mniej dozwolonych
wartości — ale nie atrybuty jako całość: typ wartości atrybutu wynika z jego definicji, więc jedna
reguła nie pasuje do wszystkich, a formularz odrzuca takie nadpisanie przy starcie modułów. Reguła nie
może też uczynić atrybutu wymaganym i jest odrzucana przy starcie modułów, gdy próbuje: to, czy atrybut
dotyczy produktu, wynika z jego zestawu atrybutów, więc atrybut staje się wymagany przez swoje
ustawienie **Wymagany** (`isRequired`) w zestawie atrybutów. Reguła wiąże każdy zapis atrybutu: utworzenie i edycję produktu, edycję zbiorczą, zapis w
edytorze, import, duplikowanie produktu i kopiowanie wartości do innych kanałów, na poziomie
globalnym, kanału oraz kanału i języka. Atrybut z wartością dla każdego języka jest sprawdzany język
po języku, a atrybut pusty we wszystkich językach nie ma wartości. Długość i wzorzec dotyczą tylko
wartości tekstowych, więc atrybut liczbowy, tak/nie albo z datą nigdy nie jest nimi sprawdzany.
Produkt, którego zestaw atrybutów nie zawiera atrybutu, nie ma dla niego wartości, więc jego
utworzenie, upsert ani duplikowanie nigdy nie są przez regułę odrzucane. Edycja jest sprawdzana tylko
dla atrybutów, które zmienia, więc wartość ustawiona przed wprowadzeniem reguły pozostaje, dopóki ktoś
jej nie zmieni. Zmieniony atrybut jest sprawdzany we wszystkich swoich językach, bo atrybut to jeden
klucz: zmiana wartości angielskiej sprawdza też polską. Ponowne wysłanie wartości z językami w innej
kolejności nie jest zmianą. Zapis, który
łamie regułę, jest odrzucany z `422 FIELD_RULE_VIOLATION`, nic z niego nie zostaje zapisane, a
edytor pokazuje odmowę pod atrybutem; tak samo postępuje z odmową dla każdego innego pola, które
pokazuje, także **Nazwy**. Dla hooka na `product.update` pole `changedAttributeKeys` wymienia
atrybuty zmienione przez aktualizację.

Pole innego modułu umieszczone w formularzu zapisuje jeden przycisk **Zapisz** edytora, razem z
pozostałymi zmianami produktu. Jego wartość należy do produktu, a nie do kanału czy języka, więc
pole można zmienić tylko na poziomie **Global**; na poziomie kanału albo kanału i języka pokazuje
wartość produktu tylko do odczytu. Zapis najpierw zapisuje tę wartość, jako aktualizację produktu
(`product.update`), a potem pozostałe zmiany edytora, więc wartość odrzucona przez inny moduł jest
pokazywana przy swoim polu i nic innego nie zostaje zapisane. Jeśli edytor nie zdołał odczytać tych
wartości, sekcja o tym informuje, proponuje ponowny odczyt, a pola pozostają tylko do odczytu, dopóki
się on nie uda.

Przez API tworzenie produktu (`POST /api/v1/admin/catalog/products`) i jego aktualizacja
(`PATCH /api/v1/admin/catalog/products/:id`) przyjmują `extensions`, obiekt z kluczami będącymi
identyfikatorami modułów i wartościami danego modułu, najwyżej osiem modułów. Trafiają one do modułów
podpiętych pod `product.create` i `product.update`, we własnej transakcji produktu. Klucz, którego nie
obsługuje żaden włączony moduł, jest odrzucany z `422 COMMAND_EXTENSION_UNCLAIMED`, zanim cokolwiek
zostanie zapisane. `PATCH`, który niesie wyłącznie `extensions`, nadal wykonuje aktualizację: sprawdza
i przesuwa `version`, pod którą pracuje edytor, i zwraca nową jako `version`. Szczegóły produktu i
odpowiedź `PATCH` zawierają wartości każdego wskazanego modułu w `extensions`, gdy poprosi się o nie
parametrem `?extensions=<moduleId>[,…]`.

## Zasady zamawiania: minimalna ilość zamówienia i zwroty

Dwie zasady na produkcie decydują o tym, jak można go zamówić i czy można go odesłać. Obie edytuje
się na karcie **Zasady zamawiania** w zakładce **Inventory** edytora produktu.
Gdy moduł Inventory jest wyłączony, tej zakładki nie ma, a karta i jednostki
opakowań są na końcu zakładki **Szczegóły**.

> **Aktualizacja: każdy istniejący produkt zaczyna jako niepodlegający zwrotowi.** Produkt, na
> którym nikt nie ustawił **Podlega zwrotowi**, nie podlega zwrotowi — dotyczy to również każdego
> produktu, który istniał przed wprowadzeniem tego ustawienia. Pozycje zamówień złożonych po
> aktualizacji nie podlegają więc zwrotowi, dopóki nie oznaczysz ich produktów. Aby oznaczyć wiele
> naraz, zaznacz je na liście produktów i użyj **Edycja masowa → Podlega zwrotowi → Tak — podlega
> zwrotowi**. Zamówienia złożone przed aktualizacją pozostają bez zmian: ich pozycje podlegają
> zwrotowi na dotychczasowych zasadach.

### Minimalna ilość zamówienia

- **Minimalna ilość zamówienia (szt.)** — najmniejsza liczba sztuk produktu, jaką kupujący może
  zamówić w jednym zamówieniu. Opcjonalna; liczba całkowita od **1 do 1 000 000** albo puste pole,
  gdy minimum nie ma. Dotyczy tylko produktów `simple` i `configurable`: na produkcie `grouped`,
  `bundle` lub `virtual` karta o tym informuje, a API odrzuca to pole z kodem
  `422 MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE` wskazującym `minOrderQuantity` (`details.field`,
  `productType`), przy tworzeniu, przy aktualizacji i dla kanału. Wartość spoza zakresu jest
  odrzucana z kodem `400 VALIDATION_FAILED`.
- **Minimum dla jednostki opakowania** — każda jednostka opakowania może mieć własną minimalną
  liczbę jednostek; zob. [Jednostki opakowania](./catalog/packaging-units.md).

Minimum ocenia się na **łącznej ilości produktu**: liczy się każda pozycja produktu w koszyku —
pozycje z pojedynczymi sztukami i z jednostkami opakowania, wszystkie warianty. Minimum jednostki
opakowania liczy jednostki tej jednostki zamówione dla produktu, we wszystkich wariantach. Oba
sprawdzenia są niezależne; koszyk musi spełnić każde ustawione minimum. Warianty dziedziczą
minimum produktu.

Stosuje je każda droga do koszyka, zapytania ofertowego albo zamówienia — koszyk, checkout, szybkie
zamówienie, zakup jednym kliknięciem, listy zakupowe, zapytania ofertowe, ekran tworzenia
zamówienia w panelu administracyjnym i zewnętrzne API zamówień. Strona każdego z tych modułów opisuje,
co jego ścieżka robi z pozycją poniżej minimum. Odmowa to `422 PRODUCT_BELOW_MINIMUM_QUANTITY`
(sztuki) albo `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` (jednostka opakowania), z komunikatem w
języku kupującego podającym produkt i minimum. Usunięcie pozycji jest zawsze dozwolone.

Produkt, którego kupujący nie może zobaczyć albo którego kanał sprzedaży z żądania nie publikuje,
jest na każdej ścieżce zgłaszany jako nieznany produkt — jego nazwa i minimum nigdy nie są
ujawniane.

Szczegóły produktu w storefroncie, lista produktów, wyniki wyszukiwania i porównanie niosą
`minOrderQuantity` (`null`, gdy minimum nie ma albo typ produktu go nie przyjmuje); tablica
`packagingUnits[]` w szczegółach produktu niesie `minOrderUnits` każdej jednostki. Storefront
zaczyna ilość od minimum i nie pozwala wybrać mniej.

### Podlega zwrotowi

**Podlega zwrotowi** (tak / nie, na każdym typie produktu) określa, czy kupujący może ująć produkt
w **zwrocie**. Nie ogranicza **reklamacji**. Domyślnie: nie.

Wartość jest **zapisywana na każdej pozycji zamówienia w chwili jego złożenia**
(`order_items.returnable_at_purchase`); późniejsza zmiana flagi nie zmienia żadnego złożonego już
zamówienia. Pozycja, której produktu nie dało się odczytać przy składaniu zamówienia, jest
zapisywana jako niepodlegająca zwrotowi. To, co moduł Returns robi z zapisaną wartością, opisuje
jego własna strona.

### Dla kanału sprzedaży

Obie zasady można nadpisać dla jednego kanału sprzedaży — **Zasady zamawiania** kanału w
zakresach produktu — w edytorze produktu w zakresie kanału albo, dla klientów API, przez
`PUT /api/v1/admin/catalog/products/:id/scoped-values` (`minOrderQuantity`, `returnable`) lub
`PATCH /api/v1/admin/catalog/products/:id/scopes`. `{ "inherit": true }` przywraca wartość
globalną; `null` w minimum zapisuje dla tego kanału „brak minimum”.
Wartość kanału obowiązuje wszędzie, gdzie koszyk, zamówienie albo zapytanie ofertowe należy
do tego kanału: przy dodawaniu do koszyka, w widoku koszyka, przy przekazaniu do akceptacji,
w podglądzie zamówienia, przy składaniu zamówienia, w podglądzie zamówienia tworzonego przez
operatora, w zapytaniach ofertowych i w imporcie szybkiego zamówienia przez kupującego.
Minimum kanału równe 1 oznacza brak minimum w tym kanale niezależnie od wartości globalnej.
Przy składaniu zamówienia na każdej pozycji zapisywana jest flaga zwrotu z kanału
zamówienia, więc zwroty podążają za kanałem, w którym złożono zamówienie. Karta produktu i
lista produktów w sklepie podają minimum kanału żądania.

### Audyt i kopie

Ustawienie lub usunięcie którejkolwiek zasady trafia do dziennika audytu jak każda edycja
produktu, ze starą i nową wartością. **Edycja masowa → Podlega zwrotowi** zapisuje jeden wpis
audytu na każdy zmieniony produkt — do 200 produktów w jednym synchronicznym żądaniu, powyżej tej
liczby przez kolejkowaną edycję masową. Zmiana zasady nigdy nie zmienia istniejącego koszyka,
zamówienia, zapytania ofertowego ani zwrotu. **Duplicate** nie kopiuje żadnej z zasad: kopia
zaczyna bez minimum i jako niepodlegająca zwrotowi.

### API

| Pole | Gdzie | Wartości |
| --- | --- | --- |
| `minOrderQuantity` | `POST` / `PATCH /api/v1/admin/catalog/products[/:id]`, odpowiedź produktu w panelu | liczba całkowita `1…1000000` albo `null`, aby usunąć |
| `returnable` | to samo oraz `POST /api/v1/admin/catalog/products/bulk-update` | boolean |
| `minOrderUnits` | `POST` / `PATCH …/packaging-units[/:unitId]`, odpowiedź jednostki opakowania | liczba całkowita `1…1000000` albo `null`, aby usunąć |

Port odczytu katalogu (`CatalogProductReadPort`) podaje `minOrderQuantity` i `returnable` na każdym
rekordzie produktu oraz `minOrderUnits` na każdej jednostce opakowania, a do odczytów zbiorczych
dostaje metodę `listPackagingUnitsByProductIds`. Jak każda metoda tego portu nie stosuje żadnej
polityki widoczności: wywołujący przekazuje tylko identyfikatory produktów, które już sprawdził.

Migracja `20261016T082008_catalog_order_rules.ts` dodaje `products.min_order_quantity` (dopuszcza
`null`, `CHECK` 1–1 000 000), `products.returnable` (not null, domyślnie `false`) oraz
`product_packaging_units.min_order_units` (dopuszcza `null`, `CHECK` 1–1 000 000).

## Struktura i kompozycja produktu

Katalog zyskał kilka dodatkowych możliwości, każda z własną stroną:

- [Zestawy atrybutów](./catalog/attribute-sets.md) — wielokrotnego użytku schematy atrybutów
  przypisywane do produktów, z systemowym zestawem Default
- [Galeria produktu](./catalog/gallery-and-labels.md) — galeria zdjęć i filmów z regułami
  oznaczeń Base / Small / Thumbnail pilnowanymi przez bazę danych
- [Załączniki](./catalog/attachments.md) — pliki do pobrania (certyfikaty, specyfikacje techniczne,
  …) ze słownikiem typów
- [Powiązania produktów](./catalog/product-links.md) — produkty powiązane, droższe zamienniki i
  produkty uzupełniające, wyświetlane na stronie produktu i w koszyku
- [Produkty złożone](./catalog/composite-products.md) — `grouped` (stałe produkty podrzędne),
  `bundle` (konfigurowalne miejsca w zestawie), `virtual` (dostawa cyfrowa)
- [Treść produktu](./catalog/product-content.md) — dokumenty Page Buildera przechowywane dla
  produktu w atrybutach treści i wyświetlane w zakładce opisu na stronie produktu

Obsługiwanych jest pięć typów produktu: `simple`, `configurable`, `grouped`, `bundle`, `virtual`.
`simple` i `configurable` to pierwotna para; pozostałe trzy dodano później.

## Bloki Page Buildera

Katalog deklaruje bloki produktów i kategorii Page Buildera. Ich dane są
odczytywane po stronie serwera, więc produkty są w HTML strony.

**Siatka produktów i slider produktów** (`catalog.ProductGrid`,
`catalog.ProductSlider`) zachowują wszystkie dotychczasowe opcje — źródło
produktów (wybrane produkty, kategoria, wyszukiwanie), limit, kolumny, odstęp i
widok — i dodają:

| Opcja | Znaczenie |
| --- | --- |
| Nagłówek | Opcjonalny tytuł, tekst wstępu i przycisk (np. „Zobacz wszystkie”) nad produktami. |
| Styl karty | Domyślna, kompaktowa, pozioma albo **showcase**: zdjęcie produktu na neutralnym tle, nazwa, krótki opis i link „więcej” — bez ceny i SKU. |
| Tekst pod nazwą produktu | Jeden wiersz pod nazwą na każdej karcie: domyślny dla stylu karty (SKU na karcie domyślnej, kompaktowej i poziomej, krótki opis na karcie showcase), **Krótki opis** (pierwsze słowa opisu produktu, najwyżej 160 znaków), SKU albo nic. Podgląd w edytorze stron pokazuje ten sam wiersz co sklep. |
| Grubość nazwy na karcie | Grubość nazwy produktu na każdej karcie: **Domyślna** (właściwa stylowi karty) albo 300–800. |
| Tło obrazu karty | Kolor pola za obrazem każdej karty: kolor marki albo wartość szesnastkowa. Puste pole zostawia jasnoszare tło właściwe stylowi karty. |
| Linia pod każdą kartą | **Brak** (jak dotąd) albo **Linia**: linia o grubości 1 px pod każdą kartą, w wybranym **kolorze linii** albo w neutralnym kolorze obramowania. W karcie z obramowaniem linią staje się jej dolna krawędź; karta „showcase” dostaje ją 16 px pod tekstem. |
| Etykieta linku karty | Tekst linku na karcie showcase; „More”, gdy pole jest puste. |
| Kolor krótkiego opisu | Gdy karta pokazuje krótki opis: **Wyciszony** (jak dotąd) albo **Kolor tekstu**, czyli kolor nazwy produktu. Pozostałe wyciszone teksty sekcji się nie zmieniają. |
| Rozmiar tytułu karty | Rozmiar nazwy produktu dla każdego progu (karta Responsive): **Domyślny** (właściwy stylowi karty), stopień skali typograficznej albo **Własny (px)** z własną **wysokością linii tytułu karty**. |
| Proporcje obrazu | Kształt ramki zdjęcia dla każdego progu (karta Responsive): gotowa proporcja albo własna szerokość:wysokość, każda liczba 1–100 (na przykład `70:100`, ramka pionowa). Puste pole zostawia dzisiejszą kwadratową ramkę. Zdjęcie mieści się w ramce w całości, bez przycinania. |
| Zaokrąglone narożniki | **Brak**, **Małe**, **Średnie** albo **Duże**. Puste pole zostawia dzisiejsze 8 px. Na karcie z obramowaniem zaokrągla kartę; na karcie showcase, która nie ma obramowania, zaokrągla ramkę zdjęcia. |
| Powiększenie po najechaniu | Zdjęcie karty lekko powiększa się w ramce, gdy kupujący wskaże kartę kursorem albo przejdzie klawiszem Tab do jej linku; dla odwiedzającego, który woli ograniczony ruch, nic się nie porusza. |
| Odstęp wewnątrz karty | Odstęp wokół całej karty dla każdego progu: stopień skali odstępów albo **Własny (px)**. Puste pole: brak, jak dotąd. |
| Odstęp wokół tekstu | Odstęp nad tekstem pod zdjęciem i po jego bokach, dla każdego progu. Próg bez wartości zachowuje odstęp właściwy stylowi karty (12 px; 8 px na karcie kompaktowej; 16 px nad tekstem i brak po bokach na karcie showcase). |
| Ikona, wyrównanie i grubość linku „Czytaj więcej” | Na karcie showcase: **Strzałka** albo **Plus** za tekstem linku, link przy **lewej** (domyślnie) albo **prawej** krawędzi karty oraz jego grubość. Dostępna nazwa linku pozostaje jego tekstem i nazwą produktu. |
| Odstęp (siatka) | Stopień skali odstępów albo **Własny odstęp (px)**, dla każdego progu. Siatka zapisana z odstępem w pikselach otwiera się z wartością własną o tej liczbie i wygląda jak dotąd. Odstęp siatki kategorii działa tak samo. |
| Równa wysokość elementów (siatka) | Dla każdego progu, obok kolumn i widoku, na karcie **Responsywność**; wartość zapisana wcześniej obowiązuje na każdej szerokości. Tak samo działa w siatce kategorii. |
| Przycisk pod produktami | Opcjonalny przycisk pod siatką lub sliderem. |

Slider przejmuje opcje karuzeli Page Buildera: liczbę slajdów w widoku dla
każdego progu, odstęp, efekt przesuwania lub przenikania, położenie strzałek i
kropek, wyjście do krawędzi okna i opcjonalne automatyczne przewijanie. Siatka
lub slider zapisane, zanim te opcje istniały, wyświetlają się jak wcześniej.
Aby nadać któremuś z tych bloków kotwicę, schemat kolorów, tło, odstępy lub
szerokość, umieść go w bloku **Sekcja** (`cms.Section`). Teksty nagłówka,
etykietę linku karty i etykietę
przycisku pod produktami można tłumaczyć akcją **Przetłumacz** w Page Builderze.

**Krótki opis produktu.** Lista produktów i szczegóły produktu w storefroncie
(`GET /api/v1/catalog/products`, `GET /api/v1/catalog/products/:idOrSlug`)
zwracają `summary`: opis produktu w języku żądania jako zwykły tekst, przycięty
na granicy słowa do najwyżej 160 znaków z `…`, albo `null`, gdy produkt nie ma
opisu. Powstaje z opisu, który odczyt i tak wczytuje, więc nie kosztuje
dodatkowego zapytania na produkt (`src/backend/services/product-summary-text.ts`
w pakiecie modułu).
Pokazuje go karta showcase.

## Rozszerzenia atrybutów na ścieżkach odczytu katalogu

Prace nad atrybutami dodały elementy, których storefront potrzebuje do wyświetlania rozbudowanych
informacji o produkcie, a moduły wyszukiwarki i promocji — do obsługi zapytań klientów. Edycję
atrybutów w pełni opisuje osobna strona [Atrybuty](./catalog/attributes.md); ta sekcja tylko
podsumowuje, co zmieniło się na ścieżkach odczytu katalogu.

### Nowe flagi atrybutów

`ProductAttribute` ma cztery flagi zachowania, pozycję liczbową i zastępczą etykietę dla brakujących
języków:

- `isPromoRule` (boolean) — atrybut jest dostępny na liście wyboru w kryterium `attribute` edytora
  reguł promocji
- `isVisibleOnProductPage` (boolean) — atrybut jest pokazywany na zakładce „Parametry produktu” na
  stronie produktu w storefroncie, gdy produkt ma jego wartość
- `isRequired` (boolean) — wymagany przy zapisie produktu, gdy atrybut należy do zestawu atrybutów
  produktu
- `filterPosition` (number) — klucz sortowania w panelu filtrów storefrontu (mniejsze wartości
  wyżej; remisy rozstrzyga etykieta)
- `labelDefault` (string) — wartość zastępcza, gdy w JSONB `label` brakuje klucza dla aktywnego
  języka

### Listy opcji

Atrybuty typu wyboru (`select`, `enum`, `multiselect`) mają uporządkowaną listę opcji — każdy wiersz
jest identyfikowany przez `(definition, value)` i ma etykiety w poszczególnych językach, etykietę
zastępczą, kolejność i flagę wartości domyślnej. Dawną kolumnę JSONB `enum_values: string[]` w
`product_attributes` wycofano migracją `20260505T060113_catalog_attribute_options_and_flags.ts`
(na rzecz tabeli katalogu `attribute_options`), a migracja
`20260723T230401_catalog_attributes_on_custom_fields.ts` przeniosła wiersze do ogólnej tabeli `custom_field_options`. Istniejące miejsca odczytu
odtwarzają na granicy API dawną postać listy opcji ze względu na zgodność wsteczną.

### Edytowalne SKU

`sku` produktu można zmieniać. Wewnętrznym, stałym odwołaniem we wszystkich powiązaniach między
modułami (pliki, powiązania produktów, pozycje zapytań ofertowych, …) jest UUID `Product.id`, który
nigdy się nie zmienia. Zmiana SKU zapisuje wpis audytu i jest odrzucana z `409 SKU_ALREADY_EXISTS`,
gdy nowa wartość należy już do innego produktu albo wariantu — tym samym kodem, którym odpowiada
tworzenie. Token odmowy mówi, do czego należy (`held_by_product`, `held_by_variant`), a `details`
zawiera `sku` oraz `conflictingProductId` albo `conflictingVariantId`. Do zgłoszenia #624 była to
odpowiedź `400 VALIDATION_FAILED` z tokenem `sku_in_use` w komunikacie.

### Usunięty produkt zwalnia swoje SKU

Usunięcie produktu (`DELETE /api/v1/admin/catalog/products/:id`) zwalnia jego SKU i SKU jego wariantów:
nowy produkt lub wariant może je od razu przejąć — w panelu administracyjnym, przez
`PUT /api/v1/catalog/products/by-sku/:sku` (który tworzy wtedy nowy produkt zamiast aktualizować
usunięty) albo z importu lub synchronizacji z PIM. Produkty i warianty mają jedną wspólną przestrzeń
SKU, więc SKU usuniętego wariantu może przejąć produkt i odwrotnie. Dotyczy to także produktów
usuniętych przed tą zmianą.

Usunięty produkt zachowuje swoje prawdziwe SKU, więc dziennik audytu i uzgadnianie danych z ERP lub
PIM nadal je pokazują, a zamówienia, faktury i zapytania ofertowe zachowują SKU zapisane w chwili ich
utworzenia. Usunięcia nie można cofnąć, a usuniętego produktu nie można przywrócić.

Każde wyszukiwanie po SKU dotyczy aktywnego (nieusuniętego) produktu. Import produktów i import stanów
magazynowych z CSV zapisują aktywny produkt; w porcie odczytu katalogu (`catalogProductReadPort`)
metody `findBySku`, `findBySkus` i `findVariantsBySkus` zwracają aktywny produkt lub wariant, jeśli
taki istnieje, a w przeciwnym razie ostatnio usunięty z tym SKU — najwyżej jeden na SKU. Przekaż
`{ liveOnly: true }` do `findBySku` i `findBySkus`, aby całkowicie pominąć usunięte produkty.

Te wyszukiwania porównują SKU dokładnie: SKU jest unikalne z uwzględnieniem wielkości liter, więc
`DEMO-X` i `demo-x` mogą istnieć jednocześnie, a każde wywołanie bez opcji dostaje dokładną
odpowiedź. `findBySkus` i `findVariantsBySkus` przyjmują też `{ matchCase: 'insensitive' }`, które
zwraca każdy aktywny produkt lub wariant, którego SKU jest równe żądanemu bez względu na wielkość
liter, każdy z zapisanym SKU i nie tylko jeden na SKU, więc wywołujący odróżnia jedno dopasowanie od
kilku. `liveOnly` jest wtedy domyślne; `activeOnly` i `include` działają jak bez tej opcji. Każdy
wiersz ma wtedy `matchedSkus`: żądane SKU, do których pasuje, porównane tak jak robi to `lower()` w
Postgresie. Grupuj według tego pola, nigdy według `toLowerCase()` z JavaScriptu, które niektóre znaki
(np. `İ`) zamienia inaczej. Import szybkiego zamówienia używa tej opcji dla SKU, których nie znalazł
w dokładnym brzmieniu wśród aktywnych produktów.

### Zmiana zestawu atrybutów

Gdy operator przypisze produktowi inny zestaw atrybutów, formularz w panelu wyświetla się ponownie
tylko z atrybutami nowego zestawu. Wartości atrybutów spoza nowego zestawu pozostają po stronie
serwera w kolumnie JSONB — powrót do poprzedniego zestawu znów je pokazuje. Endpoint
`attribute-set-preview` pozwala edytorowi ostrzec operatora przed potwierdzeniem, które pola zostaną
ukryte, a które zachowane.

### Odczyty przez inne moduły

Dwie metody `CatalogQueryService` są używane ponad granicami modułów (udokumentowane porty usług):

- `comparableAttributeKeys(): string[]` — porównywarka
- `promoRuleAttributeKeys(): string[]` i `getAttributeWithOptions(key)` — promocje
- `buildVisibleAttributesProjection()` — wewnętrzna, używana przez odpowiedź ze szczegółami
  produktu do zbudowania `visibleAttributes[]`

## Atrybuty jako rozszerzenie pól niestandardowych {#attributes-as-custom-field-extensions}

Przechowywanie definicji atrybutów połączono z ogólną warstwą pól niestandardowych modułu
`custom_fields` przez adapter, a nie przez przepisanie. W API HTTP nic się nie zmieniło — każdy
powyższy endpoint zachowuje swoją postać — ale model przechowywania i własności jest inny:

- **Atrybut produktu to rozszerzenie katalogu dla definicji pola niestandardowego encji produktu.**
  Ogólna tożsamość (`key`, `label` w poszczególnych językach i `labelDefault`, `valueType`,
  `required`) jest w wierszu `custom_field_definitions` z `entity_type = 'product'`. Tabela
  `product_attributes` pozostaje, przebudowana jako cienki wiersz rozszerzenia 1:1 (klucz obcy
  `custom_field_definition_id` z UNIQUE), zawierający tylko flagi zachowania katalogu
  (`isSearchable`, `isFilterable`, `isVariantAxis`, `displayAsSlider`, `isComparable`,
  `quickSearchable`, `isPromoRule`, `isPriceRule`, `filterPosition`, `isVisibleOnProductPage`,
  `scopable`, `massEditable`) oraz dwa ustawienia prezentacji (`selectDisplay`, `numericKind`),
  które bez strat zachowują dawne rozróżnienia `enum`/`select` i `number`/`price`. **Flagi pozostają
  własnością katalogu** — ogólny rdzeń nigdy ich nie interpretuje.
- **Opcje są w `custom_field_options`.** Tabeli katalogu `attribute_options` już nie ma; listy opcji
  to zwykłe opcje pola niestandardowego w definicji encji produktu.
- **Jedno miejsce zapisu: `/catalog/attributes`.** Zmiany atrybutów i opcji to polecenia katalogu,
  które tworzą, aktualizują lub usuwają definicję i rozszerzenie razem w jednej transakcji (z jednym
  wpisem audytu), korzystając z transakcyjnego API zapisu eksportowanego przez `custom_fields`.
  Ogólny ekran pól niestandardowych w panelu pokazuje definicje produktu tylko do odczytu i odrzuca
  zmiany z `409 CUSTOM_FIELD_HOST_MANAGED`.
- **Migracja `20260723T230401_catalog_attributes_on_custom_fields.ts`** jednorazowo połączyła oba modele w jednej
  transakcji: utworzyła po jednej definicji dla każdego dawnego atrybutu (klucz, etykiety,
  przełożony typ wartości, wymagalność, deterministyczna kolejność), przeniosła wiersze
  `attribute_options` do `custom_field_options`, przepisała klucze `attribute_set_attributes` na
  identyfikatory definicji, dodała do `product_attributes` kolumny `custom_field_definition_id` /
  `select_display` / `numeric_kind`, usunęła powielone kolumny (`key`, `label`, `label_default`,
  `value_type`, `is_required`) i usunęła `attribute_options`. Migrację można cofnąć (`down()`
  przywraca dawną postać), a przy kolizji z zarezerwowanym kluczem przerywa się z wyraźnym błędem.
- **Wartości atrybutów nie zostały przeniesione** — `products.attribute_values`,
  `product_variants.variant_attribute_values` i `product_value_overrides` zachowują postać i
  pozostają własnością katalogu (encja jest właścicielem swoich danych).

Wewnętrzni odbiorcy (wyszukiwarka, szybkie zamówienie, porównywarka, masowa edycja, port promocji,
edytor zakresu) odczytują atrybuty przez eksportowany przez katalog `CatalogAttributeReadService`,
który łączy definicję i rozszerzenie w `CatalogAttributeView` o dawnej postaci.

## Wyszukiwanie globalne

Wyszukiwanie globalne w panelu administracyjnym (paleta poleceń, ⌘K / Ctrl+K) znajduje produkty i kategorie. Ten moduł udostępnia poniższe pola; to, które z nich są używane, wybiera się na ekranie konfiguracji wyszukiwania globalnego.

| Pole | Przeszukiwane domyślnie |
| --- | --- |
| Produkt: SKU | tak |
| Produkt: Nazwa | tak |
| Produkt: Klucz URL (slug) | nie |
| Produkt: Atrybuty szybkiego wyszukiwania | nie |
| Kategoria: Nazwa | tak |
| Kategoria: Klucz URL (slug) | tak |

Nazwy są dopasowywane we wszystkich językach i wyświetlane w języku administratora. Produkty nieaktywne i zarchiwizowane są znajdowane i pokazują swój status; usunięte produkty i kategorie nie są znajdowane. Wynik kategorii otwiera drzewo kategorii z wyróżnioną tą kategorią. Oba typy pojawiają się dla roli z uprawnieniem `catalog:read`.

## Po zakończeniu operacji masowej

Operacja masowa w tle (edycja masowa albo przeindeksowanie wyszukiwarki) informuje
administratora, który ją uruchomił, o zakończeniu lub błędzie na dwa sposoby:

- **Wpis w dzwonku.** Jest wyświetlany w języku osoby, która go czyta, a po angielsku, gdy ten
  język nie ma dla niego tekstu.
- **E-mail.** Jest pisany w języku panelu zapisanym na koncie zlecającego. Jest po angielsku,
  gdy język nie jest zapisany albo nie jest włączony na ekranie Języki.

Teksty pochodzą z pakietu tłumaczeń tego modułu (`bulkOperations.notification.*`), więc można je
zmienić na ekranie Tłumaczenia. Szczegóły błędu są pokazywane tak, jak je zgłoszono.

## Po scaleniu organizacji {#when-organizations-are-merged}

Produkty i ustawienia kanałów widoczne tylko dla wybranych organizacji wymieniają organizację,
która zostaje, w miejsce duplikatu, bez powtórzeń, więc jej członkowie widzą to, co widzieli
członkowie duplikatu. Produkty, których to dotyczy, są ponownie indeksowane w wyszukiwarce.
Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
