---
title: Atrybuty
---

# Atrybuty

**Atrybut** to pojedyncza nazwana właściwość, którą można przypisać do produktu — `color`,
`gear_ratio`, `material`, `weight`. Atrybuty są podstawowym elementem, z którego korzysta wszystko,
co opisuje produkt: panel filtrów w storefroncie, zakładka „Parametry produktu” na stronie produktu,
strona porównania, edytor reguł promocji, indeks wyszukiwarki i wybór wariantu produktu
konfigurowalnego.

Atrybuty są grupowane w [zestawy atrybutów](./attribute-sets.md), które przypisuje się do produktu,
aby edytor w panelu pokazywał tylko pola potrzebne danej rodzinie produktów. Ta strona opisuje sam
atrybut; przypisanie zestawu do produktu opisuje strona o zestawach atrybutów.

Ekran **Atrybuty** otwiera się na liście. Można ją przeszukać po kluczu lub etykiecie albo
zawęzić według typu; każdy wiersz pokazuje etykietę w języku panelu, typ, opcje oraz, jako
plakietki, do czego atrybut służy (wyszukiwanie, filtry, oś wariantu, porównanie, edycja
masowa, szybkie zamówienie, reguły promocyjne i reguły cennika). **Nowy atrybut** w nagłówku
albo nazwa atrybutu w jego wierszu otwiera edytor atrybutu w oknie dialogowym. Jego przycisk
**Zapisz** to jedyny zapis na tym ekranie: zastosowania włącza się i wyłącza właśnie tam, a nie
na liście. Opcje atrybutu wyboru edytuje się w tym samym oknie i obowiązują od razu. Edytor ma
jedno pole etykiety na każdy język oferowany przez aktywne kanały sprzedaży. Etykieta zapisana w
języku, którego nie oferuje żaden kanał, jest pokazana tylko do odczytu, a **Zapisz** ją zachowuje.

## Budowa

Każdy atrybut ma:

| Pole | Przeznaczenie |
| --- | --- |
| `key` | Stały identyfikator, bezpieczny w adresach URL — `^[a-z][a-z0-9_]*$`, unikalny w całej platformie (bez rozróżniania wielkości liter). Używany w adresach filtrów, danych wyszukiwarki i jako klucz w JSONB produktu. |
| `label` | Etykiety w poszczególnych językach, `Record<bcp47-tag, string>`. |
| `labelDefault` | Etykieta zastępcza, gdy dla aktywnego języka storefrontu lub panelu nie ma wpisu w `label`. |
| `valueType` | Jedno z `string`, `number`, `boolean`, `price`, `date`, `select`, `multiselect`, `enum`, `page_builder`. |
| `options[]` | Posortowana lista opcji do wyboru — tylko dla `select` / `multiselect` / `enum`. Zobacz [Listy opcji](#listy-opcji) niżej. |
| `adminAccess` | **Dostęp w panelu**: `edit` (*Edytowalny*, domyślnie), `read` (*Tylko do odczytu*) albo `hidden` (*Ukryty*), zapisywany w definicji pola niestandardowego atrybutu i zwracany w każdej odpowiedzi z atrybutem. Zmienia wyłącznie panel administracyjny — zob. [Dostęp w panelu](#dostęp-w-panelu) poniżej. Wymagany atrybut musi pozostać `edit` — każda inna wartość jest odrzucana z `400 VALIDATION_FAILED`, a edytor atrybutu nie udostępnia *Tylko do odczytu* ani *Ukryty*, dopóki atrybut jest wymagany. |

Do tego flagi zachowania i pozycja liczbowa:

| Flaga | Wartość domyślna | Kto z niej korzysta |
| --- | --- | --- |
| `isFilterable` | `false` | Panel filtrów w storefroncie |
| `isSearchable` | `false` | Indeksowanie wyszukiwarki (Meilisearch) |
| `isComparable` | `false` | Strona porównania w storefroncie |
| `isVariantAxis` | `false` | Wybór wariantu produktu konfigurowalnego |
| `isRequired` | `false` | Walidacja zapisu produktu (tylko gdy atrybut należy do przypisanego zestawu atrybutów) |
| `isPromoRule` | `false` | Wybór kryteriów w regułach promocji |
| `isPriceRule` | `false` | Cenniki (moduł `price_lists`) — w panelu **Reguły cennika**: czy cennik może wyceniać produkty według wartości tego atrybutu, w linii *wartości atrybutu* albo *kategorii i wartości atrybutu*. Kwalifikuje się tylko atrybut pojedynczego wyboru, wielokrotnego wyboru albo tak/nie, niezależny od języka i od kanału sprzedaży. Wariant jest dopasowywany po własnych wartościach osi, nałożonych na wartości produktu. Wyłączenie flagi dezaktywuje linie, które korzystają z atrybutu — przestają wpływać na ceny, siatka cen pokazuje je jako *Nieaktywne*, a po ponownym włączeniu flagi znów obowiązują; nigdy nie powoduje to błędu wyceny. |
| `isVisibleOnProductPage` | `false` | Zakładka „Parametry produktu” na stronie produktu |
| `displayAsSlider` | `false` | Panel filtrów — wyświetla suwak zakresu; tylko dla `valueType ∈ ('number','price')` |
| `filterPosition` | `0` | Klucz sortowania w panelu filtrów (rosnąco; remisy alfabetycznie według etykiety w danym języku) |

### Dostęp w panelu

Poziom decyduje o tym, jak atrybut wygląda na dwóch ekranach panelu administracyjnego: w edytorze
produktu i w edycji masowej produktów:

- **Edytowalny** — pole edycji, jak przy każdym polu.
- **Tylko do odczytu** — edytor produktu pokazuje wartość bez pola edycji, a obok niej komunikat
  *Ten atrybut można w panelu administracyjnym tylko odczytać.*; karta treści Page Builder
  zachowuje podsumowanie, ale bez *Edytuj treść*, a ekran treści otwarty z linku lub zakładki
  pokazuje to podsumowanie z tym samym komunikatem, bez edytora i bez *Zapisz treść*. Edycja
  masowa nie oferuje tego atrybutu.
- **Ukryty** — edytor produktu pomija atrybut na zakładce Atrybuty, wśród kart treści i na mapie
  zakresów; w sekcji „Nie obowiązuje już” mapa zakresów mówi tylko, że takie wartości istnieją w
  atrybutach ukrytych. Ekran treści nie pokazuje treści, edytora ani *Zapisz treść*. Edycja
  masowa go nie oferuje.

Wartość, której edytor nie pokazuje, nigdy nie trafia do zapisu, więc wartości produktu w
atrybutach tylko do odczytu i ukrytych pozostają bez zmian. Wybór osi wariantu i jej opcji działa
jak dotąd. Poziom jest udogodnieniem panelu, a nie ograniczeniem: API, import produktów, filtry,
eksporty i dziennik audytu traktują atrybut tylko do odczytu lub ukryty dokładnie tak jak
edytowalny.

## Typy wartości

| Typ | Sposób zapisu | Uwagi |
| --- | --- | --- |
| `string` | string | Dowolny tekst. |
| `number` | number | Liczba; obsługuje `displayAsSlider` dla filtrów zakresu. |
| `boolean` | boolean | Dwa stany. |
| `price` | number | Kwota — formatowana według aktywnej waluty i języka. Obsługuje `displayAsSlider`. |
| `date` | data w formacie ISO 8601 | |
| `select` | `value` opcji | Jeden wybór z `options[]`. Najwyżej jedna opcja może mieć `isDefault = true`. |
| `multiselect` | tablica wartości `value` opcji | Wiele wyborów z `options[]`. Dowolna liczba opcji może mieć `isDefault = true`. |
| `enum` | `value` opcji | Zapis taki sam jak `select`; w filtrach storefrontu i na stronie produktu wyświetla się jako zwarte przyciski zamiast listy rozwijanej. |
| `page_builder` | jeden dokument Page Buildera na język, przechowywany poza `attribute_values` | **Treść Page Builder** — zobacz [Treść produktu](./product-content.md). |

Zmiana `valueType` jest odrzucana z `409 ATTRIBUTE_VALUE_TYPE_LOCKED`, gdy którykolwiek produkt ma
wartość tego atrybutu; najpierw trzeba wyczyścić wartości.

### Treść Page Builder

Atrybut `page_builder` przechowuje dla każdego produktu jeden dokument Page Buildera na język. Treść
edytuje się na osobnym ekranie, a sklep pokazuje ją w zakładce opisu na stronie produktu
([Treść produktu](./product-content.md)). Ustawienia tego typu są stałe:

- jego języki to języki jego dokumentów, dlatego nigdy nie jest `scopable`: nie ma wartości dla
  kanału sprzedaży ani dla języka kanału;
- `isSearchable`, `isFilterable`, `isVariantAxis`, `displayAsSlider`, `isComparable`,
  `quickSearchable`, `isPromoRule`, `isPriceRule`, `massEditable`, `isRequired`,
  `isVisibleOnProductPage` i `scopable` pozostają `false`. Ustawienie którejkolwiek z nich jest
  odrzucane i nic nie zostaje zapisane: przy tworzeniu z `400 VALIDATION_FAILED`, z osobną
  pozycją dla każdego ustawienia; przy zmianie, gdy odmawia zapisany typ, z
  `400 CONTENT_ATTRIBUTE_CAPABILITY_LOCKED`;
- atrybut nie ma opcji;
- typu nie można zmienić ani zmienić na niego typu innego atrybutu
  (`409 ATTRIBUTE_VALUE_TYPE_LOCKED`, token `page_builder`).

Edytor atrybutu ukrywa te ustawienia dla tego typu, a lista informuje w wierszu, że są
niedostępne. Typ jest dostępny wyłącznie dla produktów.

## Listy opcji

Dla atrybutów `select` / `multiselect` / `enum` listę opcji tworzy się bezpośrednio w edytorze
atrybutu. Każda opcja ma:

| Pole | Przeznaczenie |
| --- | --- |
| `value` | Stały identyfikator — `^[a-z0-9_-]{1,200}$`, unikalny w obrębie atrybutu. Używany w adresach filtrów i zapisywany w każdym produkcie z tą wartością. |
| `label` | Etykiety w poszczególnych językach, `Record<bcp47-tag, string>`. |
| `labelDefault` | Etykieta zastępcza, gdy dla aktywnego języka nie ma wpisu w `label`. |
| `isDefault` | Opcjonalne wstępne zaznaczenie w nowych produktach. `select` / `enum` pozwalają na najwyżej jedną; `multiselect` — na dowolną liczbę. |
| `sortOrder` | Kolejność wyświetlania; remisy rozstrzyga `value` rosnąco. |

**Wartości** opcji nie można zmienić, dopóki ma je jakikolwiek produkt — operator musi najpierw
przenieść zależne wartości. **Etykiety** opcji można zmieniać w każdej chwili. Usunięcie opcji jest
odrzucane z `409 ATTRIBUTE_OPTION_IN_USE`, dopóki jakikolwiek produkt ma tę wartość.

## API publiczne

Trasy administracyjne są chronione przez `catalog:read` (lista i odczyt) i `catalog:write` (zmiany).

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/admin/catalog/attributes` | administrator | Lista atrybutów |
| `GET /api/v1/admin/catalog/attributes/by-flag?flag=isPromoRule\|isComparable\|...` | administrator | Dane do listy wyboru — wszystkie atrybuty z żądaną flagą |
| `GET /api/v1/admin/catalog/attributes/:idOrKey` | administrator | Odczyt jednego atrybutu |
| `POST /api/v1/admin/catalog/attributes` | administrator | Utworzenie atrybutu (flagi, `adminAccess` i `options[]` bezpośrednio w treści dla typów wyboru) |
| `PATCH /api/v1/admin/catalog/attributes/:key` | administrator | Zmiana etykiet i natychmiastowa zmiana `isFilterable` / `isSearchable` / `isVariantAxis` / `isPromoRule` / `isPriceRule` / `isComparable` / `isVisibleOnProductPage` / `isRequired` / `filterPosition`. Ponownie emituje `attribute.updated.v1`. |
| `GET /api/v1/admin/catalog/attributes/:idOrKey/usage` | administrator (`catalog:read`) | Co napotka usunięcie atrybutu: `{ attributeSetCount, productValueCount, productContentCount }` — zobacz [Usuwanie atrybutu](#usuwanie-atrybutu) |
| `DELETE /api/v1/admin/catalog/attributes/:idOrKey` | administrator (`catalog:write`) | Usunięcie atrybutu dowolnego typu; odrzucane z `409`, dopóki zawiera go zestaw atrybutów albo produkt ma jego wartość — zobacz [Usuwanie atrybutu](#usuwanie-atrybutu) |
| `GET /api/v1/admin/catalog/attributes/:idOrKey/options` | administrator | Lista opcji atrybutów select / enum / multiselect |
| `POST /api/v1/admin/catalog/attributes/:idOrKey/options` | administrator | Dodanie opcji |
| `PATCH /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` | administrator | Zmiana `label` / `labelDefault` / `isDefault` / `sortOrder` (wartości `value` opcji nie można zmienić) |
| `DELETE /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` | administrator | Usunięcie; odrzucane z `409 ATTRIBUTE_OPTION_IN_USE`, dopóki którykolwiek produkt ma tę wartość |

Panel filtrów korzysta z `GET /api/v1/catalog/filters` (opisanego na stronie
[katalogu](../catalog.md)) — ten endpoint wyznacza widoczne obecnie atrybuty filtrowalne w danym
kanale sprzedaży, sortuje je według `filterPosition` i liczy ich opcje wśród produktów listy, obok
której stoi panel ([Liczniki filtrów](../catalog.md#facet-counts)).

## Usuwanie atrybutu

Akcja **Usuń** jest dostępna w menu każdego wiersza listy atrybutów, niezależnie od typu. Okno
potwierdzenia najpierw odczytuje `GET …/attributes/:idOrKey/usage` i pokazuje, co blokuje usunięcie
i co zostanie usunięte razem z atrybutem:

| Licznik | Znaczenie | Skutek |
| --- | --- | --- |
| `attributeSetCount` | Zestawy atrybutów, które zawierają atrybut | Blokuje: najpierw usuń go z tych zestawów |
| `productValueCount` | Produkty z wartością tego klucza — na produkcie, jako nadpisanie w kanale sprzedaży albo na wariancie | Blokuje: najpierw wyczyść te wartości |
| `productContentCount` | Produkty z treścią atrybutu `page_builder` | Treść zostaje usunięta razem z atrybutem |

Usunięty produkt nie jest liczony i nie blokuje usunięcia. Okno i samo usunięcie korzystają z tego
samego zapytania, więc odmowa może wynikać tylko ze zmiany wprowadzonej po otwarciu okna; okno
pokazuje wtedy komunikat API.

Usunięcie kasuje definicję atrybutu, jego opcje, jego treść i ustawienia katalogu w jednej
transakcji, z jednym wpisem audytu (`catalog.attribute.delete`, którego stan „przed” podaje liczbę
usuniętych treści). Następnie emituje `attribute.updated.v1` z kluczem oraz `isSearchable` i
`isFilterable` ustawionymi na `false`, dzięki czemu indeks wyszukiwarki i cenniki przestają używać
tego klucza.

Warunki promocji, wiersze cenników i reguły feedów, które używają atrybutu, nie blokują usunięcia
ani nie są usuwane — katalog ich nie widzi. Przestają pasować do produktów: warunek promocji na tym
kluczu nie pasuje już do żadnej pozycji koszyka, wiersz cennika jest pokazywany jako nieaktywny, a
feed, którego reguła wyboru wskazuje ten klucz, przy następnym uruchomieniu zapisuje błąd
konfiguracji. Okno potwierdzenia mówi o tym jednym zdaniem. Popraw je albo usuń na ich własnych
ekranach.

**Zmiana zachowania (funkcja 172).** Nadpisanie w kanale sprzedaży albo wartość wariantu blokuje
teraz usunięcie, tak jak zawsze blokowała je wartość na produkcie; wartość na usuniętym produkcie
już go nie blokuje; usunięcie emituje teraz `attribute.updated.v1`.

## Błędy

Każda odmowa, której przyczyną jest zapisany atrybut albo jego opcje, ma własny kod i zdanie po
angielsku i po polsku, które wymienia wartości z `details`. Do zgłoszenia #624 (a dla atrybutów z
treścią Page Builder do zgłoszenia #1218) były to odpowiedzi `VALIDATION_FAILED` z angielskim
komunikatem albo tokenem maszynowym (`option_in_use: …`). Niepoprawne żądanie — klucz niepasujący
do `^[a-z][a-z0-9_]*$`, wartość opcji niepasująca do wzorca, opcje, suwak albo zablokowane
ustawienie atrybutu z treścią dla typu podanego w tym samym żądaniu — nadal daje
`400 VALIDATION_FAILED`.

| Kod | Status | Kiedy | `details` |
| --- | --- | --- | --- |
| `ATTRIBUTE_KEY_TAKEN` | 409 | Inny atrybut ma już ten klucz | `attributeKey` |
| `ATTRIBUTE_VALUE_TYPE_LOCKED` | 409 | Zmiana typu wartości, gdy produkty mają wartości atrybutu; token `page_builder`: zmiana na treść Page Builder albo z niej | `attributeKey` |
| `ATTRIBUTE_IN_USE` | 409 | Usunięcie zablokowane: atrybut jest w zestawie atrybutów (token `attribute_sets`) albo produkty mają jego wartości (token `products`) | `attributeKey`, `attributeSetCount` albo `productCount` |
| `ATTRIBUTE_OPTION_VALUE_TAKEN` | 409 | Atrybut ma już opcję o tej wartości | `attributeKey`, `value` |
| `ATTRIBUTE_DEFAULT_OPTION_TAKEN` | 409 | Druga opcja domyślna w atrybucie jednokrotnego wyboru, przy tworzeniu albo przy ustawianiu opcji jako domyślnej | `attributeKey`, `value` |
| `ATTRIBUTE_OPTIONS_NOT_SUPPORTED` | 400 | Opcja zapisywana dla atrybutu, którego typ nie przyjmuje opcji | `attributeKey`, `valueType` |
| `ATTRIBUTE_OPTION_IN_USE` | 409 | Usunięcie zablokowane: produkty mają tę opcję (token `products` z liczbą) | `attributeKey`, `value`, `productCount` |
| `ATTRIBUTE_SLIDER_NOT_SUPPORTED` | 400 | Włączenie `displayAsSlider` dla atrybutu, którego zapisany typ nie jest liczbą ani ceną | `attributeKey`, `valueType` |
| `CONTENT_ATTRIBUTE_CAPABILITY_LOCKED` | 400 | Zmiana włącza ustawienie, którego atrybut z treścią Page Builder nie może mieć | `attributeKey`, `capabilities` (połączone) |
| `NOT_FOUND` | 404 | Brak `:idOrKey` albo `:optionId` | — |

## Storefront

### Panel filtrów

Strony kategorii i wyszukiwania pokazują filtr dla każdego atrybutu `isFilterable`, który ma co
najmniej jedną wartość wśród produktów pokazywanych przez listę — w kategorii (razem z jej
podkategoriami tam, gdzie odpowiada PostgreSQL; indeks wyszukiwarki opisuje sekcja
[Liczniki filtrów](../catalog.md#facet-counts)), dla wyszukiwanego tekstu i przy filtrach wybranych
przez klienta w pozostałych atrybutach. Filtry są posortowane rosnąco według `filterPosition`, a remisy — alfabetycznie według
etykiety w danym języku. Atrybuty bez wartości na liście są pomijane (nie ma pustych filtrów), chyba
że wybrano którąś z ich wartości: wybrana wartość, którą atrybut może przyjąć, pozostaje
zaznaczona, z liczbą 0, gdy żaden produkt już jej nie ma, dzięki czemu klient może ją odznaczyć.
Opcje są uporządkowane według wartości, a liczby w porządku liczbowym.

Każda opcja pokazuje, ile produktów ma tę wartość wśród produktów pasujących do kategorii strony, jej
wyszukiwanego tekstu i wszystkich wybranych filtrów z wyjątkiem filtrów atrybutu tej opcji. Wartości
jednego atrybutu są alternatywami, więc wybranie jednej nie zmienia liczb przy pozostałych; wybranie
wartości jednego atrybutu zawęża liczby we wszystkich pozostałych atrybutach. Zakres cen też je
zawęża. Reguły opisuje strona katalogu w sekcji [Liczniki filtrów](../catalog.md#facet-counts).

### Zakładka „Parametry produktu”

Zakładka `Parametry produktu` na stronie produktu wymienia każdy atrybut spełniający oba warunki:

- produkt ma wartość tego atrybutu, **oraz**
- atrybut ma flagę `isVisibleOnProductPage = true`.

Dla wartości `select` / `multiselect` / `enum` zakładka pokazuje etykietę opcji w danym języku, a nie
surowe `value`. To pole w szczegółach produktu buduje
`CatalogQueryService.buildVisibleAttributesProjection()`.

Każdy wiersz pokazuje etykietę atrybutu i sformatowaną wartość — nigdy klucz techniczny ani surową
zapisaną wartość. Atrybut bez flagi widoczności nigdy się nie pojawia, a sama zakładka jest
pokazywana tylko wtedy, gdy co najmniej jeden atrybut spełnia warunki. Treść Page Builder nigdy
się w niej nie pojawia.

### Indeks wyszukiwarki

Zmiana `isSearchable` trafia do danych indeksowanych w Meilisearch w następnym cyklu odświeżania.
Typy tekstowe (`string` oraz etykiety opcji `select` / `multiselect` / `enum`) zasilają indeks
leksykalny i (jeśli jest włączony) semantyczny; typy liczbowe, logiczne, cenowe i daty zasilają
filtry zakresu i dokładnego dopasowania.

### Strona porównania

Wiersze na stronie porównania w storefroncie to wszystkie atrybuty z flagą `isComparable = true`, dla
których co najmniej jeden porównywany produkt ma wartość. Listę dostarcza
`CatalogQueryService.comparableAttributeKeys()`.

### Wybór wariantu

Produkty konfigurowalne mają wybór wariantu, którego osie pochodzą z atrybutów z flagą
`isVariantAxis = true` w zestawie atrybutów obecnie przypisanym do produktu.

Strona produktu pokazuje jedną grupę opcji na oś, w kolejności z zestawu atrybutów. Nic nie
jest wybrane z góry, poza wartością lub wariantem, który jest jedyny. Dopóki wybór nie jest
pełny, strona pokazuje najniższą cenę, jaką on zostawia. Opcja, której żaden wariant nie ma
razem z pozostałymi wyborami, jest przekreślona; jej wybranie cofa starszy wybór, a strona
mówi, który. Pełny wybór ma własny adres, `?variant=<sku>`, z ceną i stanem tego wariantu.
Adresu wyboru w toku, `?opt.<atrybut>=<wartość>`, wyszukiwarki nie indeksują. Odpowiedź
o produkcie (`GET /api/v1/catalog/products/:slug`) podaje osie w `variantAxes`, a każdy wariant
ma w niej swoje `values` i cenę `price`, którą płaci ten kupujący. Gdy żaden wariant produktu nie
jest kompletny i różny od pozostałych, strona zamiast tego wypisuje warianty.

Z tych samych osi korzysta zakładka **Warianty** edytora produktu. Tworzenie lub
edycja wariantu oferuje jedno pole na oś — listę opcji atrybutu dla atrybutu
jednokrotnego wyboru, *Tak* / *Nie* dla atrybutu tak/nie oraz zwykłe pole dla
atrybutu liczbowego, daty lub tekstu — a tabela wariantów pokazuje jedną kolumnę
na oś, z etykietami opcji w języku panelu. Każda oś wymaga wartości, a dwa warianty
produktu nie mogą mieć tych samych wartości. Wartość jest zapisywana w typie
atrybutu, tak jak wartości samego produktu. Gdy zestaw nie ma żadnej osi wariantu,
zakładka o tym informuje i nie oferuje wiersza tworzenia. Stanu magazynowego nie
ustawia się tutaj: przechowuje go zakładka **Magazyn**, osobno dla każdego magazynu.
Zapisany klucz, który nie jest osią — zapisany, zanim zakładka zaczęła korzystać z
osi — widnieje w kolumnie *Inne atrybuty* i zostaje zachowany przy edycji wariantu.

## Przechowywanie

Od migracji `20260723T230401_catalog_attributes_on_custom_fields.ts` atrybut jest podzielony między ogólną warstwę pól niestandardowych, należącą do
modułu `custom_fields`, a rozszerzenie należące do katalogu. Opisana wyżej postać API się nie
zmieniła — panel składa obie części z powrotem w dawną postać.

`custom_field_definitions` (należy do `custom_fields`, wiersze z `entity_type = 'product'`):

- `id uuid PK`, `key` (unikalny w obrębie typu encji), `label jsonb`, `label_default`, `value_type`
  (ogólny zestaw sześciu typów: `text` | `number` | `boolean` | `date` | `select` | `multiselect`),
  `required`, `sort_order`. Dawny zestaw ośmiu wartości `valueType` jest wyprowadzany jednoznacznie
  z typu ogólnego i opisanych niżej ustawień rozszerzenia (`enum` = `select` +
  `select_display='pill'`, `price` = `number` + `numeric_kind='price'`, …).

`custom_field_options` (należy do `custom_fields`):

- Wiersze opcji z UNIQUE `(definition_id, value)`, z `label` w poszczególnych językach,
  `label_default`, `is_default`, `sort_order`. Tabela katalogu `attribute_options` (migracja
  `20260505T060113_catalog_attribute_options_and_flags.ts`) została usunięta w migracji
  `20260723T230401_catalog_attributes_on_custom_fields.ts` po przeniesieniu wierszy tutaj.

`product_attributes` (należy do `catalog`) — **rozszerzenie** 1:1:

- `id uuid PK` (stały — identyfikatory atrybutów w API panelu przetrwały migrację),
  `custom_field_definition_id uuid NOT NULL UNIQUE` z kluczem obcym do
  `custom_field_definitions.id` ON DELETE RESTRICT.
- Flagi logiczne: `is_searchable`, `is_filterable`, `is_variant_axis`, `is_comparable`,
  `quick_searchable`, `is_promo_rule`, `is_price_rule`, `is_visible_on_product_page`,
  `display_as_slider`,
  `scopable`, `mass_editable`.
- `filter_position int NOT NULL DEFAULT 0`.
- Ustawienia prezentacji: `select_display varchar(16) NULL` (`pill` = dawne `enum`, `dropdown` =
  dawne `select`) i `numeric_kind varchar(8) NULL` (`number` | `price`).
- Powielone kolumny definicji (`key`, `label`, `label_default`, `value_type`, `is_required`) usunięto
  w migracji `20260723T230401_catalog_attributes_on_custom_fields.ts` — jedynym źródłem tych danych jest wiersz definicji.

`products.attribute_values jsonb` zawiera mapę wartości produktu z kluczem `key` atrybutu; same
wartości nigdy stamtąd nie zostały przeniesione. Wartości są zachowywane po stronie serwera nawet
wtedy, gdy atrybut przestaje należeć do zestawu przypisanego do produktu — powrót do tego zestawu
znów je pokazuje.

Wszystkie zmiany atrybutów i opcji przechodzą przez polecenia katalogu pod `/catalog/attributes` —
ogólny ekran pól niestandardowych w panelu pokazuje definicje produktu tylko do odczytu i odrzuca
zmiany z `409 CUSTOM_FIELD_HOST_MANAGED`.

## Emitowane zdarzenia

- `attribute.updated.v1` — przy utworzeniu, zmianie i usunięciu; odbiera je indeksowanie
  wyszukiwarki i jest przekazywane subskrybentom webhooków.

## Dziennik audytu

Każda zmiana atrybutu lub opcji zapisuje jeden `AuditLogEntry` ze `stateBefore` i `stateAfter`, aby
strona audytu pokazywała, kto zmienił którą flagę.

## Odbiorcy w innych modułach

Trzy metody `CatalogQueryService` to udokumentowane porty usług, przez które korzystają z katalogu
inne moduły — żaden moduł nie sięga do wnętrza katalogu:

- `comparableAttributeKeys(): string[]` — strona porównania w storefroncie.
- `promoRuleAttributeKeys(): string[]` i `getAttributeWithOptions(key)` — wybór i obsługa kryteriów
  w regułach promocji.
- `buildVisibleAttributesProjection()` — wewnętrzna, używana przez odpowiedź ze szczegółami produktu
  do zbudowania `visibleAttributes[]`.

`isPriceRule` nie ma własnej metody. Moduł `price_lists` odczytuje tę flagę przez
`catalogAttributeReadPort` — `listByFlag('isPriceRule')` zwraca atrybuty, które może wskazać linia
cennika, a pole `isPriceRule` w widoku każdego atrybutu pozwala odrzucić atrybut bez tej flagi — raz
na każdą partię wyceny, więc zmiana flagi działa przy następnej wycenie; zdarzenie
`attribute.updated.v1` dodatkowo czyści pamięć podręczną cen i oznacza na powierzchni cen produkty
wybierane przez wiersze cenników z tym atrybutem. Lista wyboru w edytorze cenników korzysta z
`GET /api/v1/admin/price-books/targets/attributes`, który zwraca tylko kwalifikujące się atrybuty z
ich wartościami.

## Zobacz też

- [Zestawy atrybutów](./attribute-sets.md) — łączenie atrybutów w schematy dla rodzin produktów
  przypisywane do produktu.
- [Katalog](../catalog.md) — moduł nadrzędny, łącznie z endpointem storefrontu
  `GET /api/v1/catalog/filters`, który korzysta z `filterPosition`.
- Indeksowanie Meilisearch w module `search`, które korzysta z flagi `isSearchable`.
- Edytor reguł promocji w module `promotions`, który korzysta z flagi `isPromoRule`.
