---
title: SEO
description: Wyznaczanie meta tagów, indeks map witryny i jego pliki, ustawienia robots dla wyszukiwarek i llms.txt
---

# SEO (`seo`)

Wyznaczanie meta tagów dla każdej strony, publiczna mapa witryny XML oraz to, co wyszukiwarki
dowiadują się o całym sklepie danego kanału sprzedaży.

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
| `GET /api/v1/admin/seo/crawler-files/preview` | administrator (`settings:read`) | Podgląd pliku `robots.txt` albo `llms.txt` kanału sprzedaży — domyślnego kanału systemowego, gdy żaden nie został wskazany: część generowana przez jego sklep, pobrana z tego sklepu, obok zapisanego tekstu |
| `GET /api/v1/admin/seo/sitemap` | administrator (`catalog:write`) | Jeden wiersz na kanał sprzedaży: adres sklepu, czy mapa jest udostępniana i dlaczego nie, stan jej budowania, ostatni błąd, host zgłoszony przez żądania mapy oraz liczba plików, adresów i rozmiar |
| `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` | administrator (`catalog:write`) | Żądanie pełnego przebudowania mapy tego kanału: `202`, gdy trafiło do kolejki, `200` ze stanem, w jakim się zakończyło, gdy mapa powstawała w trakcie żądania; dla kanału, który nie udostępnia mapy witryny, `409 SITEMAP_NOT_ADVERTISED` (przyczynę podaje `details.advertised`) i nic nie jest zlecane |
| `GET /api/v1/admin/seo/sitemap/:channelCode/status` | administrator (`catalog:write`) | Ten sam wiersz dla jednego kanału |
| `GET /api/v1/admin/seo/sitemap/:channelCode/files` | administrator (`catalog:write`) | Pliki mapy witryny tego kanału, każdy z typem, modułem, liczbą adresów, rozmiarem i datą ostatniej zmiany; plik wyłączonego modułu ma oznaczenie `withheld` |
| `GET /api/v1/admin/seo/sitemap/:channelCode/xml` | administrator (`catalog:write`) | Indeks map witryny tego kanału albo jeden z jego plików (`?file=`), do podglądu lub pobrania (`?download=1`); przed pierwszym zbudowaniem `409 SITEMAP_NOT_BUILT` |
| `GET /api/v1/admin/seo/meta/product/:id` | administrator (`catalog:read`) | Metadane produktu w danym zakresie (`?channelId=`, `?languageCode=`): własna albo dziedziczona wartość każdego pola, wyznaczone metadane i źródło każdej wartości |
| `GET /api/v1/admin/seo/meta/:entityType/:entityId` | administrator (`catalog:write`) | Wyznaczone meta tagi kategorii lub strony CMS w danym języku (`?locale=`) i wiersz nadpisania w tym języku |
| `PUT /api/v1/admin/seo/meta/:entityType/:entityId` | administrator (`catalog:write`) | Utworzenie lub aktualizacja nadpisania kategorii lub strony CMS w danym języku (`locale` w treści żądania); dla produktu odpowiedź to `422 VALIDATION_FAILED` |
| `DELETE /api/v1/admin/seo/meta/:entityType/:entityId` | administrator (`catalog:write`) | Usunięcie nadpisania kategorii lub strony CMS w danym języku (`?locale=`); dla produktu odpowiedź to `422 VALIDATION_FAILED` |

## Roboty wyszukiwarek

**Ustawienia → SEO → Domyślne robots** decyduje o tym, co wyszukiwarki dowiadują się o każdej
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

*Domyślne robots* nie zmienia pliku `robots.txt`, a kanał z `NOINDEX` nie może go zamykać wpisem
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
że obsługuje te ustawienia, wiersz *Domyślne robots* i oba podglądy informują, że sklep może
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

W kanale sprzedaży, w którym *Domyślne robots* ma wartość `NOINDEX`, podgląd informuje, że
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
| *Ten sklep nie potwierdził, że obsługuje własne instrukcje* | Sklep odpowiedział plikiem `robots.txt`, ale bez nagłówka, którym przedstawia się aktualny sklep. Najczęściej działa w wersji sprzed tej funkcji, która serwuje wyłącznie reguły generowane — pokazane jako plik — i ignoruje Twój tekst oraz *Domyślne robots*. Tak samo wygląda serwer proxy usuwający ten nagłówek oraz sklep zaktualizowany tylko częściowo | Zaktualizuj sklep — zobacz [sklep utworzony przed tą funkcją](#sklep-utworzony-przed-tą-funkcją) — i sprawdź poleceniem `curl -sI <sklep>/robots.txt`, czy dociera nagłówek `X-Endora-Crawler-Files`. Odpowiadający komunikat pojawia się w wierszu *Domyślne robots* |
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

Aby wyłączyć sklep z wyników wyszukiwania, ustaw *Domyślne robots* na `NOINDEX`. I nie dodawaj do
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
- nieczytelna wartość ustawienia *Domyślne robots* albo nieczytelna treść `llms.txt` jest
  **wymieniana z nazwy** w dodatkowym polu, `"unreadable": ["policy"]` albo
  `["llmsTxtAdditional"]`, a reszta odpowiedzi jest podawana. `index` i `follow` mają wtedy
  wartość `false`, a `llmsTxtAdditional` jest puste; żadnego z nich nie należy brać za zapisaną
  wartość.

Dlatego plik `robots.txt`, który nie potrzebuje żadnej z tych rzeczy, jest nadal serwowany
w kanale, którego wiersz *Domyślne robots* zawiera coś, czego nikt nie potrafi zinterpretować,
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
   witryny kanału, każdy z pełnym adresem.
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
bloga nie jest wpisywany, gdy moduł `blog` jest wyłączony albo kanał nie ma bloga. Linki do stron
używają jednego publicznego adresu sklepu: sklep obsługujący kilka kanałów sprzedaży podaje ten sam
adres w pliku każdego kanału, z nazwą sklepu właściwą dla kanału. Link do mapy witryny to mapa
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

**Kanał sprzedaży, którego ustawienie *Domyślne robots* ma wartość `NOINDEX`, nie ma pliku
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

W kanale sprzedaży, którego ustawienie *Domyślne robots* ma wartość `NOINDEX`, nie ma pliku do
pokazania i podgląd informuje o tym zamiast bloku: **llms.txt nie jest serwowany**, wraz
z przyczyną. Zmiana ustawienia *Domyślne robots* z powrotem i jej zapisanie przywraca blok.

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

Tak jak w przypadku `robots.txt`: zapisana zmiana — tekstu albo ustawienia *Domyślne robots* —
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
sklep zostanie otwarty dla anonimowych odwiedzających. Z tego samego powodu *Domyślne robots* nie
ma tu wpływu na żaden z plików: zamknięty sklep ustawiony na `NOINDEX` nadal ma swój `llms.txt`,
bo ten plik nikogo do niczego nie zaprasza.

Zmiana przełącznika dociera do plików na tych samych zasadach co każda inna zmiana — w ciągu
około dwóch minut. Sklep otwarty dla anonimowych odwiedzających serwuje oba pliki dokładnie tak,
jak opisano wyżej. Gdy moduł `seo` jest wyłączony, sklep nie odróżnia sklepu zamkniętego od
otwartego i — jak w każdym sklepie — serwuje generowany `robots.txt` i nie serwuje `llms.txt`.

Podglądy na ekranie Ustawień nie uwzględniają jeszcze zamkniętego sklepu: pokazują Twój tekst
połączony z częścią generowaną, a zamknięty sklep serwuje powyższy plik bez niego.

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
poleceniem (`product.scoped_values.save`) — jednym wpisem w dzienniku zdarzeń, którego komórki
mają nazwy `seo:<pole>@<zakres>`. Tytuł i tytuł Open Graph mają najwyżej 160 znaków, opisy 400, a
adres obrazu 2 048; adres obrazu to adres `http(s)` bez danych użytkownika. Odrzucone pole odrzuca
cały zapis. Ogólne `PUT` i `DELETE /api/v1/admin/seo/meta/product/:id` odpowiadają
`422 VALIDATION_FAILED` (`reason: product_seo_saved_with_product`); edytor na ekranie SEO prowadzi
w przypadku produktu do edytora produktu. Gdy moduł `seo` jest wyłączony, zapis produktu, który
zawiera pola SEO, jest odrzucany z kodem `503 MODULE_DISABLED`; zapis bez nich działa bez zmian.
Duplikowanie produktu kopiuje jego metadane we wszystkich zakresach.

**Odczyt.** `GET /api/v1/admin/seo/meta/product/:id` (`catalog:read`) zwraca w zakresie
wskazanym przez `channelId` i `languageCode` własną wartość albo dziedziczenie każdego pola,
wyznaczone metadane i źródło każdej wartości. Język bez kanału jest odrzucany z kodem
`422 VALIDATION_FAILED`; kanał, do którego produkt nie należy, albo język, którego kanał nie
oferuje — z kodem `422 SCOPE_INVALID`.

**Dla innych modułów.** `seoProductMetaWritePort` odczytuje i zapisuje metadane produktu w
dowolnym zakresie, w transakcji wywołującego, bez własnego wpisu w dzienniku zdarzeń; wywołują go
zapis i duplikowanie z modułu `catalog`, które najpierw sprawdzają zakres.

**Strona produktu je wyświetla.** Strona produktu w sklepie bierze tytuł, opis i znaczniki Open
Graph z tego wyznaczania, dla kanału sprzedaży i języka żądania. Gdy moduł `seo` jest wyłączony,
strona pokazuje metadane wyprowadzone z produktu, a po ponownym włączeniu modułu wszystkie
nadpisania wracają.

### Kategorie i strony CMS

Nadpisanie kategorii lub strony CMS należy do języka (`locale`) i obowiązuje we wszystkich
kanałach sprzedaży; żądanie bez języka dotyczy nadpisania `en-US`. `channelId` dla kategorii lub
strony CMS jest odrzucany z kodem `422 VALIDATION_FAILED`. Każde pole jest wyznaczane z nadpisania
dla języka, a potem z wartości wyprowadzonej z encji (nazwa kategorii i automatyczne
podsumowanie). Nadpisanie nigdy nie obowiązuje w innym języku.

**W panelu.** Edytor meta tagów na ekranie SEO wczytuje język kategorii lub strony od razu po jego
wybraniu (**Załaduj** odczytuje go ponownie). Opuszczenie języka z niezapisanymi zmianami wymaga
potwierdzenia, a **Użyj dziedziczonego** pyta przed usunięciem pokazanego nadpisania.

**Sklep je wyświetla.** Strona kategorii i strona CMS biorą tytuł, opis oraz tytuł, opis i obraz
Open Graph z tych nadpisań w języku, w którym strona jest wyświetlana, pole po polu; pole bez
nadpisania zachowuje własną wartość strony — nazwę kategorii jako tytuł, własny meta tytuł, opis i
obraz udostępniania strony CMS. Kategoria bez nadpisania opisu oraz strona CMS bez nadpisania i bez
własnego meta opisu nie mają opisu: ogólne zdanie o sklepie nigdy nie jest pokazywane jako ich opis.
Strona CMS wybrana jako strona główna ma swoje nadpisania pod adresem `/`, a brakujący opis
zastępuje tam ogólne zdanie o sklepie. Zapisanie lub usunięcie nadpisania usuwa z pamięci podręcznej sklepu kopię nadpisań
tej kategorii lub strony, więc zmiana jest widoczna przy następnym żądaniu, gdy odświeżanie sklepu
jest skonfigurowane (`STOREFRONT_BASE_URL`, `REVALIDATE_SECRET`), a w przeciwnym razie w ciągu pięciu
minut. Gdy moduł `seo` jest wyłączony, obie strony pokazują własne metadane, a po ponownym włączeniu
modułu wszystkie nadpisania wracają. Nadpisania trafiają tylko na strony, które klient może otworzyć
w kanale sprzedaży, w którym jest: strona opublikowana wyłącznie w innym kanale czy kategoria pod
nieaktywną kategorią nie pokazuje z nich nic.

**Każda zmiana trafia do dziennika zdarzeń.** Zapis nadpisania to jeden wpis
`seo_meta_override.upsert`, usunięcie — jeden wpis `seo_meta_override.delete`, każdy z pełnym
nadpisaniem przed zmianą i po niej. Aby przywrócić wcześniejszą wersję, zapisz wartości ze stanu
*przed* tego wpisu. Usunięcie nieistniejącego nadpisania niczego nie zmienia i nie tworzy wpisu.

### Aktualizacja

Aktualizacja usuwa każde nadpisanie produktu zapisane dla języka bez kanału sprzedaży — takiego
zakresu już nie ma. Nadpisania kategorii i stron CMS pozostają bez zmian. Metadane produktu, które
były tylko w nadpisaniu dla języka, należy wprowadzić ponownie w kanale i języku albo w zakresie
globalnym.

Tytuł i opis są skracane do 60 / 160 znaków z wielokropkiem. Skracanie odbywa się w jednej funkcji
pomocniczej, więc zmiany limitów SEO wprowadza się w jednym miejscu.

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
| `noindex` | Ustawienie *Domyślne robots* zaczyna się od `NOINDEX` albo jego zapisanej wartości nie da się odczytać (zdarzenie `seo.sitemap.robots_unreadable` w dzienniku) |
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
w dzienniku). Gdy pominięta jest wersja w języku domyślnym, pozostałe nie wskazują `x-default`. Te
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

Przekierowania, które produkty, kategorie i wpisy na blogu zachowują ze swoich dawnych kluczy URL, zależą od
przełącznika tego modułu; reguły *Przekierowań URL* nie. Wyłączenie `seo` nie
zatrzymuje tych reguł, a wyłączenie Przekierowań URL nie zatrzymuje przekierowań z dawnych kluczy:
oba przełączniki są niezależne.

### Kiedy mapa powstaje

Pliki powstają w tle, w procesie, w którym działają workery, i są zapisywane; żądanie tylko je
odczytuje. Mapa kanału jest budowana, gdy jeszcze jej nie ma, oraz od nowa, gdy zmieni się adres
sklepu, języki lub ich prefiksy albo gdy zażąda tego administrator. Poza tym ponownie powstają tylko
pliki zawierające zmienioną stronę, a zapisywane są tylko te, których treść się zmieniła.

| Co się zmieniło | W mapie najpóźniej po |
| --- | --- |
| Produkt, kategoria, strona CMS, wpis lub kategoria bloga, przypisanie kategorii lub produktu do kanału, strona wybrana jako główna, import zbiorczy | 2 minutach |
| Otwarcie lub zamknięcie okna publikacji produktu | 7 minutach |
| Reguła przekierowania albo włączenie lub wyłączenie *Przekierowań URL* | 2 minutach i jednym odświeżeniu kanału |
| Zmiana, która dotyka więcej niż dziesięciu plików jednego typu, na przykład duży import | 2 minutach i jednym odświeżeniu każdego kanału, którego dotyczy, po jednym kanale naraz |
| Adres sklepu, języki lub ich prefiksy | 2 minutach i jednym pełnym budowaniu |

Każdy kanał jest też odświeżany w całości co 6 godzin, co naprawia pominiętą zmianę, na przykład
zapisaną bezpośrednio w bazie danych. Po nieudanym budowaniu nadal serwowane są poprzednie pliki,
a kolejna próba następuje po pięciu minutach.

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
| *Nagłówek Host się nie zgadza* | Żądanie mapy witryny zgłosiło inny host niż host kanału. Jeśli to adres Twojego sklepu, serwer proxy przed nim musi przekazywać oryginalny host — zobacz [host sklepu](#sitemap-host-check). Host jest podawany przez nadawcę żądania i nie jest weryfikowany; komunikat znika 24 godziny po ostatnim takim żądaniu |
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
| `seo.sitemap.robots_unreadable` | warn | Zapisanej wartości *Domyślne robots* kanału nie da się odczytać; kanał nie udostępnia mapy witryny |

## Encje

`SeoMetaOverride` (entityType, entityId, salesChannelId?, locale?, title?, description?, ogTitle?,
ogDescription?, ogImageUrl?). Wiersz produktu nie ma ani `salesChannelId`, ani `locale` (zakres
globalny), ma `salesChannelId` (kanał) albo oba (kanał × język); wiersz kategorii lub strony CMS ma
`locale`. W wierszu produktu pole `null` dziedziczy, a `''` jest celowo puste.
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
