---
title: Zwroty
description: Zwroty i reklamacje (RMA) — zgłoszenie, weryfikacja, przesyłki zwrotne i rozliczenie według konfigurowalnego grafu statusów
---

# Zwroty (`returns`)

Zwroty i reklamacje (RMA). Obsługuje cykl życia sprawy zwrotu lub reklamacji dotyczącej
zrealizowanego zamówienia — zgłoszenie, weryfikację i nadanie numeru RMA, przesyłki zwrotne oraz
rozliczenie (zwrot pieniędzy, środki na koncie w sklepie, wymiana lub naprawa), łącznie z fakturą
korygującą. Działa na konfigurowalnym grafie statusów, tak jak moduł `orders`.

## API publiczne

Trasy administracyjne są chronione przez `returns:read` (odczyt) i `returns:write` (zmiany). Strona
sprawy pokazuje *Autoryzuj i nadaj numer RMA*, *Odrzuć* i *Przenieś do …* tylko tam, gdzie pozwala na to graf statusów,
a bez `returns:write` służy tylko do odczytu. Zamówienie jest linkiem dla osoby z uprawnieniem
`orders:read`, a faktura korygująca dla osoby z `invoices:read`.
Strona podaje klienta i organizację, dla której złożono sprawę, a dla osoby
z `customers:read` prowadzą do nich linki. Administrator, który nie może zobaczyć konta,
nie widzi nazwiska, a po usunięciu danych osobowych konta nie widzi go nikt. Pod każdym
produktem jest powód w języku administratora (także wyłączony od tego czasu), opis tak, jak
napisał go klient, i numer seryjny, każde z nich tylko wtedy, gdy je podano.
Zgłoszenie odrzuca tylko przycisk *Odrzuć*, który pyta o powód, a sprawę z widocznym formularzem
rozliczenia zamyka jej rozliczenie: żadne z nich nie ma przycisku *Przenieś do …*.

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/orders/:orderId/returnable` | klient | Pozycje, które można zwrócić, i warunki dla zamówienia |
| `GET\|POST /api/v1/orders/:orderId/withdrawal` | klient, który złożył zamówienie | Czy konsument może odstąpić od umowy / potwierdzone odstąpienie (zob. *Funkcja odstąpienia od umowy*) |
| `POST /api/v1/returns` | klient | Otwarcie sprawy zwrotu lub reklamacji — do zamówienia albo reklamacji bez niego (zob. *Reklamacje bez zamówienia na platformie*) |
| `GET /api/v1/returns/form-config` | klient | Co oferuje formularz: reklamacje bez zamówienia, dowód zakupu, klauzule, limity plików |
| `POST /api/v1/returns/uploads` | klient | Przesłanie jednego pliku (multipart) przed złożeniem sprawy (zob. *Załączniki*) |
| `POST /api/v1/returns/:id/attachments` | klient | Dodanie jednego pliku (multipart) do złożonej sprawy |
| `GET /api/v1/returns/:id/attachments/:attachmentId/file` | klient | Pobranie pliku sprawy, którą wywołujący może zobaczyć |
| `GET /api/v1/returns` | klient | Lista spraw wywołującego albo całej organizacji (zob. *Kto może zgłosić, zobaczyć i prowadzić sprawę*) |
| `GET /api/v1/returns/:id` | klient | Szczegóły sprawy (tylko komentarze widoczne dla klienta) |
| `POST /api/v1/returns/:id/comments` | klient | Odpowiedź w sprawie |
| `POST /api/v1/returns/:id/select-delivery-method` | klient | Wybór metody dostawy zwrotu |
| `POST /api/v1/returns/:id/attachments` | klient | Dołączenie pliku do sprawy |
| `POST /api/v1/returns/:id/cancel` | klient | Wycofanie sprawy |
| `GET /api/v1/returns/reasons` | klient | Aktywne powody do formularza w storefroncie |
| `GET /api/v1/returns/guest/availability` | anonimowo | Czy ten kanał przyjmuje reklamacje od gości (zob. *Reklamacje od gości*) |
| `POST /api/v1/returns/guest/verifications` | anonimowo | Wysłanie jednorazowego linku potwierdzającego adres e-mail |
| `POST /api/v1/returns/guest/sessions`, `DELETE …/sessions/current` | anonimowo | Wykorzystanie linku do rozpoczęcia sesji gościa / zakończenie sesji |
| `GET /api/v1/returns/guest/form-config`, `POST …/guest/uploads`, `POST …/guest/cases` | sesja gościa | Konfiguracja formularza gościa, przesyłanie plików i złożenie reklamacji |
| `GET /api/v1/returns/track`, `POST …/track/comments`, `POST …/track/attachments`, `GET …/track/attachments/:attachmentId/file` | link do śledzenia | Odczyt sprawy, odpowiedź, dodanie pliku, pobranie pliku — token jest przesyłany w nagłówku `X-Returns-Tracking-Token` |
| `GET /api/v1/admin/returns` | administrator | Lista spraw z filtrowaniem i wyszukiwaniem oraz licznikami dla każdego statusu |
| `GET /api/v1/admin/returns/export` | administrator | Eksport bieżącego widoku do CSV |
| `POST /api/v1/admin/returns/bulk-transition` | administrator | Masowa zmiana statusu (pomija niedozwolone) |
| `GET /api/v1/admin/returns/:id` | administrator | Szczegóły sprawy (łącznie z komentarzami wewnętrznymi) |
| `POST /api/v1/admin/returns/:id/authorize` | administrator | Nadanie numeru RMA i przejście do `authorized` |
| `POST /api/v1/admin/returns/:id/reject` | administrator | Odrzucenie z obowiązkowym powodem |
| `POST /api/v1/admin/returns/:id/transition` | administrator | Kontrolowana zmiana statusu |
| `GET\|POST /api/v1/admin/returns/:id/settlement` | administrator | Wstępne wypełnienie / wykonanie rozliczenia |
| `POST /api/v1/admin/returns/:id/settlement/preview` | administrator | Ile wyniosłoby rozliczenie; niczego nie zapisuje |
| `PUT /api/v1/admin/returns/:id/delivery-refused` | administrator | Oznaczenie, że przyjęcia przesyłki zwrotu odmówiono i towar nie został doręczony, albo usunięcie oznaczenia, przed rozliczeniem (zob. *Odmowa przyjęcia przesyłki*) |
| `PUT /api/v1/admin/returns/:id/corrective-invoice/replacement` | administrator (`returns:write`) | Wpisanie albo poprawienie numeru i daty dokumentu, który zastępuje fakturę korygującą czekającą na wystawienie (zob. *Rozliczenie rozpoczęte i niedokończone*) |
| `PUT /api/v1/admin/returns/:id/refund-payout` | administrator (`returns:write`) | Potwierdzenie, że zwrot wysyłany samodzielnie wypłacono (`paidOut: true`), albo cofnięcie potwierdzenia (`false`; zob. *Zwrot wypłacany przez człowieka*) |
| `POST /api/v1/admin/returns/:id/debit-note` | administrator (`returns:write`) | Wystawienie noty księgowej odszkodowania rozliczonej sprawy, której wystawienie się nie udało albo która czekała na moduł `invoices` (zob. *Opłata albo odszkodowanie potrącone na pozycji zwrotu*) |
| `PUT\|DELETE /api/v1/admin/returns/:id/consumer-withdrawal-mark` | administrator (`returns:write`) | Oznaczenie zwrotu jako odstąpienia konsumenta albo poprawienie oznaczenia / jego cofnięcie (zob. *Oznaczanie zwrotu jako odstąpienia konsumenta*) |
| `POST\|DELETE /api/v1/admin/returns/:id/alternative-consent` | administrator | Zapisanie / wycofanie zgody konsumenta na inne rozliczenie niż zwrot pieniędzy (zob. *Odstąpienie konsumenta od umowy*) |
| `GET\|PUT\|DELETE /api/v1/admin/returns/:id/refund-account` | administrator (`returns:write`) | Odczyt pełnego numeru rachunku, na który trafi zwrot pieniędzy dla konsumenta / zapisanie go, ze zgodą na przelew lub bez niej / usunięcie obu (zob. *Rachunek do zwrotu pieniędzy*) |
| `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept` | administrator (`returns:read`) | W ilu sprawach konta zostałby numer rachunku do zwrotu, gdyby konto usunięto teraz (zob. *Rachunek do zwrotu pieniędzy*) |
| `GET\|POST /api/v1/admin/returns/:id/comments` | administrator | Lista / dodanie komentarza (widoczność i powiadomienie; zob. *Powiadomienia*) |
| `GET /api/v1/admin/returns/notification-health` | administrator | Gdzie wiadomość o nowym zgłoszeniu nie trafia do nikogo (zob. *Powiadomienia*) |
| `GET /api/v1/admin/returns/withdrawal-readiness` | administrator | Czy klienci prywatni mogą zamawiać, choć żaden produkt nie jest oznaczony jako podlegający zwrotowi (zob. *Produkty podlegające zwrotowi*) |
| `GET\|POST /api/v1/admin/returns/:id/shipments` + `/:shipmentId/receive` | administrator | Przesyłki zwrotne |
| `GET /api/v1/admin/returns/:id/attachments/:attachmentId/file` | administrator | Pobranie pliku sprawy |
| `POST /api/v1/admin/returns/:id/guest/tracking-link` | administrator | Wysłanie gościowi nowego linku do śledzenia (zob. *Reklamacje od gości*) |
| `POST /api/v1/admin/returns/:id/guest/erase` | administrator (`returns:erase_personal_data`) | Natychmiastowe usunięcie danych osobowych gościa ze sprawy |
| `GET\|POST /api/v1/admin/returns/clauses`, `PATCH\|DELETE …/clauses/:id` | administrator | Klauzule formularza zwrotów (zob. *Klauzule*) |
| `GET\|POST /api/v1/admin/returns/list-views` | administrator | Własne zapisane widoki wywołującego i wszystkie udostępnione / zapisanie widoku |
| `PATCH\|DELETE /api/v1/admin/returns/list-views/:id` | administrator | Zmiana / usunięcie zapisanego widoku (właściciel albo administrator platformy w przypadku widoku udostępnionego) |
| `…/statuses`, `…/transitions`, `…/reasons`, `…/delivery-methods` | administrator | Konfiguracja |

## Kto może zgłosić, zobaczyć i prowadzić sprawę

W storefroncie zasięg kupującego wynika z jego roli w organizacji. Ten moduł deklaruje dwa uprawnienia
organizacji, które administrator organizacji nadaje poszczególnym rolom:

| Uprawnienie | Kod | Czy ma je *Członek* |
| --- | --- | --- |
| **Zgłaszanie zwrotów i reklamacji** | `returns.create` | tak (domyślne uprawnienie członka) |
| **Wyświetlanie zwrotów i reklamacji organizacji** | `returns.view_organization` | nie |

*Administrator* ma oba, tak jak ma każde uprawnienie. Jeden kod obejmuje zarówno zwroty, jak i
reklamacje: to jeden formularz i jedna trasa.

- **Zgłoszenie sprawy** (`POST /api/v1/returns`) wymaga `returns.create`. Bez niego żądanie zostaje
  odrzucone z kodem `403 ORGANIZATION_PERMISSION_REQUIRED`, wskazującym uprawnienie, zanim zamówienie
  zostanie odczytane; nic nie powstaje.
- **Do jakich zamówień można zgłosić sprawę**: do każdego zamówienia, które kupujący może odczytać —
  złożonego przez siebie oraz zamówienia współpracownika, gdy jego rola ma uprawnienie modułu `orders`
  **Wyświetlanie zamówień organizacji** (`orders.view_organization`). Zasada należy do modułu `orders`
  i działa przez `OrderReadPort.findByIdForCustomer`, więc zgadza się z listą zamówień. Zamówienie
  poza zasięgiem odpowiada `404` zarówno przy odczycie pozycji do zwrotu, jak i przy zgłoszeniu.
  Sprawa zgłoszona do zamówienia współpracownika jest zgłaszana w imieniu członka, który ją
  rozpoczął: to do niego trafiają jej e-maile, a współpracownik, który złożył zamówienie, widzi sprawę
  tylko z uprawnieniem `returns.view_organization`.
- **Wyświetlanie spraw** (`GET /api/v1/returns`, `GET /api/v1/returns/:id`): sprawy zgłoszone przez
  kupującego albo — z `returns.view_organization` — wszystkie sprawy jego organizacji, a w przypadku
  logowania centrali z włączonym roll-upem także jej poddrzewa. Roll-up poszerza zasięg, ale nigdy nie
  nadaje uprawnienia. Sprawa poza zasięgiem odpowiada `404`, nigdy `403`. Każda sprawa na liście
  zawiera `customerAccountId`, czyli członka, który ją zgłosił.
- **Prowadzenie sprawy** — komentowanie, dodawanie plików, wybór sposobu odesłania zwrotu i
  anulowanie — pozostaje w gestii członka, który ją zgłosił, niezależnie od uprawnień innych osób;
  każdemu innemu te żądania odpowiadają `404`. Żadne z nich nie wymaga `returns.create`, więc członek,
  którego rola straci to uprawnienie, nadal może prowadzić sprawy zgłoszone wcześniej. Odczyt pozycji
  zamówienia, które można zwrócić, również nie wymaga uprawnienia.

Przed wprowadzeniem ról organizacji każdy kupujący — także administrator — widział i zgłaszał sprawy
tylko do zamówień, które sam złożył. *Członek* zachowuje dokładnie ten zakres; administrator widzi
teraz wszystkie sprawy organizacji i może zgłosić sprawę do zamówienia współpracownika.

W storefroncie:

- **Zwroty** (`/returns`) to lista spraw, które członek może zobaczyć. Sprawa współpracownika jest
  oznaczona *Zgłoszone przez współpracownika*. **Zgłoś nowy zwrot** widzi tylko członek, którego
  rola ma `returns.create`; strona zamówienia pokazuje swój przycisk zwrotu lub reklamacji według
  tej samej reguły.
- Bez `returns.create` strona nowej sprawy (`/returns/new`) zamiast formularza wyjaśnia: *„Twoja rola nie obejmuje uprawnienia „Zgłaszanie zwrotów i reklamacji”, więc nie możesz zgłosić zwrotu ani reklamacji. Jeśli go potrzebujesz, poproś administratora organizacji.”*
- Sprawa współpracownika otwiera się tylko do odczytu. Strona nie pokazuje pola komentarza,
  dodawania załączników, wyboru metody dostawy zwrotu ani przycisku anulowania i wyjaśnia to w
  jednym zdaniu: *„To zgłoszenie złożył współpracownik. Możesz je przeglądać, ale dodawać wiadomości i wprowadzać zmiany może tylko osoba, która je złożyła.”* Wiadomości zgłaszającego są podpisane *Współpracownik*, a nie *Ty*.

Gdy moduł jest wyłączony, oba uprawnienia znikają z katalogu uprawnień organizacji i z efektywnych
uprawnień każdego członka; zapisane w roli nadanie zostaje zachowane i znów działa po ponownym
włączeniu modułu.

## Statusy i przejścia (konfigurowalne)

Cykl życia sprawy **konfiguruje się w panelu administracyjnym** (`return_statuses` i
`return_status_transitions`, wypełniane przy instalacji). Domyślnie:

- **new** (początkowy) → **authorized** → **received** → **resolved** → **closed** (końcowy)
- **rejected** (końcowy) — dostępny z new / authorized / received; **cancelled** (końcowy) — z new /
  authorized.

Przejścia są egzekwowane; statusu początkowego nie można zmienić; ze statusów końcowych nie prowadzą
żadne przejścia. Każde przejście emituje zdarzenia `return.status.*` before/after według szablonu i
trafia do dziennika audytu — z informacją, czy podano powód (`hasReason`), nigdy z jego treścią.

Klient i gość czytają status w języku strony, dowolnym języku włączonym na ekranie Języki: jego
nazwę w tym języku, potem nazwę zapisaną dla tego samego języka głównego, potem nazwę domyślną,
potem nazwę angielską, a na końcu kod.

W panelu status i powód zwrotu nazywa się w każdym języku włączonym na ekranie Języki: edytor ma
jedno pole na każdy język, a jedna nazwa wystarczy. Nazwa zapisana w języku, który nie jest już
włączony, jest nadal pokazana, a zapis ją zachowuje.

## Powiadomienia

Każda z poniższych wiadomości to wiadomość transakcyjna, którą operator edytuje i może wyłączyć w
**Maile transakcyjne** (grupa *returns*); domyślne treści są po angielsku i po polsku. Wiadomość
nazywa sprawę jej **oznaczeniem**: numerem RMA, gdy już go nadano, a do tego czasu znakiem `#` i pierwszymi ośmioma znakami identyfikatora sprawy
(`#3F9A21C0`). To samo oznaczenie jest tekstem odnośnika na liście spraw w panelu i tytułem strony
szczegółów, a wyszukiwarka w panelu znajduje po nim sprawę, z `#` albo bez.

| Wiadomość | Do kogo | Kiedy |
| --- | --- | --- |
| *Nowy zwrot lub reklamacja* (`return_new_case`) | adresy z ustawienia **Odbiorcy powiadomień o nowych zgłoszeniach** | po złożeniu sprawy |
| *Przyjęcie zwrotu lub reklamacji* (`return_submitted`) | klient, który złożył sprawę | po złożeniu sprawy |
| *Przyjęcie odstąpienia od umowy* (`return_withdrawal_acknowledgement`) | adres podany przez konsumenta oraz adres jego konta, jeśli jest inny | konsument odstępuje od umowy; zamiast *Przyjęcie zwrotu lub reklamacji*. Nie można go wyłączyć |
| *Anulowanie odstąpienia od umowy* (`return_withdrawal_cancelled`) | te same adresy | klient albo sklep anuluje odstąpienie; treść mówi, kto to zrobił. Nie można go wyłączyć |
| *Wiadomość w sprawie zwrotu lub reklamacji* (`return_comment_added`) | klient, który złożył sprawę | operator dodaje komentarz widoczny dla klienta z opcją *Powiadom klienta e-mailem* |
| *Zmiana statusu zwrotu lub reklamacji* (`return_status_entered`) | klient, który złożył sprawę | sprawa wchodzi w status oznaczony *E-mail do klienta po wejściu* |
| *Rozliczenie zwrotu lub reklamacji* (`return_settled`) | klient, który złożył sprawę | sprawa zostaje rozliczona |

**Język.** Wiadomość do klienta albo gościa, który złożył sprawę, jest pisana:

- **sprawa z zamówieniem** — w języku, w którym złożono zamówienie (zob. *Język zamówienia* w
  dokumentacji zamówień);
- **reklamacja klienta bez zamówienia** — w języku zapisanym na koncie, o ile kanał sprzedaży sprawy
  go oferuje, a w przeciwnym razie w domyślnym języku kanału;
- **reklamacja gościa** — w języku strony, na której gość poprosił o link; sprawa go zapamiętuje.
  Sprawa gościa złożona, zanim zaczęto go zapisywać, używa domyślnego języka kanału.

Kopia dla sklepu (*New return or complaint*) jest zawsze w domyślnym języku kanału.

- **Odbiorcy powiadomień o nowych zgłoszeniach** — ustawienie `returns.new_case_recipients` w
  **Ustawienia → Zwroty**, globalnie albo dla kanału sprzedaży (lista kanału zastępuje globalną).
  Używanych jest do 10 adresów. Wpis, który nie jest adresem e-mail, jest pomijany przy wysyłce i
  odnotowywany w dzienniku jako `invalid_recipient`; pozostałe adresy i tak dostają wiadomość. Dopóki
  dla kanału nie skonfigurowano żadnego adresu, strona **Zwroty → Workflow** pokazuje ostrzeżenie z
  odnośnikiem do ustawienia.
- **Potwierdzenie** — trafia do konta, które złożyło sprawę, także gdy zamówienie złożył
  współpracownik.
- **Komentarze** — nowy komentarz jest wewnętrzny, dopóki operator nie zaznaczy *Widoczny dla
  klienta*. *Powiadom klienta e-mailem* jest dostępne tylko dla komentarza widocznego, a API odrzuca
  je dla wewnętrznego (422 `VALIDATION_FAILED`, szczegół `notify_requires_customer_visible`).
  Komentarz dodany z tą opcją ma w wątku oznaczenie *Zlecono wysłanie e-maila*. Komentarze dodane
  przed tym wydaniem nigdy nie są wysyłane.
- **Wiadomości o statusie** — status oznacza się w kolumnie **E-mail do klienta po wejściu** na
  stronie **Zwroty → Workflow**. Wiadomość jest wysyłana, gdy operator albo platforma (na przykład
  przy odebraniu przesyłki zwrotnej) przeniesie sprawę w ten status; nigdy, gdy zrobi to sam klient
  (anulując swoją sprawę), i nigdy przy złożeniu sprawy — obejmuje to potwierdzenie, więc oznaczenie
  statusu początkowego działa tylko przy późniejszym przejściu w niego. Oznaczenie statusu niczego nie
  wysyła do spraw, które już go mają. *Authorized* i *Rejected* nie można oznaczyć: wysyłają własną
  wiadomość, więc klient dostaje jedną wiadomość na przejście.
- **Rozliczenie** (zgłoszenie #3284) — rozliczenie sprawy zawsze wysyła jedną wiadomość, która mówi,
  jak ją rozstrzygnięto: zwrot pieniędzy albo kredyt, o ile spadła kwota do zapłaty za nieopłacone
  zamówienie, kwota, o którą zmniejszył się dług na limicie
  kredytowym, i to, co zostaje do wypłaty, wymiana, naprawa albo zakończenie poza sklepem, oraz ile
  łącznie potrącono. Kredytu dla organizacji bez limitu kredytowego nie obiecuje: wiadomość i strona
  kupującego mówią, że sklep rozliczy tę kwotę z klientem. Zastępuje ona wiadomość o statusie dla tego przejścia, niezależnie od oznaczenia
  statusu. Nigdy nie mówi, że przelew został wykonany, i nigdy nie zawiera wewnętrznej notatki.
  Przeniesienie sprawy w *Resolved* bez rozliczenia podlega oznaczeniu statusu, jak każde inne.
- **Zwrot czy reklamacja** — *Akceptacja zwrotu lub reklamacji* i *Odrzucenie zwrotu lub
  reklamacji* nazywają to, co zgłosił klient. Ich teksty wybierają słowa przez
  `{{if isReturn}}…{{/if}}` i `{{if isComplaint}}…{{/if}}`; tekst zapisany przez Ciebie
  zostaje bez zmian.
- **Język wartości** — rodzaj (*Zwrot* / *Reklamacja*) jest odczytywany z tłumaczeń tego
  modułu w głównym języku wiadomości,
  o ile jest on włączony na ekranie Języki, więc stosowane jest Twoje tłumaczenie z ekranu
  Tłumaczenia; w przeciwnym razie jest po angielsku. Status jest nazywany w języku wiadomości, potem
  nazwą zapisaną dla tego samego języka głównego, potem swoją nazwą domyślną, a na końcu nazwą
  angielską.
- **Odnośniki** — odnośnik w wiadomości do klienta albo gościa otwiera sklep kanału sprzedaży tej
  sprawy: jego **Storefront URL** (`sales_channels.storefront_url`), a gdy kanał go nie ma albo
  wartość nie jest adresem http(s), `STOREFRONT_BASE_URL`. Strona otwiera się w języku
  wiadomości. E-maile o sprawie klienta mają przycisk do tej sprawy, a kopia dla sklepu przycisk do
  sprawy w panelu administracyjnym, gdy ustawiony jest `ADMIN_BASE_URL`. Treść, którą zapisano
  samodzielnie, pozostaje bez zmian.
- **Dzwonek w panelu** — każdy aktywny administrator, który może przeglądać zwroty (`returns:read`),
  dostaje jeden wpis na nową sprawę z jej rodzajem, oznaczeniem i datą złożenia oraz odnośnikiem do
  niej. Wpis nie podaje klienta ani organizacji. Gdy moduł **Admin notifications** (`admin_notifications`) jest
  wyłączony, żaden wpis nie powstaje i nic więcej się nie zmienia.
- **Goście** — sprawa złożona przez gościa (zob. *Reklamacje od gości*) ma własne wiadomości,
  wysyłane na potwierdzony adres i zawierające prywatny link do śledzenia sprawy zamiast odnośnika
  do konta:

  | Wiadomość | Kiedy |
  | --- | --- |
  | *Potwierdzenie adresu e-mail do reklamacji gościa* (`return_guest_verification`) | gość prosi o link do formularza reklamacji |
  | *Otrzymaliśmy reklamację (do gościa)* (`return_guest_submitted`) | gość składa sprawę |
  | *Wiadomość w sprawie reklamacji (do gościa)* (`return_guest_comment_added`) | operator dodaje widoczny komentarz z opcją *Powiadom klienta e-mailem* |
  | *Zmiana statusu reklamacji (do gościa)* (`return_guest_status_entered`) | sprawa wchodzi w status oznaczony *E-mail do klienta po wejściu* |
  | *Rozliczenie reklamacji (do gościa)* (`return_guest_settled`) | sprawa zostaje rozliczona: wymiana, naprawa albo zakończenie poza sklepem |
  | *Reklamacja autoryzowana (do gościa)* (`return_guest_authorized`) | sprawa zostaje autoryzowana |
  | *Reklamacja odrzucona (do gościa)* (`return_guest_rejected`) | sprawa zostaje odrzucona, z powodem |
  | *Nowy link do śledzenia reklamacji (do gościa)* (`return_guest_link_reissued`) | operator wysyła nowy link do śledzenia |

  Potwierdzenia adresu i potwierdzenia złożenia **nie można wyłączyć**: pierwsze jest jedynym
  sposobem, w jaki gość może rozpocząć reklamację, drugie — jedyną trwałą drogą gościa do sprawy.
  Potwierdzenie dla gościa wychodzi więc także wtedy, gdy `return_submitted` jest wyłączone dla
  posiadaczy kont. Pozostałe podlegają tym samym przełącznikom co ich odpowiedniki dla kont.
  Wiadomość *Nowy zwrot lub reklamacja* do sklepu nazywa gościa `{imię i nazwisko} (gość)` i nie
  podaje organizacji; wpis w dzwonku dla sprawy gościa trafia tylko do administratorów, którzy
  mogą widzieć sprawy gości. Po usunięciu danych osobowych gościa nic więcej nie jest do niego
  wysyłane.
  Link w każdej z tych wiadomości jest przyciskiem, a wersja tekstowa podaje sam adres. Treść
  zapisana przez operatora pozostaje bez zmian: dodaj do niej przycisk, którego adresem jest
  `{{var trackingUrl}}` (`{{var verifyUrl}}` w potwierdzeniu adresu).
- **Doręczanie** — wiadomości i wpisy w dzwonku są wysyłane z kolejki `returns-notifications` po
  zapisaniu czynności, która je wywołała, więc nigdy jej nie spowalniają, nie przerywają ani nie
  cofają. Nieudana wysyłka jest ponawiana; wiadomość, która już wyszła, nie jest wysyłana drugi raz.
  Wiadomość niewysłana — wyłączona, bez odbiorcy, bez serwera poczty — jest odnotowywana w dzienniku
  z powodem.

## Kto autoryzował sprawę

Wejście w status *Authorized* — przyciskiem **Autoryzuj**, przyciskami statusów w sprawie albo
akcją masową na liście — nadaje numer RMA, zapisuje czas i zapisuje administratora, który to zrobił.
Szczegóły sprawy pokazują to na karcie *Zgłoszenie* jako `{czas}, autoryzował(a) {imię i nazwisko}`; lista ma kolumnę **Autoryzował(a)**, według której nie można sortować, a eksport CSV
zawiera `reference` i `authorizedBy`.

- Administrator, którego konto już nie istnieje, jest pokazywany jako *były administrator*.
- Sprawy autoryzowane przed tym wydaniem zostały uzupełnione z dziennika audytu przy instalacji
  wydania. Gdy dziennik audytu nikogo nie wskazuje, autoryzujący jest pokazywany jako *nieznany*.

## Reklamacje bez zamówienia na platformie

Sklep może przyjmować reklamacje towarów kupionych przez klienta gdzie indziej — w sklepie
stacjonarnym, u dystrybutora, na innym marketplace. Włącz **Reklamacje bez zamówienia na
platformie** (`returns.off_platform_complaints_enabled`) w **Ustawienia → Zwroty**, globalnie albo
dla kanału sprzedaży. Domyślnie ustawienie jest wyłączone.

- **W storefroncie** — *Zgłoś zwrot lub reklamację* oferuje nad listą zamówień *Kupiłeś gdzie
  indziej? Złóż reklamację bez zamówienia*. Klient bez zamówień dostaje to jako główną akcję.
  Formularz pyta o produkt (do pięciu, każdy z ilością, powodem i opisem, opcjonalnie numerem
  seryjnym i z własnymi zdjęciami wady); klient dodaje i usuwa produkty w formularzu. Produkt nie
  musi być w katalogu — produkt wycofany ze sprzedaży zgłasza się nazwą modelu. Pole produktu
  wyszukuje w katalogu sklepu i przyjmuje też wpisaną nazwę modelu:
  produkt wybrany z podpowiedzi jest sprawdzany w kanale sprzedaży, a jego nazwa kopiowana do
  sprawy; bez JavaScriptu pole przyjmuje tylko nazwę modelu. Wybrany produkt, którego kanał nie
  sprzedaje, jest odrzucany przy tej pozycji, a nazwa zostaje, by wysłać ją ponownie jako wpisany
  model. Formularz pyta też o datę zakupu, opcjonalny numer paragonu lub faktury, dowód zakupu i
  inne dokumenty, dane kontaktowe i adres, na który produkt ma wrócić. Kontakt i adres są
  wypełnione z konta i jego adresu dostawy; zmiana w formularzu nie zmienia żadnego z nich.
  Formularz działa bez JavaScriptu.
- **Dowód zakupu** — przy włączonym **Wymagany dowód zakupu** (`returns.proof_of_purchase_required`)
  reklamacja bez zamówienia jest przyjmowana tylko z plikiem typu *Dowód zakupu*. Na sprawy do
  zamówień ustawienie nie wpływa.
- **Wyłączenie** — nowe reklamacje bez zamówienia są odrzucane (`403 RETURN_OFF_PLATFORM_DISABLED`);
  już złożone zostają i są prowadzone jak dotąd.
- **Sprawa** — to zawsze reklamacja, bez zamówienia i bez kwot. Lista w panelu oznacza ją *Kupione
  gdzie indziej* i pozwala filtrować po **Pochodzeniu**; szczegóły pokazują zakup, kontakt i adres
  zwrotny tak, jak podał je klient.
- **Ponowne wysłanie** — formularz niesie klucz zgłoszenia, więc ponowne wysłanie (podwójne
  kliknięcie, przycisk *Wstecz* przeglądarki) zwraca już złożoną sprawę. Klucz zostaje razem
  z odpowiedziami, gdy formularz wraca po błędzie. Klient, który wysyła go ponownie, bo
  odpowiedź nie dotarła, też dostaje tamtą sprawę, razem z jej plikami. Strona mówi, że sprawa
  była już złożona, i pokazuje ją tak, jak przyszła za pierwszym razem; późniejsza zmiana
  w formularzu nie jest do niej dopisywana. Formularz otwarty od nowa to nowa sprawa. Tak samo
  działa reklamacja gościa oraz zwrot lub reklamacja do zamówienia.

## Reklamacje od gości

Sklep, który przyjmuje reklamacje bez zamówienia na platformie, może przyjmować je także od osób
**bez konta klienta** — kogoś, kto kupił produkt w sklepie stacjonarnym albo u dystrybutora i nigdy
się nie zarejestrował. Włącz **Reklamacje od gości** (`returns.guest_complaints_enabled`) w
**Ustawienia → Zwroty**, globalnie albo dla kanału sprzedaży. Domyślnie ustawienie jest wyłączone i
działa tylko wtedy, gdy dla tego samego kanału włączone są **Reklamacje bez zamówienia na
platformie**: bez nich opcja dla gości nigdzie się nie pojawia, a reklamacja gościa jest odrzucana
(`403 RETURN_GUEST_COMPLAINTS_DISABLED`).

- **W storefroncie** — niezalogowany odwiedzający, który otwiera obszar zwrotów albo formularz
  *kupione gdzie indziej*, dostaje wybór: *Zaloguj się* (po zalogowaniu wraca na tę samą stronę)
  albo *Kontynuuj bez konta*. Przy wyłączonym ustawieniu jest kierowany do logowania, jak dotąd.
- **Potwierdzenie adresu e-mail** — gość wpisuje adres e-mail i dostaje jednorazowy link ważny
  60 minut. Strona odpowiada tymi samymi słowami bez względu na adres, więc nigdy nie zdradza, czy
  adres ma konto; gdy ma, sama wiadomość (którą widzi tylko właściciel adresu) dodaje, że
  reklamacje złożone po zalogowaniu pojawiają się na koncie. Nowszy link zastępuje poprzedni.
  Prośby są ograniczane na adres i na klienta, bez informowania o tym odwiedzającego. Otwarcie linku
  pokazuje stronę *Kontynuuj*; link zostaje wykorzystany dopiero po kliknięciu, więc skaner poczty,
  który otwiera odnośniki, go nie zużyje.
- **Sesja gościa** — kliknięcie rozpoczyna 24-godzinną sesję gościa w tym kanale sprzedaży,
  przechowywaną w ciasteczku przeglądarki. Link, który już nie działa, pokazuje stronę z propozycją
  wysłania nowego; adres jest wypełniony tylko wtedy, gdy o link prosiła ta sama przeglądarka. Gdy
  przeglądarka ma jeszcze aktywną sesję gościa, po prostu przechodzi do formularza.
- **Formularz** — formularz *kupione gdzie indziej* z niezmienionymi zasadami: produkty, dane
  zakupu, dowód zakupu, klauzule i pliki. Adres e-mail jest tym potwierdzonym i nie można go
  zmienić; imię i nazwisko, telefon i adres zwrotny gość wpisuje sam, nic nie jest wypełniane z
  góry. Gość składa tylko reklamacje — nigdy zwrot i nigdy do zamówienia na platformie. Do 5 spraw
  na sesję i 10 na adres w ciągu 24 godzin.
- **Sprawa** — **nie ma konta klienta ani organizacji** i nigdy nie jest przypisywana do konta,
  nawet gdy jej adres e-mail pasuje do jakiegoś konta albo gość jest przy składaniu zalogowany.
  Klient, którego adres ma sprawa, nie widzi jej na swoim koncie.
- **Link do śledzenia** — strona potwierdzenia i każda wiadomość do gościa zawierają prywatny link
  do strony ze sprawą: jej statusem, powodem odrzucenia, jeśli jest, produktami, zakupem, danymi
  kontaktowymi i adresem w podanej postaci, widocznymi komentarzami i plikami. **Każdy, kto ma link,
  widzi sprawę**, i strona to mówi. Dopóki sprawa jest otwarta, gość odpowiada i dodaje tam pliki
  (do 20 komentarzy na sprawę w ciągu 24 godzin); po zamknięciu strona jest tylko do odczytu. Link
  przestaje działać **90 dni po zamknięciu sprawy**, po usunięciu danych gościa albo po zastąpieniu
  go nowym; niedziałający link pokazuje jedną neutralną stronę, która nie mówi, czy sprawa istnieje.
- **Wysłanie nowego linku do śledzenia** — na stronie sprawy *Dane gościa → Wyślij nowy link do
  śledzenia* (z `returns:write`) wysyła nowy link na potwierdzony adres i od razu unieważnia stary.
  Użyj tego, gdy gość zgubił link albo przez pomyłkę go komuś przekazał. Zmiana sekretu sesji
  platformy (`SESSION_COOKIE_SECRET`) unieważnia od razu wszystkie linki gości; wyślij nowe linki
  gościom, których sprawy są jeszcze otwarte.
- **Kto widzi sprawy gości** — tylko administratorzy, którzy mogą widzieć sprawy wszystkich
  organizacji. Administrator ograniczony do części organizacji i przedstawiciel handlowy nie znajdą
  spraw gości na liście, w jej licznikach, w wyszukiwarce, w eksporcie ani w zapisanych widokach, a
  otwarcie takiej sprawy po adresie daje odpowiedź *nie znaleziono*. Na liście sprawa gościa jest
  oznaczona *Gość*, a filtr **Pochodzenie** oferuje *Kupione gdzie indziej – gość* i *Kupione gdzie
  indziej – klient* obok *Zamówienie na platformie* i *Kupione gdzie indziej*. Wyszukiwarka znajduje
  sprawy gości po dokładnym adresie e-mail z kontaktu. Eksport CSV ma kolumnę `guest`. Na stronie
  sprawy karta kontaktu pokazuje *Potwierdzony e-mail*, do kiedy działa link do śledzenia i kiedy
  zostaną usunięte dane osobowe; komentarze gościa mają oznaczenie *Gość*.
- **Rozliczenie** — jak każda reklamacja bez zamówienia na platformie: *Wymiana*, *Naprawa* albo
  *Rozliczono poza platformą* (zob. *Rozliczenie sprawy bez zamówienia na platformie*).

### Usuwanie danych osobowych gościa

Gość nie ma konta, które można usunąć, więc platforma usuwa ze sprawy jego dane kontaktowe, adres
zwrotny i pliki po określonym czasie od jej **zamknięcia** — od wejścia w status końcowy
(*Closed*, *Rejected* albo *Cancelled*). Ten czas to **Przechowywanie danych gości (dni)**
(`returns.guest_data_retention_days`), domyślnie 90; wartość poniżej 30 jest traktowana jako 30, a
powyżej 3650 jako 3650. Produkty, dane zakupu, statusy, komentarze i rozstrzygnięcie zostają w
dokumentacji sklepu, bez powodu, który operator wpisał przy kwocie potrąconej na pozycji; sprawa pokazuje, kiedy usunięto jej dane, a jej link do śledzenia przestaje
działać.

- **Zamykaj rozliczone sprawy.** Czas liczy się od zamknięcia, nie od rozliczenia: sprawa
  pozostawiona w statusie *Resolved* przechowuje dane gościa bez końca. Ponowne otwarcie zamkniętej
  sprawy przesuwa usunięcie na okres po jej następnym zamknięciu.
- **Na żądanie** — gdy gość prosi o wcześniejsze usunięcie danych, znajdź jego sprawy, wyszukując na
  liście jego adres e-mail, a potem w każdej wybierz *Dane gościa → Usuń dane osobowe* i potwierdź.
  Działa w każdym statusie, nie można tego cofnąć, a do gościa nie zostanie już wysłana żadna
  wiadomość. Wymaga uprawnienia **Usuwanie danych osobowych gości w zwrotach i reklamacjach**
  (`returns:erase_personal_data`, które wymaga `returns:read`); nadaj je w **Rolach administratorów**
  osobom obsługującym żądania osób, których dane dotyczą.
- **Wyłączony moduł** — usunięcie, którego termin przypada, gdy moduł `returns` jest wyłączony,
  zostaje odłożone do pierwszego codziennego przebiegu `returns-maintenance` po jego ponownym
  włączeniu; zob. sekcję *Dane osobowe w wyłączonym module* przewodnika *Cykl życia modułu*.
- **Anonimizacja konta klienta nie dotyczy spraw gości** z tym samym adresem e-mail: nie należą do
  tego konta. Usuń ich dane osobno, jak wyżej.
- **Zapisy potwierdzeń** — adresy wpisane w storefroncie są usuwane po 7 dniach od prośby, bez
  względu na to, czy złożono sprawę.
- **Reguły wdrożenia** — reguła, która na pewien czas odrzuca każdy zapis, zapisana jako middleware
  poleceń `admit` z `'*'` albo prefiksem, nie zatrzymuje ani przebiegu, ani usunięcia na żądanie.
  Wstrzymać je może tylko reguła, która wymienia `return_case.guest_data.erase` dokładnie, np. z
  powodu blokady prawnej; przebieg kończy się wtedy błędem przy każdym uruchomieniu, a dane zostają,
  dopóki reguła ich nie przepuści.

## Załączniki

Klient dołącza do sprawy pliki: zdjęcia, dowód zakupu i inne dokumenty. JPEG, PNG, WebP lub PDF, do
10 MB każdy, do 30 MB na jedno wysłanie i 10 plików na sprawę. Typ jest sprawdzany na podstawie
zawartości pliku, nie jego nazwy.

- **Przesyłanie** — plik jest najpierw przesyłany (`POST /api/v1/returns/uploads`), a potem
  składany razem ze sprawą (`attachments: [{ uploadId }]`); plik przesłany i nigdy niezłożony jest
  usuwany po 24 godzinach. Po złożeniu sprawy klient dodaje pliki na jej stronie
  (`POST /api/v1/returns/:id/attachments`). Odrzucony plik dostaje odpowiedź
  `422 RETURN_ATTACHMENT_REJECTED` z powodem.
- **Plik jednego produktu** — zdjęcie wady może należeć do jednej pozycji sprawy: wyślij
  `attachments: [{ uploadId, line }]`, gdzie `line` to pozycja w `lines` żądania (od 0), albo
  `returnCaseItemId` przy pliku dodanym później. Pozycja, której sprawa nie ma, jest odrzucana z
  powodem `unknown_line`. Plik bez pozycji należy do całej sprawy; strona sprawy w panelu pokazuje
  pliki pozycji przy tym produkcie, a pozostałe w *Załącznikach*.
- **Kto je widzi** — pliki są przechowywane prywatnie: pobierają je tylko klient, który złożył
  sprawę, współpracownik, który może widzieć sprawy organizacji, i administratorzy z `returns:read`.
  Są udostępniane do pobrania, nigdy nie są wyświetlane na stronach sklepu.
- **Pliki gościa** — gość przesyła pliki w sesji gościa przed złożeniem sprawy, a potem przez link do
  śledzenia, z tymi samymi typami i limitami. Pobierają je tylko link do śledzenia tej sprawy i
  administratorzy, którzy mogą widzieć sprawy gości; pliku przesłanego w jednej sesji gościa nie
  może złożyć inna sesja ani klient. Pliki gościa są usuwane razem z jego danymi osobowymi.
- **Zmiana w tym wydaniu** — `attachmentAssetIds` w `POST /api/v1/returns` i treść JSON
  `{ assetId }` w `POST /api/v1/returns/:id/attachments` zostały usunięte: prześlij plik, a potem
  wyślij `attachments: [{ uploadId }]`, albo wyślij plik jako multipart na `/:id/attachments`. Stare
  wywołania wiązały dowolny identyfikator zasobu bez sprawdzenia, a nic nie wyświetlało tego
  powiązania. Załączniki zapisane po staremu zostają w bazie danych, z typem *Inne*, ale nie są
  wyświetlane w sprawie i nie da się ich pobrać.

## Klauzule

**Zwroty → Warunki** (także w palecie poleceń) zawiera klauzule wyświetlane w formularzu zwrotów:
etykietę, treść i opcjonalnie link do pełnych warunków, w każdym języku, dla zwrotów, reklamacji
albo obu, we wszystkich kanałach sprzedaży albo w jednym. Klauzula *Wymaga akceptacji* — klient ją
zaznacza, a bez tego sprawa jest odrzucana — albo jest *Tylko informacją*.

- Sprawa zapisuje wyświetlone z nią klauzule w wyświetlonym języku, z czasem akceptacji; szczegóły w
  panelu pokazują je w sekcji *Wyświetlone warunki*.
- Zmiana treści lub linku klauzuli rozpoczyna nową wersję. Klient, który wysyła formularz, gdy
  warunki się zmieniły, jest proszony o ponowne przeczytanie i akceptację
  (`422 RETURN_CLAUSES_NOT_ACCEPTED`).
- Edytor ma kartę dla każdego języka włączonego na ekranie Języki oraz dla każdego innego języka,
  który klauzula już zawiera.
- Etykieta i treść są wymagane w języku domyślnym. Klient widzi je razem w języku strony —
  dowolnym języku włączonym na ekranie Języki — potem w języku zapisanym dla tego samego języka
  głównego, potem po angielsku, a na końcu w pierwszym języku, który ma obie. Sprawa zapisuje
  język, w którym je pokazano — angielski, gdy klauzula nie ma tekstu w języku strony.

## Rozliczenie sprawy bez zamówienia na platformie

Reklamacja bez zamówienia na platformie nie ma płatności do zwrotu ani faktury do korekty.
**Rozlicz** oferuje *Wymianę*, *Naprawę* i *Rozliczono poza platformą* — to ostatnie dla
reklamacji, którą sklep rozwiązał inaczej (zwrot w sklepie, bon). Wymaga notatki, jak to zrobiono,
widocznej tylko dla zespołu. Zwrot pieniędzy, kredyt kupiecki i faktura korygująca są odrzucane
(`422 RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM`). *Rozliczono poza platformą* przenosi sprawę do
*Rozwiązanej* z każdego otwartego statusu.

## Usuwanie danych osobowych

Gdy konto klienta zostaje zanonimizowane, jego sprawy zachowują pozycje, dane zakupu i komentarze,
a tracą dane kontaktowe, komentarz wysłany z odstąpieniem, adres zwrotny, numer rachunku do zwrotu (chyba że może jeszcze nastąpić przelew; zob. *Rachunek do zwrotu pieniędzy*), wszystkie pliki, powód, który operator wpisał przy kwocie
potrąconej na pozycji, notatki operatora o odstąpieniu (jak je otrzymano, dlaczego wyłączono je z
terminu zwrotu i treść dowodu zgody konsumenta; daty, osoba i to, na co się zgodzono, zostają), powód
ze zwrotu oznaczonego jako odstąpienie konsumenta, i
powód podany w oświadczeniu o niepotwierdzonym zwrocie pieniędzy. Ten ostatni
przechowuje moduł `payments`: jeśli jest wtedy wyłączony, powód usuwa codzienny przebieg
`returns-maintenance`; tak samo usuwa powód podany już po usunięciu danych.
Dziennik audytu zapisuje to jako `payment.erase_refund_statement_reason`. Wystawiona już nota księgowa zachowuje własną kopię powodu potrącenia: jest
dokumentem księgowym. Sprawa pokazuje, kiedy to nastąpiło. Dzieje
się tak również przy wyłączonym module `returns`: wtedy raz dziennie robi to platforma. Inaczej jest ze
sprawami gości i z przesłanymi plikami, których nikt nie dołączył do sprawy: te czekają, aż moduł
zostanie ponownie włączony. Sprawy gości z tym samym adresem e-mail nie należą do konta i nie są
zmieniane; zob. *Usuwanie danych osobowych gościa*.

Reguła wdrożenia, która na pewien czas odrzuca każdy zapis — przełącznik prac serwisowych, tryb tylko
do odczytu na weekend — zapisana jako middleware poleceń `admit` z `'*'` albo prefiksem, nie
zatrzymuje tego usunięcia. Wstrzymać je może tylko reguła, która wymienia
`return_case.erase_personal_data` dokładnie, np. z powodu blokady prawnej; dane zostają wtedy, dopóki
reguła ich nie przepuści.

## Reset danych demo {#demo-reset}

`demo reset` usuwa sprawy zwrotów organizacji demo razem z ich załącznikami, a także
nieprzypisane przesłane pliki organizacji demo (pliki wysłane, ale nigdy niedołączone do sprawy).
Wiersze są usuwane w transakcji resetu. Pliki, na które wskazują, są usuwane z magazynu obiektów
po zatwierdzeniu resetu, więc reset, który został odrzucony, nie usuwa żadnego pliku.

Raport podaje te pliki w wierszu dotyczącym spraw zwrotów, a na końcu mówi, co się z nimi stało.
Na przykład:

```text
return cases of the demo organisation; 3 attachment files to remove from storage: local returns/<organizationId>/ 2 (1 unclaimed upload), local returns/guest/ 1

Files in storage:
  returns — 2 removed, 1 left
      left: local returns/guest/<attachmentId> — <reason>
```

Plik zostaje, gdy magazyn jest nieosiągalny albo gdy moduł zwrotów lub biblioteka mediów są
wyłączone. Sam reset i tak się powiódł. Jego raport jest wtedy jedynym śladem po pliku: ponowny
reset go nie znajdzie, bo wiersza już nie ma. Usuń go ręcznie, w backendzie i pod kluczem, które
podaje ta linia:

- `local` — w katalogu bazowym biblioteki mediów (ustawienie `assets.local.base_dir`).
- `s3` — w buckecie ustawionym w `assets.s3.bucket`.
- `gcs` — w buckecie ustawionym w `assets.gcs.bucket`.

Ustawienia `assets.s3.prefix` i `assets.gcs.prefix` nie dotyczą tych kluczy. Pliki pozostawione
przez resety z wcześniejszych wydań zostają na miejscu; ich prefiksy podają raporty tamtych
resetów. Pod `returns/guest/` są też pliki spraw prawdziwych gości, więc usuń stamtąd tylko pliki,
których nie wskazuje już żaden wiersz `return_case_attachments`.

## Najważniejsze zachowania

- **Uprawnienie do zwrotu i okres bezpłatnego zwrotu** — sprawę można otworzyć, gdy zamówienie
  osiągnie status kończący realizację; okres bezpłatnego zwrotu (`returns.free_return_days`,
  domyślnie **14**, ustawowy termin na odstąpienie od umowy z art. 9 dyrektywy 2011/83) liczy się
  od tej chwili; koszt odesłania zwrotu złożonego w tym okresie pokrywa sklep (zob. *Dokąd wraca
  towar i kto pokrywa koszt* poniżej). Tą chwilą jest realizacja
  zamówienia zapisana przez moduł `orders` (`orders.completed_at`), której późniejsza edycja
  zamówienia nie przesuwa; we wcześniejszych wydaniach była nią ostatnia edycja zamówienia. Zob. *Liczenie
  terminów* poniżej.
- **Numeracja RMA** — `${prefix}${sequence}${suffix}` z `returns.rma_number_prefix` /
  `returns.rma_number_suffix`, nadawana przy autoryzacji, unikalna i nigdy nieużywana ponownie.
- **Zwroty częściowe i wielokrotne** — ilość w każdej pozycji jest ograniczona do pozostałej ilości
  możliwej do zwrotu, bez ilości objętych już sprawami, które nie zostały odrzucone ani anulowane.
  Odstąpienie konsumenta może objąć także sztuki, które po reklamacji zostały u klienta: zobacz
  [Rozlicza odstąpienie po reklamacji](./consumer-withdrawals.md#complaints).
- **Kwota zwrotu na listach** (zgłoszenie #3800) — dopóki sprawa nie jest rozliczona, lista *Zwroty*
  kupującego i lista w panelu pokazują, ile sprawa ma zwrócić: jej pozycje oraz, przy odstąpieniu od
  całego zamówienia, dostawę i dopłatę za płatność, z dopiskiem *(oczekiwana)* albo *(oczekiwany)*.
  Kreska stoi tam, gdzie kwoty nie ma: w sprawie zakończonej bez rozliczenia albo takiej, która nic nie
  zwraca. Sprawa zamówienia bez zapisanej wpłaty zamiast kwoty mówi, że wpłaty nie ma
  (`nothingOwed`, zgłoszenie #3889), chyba że zamówienie obciąża limit kredytowy albo inna jego sprawa
  już wypłaciła zwrot. Po rozliczeniu listy pokazują, ile oddano. Jeśli nic nie wypłacono, mówią, co się
  obniżyło: kwota do zapłaty za zamówienie albo dług na limicie kredytowym. Gdy stało się jedno
  i drugie, listy pokazują tylko to, co oddano (`refundLowered`). Eksport CSV zostawia
  `totalRefundAmount` puste do rozliczenia, a potem kolumna zawiera całą rozliczoną kwotę. W API `resolutionType` ma
  wartość `null`, kwotę niesie `expectedRefundAmount`, a `totalRefundAmount` wynosi do tego czasu 0.
- **Sprawa u kupującego** (zgłoszenie #3800) — przy każdym produkcie jest powód wybrany przez
  kupującego, w jego języku, oraz podany numer seryjny i opis. Pod pozycjami stoi suma, przed
  rozliczeniem oczekiwana. Pozycja zwrotu, którą obniżyła wcześniejsza reklamacja, mówi o ile
  i podaje numer reklamacji (`earlierComplaints`).
- **Rozliczenie** — domyślna kwota zwrotu dla pozycji to kwota zapłacona za zwracaną ilość i nigdy
  jej nie przekracza. Dla zamówienia złożonego przy metodzie VAT liczonego dla każdej stawki ta kwota
  to spadek wartości towarów, które kupujący zatrzymuje: to, co pozostało zapłacone, pomniejszone o
  wartość zatrzymanych towarów po zwrocie (VAT dla każdej stawki od zatrzymanych wartości netto,
  pomniejszony o przypadający na nie rabat), więc może różnić się o grosz od wartości samych
  zwracanych sztuk, a wszystkie zwroty zamówienia razem nadal zwracają dokładnie to, co zapłacono. Rabat
  odejmuje się od tej pozycji, na którą go udzielono: za pozycję zapłaconą w całości wraca cała jej
  cena, za darmową nic, a kupon na całe zamówienie liczy się na każdej pozycji proporcjonalnie do
  zwracanych sztuk. Przy zamówieniu złożonym, zanim rabaty trafiły na pozycje zamówienia, nie
  zapisano, z których produktów pochodził rabat, więc zwrot nadal dzieli rabat zamówienia według
  wartości. Sposoby rozliczenia: zwrot pieniędzy, środki na koncie (zasilają limit
  kredytowy organizacji w `credit_limits`), wymiana albo naprawa; odstąpienie konsumenta od umowy
  rozlicza się zwrotem pieniędzy, chyba że zapisano zgodę konsumenta na inne rozliczenie (zob.
  *Odstąpienie konsumenta od umowy*). Przy zamówieniu
  kupionym na limit kredytowy i nieoznaczonym jako opłacone środki albo zwrot pieniędzy najpierw obniżają
  kwotę należną za zamówienie. Wypłacane jest, albo podnosi limit, tylko to, o co wartość zwrotu ją
  przewyższa. Formularz pokazuje obie kwoty (zob. [Suma przed rozliczeniem](#settlement-sum)), nie pyta o metodę płatności, gdy nic nie jest wypłacane, i
  nigdy nie proponuje samego limitu kredytowego, a po rozliczeniu to samo mówi strona kupującego. Jeśli
  zamówienie zostanie opłacone między decyzją a wypłatą, nic się nie dzieje: rozliczenie jest odrzucane
  z kodem `RETURN_PAYOUT_MISMATCH`, a operator decyduje ponownie według nowych kwot. Kwoty
  potrącone pozostają należne. Zwrot pieniędzy za nieopłacone zamówienie pyta, co dzieje się z
  pieniędzmi (zob. [Zamówienie bez zapisanej wpłaty](#order-not-paid)). Gdy moduł `credit_limits` jest wyłączony, żadne z tych rozwiązań nie jest
  możliwe: włącz go albo oznacz zamówienie jako opłacone, jeśli je opłacono (zob. *Limity kredytowe*). Przy rozliczeniu pieniędzmi lub
  środkami na koncie wymagana jest faktura korygująca (`invoices` rodzaju `correction`). Zamówienie,
  które nigdy nie zostało zafakturowane, nie ma dokumentu VAT do skorygowania, więc korekta nie
  powstaje: rozliczenie się udaje, zwrot jest zapisany w sprawie i w rekordzie płatności, a wynik
  zawiera `correctiveInvoice: { issued: false, reason: "order_not_invoiced" }`. Korekta nie
  przepada: czeka na pierwszą fakturę VAT zamówienia, korekta zwrotu tak samo jak korekta reklamacji
  (zgłoszenie #2787). Ta faktura dokumentuje sprzedaż tak, jak została dostarczona, każdą pozycję w
  zamówionej ilości, a korekta każdego zwrotu rozliczonego przed nią jest wystawiana zaraz po niej,
  jedna na sprawę zwrotu; do tego czasu sprawa pokazuje, że faktura korygująca czeka. Przed fakturą
  korekta jest obowiązkowa: rozliczenie pokazuje *Wystaw fakturę korygującą* jako zaznaczone i
  wyłączone, z podpowiedzią wyjaśniającą dlaczego. Rozliczenie po niej opisuje sekcja *Faktura
  korygująca po fakturze VAT* niżej. Pozycja korekty podaje zwrot i dzień kalendarzowy
  jego rozliczenia w strefie czasowej sklepu. To, co zatrzymano — efektywna
  kwota domyślna pomniejszona o kwotę zatwierdzoną — jest opłatą albo odszkodowaniem, zależnie od
  tego, jak operator określi je na pozycji (zob. *Opłata albo odszkodowanie potrącone na pozycji
  zwrotu*). Gdy pozycja wróciła w całości przed
  fakturą po reklamacji na nią, sprawa zwrotu, która ją dopełnia, uwzględnia pieniądze z reklamacji
  w tej samej korekcie, a reklamacja nie dostaje własnej korekty dla tej pozycji; jej sprawa pokazuje
  korektę jako wystawioną z tym dokumentem. Na zamówieniu, które
  zostało zafakturowane, korekta zwrotu uznaje zwrócone towary i zostawia na fakturze VAT dla każdej
  stawki od wartości netto, które kupujący zatrzymał. Gdy faktura ma rabat na pozycjach, towary są
  uznawane w wysokości zatwierdzonej kwoty. Gdy ma go w osobnej pozycji ze stawką 0 %, zwrócone
  towary oddają całą swoją część rabatu
  zamówienia, niezależnie od zatwierdzonej kwoty: korekta uznaje towary w wysokości zatwierdzonej
  kwoty powiększonej o tę część, a tę część w pozycji rabatu, więc zatrzymana opłata zostaje według
  stawki VAT towarów, tak jak na fakturze wystawionej po zwrocie; odszkodowanie jest uznawane razem
  z towarem.
- **Zwrot pieniędzy z reklamacji jest obniżką ceny** — reklamacja rozliczona zwrotem pieniędzy albo
  środkami na koncie zostawia towary u kupującego, więc na zafakturowanym zamówieniu jej korekta
  uznaje zatwierdzoną kwotę według stawki VAT pozycji jako obniżkę ceny: ilość 0, bez części rabatu
  zamówienia i bez wpływu na ilość, od której liczony jest późniejszy zwrot tej pozycji. Reklamacja
  rozwiązana wymianą albo naprawą nie powoduje korekty. Pozycja korekty wskazuje sprawę i dzień
  kalendarzowy rozliczenia reklamacji w strefie czasowej sklepu. Reklamacja rozliczona zwrotem pieniędzy albo środkami na koncie przed
  wystawieniem faktury, niezależnie od tego, czy pieniądze zostały już wypłacone, dostaje taką samą
  korektę, wystawianą zaraz po pierwszej fakturze VAT zamówienia, która nalicza towary w pełnej
  wartości; do tego czasu sprawa pokazuje, że faktura korygująca czeka na fakturę. Dla takiej
  reklamacji korekta jest obowiązkowa: rozliczenie pokazuje *Wystaw fakturę korygującą* jako
  zaznaczone i wyłączone, z podpowiedzią wyjaśniającą dlaczego. Faktura proforma
  wystawiona wcześniej pokazuje reklamację jako obniżkę ceny pozycji według jej stawki VAT (ilość 0,
  bez rabatu), rozliczoną z tym, co zatrzymał zwrot tej samej pozycji (zob. *Faktury*). Korekta,
  której nie da się wystawić po fakturze, nie cofa faktury i jest pokazywana w sprawie jako nieudana.
  Operator z uprawnieniem `returns:write` wystawia oczekującą albo nieudaną korektę przyciskiem
  *Wystaw fakturę korygującą*; dopóki zamówienie nie ma faktury VAT, sprawa to podaje i korekta dalej
  czeka, a jedna sprawa nigdy nie dostaje dwóch korekt. Reklamacja rozliczona pieniędzmi przed
  pierwszą fakturą VAT zamówienia w wersji 0.115.0, której sprawa podaje, że faktura korygująca nie
  była wymagana, jest traktowana jak oczekująca: korygowana po pierwszej fakturze VAT zamówienia albo
  ze sprawy, gdy zamówienie już ją ma. Na zamówieniu jeszcze bez faktury zwrot rozliczony przed
  0.117.0 z taką odpowiedzią oraz sprawa, której korektę operator wyłączył, są pokazywane jako
  oczekujące i korygowane po pierwszej fakturze; na zamówieniu zafakturowanym przed 0.117.0 są
  ostateczne. Reklamacji na pozycji, którą zwrot zdjął z faktury wystawionej przed 0.117.0, platforma
  nie skoryguje: *Wystaw fakturę korygującą* odmawia z kodem `409 RETURN_CORRECTION_MANUAL_REQUIRED`,
  do ręcznej korekty. Sprawa ze zwrotem pieniędzy, ale bez pozycji produktu i bez zwróconej opłaty —
  której nie tworzy żadna ścieżka zgłoszenia, tylko wiersze zapisane z pominięciem API — nigdy nie
  dostaje korekty, która niczego by nie korygowała: jej wynik jest zapisywany jako nieudany z kodem
  `RETURN_CORRECTION_NO_LINES`, a *Wystaw fakturę korygującą* wystawia ją po naprawieniu sprawy.
- **Domyślna kwota zwrotu jest przeliczana przy rozliczeniu** — kwota, którą sprawa pokazuje po
  otwarciu, jest wstępna. Rozliczenie przelicza ją, jedno rozliczenie zamówienia naraz, na podstawie
  spraw rozliczonych do tej chwili. Towary z tego, co kupujący zatrzymuje, zdejmuje tylko zwrot
  rozliczony zwrotem pieniędzy albo środkami na koncie; sprawa odrzucona, rozwiązana wymianą albo
  naprawą i każda reklamacja niczego nie zdejmują. Kwota może więc zmienić się o grosz lub dwa, gdy
  sprawy są rozliczane w innej kolejności, niż je otwarto, albo po odrzuceniu wcześniejszej sprawy.
  Formularz rozliczenia pokazuje przeliczoną kwotę. Zatwierdzona kwota równa kwocie domyślnej, którą
  sprawa pokazywała, jest rozliczana według przeliczonej kwoty domyślnej, niższa kwota zostaje tak,
  jak ją wpisano, a wyższa jest odrzucana z `422 RETURN_REFUND_EXCEEDS_PAID`
  i nic nie zostaje zapisane: odśwież formularz i potwierdź. Wpis `return.settled` w dzienniku
  audytu wymienia pozycje, których kwota domyślna się zmieniła (`recomputedDefaultItemIds`), bez kwot.
- **Żadna pozycja nie zwraca więcej, niż za nią zapłacono** — zwrot pieniędzy z reklamacji pomniejsza
  to, co pozostało w pozycji, której dotyczy, a jego niewchłonięta część pomniejsza to, co pozostało
  zapłacone za zamówienie: gdy zwrot tej pozycji został już o reklamację obniżony, ta kwota nie jest
  liczona drugi raz. Późniejszy
  zwrot tej pozycji nadal dostaje pełną kwotę domyślną, dopóki zwroty pozycji razem z reklamacją nie
  osiągną tego, co za nią zapłacono; od tej chwili sprawa pokazuje, a formularz rozliczenia proponuje,
  najwyżej to, co z niej zostało, a wpis w dzienniku audytu wymienia pozycję, której dotyczy to ograniczenie (`ceilingBoundItemIds`). Platforma
  nie wie, która sztuka wróciła, dlatego formularz rozliczenia zwrotu wymienia pod produktem każdą
  wcześniejszą reklamację, w której zwrócono pieniądze za tę samą pozycję, z kwotą i linkiem: jeśli
  wraca właśnie wadliwa sztuka, za którą zrekompensowano reklamację, obniż kwotę ręcznie.
  Przy odstąpieniu konsumenta proponowana kwota nie obejmuje już obniżek ceny.
- **Odstąpienie konsumenta od umowy zwraca koszt dostawy i dopłatę za płatność**
  (art. 13 ust. 1 dyrektywy 2011/83/UE, art. 32 ust. 1 ustawy o prawach konsumenta).
  Sprawa, z którą wraca ostatnia zwracana sztuka zamówienia B2C (organizacja zamówienia jest
  organizacją osobistą), zwraca oprócz towaru również koszt dostawy i dopłatę za płatność.
  Muszą być spełnione wszystkie warunki:
  - sprawa jest zwrotem, a nie reklamacją;
  - z tą sprawą wróciła każda sztuka każdej pozycji zamówienia, w zwrotach rozliczonych zwrotem
    pieniędzy albo zasileniem limitu. Zamówienia z pozycją, której nie można było zwrócić, nie da
    się zwrócić w całości, więc nigdy nie zwraca ono tych opłat. Przy odstąpieniu konsumenta sztuka,
    za którą reklamacja zwróciła całą cenę, liczy się jako zwrócona;
  - sprawa jest rozliczana zwrotem pieniędzy albo zasileniem limitu. Wymiana i naprawa nie zwracają
    żadnej z opłat, a kwota wyższa niż 0 wysłana dla nich jest odrzucana.

  Częściowe odstąpienie nie zwraca żadnej z opłat, a formularz rozliczenia ich nie proponuje.
  Formularz rozliczenia pokazuje wiersz *Koszt dostawy* i wiersz *Dopłata za płatność*, każdy z
  zapłaconą kwotą jako maksimum. Wiersz jest wypełniony pełną kwotą, gdy sprawę otwarto w terminie
  na odstąpienie: 14 dni od zakończenia realizacji zamówienia albo `returns.free_return_days`
  kanału, jeśli ten termin jest dłuższy. Kanał ustawiony na `0` nadal ma 14 dni. Po terminie wiersz
  zaczyna się od 0 i możesz podnieść kwotę do tego, co zapłacono. Jeśli klient wybrał droższą
  dostawę niż najtańszy zwykły sposób, obniż kwotę dostawy do ceny tego sposobu (art. 13 ust. 2).
  Kwota wyższa niż zapłacona jest odrzucana z `422 RETURN_REFUND_EXCEEDS_PAID`
  (`details.code` `delivery` albo `surcharge`). W API `deliveryRefundAmount` i `surchargeRefundAmount` działają
  inaczej niż kwoty pozycji. Pole pominięte jest rozliczane według kwoty domyślnej przeliczonej przy
  rozliczeniu. Pole wysłane jest rozliczane dokładnie na tę kwotę, także `0`, o ile nie przekracza
  maksimum. Kwota, którą sprawa pokazywała przy otwarciu, może do tego czasu przekraczać maksimum
  i wtedy jest odrzucana. Formularz rozliczenia wysyła tylko kwotę, którą zmieniłeś. `totalRefundAmount`
  sprawy obejmuje wtedy opłaty, więc jest wyższy niż suma pozycji. Szczegóły sprawy podają je jako
  `chargeRefunds`, a wpis `return.settled` w dzienniku audytu wymienia zwrócone opłaty
  (`refundedCharges`), bez kwot. Zwrot klienta firmowego i każda reklamacja działają bez zmian.

  W zamówieniu z fakturą korekta zwraca dostawę i dopłatę w osobnych wierszach, ze stawkami VAT,
  z jakimi faktura je naliczyła. Gdy wszystko wróciło i zostało zwrócone, faktura po
  korekcie wynosi zero. W zamówieniu bez faktury wystawiona później faktura nalicza dostawę i
  dopłatę w całości, a korekta odstąpienia, wystawiana zaraz po niej, uznaje je tak samo
  (zgłoszenie #2787). Dostawa ekspresowa obniżona do ceny zwykłej zostawia więc różnicę na fakturze.

  Sprawy rozliczone przed tą zmianą pozostają bez zmian. Jak znaleźć zamówienia B2C zwrócone
  w całości bez zwrotu kosztu dostawy, opisuje przewodnik aktualizacji.
- **Wyłączona bramka płatności blokuje rozliczenie.** Rozliczenia pieniężne zamówień opłaconych
  przez bramkę wywołują moduł operatora płatności, który przyjął płatność; gdy operator wyłączył ten
  moduł — albo wdrożenie go nie oferuje — rozliczenie zwraca `503 MODULE_DISABLED` z nazwą modułu i
  nagłówkiem `Retry-After`. Nic się nie zmienia: sprawa zachowuje status, nie powstaje wiersz
  `refunds`, nie jest wystawiana faktura korygująca i nie wychodzi e-mail do klienta. Jedyna
  potrzebna naprawa to ponowne włączenie modułu. To co innego niż wdrożenie, które w ogóle **nie
  ma** integracji zwrotów z operatorem płatności — tam rozliczenie nadal kończy się stanem
  `pending_manual`, aby człowiek wypłacił pieniądze ręcznie, bo nie ma czego włączyć.
- **Zapisane widoki na liście zwrotów** — kontrolka *Zapisane widoki* nad listą zapisuje jej filtry
  statusu, rodzaju i numeru RMA oraz sortowanie (lista nie ma wyboru kolumn), prywatnie albo jako
  widok udostępniony każdemu administratorowi, który może otworzyć listę. Cztery trasy `list-views`
  wymagają `returns:read` i podlegają tym samym regułom co zapisane widoki list zamówień, produktów
  i zapytań ofertowych: nazwa jest przycinana, ma od 1 do 160 znaków i nie zawiera znaków
  sterujących ani formatujących; jeden administrator nie może mieć dwóch widoków, których nazwy
  różnią się tylko wielkością liter lub spacjami na brzegach (`409 RETURN_SAVED_VIEW_NAME_TAKEN`);
  `filters` jest ograniczone do 8 KB, `visibleColumns` do 64 pozycji po 64 znaki, a `sort.field` do
  64 znaków; `shared` i `sort` są wymagane przy tworzeniu. Prywatny widok innego administratora i
  identyfikator, który nie jest UUID, dają `404`; widok udostępniony zmienia lub usuwa jego
  właściciel albo administrator, którego dostęp nie jest ograniczony do zbioru organizacji (w
  przeciwnym razie `403`). Pozycje listy zawierają `ownedByCaller` i `canModify`, a `DELETE`
  odpowiada `{ data: { deleted: <id> } }`. Widoki zapisane przed wprowadzeniem tych reguł zachowują
  nazwy w zapisanej postaci — także puste i zdublowane — dopóki właściciel ich nie zmieni lub nie
  usunie; zmiana, która nie dotyczy nazwy, nigdy nie jest z tego powodu odrzucana.

## Odmowa przyjęcia przesyłki {#parcel-refused}

Kupujący, który odmawia przyjęcia przesyłki, nigdy nie otrzymuje towaru, a faktura zamówienia nie może
dokumentować sprzedaży, do której nie doszło. Od 0.117.0 (zgłoszenie #2787) sprawa zwrotu to zapisuje.

- **Oznaczenie.** Na stronie sprawy operator z uprawnieniem `returns:write` włącza w karcie *Sprawa*
  przełącznik *Odmowa przyjęcia przesyłki — towar niedoręczony*, zanim sprawa zostanie rozliczona.
  Przełącznik zapisuje zmianę od razu i informuje o tym obok siebie, a nagłówek sprawy pokazuje
  *Odmowa przyjęcia*, dopóki oznaczenie jest włączone. Wyłączenie działa tak samo. Odczyt sprawy w
  panelu administracyjnym zawiera oznaczenie jako `deliveryRefused`; odczyt sprawy w sklepie go nie
  zawiera.
- **Tylko zwrot zamówienia z platformy.** Reklamacja nigdy go nie oferuje, a trasa odrzuca ją z
  `422 VALIDATION_FAILED`, `details.code` `delivery_refused_not_a_return`.
- **Ustalane przy rozliczeniu.** Po rozliczeniu sprawy oznaczenie jest pokazywane jako fakt i nie
  można go zmienić: `409 INVALID_TRANSITION`, `details.code` `delivery_refused_frozen`. Sprawa w
  statusie końcowym też jest na nie zamknięta (`details.code` `delivery_refused_closed`). Bez `returns:write`
  jest tylko do odczytu.
- **Przed pierwszą fakturą VAT zamówienia** faktura pomija ilości, których przyjęcia odmówiono, razem
  z przypadającym na nie rabatem oraz dostawą i dopłatą zwróconymi przy odmowie, a korekta za nie nie
  jest wystawiana, niezależnie od *Wystaw fakturę korygującą*. Korekta sprawy jest *niewymagana* i taka
  pozostaje; *Wystaw fakturę korygującą* nie jest oferowane. Zwrot pieniędzy nie czeka na korektę.
  Zamówienie, którego przyjęcia odmówiono w całości, nie jest fakturowane.
- **Tylko odszkodowanie.** Przesyłka, której przyjęcia odmówiono, nie została doręczona, więc nie ma
  dostawy, od której można pobrać opłatę z VAT. To, co zatrzymano na pozycji takiej przesyłki,
  jest odszkodowaniem za nieodebranie przesyłki, dokumentowanym notą księgową (zob.
  *Opłata albo odszkodowanie potrącone na pozycji zwrotu*); rozliczenie oferuje dla niej tylko
  *Odszkodowanie* i wyjaśnia dlaczego. Rozliczenie oznaczonej sprawy poniżej kwoty domyślnej pozycji
  jako opłaty albo bez rodzaju jest odrzucane z `422 VALIDATION_FAILED`, `details.code`
  `delivery_refused_withheld`, `returnCaseItemId` pozycji i `allowedKinds: ["damages"]`, zanim
  zostaną przekazane jakiekolwiek pieniądze.
- **Po pierwszej fakturze VAT zamówienia** towar jest na niej, więc odmowa jest korygowana jak każdy
  zwrot, a korekta jest obowiązkowa: towar niedoręczony nie może zostać na fakturze. Rozliczenie
  pokazuje *Wystaw fakturę korygującą* jako zaznaczone i wyłączone, z podpowiedzią wyjaśniającą
  dlaczego, i odrzuca prośbę o jej wyłączenie, jak każde rozliczenie po fakturze VAT wystawionej
  przez platformę (zob. *Faktura korygująca po fakturze VAT*). Pozycja korekty
  wskazuje odmowę: *Odmowa przyjęcia przesyłki (zwrot RMA-… z dnia 2026-12-12): produkt*, gdzie datą
  jest dzień rozliczenia sprawy w strefie czasowej sklepu.

## Opłata albo odszkodowanie potrącone na pozycji zwrotu {#fee-or-damages}

Gdy operator zatwierdza pozycję zwrotu poniżej domyślnej kwoty zwrotu, potrącona kwota jest albo
częścią sprzedaży, albo należnością poza nią, a obie dokumentuje się inaczej. Od 0.117.0 (issue
#2787) operator określa to przy rozliczeniu, dla każdej pozycji:

- **Opłata** — *Opłata wliczona w sprzedaż (z VAT)*: opłata związana ze zwrotem, na przykład za
  otwarte opakowanie. Zostaje w wartości towaru na fakturze VAT, według stawki VAT pozycji, a pozycja
  faktury korygującej podaje ją brutto, z powodem wpisanym przez operatora: *…; potrącono 5,00 PLN
  brutto: Otwarte opakowanie): produkt*. Żaden inny dokument nie jest wystawiany.
- **Odszkodowanie** — *Odszkodowanie / kara umowna (nota księgowa, bez VAT)*: naprawienie szkody, na
  przykład uszkodzonego towaru albo przesyłki, której kupujący nie odebrał. Jest poza VAT, więc
  faktura korygująca uznaje zwrócony towar w całości, a kwotę dokumentuje **nota księgowa**
  wystawiona przez moduł `invoices`, rozliczona potrąceniem ze zwrotem. Nota wskazuje sprawę,
  zamówienie oraz — jeśli istnieją — fakturę VAT i fakturę korygującą. Jest drukowana po polsku,
  jak faktury: jej pozycja brzmi *Odszkodowanie (powód) — zwrot RMA-…: produkt*, a przy odmowie
  przyjęcia przesyłki *Odszkodowanie za nieodebranie przesyłki — zwrot RMA-…: produkt*, bez powodu
  wpisanego przez operatora.

Czego wymagają ekran i API:

- **Powód na każdej obniżonej pozycji.** Pole *Powód* jest wymagane, do 200 znaków,
  niezależnie od rodzaju, a jego etykieta mówi, który dokument go drukuje: pozycja faktury
  korygującej przy opłacie, nota księgowa przy odszkodowaniu; przy odmowie przyjęcia przesyłki
  zostaje tylko w sprawie; bez niego rozliczenie jest odrzucane z `422 VALIDATION_FAILED`,
  `details.code` `deduction_reason_required` i `returnCaseItemId` pozycji. Rozliczenie wysyła na
  pozycji `deductionKind` (`fee` albo `damages`) i `deductionReason`. Brak rodzaju oznacza opłatę,
  jak przed 0.117.0. Gdy dopuszczalne są oba rodzaje, ekran nie zaznacza z góry żadnego, a każda
  opcja mówi w jednym wierszu, co robi: opłata zmniejsza korektę, odszkodowanie uznaje towar w
  całości i wystawia notę księgową. Jedyny rodzaj przy odmowie przyjęcia przesyłki,
  *Odszkodowanie*, jest zaznaczony z góry.
- **Tylko tam, gdzie coś potrącono.** Rodzaj na pozycji zwracanej w kwocie domyślnej albo na
  pozycji reklamacji jest odrzucany z `details.code` `deduction_not_applicable`. Dane do rozliczenia
  (`GET /api/v1/admin/returns/:id/settlement`) podają w `allowedDeductionKinds` rodzaje dopuszczalne
  dla pozycji zwrotu, `["damages"]` przy odmowie przyjęcia przesyłki.
- **Odszkodowanie wymaga noty księgowej.** Gdy moduł `invoices` jest włączony, nota jest sprawdzana
  przed jakimkolwiek ruchem pieniędzy, razem z korektą: nota, której nie da się wystawić — na przykład
  z powodu braku danych firmy sprzedawcy — blokuje rozliczenie. Nota jest wystawiana po zwrocie
  pieniędzy i po korekcie. Jeśli wtedy się nie uda, rozliczenie pozostaje, a sprawa pokazuje notę
  jako nieudaną. Gdy moduł `invoices` jest wyłączony, rozliczenie ostrzega, przechodzi mimo to i
  zapisuje notę jako *Nie wystawiono: faktury były wyłączone*.
- **Ponowienie zachowuje kwoty noty.** Rozliczenie, którego ostatni krok się nie udał, jest kończone
  tak, jak o nim zdecydowano, razem z odszkodowaniem (zob. *Rozliczenie rozpoczęte i niedokończone*).
  W sprawie pozostawionej przez wcześniejszą wersję decyduje wystawiona nota: rozliczenie z innym
  odszkodowaniem albo bez niego jest odrzucane z `422 DEBIT_NOTE_AMOUNT_CHANGED`, zanim cokolwiek
  zostanie wystawione lub zwrócone, a strona sprawy podaje numer wystawionej noty, jej sumę i kwotę
  każdej pozycji. Rozlicz zwrot z tymi kwotami (zgłoszenie #2903).
- **Wystawienie później.** Na sprawie, której nota się nie udała albo czekała na moduł `invoices`,
  operator z `returns:write` wybiera na stronie sprawy *Wystaw notę księgową*
  (`POST /api/v1/admin/returns/:id/debit-note`). Odpowiedź podaje identyfikator i numer noty. Dopóki
  moduł `invoices` jest wyłączony, odpowiada `503`; na sprawie, której nota jest wystawiona albo która
  nie zatrzymała odszkodowania, `409 INVALID_TRANSITION` z `details.code` `debit_note_not_pending`.
  Nota nigdy nie jest wystawiana dwa razy dla jednej sprawy.
- **Na sprawie.** Każda rozliczona pozycja, która zatrzymała kwotę, pokazuje ją z rodzajem i
  powodem, a sprawa pokazuje swoją notę księgową z numerem; posiadacze `invoices:read` pobierają ją
  stamtąd. Odczyt administracyjny zawiera `items[].deduction` i `debitNote`.
- **Co widzi kupujący** (zgłoszenie #3284). Strona sprawy w sklepie podaje, jak ją rozstrzygnięto:
  zwrot pieniędzy albo kredyt, wymiana, naprawa albo zakończenie poza sklepem; strona śledzenia
  gościa podaje to samo. Każda pozycja, na której coś potrącono, pokazuje kwotę, jej rodzaj i
  **powód wpisany przez operatora**, także w sprawach rozliczonych wcześniej. O nieodebranej
  przesyłce strona mówi tylko tyle, że nie została odebrana: wpisany powód zostaje w sklepie. Strona
  podaje numer noty księgowej, a kupującemu, który może zobaczyć zamówienie, daje linki do noty i do
  faktury korygującej. Wewnętrzna notatka rozliczenia nigdy nie trafia na strony sklepu.

Odszkodowanie nie jest zapłatą na poczet dokumentów VAT zamówienia: kupujący je zapłacił i nie
dostał go z powrotem, ale faktura korygująca uznaje towar w całości, a odszkodowanie rozlicza nota
księgowa. Faktura wykazuje więc jako zapłacone to, co kupujący zapłacił, pomniejszone o zwroty i o
odszkodowania (zob. *Faktury*).

Pozycja rozliczona przed 0.117.0 nie ma zapisanego rodzaju ani powodu; jest odczytywana jako opłata,
a jej korekta nazywa opłatę tak jak wtedy. Sprawa rozliczona przed 0.117.0 nie dostaje noty
księgowej.

### Regulamin

Nota księgowa dokumentuje odszkodowanie albo karę umowną, które kupujący jest winien na podstawie
regulaminu sklepu; platforma nie tworzy tego roszczenia. Zanim potrącisz odszkodowanie — zwłaszcza
przy odmowie przyjęcia przesyłki — sprawdź, czy regulamin je przewiduje, i opisz w nim potrącenie
jako odszkodowanie albo karę umowną za nieodebranie przesyłki, nigdy jako opłatę manipulacyjną,
koszt ponownego przyjęcia na magazyn ani usługę transportową, bo te byłyby dostawą z VAT.
Przykładowe postanowienie (nie jest poradą prawną; daj je do sprawdzenia dla swojego sklepu):

> W przypadku nieuzasadnionej odmowy przyjęcia przesyłki przez Kupującego, Sprzedawca jest uprawniony do obciążenia Kupującego karą umowną / zryczałtowanym odszkodowaniem w wysokości `[kwota]` tytułem naprawienia szkody wynikłej z niewykonania obowiązku odbioru towaru. Kwota ta podlega potrąceniu z kwoty podlegającej zwrotowi i jest dokumentowana notą księgową.

## Faktura korygująca po fakturze VAT {#corrective-invoice-after-invoice}

Od wydania 0.117.0 (zgłoszenie #2819), gdy fakturę VAT zamówienia **wystawiła platforma**, każde
rozliczenie, które obniża jej wartość, wystawia fakturę korygującą: gdy podstawa opodatkowania z
wystawionej faktury maleje, wymaga jej art. 106j ust. 1 ustawy o VAT. Dotyczy to zwrotu pieniędzy
za zwrócony towar, częściowego albo pełnego, reklamacji rozliczonej zwrotem pieniędzy albo
środkami na koncie oraz przesyłki, której przyjęcia odmówiono.

- **Formularz.** *Wystaw fakturę korygującą* jest zaznaczone i wyłączone, z podpowiedzią, że
  fakturę VAT zamówienia wystawiła platforma.
- **API.** `POST /api/v1/admin/returns/:id/settlement` z `createCorrectiveInvoice: false` oraz
  zwrotem pieniędzy albo środkami na koncie jest odrzucane z `422 VALIDATION_FAILED`,
  `details.code` `corrective_invoice_required`, zanim zostaną przekazane jakiekolwiek pieniądze.
  Jeśli faktura zostanie wystawiona, gdy formularz jest otwarty, strona to mówi i blokuje opcję
  jako włączoną. `GET …/settlement` odpowiada `correctiveInvoiceRequired: true` i
  `correctiveInvoiceBasis` `platform_invoice`.
- **Faktura VAT wystawiona gdzie indziej.** Gdy jedyną fakturę VAT zamówienia zaimportowano z
  systemu ERP albo `invoices` jest wyłączony, platforma nie może jej skorygować: opcja pozostaje
  wyborem operatora (`correctiveInvoiceBasis` `issued_elsewhere`), a podpowiedź mówi, że fakturę
  korygującą wystawia się tam, gdzie wystawiono fakturę.
- **Bez zmian.** Wymiana albo naprawa nie przenosi pieniędzy i nie powoduje korekty. Przed pierwszą
  fakturą VAT zamówienia korekta następuje po tej fakturze (`correctiveInvoiceBasis`
  `awaiting_first_invoice`), a `createCorrectiveInvoice: false` jest pomijane, a nie odrzucane;
  przesyłka, której przyjęcia odmówiono przed nią, nie wymaga korekty.
- **Wcześniejsze rezygnacje.** Sprawa rozliczona przed wydaniem 0.117.0 z wyłączoną korektą
  zachowuje wynik `not_requested` (*Nie zlecono wystawienia faktury korygującej dla tego
  rozliczenia.*): nic jej nie migruje i nie jest dla niej wystawiana korekta.
  Przejrzyj takie sprawy w zamówieniach zafakturowanych przez platformę ze swoim księgowym.

## Rozliczenie rozpoczęte i niedokończone {#unfinished-settlement}

Rozliczenie wypłaca pieniądze i wystawia fakturę korygującą oraz notę księgową, zanim zamknie sprawę.
Jeśli po drodze coś zawiedzie — baza danych, proces, odpowiedź bramki — sprawa pozostaje otwarta,
choć pieniądze mogły już zostać wysłane. Od zgłoszenia #2903 rozliczenie zwrotem pieniędzy albo
środkami zapisuje więc swoją decyzję (`return_cases.settlement_decision`) po wszystkich sprawdzeniach,
tuż przed wypłatą: rozwiązanie, metodę płatności, kwotę i potrącenie każdej pozycji, opłaty, sumę, to,
czy wystawiana jest faktura korygująca, oraz dzień. Zamknięcie sprawy usuwa ten zapis.

- **Można je tylko dokończyć.** Strona sprawy pokazuje decyzję zamiast formularza i jedną akcję,
  *Dokończ rozliczenie*. Dokończenie powtarza zapisane kwoty i dzień i niczego nie liczy od nowa:
  wysłany zwrot nie jest wysyłany ponownie, wystawiona faktura korygująca i nota zostają takie, jakie
  są, a powstaje to, czego brakuje. Każdy inny wybór — środki zamiast zwrotu pieniędzy, inna metoda
  płatności, inna kwota, brak faktury korygującej — jest odrzucany z `409 RETURN_SETTLEMENT_DECIDED`.
  Powód potrącenia nie jest porównywany; używany jest zapisany. Wyjątkiem jest rozliczenie, które
  [niczego nie wypłaca](#order-not-paid): żadne pieniądze nie zostały przekazane, więc zastępują je
  inne ustawienia. Faktura korygująca, którą już wystawiło, zachowuje swoje kwoty, a zwrot jest
  rozliczany na te kwoty.
- **Co strona mówi o pieniądzach.** Że zostały wysłane; że zwrot nie jest odnotowany, więc
  dokończenie może wysłać go przez bramkę; albo — gdy odpowiedź
  bramki nie jest znana — że zwrot mógł już zostać wysłany.
- **Co czeka.** Dopóki rozliczenie jest otwarte, `409 RETURN_SETTLEMENT_UNFINISHED` odrzuca
  rozliczenie innej sprawy tego zamówienia, przejście sprawy do innego statusu, zmianę oznaczenia
  odmowy przyjęcia przesyłki i zgody konsumenta oraz usunięcie przejścia, którego sprawa potrzebuje do
  zamknięcia (albo statusu `resolved`). Czeka też pierwsza faktura VAT zamówienia; jeśli miała zostać
  wystawiona automatycznie, wystawi się potem sama (zob. *Faktury*).
- **Gdy zwrot jest niepotwierdzony.** Bramka mogła zwrócić pieniądze, a jej odpowiedź przepadła, albo
  zgłosiła niepowodzenie, z którego nie wynika, że pieniądze nie ruszyły (zob. *Zwroty przez bramkę
  płatności* w *Płatnościach*). Decyzja wtedy zostaje, a strona prosi operatora o sprawdzenie u operatora
  płatności. *Dokończ rozliczenie* pyta bramkę ponownie z tym samym kluczem. W przeciwnym razie
  operator oświadcza to, co mówi operator płatności, tam gdzie odczyt rozliczenia podaje
  `refundUnconfirmed`; oba oświadczenia wymagają tego samego uprawnienia co rozliczenie i działają bez
  modułu bramki:
  - **Zwrot wykonano** (`refundMade`, z numerem `reference` u operatora płatności i datą `date`): zwrot
    zostaje zapisany jako wykonany, pieniądze nie są wysyłane, a rozliczenie jest dokończone. Dziennik
    audytu to odnotowuje (`refundStatedMade`).
  - **Zwrotu nie wykonano** (`refundNotMade: true`): sprawę rozlicza się inaczej. Dziennik audytu to
    odnotowuje (`refundStatedNotMade`). `refundUnconfirmed.notMade` podaje, kiedy to oświadczenie nie jest
    przyjmowane: operator płatności zgłosił przy płatności zwrot, który może być właśnie tym
    (`partly_reported`; strona pokazuje obie kwoty. Jeśli tego zwrotu u operatora nie ma, wykonaj go tam
    ręcznie i oświadcz, że go wykonano), wystawiono fakturę korygującą (`corrected`) albo moduł
    `invoices` jest wyłączony, a może o niej wiedzieć (`invoices_off`). Wtedy go włącz; rozliczenie bez
    faktury korygującej go nie potrzebuje.
  - **Zwrotu nie wykonano, a sprawy nie chcesz teraz rozliczać** (zgłoszenie #3342).
    *Zwrotu nie wykonano: wycofaj rozliczenie* przyjmuje oświadczenie z powodem i jest odrzucane w tych
    samych przypadkach. Rozpoczęte rozliczenie znika, a sprawa pozostaje otwarta: możesz ją rozliczyć
    później, odrzucić albo anulować, jeśli Twój obieg ma taki krok (domyślny nie ma go dla sprawy
    odebranej). Pieniądze nie są wysyłane. Kwota, o którą rozliczenie zmniejszyło
    dług w limicie kredytowym, znów jest do zapłaty, a wszystko dzieje się razem albo wcale. Jeśli
    pieniądze jednak wyszły, zostaną wypłacone drugi raz, gdy ktoś ponownie rozliczy sprawę. Dziennik
    audytu zapisuje `payment.refund_stated_not_made` i `return.settlement_decision_dropped`. API to
    `POST /api/v1/admin/returns/:id/refund-statement`, tak jak dla sprawy zakończonej.

  Zwrot, który operator płatności zgłosił od tego czasu w całości, liczy się jako wykonany, jeśli jest
  jedynym zwrotem tej płatności i niczego nie zgłoszono przed nim: *Dokończ rozliczenie* zamyka wtedy
  sprawę bez pytania bramki. Zwrot na tę samą kwotę wykonany w tym czasie w panelu operatora wygląda tak
  samo, więc zwroty wykonane tam odnotowuj w ich sprawach. Strona ostrzega też, gdy inny zwrot tej
  płatności odnotowano jako wykonany ręcznie (`otherStatedMade`): zgłoszone kwoty nic wtedy nie mówią o tym.
- **Gdy sprawa się zakończyła, a jej zwrot nadal jest niepotwierdzony** (zgłoszenie #3419).
  Wcześniejsza wersja pozwalała rozliczyć sprawę inaczej albo ją odrzucić, choć nic nie potwierdzało jej
  zwrotu. Ta kwota zajmuje płatność (zob. *Zwroty przez bramkę płatności* w *Płatnościach*), a karta na
  stronie sprawy pyta, co się stało. Operator z uprawnieniem `returns:write` oświadcza to, zawsze z powodem:
  - **Zwrotu nie wykonano**: kwota jest znów dostępna dla innych zwrotów. Gdy operator płatności zgłasza
    zwrot, którego nic nie tłumaczy, formularz pokazuje obie kwoty i prosi o potwierdzenie, że to inny
    zwrot. Potwierdzenie dotyczy pokazanej kwoty: gdy operator płatności zgłosi w międzyczasie inną, nic nie
    zostaje zapisane, a formularz pyta ponownie (`partly_reported`).
  - **Zwrot wykonano**, z numerem u operatora płatności i datą nie wcześniejszą niż prośba o zwrot: zwrot
    nadal się liczy. Strona już na stałe ostrzega, że klient dostał pieniądze ponad to, jak zakończyła się
    sprawa. Nic nie jest cofane: pieniądze odzyskaj poza platformą.

  Żadne z nich nie zmienia sprawy, nie wystawia dokumentu ani nie wysyła e-maila. Oświadczenie składa się
  **raz**: drugie jest odrzucane z informacją, kto i kiedy złożył pierwsze, a błędnego nie da się poprawić w
  platformie. Powód i numer widzą tylko administratorzy; dziennik audytu zapisuje, kto to zrobił, jako
  `payment.refund_stated_not_made` albo `payment.refund_stated_made`. Powód
  jest usuwany razem z danymi klienta (zob. *Usuwanie danych osobowych*); wynik, osoba, data i numer zostają. Karta
  zostaje w sprawie i pokazuje złożone oświadczenie; nie widać jej, gdy moduł `payments` jest wyłączony.
  Zwrot, którego bramka na pewno odmówiła, niczego nie zajmuje i nie pokazuje karty. API to
  `GET` i `POST /api/v1/admin/returns/:id/refund-statement`.
- **Gdy operator płatności zgłosi zwrot po oświadczeniu, że go nie wykonano** (zgłoszenie #3342),
  pierwszeństwo ma jego zgłoszenie. Zwrot jest znów niepotwierdzony (`reportedAfterStatement`), a nigdy
  sam z siebie wykonany, bo zgłoszenie nie podaje, którego zwrotu dotyczy. Liczy się tylko to, czego nie
  tłumaczy żaden potwierdzony zwrot tej płatności i czego nie zgłoszono jeszcze w chwili oświadczenia.
  Oświadczenie zostaje w dzienniku audytu. Dopóki inna sprawa tego zamówienia ma niepotwierdzony zwrot,
  zgłoszenie może dotyczyć jego: najpierw oświadcz, co się z nim stało. Jeśli tamten zwrot wykonano i to on
  tłumaczy zgłoszenie, ostrzeżenie znika.
  - **W sprawie otwartej** strona ostrzega, a rozliczenie pyta o zwrot tak jak przed oświadczeniem.
    Rozliczenie jako zwrot pieniędzy bez żadnego oświadczenia jest odrzucane, także przez API
    (`RETURN_REFUND_STATEMENT_REFUSED`, `reported_after_statement`), i nic nie jest wysyłane. Jeśli pieniądze
    wyszły, rozlicz sprawę jako zwrot pieniędzy i oświadcz, że go wykonano: wtedy też nic nie jest wysyłane.
  - **W sprawie zakończonej** strona ostrzega już na stałe i podaje zgłoszoną kwotę. Zapytaj operatora i
    rozlicz to z klientem poza systemem. Kolejne oświadczenie nie jest przyjmowane.
  - Sprawa rozliczona ponownie jako zwrot pieniędzy, zanim przyszło zgłoszenie, została wypłacona dwa
    razy, jak zapowiadał formularz. Strona ostrzega wtedy, że operator zgłasza przy płatności więcej
    zwrotów, niż tłumaczą zwroty znane platformie, i podaje obie kwoty oraz link do zamówienia. To, co
    zgłoszono przed prośbą o zwrot w tej sprawie, się nie liczy, więc wcześniejszy zwrot wykonany w panelu
    operatora nie wywołuje ostrzeżenia, a późniejszy tak.
- **Zanim odinstalujesz `payments`, `invoices` albo `credit_limits`**, dokończ każde rozpoczęte
  rozliczenie. Po zwykłym odinstalowaniu zainstaluj moduł ponownie i dokończ je. Nigdy nie odinstalowuj
  żadnego z nich z `--hard`, gdy jakieś rozliczenie jest rozpoczęte: zapis o tym, co wypłacono, zostaje
  usunięty i nie da się go przywrócić.
- **Zwrot zgłoszony przy innej płatności.** Gdy zamówienie ma inną opłaconą płatność, przy której operator
  płatności zgłosił zwrot, którego nie tłumaczy żaden potwierdzony zwrot, strona podaje jego kwotę
  (`reportedOnOtherPayments`). Nigdy nie jest liczony jako ten.
- **Gdy faktury korygującej nie da się już wystawić** (zgłoszenie #3412), na przykład dlatego, że
  fakturę skorygował w międzyczasie inny dokument, *Dokończ rozliczenie* jest za każdym razem
  odrzucane z tego powodu. Strona oferuje wtedy także *Dokończ bez faktury korygującej*
  (`withoutCorrectiveInvoice`; odczyt rozliczenia podaje `correctionRefused`). Akcja powtarza decyzję,
  nie wysyła pieniędzy, wystawia notę z tej decyzji i zamyka sprawę, która nie wstrzymuje już ani
  innych zwrotów zamówienia, ani jego pierwszej faktury VAT.
  - Pieniądze muszą być już wypłacone: według zapisu platformy, według oświadczenia operatora, że
    niepotwierdzony zwrot przez bramkę wykonano (`refundMade`), albo, gdy platforma nie ma zapisu, że
    zwrot wypłacono, według oświadczenia, że wypłacono go ręcznie (`refundPaidByHand`). Moduł
    `payments` zapisuje go wtedy jako wykonany, więc zwrot czekający na ręczną wypłatę nie zostanie
    wypłacony drugi raz. Odrzucone żądanie niczego nie oświadcza.
  - Operator może podać numer i datę **dokumentu, który zastępuje korektę**. Strona sprawy go pokazuje,
    dziennik audytu go odnotowuje, a dla sprawy nic więcej nie jest wystawiane (`replaced`). Kupujący
    go nie widzi.
  - Bez takiego dokumentu korekta pozostaje do wystawienia (`failed`). Strona sprawy to mówi i oferuje
    *Wystaw fakturę korygującą* oraz *Wpisz dokument zastępczy*, oba z uprawnieniem potrzebnym do
    rozliczenia. Do tego czasu sprawa ma na liście zwrotów oznaczenie *Korekta do wystawienia*. Filtr
    listy **Faktura korygująca** (`correction=to_issue`) oraz *Faktury korygujące do wystawienia* w
    palecie poleceń pokazują wszystkie takie sprawy, od najstarszej, także te, których korekty odmówiono
    po pierwszej fakturze VAT zamówienia, oraz te rozliczone, zanim powstała ta lista.
  - Wpis w dzienniku audytu podaje kod, z jakim odmówiono korekty (`correctionRefusedWith`).
  - Sprawa pozostawiona przez wcześniejszą wersję nie ma decyzji, więc początkowo tej akcji tam nie ma.
    Rozlicz ją ponownie w formularzu: jeśli platforma ma zapis o jej zwrocie pieniędzy lub kredycie,
    decyzja zostanie zapisana mimo odmowy korekty, pieniądze nie zostaną wysłane, a akcja się pojawi.
    Zwrot wypłacony ręcznie, o którym platforma nie ma zapisu, liczy się jako nierozpoczęty: taką sprawę
    rozlicza się jak nową.
- **Kiedy decyzja jest usuwana.** Jeśli pieniądze na pewno nie zostały wysłane — bramka na pewno odrzuciła zwrot
  albo moduł `payments` odrzucił go przed zapytaniem bramki — decyzja jest usuwana i sprawę rozlicza
  się od nowa. Dotyczy to także ponowionej próby, gdy moduł `payments` albo `credit_limits`
  potwierdza, że wcześniej o pieniądze nie proszono. Dopóki pieniądze nie są odnotowane, ponowiona
  próba przed ich wysłaniem sprawdza też ponownie fakturę korygującą; decyzja o środkach, dla której
  korekty nie można już wystawić, jest usuwana. Rozpoczęty zwrot pieniędzy zostaje wtedy zachowany, bo
  mógł zostać wypłacony ręcznie. Dwie próby w tym samym czasie nie wypłacą pieniędzy dwa razy: druga czeka na pierwszą,
  a potem odczytuje jej decyzję.
- **Decyzja, której nie da się odczytać** — na przykład zapisana przez nowszą wersję — jest odrzucana
  z `409 RETURN_SETTLEMENT_DECISION_UNREADABLE` i nigdy nie jest liczona od nowa. Dokończ taką sprawę
  w wersji, która ją rozpoczęła.
- **Sprawy pozostawione przez wcześniejszą wersję** nie mają decyzji. Gdy dla takiej sprawy znajdzie
  się zwrot pieniędzy, przyznane środki albo faktura korygująca, sprawa jest rozliczana z ich kwotami:
  wpisane kwoty muszą zgadzać się z fakturą korygującą z dokładnością do jednego grosza na pozycji, a
  zapisywane są kwoty faktury. Zapisany zwrot albo środki przesądzają o rozwiązaniu. Zwrot wypłacony
  ręcznie nie zostawił zapisu; wtedy to operator podaje, jak sprawa jest rozliczana, a dziennik audytu
  to odnotowuje. Nie da się rozpoznać pieniędzy wysłanych przez próbę, po której nie został ani
  zapis, ani faktura korygująca. Dopóki taka sprawa jest otwarta i może kryć dawną próbę, inne sprawy
  zamówienia są odrzucane z `409 RETURN_SETTLEMENT_UNFINISHED`, aż zostanie dokończona.
- **Gdy moduł, który by to wiedział, jest wyłączony.** Dawnej próby szuka się w modułach `payments`,
  `credit_limits` i `invoices`. Jeśli któryś jest wyłączony, rozliczenie w zamówieniu z otwartą sprawą
  zgłoszoną przed aktualizacją jest odrzucane z `409 RETURN_EARLIER_ATTEMPT_UNKNOWN`, z nazwą modułu.
  Włącz go albo potwierdź na stronie sprawy, że niczego nie wypłacono, nie przyznano ani nie
  wystawiono (`nothingDoneEarlier: true` w żądaniu); dziennik audytu zapisuje to oświadczenie i moduły
  (`nothingEarlierStatedFor`). Oświadczenie jest odrzucane, gdy wystawiono już fakturę korygującą tej
  sprawy, bo dzieje się to dopiero po ruchu pieniędzy: włącz wtedy moduł. Zamówienia, których wszystkie otwarte sprawy zgłoszono po aktualizacji,
  niczego nie wymagają, podobnie jak moduł, którego nigdy nie zainstalowano.

Usunięcie danych osobowych klienta usuwa powody z otwartej decyzji; rozliczenie nadal można dokończyć.

## Zamówienie bez zapisanej wpłaty {#order-not-paid}

Zamówienie, które *oczekuje na płatność* albo którego płatność *się nie powiodła*, nie ma zapisanej
wpłaty, więc zwrot pieniędzy za jego towary wypłacałby kwotę, której sklep nie dostał (zgłoszenie
#3757). Formularz rozliczenia mówi o tym, a operator wybiera, co dzieje się z pieniędzmi:

- **Nic nie jest wypłacane, a kwota do zapłaty maleje.** Zaznaczone od razu przy zwrocie pieniędzy. Sprawa jest rozliczona, faktura korygująca
  powstaje jak przy każdym zwrocie, a kwota do zapłaty za zamówienie jest niższa o rozliczoną kwotę:
  produkty oraz dostawę i dopłatę, jeśli sprawa je zwraca. Gdy firma zwraca wszystkie produkty,
  dostawa i dopłata nadal są do zapłaty. Zamówienie zachowuje swoją sumę i status płatności. Niższą
  kwotę pokazują strona zamówienia w panelu i w sklepie, dane do przelewu, strona sprawy i e-mail o
  rozliczeniu.
- **Pieniądze wpłynęły, więc są zwracane.** Rozliczenie przebiega jak przy opłaconym zamówieniu, a
  wpis audytu zapisuje ten wybór. Zamówienie *nie* zostaje przez to oznaczone jako opłacone: zrób to
  na stronie zamówienia.

Kredyt wymaga, aby pieniądze wpłynęły. Wymiana i naprawa o nic nie pytają, podobnie jak zamówienie
kupione na limit kredytowy, przy którym maleje dług. Sprawy rozliczone przed wersją 0.118.0 nie
zmieniają się.

- **Odszkodowania** nie można potrącić, gdy nic nie jest wypłacane, bo nota obciążeniowa mówi, że
  potrącono je ze zwrotu. Rozlicz sprawę niższą kwotą uznaną albo opłatą, jeśli to właściwe; w
  przeciwnym razie najpierw zapisz wpłatę za zamówienie.
- **Rozpoczęte, ale nieukończone.** Strona sprawy pokazuje obok *Dokończ rozliczenie* przycisk
  *Rozlicz ponownie z innymi ustawieniami*, na przykład gdy pieniądze jednak wpłynęły.
- **Co liczy się jako zapłacone.** Faktura i kwoty przy oznaczeniu zamówienia jako *zwrócone* nigdy
  nie liczą tego rozliczenia jako zwrotu pieniędzy. Dla zamówienia oznaczonego jako opłacone, bez
  zaksięgowanej płatności, liczą sumę zamówienia pomniejszoną o obniżenie.
- **Inny zwrot mówi już, że pieniądze wpłynęły.** Gdy któryś zwrot tego zamówienia rozliczono jako
  *Pieniądze wpłynęły, więc są zwracane*, późniejszy można tylko wypłacić: formularz podaje, który to był zwrot, a API
  odrzuca `amount_due_lowered` z kodem `409 RETURN_PAYMENT_STATED_RECEIVED`. W odwrotnej kolejności wolno:
  wypłata po zwrocie, który obniżył kwotę.
- **Pieniądze zgłoszone, ale niezaksięgowane.** Wpłaty, którą operator płatności zgłosił w kwocie innej niż
  należna, system nie księguje (zob. stronę `payments`). Formularz rozliczenia pokazuje takie kwoty przy
  pytaniu o pieniądze, więc przed wyborem sprawdź je u operatora płatności.
- **Opłacone w międzyczasie.** Gdy zamówienie zostanie oznaczone jako opłacone między otwarciem
  formularza a końcem rozliczenia, nic nie jest rozliczane: `409 RETURN_PAYMENT_RECORDED`, a operator
  rozlicza sprawę ponownie jak przy opłaconym zamówieniu. Sprawa już rozliczona zachowuje swój wynik,
  a późniejszy zwrot tego samego zamówienia jest wypłacany.
- **Reszty nie można zapłacić online.** Nowa płatność online objęłaby pełną sumę, więc *Zapłać
  ponownie* nie jest dostępne, a `payments` jej odmawia (`PAYMENT_AMOUNT_LOWERED`); sklep uzgadnia z
  klientem, jak zapłacić resztę. Płatność otwarta przed rozliczeniem może jeszcze objąć pełną sumę.
  Strona zamówienia mówi wtedy, ile klient zapłacił i ile mu się należy, według kwoty samej płatności, i tam
  zapisujesz, że różnicę oddano (zob. [Kwota do zapłaty po
  zwrocie](orders.md#the-amount-to-pay-after-a-return)). Strona sprawy mówi tylko, że klientowi należy się
  różnica, i prowadzi do zamówienia. Zamówienie oznaczone przez operatora jako opłacone nie pokazuje takiej
  kwoty, bo nikt nie zapisał, ile wpłynęło: system liczy je tak, jakby różnicę już oddano, więc jeśli klient
  zapłacił pełną sumę, oddaj mu ją samodzielnie.
- **Odstąpienie konsumenta** rozliczone w ten sposób kończy termin zwrotu pieniędzy i znika z listy
  *Zwroty należne konsumentom*, bo konsumentowi nic się nie należy. Gdy płatność otwarta wcześniej
  pobierze potem pełną sumę, dla należnej różnicy biegnie termin (issue #3887; zob. *Wpłata po rozliczeniu
  bez wypłaty* w części [Termin zwrotu pieniędzy konsumentowi](#refund-deadline)).
- **Zanim wyłączysz moduł `returns`.** Gdy jest wyłączony, nic nie wie, o ile zwrot obniżył kwotę:
  nieopłacone zamówienie pokazuje jako kwotę do zapłaty pełną sumę, *Zapłać ponownie* pobiera pełną sumę, a
  faktura ją podaje. Najpierw zakończ nieopłacone zamówienia z obniżoną kwotą: odbierz resztę albo oznacz je
  jako opłacone.
- **Zamówienie pozostaje otwarte.** Rozliczenie zwrotu niczego nie anuluje. Gdy zwrot objął wszystko z
  zamówienia, nic nie wskazuje na wysłanie towaru, a zamówienie nie jest zakończone ani zamknięte,
  strona sprawy mówi, że zamówienie trzeba jeszcze anulować, aby zwolnić towar, i prowadzi do niego
  (`orderToCancel` w API). Dotyczy to także zamówienia opłaconego.

W API `GET /api/v1/admin/returns/:id/settlement` odpowiada dla takiego zamówienia
`paymentNotRecorded: true`, a w sytuacjach opisanych wyżej także `paymentStatedReceivedBy` i
`unmatchedPayments`. `POST` przyjmuje `paymentNotRecorded`: `amount_due_lowered` albo
`payment_received`. Zwrot pieniędzy lub kredyt bez tego pola jest odrzucany z kodem
`422 RETURN_PAYMENT_NOT_RECORDED`. Odczyty zamówienia niosą `amountDue` (`lowered`, `due`, a dla
administratora także `overpaid`), a sprawa `amountDueLowered`.
## Suma przed rozliczeniem {#settlement-sum}

Formularz rozliczenia pokazuje nad przyciskiem *Rozlicz sprawę*, ile wyniesie rozliczenie: zwracaną wartość
towarów, dostawy i dopłaty za płatność, ich sumę, kwotę potrąconą, to, co obniża dług na limicie
kredytowym albo kwotę do zapłaty za zamówienie, oraz to, co zostanie wypłacone, przez bramkę płatności
albo ręcznie. Przy środkach na przyszłe zamówienia widać, ile otrzyma klient. Sumę oblicza serwer według tych samych zasad co
samo rozliczenie (zgłoszenie #3859).

- Każda zmiana w formularzu oznacza nową sumę. Dopóki nie nadejdzie, gdy formularz jest odrzucany albo
  gdy któraś z kwot nie jest liczbą, sumy nie ma, a *Rozlicz sprawę* niczego nie rozlicza.
- To, czego jeszcze brakuje, na przykład metoda płatności, jest wypisane pod sumą.
- Jeśli zamówienie zmieni się po pokazaniu sumy i zwrot wypłaciłby inną kwotę, rozliczenie jest odrzucane
  z kodem `RETURN_PAYOUT_MISMATCH`, a formularz pokazuje nową sumę.
- Wymiana, naprawa i sprawa rozliczana poza platformą nie przenoszą pieniędzy, więc sumy nie pokazują.
- Suma nie przewiduje nieudanej wypłaty ani dokumentu, którego nie da się wystawić: to wiadomo dopiero
  przy rozliczeniu.

W API `POST /api/v1/admin/returns/:id/settlement/preview` przyjmuje treść żądania rozliczenia i wymaga tego
samego uprawnienia, `returns:write`. Niczego nie zapisuje, niczego nie wysyła i nie zostawia wpisu w
dzienniku audytu. Odpowiada polami `currency`, `resolutionType`, `total`, `goods`, `delivery`, `surcharge`,
`withheld`, `debtLowered`, `amountDueLowered`, `credited`, `paidOut`, `paidOutBy` (`gateway`, `hand` albo
`null`, gdy nic nie jest wypłacane) i `missing`. To, czego tylko brakuje, stoi w `missing` obok kwot:
`payment_method`, `refund_method_consent`, `deduction_reason` (z `returnCaseItemId`),
`payment_not_recorded`, `nothing_done_earlier` i `resolution_note`. To, co jest błędne, na przykład więcej
niż zapłacono, jest odrzucane tak jak przy rozliczeniu. Odeślij `paidOut` jako `payoutAmount` rozliczenia,
a zostanie ono odrzucone, jeśli kwota się zmieniła.

## Zwrot wypłacany przez człowieka {#refund-payout}

Rozliczenie od razu odnotowuje zwrot pieniędzy, ale samodzielnie wysyła je tylko bramka
płatnicza. Zwrot przelewem, zwrot, który bramka zostawiła sklepowi (`pending_manual`), i środki,
które nie podniosły limitu kredytowego, wysyła później człowiek. Strona sprawy pokazuje wtedy
*Wypłata zwrotu* z kwotą do wysłania, bez tego, co tylko obniżyło dług na limicie kredytowym:

- *Oznacz jako wypłacone* zapisuje, kiedy i kto to potwierdził. Potwierdzenie złożone dwa razy albo
  z dwóch okien zachowuje pierwszą datę. *Cofnij potwierdzenie* ją usuwa.
- Zwrot wykonany przez bramkę niczego tu nie pokazuje i nie da się go potwierdzić
  (`409 RETURN_REFUND_STATEMENT_REFUSED`, `no_payout_due`). Rozliczenie dokończone z oświadczeniem, że
  zwrot wypłacono ręcznie, jest nim potwierdzone.
- Zwrot liczy się jako oddany dopiero od potwierdzenia: na fakturze lub proformie wystawionej później i w
  kwotach przy oznaczeniu zamówienia jako zwróconego. Do tego czasu sklep jest go winien. Gdy operator
  płatności też zgłosi te pieniądze, liczą się raz.
- Przy zwrocie pozostawionym jako `pending_manual` pierwsze potwierdzenie trafia też do modułu
  `payments` (`statePaidByHand`), więc żadna bramka nie zostanie o niego później poproszona i liczy się
  on do tego, ile można jeszcze zwrócić z płatności. Cofnięcie potwierdzenia tego nie zmienia:
  pieniądze nadal trzeba wysłać samodzielnie. Gdy moduł `payments` jest wyłączony, takiego zwrotu nie
  można potwierdzić.
- Stan rozliczenia, status sprawy i dokumenty się nie zmieniają, nie wychodzi żaden e-mail, a kupujący
  niczego z tego nie widzi.
- Spośród zwrotów rozliczonych, zanim zaczęto to zapisywać, o potwierdzenie proszą tylko te
  pozostawione jako `pending_manual`. Przy pozostałych nic nie mówi, kto je wysłał.

## Termin zwrotu pieniędzy konsumentowi {#refund-deadline}

Konsument, który odstąpił od umowy, dostaje pieniądze w ciągu 14 dni od dnia, w którym sklep otrzymał
odstąpienie (dyrektywa 2011/83, art. 13 ust. 1). Dni liczy się tak jak w *Liczenie terminów*, a
ostatni dzień w sobotę lub niedzielę przesuwa się na poniedziałek. Sklep może wstrzymać się ze zwrotem, dopóki
nie dotrze towar albo dowód jego odesłania (art. 13 ust. 3).

- **W sprawie** karta *Termin zwrotu pieniędzy* podaje, do kiedy trzeba zwrócić pieniądze i na co
  sprawa czeka. **Na liście** kolumna *Termin zwrotu* pokazuje to samo z datą. Filtr o tej nazwie
  (`reimbursement`, kilka wartości po przecinku) ustawia najbliższą datę na początku
  (`reimbursementDueAt:asc`). *Zwroty pieniędzy dla konsumentów* w palecie poleceń otwierają listę na
  `overdue`, `due_soon`, `payout_pending` i `settlement_unfinished`.

  | Stan | Znaczenie |
  | --- | --- |
  | `awaiting_goods` | towar ma wrócić, a nie dotarł ani on, ani dowód jego odesłania |
  | `on_track`, `due_soon`, `overdue` | jedno z nich dotarło albo towar nie ma wrócić; `due_soon` zaczyna się trzy dni przed terminem |
  | `payout_pending` | sprawa rozliczona, a człowiek nie potwierdził jeszcze wypłaty (zob. *Zwrot wypłacany przez człowieka*) |
  | `settlement_unfinished` | rozliczenie zaczęto i nie dokończono, np. dlatego, że bramka nie potwierdziła zwrotu. Pieniądze mogły już wyjść: dokończ rozliczenie, zanim cokolwiek wyślesz |
  | `reimbursed` | zwrot wysłała bramka, wypłatę potwierdzono albo sprawę rozliczono inaczej. Lista nic wtedy nie pokazuje |

  Sprawa odrzucona, anulowana albo zamknięta bez rozliczenia nie ma terminu. Nie ma go też sprawa
  zamówienia bez zapisanej wpłaty: nic nie jest należne, według tej samej reguły co przy rozliczeniu.
  Gdy wpłata zostanie zapisana, termin wraca z tą samą datą; lista i dzwonek nadążają w ciągu godziny.
- **Towar dotarł**, gdy sprawa po raz pierwszy przechodzi do `received`, a towar ma wrócić, albo gdy przesyłkę zwrotną
  oznaczono jako odebraną. W procesie bez statusu `received` oznacz przesyłkę. **Dowód odesłania** to
  pierwsza przesyłka zwrotna zapisana z numerem śledzenia. **Zarejestruj przesyłkę przychodzącą** w sprawie
  pyta o numer śledzenia w oknie, zanim cokolwiek zostanie zapisane. Pole może zostać puste; dopóki jest
  puste, okno mówi, że termin nadal czeka na towar. Jedno potwierdzenie zapisuje jedną przesyłkę.
- **Towar nie ma wrócić**, gdy nic nie opuściło sklepu. Taka sprawa nie czeka: jest na liście i
  uruchamia dzwonek tak, jakby towar dotarł, a sama sprawa mówi dlaczego. Klient dowiaduje się na
  stronie sprawy i z e-maila o jej zaakceptowaniu, że nie musi nic odsyłać.
  - Sklep przyjmuje to, gdy w chwili otrzymania odstąpienia zachodzą oba warunki: nikt nie zajął się
    jeszcze zamówieniem (ma status początkowy albo zmieniła je tylko płatność) i nie ma ono przesyłki
    innej niż nieudana. W każdym innym przypadku, także gdy sklep nie może tego wiedzieć, sprawa czeka
    na towar.
  - *Towar nie wróci* w czekającej sprawie mówi inaczej i wymaga powodu. Zwrot pieniędzy już wtedy nie
    czeka; po upływie 14 dni sprawa od razu jest po terminie, o czym uprzedza okno. *Towar wróci* to
    cofa, a także poprawia sklep, gdy paczka wyszła bez zmiany statusu zamówienia.
  - Gdy wysłano część zamówienia, towar ma wrócić. Jeśli klient odstępuje tylko od pozycji, które nie
    opuściły sklepu, zaznacz, że towar nie wróci.
  - Taką sprawę rozlicza się ze statusu *Autoryzowane*, bez *Odebrane*, niezależnie od tego, co między
    nimi dopuszcza przepływ pracy; zwykła zmiana statusu nadal idzie według przepływu. Szczegóły sprawy
    zwracają `settlesWithoutGoods: true`, dopóki jest to możliwe. *Towar wróci* zamyka tę drogę, dopóki
    towar nie zostanie odebrany, z wyjątkiem rozliczenia już rozpoczętego i niedokończonego, które nadal
    kończy się ze statusu *Autoryzowane*. Towar odebrany po rozliczeniu zostaje zapisany, a sprawa zachowuje swój
    status.
- **Odstąpienie otrzymane przed zgłoszeniem sprawy**, np. e-mailem: *Ustaw wcześniejszą datę
  otrzymania* pyta o datę i o to, jak je otrzymano, i liczy termin od nowa. Data nigdy nie jest
  późniejsza niż zgłoszenie (`422`, `details.code: 'received_after_submission'`).
- **Klient jednak nie jest konsumentem**: konto osobiste może kupować na firmę, a wie o tym tylko
  sklep. *Wyłącz z terminu* pyta o powód i zachowuje go w sprawie razem z tym, kto go podał; *Przywróć
  termin* to cofa. Poza tym sprawa pozostaje odstąpieniem konsumenta, a inne rozliczenie nadal wymaga
  jego zgody.
- Wszystkie te czynności wymagają `returns:write`. W sprawie, która nie jest odstąpieniem konsumenta,
  odpowiadają `422` (`details.code: 'not_consumer_withdrawal'`), a *Towar nie wróci* także wtedy, gdy
  zapisano już towar lub dowód jego odesłania (`goods_on_record`). Dziennik audytu zapisuje, że powód
  podano, a nie jego treść; anonimizacja klienta usuwa powód. Kupujący nie widzi terminu ani powodów.
- **Dzwonek** powiadamia każdego administratora, który może przeglądać zwroty (`returns:read`), raz, gdy
  zbliża się termin zwrotu pieniędzy, i raz, gdy minął, także wtedy, gdy wypłaty nie potwierdzono albo
  rozliczenia nie dokończono. Dopóki sklep może wstrzymać się ze zwrotem, dzwonek tylko raz pyta, dwa dni
  przed terminem, czy towar wróci, chyba że ktoś już zaznaczył to w sprawie. Nie podaje klienta.
  O terminie ustawionym od nowa powiadamia od nowa.
- **Wpłata po rozliczeniu bez wypłaty.** Odstąpienie konsumenta od nieopłaconego zamówienia rozliczone
  jako *Nic nie jest wypłacane, a kwota do zapłaty maleje* nie wymaga zwrotu pieniędzy. Gdy płatność
  otwarta wcześniej mimo to pobierze pełną sumę, zamówienie jest winne konsumentowi różnicę, a sprawa
  wraca na listę *Zwroty należne konsumentom*, tylko z tą różnicą (issue #3887):
  - Termin to 14 dni, jak przy każdym odstąpieniu, liczone od dnia otrzymania wpłaty, bo wcześniej nic
    nie było należne. Dopóki towar ma wrócić, a nie dotarł ani on, ani dowód jego odesłania, zwrot może
    na niego czekać, jak wyżej.
  - Kolumna *Termin zwrotu* pokazuje tę datę, a kolumna kwoty to, co jeszcze trzeba oddać, np.
    *60,00 zł do oddania po późnej wpłacie*. Strona sprawy podaje, kiedy wpłata dotarła. Nie oferuje
    *Ustaw wcześniejszą datę otrzymania*, bo ten dzień nie przesuwa tego terminu.
  - Dzwonek mówi o nim jak o każdym zwrocie: raz, gdy termin się zbliża, i raz, gdy minął.
  - Gdy zapiszesz na zamówieniu, że oddano część różnicy, sprawa zostaje na liście z resztą. Gdy zapiszesz
    całość, sprawa znika z listy i z dzwonka w ciągu godziny. Jeśli potem wycofasz zapis, sprawa w ciągu
    godziny wróci na listę, z tym samym terminem.
  - Sprawa jest oceniana, gdy `payments` zgłosi wpłatę, i co godzinę, dopóki różnica jest należna.
    Cogodzinne zadanie ocenia też każde takie odstąpienie przez 60 dni od rozliczenia i przez 60 dni od
    terminu różnicy, więc wpłata, której zgłoszenie przepadło, np. gdy moduł `returns` był wyłączony,
    zostaje znaleziona w ciągu godziny. Wpłata, która dotrze później, jest oceniana, gdy zostanie
    zgłoszona. Gdy moduł `payments` jest wyłączony, taki termin nie jest liczony. Nie ma go też zamówienie oznaczone jako opłacone przez
    operatora, bo nikt nie zapisał, ile wpłynęło.
  - Zamówienie firmy nie ma takiego terminu, podobnie jak sprawa rozliczona z wypłatą.
  - Klient, który usunął konto: sprawa rozliczona w ten sposób nie wymagała przelewu, więc numer konta do
    zwrotu usunięto razem z resztą danych osobowych, a wpłata go nie przywraca. Zapytaj klienta, dokąd
    wysłać różnicę.
- **Zwroty zgłoszone przed aktualizacją** i wciąż otwarte dostają termin w cogodzinnym zadaniu
  `returns-housekeeping`, które najpierw ustala, czy zwrot był odstąpieniem konsumenta, tak jak przy
  zgłaszaniu. O tym, co znajdzie, nie powiadamia: sprawa już spóźniona jest widoczna na liście, a dzwonek
  odzywa się dopiero przy późniejszej zmianie. Dziennik audytu zapisuje
  `return_case.consumer_withdrawal.classify`. Zamknięta sprawa pozostaje bez zmian.

## Odmowy

Każda odmowa poniżej ma własny kod i zdanie po angielsku i po polsku, które wymienia wartości z
`details`. Kupujący czyta je w języku, o który poprosił storefront, operator — w swoim. Do zgłoszenia
#625 były to odpowiedzi `VALIDATION_FAILED`, zwykle z powodem w `details.code`; status się nie
zmienił. Kod statusu trafia do `details.statusCode`, bo `details.code` jest miejscem na token odmowy.

| Kod | Status | Kiedy | `details` |
| --- | --- | --- | --- |
| `RETURN_ORDER_NOT_ELIGIBLE` | `422` | `POST /api/v1/returns` — zamówienie nie jest jeszcze zrealizowane | `orderId` |
| `RETURN_WITHDRAWAL_UNAVAILABLE` | `422` | `POST /api/v1/orders/:orderId/withdrawal` — od umowy dotyczącej tego zamówienia nie można odstąpić | `reason`: `not_consumer`, `period_ended`, `order_cancelled` albo `nothing_to_withdraw` |
| `RETURN_WITHDRAWAL_CANCELLED` | `409` | ta sama ścieżka oraz `POST /api/v1/returns` — klucz zgłoszenia należy do odstąpienia, które potem anulowano; trzeba potwierdzić ponownie z nowym kluczem | `returnCaseId` |
| `RETURN_WITHDRAWAL_SUBMISSION_ID_USED` | `422` | `POST /api/v1/orders/:orderId/withdrawal` — `submissionId` użyto już dla innej treści, innego zamówienia albo innej sprawy | — |
| `RETURN_WITHDRAWAL_CUSTOMER_ONLY` | `403` | ta sama ścieżka oraz `POST /api/v1/returns/:id/cancel` dla odstąpienia — wysłane z sesji wsparcia | — |
| `RETURN_WITHDRAWAL_RATE_LIMITED` | `429` | pierwsza z tych ścieżek — więcej niż 10 potwierdzeń z jednego konta w ciągu godziny | `minutes` |
| `RETURN_QUANTITY_EXCEEDS_RETURNABLE` | `422` | `POST /api/v1/returns` — pozycja żąda więcej, niż można jeszcze zwrócić | `orderItemId`, `requested`, `remaining` |
| `RETURN_REASON_INACTIVE` | `422` | `POST /api/v1/returns` — powód został wyłączony (sprawa do zamówienia lub reklamacja bez zamówienia) | `reasonId` |
| `RETURN_COMMENTS_CLOSED` | `409` | komentarz do sprawy w statusie końcowym | `returnCaseId`, `statusCode` |
| `RETURN_CASE_CLOSED` | `409` | `POST /api/v1/returns/:id/select-delivery-method`, `POST /api/v1/returns/:id/attachments` lub `POST /api/v1/returns/track/attachments` dla sprawy w statusie końcowym | `returnCaseId`, `statusCode` |
| `RETURN_DELIVERY_METHOD_UNAVAILABLE` | `422` | ta sama trasa — metoda dostawy zwrotu nie jest oferowana | `returnDeliveryMethodId` |
| `RETURN_SETTLEMENT_IN_PROGRESS` | `409` | `POST /api/v1/admin/returns/:id/settlement` — trwa rozliczanie innego zwrotu z tego zamówienia; spróbuj ponownie | `orderId` |
| `RETURN_SETTLEMENT_DECIDED` | `409` | ta sama trasa — rozliczenie rozpoczęto z innymi wyborami, które podaje `details`; dokończ je z tamtymi | `code` (`refund`, `credit` albo `correction` dla sprawy pozostawionej przez wcześniejszą wersję), `resolutionType`, `total`, `currency` oraz `lines`, opłaty, `refundPaymentMethodId` i `createCorrectiveInvoice` decyzji albo `number`, `correctionId` i `lineAmounts` korekty |
| `RETURN_SETTLEMENT_UNFINISHED` | `409` | rozliczenie innej sprawy zamówienia albo zmiana sprawy lub przepływu, którego potrzebuje, gdy rozliczenie jest otwarte | `reference`, `returnCaseId` |
| `RETURN_SETTLEMENT_DECISION_UNREADABLE` | `409` | trasa rozliczenia — zapisanej decyzji nie da się odczytać | `reference`, `returnCaseId` |
| `RETURN_EARLIER_ATTEMPT_UNKNOWN` | `409` | trasa rozliczenia — sprawa zgłoszona przed aktualizacją może kryć wcześniejszą próbę, a moduł, który by to wiedział, jest wyłączony; wyślij `nothingDoneEarlier: true`, aby oświadczyć, że niczego nie zrobiono | `code` (`payments`, `credit_limits` albo `invoices`, pierwszy z nich), `modules`, `reference`, `returnCaseId` |
| `RETURN_CORRECTION_WAIVER_REFUSED` | `409` | trasa rozliczenia z `withoutCorrectiveInvoice` oraz trasa dokumentu zastępczego — sprawy nie można zostawić bez faktury korygującej | `code` (`not_started`, `correction_possible`, `money_not_moved`, `future_date`, `not_to_issue`), `returnCaseId` |
| `RETURN_PAYOUT_MISMATCH` | `422` | trasa rozliczenia — `payoutAmount`, czyli kwota, jakiej wypłaty żądanie oczekuje, nie jest kwotą do wypłaty: zamówienie zmieniło się od tego czasu albo część obniża dług na limicie kredytowym | `requested`, `payable`, `lowered`, `currency` |
| `RETURN_PAYMENT_NOT_RECORDED` | `422` | trasa rozliczenia — zwrot pieniędzy lub kredyt za zamówienie bez zapisanej wpłaty, bez pola `paymentNotRecorded`; kredyt wymaga `payment_received` | `code`: `refund` albo `credit` |
| `RETURN_PAYMENT_RECORDED` | `409` | trasa rozliczenia — nic nie miało być wypłacone, a zamówienie zostało w międzyczasie opłacone | `returnCaseId` |
| `RETURN_PAYMENT_STATED_RECEIVED` | `409` | trasa rozliczenia — nic nie miało być wypłacone, a inny zwrot tego zamówienia rozliczono ze stwierdzeniem, że pieniądze wpłynęły | `returnCaseId`, `reference` tamtego zwrotu |
| `RETURN_DAMAGES_WITHOUT_PAYOUT` | `422` | trasa rozliczenia — potrącone odszkodowanie, gdy nic nie jest wypłacane | — |
| `RETURN_REFUND_STATEMENT_REFUSED` | `409` | trasa rozliczenia (`refundMade`, `refundNotMade`), `POST …/refund-statement` i `PUT …/refund-payout` — oświadczenie o zwrocie pieniędzy w tej sprawie nie zgadza się z tym, co wiadomo | `code` (`partly_reported`, `corrected`, `invoices_off`, `none_unconfirmed`, `future_date`, `case_open`, `before_request`, `already_stated`, `no_payout_due`, `gateway_asked` albo `reported_after_statement`), `returnCaseId`, przy `partly_reported` i `reported_after_statement` także `amount`, `reported`, `currency`, a przy `already_stated` `statedBy` i `statedOn` |
| `RETURN_REFUND_EXCEEDS_PAID` | `422` | ta sama trasa — zwrot wyższy niż dopuszczalny, dla pozycji albo, z `code` `delivery` / `surcharge`, dla opłaty | `returnCaseItemId` (pozycja), `requested`, `maximum`, `currency` |
| `RETURN_REFUND_GATEWAY_FAILED` | `502` | ta sama trasa — bramka płatności odrzuciła zwrot; nic nie zostaje rozliczone. Z `code` `unconfirmed` nic nie potwierdza, że pieniądze nie ruszyły, i rozliczenie pozostaje otwarte | `code`, `settlementState`, `failureReason` (słowa bramki), `providerDetails` |
| `RETURN_STATUS_CODE_TAKEN` | `409` | `POST /api/v1/admin/returns/statuses` — inny status ma już ten kod | `statusCode` |
| `RETURN_STATUS_TERMINAL_HAS_TRANSITIONS` | `409` / `422` | oznaczenie statusu z przejściami wychodzącymi jako końcowego (`code` `mark_terminal`) albo przejście ze statusu końcowego w `PUT …/transitions` (`code` `add_transition`) | `statusCode` oraz `outgoingCount` albo `toStatusCode` |
| `RETURN_STATUS_NOT_DELETABLE` | `409` | usunięcie statusu początkowego (`code` `initial`) | `statusCode` |
| `RETURN_STATUS_IN_USE` | `409` | usunięcie statusu, w którym są sprawy | `statusCode`, `caseCount` |

Kwoty są ciągami z dwoma miejscami po przecinku. Nieznana pozycja zamówienia lub zwrotu, nieznany
identyfikator powodu, brak metody płatności zwrotu, pusty powód odrzucenia i przejście wskazujące
nieistniejący status nadal dają `VALIDATION_FAILED`.

Rozliczenie zwrotu pieniędzy dla zamówienia opłaconego przez bramkę może też odrzucić moduł
`payments`, zanim bramka zostanie wywołana, bez rozliczania czegokolwiek:
`422 PAYMENT_REFUND_EXCEEDS_REMAINING`, gdy zwrot — pozycje razem z opłatami — przekracza kwotę, którą
można jeszcze zwrócić z płatności zamówienia (`maximum` podaje, ile można), oraz
`422 PAYMENT_REFUND_AMOUNT_CHANGED`, gdy ponowione rozliczenie prosi o inną kwotę niż zwrot już
wykonany dla sprawy. Rozliczenie ponowione po tym, jak zwrot przeszedł — na przykład gdy nie powiodła
się faktura korygująca — kończy się bez drugiego zwrotu (zob. *Rozliczenie rozpoczęte i
niedokończone*). Oba przypadki opisuje strona modułu
*Płatności*.

## Dokąd wraca towar i kto pokrywa koszt {#return-shipping}

Dwa ustawienia grupy **Zwroty** mówią, jak towar wraca do sklepu. Oba można ustawić dla całego sklepu
i, na kanale sprzedaży, dla samego tego kanału.

- **Adres do zwrotów** (`returns.return_address`) — adres, na który klienci odsyłają towar. Na
  ekranie ustawień ma własny formularz: **Nazwa odbiorcy**, **Firma**, **Ulica i numer**, **Kod
  pocztowy**, **Miejscowość**, **Kraj** (wybierany z listy) i **Telefon**. Firma i telefon są
  opcjonalne; pola oznaczone * są potrzebne. Adres zapisany z brakującym lub błędnym polem jest
  odrzucany, pole mówi, co jest nie tak, a kursor przechodzi do pierwszego takiego pola.
  **Wyczyść adres** opróżnia formularz; zapisany pusty adres nie jest nigdzie podawany. Wybierz
  kanał sprzedaży w polu *Edycja dla*, by nadać temu kanałowi osobny adres. Adres jest
  odczytywany za każdym razem, gdy jest pokazywany, więc zmiana dociera do każdej otwartej sprawy.
  Zapisana wartość, której formularz nie może pokazać w całości, na przykład zapisana przez API z
  polem, którego adres nie ma, jest pokazywana jako tekst JSON, by nic nie zostało nadpisane
  niepostrzeżenie.
- **Kto pokrywa koszt odesłania towaru** (`returns.return_shipping_cost_bearer`) — *Nie podawaj*
  (domyślnie), *Klient* albo *Sklep*. Przy odstąpieniu konsumenta od umowy decyduje to ustawienie.
  Przy zwykłym zwrocie koszt zwrotu złożonego w okresie bezpłatnego zwrotu pokrywa sklep, a poza nim
  decyduje ustawienie. Dopóki ustawienie ma wartość *Nie podawaj*, żadna sprawa nic o tym nie mówi. Reklamacja nigdy nie podaje, kto pokrywa koszt. To, co podaje sprawa, jest
  ustalane w chwili jej złożenia: późniejsza zmiana ustawienia nie zmienia żadnej sprawy, a sprawa
  złożona przed tym wydaniem nie podaje nic.

**Gdzie są pokazywane.** Potwierdzenie odstąpienia (`return_withdrawal_acknowledgement`), e-mail o
akceptacji zwrotu lub reklamacji (`return_authorized`, a dla gościa `return_guest_authorized`),
strona sprawy klienta i strona śledzenia reklamacji gościa. Podsumowanie i potwierdzenie
formularza odstąpienia podają, kto pokrywa koszt, bez adresu. Szablony e-maili mają trzy nowe
zmienne:

| Zmienna | Wartość |
| --- | --- |
| `returnAddress` | Adres w jednym wierszu, z nazwą kraju w języku e-maila; pusta, gdy adres nie jest podawany |
| `costByShop` | `yes`, gdy koszt pokrywa sklep, w przeciwnym razie pusta |
| `costByCustomer` | `yes`, gdy koszt pokrywa klient, w przeciwnym razie pusta |

**Kiedy są pokazywane.** Tylko dopóki klient ma jeszcze towar do odesłania:

- **Od kiedy.** Odstąpienie konsumenta od umowy pokazuje oba od razu. Zwykły zwrot i reklamacja
  pokazują adres na stronie sprawy od statusu *Authorized*, gdy sklep zgodził się przyjąć
  towar; koszt zwykłego zwrotu jest pokazywany od złożenia sprawy.
- **Do kiedy.** Oba znikają, gdy towar zostanie przyjęty albo gdy przesyłka z numerem do śledzenia
  potwierdzi, że jest w drodze. Przesyłka zapisana bez numeru do śledzenia niczego nie potwierdza
  i oba zostają. Sprawa zapisuje towar jako całość, nie pozycja po pozycji, więc pierwsze przyjęcie
  lub potwierdzenie kończy oba dla całej sprawy.
- **Towar, który nie opuścił sklepu.** Odstąpienie od zamówienia, z którego nic nie wysłano, nie
  pokazuje żadnego z nich, a jego formularz nie podaje, kto pokrywa koszt. Sprawa nadal zapisuje
  to, co podała, więc zdanie pojawi się, gdy operator zaznaczy, że towar jednak wraca.
- **Sam adres** nie jest podawany, dopóki nie jest ustawiony albo zapisana wartość nie jest
  poprawnym adresem (to trafia do logu), ani gdy w sprawie wybrano metodę dostawy zwrotu, bo towar
  odbiera kurier lub automat paczkowy. Zdanie o koszcie nie zależy od metody dostawy.
- **Nigdy** w sprawie zamkniętej lub rozliczonej i nigdy w widoku sprawy dla operatora.

**Zapisany w sprawie ponoszący koszt** (`returnCostBearer`, obok kosztu wybranej metody dostawy)
wynika z tej samej reguły co to, co słyszy klient, więc jedno nigdy nie przeczy drugiemu. Jest
zapisywany przy złożeniu sprawy i przy wyborze metody dostawy zwrotu; wtedy sprawa, która podała,
kto pokrywa koszt, zachowuje to.

### Aktualizacja do 0.118.0 {#return-shipping-upgrade}

- Ustawienie **Kto ponosi koszt zwrotu po oknie bezpłatnego zwrotu**
  (`returns.default_cost_bearer_outside_window`) zostało usunięte. Sklep, który miał w nim *Sklep*,
  ma teraz w **Kto pokrywa koszt odesłania towaru** wartość *Sklep*, w tym samym zakresie, i podaje
  klientom, że koszt pokrywa sklep. Wartość *Klient* nie jest przenoszona: ustaw nowe ustawienie na
  *Klient*, aby im to podać.
- Ustaw **Adres do zwrotów**, aby adres był podawany.
- Szablon, który został przez Ciebie zmieniony, nie dostaje nowych bloków. Dodaj je ręcznie w
  **Wiadomości → Maile transakcyjne**, na przykład
  `{{if returnAddress}}Odeślij towar na adres: {{var returnAddress}}.{{/if}}` oraz
  `{{if costByShop}}Koszt odesłania towaru pokrywa sklep.{{/if}}{{if costByCustomer}}Koszt odesłania towaru pokrywasz Ty.{{/if}}`.

## Liczenie terminów

Oba terminy, które ocenia ten moduł — okres bezpłatnego zwrotu kanału i ustawowy termin konsumenta
na odstąpienie od umowy — liczą się od tej samej chwili: wejścia zamówienia w status kończący
realizację (`completingStatusEnteredAt` z `OrderReturnContextPort`). Zamówienie, które nie zostało
zrealizowane, nie rozpoczęło żadnego z nich. Platforma nie zna daty doręczenia (sukces przesyłki
oznacza przyjęcie paczki przez przewoźnika, co następuje wcześniej, niż konsument ją otrzyma), więc
zrealizowanie zamówienia przez operatora jest najbliższym dostępnym faktem; strona Orders prosi
operatorów, by realizowali zamówienie, gdy towar został doręczony. Moduł nie odczytuje do tego
modułu Shipments, więc jego wyłączenie nie zmienia żadnego z terminów.

- **Dni kalendarzowe w strefie czasowej kanału sprzedaży.** Termin *n* dni kończy się z końcem
  *n*-tego dnia kalendarzowego po dniu realizacji, w strefie ustawionej na stronie kanału
  (`sales_channels.time_zone`, domyślnie `Europe/Warsaw`). Ustawienie `returns.time_zone` jest
  domyślnie puste; wpisana w nim strefa (nazwa IANA, ustawiana także dla kanału sprzedaży; strefa
  nieznana środowisku jest odrzucana) ma pierwszeństwo. Samego dnia realizacji się nie wlicza.
- **Weekendy.** Ostatni dzień przypadający w sobotę lub niedzielę przesuwa się na najbliższy
  poniedziałek. Święta nie są uwzględniane: nie ma kalendarza świąt. Gdy ostatni dzień jest świętem,
  przyjmij oświadczenie złożone następnego dnia roboczego; dzięki 7 dniom karencji funkcja
  odstąpienia jest wtedy nadal dostępna.
- **Termin ustawowy** wynosi 14 dni bez względu na `returns.free_return_days` — kanał ustawiony na
  `0` lub na mniej dni nie może go skrócić.
- **7 dni karencji.** Operator może zrealizować zamówienie, zanim paczka dotrze, dlatego odstąpienie
  od umowy pozostaje możliwe jeszcze przez 7 dni kalendarzowych po późniejszym z dwóch końców:
  terminu ustawowego i okresu bezpłatnego zwrotu kanału. Odstąpienie złożone po terminie
  ustawowym jest przyjmowane, a panel **Odstąpienie konsumenta od umowy** w otwartej sprawie mówi, kiedy
  skończyło się 14 dni, do oceny operatora (zob. [Odstąpienie konsumenta od umowy: przewodnik dla
  sklepu](./consumer-withdrawals.md)).
- **Co czyta klient.** Strona zamówienia, formularz i e-mail o anulowanym odstąpieniu mówią, że data
  liczy się od dnia, w którym sklep zrealizował zamówienie, i że klient, który otrzymał towar później,
  ma więcej czasu. Gdy trwa własny, dłuższy okres zwrotu sklepu, formularz podaje jego koniec zamiast
  pisać, że 14 dni minęło (`shopPeriodEndsAt`).
- **Co czyta operator.** Daty sprawy związane z terminami są podane w strefie, w której liczy się
  termin, razem z jej nazwą (`timeZone`).

We wcześniejszych wydaniach okres bezpłatnego zwrotu kończył się dokładnie `free_return_days × 24 h` po
ostatniej edycji zamówienia. Teraz kończy się do jednego dnia później (do trzech przy weekendzie),
nigdy wcześniej. Termin ustawowy i okres karencji wylicza `domain/withdrawal-period.ts`,
z których korzysta opisana niżej funkcja odstąpienia od umowy.

## Odstąpienie konsumenta od umowy {#consumer-withdrawal}

Konsument, który kupuje na odległość, może odstąpić od umowy w ustawowym terminie bez podawania
przyczyny i otrzymuje wtedy zwrot tym samym sposobem płatności, chyba że wyraźnie zgodzi się na inny
(dyrektywa 2011/83 art. 9 i 13 ust. 1; w Polsce art. 27 i 32 ustawy o prawach konsumenta). Ten moduł
odróżnia taką sprawę od każdego innego zwrotu i rozlicza ją zgodnie z tym.

- **Która sprawa jest odstąpieniem konsumenta.** Zwrot (`return`, nigdy reklamacja) zgłoszony przez
  organizację **osobistą** (taką, jaką każdy konsument otrzymuje przy zakupie; nigdy firmę), w czasie,
  gdy odstąpienie od umowy jest jeszcze możliwe dla tego zamówienia: ustawowe 14 dni, dłuższy okres
  bezpłatnego zwrotu kanału i 7 dni karencji po obu (zob. *Liczenie terminów*). Odpowiedź ustala się
  w chwili zgłoszenia sprawy, a szczegóły sprawy podają ją jako `consumerWithdrawal`; widok sprawy w
  panelu administracyjnym oznacza ją jako **Odstąpienie konsumenta**. Zwrot organizacji osobistej
  zgłoszony po okresie karencji jest zwrotem handlowym na zasadach sklepu i nic z poniższego go nie
  dotyczy. O tym, czy organizacja jest *osobista*, decyduje chwila złożenia zamówienia: zamówienie
  złożone, gdy organizacja była osobista, pozostaje zamówieniem konsumenta także po tym, jak operator
  przekształci tę organizację w firmę. Zamówienie zapisuje to przy złożeniu; dla zamówienia złożonego,
  zanim zaczęło to zapisywać, decyduje organizacja i chwila jej przekształcenia. Od umowy może odstąpić
  także konto osobiste, które podało przy zamówieniu NIP: panel **Odstąpienie konsumenta od umowy**
  pokazuje ten numer, bo zakup mógł być związany z działalnością gospodarczą, i decyduje operator.
  Gdy oświadczenie dotarło do sklepu inaczej, np. w sprawie zamówienia firmy, operator oznacza zwrot
  (zob. *Oznaczanie zwrotu jako odstąpienia konsumenta*).
- **Sprawy zgłoszone przed tym wydaniem** nie mają odpowiedzi (`consumerWithdrawal: null`) i są
  traktowane jak zwykłe zwroty. Ich klasyfikacja wymaga danych organizacji, których migracja nie może
  odczytać, dlatego otwarte sprawy klasyfikuje w tle cogodzinne zadanie.
- **Domyślnie zwrot pieniędzy.** Formularz rozliczenia zaczyna od **Zwrot pieniędzy** na sposób
  płatności zamówienia (`defaultRefundPaymentMethodId` w danych wstępnych rozliczenia). Sposób
  płatności wybiera się po nazwie z listy sposobów płatności sklepu, na której sposób zamówienia jest
  pierwszy i oznaczony; gdy listy nie da się odczytać, formularz pokazuje pole na identyfikator
  sposobu. Środki na koncie, wymiana i naprawa są widoczne, ale nie można ich wybrać, dopóki nie zapisano zgody konsumenta, a rozliczenie je
  odrzuca z `422 RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED` (`details.resolution` wskazuje
  odrzucony sposób). Dane wstępne wymieniają je w `consentRequiredFor` i nadal podają wszystkie sposoby
  w `resolutionOptions`. Zwroty firm i reklamacje się nie zmieniają.
- **Inna metoda płatności wymaga zgody klienta.** Pieniądze wracają tą drogą, którą opłacono
  zamówienie. Zwrot inną metodą jest odrzucany z `422 RETURN_REFUND_METHOD_CONSENT_REQUIRED`, dopóki
  nie ma zapisanej zgody samego klienta: danej w sklepie razem z odstąpieniem albo zapisanej przez
  operatora z datą i źródłem (*Rachunek do zwrotu pieniędzy*, który formularz pokazuje pod metodą).
  Dla zamówienia opłaconego przelewem każda metoda typu przelew to ta sama droga. Metoda samego
  zamówienia jest przyjmowana zawsze, także po jej usunięciu. Przy zamówieniu opłaconym gotówką
  oznacza oddanie pieniędzy do ręki i formularz to mówi: przelew wymaga zgody. Metody, które jej nie
  wymagają, formularz dostaje w `refundMethodsWithoutConsent`. Rozpoczęte rozliczenie kończy się bez
  ponownego sprawdzania. Wpis w historii (`return.settled`) zapisuje `consumerWithdrawal: true` i
  `refundMethodDiffers`.
- **Metoda musi istnieć.** W każdej sprawie identyfikator, który nie wskazuje metody płatności, jest
  odrzucany z `422 RETURN_REFUND_METHOD_UNKNOWN`.
- **Limit kredytowy tylko dla zamówienia nim opłaconego.** Metoda płatności typu limit kredytowy jest
  odrzucana jako metoda zwrotu przy odstąpieniu konsumenta z `422 RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE`,
  chyba że zamówienie opłacono limitem kredytowym, niezależnie od zapisanej zgody. Formularz rozliczenia
  wtedy jej nie oferuje. Zwroty firm i reklamacje się nie zmieniają.
- **Zapisanie zgody konsumenta.** Zgoda zwykle dociera do sklepu e-mailem albo telefonicznie.
  Operator z uprawnieniem `returns:write` zapisuje ją w panelu **Odstąpienie konsumenta od umowy**
  sprawy: na co konsument się zgodził (środki na koncie, wymiana albo naprawa), kiedy (nie w
  przyszłości i nie przed zgłoszeniem sprawy) oraz dowód o długości do 2000 znaków, na przykład
  *„E-mail klienta z 10 listopada 2026, zgłoszenie nr 123”*. Rozliczenie przyjmuje wtedy ten sposób,
  a dwa pozostałe nadal odrzuca. Ponowne zapisanie zastępuje wcześniejszą zgodę. **Wycofaj zgodę**
  usuwa ją po potwierdzeniu, które mówi, co zostanie utracone: notatka z dowodem jest usuwana, a
  historia zachowuje informację, że zgodę zarejestrowano i wycofano. Obie czynności trafiają do dziennika zdarzeń (`return_case.alternative_consent.record` i
  `.revoke`) z operatorem jako wykonawcą; wpis zawiera sposób rozliczenia, chwilę i źródło, ale nie
  treść dowodu, która zostaje w sprawie. Po rozliczeniu sprawy zgoda jest zamrożona: obie czynności
  odpowiadają `409` (`details.code: 'consent_frozen'`). Sprawy w **statusie końcowym** skonfigurowanego
  przebiegu (`rejected`, `cancelled` albo dowolny status, który operator oznaczył jako końcowy) nie da
  się już rozliczyć, więc jej zgoda jest również zamknięta: obie czynności odpowiadają `409`
  (`details.code: 'case_closed'`), nic nie jest zapisywane, a panel pokazuje zapisaną zgodę tylko do
  odczytu, bez akcji. Czas wyrażenia zgody jest pokazywany w strefie czasowej przeglądarki operatora,
  podanej obok. Sprawa, która nie jest odstąpieniem
  konsumenta, odpowiada `422` (`details.code: 'not_consumer_withdrawal'`).

### Oznaczanie zwrotu jako odstąpienia konsumenta {#withdrawal-mark}

Funkcja odstąpienia nie jest dostępna dla konta firmowego, a oświadczenie może też przyjść e-mailem
lub listem. Platforma nie może o nim wiedzieć, więc operator z uprawnieniem `returns:write` podaje to
w sprawie: **Oznacz jako odstąpienie konsumenta** na karcie sprawy pyta o dzień otrzymania
oświadczenia i o powód (do 2000 znaków). To, czy klient ma prawo odstąpić od umowy, ocenia sklep.

- **Od tej chwili sprawa jest odstąpieniem konsumenta** (`consumerWithdrawal: true`), tak jakby
  zgłosiła ją funkcja odstąpienia: ma termin zwrotu pieniędzy, jest na liście *Zwroty pieniędzy dla
  konsumentów*, dzwoni dla niej dzwonek, a zasilenie limitu, wymiana i naprawa wymagają zgody
  konsumenta. Odstąpienie od umowy dotyczącej całego zamówienia domyślnie zwraca koszt dostawy i
  dopłatę za płatność, gdy oświadczenie przyszło w terminie na odstąpienie.
- **Dzień** liczy się w strefie `returns.time_zone` i może być późniejszy niż zgłoszenie zwrotu. Dzień z
  przyszłości i dzień sprzed złożenia zamówienia są odrzucane (`422`, `details.code`
  `received_in_future`, `received_before_order`). Od tego dnia liczy się termin. To, czy
  towar ma wrócić, sklep ocenia tak jak przy funkcji odstąpienia, w chwili oznaczenia.
  *Ustaw wcześniejszą datę otrzymania* nie jest wtedy dostępne: dzień zmienia się razem z oznaczeniem
  (`withdrawal_marked`).
- **Zmień dzień lub powód** poprawia oznaczenie. **Cofnij oznaczenie** przywraca zwykły zwrot i usuwa
  powód, dzień, zgody i numer rachunku do zwrotu.
- **Których spraw to dotyczy.** Nie reklamacji (`422`, `mark_not_a_return`) ani sprawy, która już jest
  odstąpieniem konsumenta (`422`, `already_consumer_withdrawal`). Gdy sprawę rozliczono albo pieniądze
  już zwrócono, oznaczenia nie można zmienić (`409`, `mark_frozen`, a przy niedokończonym rozliczeniu
  `RETURN_SETTLEMENT_UNFINISHED`), podobnie w sprawie zamkniętej (`409`, `case_closed`).
- **Z powodu oznaczenia nie wychodzi żaden e-mail**, a kupujący nie widzi, kto je dodał ani dlaczego.
- **Sprawa** podaje je jako `withdrawalMark`. Anonimizacja konta klienta usuwa powód. Dzień zostaje,
  jako sama data, bo liczą się od niego rozliczenie i zgody. Zostaje też data, do której trzeba zwrócić
  pieniądze. Takiej sprawy nie można już oznaczyć (`409`, `personal_data_erased`).

### Funkcja odstąpienia od umowy {#the-withdrawal-function}

Konsument może odstąpić od umowy samodzielnie, bez udziału operatora (dyrektywa 2011/83 art. 11a,
dodany dyrektywą (UE) 2023/2673).

- **Kto.** Tylko konto, które złożyło zamówienie, i tylko dla zamówienia złożonego, gdy organizacja
  była osobista. Prawo zostaje przy nim także po przekształceniu organizacji w firmę i po
  przeniesieniu konta do innej organizacji, i nie wymaga żadnego uprawnienia w organizacji. Nie zależy
  od kanału sprzedaży, z którego przychodzi żądanie. Po takim przeniesieniu konto nadal otwiera wysłane
  odstąpienie, odpowiada w nim i może je anulować, choć jego lista zwrotów go nie pokazuje. Każdy inny
  dostaje `404`, jak dla zamówienia, które nie istnieje.
- **Nie w sesji wsparcia.** Administrator zalogowany jako klient widzi stronę, ale nie może wysłać
  oświadczenia ani go anulować: `403 RETURN_WITHDRAWAL_CUSTOMER_ONLY`. Zwrot, który zgłosi za klienta
  zwykłym formularzem, jest zwykłym zwrotem, bez oświadczenia.
- **Gdzie w sklepie.** Strona zamówienia ma przycisk *Odstąp od umowy tutaj*, taki sam jest w
  e-mailu z potwierdzeniem zamówienia, a stopka prowadzi do `/withdraw`, gdzie klient wybiera
  zamówienie. Kto nie jest zalogowany, najpierw się loguje i wraca do formularza. Link w stopce widzą
  klienci z kontem osobistym oraz odwiedzający, dopóki sklep pozwala na rejestrację bez firmy
  albo ma klienta z kontem osobistym. To ostatnie może być widoczne dopiero po pięciu minutach.
  Po odstąpieniu strona zamówienia pokazuje temu, kto je wysłał, datę, status sprawy i link do niej. Strona
  CMS o adresie `/withdraw` przestaje być widoczna: nadaj jej inny adres.
- **Trzy kroki, bez JavaScriptu.** Formularz (całe zamówienie albo wybrane produkty, imię i nazwisko,
  adres e-mail i, gdy jest potrzebny, rachunek do zwrotu), podsumowanie z przyciskiem *Potwierdź
  odstąpienie od umowy* oraz potwierdzenie z datą i godziną serwera. Przed potwierdzeniem nic nie jest
  wysyłane. Napisy są tekstami sklepu (`storefront/lib/i18n/messages/withdraw.ts`); napisy obu
  przycisków wskazuje prawo, więc zmieniaj je tylko na słowa, które mówią to samo.
- **Kiedy.** Od chwili złożenia zamówienia do końca opisanego wyżej terminu, także zanim zamówienie
  zostanie zakończone. `GET` podaje `available`, a gdy jest `false`, także `reason`, oraz daty,
  pozostałe pozycje i imię, nazwisko i adres e-mail, od których zaczyna formularz.
- **Co jest zapisywane.** Potwierdzone oświadczenie: data i godzina serwera, podane przez konsumenta
  imię, nazwisko i adres e-mail, numer zamówienia oraz całe zamówienie albo pozycje i ilości.
  Oświadczenie otwiera zwykłą sprawę zwrotu, oznaczoną jako odstąpienie konsumenta. Przyczyna nie jest
  wymagana, można ją podać. Gdy czegoś z całego zamówienia nie można zwrócić, oświadczenie wymienia
  pozycje, które można, a `notIncludedLines` i e-mail mówią, co zostało pominięte.
- **Wysłane dwa razy.** Powtórzony `submissionId` zwraca pierwsze oświadczenie z pierwszą datą i
  godziną: jedno oświadczenie, jedna sprawa, jeden e-mail. Ten sam identyfikator z inną treścią jest
  odrzucany z `422 RETURN_WITHDRAWAL_SUBMISSION_ID_USED`.
- **Najwyżej 10 potwierdzeń na godzinę** z jednego konta. Odmowa,
  `429 RETURN_WITHDRAWAL_RATE_LIMITED`, podaje, kiedy spróbować ponownie. Powtórzenie własnego
  oświadczenia konta — ten sam `submissionId`, dla tego samego zamówienia, z tą samą treścią — także
  po przekroczeniu limitu dostaje swoje oświadczenie i nie jest liczone: nie wysyła e-maila. Każde inne
  żądanie jest liczone jak dotąd, więc limit nie mówi wywołującemu nic o identyfikatorach innych kont.
- **Formularz zwrotu też się liczy.** Zwrot, który to samo konto zgłasza zwykłym formularzem, gdy
  mogłoby odstąpić od umowy, jest także oświadczeniem o odstąpieniu i również nie wymaga przyczyny.
  Zwrot współpracownika nadal rozlicza się jak odstąpienie konsumenta, ale nie jest oświadczeniem i
  dostaje zwykłe potwierdzenie.
- **Potwierdzenie** powtarza oświadczenie z datą, godziną i strefą czasową. Trafia na adres z
  oświadczenia, a gdy konto ma inny adres, także na niego, więc literówka w adresie nie zostawia
  konsumenta bez dowodu. Gdy nie da się go wysłać, cogodzinne zadanie `returns-housekeeping` ponawia
  próbę przy każdym przebiegu w pierwszej dobie po oświadczeniu, potem raz dziennie, aż zostanie
  wysłane albo adres zostanie usunięty. Po piątej nieudanej próbie administratorzy dostają
  powiadomienie w panelu, jeden raz, a gdy nikt nie może go dostać, ostrzeżenie trafia do dziennika
  serwera. Jeden przebieg bierze najwyżej 200 oświadczeń, od najstarszego. Wysłane z kilkudniowym
  opóźnieniem nadal podaje, kiedy oświadczenie otrzymano, a nie kiedy jest wysyłane.
- **W sprawie** karta *Potwierdzenie odstąpienia od umowy* mówi, kiedy wysłano potwierdzenie, a dopóki
  nie zostało wysłane — ile razy próbowano, kiedy ostatnio, dlaczego się nie udało i czy adres został
  usunięty; widok oświadczenia dla operatora podaje to jako `acknowledgementDelivery`. **Wyślij
  potwierdzenie ponownie** (`returns:write`,
  `POST /api/v1/admin/returns/:id/withdrawal-acknowledgement/send`) próbuje raz, tą samą drogą co
  zadanie i jedna próba naraz, więc dwa jednoczesne kliknięcia wysyłają jedną wiadomość; dziennik audytu zapisuje to jako `return_case.withdrawal_acknowledgement.send`, z
  informacją, czy wysłano, i nigdy z adresem. Gdy nie da się go wysłać, **Pokaż treść do
  samodzielnego wysłania** (`returns:read`, `GET …/withdrawal-acknowledgement/text`) podaje
  potwierdzenie w języku oświadczenia, do skopiowania lub wydrukowania, aby sklep wysłał je sam. To
  treść dostarczana z platformą, a nie zmieniona przez sklep. **Zmieniając treść, zachowaj
  wszystko, co ona podaje**: prawo wymaga treści odstąpienia oraz daty i godziny jego otrzymania.
- **Anulowanie.** Klient może anulować sprawę jak każdą inną, przyciskiem **Anuluj odstąpienie** na
  stronie sprawy, po potwierdzeniu, które mówi, że odstąpienie przestaje się wtedy liczyć, a ponownie
  odstąpić można tylko w terminie na odstąpienie. Strona oferuje go dokładnie wtedy, gdy przyjmie go
  `POST /api/v1/returns/:id/cancel`: odczyt sprawy klienta (`GET /api/v1/returns/:id`) zawiera
  `customerCancellable`, prawdziwe dla zgłaszającego, dopóki nie trwa rozliczenie, a workflow ma krok do
  *Anulowane* — nigdy w sesji wsparcia przy oświadczeniu o odstąpieniu. Dostaje e-mail, że umowa obowiązuje, i
  może odstąpić ponownie, dopóki trwa termin; potrzebny jest nowy `submissionId`. Oświadczenie zostaje
  jako dowód. **Sklep nie powinien sam anulować odstąpienia**: oświadczenie konsumenta jest skuteczne
  bez zgody sklepu. Operator nadal może to zrobić, na przykład na prośbę klienta, a e-mail mówi wtedy,
  że anulował je sklep.
- **Dane osobowe.** Usunięcie danych osobowych klienta czyści imię, nazwisko i adres e-mail w
  oświadczeniu, komentarz wysłany razem z nim, a także ten adres w dzienniku e-maili wysłanych w tej
  sprawie, chyba że używa go inne konto. Numer rachunku do zwrotu pieniędzy też znika, chyba że może jeszcze nastąpić
  przelew (zob. *Rachunek do zwrotu pieniędzy*). Reszta zostaje jako dowód sklepu.
- **Wyłączenie `returns.enabled`** usuwa tę funkcję razem z modułem. Sklep, który sprzedaje
  konsumentom przez internet, musi ją wtedy zapewnić w inny sposób.

### Rachunek do zwrotu pieniędzy {#refund-account}

Płatność konsumenta wraca tą samą drogą, chyba że konsument wyraźnie zgodził się na inną
(dyrektywa 2011/83 art. 13 ust. 1). Niektóre płatności nie mogą wrócić tą samą drogą. Formularz
odstąpienia może więc poprosić o numer rachunku bankowego i o zgodę na zwrot przelewem:

| Zamówienie opłacono | Formularz prosi o |
| --- | --- |
| Przelewem | Numer rachunku; zgoda nie jest potrzebna |
| Za pobraniem albo przez bramkę, która nie obsługuje zwrotów | Numer rachunku i zgodę |
| Przez bramkę, która obsługuje zwroty, albo z limitu kredytowego | Nic |

Gdy moduł płatności jest wyłączony, formularz prosi o jedno i drugie. `GET
/api/v1/orders/:orderId/withdrawal` podaje to w `refundDetails`.

Gdy do zamówienia nie zarejestrowano jeszcze płatności, według tej samej zasady, której używa
rozliczenie, formularz nie mówi, że pieniądze wrócą. Mówi, że sklep nie odnotował płatności i że
klient może mimo to podać numer rachunku, na wypadek gdyby przelew był w drodze. Numer pozostaje
nieobowiązkowy. Ta sama odpowiedź podaje to w `nothingPaid`.

- **Nic z tego nie wstrzymuje odstąpienia.** Oba pola są nieobowiązkowe. Nieprawidłowy numer nie
  jest zapisywany; odstąpienie jest przyjęte, a odpowiedź i e-mail z potwierdzeniem mówią, że numeru
  nie zapisano i że klient powinien skontaktować się ze sklepem. E-mail podaje adres obsługi klienta
  sklepu albo adres główny i numer telefonu, zapisane w **Ustawienia → Sklep**.
- **Jaki numer jest prawidłowy.** IBAN z dowolnego kraju, sprawdzany po cyfrach kontrolnych, albo
  polski numer z 26 cyfr.
- **To, co klient poda e-mailem lub telefonicznie,** operator z uprawnieniem `returns:write` zapisuje
  w panelu **Odstąpienie konsumenta od umowy** w szczegółach sprawy: numer i, jeśli klient jej
  udzielił, zgodę z datą i dowodem. Zgoda dotyczy numeru, dla którego jej udzielono: inny numer bez
  nowej zgody jej nie ma, a **Usuń numer i zgodę** usuwa oba. Numer można zapisać lub zmienić tylko
  wtedy, gdy zwrot jest należny lub może jeszcze być należny: odstąpienie nie jest jeszcze rozliczone,
  a sprawa nie jest oznaczona jako taka, w której nic nie jest należne, albo jego zwrot wysyła
  człowiek i nie oznaczono go jeszcze jako wypłaconego. W pozostałych sprawach panel nie proponuje
  numeru, a API odpowiada `409`, kod `no_refund_owed`; **Usuń numer i zgodę** nadal działa.
- **Kto widzi numer.** Każdy, kto może czytać sprawę, oraz klient widzą kraj i cztery ostatnie znaki.
  **Pokaż cały numer** wymaga `returns:write`, a dziennik audytu zapisuje, kto i w której sprawie go
  odczytał. Współpracownik klienta nie widzi ani numeru, ani zgody.
- **Jak długo jest przechowywany.** Numer jest usuwany 30 dni po zamknięciu sprawy i wykonaniu
  zwrotu, licząc od późniejszego z tych zdarzeń. Zwrot, który wysyła człowiek, liczy się od chwili, gdy
  operator potwierdzi wypłatę (**Oznacz jako wypłacone**): do tego czasu numer zostaje, a po cofnięciu
  potwierdzenia znowu nie jest usuwany. Zostaje też, dopóki zwrot przez bramkę czeka albo się nie powiódł. Informacja, kiedy i jak udzielono zgody, zostaje w sprawie. Dowodem przelewu
  jest wyciąg bankowy sklepu, a nie ten numer. Gdy cogodzinne zadanie nie zdoła usunąć numeru, którego
  czas minął, próbuje ponownie przy następnym przebiegu, a administratorzy, którzy mogą przeglądać
  zwroty, dostają powiadomienie w panelu o tej sprawie, jeden raz.
- **Po usunięciu konta przez klienta.** Numer zostaje do 30 dni po wypłacie zwrotu, i tylko tam, gdzie
  może jeszcze nastąpić przelew: odstąpienie nie jest jeszcze rozliczone, a sprawa nie jest oznaczona
  jako taka, w której nic nie jest należne, albo jego zwrot wysyła
  człowiek i nie oznaczono go jeszcze jako wypłaconego, albo wypłacono go mniej niż 30 dni temu. W
  każdej innej sprawie numer znika razem z resztą danych klienta: sprawa zakończyła się bez zwrotu
  pieniędzy, rozliczono ją inaczej albo nic nie jest należne. Imię, nazwisko, adres i notatki znikają
  od razu w każdej sprawie, podobnie jak skrót potwierdzenia. 30 dni liczy się od samej wypłaty, bez
  względu na to, czy sprawa jest zamknięta. Sprawa, która kończy się bez niczego do wypłaty, traci
  numer przy następnym przebiegu cogodzinnego zadania, tak samo jak sprawa, której wypłata ma więcej
  niż 30 dni. Sprawa oznaczona jako taka, w której nic nie jest należne, bo do zamówienia nie
  zarejestrowano płatności, traci numer od razu, a jeśli zostanie tak oznaczona później, przy
  następnym przebiegu cogodzinnego zadania; jeśli pieniądze wpłyną potem, numer nie wraca i prosisz
  klienta o niego. Zadanie znajduje takie numery po stanie sprawy, także po okresie, gdy moduł był wyłączony.
- **W takiej sprawie nikt nie może dodać ani zmienić numeru**, nawet gdy pieniądze są jeszcze
  należne: `409 INVALID_TRANSITION`, kod `customer_erased`. Sprawa pokazuje, że klient usunął konto i
  do kiedy numer jest przechowywany, a dopóki wypłata jest przed nami: *do 30 dni po wypłacie zwrotu*.
  **Usuń numer i zgodę** nadal działa. Nadal możesz wykonać przelew i oznaczyć zwrot jako wypłacony bez
  zapisywania numeru.
- **Nazwa odbiorcy przelewu** znika razem z danymi klienta. Zamówienie zachowuje swoje adresy po
  anonimizacji konta, więc nazwą odbiorcy przelewu jest odbiorca podany w zamówieniu, i sprawa o tym
  mówi. Jeśli rachunek należał do kogoś innego, zapytaj klienta.
- **Cofnięcie dawnego potwierdzenia wypłaty.** W takiej sprawie, w której numeru już nie ma, **Cofnij potwierdzenie**
  najpierw pyta i mówi, że numeru nie ma już w sprawie: żeby wysłać zwrot ponownie, poproś klienta o
  numer.
- **Klient się o tym dowiaduje.** Gdy klientowi należy się jeszcze zwrot, okno usuwania jego konta
  prosi operatora, żeby powiedział, że numer jest przechowywany do 30 dni po wypłacie. Okno pyta
  `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept`
  (`returns:read`), które liczy sprawy, w których numer zostałby, gdyby konto usunięto teraz. Operator,
  który nie może przeglądać zwrotów, tej informacji nie widzi.
- **Dwie rzeczy naraz.** Usunięcie danych konta blokuje jego sprawy i ich zwroty, zanim zapadnie
  decyzja. Rozliczenie albo potwierdzanie lub cofanie wypłaty kończy się najpierw, a usunięcie decyduje
  na podstawie jego wyniku, albo czeka na usunięcie. Jeśli usunięcie zachowało numer dla rozliczenia,
  które potem go nie potrzebowało, usuwa go następny przebieg cogodzinnego zadania.
- Numery usunięte przed aktualizacją do tego działania nie wracają. Do przelewu, który jest jeszcze
  należny w takiej sprawie, poproś klienta o numer rachunku; sprawa go nie przyjmie, a przelew można
  oznaczyć jako wypłacony bez niego.

## Produkty podlegające zwrotowi

Żaden produkt nie podlega zwrotowi, dopóki ktoś go tak nie oznaczy. Gdy klienci prywatni mogą zamawiać,
a żaden produkt nie jest oznaczony, nikt nie może odstąpić od umowy w sklepie. Mówią o tym pusta lista
zwrotów i ekran *Statusy*. Klienci prywatni mogą zamawiać, gdy któryś z nich ma konto albo gdy aktywny
kanał sprzedaży pozwala na rejestrację bez firmy.

O tym, czy pozycję można zwrócić, decyduje flaga **Podlega zwrotowi** produktu w stanie z chwili
złożenia zamówienia — moduł Orders zapisuje ją na każdej pozycji zamówienia przy jego składaniu, a
późniejsze zmiany produktu nie dotyczą już złożonych zamówień. Flagę ustawia się na produkcie w
katalogu (opisuje ją strona modułu Catalog, łącznie z ustawianiem jej dla wielu produktów naraz
przez **Edycję masową**).

- **Odpowiedź dla każdej pozycji.** `GET /api/v1/orders/:orderId/returnable` podaje dla każdej
  pozycji `returnable` (zawsze obecne), a dla pozycji, której nie można zwrócić —
  `notReturnableReason: 'product_not_returnable'`. Pozycja zamówienia złożonego, zanim flagę
  zaczęto zapisywać, nie ma zapisanej wartości i **jest traktowana jako podlegająca zwrotowi**.
- **`eligible` dotyczy tylko spraw rodzaju zwrot.** Werdykt dla zamówienia ma kolejność
  pierwszeństwa: `order_not_completing`, `fully_returned`, potem `no_returnable_lines`.
  `eligible: false` z `reason: 'no_returnable_lines'` oznacza, że w zamówieniu zostały jeszcze
  ilości, ale żadna na pozycji podlegającej zwrotowi: **zwrotu nie można otworzyć, ale reklamację
  nadal tak.**
- **Zwrot wskazujący pozycję niepodlegającą zwrotowi jest odrzucany.** `POST /api/v1/returns` z
  `kind: 'return'` odpowiada kodem `422 RETURN_LINE_NOT_RETURNABLE`, gdy którakolwiek wskazana
  pozycja została zapisana jako niepodlegająca zwrotowi, z `details.productName` (pierwsza taka
  pozycja), `details.orderItemIds[]` i `details.lines[]` (`orderItemId`, `productName`)
  wymieniającymi każdą taką pozycję. Nic nie jest zapisywane.
- **Reklamacje nigdy nie są ograniczane** flagą: `complaint` może wskazać dowolną pozycję
  zamówienia. **Za pozycję bez prawa zwrotu domyślnie nic nie jest zwracane**: taka pozycja
  reklamacji jest zapisywana z zatwierdzoną kwotą zwrotu `0`, a jej domyślna kwota zwrotu pozostaje
  kwotą zapłaconą — najwyższą, jaką operator może zatwierdzić. Widok sprawy w panelu oznacza pozycję
  jako **Bez prawa zwrotu przy zakupie**, a formularz rozliczenia zaczyna dla niej od `0`, więc
  zwrot pieniędzy lub środków następuje tylko wtedy, gdy operator wpisze kwotę. Szczegóły sprawy
  podają dla każdej pozycji `returnableAtPurchase` (`true`, `false` albo `null` dla pozycji złożonej,
  zanim ta wartość była zapisywana).
- **Powtórzone pozycje są sumowane.** Gdy żądanie wskazuje jedną pozycję zamówienia więcej niż raz,
  ilości są sumowane dla każdej pozycji zamówienia, a suma jest porównywana z ilością pozostałą do
  zwrotu, dla obu rodzajów; suma powyżej niej jest odrzucana z kodem
  `422 RETURN_QUANTITY_EXCEEDS_RETURNABLE`. Wpisy są nadal zapisywane tak, jak je przesłano.
- **Kolejność sprawdzeń.** Pozycja spoza zamówienia (`details.code: 'unknown_line'`) jest zgłaszana
  przed jakimkolwiek błędem ilości, sprawdzenie ilości poprzedza sprawdzenie powodu
  (`unknown_reason` albo `RETURN_REASON_INACTIVE` dla powodu, który wyłączono), a podleganie zwrotowi jest sprawdzane na końcu. Sprawy otwarte, zanim produkt
  oznaczono jako niepodlegający zwrotowi, nigdy nie są oceniane ponownie.

**Po aktualizacji żaden istniejący produkt nie podlega zwrotowi.** Flaga jest domyślnie wyłączona,
więc pozycje zamówień złożonych po wydaniu nie podlegają zwrotowi, dopóki produkt nie zostanie
oznaczony w katalogu jako podlegający zwrotowi — zaznacz produkty na liście produktów i użyj
**Edycja masowa → Podlega zwrotowi → Tak — podlega zwrotowi**. Zamówienia złożone przed wydaniem
pozostają bez zmian: ich pozycje nie mają zapisanej wartości i nadal podlegają zwrotowi.

## Zamówienia opłacane przez płatnika powiązanego {#orders-paid-by-a-related-payer}

Kontekst zamówienia, który odczytuje `returns`, zawiera `payerOrganizationId`. Rozliczenie w formie
kredytu sprawy dotyczącej zamówienia opłaconego przez płatnika powiązanego (moduł *Related payers*)
uznaje **płatnika** — `payerOrganizationId ?? organizationId` — bo to płatnik dostał fakturę. To, kto
może zgłosić sprawę i ją prowadzić, się nie zmienia: organizacja kupującego; płatnik nie może zgłosić
zwrotu zamówienia, za które płaci.

## W dzienniku audytu

Sprawa zwrotu to rekord organizacji, a dziennik audytu całej platformy czyta każdy, kto ma
`audit_log:read`, bez względu na to, które organizacje widzi. Dlatego wpisy sprawy nazywają i
liczą, a nie zawierają żadnej kwoty ani wolnego tekstu: `return.settled` zapisuje sposób
rozliczenia, walutę, stan rozliczenia i wynik korekty, a pozycje i opłaty, których dotyczy, przez
identyfikator albo rodzaj, rodzaj potrącenia każdej obniżonej pozycji oraz wynik i identyfikator
noty księgowej; `return.status_changed` zapisuje status i to, czy podano powód;
`return_case.corrective_invoice.record` zapisuje wynik, do którego przeszła oczekująca, nieudana albo
pozostawiona przez 0.115.0 jako `not_due` korekta reklamacji, zwrot pieniędzy i korektę przez identyfikator oraz to, czy wystawiła ją faktura
zamówienia, czy operator; `return_case.debit_note.record` zapisuje notę księgową wystawioną ze
sprawy: wynik przed zmianą i identyfikator noty; `return_case.refund_payout.record` zapisuje, czy
wypłata zwrotu jest potwierdzona, przed zmianą i po niej, oraz identyfikator zwrotu;
`return_case.withdrawal_received_at.set` zapisuje, kiedy otrzymano odstąpienie, przed zmianą i po niej,
bez notatki, a `return_case.reimbursement_exclusion.set`, czy sprawa jest wyłączona z terminu zwrotu
pieniędzy, bez powodu;
`return_case.consumer_withdrawal.classify` zapisuje, czy wcześniejszy zwrot okazał się odstąpieniem
konsumenta, `return_case.consumer_withdrawal.mark`, że operator oznaczył zwrot, że podano powód i czy
zmienił się dzień, bez powodu i bez dnia, a `.unmark`, że oznaczenie cofnięto, i nazwy usuniętych z nim
pól. Kwoty
są w sprawie i w jej zwrocie pieniędzy. Powód podany przy zmianie statusu trafia do zdarzeń statusu, które
ta zmiana emituje, i nie jest zapisywany nigdzie indziej. Oznaczenie odmowy przyjęcia przesyłki albo
jego usunięcie (`return_case.delivery_refused.set`) zapisuje oznaczenie przed zmianą i po niej; żądanie,
które niczego nie zmienia, niczego nie zapisuje. Wybór metody dostawy zwrotu
(`return_case.select_delivery_method`) zapisuje identyfikator metody i to, kto ponosi koszt, nigdy
sam koszt, który jest w sprawie. Wpisy zapisane przed tą zmianą zachowują to, z czym zostały
zapisane.

Reklamacja bez zamówienia na platformie rozliczona poza platformą zapisuje `offPlatform: true` i to,
czy podano notatkę, nigdy samą notatkę. Złożenie sprawy (`return_case.create`), dodanie pliku i
zmiana klauzuli są zapisywane bez tekstu klienta i klauzuli. Usunięcie danych konta
(`return_case.erase_personal_data`) zapisuje liczbę spraw i plików, nazwy usuniętych pól i liczbę
spraw, w których został numer rachunku do zwrotu (`refundAccountsKept`), nigdy sam numer.

Rachunek do zwrotu pieniędzy dla konsumenta (`return_case.refund_account.record`, `.clear` i
`.read`) zapisuje, czy numer jest i czy jest inny niż poprzednio oraz kiedy i jak udzielono zgody:
nigdy numeru ani dowodu zgody. `trigger` mówi, czy usunął go operator, czy minął czas przechowywania.

Czynności gościa są zapisywane z `by: 'guest'` i bez wykonawcy: złożenie sprawy
(`return_case.create`, z identyfikatorem sesji gościa), komentarz przez link do śledzenia
(`return_case.comment.add_by_guest`, z długością komentarza, nigdy z jego treścią) i plik
(`return_case.attachment.add`). *Wyślij nowy link do śledzenia* (`return_case.tracking_link.reissue`)
zapisuje numery wersji linku, nigdy sam link. Usunięcie danych gościa (`return_case.guest_data.erase`)
zapisuje, czy powodem był upływ okresu przechowywania, czy żądanie, liczbę plików i nazwy usuniętych
pól. Żaden wpis nie zawiera adresu e-mail, imienia i nazwiska, telefonu, adresu, komentarza ani linku
gościa.

Każdy wpis zapisuje Command Bus razem z zapisem, którego dotyczy, więc zapis odrzucony albo
nieudany nie zostawia żadnego wpisu. Wpis administratora wskazuje administratora i zawiera adres IP
oraz user agenta żądania. Własny zapis klienta — złożenie sprawy, jej wycofanie, wybór metody
dostawy zwrotu — wskazuje klienta i nie zawiera żadnego z nich. Rozliczenie zapisuje dwa wpisy:
`return.status_changed` sprawy do statusu `resolved` oraz `return.settled`. Rozliczenie, które
wypłaca pieniądze, zapisuje wcześniej `return.settlement_decided`, a gdy decyzja jest usuwana,
`return.settlement_decision_dropped` z przyczyną (`cause`); oba zawierają identyfikatory i kody, nigdy
kwotę ani powód. W sprawie pozostawionej przez wcześniejszą wersję wpis ma `earlierAttempt: true`
oraz `resolutionStatedByOperator: true`, gdy sposób rozliczenia podał wskazany w nim operator.

## Interfejsy między modułami

Panel boczny ekranu zamówienia wymienia jego zwroty i reklamacje, każdą sprawę ze statusem i linkiem
do jej strony, dla operatora z uprawnieniem `returns:read`. To wkład modułu do strefy panelu
administracyjnego `order.detail.sidebar`.

Moduł odczytuje i zmienia dane innych domen wyłącznie przez udokumentowane porty, nigdy przez
importy wnętrza innych modułów:

- `OrderReadPort.findByIdForCustomer` (orders) — czy kupujący może odczytać zamówienie, do którego
  zgłasza sprawę (własne albo współpracownika z `orders.view_organization`).
- `OrganizationPermissionPort` (organizations) — `returns.create` i `returns.view_organization`,
  sprawdzane przy każdym żądaniu.
- `OrganizationDetailsPort.findById` (organizations) — czy organizacja sprawy jest osobista,
  odczytywane raz, przy zgłoszeniu zwrotu.
- `OrderReturnContextPort` (orders) — kwoty zapłacone za każdą pozycję i czas osiągnięcia statusu
  kończącego realizację, sposób płatności zamówienia oraz `returnableAtPurchase` każdej pozycji (`true`/`false` zapisane przy
  składaniu zamówienia, `null` dla zamówienia złożonego, zanim zaczęto je zapisywać). Moduł Orders
  podaje fakt; zasada dla `null` — podlega zwrotowi — należy do tego modułu. Port podaje też koszt
  dostawy i dopłatę za płatność zamówienia.
- `OrganizationDetailsPort` (organizations) — czy organizacja zamówienia jest organizacją osobistą
  (B2C), od czego zależy, czy odstąpienie zwraca dostawę i dopłatę.
- `CatalogReturnableReadPort` (catalog) i `PersonalOrganizationReadPort` (organizations) — czy jakiś
  produkt podlega zwrotowi i czy istnieje klient prywatny, na potrzeby ostrzeżenia, że nikt nie może
  odstąpić od umowy.
- `PaymentRefundPort` (payments) — wykonanie zwrotu, odpowiedź `pending_manual`, gdy nie ma
  integracji z operatorem płatności, informacja `moneySent`, że nikt nie musi już wysyłać pieniędzy, albo
  odmowa, gdy bramka, która przyjęła płatność, jest wyłączona.
- `WithdrawalFunctionReadPort` — publikowany przez ten moduł: adres formularza odstąpienia dla
  zamówienia konsumenta, na potrzeby e-maila z potwierdzeniem zamówienia.
- `PaymentRefundRouteReadPort` (payments) — jak można zwrócić płatność za zamówienie, na potrzeby
  formularza odstąpienia; pytany tylko wtedy, gdy moduł płatności jest włączony.
- `CorrectiveInvoicePort` (invoices) — utworzenie faktury `correction` albo odpowiedź, że korekta nie
  jest potrzebna, bo zamówienie nie ma faktury. Odstąpienie konsumenta zamykające zamówienie
  podaje też zwracaną dostawę i dopłatę (`charges`).
- `DebitNotePort` (invoices) — sprawdzenie i wystawienie noty księgowej odszkodowania sprawy;
  opcjonalny: bez modułu `invoices` nota czeka (zob. *Opłata albo odszkodowanie potrącone na
  pozycji zwrotu*).
- `CreditTopupPort` (credit_limits) — zasilenie limitu kredytowego organizacji.
- `PaymentRefundRecordReadPort` (payments), `CreditTopupReadPort` (credit_limits) i
  `IssuedCorrectionReadPort` (invoices) — co zrobiło już niedokończone rozliczenie; każdy jest pytany
  tylko wtedy, gdy jego moduł jest włączony.
- `UnfinishedSettlementReadPort` — udostępniany przez ten moduł: sprawa zamówienia, której
  rozliczenie rozpoczęto i nie dokończono.
- `ShipmentService` (shipments) — opcjonalna przesyłka z towarem na wymianę.
- `TransactionalEmailSender` (transactional_emails) — wszystkie wiadomości tego modułu.
- `CustomerAccountReadPort` (customer_accounts) — adres i imię oraz nazwisko składającego sprawę.
- `AdminUserReadPort` (admin_users) — imię i nazwisko autoryzującego oraz administratorzy, do których
  trafia wpis w dzwonku o nowej sprawie; `PermissionReadPort` (admin_roles) — którzy z nich mają
  `returns:read`.
- `AdminNotificationRecordPort` (admin_notifications) — wpisy w dzwonku, tylko gdy ten moduł jest
  obecny.
- `AdminI18nTranslatePort` (_i18n) — *były administrator* i *nieznany* w eksporcie CSV w języku
  administratora.
- `ObjectStoragePort` (assets_library) — zawartość załączników, przechowywana prywatnie.
- `CatalogProductAvailabilityPort` (catalog) — czy produkt wskazany w reklamacji bez zamówienia
  istnieje w kanale, i jego nazwa.
- `TransactionalEmailStatePort` (transactional_emails) — czy wiadomość z potwierdzeniem jest
  włączona, żeby storefront obiecywał ją tylko wtedy.
- `AdminTenantScopePort` (organizations) — czy administrator może widzieć sprawy wszystkich
  organizacji, od czego zależy, kto dostaje wpis w dzwonku dla sprawy gościa.
- Pieczęć kursora platformy — podpisuje linki potwierdzające i linki do śledzenia gości sekretem
  sesji, więc platforma nie przechowuje żadnego linku.

## Odinstalowanie {#uninstalling}

Miękkie odinstalowanie (`module:uninstall returns`) zachowuje wszystkie tabele, więc
załączniki i ich pliki zostają i wracają po ponownej instalacji.

Twarde odinstalowanie (`module:uninstall returns --hard`) cofa migracje modułu i usuwa tabelę
`return_case_attachments`. **Pliki, na które wskazywały te wiersze, zostają w magazynie
obiektów: odinstalowanie nie usuwa żadnego z nich.** Zanim tabele zostaną usunięte, zapisuje w
logu, dla każdego backendu magazynu, który je przechowuje, ile plików zostaje pod prefiksem
klucza `returns/`, ile z nich to nieprzypisane przesłane pliki, oraz kilka przykładowych
kluczy. Plik klienta jest zapisany jako `returns/<organizationId>/<attachmentId>`, a plik
gościa jako `returns/guest/<attachmentId>`.

Pliki usuń ręcznie i **dopiero po zakończeniu twardego odinstalowania**. Do tego czasu wiersze
nadal wskazują na pliki, a pliki modułu odinstalowanego miękko wracają razem z nim. Każdy wiersz
logu podaje backend, w którym należy ich szukać:

- `local` — katalog `returns/` w katalogu bazowym biblioteki mediów (ustawienie
  `assets.local.base_dir`, domyślnie `var/assets`, względem katalogu roboczego backendu).
- `s3` — obiekty, których klucz zaczyna się od `returns/`, w buckecie ustawionym w
  `assets.s3.bucket`. Ustawienie `assets.s3.prefix` nie dotyczy tych kluczy.
- `gcs` — obiekty, których nazwa zaczyna się od `returns/`, w buckecie ustawionym w
  `assets.gcs.bucket`. Ustawienie `assets.gcs.prefix` nie dotyczy tych nazw.

Własne pliki biblioteki mediów nigdy nie są zapisywane pod `returns/`, więc usunięcie tego
prefiksu nie usuwa niczego innego.

## Schemat

Migracja `20260625T144227_returns_init.ts` tworzy `return_cases`, `return_case_items`, `return_case_comments`,
`return_statuses`, `return_status_transitions`, `return_reasons`, `return_delivery_methods`,
`refunds`, `return_shipments`, `return_case_attachments`, `return_list_saved_views` oraz sekwencję
`return_cases_rma_seq`.

Migracja `20261108T023047_returns_consumer_withdrawal.ts` dodaje do `return_cases` kolumny odstąpienia
konsumenta od umowy (`consumer_withdrawal`, kolumny zgody i fakty terminu zwrotu płatności) oraz
tworzy `return_withdrawal_statements`. Nie dotyka tabel innych modułów, więc istniejących spraw nie
klasyfikuje.

Migracja `20261108T125405_returns_case_charge_refunds.ts` dodaje do `return_cases` cztery
kolumny: `default_delivery_refund`, `approved_delivery_refund`, `default_surcharge_refund`
i `approved_surcharge_refund`, każda domyślnie `0.00`. Istniejące sprawy zachowują `0.00`.

Migracja `20261113T145001_returns_authorizer_status_notifications.ts` dodaje
`return_cases.authorized_by_admin_user_id` i `return_statuses.notify_customer_on_entry` (`false` dla
każdego statusu) oraz uzupełnia autoryzującego w sprawach już autoryzowanych na podstawie
najnowszego wpisu dziennika audytu jądra, który wskazuje administratora.

Migracja `20261113T155433_returns_off_platform_complaints.ts` sprawia, że `return_cases.order_id`
może być pusty — sprawa bez zamówienia musi być reklamacją z datą zakupu — i dodaje kolumny zakupu,
kontaktu, adresu zwrotnego, zaakceptowanych klauzul, notatki rozliczenia, klucza zgłoszenia i
usunięcia danych. `return_case_items` dostaje opcjonalną pozycję zamówienia i produkt oraz
`serial_number`; `return_case_attachments` dostaje organizację, klienta, typ, nazwę, typ i rozmiar
pliku, miejsce przechowywania i czas wygaśnięcia niezłożonego pliku; organizacja istniejących
załączników jest uzupełniana z ich sprawy. Migracja tworzy `return_case_clauses`. Jej wycofanie jest
odrzucane, dopóki istnieje sprawa bez zamówienia na platformie.

Migracja `20261116T104415_returns_guest_complaints.ts` sprawia, że `return_cases.customer_account_id`
może być pusty — sprawa bez konta to reklamacja gościa bez zamówienia na platformie i nigdy nie ma
organizacji — i dodaje sesję gościa, która złożyła sprawę, czas potwierdzenia adresu i wersję linku
do śledzenia. `return_case_comments` dostaje `author_guest`; `return_case_attachments` dostaje sesję
gościa, która przesłała plik, i `uploaded_by_guest`. Migracja tworzy `return_guest_verifications`:
jeden wiersz na każdy żądany link, który po wykorzystaniu staje się sesją gościa i przechowuje tylko
skrót tokenu sesji. Jej wycofanie jest odrzucane, dopóki istnieje sprawa gościa.

Migracja `20261221T093810_returns_case_delivery_refused.ts` dodaje `return_cases.delivery_refused`,
`false` dla każdej istniejącej sprawy (zob. *Odmowa przyjęcia przesyłki*). Jej wycofanie usuwa kolumnę
i oznaczenia.

Migracja `20261226T091959_returns_case_language.ts` dodaje `return_cases.language`, język sprawy
gościa, `null` dla każdej istniejącej sprawy. Jej wycofanie usuwa kolumnę.

Migracja `20261221T133825_returns_deduction_kind_and_debit_note.ts` dodaje
`return_case_items.deduction_kind` (`fee` albo `damages`), `deduction_amount` i `deduction_reason`
oraz `return_cases.debit_note_outcome`, `debit_note_id` i `debit_note_number`, wszystkie `null` dla
każdego istniejącego wiersza (zob. *Opłata albo odszkodowanie potrącone na pozycji zwrotu*). Jej
wycofanie usuwa sześć kolumn wraz z zapisanymi rodzajami, powodami i wynikami; noty księgowe
zostają w module `invoices`.

Migracja `20261226T082347_returns_settlement_decision.ts` dodaje `return_cases.settlement_decision` i
`settlement_decided_at`, `null` dla każdej istniejącej sprawy, oraz `filed_before_decisions`, `true`
dla spraw do zamówień otwartych w chwili aktualizacji (zob. *Rozliczenie rozpoczęte i niedokończone*).
Jej wycofanie usuwa trzy kolumny: najpierw dokończ otwarte rozliczenia.

Migracja `20261226T165000_returns_refund_correction_replaced.ts` dodaje
`refunds.correction_replaced_by_number` i `correction_replaced_by_date`, `null` dla każdego istniejącego
zwrotu pieniędzy, oraz wynik `replaced`. Jej wycofanie usuwa obie kolumny i zapisuje `not_requested`
przy zwrotach, których korektę zastąpił dokument.

Migracja `20261227T180000_returns_refund_account.ts` dodaje `return_cases.refund_account_number`,
`refund_account_rejected` i kolumny `refund_method_consent_*`, wszystkie `null` dla istniejących spraw
(zob. *Rachunek do zwrotu pieniędzy*). Jej wycofanie usuwa je razem z zapisanymi numerami i zgodami.

Migracja `20261227T182000_returns_refund_payout.ts` dodaje `refunds.payout_due`, `true` dla
istniejących zwrotów pozostawionych jako `pending_manual`, oraz `paid_out_at` i
`paid_out_by_admin_user_id`, `null` dla każdego istniejącego zwrotu (zob. *Zwrot wypłacany przez
człowieka*). Jej wycofanie usuwa trzy kolumny wraz z potwierdzeniami.

Migracja `20261227T193000_returns_reimbursement_deadline.ts` dodaje
`return_cases.withdrawal_received_note`, `reimbursement_excluded_at`,
`reimbursement_excluded_reason` i `reimbursement_excluded_by_admin_user_id`, `null` dla każdej
istniejącej sprawy, a dla zwrotów wciąż otwartych uzupełnia na podstawie ich przesyłek, kiedy dotarł
towar i dowód odesłania (zob. *Termin zwrotu pieniędzy konsumentowi*). Jej wycofanie usuwa cztery
kolumny wraz z powodami.

Migracja `20261229T001718_returns_withdrawal_mark.ts` dodaje `return_cases.withdrawal_marked_at`,
`withdrawal_mark_reason` i `withdrawal_marked_by_admin_user_id`, `null` dla każdej istniejącej sprawy
(zob. *Oznaczanie zwrotu jako odstąpienia konsumenta*). Jej wycofanie usuwa te kolumny: sprawa oznaczona
wcześniej pozostaje odstąpieniem konsumenta, a oznaczenia nie można już cofnąć.

## Po scaleniu organizacji {#when-organizations-are-merged}

Zwroty i reklamacje duplikatu, wraz z załącznikami i oświadczeniami o odstąpieniu, przechodzą do
organizacji, która zostaje. Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu
Organizacje.
