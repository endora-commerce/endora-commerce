---
title: Strony filtrów
description: Wybrane kombinacje filtrów kategorii, każda podawana jako osobna strona dla kanału sprzedaży i języka
---

# Strony filtrów (`filter_landing_pages`)

Strona filtrów to wybrana kombinacja filtrów kategorii, na przykład *Wiertarki* zawężone do marki
*Bosch*, podawana pod własnym adresem, z własnym tytułem, opisem, nagłówkiem i treścią, w jednym
kanale sprzedaży i w tych jego językach, w których ją przygotujesz.

Pozostałe kombinacje filtrów są nadal zwykłymi listami kategorii.

## Tworzenie strony filtrów {#create}

Ekran jest w menu **Katalog → Strony filtrów**, a w palecie poleceń pod nazwami *Strony filtrów* i
*Nowa strona filtrów*.

| Pole | Zasady |
| --- | --- |
| Kanał sprzedaży, kategoria | Nie można ich zmienić po utworzeniu strony. |
| Kod | Niepowtarzalny w kanale sprzedaży. Małe litery, cyfry, myślniki i podkreślenia, na początku litera albo cyfra, najwyżej 64 znaki. |
| Pozycja | Strony z niższym numerem są wyżej na liście *Popularne wybory*. |
| Aktywna | Klient, który otworzy nieaktywną stronę, zobaczy „nie znaleziono”. |
| Filtry | Od jednej do ośmiu wartości, najwyżej czterech atrybutów. |
| Nagłówek, klucz URL, tytuł strony | Wymagane w każdej wersji językowej. |
| Opis meta | Opcjonalny. Bez niego strona nie ma opisu, podobnie jak karta widoczna po jej udostępnieniu. |
| Wstęp, treść pod produktami | Opcjonalne, tworzone w edytorze treści. |

**Filtry** to wartości atrybutów filtrowalnych, które mają opcje albo wartości tak/nie. Marka jest
takim samym atrybutem jak inne. Zakres cen nie może być częścią strony filtrów, bo ceny różnią się
między klientami. Dwie strony jednego kanału sprzedaży nie mogą mieć tej samej kategorii i tych samych
filtrów.

**Języki.** Strona musi mieć co najmniej jedną wersję językową. W języku, w którym jej nie ma, adres
odpowiada „nie znaleziono”, a kategoria pozostaje zwykłą listą.

Podczas edycji strona jest sprawdzana: edytor pokazuje adres każdej wersji i przybliżoną liczbę
pasujących produktów. Ostrzega, gdy nie pasuje żaden produkt, gdy pasują wszystkie produkty kategorii,
więc strona powtarzałaby kategorię, oraz gdy adresu używa już reguła przekierowania URL. Dwa pierwsze
ostrzeżenia nie blokują zapisu; przy trzecim edytor najpierw prosi o potwierdzenie (zob.
[Automatyczne przekierowania](#redirects)). Wiersz nad
wersjami wymienia też każde puste pole wymagane, razem z językiem, bo bez niego strony nie da się
zapisać. **Otwórz w sklepie** otwiera wersję, którą sklep teraz podaje. Używa adresu
sklepu kanału sprzedaży (`sales_channels.storefront_url`), a bez niego adresu instancji
`STOREFRONT_BASE_URL`; gdy nie ustawiono żadnego, linku nie ma.

Jeden kanał sprzedaży mieści najwyżej 20 000 stron filtrów.

### Uprawnienia {#permissions}

`filter_landing_pages:read` otwiera listę i edytor, `filter_landing_pages:write` pozwala zapisywać i
usuwać. Edycja treści wymaga także `cms.read`.

### Zapisywanie i usuwanie {#audit}

Zapisu ani usunięcia strony filtrów nie można cofnąć. Każdy zapis i każde usunięcie trafia do
dziennika audytu, który zawiera rozmiar i skrót treści, a nie samą treść.

## Kiedy strona jest dostępna {#states}

| Stan na liście | Co oznacza |
| --- | --- |
| Wyświetlana | Adres działa w każdej z wersji językowych strony, której język oferuje kanał sprzedaży. |
| Nieaktywna | Strona jest wyłączona. |
| Wymaga uwagi | Filtra nie można już użyć: atrybut został usunięty, zmienił typ albo nie jest filtrowalny, albo wartość nie jest już oferowana. |
| Kategoria niedostępna | Kategoria albo jej kategoria nadrzędna jest usunięta lub wyłączona, albo kanał sprzedaży ma przypisane kategorie, a tej lub jej nadrzędnej wśród nich nie ma. Lista podaje powód. |
| Kanał niedostępny | Kanał sprzedaży jest usunięty albo wyłączony. |

W każdym stanie poza *Wyświetlana* adres odpowiada „nie znaleziono”. Nic nie jest usuwane, a strona wraca, gdy
ustanie przyczyna. Strona nigdy nie jest pokazywana z mniejszą liczbą filtrów, niż wybrano.

Produkty na stronie pochodzą z pamięci podręcznej list sklepu: produkt dodany do kategorii albo z niej
usunięty oraz podkategoria ukryta w kanale sprzedaży mogą być widoczne na stronie dopiero po około minucie.

## Adres {#address}

Strona filtrów jest pod adresem kategorii uzupełnionym o jej klucz URL: `/c/wiertarki/bosch`, a w
języku z prefiksem na przykład `/en/c/drills/bosch`. Klucz URL to słowa małymi literami połączone
myślnikami, najwyżej 160 znaków, niepowtarzalne w obrębie kategorii, kanału sprzedaży i języka. Gdy
zmienia się klucz URL kategorii, zmieniają się też adresy jej stron filtrów, a stare adresy
przekierowują na nowe (zob. [Automatyczne przekierowania](#redirects)).

| Żądanie | Odpowiedź |
| --- | --- |
| Klucz URL wielkimi literami | Jedno trwałe przekierowanie (`308`) na właściwą pisownię. |
| Klucz URL z innego języka | Jedno tymczasowe przekierowanie (`307`) na adres strony w tym języku albo „nie znaleziono”, gdy nie ma ona w nim wersji. |
| Starszy klucz URL kategorii, który nadal do niej prowadzi | Jedno przekierowanie od razu na stronę filtrów. |
| Dodatkowy filtr albo zakres cen w adresie strony filtrów | Jedno tymczasowe przekierowanie na kategorię ze wszystkimi filtrami albo na stronę filtrów dokładnie tej kombinacji. |

Usunięty adres — usuniętej strony albo usuniętej wersji językowej — odpowiada „nie znaleziono”. Jeśli
prowadzą do niego linki, dodaj dla niego regułę w module Przekierowania URL. Zmieniony adres jest
przekierowywany, jak opisuje następna sekcja.

## Automatyczne przekierowania {#redirects}

Gdy moduł Przekierowania URL jest włączony, a jego ustawienie *Automatyczne przekierowania* jest
włączone dla kanału sprzedaży, zmieniony adres strony filtrów zostawia przekierowanie:

- **Co je tworzy.** Zmiana klucza URL strony albo klucza URL jej kategorii — wtedy dla każdej strony
  filtrów tej kategorii.
- **Co robi.** Jedno trwałe przekierowanie (`308`) na kanał sprzedaży i język, ze starego adresu od
  razu na obecny adres strony, w jednym kroku, także po kilku zmianach. Działa tylko wtedy, gdy stary
  adres nie jest używany, więc strona, która później zajmie ten adres, jest pod nim wyświetlana.
- **Kiedy się pojawia.** Zwykle w ciągu minuty od zapisu; najpóźniej przy przebiegu Przekierowań URL
  co 15 minut.
- **Zmiana zapisana, gdy Przekierowania URL są wyłączone,** nie tworzy przekierowania, także po ich
  ponownym włączeniu.
- **Strona, która nie jest wyświetlana** — nieaktywna, wymagająca uwagi albo z niedostępną kategorią
  lub kanałem — zachowuje przekierowania ze swoich dawnych adresów. Znów prowadzą na nią, gdy zacznie
  być wyświetlana. Jej obecny adres nie jest wtedy traktowany jako używany, więc działa reguła
  utworzona dla niego, na przykład kierująca odwiedzających do kategorii.
- W Przekierowaniach URL te reguły są oznaczone jako **Automatyczne (strona przeniesiona)**.

**Zapis pod adresem, pod którym zaczyna się reguła.** Gdy zapis nadałby stronie adres, pod którym
zaczyna się reguła Przekierowań URL — automatyczna albo dodana ręcznie — edytor wymienia każdy taki
adres i mówi, co robi tam reguła: reguła, która przekierowuje zawsze, nie wpuści odwiedzających na
stronę, a reguła, która przekierowuje tylko, gdy strona nie zostanie znaleziona, ustąpi jej miejsca.
Strona zostaje zapisana dopiero po potwierdzeniu; zapis integratora jest odrzucany kodem
`428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED`, dopóki identyfikatory reguł nie wrócą w
`acceptedRedirectWarnings`. O adres, który strona już miała, edytor nie pyta ponownie. Sprawdzenie
importu ostrzega o tym samym kodem `shadows_redirect`.

Reguła przekierowania może też wskazywać stronę filtrów jako stronę docelową: w pliku reguł
`target_type` `filter_landing_page` i `target` `<kod kanału sprzedaży>/<kod strony filtrów>`.

## Linki i przekierowania z kategorii {#category}

- Adres kategorii, którego filtry są dokładnie filtrami strony, odpowiada jednym trwałym
  przekierowaniem na nią, niezależnie od kolejności wartości. Przekierowanie jest tymczasowe, gdy
  tymczasowo przekierowuje klucz kategorii albo numer strony w tym samym adresie. Wszystkie inne
  parametry zostają przeniesione, na przykład sortowanie i znaczniki kampanii.
- Filtr, który usuwa jedną wartość, prowadzi prosto na stronę filtrów, gdy pozostałe filtry są jej
  filtrami.
- Strona kategorii wymienia do 24 swoich stron filtrów na liście *Popularne wybory*. Strona, która nie
  pokazuje żadnego produktu, jest pomijana, więc nie zajmuje miejsca innej. Po zmianie produktów lista
  aktualizuje się w ciągu około 20 minut.

Zakres cen obok filtrów nigdy nie prowadzi na stronę filtrów.

## Wyszukiwarki {#search-engines}

- Strona filtrów może być indeksowana niezależnie od liczby wartości filtrów, chyba że domyślne
  ustawienie kanału sprzedaży zabrania indeksowania. Jej adresem kanonicznym jest jej własny adres, bez
  sortowania, rozmiaru strony i parametrów kampanii. Zwykła lista kategorii lub katalogu z co najmniej
  dwoma filtrami działa inaczej: nie trafia do wyników wyszukiwania, chyba że ustawienie
  modułu SEO *Nie indeksuj filtrowanych list* ma wartość *Nigdy* albo moduł SEO jest wyłączony.
- Jej wersje językowe dla wyszukiwarek obejmują te, które można otworzyć i które zawierają produkty.
- **Strona bez żadnego produktu** nadal się otwiera, z treścią i pustą listą, ale prosi o
  nieindeksowanie i nie podaje adresu kanonicznego ani wersji językowych.

## Mapa witryny {#sitemap}

Mapa witryny kanału sprzedaży podaje jego strony filtrów w osobnych plikach:
`sitemap-landing-1.xml` i kolejnych. Zawiera każdą wersję, którą można otworzyć i która ma co najmniej
jeden produkt, z czasem ostatniej zmiany strony. W kanale z przypisanymi kategoriami są w niej więc
tylko strony kategorii przypisanych razem ze wszystkimi kategoriami nadrzędnymi.

Zmiana strony filtrów, jej kategorii albo kategorii przypisanych do kanału trafia do mapy sama, krótko
po zapisaniu. Zmiana produktów albo atrybutów, przez którą strona staje się pusta, przestaje być pusta
albo jest niedostępna, jest uwzględniana w ciągu sześciu godzin.

Na karcie **Mapa witryny** ekranu SEO te pliki mają typ *Strony filtrów*.

## Numery stron {#pages}

W domyślnej kolejności strona filtrów jest numerowana tak jak jej kategoria: strona 1 to sam adres, a
strona N to `/c/wiertarki/bosch?page=N`. Własne filtry strony nie liczą się tu jako filtr.

- Strona 2 i kolejne przy standardowym rozmiarze strony podają siebie jako adres kanoniczny, nie mają
  wersji językowych i kończą tytuł numerem strony. Przy innym rozmiarze adresem kanonicznym jest sam
  adres strony filtrów.
- Wstęp i treść pod produktami są tylko na stronie 1.
- Numer większy od ostatniej strony albo niebędący liczbą całkowitą odpowiada „nie znaleziono”.
- W innej kolejności lista ma „Następna strona” zamiast numerów stron.

## Plik stron filtrów

*Import / eksport* udostępnia **Strony filtrów**, dopóki ten moduł jest włączony:
`filter_landing_pages:read` pozwala eksportować, `filter_landing_pages:write` importować. Plik ma jeden
wiersz na stronę filtrów i język. Nie ma w nim wstępu ani stopki: import nigdy ich nie zmienia, a
strona, którą tworzy, zaczyna bez nich.

| Kolumna | Wymagana | Zawartość |
| --- | --- | --- |
| `channel` | tak | Kod kanału sprzedaży |
| `code` | tak | Kod strony: małe litery, cyfry, `-` i `_`, na początku litera albo cyfra, najwyżej 64 znaki. Razem z `channel` wskazuje stronę |
| `language` | tak | Język, który ma kanał, na przykład `pl-PL` |
| `category` | dla nowej strony | Identyfikator kategorii (zapisuje go eksport), jej globalny klucz URL albo ścieżka kluczy URL od kategorii najwyższej, na przykład `elektronarzedzia/wiertarki` |
| `filters` | dla nowej strony | Klucze atrybutów i wartości opcji: `brand=bosch\|makita;cordless=true`. Kolejność nie ma znaczenia. Wewnątrz klucza lub wartości zapisz `%25`, `%3B`, `%7C` i `%3D` zamiast `%`, `;`, `\|` i `=` |
| `active` | nie | `true` albo `false`; import czyta też `TRUE`, `FALSE` oraz `PRAWDA` i `FAŁSZ` z polskiego arkusza. Nowa strona bez tej wartości jest aktywna |
| `position` | nie | Liczba całkowita od 0. Nowa strona bez tej wartości ma 0 |
| `slug` | tak | Klucz URL w tym języku: małe litery, cyfry i pojedyncze łączniki, najwyżej 160 znaków |
| `title` | tak | Najwyżej 160 znaków |
| `metaDescription` | nie | Najwyżej 400 znaków. Pusta komórka usuwa opis; plik bez tej kolumny go zachowuje |
| `heading` | tak | Najwyżej 255 znaków |

`channel`, `code`, `category`, `filters`, `active` i `position` należą do strony, więc wszystkie jej
wiersze mówią to samo. Pusta komórka `category`, `filters`, `active` lub `position` nic nie mówi:
strona zachowuje to, co ma. Kategorii istniejącej strony nie można zmienić.

### Co robi import

Plik jest najpierw sprawdzany, a stosowany dopiero po potwierdzeniu. Odrzucony wiersz nie zatrzymuje
pozostałych, a raport wymienia każdy odrzucony wiersz po numerze, z powodem. Błąd w kolumnie wspólnej
dla strony odrzuca wszystkie jej wiersze; błąd w jednym języku odrzuca ten wiersz.

- **Nic nie jest usuwane.** Strona lub język, których nie ma w pliku, pozostają bez zmian.
- **Niezmieniony wiersz niczego nie zmienia**, więc wyeksportowany plik wraca w całości jako *bez
  zmian*, także gdy strona używa atrybutu, kategorii lub języka, których już nie ma.
- **Klucze URL i zestawy filtrów muszą być wolne po zastosowaniu całego pliku**, więc dwie strony mogą
  się nimi wymienić w jednym pliku. Gdy dwa wiersze chcą tego samego, dostaje go wcześniejszy.
- Wskazanie kategorii i zmiana filtrów wymagają `catalog:read` obok `filter_landing_pages:write`. Bez
  tego uprawnienia taki wiersz jest z tego powodu odrzucany; inne zmiany działają.

Trzy ostrzeżenia nie zatrzymują wiersza: żaden produkt nie pasuje teraz do filtrów strony (nowa strona
lub zmienione filtry), pod adresem, który wiersz nadaje stronie, zaczyna się reguła Przekierowań URL
(`shadows_redirect`, z regułą; tylko gdy Przekierowania URL są włączone) oraz kanał sprzedaży nie ma
już tego języka (istniejąca wersja). Dwóch pierwszych szuka sprawdzenie, a nie sam import.

Zastosowany import to jeden wpis w dzienniku audytu, `filter_landing_page.import`, z nazwą pliku,
liczbami i zmienionymi stronami. **Nie można go cofnąć w całości.** Jeśli obecne strony mogą być
potrzebne, najpierw je wyeksportuj. Import tego eksportu przywraca teksty, filtry i przełączniki stron,
które w nim są, z dwoma ograniczeniami. Nie usuwa stron ani wersji językowych dodanych przez import. I
odrzuca dawny klucz URL lub zestaw filtrów, który ma teraz dodana strona: najpierw ją usuń.

Plik ma najwyżej 50 000 wierszy i 20 MiB; raport wymienia pierwsze 1 000 wierszy wartych przeczytania,
zaczynając od odrzuconych. Sprawdzenie 10 000 nowych wierszy trwa około pół minuty przy kategoriach z
tysiącem produktów, bo dla każdej strony sprawdzane jest, czy coś pokazuje. Większy plik podziel według
kanału sprzedaży lub kategorii. Adres eksportu przyjmuje `salesChannelId`, `categoryId` i `isActive`,
które go zawężają: `GET /api/v1/admin/export/filter-landing-pages.csv?salesChannelId=<id>&isActive=true`.

### Przejście z Magento 2

Rozszerzenia nawigacji warstwowej Magento zwykle eksportują jeden wiersz na stronę filtrów i widok
sklepu:

| Eksport z Magento | Ten plik |
| --- | --- |
| Widok sklepu | `channel` i `language` |
| Identyfikator strony | `code`, taki sam w każdym widoku sklepu jednej strony |
| Klucz URL | `slug` |
| Kategoria | `category`, przez jej globalny klucz URL albo ścieżkę kluczy URL |
| Zastosowane filtry (kod atrybutu i opcja) | `filters`, z kluczami atrybutów i wartościami opcji tej platformy |
| Meta tytuł, meta opis | `title`, `metaDescription` |
| Tytuł strony | `heading` |

Starych adresów Magento nie ma w tym pliku i nie obejmuje ich żadne automatyczne przekierowanie:
automatyczne przekierowania zaczynają się od adresów, które podawała ta platforma. Zaimportuj je jako
przekierowania URL z `target_type` `filter_landing_page` i `target`
`<kod kanału sprzedaży>/<kod strony filtrów>`.

## Wyłączenie modułu {#off}

Użyj ekranu **Platforma → Moduły**. Gdy moduł jest wyłączony, każdy adres strony filtrów odpowiada „nie
znaleziono”, kategorie ani nie przekierowują, ani nie prowadzą do stron filtrów, a ekrany panelu
znikają. Nic nie jest usuwane; po ponownym włączeniu moduł podaje te same strony.

Aby wycofać strony filtrów na stałe, najpierw zaimportuj reguły dla ich obecnych adresów do modułu
Przekierowania URL, a potem wyłącz ten moduł. Obecnego adresu nie obejmuje żadna reguła automatyczna,
a gdy moduł jest wyłączony, reguły automatyczne z dawnych adresów nie mają strony, na którą mogłyby
prowadzić, więc nigdzie nie przekierowują. Sklep każe przeglądarkom nie zapisywać przekierowania z kategorii na
stronę filtrów, więc żadna nie będzie dalej tam prowadzić.

## Własne storefronty {#custom-storefronts}

Storefront, który nie ma trasy strony filtrów, nie podaje żadnych stron filtrów. Oba odczyty są
publiczne i dotyczą kanału sprzedaży żądania:

| Odczyt | Odpowiedź |
| --- | --- |
| `GET /api/v1/storefront/filter-landing-pages/categories/:categoryId?channel=…&language=…` | Dostępne strony kategorii: `signature`, `path`, `heading`, w kolejności wyświetlania. |
| `GET /api/v1/storefront/filter-landing-pages/resolve?categoryId=…&slug=…&channel=…&language=…` | `kind: 'landing'` ze stroną i jej `paths`, `kind: 'redirect'` z `path` i `permanent` albo `404`. |

- Filtry klienta porównuj ze stroną przez `requestLandingSignature` z
  `@endora-commerce/contracts/filter-landing-page-signature`. Wartości są porównywane dokładnie, więc
  wielkość liter ma znaczenie.
- `channel` to kod kanału sprzedaży tego samego żądania. Kod innego kanału daje odpowiedź `400`.
- `path` zawiera już prefiks żądanego języka, podobnie jak `paths.canonical` i `paths.alternates`.
  Używaj ich bez zmian. Tylko `paths.xDefault` nie ma prefiksu.
- `404`, `414` i `503` z kodem `MODULE_DISABLED` z `resolve` oznaczają, że strony filtrów nie ma:
  odpowiedz „nie znaleziono”. Przy każdym innym niepowodzeniu odpowiedz błędem serwera, żeby
  wyszukiwarka zachowała stronę. Gdy zawiedzie odczyt kategorii, pokaż kategorię bez stron filtrów.
- Dane w pamięci podręcznej oznacz tagami `filter-landing-pages`, `filter-landing-pages:category:<id>`
  i `catalog:categories`. Po każdej zmianie moduł unieważnia dwa pierwsze: wysyła
  `POST <STOREFRONT_BASE_URL>/api/revalidate` z treścią `{ "tags": [...] }` i wartością
  `REVALIDATE_SECRET` w nagłówku `x-revalidate-secret`. Twój storefront musi udostępnić ten adres; bez
  niego dane zostają w pamięci podręcznej do wygaśnięcia.
