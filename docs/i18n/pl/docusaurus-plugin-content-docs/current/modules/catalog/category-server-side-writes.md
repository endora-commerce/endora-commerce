---
title: Zapis kategorii z kodu serwerowego
---

# Zapis kategorii z kodu serwerowego

Inny moduł, moduł nakładki (overlay) lub proces integracji (konektor PIM lub
ERP) zapisuje kategorię przez **`catalogCategoryCommandPort`** — port zapisu
agregatu kategorii, zadeklarowany jako `CatalogCategoryCommandPort` w
`@endora-commerce/contracts`. Nigdy nie zapisuje sam tabeli `categories`.
Pobieraj go przy każdym użyciu przez
`lazyPort<CatalogCategoryCommandPort>(ctx, 'catalogCategoryCommandPort')`, z
modułem `catalog` w `dependencies` manifestu modułu wywołującego.

| Metoda | Akcja w dzienniku audytu | Co tak samo robi panel administracyjny |
| --- | --- | --- |
| `create(input, options?)` | `category.create` | `POST /api/v1/admin/catalog/categories` |
| `update(id, input, options?)` | `category.update` | `PATCH /api/v1/admin/catalog/categories/:id` |
| `move(id, { parentId, position? }, options?)` | `category.update` | ten sam `PATCH` z kategorią nadrzędną i kolejnością |
| `delete(id, options?)` | `category.delete` | `DELETE /api/v1/admin/catalog/categories/:id` |
| `setCustomFieldValues(id, merge, options?)` | `category.update` | ten sam `PATCH` z samymi wartościami pól własnych |
| `setInventoryThresholds(id, { high?, medium?, low? }, options?)` | `category.inventory_thresholds.set` | wiersze kategorii w `PATCH /api/v1/admin/inventory/thresholds` |
| `setUrlKeys(id, writes, options?)` | `category.url_keys.set` | `channelUrlKeys` tego samego `PATCH`, jako integracja: zajęty klucz jest zgłaszany, a nie odrzucany |

Do odczytu kategorii — drzewa, jednej kategorii, jej przodków — służy
`catalogCategoryReadPort`.

## Jedna ścieżka zapisu

Każda metoda wykonuje to samo polecenie (Command) co punkt końcowy panelu,
zbudowane tym samym kodem, więc oba nie mogą zapisać inaczej: jeden wpis w
dzienniku audytu z tym samym stanem i to samo zdarzenie. Gdy kategoria zostanie
zmieniona lub przeniesiona albo zmienią się jej wartości pól własnych, nawigacja
kategorii w sklepie jest odświeżana, a produkty z poddrzewa kategorii są
ponownie indeksowane w wyszukiwarce — dokładnie tak jak po edycji w panelu.
Utworzona kategoria trafia do domyślnego kanału sprzedaży, jeśli nie należy do
żadnego, tak jak z panelu.

Dane wejściowe to treści żądań tych punktów końcowych, sprawdzane według tych
samych reguł; odmowy to błędy tych punktów końcowych z ich kodami:

- `422 VALIDATION_FAILED` — dane spoza reguł punktu końcowego, na przykład
  slug, który nie składa się z małych liter i cyfr połączonych łącznikami;
- `404 NOT_FOUND` — nieznana lub usunięta kategoria albo kategoria nadrzędna;
- `409 CATEGORY_SLUG_TAKEN` — slug jest już kluczem URL innej nieusuniętej
  kategorii. Od funkcji 214 slug kategorii — jej globalny klucz URL — jest
  unikalny w **całym drzewie**, a nie tylko pod jedną kategorią nadrzędną, więc
  slug, którego używa już podkategoria innej kategorii nadrzędnej, jest
  odrzucany tam, gdzie wcześniej był przyjmowany. Klucze kanału i kanału ×
  języka zapisuje się przez `setUrlKeys`; zob. *Klucze URL i przekierowania*;
- `409 CATEGORY_MOVE_CYCLE` — nowa kategoria nadrzędna jest tą samą kategorią
  lub jednym z jej potomków;
- `409 CATEGORY_TREE_BUSY` — zapis czekał 30 sekund na zakończenie importu
  pliku kategorii, przeniesienia albo innego zapisu tej samej kategorii;
- `409 CATEGORY_HAS_CHILDREN` — `delete` kategorii, która ma jeszcze
  podkategorie;
- `422 CUSTOM_FIELD_VALUE_INVALID` — wartość pola własnego odrzucona przez
  definicję pola, przy `create` i `update`.

## Kto zapisał

Wykonawcą jest ten z bieżącego kontekstu, nigdy parametr: administrator w
żądaniu panelu albo w `withSystemScopeActingFor`; wykonawca **systemowy** w
`withSystemScope` w procesie w tle, który nie zapisuje żadnego administratora.
Bez żadnego kontekstu dzierżawy (tenant) zapis jest odrzucany, zanim cokolwiek
zostanie zapisane. Port nie sprawdza uprawnień — to wywołujący pilnuje dostępu —
więc nigdy nie używaj go w trasie dostępnej dla klienta.

## Opcje

Ostatni parametr każdej metody:

- `source` — kod z małych liter nazywający integrację (`pim`, `pim.categories`,
  najwyżej 64 znaki), zapisywany w polu `callerSource` wpisu dziennika obok
  wykonawcy. To po nim rozróżnisz dwie integracje, gdy obie piszą jako system.
  Każda inna wartość jest odrzucana z `422 VALIDATION_FAILED`, zanim cokolwiek
  zostanie odczytane lub zapisane.
- `expectedVersion` — ignorowane: kategoria nie ma wersji. Wartość, która nie
  jest nieujemną liczbą całkowitą, jest jednak odrzucana z
  `422 VALIDATION_FAILED`, zanim cokolwiek zostanie odczytane lub zapisane —
  tak jak w `catalogProductCommandPort`.
- `extensions` — dane dla hooków poleceń (command hooks). Żadna akcja kategorii
  nie przyjmuje jeszcze hooków, więc każdy klucz jest odrzucany z
  `422 COMMAND_EXTENSION_UNCLAIMED`, zanim cokolwiek zostanie zapisane.

## Przenoszenie, pola własne i progi

**Przenoszenie.** `move` ustawia kategorię nadrzędną — `null` czyni kategorię
główną — oraz, jeśli podasz `position`, kolejność, według której drzewo
porządkuje rodzeństwo. To ta sama edycja dwóch pól co w panelu, więc jest
zapisywana jako `category.update`.

Przeniesienia w drzewie wykonują się po kolei: przeniesienie pod kategorię
nadrzędną — z portu, z panelu albo z importu kategorii — czeka, aż skończy się
to, które już trwa, a potem sprawdza drzewo w stanie, w jakim tamto je
zostawiło. Dwa przeniesienia naraz, A pod B i B pod A, nie mogą więc oba się
udać — drugie jest odrzucane z `409 CATEGORY_MOVE_CYCLE`. Głębokość drzewa nie
jest ograniczona.

Czekanie kończy się po 30 sekundach. Przeniesienie, które wtedy nadal czeka,
zwykle na plik kategorii z kolumną `parent_slug`, jest odrzucane z
`409 CATEGORY_TREE_BUSY`, niczego nie zapisuje i można je wysłać ponownie za
chwilę. Plik kategorii z tą kolumną, który nadal czeka na przeniesienie albo na
inny taki plik, jest odrzucany w całości z `409 CATEGORIES_IMPORT_IN_PROGRESS`.

Każdy inny zapis kategorii — `create`, `update`, `delete`, jej treść i progi
stanów magazynowych — także czeka najwyżej 30 sekund na każdy wiersz, który
trzyma inna transakcja, na przykład plik kategorii zmieniający tę samą
kategorię. Potem jest odrzucany z tym samym `409 CATEGORY_TREE_BUSY` i niczego
nie zapisuje. Zapis kluczy URL zachowuje własne, krótsze czekanie i własne
kody; zob. *Klucze URL i przekierowania*.

Import kategorii podlega tej samej zasadzie dla całego pliku: jego powiązania z
kategoriami nadrzędnymi, zastosowane razem z resztą drzewa, nie mogą tworzyć
cyklu. Plik, w którym dwie kategorie wskazują siebie nawzajem jako nadrzędne,
kategoria wskazuje samą siebie albo kategoria trafia pod jedną z własnych
podkategorii, niczego nie zapisuje, a każdy wiersz, który zamyka cykl, jest
zgłaszany z kodem `CATEGORY_MOVE_CYCLE`. Plik jest oceniany według drzewa, które
po sobie zostawia, a nie tego, od którego zaczyna.

**Pola własne.** `setCustomFieldValues` wczytuje kategorię, wywołuje Twoją
funkcję `merge` z kopią bieżących wartości i zapisuje to, co `merge` zwróci —
w jednym zapisie. Nie sprawdza wartości: wywołaj
`CustomFieldValuePort.validateAndMerge` wewnątrz `merge`, a błąd, który zgłosi,
dotrze do Ciebie bez zmian i nic nie zostanie zapisane. Jest zapisywana jako
`category.update`, tak jak edycja w panelu, więc hook polecenia na tej akcji
widzi obie. Wpis audytu podaje nazwy pól własnych, których wartość się zmieniła
(`changedCustomFields`), bez żadnej wartości.

W `update` pole `customFieldValues` jest łatką: pominięty klucz — albo klucz z
wartością `undefined` — zostaje bez zmian, a `null` czyści pole.

**Progi magazynowe.** `setInventoryThresholds` ustawia trzy progi pasm
wyświetlania stanu magazynowego kategorii. Pominięty klucz zostaje bez zmian, a
`null` usuwa własną wartość kategorii. Każda wartość to liczba całkowita albo
liczba całkowita zapisana jako tekst (`"5"`); każdy inny klucz łatki jest
pomijany. Wartość niecałkowita jest odrzucana z `422 VALIDATION_FAILED`.
Wywołanie, które niczego nie zmienia, niczego nie zapisuje w dzienniku. Ekran progów modułu Inventory zapisuje wiersze
kategorii przez tę metodę, a jego własny wpis `low_stock_threshold.update`
obejmuje już tylko progi globalne i progi produktów.

## Klucze URL {#url-keys}

`setUrlKeys(id, writes, options?)` zapisuje klucze URL kategorii tak, jak
powinna to robić integracja: nigdy nie wymusza klucza. Każdy zapis to
`{ channelId, languageCode, key }`:

- `channelId` `null` oznacza klucz globalny (slug kategorii), z
  `languageCode` `null`;
- `channelId` z `languageCode` `null` to klucz kanału, a z językiem — klucz
  kanału × języka;
- `key` `null` usuwa własny klucz kategorii w tym zakresie, więc znów
  obowiązuje tam klucz powyżej. Klucza globalnego nie można usunąć.

Klucze są normalizowane (Unicode NFC, potem małe litery) i muszą składać się z
małych liter i cyfr połączonych łącznikami, najwyżej 160 znaków. Odpowiedź to
`{ outcomes }`, po jednym wyniku na zapis w podanej kolejności, każdy z
zakresem i znormalizowanym kluczem:

- `{ written: true }` — klucz jest zapisany;
- `{ written: false, issue: { kind: "current", heldByCategoryId } }` — klucz
  ma już w tym miejscu inna nieusunięta kategoria, więc nie zostaje zapisany;
  wywołanie przechodzi do pozostałych zapisów;
- `{ written: false, issue: { kind: "limit_reached" } }` — jedno wywołanie
  rezerwuje najwyżej 1 000 nowych kluczy; zapisy ponad ten limit nie są
  wykonywane.

Każde inne odrzucenie dotyczy całego wywołania, które wtedy niczego nie
zapisuje: `404 NOT_FOUND` dla nieznanej lub usuniętej kategorii,
`422 SCOPE_INVALID` dla kanału, który nie istnieje, albo języka, którego nie
oferuje, oraz `422 VALIDATION_FAILED` dla klucza spoza gramatyki albo zakresu
podanego dwa razy. Gdy trwa import pliku kategorii z więcej niż 64 kluczami,
wywołanie, które zmienia klucz, czeka na niego do 30 sekund; potem jest
odrzucane z `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`, niczego nie zapisuje i
można je wysłać ponownie po zakończeniu importu. Wywołanie, którego wszystkie
klucze są równe zapisanym, nie czeka. Wywołanie, które czeka dłużej niż 5 sekund
na inny zapis tej samej kategorii albo klucza, który zapisuje, jest odrzucane z
`409 CATEGORY_URL_KEY_WRITE_CONTENDED`, niczego nie zapisuje i można je wysłać
ponownie za chwilę.

Wywołanie, które zmienia klucz, to jeden wpis `category.url_keys.set` z
kluczami przed i po zmianie oraz kluczami, których nie zapisano; ogłasza
`category.url_keys.updated.v1`, a gdy zmienił się klucz globalny — także
`category.updated.v1`. Wywołanie, które niczego nie zmienia, niczego nie
zapisuje w dzienniku. `update` z nowym `slug` również zmienia klucz globalny,
ale zajęty klucz odrzuca z `409 CATEGORY_SLUG_TAKEN`, zamiast go zgłaszać.

Do odczytu kluczy służy `catalogCategoryReadPort.effectiveUrlKeys(categoryIds,
channelId)`, który zwraca klucz obowiązujący każdej kategorii w każdym języku
kanału. Model kluczy opisuje strona *Klucze URL i przekierowania*.

## Czego port nie oferuje

Treści strony kategorii (ma własny ekran), importu kategorii (import zbiorczy),
przypisywania produktów do kategorii (to edycja produktu) ani kanałów sprzedaży
kategorii poza domyślnym nadawanym przy tworzeniu.
