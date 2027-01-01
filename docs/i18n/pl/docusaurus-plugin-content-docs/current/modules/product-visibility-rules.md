---
title: Reguły widoczności produktów
description: Ograniczanie, które produkty widzi rola administratora, według ceny katalogowej, i produkty kanału sprzedaży podążające za regułą
---

# Reguły widoczności produktów

Moduł `product_visibility_rules` robi dwie rzeczy:

- Ogranicza, które produkty widzi **rola administratora** w panelu administracyjnym i w API
  administracyjnym, według **cen katalogowych** produktów. Rola jest przypisana do *kategorii
  widoczności*, na przykład „ma cenę powyżej zera w EUR”, a jej użytkownicy widzą tylko produkty,
  które ją spełniają.
- Pozwala, by **produkty kanału sprzedaży witryny podążały za nazwaną regułą produktów** —
  *regułą witryny* — zamiast być zapisywane ręcznie, przez importy i przez konektory.

Obie części konfiguruje się osobno i każdej można używać bez drugiej.

## Jest dostarczany wyłączony {#ships-off}

Moduł jest dostarczany **wyłączony**. Wdrożenie wersji, która go zawiera, nie zmienia niczego dla
żadnego użytkownika ani żadnego kanału sprzedaży, dopóki operator go nie włączy: żadna lista
produktów nie jest zawężana, żaden kanał nie podlega regule, a ekrany i API modułu nie istnieją.
Gdy moduł jest wyłączony, nie da się niczego skonfigurować, więc przed pierwszym włączeniem nie ma
czego przygotowywać. Jedna odmowa dostarczana obok niego nie należy do tego modułu i działa
niezależnie od tego, czy jest włączony: kontekst klienta wywołujący port poleceń zapytań ofertowych
jest odrzucany (zob. [Kontekst klienta w porcie zapytań ofertowych](#quote-port-customer-context)).

**Skonfiguruj go zaraz po pierwszym włączeniu.** Od tej chwili każda rola, która ogląda lub obsługuje
zapytania ofertowe (ma `rfqs:handle` albo `rfqs:read` — tylko do odczytu), nie jest przypisana i nie ma żadnego z
[uprawnień znoszących ograniczenie](#self-lifting-permissions), **nie widzi żadnych produktów**,
dopóki nie zostanie przypisana. Administratorzy, którzy konfigurują moduł, mają
`product_visibility:manage`, więc przez cały czas widzą wszystko. Ekran konfiguracji pokazuje role
w tym stanie jako „Brak kategorii — nie widzi żadnych produktów”.

## Włączanie i wyłączanie {#switching-it-on-and-off}

Przełącznik aktywacji jest na **Platforma → Moduły**. Jego opis mówi, co robi przełącznik:

> Włączenie działa od razu: rola oglądająca lub obsługująca zapytania ofertowe, która nie ma przypisania, nie widzi
> żadnych produktów, dopóki nie zostanie przypisana. Wyłączenie znosi wszystkie ograniczenia
> produktów: każda ograniczona rola widzi wszystkie produkty, dopóki moduł jest wyłączony.
> Konfiguracja zostaje zachowana.

Włączenie to jedno kliknięcie bez potwierdzenia; ostrzeżeniem jest opis obok przełącznika.
Wyłączenie wymaga potwierdzenia. Oba są zapisywane z wykonawcą w dzienniku cyklu życia modułów.

**Gdy moduł jest wyłączony, wszystkie ograniczenia są zniesione** — każda ograniczona rola widzi
wszystkie produkty — a platforma działa tak, jakby modułu nie zainstalowano:

- żaden odczyt administracyjny nie jest zawężany i żaden zapis katalogu nie traktuje produktu jak
  nieistniejącego;
- żaden zapis przynależności do kanału sprzedaży nie jest odrzucany ani pomijany i żadna reguła nie
  jest obliczana;
- przynależność do kanałów zostaje taka, jaką reguły ostatnio ustawiły;
- żaden wiersz zamówienia ani zapytania ofertowego nie jest sprawdzany względem kategorii: zapisane
  reguły nie są egzekwowane w zamówieniach ani zapytaniach ofertowych (sprawdzenie wierszy działa
  bez modułu w trybie `degrades-without`);
- żaden administrator nie dostaje odmowy utworzenia klucza API ani rozpoczęcia logowania jako
  klient, a panel administracyjny oferuje obie akcje jak dotąd;
- ekrany konfiguracji i API `/api/v1/admin/product-visibility` nie istnieją.

Zapisane kategorie, przypisania i wskazania cenników nie są nigdzie egzekwowane, dopóki moduł jest
wyłączony.

Cała konfiguracja zostaje zachowana. Ponowne włączenie przywraca ją bez zmian, a moduł sprawdza
wtedy każdy kanał z regułą i w razie potrzeby przelicza ceny katalogowe. Ekran konfiguracji powtarza
ostrzeżenie: „Wyłączenie tego modułu w Platforma → Moduły od razu znosi wszystkie ograniczenia
produktów”.

## Kto jest ograniczony {#who-is-restricted}

Widoczność administratora to widoczność jego jedynej roli. Każda rola ma jeden z poniższych
skutków, pokazywany w sekcji **Role** ekranu konfiguracji, na liście ról i w edytorze roli:

| Pokazany skutek | Kiedy | Co widzą jej użytkownicy |
| --- | --- | --- |
| Kategoria: *nazwa* | rola jest przypisana do kategorii widoczności | tylko produkty spełniające jeden z warunków kategorii |
| Wszystkie produkty (przypisanie: bez ograniczeń) | rola jest przypisana do **bez ograniczeń** | wszystko, także produkty bez ceny katalogowej |
| Brak kategorii — nie widzi żadnych produktów | nieprzypisana, ma `rfqs:handle` albo `rfqs:read`, nie ma uprawnienia znoszącego ograniczenie | nic; lista produktów mówi, że rola nie ma kategorii widoczności produktów |
| Wszystkie produkty | nieprzypisana i nie ma ani `rfqs:handle`, ani `rfqs:read` | wszystko, jak dotąd |
| Wszystkie produkty — bez ograniczeń, nie można przypisać | `platform_admin` lub rola z uprawnieniem znoszącym ograniczenie | wszystko |
| Wszystkie produkty — uprawnienia roli znoszą ograniczenie | przypisana rola, która później dostała uprawnienie znoszące ograniczenie | wszystko; zapisane przypisanie nie działa, a ekran to oznacza |

*Ograniczona* na tej stronie znaczy: rola przypisana do kategorii albo nieprzypisana rola, która nie
widzi żadnych produktów.

Edytor ról mówi o tym tam, gdzie ma to znaczenie: gdy tylko zostanie zaznaczone `rfqs:read` albo
`rfqs:handle`, obok uprawnień pokazuje „Gdy reguły widoczności produktów są włączone, rola, której
tam nie przypisano, nie widzi żadnych produktów.”. Pokazuje to także dla nowej roli, zanim zostanie
zapisana.

### Uprawnienia znoszące ograniczenie {#self-lifting-permissions}

Rola z którymkolwiek z tych uprawnień mogłaby sama znieść swoje ograniczenie, dlatego jest **zawsze
bez ograniczeń i nie można jej przypisać** — serwer odrzuca jej przypisanie, do kategorii i do „bez
ograniczeń”, kodem `409 ROLE_NOT_MAPPABLE`:

- `*` (symbol wieloznaczny),
- `product_visibility:manage`,
- `platform.modules.activate`,
- `admin_users:manage`.

**Rola z `*` nie jest rolą, którą można ograniczyć.** Aby ograniczyć grupę użytkowników, daj im rolę,
która wymienia swoje uprawnienia jawnie i nie ma żadnego z czterech powyższych.

Administracja rolami nie pyta tego modułu. Przypisana rola, która dostanie jedno z tych uprawnień,
jest bez ograniczeń od następnego żądania jej użytkowników, a ekran konfiguracji oznacza jej
przypisanie jako niedziałające. Rola, która straci ostatnie z nich, jest oceniana od nowa od
następnego żądania: według zapisanego przypisania, a bez przypisania i z `rfqs:handle` albo `rfqs:read` — nie widzi
żadnych produktów.

## Konfiguracja {#configuring}

Konfigurację otwiera **⌘K / Ctrl+K → Reguły widoczności produktów** albo **Dostęp → Widoczność
produktów** na pasku bocznym (`/product-visibility`). Odczyt wymaga `product_visibility:read`;
zmiana wymaga `product_visibility:manage` **oraz** wywołującego, który widzi wszystkie produkty —
ograniczony administrator dostaje ekran tylko do odczytu, a API zapisu odpowiada mu `403`. Każda
zmiana to jeden zapis w dzienniku zdarzeń, z wykonawcą oraz stanem przed i po.

Ekrany podają nazwy kanałów sprzedaży z listy kanałów, która wymaga `sales_channels:read`. Bez
tego uprawnienia mówią raz, że nazwy kanałów są ukryte, i pokazują „Kanał sprzedaży 1 (nazwa
ukryta)” na ekranie reguł witryn oraz „Kanał sprzedaży (nazwa ukryta)” przy wskazaniu, nigdy
identyfikator kanału. Taki administrator może wskazać cennik przypisany do dokładnie jednego
kanału, ale nie może wskazać cennika przypisanego do kilku kanałów ani przypisać reguły do kanału:
w obu przypadkach kanał trzeba wybrać po nazwie.

Przejdź przez trzy sekcje w tej kolejności.

### Cenniki cen katalogowych {#catalogue-price-books}

**Cena katalogowa** produktu w walucie to cena, jaką silnik cen platformy daje mu przy ilości 1,
bez kupującego, z **cennika bazowego** tej waluty — albo, gdy dla waluty wskazano inny cennik,
z tego cennika, przy czym tam, gdzie wskazany cennik nie ma wiersza dla produktu, obowiązuje cena
bazowa. Każdy wariant produktu ma własną cenę katalogową.

Wskazanie to regularny cennik *dla wszystkich*, w tej walucie, razem z kanałem sprzedaży, do którego
cennik jest przypisany. Ekran oferuje tylko takie cenniki; API odrzuca każdy inny kodem
`422 DESIGNATION_INVALID`. Cennik w wersji roboczej lub poza datami obowiązywania można wskazać —
jest wtedy pokazywany jako **nieobowiązujący**.

Dopóki wskazany cennik nie obowiązuje — jest roboczy, poza datami, usunięty, odłączony od wskazanego
kanału albo przeniesiony poza odbiorców *dla wszystkich* — **waluta nie ma żadnej ceny
katalogowej**: cennik bazowy nie jest używany w zastępstwie. Ekran pokazuje wskazanie jako „Nie
obowiązuje:” z powodem. Każda ograniczona rola, która polega na tej walucie, traci te produkty, dopóki
cennik znów nie zacznie obowiązywać albo wskazanie nie zostanie zmienione. Administracja cennikami
nie odrzuca takich zmian; mówi o nich dopiero oznaczenie na tym ekranie.

Waluta bez wskazania używa swojego cennika bazowego. Waluta wyłączona nie spełnia żadnego warunku.

### Kategorie widoczności {#visibility-categories}

Kategoria to nazwa i jeden lub więcej warunków. Warunek to waluta i próg:

- **cena katalogowa powyżej zera** albo
- **ma cenę katalogową, także zero („brak ustalonej ceny”)**.

Produkt należy do kategorii, gdy spełnia **którykolwiek** z jej warunków. Cena 0 i brak ceny nigdy nie
są tym samym: produkt z wierszem o kwocie 0 ma cenę; produkt, któremu żaden wiersz nie nadaje ceny,
nie ma jej. Produkt konfigurowalny jest widoczny, gdy kwalifikuje się co najmniej jeden jego wariant,
a ograniczony użytkownik widzi tylko kwalifikujące się warianty.

Platforma nie dostarcza żadnych kategorii. Usunięcie kategorii, do której przypisano rolę, jest
odrzucane kodem `409 VISIBILITY_CATEGORY_IN_USE` z nazwami ról.

### Przypisania ról {#role-mappings}

Przypisz każdą rolę do jednej kategorii, do **bez ograniczeń** albo do niczego. Usunięcie
przypisania roli oglądającej lub obsługującej zapytania ofertowe (z uprawnieniem `rfqs:handle` albo `rfqs:read`) najpierw pyta: „Ta
rola ogląda lub obsługuje zapytania ofertowe. Dopóki nie zostanie ponownie przypisana, nie będzie widzieć
żadnych produktów.” Usunięcie przypisania każdej innej roli działa od razu. Przypisanie działa od
następnego żądania jej użytkowników; nikt nie musi logować się ponownie.

Przegląd ostrzega, w wierszu danej roli, o ograniczonej roli, która ma:

- `audit_log:read`: dziennik zdarzeń wymienia produkty, których ta rola nie widzi (zob.
  [Co widzi ograniczony administrator](#admin-surfaces));
- `integrations:manage`: rola może zarządzać kluczami API, ale jej użytkownicy nie mogą ich tworzyć,
  dopóki rola jest ograniczona (zob. [Odmowy dla ograniczonego administratora](#restricted-refusals));
- `customers:impersonate`: rola może logować się jako klient, ale jej użytkownicy nie mogą rozpocząć
  takiego logowania, dopóki rola jest ograniczona.

Każde ostrzeżenie opisuje uprawnienie słowami i nie pokazuje jego kodu.

### API konfiguracji {#configuration-api}

Wszystkie ścieżki są pod `/api/v1/admin/product-visibility` i istnieją tylko wtedy, gdy moduł jest
włączony.

| Metoda i ścieżka | Co robi |
| --- | --- |
| `GET /overview` | waluty ze wskazaniem i jego stanem, kategorie, skutek każdej roli, to, czy obsługuje zapytania ofertowe (`handlesQuoteRequests`), i jej ostrzeżenia, reguły produktów i ich kanały, każdy z liczbą pominiętych produktów i czasem sprawdzenia (`leftOff`, `null` do pierwszego sprawdzenia) |
| `POST /categories`, `PATCH /categories/:id`, `DELETE /categories/:id` | kategorie (`If-Match` z wersją) |
| `PUT /role-mappings/:roleId` | `{ "target": { "kind": "category", "categoryId": "…" } }`, `{ "target": { "kind": "unrestricted" } }` albo `{ "target": null }` |
| `PUT /designations/:currencyCode`, `DELETE /designations/:currencyCode` | wskazanie `{ "priceListId", "salesChannelId" }` albo powrót do cennika bazowego |
| `GET /designations/:currencyCode/options` | cenniki, które waluta może wskazać |
| `GET /attributes` | atrybuty, których może używać reguła produktów, z ich opcjami |
| `POST /product-rules`, `GET /product-rules/:id`, `PATCH /product-rules/:id`, `DELETE /product-rules/:id` | reguły produktów; `GET` podaje wersję jako `ETag`, `PATCH` przyjmuje `If-Match` |
| `POST /website-rules/previews`, `GET /website-rules/previews/:id`, `POST /website-rules/previews/:id/confirm` | podgląd, odpytywanie i potwierdzenie dołączenia albo zmiany |
| `DELETE /website-rules/attachments/:salesChannelId` | odłączenie reguły od kanału |
| `GET /website-rules/attachments/:salesChannelId/left-off` | produkty, których reguła nie mogła dodać do kanału, strona po stronie (`page`, `pageSize`) |

## Reguły witryn {#website-rules}

Otwórz **Dostęp → Reguły witryn** (`/product-visibility/website-rules` albo ⌘K → *Reguły witryn*).

**Reguła produktów** to nazwana definicja, która łączy, przez „wszystkie z” albo „dowolny z”:

- warunki na **atrybutach logicznych i wyboru**, które nie zależą ani od języka, ani od kanału
  (produkt bez wartości atrybutu nie spełnia warunku), oraz
- **warunki ceny katalogowej**, jak w kategorii widoczności.

Dołączenie reguły do kanału sprzedaży witryny czyni ją **regułą witryny** tego kanału: od tej pory
aktywny, niezarchiwizowany produkt jest w kanale dokładnie wtedy, gdy spełnia regułę. Kanał ma co
najwyżej jedną regułę witryny; jedna reguła może obejmować wiele kanałów. Produkty nieaktywne,
zarchiwizowane i usunięte nigdy nie trafiają do kanału z powodu reguły.

**Dołączenie reguły i zmiana dołączonej reguły zawsze przechodzą przez podgląd.** Ekran pokazuje, ile
produktów dołączy do każdego kanału i ile go opuści, i nic nie jest stosowane, dopóki nie
potwierdzisz. Podgląd może potwierdzić tylko administrator, który o niego poprosił, w ciągu 15 minut;
podgląd reguły, która od tego czasu się zmieniła, albo kanału, który w międzyczasie dostał inną
regułę, jest odrzucany jako nieaktualny i trzeba poprosić o nowy. Administrator może mieć naraz trzy
podglądy.

Zapisana reguła otwiera się w edytorze reguł. Reguła, która nie obejmuje żadnego kanału, zapisuje się
od razu. Reguła, która obejmuje kanał, zmienia się tylko przez podgląd produktów dołączających do
każdego kanału i opuszczających go, potwierdzony jak wyżej; jeśli w międzyczasie ktoś inny zapisał
regułę, edytor proponuje „Wczytaj aktualną wersję”. Reguły z grupowanymi warunkami, którą może
utworzyć tylko API, nie da się zmienić w edytorze.

**Odłączenie** zostawia produkty kanału takie, jakie reguła ostatnio ustawiła, a kanał znów przyjmuje
ręczne zmiany.

### Czego odmawia kanał z regułą {#governed-channel}

W kanale z regułą reguła jest jedynym, kto zapisuje przynależność produktów:

- **Ręczna** zmiana — dodanie lub usunięcie produktu na ekranie kanału albo aktualizacja zbiorcza,
  która wymienia kanał — jest odrzucana kodem `409 CHANNEL_MEMBERSHIP_GOVERNED` z nazwą reguły i nic
  się nie zmienia.
- Zapisy **automatyczne** — utworzenie produktu (przypisanie do kanału domyślnego), duplikowanie,
  import i konektory — **pomijają** kanał z regułą, a resztę zapisują jak dotąd.
- Nowy produkt albo produkt ponownie aktywowany (globalnie, przez przywrócenie z archiwum albo przez
  zmianę jego statusu w tym kanale na aktywny) **nie jest w kanale, dopóki reguła go nie dopuści**,
  w ciągu 5 minut; nigdy nie pojawia się wcześniej. Pierwszy zapis statusu w kanale po dopuszczeniu
  nie liczy się jako ponowna aktywacja, o ile status w kanale jest nadal taki jak w chwili
  dopuszczenia; gdy zmieniło go wcześniej coś innego (na przykład edycja zbiorcza), zmiana na aktywny
  się liczy. Zmiana statusu dla języka nigdy się nie liczy.
- **Edycja zbiorcza** nigdy nie włącza produktu, który jest w kanale: zbiorcza zmiana statusu na
  aktywny — globalnie albo statusu w tym kanale — oraz zbiorcze przywrócenie z archiwum produktu o
  statusie aktywnym kończą się dla tego produktu niepowodzeniem z powodem proszącym o zmianę w
  edytorze produktu, a pozostałe produkty edycji są zmieniane. Zmiana i przywrócenie w edytorze
  produktu są ponowną aktywacją jak wyżej. Cofnięcie edycji zbiorczej też jest ponowną aktywacją jak
  wyżej. Wyjątek dla pierwszego zapisu statusu w kanale po dopuszczeniu nie dotyczy edycji
  zbiorczej: jest ona odrzucana także wtedy; użyj edytora produktu.
- **Import produktów**, który zmienia status produktu w kanale z regułą na aktywny, jest ponowną
  aktywacją jak wyżej: rzeczywisty import usuwa produkt z tego kanału, dopóki reguła ponownie go nie
  dopuści. Krok *Sprawdź plik* tego nie zgłasza, bo jest to skutek uboczny zapisu, a nie odmowa;
  reguła nie odrzuca żadnego wiersza importu.
- Wartości zależne od kanału i od języka zapisane dla produktu, którego reguła jeszcze nie
  dopuściła, są zachowywane, a produkt pojawia się z nimi po dopuszczeniu. Administratorzy bez
  ograniczeń mogą odczytać te oczekujące wartości.
- Produkt może nie być w **żadnym kanale** — gdy jego jedyny kanał ma regułę, która go jeszcze nie
  dopuściła, albo gdy reguła usunęła go z jego jedynego kanału. Nigdy nie jest w zamian przenoszony do
  kanału domyślnego. Poza kanałami z regułą zasada „co najmniej jeden kanał” obowiązuje jak dotąd.
- Usunięcie kanału, którego produkty miałyby przejść do kanału domyślnego z regułą, jest odrzucane
  kodem `422 ENTITY_WOULD_HAVE_ZERO_CHANNELS`.
- Produkt spełniający regułę pozostaje poza kanałem, dopóki jego klucz URL ma tam inny produkt. Reguła
  dodaje pozostałe. Przy kanale na stronie *Reguły witryn* widać wtedy liczbę pominiętych produktów
  i można otworzyć ich listę z kluczem, drugim produktem i odnośnikiem do miejsca, w którym zmienia się
  klucz (dawny adres usuwa się na liście *Przekierowania* produktu, do którego należał). Policzony jest
  też produkt, którego nie dopuszcza do kanału własne sprawdzenie modułu nakładki; lista mówi wtedy, że
  nie chodzi o klucz; produkt, którego nie możesz zobaczyć, jest policzony, ale nie nazwany. Widać też,
  kiedy ostatnio sprawdzono wszystkie produkty, albo „jeszcze nie sprawdzono”: do pierwszego sprawdzenia
  po aktualizacji, dołączeniu lub zmianie reguły albo ponownym włączeniu modułu. Dziennik serwera dostaje
  ostrzeżenie z liczbą pominiętych i kilkoma pierwszymi.
  Nadaj produktowi własny klucz w tym kanale (można to zrobić przed dodaniem), a reguła go doda. Gdy
  zmieni się zamiast tego klucz drugiego produktu, pominięty doda cogodzinne sprawdzenie.

Zmiany przynależności wykonane przez regułę są zapisywane w dzienniku przynależności ze źródłem
`website_rule:<id reguły>`.

### Konektory {#connectors}

Konektor, który zapisuje przynależność produktów przez port przynależności do kanałów sprzedaży
platformy, **nie wymaga zmian**: w kanale z regułą jego zapisy są pomijane, pozostałe są wykonywane,
a wynik wymienia pominięte kanały. Wartości, które zapisuje przez port zakresów katalogu dla produktu
jeszcze niedopuszczonego, są zachowywane zamiast zgłaszania ich jako nieprawidłowe zakresy. Konektor,
który chce uniknąć zapisów sprzecznych z regułą, może pobrać `productRuleGovernancePort` (zadeklarowany
jako zależność opcjonalna): `governedChannels()` wymienia kanały z regułą i ich reguły, a
`meetsRule(salesChannelId, productIds)` mówi, czy produkty spełniają regułę kanału. Mechanizm platformy,
na którym to działa, opisuje strona *Strażnicy przynależności do kanałów sprzedaży* w sekcji
Architektura tej witryny.

## Kiedy zmiana zaczyna działać {#timing}

| Zmiana | Odczyty produktów w panelu | Przynależność do kanału z regułą |
| --- | --- | --- |
| Kategoria, warunek, przypisanie roli, rola użytkownika | następne żądanie | bez wpływu |
| Wskazany cennik zaczyna lub przestaje obowiązywać (daty, usunięcie, odłączenie, odbiorcy, wersja robocza) | następne żądanie | w ciągu 5 minut |
| Wskazanie zmienione na inny cennik lub kanał | waluta **nic** nie wnosi do żadnej kategorii, dopóki jej ceny katalogowe nie zostaną przeliczone, w ciągu 150 s: ograniczeni użytkownicy przez chwilę widzą mniej produktów, nigdy więcej | reguła zachowuje poprzednie obliczenie do końca przeliczania, potem dostosowuje się w ciągu 5 minut; żaden produkt nie znika i nie wraca z powodu przeliczania |
| Wiersz ceny produktu lub wariantu w cenniku bazowym lub wskazanym | w ciągu 60 s (zwykle w ciągu 5 s) | w ciągu 5 minut |
| Wiersz ogólnokatalogowy we wskazanym cenniku (wszystkie produkty, kategoria, atrybut) albo przynależność do kategorii lub wartość atrybutu, po której taki wiersz wybiera | w ciągu 150 s | w ciągu 5 minut |
| Wartość atrybutu używanego przez regułę albo sama reguła | bez wpływu | w ciągu 5 minut, łącznie z indeksem wyszukiwania witryny |
| Każda z powyższych zmian — dla sprawdzenia wierszy zamówień i ofert oraz oznaczenia „brak ustalonej ceny” | jak dla odczytów produktów w panelu: sprawdzenie i oznaczenie czytają te same ceny katalogowe, od następnego zamówienia lub zapytania ofertowego | bez wpływu |

Przez maksymalnie 60 s po zmianie ceny (150 s po zmianie ogólnokatalogowej) lista produktów
i wyszukiwanie w panelu mogą więc nadal pokazywać produkt, który stracił kwalifikującą cenę, albo
jeszcze nie pokazywać takiego, który ją zyskał. Podczas przeliczania cen katalogowych ekran
konfiguracji mówi „Aktualizacja cen katalogowych — przez kilka minut wyniki mogą być niepełne”.

Sprawdzenie wierszy zamówień i zapytań ofertowych odczytuje kategorię użytkownika poza blokadą
wiersza zapytania ofertowego: zmiana kategorii, przypisania lub ceny wykonana w tej samej chwili co
edycja oferty może zadziałać dopiero od następnej edycji. Ten wyścig trwający ułamek sekundy jest
akceptowany.

W sklepie produkt dołączający do kanału z regułą lub go opuszczający jest widoczny od następnego
żądania na listach produktów i stronach kategorii odczytywanych z bazy danych oraz na stronie
produktu: każda taka zmiana
przynależności usuwa z pamięci podręcznej sklepu zapisane odpowiedzi list i wyszukiwania. W kanale
bez reguły listy i wyszukiwanie zachowują zwykłe okno pamięci podręcznej sklepu, do 60 s.

Indeks wyszukiwania sklepu nadąża przez kolejkę modułu `search`, zapisywaną przez proces roboczy
wyszukiwania po zapisaniu przynależności (zob. stronę modułu `search`, *Aktualizacje indeksu
przechodzą przez kolejkę*):

| Odczyt w sklepie po zmianie reguły w kanale z regułą | Kiedy nadąża |
| --- | --- |
| Strona produktu, adres URL, listy i strony kategorii odczytywane z bazy danych (każda lista bez frazy wyszukiwania, chyba że `CATALOG_SEARCH_BACKEND=meilisearch`) | od następnego żądania po zapisaniu przynależności |
| Wyszukiwanie, podpowiedzi i każda lista, na którą odpowiada indeks wyszukiwania — produkt, który **opuścił** kanał | nigdy nie jest pokazywany po zapisaniu zmiany przynależności; tylko liczniki filtrów i szacowana liczba wyników mogą go jeszcze uwzględniać, dopóki indeks nie nadrobi |
| Wyszukiwanie, podpowiedzi i każda lista, na którą odpowiada indeks wyszukiwania — produkt, który **dołączył** do kanału | gdy indeks wyszukiwania nadrobi: kilka sekund dla jednego produktu; przy dużej zmianie reguły w ciągu tych samych 5 minut co przynależność (zapisane odpowiedzi wyszukiwania są wtedy usuwane ponownie) |

Zmiana reguły jest zastosowana, gdy przynależność do kanału została zapisana; wyszukiwanie i
podpowiedzi odzwierciedlają ją w ciągu tych samych 5 minut, liczonych od zmiany. Wymaga to
działającego procesu roboczego wyszukiwania; bez niego wyszukiwanie przestaje nadążać za katalogiem.

## Co widzi ograniczony administrator {#admin-surfaces}

Każda powierzchnia panelu, która zwraca dane produktów, i co robi dla ograniczonego administratora.
Administratorzy bez ograniczeń, a gdy moduł jest wyłączony — wszyscy, widzą dokładnie to, co
wcześniej. Produkt ukryty przed użytkownikiem odpowiada **dokładnie tak jak produkt, który nie
istnieje** — ten sam status, ten sam kod błędu — nigdy jako „zabronione”, i nic nie jest zapisywane.

| Powierzchnia | Traktowanie | Powód |
| --- | --- | --- |
| Lista produktów `GET /api/v1/admin/catalog/products`: strona, `total`, liczniki statusów | **Zawężana** w zapytaniu, które stronicuje; odpowiada polem `visibility` (pokazywanym jako baner) | lista jest tym, co ujawnia produkty |
| Zaznacz wszystko (`resolve-ids`), `batch-by-id`, warianty produktu | **Zawężane** | te same produkty inną drogą |
| Globalne wyszukiwanie w panelu | **Zawężane**; „więcej wyników” liczy tylko widoczne produkty | jak wyżej |
| Każda ścieżka adresowana identyfikatorem produktu — szczegóły, zasoby podrzędne, aktualizacja, archiwizacja, przywrócenie, duplikowanie, ukryty wariant widocznego produktu; także produkt usunięty miękko, który reguły ukrywają | **Nieistniejący** | ukryty musi wyglądać jak nieistniejący |
| Szczegóły i aktualizacja produktu w panelu z `?extensions=<moduł,…>` (`extensions` w odpowiedzi) | **Nieistniejący** dla ukrytego produktu: `404 PRODUCT_NOT_FOUND`, zanim parametr zostanie odczytany i zanim zadziała jakikolwiek loader — to samo `404` co dla nieistniejącego identyfikatora, niezależnie od listy. Niepoprawna lista (`400 VALIDATION_FAILED`) oraz, przy aktualizacji, klucz `extensions` w treści żądania, którego nie obsługuje żaden moduł (`422 COMMAND_EXTENSION_UNCLAIMED`), lub pole ceny (`400 PRICE_SET_IN_PRICE_BOOKS`) są odrzucane tylko dla produktu, który użytkownik widzi. Dla widocznego produktu wartości zwracają tylko loadery `adminReads` zarejestrowane na produkcie i tylko dla identyfikatora tego produktu | ukryty musi wyglądać jak nieistniejący; wartości modułu to dane produktu |
| Zapis widocznego produktu z wariantami, których użytkownik nie widzi | te warianty zostają bez zmian | użytkownik ich nie widział |
| Aktualizacja zbiorcza | ukryte identyfikatory traktowane jak nieistniejące; widoczność jest sprawdzana ponownie przy zapisie każdego produktu, wewnątrz jego transakcji, gdy zapis ją ma, więc produkt ukryty między sprawdzeniem a zapisem jest pomijany jak nieznaleziony i nic z niego nie jest zapisywane; dotyczy to także zadania w kolejce, dla zlecającego | jak wyżej |
| Operacje zbiorcze: lista, szczegóły, cofnięcie | tylko operacje, których wybór nie zawiera ukrytego produktu; cofnięcie innej odpowiada „nie znaleziono” | operacja wymienia swoje produkty |
| Powiązania, elementy grupowane, opcje zestawu widocznego produktu | ukryte cele **pominięte**; wskazanie takiego odpowiada „nie znaleziono” | jak wyżej |
| `productCount` zestawu atrybutów (lista i szczegóły); użycie atrybutu i podgląd zmiany zakresu | **Zawężane** liczniki | żadna odpowiedź nie liczy ukrytych produktów |
| Odmowa usunięcia atrybutu, opcji atrybutu i zestawu atrybutów w użyciu (`409 ATTRIBUTE_IN_USE`, `ATTRIBUTE_OPTION_IN_USE`, `ATTRIBUTE_SET_IN_USE`) | odrzucana, dopóki używa go **jakikolwiek** produkt, także ukryty; odmowa **nie podaje liczby produktów** ani w komunikacie, ani w szczegółach | usunięcie musi być odrzucone, dopóki używa go jakikolwiek produkt, a liczba obejmowałaby produkty ukryte |
| `usageCount` rodzajów załączników — `GET /api/v1/admin/catalog/attachment-types` i odpowiedź `PATCH …/:id` | **Zawężany**: liczy tylko załączniki widocznych produktów | żadna odpowiedź nie liczy ukrytych produktów |
| Odmowa usunięcia rodzaju załącznika w użyciu (`409 ATTACHMENT_TYPE_IN_USE`) | odrzucana, dopóki rodzaju używa **jakikolwiek** załącznik, także ukrytych produktów; **bez liczby** | jak przy usuwaniu atrybutów |
| Narzędzia asystenta modułu `catalog` i narzędzie „ustaw stan” magazynu | **Zawężane**: ukryty jest nieznaleziony i niezapisywany; zakres jest czytany ponownie przy potwierdzeniu akcji | jak lista |
| Siatka cennika `GET /api/v1/admin/price-books/:id/lines` | **Zawężana**, łącznie z `totalLines`; tylko wiersze kwalifikujących się wariantów | wymienia produkty |
| Eksport wierszy cennika `GET /api/v1/admin/price-books/:id/rows` | **Zawężany** | wymienia produkty |
| Zapis wierszy cennika `PUT /api/v1/admin/price-books/:id/rows` z `mode: "replace"` | wiersze ukrytych produktów są **zachowywane**; przebieg próbny ich nie ujawnia | zawężony eksport nie może usuwać tego, czego nie mógł pokazać |
| `rowCount`, `tierStarts` cennika (cennik i lista cenników), `lineCount` wpisu historii cen | **Przeliczane** na wierszach, które użytkownik może wylistować | żadna liczba nie może ujawnić ukrytych wierszy |
| Historia cen produktu `…/:id/price-history/products/:productId` | ukryty produkt odpowiada jak produkt bez historii | odczyt z kwotami |
| Wiersze zmiany cen `…/:id/price-history/:changeId/lines` | wiersze ukrytych produktów **pominięte** | wymienia produkty |
| Zapisy wierszy cennika po identyfikatorze (scalenie, upsert, `delete`), duplikowanie cennika | **Akceptowane**; duplikat kopiuje każdy wiersz | praca na cenach po identyfikatorze produktu nie podlega ograniczeniu |
| Odczyty cenników po identyfikatorze produktu: `GET /api/v1/admin/price-books?productId=`, `…/:id/product-lines`, `…/base-prices?productId=` | **Akceptowane** | nie wymieniają niczego, czego wywołujący nie podał |
| Edycja SEO po identyfikatorze produktu | **Akceptowana** | jak wyżej |
| Listy magazynowe: `GET /api/v1/admin/inventory`, `/levels`, `/low-stock`, `/legacy`, `/availability-notifications`; sumy magazynów `GET /api/v1/admin/warehouses` i `/:id` | **Zawężane**, łącznie z licznikami i stronicowaniem | wymieniają produkty po identyfikatorze, SKU i nazwie |
| Progi magazynowe produktów `GET /api/v1/admin/inventory/thresholds` i odpowiedź `PATCH` | **Zawężane** `perProduct`; progi globalne i kategorii bez zmian | wymieniają produkty po identyfikatorze |
| Zapisy magazynowe po identyfikatorze produktu (`PUT /levels`, progi, import magazynu) | **Akceptowane** | stan magazynu to nie cena ani asortyment |
| Eksport i import CSV produktów oraz stanów magazynowych (`/api/v1/admin/export/products.csv`, `/import/products`, `/export/stock.csv`, `/import/stock`) | **Odrzucane** `403` (także dla roli bez kategorii) | plik obejmuje cały katalog; nie da się odpowiedzieć per produkt |
| Dziennik zdarzeń, powiadomienia administracyjne | **Akceptowane**; przegląd ostrzega o ograniczonych rolach z `audit_log:read` | to narzędzie dochodzeniowe |
| Podgląd scalenia organizacji `POST /api/v1/admin/organizations/:id/merge-preview` (`organizations:merge`): ile list odbiorców produktów wskazuje scalaną organizację | **Zawężany**: liczy tylko produkty, które użytkownik widzi, a uczestnik `catalog` ma `narrowed: true`; jego odmowy, konflikty i ostrzeżenia bez zmian | żadna odpowiedź nie liczy ukrytych produktów |
| Wpis dziennika rozpoczęcia scalenia, jego sumy modułów (`participantCounts`) | **Zawężane**: liczby pokazane użytkownikowi; `participantCountsNarrowed` wymienia moduły, których liczby zawężono, i nie występuje, gdy żadnego nie zawężono | pochodzą z podglądu samego użytkownika w chwili rozpoczęcia scalenia |
| Kroki zapisu scalenia, `movedCount` kroku modułu `catalog` (`GET /api/v1/admin/organization-merges/:mergeId`, lista scaleń oraz odpowiedzi rozpoczęcia, wznowienia i anulowania) | **Zawężane (nazwane, nie policzone)**: krok jest wymieniony ze stanem i `narrowed: true`, bez `movedCount`; zapisany rekord zachowuje pełną liczbę | krok przenosi także ukryte produkty, więc jego liczba by je obejmowała |
| Scalenie organizacji: lista odbiorców ukrytego produktu (`allowed_organization_ids`, globalna i w kanałach) przepisana ze scalanej organizacji na pozostającą | **Akceptowane** | systemowy skutek scalenia, nie odczyt produktu |
| Nowy wiersz zamówienia lub oferty: tworzenie zamówienia w panelu i jego podgląd, ponowienie zamówienia i klonowanie do zapytania ofertowego przez operatora, tworzenie zapytania ofertowego przez operatora oraz nowy wiersz lub zmieniony wariant przy zmianie oferty | **Odrzucany** kodem `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` ze wskazaniem wierszy; nic nie jest zapisywane (zob. [Wiersze zamówień i ofert](#line-checks)) | użytkownik dodałby produkt, którego nie widzi |
| Wiersz, który już jest w ofercie | **Akceptowany**: zostaje, jego ilość i cenę można zmienić, można go usunąć | użytkownik już ma ten wiersz |
| Szybkie zamówienie w imieniu klienta, jego import `POST /api/v1/admin/quick-order/import` | **Zawężany**: SKU, którego produktu lub wariantu użytkownik nie widzi — własny SKU albo SKU wariantu — dostaje odpowiedź jak nieznany SKU (`product_not_found`, liczony jak nieznany); kolumny atrybutów wskazujące ukryty wariant dostają odpowiedź jak kombinacja, której nie ma żaden wariant (`variant_not_resolved`) | zwraca identyfikatory produktów i wariantów dla wklejonych SKU |
| Szybkie zamówienie w imieniu klienta, jego budowanie `POST /api/v1/admin/quick-order/build`, do koszyka klienta lub nowego zapytania ofertowego | **Odrzucane** według wierszy kodem `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` ze wskazaniem wierszy; wiersz wskazujący brakujący produkt jest odrzucany tak samo; nic nie jest zapisywane (zob. [Wiersze zamówień i ofert](#line-checks)) | użytkownik dodałby do koszyka lub oferty produkt, którego nie widzi |
| Wewnętrzny port składania zamówienia `orderCommandPort.place` | **Oceniany według tego, kto działa**: klient działa jako kupujący; administrator podszywający się pod klienta działa jako ten klient; klucz API, proces w tle lub system działa w zakresie systemowym; administrator bez podszywania się dostaje **odmowę** `403 FORBIDDEN`, także przy wyłączonym tym module | port składa zamówienie z wierszy, które koszyk już zawiera, i żadnego nie sprawdza; administrator zamawia za klienta przez `POST /api/v1/admin/orders`, które sprawdza każdy wiersz |
| Wewnętrzny port zapisu koszyka `cartWritePort` | **Bramką jest wywołujący**: moduł, który zapisuje wiersze w imieniu administratora bez podszywania się, najpierw sprawdza je przez `adminProductVisibilityPort.assertLinesInCategory` | port nie odróżnia wywołania sprawdzonego od niesprawdzonego. Każde dostarczone z platformą wejście administratora, które wybiera wiersze koszyka, jest sprawdzane; wiersze zaakceptowanej oferty sprawdzono przy dodawaniu do niej |
| Produkt, który tylko reguła witryny trzyma poza kanałem zamówienia: tworzenie zamówienia w panelu i jego podgląd, ponowienie zamówienia i klonowanie do zapytania ofertowego przez operatora | **Akceptowany** dla administratora, który może widzieć produkt (zob. [Ścieżki zakupu zespołu sprzedaży](#sales-team-paths)) | zespół sprzedaży sprzedaje to, czego sklep nie pokazuje |
| Wiersze listy produktów, szczegóły produktu i wiersze oferty w panelu | zawierają `noFixedPrice: true` dla produktu, który użytkownik widzi tylko przy cenie 0 (zob. [Oznaczenie „brak ustalonej ceny”](#no-fixed-price)) | mówi użytkownikowi, że produkt nie ma dla niego ustalonej ceny |
| Feedy produktowe: tworzenie, duplikowanie, wymiana tokena, pobranie pliku (opublikowanego pliku i pliku z generowania), zmiana celu dostarczania | **Odrzucane** kodem `403` (zob. [Odmowy dla ograniczonego administratora](#restricted-refusals)) | plik feedu zawiera każdy produkt jego wyboru, razem z cenami, niezależnie od kategorii użytkownika |
| Feedy produktowe: generowanie oraz edycja zmieniająca pole wyboru (`selectionRule`, `salesChannelId`, `priceListId`, `currencyCode`, `pricePresentation`, `taxCountry`, `languageCode`, `feedTemplateId`) | **Odrzucane** kodem `403` (zob. [Odmowy dla ograniczonego administratora](#restricted-refusals)); pole wyboru wysłane ponownie z zapisaną wartością nie jest zmianą | użytkownik, który pisze wybór i go uruchamia, z każdego wyniku generowania — liczników, statusu, publikacji, dostarczenia — dowiaduje się, czy pasuje do niego produkt, którego nie widzi |
| Feedy produktowe: link (`token.url`) w odpowiedziach listy, szczegółów, edycji i unieważnienia tokena | **Maskowany**: początek tokena, a po nim `…`, `urlIsLive: false`; link nadal obsługuje swoich dostawców. Ekran feedu pokazuje wtedy tekst napisany dla wcześnie wydanych linków, który odsyła do *Zastąp link*, akcji odrzucanej: na razie akceptowane | działający link pobrałby cały plik |
| Feedy produktowe: podgląd szablonu `POST /api/v1/admin/feed-previews/template` i podgląd wyboru `POST /api/v1/admin/feed-previews/selection` | **Zawężane**: ukryty produkt lub wariant ma podgląd jak taki, który nie istnieje; `matchedCount` i próbka zawierają tylko widoczne produkty | renderują lub wymieniają produkty |
| Feedy produktowe: lista problemów generowania `GET /api/v1/admin/product-feeds/:id/runs/:runId/issues` i jej eksport CSV `…/issues/export` | **Zawężane**: tylko wiersze widocznych produktów i wariantów oraz wiersze, które nie wskazują produktu; filtry i limit dotyczą tego, co zostaje | wymieniają produkty z identyfikatorem, SKU i nazwą |
| Feedy produktowe: liczniki zapisane przez generowanie (rozważone, wysłane, pominięte, ostrzeżenia, przepełnienie listy problemów), liczba pozycji i rozmiar pliku generowania, opis niepowodzenia z powodu progu pominięć oraz liczba opublikowanych pozycji feedu — w liście, szczegółach, edycji i unieważnieniu tokena feedu oraz w liście i szczegółach generowań | **Ukrywane**: `null`, z `countsWithheld: true`; ekrany pokazują „—” | liczniki są liczone na całym wyborze, który mógł napisać ktoś, kto mógł go uruchomić |
| Feedy produktowe: edycja nazwy, sluga, harmonogramu lub flagi włączenia, usunięcie, unieważnienie tokena, generowania (ich status i to, czy opublikowały plik), zaplanowane generowania (zakres systemowy), szablony, mapowania kategorii; z dostarczania odczyt, lista prób i usunięcie celu | **Akceptowane** (edycja i unieważnienie tokena z maskowanym linkiem i ukrytymi licznikami) | żadna z tych akcji nie przekazuje pliku użytkownikowi i żadna nie pozwala mu wybrać, co wybiera generowanie. Edycja szablonu zmienia, jakie produkty pomija każdy feed, który go używa, a zmiana harmonogramu uruchamia generowania wyboru napisanego przez kogoś innego: obie to otwarte kwestie dla właściciela |
| Feedy produktowe: test połączenia dostarczania `POST /api/v1/admin/product-feeds/:id/delivery/test` | **Akceptowany** | sprawdza połączenie i nie dostarcza żadnych danych produktów |
| Webhooki | **Akceptowane**, bez zmian | przenoszą tylko identyfikatory i SKU, a obejmuje je ostrzeżenie przeglądu o ograniczonych rolach z uprawnieniem `integrations:manage` |
| Produkty wskazywane i wzmiankowane w CMS, blogu, CRM, projektach, zadaniach | **Akceptowane** | to nie są odczyty produktów w panelu |

Odpowiedzi panelu z listą produktów i ze szczegółami produktu są wysyłane z
`Cache-Control: private, no-store` niezależnie od stanu modułu, więc żadna pamięć podręczna
przeglądarki ani pośrednika nie poda odpowiedzi jednego użytkownika innemu.

### Akceptowane wycieki informacji {#accepted-oracles}

Kilka odpowiedzi mówi ograniczonemu użytkownikowi, że *coś* istnieje, choć tego nie widzi. Są
akceptowane:

- **SKU lub klucz URL „już zajęty”.** Odmowa podaje klucz (i kanał), nigdy identyfikatora ani nazwy
  posiadacza. Klucz URL zajęty przez przekierowanie ukrytego produktu jest po prostu zajęty: przejęcie
  nie jest proponowane.
- **Zapisy wierszy cennika**: `PRICE_BOOK_ROW_LIMIT` liczy każdy wiersz cennika, także ukryte, a
  `PRICE_BOOK_ROW_OVERLAP` odrzuca wiersz nakładający się na wiersz ukrytego produktu, bez wskazania go.
- **Nazwa własnej kategorii użytkownika** w polu `visibility` listy produktów.
- **Atrybut, opcja, zestaw atrybutów lub rodzaj załącznika nadal w użyciu.** Ich usunięcie jest
  odrzucane, dopóki używa ich jakikolwiek produkt, więc odmowa mówi użytkownikowi, że co najmniej
  jeden produkt — być może ukryty — nadal ich używa, bez podania liczby.
- **Reguła stojąca za odmową zbiorczą.** Edycja zbiorcza odrzucona w kanale z regułą podaje nazwę
  reguły i kanał: to konfiguracja, nie dane produktu.
- **Kto czym się zajmuje.** Przegląd mówi każdemu z uprawnieniem `product_visibility:read`, które
  role obsługują zapytania ofertowe lub czytają dziennik zdarzeń: to konfiguracja.
- **Ukryty i zarchiwizowany wiersz, który już jest w ofercie.** Przy zmianie oferty wiersz
  sparowany z zapisanym wierszem, którego produkt jest ukryty **i** zarchiwizowany, dostaje
  odpowiedź `409 PRODUCT_ARCHIVED`. Użytkownik ma już ten wiersz, więc odpowiedź mówi mu tylko, że
  jego produkt jest zarchiwizowany.
- **Wynik generowania feedu produktowego.** Odczyty generowań ograniczonego użytkownika ukrywają
  liczniki (zobacz tabelę powierzchni), ale status generowania (`empty`, gdy nic nie wysłano,
  `completed_with_warnings`, `failed` z powodu zbyt wielu pominiętych pozycji) i to, czy opublikowało
  plik, są pokazywane, więc nadal mówią, czy wybór dał jakąkolwiek pozycję. Na razie akceptowane;
  to, czy ukryć także je, jest zapisane do decyzji właściciela.
- **Produkt usunięty miękko, który reguły użytkownika przepuszczają.** Każda ścieżka oznaczona przez
  katalog jako `ANY` w `BY_ID_ROUTES` (`hidden-product-guard.ts`) nadal działa na usuniętym
  produkcie — duplikowanie, podgląd zmiany zestawu atrybutów, galeria, załączniki, jednostki
  opakowań, aktualizacja i usunięcie wariantu oraz usunięcie powiązania i przekierowania, które w
  ogóle nie sprawdzają produktu — i odpowiada na niego, podczas gdy szczegóły odpowiadają `404`.
  Użytkownik dowiaduje się, że usunięty produkt o tym identyfikatorze istnieje, tak jak
  administrator bez ograniczeń; nigdy o produkcie, który reguły ukrywają. Usunięty produkt zachowuje
  swoje fakty o cenach katalogowych (budowa flag czyta każdy wiersz produktu, usunięty czy nie), więc
  produkt, który był widoczny, pozostaje widoczny.

Odmowy konektora i importu CSV nadal wymieniają produkt, który ma dany klucz: działają bez zakresu
administratora, a import CSV jest dla ograniczonych użytkowników odrzucany.

## Wiersze zamówień i ofert {#line-checks}

Ograniczony administrator nie może dodać do zamówienia ani oferty produktu, którego nie widzi.
Tworzenie zamówienia w panelu, jego podgląd, ponowienie zamówienia i klonowanie do zapytania
ofertowego przez operatora oraz tworzenie zapytania ofertowego przez operatora odrzucają taki
wiersz kodem `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`; tak samo zmiana oferty dla nowego wiersza
lub wiersza, którego wariant się zmienia. Tak samo szybkie zamówienie w imieniu klienta, dla obu
swoich celów: jeden odrzucony wiersz odrzuca całe budowanie, nic nie trafia do koszyka klienta i nie
powstaje żadne zapytanie ofertowe, a wiersz wskazujący produkt, który nie istnieje, jest odrzucany
tak samo. Jego import odpowiada na SKU ukrytego produktu lub wariantu jak na nieznany SKU (strona
modułu Szybkie zamówienia, `quick_order`). Odmowa pada przed `404 PRODUCT_NOT_FOUND` i
`409 PRODUCT_ARCHIVED`, więc produkt nieistniejący, ukryty oraz ukryty i zarchiwizowany dostają tę
samą odpowiedź. Wiersz, który już jest w ofercie, można zachować, zmienić jego ilość lub usunąć,
niezależnie od produktu.

### Odrzucony wiersz na ekranach {#line-refusal-on-screens}

Ekrany **Utwórz zamówienie**, **Utwórz zapytanie ofertowe** i zakładka **Modyfikacja** oferty
pokazują odmowę przy wierszach, które wskazuje. Każdy taki wiersz jest oznaczony „Poza Twoją
kategorią widoczności. Usuń pozycję, aby kontynuować.”, z ikoną, a oznaczenie jest powiązane z polem
wiersza na potrzeby czytników ekranu. Komunikat serwera jest pokazywany raz: „Niektóre pozycje
wskazują produkt spoza Twojej kategorii widoczności. Usuń zaznaczone pozycje i spróbuj ponownie.”
Nie wymienia żadnej kategorii, warunku ani produktu i znika, gdy tylko żaden oznaczony wiersz nie
byłby już wysłany.

Dopóki oznaczony wiersz blokuje przycisk, pod nim widnieje krótki powód — „Usuń oznaczone pozycje,
aby kontynuować.” — powiązany z przyciskiem na potrzeby czytników ekranu, więc nieaktywny przycisk
zawsze mówi, dlaczego.

- Na ekranie **Utwórz zamówienie** odmowę zwraca już podgląd cen: wiersze są oznaczane, gdy tylko
  podgląd odpowie, a formularz pozostaje edytowalny. Przycisk **Utwórz zamówienie** pozostaje
  nieaktywny, dopóki na formularzu jest oznaczony wiersz; usunięcie go zdejmuje oznaczenie, a
  następny podgląd rozstrzyga ponownie.
- Na ekranie **Utwórz zapytanie ofertowe** oba przyciski tworzenia pozostają nieaktywne, dopóki na
  formularzu jest oznaczony wiersz. Usunięcie wiersza zdejmuje oznaczenie.
- Na zakładce **Modyfikacja** przycisk **Zapisz rewizję** pozostaje nieaktywny, dopóki oznaczony
  wiersz byłby nadal wysłany. Usunięcie wiersza, wybór innego produktu albo ustawienie ilości 0
  (co pomija wiersz w rewizji) zdejmuje oznaczenie.

Na ekranie **Szybkie zamówienie w imieniu klienta** oznaczane są zamiast tego wiersze podglądu:
„Poza Twoją kategorią widoczności. Usuń ten wiersz z pliku lub wklejonego CSV i ponów podgląd.”
Wiersze można zmienić tylko w pliku lub wklejonym CSV, więc przyciski **Zbuduj koszyk** i **Zbuduj
zapytanie ofertowe** pozostają nieaktywne, z tekstem „Popraw oznaczone wiersze i ponów podgląd, aby
zbudować.” obok nich, dopóki nowy podgląd nie zastąpi wierszy. Po odrzuconym budowaniu fokus
przechodzi do pierwszego oznaczonego wiersza, a czytnik ekranu odczytuje z oznaczeniem jego numer
wiersza i SKU.

Po odrzuconym utworzeniu lub zapisie fokus przechodzi do pierwszego oznaczonego wiersza, przewiniętego
tak, by nie zasłaniał go pasek akcji u dołu ekranu.
Administratorzy bez ograniczeń, a gdy moduł jest wyłączony — wszyscy, nigdy nie widzą oznaczenia.

### Wywołujący działający z zakresem systemowym {#system-scope-callers}

Sprawdzenie wierszy dotyczy administratorów. Każdy inny wywołujący ścieżki zamówień i ofert działa
z **zakresem systemowym**: żadna kategoria nie jest sprawdzana i ten moduł niczego nie odrzuca.

- **Klucz API**, w tym zewnętrzne przyjmowanie zamówień `POST /api/v1/external/orders` (powiązany
  klucz z `orders:write`). Pozostaje niesprawdzane.
- **Worker** lub inny proces **systemowy**, na przykład wywołujący port poleceń zapytań ofertowych
  (`quoteRequestCommandPort`).

Ograniczony administrator nie dotrze do tych ścieżek, tworząc klucz API: utworzenie jest odrzucane
(zob. [Odmowy dla ograniczonego administratora](#restricted-refusals)).

### Administrator zalogowany jako klient {#impersonating-administrator}

Administrator zalogowany jako klient **działa jako ten klient** na ścieżkach kupującego: ponowienie
zamówienia i klonowanie przez kupującego nie sprawdzają kategorii, a ich wiersze pochodzą wyłącznie
z zapisanego zamówienia tego klienta. W porcie poleceń zapytań ofertowych ta sama sesja jest oceniana
jako prawdziwy administrator, nigdy jako klient. Ograniczony administrator nie może rozpocząć
logowania jako klient (zob. [Odmowy dla ograniczonego administratora](#restricted-refusals)).

### Kontekst klienta w porcie zapytań ofertowych {#quote-port-customer-context}

Kontekst klienta, który nie jest administratorem zalogowanym jako klient, dostaje
`403 FORBIDDEN`, bez `details`, od każdej metody `quoteRequestCommandPort`: tworzenia w imieniu
klienta, zmiany wierszy, akceptacji, anulowania, przypisania, wysłania dokumentu i zapisu pól
dodatkowych. Nic nie jest dla niego odczytywane ani zapisywane. To własna autoryzacja modułu
`quote_requests`, nie reguła widoczności, więc działa **także wtedy, gdy ten moduł jest wyłączony
lub nieobecny**.

### Odmowy dla ograniczonego administratora {#restricted-refusals}

Ograniczonemu administratorowi odmawia się dziewięciu akcji. Dwie pozwoliłyby mu dodać produkt do
zamówienia lub oferty ścieżką, która nie sprawdza żadnego administratora: utworzenie klucza API i
rozpoczęcie logowania jako klient. Pięć pozwoliłoby wyprowadzić dane produktów przez plik feedu
produktowego, który zawiera każdy produkt wyboru feedu, razem z cenami, niezależnie od kategorii
administratora: utworzenie lub zduplikowanie feedu, wymiana jego linku, pobranie jego pliku i
ustawienie, dokąd jego plik jest dostarczany. Dwie pozwoliłyby mu dowiedzieć się z wyniku
generowania, czy produkt, którego nie widzi, pasuje do napisanego przez niego wyboru: wygenerowanie
feedu i zmiana tego, co feed wybiera lub jakie ma ceny.

| Akcja | Ścieżka | `details.code` | Komunikat |
| --- | --- | --- | --- |
| Utworzenie klucza API | `POST /api/v1/admin/api-keys` | `product_visibility_restricted_api_key_create` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może tworzyć kluczy API. Poproś administratora z pełną widocznością produktów.” |
| Rozpoczęcie logowania jako klient | `POST /api/v1/admin/customers/:id/impersonate`, `POST /api/v1/admin/organizations/:id/impersonate` | `product_visibility_restricted_impersonation_start` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może logować się jako klient. Poproś administratora z pełną widocznością produktów.” |
| Utworzenie feedu produktowego | `POST /api/v1/admin/product-feeds` | `product_visibility_restricted_product_feed_create` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może tworzyć feedów produktowych. Poproś administratora z pełną widocznością produktów.” |
| Zduplikowanie feedu produktowego | `POST /api/v1/admin/product-feeds/:id/duplicate` | `product_visibility_restricted_product_feed_duplicate` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może duplikować feedów produktowych. Poproś administratora z pełną widocznością produktów.” |
| Wymiana linku feedu produktowego | `POST /api/v1/admin/product-feeds/:id/token/rotate` | `product_visibility_restricted_product_feed_token_rotate` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może zastąpić linku feedu produktowego. Poproś administratora z pełną widocznością produktów.” |
| Pobranie pliku feedu produktowego | `GET /api/v1/admin/product-feeds/:id/artefact`, `GET /api/v1/admin/product-feeds/:id/runs/:runId/artefact` | `product_visibility_restricted_product_feed_download` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może pobierać plików feedów produktowych. Poproś administratora z pełną widocznością produktów.” |
| Zapisanie ustawień dostarczania feedu produktowego | `PUT /api/v1/admin/product-feeds/:id/delivery` | `product_visibility_restricted_product_feed_delivery_update` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może zapisywać ustawień dostarczania feedu produktowego. Poproś administratora z pełną widocznością produktów.” |
| Wygenerowanie feedu produktowego | `POST /api/v1/admin/product-feeds/:id/generate` | `product_visibility_restricted_product_feed_generate` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może generować feedów produktowych. Poproś administratora z pełną widocznością produktów.” |
| Zmiana tego, co feed produktowy wybiera lub jakie ma ceny | `PATCH /api/v1/admin/product-feeds/:id` ze zmienionym polem wyboru | `product_visibility_restricted_product_feed_selection_update` | „Twoja rola ma ograniczoną widoczność produktów, więc nie może zmieniać produktów ani cen, które zawiera feed produktowy. Poproś administratora z pełną widocznością produktów.” |

Każda odpowiada `403 FORBIDDEN` z `details` równym dokładnie
`{ "reason": "product_visibility_restricted", "code": <kod powyżej> }`, więc klient API odróżni ją
od braku uprawnienia. Komunikat jest tłumaczony (angielski i polski) i nie wymienia żadnej
kategorii, warunku ani produktu.

- Odmowa pada po sprawdzeniu uprawnienia ścieżki i **przed wyszukaniem celu**, więc odpowiedź jest
  taka sama niezależnie od tego, czy klient, organizacja, powiązanie, feed lub generowanie istnieją.
  Na ścieżkach feedów produktowych pada też przed walidacją treści żądania, więc treść, która nie
  przechodzi walidacji, dostaje odmowę, a nie `400 VALIDATION_FAILED`. Wyjątkiem jest edycja feedu:
  porównuje pola wyboru z treści żądania z zapisanym feedem, więc odczytuje feed — tylko dla
  ograniczonego administratora, którego treść żądania zawiera pole wyboru — a edycja feedu, który
  nie istnieje, odpowiada `404` jak dotąd. Pola wyboru i powód, dla którego każde się liczy, opisuje
  strona modułu Feedy produktowe.
- Jest oceniana według roli administratora w chwili żądania: zmiana przypisania działa od
  następnego żądania.
- Administratorzy bez ograniczeń nie dostają odmowy, a nikt jej nie dostaje, gdy ten moduł jest
  nieobecny, wyłączony lub przełączony na wyłączony.
- Wyświetlanie i unieważnianie kluczy API działa bez zmian. Klucze utworzone wcześniej przez
  administratora, który jest teraz ograniczony, nadal działają; nie są unieważniane ani oznaczane.
- Pozostałym akcjom feedów produktowych się nie odmawia (zob. tabelę powierzchni). Istniejące feedy,
  tokeny, publiczne adresy URL, zaplanowane generowania i cele dostarczania nadal działają,
  niezależnie od tego, kto je utworzył: nic nie jest unieważniane ani oznaczane, a cel dostarczania
  ustawiony wcześniej nadal dostaje plik z każdego generowania. Publiczny adres URL, który
  ograniczony administrator uzyskał, zanim jego rola została ograniczona, nadal daje się odczytać
  przez publiczną ścieżkę, która nie sprawdza żadnego administratora. Ta pozostałość jest
  akceptowana, tak jak dla kluczy API utworzonych wcześniej.

### Trwające logowania jako klient {#running-impersonations}

Odmowa dotyczy **rozpoczęcia** logowania jako klient. Sesja, która trwa w chwili, gdy rola
administratora staje się ograniczona, działa dalej, dopóki nie zostanie zakończona lub nie wygaśnie
— **najwyżej 30 dni** od rozpoczęcia. Zmiana roli jej nie kończy, podobnie jak wylogowanie się
administratora z panelu administracyjnego. Dopóki trwa, administrator może działać jako ten klient na
ścieżkach kupującego.

Aby zakończyć ją wcześniej, administrator kończy ją sam albo operator **dezaktywuje tego
administratora lub resetuje jego hasło**, co unieważnia rozpoczęte przez niego sesje logowania jako
klient.

### Co pokazuje panel administracyjny {#disabled-actions}

Ograniczony administrator widzi odrzucane akcje jako nieaktywne, każdą z krótkim powodem, który jest
zawsze widoczny obok kontrolki i powiązany z nią jako jej opis, więc dociera do niego użytkownik
klawiatury, ekranu dotykowego i czytnika ekranu. Nigdy nie jest to tekst widoczny tylko po
najechaniu kursorem.

- **Klucze API**: *Nowy klucz API* jest nieaktywny, a pod nim widnieje „Ograniczona widoczność
  produktów: ta rola nie może tworzyć kluczy API.” Formularz tworzenia, otwarty bezpośrednio,
  pokazuje ten sam powód, nieaktywne pola i niedostępny przycisk zapisu. Pusta lista nie oferuje
  tworzenia. Wyświetlanie i unieważnianie działają bez zmian.
- **Szczegóły klienta**: *Zaloguj jako klient* w menu *Więcej* jest nieaktywne, a jego drugi wiersz
  to „Ograniczona widoczność produktów: ta rola nie może logować się jako klient.”

Ekran otwarty, zanim rola została przypisana, może nadal oferować akcję; serwer ją wtedy odrzuca, a
ekran pokazuje komunikat odmowy. Administratorzy bez ograniczeń, a gdy moduł jest wyłączony —
wszyscy, widzą obie akcje jak dotąd. Ostrzeżenia przeglądu o rolach z tymi uprawnieniami opisuje
[Przypisania ról](#role-mappings).

Odmowy feedów produktowych niczego nie wyłączają na ekranach: ekrany feedów nadal oferują
utworzenie feedu, *Duplikuj*, *Zastąp link*, *Pobierz plik*, *Zapisz ustawienia dostarczania*,
*Generuj teraz* oraz edytory wyboru i cennika, a serwer ich odmawia; ekran pokazuje komunikat
odmowy. *Pobierz plik* to zwykły link, więc otwiera odmowę jako stronę JSON. Przegląd
nie dodaje ostrzeżenia o rolach z uprawnieniem `product_feeds:write`.

## Oznaczenie „brak ustalonej ceny” {#no-fixed-price}

Ograniczony administrator może widzieć produkt tylko dlatego, że warunek „ma cenę katalogową, także
zerową” jest spełniony przy cenie 0: żaden warunek jego kategorii nie jest spełniony przy cenie
powyżej 0. Taki produkt jest oznaczony **„brak ustalonej ceny”** (po angielsku: „no fixed price”).
Tekst jest stały i nie można go edytować.

Gdzie jest pokazywane:

- w polu wyboru produktu i w przeglądarce produktów na ekranie **Utwórz zapytanie ofertowe** oraz w
  polu wyboru produktu na zakładce **Modyfikacja** oferty, pod produktem;
- przy wierszu oferty — na ekranie **Utwórz zapytanie ofertowe**, na zakładce **Przegląd** oferty i
  na zakładce **Modyfikacja** — tylko dopóki wiersz **nie ma uzgodnionej ceny powyżej 0**. Wpisanie
  lub zapisanie ceny powyżej 0 je ukrywa. Na zakładce **Modyfikacja** pole uzgodnionej ceny otwiera
  się z ceną oczekiwaną przez klienta, gdy cena nie została jeszcze uzgodniona; to nie jest cena
  uzgodniona, więc taki wiersz zachowuje oznaczenie, tak jak na zakładce **Przegląd**, dopóki nie
  wpiszesz w pole ceny powyżej 0. Wiersz wydzielony z innego zachowuje oznaczenie w ten sam sposób.
  Nowy wiersz albo wiersz przełączony na inny produkt kieruje się ceną wpisaną w jego pole.

Oznaczenie **nigdy** nie jest pokazywane na ekranie **Utwórz zamówienie**, administratorowi bez
ograniczeń ani gdy moduł jest wyłączony. Wygląda jak mała metka ze słowami, więc nie myli się ze
statusem *Nieaktywny* obok produktu.

**W polu wyboru i w przeglądarce oznaczenie dotyczy produktu; przy zapisanym wierszu oferty —
wariantu.** Produkt, którego warianty mają różne ceny, może więc mieć oznaczenie w polu wyboru, a
jeden z jego zapisanych wierszy nie — albo odwrotnie. Obie odpowiedzi wynikają z tych samych cen
katalogowych i tej samej kategorii.

**Oznaczenie jest tylko informacją i samo niczego nie blokuje.** Oznaczony wiersz można zapisać,
udostępnić, zaakceptować i zamówić jak każdy inny; o kompletności oferty nadal decydują wyłącznie
brakujące uzgodnione ceny (`QUOTE_INCOMPLETE`). Wygląda inaczej niż uwaga przy wierszu bez ceny i
mówi co innego: dotyczy katalogu, nie tej oferty.

W API panelu oznaczenie to opcjonalne pole `noFixedPrice: true` w wierszach
`GET /api/v1/admin/catalog/products`, w `GET /api/v1/admin/catalog/products/:id` oraz w wierszach
każdej odpowiedzi panelu zwracającej całe zapytanie ofertowe (`data.items[].noFixedPrice`). Przy
wierszu oferty API zwraca je niezależnie od uzgodnionej ceny; tylko ekrany ukrywają je po wycenie
wiersza. Nie ma go dla administratorów bez ograniczeń, gdy moduł jest wyłączony, ani w żadnej
odpowiedzi dla klienta. Wiersze wariantów, `batch-by-id` i odpowiedzi zapisów katalogu go nie
zawierają. Gdy zapis oferty został wykonany, ale oznaczenia nie da się potem odczytać, odpowiedź
zapisu przychodzi bez niego zamiast jako błąd: zmiana jest zapisana, a następny odczyt oferty je
zawiera.

## Ścieżki zakupu zespołu sprzedaży {#sales-team-paths}

Produktu, który reguła witryny kanału pomija, nie ma w sklepie: nie pokazują go jego strona
produktu, listy, wyszukiwanie ani podpowiedzi wyszukiwania, a kupujący nie może dodać go do
koszyka. Zespół sprzedaży nadal może go sprzedać przez zaakceptowaną ofertę i przez ścieżki
zamówień w panelu, tak jakby produkt był w kanale.

**Zaakceptowane oferty.** Gdy zaakceptowana oferta trafia do koszyka kupującego — przez
**Zamów tę ofertę** kupującego (`POST /api/v1/quote-requests/:id/convert-to-order`) albo
**Przygotuj koszyk klienta** operatora (`POST /api/v1/admin/quote-requests/:id/prepare-customer-basket`)
— taki wiersz zostaje aż do złożenia zamówienia:

- W koszyku jest dostępny i oceniany według swoich minimów, ale nie prowadzi do strony produktu
  (`productSlug` ma wartość `null`), bo ta strona nadal odpowiada jak dla nieistniejącego produktu.
- Podgląd sumy zamówienia i złożenie zamówienia zachowują go tylko wtedy, gdy oferta koszyka za nim
  poręcza: oferta należy do organizacji klienta, można ją jeszcze zamówić i nie została zamówiona, a
  koszyk nadal zawiera wiersz w uzgodnionej cenie oferty. To samo dotyczy koszyka składanego przez
  `orderCommandPort.place`. Koszyk, za którym oferta nie poręcza, dostaje odpowiedź jak dotąd:
  `404 PRODUCT_NOT_FOUND` ze wskazaniem wiersza.
- `POST /api/v1/cart/from-quote-request/:id` kopiuje wiersze oferty do koszyka jak każde inne
  dodanie, więc nadal pomija taki wiersz jako `not_purchasable`.

**Ścieżki zamówień w panelu.** Tworzenie zamówienia w panelu, jego podgląd i klonowanie zamówienia
do zapytania ofertowego przez operatora akceptują taki produkt. Ponowienie zamówienia przez
operatora umieszcza go w koszyku klienta, jak każdy produkt; złożenie zamówienia z tego koszyka
przez samego klienta go odrzuca, jak każdy wiersz, za którym nie poręcza żadna oferta. Administrator
z ograniczeniem nadal najpierw przechodzi sprawdzenie kategorii widoczności (zob.
[Wiersze zamówień i ofert](#line-checks)). Tworzenie zapytania ofertowego przez operatora nadal
oznacza taki wiersz ostrzeżeniem doradczym i niczego nie odrzuca.

**Pomijana jest tylko reguła witryny.** Własny (globalny) status produktu musi być aktywny, a
produkt nie może być zarchiwizowany ani usunięty.
Jego status w tym kanale nie może być nieaktywny. Zapisana wartość liczy się niezależnie od tego,
kiedy ją zapisano, a status kanału pozostawiony do dziedziczenia liczy się jako własny status
produktu. Status ustawiony dla jednego z języków kanału się nie liczy. Okno publikacji i odbiorcy
produktu nadal obowiązują. Produkt spoza kanału z każdego innego powodu jest odrzucany jak dotąd.

Gdy moduł jest wyłączony albo reguła została odłączona, kanał nie podlega regule i każda ścieżka
traktuje taki produkt jak każdy inny produkt spoza kanału.

## Eksploatacja {#operations}

Przebiegi reguły witryny — praca, która dopasowuje przynależność kanału z regułą do jego reguły —
działają **pojedynczo** we wszystkich procesach w tle. Przebieg trzyma blokadę doradczą
(advisory lock) PostgreSQL w osobnej transakcji, która przez cały czas trwania przebiegu jest w
stanie *idle in transaction* i widnieje w `pg_stat_activity` z `application_name`
`product_visibility_rules:website-rule-pass`.

- Ta transakcja wyłącza `idle_in_transaction_session_timeout`, a w PostgreSQL 17 i nowszym także
  `transaction_timeout`, **tylko dla siebie**, więc żadne ustawienie serwera nie wymaga zmiany.
- Pooler lub proxy, który sam kończy bezczynne transakcje (na przykład `idle_transaction_timeout`
  w PgBouncer), oraz monitoring, który zabija długie sesje *idle in transaction*, powinny ją
  wyłączyć ze swoich reguł albo uwzględnić najdłuższy przebieg. Używaj poolera w trybie sesji lub
  transakcji, nie instrukcji: blokadę trzyma transakcja złożona z kilku instrukcji.
- Jeśli mimo to transakcja zostanie zakończona, poprawność zostaje zachowana: każda partia zapisów
  przebiegu najpierw sprawdza epokę przebiegu w tabeli `website_rule_pass_epochs`, więc gdy nowszy
  przebieg przejmie pracę, przerwany przebieg niczego więcej nie zapisuje, a wynik nowszego
  obowiązuje. Przerwany przebieg jest zapisywany w logu na poziomie `warn` („a newer website rule
  pass took over while this one ran”, z jego epoką i epoką zastaną), a jego pracę powtarza
  późniejszy przebieg, co kosztuje czas, a nie dane.

## Dla autorów modułów i nakładek {#for-module-authors}

- `adminProductVisibilityPort` (`AdminProductVisibilityPort` w `@endora-commerce/contracts`) podaje
  zakres wywołującego (`resolveScope(adminUserId)`), predykat SQL do osadzenia we własnym zapytaniu
  (`productPredicate`, `variantPredicate`: `none`, `sql` albo `deny`), `filterVisible` dla zbioru
  identyfikatorów oraz `checkLines`. Zadeklaruj go jako zależność opcjonalną i użyj
  `createDegradingAdminProductVisibility` z `@endora-commerce/contracts`, aby przy module nieobecnym
  lub wyłączonym każdy zakres był systemowy i nic nie było zawężane. Obecny moduł, którego port rzuca
  błąd, musi zakończyć żądanie błędem, nigdy odpowiedzią bez filtra.
- `productRuleGovernancePort` — zob. [Konektory](#connectors). Jego `excludedOnlyByRule` podaje,
  które produkty pomija wyłącznie reguła kanału z regułą; port dostępności katalogu pyta go, gdy
  wywołujący ustawia `admitRuleExcluded` (zob. [Ścieżki zakupu zespołu sprzedaży](#sales-team-paths)).
- Strażnik ukrytych produktów katalogu odpowiada przed uruchomieniem przechwytywaczy API typu `pre`,
  z wyjątkiem ścieżek, które najpierw same parsują treść lub zapytanie (treść, wartości zależne od
  zakresu, zakresy, preferencje edytora, klucze URL, powiązania): tam przechwytywacz `phase: 'pre'`
  dostałby identyfikator ukrytego produktu. Nie rejestruj przechwytywacza `pre` na tych ścieżkach.
- Każda ścieżka panelu katalogu, która wskazuje produkt identyfikatorem, jest zadeklarowana w
  `BY_ID_ROUTES` katalogu (`hidden-product-guard.ts`, stała wewnętrzna modułu `catalog`), a jej
  parametr produktu nazywa się `:id` albo `:productId`; ścieżka katalogu, której tam brak lub której
  parametr nazywa się inaczej, nie zostanie zamontowana. Ochrona obejmuje tylko własne ścieżki
  katalogu. Ścieżka, którą inny moduł lub nakładka montuje we własnym zakresie wtyczki i która
  wskazuje produkt identyfikatorem, **nie jest chroniona** i nie zgłasza żadnego błędu, a nakładka
  nie może dodać niczego do `BY_ID_ROUTES`. Taka ścieżka musi sama ustalić zakres administratora
  przez `adminProductVisibilityPort` (przez `createDegradingAdminProductVisibility`) i odpowiadać
  na ukryty produkt dokładnie tak jak na brakujący.
- Moduł podpina się pod sześć akcji katalogu, każdą w `beforeCommit`: `product.update`,
  `product.restore`, `product.bulk_update.undo`, `product.scopes.update`,
  `product.scoped_values.save` i `product.scoped_values.import`. Wdrożenie, którego własny moduł
  także podpina się pod którąś z nich w `beforeCommit` i nie zależy od żadnego z nich, musi
  zadeklarować kolejność w swoim `divergence.ts` (`commandHookOrder: { 'product.update': [...] }`,
  jeden wpis na każdą wspólną akcję), inaczej platforma odmówi startu z
  `UnorderedCommandHooksError`.
