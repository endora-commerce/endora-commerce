---
title: Szybkie zamówienia
description: Import CSV i podpowiedzi dla kupujących zamawiających według SKU
---

# Szybkie zamówienia (`quick_order`)

**Zestaw narzędzi do szybkiego zamawiania** w platformie. Łączy kilka udogodnień, dzięki którym
kupujący B2B składają powtarzalne i hurtowe zamówienia w jak najmniejszej liczbie kroków —
korzystając z istniejących możliwości koszyka, zapytań ofertowych, zamówień i checkoutu, organizacji,
metod płatności i dostawy, katalogu oraz ustawień, zamiast wprowadzać równoległy mechanizm
zamawiania.

## Możliwości

### 1. Import CSV / Excel → koszyk lub zapytanie ofertowe

`POST /api/v1/quick-order/import` przyjmuje wklejony CSV (`csv`) **albo** przesłany plik CSV /
`.xlsx` (`file: { filename, contentBase64 }`). Oba są sprowadzane do tego samego modelu wiersza i
sprawdzane względem katalogu:

- Wymagane kolumny to `sku` i `quantity` (wiersz nagłówka, dowolna kolejność, bez rozróżniania
  wielkości liter). Każda inna kolumna jest traktowana jako **wartość atrybutu wariantu** i
  dopasowywana do atrybutów osi wariantów produktu nadrzędnego — wiersz zostaje rozpoznany tylko
  wtedy, gdy pasuje dokładnie jeden wariant dostępny do zakupu.
- Komórki mogą być rozdzielone przecinkami, średnikami albo tabulatorami: import używa separatora,
  z którym wiersz nagłówka zawiera obie wymagane kolumny, więc arkusz zapisany jako CSV ze
  średnikami jest czytany tak samo jak zapisany z przecinkami. Puste wiersze, znacznik BOM i pierwszy
  wiersz `sep=;` z Excela są pomijane.
- Plik bez użytecznego wiersza nagłówka dostaje w odpowiedzi `summary.missingHeader: true`, a każdy
  jego wiersz, także pierwszy, jest odrzucany jako `malformed_row`. Podgląd kupującego i operatora prosi wtedy
  o pierwszy wiersz z nazwami kolumn `sku` i `quantity`, rozdzielonymi tak samo jak wiersze.
- Odpowiedź dzieli wiersze na `recognized` i `rejected` (każdy odrzucony z powodem: `sku_missing`,
  `quantity_invalid`, `product_not_found`, `product_archived`, `malformed_row`,
  `variant_not_resolved`, `variant_ambiguous`, `row_limit_exceeded`, `below_minimum`) i zawiera
  `summary`. Wiersz z samym SKU produktu sprzedawanego w wariantach bierze jego wariant, gdy produkt ma
  dokładnie jeden, a dostaje `variant_ambiguous`, gdy ma ich kilka: podaj SKU wariantu albo dodaj
  kolumny jego atrybutów. `product_archived` oznacza, że produkt jest zarchiwizowany (akcją Archiwizuj
  katalogu), niezależnie od statusu; produkt jedynie wyłączony w kanale kupującego dostaje
  `product_not_found`, jak każdy produkt, którego kupujący nie może tam zamówić.
- SKU jest najpierw dopasowywane w dokładnym brzmieniu. SKU, które w takim brzmieniu niczego nie
  znajduje, pasuje do produktu lub wariantu, którego SKU różni się tylko wielkością liter, gdy ma je
  dokładnie jeden produkt widoczny dla kupującego (albo operatora); rozpoznany wiersz pokazuje wtedy
  prawdziwe SKU produktu. Gdy ma je więcej niż jeden, wiersz jest odrzucany jako `product_not_found`
  z `ambiguousLetterCase: true`, a oba podglądy mówią: „Więcej niż jeden produkt ma ten SKU zapisany
  inną wielkością liter. Wpisz SKU dokładnie tak, jak jest zapisany.” Usunięty produkt lub wariant z
  SKU w dokładnym brzmieniu nie jest dopasowaniem: wiersz dostaje `product_archived` tylko wtedy, gdy
  nie pasuje żaden pojedynczy aktywny produkt ani wariant z inną wielkością liter.
- Powtórzone SKU są łączone (ilości się sumują); wiersze powyżej `quick_order.import_max_rows` są
  odrzucane. Ustawienie jest ograniczane do zakresu **1–10 000** bez względu na zapisaną wartość.
- Plik jest odrzucany przed odczytem, gdy ma ponad **5 MB** (CSV lub `.xlsx`), gdy skoroszyt `.xlsx`
  po rozpakowaniu ma ponad **50 MB** albo gdy arkusz ma ponad **10 000** wierszy pod nagłówkiem:
  `413 QUICK_ORDER_IMPORT_TOO_LARGE`, `details.code` `file_bytes`, `expanded_bytes` lub `rows`.
  Wiersz skoroszytu jest czytany do 256. kolumny.
- Strona szybkiego zamówienia w sklepie wysyła wklejoną listę albo plik (jako base64) przez akcję
  serwerową, której treść Next odrzuca powyżej 1 MB. Dlatego strona najpierw mierzy tę treść
  w przeglądarce i powyżej **900 KiB** niczego nie wysyła: podaje, jak duży może być plik (około
  674 KB, bo base64 jest o jedną trzecią większy) albo wklejona lista (około 899 KB), prosi
  o podzielenie go i zostawia plik lub tekst.

`POST /api/v1/quick-order/build` zamienia potwierdzone, rozpoznane wiersze w **koszyk**
(`CartService`) albo **zapytanie ofertowe** (`RfqService`), z bieżącymi cenami kupującego z
cenników — wyceną koszyka dla koszyka i cenami referencyjnymi zapytania dla zapytania.
Odpowiedniki w panelu administracyjnym
(`/api/v1/admin/quick-order/import` i `/build`, chronione przez `orders:write`) budują koszyk lub
zapytanie w imieniu wybranego klienta przez `onBehalfOf`.

**Uprawnienia w organizacji.** Import kupującego wymaga `carts.create` **albo**
`quote_requests.create`: z pliku może powstać koszyk lub zapytanie ofertowe, więc podgląd widzi
członek, który może zrobić którekolwiek z nich. Członek bez obu uprawnień dostaje odmowę
`403 ORGANIZATION_PERMISSION_REQUIRED` z kodem `carts.create`, zanim plik zostanie odczytany —
uszkodzony plik dostaje tę samą odpowiedź. Uprawnienie modułu, który jest wyłączony, niczego nie
daje, więc gdy `quote_requests` jest wyłączony, import dopuszcza tylko `carts.create`. Budowanie
przez kupującego wymaga uprawnienia do utworzenia
celu — `carts.create` dla celu `cart`, `quote_requests.create` dla celu `quote_request` —
sprawdzanego na samym początku, zanim pozycje zostaną odczytane. Oba uprawnienia deklarują moduły
`carts` i `quote_requests`; odmowa to `403 ORGANIZATION_PERMISSION_REQUIRED` z nazwą kodu.
Odpowiedniki w panelu są chronione wyłącznie uprawnieniem operatora `orders:write`: operator nie ma
roli w organizacji, więc klient, w którego imieniu powstaje koszyk lub zapytanie, nie jest
sprawdzany. To, co powstanie, jest oceniane, gdy klient z tego skorzysta.

W storefroncie strona szybkiego zamówienia (`/quick-order`) stosuje tę samą regułę. Członek bez obu
kodów zamiast importu widzi wyjaśnienie: *„Twoja rola nie pozwala dodawać produktów do koszyka ani
wysyłać zapytań ofertowych, dlatego szybkie zamówienie jest dla Ciebie niedostępne.”* Po imporcie
**Dodaj wszystko do koszyka** jest dostępne tylko z `carts.create`, a **Wyślij jako zapytanie
ofertowe** — tylko z `quote_requests.create`, więc członek, który ma wyłącznie to drugie, importuje
plik i może jedynie poprosić o ofertę.

**Minimalne ilości zamówienia w pliku.** Podgląd ocenia minimum każdego produktu w sztukach na
**łącznej ilości produktu w całym pliku** — po połączeniu powtórzonych wierszy i zsumowaniu
wszystkich wariantów produktu — nigdy razem z koszykiem kupującego, więc werdykt podglądu i
budowania mogą się różnić. Wiersze odrzucone z innego powodu nie liczą się do żadnej sumy.

- W imporcie **kupującego** każdy wiersz produktu, którego suma w pliku jest poniżej minimum, jest
  odrzucany z powodem `below_minimum`, z `minimum` i `productTotal` użytymi w werdykcie.
- W imporcie **operatora** (trasa panelu) taki wiersz zostaje w `recognized` z
  `warning: { reason: 'below_minimum', minimum, productTotal }`, a podsumowanie liczy go w
  `warningCount`. Ekran zamawiania w imieniu klienta oznacza wiersz plakietką i nadal go buduje — do
  zapytania ofertowego bez zmian, do koszyka z zastrzeżeniem sprawdzenia koszyka.

**Budowanie.** Budowanie koszyka z więcej niż **200** pozycjami albo zapytania ofertowego z więcej
niż **1000** pozycjami (zgłoszenie #943) jest odrzucane w całości z kodem `422 VALIDATION_FAILED`,
`details: { code: 'too_many_items', maximum }`, gdzie `maximum` to limit danego celu, przed
czymkolwiek innym, tak samo dla kupującego i operatora. Do 1000 pozycji trafia do jednego zapytania
ofertowego.

- Cel `cart` dodaje pozycje jedną partią ocenianą razem z koszykiem. Dodaje **każdą pozycję, którą
  może**, a każdą pozostałą zgłasza w `rejected[]`, w kolejności z żądania, z kluczem `index`
  (pozycja wiersza w `items`, liczona od zera), z `productId`, `variantId` i `quantity` tej pozycji
  oraz z przyczyną `reason`:
  - `below_minimum`: po dodaniu produkt byłby poniżej minimum. Wpis zawiera też `productName`,
    `kind`, `minimum` oraz `packagingUnitName` dla minimum jednostki opakowania.
  - `product_not_found`: produkt jest nieznany albo klient nie może go zobaczyć, albo kanał go nie
    sprzedaje, albo jest poza oknem publikacji lub wyłączony w języku żądania. Wszystkie te
    przypadki wyglądają tak samo, a wpis zawiera wyłącznie dane podane przez wywołującego, więc nie
    da się ich rozróżnić. Dla tej trasy zastępuje to pojedynczą odpowiedź „nie znaleziono”, którą
    funkcja 163 zapisała dla ścieżki partii (`specs/163-product-data-scopes/contracts/consumers.md`,
    wiersz 13).
  - `refused`: produkt został rozpoznany, ale koszyk nie przyjął pozycji. Wpis zawiera `code`, kod
    błędu API: `CART_PRODUCT_QUOTE_ONLY`, `CART_PRODUCT_UNPRICED`,
    `CART_PRODUCT_COMPOSITE` (zestaw albo produkt grupowany), `PRODUCT_VARIANT_REQUIRED` albo
    `PRODUCT_VARIANT_NOT_FOUND` (produkt sprzedawany w wariantach bez wariantu albo z wariantem,
    którego nie ma), `CART_LINE_CAP_EXCEEDED` albo
    `LINE_QUANTITY_EXCEEDED`.

  Każdy wpis może też mieć `message`: powód jako zdanie w języku odpowiedzi. Pozycję `refused`
  opisuje moduł, do którego należy jej kod, więc klient API może pokazać odmowę, której kodu nie zna.
  Kod bez zdania przychodzi bez `message`.

  Odpowiedź zawiera też `addedCount`, liczbę dodanych pozycji, więc `addedCount + rejected.length`
  to liczba wysłanych pozycji. Budowanie, które niczego nie dodaje, również odpowiada `200`, z
  `addedCount: 0` i wszystkimi pozycjami zgłoszonymi; jeśli klient nie miał koszyka w kanale, powstaje
  pusty koszyk. Przed wersją 0.114.0 niedostępna pozycja odrzucała całe budowanie z kodem
  `404 PRODUCT_NOT_FOUND`, a pozycja sprzedawana na zapytanie lub bez ceny odpowiadała swoim `422`
  dopiero po dodaniu wcześniejszych pozycji. Gdy wyłączony jest moduł, od którego zależy budowanie
  (`carts`, `catalog`, wyceny), całe żądanie nadal jest odrzucane z kodem `503 MODULE_DISABLED` i
  żadna pozycja nie jest zgłaszana. Przyczyny są tokenami maszynowymi: sklep i panel administracyjny
  opisują je słowami.
- Cel `quote_request` to jedno zapytanie ofertowe, nie partia: budowanie kupującego jest odrzucane
  poniżej minimum jak każde zapytanie ofertowe klienta, a budowanie operatora jest zapisywane z
  pozycjami oznaczonymi dla działu sprzedaży (strona modułu Quote Requests). Nadal jest odrzucane w
  całości, tak jak zakup jednym kliknięciem (§5).

**Przy ograniczonej widoczności produktów (ekran operatora).** Gdy `product_visibility_rules` jest
włączony, administrator, którego rola jest przypisana do kategorii widoczności albo nie ma żadnej i
dlatego nie widzi produktów, dostaje na obu trasach panelu odpowiedź według tej kategorii. Liczy się
administrator, który wysyła żądanie; nic nie jest wnioskowane z rodzaju wywołania.

- **Import** (`/api/v1/admin/quick-order/import`) odpowiada na wiersz, którego produktu lub wariantu
  administrator nie widzi — wskazany jego SKU albo SKU wariantu — dokładnie tak jak na wiersz z
  nieznanym SKU: odrzuca go jako `product_not_found`, w jego miejscu, i liczy jak nieznany SKU. Nic
  w odpowiedzi nie odróżnia ukrytego SKU od nieznanego. Kolumny atrybutów są dopasowywane tylko do
  wariantów, które administrator widzi: kolumny wskazujące ukryty wariant widocznego produktu dają
  `variant_not_resolved`, jak kombinacja, której nie ma żaden wariant, a ukryty wariant nigdy nie
  czyni wiersza `variant_ambiguous`. Produkt, którego wszystkie warianty są ukryte, daje
  `variant_not_resolved`. Administrator, który nie widzi żadnych produktów, dostaje każdy wiersz
  z SKU jako nieznany.
- **Budowanie** (`/api/v1/admin/quick-order/build`) sprawdza każdą pozycję, dla obu celów, po limicie
  pozycji i zanim zapyta koszyk lub zapytanie ofertowe. Gdy którakolwiek pozycja jest poza
  kategorią, całe budowanie jest odrzucane kodem `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, a każda
  odrzucona pozycja jest wskazana jako `{ path: 'items.<i>' }` według indeksu w `items`; nic nie jest
  zapisywane: koszyk klienta się nie zmienia, a żadne zapytanie ofertowe nie powstaje ani nie
  dostaje numeru. Pozycja wskazująca produkt lub wariant, który nie istnieje, jest odrzucana tak
  samo, więc odpowiedź nigdy nie odróżnia produktu ukrytego od brakującego. Odmowa nie wymienia
  kategorii, ceny ani produktu.
- **Ekran „Szybkie zamówienie w imieniu klienta”** pokazuje zdanie serwera raz, oznacza każdy
  odrzucony wiersz podglądu tekstem „Poza Twoją kategorią widoczności. Usuń ten wiersz z pliku lub
  wklejonego CSV i ponów podgląd.” z ikoną, przenosi fokus do pierwszego oznaczonego wiersza i trzyma
  przyciski **Zbuduj koszyk** i **Zbuduj zapytanie ofertowe**
  nieaktywne — z powodem widocznym obok nich — dopóki nowy podgląd nie zastąpi wierszy. Wiersz,
  na który import odpowiedział jak na nieznany SKU, wygląda jak każdy wiersz z nieznanym SKU.

Administrator bez ograniczeń, a gdy `product_visibility_rules` jest nieobecny, wyłączony lub
dezaktywowany — każdy, zachowuje działanie opisane w poprzednich akapitach, a pozycję, którą tylko reguła witryny
trzyma poza kanałem zamówienia, koszyk zgłasza jak dotąd. Własny import i budowanie kupującego —
także gdy używa ich administrator zalogowany jako ten kupujący — nie sprawdzają żadnej kategorii.
Strona modułu Reguły widoczności produktów (`product_visibility_rules`) wymienia każdą
powierzchnię, której to dotyczy.

**Podgląd między importem a budowaniem.** Sklep przechowuje tu podgląd kupującego, gdy ten go
przegląda i poprawia: `GET /api/v1/quick-order/preview` odpowiada `{ data: preview | null }`, `PUT`
go zastępuje, a `DELETE` usuwa (`204`). Podgląd to odpowiedź importu z poprawkami kupującego. Moduł
trzyma **jeden podgląd na sesję kupującego**, w Redisie, pod kluczem złożonym z organizacji
kupującego, samego kupującego i skrótu sesji. Kupujący z innej organizacji ani ten sam kupujący
zalogowany w innej sesji niczego nie odczytają. Wszystkie trzy wymagają zalogowanego kupującego, a
żaden identyfikator podglądu nie trafia do adresu URL. Zapis wymaga uprawnienia importu
(`carts.create` albo `quote_requests.create`); odczyt i usunięcie własnego podglądu wymagają tylko
sesji. Wiersz wariantu jest odczytywany z polem `variantLabel`, nazwą wariantu w języku żądania,
którą strona pokazuje w kolumnie *Wariant*. Pole jest tylko wtedy, gdy SKU wiersza oznacza ten
wariant, a kupujący widzi jego produkt; w przeciwnym razie strona pokazuje SKU. Nazwa nie jest
zapisywana, a `PUT`, który ją odeśle, zostanie przyjęty bez niej.

- **Limit wierszy to `quick_order.import_max_rows`** w chwili zapisu podglądu (ograniczany do
  1–10 000). Liczą się wiersze wczytane przez import, rozpoznane i odrzucone. Wiersze ponad limit
  importu nie są przechowywane pojedynczo: podgląd trzyma je jako jedną liczbę
  `summary.overflowCount`, a limit, który przekroczyły, w `summary.rowLimit`. Sklep pokazuje jeden
  komunikat: *„Wczytano tylko pierwsze 2000 wierszy pliku. Pominięte wiersze: 15. Podziel plik i
  zaimportuj resztę osobno.”*
- Import zawsze się więc mieści. Limit ogranicza tylko to, co dochodzi z wyszukiwania: zapis, który
  powiększa podgląd ponad limit, jest odrzucany z kodem `422 VALIDATION_FAILED`,
  `details: { code: 'too_many_lines', maximum }`, gdzie `maximum` to wartość ustawienia. Zapis, który
  nie dodaje wierszy (zmiana, usunięcie, pozycje pozostawione przez budowanie koszyka), jest
  przyjmowany nawet wtedy, gdy ustawienie obniżono poniżej zapisanego podglądu.
- Treść większa niż 2 MiB jest odrzucana z kodem `413`, niezależnie od ustawienia. Odrzucony zapis
  zostawia poprzedni podgląd bez zmian.
- **Budowanie koszyka obejmuje najwyżej 200 pozycji, zapytania ofertowego 1000.** Gdy podgląd ma
  więcej niż 200 rozpoznanych pozycji (odrzucone wiersze nie są budowane i się nie liczą), koszyk
  buduje się partiami (poniżej), a *Wyślij jako zapytanie ofertowe* nadal wysyła wszystkie pozycje
  w jednym zapytaniu ofertowym (zgłoszenie #943). Powyżej 1000 pozycji sklep informuje o tym nad
  przyciskami i wyłącza *Wyślij jako zapytanie ofertowe*, dopóki kupujący nie usunie części pozycji
  albo nie podzieli pliku. Odmowa `too_many_items` przy budowaniu zostaje jako zabezpieczenie.
- **Powyżej 200 pozycji koszyk buduje się partiami** (zgłoszenie #943). Kupujący, który może
  budować koszyk, dostaje *Dodaj kolejne pozycje do koszyka (200)* zamiast *Dodaj wszystko do
  koszyka*, na stronie i na pasku akcji w widoku mobilnym. Partia wysyła pierwsze 200 rozpoznanych
  pozycji w kolejności podglądu, pomijając pozycje, które mają już werdykt (`notAdded`) z
  wcześniejszego budowania: ponowne wysłanie tylko powtórzyłoby werdykt. Potem podgląd zawiera
  pozycje, których partia nie dodała, każdą zachowaną tak jak po każdym częściowym budowaniu
  (poniżej), a za nimi wszystkie pozycje, których partia nie wysłała. Odrzucone wiersze importu
  także zostają. Komunikat o stanie, na który przechodzi fokus, podaje, ile pozycji dodano i ile
  zostało na liście, oraz wymienia każdą pozycję, której ta partia nie dodała, z powodem. Nigdy nie
  wymienia odrzuconych wierszy importu ani pozycji pominiętej przez wcześniejszą partię: podgląd
  zapisuje wiersze pliku, którym partia wydała werdykt (`stepVerdictLines`), a każdy inny zapis
  podglądu je usuwa. Tak jak po ostatnim budowaniu lista obejmuje najwyżej liczbę podaną w adresie, a
  *+N więcej* liczy pozycje, których nie da się nazwać. Gdy zostanie
  200 pozycji lub mniej, wraca *Dodaj wszystko do koszyka* i buduje resztę. Kupujący, który może
  tylko wysyłać zapytania ofertowe, nie dostaje partii ani komunikatu, dopóki lista nie przekroczy
  1000 pozycji. Ekran *Szybkie zamówienie w imieniu klienta* w panelu administracyjnym działa tak
  samo: powyżej 200 pozycji *Dodaj kolejne pozycje do koszyka (200)* zastępuje *Zbuduj koszyk*, a
  ekran podaje, ile pozycji zostało, i wymienia pozycje, których ta partia nie dodała. *Zbuduj
  zapytanie ofertowe* buduje do 1000 pozycji, a powyżej jest wyłączone z komunikatem.
  Gdy każda pozostała pozycja została pominięta przez wcześniejszą partię, *Zbuduj koszyk* jest
  wyłączone, a komunikat każe poprawić plik i zaimportować go ponownie.
- **Odpowiedź, która nie dotarła** (zgłoszenie #943). Gdy odpowiedź na budowanie koszyka nie dotrze
  (błąd sieci, przekroczony czas, odpowiedź, której nie da się odczytać, albo kod 5xx inny niż
  `MODULE_DISABLED`), pozycje mogą już być w koszyku, a lista zostaje bez zmian, więc ponowna próba
  dodałaby je drugi raz. Sklep mówi, że pozycje mogą już być w koszyku, i podaje odnośnik do niego,
  zanim kupujący doda je ponownie (`problem=build_unknown`). Ekran w imieniu klienta mówi to samo
  słowami operatora, z odnośnikiem do koszyka klienta, który zwróciło wcześniejsze budowanie, a w
  przeciwnym razie do listy koszyków, dla operatora z uprawnieniem `carts:read`. Czysta odmowa
  wygląda jak dotąd. Dwa budowania wysłane w tej samej chwili z dwóch kart nie są wstrzymywane.
- **Pełny koszyk nie kończy listy** (zgłoszenie #943). Koszyk mieści najwyżej 200 różnych produktów
  i odmawia każdego kolejnego z kodem `CART_LINE_CAP_EXCEEDED`. Taka pozycja nie dostaje werdyktu:
  zostaje na liście jako pozycja jeszcze niewysłana, nie jest wymieniana wśród niedodanych, a
  następna partia albo *Dodaj wszystko do koszyka* wysyła ją ponownie. Gdy w koszyku jest już 50
  produktów, partia dodaje 150, a pozostałe 50 czeka. Pozycja produktu, który już jest w koszyku,
  nadal trafia do koszyka, a jej ilość się sumuje. Komunikat o stanie raz mówi, że koszyk jest pełny
  (należy złożyć zamówienie lub wysłać zapytanie ofertowe, a potem dodać kolejne pozycje), zawiera
  odnośnik do koszyka i podaje, że lista jest przechowywana przez 60 minut od ostatniej zmiany; adres
  zawiera liczbę takich pozycji jako `full`. Ekran w imieniu klienta mówi to samo słowami operatora,
  z odnośnikiem do koszyka klienta dla operatora z uprawnieniem `carts:read`.
- Podgląd wygasa **godzinę po ostatnim zapisie**. Odczyt tego czasu nie wydłuża. Wygasły podgląd
  odczytuje się jako `null`, a sklep prosi kupującego, by ponownie wkleił listę albo przesłał plik.
- Po budowaniu koszyka, które nie dodało wszystkich pozycji, sklep zachowuje dokładnie te pozycje,
  których nie dodano, dopasowane do `rejected[]` po `index`, każdą tam, gdzie kupujący może coś z nią
  zrobić. Pozycja `below_minimum` albo `refused` z kodem innym niż `CART_LINE_CAP_EXCEEDED` zostaje
  wśród rozpoznanych z werdyktem (`notAdded`),
  więc kupujący może zmienić jej ilość, usunąć ją albo wysłać jako zapytanie ofertowe. Pozycja
  `product_not_found` przechodzi do odrzuconych wierszy i brzmi *Nie znaleziono produktu*, tak jak
  nieznany SKU przy imporcie. Dodane pozycje są usuwane, więc ponowne budowanie nigdy nie wysyła ich
  drugi raz. Strona podaje, ile pozycji dodano, wymienia każdą niedodaną, a adres zawiera tylko
  liczby.
- Sklep usuwa podgląd po udanym budowaniu i przy wylogowaniu. Wygasła sesja nie może go już
  wskazać, więc wygasa on sam.
- Gdy moduł jest wyłączony, trzy punkty końcowe odpowiadają `503 MODULE_DISABLED`; zapisane podglądy
  zostają bez zmian i po ponownym włączeniu modułu są znów dostępne, o ile nie minęła ich godzina.

Pliki `.xlsx` są odczytywane przez **`exceljs`** (tylko w backendzie, w osobnym pliku
`excel-importer.ts`); czytany jest tylko pierwszy arkusz. `exceljs` wczytuje cały skoroszyt,
dlatego `import-limits.ts` najpierw go mierzy za pomocą `node:zlib`: ile bajtów daje rozpakowanie
każdej części i ile wierszy ma każdy arkusz.

### 2. Szybkie wyszukiwanie

`GET /api/v1/quick-order/search?q=` dopasowuje według SKU, nazwy produktu oraz wartości atrybutów
oznaczonych jako **`quick_searchable`** (osobna flaga logiczna w `product_attributes`, przełączana w
zarządzaniu atrybutami w panelu). Wartości atrybutów bez tej flagi nigdy nie są dopasowywane.
Wymaga sesji; ograniczone do kanału sprzedaży.
Produkt sprzedawany w wariantach ma w wyniku `variantRequired: true`: zamiast go dodać, strona
prowadzi na stronę produktu, na której wybiera się wariant. Taki produkt można też znaleźć po SKU
wariantu lub jego części. Wynik ma wtedy pole `variants`: każdy wariant, którego SKU pasuje, z jego
`variantId`, `sku` i `label` (na przykład `Kolor: Niebieski · Rozmiar: M`), najwyżej 10 w kolejności
SKU. Strona pokazuje je pod produktem, każdy z własną ilością i przyciskiem **Dodaj**. Dopóki
wpisany tekst jest częścią SKU samego produktu, wariantów nie ma na liście, bo pasowałyby wszystkie;
pełne SKU wariantu zawsze go pokazuje.
Dostępność i nazwy wyników zależą od języka żądania: `Accept-Language` jest czytany jako lista z
wagami `q` dopasowywana do języków kanału sprzedaży, a w braku dopasowania obowiązuje język domyślny
kanału. W tym samym języku oceniane są produkty przy budowaniu i przy zakupie jednym kliknięciem.

### 3. Domyślne preferencje zamawiania

`quick_order_default_preferences` przechowuje cztery wartości domyślne — metodę płatności, metodę
dostawy, adres do faktury i adres dostawy — dla każdego celu (`scope` = `organization` |
`customer`). Wygrywa wartość najbardziej szczegółowa (ustawienie klienta nadpisuje ustawienie
organizacji, osobno dla każdego pola), a w chwili użycia sprawdzane jest ponownie, czy wartość jest
nadal dopuszczalna (aktywna, dozwolona dla organizacji, adres istnieje — w przeciwnym razie null).

- Storefront: klient zarządza własnymi wartościami domyślnymi (`/preferences`); checkout wstępnie
  wybiera wyznaczone wartości domyślne. Członek z rolą *Administrator* swojej organizacji zarządza
  także zakresem organizacji i wartościami domyślnymi pozostałych członków organizacji. Jest to
  zastrzeżone dla roli *Administrator* — nie jest uprawnieniem, nie można go przyznać innej roli,
  a każdy inny otrzymuje odmowę `403 FORBIDDEN`. Na stronie `/preferences` Administrator organizacji
  firmowej widzi drugi formularz, *Ustawienia domyślne organizacji*, z własnym przyciskiem zapisu;
  organizacja osobista (B2C) go nie dostaje.
- Odczyt jest szerszy niż zarządzanie o jeden wiersz: każdy członek może odczytać
  (`GET /api/v1/quick-order/preferences?scope=organization`) wartości domyślne własnej organizacji,
  czyli te, które dziedziczy. Strona podaje je w pustej opcji każdego pola („Domyślnie
  w organizacji: …” albo „Brak ustawienia organizacji”).
- Domyślny adres jest zawsze jednym z adresów organizacji — jedynej książki adresowej klienta. Usunięcie adresu usuwa też to ustawienie: pole jest puste, a ekran organizacji mówi o tym obok pola, jeśli adres usunięto właśnie tam.
- Panel: `/api/v1/admin/quick-order/preferences` — administrator platformy zarządza dowolnym
  zakresem, a handlowiec tylko organizacjami w swoim zasięgu (przypisanymi mu oraz każdą, do której nie jest przypisany żaden inny handlowiec) i ich klientami; zapis wskazujący nieistniejącą organizację otrzymuje `404 NOT_FOUND`. Każda zmiana jest
  audytowana.
  W panelu administracyjnym domyślne ustawienia są panelem na ekranie organizacji i na ekranie
  klienta, a panel nie ma własnego przycisku zapisu: zmiana czeka na zapis, liczy ją jeden przycisk
  Zapisz tego ekranu i zapisuje ją po własnych zmianach organizacji lub klienta. Jeśli zapis panelu
  się nie powiedzie, choć reszta została zapisana, ekran o tym informuje, ustawienia nadal czekają na
  zapis, a kolejne Zapisz zapisuje tylko je.

### 4. Ponowne zamówienie

„Zamów ponownie” przy wcześniejszym zamówieniu tworzy nowy koszyk (`POST /orders/:id/reorder`) albo
nowe zapytanie ofertowe (`POST /orders/:id/clone-to-quote`) po bieżących cenach, zgłaszając
niedostępne pozycje i respektując ustawienie `orders.reorder_enabled`.

### 5. Zakup jednym kliknięciem

Gdy rola kupującego ma uprawnienia **Zakup jednym kliknięciem** (`quick_order.one_click`) **oraz**
składania zamówień bez akceptacji (`carts.order_without_approval`), w kanale sprzedaży kupującego
włączone jest `quick_order.one_click_buy_enabled` **i** kupujący ma wszystkie cztery dopuszczalne
wartości domyślne, strona produktu pokazuje przycisk „Kup jednym kliknięciem”. Pomija on koszyk i checkout: zamówienie jest składane z wartości domyślnych,
a kupujący trafia tam, gdzie wskazuje `nextAction` płatności (przekierowanie do bramki albo strona
zamówienia lub sukcesu, gdy krok płatności nie jest potrzebny).
Gdy brakuje jedynie wartości domyślnej (`missing_defaults`), strona produktu zamiast przycisku
pokazuje krótką wskazówkę z odnośnikiem do `/preferences`; z każdego innego powodu nie pokazuje
niczego.

Koszyk kupującego pozostaje nietknięty. Produkt trafia do osobnego koszyka roboczego (*Koszyki
robocze* modułu koszyków) przez metodę koszyka `addItems` z `workingBasket: true`
i `onBelowMinimum: 'throw'`, a `OrderService.placeOrder` składa zamówienie z tego koszyka. To, co
kupujący miał w koszyku — także pozycje wypełnione z zaakceptowanego zapytania ofertowego —
pozostaje tam później. Pozycja odrzucona przed zapisem — poniżej minimalnej ilości zamówienia, bez
ceny albo dostępna tylko przez zapytanie ofertowe — niczego nie zapisuje. Odmowa przy składaniu
zamówienia, już po zapisaniu pozycji (stan magazynowy, organizacja, metoda płatności lub dostawy),
ponownie usuwa koszyk roboczy.

Obowiązują te same warunki co przy zwykłym zamówieniu (aktywna organizacja, wartość minimalna, limit
kredytowy, stan magazynowy, minimalna ilość zamówienia).

**Ilość** pochodzi z pola na stronie produktu, w wybranym tam opakowaniu i z wybranym wariantem
(zgłoszenie #3810). Ilość pusta albo taka, której nie można zamówić, nie jest zamawiana: strona
poprawia pole, mówi o tym i czeka na kolejne naciśnięcie. `POST /api/v1/quick-order/one-click`
przyjmuje `quantity` i `packagingUnitId` tak jak `POST /api/v1/cart/items`. Bez `quantity` zamawia
jedno opakowanie albo minimalną ilość zamówienia produktu `simple` lub `configurable`, albo 1.

**Klienci prywatni.** Dla nich przycisk ma treść *Zamawiam z obowiązkiem zapłaty*, a zdanie pod nim
mówi, że zamówienie składa się od razu. Można go nacisnąć tylko wtedy, gdy widać kwotę zamówienia.

**Kwota przed zamówieniem.** Pod przyciskiem strona produktu pokazuje, ile kosztuje zamówienie, w
kwotach brutto: produkty, rabat, dostawę, dopłatę za płatność i razem do zapłaty (zgłoszenie #3892).
Kwotę oblicza dla wybranego wariantu, ilości i opakowania, z zapisaną dostawą i metodą płatności
kupującego, ten sam kod, który składa zamówienie, i ponownie po zmianie któregoś z nich. Dopóki kwota
się oblicza albo nie da się jej obliczyć, przycisk klienta prywatnego jest nieaktywny, a strona mówi
dlaczego; przycisk firmy działa dalej. Zamówienie, które kosztowałoby więcej niż pokazana kwota, jest
odrzucane z `409 ORDER_TOTAL_INCREASED`, tak jak w checkoucie, a strona pokazuje nową kwotę;
zamówienie tańsze jest składane.

`GET /api/v1/quick-order/one-click/eligibility` podaje ją w `total` (`goods`, `discount`, `delivery`,
`paymentSurcharge`, `total` i `currency`), gdy zapytanie zawiera `productId` i `quantity`, a w razie
potrzeby `variantId` i `packagingUnitId`. Gdy kwoty nie da się obliczyć, `total` ma wartość `null`, a
`totalRefusal` zawiera kod błędu. Niczego to nie zapisuje ani nie rezerwuje, a koszyk kupującego nie
jest odczytywany. Stan magazynowy, limit kredytowy i minimalna wartość zamówienia są sprawdzane przy
składaniu zamówienia. `POST /api/v1/quick-order/one-click` przyjmuje pokazaną kwotę jako
`expectedTotal`, tak jak `POST /api/v1/orders`; bez niej nic nie jest porównywane.

**Kto może kupić jednym kliknięciem.** Zakup jednym kliknięciem to uprawnienie organizacji
`quick_order.one_click`, deklarowane przez ten moduł i domyślne dla członka. Wymaga też
`carts.order_without_approval`: członek, którego koszyki wymagają akceptacji, nie może jej w ten
sposób ominąć. `GET /api/v1/quick-order/one-click/eligibility` sprawdza rolę najpierw, w tej
kolejności:

| `reason` | Kiedy |
| --- | --- |
| `permission_required` | rola nie ma `quick_order.one_click` (także gdy nie ma żadnego z dwóch) |
| `cart_approval_required` | rola ma je, ale nie ma `carts.order_without_approval` |
| `setting_disabled` | ustawienie jest wyłączone dla kanału |
| `missing_defaults` | jedna z czterech wartości domyślnych nie daje się wyznaczyć |

`POST /api/v1/quick-order/one-click` jest odrzucane według tej samej zasady, zanim koszyk roboczy
zostanie zapisany: `403 ORGANIZATION_PERMISSION_REQUIRED` z kodem `quick_order.one_click` albo
`carts.order_without_approval`, gdy brakuje tylko tego drugiego. Kupujący odrzucony z powodu
ustawienia lub wartości domyślnych otrzymuje odpowiedź `422 ONE_CLICK_UNAVAILABLE` z powodem z
oceny dostępności jako `details.code` (`setting_disabled` albo `missing_defaults`) i ponownie jako
`details.reason`, w języku kupującego. Do zgłoszenia #641 była to odpowiedź
`422 VALIDATION_FAILED` z `details.code: 'one_click_unavailable'` i angielskim zdaniem. Storefront
ukrywa przycisk, gdy tylko odpowiedź jest negatywna. Po wyłączeniu modułu jego uprawnienie znika
z edytora ról i z efektywnych uprawnień każdego członka; przyznane uprawnienia pozostają zapisane i obowiązują
ponownie po włączeniu modułu.

Przy aktualizacji rola *Członek* organizacji otrzymuje `quick_order.one_click` tylko tam, gdzie
otrzymuje `carts.order_without_approval` — czyli tylko w organizacji, która nie wymagała
akceptacji koszyków.

## Ustawienia

| Kod | Typ | Wartość domyślna | Zakres |
|------|------|---------|-------|
| `quick_order.one_click_buy_enabled` | boolean | `false` | dla kanału sprzedaży |
| `quick_order.import_max_rows` | number | `2000` (ograniczane do 1–10 000) | globalnie |

## Dane

- Nowa tabela `quick_order_default_preferences` (migracja `20260611T140359_quick_order_default_preferences.ts`).
- Podgląd kupującego jest tylko w Redisie, pod `b2b:quick_order:preview:*`, z czasem życia jednej
  godziny; nie trzyma go żadna tabela.
- Nowa kolumna `product_attributes.quick_searchable` (migracja `20260611T140400_catalog_attribute_quick_searchable.ts`,
  należy do `catalog`).

## Zależności

Korzysta z `orders` (rdzeń zamawiania), `carts`, `quote_requests`, `organizations`,
`payment_methods`, `delivery_methods`, `catalog`, `addresses` i `settings`. Moduł `orders` **nie**
zależy od `quick_order`; zakup jednym kliknięciem dostaje `OrderService` przez leniwy getter
podłączony przy kompozycji. Kategorię widoczności administratora odczytuje z
`product_visibility_rules` (`adminProductVisibilityPort`) i działa bez niego w ograniczonym zakresie:
gdy moduł jest nieobecny lub wyłączony, budowanie i import operatora niczego nie zawężają ani nie
odrzucają.

## Po scaleniu organizacji {#when-organizations-are-merged}

Organizacja, która zostaje, zachowuje własne ustawienia domyślne szybkiego zamówienia; jeśli ich
nie ma, przejmuje ustawienia duplikatu. Zobacz *Scalanie zduplikowanych organizacji* w
dokumentacji modułu Organizacje.
