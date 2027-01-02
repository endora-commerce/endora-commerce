---
title: Zapytania ofertowe
description: Cykl życia zapytania ofertowego (RFQ) — szkic → oferta → akceptacja lub odrzucenie
---

# Zapytania ofertowe (`quote_requests`)

Moduł zapytań ofertowych (Quote Requests) realizuje pętlę negocjacji B2B. Klient (albo opiekun
handlowy w jego imieniu) tworzy szkic zapytania ofertowego, druga strona je przegląda, każda ze
stron może zapytanie zmienić i zażądać jego ponownej, wyraźnej akceptacji, a zatwierdzone zapytanie
można zamienić w zamówienie przez standardowy proces zamówienia (checkout). Każde przejście jest
zapisywane w dzienniku zdarzeń, do którego można tylko dopisywać, więc strona szczegółów po stronie
klienta i ta w panelu administracyjnym pokazują tę samą historię w kolejności chronologicznej.

## Statusy

Siedem wartości. Pierwsze sześć zastąpiło zestaw z wczesnej wersji platformy; `Superseded` doszedł
razem z ofertami na podstawie innej:

- `Created from admin` — przygotowane przez opiekuna handlowego lub administratora, czeka na
  akceptację klienta. Oferta utworzona przez operatora pozostaje **nieudostępniona** — klient jej
  nie widzi — dopóki nie zostanie udostępniona; zob. *Oferty nieudostępnione i udostępnianie*.
  Udostępnienie to znacznik obok statusu, a nie osobny status.
- `Pending` — wysłane przez klienta, czeka na odpowiedź strony wewnętrznej.
- `Approved` — zatwierdzone przez odpowiedzialną stronę.
- `Completed` — na podstawie tego zapytania złożono zamówienie.
- `Canceled` — odrzucone przez którąkolwiek ze stron (z opcjonalnym powodem).
- `Expired` — automatycznie przestawione przez worker wygasania po upływie skonfigurowanego czasu.
- `Superseded` (w interfejsie *Zastąpione*) — zamknięte przez udostępnienie nowszej oferty
  utworzonej na jej podstawie; zob. [Oferty na podstawie innej](#based-on-another). Ani anulowane, ani
  wygasłe, i nigdy nie wraca do otwartych.

`Canceled`, `Completed`, `Expired` i `Superseded` są statusami końcowymi. Kod, który czyta statusy
ofert, musi być gotowy na wartości, których jeszcze nie zna: `QuoteRequestStatus` jest oznaczony
jako rozszerzalny, a nieznaną wartość należy traktować jako zamkniętą — ani otwartą, ani taką, z
której można zamówić.

## Lista w panelu: status i pochodzenie {#admin-list-status-origin}

Lista w panelu administracyjnym pokazuje jeden status oferty, a to, kto ją utworzył, w osobnej
kolumnie **Pochodzenie**. `Created from admin` mówi, kto utworzył ofertę, a nie na jakim jest
etapie, więc otwartą ofertę lista nazywa jej stanem:

- **Nieudostępniona** — oferta operatora, której klient jeszcze nie widzi;
- **Oczekuje na klienta** — ruch należy do klienta: udostępniona oferta operatora albo zapytanie,
  na które operator odpowiedział wersją, której klient jeszcze nie zaakceptował;
- **Oczekujące** — zapytanie klienta czekające na odpowiedź operatora.

Zamknięta oferta pokazuje swój status. Ekran oferty nadal pokazuje zapisany status, a filtr
statusu na liście nadal oferuje zapisane statusy, w tym *Utworzone przez admina*.

**Pochodzenie** to *Administrator* dla oferty utworzonej przez operatora na ekranie *Utwórz
zapytanie ofertowe* i *Klient* dla oferty złożonej ścieżką kupującego: własnego zapytania klienta,
*Złóż ponownie*, koszyka oraz listy zakupowej zamienionej w zapytanie. **Obecnie *Klient* widnieje
też przy *Skopiuj do zapytania* wykonanym przez operatora na zamówieniu i przy szybkim zamówieniu
budowanym przez operatora**: oba przechodzą ścieżką kupującego, która zapisuje klienta jako twórcę
oferty. Pochodzenie nie zmienia się
w dalszym toku, więc zatwierdzona albo wygasła oferta operatora nadal ma pochodzenie
*Administrator*. Filtr pochodzenia obok filtra statusu zawęża listę do jednych albo drugich; w API
to `source=admin` lub `source=customer`, a każdy wiersz podaje `source`. Filtr **Udostępnienie**
jest w sekcji *Więcej filtrów*.

Zapisane widoki przechowują filtr pochodzenia i kolumnę. Widok zapisany, zanim kolumna powstała,
zachowuje kolumny, z którymi go zapisano; dodaj do niego kolumnę w wyborze kolumn i zapisz go
ponownie.

## Publiczne API

Endpointy klienta wymagają sesji klienta, a trzy z nich, które tworzą zapytanie ofertowe lub
wypełniają koszyk, także uprawnienia organizacyjnego roli członka — zob. *Uprawnienia
organizacyjne*; endpointy administracyjne, które coś zmieniają, są chronione uprawnieniem
`rfqs:handle`, a odczyty w panelu przyjmują `rfqs:read` albo `rfqs:handle` — zob. [Dostęp tylko do
odczytu](#read-only-access). Endpointy wykonujące zmiany (typu PATCH) przyjmują wersję w nagłówku `If-Match` na
potrzeby optymistycznej kontroli współbieżności, a akceptacja i odrzucenie wersji przez klienta
dodatkowo wymagają podania `expectedRevisionNumber`.

Zapis administracyjny — utworzenie, modyfikacja, udostępnienie, zmiana stron, zatwierdzenie,
anulowanie, przypisanie — który został zapisany, zawsze odpowiada sukcesem. Jego odpowiedź (oferta
w zapisanym stanie, a przy utworzeniu także ostrzeżenia) powstaje, zanim zmiana zostanie
zapisana, więc zapis, który odpowiedział błędem, niczego nie zmienił, a ponowienie utworzenia,
które odpowiedziało błędem, tworzy jedno zapytanie ofertowe, nie dwa.

| Metoda + ścieżka | Odbiorca | Cel |
| --- | --- | --- |
| `GET /api/v1/quote-requests` | klient | Lista widocznych zapytań ofertowych (rola *Administrator* rozszerza widoczność na całą organizację — zob. *Model widoczności*), od ostatnio otrzymanego: według chwili, w której operator udostępnił ofertę, a w jej braku według utworzenia. Oferty nieudostępnione nigdy się na niej nie pojawiają. Opcjonalnie `section=current\|closed` — zob. [Aktualne i zamknięte zapytania](#customer-sections). |
| `GET /api/v1/quote-requests/:id` | klient | Szczegóły, z opcjonalnym blokiem `comparisonAgainstLastSeen`, gdy zapytanie czeka na akceptację. |
| `POST /api/v1/quote-requests` | klient | Utworzenie i wysłanie w jednym wywołaniu. Wymaga `quote_requests.create`. |
| `PATCH /api/v1/quote-requests/:id` | klient | Edycja zapytania w statusie Pending, którego strona wewnętrzna jeszcze nie zmieniła — zob. *Edycja szkicu przez klienta*. |
| `POST /api/v1/quote-requests/:id/accept-revision` | klient | Akceptacja najnowszej wersji przygotowanej przez sprzedawcę (dotyczy też `Created from admin`). Wymaga oferty sprzedawcy z wyceną każdej pozycji — zob. *Uzgodnione ceny*. |
| `POST /api/v1/quote-requests/:id/reject-revision` | klient | Odrzucenie najnowszej wersji z opcjonalnym powodem. |
| `POST /api/v1/quote-requests/:id/resubmit` | klient | Skopiowanie starego zapytania do nowego, w statusie Pending, według bieżących cen klienta. Wymaga `quote_requests.create`. |
| `POST /api/v1/quote-requests/:id/convert-to-order` | klient | Wypełnienie koszyka klienta pozycjami zapytania w statusie Approved po uzgodnionych cenach jednostkowych i zwrócenie adresu procesu zamówienia. Wymaga `carts.create`. |
| `GET /api/v1/admin/quote-requests` | administrator | Jedna strona listy, zawężonej do przypisań opiekuna handlowego. Serwer stosuje `assignmentScope`, `organizationId`, `status`, `q` (numer zapytania, nazwa organizacji lub klienta albo pełny identyfikator), `sharing` (`unshared` lub `shared`; brak = oba), `source` (`admin` lub `customer`; brak = oba — zob. *Lista w panelu: status i pochodzenie*), `sort` (`updatedAt` lub `total`, `asc` / `desc`) i stronicowanie (`page`, `pageSize` do 200, domyślnie 25); `pagination` podaje `page`, `pageSize` i `total`. |
| `GET /api/v1/admin/quote-requests/:id` | administrator | Szczegóły z pełną tożsamością wykonawców w dzienniku zdarzeń oraz, dla każdej pozycji, ceną referencyjną i propozycją klienta — zob. *Cena referencyjna*. |
| `GET /api/v1/admin/quote-requests/:id/history` | administrator | Historia zapytania w postaci czytelnych wpisów — zob. *Historia*. |
| `GET /api/v1/admin/quote-requests/:id/line-catalog` | administrator | Dane identyfikujące pozycje oferty (kod produktu, miniatura, komórki atrybutów, rodzaj) — zob. *Katalog pozycji*. |
| `POST /api/v1/admin/quote-requests/line-catalog` | administrator | To samo dla pozycji jeszcze niezapisanych, od 1 do 200 w jednym żądaniu. Wymaga także `catalog:read`. |
| `POST /api/v1/admin/quote-requests/accessory-suggestions` | administrator | Akcesoria grupy produktów, które opiekun może dodać — zob. *Podpowiedzi akcesoriów*. Wymaga także `catalog:read`. |
| `POST /api/v1/admin/quote-requests` | administrator | Utworzenie w imieniu klienta → status `Created from admin`, oferta nieudostępniona. Pozycje mogą pozostać bez ceny. Z `baseQuoteRequestId` — oferta na podstawie innej, zob. [Oferty na podstawie innej](#based-on-another). |
| `GET /api/v1/admin/quote-requests/create-defaults` | administrator | `{ validityDays }` — domyślna ważność, z którą startuje nowa oferta (`null` = bez terminu). |
| `GET /api/v1/admin/quote-requests/:id/derivation-draft` | administrator | Wypełnienie formularza nowej oferty na podstawie tej. Tylko odczyt. |
| `PUT /api/v1/admin/quote-requests/:id/base-quote-choice` | administrator | `{ onShare }` (`close` albo `keep_open`): co udostępnienie tego szkicu zrobi z jego ofertą bazową. Opcjonalny `If-Match`. |
| `POST /api/v1/admin/quote-requests/:id/share` | administrator | Udostępnienie nieudostępnionej oferty jej klientowi — zob. *Oferty nieudostępnione i udostępnianie*. Opcjonalny `If-Match`; dla oferty na podstawie innej opcjonalne pole treści `confirmedBaseQuoteStatus`. |
| `PATCH /api/v1/admin/quote-requests/:id` | administrator | Zmiana zapytania w statusie Pending lub Created from admin → wymaga ponownej akceptacji klienta (przy ofercie nieudostępnionej nikt nie dostaje powiadomienia). |
| `GET /api/v1/admin/quote-requests/:id/items/:itemId/variants` | administrator | Warianty, które operator może ustawić w pozycji — zob. *Wariant pozycji*. |
| `PUT /api/v1/admin/quote-requests/:id/items/:itemId/variant` | administrator | `{ variantId, expiresInDays? }`: ustawienie wariantu pozycji, która go nie ma, i opcjonalnie późniejszego terminu ważności. Opcjonalny `If-Match`. |
| `POST /api/v1/admin/quote-requests/:id/approve` | administrator | Zatwierdzenie zapytania w statusie Pending, którego każda pozycja ma uzgodnioną cenę jednostkową. |
| `POST /api/v1/admin/quote-requests/:id/prepare-customer-basket` | administrator | Wypełnienie koszyka klienta, do którego należy zatwierdzone zapytanie, pozycjami po uzgodnionych cenach jednostkowych — z zastąpieniem jego dotychczasowej zawartości — aby klient sfinalizował zakup w checkoucie. Koszyk należy do kanału, w którym złożono zapytanie. Te same zasady co przy konwersji wykonywanej przez klienta; zapisywane w audycie jako `quote_request.prepare_customer_basket`. |
| `POST /api/v1/admin/quote-requests/:id/cancel` | administrator | Anulowanie z opcjonalnym powodem. |
| `POST /api/v1/admin/quote-requests/:id/assign` | administrator | Ustawienie `assignedAdminUserId` (wyłącznie informacyjne). |
| `POST /api/v1/admin/quote-requests/bulk/assign` | administrator | Przypisanie do 200 zapytań jednej osobie w jednym żądaniu — zob. *Zbiorcze przypisywanie zapytań*. |
| `GET`, `POST /api/v1/admin/quote-requests/list-views`; `PATCH`, `DELETE …/list-views/:id` | administrator | Zapisane widoki listy zapytań ofertowych — zob. *Zapisane widoki*. |
| `GET /api/v1/admin/sales-reps/:adminUserId/organizations` | administrator | Widok odwrotny — organizacje, za które odpowiada opiekun, z liczbą otwartych zapytań w każdej z nich. |
| `GET /api/v1/storefront/settings/quote-requests` | publiczny | Zwraca dwie flagi widoczności w storefroncie. |
| `GET /api/v1/quote-requests/price-negotiation` | klient | Obowiązująca wartość negocjacji cen zalogowanego klienta — zob. *Blokada negocjacji cen*. |
| `GET` / `PUT /api/v1/admin/organizations/:id/quote-price-negotiation` | administrator | Odczyt i ustawienie wartości negocjacji cen organizacji. Odczyt wymaga `customers:read`, zapis `customers:manage`. |
| `GET` / `PUT /api/v1/admin/customers/:id/quote-price-negotiation` | administrator | Odczyt i ustawienie nadpisania na koncie klienta, z wynikową obowiązującą wartością. Odczyt wymaga `customers:read`, zapis `customers:manage`. |

Zapytanie ofertowe zawiera najwyżej **1000 pozycji**. Utworzenie i edycja szkicu przez klienta oraz
utworzenie i edycja przez opiekuna handlowego odrzucają dłuższą listę z `400 VALIDATION_FAILED`.
Te cztery zapisy przyjmują treść żądania do **4 MiB** (po stronie klienta) i **8 MiB** (po stronie
opiekuna); zwykłe zapytanie z 1000 pozycji i uwagami po 200 znaków ma około 0,31 MiB. Większa
treść jest odrzucana z `413 QUOTE_REQUEST_TOO_LARGE`, którego komunikat prosi o skrócenie uwag albo
podzielenie oferty na kilka; formularze tworzenia i modyfikacji w panelu administracyjnym pokazują
go i zachowują to, co wpisał użytkownik. Pozostałe ścieżki zachowują domyślny limit serwera, 1 MiB.

Limit 4 MiB po stronie klienta dotyczy własnych programów sklepu — integracji, które wywołują API
bezpośrednio. Formularz zapytania w referencyjnym sklepie wysyła szkic do **900 KiB** (około
0,9 MB): wysyła go przez akcję serwera Next.js, a Next odrzuca treść akcji większą niż 1 MB, zanim
API zostanie wywołane. Większy szkic nie jest wysyłany; formularz pokazuje to samo zdanie co
`QUOTE_REQUEST_TOO_LARGE` i zachowuje pozycje oraz uwagi. Zwykły szkic z 1000 pozycji i uwagami
o długości 2000 znaków ma około 93 KB.

Trzy endpointy przypisujące opiekuna handlowego *do* organizacji — `GET`, `POST` i `DELETE` pod
`/api/v1/admin/organizations/:id/sales-reps` — należą do modułu **organizations** i są chronione
uprawnieniem `organizations:assign-sales-rep`, a nie `rfqs:handle`. Kiedyś były rejestrowane tutaj,
a ten podział nie jest kosmetyczny: przypisanie opiekuna opisuje organizację, więc musi działać
także wtedy, gdy moduł zapytań ofertowych jest wyłączony, i nie może być chronione kodem uprawnienia
modułu, który może zniknąć. Jedyny pozostały wyżej endpoint odczytuje zapytania ofertowe i jest
chroniony kodami tego modułu (`rfqs:read` albo `rfqs:handle`) właśnie po to, by znikał razem z tym
modułem.

## Oferty nieudostępnione i udostępnianie {#unshared-quotes-and-sharing}

Oferta, którą operator tworzy dla klienta na ekranie *Utwórz zapytanie ofertowe* — bez względu na
to, z którego ekranu go otworzył, także z szansy sprzedaży w CRM — powstaje jako
**nieudostępniona**: klient jej nie widzi, dopóki operator jej nie udostępni. Operator może ją więc
przygotowywać w kilku podejściach i udostępnić jednym działaniem, gdy będzie gotowa. Zapytanie
złożone przez klienta, *Skopiuj do zapytania* z zamówienia oraz szybkie zamówienie
budowane przez operatora przechodzą ścieżką kupującego i klient widzi je od razu, jak dotąd. Oferty
operatorów utworzone przed wprowadzeniem tego zachowania pozostają widoczne dla klientów: migracja
oznacza wszystkie istniejące oferty jako udostępnione.

Panel administracyjny oznacza nieudostępnioną ofertę plakietką **Nieudostępniona** na jej ekranie
i na liście, a jej ekran mówi pod nagłówkiem, że widzi ją tylko Twój zespół i klient nie dostaje
powiadomienia, dopóki nie zostanie udostępniona. Filtr **Udostępnienie** na liście, w sekcji *Więcej filtrów* (w API `sharing=unshared` lub
`shared`), zawęża ją do ofert nieudostępnionych albo udostępnionych.

### Dopóki oferta jest nieudostępniona {#while-a-quote-is-unshared}

- **Żaden klient jej nie widzi.** Nie pojawia się w żadnym odczycie po stronie klienta: na liście
  samego zgłaszającego, *Administratora* organizacji, loginu z widokiem zbiorczym (roll-up) ani
  na listach, które odczytuje moduł `customers` — także na zakładce zapytań ofertowych na ekranie
  klienta w panelu administracyjnym; operatorzy znajdują nieudostępnione oferty na liście zapytań ofertowych. Jej
  adres i każde działanie klienta (edycja, akceptacja, odrzucenie, ponowne złożenie, zamiana na
  koszyk, a także `POST /api/v1/cart/from-quote-request/:id` modułu `carts`) odpowiadają `404`,
  dokładnie tak jak dla oferty, która nie istnieje, i niczego nie zmieniają.
- **Nikt po stronie kupującego nie dostaje powiadomienia.** Utworzenie, zmiana i anulowanie takiej
  oferty nie zapisują powiadomienia klienta w żadnym kanale.
- **Nigdy nie wygasa** — ani z powodu bezczynności (`expiry_days`), ani z innego.
- **Można wprowadzać wszystkie zmiany, na które pozwala panel administracyjny**, a każda trafia do
  Historii. Jej pozycje mogą pozostać bez ceny.
- **Jej ważność to liczba dni, a nie data.** Datę zapisuje dopiero udostępnienie — zob. *Termin
  ważności*.
- **Jej PDF można wyeksportować, ale nie wysłać.** Opcja *Wyślij PDF do klienta* nie jest
  dostępna, a endpoint wysyłki odpowiada `409 RFQ_NOT_SHARED` — zob. *PDF oferty*.
- **Anulowanie** nikogo nie powiadamia, a oferta pozostaje niewidoczna dla klienta.

### Udostępnianie {#sharing}

**Udostępnij klientowi** to główne działanie na ekranie nieudostępnionej oferty. Najpierw pyta o
potwierdzenie — podając klienta i ważność, którą zapisze udostępnienie — a następnie wywołuje
`POST /api/v1/admin/quote-requests/:id/share`. Udostępnić może każdy, kto ma `rfqs:handle` i widzi
organizację oferty. Udostępnienie:

- pokazuje ofertę klientowi, który może ją zaakceptować lub odrzucić jak każdą ofertę przygotowaną
  przez operatora;
- zapisuje termin ważności: chwila udostępnienia plus liczba dni oferty albo brak terminu;
- dodaje do Historii wpis *Udostępniono klientowi* — kto i kiedy — i wysyła stronie kupującego
  powiadomienie *oferta przygotowana* (`quote_request_customer_prepared`), jeden raz, w kanałach
  opisanych w *Powiadomieniach*;
- jest ostateczne. Udostępniona oferta nie wraca do stanu nieudostępnionego; późniejsze zmiany jej
  pozycji i cen są rewizjami, o których klient dostaje powiadomienie, jak dotąd.

Historia oferty widziana przez klienta zaczyna się od udostępnienia. Historia w panelu
administracyjnym zachowuje zmiany wprowadzone wcześniej.

Udostępnienie jest odrzucane — nic nie jest zapisywane i nikt nie dostaje powiadomienia — gdy:

| Sytuacja | Odpowiedź |
| --- | --- |
| Oferta jest już udostępniona — dotyczy to także zapytania złożonego przez klienta i oferty operatora sprzed tego zachowania | `409 RFQ_ALREADY_SHARED` |
| Oferta nie ma już statusu `Created from admin` (została anulowana lub wygasła) | `409 RFQ_NOT_QUOTED` |
| Oferta ma status `Superseded` | `409 RFQ_SUPERSEDED` |
| `If-Match` wskazuje starszą wersję | `409 VERSION_CONFLICT` |
| Pozycja nie ma uzgodnionej ceny jednostkowej | `409 QUOTE_INCOMPLETE`; `details.code` to `share`, a `details.lines` wymienia każdą taką pozycję (`id`, `position`, `productName`, `variantLabel`, `groupName`) w kolejności wyświetlania |
| Pozycja produktu sprzedawanego w wariantach nie wskazuje żadnego albo wskazuje usunięty | `409 QUOTE_LINE_VARIANT_MISSING`; `details.lines` wymienia każdą taką pozycję w ten sam sposób |
| Konto klienta nie należy już do organizacji oferty, zostało usunięte lub zanonimizowane albo jest zablokowane | `409 RFQ_SHARE_CUSTOMER_UNAVAILABLE`; `details.code` to `not_member`, `inactive` lub `blocked` |
| Odmawia hook innego modułu | status, kod i `details` tego hooka — zob. [Akcja dostępna dla hooków](#hookable-action) |
| Udostępnienie zamknęłoby ofertę bazową, którą klient zaakceptował, gdy potwierdzenie pokazywało jeszcze inny status | `409 RFQ_BASE_QUOTE_ACCEPTED`; `details.status` to status oferty bazowej — zob. [Oferty na podstawie innej](#based-on-another-share) |

Oferta organizacji, której wywołujący nie widzi, odpowiada `404`. Dwa jednoczesne udostępnienia tej
samej oferty są wykonywane po kolei: drugie odpowiada `409 RFQ_ALREADY_SHARED`, a klient dostaje
powiadomienie raz.

**Utwórz i udostępnij.** Ekran *Utwórz zapytanie ofertowe* ma dwa przyciski. **Zapisz bez
udostępniania** tworzy nieudostępnioną ofertę. **Utwórz i udostępnij** tworzy ją i udostępnia w jednym kroku, po
tym samym pytaniu; jest nieaktywny, dopóki któraś pozycja nie ma ceny. Gdy udostępnienie zostanie
odrzucone, oferta pozostaje nieudostępniona, a operator trafia na jej ekran z widocznym powodem
odmowy. Gdy utworzenie zwróci ostrzeżenia — o produktach, których klient nie może kupić w wybranym
kanale — nic nie jest udostępniane: ekran wymienia ostrzeżenia i proponuje **Udostępnij klientowi**
dla właśnie utworzonej oferty.

### Akcja dostępna dla hooków {#hookable-action}

Udostępnienie jest zadeklarowane jako dostępne dla hooków, więc inny moduł — moduł nakładkowy wdrożenia
lub zainstalowany pakiet — może je zablokować, na przykład dopóki trwa wewnętrzna akceptacja.
Zarejestruj hook polecenia dla referencji z `QUOTE_REQUEST_HOOKABLE_ACTIONS`
(`@endora-commerce/contracts`) i dodaj `quote_requests` do `dependencies` w manifeście swojego
modułu. Jak hooki są uruchamiane, porządkowane i jak odmawiają, opisuje strona architektury *Command
Bus*. Ekran *Hooki modułów* w panelu administracyjnym pokazuje tę akcję i zarejestrowane dla niej
hooki.

| Akcja | Referencja | Zapisywana przez | Dane hooka |
| --- | --- | --- | --- |
| `quote_request.share` | `QUOTE_REQUEST_HOOKABLE_ACTIONS.share` | `POST /api/v1/admin/quote-requests/:id/share`, które wywołuje też *Utwórz i udostępnij* | `quoteRequestId`, `organizationId`, `customerAccountId`, `salesChannelId`, `currentRevisionNumber`, `expiresAt` |

Dostępna jest tylko faza `beforeCommit`, więc udostępnienie nie zapisuje wiersza outboxa. Typ danych
to `QuoteRequestShareHookData`: identyfikatory, numer rewizji i data, nic z pozycji ani cen.
`expiresAt` to zapisywany przez udostępnienie termin ważności albo `null`; `salesChannelId` ma
wartość `null` dla oferty bez kanału. Hook, który potrzebuje pozycji, odczytuje je przez
`quoteRequestReadPort.listItems` — udostępnienie nie zmienia żadnej pozycji.

- **Kiedy działa.** W transakcji udostępnienia, po przejściu wbudowanych odmów opisanych wyżej
  i po zapisaniu oferty jako udostępnionej, przed wpisem audytu i zatwierdzeniem transakcji.
- **Odmowa.** Rzuć `CommandHookRefusal` (`@endora-commerce/platform/commands`) z kodem, który Twój
  moduł deklaruje w `errorCodes` swojego manifestu, i ze zdaniem dla niego we własnych plikach
  tłumaczeń (`i18n/`). Całe udostępnienie jest wycofywane — oferta, wpis w Historii i rekordy powiadomień —
  więc oferta pozostaje nieudostępniona i nikt nie dostaje powiadomienia. Wywołujący otrzymuje Twój
  status, kod i `details` bez zmian, a panel administracyjny pokazuje Twoje przetłumaczone zdanie.
- **Odmowa trafia do administratora.** Komunikat i `details` docierają w niezmienionej postaci do
  administratora, który nacisnął *Udostępnij*: bez sekretów, danych uwierzytelniających, tokenów
  i wewnętrznych adresów URL, bez stosów wywołań i bez danych żadnej organizacji poza organizacją
  oferty.
- **Najwyżej sekunda.** Hook działa, gdy udostępnienie trzyma blokadę oferty i otwartą transakcję,
  więc każdy inny zapis tej oferty na niego czeka. Utrzymuj czas wyraźnie poniżej 100 ms; sekunda to
  budżet na całość. Nie wykonuj zewnętrznych operacji wejścia-wyjścia (HTTP, serwer pocztowy,
  kolejka) bez limitu czasu mieszczącego się w tym budżecie i odczytuj raczej własne tabele. Hook,
  który nie zdąży rozstrzygnąć, odmawia z własnym kodem, zamiast trzymać blokadę.
- **Zapis.** Tylko do tabel własnego modułu, przez `ctx.em`, z nazwaniem zapisanych zmian przez
  `ctx.noteAuditChanges`.

Żaden inny zapis tego modułu nie jest dostępny dla hooków.

## Oferty na podstawie innej {#based-on-another}

Opiekun, który musi zmienić ofertę już widzianą przez klienta — inne ilości, inny produkt, lepsza
cena — może zamiast ją poprawiać utworzyć **nową ofertę na jej podstawie**. Nowa oferta, oferta
*pochodna*, startuje ze starej, swojej oferty *bazowej*: dostaje własny numer, a obie są powiązane w
obie strony. Gdy nowa oferta zostanie udostępniona, ofertę bazową można zamknąć ze statusem
`Superseded`, tak aby klient nie mógł jej już zaakceptować ani zamówić po starych cenach.

### Tworzenie {#based-on-another-create}

**Nowa oferta na podstawie tej** to pierwsza pozycja menu **Więcej** na ekranie oferty — w każdym
statusie, udostępnionej czy nie — a jedna oferta może być bazą dowolnie wielu ofert. Wymaga
`rfqs:handle` i dostępu do organizacji oferty; każdy inny dostaje odpowiedź jak dla oferty, która nie
istnieje. Otwiera ekran *Utwórz zapytanie ofertowe* wypełniony z oferty bazowej. Nic nie jest
zapisywane, dopóki nie zapiszesz, a wyjście z ekranu niczego nie zapisuje przy ofercie bazowej.

- **Kopiowane**: organizacja nabywcy, osoba kontaktowa, oddział i płatnik (każde, dopóki nadal
  spełnia warunki; w przeciwnym razie wybór pyta), waluta, kanał sprzedaży, notatka nagłówka,
  wartości pól niestandardowych, grupy pozycji i separatory oraz każda pozycja z produktem,
  wariantem, opakowaniem, ilością, notatką klienta do pozycji, Twoim opisem pozycji, miejscem na
  liście i uzgodnioną ceną. Pozycja, której produktu nie możesz już użyć, jest pomijana, a ekran ją
  wymienia.
- **Niekopiowane**: własne uwagi klienta (notatka nagłówka jest kopiowana tylko wtedy, gdy napisał
  ją handlowiec; notatka zmieniona przez handlowca liczy się jako jego), ceny proponowane przez klienta, termin ważności (nowa oferta startuje z domyślną
  ważnością liczoną od jej własnego udostępnienia), historia zmian i ceny referencyjne. Nowa oferta
  zapisuje własne ceny referencyjne, więc jej pokazany rabat może się różnić od rabatu oferty
  bazowej przy tej samej uzgodnionej cenie. Kanał sprzedaży w innej walucie czyści skopiowane ceny,
  a ekran o tym informuje.
- **Przypisana do Ciebie** jako opiekuna, który ją utworzył.
- **Projekt oferty bazowej.** Gdy oferta bazowa należy do projektu, nowa oferta dołącza do niego,
  jeśli możesz ją tam powiązać; regułę opisuje strona modułu Projekty. W przeciwnym razie oferta
  powstaje bez powiązania, a ekran to mówi — chyba że nie widzisz tego projektu.

Powiązanie ustawia się raz, przy tworzeniu oferty, i nigdy go nie zmienia ani nie usuwa. Nie można
zmienić organizacji nabywcy oferty utworzonej na podstawie innej ani nabywcy oferty, która ma oferty
pochodne: ekran tworzenia blokuje oddział, a API odmawia kodem
`422 RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH` przy tworzeniu i `409 RFQ_BASE_QUOTE_ORGANIZATION_FIXED`
przy zmianie stron oferty. Zmiany osoby kontaktowej i płatnika nadal przechodzą.

**Złóż ponownie** po stronie klienta ustawia to samo powiązanie z ofertą, z której wysłano
zapytanie, i nigdy jej nie zamyka ani o nią nie pyta. Nowe zapytanie zachowuje handlowca
z poprzedniej oferty, chyba że organizacja ma własnych opiekunów obsługujących oferty, a ten handlowiec do nich nie
należy: wtedy, jak przy każdym innym zapytaniu, nikt nie jest przypisany, dopóki nie zrobi tego operator albo moduł.
Handlowiec, który nie jest już aktywny, nie może już obsługiwać ofert albo nie ma już dostępu do
organizacji, nie jest zachowywany, a zapytanie pozostaje nieprzypisane. Zapytania złożone ponownie, zanim to
zachowanie zainstalowano, dostały powiązanie z zapisanego źródła, o ile to źródło nadal istnieje w tej
samej organizacji.

### Udostępnienie: zamknąć ofertę bazową czy zostawić ją otwartą {#based-on-another-share}

Dopóki oferta bazowa jest otwarta, ekran tworzenia i ekran szkicu oferują wybór, zapisywany razem ze
szkicem:

- **Zamknij ofertę bazową, gdy ta oferta zostanie udostępniona** — zaznaczone domyślnie. Oferta
  bazowa otrzyma status *Zastąpione*, a klient nie będzie mógł jej zaakceptować ani zamówić. Do tego
  czasu pozostaje ważna.
- **Zostaw ofertę bazową otwartą** — klient może zaakceptować i zamówić obie oferty.

Utworzenie, edycja czy odrzucenie szkicu niczego w ofercie bazowej nie zmienia; zamyka ją dopiero
udostępnienie. Wybór można zmieniać, dopóki szkic nie zostanie udostępniony. Gdy oferta bazowa jest
już zamknięta, wyboru nie ma, a jej status się nie zmienia — także w szkicu utworzonym, gdy była
otwarta, a zamkniętej później, na przykład przez udostępnienie innej oferty na jej podstawie: szkic mówi
wtedy, że oferta bazowa jest już zamknięta, a pytanie o udostępnienie nie wspomina o jej zamknięciu.

Po udostępnieniu oferty *Powiązane oferty* mówią, co zrobiło jej udostępnienie: oferta bazowa
otrzymała status `Superseded`, pozostała otwarta albo była już zamknięta.

Baner ekranu tworzenia mówi, co udostępnienie zrobi z ofertą bazową, zgodnie z wyborem. Potwierdzenie
udostępnienia — przy **Udostępnij klientowi** i przy **Utwórz i udostępnij** — wymienia ofertę bazową
i w osobnym akapicie mówi, co się z nią stanie. Udostępnienie, które zamyka ofertę bazową, robi
obie rzeczy w jednym zapisie: nowa oferta zostaje udostępniona, a bazowa otrzymuje status
`Superseded`, albo nie dzieje się nic. Klient dowiaduje się o nowej ofercie ze zwykłego powiadomienia
o przygotowanej ofercie i nie dostaje osobnej wiadomości o zamknięciu.

- **Zaakceptowana w międzyczasie.** Jeśli klient zaakceptował ofertę bazową po tym, jak
  potwierdzenie pokazało Ci jej status, udostępnienie zostaje odrzucone kodem
  `409 RFQ_BASE_QUOTE_ACCEPTED` i niczego nie zmienia. Pytanie pada ponownie i mówi najpierw, że
  klient w międzyczasie zaakceptował ofertę bazową: potwierdź ponownie, aby zamknąć zaakceptowaną
  ofertę, albo przełącz wybór na pozostawienie jej otwartej.
- **Klient API wysyła `confirmedBaseQuoteStatus`.** Treść `POST …/:id/share` przyjmuje status
  oferty bazowej taki, jaki zobaczył Twój użytkownik (`baseQuote.status` ze szczegółów). Bez tego
  pola udostępnienie, które zamknęłoby ofertę bazową w statusie `Approved`, jest zawsze odrzucane
  kodem `RFQ_BASE_QUOTE_ACCEPTED`; odczytaj `details.status`, potwierdź z użytkownikiem i wyślij
  udostępnienie ponownie z `confirmedBaseQuoteStatus: "Approved"`.
- **Już zamówiona.** Oferta bazowa, z której złożono zamówienie, liczy się jako zrealizowana, nawet
  zanim jej status to pokaże: nie zostaje zastąpiona.
- **Ograniczenie: zamówienie, które korzystało z oferty bazowej tylko przez pozycje koszyka.** Liczy
  się tylko zamówienie złożone z samej oferty bazowej. Zamówienie złożone z innej oferty, z pozycją
  koszyka uzgodnioną w ofercie bazowej, nie powstrzymuje oferty bazowej przed przejściem w
  `Superseded`: pozycja zamówienia nie zapisuje oferty. Samo składanie zamówienia pozostaje
  bezpieczne: złożenie zamówienia i udostępnienie zamykające ofertę bazową nigdy nie przechodzą
  oba, a koszyk oparty na ofercie `Superseded` jest odrzucany przy składaniu zamówienia.
- **Zmieniony w trakcie.** Wybór przełączony na zamknięcie w chwili, gdy udostępnienie się
  rozpoczynało, daje `409 VERSION_CONFLICT`; udostępnij ponownie.
- **Ostateczne.** Ani udostępnienia, ani zamknięcia nie da się cofnąć, a anulowanie, odrzucenie czy
  wygaśnięcie nowej oferty nie otwiera ponownie oferty bazowej. Aby zaproponować ją znowu, utwórz
  nową ofertę na podstawie którejkolwiek z nich.

### Status Superseded {#superseded}

Oferta w statusie `Superseded` (*Zastąpione*) jest zamknięta i ostateczna: nigdy nie liczy się jako
anulowana, wygasła ani otwarta, a worker wygasania ją pomija. Jej nazwa jest widoczna na obu ekranach
oferty, na obu listach i w PDF, a lista w panelu administracyjnym, jej filtr i zapisane widoki ją
oferują.

| Odrzucane kodem `409 RFQ_SUPERSEDED` | Nadal dostępne |
| --- | --- |
| Administrator: zmiana, zatwierdzenie, anulowanie, udostępnienie, zmiana stron oferty, wysyłka PDF, przygotowanie koszyka klienta. Klient: akceptacja, odrzucenie, edycja szkicu, zamiana w koszyk. | Odczyt, pobranie PDF, przypisanie, pola niestandardowe, *Nowa oferta na podstawie tej* oraz *Złóż ponownie* po stronie klienta |

Koszyk, który opiera się na jej cenach, jest odrzucany przy składaniu zamówienia kodem
`410 QUOTE_VALIDITY_ENDED`, `details.code` `superseded`. Klient czyta *Ta oferta została zastąpiona
nowszą.*

**Co z nią zrobić**: otwórz nowszą ofertę z odnośnika na ekranie oferty — *Zastąpiona przez* w sekcji
*Powiązane oferty* panelu administracyjnego, *Nowsza oferta* na koncie klienta — i pracuj z nią. Klient, który nie może otworzyć
nowszej oferty, widzi status i komunikat bez odnośnika i pyta swojego opiekuna.

### Co widzi każdy czytelnik {#based-on-another-visibility}

- **Ekran administratora.** Oferta pochodna pokazuje *Na podstawie* z numerem i statusem oferty bazowej;
  oferta bazowa wymienia swoje *Oferty pochodne*, od najnowszej, łącznie z zapytaniami złożonymi
  ponownie, a oferta `Superseded` wskazuje ofertę, przez którą została *zastąpiona* — tylko tam, nie
  ponownie wśród ofert pochodnych. Historia zawiera
  *Na podstawie tej oferty utworzono nową ofertę* i *Zastąpiona nowszą ofertą*, każdy z numerem drugiej
  oferty jako odnośnikiem, przy ofercie bazowej oraz *Utworzona na podstawie oferty …* przy pochodnej.
- **Konto klienta.** Nic z nieudostępnionej oferty pochodnej nigdzie się nie pokazuje: żaden
  odnośnik, numer, licznik, wpis historii ani powiadomienie. Po jej udostępnieniu każda z ofert
  wskazuje drugą, a oba wpisy historii pojawiają się z datą udostępnienia. Ograniczenie: pod
  *Nowsza oferta* nowsza oferta pokazuje zwykły status, na przykład *Od opiekuna*, tam gdzie lista
  i strona samej oferty mówią *Oczekuje akceptacji*.
- **Oferta, której czytelnik nie może otworzyć**, nigdy nie jest wskazana numerem ani odnośnikiem.
  Administrator czyta jedno zdanie, *Powiązana oferta jest poza Twoim dostępem.*, i nigdy liczbę;
  klient nie czyta nic, a oferta `Superseded` mówi, że została zastąpiona, bez odnośnika.
- **Gdy `quote_requests.visibility` ma wartość `own`** (zob.
  [Kto widzi zapytanie ofertowe](#who-sees-a-quote-request)), powiązana oferta, którą ustawienie
  ukrywa przed administratorem bez `rfqs:see_all`, jest ofertą, której nie może on otworzyć, tak jak
  wyżej: bez numeru, statusu i odnośnika, w panelu, historii i potwierdzeniu udostępnienia.
  Udostępnienie nigdy nie zamyka oferty bazowej, której administrator nie widzi, i nie można utworzyć
  oferty na jej podstawie: wypełnienie formularza i utworzenie odpowiadają jak dla nieznanej oferty.

**Wstrzymane identyfikatory.** Odpowiedzi pomijają identyfikator oferty, której czytelnik nie może
otworzyć — traktuj te pola jako opcjonalne:

| Odpowiedź | Pole | Pomijane |
| --- | --- | --- |
| Szczegóły administratora, `events[].payload` | `sourceRfqId`, `newRfqId`, `baseRfqId`, `supersededByRfqId` | gdy wywołujący nie może odczytać oferty, którą wskazuje |
| Historia administratora | `relatedQuoteRequestId` | `null`, gdy wywołujący nie może odczytać oferty |
| Szczegóły klienta, `events[].payload` | `sourceRfqId`, `newRfqId` | gdy użytkownik nie może otworzyć oferty, którą wskazuje; dawniej wysyłane zawsze |
| Szczegóły klienta, `events[].payload` | `baseRfqId`, `supersededByRfqId` | zawsze |

### Dla integracji {#based-on-another-api}

`RelatedQuote` to `{ id, businessId, status }`.

| Odpowiedź lub treść | Pole | Znaczenie |
| --- | --- | --- |
| Szczegóły administratora | `baseQuote`, `baseQuoteOutOfReach` | oferta bazowa albo `null`; `true`, gdy istnieje, ale wywołujący nie może jej odczytać |
| Szczegóły administratora | `derivedQuotes`, `derivedQuotesOutOfReach` | czytelne oferty pochodne, od najnowszej; `true`, gdy co najmniej jednej nie można odczytać |
| Szczegóły administratora | `baseQuoteOnShare` | przed udostępnieniem: `close`, `keep_open` albo `null`, gdy udostępnienie nie zamknęłoby oferty bazowej; po udostępnieniu to, co ono zrobiło: `close` tylko wtedy, gdy zamknęło ofertę bazową, `keep_open`, gdy zostawiło otwartą ofertę bazową, którą mogło zamknąć (otwartą, tej samej organizacji, w zasięgu administratora), w pozostałych przypadkach `null` |
| Szczegóły administratora | `supersededAt` | kiedy oferta otrzymała status `Superseded` |
| Historia administratora | `relatedQuote` | oferta wskazana przez wpis albo `null` |
| Szczegóły klienta | `baseQuote`, `derivedQuotes` | tylko oferty, które ten użytkownik może otworzyć; żaden znacznik nie mówi, że istnieje inna |
| Treść utworzenia przez administratora | `baseQuoteRequestId`, `baseQuoteOnShare`, `items[].baseLineId` | oferta bazowa, wybór (domyślnie `close`, gdy oferta bazowa jest otwarta) i pozycja bazowa, z której przeniesiono pozycję — jej wariant i opakowanie są kopiowane z tamtej pozycji |

`quoteRequestCommandPort.create` przyjmuje te same trzy pola i nie sprawdza czytelnika. Trasa wyboru
odmawia kodami `404 NOT_FOUND` (nieznana oferta albo oferta bazowa poza zasięgiem),
`409 RFQ_ALREADY_SHARED`, `409 RFQ_NOT_QUOTED`, `409 RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE` (brak oferty
bazowej albo jest zamknięta) i `409 VERSION_CONFLICT`.

**Zdarzenia.** `rfq.created_by_admin.v1` niesie `baseQuoteRequestId`. Zamknięcie emituje
`rfq.superseded.v1` — `rfqId` (oferta bazowa), `supersededByRfqId`, `organizationId` — raz, po
zatwierdzeniu udostępnienia, niezależnie od tego, czy ktoś go słucha. To zdarzenie wewnątrz procesu,
nieoferowane webhookom wychodzącym. Subskrybent, który cokolwiek mówi klientowi, najpierw sprawdza,
czy obie oferty są mu udostępnione.

### Przy wyłączonych modułach {#based-on-another-off}

- **Zapytania ofertowe wyłączone**: znikają akcja, obie trasy, pola i powiązania, a nic nie jest
  zamykane. Zapisane powiązania, wybory i statusy `Superseded` zostają i wracają razem z modułem.
- **CRM wyłączony albo jego tryb prowadzony ofertą wyłączony**: oferta bazowa jest zamykana
  dokładnie tak samo. Co robi z tym CRM, opisuje wyzwalacz `superseded` na stronie modułu CRM.
- **Projekty wyłączone**: nowa oferta powstaje bez projektu oferty bazowej i nie zostaje z nim
  powiązana później.

## Strony oferty: oddział, osoba kontaktowa i płatnik {#parties}

`specs/199-quote-request-parties/`. Każda oferta wskazuje trzy strony:

- **oddział** — Organizację oferty (`organizationId`), która kupuje;
- **osobę kontaktową** — konto klienta, dla którego jest oferta (`customerAccountId`): konto
  oddziału albo centrali (korzenia drzewa oddziału), gdy to konto widzi oferty całego poddrzewa;
- **płatnika** — Organizację, która płaci (`payerOrganizationId`).

**Kandydaci na płatnika i ustawienie domyślne.** Płatnik jest jednym z kandydatów oddziału, w tej
kolejności: jego powiązania płatników z `related_payers`, których można teraz użyć w kanale oferty,
i sam oddział. Jedno takie powiązanie ustawia płatnika na nie; kilka zostawia płatnika pustego do
wyboru przez operatora (oferta tworzona przez operatora musi wtedy go wskazać,
`422 RFQ_PAYER_REQUIRED`); brak powiązań ustawia oddział. Centrala płaci za oddział tylko przez
powiązanie płatnika, jak w każdym zamówieniu: bez niego nie jest kandydatem (zgłoszenie #3309). Gdy
`related_payers` jest wyłączony, powiązań nie ma. `GET /api/v1/admin/quote-requests/party-candidates` zwraca
kandydatów, osoby kontaktowe i ustawienie domyślne dla ekranów tworzenia i zmiany, a
`GET /api/v1/admin/quote-requests/branch-search` znajduje oddział po nazwie lub NIP w drzewach, do
których handlowiec ma dostęp. Każdy oddział jest podany ze swoją centralą; centrala, do której
handlowiec nie sięga, jest podana tylko z nazwy (`{ name, outOfReach: true }`). Wyszukanie centrali
spoza zasięgu nadal znajduje oddziały w zasięgu, które leżą pod nią. Obie trasy wymagają
`rfqs:handle`.

**Kiedy płatnik jest ustalony.** W szkicu płatnik może się zmieniać. Ustala go (`payerFixedAt`)
pierwsza odpowiedź sprzedawcy na udostępnionej ofercie — udostępnienie oferty operatora, pierwsza
zmiana lub akceptacja zapytania klienta — i potem nie zmienia się, chyba że przez scalenie
Organizacji. Płatnik, który przestał być kandydatem, jest w tym momencie odrzucany
(`422 RFQ_PAYER_NOT_CANDIDATE`, token `stale`), dopóki operator nie wybierze aktualnego.

**Kto płaci za zamówienie.** Zamówienie złożone z oferty opłaca płatnik, którego wskazuje oferta.
Składanie zamówienia zachowuje tego płatnika i nie proponuje innego, a zamówienie wskazujące innego
płatnika albo żadnego jest odrzucane (`422 QUOTE_PAYER_NOT_USABLE`, token `mismatch`). Gdy wskazany
płatnik nie może teraz zapłacić, zamówienie jest zatrzymane, a strona mówi, co zrobić:

| Token | Kiedy | Co widzi kupujący |
| --- | --- | --- |
| `not_usable` | Płatnik nie ma już użytecznego powiązania z kupującym, jest centralą wskazaną bez powiązania albo `related_payers` jest wyłączony. | Prośbę o kontakt ze sprzedawcą. |
| `not_permitted` | Rola kupującego nie pozwala zamawiać z płatnikiem. | Prośbę o zwrócenie się do osoby, której rola na to pozwala. |
| `choose_in_cart` | Koszyk jest kupowany dla innego płatnika niż w ofercie albo powiązanie jest na warunkach płatnika, a koszyk nie jest dla niego kupowany. | Prośbę o wybór w koszyku, dla kogo kupuje. |

`POST /api/v1/orders/preview-total` podaje to samo wcześniej jako `quotePayer`. Oferta bez płatnika
— sprzed wprowadzenia płatnika w ofertach albo z kilkoma powiązaniami i bez wyboru — zostawia wybór
kupującemu, jak w każdym zamówieniu. Ustalonego płatnika nie można zmienić, więc przy zatrzymanym
zamówieniu dodaj powiązanie płatnika albo utwórz z tej oferty nową, z właściwym płatnikiem.

**Zmiana stron.** `PATCH /api/v1/admin/quote-requests/:id/parties` (`rfqs:handle`, `If-Match`)
przyjmuje `customerAccountId`, `organizationId` i `payerOrganizationId`, co najmniej jedno z nich.
Uruchamia polecenie z hookami `quote_request.change_parties` i zwraca szczegóły oferty panelu.
Oddział zmienia się tylko w nieudostępnionej ofercie i tylko na oddział przypisany do kanału
oferty, za który płatnik oferty też może płacić — szkicu, w którym oddział płaci sam za siebie, nie
można więc przenieść na oddział siostrzany, ten potrzebuje nowej oferty; płatnik — tylko dopóki nie jest ustalony, albo gdy wypełnia pustego; osoba kontaktowa —
dopóki oferta jest otwarta, a w ofercie `Approved` tylko z osoby, która nie jest członkiem
oddziału (konto centrali, konto, które opuściło oddział, lub konto usunięte), na uprawnionego
członka oddziału (aby oddział mógł zamówić). Zmiana osoby kontaktowej w udostępnionej ofercie powiadamia tylko nową
osobę (*oferta przygotowana*); poprzednia nie dostaje nic. Każda odmowa to
`409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, `422 RFQ_PAYER_NOT_CANDIDATE` albo
`409 RFQ_SHARE_CUSTOMER_UNAVAILABLE` z tokenem `details.code`.

**Co widzi każda strona.** Odpowiedzi ze szczegółami zawierają `parties` (oddział, osobę kontaktową
z jej rolą i stanem — `active`, `inactive`, `blocked` albo `left` — płatnika z rodzajem i adresem
oraz `payerFixedAt`) i walutę oferty `currency`. Odpowiedź panelu dodaje `payerChangeable` (`fill`,
`open` albo `none`). Płatnik, którego Organizację usunięto, pozostaje nazwany i oznaczony jako
`deleted`. Klient widzi płatnika dopiero, gdy jest ustalony. Adres płatnika to jego domyślny adres
rozliczeniowy albo jedyny adres, na który pozwala powiązanie płatnika. Lista w panelu filtruje po
`payerOrganizationId`, `customerAccountId` i `currency`, a każdy wiersz podaje płatnika i osobę
kontaktową. Historia w panelu nazywa każdą stronę, którą zmiana zastąpiła i ustawiła; poprzedni
oddział, do którego operator nie ma dostępu, jest pokazany bez nazwy. Historia klienta pokazuje
tylko „zmieniono osobę kontaktową”, bez nazw, i nigdy wypełnienia płatnika.

**Waluta.** Oferta zapisuje walutę (`currency`) przy utworzeniu: domyślną walutę swojego kanału
sprzedaży. Nie jest wyliczana ponownie, a PDF drukuje w niej ceny.

**Konwersja i zamówienie.** Oferta konwertuje się w kanale, w którym ją złożono: do koszyka
kupującego w tym kanale, w jego walucie. Gdy kupujący konwertuje z innego kanału, `checkoutUrl` to
bezwzględny adres kasy pod własnym **Storefront URL** tego kanału (`sales_channels.storefront_url`,
nigdy `STOREFRONT_BASE_URL`). Adres musi być originem `https://` (`http://` tylko poza produkcją)
bez nazwy użytkownika, ścieżki, zapytania i fragmentu; kanał bez takiego adresu zwraca
`409 RFQ_CHANNEL_MISMATCH` i nic nie jest zapisywane. W kanale samego żądania `checkoutUrl`
pozostaje względny. `orders` odmawia złożenia zamówienia z koszyka z oferty z metodą
dostawy w innej walucie (`409 ORDER_CURRENCY_MISMATCH`). Osoba z centrali, która nie jest członkiem
oddziału, nie może konwertować oferty. *Przygotuj koszyk klienta* jest odrzucane dla każdej osoby
kontaktowej, która nie jest członkiem oddziału (konto centrali, konto, które opuściło oddział, lub
konto usunięte): zamawia oddział albo operator najpierw zmienia osobę kontaktową na konto
oddziału.

### Wypełnienie ofert istniejących w chwili aktualizacji {#parties-fill}

Oferty utworzone przed tą funkcją mają oddział i osobę kontaktową (swoją Organizację i konto
klienta), ale nie mają płatnika. Operator wypełnia go raz, po aktualizacji:

```bash
pnpm run cli quote_requests parties-fill            # próba: wypisuje każdą ofertę i jej płatnika
pnpm run cli quote_requests parties-fill --apply    # zapis
```

Próba niczego nie zapisuje. `--apply` nadaje każdej ofercie z pustym płatnikiem dzisiejsze
ustawienie domyślne oddziału przez polecenie `quote_request.fill_parties`: aktorem jest system,
każda oferta dostaje jeden wpis historii *Ustawiono płatnika*, nikt nie jest powiadamiany. Oddział
z kilkoma powiązaniami płatników zostaje pusty; operator wybiera płatnika w ofercie. Każda oferta
pozostawiona bez płatnika jest wypisana z powodem (kilka powiązań płatników, oddział już nie
istnieje, płatnika ustawiono w międzyczasie). Oferta, której nie udało się wypełnić, jest wypisana
z kodem błędu, pozostałe są wypełniane, a polecenie kończy się kodem `1`; uruchom je ponownie, aby
ponowić próbę. Kolejne uruchomienie nie zmienia niczego, co już wypełniono.

## Uzgodnione ceny

Zapytanie ofertowe staje się zamówieniem wyłącznie po cenach jednostkowych uzgodnionych przez
sprzedawcę. Uzgodnioną cenę jednostkową pozycji ustawia operator — zmieniając zapytanie
(`PATCH /api/v1/admin/quote-requests/:id`) albo tworząc je w imieniu klienta — a do tego czasu
pozostaje ona pusta. Pusta uzgodniona cena nigdy nie jest odczytywana jako liczba: nic nie zastępuje
jej zerem, ceną oczekiwaną przez klienta ani ceną z cennika.

Zależą od niej trzy operacje, a każda odpowiada `409`, gdy reguła nie jest spełniona:

| Operacja | Odmowa, gdy | Kod |
| --- | --- | --- |
| `accept-revision` | Sprzedawca nie złożył oferty, którą można zaakceptować: zapytanie nie ma statusu `Created from admin` i nie czeka na akceptację przez klienta wersji przygotowanej przez sprzedawcę. | `RFQ_NOT_QUOTED` |
| `accept-revision` | Oferta sprzedawcy pozostawia pozycję bez uzgodnionej ceny jednostkowej. | `QUOTE_INCOMPLETE` |
| `approve` (administrator) | Którakolwiek pozycja nie ma uzgodnionej ceny jednostkowej. | `QUOTE_INCOMPLETE` |
| `convert-to-order` | Którakolwiek pozycja nie ma uzgodnionej ceny jednostkowej. | `QUOTE_INCOMPLETE` |
| `share` (administrator) | Którakolwiek pozycja nie ma uzgodnionej ceny jednostkowej (`details.code` `share`, z wymienionymi pozycjami). | `QUOTE_INCOMPLETE` |

W praktyce oznacza to, że:

- Operator, który chce zatwierdzić zapytanie w postaci złożonej przez klienta, najpierw wycenia
  każdą pozycję, a dopiero potem zatwierdza. Nie ma skrótu „zatwierdź po cenie z cennika”.
- Reguły dotyczą **braku** ceny. Uzgodniona cena jednostkowa równa dokładnie `0`, wpisana przez
  operatora — pozycja z bezpłatną próbką — jest uzgodnioną ceną jak każda inna, a takie zapytanie
  można zaakceptować, zatwierdzić i zamówić.
- **Cena jednostkowa ma do czterech miejsc po przecinku.** Uzgodnioną lub oczekiwaną cenę
  jednostkową można wpisać jako `0.0125`; piąte miejsce jest odrzucane kodem
  `400 UNIT_PRICE_PRECISION_EXCEEDED` (*Cena jednostkowa może mieć najwyżej cztery miejsca po
  przecinku.*), nigdy zaokrąglane. Cena jest zapisywana tak, jak ją wpisano (`numeric(14,4)`),
  trafia do koszyka i zamówienia bez zaokrąglenia, a zaokrąglana jest tylko wartość pozycji — cena
  jednostkowa × ilość — raz, do dwóch miejsc: 0,0125 za 10 000 sztuk to 125,00. Ekrany i PDF
  pokazują cenę jednostkową z jej znaczącymi miejscami, do czterech.
- **Wszystkie ceny zapytania są w jednej walucie: domyślnej walucie kanału sprzedaży, w którym
  zapytanie złożono.** Jest ustalana raz, przy tworzeniu zapytania — przez klienta albo przez
  operatora w jego imieniu — a każdy późniejszy zapis pozycji (edycja szkicu, wersja sprzedawcy,
  ponowne złożenie) ją zachowuje, więc jedno zapytanie nigdy nie łączy walut. Każda pozycja
  zapisuje ją jako `lineCurrency`. Ponowne złożenie kopiuje pozycje zapytania źródłowego wraz
  z cenami, więc zachowuje ich walutę także wtedy, gdy składa się je w kanale o innej domyślnej
  walucie: zmiana waluty zmieniłaby znaczenie tych cen. Zapytanie bez kanału, złożone zanim zapytania go zapisywały,
  jest w PLN. Zapytania utworzone przed tą regułą pozostają w walucie, w której je zapisano (PLN),
  niezależnie od waluty ich kanału.
- Operator może **utworzyć** ofertę z pozycjami, które jeszcze nie mają ceny, i dokończyć ją
  później: pozostaje ona nieudostępniona, a jej udostępnienie jest odrzucane, dopóki każda pozycja
  nie ma ceny. Zapytanie złożone przez klienta podlega powyższym regułom bez zmian.
- `reject-revision` pozostaje bez zmian: klient nadal może wycofać zapytanie, na które sprzedawca
  jeszcze nie odpowiedział.
- Zapytania, które otrzymało status `Approved` z niewycenioną pozycją, zanim te reguły zaczęły
  obowiązywać, nie da się zamienić na zamówienie. Jego pozycji nie można już edytować, więc
  rozwiązaniem jest `resubmit`, które tworzy nowe zapytanie do wyceny przez sprzedawcę.

## Wariant pozycji {#line-variant}

Produkt sprzedawany w wariantach wycenia się jako jeden z nich, aby zamówienie utworzone z oferty
mówiło, co wysłać. Pozycja zachowuje nazwę wariantu (`variantLabel`, na przykład
`Kolor: Czerwony · Rozmiar: M`), zapisaną, gdy wariant trafia do pozycji, w języku, w którym
zachowana jest nazwa produktu.

- **Zapytanie klienta** wskazuje wariant w każdej takiej pozycji. Pozycja bez wariantu jest odrzucana
  z kodem `422 PRODUCT_VARIANT_REQUIRED`, a pozycja z wariantem usuniętym albo należącym do innego
  produktu z kodem `422 PRODUCT_VARIANT_NOT_FOUND`.
- **Pozycję operatora** można zapisać bez wariantu, tak jak można ją zapisać bez ceny. Udostępnienie
  oferty, jej zatwierdzenie i przygotowanie koszyka klienta są wtedy odrzucane z kodem
  `409 QUOTE_LINE_VARIANT_MISSING`, który wymienia te pozycje.
- **Ekran szczegółów oznacza taką pozycję** jako *Brak wariantu* i proponuje **Ustal wariant**.
  Działa to w ofercie o statusie `Pending`, `Created from admin` albo `Approved`, także
  udostępnionej: zmienia się tylko wariant. Uzgodniona cena, ilość, status i rewizja pozostają,
  a klient nie musi akceptować oferty ponownie. Zmiana jest zapisywana w audycie jako
  `quote_request.complete_line_variant` i widać ją w Historii, także u klienta. Pozycja, której
  wariant nadal można zamówić, odpowiada `409 QUOTE_LINE_HAS_VARIANT`: inny wariant to zmiana oferty
  i przechodzi przez *Modyfikację*.
- **Klient** z ofertą, w której jest taka pozycja — udostępnioną lub zaakceptowaną przed
  wprowadzeniem tej reguły albo z wariantem usuniętym później — czyta, że sprzedawca musi uzupełnić
  ofertę, i do tego czasu nie może jej zamówić (`409 QUOTE_AWAITING_SELLER`). Gdy ustalono ostatni
  brakujący wariant, dostaje jedną wiadomość: e-mailem (`quote_request_customer_variant_completed`),
  w centrum powiadomień i jako push. Koszyk wypełniony wcześniej z tej oferty zachowuje pozycję bez wariantu; klient
  składa zamówienie z oferty jeszcze raz.
- **Razem z wariantem można przesunąć termin ważności**, bo klient czekał na sprzedawcę. Okno
  pokazuje termin i proponuje nowy, gdy obecny minął albo zostało do niego mniej niż tydzień:
  domyślną ważność sklepu, a bez niej 14 dni od dziś. Operator potwierdza go, zmienia albo usuwa.
  W API jest to opcjonalne `expiresInDays` (od 1 do 3650, liczone od teraz). Termin można przesunąć
  tylko na późniejszy (inaczej `400 VALIDATION_FAILED`), oferta bez terminu go nie dostaje, a klient
  nie akceptuje jej ponownie. Zmiana jest w audycie, w Historii i w wiadomości. Oferty, której termin
  minął i nie został przesunięty, nadal nie można zamówić, więc nikt nie dostaje wtedy wiadomości.
  Oferta o statusie `Expired` odpowiada `410 RFQ_EXPIRED`: klient składa zapytanie ponownie. Wysłany
  wcześniej PDF zachowuje stary termin; wyślij go jeszcze raz, jeśli klient go potrzebuje.

Obie odpowiedzi ze szczegółami zawierają `awaitingSeller` przy ofercie i `needsVariant` przy każdej
pozycji.

## Termin ważności

Operator może nadać ofercie termin — *Ważna przez N dni* przy rewizji zapytania lub przy tworzeniu
go w imieniu klienta (`expiresInDays`, liczba całkowita od 0 do 3650, zapisywane jako `expiresAt`).
**0 dni oznacza brak terminu** przy każdym zapisie — przy nowej ofercie, przy ofercie
nieudostępnionej i przy rewizji oferty już udostępnionej — podobnie jak `null`. Rewizja z 0 dni
usuwa termin, a klient nadal może zaakceptować ofertę; aby zamknąć ofertę, anuluj ją. (Wcześniejsze
wydania odczytywały 0 dni przy rewizji jako „wygasa natychmiast”). Pominięcie `expiresInDays` działa
inaczej: rewizja zachowuje bieżący termin — tak działa puste pole na zakładce Modyfikacja oferty
udostępnionej — a nowa oferta dostaje domyślną wartość sklepu. Na zakładce Modyfikacja oferty
nieudostępnionej wyczyszczenie pola wysyła `null` i usuwa jej liczbę dni.

- **W ofercie utworzonej przez operatora dni liczą się od udostępnienia**, a nie od utworzenia.
  Nieudostępniona oferta przechowuje liczbę dni, a udostępnienie zapisuje datę: chwilę udostępnienia
  plus te dni. Oferta przygotowywana przez miesiąc nadal daje klientowi pełny okres.
- **Nowa oferta startuje z domyślną wartością sklepu**, ustawieniem
  `quote_requests.default_validity_days` (zob. *Ustawienia*). Ekran *Utwórz zapytanie ofertowe*
  wpisuje ją w pole, a operator może ją zmienić lub wyczyścić dla danej oferty. Zmiana ustawienia
  nie zmienia ofert już utworzonych. Domyślnie wynosi 0: bez terminu.
- **Przy rewizji oferty udostępnionej** albo zapytania klienta dni liczą się od rewizji, jak
  dotąd.

Obie strony widzą *ważna do
&lt;data&gt;*, a ta data jest **ostatnią chwilą, w której można złożyć zamówienie po uzgodnionych
cenach**, a nie tylko ostatnią chwilą na przygotowanie koszyka. Bez terminu uzgodnione ceny nie
mają daty końcowej.

| Kiedy | Po terminie | Kod |
| --- | --- | --- |
| Kupujący akceptuje ofertę (`accept-revision`) | Odmowa | `410 RFQ_EXPIRED` |
| Kupujący zamienia zaakceptowaną ofertę na koszyk (`convert-to-order`) | Odmowa | `410 QUOTE_VALIDITY_ENDED` |
| Zamówienie jest składane z tego koszyka | Odmowa | `410 QUOTE_VALIDITY_ENDED` |

**Koszyk jest sprawdzany ponownie przy składaniu zamówienia.** Każda pozycja koszyka wypełniona
przez `convert-to-order` pamięta ofertę, z której pochodzi jej uzgodniona cena. Gdy zamówienie jest
składane z tego koszyka — w kasie sklepu albo dowolną inną ścieżką, która składa zamówienie
z koszyka kupującego — każda pozycja wciąż wyceniona według uzgodnienia (wciąż w uzgodnionej ilości) jest
sprawdzana względem tej oferty w jej *obecnym* stanie. Koszyka zamienionego w ostatnim dniu
ważności nie da się więc następnego dnia zamówić po uzgodnionych cenach: potrzebna jest nowa
oferta. Odmowa niczego nie zmienia — koszyk zostaje taki, jakim zostawił go kupujący, a oferta
pozostaje `Approved`.

`details.code` odmowy mówi, dlaczego, a kupujący czyta dla każdego przypadku zdanie w swoim
języku:

| `details.code` | Znaczenie |
| --- | --- |
| `lapsed` | Termin ważności oferty upłynął. |
| `withdrawn` | Oferta już nie obowiązuje: sprzedawca otworzył ją ponownie nową rewizją, została anulowana lub wygasła, albo już nie istnieje. |
| `unavailable` | Moduł zapytań ofertowych jest wyłączony, więc nic nie może potwierdzić uzgodnionych cen. |

Kasa sklepu zadaje to samo pytanie, zanim kupujący naciśnie *Złóż zamówienie*: podgląd sumy
zamówienia (`POST /api/v1/orders/preview-total`) zwraca `quoteCommitmentRefusal` z jedną z trzech
wartości albo `null`, a kasa pokazuje komunikat i wyłącza przycisk. Przy ofercie, która straciła
ważność lub już nie obowiązuje, komunikat prowadzi do zapytań ofertowych kupującego, gdzie prosi on
o nową ofertę.

Co nadal da się zamówić:

- **Pozycję, której ilość zmieniono z uzgodnionej.** Jest wyceniana z cennika jak każda pozycja
  koszyka, więc nie korzysta z niczego, co uzgodnił sprzedawca, i termin oferty jej nie dotyczy.
- **Koszyk bez pozycji z oferty.** Kupujący zawsze może zamówić resztę po aktualnych cenach.
- **Drugi koszyk tej samej oferty po zamówieniu pierwszego** (dwie osoby z organizacji, które
  obie ją zamieniły). Oferta ma wtedy status `Completed`; drugie zamówienie nie wskazuje oferty,
  a dopóki termin ważności nie upłynął, jego pozycje zachowują uzgodnione ceny.

## Cena referencyjna

Każda pozycja zapytania ofertowego ma **cenę referencyjną**: tyle, ile klient zapytania zapłaciłby
za ten produkt, wariant i ilość w zwykłym zamówieniu. Z nią sprzedawca porównuje propozycję
klienta.

- **Netto, za jednostkę podstawową.** To cena jednostkowa netto jednej sztuki podstawowej —
  jednostki, w której liczona jest ilość każdej pozycji — bez względu na jednostkę opakowania
  wybraną przez klienta. To cena, którą cenniki naliczają temu klientowi za produkt, wariant i
  ilość pozycji — cena bazowa, cena katalogowa dla wszystkich w kanale, cena organizacji lub grupy
  klientów klienta oraz cena promocyjna, gdy jest niższa (zob. stronę modułu `price_lists`) — w
  walucie zapytania, jeśli ją wskazuje, a w przeciwnym razie w domyślnej walucie kanału.
- **Ustalana na serwerze, dla właściciela zapytania, w kanale sprzedaży zapytania.** Właścicielem
  jest konto klienta, które złożyło zapytanie, i jego organizacja — także wtedy, gdy administrator
  organizacji edytuje szkic współpracownika. Cena przysłana przez klienta nigdy nie jest używana:
  nieznany klucz w treści żądania klienta jest pomijany.
- **Zapisywana w chwili zapytania.** Jest zapisywana przy każdym zapisie po stronie klienta —
  formularz w storefroncie, koszyk zamieniony na zapytanie, edycja szkicu, ponowne złożenie, szybkie
  zamówienie, lista zakupowa i zamówienie skopiowane do zapytania — i zostaje na cały czas życia
  zapytania; rewizja sprzedawcy jej nie zmienia. Edycja szkicu zachowuje zapisaną cenę
  niezmienionej pozycji, a dla zmienionej lub nowej ustala ją ponownie. Gdy ceny nie da się ustalić,
  pozycja nie zapisuje żadnej, a zapytanie i tak zostaje przyjęte.
- **Koszyk jest własnym punktem odniesienia.** Zapytanie utworzone z koszyka zapisuje cenę
  jednostkową każdej pozycji koszyka jako cenę referencyjną tej pozycji. **Nie** zapisuje jej jako
  propozycji klienta: takie pozycje nie mają proponowanej ceny.

Dla programistów: zapisywana cena referencyjna jest ustalana przez port `buyerLinePricePort` modułu
`price_lists` (`BuyerLinePricePort.resolveForBuyer` w `@endora-commerce/contracts`), który wycenia
wszystkie pozycje zapytania partiami, tą samą wyceną co koszyk; port nie sprawdza uprawnień, więc ten
moduł przekazuje właściciela zapytania, którego już autoryzował. *Bieżąca cena* na ekranach panelu
administracyjnego pochodzi z `POST /api/v1/admin/price-books/resolve`, chronionego uprawnieniem
`price_lists:read`.

Ekran szczegółów w panelu administracyjnym pokazuje dla każdej pozycji cenę referencyjną,
proponowaną przez klienta cenę jednostkową, różnicę między nimi jako kwotę ze znakiem i jako
procent ceny referencyjnej (dwa miejsca po przecinku) oraz uzgodnioną cenę jednostkową. Zakładka
zmiany pokazuje to samo obok pola uzgodnionej ceny, z różnicą wpisywanej ceny liczoną na bieżąco.
Pozycja bez zapisanej ceny referencyjnej — złożona, zanim ceny referencyjne były zapisywane,
dodana przez sprzedawcę albo należąca do zapytania utworzonego przez administratora — pokazuje
zamiast niej **bieżącą** cenę klienta w kanale zapytania, oznaczoną jako *cena bieżąca*, a nie
*cena z dnia zapytania*. Gdy różnicy nie da się policzyć — brak ceny, cena referencyjna w innej
walucie niż pozycja albo cena referencyjna równa `0` — ekran pokazuje `—`. Pusta uzgodniona cena
jest wstępnie wypełniana tą samą ceną właściwą dla klienta, a nie ceną, którą w storefroncie
widziałby sam administrator.

Cena referencyjna, propozycja klienta i `salesChannelId` zapytania są wyłącznie w odpowiedziach
**panelu administracyjnego**; API klienta ich nie zawiera.

Odbiorcy `quoteRequestReadPort.listItems` — eksporty i konektory — znajdują zapisaną cenę w
`referenceUnitPrice` i `referenceCurrency` (oba `null`, gdy żadnej nie zapisano). Pozycja
zamieniona z koszyka ma `desiredUnitPrice = null`; cenę z koszyka należy czytać z
`referenceUnitPrice`.

**Sumy.** Cena referencyjna nigdy nie zastępuje brakującej wartości w sumie. `totalAtCustomerPrice`
na liście klienta ma wartość `null` — wyświetlaną jako `—` — chyba że propozycję ma **każda**
pozycja; zapytanie zamienione z koszyka nie ma więc tej sumy, dopóki nie zostanie wycenione. Lista
w panelu administracyjnym zawiera te same dwie sumy, a jej suma w cenach klienta przetrwa rewizje
sprzedawcy, bo rewizja zachowuje propozycję każdej pozycji.

**Kwota zapytania ofertowego** to jedna wartość, którą wylicza ten moduł i którą tak samo pokazują
lista w panelu administracyjnym, zapytania ofertowe powiązane z szansą sprzedażową w CRM i powiązane
dokumenty projektu. Każda pozycja liczy się jako ilość × jej uzgodniona cena jednostkowa, a dopóki
jej nie ma — cena jednostkowa, o którą prosił klient. Wartość każdej pozycji jest zaokrąglana
połówkowo w górę do dwóch miejsc, a wartości pozycji są sumowane. Pozycja bez żadnej z tych cen nic
nie dodaje. Kwota jest netto, w walucie pierwszej pozycji. Pozycja po rewizji, której klient nie
wycenił, liczy się według propozycji przeniesionej z ostatniej edycji szkicu przez klienta, dopóki
sprzedawca nie ustali uzgodnionej ceny.

| Pozycje | Wyświetlane |
| --- | --- |
| każda pozycja ma uzgodnioną cenę | kwota |
| część pozycji ma uzgodnioną cenę | kwota z oznaczeniem **Częściowo uzgodnione** |
| żadna pozycja nie ma uzgodnionej ceny, co najmniej jedna ma cenę, o którą prosił klient | kwota z oznaczeniem **Jeszcze nieuzgodnione** |
| żadna pozycja nie ma żadnej ceny albo zapytanie nie ma pozycji | `—` |

Lista w panelu administracyjnym podaje w każdym wierszu `amount` (`null`, gdy żadna pozycja nie ma
ceny) i `agreement` (`agreed`, `partial` albo `none`). Inne moduły odczytują obie wartości przez
`quoteRequestReadPort.amountOf(id)`, które zwraca `{ amount, currency, agreement }` albo `null` dla
zapytania, którego wywołujący nie widzi.

Każdy wiersz listy w panelu administracyjnym podaje też `statusName`, czyli nazwę statusu w języku
odpowiedzi obok kodu `status`, a inne moduły nazywają status przez
`quoteRequestReadPort.statusName(status, language)` — tymi samymi słowami, których używa
wyszukiwanie globalne, więc żaden moduł nie trzyma ich kopii. (Zamiast *Utworzone przez
admina* wyszukiwanie globalne pokazuje stan udostępnienia, a lista w panelu administracyjnym stan
opisany w sekcji [Lista w panelu: status i pochodzenie](#admin-list-status-origin); `statusName`
pozostaje nazwą zapisanego statusu.)

## Historia

`GET /api/v1/admin/quote-requests/:id/history` — i zakładka Historia na ekranie szczegółów w
panelu administracyjnym — zamienia zapisane zdarzenia zapytania w czytelne wpisy, po polsku i po
angielsku:

- **Jeden wpis na decyzję.** Zapisy, które należą do siebie, są łączone: akceptacja klienta i
  zatwierdzenie, odrzucenie przez klienta i anulowanie, notatka administratora i zatwierdzenie oraz
  pary systemowe zapisywane przy utworzeniu zapytania, ponownym złożeniu i utworzeniu w imieniu
  klienta.
- **Kto to zrobił.** Każdy wpis wskazuje osobę, która działała, a nie autora zapytania:
  administratora imieniem, nazwiskiem i rolą, użytkownika klienta imieniem, nazwiskiem i adresem
  e-mail, a wygaśnięcie i zakończenie przez zamówienie jako *System*. Wykonawca, którego nie da się
  już ustalić, jest pokazywany jako nieznany użytkownik z zapisaną rolą, a reszta historii nadal
  się wyświetla. Nazwiska pojawiają się wyłącznie w panelu administracyjnym; API klienta nie
  ujawnia więcej niż wcześniej.
- **Co się zmieniło.** Zmiana wymienia, względem poprzedniej rewizji: dodane pozycje (z ilością i
  uzgodnioną ceną) i usunięte, ilość, uzgodnioną cenę, cenę proponowaną przez klienta, notatkę
  pozycji, notatkę nagłówka i termin ważności — każdą jako stara → nowa wartość. Pozycje są
  nazywane produktem i wariantem. Zmiany jednostki opakowania i pól niestandardowych nie są
  wymieniane. Wymieniane są też zmiany grup pozycji — *dodano grupę*, *usunięto grupę*, *zmieniono
  nazwę grupy* (z → na), pozycja *przeniesiona* z jednej grupy do innej (*Bez grupy* oznacza brak
  grupy) oraz *zmieniono kolejność pozycji*, gdy pozycje lub grupy jedynie przestawiono — zob.
  *Grupy pozycji*. Rewizja bez wymienionej zmiany brzmi *oferta wysłana ponownie bez zmian*. Powód lub
  notatka podane przy anulowaniu, odrzuceniu albo zatwierdzeniu są pokazywane.
- **Udostępnienie.** Udostępnienie to jeden wpis, *Udostępniono klientowi*, wskazujący
  administratora, który udostępnił ofertę, z doręczeniami powiadomienia *oferta przygotowana* pod
  nim. Zmiana liczby dni nieudostępnionej oferty jest wymieniana jako *Ważność po udostępnieniu*,
  stara → nowa wartość (*bez terminu*, gdy jej brak). Historia oferty udostępnionej przez operatora
  widziana przez klienta zaczyna się od tego wpisu: to, co działo się wcześniej, widać tylko w
  panelu administracyjnym. Zob. *Oferty nieudostępnione i udostępnianie*.
- **Wartości nieprzeniesione z szansy sprzedażowej.** Gdy zapytanie utworzone z szansy
  sprzedażowej nie mogło przyjąć części jej wartości pól niestandardowych (zob. *Pola
  niestandardowe*), historia zawiera jeden wpis autorstwa *System*, *Nie przeniesiono wartości pól
  niestandardowych z szansy sprzedażowej*, który podaje numer szansy i wymienia każde pominięte
  pole — nazwą pola szansy z chwili pominięcia — wraz z powodem. Wpis nie pokazuje żadnej wartości i może go
  przeczytać każdy, kto może otworzyć zapytanie. Jest **widoczny tylko dla administratorów**: widok
  zapytania u klienta nigdy go nie pokazuje. Przeniesione wartości nie mają osobnego wpisu.
- **Kogo powiadomiono.** Pod wpisem, który kogoś powiadomił, wymienione są doręczenia —
  odbiorca, kanał i wynik; zobacz *Powiadomienia*. Tylko w panelu administracyjnym, jak nazwiska.
- **Przypisania.** Każde przypisanie — pojedyncze, zbiorcze albo osoba wskazana przez integrację przy
  wysłaniu zapytania — jest wpisem *Zmieniono osobę przypisaną*: kto miał zapytanie, kto ma je teraz
  (*nikt*, gdy nikt) i kto dokonał zmiany, a gdy zapytanie było jednym z kilku przypisanych razem —
  *W ramach zmiany zbiorczej*. Wpis jest odczytywany z dziennika audytu, a nie zapisywany jako
  zdarzenie zapytania, więc nie liczy się jako aktywność dla wygasania i klient nigdy go nie widzi.
  Pokazywane są także przypisania sprzed powstania tego wpisu. Administrator, który tworzy zapytanie w
  imieniu klienta albo je zatwierdza, anuluje lub zmienia, także zostaje osobą przypisaną; widać to we
  wpisie tej czynności, bez osobnego wpisu *Zmieniono osobę przypisaną*.
- **Ograniczona.** Historia odczytuje **100 najnowszych zdarzeń**. Gdy istnieją starsze, odpowiedź
  zawiera `truncated: true`, a zakładka informuje, że starsze wpisy nie są wyświetlane. Przypisanie
  starsze niż najstarsze pokazane zdarzenie jest pomijane razem z nimi.

Zapytania złożone, zanim ta historia powstała, są opisywane na podstawie już zapisanych danych;
niczego się nie uzupełnia wstecz.

**Wartości są w historii, nie w dzienniku audytu.** Dziennik audytu platformy czyta każdy, kto ma
`audit_log:read`, bez względu na to, które organizacje widzi, dlatego wpisy audytu zapytania
zawierają tylko nazwy i strukturę. Anulowanie zapisuje `hasReason`, nigdy sam powód. Grupowanie
zapisuje liczbę pozycji każdej grupy, nigdy jej nazwę. Wysyłka PDF zapisuje, na ile adresów poszła,
nigdy same adresy. Przygotowanie koszyka klienta zapisuje koszyk i jego wielkość, bez klienta.
Przeniesienie z szansy sprzedażowej wymienia przeniesione pola jako `changedCustomFields`, bez ich
wartości. Wartości zostają w zapytaniu, jego rewizjach i tej historii, czytanej zgodnie z
widocznością samego zapytania.

## Zbiorcze przypisywanie zapytań {#bulk-assign}

`POST /api/v1/admin/quote-requests/bulk/assign` przekazuje zaznaczone zapytania z jednej strony
listy jednej osobie. Wymaga tego samego co pojedyncze przypisanie, czyli `rfqs:handle`.

```json
{ "toAdminUserId": "…", "records": [{ "id": "…", "expectedAdminUserId": "… lub null" }] }
```

`expectedAdminUserId` to osoba przypisana, którą pokazał ekran. Żądanie obejmuje od 1 do 200
zapytań, każde raz. Najpierw sprawdzany jest odbiorca: nieaktywny, usunięty albo bez `rfqs:handle`
oznacza odmowę `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` i nic nie zostaje zapisane. W przeciwnym razie każde
zapytanie jest rozstrzygane osobno, pod blokadą swojego wiersza, a takie, którego nie da się
przenieść, nie zatrzymuje pozostałych:

| Wynik | Kiedy |
| --- | --- |
| `moved` | Zapytanie miała osoba pokazana na ekranie, a teraz ma je odbiorca. Liczy się także zapytanie, którego po przeniesieniu już nie widzisz. |
| `unchanged` | Odbiorca już je ma. Nic nie jest zapisywane. |
| `skipped`, `no_longer_held` | Ma je ktoś inny niż osoba pokazana na ekranie albo zmieniło się w trakcie akcji. |
| `skipped`, `recipient_no_customer_access` | Odbiorca nie ma dostępu do organizacji zapytania. |
| `skipped`, `not_available` | Zapytanie, którego nie widzisz, usunięte i nieznany identyfikator dostają tę samą odpowiedź. |
| `skipped`, `could_not_change` | Nie udało się z innego powodu; spróbuj ponownie. |

Odpowiedź to `{ operationId, counts: { moved, unchanged, skipped }, records: [{ id, outcome, reason? }] }`
i o zapytaniu nie mówi nic poza identyfikatorem podanym w żądaniu.

Każde przeniesione zapytanie ma skutki pojedynczego przypisania: jeden wpis w swojej historii i w
dzienniku audytu, z `operationId` całej akcji, oraz zdarzenie `rfq.assigned.v1`, więc sparowana
szansa sprzedaży podąża za swoim zapytaniem. Twórca zapytania nigdy się nie zmienia. Zamiast jednego
powiadomienia na zapytanie odbiorca dostaje jeden wpis z liczbą, prowadzący do jego własnych
zapytań, a każda zastąpiona osoba jeden wpis z liczbą i nazwiskiem odbiorcy. Osoba wykonująca akcję
nie dostaje niczego, a gdy `admin_notifications` jest wyłączony, nikt nie jest powiadamiany; zapytania
i tak zostają przeniesione.

`quoteRequestCommandPort.reassign` podejmuje tę samą decyzję dla jednego zapytania — dla innego
modułu, który przenosi zapytanie w czyimś imieniu.

## Gdy konto klienta zostaje zanonimizowane {#when-a-customer-is-anonymised}

Anonimizacja konta klienta usuwa też własne teksty klienta z zapytań ofertowych. Zapytanie, jego
pozycje, ceny, statusy i daty zostają.

**Usuwane są:**

- notatka do zapytania i notatki do pozycji, także w każdej rewizji;
- powód, który klient podał, odrzucając ofertę — w zapytaniu i w jego historii;
- kopie tych tekstów w zapytaniach utworzonych na podstawie zapytań klienta: przez ponowne wysłanie
  i w ofertach opartych na innej, także gdy utworzył je współpracownik klienta lub administrator;
- późniejszy tekst w tym samym miejscu, czyli w notatce do zapytania lub do tej samej pozycji, który
  zawiera cały tekst klienta jako osobne słowa, bez względu na autora. Tekst napisany innymi słowami
  zostaje, a tekst klienta krótszy niż 5 znaków znika tylko tam, gdzie jest całą notatką;
- w zapytaniach, których osobą kontaktową jest klient, adresy e-mail we wpisach historii o wysłaniu
  PDF. Znika też adres wpisany przez administratora, bo nie da się go odróżnić od adresu klienta.

**Zostają:**

- teksty współpracowników klienta i administratorów, także w tym samym zapytaniu: tekst należy do
  osoby, której rewizja go wprowadziła. Tekst w starym zapytaniu, którego nie wyjaśnia żadna rewizja,
  uznaje się za tekst osoby kontaktowej, chyba że zapytanie utworzył administrator;
- opisy pozycji, separatory i nazwy grup, które piszą administratorzy;
- informacja, że PDF wysłano, kiedy, kto to zrobił i z jaką wiadomością.

Usunięty tekst wygląda tak, jakby nigdy go nie podano. Zapis z formularza edycji, który administrator
miał wtedy otwarty, jest odrzucany z kodem `409 VERSION_CONFLICT`, więc tekst nie może wrócić.

**Wysłanych już e-maili i plików PDF nie da się cofnąć.** PDF pobrany lub wysłany później powstaje
z obecnej treści zapytania, bez usuniętych tekstów.

Dzieje się to w chwili anonimizacji konta. Codzienne zadanie robi to samo dla kont zanonimizowanych,
zanim ta funkcja powstała, raz dla każdego konta. Dzieje się tak również przy wyłączonym module: wtedy
raz dziennie robi to platforma; zob. *Dane osobowe w wyłączonym module* w dokumentacji cyklu życia
modułów. Dziennik audytu zapisuje na koncie `quote_request.erase_customer_texts` z liczbą zmienionych zapytań, rewizji
i wpisów historii, bez samych tekstów.

## Edycja szkicu przez klienta

Klient może edytować zapytanie w statusie `Pending` przez `PATCH /api/v1/quote-requests/:id` tyle
razy, ile chce, dopóki sprzedawca go nie **zmieni**. Gdy administrator zmienił zapytanie, edycja
jest odrzucana z `409 RFQ_NOT_DRAFT`, a klient składa zapytanie ponownie. Edycje klientów — także
edycja szkicu współpracownika przez administratora organizacji — nigdy nie zamykają szkicu.

- Edycja zachowuje wariant, notatkę i jednostkę opakowania każdej pozycji w postaci przysłanej.
- Endpoint przyjmuje najwyżej **30 edycji na minutę dla jednego zapytania**, liczonych
  osobno dla każdego klienta; kolejne dostają odpowiedź `429 RATE_LIMITED` z nagłówkiem
  `Retry-After`. Żądanie odrzucone przed uwierzytelnieniem nie jest liczone.

Rewizja sprzedawcy (`PATCH /api/v1/admin/quote-requests/:id`) zachowuje wariant, notatkę,
jednostkę opakowania, propozycję klienta i zapisaną cenę referencyjną każdej pozostającej
pozycji, o ile sprzedawca ich nie zmienił. Zapisana cena referencyjna zostaje także wtedy, gdy
sprzedawca zmienia ilość pozycji: rewizja sprzedawcy nigdy nie ustala jej ponownie. Pozycja dodana
przez sprzedawcę ma wybrany przez niego wariant i notatkę, a jednostki opakowania nie ma.

## Grupy pozycji

Operator może podzielić pozycje oferty na **nazwane grupy** — *Parter*, *Piętro*, *Opcje* — tak aby
długa oferta czytała się tak, jak klient myśli o zleceniu. Grupy służą **wyłącznie prezentacji**: nie
zmieniają żadnej ceny, rabatu, ilości ani sumy, a pogrupowana oferta daje dokładnie te same sumy co
te same pozycje bez grup.

**Gdzie.** Zakładka **Modyfikacja** oferty i ekran **Utwórz zapytanie ofertowe**, dopóki pozycje
oferty można edytować — w statusach *Created from admin* i *Pending*. W każdym innym statusie
grupowanie jest pokazywane tylko do odczytu, a zapis, który je przesyła, jest odrzucany jak każda
inna edycja pozycji (`409 RFQ_NOT_QUOTED`). Nie dochodzi żadne nowe uprawnienie: grupowanie wymaga
`rfqs:handle` i dostępu handlowca do organizacji oferty, tak jak edycja jej pozycji.

**Co może zrobić operator.**

- **Dodaj grupę** tworzy grupę i ustawia fokus w polu jej nazwy. Nazwa jest przycinana i ma od 1 do
  120 znaków; dwie grupy mogą mieć tę samą nazwę. Oferta ma najwyżej **50** grup — wtedy *Dodaj
  grupę* jest nieaktywne i mówi dlaczego. Pusta nazwa daje komunikat *Wpisz nazwę grupy.* i blokuje
  zapis.
- **Zmiana nazwy** grupy odbywa się w polu jej nazwy, **usunięcie** — jej przyciskiem usuwania.
  Usunięcie grupy nigdy nie usuwa pozycji: jej pozycje przechodzą, w swojej kolejności, do sekcji
  **Bez grupy**.
- **Przeniesienie pozycji** do innej grupy albo na wybrane miejsce we własnej: przeciągnięciem za
  uchwyt, z klawiatury — fokus na uchwycie, Spacja lub Enter, przesuwanie strzałkami (za ostatnią
  pozycją grupy pozycja wchodzi do następnej sekcji), Spacja lub Enter, aby upuścić, Escape, aby
  anulować — albo menu **Przenieś do grupy** pozycji, które nie wymaga przeciągania. Każde
  przeniesienie jest ogłaszane czytnikom ekranu.
- **Kolejność grup** zmienia się przeciągnięciem, z klawiatury albo przyciskami przesuwania grupy w
  górę i w dół. Sekcja **Bez grupy** jest zawsze ostatnia i nie można jej przesunąć, zmienić jej
  nazwy ani jej usunąć.
- Produkt dodany przyciskiem **Dodaj produkt** danej grupy trafia do tej grupy; każda inna dodana
  pozycja trafia do sekcji *Bez grupy*.
- Grupa opróżniona z pozycji **pozostaje**, dopóki nie zostanie usunięta, i jest pokazywana jako
  puste pole upuszczania (*Przeciągnij tu pozycje lub użyj opcji Przenieś do grupy.*). Puste grupy
  nigdy nie są pokazywane klientowi, drukowane ani przenoszone do zamówienia.
- **Jeden produkt w kilku pozycjach.** Ten sam produkt może być w kilku pozycjach — w różnych
  grupach albo dwa razy w jednej: *5 sztuk w Hali A, 3 w Hali B*. W zakładce *Modyfikacja* przycisk
  **Podziel pozycję** (obok *Przenieś do grupy*, przy pozycji o ilości 2 lub większej) pyta o ilość
  do przeniesienia na nową pozycję (od 1 do ilości pozycji minus 1) i o grupę nowej pozycji —
  domyślnie tę samą — po czym dodaje pozycję tego samego produktu, wariantu, jednostki opakowania,
  uzgodnionej ceny i propozycji klienta, zmniejszając pierwotną. Na ekranie tworzenia zapytania
  produkt, który już jest w zapytaniu, można po prostu dodać ponownie.

**Podsumowania.** Każda sekcja pokazuje liczbę pozycji oraz wartość netto, VAT i brutto — według tej
samej zasady, której używają sumy oferty — a tam, gdzie ekran pokazuje ceny katalogowe, także rabat
względem ceny katalogowej. Są przeliczane przy każdej edycji i przeniesieniu pozycji. Ekran
tworzenia nie pokazuje VAT, więc jego sekcje pokazują liczbę pozycji i wartość netto.

**Która stawka VAT.** Oferta przechowuje ceny netto, a nie stawkę VAT. Dopóki nie stanie się
zamówieniem, każda pozycja pokazuje stawkę, którą zamówienie złożone teraz naliczyłoby za jej
produkt według reguł podatkowych, które mogą się różnić między typami produktów. Status VAT i kraj są
tymi płatnika, którego oferta pokazuje: jego status VAT i kraj adresu, który oferta dla niego
drukuje, a bez adresu kraj jego rejestracji. Gdy płaci kupujący albo oferta nie pokazuje płatnika, są
to status VAT i kraj rejestracji kupującego. Zapytanie klienta nie pokazuje płatnika przed pierwszą
odpowiedzią, więc do tego czasu jego VAT jest VAT-em kupującego, także w panelu. Pozycja dodana podczas edycji ma stawkę dopiero po zapisaniu zmiany;
do tego czasu jej sekcja pokazuje tylko wartość netto. Gdy stała się zamówieniem, pokazuje stawki zapisane w pozycjach
tego zamówienia, także wtedy, gdy status VAT albo reguła podatkowa zmieni się później: w widoku
szczegółów i na liście, u kupującego i u administratora, oraz w pliku PDF. Jeżeli pozycje mają
kilka stawek, szczegóły pokazują osobny wiersz VAT dla każdej z nich. Gdy całe zamówienie ma jedną
stawkę, oferta pokazuje ją także przy produkcie, którego w zamówieniu już nie ma. Jeżeli stawek nie
da się odczytać — zamówienie nie ma już pozycji, produktu z oferty nie ma w zamówieniu z kilkoma
stawkami albo moduł zamówień jest wyłączony — oferta pokazuje kwoty netto bez VAT. W API mówi o tym pole `taxRateStatus`: `single`
(`taxRate` dotyczy każdej pozycji), `mixed` (`taxRate` wynosi `0`, a stawkę ma każda pozycja) albo
`unknown` (wszystkie stawki wynoszą `0` i żadna nie jest prawdziwą stawką). VAT zamówienia zależy od
adresu rozliczeniowego wybranego przy składaniu zamówienia i od płatnika, o czym strona klienta, szczegóły w panelu i wbudowany układ
PDF informują pod sumami.

**Zapis.** Grupowanie zapisuje ten sam przycisk, który zapisuje pozycje — **Zapisz rewizję** albo
przycisk tworzenia — w tym samym zapisie, z tym samym sprawdzeniem współbieżności, i jest ono
utrwalane we wpisie audytu tego zapisu (`quote_request.modify` albo
`quote_request.create_on_behalf`, z liczbą pozycji każdej grupy przed zmianą i po niej; nazwy są w
rewizjach, nie w dzienniku audytu).
**Zapis, który zmienia tylko grupowanie, jest rewizją jak każda inna**: klient dostaje powiadomienie
i prośbę o jej akceptację. Zakładka **Historia** wymienia zmiany grupowania w każdej rewizji (zob.
*Historia*).

**Co widzi klient.** Oferta w storefroncie pokazuje każdą grupę, która ma pozycję, jako sekcję z
nagłówkiem, w kolejności, z jej pozycjami i podsumowaniem, a następnie pozycje bez grupy pod
nagłówkiem **Pozostałe pozycje**; oferta bez grup wygląda dokładnie tak jak wcześniej. Klient nie
może tworzyć, zmieniać nazw, usuwać ani przestawiać grup, a żadne żądanie klienta nie przyjmuje
grupowania. Porównanie z ostatnią rewizją, którą klient widział, mówi w jednym wpisie, że *zmieniono
układ pozycji*, i nie wymienia niczego więcej. Każda pozycja jest porównywana z własną: przy
produkcie w kilku pozycjach wpis wymienia grupę pozycji, której dotyczy — *Śruba (Hala B): ilość 3 →
2* — i tak samo robi *Historia* w panelu administracyjnym. Akceptacja i odrzucenie rewizji działają jak
wcześniej: grupowanie nigdy nie jest powodem odmowy akceptacji.

**Co zachowuje grupę pozycji.** Edycja szkicu przez klienta zachowuje w grupie każdą pozycję, którą
zachowuje. Klient API, który zapisuje pozycje oferty bez przesłania `groups`, zachowuje w grupie
każdą zachowaną pozycję, a nowe pozycje umieszcza w sekcji *Bez grupy*. Pozycja bez identyfikatora
jest dopasowywana do zapisanej pozycji tego samego produktu najpierw według grupy, potem według
ilości, a dopiero potem według kolejności — dlatego usunięcie jednej z dwóch pozycji produktu
zostawia drugą w jej grupie. **Ponowne złożenie** zaczyna
się bez grup: to nowe zapytanie, wycenione na nowo, które handlowiec grupuje ponownie. **Zamiana w
zamówienie** wypełnia koszyk w kolejności oferty, a zamówienie złożone z tego koszyka zachowuje grupy
— zob. stronę modułu zamówień, a o tym, gdzie trafia połączona pozycja, sekcję
[Łączenie pozycji jednego produktu](#consolidating-lines).

**PDF** drukuje grupy — zob. *PDF oferty*.

**API.** `PATCH /api/v1/admin/quote-requests/:id` i `POST /api/v1/admin/quote-requests` przyjmują
opcjonalną listę `groups` — całe grupowanie, w kolejności wyświetlania, każda grupa jako
`{ key, id?, name }` (`id` zachowuje istniejącą grupę, grupa bez niego jest tworzona, a zapisana
grupa pominięta na liście jest usuwana) — oraz dla każdej pozycji opcjonalny `groupKey` (`null` =
bez grupy); pozycje przesyła się w kolejności wyświetlania. `groups` bez `items` daje odpowiedź
`400`; `id`, które nie jest grupą tej oferty, daje `422 VALIDATION_FAILED`. Nowa pozycja wydzielona
z zapisanej ma `splitFromId` (identyfikator zapisanej pozycji): zachowuje wtedy jej jednostkę
opakowania, propozycję klienta, uwagę i cenę referencyjną; `splitFromId`, które nie wskazuje pozycji
tej oferty, jest pomijane. Każda odpowiedź zawiera
`itemGroups` (`{ id, name, position }`) oraz dla każdej pozycji `groupId` i `position`, z pozycjami
w kolejności wyświetlania — odpowiedź dla administratora wymienia także puste grupy, odpowiedź dla
klienta tylko grupy, które mają pozycję. Publikowany port odczytu `quoteRequestReadPort.listItems`
zwraca `group` i `position` każdej pozycji, w kolejności wyświetlania.

## Opisy pozycji i separatory {#line-descriptions-and-separators}

Handlowiec może dodać do pozycji oferty **opis** — specyfikację pozycji dla klienta, odrębną od
uwagi, którą do pozycji wpisał klient — oraz wstawić między pozycje **separatory**: belki z
tytułem, np. *Parter* albo *Wariant B*, które dzielą długą ofertę, nie będąc pozycją. Separator
nie ma ceny, ilości ani wartości, więc nie wchodzi do żadnej sumy, rabatu ani sprawdzenia przy
udostępnianiu. Dopóki nie powstaną ekrany edycji w panelu administracyjnym, oba ustawia się przez API
administracyjne — tworzenie w imieniu klienta (`POST /api/v1/admin/quote-requests`) albo modyfikację
(`PATCH /api/v1/admin/quote-requests/:id`), zob. *API* poniżej.

- **Opis.** Zwykły tekst, przycięty, do 2 000 znaków; pusty oznacza brak opisu. Pozycja
  wydzielona z innej (`splitFromId`) przejmuje jej opis, chyba że treść żądania podaje własny.
  Pozycja przesłana bez tego klucza zachowuje zapisany opis.
- **Separator.** Tytuł od 1 do 120 znaków (przycięty), umieszczony przed pozycją o numerze
  `lineIndex` w sekcji swojej grupy (`groupKey`, `null` dla pozycji bez grupy) albo po ostatniej
  pozycji sekcji, gdy `lineIndex` równa się liczbie jej pozycji. Oferta mieści najwyżej **100**
  separatorów. Usunięcie grupy przenosi jej separatory na koniec pozycji bez grupy.

**Zapis.** Oba zapisują się razem z pozycjami, w tym samym zapisie co grupy; zapis, który zmienia
tylko je, jest rewizją jak każda inna. Wpis audytu podaje, ile było separatorów i opisanych
pozycji przed i po zmianie (`separatorCount`, `lineDescriptionCount`), nigdy ich treści; rewizje
i zakładka *Historia* nazywają każdą zmianę — *zmieniono opis* (stary → nowy), *dodano*,
*usunięto*, *zmieniono nazwę* i *przeniesiono do innej grupy* separatora, a zmianę kolejności
jako *zmieniono kolejność*.

**Co widzi klient.** Oferta w sklepie pokazuje opis pod pozycją, po uwadze klienta, z etykietą
*Opis od sprzedawcy*, a separator jako belkę w jego miejscu — w ofercie z grupami i bez nich. Separator w
grupie bez żadnej pozycji jest ukryty razem z tą grupą. Klient nie może zmienić żadnego z nich:
żądanie klienta z `lineDescription` lub `separators` niczego nie zapisuje, a edycja szkicu przez
klienta zachowuje opis każdej pozycji i przypina separatory do pozycji, które zostają. **PDF**
drukuje oba — zob. *PDF oferty*. Konwersja do zamówienia nie przenosi żadnego z nich.

**API.** `POST /api/v1/admin/quote-requests` i `PATCH /api/v1/admin/quote-requests/:id`
przyjmują przy pozycji opcjonalne `lineDescription` (`null` czyści opis) oraz opcjonalną listę
`separators` — cały zestaw, każdy `{ id?, title, groupKey, lineIndex }` (`id` zachowuje zapisany
separator, bez niego powstaje nowy, zapisany pominięty jest usuwany). Bez `separators` zapisane
separatory zostają i podążają za swoimi pozycjami. W poprawce bez `groups` `groupKey` separatora może
wskazać zapisaną grupę jej identyfikatorem, natomiast `groupKey` pozycji musi wskazywać grupę
zadeklarowaną w `groups` treści żądania. `separators` bez `items` daje `400`; tak samo
`lineIndex` poza sekcją, `groupKey` niewskazujący żadnej grupy i `id`, które nie jest
separatorem tej oferty — każdy pod własną ścieżką `separators.<i>.<klucz>`. Każda odpowiedź
podaje przy pozycji `lineDescription`, a na najwyższym poziomie `separators` (`{ id, title,
groupId, lineIndex, ordinal }`); odpowiedź dla klienta pomija separatory grupy bez pozycji.

## Katalog pozycji {#line-catalogue}

To, co identyfikuje pozycję oferty dla opiekuna handlowego — **kod produktu** (wariantu, a gdy
go brak — produktu), **miniatura** (główny obraz produktu: miniatura z galerii, w jej braku obraz
bazowy, w jego braku pierwszy obraz), **komórki atrybutów** wybranych w
`quote_requests.line_attribute_columns` oraz **rodzaj** pozycji (jej opcja atrybutu
`quote_requests.kind_attribute`) — jest odczytywane na bieżąco z katalogu i nigdy nie jest
zapisywane w ofercie. Odpowiadają na to dwie ścieżki administracyjne; **żaden ekran panelu
jeszcze z nich nie korzysta**.

- `GET /api/v1/admin/quote-requests/:id/line-catalog` (`rfqs:read` albo `rfqs:handle`) — pozycje zapisanej oferty.
  Oferta jest wczytywana według tej samej reguły zasięgu co jej szczegóły, więc oferta spoza
  zasięgu administratora daje `404`, tak samo jak nieznana. Uprawnienie do katalogu nie jest
  potrzebne: każdy administrator, który może otworzyć ofertę, widzi, co identyfikuje jej pozycje.
- `POST /api/v1/admin/quote-requests/line-catalog` (`rfqs:handle` **oraz** `catalog:read`) —
  pozycje jeszcze niezapisane: `{ salesChannelId?, lines: [{ productId, variantId }] }`, od 1 do
  200 pozycji, `variantId` równe `null` dla produktu bez wariantu; nieznany klucz daje `400`.
  Uprawnienia są sprawdzane przed treścią żądania, więc niepoprawna treść bez `catalog:read`
  daje `403`.

Obie odpowiadają `{ columns, kind, entries }`. `columns` to skonfigurowane atrybuty, które
nadal istnieją, w wybranej kolejności, z etykietami w języku administratora. `kind` to atrybut
rodzaju wraz z opcjami albo `null`, gdy żaden nie jest wybrany, został usunięty lub nie jest już
atrybutem jednokrotnego wyboru. `entries` ma klucze `<productId>:<variantId lub ->`
(identyfikatory małymi literami) i podaje dla każdej pozycji `exists`, `sku`, `thumbnailUrl`,
`values` (dla każdej kolumny wartość jako tekst w języku administratora: opcje przez etykietę,
kilka wartości rozdzielonych `, `, tak/nie; `null`, gdy brak) oraz `kindValue` (`null`, gdy
produkt pozycji nie ma bieżącej opcji atrybutu rodzaju). Miniatura jest ustalana w kanale
sprzedaży oferty (`GET`) albo w `salesChannelId` z treści żądania (`POST`), a w ich braku w
kanale domyślnym.

**Widoczność.** Przy włączonym module *Reguły widoczności produktów* obie ścieżki zwracają tylko
to, co administrator może zobaczyć: pozycja, której nie mógłby dodać do oferty — produkt spoza
jego kategorii widoczności, wariant spoza niej, nawet gdy produkt jest widoczny dzięki innemu
wariantowi, oraz każda pozycja dla roli bez kategorii — dostaje **neutralny wpis**
`{ exists: false, sku: null, thumbnailUrl: null, values: {}, kindValue: null }`, dokładnie taki
jak produkt nieznany, usunięty lub zarchiwizowany, więc odpowiedź nigdy ich nie rozróżnia.
`columns` i `kind` nie są zawężane. Przy wyłączonym module nic nie jest zawężane; gdy moduł jest
włączony, a jego reguł nie da się odczytać, obie ścieżki odpowiadają `5xx` zamiast odpowiedzi
bez filtra.

**Liczba pozycji.** `POST` przyjmuje najwyżej 200 pozycji. `GET` odpowiada dla każdej pozycji
oferty — przez żadną ścieżkę zapisu nie może ich być więcej niż 1000 — i czyta katalog raz na
żądanie, niezależnie od liczby pozycji.

## Podpowiedzi akcesoriów {#accessory-suggestions}

**Akcesoria** produktu są ustalane w katalogu (lista *Akcesoria* na karcie powiązań w edytorze
produktu; strona *Powiązania produktów* modułu Katalog). To dane administracyjne: klienci nigdy
ich nie widzą. Dla produktów, które opiekun dodaje do oferty, API panelu zwraca ich akcesoria przez
jedną ścieżkę; **żaden ekran panelu jeszcze z niej nie korzysta**.

- `POST /api/v1/admin/quote-requests/accessory-suggestions` (`rfqs:handle` **oraz**
  `catalog:read`) z `{ productIds }`, od 1 do 200 identyfikatorów produktów; nieznany klucz daje
  `400`. Uprawnienia są sprawdzane przed treścią żądania, więc niepoprawna treść bez
  `catalog:read` daje `403`.
- Odpowiedź to `{ suggestions: [{ product: { id, sku, name, slug }, suggestedBy }] }`: każde
  akcesorium raz, z produktami z żądania, które je wskazują (`suggestedBy`, w kolejności
  żądania), uporządkowane według miejsca pierwszego wskazującego produktu w `productIds`, a potem
  według pozycji akcesorium na liście tego produktu. Pusta lista oznacza, że nie ma czego
  podpowiedzieć.
- Akcesoria nieaktywne, zarchiwizowane i usunięte są pomijane. Podawane są tylko akcesoria
  produktów z żądania: akcesoria akcesoriów już nie (jeden poziom).
- Nic nie jest zapisywane ani audytowane; o tym, co dodać, decyduje opiekun.

**Widoczność.** Przy włączonym module *Reguły widoczności produktów* produkt z żądania, którego
administrator nie mógłby dodać do oferty, niczego nie podpowiada i nigdy nie pojawia się w
`suggestedBy`, a akcesorium, którego nie mógłby dodać, jest pomijane — to samo sprawdzenie co w
katalogu pozycji. Przy wyłączonym module nic nie jest zawężane; gdy moduł jest włączony, a jego
reguł nie da się odczytać, ścieżka odpowiada `5xx`.

## Minimalne ilości zamówienia i jednostki opakowania

Zapytania ofertowe stosują minimalne ilości zamówienia z katalogu — minimum produktu w sztukach i
minimum każdej jednostki opakowania w jednostkach, liczone ze wszystkich pozycji produktu w
zapytaniu (oba definiuje strona modułu Catalog). **Reguła zależy od tego, kto zapisuje, a nie od
trasy.**

**Jednostki opakowania wskazuje się identyfikatorem.** Pozycja klienta (utworzenie, edycja szkicu,
koszyk → zapytanie ofertowe) może nieść `packagingUnitId`. Musi to być bieżąca jednostka produktu
z tej pozycji; serwer zapisuje jej nazwę i base quantity z katalogu i ignoruje nazwę ani base
quantity przesłane w pozycji. Pozycja, która przesyła nazwę jednostki i base quantity bez
identyfikatora, jest przyjmowana tylko wtedy, gdy oba pasują do jednej z jednostek produktu.
Wszystko inne jest odrzucane w całości z kodem `422 PACKAGING_UNIT_MISMATCH`, bez zapisu;
`details.lines[]` podaje `index` i `reason` każdej błędnej pozycji. Każdy błąd identyfikatora —
nieznany, usunięty albo jednostka innego produktu — ma ten sam powód, `unknown_unit`, więc
odpowiedź nie zdradza niczego o innych produktach; nazwa dostaje `name_unknown` albo
`base_quantity_mismatch`. Odrzucana jest też edycja szkicu, która odsyła pozycję z zapisaną nazwą
jednostki niepasującą już do żadnej jednostki w katalogu. `packagingUnitId` jest zwracane w
odczycie dla panelu i dla klienta, a rewizja administratora zachowuje je na pozycjach, które
zostawia.

**Zapis klienta poniżej minimum jest odrzucany.** Utworzenie (`POST /api/v1/quote-requests` —
bezpośrednio, z koszyka, z szybkiego zamówienia, z listy zakupów albo przez sklonowanie jednego z
jego zamówień), edycja szkicu (`PATCH /api/v1/quote-requests/:id`) i ponowne złożenie
(`POST /api/v1/quote-requests/:id/resubmit`) odpowiadają kodem
`422 PRODUCT_BELOW_MINIMUM_QUANTITY` albo `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` z
`details.lines[]` dla każdej odrzuconej pozycji i niczego nie zapisują; zdanie i nazwy produktów są
w języku odpowiedzi (z nagłówka `Accept-Language` żądania, z uwzględnieniem wag q, a w przeciwnym
razie w domyślnym języku kanału). Kolejność sprawdzeń:
najpierw produkt, którego klient nie widzi albo którego kanał nie publikuje, jest odrzucany jako
nieznany, więc nic o nim nie zostaje ujawnione; potem jednostka opakowania, potem minima —
wszystko, zanim zostanie wyznaczona jakakolwiek cena referencyjna.

- **Edycja szkicu.** Pozycja, której klient nie zmienił — ten sam produkt, wariant, jednostka
  opakowania i ilość co w zapisanej pozycji — nie jest odrzucana, nawet poniżej minimum; jej sztuki
  nadal liczą się do łącznej ilości produktu, gdy sprawdzana jest inna pozycja tego produktu.
  Pozycja wskazuje jednostkę opakowania jej identyfikatorem, więc jednostka, której nazwę zmieniono
  w katalogu po zapisaniu pozycji, nadal jest tą samą jednostką, a pozycja pozostaje niezmieniona
  (i zachowuje zapisaną cenę referencyjną).
- **Ponowne złożenie** jest oceniane jak nowe zapytanie, bez zwolnienia, w sztukach (nie przenosi
  jednostki opakowania). Zapytanie, którego produkt już nie istnieje, jest odrzucane z kodem `404`.
- **Akceptacja albo odrzucenie rewizji** nigdy nie jest odrzucane z powodu minimów.

**Zapis administratora nigdy nie jest odrzucany z powodu minimum.** Utworzenie w imieniu klienta,
**Modyfikacja** (łącznie z wynegocjowanymi ilościami), sklonowanie zamówienia do zapytania
ofertowego z panelu i zbudowanie zapytania ofertowego z szybkiego zamówienia w panelu zapisują
pozycje poniżej minimum. Odczyt w panelu (`GET /api/v1/admin/quote-requests/:id`) daje każdej takiej
pozycji `minimumWarning` (`{ kind, minimum, packagingUnitName? }`), ocenione na bieżących pozycjach
zapytania, a ekran zapytania ofertowego pokazuje je jako plakietkę *Poniżej minimum* na pozycji, na
zakładkach **Przegląd** i **Modyfikacja**. Ostrzeżenie informuje i niczego nie blokuje; nigdy nie
trafia do odczytu klienta. Klonowanie do zapytania i budowanie z szybkiego zamówienia w panelu
nadal sprawdzają jednostkę opakowania.

**Zamówienie zaakceptowanego zapytania zachowuje jego ilości.** `convert-to-order` wypełnia koszyk
uzgodnionymi ilościami bez sprawdzania minimów; w koszyku każda pozycja wypełniona z zapytania jest
zwolniona, dopóki jej ilość równa się ilości z zapytania, a checkout honoruje to tylko wtedy, gdy
to zapytanie jest nadal ważne (strony modułów Carts i Orders). Gdy ten moduł jest wyłączony, nic
nie może potwierdzić zapytania, więc taki koszyk traci zwolnienia przy checkoucie.

Migracja `20261018T122118_quote_requests_item_packaging_unit_id.ts` dodaje
`quote_request_items.packaging_unit_id` (dopuszcza `null`, bez klucza obcego — nazwa i base
quantity jednostki pozostają skopiowane w pozycji).

## Blokada negocjacji cen

Administrator decyduje, czy klient może **proponować ceny** w zapytaniu ofertowym:

- **W organizacji** (`/organizations/:id`) — *Członkowie mogą proponować ceny*: dozwolone
  (domyślnie) albo niedozwolone, dla każdego konta klienta organizacji.
- **Na koncie klienta** (`/customers/:id`) — nadpisanie: *jak organizacja* (domyślnie),
  *dozwolone* albo *niedozwolone*. Ekran pokazuje wynikową wartość i to, czy pochodzi z
  nadpisania, czy z organizacji.

Obowiązująca wartość konta to jego nadpisanie, jeśli jest ustawione, w przeciwnym razie wartość
organizacji, a w ostateczności *dozwolone*. Nie ma wartości domyślnej dla całej platformy ani dla
kanału: wartość obowiązuje w każdym kanale sprzedaży, a dwóch członków jednej organizacji może mieć
różne wartości.

**Co spotyka zablokowanego klienta.**

- Szkic w storefroncie ukrywa pole proponowanej ceny i pokazuje cenę jednostkową z katalogu, tylko
  do odczytu, tam gdzie jest znana, z informacją, że zapytanie wyceni dział sprzedaży. Ceny wpisane
  wcześniej przez klienta zostają w szkicu w przeglądarce, ale nigdy nie są wysyłane. Storefront
  poznaje wartość z `GET /api/v1/quote-requests/price-negotiation`, który zwraca obowiązującą
  wartość zalogowanego klienta i nic więcej; jeśli ten odczyt się nie powiedzie, strona pokazuje
  pole — wyświetlanie działa w trybie otwartym.
- **Gwarancją jest API.** Utworzenie lub edycja szkicu przez klienta, w której pozycje mają
  proponowaną cenę — także `0` — jest odrzucana z `422 RFQ_PRICE_PROPOSAL_NOT_ALLOWED`, z
  przetłumaczonym komunikatem, i nic nie zostaje zapisane.
  O blokadzie decyduje to samo żądanie, które zapisuje zapytanie, i nigdy nie przepuszcza ono
  propozycji w razie wątpliwości: jeśli wartości właściciela nie da się odczytać, żądanie z
  propozycją kończy się błędem i niczego nie zapisuje, a żądanie bez propozycji nie potrzebuje
  blokady i przechodzi.
- Zamiana koszyka na zapytanie i ponowne złożenie nadal działają: nie niosą propozycji.

**Blokada wiąże właściciela zapytania, a nie osobę, która działa.** Przy utworzeniu i ponownym
złożeniu właścicielem jest działający klient; przy edycji szkicu przez administratora organizacji
— współpracownik, do którego szkic należy. Zablokowany administrator organizacji może więc
proponować ceny w szkicu niezablokowanego współpracownika, a niezablokowany nie może w szkicu
zablokowanego.

Blokada nie dotyczy strony sprzedawcy — tworzenia, zmiany i zatwierdzania przez administratora ani
uzgodnionej ceny — i nie zmienia propozycji już zapisanych. Jest odczytywana przy każdym żądaniu,
bez pamięci podręcznej, więc zmiana obowiązuje od następnego żądania.

**Kto ją widzi i zmienia.** Obie kontrolki to panele na ekranach organizacji i klienta, widoczne
dla ról z `customers:read`; zmiana wartości wymaga `customers:manage`, a bez niego kontrolka panelu
jest nieaktywna. Panele nie mają własnego zapisu: wybór wartości czeka na zapis, a
zapisuje go jeden przycisk Zapisz ekranu, po własnych zmianach organizacji lub klienta. Opuszczenie
strony z niezapisaną wartością wymaga potwierdzenia. Na ekranie klienta wiersz „Obowiązuje: …” jest
ukryty, gdy zmiana czeka na zapis, bo opisuje zapisaną wartość. Rola, która ma `customers:manage`, ale **nie** ma `customers:read`, nie widzi
panelu. Opiekun handlowy sięga tylko do organizacji, które może widzieć; każdy inny identyfikator
dostaje `404`. Organizacja bez przypisanego opiekuna handlowego jest widoczna dla każdego opiekuna
(zob. *Model widoczności*), więc każdy opiekun może zmienić jej blokadę — a od zgłoszenia #305 także
nadpisania kont jej klientów: konta podlegają tej samej regule co ich organizacja. Każda zmiana jest audytowanym zapisem, który zapisuje administratora, organizację
lub konto oraz starą i nową wartość.

**Moduł wyłączony.** Gdy ten moduł jest wyłączony, panele, cztery endpointy administracyjne, odczyt
w storefroncie i egzekwowanie znikają; zapisane wartości zostają i znów obowiązują po ponownym
włączeniu modułu.

## Dostęp tylko do odczytu {#read-only-access}

Zapytania ofertowe w panelu otwierają dwa kody uprawnień:

- **Podgląd zapytań ofertowych** (`rfqs:read`) — lista zapytań ofertowych, strona zapytania, jego
  historia, kafelek oczekujących ofert na pulpicie i zapytania ofertowe w wyszukiwaniu globalnym.
  Rola, która ma tylko ten kod, widzi każde zapytanie, na które pozwala jej widoczność organizacji,
  a każda kontrolka zapisu na tych stronach jest ukryta albo wyłączona: nie ma **Nowego zapytania
  ofertowego**, zapisywania ani usuwania zapisanych widoków (udostępnione widoki można wybrać
  i zastosować), akcji Zatwierdź, Udostępnij, Przygotuj koszyk, Anuluj, Modyfikuj,
  eksportu ani wysyłki PDF, zmiany stron oferty, oferty bazowej ani wartości pól niestandardowych, ani
  nowego terminu dla oferty po terminie. Edytor ról podpowiada obok niego `price_lists:read`
  i `customers:read`: strona zapytania odczytuje pierwszym bieżące ceny, a filtry listy drugim
  klientów. Bez nich te części zostają puste; reszta działa.
- **Obsługa zapytań ofertowych** (`rfqs:handle`) — wszystko powyżej oraz każda akcja, która zmienia
  zapytanie ofertowe, ekran **Nowe zapytanie ofertowe** i PDF oferty. Rola z tym kodem nie potrzebuje
  `rfqs:read`.

Pozycja **Otwórz skrzynkę zapytań** w palecie poleceń jest dostępna dla roli z `rfqs:read` albo
`rfqs:handle`, tak jak pozycja w menu bocznym i wyszukiwanie globalne.

`platform_admin` ma oba. **Istniejące role utworzone przez operatora nie dostają `rfqs:read`
automatycznie**: rola tylko do odczytu utworzona, zanim ten kod powstał, nadal nie otworzy zapytań
ofertowych, a otwarcie zapytania z bezpośredniego linku pokazuje komunikat, że rola nie ma
uprawnienia, z nazwą każdego uprawnienia, które otwiera ten ekran, w tym **Podgląd zapytań
ofertowych**. Aby dać
takiej roli dostęp do odczytu, otwórz **Dostęp → Role**, edytuj rolę i zaznacz
**Podgląd zapytań ofertowych**.

W API każda trasa `GET` tego modułu w panelu przyjmuje dowolny z tych kodów, poza czterema, które
zostają przy `rfqs:handle`: `GET /api/v1/admin/quote-requests/:id/pdf`, która wydaje ofertę jako
plik i zapamiętuje szablon, o który ją poproszono, oraz trzema, które obsługują wyłącznie ekran
**Nowe zapytanie ofertowe** — `GET /api/v1/admin/quote-requests/create-defaults`,
`…/party-candidates` i `…/branch-search`. Każda trasa, która coś zmienia, zostaje przy
`rfqs:handle`. Trasa, która wymaga też kodu innego modułu (`catalog:read` w katalogu pozycji dla
pozycji niezapisanych i w podpowiedziach akcesoriów), nadal go wymaga.

## Model widoczności

Opiekun handlowy to administrator platformy z rolą `sales_representative`. Regułę widoczności
skupia w jednym miejscu predykat
`SalesRepAssignmentService.canSeeOrganization(adminUserId, organizationId)`:

1. Każda rola poza `sales_representative` (`platform_admin` albo rola niestandardowa
   z uprawnieniem `rfqs:read` albo `rfqs:handle`) → widzi każdą organizację (zgłoszenie #957).
2. Rola `sales_representative` widzi organizację wtedy i tylko wtedy, gdy łączy ich wiersz w
   `organization_sales_rep_assignments` LUB organizacja nie ma w tej tabeli żadnych wierszy
   (reguła zastępcza dla organizacji bez opiekuna — taką organizację widzi każdy opiekun handlowy).
   Z uprawnieniem `organizations:rollup` rozstrzyga zamiast tego najbliższa organizacja w łańcuchu
   „ona sama i jej organizacje nadrzędne”, która ma jakikolwiek wiersz.

To jedna reguła na wszystkich ekranach (zgłoszenie #305): filtr tenanta, pod którym działa każdy
odczyt zapytań ofertowych w panelu, jest właśnie tą regułą — każda organizacja oprócz prowadzonych
przez innego opiekuna — więc lista, szczegóły, historia i wyszukiwarka panelu są zgodne, a zapytania
organizacji nieprzypisanej każdy opiekun widzi na liście i może otworzyć.

Opiekun handlowy, który wskaże zapytanie ofertowe organizacji, której nie może widzieć, dostaje ten
sam `404` co dla nieistniejącego identyfikatora, na każdym endpoincie administracyjnym zapytań
ofertowych — szczegółach, historii i każdej akcji. (We wcześniejszych wersjach część z nich
odpowiadała `403`, co zdradzało, że zapytanie istnieje).

### Kto widzi zapytanie ofertowe {#who-sees-a-quote-request}

Ustawienie *Kto widzi zapytanie ofertowe* (`quote_requests.visibility`) dodaje drugi warunek dla
administratorów:

- **Każdy administrator** (`everyone`, wartość domyślna) — nic się nie zmienia: obowiązuje tylko
  powyższa reguła.
- **Tylko własne** (`own`) — administrator widzi zapytanie tylko wtedy, gdy je utworzył, jest ono do
  niego przypisane albo sam jest przypisany do jego organizacji.

Uprawnienie *Wgląd we wszystkie zapytania ofertowe niezależnie od widoczności* (`rfqs:see_all`)
znosi to ograniczenie dla roli; `platform_admin` je ma. Ani ono, ani ustawienie nigdy nie poszerza
zbioru organizacji opiekuna handlowego.

Ukryte zapytanie odpowiada tak, jakby nie istniało: `404` w szczegółach, historii, PDF i każdej
akcji; nie ma go też na liście i w jej sumach, w wyszukiwarce panelu, na liście zapytań klienta
w panelu ani w licznikach otwartych zapytań. Inne moduły czytają przez `quoteRequestReadPort`, który
stosuje tę samą regułę do pytającego administratora: projekt, szansa sprzedaży lub wzmianka pokazuje
powiązane zapytanie jako niedostępne. Wyliczana wartość szansy nadal je uwzględnia, bo ta kwota jest
taka sama dla wszystkich. Klientów, zadań w tle i kluczy API ustawienie nie dotyczy.

Gdy szanse sprzedaży podążają za ofertami, szansa z ukrytym zapytaniem nie pokazuje jego numeru ani
odnośnika do niego, a powiązania z ukrytym zapytaniem nie można zmienić ani usunąć. To, co zapisała
sama szansa, widzi nadal każdy, kto ją czyta: jej wartość, pola własne oraz automatyczny tytuł, który
zawiera numer zapytania.

Zanim wybierzesz **Tylko własne**, nadaj `rfqs:see_all` roli, która obsługuje nowe zapytania.
W przeciwnym razie zapytanie klienta z organizacji bez przypisanego administratora zobaczą
(i dostaną o nim powiadomienie) tylko administratorzy platformy. Administrator, który przypisze
zapytanie komuś innemu, może przestać je widzieć.

Administrator, który podszywa się pod klienta, widzi to, co ten klient, a więc także udostępnione
zapytania, które ustawienie przed nim ukrywa. Nie nadawaj `customers:impersonate` roli, która ma
widzieć tylko własne zapytania.

### Co widzą członkowie organizacji

Członek, który ma w swojej organizacji rolę *Administrator*, widzi każde zapytanie ofertowe tej
organizacji, a nie tylko własne — na liście, w szczegółach i w każdej akcji, która wskazuje
zapytanie. Każdy inny członek widzi tylko własne; zapytanie współpracownika odpowiada `404`. Reguła
czyta rolę, którą członek ma, nigdy dawnej kolumny `role`, i żadne uprawnienie organizacyjne jej nie
poszerza: rola niestandardowa z każdym kodem nadal widzi tylko własne zapytania. (Gdy pojawi się
wewnętrzna akceptacja zapytań ofertowych, ta widoczność przejdzie na osobne uprawnienie).

`RfqCustomerPort.listForCustomer` — z którego `customers` czyta własną listę kupującego i listę
jednego klienta w panelu administracyjnym — zawsze zwraca zapytania wysłane przez to konto, bez
względu na jego rolę, i nigdy oferty nieudostępnionej.

### Aktualne i zamknięte zapytania {#customer-sections}

Lista zapytań ofertowych w sklepie ma dwie sekcje, każdą pod własnym adresem i z liczbą zapytań:
*Aktualne* pod `/quote-requests`, od których lista się otwiera, i *Zamknięte* pod
`/quote-requests/closed`. *Zamknięte* obejmują każde zapytanie *Anulowane*, *Wygasłe* i *Zastąpione*,
które klient może zobaczyć, zamknięte przed aktualizacją lub po niej; każdy inny status, także
*Zrealizowane*, jest aktualny. To, kto może otworzyć zamknięte zapytanie i wysłać je ponownie, się nie
zmienia, a każdy link do niego nadal działa.

`GET /api/v1/quote-requests?section=current` lub `?section=closed` zwraca zapytania tej sekcji w
kolejności listy oraz `counts: { current, closed }`, liczone według tej samej reguły co wiersze. Bez
`section` odpowiedź jest taka jak dotąd: każde widoczne zapytanie, także zamknięte, bez `counts`. Każda
inna wartość daje `400 VALIDATION_FAILED`.

**Aktualizacja.** Po aktualizacji lista zapytań w sklepie zyskuje sekcję *Zamknięte*, a zapytania
zamknięte wcześniej od razu do niej trafiają. Nie trzeba niczego uruchamiać.

## Uprawnienia organizacyjne

`quote_requests` deklaruje jedno uprawnienie organizacyjne — kod, który administrator organizacji
nadaje roli na ekranach ról w sklepie (zob. moduł `organizations`):

| Kod | Etykieta | Rola Członek ma je domyślnie | Chroni |
| --- | --- | --- | --- |
| `quote_requests.create` | Tworzenie zapytań ofertowych | tak | `POST /api/v1/quote-requests` i `POST /api/v1/quote-requests/:id/resubmit`; moduły, które tworzą zapytanie ofertowe w imieniu kupującego — z koszyka, z listy zakupowej, z szybkiego zamówienia — także je sprawdzają |

`POST /api/v1/quote-requests/:id/convert-to-order` wypełnia koszyk kupującego, więc chroni go
uprawnienie `carts.create` modułu `carts`.

Członek, którego rola nie ma tego kodu, dostaje odmowę `403 ORGANIZATION_PERMISSION_REQUIRED` z
nazwą uprawnienia, zanim treść żądania zostanie zwalidowana i zanim zapytanie zostanie odszukane.
Anonimowy gość nadal dostaje `401`. Gdy `quote_requests` jest wyłączony, jego kod znika z katalogu
uprawnień i z efektywnych uprawnień każdego członka; zapisane nadanie w roli zostaje i znów działa
po ponownym włączeniu modułu.

W storefroncie członek bez `quote_requests.create` nie widzi przycisku dodawania do zapytania na stronie
produktu ani na kartach produktów, ani *Zamień na zapytanie ofertowe* w koszyku. Szkic zapytania
ofertowego można nadal przejrzeć, ale przycisk wysyłania jest nieaktywny, a obok widnieje powód:
*„Twoja rola nie pozwala wysyłać zapytań ofertowych.”* Na stronie zapytania ofertowego ponowne
wysłanie jest dostępne tylko z `quote_requests.create`, a złożenie zamówienia z zaakceptowanego
zapytania — tylko z `carts.create`.

## Pola niestandardowe

Zapytania ofertowe przyjmują pola niestandardowe, definiowane na ekranie **Pola niestandardowe**.
Pola te podążają za tym modułem: gdy `quote_requests` jest wyłączony, nie są tam wyświetlane, nie
można ich tworzyć ani edytować i nie zwraca ich API definicji; pola, ich opcje i zapisane wartości
są zachowane i wracają bez zmian po ponownym włączeniu modułu.

**Na ekranie tworzenia zapytania ofertowego** operator z uprawnieniem `custom_fields:read` wypełnia
pola niestandardowe zapytania, wysyłane jako `customFieldValues` w `POST /api/v1/admin/quote-requests`.
Są sprawdzane według reguł administratora, zanim zapytanie dostanie numer i cokolwiek zostanie
zapisane, a każde pole zapytania oznaczone jako `required` jest wymagane także wtedy, gdy żądanie nie
wysyła żadnych wartości; odmowa to `422 CUSTOM_FIELD_VALUE_INVALID` (wpisy `details` `{ path, issue }`),
pokazywana przy wskazanym polu, i nic nie powstaje. Wpis audytu `quote_request.create_on_behalf`
podaje zapisane klucze (`changedCustomFields`), nigdy wartości. Zgłoszenie składane przez samego
kupującego się nie zmienia.

### Wartości przenoszone do zapytania i z niego

Pole zapytania ofertowego może przekazywać swoją wartość dalej, a pole szansy sprzedażowej — do
zapytania ofertowego; ustawia się to dla każdego pola opcją **Przenoś wartość do: …** na ekranie
**Pola niestandardowe**, którego strona opisuje reguły (ten sam klucz, zgodny typ i opcje, zasada
widoczności). Wypełniane jest tylko puste pole i tylko raz:

- **Do zamówienia** złożonego z zaakceptowanego zapytania, przy składaniu — zob. stronę modułu
  zamówień.
- **Do szansy sprzedażowej**, którą moduł CRM otwiera dla zapytania albo do której dołącza
  zamówienie złożone z zapytania — zob. stronę modułu CRM.
- **Z szansy sprzedażowej** do zapytania, które administrator tworzy przyciskiem **Utwórz zapytanie
  ofertowe** na karcie *Powiązania* szansy. Wartości trafiają do zapytania, gdy moduł CRM powiąże je
  z szansą, w zmianie przypisanej **systemowi** (`quote_request.custom_fields.carry` w dzienniku
  audytu); utworzenie zapytania pozostaje przypisane administratorowi. Wartość, której nie da się
  przenieść, jest pomijana i wymieniana w *Historii* zapytania (zob. *Historia*), a zapytanie i tak
  powstaje. Zapytanie powiązane z szansą ręcznie nie otrzymuje niczego, podobnie jak zapytanie,
  które klient utworzył jako kopię zamówienia.

  **Wersja zmienia się tuż po utworzeniu.** Przeniesienie, które wypełnia pole, jest zmianą
  zapytania jak każda inna i podnosi jego `version`, a następuje tuż po tym, jak żądanie utworzenia
  odpowiedziało. Klient, który edytuje nowe zapytanie z wersją zwróconą w odpowiedzi na utworzenie,
  dostaje więc `409 VERSION_CONFLICT`, gdy wartości zostały już przeniesione: odczytaj zapytanie
  ponownie i wyślij wersję, którą zwraca teraz. Przeniesienie, które niczego nie wypełnia, nie
  zmienia wersji. Na czas odczytu i zapisu przeniesienie blokuje wiersz zapytania, więc nigdy nie
  nadpisuje edycji administratora wykonanej w tej samej chwili.

Gdy ten moduł jest wyłączony, nic nie jest przenoszone do zapytania ofertowego ani z niego i nic nie
jest odtwarzane po jego powrocie. Dla integratorów: zapisane zdarzenie ma typ
`custom-field-carry-skipped`; w `GET /api/v1/admin/quote-requests/:id/history` jest to wpis o
`kind` `custom_field_carry_skipped`, którego `customFieldCarry` zawiera `source` (`entityType:
"opportunity"`, `recordId`, `reference`) i `skipped` (`key`, `reason`, `label`).

### Filtry pól niestandardowych na liście

Pole zapytania ofertowego z włączoną opcją **Używaj jako filtra listy** jest dostępne jako filtr na
liście zapytań ofertowych, opisany w twoim języku: tekst, który zawiera, zakres liczb lub dat, tak
lub nie albo jedna lub więcej opcji. Zapytanie bez wartości tego pola nigdy nie pasuje. Filtr
stosuje serwer, więc zawęża całą listę — sumę i każdą stronę — a nie tylko już wczytane zapytania;
status, wyszukiwanie, sortowanie i stronicowanie działają obok niego. Każdy filtr jest pokazany jako
usuwalna etykieta, zapisuje się w adresie strony i w zapisanych widokach, a jego zmiana wraca do
pierwszej strony listy.

Jeśli adres zawiera filtr, który nie jest już dostępny, lista mówi o tym, podając nazwę pola, i
oferuje **Usuń ten filtr**. Zapisany widok z takim filtrem pomija go przy wczytaniu, z komunikatem,
który go nazywa. Wywołujący API przesyłają filtry jako `customFieldFilters` w
`GET /api/v1/admin/quote-requests`, a dostępne pola odczytują z
`GET /api/v1/admin/quote-requests/custom-field-filters` (`rfqs:read` albo `rfqs:handle`). Odwrócony zakres (`min` większe niż `max`, `from` późniejsze niż `to`) lub operator niepasujący do typu pola daje `400` `VALIDATION_FAILED`.

## Zapisane widoki

Zapisany widok to nazwane ustawienie listy zapytań ofertowych — jej filtrów, sortowania i kolumn —
które administrator może ponownie zastosować jednym wyborem.

### Korzystanie z zapisanych widoków

Na pasku narzędzi listy zapytań ofertowych jest lista wyboru **Zapisane widoki**, której pierwsza
pozycja to **— Wybierz widok —**, a obok niej dwa przyciski: **Zapisz widok** i **Usuń widok**.

- **Co zapamiętuje widok.** Siedem rzeczy: zakres **Widoczność**, organizację, wybrane statusy,
  wyszukiwany tekst, filtry pól niestandardowych, sortowanie i widoczne kolumny. Wybranie widoku
  zastępuje wszystkie siedem wartościami z widoku, odrzuca to, co zmieniono i nie zapisano, i wraca
  na pierwszą stronę. Status lub kolumna, których lista już nie zna, są pomijane; filtr pola
  niestandardowego, który nie jest już dostępny, jest pomijany z komunikatem, który go nazywa;
  widok bez kolumn pokazuje kolumny domyślne; widok bez poprawnego zakresu otwiera się w twoim
  domyślnym zakresie.
- **Widok nigdy nie poszerza tego, co widzisz.** Przechowuje wartości filtrów, nigdy wyniki. Po
  wczytaniu widoku lista jest odczytywana z *twoimi* uprawnieniami i *twoimi* organizacjami,
  niezależnie od tego, kto widok zapisał. *Moje organizacje* oznacza organizacje przypisane do
  ciebie, administratora, który wczytuje widok — a nie do tego, kto go zapisał — oraz zapytania
  innych organizacji, które sam utworzyłeś albo które są przypisane do ciebie, a *Wszystkie*
  nadal pokazuje tylko to, co wolno ci widzieć. Organizacja jest zapisana jako identyfikator:
  jeśli jest poza twoim zasięgiem, jej nazwa nie jest pokazywana, a lista jest po prostu pusta.
- **Zapisywanie.** **Zapisz widok** otwiera jedno okno z polem **Nazwa** i polem wyboru
  **Udostępnij wszystkim administratorom, którzy mają dostęp do tej listy**. Pole wyboru jest na
  początku odznaczone, więc nowy widok jest prywatny, dopóki go nie zaznaczysz. Nazwa jest
  wymagana, spacje na początku i na końcu są usuwane, a jej długość to najwyżej 160 znaków.
  Problemy są pokazywane przy polu i nic nie zostaje wysłane, dopóki ich nie poprawisz; odmowa
  serwera jest pokazywana w oknie, które pozostaje otwarte z wpisanymi danymi.
- **Prywatny czy udostępniony.** Widok prywatny widzisz tylko ty. Widok udostępniony widzi każdy
  administrator, który ma dostęp do listy zapytań ofertowych, z dopiskiem **(udostępniony)** po nazwie. Lista
  wyboru nie pokazuje, kto zapisał udostępniony widok.
- **Jedna nazwa na administratora.** Nie możesz mieć na tej liście dwóch widoków, których nazwy
  różnią się tylko wielkością liter albo spacjami na początku lub końcu. Okno odpowiada
  **Masz już widok o tej nazwie.**, zanim cokolwiek wyśle, a serwer także odrzuca taką nazwę.
  Litery ze znakami diakrytycznymi są innymi literami: *Łódź* i *Lodz* to dwie różne nazwy. Nazwy
  używane przez innych administratorów i nazwy z innych list się nie liczą.
- **Usuwanie.** **Usuń widok** jest aktywny tylko wtedy, gdy wybrany widok jest jednym z tych,
  które możesz usunąć. Prosi o potwierdzenie i podaje nazwę widoku — **Usunąć widok „…”?** — a dla
  widoku udostępnionego dodaje, że zniknie on dla wszystkich administratorów, którzy mają dostęp do
  tej listy. Nic nie zostaje usunięte, dopóki nie naciśniesz **Usuń**.
- **Kto może usunąć lub zmienić udostępniony widok.** Jego właściciel albo **każdy administrator,
  którego rola nie jest `sales_representative`** — nie tylko rola `platform_admin`: liczy się
  także rola niestandardowa. **Takie usunięcie lub zmiana nie zostawia śladu audytu**: zapisane
  widoki nie trafiają do dziennika audytu. Weź to pod uwagę, przydzielając role, zanim zespół
  zacznie polegać na udostępnionych widokach. Opiekun handlowy może usuwać tylko własne widoki, a
  prywatnego widoku innego administratora nikt nie widzi i nikt nie może go usunąć.
- **Dwa znaczenia „administratora platformy” na tej liście.** Powyższa zasada nie jest tą, którą
  stosuje domyślny zakres listy: ten nadal zależy od dosłownej roli `platform_admin`.
  Administrator z rolą niestandardową może więc usunąć udostępniony widok kolegi i widzi zapytania
  wszystkich organizacji (*Model widoczności*), a mimo to otwiera listę w zakresie
  *Moje organizacje*.
- **Tylko zapis, wczytanie i usunięcie.** Panel administracyjny nie zmienia nazwy widoku, nie
  zmienia tego, czy jest udostępniony, i nie nadpisuje go bieżącym ustawieniem; zamiast tego zapisz
  nowy widok i usuń stary. Liczba widoków nie jest ograniczona.
- **Gdy zapytania ofertowe są wyłączone,** zapisane widoki znikają razem z resztą modułu, ale nie są
  usuwane. Po ponownym włączeniu modułu każdy widok jest taki, jak był.

### API zapisanych widoków

| Metoda i ścieżka | Odpowiedź |
| --- | --- |
| `GET /api/v1/admin/quote-requests/list-views` | `200` — własne widoki wywołującego oraz wszystkie widoki udostępnione, posortowane po nazwie |
| `POST /api/v1/admin/quote-requests/list-views` | `201` — utworzony widok |
| `PATCH /api/v1/admin/quote-requests/list-views/:id` | `200` — zmieniony widok; dowolne z `name`, `shared`, `filters`, `sort`, `visibleColumns`. Panel administracyjny go nie wywołuje. Treść, która niczego nie zmienia — pusta albo z wartościami takimi jak zapisane — niczego nie zapisuje ani nie loguje i zwraca bieżący widok |
| `DELETE /api/v1/admin/quote-requests/list-views/:id` | `200` — `{ data: { deleted: <id> } }` |

- **Uprawnienie.** Trzy trasy, które zmieniają widok, wymagają `rfqs:handle`; `GET` przyjmuje też
  `rfqs:read`, tak jak lista. Rola z samym `rfqs:read` dostaje listę wyboru, by wybrać
  i zastosować widoki zwrócone jej przez `GET` — udostępnione — ale ani **Zapisz widok**, ani
  **Usuń widok**. Wszystkie
  cztery są zarejestrowane za bramką obecności modułu razem z resztą jego tras panelu. Nie ma osobnego kodu
  uprawnienia. Żądanie bez aktora-administratora jest odrzucane z `401 UNAUTHORIZED`. Statyczny
  segment `list-views` ma pierwszeństwo przed `quote-requests/:id`.
- **Stan wyłączony.** Gdy `quote_requests` nie jest faktycznie obecny, wszystkie cztery odpowiadają
  tak jak `GET /api/v1/admin/quote-requests` — `503 MODULE_DISABLED`. Wiersze w
  `quote_request_list_saved_views` pozostają nietknięte.
- **Treść żądania.** `name` (po przycięciu 1–160 znaków, bez znaków sterujących ani formatujących
  Unicode), `shared` (wartość logiczna), `filters` (obiekt, najwyżej 8192 bajty jako JSON
  w UTF-8), opcjonalne `sort` (`{ field, dir }`, `field` najwyżej 64 znaki, `dir` to `asc` albo
  `desc`, albo `null`) oraz opcjonalne `visibleColumns` (najwyżej 64 identyfikatory po najwyżej
  64 znaki albo `null`). Panel administracyjny zapisuje `filters` jako
  `{ scope, organizationId?, status?, q? }`. Wszystko poza tymi granicami to
  `400 VALIDATION_FAILED`. Kształty to `createQuoteRequestSavedViewRequestSchema` i
  `updateQuoteRequestSavedViewRequestSchema` w `@endora-commerce/contracts`.
- **Wczytanie to nowy odczyt listy.** Wartości widoku tylko ustawiają kontrolki listy; lista jest
  następnie odczytywana zwykłym `GET /api/v1/admin/quote-requests` jako osoba wczytująca, więc
  serwer stosuje jej własną widoczność, a `scope=mine` odnosi się do niej. Widok nigdy nie zawiera
  nazwy organizacji.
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
  To celowo nie jest własny test modułu `role.code === 'platform_admin'`, którego używa
  domyślny zakres listy.
- **Odmowy.** Nieistniejący widok i prywatny widok innego administratora to `404 NOT_FOUND` —
  nie da się ich odróżnić. Udostępniony widok, którego wywołujący nie jest właścicielem i którego
  nie może zmienić jako administrator platformy, to `403 FORBIDDEN`. Nazwa, której klucza
  właściciel widoku już używa na tej liście, to `409 RFQ_SAVED_VIEW_NAME_TAKEN`, *„Masz już zapisany widok o tej nazwie na liście zapytań ofertowych. Wybierz inną nazwę.”*, w języku żądania.
- **Klucz nazwy** to nazwa przycięta i zapisana małymi literami — bez usuwania znaków
  diakrytycznych. Zasada wiąże **właściciela** widoku: administrator platformy zmieniający nazwę
  udostępnionego widoku kolegi dostaje odmowę, gdy kolega już używa tego klucza. Utworzenie widoku
  i zmiana klucza nazwy biorą blokadę doradczą (advisory lock) w zakresie transakcji, kluczowaną
  właścicielem, a wspiera ją unikalny indeks na `(owner_admin_user_id, lower(name))`, więc dwa
  równoczesne zapisy pod jedną nazwą zostawiają dokładnie jeden widok.
- **Brak audytu.** Zapisane widoki to osobista konfiguracja interfejsu i nie przechodzą przez
  Command Bus. Gdy administrator zmienia lub usuwa widok, którego nie jest właścicielem, usługa
  zapisuje jeden wpis dziennika na poziomie `info`:
  `{ event: 'saved_view.updated' | 'saved_view.deleted', list: 'quote_request_list_saved_views', viewId, ownerAdminUserId, actorAdminUserId }`.
  Ten wpis jest jedynym śladem.

## PDF oferty: eksport i wysyłka do klienta

Handlowiec zamienia zapytanie ofertowe w PDF na jego ekranie w panelu administracyjnym, w **każdym
statusie** oferty — z tym że ofertę nieudostępnioną można wyeksportować, ale nie wysłać. Dwa
przyciski w nagłówku strony otwierają to samo okno:

- **Eksportuj PDF** pobiera PDF, nazwany numerem oferty.
- **Wyślij PDF do klienta** wysyła go e-mailem.

Oba są widoczne tylko wtedy, gdy włączony jest moduł **Szablony dokumentów** (wysyłka wymaga też
e-maili transakcyjnych, których nie można wyłączyć), i oba wymagają uprawnienia `rfqs:handle` oraz
dostępu handlowca do organizacji oferty — tak samo jak otwarcie oferty. Nie dochodzi żadne nowe
uprawnienie.

**Szablon.** Okno oferuje szablony typu *Zapytanie ofertowe* zaprojektowane w **Szablonach
dokumentów**, które dotyczą kanału sprzedaży oferty — szablony dla wszystkich kanałów i szablony tego
kanału, nigdy innego. Zaznaczony jest szablon **zapamiętany** dla tej oferty, a w jego braku szablon
domyślny kanału oferty, potem szablon domyślny dla wszystkich kanałów; gdy żadnego nie ma, oferowany
jest tylko **układ wbudowany**. Układ wbudowany jest dostępny po angielsku, po polsku i w każdym
innym języku kanału sprzedaży oferty włączonym do tłumaczeń, który ma wszystkie jego teksty, a jego słowa to teksty tego modułu na
ekranie Tłumaczenia, w brzmieniu ustawionym dla tego kanału. Wybranie innego szablonu i wyeksportowanie lub wysłanie PDF
zapamiętuje go dla oferty — dla każdego handlowca — a zmiana jest zapisywana w dzienniku audytu;
pozostawienie zaznaczonego szablonu domyślnego niczego nie zapamiętuje, więc późniejsza zmiana
szablonu domyślnego obejmie także tę ofertę. Zapamiętany szablon, który usunięto, nigdy nie jest
czyszczony automatycznie: okno o tym informuje i używany jest szablon domyślny. Zapamiętanie szablonu
nie zmienia oferty, jej wersji ani numeru wersji, więc nigdy nie koliduje ze zmianą wprowadzaną
przez współpracownika. **Zarządzaj szablonami PDF** w oknie prowadzi do szablonów ofert, jeśli
handlowiec może przeglądać szablony dokumentów.

**Język.** Okno oferuje języki, które ma wybrany szablon, z zaznaczonym językiem osoby, która złożyła
zapytanie, o ile kanał sprzedaży oferty go oferuje, a w przeciwnym razie z domyślnym językiem tego
kanału (dla oferty bez kanału — domyślnego kanału systemowego). Według niego
drukowane są wszystkie teksty, liczby, kwoty i daty; w nim powstaje też e-mail.

**Data oferty.** PDF podaje dzień utworzenia bieżącej wersji oferty; dla oferty bez wersji — dzień
złożenia, a w jego braku dzień utworzenia. Ponowne pobranie PDF innego dnia jej nie zmienia. Data
oferty i *Ważna do* to dni w strefie czasowej kanału sprzedaży oferty.

**Co drukuje PDF.** **Bieżące** pozycje i ceny oferty, przygotowane dla handlowca, który o PDF prosi:
nagłówek (numer, data, data ważności, wersja), organizację nabywcy z NIP i adresem (dla
Organizacji osobistej (B2C) tylko imię i nazwisko osoby: jej NIP to wewnętrzny symbol zastępczy, a
siedziby nie ma), klienta składającego zapytanie i przypisanego opiekuna handlowego, uwagi do oferty, tabelę pozycji, pola
dodatkowe oferty widoczne dla klientów oraz teksty i logo dodane w szablonie. Pozycje bez
uzgodnionej ceny drukują pustą cenę, a sumy wymagające wszystkich cen są pomijane — według tej samej
zasady co ekrany oferty.

Blok stron drukuje najpierw płatnika — nazwę, NIP i adres — potem nabywcę i osobę kontaktową;
płatnik, który jest samym oddziałem, jest drukowany raz. Udostępniona oferta, której płatnik nie
jest jeszcze ustalony, nie drukuje płatnika; podgląd szkicu operatora go drukuje. Pole bloku
**Show the payer** wyłącza płatnika, a **Payer heading** zmienia jego nagłówek. Ceny są drukowane w
zapisanej walucie oferty.

Tabela pozycji oferuje dla każdej pozycji pola: liczba porządkowa, nazwa produktu, wariant, SKU,
ilość, opakowanie, ilość w opakowaniach, **cena katalogowa**, cena proponowana przez klienta, cena
po rabacie, cena jednostkowa brutto, **rabat %**, **rabat na sztuce**, **rabat pozycji**,
**wartość wg cennika**, wartość netto, stawka VAT, VAT, wartość brutto, uwagi do pozycji, **adres
strony produktu** oraz po jednym polu dla każdego atrybutu produktu widocznego na stronie produktu (np. atrybutu *czas
realizacji* sklepu). Sumy: razem wg cennika, rabaty, razem netto, stawka VAT, VAT, razem brutto.

- **Cena katalogowa** to cena zapisana przy składaniu pozycji (zob. *Cena referencyjna*). **Rabat**
  istnieje tylko wtedy, gdy uzgodniona cena jest niższa od ceny katalogowej w tej samej walucie; w
  przeciwnym razie pola rabatu nie mają wartości, więc kolumna pokazywana *tylko gdy któraś pozycja
  ma wartość* znika, gdy nikt nie dostał rabatu.
- Pola wyróżnione pogrubieniem są **wewnętrzne**: klienci nie widzą ich w innych miejscach. Szablon
  może je drukować, a edytor oznacza każdą kolumnę, wpis szczegółów i sumę, która to robi.
- **VAT** jest liczony osobno dla każdej stawki, od sumy netto przy tej stawce, a
  `brutto = netto + VAT`, jak na ekranach oferty; kolumna VAT pozycji jest zaokrąglana dla każdej
  pozycji osobno i może różnić się od sumy VAT o grosz. Oferta otwarta drukuje
  obecną stawkę każdego produktu, a oferta, która stała się zamówieniem, stawki tego zamówienia; *stawka VAT* w sumach nie ma wartości, gdy stawek jest kilka, a gdy nie da
  się ich odczytać, VAT nie jest drukowany.
- Nazwa produktu, SKU i atrybuty są odczytywane z katalogu w chwili tworzenia PDF. Nazwa to nazwa
  produktu w języku układu w kanale sprzedaży oferty (w kanale domyślnym systemu, gdy oferta nie ma
  kanału) — angielski układ oferty złożonej po polsku drukuje więc nazwy angielskie. Zapisana w
  pozycji nazwa jest drukowana zamiast niej, gdy kanał nie oferuje języka układu, gdy katalog nie ma
  nazwy albo gdy produkt został w międzyczasie usunięty; produkt usunięty drukuje się też bez SKU i
  atrybutów. Etykieta wariantu jest drukowana tak, jak została zapisana.
- **Adres strony produktu** to strona produktu w sklepie kanału sprzedaży oferty, w języku układu,
  gdy kanał go oferuje, a w przeciwnym razie w domyślnym języku kanału: ustawienie kanału *Adres
  sklepu*, a gdy go brak — zmienna środowiskowa `STOREFRONT_BASE_URL`, po
  której następuje ścieżka produktu w sklepie (`/en/p/drill`). Jest pusty dla produktu usuniętego po
  złożeniu oferty albo nieobecnego w kanale oraz gdy żaden z tych adresów nie jest skonfigurowany.
  Jest drukowany tylko dla produktu, który organizacja oferty może otworzyć w kanale w chwili
  tworzenia PDF; dla produktu zarchiwizowanego, wyłączonego w tym języku, poza oknem publikacji lub
  poza grupą odbiorców organizacji pozycja zachowuje nazwę, SKU i atrybuty, ale nie drukuje adresu. Można go drukować jako
  kolumnę albo zaznaczyć *Drukuj jako link* w kolumnie nazwy produktu, by każda nazwa była linkiem do
  swojej strony (domyślnie wyłączone).

Układ wbudowany drukuje liczbę porządkową, produkt, ilość, cenę katalogową i rabat % (obie tylko
wtedy, gdy któraś pozycja ma rabat), cenę po rabacie, stawkę VAT, wartość netto i brutto, uwagi pod
pozycją oraz sumy — po angielsku i po polsku. Wariant, SKU i opakowanie stoją pod nazwą produktu,
każde wtedy, gdy pozycja je ma, więc długa nazwa ma więcej miejsca.

**Grupy w PDF.** Pogrupowana oferta drukuje każdą grupę, która ma pozycję, jako wiersz nagłówka — jej
nazwę i liczbę pozycji — potem jej pozycje, a następnie wiersz sumy częściowej dla każdej sumy
tabeli, policzonej po pozycjach grupy; pozycje bez grupy następują pod nagłówkiem **Pozostałe
pozycje** (*Other items*), a po nich jak dotąd sumy oferty. Liczba porządkowa biegnie 1…n przez
wszystkie grupy. Układ wbudowany i każdy szablon zapisany, zanim powstały grupy, drukują je bez
żadnej zmiany; szablon może zamiast tego drukować ofertę bez podziału albo grupować ją według pola
(ustawienie *Grupowanie* tabeli pozycji, opisane na stronie Szablonów dokumentów). Oferta bez grup
drukuje się dokładnie tak jak wcześniej. Gdy **Szablony dokumentów** są wyłączone, PDF nie powstaje,
jak opisano wyżej, a grupowanie na wszystkich ekranach działa bez zmian.

**Opisy i separatory w PDF.** Opis pozycji drukuje się w wierszu szczegółów pod pozycją, z etykietą
*Opis* (*Description*), po uwadze klienta; każdy separator drukuje się jako pogrubiony wiersz na całą
szerokość tabeli w swoim miejscu — w ofercie z grupami i bez nich, nigdy w tabeli grupowanej według
pola. Separator grupy bez pozycji się nie drukuje. Oba drukują się dokładnie tak, jak je wpisano.
Zapisane szablony dostają opis przy aktualizacji tam, gdzie pozwala na to ich wiersz szczegółów — zob.
*Tabela pozycji* na stronie Szablonów dokumentów.

**Wysyłka.** *Wyślij PDF do klienta* podpowiada adres e-mail klienta, który złożył zapytanie.
Handlowiec może go usunąć i dodać inne adresy — dowolne poprawne adresy, najwyżej **5**, powtórzenia
są łączone — oraz opcjonalną wiadomość osobistą do 2 000 znaków. Każdy adres otrzymuje osobny e-mail
**PDF zapytania ofertowego** z PDF w załączniku, w wybranym języku. Temat i treść e-maila edytuje
się — dla każdego języka i kanału sprzedaży — albo wyłącza e-mail w **Szablonach e-maili**; jego
zmienne to `quote.number`, `quote.validUntil`, `customer.name`, `salesRep.name`, `salesRep.email`,
`channel.name` i `message`.

Udana wysyłka dodaje do **Historii** oferty wpis **Wysłano PDF** (kto wysłał, na jakie adresy, z
jakim szablonem, w jakim języku i z jaką wiadomością) oraz jeden wiersz
`quote_request.send_document` w dzienniku audytu — nigdy sam PDF, a tylko liczba adresów, nie
same adresy. Klienci nie widzą go we własnej
historii. Gdy serwer poczty odrzuci jeden adres, a przyjmie inny, PDF pozostaje wysłany na
przyjęte adresy, okno wymienia odrzucone, a zapisywane są tylko przyjęte. Wysyłka jest odrzucana,
bez żadnego zapisu, gdy:

| Sytuacja | Odpowiedź |
| --- | --- |
| E-mail *PDF zapytania ofertowego* jest wyłączony, nie skonfigurowano serwera poczty albo e-mail nie jest skonfigurowany | `409 QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE` (`details.code`: `deactivated`, `no_transport`, `no_definition`) |
| PDF jest większy niż 10 MiB | `422 QUOTE_REQUEST_PDF_TOO_LARGE` |
| Serwer poczty odrzucił wszystkie adresy | `502 QUOTE_REQUEST_PDF_SEND_FAILED` |
| Ponad 10 wysyłek jednego administratora w ciągu minuty | `429 RATE_LIMITED` |
| Oferta nie jest jeszcze udostępniona klientowi (opcja *Wyślij PDF do klienta* nie jest przy niej dostępna) | `409 RFQ_NOT_SHARED` |

**API** (wszystkie trasy wymagają `rfqs:handle` — lista szablonów przyjmuje też `rfqs:read` — i dostępu do oferty; `503 MODULE_DISABLED`, gdy
szablony dokumentów są wyłączone):

| Trasa | Cel |
| --- | --- |
| `GET /api/v1/admin/quote-requests/:id/document-templates` | szablony, zapamiętany szablon, szablon domyślny, języki, podpowiadany język i e-mail klienta |
| `PUT /api/v1/admin/quote-requests/:id/document-template` | zapamiętanie szablonu (`{ documentTemplateId }`, `null` usuwa wybór) |
| `GET /api/v1/admin/quote-requests/:id/pdf?templateId=&language=` | PDF; nagłówki `X-Document-Template-Id`, `-Version`, `-Source`, `-Missing` |
| `POST /api/v1/admin/quote-requests/:id/pdf/send` | `{ recipients, templateId?, language?, message? }` → `{ sent, failed, templateId, templateSource, requestedTemplateMissing }` |

Same szablony projektuje się w **Szablonach dokumentów**; edytor i tabelę pozycji opisuje strona
tego modułu.

## Ustawienia

Modułem sterują poniższe ustawienia — wszystkie w grupie `quote_requests`, konfigurowane przez
istniejący moduł ustawień.

| Kod | Typ | Wartość domyślna | Działanie |
| --- | --- | --- | --- |
| `quote_requests.expiry_days` | integer | `0` | Wygaszanie zapytań w statusie Pending lub Created from admin po N dniach bez aktywności, o ile nie niosą oferty, która jest jeszcze ważna. Osobno dla każdego kanału sprzedaży: każde zapytanie podlega wartości swojego kanału, a `0` wyłącza kanał z wygaszania. Ustawienie wartości wygasza istniejące zaległości — zobacz *Zadania w tle*. |
| `quote_requests.default_validity_days` | integer | `0` | *Domyślna ważność ofert przygotowanych przez sprzedaż (dni)*: liczba dni ważności oferty utworzonej przez operatora, liczona od jej udostępnienia — zob. *Termin ważności*. `0` = bez terminu. Od `0` do `3650`; zapisana wartość spoza tego zakresu jest odczytywana jako `0` i odnotowywana w logu jako ostrzeżenie. Jedna wartość dla całego sklepu, nie osobno dla kanałów sprzedaży. Dotyczy ofert utworzonych po zmianie. |
| `quote_requests.visibility` | `everyone` albo `own` | `everyone` | *Kto widzi zapytanie ofertowe*: czy administrator widzi każde zapytanie, czy tylko własne — zob. *Kto widzi zapytanie ofertowe*. Jedna wartość dla wszystkich kanałów sprzedaży; zapis dla jednego kanału dostaje odmowę `400 VALIDATION_FAILED`. |
| `quote_requests.show_add_to_quote_on_card` | boolean | `true` | Pokazuje lub ukrywa przycisk „Add to quote” na kartach produktów w storefroncie. |
| `quote_requests.show_add_to_quote_on_pdp` | boolean | `true` | Pokazuje lub ukrywa przycisk „Add to quote” na stronach produktów. |
| `quote_requests.consolidate_lines_on_conversion` | boolean | `false` | *Łączenie takich samych pozycji przy przenoszeniu oferty do koszyka*: pozycje oferty z tym samym produktem, wariantem, uzgodnioną ceną jednostkową i walutą stają się jedną pozycją koszyka o sumie ilości. Osobno dla każdego kanału sprzedaży, odczytywane dla kanału koszyka; dotyczy konwersji wykonanych po zmianie — zob. [Łączenie pozycji jednego produktu](#consolidating-lines). |
| `quote_requests.line_attribute_columns` | lista kluczy atrybutów | `[]` | *Kolumny atrybutów w pozycjach oferty*: atrybuty katalogu, których wartości katalog pozycji zwraca jako kolumny (`columns`, `values` każdej pozycji), w wybranej kolejności; można wybrać atrybut dowolnego typu. **Katalog pozycji zwraca te wartości każdemu administratorowi, który może otworzyć ofertę (`rfqs:read` albo `rfqs:handle`), także bez dostępu do katalogu** — wybieraj z rozwagą. Jedna wartość dla wszystkich kanałów sprzedaży: zapis dla wybranych kanałów jest odrzucany. Wybrany atrybut, który później usunięto, jest pomijany w `columns`, dopóki się go nie usunie z listy. **Na razie ukryte:** odczytują je tylko ścieżki katalogu pozycji i żaden ekran panelu go nie pokazuje, więc nie ma go na ekranie Ustawień, a ogólne API ustawień odpowiada na nie `404`; można je ustawić tylko przez usługę ustawień. |
| `quote_requests.kind_attribute` | klucz atrybutu | `''` | *Atrybut rodzaju produktu w podsumowaniu oferty*: jeden atrybut jednokrotnego wyboru, którego opcje są rodzajami pozycji zwracanymi przez katalog pozycji (`kind`, `kindValue` każdej pozycji). Pusty — rodzaj nie jest zwracany. Można wybrać tylko atrybut jednokrotnego wyboru. Jedna wartość dla wszystkich kanałów sprzedaży: zapis dla wybranych kanałów jest odrzucany. Żaden ekran panelu nie pokazuje jeszcze podsumowania wg rodzaju. **Na razie ukryte:** odczytują je tylko ścieżki katalogu pozycji i żaden ekran panelu go nie pokazuje, więc nie ma go na ekranie Ustawień, a ogólne API ustawień odpowiada na nie `404`; można je ustawić tylko przez usługę ustawień. |

## Zadania w tle

Zadanie wygaszania działa **co 30 minut** w każdym procesie, który obsługuje kolejki
(`BACKEND_ROLE=worker` albo `all`): to harmonogram zadań BullMQ na kolejce
`quote_requests.expiry.sweep`, który instaluje sam moduł. Gdy moduł jest wyłączony, żadne
uruchomienie się nie wykonuje.

Obok niego działa worker doręczający powiadomienia, na kolejce
`quote_requests.notifications.deliver`: co minutę i w ciągu kilku sekund od każdej zmiany, która
zapisała powiadomienie. Zobacz *Powiadomienia*.

### Które zapytania wygasza

Każde uruchomienie odczytuje `quote_requests.expiry_days` **dla każdego kanału sprzedaży** i
stosuje do zapytania wartość jego własnego kanału — zobacz
[Osobno dla każdego kanału sprzedaży](#per-sales-channel). `0` — wartość domyślna — wyłącza kanał
z wygaszania; przy `0` wszędzie zadanie nic nie robi. W przeciwnym razie zapytanie przechodzi do statusu `Expired`, gdy spełnione są
**wszystkie cztery** warunki:

1. **Jest nadal otwarte** — `Pending` albo `Created from admin`. Obejmuje to zapytanie czekające
   na pierwszą odpowiedź sprzedawcy i ofertę czekającą na kupującego.
2. **Nic się z nim nie działo przez `expiry_days` jego kanału.** Zegarem jest najnowszy wpis w historii
   zapytania — wpisy, które widzą obie strony. Zegar uruchamiają na nowo: złożenie zapytania,
   edycja przez klienta, rewizja albo notatka sprzedawcy. **Nie** uruchamiają go: otwarcie
   zapytania przez klienta (które jedynie oznacza rewizję jako widzianą), przypisanie do innego
   administratora ani żaden inny zapis, który nie dodaje wpisu do historii.
3. **Nie niesie oferty, która jest jeszcze ważna.** Gdy sprzedawca nadał ofercie termin ważności
   (`expiresInDays` → `expiresAt`), ten termin ma pierwszeństwo przed `expiry_days`: zadanie nigdy
   nie wygasza zapytania, dopóki termin jest przed nami, bez względu na to, jak długo nic się nie
   działo. Gdy termin minął albo sprzedawca go nie ustawił, reguła bezczynności działa jak dla
   każdego innego zapytania.
4. **Klient je widzi.** Nieudostępniona oferta operatora nigdy nie wygasa — zob. *Oferty
   nieudostępnione i udostępnianie*.

Zadanie nie wygasza zapytania *dlatego*, że minął termin ważności. Ten termin jest egzekwowany,
gdy kupujący akceptuje ofertę, zamienia ją na koszyk i składa zamówienie (`410`, zob. *Termin
ważności*); sam z siebie nie zamyka zapytania.

### Co robi jedno uruchomienie

- **Jedno zapytanie naraz.** Zmiana statusu, wpis `expired` w historii i rekordy powiadomień
  jednego zapytania są zatwierdzane razem, a `rfq.expired.v1` jest emitowane dopiero potem.
  Zapytanie, przy którym coś się nie powiodło, zostaje bez zmian; proces zostawia je w spokoju na
  dwie godziny i potem próbuje ponownie, więc zapytania, które stale się nie udają, nie
  wstrzymują pozostałych.
- **Nie może wejść w czyjąś odpowiedź.** Kupujący, który akceptuje albo odrzuca, oraz sprzedawca,
  który zatwierdza, zmienia, anuluje albo przypisuje, trzymają zapytanie na czas zapisu. Zadanie
  pomija trzymane zapytanie, a odpowiedź na zapytanie, które zadanie właśnie wygasiło, jest
  odrzucana z `409 VERSION_CONFLICT`: zachodzi dokładnie jedno z dwojga.
- **Ograniczona paczka.** Jedno uruchomienie wygasza najwyżej 500 zapytań, od najstarszych.
  Większe zaległości są nadrabiane w kolejnych uruchomieniach.
- **Nikt nie jest powiadamiany o wygaśnięciu, które jest starą wiadomością.** Zapytanie, które
  powinno było wygasnąć ponad 24 godziny przed uruchomieniem, które do niego dotarło, zostaje
  wygaszone, dostaje wpis w historii i jest ogłaszane jako `rfq.expired.v1` jak każde inne, ale
  nie zapisuje się dla niego żadnego powiadomienia, więc żadna ze stron się o nim nie dowiaduje —
  to te same 24 godziny, po których żadne powiadomienie nie jest już wysyłane (zob.
  *Powiadomienia*). Uruchomienie, które zapisało powiadomienia, budzi worker doręczający raz, po
  swoich zatwierdzeniach.
- **Bezczynne uruchomienie jest ciche.** Gdy nic nie czeka na wygaszenie, uruchomienie nie wchodzi
  w zakres systemowy i nie zapisuje wiersza audytu `tenant.escape_hatch`.

### Włączenie wygasza zaległości

`expiry_days` nie działa od dnia, w którym zostało ustawione: działa na wszystko, co jest otwarte.
**Zmiana z `0` na `N` wygasza, w kolejnych uruchomieniach, każde otwarte zapytanie, z którym nic
się nie działo dłużej niż `N` dni** — w instancji, która przez rok działała z wartością `0`, może
to być większość otwartych zapytań. To samo dotyczy zmniejszenia wartości. Zapytania z ofertą,
która jest jeszcze ważna, pozostają nietknięte (warunek 3), podobnie jak oferty nieudostępnione
(warunek 4), a dla tych, które powinny były wygasnąć
ponad 24 godziny wcześniej, nikt nie jest powiadamiany.

Wydania do 0.104.0 włącznie opisywały to zadanie i nigdy go nie uruchamiały, więc instancja, w
której `expiry_days` jest już ustawione, trafi na te same zaległości przy pierwszych
uruchomieniach po aktualizacji. Ustaw `0` przed aktualizacją, aby najpierw przejrzeć otwarte
zapytania.

### Osobno dla każdego kanału sprzedaży {#per-sales-channel}

`expiry_days` można ustawić dla wszystkich kanałów i nadpisać dla jednego, a zadanie respektuje
jedno i drugie: zapytanie podlega wartości ustalonej dla kanału sprzedaży, w którym je złożono.
Kanał ustawiony na `0` jest wyłączony z wygaszania, niezależnie od innych kanałów, a kanał z
własną liczbą dni podlega właśnie jej. Zapytanie bez kanału — złożone, zanim zapytania zaczęły go
zapisywać, albo przez narzędzie, które go nie ustawiło — podlega wartości kanału domyślnego.

Wpis `expired` w historii zapisuje wartość, która miała zastosowanie do zapytania.

Do czasu tej poprawki zadanie odczytywało jedną wartość, kanału domyślnego, i stosowało ją do
każdego zapytania. Instancja, która miała już inną wartość ustawioną dla jakiegoś kanału, zobaczy
więc jej działanie przy pierwszych uruchomieniach po aktualizacji — kanał z niższą wartością
wygasi swoje zaległe, nieaktywne zapytania, a kanał ustawiony na `0` przestanie wygaszać.

### Usuwanie tekstów zanonimizowanych klientów {#customer-text-erasure-job}

Raz dziennie, w kolejce `quote_requests.customer-text-erasure`, moduł szuka zanonimizowanych kont
klientów, których tekstów jeszcze nie usunął — zob.
[Gdy konto klienta zostaje zanonimizowane](#when-a-customer-is-anonymised). W dniu, w którym ma
konta do sprawdzenia, zapisuje w dzienniku audytu wpis `tenant.escape_hatch`.

## Model danych

Trzy tabele uzupełniające podstawowe `quote_requests` i `quote_request_items`:

- `quote_request_revisions` — pełna migawka przy każdej zmianie.
- `quote_request_events` — historia, do której można tylko dopisywać (jeden wiersz na każde
  przejście stanu lub zmianę, z ładunkiem w postaci unii dyskryminowanej).
- `quote_request_notifications` — jeden rekord doręczenia na wpis historii × odbiorcę × kanał
  (unikalność na `(source_event_id, recipient_kind, recipient_id, channel)`), z jego statusem,
  liczbą prób, terminem następnej próby, ostatnim błędem, czasem zmiany, którą ogłasza, i chwilą
  zamknięcia. Jest przypisana do organizacji, usuwana razem z zapytaniem i nie ma klucza obcego do
  tabeli odbiorcy. Zastąpiła `quote_request_notification_events`, którą migracja
  `20261113T081826_quote_requests_notifications_redesign.ts` usunęła razem z wierszami — nic ich
  nigdy nie doręczyło.

Jeszcze jedna tabela, `quote_request_customer_erasures`, zapisuje każde zanonimizowane konto, którego
teksty usunięto, kiedy to zrobiono i według której wersji reguł.

`quote_requests.shared_with_customer` (not null, domyślnie `true`, więc każda oferta istniejąca przed
wprowadzeniem udostępniania jest udostępniona), `shared_at`, `shared_by_admin_user_id` i
`share_validity_days` (liczba dni, którą nieudostępniona oferta zastosuje przy udostępnieniu;
`null` = bez terminu) opisują udostępnienie — zob. *Oferty nieudostępnione i udostępnianie*.
Odpowiedzi administracyjne zawierają je jako `sharedWithCustomer`, `sharedAt`,
`sharedByAdminUserId` i `shareValidityDays`; odpowiedzi dla klienta nigdy. Inne moduły czytają
`sharedWithCustomer` z rekordów `quoteRequestReadPort`: `carts` odmawia wypełnienia koszyka z
oferty nieudostępnionej.

`quote_request_items` przechowuje zapisaną cenę referencyjną w `reference_unit_price`,
`reference_currency` i `reference_captured_at` — wszystkie trzy ustawione albo wszystkie trzy
`null`.

Blokadę negocjacji cen przechowują dwie tabele: `quote_request_org_policies` (jeden wiersz na
organizację, która ma ustawioną wartość) i `quote_request_account_policies` (jeden wiersz na konto
klienta z nadpisaniem; `null` = jak organizacja). Brak wiersza oznacza wartość domyślną. Usunięcie
organizacji lub konta klienta usuwa jego wiersz i nic poza nim — żadne zapytanie ofertowe nie
odwołuje się do żadnej z tych tabel.

`quote_requests.document_template_id` przechowuje szablon PDF zapamiętany dla oferty (zob. *PDF
oferty*) albo `null`. Nie ma klucza obcego: szablon należy do modułu szablonów dokumentów, a usunięty
szablon zostawia identyfikator na miejscu, więc eksport wraca do szablonu domyślnego i o tym
informuje. Zapis zmienia `updated_at`, ale nie `version`. Wiersz `quote_request_events` typu
`pdf-sent` zapisuje każdą udaną wysyłkę *Wyślij PDF do klienta*; jest widoczny tylko w historii w
panelu administracyjnym.

`quote_request_item_groups` przechowuje grupy pozycji oferty — `name` i `position` każdej grupy,
usuwane razem z zapytaniem ofertowym. `quote_request_items` przechowuje `group_id` każdej pozycji
(`null` = bez grupy; usunięcie grupy ustawia go na `null`) i jej `position` w obrębie sekcji. Migawka
pozycji w każdej rewizji zapisuje także grupę i miejsce pozycji, więc historia i porównanie klienta
opisują grupowanie tak, jak pokazano je klientowi. Oferta utworzona, zanim powstały grupy, jest
odczytywana jako niepogrupowana, z pozycjami w pierwotnej kolejności.

`quote_request_list_saved_views` przechowuje zapisane widoki listy (zob. *Zapisane widoki*). Jest
globalna dla platformy, a nie przypisana do organizacji: przechowuje wartości filtrów, nigdy
zapytania ofertowe, i nie jest usuwana, gdy moduł zostaje wyłączony.

`organization_sales_rep_assignments` — relacja wiele-do-wielu między organizacjami a
administratorami, z której korzysta opisany wyżej model widoczności — **nie** należy do tych tabel:
jej właścicielem jest moduł `organizations`, dla którego opisuje ona organizację, a moduł zapytań
ofertowych sięga po nią przez port `organizationSalesRepScopePort` modułu `organizations`.

Migracja `20260503T141344_quote_requests_workflow.ts` tego modułu nadal tworzy tę tabelę ze względów
historycznych: była pierwszą migracją, która jej potrzebowała. Od zgłoszenia #1033 ta instrukcja ma
postać `create table if not exists`, a własna migracja właściciela,
`20261109T144721_organizations_reach_governor.ts`, tworzy tabelę o tym samym kształcie. Oba indeksy
tej tabeli tworzy wyłącznie migracja właściciela. Dzięki temu
platforma może zmigrować `organizations` bez tego modułu, a zainstalowanie tego modułu później
pozostawia tabelę i jej wiersze bez zmian. Baza, która zastosowała już tę migrację, nie uruchamia jej
ponownie. `module:uninstall quote_requests --hard` nigdy nie usuwa tabeli, jej wierszy ani wyzwalaczy,
które zakłada na niej moduł `organizations`.

Główny wiersz `quote_requests` przechowuje bieżący stan oraz `current_revision_number`,
`last_customer_seen_revision_number` i `awaiting_customer_revision_acceptance`. Zestawienie dla
klienta „co się zmieniło od ostatniej wizyty” jest liczone przy odczycie przez porównanie wersji
wskazywanej przez `last_customer_seen_revision_number` z wersją wskazywaną przez
`current_revision_number`.

### `sales_channel_id` dopuszcza null i tak pozostanie

Każde zapytanie zapisuje kanał sprzedaży, w którym powstało, ustalony na podstawie kanału żądania.
Kolumna dopuszcza wartość null i tak już zostanie.

Dodano ją jako dopuszczającą null celowo: wdrożenie, które ją wprowadziło, nie mogło zakładać, że
mechanizm ustalający domyślny kanał przy starcie już zadziałał — to zwykły schemat etapowy: dodaj
kolumnę dopuszczającą null, zacznij ją zapisywać, uzupełnij stare wiersze, zmień na `NOT NULL`.
Środkowego kroku nie da się tu wykonać. Między migracją, która dodała kolumnę, a zmianą, która
zaczęła ją wypełniać, nic do niej nie zapisywało, więc każde zapytanie z tego okresu ma `null`, a
żaden zapis nie mówi, z którego kanału pochodziło. Przypisanie tym wierszom domyślnego kanału
systemowego nie odtworzyłoby pochodzenia, tylko by je zmyśliło — a zabezpieczenie przed usuwaniem
kanału sprzedaży zaczęłoby odmawiać usunięcia na podstawie dowodu wymyślonego przez platformę.

Wdrożenie, które naprawdę potrzebuje kolumny bez wartości null, usuwa wiersze z wartością null albo
uzupełnia każdy wiersz ze źródła, które zna odpowiedź. Nie ma skryptu uzupełniającego i celowo nigdy
nie będzie.

## Powiadomienia

Każda zmiana zapytania ofertowego, o której druga strona powinna wiedzieć, jest
**doręczana**: strona kupującego dostaje e-mail, wpis w centrum powiadomień w
sklepie i — jeśli się na to zgodziła — powiadomienie push na urządzeniu;
operatorzy, którzy obsługują zapytanie, dostają wpis w dzwonku powiadomień w
panelu administracyjnym, a przy nowym zapytaniu także e-mail. Kogo powiadomiono,
jakim kanałem i czy wiadomość wyszła, pokazuje **Historia** zapytania.

### Kto jest powiadamiany i kiedy

Są dwie strony.

- **Strona kupującego** to konto klienta, które złożyło zapytanie, **oraz**
  każdy członek jego organizacji, który może otworzyć zapytanie w sklepie — dziś
  osoby z rolą *Administrator* organizacji. Członek, który ma tylko uprawnienia
  roli *Member* i nie złożył zapytania, nie jest powiadamiany, bo nie może go
  otworzyć. Konta usunięte, zablokowane i zanonimizowane są pomijane. W
  organizacji osobistej (B2C) stroną kupującego jest wyłącznie autor zapytania.
  Autor, który jest też *Administratorem*, dostaje powiadomienie raz na kanał.
- **Strona operatora** to administrator, do którego zapytanie jest przypisane,
  oraz opiekunowie handlowi przypisani do organizacji — każdy tylko wtedy, gdy
  jest aktywny i ma `rfqs:handle`. Gdy nikt z nich nie zostaje — nikt nie jest
  przypisany albo nikt z przypisanych nie może obsługiwać zapytań ofertowych —
  powiadamiany jest **każdy aktywny administrator z `rfqs:handle`**, a nikt bez
  tego uprawnienia.

| Zmiana | Strona kupującego | Strona operatora |
| --- | --- | --- |
| Kupujący składa zapytanie | e-mail; wpis w centrum i push dla wszystkich poza kupującym, który je złożył | dzwonek i e-mail |
| Kupujący składa zapytanie ponownie (nowe zapytanie) | jak wyżej | dzwonek i e-mail |
| Kupujący akceptuje ofertę | jak wyżej | dzwonek |
| Kupujący odrzuca ofertę | jak wyżej | dzwonek |
| Zapytanie wygasa | e-mail, wpis w centrum, push | dzwonek |
| Operator udostępnia ofertę przygotowaną w imieniu kupującego | e-mail, wpis w centrum, push | — |
| Operator zapisuje nową ofertę (rewizję) | e-mail, wpis w centrum, push | — |
| Operator zatwierdza zapytanie | e-mail, wpis w centrum, push | — |
| Operator anuluje zapytanie | e-mail, wpis w centrum, push | — |
| Operator ustala ostatni brakujący wariant w ofercie, na którą klient czeka | e-mail, wpis w centrum, push | — |
| Zamówienie kończy zapytanie | nic — wystarcza potwierdzenie zamówienia | — |

Kupujący, którego własne działanie wywołało zmianę, dostaje **e-mail** jako
potwierdzenie, ale nie dostaje wpisu w centrum ani powiadomienia push: właśnie
patrzy na wynik. Edycje szkicu przez kupującego, notatki, *Wyślij PDF do
klienta* i pozostałe wpisy historii nikogo nie powiadamiają. Nie powiadamia też
nic, co dzieje się z ofertą operatora przed jej udostępnieniem: jej utworzenie,
zmiany ani anulowanie.

**To, kto jest powiadamiany, ustala się w chwili zapisu zmiany.** Przy
doręczeniu każda osoba jest sprawdzana ponownie: konto, które w międzyczasie
usunięto, zablokowano lub zanonimizowano, które opuściło organizację albo nie
może już otworzyć zapytania, oraz administrator, który nie jest już aktywny lub
stracił `rfqs:handle`, zostają pominięci. Zmiana roli po zapisie zmiany nikogo
nie dodaje.

### Co niesie każdy kanał

- **E-mail do kupującego** — jeden z dziesięciu e-maili w grupie *Zapytania
  ofertowe* w **Szablonach e-maili**, w języku odbiorcy, o ile kanał sprzedaży zapytania
  go oferuje, a w przeciwnym razie w domyślnym języku tego kanału (dla zapytania
  złożonego bez kanału w języku zapisanym na koncie, a bez niego po angielsku). Podaje numer
  zapytania i prowadzi do zapytania w sklepie, gdy kanał ma adres sklepu:
  ustawienie `sales_channels.storefront_url` (*Storefront URL*), a gdy kanał
  pozostawia je puste — zmienną środowiskową `STOREFRONT_BASE_URL`. Bez żadnego
  z nich podaje numer i nie zawiera odnośnika. E-mail o zatwierdzeniu zawiera
  odnośnik i **nie zawiera PDF** — *Wyślij PDF do klienta* pozostaje osobną
  akcją.
- **Wpis w centrum** — jedno zdanie z numerem zapytania i odnośnikiem do niego,
  wyświetlane w języku, w którym kupujący przegląda sklep, tylko w kanale
  sprzedaży zapytania (we wszystkich kanałach dla zapytania złożonego bez
  kanału). Zobacz stronę modułu *Powiadomienia klientów*.
- **Push** — to samo zdanie, pod tytułem *Aktualizacja zapytania ofertowego*,
  w języku odbiorcy według tej samej zasady co e-mail (dla zapytania bez kanału
  liczy się domyślny kanał systemowy; w dowolnym języku włączonym
  na ekranie *Języki*; po angielsku, gdy ten język nie jest włączony); otwiera
  zapytanie. Wychodzi tylko
  wtedy, gdy w kanale są włączone powiadomienia push i powiadomienia o ofertach
  (*Notify on quote status changes*), kupujący nie wyłączył swojego wyboru
  *Quote updates* i ma urządzenie zarejestrowane w tym kanale. Zobacz stronę
  modułu *PWA*.
- **Wpis w dzwonku** — jeden wpis na administratora, z samym numerem zapytania,
  prowadzący do ekranu zapytania w panelu administracyjnym.
- **E-mail do operatora** — tylko przy złożonym lub ponownie złożonym
  zapytaniu, w języku panelu administracyjnego administratora, o ile jest on
  włączony na ekranie **Języki** (po angielsku, gdy nie jest albo gdy
  administrator nie zapisał języka); podaje numer zapytania,
  organizację, kupującego, który działał, i liczbę pozycji. Gdy ustawiono
  `ADMIN_BASE_URL` (adres, pod którym działa panel administracyjny), e-mail ma
  przycisk **Otwórz zapytanie ofertowe**, prowadzący do ekranu zapytania w
  panelu, czyli tam, dokąd prowadzi wpis w dzwonku. Bez tej zmiennej e-mail nie
  ma odnośnika ani przycisku i nadal podaje numer zapytania. Adres względny ani
  zgadywany nigdy nie jest wysyłany.

Żaden wpis w centrum, push ani wpis w dzwonku nie podaje produktu, ceny ani
organizacji: są czytane poza ekranem samego zapytania, więc podają numer i nic
więcej.

### E-maile

Wszystkie dwanaście jest domyślnie włączonych. Ich temat i treść edytuje się —
dla każdego języka i kanału sprzedaży — albo wyłącza każdy z nich w **Szablonach
e-maili**; każdy ma domyślną treść po angielsku i po polsku.

| Kod | Do kogo | Kiedy |
| --- | --- | --- |
| `quote_request_customer_submitted` | strona kupującego | zapytanie zostaje złożone |
| `quote_request_customer_resubmitted` | strona kupującego | zapytanie zostaje złożone ponownie jako nowe |
| `quote_request_customer_offer_accepted` | strona kupującego | kupujący akceptuje ofertę |
| `quote_request_customer_offer_rejected` | strona kupującego | kupujący odrzuca ofertę |
| `quote_request_customer_expired` | strona kupującego | zapytanie wygasa |
| `quote_request_customer_prepared` | strona kupującego | operator udostępnia ofertę przygotowaną w imieniu kupującego |
| `quote_request_customer_revised` | strona kupującego | operator zapisuje ofertę czekającą na kupującego |
| `quote_request_customer_approved` | strona kupującego | operator zatwierdza zapytanie |
| `quote_request_customer_canceled` | strona kupującego | operator anuluje zapytanie |
| `quote_request_customer_variant_completed` | strona kupującego | operator ustala ostatni brakujący wariant w ofercie, na którą klient czekał |
| `quote_request_operator_submitted` | strona operatora | kupujący składa zapytanie |
| `quote_request_operator_resubmitted` | strona operatora | kupujący składa zapytanie ponownie |

Każdy e-mail może używać `quote.number`, `customer.name` (odbiorca),
`organization.name` i `channel.name`; e-maile do kupującego także `quote.url`
(pusty, gdy nie ma odnośnika — przycisk jest wtedy pomijany). Dla
poszczególnych e-maili: `actor.name` (kupujący, który działał) przy złożeniu,
ponownym złożeniu, akceptacji, odrzuceniu i w obu e-mailach do operatora;
`quote.previousNumber` w obu e-mailach o ponownym złożeniu; `reason` przy
odrzuceniu i anulowaniu; `quote.validUntil` przy przygotowaniu (termin zapisany
przez udostępnienie), rewizji i zatwierdzeniu; `quote.revisionNumber` przy rewizji; `quote.lineCount` oraz
`quote.adminUrl` (odnośnik do zapytania w panelu administracyjnym) w obu
e-mailach do operatora. `quote.adminUrl` jest pusty, gdy nie ustawiono
`ADMIN_BASE_URL`, i wtedy przycisk zostaje pominięty. Szablon zmieniony, zanim
odnośnik się pojawił, nie używa tej zmiennej i wygląda tak jak wcześniej.

### Spóźnione, nieudane i wyłączone doręczenia

- **Najwyżej 24 godziny.** Powiadomienie, którego nie udało się wysłać w ciągu
  24 godzin od zmiany — zatrzymany worker, niedostępny Redis — zostaje pominięte
  jako nieaktualne i nigdy nie jest wysyłane, w żadnym kanale. Wygaśnięcie,
  które powinno było nastąpić ponad 24 godziny przed dotarciem do niego zadania
  wygaszania, nikogo nie powiadamia (zob. *Zadania w tle*).
- **Ponowienia.** Doręczenie, które się nie udaje (serwer poczty odmawia,
  błąd), jest ponawiane po 1 minucie, 5 minutach, 30 minutach i 2 godzinach;
  piąte niepowodzenie zapisuje je jako nieudane, z ostatnim błędem. Ponowienie
  nigdy nie wysyła drugiego e-maila ani drugiego push za próbę, którą już
  przyjęto.
- **E-mail wyłączony** w **Szablonach e-maili**, wyłączony wybór kupującego
  *Quote updates*, push wyłączony w kanale, brak zarejestrowanego urządzenia,
  brak skonfigurowanego serwera poczty albo odbiorca bez adresu e-mail: to jedno
  doręczenie zostaje pominięte, z powodem, a pozostałe kanały działają.
- **Wyłączony moduł odbierający** — *Powiadomienia administratora* (dzwonek),
  *Powiadomienia klientów* (centrum) albo *PWA* (push): jego doręczenia są
  pomijane jako *moduł wyłączony*, gdy worker do nich dotrze, i **nie** są
  wysyłane później, po ponownym włączeniu modułu. Każdy inny kanał nadal
  doręcza, a żadna zmiana zapytania ofertowego nigdy nie kończy się błędem
  dlatego, że kanał jest niedostępny.
- **Wyłączone same zapytania ofertowe**: żadna zmiana nie może zajść, więc nic
  nowego nie jest zapisywane, a worker doręczający się zatrzymuje. Po ponownym
  włączeniu modułu czekające doręczenia wychodzą — te, które mieszczą się
  jeszcze w swoich 24 godzinach.

### W Historii

Pod każdym wpisem **Historii**, który kogoś powiadomił, ekran szczegółów w
panelu administracyjnym wymienia doręczenia: odbiorcę (operator albo klient,
z imienia i nazwiska), kanał (*Powiadomienie w panelu*, *E-mail*, *Powiadomienie na
koncie*, *Powiadomienie push*), wynik — *Oczekuje*, *Wysłano*, *Niepowodzenie*
albo *Pominięto* z powodem (starsze niż 24 godziny, moduł wyłączony, wyłączone,
brak skonfigurowanego serwera poczty, zapisano tylko w logu, brak adresu lub
konta, wyłączone przez odbiorcę, brak zarejestrowanego urządzenia) — oraz
liczbę prób. Nieudane doręczenie pokazuje ostatni błąd pod *Pokaż błąd*.
Osoba, której nie da się już odczytać, jest pokazywana jako nieznany
użytkownik. Wymaga `rfqs:read` albo `rfqs:handle`, jak cała Historia; widok zapytania u
kupującego nigdy tego nie pokazuje.

### Dla programistów

**Zapis.** `RfqNotificationService.record(em, { change, sourceEvent, rfq, actor })`
(`src/backend/services/rfq-notification-service.ts`) zapisuje jeden wiersz
`quote_request_notifications` na odbiorcę i kanał, **w transakcji zmiany** i
jej wpisu w historii: przejście, które zostaje wycofane, nie zostawia rekordu,
a takie, które zostaje zatwierdzone, zawsze je ma. To, kto jest powiadamiany,
jest danymi — `src/backend/services/notifications/notification-matrix.ts`,
tabela z *Kto jest powiadamiany i kiedy* w postaci kodu i jedyne miejsce, w
którym ustala się odbiorców — a obie strony ustala
`notifications/recipients.ts` wyłącznie przez opublikowane porty
(`customerAccountReadPort`, `organizationRoleReadPort`,
`organizationSalesRepScopePort`, `adminUserReadPort`, `permissionService`).
Regułą strony kupującego jest `orgWideViewerRoleIds`, ta sama funkcja, której
używa sprawdzenie widoczności w sklepie, więc nikt nie jest powiadamiany o
zapytaniu, na którym dostałby `404`. Rekord jest unikalny dla trójki (wpis
historii, odbiorca, kanał). Zmiana `prepared` jest zapisywana z wpisu historii
`shared`, który tworzy udostępnienie; rekordy zapisane, zanim istniało
udostępnianie, wskazują wpis `created` i pozostają bez zmian. Dopóki oferta jest
nieudostępniona, `revised` i `canceled` niczego nie zapisują dla strony
kupującego.

**Doręczanie.** Po każdej zatwierdzonej zmianie zapisujący dodaje jedno zadanie
do kolejki BullMQ `quote_requests.notifications.deliver` (stały identyfikator
zadania `quote_requests.notifications.kick`, bez czekania na wynik; błąd jest
logowany na poziomie `warn` i nigdy nie psuje przejścia), a harmonogram zadań
na tej samej kolejce uruchamia się co minutę. Kolejką jest tabela: uruchomienie
najpierw pyta, poza jakimkolwiek zakresem tenanta, czy coś czeka, i dopiero
wtedy wchodzi w zakres systemowy; doręcza najwyżej 200 czekających rekordów, od
najstarszych, każdy w osobnej transakcji z blokadą `for update skip locked`,
więc kilka procesów worker dzieli tabelę między siebie. Konsument jest
rejestrowany przez `ctx.worker`, więc gdy moduł jest wyłączony, nic się nie
uruchamia. `RfqNotificationDeliveryService`
(`notifications/delivery-service.ts`) zamyka każdy rekord w tej kolejności:

1. jego zmiana ma ponad 24 godziny → `skipped_stale`;
2. właściciel kanału nie jest obecny → `skipped_module_off` (rozstrzygane przed
   wywołaniem portu; `ModuleDisabledError` zgłoszony mimo to przez port zamyka
   rekord tak samo);
3. w przeciwnym razie doręcza go adapter kanału
   (`notifications/channel-adapters.ts`).

| Kanał | Właściciel | Doręczany przez | Zamknięcie |
| --- | --- | --- | --- |
| `admin_in_app` | `admin_notifications` | `adminNotificationRecordPort.recordWithin(em, …)`, w transakcji rekordu | `sent` |
| `admin_email` | `transactional_emails` | `TransactionalEmailSender.send`, `salesChannelId: null` | według odpowiedzi nadawcy |
| `customer_email` | `transactional_emails` | `TransactionalEmailSender.send`, kanał zapytania | według odpowiedzi nadawcy |
| `customer_in_app` | `customer_notifications` | `customerNotificationRecordPort.recordWithin(em, …)`, `sourceModule 'quote_requests'`, `sourceKey` = identyfikator rekordu, w transakcji rekordu | `sent` |
| `customer_push` | `pwa` | `customerPushPort.push(…)`, `category 'quote'`, `sourceKey` = identyfikator rekordu; `pwa` zatwierdza samodzielnie | według odpowiedzi `pwa` |

Wpisy w dzwonku i w centrum są zatwierdzane razem z zamknięciem rekordu, więc
każdy jest doręczany dokładnie raz. Każdy e-mail jest wysyłany z
`messageId = quote_request_notification:<record id>`, a każdy push z
identyfikatorem rekordu jako kluczem, więc ponowienie po awarii między
przyjęciem wiadomości przez transport a zatwierdzeniem nie tworzy drugiej
wiadomości. Odpowiedź nadawcy przekłada się tak: `sent` → `sent`, `logged` →
`skipped_logged`, `deactivated` → `skipped_deactivated`, `no_transport` (albo
brak nadawcy) → `skipped_no_transport`, a `no_definition` → od razu `failed`.
Odpowiedź `pwa`: `enqueued` → `sent`, `skipped:customer_preference` →
`skipped_preference`, `skipped:no_subscription` → `skipped_no_subscription`,
`skipped:no_account` → `skipped_no_recipient`, a `skipped:switched_off` →
`skipped_deactivated`. Odbiorca, który przestał się kwalifikować albo nie ma
adresu e-mail dla e-maila, zamyka rekord jako `skipped_no_recipient`. Każdy
zgłoszony błąd jest nieudaną próbą: transakcja próby jest wycofywana, a próba
liczona w drugiej transakcji, z następną próbą odsuniętą o 1 min / 5 min /
30 min / 2 h; piąte niepowodzenie zamyka rekord jako `failed`, z błędem (najwyżej
2 000 znaków, adres odbiorcy zastąpiony przez `<recipient>`) w `last_error`.

Tytuły wpisów w dzwonku to `notifications.<change>.title`, zdania w centrum i w
push to `customerNotifications.<change>.title`, a tytuł push to
`customerPush.title` — wszystkie w `i18n/{en,pl}.json` tego modułu. Domyślne
treści e-maili są w `src/backend/email-templates/quote-notification-defaults.ts`
i trafiają do `emailDefaultsPort` przy starcie; definicje to
`transactionalEmails` w `src/manifest.ts`. Moduł deklaruje krawędzie
`degrades-without` do `admin_notifications`, `customer_notifications` i `pwa`.

**Historia.** `GET /api/v1/admin/quote-requests/:id/history` dodaje opcjonalną
tablicę `deliveries` (`quoteRequestDeliverySchema` w
`@endora-commerce/contracts`) do każdego wpisu, którego `eventIds` zawierają
wpis historii rekordów: `id`, `channel`, `recipient` (`kind`, `id`,
`displayName`, `''`, gdy osoby już nie ma), `status`, `attempts`, `lastError` i
`closedAt`. Wpis bez rekordów nie ma klucza `deliveries`. Klienckie
`GET /api/v1/quote-requests/:id` nigdy go nie zawiera.

E-mail *Wyślij PDF do klienta* (zob. *PDF oferty*) jest od tego wszystkiego
niezależny: jest wysyłany, gdy handlowiec czeka, i zapisywany jako osobny wpis
w Historii.

## Produkty zarchiwizowane nigdy nie są pozycjami zapytania

Produktu zarchiwizowanego akcją **Archiwizuj** modułu Catalog nie da się umieścić w zapytaniu
ofertowym żadną drogą; najpierw trzeba go przywrócić. Odpowiedź każdej z dróg:

- **Klient** — utworzenie zapytania, edycja szkicu i ponowne złożenie, a więc także zamiana
  koszyka, listy szybkiego zamówienia lub listy zakupowej na zapytanie oraz klonowanie zamówienia
  — dostaje `404 PRODUCT_NOT_FOUND`, dokładnie to, co produkt nieistniejący, więc nic o produkcie
  nie zostaje ujawnione.
- **Administrator** — `POST /api/v1/admin/quote-requests` (utworzenie w imieniu klienta) i
  `PATCH /api/v1/admin/quote-requests/:id` (modyfikacja) — dostaje `409 PRODUCT_ARCHIVED`
  („Produkt jest zarchiwizowany.”) z identyfikatorami zarchiwizowanych produktów w
  `details.productIds` i nic nie zostaje zapisane. Identyfikator produktu, który nie istnieje,
  nadal daje `404 PRODUCT_NOT_FOUND`. Pozycja niedostępna z innego powodu — wyłączona w kanale
  sprzedaży lub języku zapytania, poza oknem publikacji lub poza grupą odbiorców — jest tam nadal
  przyjmowana z ostrzeżeniem `PRODUCT_UNAVAILABLE_IN_SCOPE`.
- **Zamiana zaakceptowanej oferty na zamówienie**, gdy jej produkt zarchiwizowano po akceptacji,
  kończy się odpowiedzią `409`, zanim koszyk klienta zostanie zmieniony.

Cenniki to nie dotyczy: produkt zarchiwizowany nadal może mieć cenę w cenniku.

## Zamiana na zamówienie

`POST /api/v1/quote-requests/:id/convert-to-order` wypełnia koszyk klienta pozycjami zapytania
ofertowego w statusie `Approved`, w uzgodnionych cenach jednostkowych, i oznacza koszyk zapytaniem,
z którego został wypełniony. Zamówienie złożone z tego koszyka zapisuje je
(`source_quote_request_id`) — o ile zapytanie jest nadal w statusie `Approved`, a w koszyku wciąż
jest co najmniej jedna pozycja w uzgodnionej cenie; strona modułu zamówień opisuje, kiedy
oznaczenie przepada.
W jakim kanale i jakiej walucie powstaje koszyk oraz kto może zamienić ofertę w zamówienie, opisuje
sekcja [Strony oferty: oddział, osoba kontaktowa i płatnik](#parties).

Gdy powstaje zamówienie z wypełnionym `source_quote_request_id`, subskrybent wewnątrz modułu
przestawia źródłowe zapytanie ofertowe na `Completed` i wypełnia `converted_order_id`; nikt nie
jest powiadamiany — wystarcza potwierdzenie zamówienia. Zakończonego zapytania ofertowego nie można zamówić po raz drugi,
a konwersja jest odrzucana, dopóki którakolwiek pozycja nie ma uzgodnionej ceny jednostkowej
(zob. *Uzgodnione ceny*).
Subskrybent czeka, aż zamówienie zostanie zatwierdzone w bazie — najwyżej nieco ponad dwie
sekundy — i niczego nie kończy dla zamówienia innej organizacji.

Gdy ten moduł jest wyłączony, wypełniony wcześniej koszyk nadal można zamówić, w uzgodnionych
cenach, jako zwykłe zamówienie: nie zapisuje ono zapytania ofertowego, a zapytanie nie zostaje
zakończone.

### Łączenie pozycji jednego produktu {#consolidating-lines}

Oferta może zawierać jeden produkt w kilku pozycjach — w dwóch grupach albo w dwóch jednostkach
opakowania. Gdy ustawienie `quote_requests.consolidate_lines_on_conversion` jest włączone,
konwersja — wykonana przez klienta albo przez operatora akcją *Prepare customer basket* — przenosi
takie pozycje do koszyka jako **jedną pozycję**. Gdy jest wyłączone (domyślnie), każda pozycja
oferty jest osobną pozycją koszyka, jak dotąd.

- **Co jest łączone.** Pozycje z tym samym produktem, tym samym wariantem (pozycja bez wariantu
  łączy się tylko z inną pozycją bez wariantu), tą samą uzgodnioną ceną jednostkową porównywaną
  jako wartość (`10`, `10.0` i `10.0000` to jedna cena) i tą samą walutą. Jednostka opakowania nie
  należy do klucza.
- **Ilość** połączonej pozycji to suma ilości pozycji w sztukach bazowych, więc łączą się też
  pozycje wycenione w różnych jednostkach opakowania: 5 sztuk i jedno opakowanie po 3 dają
  8 sztuk. Pozycja koszyka pokazuje sztuki, jak każda pozycja przeniesiona z oferty.
- **Co zostaje osobno.** Pozycje różniące się ceną, wariantem lub walutą pozostają osobnymi
  pozycjami koszyka i nic nie jest odrzucane. Gdy suma ilości przekroczyłaby maksimum dla jednej
  pozycji (1 000 000 sztuk), pozycje nie są łączone i trafiają do koszyka bez zmian.
- **Kolejność.** Koszyk zachowuje kolejność oferty; połączona pozycja stoi w miejscu pierwszej
  pozycji, która do niej weszła.
- **Grupy.** Zamówienie złożone z koszyka umieszcza połączoną pozycję w grupie pierwszej pozycji,
  która do niej weszła. Grupa, której wszystkie pozycje weszły do pozycji z innej grupy, nie
  pojawia się w zamówieniu.
- **Oferta nigdy się nie zmienia.** Jej pozycje, rewizje, widoki klienta i operatora oraz PDF
  pozostają takie, jak w ofercie; łączony jest tylko koszyk.
- **Osobno dla każdego kanału sprzedaży.** Obowiązuje wartość kanału sprzedaży koszyka. Oferta bez
  zapisanego kanału, sprzed zapisywania kanału w ofertach, podlega ustawieniu kanału, w którym
  jest konwertowana. Zmiana dotyczy konwersji wykonanych po niej; koszyki już wypełnione
  i zamówienia już złożone pozostają bez zmian.
- **Zaokrąglenie.** Połączona pozycja jest zaokrąglana raz, połówkowo w górę, dla zamówionej
  ilości, jak każda pozycja. Suma zamówienia jest równa sumie oferty dokładnie wtedy, gdy żadne
  pozycje się nie łączą albo gdy ceny jednostkowe łączonych pozycji mają najwyżej dwa miejsca po
  przecinku. Przy cenach z trzema lub czterema miejscami po przecinku może się różnić tylko o to
  zaokrąglenie na pozycji — dwie pozycje 1 × 0,0050 dają razem 0,02, a jedna pozycja 2 × 0,0050
  daje 0,01.
- **Uzgodnienie obowiązuje dla sumy ilości.** Po połączeniu pozycja koszyka niesie uzgodnioną cenę
  tylko dla zsumowanej ilości. Zamówienie zachowuje ceny oferty, dopóki ta pozycja ma tę ilość;
  kupujący nie może wziąć części połączonej pozycji w uzgodnionej cenie, a dwie pozycje oferty
  w jednej cenie jednostkowej liczą się jako jedno zobowiązanie. Zmiana ilości wyprowadza pozycję
  z uzgodnienia dokładnie tak, jak wyprowadza z niego pozycję niepołączoną.
- **Ponowne zamówienie i tworzenie zamówienia przez administratora nigdy nie łączą pozycji**,
  niezależnie od ustawienia: łączy tylko konwersja z oferty.
- **Audyt.** Wpis audytu konwersji (`quote_request.convert_to_order` lub
  `quote_request.prepare_customer_basket`) zapisuje `itemCount` (pozycje koszyka),
  `quoteLineCount` (pozycje oferty) i `consolidateLines` (ustawienie w odczytanej wartości).
  `itemCount` w odpowiedzi to, jak dotąd, liczba pozycji koszyka. Gdy operator przygotowuje
  koszyk z mniejszą liczbą pozycji niż oferta, komunikat o powodzeniu mówi, że takie same pozycje
  zostały połączone.

## Utworzone przez administratora: zdarzenie i jego pochodzenie

Zapytanie ofertowe, które administrator tworzy przez `POST /api/v1/admin/quote-requests`, jest
ogłaszane na wewnętrznej szynie zdarzeń jako `rfq.created_by_admin.v1` — raz, po zapisaniu jego
wierszy:

| Pole | Znaczenie |
| --- | --- |
| `rfqId` | Nowe zapytanie ofertowe. |
| `organizationId` | Organizacja, dla której je utworzono. |
| `adminUserId` | Administrator, który je utworzył, albo `null`, gdy utworzył je kod serwerowy bez udziału administratora — zob. *Zapisy po stronie serwera*. |
| `origin` | To, co żądanie utworzenia niosło jako `origin`, albo `null`. |
| `baseQuoteRequestId` | Oferta bazowa oferty utworzonej na podstawie innej; w pozostałych przypadkach pola nie ma. |

Jest emitowane przy utworzeniu oferty, gdy jest ona jeszcze nieudostępniona: to ogłoszenie po
stronie operatora, które nie dociera do żadnego klienta. Udostępnienie nie emituje żadnego zdarzenia
na szynie.

`rfq.created.v1` pozostaje zdarzeniem zapytania przesłanego przez samego klienta i na tej ścieżce
**nie** jest emitowane, więc nic, co go nasłuchuje, nie zaczyna widzieć zapytań przygotowanych przez
administratora.

Żądanie utworzenia może nieść opcjonalne `origin: { type, id }`, mówiące, skąd zapytanie jest
tworzone — `type` to identyfikator nadawcy pisany małymi literami (litery, cyfry, podkreślenia),
`id` to UUID. Moduł sprawdza tylko kształt i przekazuje wartość dalej, nie czytając jej, razem ze
zdarzeniem: nie jest zapisywana, nie jest zwracana i niczego w zapytaniu nie zmienia. Moduł, który
rozpoznaje `type`, może na nią zareagować — moduł CRM wiąże takie zapytanie z szansą, z której je
utworzono. Endpoint klienta takiego pola nie przyjmuje.

Ekran tworzenia (`/quote-requests/new`) czyta to samo z adresu, gdy otwiera go inny ekran:
`originType` i `originId`, `organizationId` i `customerAccountId` do wstępnego wyboru klienta oraz
`returnTo`, czyli ścieżkę w Admin UI, do której wraca się po utworzeniu zapytania.

Ekrany, które go tak otwierają, oprócz ekranu szansy sprzedażowej:

- **Projekt.** Jego powiązane dokumenty oferują **Nowe zapytanie ofertowe**, które otwiera ten
  ekran z projektem jako źródłem (`originType=projects_project`), organizacją projektu jako
  oddziałem, gdy projekt ma dokładnie jedną, i drogą powrotu do projektu. Ten moduł przekazuje
  źródło dalej jak wyżej; to, czy nowe zapytanie zostanie potem podpięte do projektu, rozstrzyga
  reguła modułu Projekty, opisana na jego własnej stronie.
- **Zakładka Sprzedaż organizacji.** Ten moduł dodaje tam panel **Nowe zapytanie ofertowe**, widoczny
  dla osób obsługujących zapytania ofertowe, z jedną akcją o tej samej nazwie: otwiera ona ten
  ekran z organizacją jako oddziałem — płatnik ustawiany według zwykłych reguł, osobę
  kontaktową wybiera się na ekranie — i drogą powrotu do zakładki Sprzedaż, bez źródła. Po powrocie panel informuje
  *Utworzono zapytanie ofertowe …*, podając jego numer, z odnośnikiem, który je otwiera; gdy
  numeru nie da się odczytać, mówi to bez niego. Panel nie potrzebuje ani CRM, ani Projektów i sam
  wystarcza, aby zakładka Sprzedaż była dostępna. Znika, gdy ten moduł jest wyłączony.

## Zapisy po stronie serwera

Inny moduł, moduł nakładki (overlay) albo worker integracji (konektor ERP lub CRM) zapisuje
zapytanie ofertowe przez **`quoteRequestCommandPort`** — port zapisu agregatu QuoteRequest,
zadeklarowany jako `QuoteRequestCommandPort` w `@endora-commerce/contracts`. Nigdy nie zapisuje
sam do tabel tego modułu.

| Metoda | Akcja audytu | Co administrator robi w ten sam sposób |
| --- | --- | --- |
| `create(input, options?)` | `quote_request.create_on_behalf` | `POST /api/v1/admin/quote-requests` |
| `update(id, patch, options?)` | `quote_request.modify` | `PATCH /api/v1/admin/quote-requests/:id` |
| `setCustomFieldValues(id, merge, options?)` | `quote_request.custom_fields.update` | — (administrator wysyła wartości przez `PATCH`) |
| `assign(id, { adminUserId }, options?)` | `quote_request.assign` | `POST /api/v1/admin/quote-requests/:id/assign` |
| `reassign(id, { toAdminUserId, operationId, expectedAdminUserId, orUnassigned?, requireOpen?, journal? }, options?)` | `quote_request.assign` | jeden rekord `POST /api/v1/admin/quote-requests/bulk/assign` — zamiast odmawiać, odpowiada `moved`, `unchanged` albo `skipped` z powodem |
| `approve(id, { note? }, options?)` | `quote_request.approve` | `POST /api/v1/admin/quote-requests/:id/approve` |
| `cancel(id, { reason }, options?)` | `quote_request.cancel` | `POST /api/v1/admin/quote-requests/:id/cancel` |
| `sendDocument(id, input, options?)` | `quote_request.send_document` | `POST /api/v1/admin/quote-requests/:id/pdf/send` |

**Jedna ścieżka zapisu.** Każda metoda uruchamia to samo polecenie (Command), które uruchamia
endpoint administracyjny — zbudowane przez tę samą fabrykę i uruchamiane przez ten sam mechanizm —
więc oba zapisy nie mogą się różnić: jeden wpis audytu z tym samym stanem, te same wpisy historii
i rewizja, te same powiadomienia dla kupującego i zespołu — dostarczone raz — i to samo zdarzenie
(`rfq.created_by_admin.v1`, `rfq.modified.v1`, `rfq.approved.v1`, `rfq.canceled.v1`). Dane
wejściowe to treści żądań endpointów, walidowane tymi samymi schematami, a odmowy to błędy
endpointów z ich kodami.

**Kto zapisał.** Aktor jest ten z bieżącego kontekstu, nigdy parametr: administrator w żądaniu
administracyjnym albo pod `withSystemScopeActingFor`; aktor **system** pod `withSystemScope` w
workerze. Zapis bez administratora widnieje w historii zapytania jako *System* i zachowuje
bieżącego opiekuna, a zapytanie utworzone w ten sposób nie ma administratora tworzącego ani
przypisanego. Port nie sprawdza uprawnień — bramką jest wywołujący — więc nigdy nie rozwiązuj go
dla trasy dostępnej dla klienta.

**Opcje** (ostatni parametr każdej metody):

- `source` — kod pisany małymi literami, który nazywa integrację (`erp`, `pim.sync`, najwyżej
  64 znaki), zapisywany w polu `callerSource` wpisu audytu obok aktora. To on odróżnia dwie
  integracje, gdy obie zapisują jako system. Każda inna wartość jest odrzucana z
  `422 VALIDATION_FAILED`, zanim cokolwiek zostanie zapisane.
- `expectedVersion` — odczytana `version`; zapytanie, które się w międzyczasie zmieniło, jest
  odrzucane z `409 VERSION_CONFLICT`, tak jak przy `If-Match`. `create` i `sendDocument` ją
  pomijają.
- `extensions` — dane wejściowe dla hooków poleceń na danej akcji. Żadna akcja portu nie jest
  dostępna dla hooków (jedyną taką akcją modułu jest wysłanie zapytania przez kupującego, opisane
  niżej), więc każdy klucz jest odrzucany z `422 COMMAND_EXTENSION_UNCLAIMED`, zanim cokolwiek
  zostanie zapisane.

**Z workera podaj kanał.** `create` zakłada zapytanie w kanale `salesChannelId`, a bez niego w
kanale bieżącego żądania; worker nie ma żądania, więc bez `salesChannelId` utworzenie jest
odrzucane z `422 RFQ_SALES_CHANNEL_NOT_ALLOWED` (`no_channel`).

**Oferta utworzona przez port jest na początku nieudostępniona**, dokładnie tak jak oferta
utworzona przez operatora w panelu administracyjnym (zobacz [Oferty nieudostępnione i udostępnianie](#unshared-quotes-and-sharing)):
klient jej nie widzi i nie wychodzi żadne powiadomienie. Jej ważność jest przechowywana w dniach —
`expiresInDays`, a bez niego domyślna ważność z ustawień — i staje się datą dopiero przy
udostępnieniu. `update` nieudostępnionej oferty zapisuje dni i niczego nie mówi klientowi, a
`cancel` takiej oferty też przechodzi bez powiadomienia; zdarzenia są nadal emitowane, a
`sharedWithCustomer` w rekordzie pozwala subskrybentowi to sprawdzić. **Port nie może udostępnić
oferty:** robi to operator w panelu administracyjnym i dopiero wtedy klient dostaje
powiadomienie.

**Same wartości pól niestandardowych.** `setCustomFieldValues` przyjmuje `merge` — funkcję z
bieżących wartości na nowe — i uruchamia ją wewnątrz swojego polecenia. Moduł nie waliduje:
wywołaj `CustomFieldValuePort.validateAndMerge` wewnątrz `merge`. W odróżnieniu od `update` nie
zapisuje rewizji i nikogo nie powiadamia; wpis audytu wymienia zmienione klucze, nigdy ich
wartości, a `merge`, który niczego nie zmienia, niczego nie zapisuje.

**Celowo niedostępne:** ponowne przesłanie, przyjęcie lub odrzucenie rewizji oraz zamiana na
zamówienie. To decyzje samego kupującego, podejmowane w sklepie. Niedostępne jest też
udostępnienie oferty — to decyzja operatora w panelu administracyjnym.

**Gdy moduł jest wyłączony**, rozwiązanie portu kończy się bezpieczną odmową
`503 MODULE_DISABLED` i nic nie jest zapisywane. Moduł, który z niego korzysta, deklaruje
`quote_requests` w `dependencies` swojego manifestu albo jako krawędź `nonBindingDependencies`
`refuses-without` i rozwiązuje port przy każdym użyciu.

## Akcje dostępne dla hooków

Oba sposoby wysłania zapytania ofertowego przez kupującego są zadeklarowane jako dostępne dla hooków,
więc inny moduł — moduł nakładki wdrożenia albo zainstalowany pakiet — może brać w nich udział.
Utworzenie zapytania przez kupującego **jest** jego wysłaniem: jeden zapis zakłada zapytanie w
statusie *Pending*, z pozycjami, rewizją 1, wpisami historii o utworzeniu i wysłaniu oraz
powiadomieniami o nowym zapytaniu. Nie ma szkicu wysyłanego później. *Wyślij ponownie* to ten sam
zapis na pozycjach wcześniejszego zapytania: **nowe** zapytanie z wpisem o ponownym wysłaniu, które
nie zmienia wcześniejszego. W miarę możliwości zachowuje handlowca wcześniejszego zapytania (patrz
*Złóż ponownie*, czyli to samo *Wyślij ponownie*, wyżej), więc hook może zastać ustawione `assignedAdminUserId`; jego `assign` je
zastępuje.

Zarejestruj hook poleceń wobec referencji z `QUOTE_REQUEST_HOOKABLE_ACTIONS`
(`@endora-commerce/contracts`) i wymień `quote_requests` w `dependencies` swojego manifestu. Hook
`beforeCommit` działa wewnątrz transakcji zapisu: może zapisywać własne tabele albo uruchomić
polecenie przez `ctx.run` i może odrzucić zapis własnym kodem błędu, co wycofuje cały zapis. Odbiorca
`afterCommit` jest obsługiwany przez kolejkę dostarczeń platformy po zatwierdzeniu zapisu, co najmniej
raz. Jak hooki są uruchamiane, porządkowane i odrzucane, opisuje strona architektury *Command Bus*.
Ekran *Hooki poleceń* w panelu administracyjnym pokazuje każdą akcję, zarejestrowane na niej hooki
oraz oczekujące i nieudane wiersze kolejki dostarczeń.

| Akcja | Referencja | Zapisywana przez | Dane hooka |
| --- | --- | --- | --- |
| `quote_request.create` | `QUOTE_REQUEST_HOOKABLE_ACTIONS.create` | `POST /api/v1/quote-requests` oraz każde wywołanie `RfqCustomerPort.createForCustomer` w procesie (koszyk, lista zakupowa albo szybkie zamówienie zamienione na zapytanie, zamówienie skopiowane do zapytania) | `quoteRequestId`, `organizationId`, `customerAccountId`, `salesChannelId`, `assignedAdminUserId`, `itemCount`, a w `beforeCommit` także `assign(adminUserId)` |
| `quote_request.resubmit` | `QUOTE_REQUEST_HOOKABLE_ACTIONS.resubmit` | `POST /api/v1/quote-requests/:id/resubmit` | to samo, przy czym `quoteRequestId` to nowe zapytanie, oraz `sourceQuoteRequestId` |

Obie akcje oferują obie fazy. `quote_request.create` ogłasza po zatwierdzeniu `rfq.created.v1`;
`quote_request.resubmit` nie ogłasza zdarzenia domenowego, tak jak wcześniej. Wiersz kolejki dostarczeń zawiera te same identyfikatory co dane hooka, z
`assignedAdminUserId` takim, jaki był w chwili zatwierdzenia zapisu, i jest kierowany do organizacji
zapytania: jego odbiorca działa w kontekście przypiętym do tej organizacji. Oba zawierają **tylko
identyfikatory, kody i liczby**: nigdy notatki do zapytania, pozycji, produktów ani cen. Zapytanie
tworzone przez kupującego nie zapisuje wartości pól niestandardowych, więc żadne z nich ich nie
wymienia. Hook, który potrzebuje więcej, odczytuje zapytanie przez `quoteRequestReadPort` — po
zatwierdzeniu zapisu, bo ten port nie widzi otwartej transakcji. Żadna trasa ani port nie przekazuje
jeszcze tym akcjom danych rozszerzeń (`extensions`).

### Przypisanie wysłanego zapytania do opiekuna

Hook `beforeCommit` ustawia osobę przypisaną do zapytania **wewnątrz jego wysłania**, wywołując
`assign(adminUserId)` na swoich danych — nie przez endpoint administracyjny i nie drugim zapisem po
zatwierdzeniu, kiedy powiadomienie o nowym zapytaniu byłoby już ustalone dla osoby przypisanej w tamtej
chwili, czyli dla nikogo.

```ts
import { ERROR_CODES, QUOTE_REQUEST_HOOKABLE_ACTIONS as QR } from '@endora-commerce/contracts';

ctx.commandHooks([
  {
    id: 'route-to-representative',
    on: QR.create,
    phase: 'beforeCommit',
    handler: async ({ data }) => {
      for (const candidate of await myRoutingRule(data.customerAccountId, data.organizationId)) {
        try {
          await data.assign(candidate);
          return;
        } catch (error) {
          if ((error as { code?: string }).code !== ERROR_CODES.RFQ_ASSIGNEE_NOT_ELIGIBLE) throw error;
        }
      }
    },
  },
]);
```

- **Kogo można przypisać.** Obowiązuje ta sama reguła co wszędzie indziej (zob. *Kogo można przypisać
  do zapytania ofertowego* niżej). Każdy inny jest odrzucany z `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` i nic
  nie zostaje zapisane, więc hook może przechwycić ten błąd i spróbować kolejnego kandydata.
  Nieprzechwycony błąd odrzuca wysłanie zapytania, a kupujący widzi komunikat sformułowany dla niego
  (token `submission`).
- **Zmiana jest audytowana w tym samym zapisie.** `assign` uruchamia własne polecenie modułu,
  `quote_request.assign`, jako polecenie podrzędne wysłania: z osobnym wpisem audytu, z
  identyfikatorem modułu hooka w polu `callerSource`, obok niezmienionego wpisu `quote_request.create` lub `quote_request.resubmit`.
  Identyfikator modułu, który nie jest poprawnym kodem wywołującego (na przykład zaczyna się od `_`
  albo ma więcej niż 64 znaki), jest zapisywany po zamianie na taki kod: małe litery, każdy znak
  spoza `a-z`, `0-9`, `_`, `.` i `-` zastąpiony przez `_`, wszystko przed pierwszą literą pominięte
  (`module`, gdy nic nie zostaje), najwyżej 64 znaki — więc wysłanie zapytania nigdy nie zostaje z
  tego powodu odrzucone. Ponowne przypisanie obecnej osoby niczego nie zapisuje.
- **Powiadomienia trafiają do osoby przypisanej.** O nowym zapytaniu dowiadują się osoba przypisana i
  przedstawiciele handlowi organizacji (zob. *Powiadomienia*). Po `assign` powiadomienia są
  rejestrowane ponownie, w tej samej transakcji, więc osoba przypisana je dostaje.
- **Tylko w trakcie działania hooka.** `assign` zgłasza błąd, gdy zostanie wywołane gdziekolwiek
  indziej niż w trwającym hooku `beforeCommit` na akcji, której dane je zawierają. Hook uruchamiany po
  innym widzi wybór tamtego w `assignedAdminUserId`.

Edycja szkicu przez kupującego, jego odpowiedź na ofertę, zamiana na zamówienie i wszystkie zapisy
operatora nie są dostępne dla hooków.

### Kogo można przypisać do zapytania ofertowego

Jedna reguła, gdziekolwiek administrator zostaje wskazany jako osoba przypisana do zapytania —
w endpoincie administracyjnym `POST /api/v1/admin/quote-requests/:id/assign`, w
`quoteRequestCommandPort.assign` i w `assign` hooka. Administrator musi:

- być **aktywny** (nie dezaktywowany ani usunięty);
- mieć uprawnienie **`rfqs:handle`** (albo rolę z pełnymi uprawnieniami);
- **mieć dostęp do organizacji zapytania** — jego zakres administracyjny ją obejmuje, co dla
  przedstawiciela handlowego oznacza regułę przedstawiciela (przypisanie, roll-up albo organizacja,
  do której nikt nie jest przypisany).

Każdy inny jest odrzucany z `422 RFQ_ASSIGNEE_NOT_ELIGIBLE`, zanim cokolwiek zostanie zapisane.
Usunięcie przypisania (`null`, w porcie) jest zawsze dozwolone. Zapisanie oferty, zatwierdzenie i
anulowanie nadal czynią osobą przypisaną administratora, który to robi, bez sprawdzania reguły: w
endpointach administracyjnych ten administrator już ją spełnia.

## Zdarzenia oferowane webhookom wychodzącym

Moduł wnosi dwa typy zdarzeń do rejestru `webhookEventRegistry` modułu `webhooks`, więc
subskrypcja webhooka może je wskazać, dopóki oba moduły są włączone. Treść zdarzenia jest wysyłana
w całości; ścisłe schematy to `QUOTE_REQUEST_WEBHOOK_EVENT_SCHEMAS` w `@endora-commerce/contracts`.

| Zdarzenie | Kiedy jest wysyłane | Treść, poza `eventId` i `occurredAt` |
| --- | --- | --- |
| `rfq.created.v1` | Klient składa zapytanie ofertowe. Zapytanie utworzone przez administratora to `rfq.created_by_admin.v1`, którego webhookom się nie oferuje. | `rfqId` (UUID), `organizationId` (UUID) |
| `rfq.expired.v1` | Zadanie wygaszania (`RfqExpiryWorker.sweep()`) przenosi zapytanie ofertowe do statusu `Expired`. Jedno zdarzenie na zapytanie. Nic innego go nie wysyła, więc występuje tylko tam, gdzie to zadanie działa. | `rfqId`, `organizationId` |

- **Treść nie opuszcza instancji.** Zdarzenia niosą dwa identyfikatory i nic z samego zapytania:
  żadnej pozycji, ilości, ceny, notatki, klienta ani administratora. Odbiorca odczytuje zapytanie
  ofertowe przez API z własnymi uprawnieniami.
- **Dane jednej organizacji.** Subskrypcja obejmująca całą platformę dostaje zdarzenia wszystkich
  organizacji. Subskrypcja powiązana z organizacją dostaje tylko zdarzenia, których
  `organizationId` wskazuje tę organizację — nigdy innej.
- **Po zapisie.** `rfq.created.v1` jest wysyłane po zapisaniu zapytania, jego pozycji i historii;
  odrzucone zgłoszenie nie wysyła niczego. `rfq.expired.v1` jest wysyłane po zapisaniu zmiany
  statusu.
- **Gdy moduł jest wyłączony**, żaden z tych typów nie jest oferowany, a nowa subskrypcja na nie
  jest odrzucana; zapisane subskrypcje zostają i nic nie dostają, dopóki moduł nie zostanie
  włączony ponownie.

Żadne inne zdarzenie zapytań ofertowych nie jest dostarczane do webhooków: zatwierdzenie, zmiana,
anulowanie i zamiana na zamówienie są ogłaszane wyłącznie na działającej w procesie szynie zdarzeń.

## Pozycje na ekranie tworzenia zapytania ofertowego

Ekran panelu administracyjnego, na którym tworzy się zapytanie ofertowe w imieniu klienta
(`/quote-requests/new`, wysyłany jako `POST /api/v1/admin/quote-requests`), dodaje produkty na dwa
sposoby:

- **Przeglądaj produkty** otwiera wspólną przeglądarkę produktów panelu administracyjnego na
  zakładce **Aktywne**: katalog podzielony na strony, z zakładkami statusów i ich licznikami,
  filtrem typu i wyszukiwaniem po SKU, slugu lub nazwie. Zaznaczenie przetrwa zmianę strony,
  rozmiaru strony i filtrów, a **Dodaj N** dodaje każdy zaznaczony produkt jako pozycję o ilości 1
  — najwyżej 200 naraz. Produkty nieaktywne można dodać. Produkty zarchiwizowane nie są oferowane:
  przeglądarka nie ma zakładki Zarchiwizowane, a zakładka **Wszystkie** je pomija. Produkty
  nadrzędne typu grouped i bundle są widoczne z powodem i nie da się ich zaznaczyć. Produkt, który już jest w zapytaniu,
  można dodać ponownie jako osobną pozycję — na przykład, by umieścić go w drugiej grupie.
- **Szybkie dodawanie po nazwie lub SKU**, obok, dopisuje jeden produkt według tych samych zasad.
  Produkt zarchiwizowany pojawia się w wynikach jako nieaktywny, z powodem *zarchiwizowany*, tak
  jak na ekranie tworzenia zamówienia.

Bez uprawnienia `catalog:read` obie te opcje są nieaktywne i każda pokazuje podpowiedź.

Każda pozycja pokazuje nazwę i SKU produktu, edytowalną ilość (liczbę całkowitą), edytowalną
uzgodnioną cenę jednostkową i akcję usunięcia.

**Uzgodniona cena jednostkowa jest wstępnie wypełniana bieżącą ceną klienta** przez
`POST /api/v1/admin/price-books/resolve` dla wybranego klienta i ilości w pozycji. **Ceny pozycji są
pobierane partiami**: pozycje dodane razem — jednym zatwierdzeniem *Przeglądaj produkty* albo
wyceniane ponownie po zmianie klienta — trafiają do jednego żądania liczącego do 200 pozycji, przy
najwyżej dwóch żądaniach naraz, więc 1000 pozycji to około pięciu żądań. Każda odpowiedź jest
dopasowywana do pozycji po jej kluczu, nigdy po miejscu w odpowiedzi; pozycja, której odpowiedź nie
obejmuje, nie ma ceny. Cena jest wypełniana dopiero po wybraniu klienta z organizacją —
pozycje dodane wcześniej są wtedy uzupełniane — a odpowiedź jest stosowana tylko wtedy, gdy nadal
pasuje do produktu, ilości i klienta pozycji. Gdy żadna cena nie zostanie wyznaczona, pole zostaje
puste. **Cena wpisana ręcznie nigdy nie jest nadpisywana**: zmiana ilości jej nie zmienia. Cena
wypełniona wstępnie podąża natomiast za ilością: jest wyznaczana ponownie dla każdej nowej poprawnej
ilości i czyszczona, gdy tylko ilość przestaje być liczbą całkowitą równą 1 lub większą — nie
odpowiada już wtedy żadnej ilości — a po poprawieniu ilości jest wyznaczana ponownie. Zmiana
klienta czyści każdą cenę, która nie została wpisana ręcznie, i wyznacza ją ponownie dla nowego
klienta, więc taka cena może stać się pusta.

**Cena, której nie udało się pobrać, to nie „brak ceny”.** Gdy serwer odrzuca żądanie ceny, bo
wysłano zbyt wiele żądań (`429`), ekran czeka tak długo, jak każe nagłówek `Retry-After`
odpowiedzi — w tym czasie nie wysyła żadnego innego żądania ceny, bo wszystkie dzielą jeden limit —
i pyta ponownie. Błąd serwera lub utracone połączenie są ponawiane po 1, 2, 4 i 8 sekundach. Partia,
której żądanie się nie powiodło, jest ponawiana jako partia — tylko z tymi pozycjami, które nadal
zadają to samo pytanie (pozycja usunięta, wyceniona ręcznie lub ze zmienioną w międzyczasie ilością
zostaje pominięta) — najwyżej cztery razy; potem każda jej pozycja mówi *Nie udało się wczytać ceny.*
i oferuje **Spróbuj ponownie** dla tej pozycji. Pozycji z innych partii to nie dotyczy. Każda inna
odmowa od razu prowadzi do tego stanu.
Dopóki pozycja nie ma ceny, **Utwórz i udostępnij** pozostaje wyłączone i mówi, że części cen nie
udało się wczytać.

**Ofertę tworzą dwa przyciski**: **Zapisz bez udostępniania** tworzy ją jako nieudostępnioną, a **Utwórz
i udostępnij** tworzy ją i udostępnia klientowi — zob. *Oferty nieudostępnione i udostępnianie*.

**Niekompletna pozycja jest oznaczana, nigdy pomijana**; wysyłana jest każda pozycja widoczna na
ekranie. Pozycja z ilością, która nie jest liczbą całkowitą równą 1 lub większą, albo z ceną, która
nie jest liczbą równą 0 lub większą, blokuje oba przyciski, dopóki nie zostanie poprawiona albo
usunięta. Pozycję **jeszcze bez ceny** można zapisać: **Zapisz bez udostępniania** pozostaje dostępne, a
tylko **Utwórz i udostępnij** czeka, aż każda pozycja będzie miała cenę. Suma bieżąca liczy
pozycje, które mają i poprawną ilość, i cenę. Klient bez organizacji nadal wywołuje dotychczasowe
ostrzeżenie, bo zapytanie ofertowe jej wymaga.

**Ważność.** Pole *Ważne przez (dni od udostępnienia)* jest wypełniane domyślną wartością sklepu
(`quote_requests.default_validity_days`, odczytywaną z
`GET /api/v1/admin/quote-requests/create-defaults`). Puste pole albo 0 oznacza brak terminu. Dopóki
wartość domyślna się wczytuje albo gdy nie da się jej odczytać, pole pozostaje puste z podpowiedzią
*Domyślna ze sklepu*, a wartość domyślną nadaje ofercie serwer. Dopóki wartość domyślna się wczytuje
i nie wpisano liczby dni, **Utwórz i udostępnij** czeka.

**Kanał sprzedaży, w którym powstaje zapytanie,** wybiera się pod klientem, spośród aktywnych
kanałów sprzedaży organizacji klienta. Gdy organizacja ma dokładnie jeden, jest on wybrany z góry;
gdy ma kilka, wybierz jeden — do tego czasu oba przyciski pozostają nieaktywne.
Gdy organizacja nie ma żadnego aktywnego kanału sprzedaży, ekran to komunikuje, a oba przyciski
pozostają nieaktywne, dopóki organizacja nie zostanie przypisana do jednego z nich.
Kanał jest wysyłany jako `salesChannelId`: zapytanie jest w nim zapisywane, nazwy pozycji są brane
w domyślnym języku tego kanału, a dostępność produktów jest oceniana właśnie tam. W tym kanale
podpowiadane są też uzgodnione ceny, a wybór innego kanału czyści każdą cenę, która nie została
wpisana ręcznie, i wyznacza ją ponownie. Bez tego pola zapytanie
powstaje w kanale, który rozpoznało samo żądanie panelu administracyjnego — w kanale domyślnym
systemu, chyba że żądanie wskazuje inny nagłówkiem `X-Sales-Channel`. W obu przypadkach serwer
sprawdza kanał: kanał, który nie należy do aktywnych kanałów sprzedaży organizacji — nieznany,
przypisany tylko innym organizacjom albo nieaktywny — jest odrzucany z
`422 RFQ_SALES_CHANNEL_NOT_ALLOWED`, zanim cokolwiek zostanie zapisane, także wtedy, gdy nie wybrano
żadnego kanału, a kanał zastępczy do nich nie należy. Gdy nie da się odczytać kanałów organizacji —
odczyt się nie powiedzie albo zostanie odrzucony, na przykład przy błędzie sieci — ekran to
komunikuje i pokazuje przycisk **Ponów**, a oba przyciski pozostają nieaktywne,
dopóki kanały nie zostaną odczytane; w trakcie ponawiania przycisk jest nieaktywny. Uzgodnione ceny
są podpowiadane dopiero wtedy, gdy kanał jest już ustalony.

Gdy produkt z pozycji nie jest dostępny dla klienta w tym kanale — jest w nim wyłączony, poza oknem
publikacji albo poza swoją grupą odbiorców — zapytanie i tak powstaje, a odpowiedź wymienia tę
pozycję w `warnings` z kodem `PRODUCT_UNAVAILABLE_IN_SCOPE`. Ekran pozostaje wtedy otwarty i
wymienia te produkty pod nagłówkiem **Zapytanie ofertowe utworzone z ostrzeżeniami**, a **Otwórz
ofertę** przechodzi do niej; z tego miejsca zapytania nie da się wysłać drugi raz. Oferta jest
nieudostępniona, także po **Utwórz i udostępnij**: nic nie zostaje udostępnione, a ekran proponuje
**Udostępnij klientowi** obok **Otwórz ofertę**.

**Reguły widoczności produktów.** Gdy ten moduł jest włączony, pozycja
ograniczonego administratora, której produktu on nie widzi, jest odrzucana kodem
`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` na tym ekranie oraz — dla nowej pozycji
lub zmienionego wariantu — na zakładce **Modyfikacja**: pozycja jest oznaczona
*Poza Twoją kategorią widoczności. Usuń pozycję, aby kontynuować.*, komunikat
jest pokazywany raz, a oba przyciski tworzenia (na zakładce **Modyfikacja** —
**Zapisz rewizję**) pozostają nieaktywne, z powodem *Usuń oznaczone pozycje,
aby kontynuować.* pod nimi, dopóki oznaczona pozycja byłaby nadal wysłana; nic
nie jest zapisywane.
Produkt, który taki administrator widzi tylko przy cenie 0, ma oznaczenie
*brak ustalonej ceny* w polu wyboru produktu i w przeglądarce oraz przy pozycji,
dopóki nie ma ona uzgodnionej ceny powyżej 0 (cena oczekiwana przez klienta, od
której zaczyna pole na zakładce **Modyfikacja**, nie jest uzgodniona — kiedy
dokładnie oznaczenie znika, opisuje strona modułu reguł widoczności produktów).
Oznaczenie jest tylko informacją: nie blokuje zapisu, udostępnienia ani
akceptacji i nie wpływa na `QUOTE_INCOMPLETE`. Oba opisuje strona tego modułu.

## Panele na ekranie zapytania ofertowego

Strefa panelu administracyjnego `quote_request.detail.after` jest osadzona raz, na końcu ekranu
zapytania ofertowego, pod kartą z jego zakładkami, i przekazuje wkładowi `{ quoteRequestId }`.
Moduł dodaje panel, deklarując `zoneComponent('quote_request.detail.after', …)` we własnych
wkładach do panelu administracyjnego; ten moduł nie wymienia żadnego z nich i żadnego nie
importuje. Gdy nikt nic nie wnosi — nie ma takiego modułu, moduł jest wyłączony albo osoba nie ma
uprawnienia wymaganego przez panel — strefa nie renderuje niczego, a ekran jest dokładnie taki jak
bez niej.

Strefa panelu administracyjnego `quote_request.detail.sidebar` jest osadzona raz, w karcie panelu
bocznego obok zakładek, i przekazuje wkładowi ten sam `{ quoteRequestId }`,
a także `baseQuoteRequestId` dla oferty opartej na innej, którą czytający może otworzyć, oraz
`quoteRequestVersion`: wersję zapytania widoczną na ekranie, która rośnie przy każdym jego zapisie,
więc wkład wie, kiedy ponownie odczytać to, co z zapytania wynika. Każdy wkład jest
sekcją tej jednej karty. Panel boczny jest rysowany tylko wtedy, gdy coś go wypełnia, więc gdy
nikt nic nie wnosi, ekran ma jedną kolumnę — dokładnie taki jak bez strefy. Moduły CRM, Projekty
i Zadania wnoszą tu szansę, z którą zapytanie ofertowe jest powiązane, jego projekt i zadania;
wkłady do `quote_request.detail.after` działają bez zmian.

Strefa panelu administracyjnego `quote_request.create.origin` jest osadzona na górze ekranu
tworzenia i tylko wtedy, gdy ekran otwarto z innego rekordu (`?originType=&originId=`).
Przekazuje wkładowi `{ originType, originId }` dokładnie tak, jak ekran je otrzymał i jak wysyła
je w żądaniu utworzenia; identyfikatora zapytania jeszcze nie ma. Ten moduł nie odczytuje żadnej
z tych wartości, więc rekord nazywa moduł, do którego należy typ źródła: moduł Projekty mówi, z
którym projektem nowe zapytanie zostanie powiązane. Gdy nikt nic nie wnosi, ekran jest taki jak
bez strefy.

Inne moduły mogą też dodawać karty do ekranu zapytania ofertowego, między kartami `modify` a
`history` (po `overview` przy zamkniętym zapytaniu), przez strefę zakładek rekordu
`quote_request.detail.tabs`, która przekazuje wkładowi ten sam `{ quoteRequestId }`. Otwarta
karta jest częścią adresu (`?tab=`), a każdy zapis dodanej karty działa od razu. Jak to zrobić, wyjaśnia przewodnik *Zakładki rekordów w panelu* w części Architektura tej dokumentacji.

## Wyszukiwanie globalne

Wyszukiwanie globalne w panelu administracyjnym (paleta poleceń, ⌘K / Ctrl+K) znajduje zapytania ofertowe. Ten moduł udostępnia poniższe pola; to, które z nich są używane, wybiera się na ekranie konfiguracji wyszukiwania globalnego.

| Pole | Przeszukiwane domyślnie |
| --- | --- |
| Numer zapytania ofertowego | tak |
| Nazwa organizacji | tak |
| Imię i nazwisko lub e-mail klienta | tak |
| Uwagi klienta | nie |

Wynik pokazuje numer, organizację, datę złożenia i status, a jego wybranie otwiera zapytanie ofertowe. Zapytanie utworzone w panelu ma *Udostępnione* albo *Nieudostępnione* zamiast *Utworzone przez admina*. Zapytania ofertowe pojawiają się dla roli z uprawnieniem `rfqs:read` albo `rfqs:handle`, z taką samą widocznością organizacji jak na liście zapytań ofertowych.

## Po scaleniu organizacji {#when-organizations-are-merged}

Zapytania ofertowe i ich powiadomienia przechodzą do organizacji, która zostaje. Zachowuje ona
własne zasady zapytań ofertowych; jeśli ich nie ma, przejmuje zasady duplikatu. Zobacz *Scalanie
zduplikowanych organizacji* w dokumentacji modułu Organizacje.
