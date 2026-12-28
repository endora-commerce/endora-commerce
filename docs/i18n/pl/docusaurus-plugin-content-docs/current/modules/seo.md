---
title: SEO
description: Wyznaczanie meta tagów, dyrektywa dla robotów i strona kanoniczna każdej strony, indeks map witryny i jego pliki, ustawienia robots dla wyszukiwarek i llms.txt
---

# SEO (`seo`)

Wyznaczanie meta tagów dla każdej strony, dyrektywa dla robotów i strona kanoniczna pojedynczej
strony, publiczna mapa witryny XML oraz to, co wyszukiwarki dowiadują się o całym sklepie danego
kanału sprzedaży.

## API publiczne

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/catalog/sitemap.xml` | sklep, roboty wyszukiwarek | **Indeks** map witryny kanału sprzedaży: `<sitemapindex>` z adresami jego plików w sklepie. `404`, gdy kanał nie udostępnia mapy witryny; `503 SITEMAP_NOT_BUILT` z nagłówkiem `Retry-After` do czasu pierwszego zbudowania. Trasa pozostaje dla sklepów, które ją przekazują |
| `GET /api/v1/storefront/seo/sitemap` | sklep | Mapa witryny kanału sprzedaży jako dane: czy kanał ją ma, dlaczego nie, oraz nazwa, adres, liczba stron i ostatnia zmiana każdego pliku |
| `GET /api/v1/storefront/seo/sitemap/files/:name` | sklep | Jeden zapisany plik, na przykład `sitemap-products-1.xml`, z silnym `ETag` i `Last-Modified` |
| `GET /api/v1/storefront/seo/sitemap/pages` | sklep | Plik ze stałymi stronami sklepu, dla podanych ścieżek (`?path=`, można powtarzać) |
| `GET /api/v1/storefront/seo/robots-policy` | sklep | Domyślna polityka robots kanału sprzedaży, którego dotyczy żądanie, w postaci `{ index, follow }` |
| `GET /api/v1/storefront/seo/crawler-files` | sklep | To, z czego powstają pliki `robots.txt` i `llms.txt` kanału sprzedaży, którego dotyczy żądanie: jego własne instrukcje i dodatkowa treść wraz z polityką, nazwą sklepu i informacją, czy sklep jest otwarty dla anonimowych odwiedzających. Odpowiada także w sklepie dla nich zamkniętym |
| `GET /api/v1/storefront/seo/meta/:entityType/:entityId` | sklep | Nadpisania kategorii lub strony CMS obowiązujące w danym języku kanału sprzedaży żądania (`?language=`, a bez niego nagłówek `Accept-Language` żądania, każde dopasowane do języków kanału), pole po polu; `null` tam, gdzie nadpisania nie ma. Opisywana jest tylko strona, którą klient może otworzyć w tym kanale: dla kategorii nieaktywnej lub leżącej pod nieaktywną kategorią, strony CMS, która nie jest opublikowana i aktywna albo której kanał nie udostępnia, języka, którego kanał nie obsługuje, oraz dla produktu odpowiedź to `404` |
| `GET /api/v1/storefront/seo/directives/:entityType/:entityId` | sklep | Własna dyrektywa dla robotów produktu, kategorii lub strony CMS, adres jej strony kanonicznej tam, gdzie ta obowiązuje, oraz wersje językowe, których nie ma w mapie witryny — w danym języku kanału sprzedaży żądania (`?language=`, a bez niego `Accept-Language`). `404` dla strony lub języka, których kanał nie udostępnia — zob. [dla własnego sklepu](#page-robots-and-canonical-custom-storefront) |
| `GET /api/v1/admin/seo/crawler-files/preview` | administrator (`settings:read`) | Podgląd pliku `robots.txt` albo `llms.txt` kanału sprzedaży — domyślnego kanału systemowego, gdy żaden nie został wskazany: część generowana przez jego sklep, pobrana z tego sklepu, obok zapisanego tekstu |
| `GET /api/v1/admin/seo/sitemap` | administrator (`catalog:write`) | Jeden wiersz na kanał sprzedaży: adres sklepu, czy mapa jest udostępniana i dlaczego nie, stan jej budowania, ostatni błąd, host zgłoszony przez żądania mapy oraz liczba plików, adresów i rozmiar |
| `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` | administrator (`catalog:write`) | Żądanie pełnego przebudowania mapy tego kanału: `202`, gdy trafiło do kolejki, `200` ze stanem, w jakim się zakończyło, gdy mapa powstawała w trakcie żądania; dla kanału, który nie udostępnia mapy witryny, `409 SITEMAP_NOT_ADVERTISED` (przyczynę podaje `details.advertised`) i nic nie jest zlecane |
| `GET /api/v1/admin/seo/sitemap/:channelCode/status` | administrator (`catalog:write`) | Ten sam wiersz dla jednego kanału |
| `GET /api/v1/admin/seo/sitemap/:channelCode/files` | administrator (`catalog:write`) | Pliki mapy witryny tego kanału, każdy z typem, modułem, liczbą adresów, rozmiarem i datą ostatniej zmiany; plik wyłączonego modułu ma oznaczenie `withheld` |
| `GET /api/v1/admin/seo/sitemap/:channelCode/xml` | administrator (`catalog:write`) | Indeks map witryny tego kanału albo jeden z jego plików (`?file=`), do podglądu lub pobrania (`?download=1`); przed pierwszym zbudowaniem `409 SITEMAP_NOT_BUILT` |
| `GET /api/v1/admin/seo/meta/product/:id` | administrator (`catalog:read`) | Metadane produktu w danym zakresie (`?channelId=`, `?languageCode=`): własna albo dziedziczona wartość każdego pola, wyznaczone metadane i źródło każdej wartości; `directives` zawiera dyrektywę dla robotów i stronę kanoniczną w tym zakresie oraz informację, gdzie strona kanoniczna obowiązuje |
| `GET /api/v1/admin/seo/meta/:entityType/:entityId` | administrator (`catalog:read` lub `catalog:write`; strona CMS wymaga też `cms.read` lub `catalog:write`) | Wyznaczone meta tagi kategorii lub strony CMS w danym języku (`?locale=`) i wiersz nadpisania w tym języku; `overrideLanguages` wymienia wszystkie języki, w których jest nadpisanie; `directives` zawiera obowiązującą tam dyrektywę dla robotów i stronę kanoniczną oraz, dla każdego kanału sprzedaży, informację, gdzie strona kanoniczna obowiązuje |
| `PUT /api/v1/admin/seo/meta/:entityType/:entityId` | administrator (`catalog:write`) | Utworzenie lub aktualizacja nadpisania kategorii lub strony CMS w danym języku (`locale` w treści żądania), łącznie z `robots` i `canonical`; odrzucona strona kanoniczna daje odpowiedź `422 SEO_CANONICAL_INVALID`, a produkt — `422 VALIDATION_FAILED` |
| `DELETE /api/v1/admin/seo/meta/:entityType/:entityId` | administrator (`catalog:write`) | Usunięcie nadpisania kategorii lub strony CMS w danym języku (`?locale=`); dla produktu odpowiedź to `422 VALIDATION_FAILED` |
| `GET /api/v1/admin/seo/meta-imports` | administrator (`catalog:write`) | 20 ostatnich importów arkusza metadanych SEO, od najnowszego: kiedy, nazwa pliku, kto, liczby i czy import można jeszcze cofnąć |
| `POST /api/v1/admin/seo/meta-imports/:id/revert` | administrator (`catalog:write`) | Cofnięcie jednego z nich: każde nadpisanie kategorii lub strony CMS wraca do stanu sprzed importu, z wyjątkiem zmienionych później i tych, których stronę usunięto; te zostają i trafiają na listę konfliktów. Dla importu już cofniętego albo spoza 20 ostatnich odpowiedź to `409 SEO_META_IMPORT_NOT_REVERTIBLE` |

## Roboty wyszukiwarek {#search-engine-robots}

**Ustawienia → SEO → Domyślna dyrektywa dla robotów** decyduje o tym, co wyszukiwarki dowiadują się o każdej
stronie sklepu danego kanału sprzedaży. To przełącznik, którym można wyłączyć cały sklep
z wyników wyszukiwania — kopię testową, wersję demonstracyjną, sklep przed otwarciem — bez
zmieniania jakiejkolwiek strony.

| Wybór | O co prosi wyszukiwarki |
| --- | --- |
| `INDEX, FOLLOW` (domyślnie) | o nic: każda strona mówi to, co mówiła wcześniej |
| `NOINDEX, FOLLOW` | aby nie pokazywały stron sklepu w wynikach, ale podążały za ich linkami |
| `INDEX, NOFOLLOW` | aby pokazywały strony, ale nie podążały za ich linkami |
| `NOINDEX, NOFOLLOW` | aby nie pokazywały stron i nie podążały za ich linkami |

Cztery opcje to same dyrektywy i w każdym języku wyglądają tak samo. Jak każde ustawienie, to
również ma wartość dla wszystkich kanałów sprzedaży oraz wartości dla poszczególnych kanałów;
własna wartość kanału ma pierwszeństwo, a jej zresetowanie przywraca dziedziczenie. Zmiana
wymaga uprawnienia `settings:write` i jest zapisywana w dzienniku audytu: kto ją wprowadził,
kiedy i jaką wartość zapisał. Paleta poleceń (⌘K / CTRL+K) otwiera ekran Ustawień pod hasłem
*Roboty wyszukiwarek*.

### Co robi z tym sklep

Dla kanału, którego ustawienie coś ogranicza, sklep dodaje dyrektywę do odpowiedzi wysyłanych
dla tego kanału, w dwóch postaciach:

- nagłówek odpowiedzi `X-Robots-Tag` — na każdej stronie, także na stronach „nie znaleziono"
  (`404`) i na stronie offline, w `/sitemap.xml` i plikach mapy witryny, na zoptymalizowanych
  obrazach (`/_next/image`) i na plikach z katalogu `public/`;
- jeden dodatkowy element `<meta name="robots">` w sekcji `<head>` stron, które sklep renderuje
  dla żądania.

Trzy rodzaje odpowiedzi są poza tym zakresem i żadnego z nich wyszukiwarka nie indeksuje:

- pliki skryptów i stylów samego builda w `/_next/static` nie mają ani nagłówka, ani elementu;
- przekierowanie zadeklarowane w pliku `next.config.js` sklepu (na przykład dawne adresy
  `/cms/…`) nie ma ani jednego, ani drugiego — odpowiedź powstaje, zanim uruchomi się
  middleware sklepu;
- strony „nie znaleziono" (`404`) i statycznie zbudowana strona `/offline` mają nagłówek, ale
  nie mają dodatkowego elementu. Obie same deklarują `noindex, nofollow`.

**Ustawienie wyłącznie dodaje ograniczenia.** Strona, która sama deklaruje `noindex` — koszyk,
kasa, strony konta — zachowuje własny tag niezależnie od wyboru, a wtedy ma dwa tagi robots.
Wyszukiwarka, która odczytuje kilka dyrektyw robots dla jednego adresu, stosuje najbardziej
restrykcyjną z nich, więc ustawienie nigdy nie sprawi, że prywatna strona stanie się
indeksowalna. Przy `INDEX, FOLLOW` nic nie jest dodawane, a odpowiedzi sklepu są takie same jak
przed wprowadzeniem tego ustawienia.

### Dlaczego `robots.txt` pozostaje otwarty

*Domyślna dyrektywa dla robotów* nie zmienia pliku `robots.txt`, a kanał z `NOINDEX` nie może go zamykać wpisem
`Disallow: /`. Robot musi pobrać stronę, żeby odczytać, że nie wolno jej indeksować; strona,
której nie wolno mu pobrać, nadal może trafić do wyników — po samym adresie — jeśli linkują do
niej inne witryny.

To samo dotyczy tego, co operator wpisuje do pliku — zobacz niżej
[*Nie używaj ich, aby zniknąć z wyników wyszukiwania*](#nie-używaj-ich-aby-zniknąć-z-wyników-wyszukiwania).

### Ile trwa wprowadzenie zmiany

Sklep pyta backend o politykę kanału najwyżej raz na minutę, więc zapisana zmiana obowiązuje
w sklepie w ciągu minuty lub dwóch. Wyszukiwarki uwzględniają ją przy kolejnej wizycie na każdej
stronie, co trwa dni lub tygodnie; strona, która jest już w indeksie, znika z niego dopiero po
ponownym odwiedzeniu przez robota.

Odczyt polityki nie spowalnia sklepu, gdy backend odpowiada wolno. Sklep, który zna już politykę
kanału, daje odświeżeniu ułamek sekundy, a potem dalej serwuje to, co zna, i pozwala odświeżeniu
dokończyć się w tle.

### Gdy moduł jest wyłączony

Wyłączenie modułu `seo` na ekranie modułów platformy wycofuje ustawienie: sklep w ciągu minuty
lub dwóch przestaje wysyłać nagłówek i dodatkowy tag, więc **kanał ustawiony na `NOINDEX` znów
staje się indeksowalny**. Ustawienie przechodzi w tryb tylko do odczytu i zachowuje zapisaną
wartość, pozycje w palecie poleceń znikają, a `GET /api/v1/storefront/seo/robots-policy`
odpowiada `503` `MODULE_DISABLED`. Ponowne włączenie modułu przywraca działanie zapisanej
wartości.

**Wyłączenie `seo` wycofuje też mapę witryny każdego kanału.** `/sitemap.xml` i każdy plik, który
wskazywała, odpowiadają „nie znaleziono”, a `robots.txt` nie wskazuje żadnej mapy, więc
wyszukiwarki tracą możliwość odkrywania stron sklepu dzięki mapie witryny. Gdy moduł jest
wyłączony, nic nie jest budowane i nic, co zbudowano, nie jest usuwane. Po ponownym włączeniu
serwowana jest ostatnio zbudowana mapa, a mapa każdego kanału jest odświeżana o to, co zmieniło się
w międzyczasie — zobacz [Mapa witryny](#mapa-witryny).

Własne instrukcje `robots.txt` są wycofywane razem z nim, na tych samych zasadach: plik
`robots.txt` wraca do reguł generowanych przez sklep, bez wiersza `Sitemap:`, i pozostaje dostępny, ustawienie
przechodzi w tryb tylko do odczytu i zachowuje tekst, a po ponownym włączeniu modułu tekst jest
znów serwowany.

Plik `llms.txt` znika razem z modułem, i to w całości: gdy moduł jest wyłączony, sklep odpowiada
na `/llms.txt` „nie znaleziono”, ponieważ cały ten plik należy do tej funkcji. Dodatkowa treść
pozostaje zapisana, jej ustawienie przechodzi w tryb tylko do odczytu, a po ponownym włączeniu
modułu plik jest znów serwowany.

Wycofywana jest też dyrektywa na [filtrowanych listach](#filtered-listings).

### Dwa ograniczenia

- **Pliki serwowane przez backend nie są objęte.** Zdjęcia produktów i inne przesłane media
  serwuje backend, pod własnym adresem, bez nagłówka `X-Robots-Tag`. Strony kanału z `NOINDEX`
  znikają z wyszukiwarek; pliki jego obrazów nadal może znaleźć wyszukiwarka grafiki, która
  trafi do nich bezpośrednio.
- **Świeżo uruchomiony sklep jeszcze nic nie wie.** Sklep przechowuje ostatnio odczytaną
  politykę w pamięci własnego procesu i stosuje ją dalej, gdy backend jest niedostępny. Sklep
  uruchomiony w czasie, gdy backend jest niedostępny, nie ma czego zastosować i do pierwszego
  udanego odczytu serwuje strony tego kanału bez domyślnej dyrektywy. To także jedyny moment,
  w którym odpowiedź czeka na politykę: na pierwszy odczyt kanału po uruchomieniu sklep czeka
  do dwóch sekund, jeden raz. Żadna strona nigdy nie kończy się błędem dlatego, że nie udało się
  odczytać polityki.

### Sklep utworzony przed tą funkcją

Dyrektywę nakładają pliki samego sklepu: `middleware.ts` i `app/layout.tsx`, własne
instrukcje — jego plik `app/robots.txt/route.ts`, a `llms.txt` — jego plik
`app/llms.txt/route.ts`. Sklep utworzony z wcześniejszego wydania
działa dalej ze zaktualizowanym backendem, ale **ignoruje te ustawienia**, dopóki te pliki nie
zostaną zaktualizowane: ekran Ustawień pokazuje wybór i tekst, a nic w takim sklepie ich nie
stosuje — jego `robots.txt` pozostaje plikiem, z którym sklep został zbudowany, a pliku
`llms.txt` nie ma wcale. Ekran Ustawień
informuje o tym tam, gdzie ma na to dowód: gdy sklep odpowiada backendowi, nie potwierdzając,
że obsługuje te ustawienia, wiersz *Domyślna dyrektywa dla robotów* i oba podglądy informują, że sklep może
działać w starszej wersji, która ich nie stosuje. Lista plików do
skopiowania oraz plik do usunięcia są podane w informacjach o wydaniu: sklep, który zachowa stary
plik `app/robots.ts` obok nowej trasy, nadal serwuje stary plik, a build tego nie zgłasza.

### Dla własnego sklepu

`GET /api/v1/storefront/seo/robots-policy` jest publiczny i ustala kanał sprzedaży na podstawie
nagłówka `X-Sales-Channel` żądania, a gdy go brak — przyjmuje domyślny kanał systemowy:

```json
{ "data": { "index": false, "follow": false } }
```

Odpowiedź jest wysyłana z `Cache-Control: no-store`; zakłada się, że buforuje ją odbiorca.
Schemat to `storefrontRobotsPolicyResponseSchema` w `@endora-commerce/contracts`; odbiorca
powinien ignorować pola, których nie zna, aby kolejne wydanie mogło dodać nowe.

Statusy należy traktować różnie. `503` z `error.code: "MODULE_DISABLED"` oraz `404` oznaczają,
że polityki nie ma — nie należy stosować żadnej. Każdy inny błąd, także `500`, oznacza, że
polityki nie udało się odczytać: należy zachować ostatnio odczytaną. Punkt końcowy odpowiada
`500`, a nie „brak ograniczeń", gdy zapisana wartość nie jest jedną z czterech opcji — do czego
trzeba wiersza zapisanego z pominięciem API ustawień.

## Filtrowane listy {#filtered-listings}

Strona kategorii i `/catalog` mają osobny adres dla każdej kombinacji filtrów, a każda z nich
pokazuje część tych samych produktów. **Ustawienia → SEO → Nie indeksuj filtrowanych list** usuwa te
kombinacje z wyników wyszukiwania:

| Wybór | Lista kategorii lub katalogu z co najmniej dwoma filtrami |
| --- | --- |
| *Co najmniej dwa filtry* (domyślnie) | prosi wyszukiwarki, aby jej nie indeksowały, ale podążały za jej linkami (`noindex, follow`), i nie ma linku kanonicznego ani wersji językowych |
| *Nigdy* | wskazuje jako kanoniczną listę bez filtrów, razem z wersjami językowymi, tak jak lista z jednym filtrem |

**Co liczy się jako filtr:** każda wybrana wartość atrybutu oraz zakres cen, zawsze jako jeden filtr,
z jedną granicą czy z dwiema. Kolejność, liczba produktów na stronie, widok i numer strony się nie
liczą. Lista z jednym filtrem zachowuje link kanoniczny do listy bez filtrów.

**Dlaczego bez linku kanonicznego.** `noindex` mówi „nie pokazuj tej strony w wynikach”, a link
kanoniczny mówi „pokaż w zamian tamtą, są takie same”. Wyszukiwarka, która dostaje obie informacje,
musi wybrać i może przenieść `noindex` na samą listę. Wersje językowe dotyczą stron indeksowanych,
więc też znikają.

**Strony filtrów są zawsze indeksowalne**, niezależnie od liczby wartości filtrów, które
reprezentują: operator utworzył taką stronę po to, żeby można ją było znaleźć. To ustawienie ich nie
zmienia.

**Katalog z szukaną frazą** (`/catalog?q=…`) ma zawsze `noindex, follow`, bez linku kanonicznego i
bez wersji językowych. Pokazuje wyniki wyszukiwania, więc mówi o tym sama strona sklepu: nie ma tu
ustawienia, a wyłączenie modułu niczego w tym nie zmienia.

Ustawienie ma wartość dla wszystkich kanałów sprzedaży i wartości dla poszczególnych kanałów, a
zmiana działa w sklepie w ciągu minuty lub dwóch. **Wyłączenie modułu `seo` je wycofuje**: listy z co
najmniej dwoma filtrami znów mają link kanoniczny i wersje językowe. Tak samo zachowuje się świeżo
uruchomiony sklep, dopóki pierwszy raz nie odczyta polityki.

**Dla własnego sklepu** regułą jest opcjonalne pole `listings` w odpowiedzi
`GET /api/v1/storefront/seo/robots-policy`:

```json
{ "data": { "index": true, "follow": true, "listings": { "noindexFromFilterCount": 2 } } }
```

`null` oznacza „nigdy”, a odpowiedź bez tego pola pochodzi ze starszego backendu i oznacza brak reguły.
Gdy backend nie potrafi odczytać zapisanej wartości, odpowiada `null` i zapisuje to w logu. Funkcja
`listingIsNoindex` z `@endora-commerce/contracts` rozstrzyga na podstawie polityki o jednym stanie
listy, a `@endora-commerce/contracts/seo-listing-robots.vectors` zawiera przypadki do testów.
Middleware referencyjnego sklepu przekazuje tę liczbę stronie w nagłówku żądania, który zapisuje albo
usuwa przy każdym żądaniu, więc odwiedzający nie może go ustawić.

## Własne instrukcje `robots.txt`

**Ustawienia → SEO → Własne instrukcje robots.txt** to tekst, który sklep dopisuje do pliku
`robots.txt` kanału sprzedaży — reguły dla konkretnego robota, dodatkowy wpis `Disallow`,
`Crawl-delay`. Domyślnie jest pusty, a pusty tekst pozostawia plik dokładnie takim, jaki był.

### Co zawiera plik i w jakiej kolejności

1. **Reguły generowane przez sklep.** Zamykają rodziny adresów, które nigdy nie są indeksowane —
   koszyk, kasę, konto, strony logowania, `/api/` — a gdy kanał udostępnia mapę witryny, wskazują
   ją w wierszu `Sitemap:` (zobacz [robots.txt i llms.txt](#sitemap-robots-and-llms)). Odzwierciedlają
   trasy samego sklepu; nie są ustawieniem i na ekranie Ustawień nie da się ich edytować ani
   usunąć.
2. **Pusty wiersz.**
3. **Twój tekst**, w takiej postaci, w jakiej został wpisany.

Na przykład po zapisaniu dla kanału wierszy `User-agent: GPTBot` i `Disallow: /`:

```text
User-Agent: *
Allow: /
Disallow: /api/
Disallow: /account
…
Disallow: /offline

Sitemap: https://shop.example.com/sitemap.xml

User-agent: GPTBot
Disallow: /
```

Tekst jest serwowany **tak, jak został wpisany**: każdy znak zostaje zachowany, w tej samej
kolejności — wcięcia, puste wiersze, komentarze. Ujednolicane są dwie rzeczy dotyczące końców
wierszy: każdy koniec wiersza jest serwowany jako znak nowego wiersza (LF), niezależnie od tego,
jak tekst został zapisany, a plik zawsze kończy się dokładnie jednym. Pomijany jest też jeden
niewidoczny znak: znacznik kolejności bajtów (BOM) na samym początku tekstu, który niektóre
edytory dodają przy zapisie pliku — robot nie rozpoznałby wiersza, do którego jest doklejony.
Nic w tekście nie jest sprawdzane ani poprawiane; wiersz, którego robot nie rozumie, jest
serwowany jak każdy inny.

**Grupa napisana dla jednego robota zastępuje dla niego reguły generowane.** Robot stosuje się
do grupy, która go wymienia, i pomija wtedy grupę `*`, więc po wierszu `User-agent: GPTBot`
i Twoich regułach GPTBot nie widzi już generowanych wierszy `Disallow`. Powtórz je w tej grupie,
jeśli nadal mają go obowiązywać. Samych wierszy generowanych nie da się zmienić, ale wpis `Allow`
tej samej długości co generowany `Disallow` ma przed nim pierwszeństwo. To, czy stronę można
indeksować, nie zależy od żadnej z tych rzeczy: strony zamykane przez te reguły same deklarują
`noindex`.

Jak każde ustawienie, to również ma wartość dla wszystkich kanałów sprzedaży oraz wartości dla
poszczególnych kanałów, a własna wartość kanału ma pierwszeństwo — także pusta, która sprawia,
że kanał nie ma własnych instrukcji niezależnie od tekstu dla wszystkich kanałów. Tekst jednego
kanału nigdy nie trafia do pliku innego kanału. **Reset** usuwa własny tekst kanału, więc kanał
znów dziedziczy tekst dla wszystkich kanałów; zresetowanie także jego pozostawia same reguły
generowane. Zmiana tekstu wymaga uprawnienia `settings:write` i jest zapisywana w dzienniku
audytu.

### Podgląd

Pod polem ekran Ustawień pokazuje plik `robots.txt`, który serwuje sklep danego kanału
sprzedaży, jako **jeden blok, który jest tym plikiem** — ten sam tekst, linia po linii, który
pobiera robot:

- najpierw linie generowane przez sklep, wraz z jego linią `Sitemap:`, oznaczone etykietą
  **Generowane przez sklep · tylko do odczytu**. Należą do sklepu, a panel administracyjny za
  każdym razem pyta o nie sklep, zamiast przechowywać kopię, która mogłaby się zdezaktualizować;
- potem pusta linia, a po niej Twoje linie, oznaczone paskiem po lewej stronie i etykietą
  **Twoje instrukcje**.

Nagłówek mówi, na który plik patrzysz. Gdy nic nie czeka na zapisanie, jest to **robots.txt
serwowany obecnie**. Gdy tylko pole zaczyna różnić się od zapisanej wartości, blok podąża za
tym, co wpisujesz, a nagłówek zmienia się na **robots.txt po zapisaniu** — plik, który sklep
będzie serwował po zapisaniu; do tego czasu sklep nadal serwuje poprzednią wersję, o czym
podgląd informuje. Podgląd niczego nie zmienia w tym, co serwuje sklep.

Podgląd dotyczy kanału sprzedaży wybranego u góry ekranu Ustawień. W trybie **Wszystkie
kanały** pokazuje wynik dla jednego kanału, który wybierasz w podglądzie, i wymienia kanały
mające własną wartość — tekst dla wszystkich kanałów ich nie dotyczy, a po wybraniu jednego
z nich podgląd pokazuje plik, który ten kanał faktycznie serwuje. Administratorowi, który nie
może wyświetlać listy kanałów sprzedaży, pokazywany jest domyślny kanał systemowy.

W kanale sprzedaży, w którym *Domyślna dyrektywa dla robotów* ma wartość `NOINDEX`, podgląd informuje, że
`robots.txt` celowo pozostaje otwarty, i ostrzega, gdy Twój tekst zabrania wszystkim robotom
pobierania czegokolwiek (`Disallow: /`) — zobacz
[dlaczego `robots.txt` pozostaje otwarty](#dlaczego-robotstxt-pozostaje-otwarty).

Administrator, który może przeglądać ustawienia, ale nie może ich zmieniać, również widzi
podgląd.

#### Gdy podgląd nie może pokazać pliku

Podgląd nigdy nie pokazuje reguł, których przed chwilą nie pobrał. W każdym z poniższych
przypadków Twój własny tekst jest nadal widoczny, osobno, a zapisywanie działa jak zwykle:

| Komunikat w podglądzie | Co oznacza | Co zrobić |
| --- | --- | --- |
| *Nie udało się połączyć ze sklepem* | Sklep nie odpowiedział w ciągu trzech sekund, odrzucił połączenie, odpowiedział błędem lub przekierowaniem albo czymś, co nie jest tekstowym plikiem `robots.txt` | Sprawdź, czy sklep działa i czy **Storefront URL** kanału to jego rzeczywisty adres — taki, pod którym sklep sam odpowiada, a nie taki, który do niego przekierowuje. **Sprawdź ponownie** pyta jeszcze raz. Przyczynę podaje log serwera |
| *Ten kanał sprzedaży nie ma skonfigurowanego adresu sklepu* | Nie ustawiono ani ustawienia **Storefront URL** kanału, ani zmiennej `STOREFRONT_BASE_URL`, więc nie ma adresu, pod który można zapytać | Ustaw **Ustawienia → Sales Channels → Storefront URL** dla tego kanału |
| *Ten sklep nie potwierdził, że obsługuje własne instrukcje* | Sklep odpowiedział plikiem `robots.txt`, ale bez nagłówka, którym przedstawia się aktualny sklep. Najczęściej działa w wersji sprzed tej funkcji, która serwuje wyłącznie reguły generowane — pokazane jako plik — i ignoruje Twój tekst oraz *Domyślna dyrektywa dla robotów*. Tak samo wygląda serwer proxy usuwający ten nagłówek oraz sklep zaktualizowany tylko częściowo | Zaktualizuj sklep — zobacz [sklep utworzony przed tą funkcją](#sklep-utworzony-przed-tą-funkcją) — i sprawdź poleceniem `curl -sI <sklep>/robots.txt`, czy dociera nagłówek `X-Endora-Crawler-Files`. Odpowiadający komunikat pojawia się w wierszu *Domyślna dyrektywa dla robotów* |
| *Ten adres jest wspólny dla wszystkich kanałów sprzedaży* | Adres pochodzi ze zmiennej `STOREFRONT_BASE_URL`, jednej dla wszystkich kanałów, więc podgląd dotyczy tego wspólnego sklepu | Nic, jeśli instancja ma jeden sklep. Gdy każdy kanał ma własny sklep, ustaw **Storefront URL** każdego kanału |

#### O co backend pyta sklep

Aby pokazać reguły generowane, backend wysyła jedno żądanie do sklepu danego kanału:
`GET <origin adresu sklepu kanału>/robots.txt?part=system`, z kodem kanału w nagłówku
`X-Sales-Channel`. Żądanie jest wysyłane wyłącznie dla zalogowanego administratora, który może
przeglądać ustawienia, wyłącznie pod skonfigurowany adres — nic z tego, co wysyła przeglądarka
administratora, nie jest jego częścią — i wyłącznie do originu tego adresu: ścieżka i parametry
zapisane w skonfigurowanym adresie nie są używane, ponieważ `robots.txt` znajduje się
w katalogu głównym witryny. Żądanie nie podąża za przekierowaniami, czeka najwyżej trzy sekundy,
odczytuje najwyżej 512 KiB, przyjmuje wyłącznie `text/plain` i nie wysyła ciasteczek ani danych
uwierzytelniających. Nic z odpowiedzi nie jest zapisywane.

Sklep musi więc być osiągalny **z backendu** pod skonfigurowanym adresem. Sklep, który jest
publiczny, ale nieosiągalny z sieci backendu, w podglądzie jest pokazywany jako niedostępny,
a poza tym działa bez zmian.

### Limit rozmiaru

Tekst może mieć najwyżej **64 KiB** (65 536 bajtów w UTF-8 — litera spoza ASCII zajmuje dwa
bajty lub więcej). Większy tekst jest odrzucany przy zapisie, z komunikatem podającym limit,
a tekst zapisany wcześniej nadal obowiązuje. Wyszukiwarki czytają tylko pierwsze 500 KiB pliku
`robots.txt`; limit sprawia, że cały plik mieści się w tym z dużym zapasem.

### Nie używaj ich, aby zniknąć z wyników wyszukiwania

Plik `robots.txt` określa, co robot może **pobrać**. Nie określa, co wyszukiwarka **pokazuje**.
Strona, której nie wolno pobrać, nadal może pojawić się w wynikach — po samym adresie, bez
opisu — jeśli linkują do niej inne witryny.

Aby wyłączyć sklep z wyników wyszukiwania, ustaw *Domyślna dyrektywa dla robotów* na `NOINDEX`. I nie dodawaj do
tego `Disallow: /`: robot, któremu nie wolno pobrać strony, nigdy nie odczyta umieszczonego na
niej `noindex`, więc reguła, która wygląda na mocniejszą, wyłącza tę, która działa. Nic, co
zostanie tu wpisane, nie sprawi, że strona deklarująca `noindex` stanie się indeksowalna; może
najwyżej sprawić, że roboty tego nie zobaczą.

### Za serwerem proxy lub siecią CDN

Plik jest inny dla każdego kanału sprzedaży, a sklep rozpoznaje kanał po nagłówku żądania
`X-Sales-Channel`. Wysyła plik z nagłówkami `Cache-Control: public, max-age=60`
i `Vary: X-Sales-Channel`. Dla tego, co stoi przed sklepem obsługującym więcej niż jeden kanał,
wynikają z tego dwie rzeczy:

- serwer proxy musi sam ustawiać `X-Sales-Channel`, osobno dla każdego hosta, i nie może
  przepuszczać wartości przysłanej przez odwiedzającego — inaczej odwiedzający sam wybiera, czyj
  plik zobaczy;
- współdzielona pamięć podręczna, która pomija `Vary` dla takiego nagłówka, musi uwzględniać go
  w kluczu pamięci podręcznej albo w ogóle nie przechowywać `/robots.txt` — inaczej plik jednego
  kanału zostanie podany dla innego.

Sklep obsługujący jeden kanał nie potrzebuje żadnej z nich; jego serwer proxy może ten nagłówek
usuwać.

### Ile trwa wprowadzenie zmiany w pliku

Sklep pyta backend o tekst kanału najwyżej raz na minutę i pozwala robotowi przechowywać plik
przez kolejną minutę, więc zapisana zmiana jest serwowana w ciągu około dwóch minut. Wyszukiwarki
pobierają `robots.txt` według własnego harmonogramu, zwykle mniej więcej raz na dobę.

### Gdy tekstu nie da się odczytać

Sklep, który choć raz odczytał tekst kanału, serwuje tę wersję tak długo, jak długo backend
jest niedostępny. Sklep, który tego nie zrobił — uruchomiony w czasie, gdy backend nie
działał — do pierwszego udanego odczytu odpowiada na `robots.txt` kodem `503`
z `Retry-After: 120`, zamiast serwować same reguły generowane.

To celowe i różni się od zachowania stron. Plik `robots.txt` zwrócony z kodem `200` jest pełnym
oświadczeniem o tym, co wolno pobierać, więc plik, w którym po cichu zabrakłoby Twoich wierszy
`Disallow`, byłby zgodą, której nie udzielono. Wyszukiwarka odczytuje `503` jako „zapytaj
później” i nadal korzysta z kopii, którą już ma. Żaden klient nie czyta tego pliku, więc nic, co
widzi klient, od niego nie zależy.

Na pierwszy odczyt kanału po uruchomieniu sklep czeka do dwóch sekund — a żądanie pliku
`robots.txt` wykonuje dwa takie odczyty jeden po drugim: domyślnej polityki robots kanału,
a potem jego tekstu. Gdy backend przyjmuje połączenia, ale nie odpowiada, pierwsze żądanie może
więc trwać od czterech do pięciu sekund. Następnie sklep przez pięć sekund nie pyta ponownie
i odpowiada od razu. Gdy moduł `seo` jest wyłączony oraz gdy backend nie ma tej funkcji, sklep
serwuje same reguły generowane z kodem `200` — to są odpowiedzi, a nie błędy. Gdy `seo` jest
wyłączony, nie ma w nich wiersza `Sitemap:`.

### Odczyt tekstu we własnym sklepie

`GET /api/v1/storefront/seo/crawler-files` jest publiczny i ustala kanał sprzedaży tak samo jak
`robots-policy`:

```json
{
  "data": {
    "index": true,
    "follow": true,
    "robotsTxtCustom": "User-agent: GPTBot\nDisallow: /\n",
    "llmsTxtAdditional": "## About\n\nWe sell bolts.\n",
    "shop": { "name": "Endora Demo" },
    "anonymousAccess": true,
    "sitemapUrl": "https://shop.example.com/sitemap.xml"
  }
}
```

`robotsTxtCustom` i `llmsTxtAdditional` to teksty ustalone dla kanału, dokładnie w zapisanej
postaci — backend nie zmienia w nich żadnego znaku, także końców wierszy. `index` i `follow`
powtarzają politykę kanału, a `shop.name` to skonfigurowana nazwa sklepu albo pusty ciąg znaków.
`anonymousAccess` ma wartość `false` w sklepie zamkniętym dla anonimowych odwiedzających — zob.
[w sklepie zamkniętym dla anonimowych odwiedzających](#w-sklepie-zamkniętym-dla-anonimowych-odwiedzających);
backend sprzed tego ustawienia go nie wysyła, a jego brak oznacza `true`. W odróżnieniu od
wszystkich innych anonimowych odczytów takiego sklepu na ten odczyt jest udzielana odpowiedź.
`sitemapUrl` to adres indeksu map witryny kanału, który wskazuje wiersz `Sitemap:` w `robots.txt`
i link do mapy w `llms.txt`; ma wartość `null`, gdy kanał nie udostępnia mapy witryny (zobacz
[kanały bez mapy witryny](#kanały-bez-mapy-witryny)), a backend sprzed indeksu map witryny go nie
wysyła.
Schemat to `storefrontCrawlerFilesResponseSchema` w `@endora-commerce/contracts`; pakiet
eksportuje też `composeCrawlerFile(base, extra)` — funkcję, którą referencyjny sklep łączy to, co
generuje, z tekstem — oraz `CRAWLER_TEXT_MAX_BYTES`.

Odpowiedź jest wysyłana z `Cache-Control: no-store`. Statusy należy traktować tak jak dla
`robots-policy`: `503` `MODULE_DISABLED` oraz `404` oznaczają, że własnego tekstu nie ma; każdy
inny błąd, także `500`, oznacza, że tekstu nie udało się odczytać, a wtedy `robots.txt` powinien
być ostatnio serwowaną wersją albo odpowiedzią `503` — nie plikiem bez tekstu.

**Części odpowiedzi zawodzą niezależnie od siebie.** Zapisana wartość, której nie można
serwować, wymaga wiersza zapisanego z pominięciem API ustawień, a to, co punkt końcowy z nią
robi, zależy od tego, który plik jej potrzebuje:

- nieczytelne instrukcje `robots.txt` — wartość, która nie jest tekstem albo jest dłuższa, niż
  można zapisać — powodują błąd całej odpowiedzi, `500`, zamiast odpowiedzi z pustym tekstem;
- nieczytelna wartość ustawienia *Domyślna dyrektywa dla robotów* albo nieczytelna treść `llms.txt` jest
  **wymieniana z nazwy** w dodatkowym polu, `"unreadable": ["policy"]` albo
  `["llmsTxtAdditional"]`, a reszta odpowiedzi jest podawana. `index` i `follow` mają wtedy
  wartość `false`, a `llmsTxtAdditional` jest puste; żadnego z nich nie należy brać za zapisaną
  wartość.

Dlatego plik `robots.txt`, który nie potrzebuje żadnej z tych rzeczy, jest nadal serwowany
w kanale, którego wiersz *Domyślna dyrektywa dla robotów* zawiera coś, czego nikt nie potrafi zinterpretować,
a plik `llms.txt`, który potrzebuje obu, nie jest: dopóki którakolwiek jest wymieniona, należy
odpowiadać `503`. Pola nie ma, gdy wszystko udało się odczytać; nieznane nazwy należy pomijać.
Sam punkt `robots-policy` nadal odpowiada dla takiego wiersza `500`, więc strony zachowują
ostatnio znaną dyrektywę.

`robots.txt` referencyjnego sklepu odpowiada też na `GET /robots.txt?part=system` samymi
regułami generowanymi, a jego `llms.txt` odpowiada na `GET /llms.txt?part=base` samą częścią
generowaną — obie odpowiedzi mają nagłówek `Cache-Control: no-store`, ponieważ każda jest plikiem
bez tekstu operatora pod adresem, który pamięć podręczna mogłaby pomylić z właściwym — i każdą
odpowiedź obu plików oznacza nagłówkiem `X-Endora-Crawler-Files: 1`.

## Dodatkowa treść `llms.txt`

`llms.txt` to plik tekstowy w katalogu głównym witryny, który mówi asystentom AI, czym jest
witryna i gdzie zaczyna się jej publiczna treść — konwencja nowsza i mniej ustalona niż
`robots.txt` ([llmstxt.org](https://llmstxt.org)). Sklep serwuje taki plik dla każdego kanału sprzedaży, pod
adresem `/llms.txt`, a **Ustawienia → SEO → Dodatkowa treść llms.txt** to tekst, który do niego
dodaje. Ustawienie jest domyślnie puste, a plik składa się wtedy z samej części generowanej.

### Co zawiera plik i w jakiej kolejności

1. **Część generowana przez sklep**: nazwa sklepu jako nagłówek, linki do jego głównych
   publicznych stron — strony głównej, katalogu, strony kontaktowej, bloga — oraz link do mapy
   witryny kanału, każdy z pełnym adresem. Gdy język domyślny kanału ma prefiks w ścieżce, strony są
   linkowane pod nim (`/pl/catalog`), więc żaden link nie odpowiada przekierowaniem.
2. **Pusty wiersz.**
3. **Twój tekst**, dokładnie tak, jak został wpisany — opis sklepu, linki do stron, które
   asystent powinien przeczytać w pierwszej kolejności, wszystko, na co pozwala konwencja.

Na przykład z krótkim opisem zapisanym dla kanału:

```text
# Endora Demo

## Pages

- [Home](https://shop.example.com/)
- [Catalog](https://shop.example.com/catalog)
- [Contact](https://shop.example.com/kontakt)
- [Blog](https://shop.example.com/blog)

## Sitemap

- [Sitemap](https://shop.example.com/sitemap.xml)

## About

We sell industrial fasteners to businesses across Poland.
```

Nazwa sklepu to ustawienie **Shop name** kanału sprzedaży; kanał bez nazwy jest nazywany adresem
hosta sklepu. Część generowana wymienia wyłącznie strony publiczne, które wolno indeksować — stałe
strony z pliku `sitemap-pages.xml` mapy witryny, a po nich blog — i nigdy adresu, który `robots.txt`
zamyka przed robotami (koszyk, zamówienie, konto, strony logowania), ani strony wyszukiwania, która
nigdy nie jest indeksowana. Strona z listy, której w danej chwili nie ma, jest pomijana: link do
bloga nie jest wpisywany, gdy moduł `blog` jest wyłączony albo kanał nie ma bloga. Link do bloga
podaje adres, pod którym blog jest dostępny w domyślnym języku kanału, z prefiksem języka i
prefiksem bloga, więc otwiera się bez przekierowania. Linki do stron
używają adresu sklepu danego kanału: jego ustawienia **Storefront URL**, a gdy go nie ma —
`STOREFRONT_BASE_URL` backendu, sprowadzonego do samego originu. To ten sam origin, który podaje
mapa witryny kanału i który strony kanału wskazują w linkach kanonicznych. Sklep obsługujący kilka
kanałów sprzedaży pod różnymi hostami podaje w pliku każdego kanału jego własny host. Dopiero gdy
żadna z tych wartości nie jest ustawiona, linki używają `NEXT_PUBLIC_SITE_URL` z czasu budowania
sklepu. Link do mapy witryny to mapa
kanału w postaci, w jakiej udostępnia ją backend, pod adresem sklepu tego kanału, a sekcji
*Sitemap* nie ma, gdy kanał nie udostępnia żadnej mapy. Część generowana jest po angielsku i nie można jej edytować na ekranie
Ustawień.

Twój tekst jest serwowany **tak, jak został wpisany**, na tych samych zasadach co instrukcje
`robots.txt`: każdy znak zostaje zachowany, końce wierszy są serwowane jako znak LF, plik kończy
się dokładnie jednym, a znacznik kolejności bajtów na samym początku jest pomijany. Jak każde
ustawienie przyjmuje wartość dla wszystkich kanałów sprzedaży i wartość dla każdego kanału,
wartość kanału ma pierwszeństwo — także pusta — a tekst jednego kanału nigdy nie jest serwowany
w pliku innego kanału. **Reset** usuwa własny tekst kanału. Zmiana wymaga uprawnienia
`settings:write` i jest zapisywana w dzienniku audytu. Tekst może mieć najwyżej **64 KiB**, czyli
tyle, ile instrukcje `robots.txt`, a dłuższy jest odrzucany z komunikatem, który podaje limit.

### Kiedy plik `llms.txt` nie jest serwowany

**Kanał sprzedaży, którego ustawienie *Domyślna dyrektywa dla robotów* ma wartość `NOINDEX`, nie ma pliku
`llms.txt`**, niezależnie od dodatkowej treści: sklep odpowiada na `/llms.txt` „nie znaleziono”.
Sklep, który prosi wyszukiwarki, aby trzymały się z daleka, nie zaprasza jednocześnie asystentów
AI. Tekst pozostaje zapisany i jest znów serwowany, gdy tylko kanał zezwoli na indeksowanie.
Samo `NOFOLLOW` niczego nie wycofuje.

Plik nie jest też serwowany, gdy moduł `seo` jest wyłączony — zobacz
[gdy moduł jest wyłączony](#gdy-moduł-jest-wyłączony).

To jedyne miejsce, w którym oba pliki się różnią. `robots.txt` jest serwowany w każdym stanie
i w kanale z `NOINDEX` celowo pozostaje otwarty; `llms.txt` jest wycofywany.

### Podgląd pliku `llms.txt`

Pod polem ekran Ustawień pokazuje plik `llms.txt` serwowany przez sklep danego kanału sprzedaży,
tak samo jak [podgląd `robots.txt`](#podgląd): **jeden blok, który jest plikiem**, najpierw
linie generowane, a potem Twoje linie oznaczone paskiem i etykietą **Twoja treść**, pod
nagłówkiem **llms.txt serwowany obecnie** albo — gdy pole różni się od zapisanej wartości —
**llms.txt po zapisaniu**. Wybór kanału w trybie **Wszystkie kanały**, informacja o kanałach
z własną wartością oraz komunikaty dla sklepu, z którym nie można się połączyć albo który nie ma
skonfigurowanego adresu, są takie same jak tam.

W kanale sprzedaży, którego ustawienie *Domyślna dyrektywa dla robotów* ma wartość `NOINDEX`, nie ma pliku do
pokazania i podgląd informuje o tym zamiast bloku: **llms.txt nie jest serwowany**, wraz
z przyczyną. Zmiana ustawienia *Domyślna dyrektywa dla robotów* z powrotem i jej zapisanie przywraca blok.

Komunikat *Ten sklep nie potwierdził, że serwuje plik llms.txt* oznacza, że sklep odpowiedział
bez nagłówka, którym przedstawia się aktualny sklep — najczęściej dlatego, że działa w wersji,
w której pliku `llms.txt` w ogóle nie ma. Zobacz
[sklep utworzony przed tą funkcją](#sklep-utworzony-przed-tą-funkcją).

Aby pokazać część generowaną, backend pyta sklep kanału o `/llms.txt?part=base`, dokładnie na
zasadach opisanych w części [o co backend pyta sklep](#o-co-backend-pyta-sklep). Jedna różnica
w tym, czego odpowiedź pozwala się dowiedzieć administratorowi z prawem odczytu ustawień: gdy
skonfigurowany adres odpowiada „nie znaleziono” bez nagłówka sklepu, ten podgląd informuje, że
sklep nie potwierdził, że serwuje plik, a nie że nie udało się z nim połączyć — adres, pod
którym odpowiada jakiś serwer WWW, da się więc odróżnić od adresu, pod którym nie odpowiada nic.

### Ile trwa wprowadzenie zmiany i co się dzieje, gdy pliku nie da się odczytać

Tak jak w przypadku `robots.txt`: zapisana zmiana — tekstu albo ustawienia *Domyślna dyrektywa dla robotów* —
jest serwowana w ciągu około dwóch minut, a plik jest wysyłany z nagłówkami
`Cache-Control: public, max-age=60` i `Vary: X-Sales-Channel`, więc to, co stoi
[przed sklepem](#za-serwerem-proxy-lub-siecią-cdn), musi traktować `/llms.txt` tak samo jak
`/robots.txt`. Odpowiedź „nie znaleziono” jest wysyłana z `Cache-Control: no-store`.

Sklep, który raz odczytał konfigurację kanału, serwuje tę wersję pliku dalej, gdy backend jest
niedostępny. Sklep, który jej nie odczytał, odpowiada na `/llms.txt` kodem `503` z nagłówkiem
`Retry-After: 120` aż do pierwszego udanego odczytu — nigdy plikiem bez Twojego tekstu i nigdy
plikiem w kanale, który mógł zostać ustawiony na `NOINDEX`.

## W sklepie zamkniętym dla anonimowych odwiedzających

Kanał sprzedaży z wyłączonym przełącznikiem *otwarty dla anonimowych odwiedzających* każdemu
anonimowemu odwiedzającemu — a robot nim jest — pokazuje stronę logowania. Nie ma w nim niczego do
pobrania, umieszczenia w wynikach ani przeczytania i nie ma on mapy witryny. Pliki
`robots.txt` i `llms.txt` są mimo to serwowane i mówią dokładnie to:

- **`robots.txt`** zamyka cały sklep dla wszystkich robotów i nie wskazuje mapy witryny:

  ```text
  User-Agent: *
  Disallow: /
  ```

- **`llms.txt`** podaje nazwę sklepu, tak jak część generowana, i informuje, że jego treść jest
  dostępna tylko dla zalogowanych klientów. Nie wymienia żadnej strony ani mapy witryny:

  ```text
  # Endora Trade

  > The content of this store is available to signed-in customers only.
  ```

**Zamknięty sklep ma pierwszeństwo przed ustawieniami.** W zamkniętym sklepie nie są serwowane ani
własne instrukcje `robots.txt`, ani dodatkowa treść `llms.txt`: grupa napisana dla jednego robota
zastąpiłaby dla niego `Disallow: /` i otworzyła mu sklep, a dodatkowa treść wskazywałaby strony,
których nikt anonimowo nie przeczyta. Oba teksty są zachowywane i wracają do plików, gdy tylko
sklep zostanie otwarty dla anonimowych odwiedzających. Z tego samego powodu *Domyślna dyrektywa dla robotów* nie
ma tu wpływu na żaden z plików: zamknięty sklep ustawiony na `NOINDEX` nadal ma swój `llms.txt`,
bo ten plik nikogo do niczego nie zaprasza.

Zmiana przełącznika dociera do plików na tych samych zasadach co każda inna zmiana — w ciągu
około dwóch minut. Sklep otwarty dla anonimowych odwiedzających serwuje oba pliki dokładnie tak,
jak opisano wyżej. Gdy moduł `seo` jest wyłączony, sklep nie odróżnia sklepu zamkniętego od
otwartego i — jak w każdym sklepie — serwuje generowany `robots.txt` i nie serwuje `llms.txt`.

Podglądy na ekranie Ustawień nie uwzględniają jeszcze zamkniętego sklepu: pokazują Twój tekst
połączony z częścią generowaną, a zamknięty sklep serwuje powyższy plik bez niego.

## Co decyduje o tym, co strona mówi wyszukiwarkom {#page-head-order}

O tym, co strona sklepu mówi wyszukiwarkom, decyduje kilka ustawień i modułów: czy wolno ją
umieścić w wynikach (dyrektywa dla robotów), który adres wskazuje jako kanoniczny, jakie inne wersje
językowe wskazuje (`hreflang`) i czy mapa witryny ją zawiera. Ta tabela zbiera je w jednym miejscu.
Znajdź swój przypadek, czytając od góry: **decyduje pierwszy pasujący wiersz**. Dwa ustawienia
dochodzą ponad to, co rozstrzyga wiersz; są opisane pod tabelą. Każdy wiersz prowadzi do pełnych
zasad.

| Przypadek | Dyrektywa dla robotów | Adres kanoniczny | Inne wersje językowe | Mapa witryny |
| --- | --- | --- | --- | --- |
| Kanał sprzedaży jest zamknięty dla anonimowych odwiedzających | — każdy anonimowy odwiedzający, także robot, dostaje stronę logowania | — | — | Brak mapy witryny |
| Adres jest źródłem reguły przekierowania albo dawnym adresem produktu, kategorii lub wpisu | — odwiedzający zostaje przekierowany albo dostaje `410` z `X-Robots-Tag: noindex` | — | Inne strony nie wskazują tego adresu jako swojej wersji językowej | Pominięta |
| Strona wyszukiwania albo katalog z frazą wyszukiwania (`/catalog?q=…`) | Bez umieszczania w wynikach, linki śledzone | Brak | Brak | Nigdy w mapie |
| Kategoria albo katalog z dwoma lub więcej filtrami ([*Nie indeksuj filtrowanych list*](#filtered-listings) z wartością domyślną) | Bez umieszczania w wynikach, linki śledzone | Brak | Brak | Nie ma jej w mapie |
| Strona docelowa filtrów, która nie zawiera żadnego produktu (strona modułu *Strony filtrów*, *Wyszukiwarki*) | Bez umieszczania w wynikach, linki śledzone | Brak | Brak | Nie ma jej w mapie |
| Strona ustawiona tak, by nie pojawiała się w wynikach w tym języku ([szczegóły](#page-robots-and-canonical-precedence)) | Bez umieszczania w wynikach | Brak | Brak | Pominięta w tym języku; jej pozostałe języki przestają ją wskazywać |
| Strona wskazująca stronę kanoniczną, która [obowiązuje](#page-robots-and-canonical-inactive) | W wynikach | Wybrana strona, w tym samym języku | Brak | Pominięta w tym języku; jej pozostałe języki przestają ją wskazywać |
| Strona 2 lub dalsza kategorii, katalogu albo strony docelowej filtrów, bez filtrów i w domyślnej kolejności (strona modułu *Strony filtrów*, *Numery stron*) | Tak, jak mówią własne ustawienia strony 1 (wiersze wyżej); poza tym w wynikach | Ona sama przy 24 produktach na stronę; strona bez numeru przy innej liczbie produktów na stronę | Brak | W mapie jest tylko strona 1 |
| Kategoria albo katalog z jednym filtrem, w innej kolejności sortowania albo po *Następna strona* | W wynikach | Lista bez filtrów | Te listy bez filtrów | W mapie jest tylko lista bez filtrów |
| Każda inna strona | W wynikach | Jej własny adres | Każda wersja językowa, którą da się otworzyć, z wyjątkiem wersji wykluczonej z wyników, wskazującej stronę kanoniczną albo takiej, której adres obejmuje reguła przekierowania (strona modułu *Przekierowania URL*, *Mapy witryny*) | W mapie w każdym takim języku |

**Dochodzi zawsze, niezależnie od wiersza:**

- [*Domyślna dyrektywa dla robotów*](#search-engine-robots), gdy coś ogranicza, dochodzi do każdej
  strony kanału. Tylko dodaje ograniczenie: żadna strona nie może go znieść i nie usuwa ono adresu
  kanonicznego ani wersji językowych. Przy `NOINDEX` kanał nie ma mapy witryny.
- Strona ustawiona tak, by **nie śledzić linków**, dodaje „nie śledź moich linków” i nie zmienia nic
  więcej.

Gdy wersja językowa zostaje pominięta, także wersja w języku domyślnym, pozostałe przestają ją
wskazywać, a jeśli była to wersja w języku domyślnym, nie wskazują też `x-default`. Strona w jednym
tylko języku, od początku albo po pominięciu pozostałych, nie wskazuje żadnych wersji językowych, ani
siebie, ani `x-default`, tak jak jej wpis w mapie witryny nie wskazuje żadnych.

**Gdy moduł `seo` jest wyłączony**, własne ustawienia strony, *Domyślna dyrektywa dla robotów* i
*Nie indeksuj filtrowanych list* przestają działać, nie ma mapy witryny, a dawne adresy produktów,
kategorii i wpisów przestają przekierowywać; reguły modułu *Przekierowania URL* nadal działają. Strona wyszukiwania, katalog z frazą wyszukiwania i pusta strona
docelowa filtrów nadal nie trafiają do wyników, bo mówi o tym sama trasa sklepu.

## Dyrektywa dla robotów i strona kanoniczna pojedynczej strony {#page-robots-and-canonical}

*Domyślna dyrektywa dla robotów* dotyczy całego kanału sprzedaży. Dwa ustawienia dotyczą jednej
strony — produktu, kategorii albo strony CMS — w jednym języku:

- **Dyrektywa dla robotów** mówi, czy wyszukiwarki mogą pokazywać stronę w wynikach i czy mają
  podążać za jej linkami. Wybierz *Wykluczaj z wyszukiwania, podążaj za linkami (NOINDEX, FOLLOW)*
  dla strony potrzebnej w nawigacji, ale nie w wynikach wyszukiwania: kategorii, która grupuje
  zaledwie dwa czy trzy produkty, albo strony zostawionej po jednej kampanii. Odwiedzający nadal
  mogą ją otworzyć, a wyszukiwarki nadal docierają do stron, do których prowadzi. Opcje bez
  podążania za linkami są na rzadkie przypadki, gdy linki ze strony nie powinny się liczyć.
- **Strona kanoniczna** wskazuje stronę, którą wyszukiwarki mają pokazywać zamiast tej. Przydaje się
  przy prawie identycznych stronach: dwóch produktach różniących się tylko wielkością opakowania albo
  stronie CMS skopiowanej na potrzeby kampanii. Strona pozostaje dostępna i można na niej kupować,
  a wyszukiwarki dostają prośbę, aby w jej miejsce pokazywały stronę wybraną.

Jeśli nie masz powodu, zostaw oba ustawienia na *Nie ustawiono*. Strona bez tych ustawień mówi
wyszukiwarkom to samo co przed ich wprowadzeniem.

### Gdzie je ustawić {#page-robots-and-canonical-where}

- **Produkt**: w edytorze produktu, na zakładce SEO, w grupie *Indeksowanie*. Ustawienia podlegają
  zakresowi edytora — wszystkie kanały sprzedaży, jeden kanał albo jeden kanał w jednym języku — a
  wygrywa wartość z najwęższego zakresu. Grupa pokazuje wartość, która *Obowiązuje tutaj*, i jej
  źródło: *Ustawiono tutaj*, *Z kanału sprzedaży* albo *Ze wszystkich kanałów sprzedaży*. Dla
  wszystkich kanałów sprzedaży nie ma czego dziedziczyć, więc *Nie ustawiono* oznacza tam, że
  wyszukiwarki mogą pokazywać stronę i że jest ona własną stroną kanoniczną. Oba ustawienia
  zapisuje jeden przycisk *Zapisz* razem z produktem, a dziennik audytu zapisuje je w tym samym
  wpisie co pozostałe zmiany produktu.
- **Kategoria lub strona CMS**: na ekranie SEO, w sekcji *Indeksowanie* pod meta tagami danego
  języka. Wartość dotyczy tego języka we wszystkich kanałach sprzedaży i jest zapisywana razem z
  polami powyżej, jako jeden wpis w dzienniku audytu. Do wyboru są języki kanałów sprzedaży. Język,
  którego nie używa już żaden kanał, jest dostępny tylko wtedy, gdy ta strona ma w nim nadpisanie,
  aby można je było usunąć przyciskiem *Użyj dziedziczonego*.

Pod polami lista *Gdzie obowiązuje strona kanoniczna* pokazuje każdy kanał sprzedaży i język, w
których strona jest dostępna: czy strona kanoniczna tam obowiązuje i czy ta wersja językowa jest
*Pominięta w mapie witryny*. Lista pokazuje zapisane ustawienia, więc po zmianie trzeba zapisać. Gdy
strona wykluczona z wyszukiwania wskazuje też stronę kanoniczną, edytor ostrzega, że strona
kanoniczna nie działa.

### Co wygrywa, gdy ustawienia się różnią {#page-robots-and-canonical-precedence}

Tabelę czyta się od góry. Decyduje pierwszy pasujący wiersz, z tym że *Domyślna dyrektywa dla
robotów* i zakaz podążania za linkami dochodzą do tego, co postanowią pozostałe wiersze. Wszystkie
przypadki, także filtry, numery stron i przekierowania, opisuje sekcja [Co decyduje o tym, co strona
mówi wyszukiwarkom](#page-head-order).

| Kiedy | Co strona mówi wyszukiwarkom |
| --- | --- |
| Kanał sprzedaży jest zamknięty dla anonimowych odwiedzających | Nic. Każdy anonimowy odwiedzający, także robot wyszukiwarki, dostaje stronę logowania, więc ustawienia strony w ogóle nie są odczytywane |
| *Domyślna dyrektywa dla robotów* coś ogranicza | Obowiązuje na każdej stronie kanału, ponad wszystkim, co niżej. Strona ustawiona na *Pokazuj w wyszukiwaniu* nie może jej znieść. Nie usuwa strony kanonicznej ani wersji językowych |
| Strona jest wykluczona z wyszukiwania | „Nie pokazuj mnie”, bez strony kanonicznej i bez innych wersji językowych. To wygrywa ze stroną kanoniczną. Ta wersja językowa znika z mapy witryny, a pozostałe języki strony przestają ją wskazywać |
| Strona wskazuje stronę kanoniczną, która obowiązuje | Adres kanoniczny strony to adres wybranej strony w tym samym języku, a strona nie wskazuje innych wersji językowych. Ta wersja językowa znika z mapy witryny, a pozostałe języki strony przestają ją wskazywać |
| Strona wskazuje stronę kanoniczną, która nie obowiązuje | Tak, jakby ustawiono *Ta strona*: własny adres i własne wersje językowe |
| Strona ma ustawione niepodążanie za linkami | „Nie podążaj za moimi linkami” dochodzi w każdym przypadku. Samo w sobie nic więcej nie zmienia: strona zostaje w wynikach, z własnym adresem i wersjami językowymi |
| Filtrowany lub inaczej posortowany widok kategorii | Ustawienia kategorii obowiązują w każdym widoku jej listy: widok jest wykluczony z wyszukiwania, gdy kategoria jest, i wskazuje kategorię kanoniczną, gdy ta obowiązuje. W pozostałych przypadkach widok zachowuje własne reguły, jak dotąd |
| Strona 2 i dalsze listy kategorii | Tak samo: ustawienie kategorii decyduje dla każdego numeru strony. W pozostałych przypadkach numerowane strony zachowują własne reguły |

Ustawienie w jednym języku nie zmienia pozostałych. Kategoria wykluczona z wyszukiwania tylko po
polsku zostaje w wynikach po angielsku, a jej wersja angielska przestaje wskazywać polską jako
wersję językową. Gdy jest to domyślny język kanału, pozostałe wersje przestają też wskazywać wersję
domyślną.

Żadne z tych ustawień nie wpływa na strony wyszukiwania ani na listę katalogu.

### Kiedy strona kanoniczna nie obowiązuje {#page-robots-and-canonical-inactive}

Strona kanoniczna obowiązuje tylko tam, gdzie naprawdę może zostać pokazana zamiast tej strony.
Jest sprawdzana w każdym kanale sprzedaży, w każdym języku, za każdym razem, gdy strona jest
pokazywana, i nigdy nie dalej niż o jeden krok. Gdy nie obowiązuje, strona zachowuje własny adres, a
lista *Gdzie obowiązuje strona kanoniczna* podaje przyczynę:

| Lista pokazuje | Dlaczego |
| --- | --- |
| *Nie obowiązuje: wybrana strona już nie istnieje* | Została usunięta lub zarchiwizowana albo jest stroną CMS, a CMS jest wyłączony |
| *Nie obowiązuje: odwiedzający nie mogą tu otworzyć wybranej strony* | Nie jest opublikowana lub aktywna, nie należy do tego kanału sprzedaży, nie jest pokazywana w tym języku, jest poza okresem publikacji albo nie jest pokazywana anonimowym odwiedzającym |
| *Nie obowiązuje: wybrana strona jest wykluczona z wyszukiwania* | Jej własna dyrektywa dla robotów wyklucza ją z wyszukiwania w tym języku |
| *Nie obowiązuje: wybrana strona wskazuje inną stronę kanoniczną* | Ma własną stronę kanoniczną, inną niż *Ta strona*, bez względu na to, czy tamta obowiązuje. Dwie strony wskazujące siebie nawzajem zachowują więc obie własny adres |
| *Nie obowiązuje: adres przekierowuje* | Adres jest dawnym adresem wybranej strony albo reguła przekierowania z modułu przekierowań URL kieruje go gdzie indziej |
| *Nie obowiązuje: wskazuje tę stronę* | Wpisana ścieżka to własny adres tej strony |
| *Nie obowiązuje: ścieżka jest w innym języku* | Wpisana ścieżka należy do innego języka — zob. następną sekcję |
| *Nie obowiązuje: ta strona jest wykluczona z wyszukiwania* | Własna dyrektywa dla robotów strony wygrywa z jej stroną kanoniczną |

Tam, gdzie strona kanoniczna obowiązuje, lista pokazuje *Obowiązuje:* i użyty adres. *Nie ustawiono
strony kanonicznej* znaczy, że nie ma czego stosować, a *Żaden kanał sprzedaży nie pokazuje tej
strony w tym języku.* — że nie ma gdzie.

To, czy wybraną stronę da się otworzyć, jest tylko raportowane, a nie odrzucane, bo może się to
zmienić w każdej chwili. Zapis odrzuca tylko to, co nigdy nie zadziała: stronę wskazującą samą
siebie, wybraną stronę, która już nie istnieje, oraz ścieżkę, która nie jest zwykłą ścieżką w
sklepie — pełny adres z `https://`, ścieżkę z `?` lub `#`, ścieżkę zarezerwowaną przez system, taką
jak `/api/…`, albo ścieżkę dłuższą niż 2048 znaków.

### Wybór strony czy wpisanie ścieżki {#page-robots-and-canonical-target}

Jeśli to możliwe, wybierz produkt, kategorię albo stronę CMS. Wybrana strona działa dalej, gdy
zmieni się jej adres, obowiązuje w każdym języku, w którym jest pokazywana, i jest sprawdzana tak,
jak opisano wyżej. Do wyświetlenia listy stron CMS w edytorze potrzebny jest włączony CMS i
uprawnienie do odczytu stron CMS; bez nich edytor to sygnalizuje i zachowuje wybraną wcześniej
stronę CMS.

Ścieżkę wpisuj tylko dla strony, która nie jest żadną z nich, na przykład dla wpisu na blogu. Wpisz
ją tak, jak wygląda w pasku adresu po adresie sklepu, razem z prefiksem języka: `/en/c/drills`.

- **Ścieżka należy do jednego języka**: tego, który wskazuje jej prefiks, a bez prefiksu — do
  domyślnego języka kanału. W pozostałych językach nie obowiązuje. Ścieżka ustawiona dla produktu we
  wszystkich językach działa więc tylko w jednym z nich; lepiej wybrać stronę.
- **Ścieżka jest sprawdzana jako strona, której jest adresem.** W każdym kanale sprzedaży, w języku
  ścieżki, ścieżka będąca bieżącym adresem produktu, kategorii albo strony CMS jest traktowana
  dokładnie tak, jakby wybrano tę stronę, a lista pokazuje *Wskazuje stronę:* oraz typ
  i nazwę tej strony, a gdy nazwy nie da się odczytać — sam typ.
  Używany jest wtedy własny adres tej strony, więc wielkość liter i ukośnik na końcu wpisanej ścieżki
  nie mają znaczenia. Ta sama ścieżka może być adresem strony w jednym kanale sprzedaży, a w innym
  nie, a strona, która przejmie ten adres później, zostanie rozpoznana bez ponownego zapisu.
- **Ścieżka nigdy nie jest przepisywana.** Gdy adres strony się zmieni, ścieżka staje się jej dawnym
  adresem, który przekierowuje, i strona kanoniczna przestaje obowiązywać. Wybrana strona nadążyłaby
  za tą zmianą.
- **Ścieżka, która nie jest adresem żadnego produktu, kategorii ani strony CMS**, jest używana tak,
  jak ją wpisano, i oznaczona jako *Obowiązuje, nie sprawdzono względem strony*. Nie da się
  sprawdzić, czy tę stronę można otworzyć i pokazywać w wynikach, więc upewnij się, że tak jest.

### Strona główna {#page-robots-and-canonical-home}

Strona główna nie ma własnej dyrektywy dla robotów ani strony kanonicznej. Strona CMS wybrana jako
strona główna zachowuje swoje ustawienia, ale dopóki jest stroną główną, nie działają one: jej własny
adres prowadzi na stronę główną. Każdy kanał sprzedaży wybiera własną stronę główną, więc w
pozostałych kanałach ustawienia nadal obowiązują. Ekran SEO pokazuje, gdzie nie działają, a zaczynają
tam znów działać, gdy stroną główną zostanie inna strona.

Jako strona kanoniczna strona CMS wybrana jako główna oznacza stronę główną w języku danej strony,
na przykład `/` albo `/en`. Można też wpisać `/` lub `/en` jako ścieżkę.

### Ile trwa wprowadzenie zmiany {#page-robots-and-canonical-timing}

- **W sklepie** zapis usuwa z pamięci podręcznej sklepu kopię ustawień strony, więc zmiana jest
  widoczna przy następnym żądaniu, gdy odświeżanie sklepu jest skonfigurowane (`STOREFRONT_BASE_URL`,
  `REVALIDATE_SECRET`), a w przeciwnym razie w ciągu pięciu minut.
- **Gdy zmieni się wybrana strona** — jej adres, status lub jej własne ustawienia albo zostanie
  usunięta — strony, które ją wybrały, nadążają od razu, na tych samych warunkach. Strony, które
  wskazują ją wpisaną ścieżką, nadążają w ciągu pięciu minut, tak jak wszystkie, gdy zaczyna się lub
  kończy jej okres publikacji.
- **Mapa witryny** nadąża według własnego harmonogramu: zob.
  [strony wyłączone z wyszukiwarek](#strony-wyłączone-z-wyszukiwarek) i
  [kiedy mapa powstaje](#kiedy-mapa-powstaje).
- **Wyszukiwarki** uwzględniają zmianę przy następnej wizycie na stronie, co może potrwać dni lub
  tygodnie.

### Kopiowanie produktu {#page-robots-and-canonical-copy}

Duplikowanie produktu kopiuje jego metadane, ale nie dyrektywę dla robotów ani stronę kanoniczną.
Skopiowane wykluczenie z wyszukiwania po cichu ukryłoby nową stronę, a skopiowana strona kanoniczna
kierowałaby ją tam, gdzie wskazuje oryginał.

### Gdy moduł jest wyłączony {#page-robots-and-canonical-off}

Po wyłączeniu `seo` każda strona mówi wyszukiwarkom to, co mówiłaby bez tych ustawień. Nic nie jest
usuwane, a po ponownym włączeniu modułu wszystkie ustawienia znów działają. Dopóki moduł jest
wyłączony, ekran SEO jest niedostępny, a zapis produktu, który zmienia któreś z tych ustawień, jest
odrzucany, tak jak każda zmiana pól SEO.

### Kto może je zmieniać {#page-robots-and-canonical-permissions}

Zmiana wymaga uprawnienia `catalog:write`. Administrator, który ma tylko `catalog:read`, otwiera
ekran SEO tylko do odczytu: widzi meta tagi, oba ustawienia i to, gdzie obowiązują, ale wszystkie
pola są zablokowane i nie ma przycisków zapisu ani usunięcia nadpisania. Karta map witryny, której
żądania wymagają `catalog:write`, nie jest wtedy pokazywana. Strony CMS są dostępne tylko dla
administratora, który ma też `cms.read`, bo ekran pokazuje własne teksty strony, także szkicu.
Bez uprawnienia `sales_channels:read` lista miejsc, w których strona kanoniczna obowiązuje, podaje kod
kanału sprzedaży zamiast jego nazwy.

W edytorze produktu administrator, który może oglądać produkt, ale nie może go zmieniać, widzi oba
ustawienia tylko do odczytu, tak jak pozostałe pola SEO produktu.

### Dla własnego sklepu {#page-robots-and-canonical-custom-storefront}

Ustawienia działają tylko w sklepie, który je odczytuje. Sklep referencyjny odczytuje je na stronach
produktu, kategorii i CMS (`storefront/lib/api/seo-directives.ts` i `storefront/lib/seo/page-head.ts`,
wywoływane z `storefront/app/(catalog)/p/[slug]/page.tsx`, `storefront/app/(catalog)/c/[slug]/page.tsx`
i `storefront/app/(content)/[...slug]/page.tsx`). Mapa witryny uwzględnia je niezależnie od sklepu,
bo buduje ją backend.

**Odczyt.** `GET /api/v1/storefront/seo/directives/:entityType/:entityId`, gdzie `entityType` to
`product`, `category` albo `cms_page`, ustala kanał sprzedaży z nagłówka `X-Sales-Channel` żądania,
a bez niego bierze domyślny kanał systemowy; język bierze z `?language=`, a bez niego z
`Accept-Language`, w obu przypadkach dopasowany do języków kanału:

```json
{
  "data": {
    "entityType": "category",
    "entityId": "8c0f2a4e-0d7b-4f6e-9a51-3f2d1c9b7e10",
    "language": "pl",
    "defaultLanguage": "en",
    "robots": { "index": false, "follow": true },
    "canonicalPath": null,
    "excludedLanguages": ["pl"]
  }
}
```

- `robots` to własna dyrektywa strony w tym języku, `null`, gdy żadnej nie ustawiono.
- `canonicalPath` to adres strony kanonicznej tam, gdzie ta obowiązuje, w tym języku i z prefiksem
  języka; `null`, gdy jej nie ustawiono albo nie obowiązuje.
- `excludedLanguages` to języki, w których strona jest wykluczona z wyszukiwania albo ma
  obowiązującą stronę kanoniczną. Nie wskazuj żadnego z nich jako wersji językowej strony i pomiń
  wersję domyślną, gdy jest wśród nich `defaultLanguage`.
- Kody języków są zapisane tak, jak zapisuje je kanał. Schemat to
  `storefrontPageDirectivesResponseSchema` w `@endora-commerce/contracts`; pola, których nie znasz,
  pomijaj.

Te odpowiedzi znaczą „brak dyrektyw”: wyrenderuj własny nagłówek strony, dokładnie taki jak bez tej
funkcji.

| Odpowiedź | Znaczenie |
| --- | --- |
| `404` | Kanał nie udostępnia tej strony lub tego języka anonimowemu odwiedzającemu, moduł, do którego należy strona, jest wyłączony, albo backend jest starszy niż ta funkcja |
| `503` `MODULE_DISABLED` | Moduł `seo` jest wyłączony |
| `403` `SALES_CHANNEL_SIGN_IN_REQUIRED` | Kanał sprzedaży jest zamknięty dla anonimowych odwiedzających: jego strony nie są publiczne, więc ich nagłówki też nie |

Każdy inny błąd traktuj tak samo: nagłówek to dodatek do strony, która i tak musi się wyrenderować.

**Odczytuj zawsze anonimowo.** Nigdy nie wysyłaj z tym odczytem sesji kupującego. Sklep referencyjny
przechowuje odpowiedź przez pięć minut we wspólnej pamięci podręcznej pod tagiem
`SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity(entityType, entityId)` (`seo:directives:<type>:<id>`),
który `seo` unieważnia przez punkt odświeżania sklepu, gdy zmienią się ustawienia strony albo jej
wybrana strona. Odpowiedź zapisana pod wspólnym tagiem trafia do każdego odwiedzającego i każdego
robota, więc nie może pochodzić z sesji kupującego: w zamkniętym sklepie ujawniłaby nagłówek strony,
która nie jest publiczna. Jeśli przechowujesz ten odczyt, przechowuj tylko odpowiedź anonimową.

**`resolvePageHead`.** `@endora-commerce/contracts` eksportuje jedną funkcję, która łączy własny
nagłówek strony z odpowiedzią, dzięki czemu własny sklep stosuje tę samą tabelę co sklep
referencyjny. Funkcja jest czysta i niczego nie importuje:

```ts
import { resolvePageHead } from '@endora-commerce/contracts';

const head = resolvePageHead({
  own: {
    canonical: '/pl/c/wiertarki',
    languages: { en: '/c/drills', pl: '/pl/c/wiertarki', 'x-default': '/c/drills' },
  },
  directives, // robots, canonicalPath, excludedLanguages i defaultLanguage z odpowiedzi albo null
});
// head.robots    — null: bez własnego znacznika robots strony; inaczej { index, follow }
// head.canonical — null: bez linku kanonicznego
// head.languages — null: bez alternatywnych wersji językowych
```

`own` to adres kanoniczny strony i jej wersje alternatywne, z kluczami będącymi kodami języków i
`x-default`. Po każdej z powyższych odpowiedzi oraz dla strony głównej, która nie ma dyrektyw,
przekaż `directives: null`; wynik to wtedy niezmienione `own`. `routeNoindex`, `listingNoindex` i
`emptyLanding` to opcjonalne dane dla trasy, która sama jest wykluczona z wyszukiwania. *Domyślną
dyrektywę dla robotów* zostaw tam, gdzie jest — w nagłówku z middleware i we własnym znaczniku robots
layoutu — a znacznik strony emituj tylko wtedy, gdy `head.robots` nie jest `null`; robot wyszukiwarki
stosuje najbardziej restrykcyjny z nich. Wspólne wektory testowe to `PAGE_HEAD_VECTORS` w
`@endora-commerce/contracts/seo-page-head.vectors`.

Zanim przekażesz alternatywy jako `own`, przepuść je przez mapę publicznych reguł przekierowań kanału:
pomiń każdy język, którego adres obejmuje publiczna reguła, a `x-default` razem z językiem domyślnym,
tak jak sklep referencyjny w `lib/seo/hreflang-redirects.ts`. Mapa witryny też pomija te języki;
zasadę opisuje strona modułu *Przekierowania URL*, *Mapy witryny*.

## Wyznaczanie meta tagów

### Produkty: zakres globalny, kanału, kanału × języka

Metadane produktu — tytuł, opis, tytuł, opis i obraz Open Graph — podlegają zakresom produktu:

| Zakres | Wskazywany przez | Obowiązuje |
| --- | --- | --- |
| Globalny | żadne z nich | we wszystkich kanałach sprzedaży i językach |
| Kanał sprzedaży | `channelId` | we wszystkich językach tego kanału |
| Kanał sprzedaży × język | `channelId` i `languageCode` | w tym języku w tym kanale |

Nie ma zakresu produktu dla samego języka; aktualizacja usuwa nadpisania produktów zapisane
wyłącznie dla języka (zob. *Aktualizacja* niżej). Każde pole jest wyznaczane osobno, z
najwęższego zakresu, który je zawiera: kanał × język, potem kanał, potem zakres globalny, a na
końcu wartość wyprowadzona z produktu — jego obowiązująca nazwa i opis w tym kanale i języku. Pole
zapisane w zakresie jako celowo puste zatrzymuje tam łańcuch, a strona używa wtedy wartości
wyprowadzonej.

**Edycja w edytorze produktu.** Sekcja SEO edytora produktu pokazuje każde pole w zakresie
edytora, z „Użyj wartości z *zakresu nadrzędnego*”, i zapisuje je razem z resztą produktu jednym
poleceniem (`product.scoped_values.save`) — jednym wpisem w dzienniku audytu, którego komórki
mają nazwy `seo:<pole>@<zakres>`. Tytuł i tytuł Open Graph mają najwyżej 160 znaków, opisy 400, a
adres obrazu 2 048; adres obrazu to adres `http(s)` bez danych użytkownika. Odrzucone pole odrzuca
cały zapis. Ogólne `PUT` i `DELETE /api/v1/admin/seo/meta/product/:id` odpowiadają
`422 VALIDATION_FAILED` (`reason: product_seo_saved_with_product`); edytor na ekranie SEO prowadzi
w przypadku produktu do edytora produktu. Gdy moduł `seo` jest wyłączony, zapis produktu, który
zawiera pola SEO, jest odrzucany z kodem `503 MODULE_DISABLED`; zapis bez nich działa bez zmian.
Duplikowanie produktu kopiuje jego metadane we wszystkich zakresach. Na tej samej zakładce, w tych
samych zakresach, ustawia się dyrektywę dla robotów i stronę kanoniczną produktu: zob.
[dyrektywa dla robotów i strona kanoniczna pojedynczej strony](#page-robots-and-canonical).

**Odczyt.** `GET /api/v1/admin/seo/meta/product/:id` (`catalog:read`) zwraca w zakresie
wskazanym przez `channelId` i `languageCode` własną wartość albo dziedziczenie każdego pola,
wyznaczone metadane i źródło każdej wartości. Język bez kanału jest odrzucany z kodem
`422 VALIDATION_FAILED`; kanał, do którego produkt nie należy, albo język, którego kanał nie
oferuje — z kodem `422 SCOPE_INVALID`.

**Dla innych modułów.** `seoProductMetaWritePort` odczytuje i zapisuje metadane produktu w
dowolnym zakresie, w transakcji wywołującego, bez własnego wpisu w dzienniku audytu; wywołują go
zapis i duplikowanie z modułu `catalog`, które najpierw sprawdzają zakres.

**Strona produktu je wyświetla.** Strona produktu w sklepie bierze tytuł, opis i znaczniki Open
Graph z tego wyznaczania, dla kanału sprzedaży i języka żądania, z własnym adresem jako `og:url`.
Gdy moduł `seo` jest wyłączony, strona pokazuje metadane wyprowadzone z produktu, a po ponownym
włączeniu modułu wszystkie nadpisania wracają.

**Tylko obraz, który podgląd linku może pobrać.** Każda strona sklepu wskazuje obraz Open Graph
tylko wtedy, gdy jego adres jest adresem `http(s)`, po rozwinięciu adresu względnego względem
originu strony, tak jak mapa witryny wymienia obrazy. Produkt, którego wyznaczony obraz taki nie
jest, na przykład osadzony zastępczy SVG (`data:image/svg+xml,…`), wskazuje swój następny obraz,
który jest: kolejne obrazy galerii w ich kolejności, a potem pozostałe obrazy. Gdy żadnego nie ma,
strona nie ma `og:image` ani `twitter:image`. Dane strukturalne produktu wskazują te same obrazy
oraz jego własny adres i pomijają pusty opis.

**Oferta podaje dostępność, którą pokazuje strona.** W danych strukturalnych produktu
`availability` oferty to `InStock`, `OutOfStock` albo `BackOrder`, gdy produkt można zamówić mimo braku
na stanie. Produkt, którego stan nie jest śledzony, ma `InStock`. Gdy moduł `inventory` jest wyłączony
albo stanu nie da się odczytać, strona nie pokazuje stanu, a oferta nie podaje `availability`. Dodaje ją
storefront: `structuredDataJsonLd` z `GET /api/v1/catalog/products/:idOrSlug` jej nie zawiera. Własny
storefront bierze ją z `GET /api/v1/storefront/inventory/stock/:id`.

### Kategorie i strony CMS

Nadpisanie kategorii lub strony CMS należy do języka (`locale`) i obowiązuje we wszystkich
kanałach sprzedaży; żądanie bez języka dotyczy nadpisania `en-US`. `channelId` dla kategorii lub
strony CMS jest odrzucany z kodem `422 VALIDATION_FAILED`. Każde pole jest wyznaczane z nadpisania
dla języka, a potem z samej strony: z nazwy kategorii albo z własnego meta tytułu i opisu strony CMS
w tym języku (bez meta tytułu z nazwy strony w tym języku; nigdy z tekstu w innym języku).
Kategoria nie ma własnego opisu: bez nadpisania ekran nie pokazuje żadnego, a strona kategorii w
sklepie też go nie ma. Pustą wartość ekran pokazuje jako „—”. Nadpisanie nigdy nie obowiązuje w
innym języku.

**W panelu.** Edytor meta tagów na ekranie SEO wczytuje język kategorii lub strony od razu po jego
wybraniu (**Załaduj** odczytuje go ponownie). Opuszczenie języka z niezapisanymi zmianami wymaga
potwierdzenia, a **Użyj dziedziczonego** pyta przed usunięciem pokazanego nadpisania.

**Sklep je wyświetla.** Strona kategorii i strona CMS biorą tytuł, opis oraz tytuł, opis i obraz
Open Graph z tych nadpisań w języku, w którym strona jest wyświetlana, pole po polu; pole bez
nadpisania zachowuje własną wartość strony — nazwę kategorii jako tytuł i tytuł Open Graph, własny
meta tytuł, opis i obraz udostępniania strony CMS. Strona kategorii zawsze ma znaczniki Open Graph:
swoją nazwę i adres, z nadpisaniem lub bez. Kategoria bez nadpisania opisu oraz strona CMS bez nadpisania i bez
własnego meta opisu nie mają opisu: ogólne zdanie o sklepie nigdy nie jest pokazywane jako ich opis.
Strona CMS wybrana jako strona główna ma swoje nadpisania pod adresem `/`, a brakujący opis
zastępuje tam ogólne zdanie o sklepie. Zapisanie lub usunięcie nadpisania usuwa z pamięci podręcznej sklepu kopię nadpisań
tej kategorii lub strony, więc zmiana jest widoczna przy następnym żądaniu, gdy odświeżanie sklepu
jest skonfigurowane (`STOREFRONT_BASE_URL`, `REVALIDATE_SECRET`), a w przeciwnym razie w ciągu pięciu
minut. Gdy moduł `seo` jest wyłączony, obie strony pokazują własne metadane, a po ponownym włączeniu
modułu wszystkie nadpisania wracają. Nadpisania trafiają tylko na strony, które klient może otworzyć
w kanale sprzedaży, w którym jest: strona opublikowana wyłącznie w innym kanale czy kategoria pod
nieaktywną kategorią nie pokazuje z nich nic.

**Każda zmiana trafia do dziennika audytu.** Zapis nadpisania to jeden wpis
`seo_meta_override.upsert`, usunięcie — jeden wpis `seo_meta_override.delete`, każdy z pełnym
nadpisaniem przed zmianą i po niej. Aby przywrócić wcześniejszą wersję, zapisz wartości ze stanu
*przed* tego wpisu. Usunięcie nieistniejącego nadpisania niczego nie zmienia i nie tworzy wpisu.

### Aktualizacja

Aktualizacja usuwa każde nadpisanie produktu zapisane dla języka bez kanału sprzedaży — takiego
zakresu już nie ma. Nadpisania kategorii i stron CMS pozostają bez zmian. Metadane produktu, które
były tylko w nadpisaniu dla języka, należy wprowadzić ponownie w kanale i języku albo w zakresie
globalnym.

Wyprowadzony tytuł jest skracany do najwyżej 60 znaków, a wyprowadzony opis do najwyżej 160, na
końcu słowa i z wielokropkiem. Wyprowadzony opis produktu podlega tej samej regule. Skracanie
odbywa się w jednej funkcji pomocniczej, więc zmiany limitów SEO wprowadza się w jednym miejscu.

## Cofanie importu

Zastosowany arkusz metadanych SEO — nadpisania kategorii i stron CMS zaimportowane w centrum
importu i eksportu — można cofnąć w całości na ekranie SEO, w sekcji **Ostatnie importy**. Plik
produktów nie ma takiego cofania: przed importem SEO, który być może trzeba będzie wycofać,
wyeksportuj plik produktów.

### Ostatnie importy

Sekcja wymienia 20 ostatnich importów arkusza, od najnowszego: kiedy import się odbył, plik, kto go
zaimportował, ile nadpisań utworzył, zmienił i usunął, oraz jego status.

| Status | Znaczenie |
| --- | --- |
| *Można cofnąć* | Dostępny jest przycisk **Cofnij import**. |
| *Cofnięty* | Każde nadpisanie, którego dotknął import, wróciło do stanu sprzed importu. |
| *Cofnięty częściowo* | Cofnięcie przywróciło, co mogło, a resztę pozostawiło bez zmian: nadpisania zmienione po imporcie i nadpisania usuniętych stron. |
| *Nie można już cofnąć* | Importu nie można już cofnąć. |

Import starszy niż 20 ostatnich nie jest już wymieniany i nie można go cofnąć. Przeglądanie listy i
cofanie importu wymagają tego samego uprawnienia co edytor SEO tych nadpisań (`catalog:write`); bez
niego sekcja informuje o tym i niczego nie pokazuje.

### Cofnięcie importu

1. Otwórz **SEO** — paleta poleceń (⌘K / CTRL+K) znajduje ten ekran po słowach „import SEO” — i
   przejdź do sekcji **Ostatnie importy**. Po zastosowaniu arkusza centrum importu i eksportu
   prowadzi do niej bezpośrednio.
2. W wierszu importu wybierz **Cofnij import**. Okno dialogowe podaje, co zostanie cofnięte:
   nadpisania utworzone przez import (zostaną usunięte), zmienione (zostaną przywrócone) i usunięte
   (zostaną odtworzone).
3. Wybierz **Cofnij import** w oknie dialogowym. Sekcja poda wtedy, ile nadpisań przywrócono, i
   wymieni te, które pozostawiono bez zmian.

### Co przywraca cofnięcie

Każde nadpisanie utworzone przez import jest usuwane, każde zmienione — przywracane, a każde
usunięte — odtwarzane, za każdym razem ze **wszystkimi** wartościami sprzed importu, łącznie z
dyrektywą robots i nadpisaniem adresu kanonicznego. Nadpisanie utworzone przez import, które ktoś
później usunął, jest już w stanie sprzed importu i liczy się jako przywrócone.

Nadpisanie zmienione przez kogoś po imporcie — edytowane w edytorze SEO, usunięte, zmienione przez
późniejszy import albo, w przypadku nadpisania usuniętego przez import, utworzone ponownie dla tej
samej strony i języka — **pozostaje bez zmian** i trafia na listę konfliktów: jego strona (odnośnik,
nazwany kluczem strony z arkusza, dopóki strona istnieje, a po jej usunięciu typem i
identyfikatorem, otwiera na niej edytor SEO i przenosi do
edytora), język i powód (*Zmienione po imporcie*, *Usunięte po imporcie*). Lista
obejmuje najwyżej 1 000 konfliktów; pozostałe są liczone. Reszta importu zostaje cofnięta. Edytor
otwiera się w języku konfliktu, a ponowne kliknięcie odnośnika znów przenosi do edytora.

Nadpisanie, którego kategorię lub stronę CMS później usunięto, również pozostaje bez zmian i trafia na
listę jako *Usunięte po imporcie*: usuniętej strony nie można przywrócić, więc nic już z tego
nadpisania nie korzysta.

Cofnięcie to jeden wpis w dzienniku audytu, `seo_meta_override.import.revert`, wskazujący import i
liczby, a każde nadpisanie, które zmienia, dociera do sklepu tak samo jak zapis w edytorze SEO.

### Raz czy ponownie

Cofnięcie, które cokolwiek przywróciło, jest ostateczne: import ma status *Cofnięty* albo *Cofnięty
częściowo* i nie oferuje drugiego cofnięcia. Cofnięcie, które **niczego** nie przywróciło — każde
nadpisanie, którego dotknął import, zmieniło się od tego czasu — pozostawia import bez zmian: wciąż
ma status *Można cofnąć* (jego status cofnięcia pozostaje `none`), więc można go cofnąć później, na
przykład po przywróceniu nadpisań, które były w konflikcie. Gdy pozostały tylko nadpisania usuniętych
stron, cofnięcie także jest ostateczne: import ma status *Cofnięty częściowo*, bo usunięta strona nie
może wrócić.

Import już cofnięty albo spoza 20 ostatnich jest odrzucany komunikatem *„Ten import został już
cofnięty albo nie należy już do 20 ostatnich.”* (`409 SEO_META_IMPORT_NOT_REVERTIBLE`): okno dialogowe
się zamyka, sekcja wyświetla ten komunikat, a lista jest wczytywana ponownie.

### Gdy moduł jest wyłączony

Lista i cofanie należą do modułu `seo`, więc działają także przy wyłączonym `import_export`; znika
tylko odnośnik do centrum importu. Gdy `seo` jest wyłączony, ekran SEO nie jest dostępny, a obie
trasy odpowiadają `503 MODULE_DISABLED`; importy i to, czego potrzeba do ich cofnięcia, są
zachowane i wracają po włączeniu modułu.

### Dla własnego narzędzia

- `GET /api/v1/admin/seo/meta-imports` — 20 ostatnich importów, od najnowszego: `id`, `createdAt`,
  `fileName`, `importedByAdminUserId`, `importedByName` (`null`, gdy `admin_users` jest wyłączony,
  albo dla importu, którego nie uruchomił zalogowany administrator), `counts` (`created`,
  `updated`, `removed`, `unchanged`, `refused`), `revertible`, `undoStatus` (`none`, `reverted`,
  `partially_reverted`) i `revertedAt`.
- `POST /api/v1/admin/seo/meta-imports/:id/revert` — odpowiada polami `reverted`, `conflictCount`,
  `conflicts` (`entityType`, `entityId`, `language`, `reason`: `changed_since_operation` albo
  `missing`) i `undoStatus`; dla nieznanego importu `404 NOT_FOUND`.

Obie wymagają uprawnienia `catalog:write`.

## Mapa witryny

Każdy kanał sprzedaży ma własną mapę witryny: **indeks** pod adresem `/sitemap.xml` w sklepie
kanału, który wymienia pliki kanału. Plik zawiera strony jednego rodzaju, a wszystkie wersje
językowe strony są w tym samym pliku. Rodzaje to produkty, kategorie, strony CMS oraz — z modułem
`blog` — blog; inne moduły mogą dodać własne ([punkty rozszerzenia](#punkty-rozszerzenia)). Stałe
strony sklepu, takie jak strona główna, mają osobny plik, `sitemap-pages.xml`.

Wszystkie pliki buduje i zapisuje backend. Sklep serwuje indeks i przekazuje każdy plik z backendu;
sam nie wylicza żadnych produktów, kategorii ani stron.

### Indeks i jego pliki {#sitemap-index-and-files}

- **Nazwy.** Plik nazywa się `sitemap-<rodzaj>-<n>.xml`, z numeracją od 1 —
  `sitemap-products-1.xml`, `sitemap-products-2.xml`, `sitemap-blog-1.xml` — albo
  `sitemap-pages.xml`. Kod rodzaju to mała litera, po której następuje od 1 do 23 małych liter lub
  cyfr. Regułę zawiera `SITEMAP_FILE_NAME_RE` w `@endora-commerce/contracts`. Każdy plik leży
  w katalogu głównym hosta sklepu kanału, tam, gdzie wskazuje go indeks.
- **Indeks** wymienia najpierw `sitemap-pages.xml`, a potem pozostałe pliki według kodu rodzaju
  i numeru. Każdy plik poza `sitemap-pages.xml` ma `<lastmod>`: czas ostatniej zmiany jego treści.
  Rodzaj, który nie ma nic do wymienienia, nie ma pliku, a plik bez adresów nigdy nie trafia do
  indeksu.
- **Rozmiar.** Podczas budowania rodzaj jest dzielony na pliki po około 10 000 adresów. Wersje
  językowe jednej strony nigdy nie są rozdzielane między dwa pliki. Plik, który między dwoma pełnymi
  budowaniami urośnie do dwukrotności tej wielkości, sprawia, że następne budowanie dzieli rodzaj od
  nowa, więc żaden plik nie zbliża się do limitów protokołu: 50 000 adresów i 50 MB.
- **Adresy.** Każdy `<loc>` to pełny adres strony: adres sklepu kanału, prefiks ścieżki języka
  i obowiązujący klucz URL strony, zakodowane procentowo. Adres z parametrami zapytania albo
  fragmentem nigdy nie trafia do mapy, więc lista taka jak katalog jest wymieniana tylko pod gołym
  adresem, nigdy z wyszukiwaniem, filtrem, sortowaniem ani numerem strony. Nie trafia do niej też
  adres dłuższy niż 2048 znaków, ani jako wpis, ani jako alternatywa. Każdy taki adres jest pomijany
  i zapisywany w dzienniku: *an address was left out of the sitemap*, z przyczyną.
- **Alternatywy.** Strona wymieniona w co najmniej dwóch językach wskazuje każdą wymienioną wersję
  jako alternatywę `xhtml:link`, a także `x-default` pod adresem języka domyślnego bez prefiksu. Gdy
  wersja w języku domyślnym nie jest wymieniona, `x-default` nie ma.
- **Obrazy.** Obraz mają tylko produkty: w każdym języku ten, który pokazuje podgląd udostępniania
  strony produktu, jako wpis `image:image`, i tylko wtedy, gdy jest publicznym plikiem z pełnym
  adresem `http` lub `https`. Pozostałe zdjęcia z galerii nie są wymieniane.
- **Bez `<changefreq>` i bez `<priority>`.**

`<lastmod>` to rzeczywisty czas modyfikacji strony, w postaci zapisanej przez moduł, do którego
strona należy. Nigdy nie jest to czas budowania ani żądania, a strona bez znanego czasu nie ma go
wcale:

| Rodzaj | `<lastmod>` w danym języku to najpóźniejszy z czasów |
| --- | --- |
| Produkty | ostatnia zmiana produktu, jego wartości dla kanału sprzedaży, jego wartości dla tego kanału i języka oraz jego obowiązujący klucz URL w tym miejscu |
| Kategorie | ostatnia zmiana kategorii i jej obowiązujący klucz URL w tym języku |
| Strony CMS | ostatnia zmiana strony i jej publikacja, gdy już nastąpiła; taki sam w każdym języku |
| Wpisy na blogu | ostatnia zmiana wpisu i jego publikacja |
| Kategorie bloga | ostatnia zmiana kategorii |
| Strona główna bloga | najnowszy wpis, który wymienia w tym języku; brak, dopóki nie wymienia żadnego |
| Stałe strony (`sitemap-pages.xml`) | brak: nie mają czasu modyfikacji |

### Kanały bez mapy witryny

Kanał nie udostępnia mapy witryny, a jej trasy odpowiadają `404`, gdy:

| Powód (`reason`) | Kiedy |
| --- | --- |
| `closed` | Kanał jest nieaktywny albo zamknięty dla anonimowych odwiedzających |
| `noindex` | Ustawienie *Domyślna dyrektywa dla robotów* zaczyna się od `NOINDEX` albo jego zapisanej wartości nie da się odczytać (zdarzenie `seo.sitemap.robots_unreadable` w dzienniku) |
| `origin_unconfigured` | Kanał nie ma adresu sklepu: ani w ustawieniach, ani w `STOREFRONT_BASE_URL` |

Decyzja zapada przy każdym żądaniu, więc zmiana nie czeka na budowanie. `robots.txt` takiego kanału
nie wskazuje żadnej mapy. Lokalny adres deweloperski, którego backend używa w ostateczności
(`sitemapOptions.baseUrl`), nigdy nie jest udostępniany. Gdy moduł `seo` jest wyłączony, żaden kanał
nie ma mapy witryny.

### Co trafia do mapy

Tylko to, co może otworzyć anonimowy odwiedzający:

- **Produkty** — należące do kanału, niezarchiwizowane i nieusunięte, włączone w danym języku kanału,
  w okresie publikacji i objęte obowiązującym zakresem odbiorców (kanału, a gdy go nie ma —
  globalnym). Produkt wyłączony globalnie, ale włączony w kanale, trafia do mapy; produkt wyłączony
  w kanale — nie.
- **Kategorie** — aktywne, z aktywnymi wszystkimi kategoriami nadrzędnymi i przypisane do kanału.
  Kanał bez żadnych przypisań kategorii ma je wszystkie. Dawna pisownia klucza nigdy nie trafia do
  mapy.
- **Strony CMS** — opublikowane, aktywne i przypisane do kanału, w każdym języku, w którym mają
  treść. Strona wybrana jako główna jest wymieniana tylko jako `/`, wśród stałych stron.
- **Blog** — w kanale z włączonym blogiem (`blog.enabled`): strona główna bloga, każda włączona
  kategoria i każdy opublikowany, aktywny wpis przypisany do kanału, w każdym języku, w którym jest,
  pod prefiksem bloga tego języka. Strony tagów i kolejne strony list (`?page=2`) nie trafiają do
  mapy.
- **Stałe strony** — ścieżki, które przesyła sklep, w każdym języku kanału. Sklep referencyjny
  przesyła `/`, `/catalog` i `/kontakt`. Gdy wszystkie zostaną pominięte, `sitemap-pages.xml`
  odpowiada `404`, a indeks go nie wymienia.

**Strony wyszukiwania nigdy nie trafiają do mapy**, z zapytaniem ani bez niego. Strona wyszukiwania
sklepu referencyjnego deklaruje `noindex, follow` i nie ma adresu kanonicznego, więc mapa i strona
mówią to samo. To cecha strony, a nie ustawienie.

Adres, który publiczna reguła przekierowania obowiązująca w kanale by przekierowała, jest w tym
języku pomijany. Gdy *Przekierowania URL* są wyłączone, żaden adres nie jest pomijany z tego powodu.
Adres wspólny dla dwóch stron pojawia się raz (zdarzenie `seo.sitemap.duplicate_address`
w dzienniku). Gdy pominięta jest wersja w języku domyślnym, pozostałe nie wskazują `x-default`. Gdy
język domyślny ma prefiks, `x-default` jest osobnym adresem (`/promo` obok `/pl/promo`): gdy obejmuje
go publiczna reguła, wersje zostają w mapie i nie wskazują `x-default`, tak jak sama strona. Te
kroki należą do `seo`: dotyczą każdego rodzaju jednakowo, także rodzaju dodanego przez inny moduł,
i żaden rodzaj nie stosuje ich sam.

**Gdy reguł przekierowań nie da się odczytać**, a *Przekierowania URL* są włączone, budowanie kończy
się błędem z kodem `redirects_unreadable`, bo mapa mogłaby zawierać adresy, które przekierowują.
Nadal serwowana jest mapa zbudowana wcześniej, a budowanie powtarza się samo po pięciu minutach.
Kanał, który nigdy nie miał mapy, nadal odpowiada „jeszcze nie zbudowano” (`503`). Indeks pozostaje
dostępny: odpowiedzi nie da się udzielić tylko dla `sitemap-pages.xml`, który powstaje przy każdym
żądaniu — `GET /api/v1/storefront/seo/sitemap/pages` w backendzie kończy się błędem serwera, a sklep
referencyjny odpowiada dla tego pliku `503`. Gdy *Przekierowania URL* są wyłączone, nie ma reguł do
odczytania i budowanie się udaje.

Przekierowania, które produkty i wpisy na blogu zachowują ze swoich dawnych kluczy URL, zależą od
przełącznika tego modułu; reguły *Przekierowań URL* nie. Dawne pisownie kategorii działają niezależnie
od tego przełącznika: należą do kategorii, nie do `seo`. Wyłączenie `seo` nie
zatrzymuje tych reguł, a wyłączenie Przekierowań URL nie zatrzymuje przekierowań z dawnych kluczy:
oba przełączniki są niezależne.

### Strony wyłączone z wyszukiwarek

Wersja językowa strony nie trafia do mapy, gdy własna dyrektywa dla robotów tej strony mówi w tym
języku *nie indeksuj* albo gdy jej strona kanoniczna wskazuje inną stronę i obowiązuje tam. Taka
wersja nie jest też podawana jako inna wersja językowa strony, a gdy jest to wersja w języku
domyślnym, pozostałe nie wskazują `x-default`. Pozostałe wersje językowe zostają w mapie. Dotyczy to
produktów, kategorii i stron CMS, bez względu na to, który moduł je wymienia. Strona CMS wybrana
jako strona główna jest w mapie tylko jako strona główna, w pliku stałych stron, i jej dyrektywa dla
robotów ani strona kanoniczna nie mają tam znaczenia.

Strona kanoniczna, która nie obowiązuje — nie istnieje, nie można jej otworzyć w kanale, sama jest
wyłączona z wyszukiwarek lub wskazuje dalej albo jest przekierowana — pozostawia stronę w mapie.

### Kiedy mapa powstaje

Pliki powstają w tle, w procesie, w którym działają workery, i są zapisywane; żądanie tylko je
odczytuje. Mapa kanału jest budowana, gdy jeszcze jej nie ma, oraz od nowa, gdy zmieni się adres
sklepu, języki lub ich prefiksy albo gdy zażąda tego administrator. Poza tym ponownie powstają tylko
pliki zawierające zmienioną stronę, a zapisywane są tylko te, których treść się zmieniła.

| Co się zmieniło | W mapie najpóźniej po |
| --- | --- |
| Produkt, kategoria, strona CMS, wpis lub kategoria bloga, przypisanie kategorii lub produktu do kanału, strona wybrana jako główna, import zbiorczy | 2 minutach |
| Dyrektywa dla robotów lub strona kanoniczna strony — dla tej strony i każdej strony, w której wybrano ją jako stronę kanoniczną | 2 minutach |
| Otwarcie lub zamknięcie okna publikacji produktu | 7 minutach |
| Reguła przekierowania albo włączenie lub wyłączenie *Przekierowań URL* | 2 minutach i jednym odświeżeniu kanału |
| Zmiana, która dotyka więcej niż dziesięciu plików jednego typu, na przykład duży import | 2 minutach i jednym odświeżeniu każdego kanału, którego dotyczy, po jednym kanale naraz |
| Adres sklepu, języki lub ich prefiksy | 2 minutach i jednym pełnym budowaniu |

Każdy kanał jest też odświeżany w całości co 6 godzin, co naprawia pominiętą zmianę, na przykład
zapisaną bezpośrednio w bazie danych. Po nieudanym budowaniu nadal serwowane są poprzednie pliki,
a kolejna próba następuje po pięciu minutach.

Gdy strona wybrana jako strona kanoniczna zmieni adres lub przestanie być dostępna — zmieni się jej
klucz URL, opuści kanał, zostanie wycofana z publikacji — w ciągu 2 minut w mapie zmienia się tylko
ona. Strony, które ją wskazują, nadążają przy następnym pełnym budowaniu albo przy odświeżeniu co
6 godzin. Strona, która wskazuje ją wpisaną ścieżką, dopiero wtedy nadąża także za zmianą jej
dyrektywy dla robotów lub strony kanonicznej. W samym sklepie strona, która wskazuje ją wpisaną
ścieżką, nadąża w ciągu pięciu minut.

Dopóki pierwsze budowanie mapy kanału się nie zakończy, mapa odpowiada `503` z `Retry-After: 120`,
a żądanie zleca to budowanie. Powtarzane żądania zlecają jedno budowanie.

Bez kolejki, jak w jednoprocesowym środowisku deweloperskim, mapę buduje żądanie, które zastanie jej
brak albo mapę starszą niż `sitemapOptions.staleAfterMs` (domyślnie 6 godzin).

Worker, który buduje mapę bardzo dużego katalogu, uruchamiaj z limitem sterty. Pełne budowanie
500 000 produktów w trzech językach utrzymuje około 60 MB, ale Node zbiera nieużywaną pamięć dopiero
wtedy, gdy potrzebuje miejsca: przy domyślnym limicie sterty proces workera urósł w trakcie tego
budowania o 1,7 GB, a z `NODE_OPTIONS=--max-old-space-size=1024` o 385 MB, w tym samym czasie.

### Jak mapa jest serwowana {#sitemap-serving}

| Odpowiedź | Nagłówki |
| --- | --- |
| `/sitemap.xml` sklepu i każde `404` | `Cache-Control: public, max-age=300` |
| Plik | `Cache-Control: public, no-cache`, silny `ETag` oraz `Last-Modified` poza `sitemap-pages.xml`; `304` na pasujący `If-None-Match` |
| Mapa jeszcze niezbudowana | `503`, `Retry-After: 120`, `Cache-Control: no-store` |
| Backend jest nieosiągalny albo host się nie zgadza | `503`, `Retry-After: 300`, `Cache-Control: no-store` |

Odpowiedzi, które pamięć podręczna może przechowywać, mają `Vary: X-Sales-Channel`, bo kanały
sprzedaży mogą mieć wspólny adres.

Pamięć podręczna przed sklepem może przechowywać plik, ale przy każdym użyciu pyta o niego
ponownie, więc nigdy nie połączy indeksu z plikiem, którego ten indeks nie wskazał. Plik wskazany
przez indeks odpowiada jeszcze przez pięć minut po tym, jak nowe budowanie go zastąpiło. Sklep
referencyjny trzyma przekazane pliki we własnej pamięci — łącznie najwyżej 32 MiB i 8 MiB na plik —
i przy każdym żądaniu pyta backend o nie ponownie, z `If-None-Match`.

### Host sklepu {#sitemap-host-check}

Każdy adres w mapie witryny kanału leży pod skonfigurowanym adresem sklepu tego kanału. Na mapę
pobieraną pod innym hostem odpowiedź nie zawiera adresów tego hosta: brzmi `503`
z `Retry-After: 300`.

Aby to sprawdzić, sklep przesyła backendowi host, pod który przyszło żądanie, w nagłówku
`x-sitemap-request-host`: pierwszą wartość `X-Forwarded-Host`, a gdy jej nie ma — `Host`. Backend
porównuje go ze skonfigurowanym hostem kanału, pomijając porty 80 i 443. Przy innym hoście sklep
odpowiada `503`; backend zapisuje to w dzienniku jako `seo.sitemap.host_mismatch`, a ekran SEO
pokazuje *Nagłówek Host się nie zgadza*. Nagłówek służy wyłącznie do porównania: nigdy nie wybiera
kanału i nigdy nie trafia do adresu w mapie.

**Dlatego serwer proxy przed sklepem musi przekazywać oryginalny host**: ustawić
`X-Forwarded-Host` na host, o który pytał odwiedzający, albo przekazać nagłówek `Host` bez zmian.
Na przykład w nginx:

```nginx
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Host $host;
```

Sklep, który nie wysyła `x-sitemap-request-host`, nie jest sprawdzany: jego mapa jest serwowana
normalnie, a ekran SEO pokazuje *Host nie został sprawdzony*. Dwa kanały na tym samym hoście sklepu
dostają ostrzeżenie, że na tym hoście można udostępnić tylko jedną mapę witryny.

### robots.txt i llms.txt {#sitemap-robots-and-llms}

Wiersz `Sitemap:` w `robots.txt` kanału wskazuje indeks map witryny kanału,
`<adres sklepu>/sitemap.xml`, w postaci, w jakiej udostępnia go backend (`sitemapUrl` z
`GET /api/v1/storefront/seo/crawler-files`). Nie wskazuje żadnej mapy w kanale, który jej nie
udostępnia, ani gdy moduł `seo` jest wyłączony. `llms.txt` linkuje ten sam adres. Podgląd
`robots.txt` na ekranie Ustawień pokazuje ten sam wiersz. Sklep referencyjny działający z backendem
sprzed indeksu map witryny wskazuje własny `/sitemap.xml`.

### We własnym sklepie {#sitemap-custom-storefront}

Backend ma trzy publiczne trasy dla mapy witryny sklepu. Każda ustala kanał sprzedaży tak jak każda
trasa sklepu i odpowiada także w sklepie zamkniętym dla anonimowych odwiedzających:

- `GET /api/v1/storefront/seo/sitemap` — manifest: `state` (`ready`, `pending` albo `none`),
  `reason` przy `none`, `hostCheck`, `origin`, `indexUrl`, `pagesUrlCount` i `files`, każdy z `name`,
  `type`, `part`, `url`, `lastModified` i `urlCount`. Stałe strony, które mają trafić do mapy, przesyłaj
  jako `path` (można powtarzać), a host, pod który przyszło żądanie, jako `x-sitemap-request-host`.
  Odpowiedź ma `Cache-Control: no-store`.
- `GET /api/v1/storefront/seo/sitemap/files/:name` — jeden zapisany plik.
- `GET /api/v1/storefront/seo/sitemap/pages?path=/&path=/catalog` — plik stałych stron. `path` to
  `/` albo `/`, po którym następują małe litery, cyfry, `-` i `/`; najwyżej 32 ścieżki.

Serwuj je tak jak sklep referencyjny (`storefront/lib/seo/sitemap-proxy.ts`):

| Manifest | Twój `/sitemap.xml` | Twoje pliki |
| --- | --- | --- |
| `ready` | indeks: `sitemap-pages.xml`, chyba że `pagesUrlCount` wynosi `0`, a potem `url` każdego pliku | plik z backendu |
| `none`, nieznany stan, `404` albo `503 MODULE_DISABLED` | `404` | `404` |
| `pending` | `503`, `Retry-After: 120` | `503`, `Retry-After: 120` |
| `hostCheck` to `mismatch` albo nieznana wartość | `503`, `Retry-After: 300` | tak samo |
| brak odpowiedzi albo odpowiedź, która nie jest manifestem | `503`, `Retry-After: 300` | tak samo |

Pliki muszą odpowiadać w katalogu głównym Twojego hosta, tam, gdzie wskazuje je indeks. W Next.js
przepisz te nazwy na jeden route handler, przed trasami z systemu plików:

```js
// next.config.js
async rewrites() {
  return {
    beforeFiles: [
      { source: '/:file(sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\\.xml)', destination: '/seo-sitemaps/:file' },
    ],
  };
},
```

`GET /api/v1/catalog/sitemap.xml` nadal odpowiada indeksem kanału, tylko z plikami backendu — bez
`sitemap-pages.xml` — z `Cache-Control: public, max-age=300`. Ta trasa jest przestarzała: sklep,
który przekazuje ją jako swój `/sitemap.xml`, musi też serwować pliki, które wskazuje.

Sklep utworzony przed wydaniem 0.117.0 serwuje własną mapę witryny, z pliku `app/sitemap.ts`, dopóki
nie przejmie tych tras. Ta mapa zawiera najwyżej 5000 produktów, nie pomija adresów, które
przekierowują, i jest serwowana także przy wyłączonym `seo`. Uwagi do aktualizacji do wydania 0.117.0
wymieniają pliki do usunięcia, skopiowania i zmiany.

### Gdy moduł jest wyłączony

Pliki wyłączonego modułu od razu znikają z indeksu i odpowiadają `404`; pozostają zapisane i wracają,
gdy tylko moduł zostanie włączony, a od nowa budowane są wtedy tylko pliki tego modułu. Przy
wyłączonym `cms` moduł `seo` pozostaje włączony, a mapa witryny jest nadal serwowana, bez stron CMS;
metadane stron CMS także odpowiadają `404`.

Przy wyłączonym `seo` nie ma mapy witryny: `/sitemap.xml` i jej pliki odpowiadają `404`,
`robots.txt` nie wskazuje żadnej mapy i nic nie jest budowane. Zapisane pliki pozostają. Po
ponownym włączeniu `seo` są znów serwowane, a mapa każdego kanału jest odświeżana.

Dyrektywy dla robotów i strony kanoniczne zapisane, gdy `seo` był wyłączony, działają w mapie
witryny po jego ponownym włączeniu.

### Na ekranie SEO

Karta *Mapa witryny*, jej pliki, ich podgląd i pobieranie oraz *Wygeneruj ponownie* wymagają
uprawnienia `catalog:write`, które egzekwuje każda trasa mapy witryny pod
`/api/v1/admin/seo/sitemap`. Obecnie z tym samym uprawnieniem otwiera się też sam ekran SEO.

Karta *Mapa witryny* ma wiersz dla każdego aktywnego kanału sprzedaży: adres indeksu i źródło adresu
sklepu, informację, czy `robots.txt` wskazuje mapę, stan jej generowania (nie wygenerowano,
w kolejce, w trakcie generowania, wygenerowano, błąd generowania), czas ostatniego wygenerowania oraz
liczbę plików, adresów i rozmiar. Po rozwinięciu wiersza widać pliki z typem, liczbą adresów,
rozmiarem i datą ostatniej zmiany; każdy można podejrzeć lub pobrać, a sam indeks podejrzysz lub
pobierzesz z menu akcji wiersza. Plik wyłączonego modułu jest wyszarzony i oznaczony jako
*wstrzymany*: pozostaje zapisany, ale nie jest udostępniany. *Wygeneruj ponownie* zleca nowe
wygenerowanie mapy i od razu wraca; wiersz pokazuje postęp, dopóki generowanie się nie skończy, a ekran
informuje, jak się zakończyło: mapa została wygenerowana (z liczbą adresów i rozmiarem), wystąpił błąd
albo generowanie skończyło się bez nowej mapy, a wiersz wyjaśnia dlaczego. Jeśli trzy razy z rzędu nie
uda się odczytać stanu wiersza, ekran przestaje go śledzić i informuje o tym w wierszu. Gdy generowanie
czeka w kolejce, *Wygeneruj ponownie* jest niedostępne; zlecone w trakcie generowania zostanie wykonane
po nim. Dla kanału, który nie udostępnia mapy witryny, *Wygeneruj ponownie* także jest niedostępne,
a komunikat w wierszu podaje przyczynę. Na wąskim ekranie liczba plików i rozmiar są widoczne po
rozwinięciu wiersza, a akcje wiersza pozostają przy prawej krawędzi tabeli, gdy przewija się ją w bok.

Problem jest widoczny w samym wierszu, jako plakietka i komunikat, który mówi, co zrobić:

| Komunikat | Co zrobić |
| --- | --- |
| *Nie ustawiono adresu sklepu* | Wpisz *adres sklepu* kanału w *Ustawienia → Kanały sprzedaży* albo poproś o ustawienie domyślnego adresu sklepu dla wdrożenia (`STOREFRONT_BASE_URL`) |
| *Nagłówek Host się nie zgadza* | Żądanie mapy witryny zgłosiło inny host niż host kanału. Jeśli to adres Twojego sklepu, serwer proxy przed nim musi przekazywać oryginalny host — zobacz [host sklepu](#sitemap-host-check). Host jest podawany przez nadawcę żądania i nie jest weryfikowany. Komunikat znika, gdy pojawiają się żądania na hoście kanału, a przez godzinę żadne na innym hoście; bez żądań na hoście kanału zostaje 24 godziny po ostatnim takim żądaniu |
| *Nie udało się odczytać reguł przekierowań* | Mapa witryny nie została wygenerowana ponownie, bo mogłaby zawierać adresy, które przekierowują. Próba powtarza się sama w ciągu kilku minut; jeśli komunikat nie zniknie, poszukaj zdarzenia `seo.sitemap.build_failed` w dzienniku serwera |
| *Nie udało się wygenerować mapy witryny* lub *Generowanie mapy witryny zostało przerwane* | Komunikat podaje przyczynę — treści modułu bez źródła mapy witryny, zatrzymany proces roboczy, błąd — oraz wiek mapy, która jest nadal udostępniana |

*Host nie został sprawdzony* to dyskretna informacja w rozwiniętym wierszu, a nie problem: w ciągu
ostatnich 24 godzin żadne żądanie mapy witryny nie podało adresu, pod który trafiło, więc ekran nie
może potwierdzić adresu sklepu. To normalne, jeśli nikt nie pobierał mapy — otwórz adres mapy witryny
i sprawdź ponownie. Sklep podaje ten adres, wysyłając nagłówek `x-sitemap-request-host` z żądaniami
mapy witryny; sklep, który go nie wysyła, nigdy nie jest sprawdzany i informacja nie znika. Dwa
kanały na tym samym hoście sklepu dostają ostrzeżenie, że na tym hoście można udostępnić tylko jedną
mapę witryny.

Te same problemy odnotowuje dziennik serwera:

| Zdarzenie | Poziom | Kiedy jest zapisywane |
| --- | --- | --- |
| `seo.sitemap.origin_unconfigured` | warn | Kanał nie ma adresu sklepu, więc nie udostępnia mapy witryny; najwyżej raz na godzinę na kanał i proces |
| `seo.sitemap.host_mismatch` | warn | Żądanie mapy witryny zgłosiło inny host; z `seenHost` i `configuredHost`, najwyżej raz na minutę na kanał i proces |
| `seo.sitemap.build_failed` | error | Budowanie lub odświeżanie się nie udało, z `code` — `source_missing` (z `type` i `contributorModuleId`), `interrupted`, `redirects_unreadable`, `render_error` albo `error` — oraz `reason`. Nadal serwowana jest mapa zbudowana wcześniej |
| `seo.sitemap.redirects_unreadable` | warn | Indeks wymienił `sitemap-pages.xml` bez policzenia adresów, bo nie dało się odczytać reguł przekierowań |
| `seo.sitemap.robots_unreadable` | warn | Zapisanej wartości *Domyślna dyrektywa dla robotów* kanału nie da się odczytać; kanał nie udostępnia mapy witryny |

## Encje

`SeoMetaOverride` (entityType, entityId, salesChannelId?, locale?, title?, description?, ogTitle?,
ogDescription?, ogImageUrl?, robots?, canonicalKind?, canonicalEntityType?, canonicalEntityId?,
canonicalPath?). `robots` to jedna z czterech wartości *Domyślnej dyrektywy dla robotów*;
`canonicalKind` to `self`, `entity` (z `canonicalEntityType` i `canonicalEntityId`) albo `path` (z
`canonicalPath`, zapisaną tak, jak ją wpisano); `null` dziedziczy. Wiersz produktu nie ma ani
`salesChannelId`, ani `locale` (zakres globalny), ma `salesChannelId` (kanał) albo oba (kanał ×
język); wiersz kategorii lub strony CMS ma `locale`. W wierszu produktu pole `null` dziedziczy, a `''` jest celowo puste.
`SeoMetaImport` to jeden zastosowany import arkusza metadanych SEO, a `SeoMetaImportItem` — jedno
zmienione przez niego nadpisanie z pełnym stanem przed zmianą i po niej; te wiersze są przechowywane
dla 20 ostatnich importów.
`ogImageUrl` nadpisania to adres `http(s)` albo ścieżka zaczynająca się od pojedynczego `/`; każda
inna wartość jest odrzucana z `400 VALIDATION_FAILED`.

`SitemapChannelState` to jeden wiersz na kanał sprzedaży: serwowana generacja, stan budowania
i ostatni błąd. `SitemapFile` to jeden zapisany plik: rodzaj, numer, zakres encji, XML, rozmiar,
liczba stron i czas ostatniej zmiany treści. `SitemapChannelHostCheck` zapisuje, czy sklep jest
otwierany pod adresem skonfigurowanym dla kanału.

## Punkty rozszerzenia

**Nowy rodzaj stron w mapie witryny.** Zaimplementuj `SitemapSource` z `@endora-commerce/contracts`
i zarejestruj go przy starcie w rejestrze zadeklarowanym przez `seo`, `seoSitemapSourceRegistry`.
Zbuduj źródło wokół `createSitemapChangeRelay()`, który daje mu `connect` oraz `notify` dla Twoich
własnych subskrybentów:

```ts
ctx.onBoot(() => {
  lazyPort<SeoSitemapSourceRegistry>(ctx, 'seoSitemapSourceRegistry').register(createArticleSitemapSource());
});
```

`list(channel, range, limit)` zwraca encje, które anonimowy odwiedzający może teraz otworzyć
w kanale, uporządkowane według `key`, między `range.after` a `range.before`, najwyżej `limit` z nich,
każdą z każdą wersją językową, która może trafić do mapy: jej ścieżką z prefiksem języka i bez niego
oraz rzeczywistym czasem modyfikacji albo `null`. `type` staje się częścią nazwy pliku (`articles`
daje `sitemap-articles-1.xml`); nie może to być `pages`. Powtórzony albo niepoprawny rodzaj jest
odrzucany, a błąd trafia do dziennika. Jeśli pliki tego rodzaju zbudowano już wcześniej, każde
budowanie kończy się wtedy błędem `source_missing`, dopóki Twój moduł jest włączony, a wcześniej
zbudowane pliki są nadal serwowane. `contributorModuleId` jest zapisywany przy każdym pliku rodzaju,
więc pliki są wstrzymywane, gdy Twój moduł jest wyłączony, i zachowywane przez każde budowanie.

Przekierowaniami, kanałami bez mapy witryny, powtórzeniami, regułami 2048 znaków i parametrów
zapytania oraz renderowaniem zajmuje się `seo`, tak samo dla każdego źródła: Twoje źródło dostaje je
bez żadnej pracy i nie może ich pominąć. Ustaw `seoEntityType`, gdy Twoje encje są jednego z typów,
które obejmuje *Wyznaczanie meta tagów*.

Zmianę zgłaszaj, wywołując `notify({ salesChannelIds, entityIds })` z przekaźnika we własnych
subskrybentach zdarzeń modułu, po zatwierdzeniu zapisu: `null` w identyfikatorach kanałów oznacza
każdy kanał, `null` w identyfikatorach encji — cały rodzaj. Zgłoszenie do nikogo nie trafia, gdy
`seo` jest wyłączony albo nieobecny, i nigdy nie rzuca wyjątku w Twoim subskrybencie. Twoje strony
trafiają wtedy do mapy witryny najpóźniej po 2 minutach.

`SitemapSource`, `SitemapEntity`, `SitemapEntry`, `SitemapChange` i `SitemapSourceChannel` zmieniają
się tylko przez dodawanie: późniejsze wydanie może dodać opcjonalne pole. `createSitemapChangeRelay`
jest stabilny. Karta na ekranie SEO pokazuje dodany rodzaj pod jego kodem.

**Ścieżki prowadzące do twoich stron.** Obok `seoEntityType` zaimplementuj opcjonalne
`entitiesAtPaths(channel, items)`, aby strona kanoniczna wpisana jako ścieżka do twoich adresów była
sprawdzana jako twoja strona: odpowiedz, która encja zajmuje każdą parę języka i ścieżki w kanale —
jako bieżący adres (`live`) albo jako dawny adres, który nadal przekierowujesz (`former`) — z
kluczami z `addressClassKey`. Bez tego taka ścieżka pozostaje niesprawdzona. Gdy zmieni się dyrektywa
dla robotów lub strona kanoniczna strony, `seo` emituje `SEO_PAGE_DIRECTIVES_CHANGED_EVENT`
(`seo.page_directives.changed`) na wewnętrznej szynie zdarzeń; to zdarzenie nie jest udostępniane
webhookom.
