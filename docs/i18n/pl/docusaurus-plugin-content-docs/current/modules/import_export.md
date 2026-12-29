---
title: Import / eksport
description: Import i eksport CSV do masowej edycji encji
---

# Import / eksport (`import_export`)

Import i eksport CSV do masowej edycji danych. Moduł ma własny, niewielki koder i dekoder RFC 4180
(bez nowej zależności), rejestr adapterów dla poszczególnych encji oraz **profile importu**, według
których import produktów mapuje języki źródłowe.

## API publiczne

| Metoda + ścieżka | Odbiorca | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/import-export/entities` | administrator (dowolne uprawnienie encji z tabeli poniżej) | Encje dostępne dla wywołującego, z `canExport` / `canImport` |
| `GET /api/v1/admin/export/:entity.csv` | administrator (uprawnienie eksportu encji) | Strumieniowe pobranie CSV z nagłówkami załącznika |
| `POST /api/v1/admin/import/:entity` | administrator (uprawnienie importu encji) | Zastosowanie treści `text/csv` (plik produktów, plik opinii o produktach i arkusz metadanych SEO najwyżej 10 MiB, pliki przekierowań URL i stron filtrów najwyżej 20 MiB; pozostałe encje domyślny limit serwera) |
| `GET /api/v1/admin/import-export/profiles?entity=products` | administrator (`catalog:write`) | Lista profili importu |
| `GET /api/v1/admin/import-export/profiles/:id` | administrator (`catalog:write`) | Jeden profil importu |
| `POST /api/v1/admin/import-export/profiles` | administrator (`catalog:write`) | Utworzenie profilu importu |
| `PATCH /api/v1/admin/import-export/profiles/:id` | administrator (`catalog:write`) | Zmiana profilu importu |
| `DELETE /api/v1/admin/import-export/profiles/:id` | administrator (`catalog:write`) | Usunięcie profilu importu |
| `GET /api/v1/admin/import-export/channel-targets` | administrator (`catalog:write`) | Kanały, do których profil może zapisywać: tylko identyfikator, kod, nazwa w każdym języku i języki |

## Obsługiwane encje

Każda encja wymaga uprawnienia, które chroni te same dane na trasach modułu będącego ich
właścicielem, więc centrum nie otwiera niczego, czego rola nie może już zobaczyć tam. Aby w ogóle
wejść do centrum, trzeba mieć co najmniej jedno z tych uprawnień; wywołujący widzi tylko encje,
do których ma uprawnienie.

| Encja | Eksport | Import | Uprawnienie eksportu | Uprawnienie importu | Uwagi |
| --- | --- | --- | --- | --- | --- |
| `products` | ✓ | ✓ | `catalog:read` | `catalog:write` | Kolumny globalne, kanału oraz kanału i języka; import wymaga profilu i zapisuje produkty pojedynczo; `type` produktu nie można zmienić po utworzeniu |
| `categories` | ✓ | ✓ | `catalog:read` | `catalog:write` | Wiersze dopasowywane po `id`, a bez niego po `slug`; klucze URL dla każdego kanału sprzedaży i języka; kategorie nadrzędne są wskazywane przez `parent_slug`; wiersze kategorii nadrzędnych muszą występować przed podrzędnymi |
| `stock` | ✓ | ✓ | `inventory:read` | `inventory:write` | Operatorzy zmieniają tylko `on_hand`; rezerwacje są tylko do odczytu. `variant_id` nadaje wariantowi własny stan, a produkt liczy odtąd stan osobno dla każdego wariantu (zobacz *Stan produktu z wariantami* w dokumentacji modułu magazynu); raport wymienia każdy taki produkt. Każdy wiersz, który da się zapisać, jest zapisywany; wiersz z nieznanym SKU, błędnym `variant_id`, nieczytelną ilością albo magazynem, który nie może go przyjąć, trafia do raportu, a pozostałe zostają zapisane ([niżej](#the-stock-file)). Eksport zawiera ilości, które się liczą: ilość produktu, dopóki warianty dzielą jego stan, a ilości wariantów, gdy każdy ma własny. Pozostałe ilości są pominięte, a nie utracone |
| `customers` | ✓ | — | `customers:read` | — | Import celowo nieobsługiwany — masowe tworzenie kont wymaga historii haseł, której nie da się przekazać w pliku CSV |
| `orders` | ✓ | — | `orders:read` | — | Zamówienia powstają w procesie checkoutu; import historycznych zamówień ominąłby stany magazynowe, płatności i limity kredytowe |
| `url-redirects` | ✓ | ✓ | `url_redirects:read` | `url_redirects:write` | Dostępna, gdy `url_redirects` jest włączony; najpierw sprawdzenie, a odrzucony wiersz nie zatrzymuje pozostałych (niżej) |
| `product-reviews` | ✓ | ✓ | `product_reviews:read` | `product_reviews:import` | Dostępna, gdy `product_reviews` jest włączony; najpierw sprawdzenie, a odrzucony wiersz nie zatrzymuje pozostałych (niżej) |
| `filter-landing-pages` | ✓ | ✓ | `filter_landing_pages:read` | `filter_landing_pages:write` | Dostępna, gdy `filter_landing_pages` jest włączony; najpierw sprawdzenie, a odrzucony wiersz nie zatrzymuje pozostałych (niżej) |
| `seo-meta` | ✓ | ✓ | `catalog:write` | `catalog:write` | Metadane SEO kategorii i stron CMS. Dostępna, gdy `seo` jest włączony; odrzucony wiersz nie zatrzymuje pozostałych ([niżej](#arkusz-metadanych-seo)) |

Import encji, którą można tylko eksportować, daje odpowiedź `405 IMPORT_NOT_SUPPORTED` z
`details.entity`, a operator czyta komunikat we własnym języku. Uprawnienie jest sprawdzane
najpierw, więc wywołujący, który w ogóle nie może korzystać z encji, dostaje odmowę `403`. Do
zgłoszenia #644 kodem odpowiedzi był `405 VALIDATION_FAILED`.

Przedstawiciel handlowy eksportuje tylko klientów i zamówienia organizacji, do których sięga —
przypisanych do niego i każdej organizacji, do której nie jest przypisany żaden przedstawiciel —
te same wiersze, które widzi na listach klientów i zamówień.

Arkusz klientów ma kolumny `email`, `organization_name`, `first_name`, `last_name`,
`organization_role_name`, `organization_role_kind`, `email_verified_at` i `last_login_at`.
`organization_role_name` to nazwa roli, którą konto ma w swojej organizacji (angielska etykieta
dla ról predefiniowanych *Administrator* i *Member*, własna nazwa roli niestandardowej).
`organization_role_kind` przyjmuje wartość `administrator`, `member` lub `custom`. Zastępują one
kolumnę `role` (`organization_admin` / `regular_user`) z wcześniejszych wersji.

### Plik stanów magazynowych {#the-stock-file}

Eksport ma kolumny `product_sku`, `variant_id`, `on_hand`, `reserved` i `warehouse_code`, po
jednym wierszu na produkt albo wariant i magazyn. `warehouse_code` to kod magazynu, także
domyślnego, więc wczytany z powrotem plik zapisuje każdą ilość tam, skąd pochodzi: niczego nie
zmienia, nie wysyła wiadomości o niskim stanie ani o ponownej dostępności i nie dodaje wpisu do
dziennika audytu. `warehouse_code` dodano na końcu, więc odczyt pierwszych czterech kolumn według
pozycji nadal je znajduje.

Import wymaga kolumn `product_sku`, `variant_id` i `on_hand`; `reserved` jest pomijana. Każdy
wiersz jest sprawdzany osobno, a te, które przejdą, są zapisywane:

- `warehouse_code` wskazuje magazyn wiersza. Kod, którego nie ma żaden magazyn, jest odrzucany
  (`unknown_warehouse`). Pusta komórka oznacza magazyn domyślny.
- Wiersz dla wyłączonego magazynu jest przyjmowany, gdy jego ilość jest równa ilości zapisanej w
  tym magazynie, i niczego nie zmienia; każda inna ilość jest odrzucana (`inactive_warehouse`).
  Gdy magazyn nie ma stanu danego produktu lub wariantu, przyjmowane jest 0 i żaden stan nie
  zostaje dodany; każda inna ilość jest odrzucana. Aby zmienić stan wyłączonego magazynu, najpierw
  go włącz.
- Plik **bez** kolumny `warehouse_code` zachowuje dotychczasowe znaczenie: każdy wiersz trafia do
  magazynu domyślnego.
- Dwa wiersze dla tego samego produktu, wariantu i magazynu są oba odrzucane, bo tylko autor pliku
  wie, który z nich jest właściwy. W pliku bez `warehouse_code` raport mówi o tym wprost
  (`repeated_stock_row_no_warehouse`): dodaj tę kolumnę albo zostaw jeden wiersz. Do zgłoszenia
  #3792 późniejszy wiersz zastępował wcześniejszy.
- Plik wyeksportowany, zanim ta kolumna istniała, nie wskazuje magazynu, więc jego wiersze nadal
  trafiają do magazynu domyślnego, z jakiegokolwiek magazynu je wyeksportowano. Zamiast wczytywać
  taki plik z powrotem, wyeksportuj stany jeszcze raz.
- Wiersz bez `variant_id` dla produktu, który liczy stan osobno dla każdego wariantu, jest
  odrzucany (`stock_kept_per_variant`): własna ilość produktu nie liczy się do żadnej sumy. Podaj
  zamiast niej ilość każdego wariantu.

## Otwieranie pliku z eksportu w arkuszu kalkulacyjnym {#open-in-a-spreadsheet}

Każdy plik z eksportu jest w UTF-8, zaczyna się znacznikiem kolejności bajtów UTF-8 (BOM), a komórki
rozdziela przecinkami. Znacznik mówi arkuszowi, że litery są zapisane w UTF-8, więc `ą` i `ż`
pozostają bez zmian. Import przyjmuje plik ze znacznikiem i bez niego. Program, który sam czyta
eksport, musi pominąć znacznik (U+FEFF) przed nazwą pierwszej kolumny.

Excel w języku polskim, jak i w innych językach z przecinkiem dziesiętnym, oczekuje średników. Po
dwukrotnym kliknięciu może więc pokazać cały wiersz w jednej kolumnie. Otwórz wtedy plik z pustego
skoroszytu: **Dane → Z pliku tekstowego/CSV**, wybierz plik, **Pochodzenie pliku: 65001: Unicode
(UTF-8)** i **Ogranicznik: Przecinek**. W LibreOffice Calc wybierz **Unicode (UTF-8)** i przecinek
w oknie, które pojawia się przy otwieraniu pliku. W obu programach ustaw kolumny z kodami, na przykład
SKU, jako tekst, inaczej arkusz może usunąć zera z początku.

Pozostałe pliki CSV pobierane w panelu też zaczynają się tym znacznikiem i rozdzielają komórki
przecinkami: zamówienia, zwroty, kody kuponów, subskrybenci newslettera, wpisy formularzy, problemy
z przebiegu feedu produktowego i raport z testu przekierowań. Plik feedu produktowego nie ma
znacznika, bo czyta go kanał sprzedaży.

Plik zapisany z takiego Excela ze średnikami też da się zaimportować: zobacz *Kolumny*
w sekcji *Import produktów*.

## Jak działa import (każda encja poza produktami, przekierowaniami URL, opiniami o produktach, stronami filtrów i arkuszem metadanych SEO)

Import działa w jednej transakcji. Jeśli którykolwiek wiersz nie przejdzie walidacji, cała paczka
jest wycofywana, a odpowiedź podaje błędy według numerów wierszy (wiersz nagłówka to wiersz 1),
tak jak pokazują je arkusze kalkulacyjne. Dzięki temu ponowne wgranie poprawionego pliku daje
przewidywalny wynik.

Wyjątkiem jest plik `stock`: każdy wiersz, który da się zapisać, jest zapisywany, duży plik częściami, a
odpowiedź wymienia pozostałe po numerach wierszy, więc jeden błędny wiersz nie wstrzymuje aktualizacji stanów.

Po imporcie ekran mówi, co się stało: plik zaimportowano, zaimportowano go z ostrzeżeniami,
zaimportowano go, ale część wierszy lub komórek odrzucono, plik nie miał wierszy z danymi albo import wycofano.
Pod spodem wymienia odrzucone wiersze, odrzucone komórki (`fieldErrors`) i ostrzeżenia, każde z tym
samym numerem wiersza. Odrzucona komórka, na przykład klucz URL kategorii używany przez inną
kategorię, nie zatrzymuje reszty wiersza. Ostrzeżenie, na przykład klucz URL, który jest też starym
adresem przekierowania URL, niczego nie odrzuca.

## Plik odrzucony w całości {#refused-files}

Plik może zostać odrzucony, zanim system odczyta którykolwiek wiersz. Nic nie jest wtedy importowane, a
ekran importu podaje powód w języku operatora. W API odpowiedzią jest `400 VALIDATION_FAILED`; pola
`message` i `issue` są po angielsku, a każdy wpis w `details` ma `code`:

| `code` | Znaczenie | Dodatkowo we wpisie |
| --- | --- | --- |
| `empty_file` | Plik jest pusty | |
| `missing_column` | Brakuje wymaganej kolumny; jeden wpis na kolumnę | `column` |
| `unknown_column` | Przekierowania URL, opinie o produktach, strony filtrów, metadane SEO: kolumna, której format pliku nie zna; jeden wpis na kolumnę | `column` |
| `duplicate_column` | Ta sama kolumna dwa razy; jeden wpis na kolumnę. Kolumna bez nazwy ma puste `column` | `column` |
| `too_many_rows` | Pliki produktów, przekierowania URL, opinie o produktach, strony filtrów, metadane SEO: więcej wierszy, niż może mieć jeden plik | `rows`, `max` |
| `verified_not_accepted` | Opinie o produktach: kolumna `verified` | |
| `not_utf8` | Plik nie jest w UTF-8 | `row` |

Pozostałe błędy nagłówka w pliku produktów (nieznana kolumna, kanał lub język) nie mają `code`: ekran
pokazuje ich angielski tekst po przetłumaczonym zdaniu.

Adres `/import-export#<encja>`, na przykład `/import-export#url-redirects`, otwiera ekran przy karcie tej
encji. Korzystają z niego *Importuj plik* na liście importów przekierowań, ekran SEO i lista produktów.

## Plik kategorii

| Kolumna | Eksport | Import | Znaczenie |
| --- | --- | --- | --- |
| `id` | zawsze, jako pierwsza | opcjonalna | Wiersz z `id` jest dopasowywany po nim, a `id` musi wskazywać istniejącą kategorię (nieznane `id` to błąd wiersza). Wiersz bez `id` jest dopasowywany po `slug`. |
| `slug` | tak | wymagana albo `urlKey` | **Globalny klucz URL** kategorii. W wierszu z `id` inna wartość zmienia globalny klucz. Jest porównywany po normalizacji (Unicode NFC, małe litery), więc `Buty` wskazuje kategorię `buty`. |
| `urlKey` | — | alias `slug` | Plik zawierający jednocześnie `slug` i `urlKey` jest odrzucany w całości. |
| `parent_slug` | tak | wymagana | Globalny klucz kategorii nadrzędnej; pusta wartość oznacza kategorię główną. |
| `sort_order`, `name_en`, `is_active` | tak | jak dotąd | — |
| `urlKey@<channel code>` | po jednej dla każdego kanału sprzedaży | opcjonalna | Klucz **kanału**, na przykład `urlKey@pl_retail`. |
| `urlKey@<channel code>/<language>` | po jednej dla każdego języka kanału | opcjonalna | Klucz **kanału i języka**, na przykład `urlKey@pl_retail/en-US`. |

Eksport podaje kolumny kluczy w kolejności kodów kanałów: kolumna kanału, a po niej kolumny jego
języków. Komórka zawiera własny klucz kategorii w danym zakresie i jest pusta tam, gdzie kategoria
dziedziczy, więc import niezmienionego pliku z eksportu nie zapisuje żadnego klucza i niczego nie
zmienia. Kody kanałów i języki w nagłówku są porównywane bez względu na wielkość liter.

| Komórka klucza | Skutek |
| --- | --- |
| klucz | Ustawia klucz, zapisany małymi literami: słowa z małych liter połączone łącznikami, najwyżej 160 znaków. |
| `INHERIT` (dokładnie, cała komórka) | Usuwa własny klucz; zakres znów używa klucza poziomu wyżej. |
| pusta | Bez zmian. |
| `NULL` | Błąd wiersza: klucz nigdy nie jest pusty. |

| Co | Wynik |
| --- | --- |
| Nieznany kod kanału, język, którego kanał nie oferuje, ten sam zakres podany dwa razy, `slug` razem z `urlKey` | Cały plik jest odrzucany (`400 VALIDATION_FAILED`); nic nie zostaje zaimportowane. |
| Nieznane `id` lub `parent_slug`; `NULL` albo niepoprawny klucz w komórce klucza; `slug`, który nie jest poprawnym kluczem; nowa kategoria z globalnym kluczem, który ma już inna kategoria (`CATEGORY_SLUG_TAKEN`) | Błąd wiersza: plik niczego nie zapisuje. |
| Klucz kanału lub kanału i języka, który ma już inna kategoria (`CATEGORY_URL_KEY_TAKEN`); zmiana globalnego klucza na klucz, który ma już inna kategoria (`CATEGORY_SLUG_TAKEN`); każdy nowy klucz ponad 1 000. w pliku (`limit_reached`) | Odrzucona komórka w `fieldErrors`: ten klucz nie zostaje zapisany, a reszta wiersza i pliku zostaje zaimportowana. |

Nowe kategorie powstają, zanim zostaną zastosowane zmiany kluczy z pliku, więc nowa kategoria nie
może przejąć globalnego klucza, który zwalnia zmiana w tym samym pliku. Taką zmianę zaimportuj jako
dwa pliki.

**Duży plik zajmuje klucze kategorii na czas importu.** Plik, który zapisuje więcej niż 64 klucze,
rezerwuje wszystkie klucze URL kategorii na cały czas importu, zamiast po jednym kluczu. W tym czasie
każdy zapis, który zmienia klucz kategorii, czeka na niego do 30 sekund: zapis edytora kategorii
zmieniający klucz URL albo klucz kanału, utworzenie lub usunięcie kategorii, nowy klucz zapisywany
przez integrację i mniejszy plik kategorii. Zapis, który nie zmienia żadnego klucza, na przykład nowa
nazwa, nie czeka. Zapis, który po 30 sekundach nadal czeka, jest odrzucany z
`409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` i niczego nie zapisuje; panel informuje, że trwa import
pliku kategorii, a zapis można powtórzyć po jego zakończeniu. Mniejszy plik, który po 30 sekundach
nadal czeka, jest odrzucany w całości z `409 CATEGORIES_IMPORT_IN_PROGRESS`: nic nie zostaje
zaimportowane i nie ma raportu.

Duży plik również czeka, do 30 sekund, na inny duży plik albo na zapis zmian kluczy. Duży plik, który
w tym czasie nie może się rozpocząć, jest odrzucany w całości z `409 CATEGORIES_IMPORT_IN_PROGRESS`:
nic nie zostaje zaimportowane i nie ma raportu, jak przy każdym innym odrzuceniu całego pliku.
Zaimportuj go ponownie za chwilę, a duże pliki kategorii importuj po jednym.

Plik z kolumną `parent_slug`, niezależnie od wielkości, czeka tak samo na inny taki plik albo na
kategorię, która jest właśnie przenoszona, i po 30 sekundach jest odrzucany z tym samym kodem. Podczas
jego importu nie można przenieść kategorii: przeniesienie czeka do 30 sekund, a potem jest odrzucane z
`409 CATEGORY_TREE_BUSY` i nic nie zostaje zmienione. Każdy inny zapis kategorii, którą plik zmienia,
czeka tak samo długo i jest odrzucany z tym samym kodem.

Plik, który zmienia klucze kategorii, gdy trwa inny zapis tej kategorii albo tego samego klucza,
czeka na niego do 5 sekund. Plik, który nadal czeka, jest odrzucany w całości z
`409 CATEGORY_URL_KEY_WRITE_CONTENDED`: nic nie zostaje zaimportowane i nie ma raportu. Zaimportuj go
ponownie za chwilę.

Import jest jedną zmianą zapisaną w dzienniku audytu (`catalog.categories.import`); jej wpis liczy
zapisane i odrzucone klucze. Każda istniejąca kategoria, której zmieniły się klucze, nazwa, kategoria
nadrzędna, kolejność lub widoczność, jest ogłaszana raz, tak jak po zapisie w edytorze kategorii, więc
sklep, menu, indeks wyszukiwarki i mapy witryny przejmują zmianę. Każda kategoria utworzona z pliku
jest też ogłaszana raz. Wiersz, który powtarza to, co kategoria już ma, niczego nie ogłasza.

## Import przekierowań URL

Plik i jego wiersze opisuje strona modułu *Przekierowania URL*. Dwie rzeczy różnią się
tu od pozostałych encji. Ekran zawsze najpierw sprawdza plik
(`POST /api/v1/admin/import/url-redirects?dryRun=true`) i pokazuje raport, zanim *Zastosuj* wyśle
ten sam plik ponownie; *Kieruj łańcuchy na stronę docelową* wysyła z oboma `flattenChains=true`, a
nazwa pliku trafia jako `fileName`. Poza tym odrzucony wiersz nie zatrzymuje importu:
`url_redirects` stosuje przyjęte wiersze jako jedną zmianę, więc `errors` w raporcie pozostaje
puste, a odpowiedź zawiera `summary` (utworzone, zmienione, bez zmian, usunięte, pominięte,
odrzucone), `rows` (każdy wiersz, który nie jest zwykłym utworzeniem, po numerze wiersza, z kodem,
szczegółami i zdaniem, a każde ostrzeżenie z kodem i zdaniem w `warningMessages` — zdania w języku,
w którym odpowiadane jest żądanie, kody takie same w każdym języku), `rowsTruncated` ponad 5 000
wymienionych wierszy oraz `importId` dla
zastosowanego pliku, który cofa się na ekranie *Importy* przekierowań URL. Eksport przyjmuje filtry
listy reguł `channelId`, `languageCode`, `origin` i `enabled`, a liczbę pominiętych reguł podaje w
nagłówku `X-Export-Omitted-Not-Visible`.

## Import opinii o produktach

Kolumny opisuje strona *Import i eksport opinii* modułu *Opinie o produktach*. Ekran najpierw sprawdza
plik (`POST /api/v1/admin/import/product-reviews?dryRun=true`), a *Zastosuj* wysyła ten sam plik
ponownie. Odrzucony wiersz nie zatrzymuje importu: `errors` w raporcie pozostaje puste, a odpowiedź
zawiera `summary` (`created`, `unchanged` dla opinii zaimportowanych wcześniej, `refused`), `rows`
(pierwszych 5 000 odrzuconych wierszy po numerze wiersza, każdy z kodem i zdaniem w języku, w którym
odpowiadane jest żądanie) oraz `rowsTruncated` powyżej tej liczby.

Opinie są zapisywane partiami po 500 wierszy. Gdy import się przerwie, zapisane już partie zostają, a
ponowne wysłanie tego samego pliku dodaje tylko brakujące opinie.

## Import stron filtrów

Plik opisuje strona modułu *Strony filtrów*. Działa jak import przekierowań URL: najpierw
sprawdzenie (`POST /api/v1/admin/import/filter-landing-pages?dryRun=true`), potem zastosowanie bez
odrzuconych wierszy, z takim samym raportem. Nie ma opcji, `rowsTruncated` liczy wiersze ponad 1 000
wymienionych, a `importId` wskazuje wpis audytu zastosowanego pliku; importu nie można cofnąć w całości.
Eksport przyjmuje filtry `salesChannelId`, `categoryId` i `isActive`.

## Arkusz metadanych SEO

`GET /api/v1/admin/export/seo-meta.csv` i `POST /api/v1/admin/import/seo-meta` przenoszą nadpisania SEO
kategorii i stron CMS, po jednym wierszu na stronę i język. Produktów tu nie ma: ich metadane SEO są w
pliku produktów ([Kolumny SEO](#seo-columns)). Centrum importu i eksportu sprawdza i stosuje ten plik w
dwóch krokach ([W panelu](#sheet-in-the-admin)); przez API wyślij go najpierw z `?dryRun=true`.

| Kolumna | Import | Znaczenie |
| --- | --- | --- |
| `entity_type` | wymagana | `category` albo `cms_page` |
| `id` | opcjonalna | Identyfikator strony. Gdy jest podany, wiersz jest dopasowywany po nim, a `key` jest tylko porównywany |
| `key` | wymagana bez `id` | Globalny klucz URL kategorii albo własny slug strony CMS (nie jego tłumaczenie). Klucz kategorii jest porównywany po normalizacji (Unicode NFC, małe litery) |
| `language` | wymagana | Język nadpisania, na przykład `pl-PL`. Istniejące nadpisanie jest znajdowane bez względu na wielkość liter w zapisie języka |
| `title`, `ogTitle` | opcjonalna | Najwyżej 160 znaków |
| `description`, `ogDescription` | opcjonalna | Najwyżej 400 znaków |
| `ogImageUrl` | opcjonalna | Adres `http(s)` bez nazwy użytkownika i hasła albo ścieżka zaczynająca się od jednego `/`; najwyżej 2 048 znaków |
| `robots` | opcjonalna | `INDEX, FOLLOW`, `NOINDEX, FOLLOW`, `INDEX, NOFOLLOW` albo `NOINDEX, NOFOLLOW`, dowolną wielkością liter; eksport zapisuje wielkimi |
| `canonical` | opcjonalna | `self` (sama strona), strona jako `<typ>:<id>`, gdzie typ to `product`, `category` albo `cms_page`, lub ścieżka sklepu z prefiksem języka, na przykład `/en/c/drills`; najwyżej 2 048 znaków |

Kolumna, której nie ma w pliku, pozostaje bez zmian. Nieznana kolumna, brak wymaganej albo ta sama
kolumna podana dwa razy powodują odrzucenie całego pliku, z jednym wpisem
`{ path: 'header', issue, code, column }` na kolumnę; `code` to `unknown_column`, `missing_column` albo
`duplicate_column`. Tak samo odrzucany jest plik większy niż 10 MiB, plik dłuższy niż 50 000 wierszy i
plik, który nie jest w UTF-8.

| Komórka kolumny z wartością | Znaczenie |
| --- | --- |
| pusta | Bez zmian. |
| `INHERIT` | Usuń wartość, więc obowiązuje własna wartość strony. Wiersz, po którym w nadpisaniu nie zostaje żadna wartość, usuwa nadpisanie. |
| `NULL` | Odrzucona (`not_emptyable`): kategoria i strona CMS nie mają celowo pustej wartości. |
| `\NULL`, `\INHERIT` | Teksty `NULL` i `INHERIT`. |
| cokolwiek innego | Wartość. Ochrona przed formułami działa jak w pliku produktów. |

**Nieaktywne kategorie są przyjmowane**, więc migracja może ustawić ich SEO, zanim trafią do sklepu.
Edytor SEO nie otwiera nieaktywnej kategorii: do czasu jej aktywacji nadpisania można zobaczyć i
zmienić przez eksport, arkusz albo cofnięcie importu.

**Odrzucony wiersz lub komórka nie zatrzymuje reszty.** Raport mówi, co stało się z każdym wierszem:

```json
{
  "data": {
    "dryRun": true,
    "imported": 1180,
    "outcomes": { "created": 400, "updated": 780, "removed": 0, "unchanged": 312, "refused": 2 },
    "importId": null,
    "errors": [{ "rowNumber": 14, "reason": "not_found", "code": "not_found" }],
    "fieldErrors": [{ "rowNumber": 22, "column": "ogImageUrl", "code": "unsafe_url" }],
    "warnings": [{ "kind": "language_not_offered", "language": "de-DE", "rows": 12 }]
  }
}
```

`imported` to razem utworzone, zmienione i usunięte. `importId` wskazuje zastosowany import, a przy
sprawdzeniu lub gdy nic się nie zmieniło, ma wartość `null`. Kody odrzuconych wierszy:

| Kod | Znaczenie |
| --- | --- |
| `missing_identity` | Wiersz nie ma ani `id`, ani `key`. |
| `not_found` | Żadna strona tego typu nie ma takiego identyfikatora ani klucza. |
| `ambiguous_key` | Kilka stron CMS ma ten slug; podaj `id`. |
| `ambiguous_language` | Strona ma nadpisania w kilku pisowniach tego języka; użyj dokładnie jednej z nich. |
| `invalid_entity_type`, `invalid_language` | Kolumna nie przyjmuje takiej wartości. |
| `product_in_products_file` | Wiersz `product`: użyj pliku produktów. |
| `DUPLICATE_IN_FILE` | Dwa wiersze wskazują tę samą stronę i język; oba są odrzucane. |

Odrzucona komórka ma kod `too_long`, `unsafe_url`, `not_emptyable` albo [kod dyrektywy](#directive-cells), a pozostałe komórki wiersza są
zapisywane. Ostrzeżenia niczego nie odrzucają: `seo_display_length` jak w pliku produktów,
`language_not_offered` (żaden kanał sprzedaży nie oferuje tego języka) i `key_differs { rowNumber }`
(`key` wskazuje inną stronę niż `id`, które zostało użyte). Raport wymienia najwyżej 1 000 odrzuconych
wierszy i 1 000 odrzuconych komórek; gdy jest ich więcej, `truncated` podaje pełne liczby.

Zastosowany plik to jedna zmiana w dzienniku audytu, a `?fileName=` nazywa ją na liście ostatnich
importów, gdzie można ją cofnąć: zobacz *Cofanie importu* na stronie modułu SEO.

Eksport zapisuje jeden wiersz na nadpisanie, według typu strony, klucza i języka,
i nie zawiera nadpisań usuniętych stron. Import
niezmienionego pliku z eksportu niczego nie zmienia.

#### Metadane SEO kategorii i stron CMS z Magento 2 {#seo-sheet-from-magento}

| Magento 2 | Kolumna |
| --- | --- |
| `url_key` kategorii przy `store_id = 0` | `key`; bezpieczniejsze po imporcie kategorii jest `id` kategorii w tym systemie. Własny `url_key` widoku sklepu nie identyfikuje kategorii |
| `cms_page.identifier` | `key`, jeśli strona ma tutaj ten sam slug |
| język widoku sklepu, `general/locale/code` w `core_config_data` | `language`, z łącznikiem: `pl-PL`, nie `pl_PL` |
| `meta_title` | `title` |
| `meta_description` | `description` |

Nadpisanie kategorii lub strony CMS należy do języka, a nie do kanału sprzedaży. Gdy dwa widoki sklepu
mają ten sam język, weź wartości jednego z nich: dwa wiersze tej samej strony i tego samego języka
zostaną odrzucone. Uruchom zapytania raz na widok sklepu (MySQL 8), z jego `store_id` i językiem:

```sql
SELECT 'category' AS entity_type,
       k.value AS `key`,
       'pl-PL' AS language,
       COALESCE(t.value, t0.value, '') AS title,
       COALESCE(d.value, d0.value, '') AS description
FROM catalog_category_entity e
JOIN catalog_category_entity_varchar k ON k.entity_id = e.entity_id AND k.store_id = 0
  AND k.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'url_key')
LEFT JOIN catalog_category_entity_varchar t ON t.entity_id = e.entity_id AND t.store_id = :store_id
  AND t.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'meta_title')
LEFT JOIN catalog_category_entity_text d ON d.entity_id = e.entity_id AND d.store_id = :store_id
  AND d.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'meta_description')
LEFT JOIN catalog_category_entity_varchar t0 ON t0.entity_id = e.entity_id AND t0.store_id = 0
  AND t0.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'meta_title')
LEFT JOIN catalog_category_entity_text d0 ON d0.entity_id = e.entity_id AND d0.store_id = 0
  AND d0.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_category' AND a.attribute_code = 'meta_description')
WHERE COALESCE(t.value, t0.value, d.value, d0.value) IS NOT NULL;
```

```sql
SELECT 'cms_page' AS entity_type,
       p.identifier AS `key`,
       'pl-PL' AS language,
       COALESCE(p.meta_title, '') AS title,
       COALESCE(p.meta_description, '') AS description
FROM (
  SELECT c.*, ROW_NUMBER() OVER (
    PARTITION BY c.identifier ORDER BY c.is_active DESC, s.store_id DESC, c.page_id) AS place
  FROM cms_page c
  JOIN cms_page_store s ON s.page_id = c.page_id AND s.store_id IN (0, :store_id)
) p
WHERE p.place = 1 AND COALESCE(p.meta_title, p.meta_description) IS NOT NULL;
```

Kategoria bez własnej wartości w widoku sklepu dostaje wartość domyślną (`store_id = 0`), tak jak pokazuje
ją Magento. Gdy strona sklepu i strona dla wszystkich widoków mają ten sam identyfikator, zapytanie bierze
stronę sklepu.

Obowiązuje też to, czego wymaga [zapytanie o produkty](#seo-products-from-magento): `COALESCE`, UTF-8
i, w Adobe Commerce, `row_id`.

### Komórki dyrektywy dla robotów i strony kanonicznej {#directive-cells}

Kolumny `robots` i `canonical` w tym pliku oraz `seo:robots` i `seo:canonical` w pliku produktów zawierają
dwa ustawienia opisane w sekcji
*Dyrektywa dla robotów i strona kanoniczna pojedynczej strony* na stronie modułu SEO. Ich komórki
są sprawdzane tak samo w sprawdzeniu bez zapisu i przy zapisie:

| Kod | Znaczenie |
| --- | --- |
| `invalid_robots` | Wartość inna niż cztery wartości robots. |
| `canonical_malformed` | Ani `self`, ani strona jako `<typ>:<id>`, ani ścieżka. Pełny adres, na przykład `https://…`, też jest odrzucany. |
| `canonical_unsafe_path` | Ścieżka, która mogłaby prowadzić poza sklep albo nie jest zwykłą ścieżką. |
| `canonical_has_query` | Ścieżka zawiera `?` albo `#`. |
| `canonical_protected_path` | Ścieżka jest zarezerwowana przez system. |
| `canonical_too_long` | Ponad 2 048 znaków. |
| `canonical_target_self` | Strona wskazuje siebie swoim id; użyj `self`. |
| `canonical_target_missing` | Taka strona nie istnieje albo produkt jest zarchiwizowany. |

Ścieżka jest zapisywana tak, jak ją podano, i nigdy nie jest zamieniana na stronę, do której prowadzi; to,
czy strona kanoniczna obowiązuje, pokazuje edytor SEO, a nie raport. Wyeksportowana komórka, której strona
została od tego czasu usunięta albo której produkt zarchiwizowano, jest przy ponownym imporcie odrzucana z kodem `canonical_target_missing`.
Zapisana wartość zostaje; aby ją zmienić, wpisz `INHERIT` albo inną stronę.

### W panelu {#sheet-in-the-admin}

Karta *Metadane SEO*, dostępna przy włączonym `seo` dla administratora z uprawnieniem
`catalog:write`, importuje arkusz w dwóch krokach, tak jak import produktów.

1. Wybierz **Sprawdź CSV** i wskaż plik. Ekran wysyła jego bajty bez zmian, z `?dryRun=true` i nazwą
   pliku jako `fileName`; nic nie jest zapisywane. Odrzucony plik jest opisany z powodem: kolumny
   nagłówka z nazwy albo, dla pliku, który nie jest w UTF-8, numer wiersza i wskazówka — zapisz go
   jako „CSV UTF-8” i wgraj ponownie.
2. Przeczytaj raport pod nagłówkiem z nazwą sprawdzonego pliku: nadpisania do utworzenia, zmiany i
   usunięcia, te bez zmian oraz odrzucone wiersze; odrzucone wiersze z numerem i powodem; odrzucone
   komórki; oraz ostrzeżenia.
3. Wybierz **Zastosuj import**, aby wysłać ten sam plik naprawdę, albo **Porzuć sprawdzenie**.
   Odrzucone wiersze i komórki są pomijane, więc późniejsze wgranie samych poprawionych odrzuconych
   wierszy jest bezpieczne.

Po zastosowaniu, które cokolwiek zmieniło, odnośnik *Cofnięcie jest dostępne na ekranie SEO*
otwiera sekcję **Ostatnie importy** na ekranie SEO, gdzie cały import można cofnąć. Zastosowanie,
które niczego nie zmieniło, mówi o tym i nie ma czego cofać. **Eksportuj CSV** pobiera arkusz jako
jeden plik; nie ma wyboru kolumn.

## Import produktów

### Profile importu

Import produktów zawsze korzysta z **profilu importu**:
`POST /api/v1/admin/import/products?profileId=<uuid>`. Bez profilu odpowiedź to
`422 IMPORT_PROFILE_REQUIRED`; nieznany identyfikator to `404 IMPORT_PROFILE_NOT_FOUND`.

Profil określa:

- `sourceLanguageForGlobal` — język pliku, którego wartości stają się wartością **globalną**
  (na przykład `en_US`), albo `null`, gdy żaden język nie zapisuje wartości globalnej;
- `localeMapping` — dla każdego języka źródłowego (i opcjonalnie kanału źródłowego) pary kanał
  sprzedaży i język, do których zapisuje;
- `allowSeoColumns` — **Zezwalaj na kolumny metadanych SEO**: czy kolumny `seo:*` z pliku są
  importowane (zobacz [Kolumny SEO](#seo-columns)). Domyślnie wyłączone, także w każdym profilu
  utworzonym przed pojawieniem się tego ustawienia.

Profil jest odczytywany raz na początku przebiegu, więc jego zmiana w trakcie przebiegu nie wpływa
na ten przebieg. Nazwy profili są unikalne bez względu na wielkość liter
(`409 IMPORT_PROFILE_NAME_TAKEN`). W panelu administracyjnym sekcja **Profile importu** na ekranie
Import / eksport pozwala przeglądać, tworzyć, edytować i usuwać profile; widzą ją tylko operatorzy
z uprawnieniem `catalog:write`. Sekcja jest domyślnie zwinięta. Link **Zarządzaj profilami** przy
imporcie produktów ją rozwija, a gdy nie ma jeszcze żadnego profilu, **Utwórz profil** od razu
otwiera okno tworzenia.

Okno profilu ma pole wyboru **Zezwalaj na kolumny metadanych SEO**, wyłączone w nowym profilu.
Zaznacz je tylko w profilu, który ma zapisywać teksty SEO produktów, na przykład przy jednorazowej
migracji SEO. W profilu używanym do cyklicznej synchronizacji zostaw je wyłączone, aby ręcznie
napisane teksty SEO nigdy nie zostały nadpisane. Profile, które zezwalają na kolumny SEO, mają na
liście plakietkę **SEO**. Gdy moduł SEO jest wyłączony, ani pole wyboru, ani plakietka nie są
widoczne, a zapisanie profilu zachowuje jego ustawienie bez zmian.

### Najpierw import próbny

`&dryRun=true` analizuje, mapuje i waliduje cały plik, łącznie z kontrolami katalogu, i niczego nie
zapisuje. Ekran panelu prowadzi przez trzy ponumerowane kroki (*Profil*, *Sprawdzenie pliku*,
*Zastosowanie*) i pokazuje nad nimi „Krok n z 3”. Zawsze najpierw wykonuje import próbny i przed
**Zastosuj import** pokazuje:

- liczbę wierszy, które zostałyby zaimportowane i odrzucone;
- dla każdej kolumny liczbę komórek `NULL` i `INHERIT`;
- jedno ostrzeżenie na każdy język źródłowy, którego profil nie mapuje, z liczbą produktów, których
  dotyczy;
- odrzucone wiersze i odrzucone komórki.

Import próbny stosuje też reguły pól wdrożenia (zgłoszenie #2156). Wiersz odrzucony przez regułę
jest zgłaszany dokładnie tak, jak zgłasza go import, a ekran wymienia każdą odrzuconą kolumnę ze
zdaniem reguły. Niektóre kontrole działają dopiero podczas importu, więc wiersz, który przejdzie
sprawdzenie, może zostać wtedy odrzucony: kontrole zapisu wykonywane przez inne moduły oraz
sprawdzenie, czy klucz URL jest wolny (zajęty klucz jest odrzucany z `URL_KEY_TAKEN`). Ekran mówi o
tym obok wyniku sprawdzenia.

### Jedna transakcja na produkt

Każdy wiersz produktu jest zapisywany we własnej transakcji. Odrzucony wiersz nie cofa pozostałych
wierszy, a odrzucona komórka nie cofa reszty swojego wiersza. Ponowne uruchomienie tego samego pliku
jest bezpieczne: zapisuje te same wartości jeszcze raz.

Wiersz odrzucony z kodem `PRODUCT_URL_KEYS_BUSY` czekał 5 sekund na inny zapis tego samego produktu lub
klucza URL albo na dodanie wielu produktów do kanału sprzedaży. Nic z tego wiersza nie zapisano i nie
ma w pliku błędu: zaimportuj plik albo ten wiersz jeszcze raz.

Import, który coś zapisał (nie próbny), prosi `catalog` przez `catalogBulkImportPort` o odświeżenie
w tle statystyk bazy danych dla tabel produktów mniej więcej minutę później (kolejka
`catalog.table-maintenance`, issue #409), dzięki czemu lista produktów w panelu pozostaje szybka
zaraz po dużym imporcie. Import ani na to nie czeka, ani nie kończy się z tego powodu błędem.

### Kolumny

| Kolumna | Znaczenie |
| --- | --- |
| `sku` | Klucz produktu (wymagany). |
| `id`, `slug`, `type` | Zapisywane przez eksport, pomijane przez import. |
| `visibility` | Tylko poziom globalny. |
| `name`, `description`, `urlKey`, `status`, `minOrderQuantity`, `returnable`, `attribute:<key>` | Wartość **globalna**. |
| `<field>@<channel code>` | Wartość **kanału**, na przykład `name@pl_b2b_vip`. |
| `<field>@<channel code>/<language>` | Wartość **kanału i języka**, na przykład `description@pl_retail/en-US`. Nie dotyczy `minOrderQuantity` ani `returnable`, które nie mają tego poziomu. |
| `<field>[<locale>]`, `<field>[<locale>\|<source channel>]` | Wartość języka źródłowego, zapisywana tam, dokąd profil mapuje ten język. |

`minOrderQuantity` to liczba, `returnable` to `true` albo `false`, a atrybut wielokrotnego wyboru
podaje wartości opcji rozdzielone znakiem `|`.

Atrybut z treścią Page Builder edytuje się wyłącznie na ekranie treści produktu, dlatego nigdy nie
jest eksportowany, a niepusta komórka w jego kolumnie `attribute:<key>` jest odrzucana dla tej komórki
(`content_attribute`); reszta wiersza jest importowana.

Nagłówek niepasujący do żadnej z tych reguł, dwa nagłówki wskazujące tę samą kolumnę, nieznany kod
kanału albo język, którego kanał nie oferuje, powodują odrzucenie **całego pliku**
(`400 VALIDATION_FAILED`, nic nie zostaje zaimportowane). Plik jest odrzucany także powyżej
50 000 wierszy lub 500 kolumn. Kolumna ceny jest odrzucana: ceny ustawia się w cennikach.

Plik, który nie jest w UTF-8 (na przykład zapisany przez arkusz kalkulacyjny jako zwykły „CSV”
w Windows-1250), jest odrzucany w całości. Dotyczy to importu każdej encji, nie tylko produktów,
oraz klientów API, nie tylko panelu. Ekran importu informuje o tym w języku operatora, ze wskazaniem
wiersza: zapisz plik w Excelu jako „CSV UTF-8 (rozdzielany przecinkami)” i wgraj go ponownie.
Przez API odpowiedzią jest `400 VALIDATION_FAILED` z jednym szczegółem, `{ path: 'body',
issue: 'row N: not valid UTF-8', code: 'not_utf8', row: N }`. `row` to pierwszy wiersz CSV
zawierający bajt, który nie jest poprawnym UTF-8: nagłówek to wiersz 1, a podział linii wewnątrz
komórki w cudzysłowie nie zaczyna nowego wiersza. Znacznik kolejności bajtów (BOM) na początku pliku
jest akceptowany, podobnie jak znak U+FFFD w komórce — to poprawny UTF-8, który wcześniejszy import
mógł zostawić w zapisanych danych. Sprawdzane są bajty pliku wysłanego jako
`Content-Type: text/csv`, tak jak wysyła go panel; treść wysłana jako ciąg JSON jest czytana jako
tekst, jak dotąd, a treść JSON, która nie jest ciągiem, daje `400 VALIDATION_FAILED`.

Akceptowany jest też plik, w którym komórki rozdziela średnik, przy imporcie każdej encji. Tak Excel
zapisuje „CSV UTF-8 (rozdzielany przecinkami)” w Windows ustawionym na język polski i na inne języki,
w których część dziesiętną oddziela przecinek. Rozstrzyga wiersz nagłówka: nagłówek ze średnikami
i bez przecinka jest czytany jako rozdzielany średnikami, każdy inny jako rozdzielany przecinkami, jak
dotąd. W pliku ze średnikami przecinek w komórce jest zwykłym tekstem i nie wymaga cudzysłowu, ale
nazwa kolumny nie może go zawierać: wiersz nagłówka zostałby wtedy odczytany jako rozdzielany
przecinkami, a plik odrzucony z powodu brakującej kolumny. Numer
wiersza pliku, który nie jest w UTF-8, jest liczony według tego samego separatora. Eksport zawsze
rozdziela komórki przecinkami.

**Aktualizacja pliku z kolumnami dla języków.** Przed funkcją 174 plik produktów miał osobną
kolumnę dla każdego języka, na przykład `name_en` albo `description_pl`. Takie nagłówki powodują
teraz odrzucenie całego pliku. Zmień nazwę każdego z nich na zakres, który ma zapisywać: `name_en`
staje się `name@<channel>/en-US` dla każdego kanału sprzedającego po angielsku albo `name[en_US]`
z profilem, który mapuje `en_US`.

### Kolumny SEO {#seo-columns}

Plik produktów może zawierać metadane SEO każdego produktu obok jego wartości katalogowych.
Kolumny SEO korzystają z tej samej składni zakresów co pozostałe kolumny:

| Kolumna | Znaczenie |
| --- | --- |
| `seo:title`, `seo:description`, `seo:ogTitle`, `seo:ogDescription`, `seo:ogImageUrl`, `seo:robots`, `seo:canonical` | Wartość SEO na poziomie **globalnym**. |
| `seo:<field>@<channel code>` | Wartość **kanału**, na przykład `seo:title@pl_b2b_vip`. |
| `seo:<field>@<channel code>/<language>` | Wartość **kanału i języka**, na przykład `seo:description@pl_retail/en-US`. |
| `seo:<field>[<locale>]`, `seo:<field>[<locale>\|<source channel>]` | Wartość języka źródłowego, zapisywana tam, dokąd profil mapuje ten język. |

Komórki działają jak opisane niżej [wartości komórek](#wartości-komórek): pusta oznacza brak zmian,
`NULL` celowo pustą wartość, `INHERIT` usuwa własną wartość (odrzucane w kolumnie globalnej),
a ochrona przed formułami obowiązuje. Komórki SEO i komórki katalogu z jednego wiersza to jedna
zmiana: jeden wpis audytu i jedna aktualizacja produktu, tak jak zapis w edytorze produktu.

O tym, czy kolumny są importowane, decyduje **profil** przebiegu:

| Profil zezwala na kolumny SEO | Moduł SEO | Wynik |
| --- | --- | --- |
| nie | włączony lub wyłączony | Kolumny SEO są pomijane, a reszta pliku jest importowana. Raport zawiera jedno ostrzeżenie `seo_columns_ignored` z nazwami kolumn i liczbą pominiętych wypełnionych komórek. |
| tak | włączony | Komórki SEO są importowane. |
| tak | wyłączony | Cały plik jest odrzucany (`400 VALIDATION_FAILED`), po jednym problemie na kolumnę SEO: „SEO is switched off”. Usuń te kolumny albo użyj profilu, który na nie nie zezwala. |

Dzięki temu zaplanowany import działa dalej po wyłączeniu SEO, o ile jego profil nie zezwala
na kolumny SEO.

Komórka odrzucona przez moduł SEO jest odrzuconą komórką z własnym kodem, a reszta wiersza jest
importowana:

| Kod | Znaczenie |
| --- | --- |
| `too_long` | Dłuższa, niż pozwala pole (tytuł i tytuł Open Graph 160 znaków, opisy 400, adres obrazu 2 048). |
| `unsafe_url` | `seo:ogImageUrl`, który nie jest ani adresem `http`/`https` bez nazwy użytkownika i hasła, ani ścieżką zaczynającą się od jednego `/`. |
| `inherit_at_global` | `INHERIT` w kolumnie globalnej. |
| `not_supported` | SEO zostało wyłączone między sprawdzeniem a zapisem. |
| `not_emptyable` | `NULL` w `seo:robots` albo `seo:canonical`, które nie mają celowo pustej wartości. |
| `invalid_robots`, `canonical_*` | Zobacz [komórki dyrektywy dla robotów i strony kanonicznej](#directive-cells). |

Na poziomie globalnym nie ma czego dziedziczyć, więc `INHERIT` nie usunie tam dyrektywy. Wpisz
`INDEX, FOLLOW` w `seo:robots` albo `self` w `seo:canonical`: każda z tych wartości działa dokładnie jak
brak wartości.

Tytuł dłuższy niż 60 znaków albo opis dłuższy niż 160 znaków jest importowany, a raport ostrzega
`seo_display_length`: wyniki wyszukiwania zwykle skracają takie teksty. Ostrzeżenie podaje kolumnę,
limit, liczbę dłuższych wartości i pierwsze wiersze (najwyżej 20).

#### Metadane SEO produktów z Magento 2 {#seo-products-from-magento}

| Magento 2 | Kolumna |
| --- | --- |
| `meta_title` przy `store_id = 0` | `seo:title` |
| `meta_title` widoku sklepu | `seo:title@<channel>/<language>`, z kanałem widoku sklepu i jego językiem (`general/locale/code` w `core_config_data`) |
| `meta_description` | `seo:description`, tak samo |
| `meta_keyword` | brak: nie jest przechowywane |

Uruchom zapytanie raz na widok sklepu (MySQL 8), z jego `store_id` oraz z kodem swojego kanału
i językiem w obu nazwach kolumn; dla `store_id = 0` nazwij je `seo:title` i `seo:description`:

```sql
SELECT e.sku,
       COALESCE(t.value, '') AS `seo:title@pl_retail/pl-PL`,
       COALESCE(d.value, '') AS `seo:description@pl_retail/pl-PL`
FROM catalog_product_entity e
LEFT JOIN catalog_product_entity_varchar t ON t.entity_id = e.entity_id AND t.store_id = :store_id
  AND t.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_product' AND a.attribute_code = 'meta_title')
LEFT JOIN catalog_product_entity_varchar d ON d.entity_id = e.entity_id AND d.store_id = :store_id
  AND d.attribute_id = (
    SELECT a.attribute_id FROM eav_attribute a JOIN eav_entity_type y ON y.entity_type_id = a.entity_type_id
    WHERE y.entity_type_code = 'catalog_product' AND a.attribute_code = 'meta_description')
WHERE COALESCE(t.value, d.value) IS NOT NULL
ORDER BY e.sku;
```

- **Zostaw `COALESCE`.** Wiele narzędzi zapisuje brak wartości jako tekst `NULL`, a ten import czyta go
  jako *celowo puste*. Pusta komórka niczego nie zmienia.
- **Zapisz wynik w UTF-8**, z przecinkami albo średnikami między kolumnami.
- W Adobe Commerce łącz tabele po `row_id` zamiast `entity_id`.
- Jeśli brakuje opisu, sprawdź `backend_type` atrybutu w `eav_attribute`: niektóre instalacje trzymają
  go w tabeli `_text`.
- Kolumny można też nazwać językiem źródłowym (`seo:title[pl_PL]`) i zmapować języki w profilu.

**Zanim zastosujesz plik:** zaznacz w profilu *Zezwalaj na kolumny metadanych SEO*, sprawdź plik
i wyeksportuj produkty z `?columns=seo`. Importu produktów nie można cofnąć, a ten plik zawiera
wartości, które import zaraz zastąpi: jego import je przywraca. Wartość dodana tam, gdzie żadnej nie
było, może zostać; usuń ją, wpisując w jej komórce `INHERIT`, a w kolumnie globalnej `NULL`.

**Duży katalog** podziel na kilka plików, każdy do 10 MiB i 50 000 wierszy. Trzymaj się około 10 000
produktów na plik: produkty są zapisywane jeden po drugim, więc sprawdzenie i zastosowanie takiego
pliku trwa po kilka minut. Dodaj do zapytania `LIMIT 10000 OFFSET 0`, potem `OFFSET 10000` i tak dalej.
Jeśli serwer pośredniczący przerwie żądanie przed odpowiedzią, zapisane do tej pory produkty pozostają
zapisane; zaimportuj ten sam plik ponownie, a zmieni się tylko reszta.

### Wartości komórek

| Komórka | Znaczenie |
| --- | --- |
| pusta | Bez zmian. |
| `NULL` (dokładnie, cała komórka) | Celowo puste. Dla `minOrderQuantity`: brak minimum. Dla atrybutu wielokrotnego wyboru: nic nie jest wybrane. |
| `INHERIT` (dokładnie, cała komórka) | Usuń własną wartość i użyj wartości z poziomu wyżej. |
| `\NULL`, `\INHERIT` | Teksty `NULL` i `INHERIT`. |
| cokolwiek innego | Wartość. |

Tokeny są pisane wielkimi literami i muszą wypełniać całą komórkę: `null` albo ` NULL ` to zwykły
tekst. `NULL` w polu wymaganym (`name`, `urlKey`, wymagany atrybut), `NULL` w `status`,
`visibility` lub `returnable` oraz `INHERIT` w kolumnie globalnej są odrzucane dla tej komórki.

**Ochrona przed formułami.** Arkusze kalkulacyjne wykonują komórkę zaczynającą się od `=`, `+`,
`-`, `@`, tabulatora albo znaku powrotu karetki jako formułę. Dlatego eksport poprzedza taki tekst
znakiem `'`, a import usuwa dokładnie jeden początkowy `'` z kolumny tekstowej. Kolumny wyboru
i wielokrotnego wyboru są tu traktowane jak tekstowe: wartości ich opcji mogą pochodzić z PIM.
Kolumny liczbowe i logiczne nigdy nie są zmieniane.

### Raport

```json
{
  "data": {
    "imported": 2,
    "dryRun": true,
    "errors": [{ "rowNumber": 4, "reason": "unknown sku: SKU-XYZ" }],
    "fieldErrors": [{ "rowNumber": 3, "column": "name@pl_b2b_vip", "code": "required_empty" }],
    "cellCounts": [{ "column": "description@pl_retail/pl-PL", "null": 3, "inherit": 1 }],
    "warnings": [{ "kind": "unmapped_locale", "locale": "fr_FR", "sourceChannel": null, "products": 7 }]
  }
}
```

Ostrzeżenia, które może zawierać raport pliku produktów:

| `kind` | Pola | Znaczenie |
| --- | --- | --- |
| `unmapped_locale` | `locale`, `sourceChannel`, `products` | Profil nie mapuje tego języka źródłowego, więc jego kolumny zostały pominięte. |
| `url_key_shadows_redirect` | `index`, `column`, `key`, `ruleIds` | Zapisany klucz URL jest starym adresem włączonych przekierowań URL. |
| `seo_columns_ignored` | `columns`, `cells`, `profileSetting` | Profil nie zezwala na kolumny SEO, więc zostały pominięte (`cells` wypełnionych komórek). |
| `seo_display_length` | `column`, `limit`, `rows`, `firstRows` | `rows` wartości kolumny jest dłuższych niż `limit` znaków; `firstRows` to numery wierszy arkusza. |

Ekran w panelu pokazuje każde ostrzeżenie jako zdanie: przy `seo_columns_ignored` kolumny, liczbę
pominiętych wypełnionych komórek i ustawienie profilu, które pozwoliłoby je zaimportować (gdy moduł
SEO jest wyłączony, mówi, że metadane SEO nie są importowane, dopóki moduł jest wyłączony); przy
`seo_display_length` kolumnę, liczbę dłuższych wartości i pierwsze wiersze. Każda odrzucona komórka
SEO jest wymieniona z wierszem, kolumną i zdaniem opisującym jej kod.

Raport wymienia najwyżej 1 000 błędów wierszy i 1 000 odrzuconych komórek. Gdy jest ich więcej,
zawiera też `"truncated": { "errors": <wszystkie błędy wierszy>, "fieldErrors": <wszystkie odrzucone komórki> }`;
popraw wymienione i sprawdź plik ponownie.

### Eksport

`GET /api/v1/admin/export/products.csv` nie korzysta z profilu. Zapisuje kolumny globalne oraz
jedną kolumnę `<field>@<channel>` lub `<field>@<channel>/<language>` wszędzie tam, gdzie którykolwiek
produkt ma własną wartość. Produkt, który w tym miejscu dziedziczy, dostaje `INHERIT`, celowo pusta
wartość to `NULL`, a tekst równy tokenowi jest poprzedzany znakiem ucieczki. Import niezmienionego
pliku z eksportu nie zapisuje niczego nowego.

Kolumny SEO trzeba zamówić parametrem `?columns=` (poniżej): eksport bez niego to plik katalogu,
bajt w bajt taki jak przed pojawieniem się kolumn SEO. Przy `all` lub `seo`, gdy moduł SEO jest
włączony, eksport zapisuje kolumny SEO wszędzie tam, gdzie którykolwiek produkt ma własną wartość SEO: kolumny globalne (`seo:title`, …) zaraz po kolumnach stałych, a
kolumny kanału oraz kanału i języka po kolumnach katalogu. Produkt bez globalnej wartości SEO dostaje
**pustą** komórkę w globalnej kolumnie SEO (poziom globalny nie ma skąd dziedziczyć), a `INHERIT`
w kolumnie zakresu. Wartość w kanale, w którym produkt nie jest już sprzedawany, albo w języku,
którego kanał już nie oferuje, nie jest eksportowana.

`?columns=` wybiera kolumny:

| Wartość | Plik |
| --- | --- |
| `catalog` (domyślnie) | Tylko kolumny katalogu, jak przed pojawieniem się kolumn SEO. |
| `all` | Kolumny katalogu i kolumny SEO. |
| `seo` | `sku` i tylko kolumny SEO. Odrzucane z kodem `400`, gdy SEO jest wyłączone. |

Plik może mieć najwyżej 500 kolumn. Gdy kolumny SEO przekroczyłyby ten limit w eksporcie `all`,
eksport jest odrzucany z kodem `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` (`details: { columns, limit }`);
wyeksportuj wtedy `columns=catalog` i `columns=seo` jako dwa pliki. Eksport `catalog` nigdy nie jest
odrzucany z powodu szerokości.

W panelu karta produktów na ekranie Import / eksport oferuje ten wybór pod nagłówkiem **Kolumny do
eksportu**: **Tylko katalog** (zaznaczone domyślnie, bez `columns`), **Katalog i SEO** (`columns=all`)
i **Tylko SEO** (`columns=seo`), a następnie **Eksportuj CSV**. Gdy eksport byłby za szeroki, ekran
podaje, ile kolumn miałby plik, i oferuje przyciski **Eksportuj tylko katalog** i **Eksportuj tylko
SEO**. Oba pliki z kolumnami SEO mają nazwy `products-catalog-seo-<data>.csv`
i `products-seo-<data>.csv`, z datą komputera, który je pobiera; plik katalogu zachowuje nazwę nadaną
przez serwer. Gdy moduł SEO jest wyłączony, nie ma wyboru: **Eksportuj CSV** pobiera plik katalogu.

Plik większy niż limit importu 10 MiB importuje się ponownie
w częściach wierszy, z wierszem nagłówka w każdej części.

```http
POST /api/v1/admin/import/products?profileId=7c2e…&dryRun=true
Content-Type: text/csv

sku,name,name@pl_b2b_vip/pl-PL,description@pl_retail,minOrderQuantity
SKU-001,Drill X,Wiertarka X,NULL,5
```

## Punkty rozszerzenia

- **Nowa encja** — zaimplementuj `ImportExportAdapter` (`name`, `owners`, `exportPermission`,
  `exportHeader`, `exportRows`, opcjonalnie `importPermission`, `importHeader` i `importRows`),
  zarejestruj go w `import-export-service.ts` i dopisz jego uprawnienia do bramki „dowolne z”
  w `routes.ts` oraz do `requiredPermission` trasy panelu administracyjnego.
- **Inny separator albo specyfika Excela** — rozszerz `csv-codec.ts`. RFC 4180 obejmuje typowe
  przypadki; gdy rzeczywisty plik sprawi problem, to jedyne miejsce, które trzeba zmienić.
- **Eksport strumieniowy** — wczytywanie do pamięci bez problemu obsługuje setki tysięcy wierszy;
  przy regularnym eksporcie milionów wierszy zastąp `serializeCsv` asynchronicznym iteratorem
  przekazującym dane do `reply.raw` w Fastify.
