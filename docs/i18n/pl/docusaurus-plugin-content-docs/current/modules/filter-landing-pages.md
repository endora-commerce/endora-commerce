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
więc strona powtarzałaby kategorię, oraz gdy adresu używa już reguła przekierowania URL. Ostrzeżenie
nie blokuje zapisu. **Otwórz w sklepie** otwiera wersję, którą sklep teraz podaje. Używa adresu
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
| Kategoria niedostępna | Kategoria jest usunięta, wyłączona albo nieosiągalna w tym kanale sprzedaży. |
| Kanał niedostępny | Kanał sprzedaży jest usunięty albo wyłączony. |

W każdym stanie poza *Wyświetlana* adres odpowiada „nie znaleziono”. Nic nie jest usuwane, a strona wraca, gdy
ustanie przyczyna. Strona nigdy nie jest pokazywana z mniejszą liczbą filtrów, niż wybrano.

## Adres {#address}

Strona filtrów jest pod adresem kategorii uzupełnionym o jej klucz URL: `/c/wiertarki/bosch`, a w
języku z prefiksem na przykład `/en/c/drills/bosch`. Klucz URL to słowa małymi literami połączone
myślnikami, najwyżej 160 znaków, niepowtarzalne w obrębie kategorii, kanału sprzedaży i języka. Gdy
zmienia się klucz URL kategorii, zmieniają się też adresy jej stron filtrów.

| Żądanie | Odpowiedź |
| --- | --- |
| Klucz URL wielkimi literami | Jedno trwałe przekierowanie (`308`) na właściwą pisownię. |
| Klucz URL z innego języka | Jedno tymczasowe przekierowanie (`307`) na adres strony w tym języku albo „nie znaleziono”, gdy nie ma ona w nim wersji. |
| Starszy klucz URL kategorii, który nadal do niej prowadzi | Jedno przekierowanie od razu na stronę filtrów. |
| Dodatkowy filtr albo zakres cen w adresie strony filtrów | Jedno tymczasowe przekierowanie na kategorię ze wszystkimi filtrami albo na stronę filtrów dokładnie tej kombinacji. |

Zmieniony albo usunięty adres odpowiada „nie znaleziono”. Jeśli prowadzą do niego linki, dodaj dla
niego regułę w module Przekierowania URL.

## Linki i przekierowania z kategorii {#category}

- Adres kategorii, którego filtry są dokładnie filtrami strony, odpowiada jednym trwałym
  przekierowaniem na nią, niezależnie od kolejności wartości. Przekierowanie jest tymczasowe, gdy
  tymczasowo przekierowuje klucz kategorii albo numer strony w tym samym adresie. Wszystkie inne
  parametry zostają przeniesione, na przykład sortowanie i znaczniki kampanii.
- Filtr, który usuwa jedną wartość, prowadzi prosto na stronę filtrów, gdy pozostałe filtry są jej
  filtrami.
- Strona kategorii wymienia do 24 swoich stron filtrów na liście *Popularne wybory*.

Zakres cen obok filtrów nigdy nie prowadzi na stronę filtrów.

## Wyszukiwarki {#search-engines}

- Strona filtrów może być indeksowana niezależnie od liczby wartości filtrów, chyba że domyślne
  ustawienie kanału sprzedaży zabrania indeksowania. Jej adresem kanonicznym jest jej własny adres, bez
  sortowania, rozmiaru strony i parametrów kampanii.
- Jej wersje językowe dla wyszukiwarek obejmują te, które można otworzyć i które zawierają produkty.
- **Strona bez żadnego produktu** nadal się otwiera, z treścią i pustą listą, ale prosi o
  nieindeksowanie i nie podaje adresu kanonicznego ani wersji językowych.

## Numery stron {#pages}

W domyślnej kolejności strona filtrów jest numerowana tak jak jej kategoria: strona 1 to sam adres, a
strona N to `/c/wiertarki/bosch?page=N`. Własne filtry strony nie liczą się tu jako filtr.

- Strona 2 i kolejne przy standardowym rozmiarze strony podają siebie jako adres kanoniczny, nie mają
  wersji językowych i kończą tytuł numerem strony. Przy innym rozmiarze adresem kanonicznym jest sam
  adres strony filtrów.
- Wstęp i treść pod produktami są tylko na stronie 1.
- Numer większy od ostatniej strony albo niebędący liczbą całkowitą odpowiada „nie znaleziono”.
- W innej kolejności lista ma „Następna strona” zamiast numerów stron.

## Wyłączenie modułu {#off}

Użyj ekranu **Platforma → Moduły**. Gdy moduł jest wyłączony, każdy adres strony filtrów odpowiada „nie
znaleziono”, kategorie ani nie przekierowują, ani nie prowadzą do stron filtrów, a ekrany panelu
znikają. Nic nie jest usuwane; po ponownym włączeniu moduł podaje te same strony.

Aby wycofać strony filtrów na stałe, najpierw zaimportuj reguły dla ich adresów do modułu Przekierowania
URL, a potem wyłącz ten moduł. Sklep każe przeglądarkom nie zapisywać przekierowania z kategorii na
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
