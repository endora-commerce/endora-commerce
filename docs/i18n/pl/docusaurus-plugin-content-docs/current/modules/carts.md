---
title: Koszyki
description: Koszyk klienta z łączeniem koszyka anonimowego z koszykiem po zalogowaniu
---

# Koszyki (`carts`)

Koszyki anonimowe i przypisane do klienta. Koszyk anonimowy jest identyfikowany długo ważnym tokenem
w ciasteczku; po zalogowaniu jest w przewidywalny sposób łączony z koszykiem klienta.

Porządkowanie koszyków z maja 2026 rozszerzyło podstawowy moduł koszyka o pełny cykl życia
(`active` / `abandoned` / `completed` / `rejected`), niezależny od niego stan akceptacji, przypisanie
do kanału sprzedaży, zapis ostatniej aktywności, stosowanie kuponów przez moduł promocji, propozycje
droższych zamienników, trzy rodzaje zamiany (koszyk ↔ zapytanie ofertowe, lista zakupów → koszyk),
akceptację koszyków zależną od ról członków organizacji, wyszukiwanie porzuconych koszyków
oraz ekrany podglądu dla administratora platformy.

## Jeden koszyk na sklep

Koszyk należy do kanału sprzedaży — sklepu — w którym jest używany:

- Powstaje w kanale żądania, które go tworzy, i zapamiętuje ten kanał (`salesChannelId`). Każdy
  odczyt i zapis koszyka dotyczy koszyka kanału żądania, więc klient kupujący w dwóch sklepach ma
  koszyk w każdym z nich; token koszyka niezalogowanego odwiedzającego wskazuje koszyk tylko w jednym
  sklepie, a napełnianie koszyka w innym sklepie zaczyna nowy.
- Ceny pozycji, promocje i kupony oraz to, czy produkt jest sprzedawany tylko na zapytanie, są
  ustalane dla kanału koszyka — cena widoczna w koszyku sklepu to cena tego sklepu.
- Łączenie przy logowaniu łączy tylko koszyk anonimowy ze sklepu, w którym klient się loguje; koszyk
  napełniony w innym sklepie pozostaje bez zmian.
- Łączenie następuje w chwili utworzenia sesji klienta, więc logowanie dokończone weryfikacją
  dwuetapową również łączy koszyk — po przyjęciu kodu albo po zakończeniu wymaganej konfiguracji
  weryfikacji dwuetapowej.
- Logowanie przez Google lub Microsoft również łączy koszyk — w sklepie, w którym rozpoczęto
  logowanie — i pokazuje ten sam komunikat. Gdy konto wymaga także weryfikacji dwuetapowej, koszyk
  jest łączony po przyjęciu kodu.
- Złożenie zamówienia korzysta z koszyka kanału zamówienia. Koszyk innego kanału jest odrzucany z
  `422 ORDER_SALES_CHANNEL_MISMATCH` — *„Twój koszyk należy do innego sklepu. Otwórz koszyk w tym
  sklepie i złóż zamówienie ponownie.”* — zanim cokolwiek zostanie zarezerwowane lub zapisane;
  koszyk zostaje zachowany i nie jest ponownie wyceniany.

Gdy koszyki zaczęły zapamiętywać swój kanał, każdy koszyk bez kanału został przypisany do
domyślnego kanału systemowego.

Reguła dostępu do kanału dotyczy koszyków jak każdego wywołania storefrontu: niezalogowany
odwiedzający nie ma koszyka w sklepie zamkniętym dla niezalogowanych odwiedzających, a klient nie ma
go w sklepie, do którego jego organizacja nie jest przypisana.

## Cykl życia

```text
[ active / not_required ] ──(submit)──▶ [ active / pending ] ──(approver approves)──▶ [ active / approved ]
[ active / pending ]      ──(approver rejects)──▶ [ rejected / rejected_by_org_admin ]
[ active / pending ]      ──(any change)────────▶ [ active / not_required ]
[ active / approved ]     ──(buyer's change)────▶ [ active / not_required ]
[ active / approved ]     ──(system's change)───▶ [ active / pending ]

[ active / * ]    ──(sweep: last_activity_at < threshold)──▶ [ abandoned ]
[ abandoned ]     ──(any buyer activity)──────────────────▶ [ active / * ]

[ active / approved ]    ──(checkout success)──▶ [ completed / approved ]
[ active / * ]           ──(Cart→QR conversion)─▶ [ completed / *; converted_to_quote_request_id set ]

[ working ]              ──(order placed)───────▶ [ completed; completed_order_id set ]
[ working ]              ──(placement refused)──▶ (deleted)
[ working ]              ──(sweep: created_at older than 1 hour)──▶ (deleted)
```

**Koszyki robocze.** Tworzenie zamówienia przez administratora, zakup jednym kliknięciem i
zewnętrzne API zamówień składają zamówienie z pozycji żądania, a nie z tego, co zebrał kupujący.
Zapisują te pozycje w osobnym koszyku o statusie `working` i z niego składają zamówienie; aktywny
koszyk klienta — także wypełniony z zaakceptowanego zapytania ofertowego — nie jest odczytywany,
opróżniany ani zamykany. Koszyk roboczy kończy jako `completed` z `completed_order_id` wskazującym
jego zamówienie albo jest usuwany, gdy złożenie zamówienia zostanie odrzucone. Nie pojawia się na
żadnej liście koszyków, w panelu koszyków klienta ani wśród koszyków, które wyszukiwanie porzuconych
koszyków oznacza jako porzucone. Koszyk roboczy zostaje w bazie tylko wtedy, gdy proces zatrzyma się
między jego zapisaniem a złożeniem zamówienia; wyszukiwanie porzuconych koszyków usuwa każdy koszyk
roboczy utworzony ponad godzinę wcześniej, razem z jego pozycjami, i nie dotyka żadnego innego
koszyka. Robi to także wtedy, gdy próg porzucenia wynosi `0`.

Koszyk objęty akceptacją opuszcza swój stan, gdy zmienia się jego zawartość — w tej samej
transakcji co zmiana i z wpisem audytu `approval_resubmission_required`. Dokąd trafia, zależy od
tego, kto dokonał zmiany:

| Koszyk | Zmiana | Trafia do | Kto dostaje informację |
| --- | --- | --- | --- |
| `approved` | Kupującego: dodanie pozycji (na stronie produktu, przez szybkie zamówienie, z listy zakupowej) lub jej usunięcie, zmiana ilości, dodanie lub usunięcie kuponu, zastąpienie pozycji przez ponowne zamówienie lub przyjętą ofertę, dołączenie pozycji koszyka gościa przy logowaniu, wybór lub usunięcie płatnika. Tak samo działa płatnik, którego nie można już użyć i którego usuwa następny odczyt koszyka | `not_required` | Kupujący, na stronie, na której dokonał zmiany, i na stronie koszyka. Wysyła koszyk ponownie, gdy jest gotowy; akceptujący dostaje e-mail dopiero wtedy |
| `approved` | Systemu: aktualizacja ceny pozycji po odrzuceniu zamówienia, usunięcie kuponu, który już nie obowiązuje | `pending` | Akceptujący, od razu e-mailem — jednym na zmianę, niezależnie od liczby pozycji — oraz kupujący na stronie koszyka |
| `pending` | Każda z powyższych | `not_required` | Kupujący, który ponownie widzi **Zgłoś do akceptacji** |

[Limit akceptacji](#approval-limit) organizacji zmienia drugi wiersz: gdy obejmuje koszyk w postaci,
w jakiej zostawił go system, koszyk trafia do `not_required`, w jego historii pojawia się
`approval_policy_reset` i nikt nie jest pytany.

To, co zostawia koszyk bez zmian, niczego nie przesuwa: zapisanie tej samej ilości, kupon lub
płatnik, który koszyk już ma, ceny, które okazują się aktualne. Koszyk, który wrócił do
`not_required`, znika z listy oczekujących, a jego akceptacja lub odrzucenie zwraca
`CART_APPROVAL_NOT_PENDING`, więc akceptujący nigdy nie akceptuje innej zawartości niż przekazana.
Zamówienie złożone z takiego koszyka, na przykład z innej karty przeglądarki, jest odrzucane z kodem
`409 ORDER_CART_APPROVAL_REQUIRED` (`details.code`: `cart_approval_not_submitted`). Przy
zaakceptowanym koszyku strona koszyka uprzedza, że zmiana wycofuje akceptację.

Odrzucony koszyk jest zamknięty (`status: 'rejected'`) i nie można go ponownie przekazać, więc
koszyk `pending` zawsze został przekazany ze stanu `not_required`.

Koszyk (`GET /api/v1/cart`) i jego widok dla akceptującego
(`GET /api/v1/organization/carts/:id`) zwracają `approvalReturn` — dlaczego zaakceptowany koszyk nie
jest już zaakceptowany i od kiedy (`returnedAt`) — dopóki nie zostanie zaakceptowany, odrzucony
albo wysłany ponownie:

| `cause` | Znaczenie |
| --- | --- |
| `cart_changed` | Kupujący zmienił koszyk albo jego płatnika nie można już użyć (informuje o tym wtedy `buyingForReset`) |
| `prices_updated` | System zaktualizował jego ceny |
| `coupon_dropped` | System usunął kupon, bo kupon już nie obowiązuje (zobacz *Stosowanie kuponów*). Odpowiedź podaje jego `code` i powód (`reason`) |

Wykonawcą wpisu w historii o zmianie dokonanej przez system jest `system`. Kupon, który nie
obowiązuje już w chwili akceptacji, jest usuwany razem z nią, a koszyk pozostaje `approved`. Liczy
się każdy kupon usunięty przez system, także taki, który nie dawał rabatu w tym koszyku.

Zmiana i decyzja dotyczące tego samego koszyka czekają na siebie: o tym, czy zmiana cofa akceptację,
decyduje stan koszyka w chwili zapisu. Koszyk zaakceptowany chwilę wcześniej traci akceptację,
a akceptacja, która czekała na zmianę, jest odrzucana, bo koszyk nie jest już `pending`. Gdy
zamówienie zamknęło już koszyk albo koszyk został odrzucony, dodawany produkt trafia do następnego
koszyka kupującego, a każda inna zmiana jest odrzucana z `409 VERSION_CONFLICT`
i nic nie zostaje zapisane.

### Akceptacja według roli

To, czy koszyk wymaga akceptacji, kto go akceptuje i kto w ogóle może go wypełniać, określają trzy
uprawnienia roli członka w organizacji (role edytuje w sklepie administrator organizacji;
*Administrator* ma wszystkie uprawnienia):

| Uprawnienie | Kod | Domyślnie dla roli *Członek* | Co rozstrzyga |
| --- | --- | --- | --- |
| Tworzenie i edycja koszyków | `carts.create` | tak | Dodawanie, zmianę i usuwanie pozycji, dodawanie i usuwanie kuponu, tworzenie koszyka z zapytania ofertowego, listy zakupów lub szybkiego zamówienia oraz łączenie koszyka gościa przy logowaniu |
| Akceptowanie i odrzucanie koszyków współpracowników | `carts.approve` | nie | Wyświetlanie listy i szczegółów koszyków organizacji oraz akceptowanie lub odrzucanie koszyków przekazanych do akceptacji |
| Składanie zamówień bez akceptacji | `carts.order_without_approval` | tak | Zamawianie koszyka bezpośrednio; członek, którego rola go nie ma, najpierw przekazuje koszyk do akceptacji |

Zastępują one przełącznik *Akceptacja koszyków* organizacji: organizacja, która miała go włączony,
po aktualizacji zachowuje się tak samo, ponieważ jej rola *Członek* nie dostaje uprawnienia
*Składanie zamówień bez akceptacji* (ani *Zakupu jednym kliknięciem*). Aby wymagać akceptacji tylko od
niektórych członków, nadaj im rolę bez *Składania zamówień bez akceptacji*.

- Członek bez uprawnienia *Tworzenie i edycja koszyków* dostaje odmowę każdej zmiany koszyka z kodem
  `403 ORGANIZATION_PERMISSION_REQUIRED`, wskazującym uprawnienie; odczyt koszyka
  (`GET /api/v1/cart`) nadal działa, więc nagłówki stron zachowują licznik koszyka. Niezalogowany
  odwiedzający korzysta z koszyka gościa dokładnie tak jak dotąd. Gdy taki członek się loguje, jego
  koszyk gościa **nie** jest łączony — pozostaje bez zmian, ze swoimi pozycjami — a samo logowanie
  się udaje.
- Członek bez uprawnienia *Składanie zamówień bez akceptacji* widzi `primaryCta:
  'submit_for_approval'` dla koszyka jeszcze nieprzekazanego, `awaiting_approval` dla przekazanego i
  `checkout` dla zaakceptowanego; wszyscy pozostali widzą `checkout`. Przekazanie koszyka do akceptacji,
  gdy rola ma to uprawnienie, jest odrzucane z `422 CART_APPROVAL_NOT_REQUIRED` (także dla
  administratora). Tak samo odrzucane jest przekazanie koszyka mieszczącego się w
  [limicie akceptacji](#approval-limit).
- Osoba z uprawnieniem *Akceptowanie i odrzucanie koszyków współpracowników* wyświetla listę,
  szczegóły, akceptuje i odrzuca koszyki wszystkich członków swojej organizacji, tak jak wcześniej
  administrator; zamówienie z zaakceptowanego koszyka składa członek, do którego koszyk należy. Koszyk
  innej organizacji zwraca `404`, tak samo jak nieistniejący; członek bez tego uprawnienia dostaje
  odmowę `403 ORGANIZATION_PERMISSION_REQUIRED`. Koszyk, który nie oczekuje na akceptację, daje
  `422 CART_APPROVAL_NOT_PENDING` niezależnie od właściciela, a nikt nie akceptuje ani nie odrzuca
  własnego oczekującego koszyka: `422 CART_APPROVAL_SELF_APPROVE`.
- Gdy rola zyskuje uprawnienie *Składanie zamówień bez akceptacji* albo członek przechodzi do roli,
  która je ma, jego koszyki oczekujące na akceptację wracają do `not_required` (w audycie jako
  `approval_policy_reset`). Gdy rola traci to uprawnienie, zaakceptowany koszyk pozostaje
  zaakceptowany.

To, co kupujący widzi w storefroncie, wynika z tych samych trzech uprawnień. Zalogowany członek bez
uprawnienia *Tworzenie i edycja koszyków* nie widzi dodawania do koszyka na stronie produktu, na
kartach produktów ani na stronie porównania; jego strona koszyka pokazuje pozycje bez zmiany ilości,
przycisków usuwania i pola kuponu, i wyjaśnia to w jednym zdaniu: *„Twoja rola nie pozwala zmieniać
koszyka. Możesz go przeglądać i zamówić.”* Niezalogowany odwiedzający widzi to wszystko jak dotąd.
*Zapisz na liście* przy pozycji koszyka zależy od `shopping_lists.create`, a *Zamień na zapytanie
ofertowe* — od `quote_requests.create`. Członek bez uprawnienia *Składanie zamówień bez akceptacji*
widzi *„Twoja rola wymaga akceptacji koszyka przed realizacją zamówienia.”* i przycisk **Zgłoś do
akceptacji** zamiast przejścia do kasy; po wysłaniu koszyk informuje, że oczekuje na akceptację w
organizacji, a po odrzuceniu wskazuje *osobę zatwierdzającą w Twojej organizacji*.

Akceptujący działa w sekcji **Koszyki do akceptacji** w nawigacji konta (widocznej dla osób z
uprawnieniem *Akceptowanie i odrzucanie koszyków współpracowników*, z liczbą oczekujących koszyków;
nigdy w organizacji osobistej), która otwiera `/organization/carts` na koszykach oczekujących na
akceptację. Listę można zawęzić do koszyków oczekujących na akceptację, a każdy koszyk otwiera się na własnej stronie
(`/organization/carts/<id>`) z właścicielem, pozycjami, sumą i czasem przesłania. Oczekujący koszyk
oferuje **Zaakceptuj koszyk** oraz — za rozwijanym przełącznikiem — **Odrzuć koszyk**, które wymaga
podania powodu o długości do 2000 znaków. Strona potwierdza decyzję albo nazywa odmowę — na
przykład koszyk, w sprawie którego decyzja już zapadła (`CART_APPROVAL_NOT_PENDING`).

Co kupujący dowiaduje się po odrzuceniu: odrzucenie zamyka koszyk (`status = 'rejected'`), więc przy
następnym odczycie kupujący dostaje nowy, pusty koszyk, którego własny `approvalStatus` nie może
powiedzieć, że został odrzucony. Dlatego odpowiedź koszyka zawiera `previousRejection` —
`{ cartId, rejectedAt, reason }` ostatniego odrzuconego koszyka kupującego w danym kanale sprzedaży
— a strona koszyka w sklepie pokazuje tę informację wraz z powodem. Pole jest wypełnione, dopóki
bieżący koszyk nie zostanie przesłany do akceptacji i dopóki od odrzucenia żaden koszyk kupującego
w tym kanale nie zostanie zamówiony (ani zamieniony na zapytanie ofertowe); w przeciwnym razie, a
także dla koszyka anonimowego, ma wartość `null`.

Nowy koszyk zaczyna się od pozycji odrzuconego koszyka (zgłoszenie #755): produktu, wariantu,
jednostki opakowania i ilości — każda pozycja jest dodawana tak, jak członek dodałby ją teraz, czyli
ze sprawdzeniem dostępności w kanale i z ceną ustaloną na nowo. Pozycja, której nie można już kupić,
jest pomijana. `previousRejection` mówi, co się stało: `restoredLineCount` to liczba przywróconych
pozycji, a `skippedLines` wymienia pominięte wraz z powodem; komunikat w sklepie informuje, że
pozycje zostały przywrócone, i wylicza pominięte. Przywrócenie następuje raz, do koszyka otwartego
po odrzuceniu, i jest zapisywane w jego audycie (`lines_restored_from_rejection`, obok zwykłych
wpisów `line_added`). Nigdy nie zmienia koszyka, który już istnieje, nie powtarza się, gdy członek
opróżni przywrócony koszyk, i nie przenosi kodu rabatowego — członek stosuje go ponownie. Członek,
którego rola nie ma już uprawnienia *Tworzenie i edycja koszyków* (`carts.create`), nie dostaje
przywróconych pozycji, ale nadal widzi informację o odrzuceniu. Sam odrzucony koszyk pozostaje bez
zmian. Nowy koszyk i jego pozycje są zapisywane razem, więc żaden odczyt nie pokaże go najpierw
pustego.

## Gdy kupujący zmienia organizację {#when-the-buyer-changes-organization}

Używany koszyk zawsze należy do bieżącej organizacji kupującego. Po zatwierdzonej prośbie o
dołączenie, przypisaniu przez operatora albo odłączeniu następny odczyt koszyka zamyka koszyk
organizacji, z której kupujący odszedł, i otwiera nowy w bieżącej organizacji. Dotyczy to też
koszyka, który przed aktualizacją pozostał w niewłaściwej organizacji; niczego nie trzeba uruchamiać.

- **Co przechodzi.** Produkt, wariant, jednostka opakowania i ilość, a każda pozycja jest dodawana
  tak, jak kupujący dodałby ją teraz: ze sprawdzeniem dostępności i z ceną nowej organizacji.
  Pozycja, której nie można w niej kupić, jest pomijana i wymieniona na stronie koszyka.
- **Co nie przechodzi.** Kod rabatowy, płatnik, akceptacja, uzgodniona cena. Z koszyka utworzonego z
  oferty nie przechodzi nic, bo oferta należy do poprzedniej organizacji; strona koszyka o tym
  informuje.
- **Stary koszyk** zostaje w poprzedniej organizacji ze statusem `abandoned`. Nie jest o nim wysyłane
  powiadomienie i żadna aktywność go nie przywraca. Jeśli czekał na akceptację, prośba jest wycofywana,
  gdy tylko kupujący odejdzie.
- **Uprawnienie.** Członek, którego rola nie ma uprawnienia *Tworzenie i edycja koszyków*
  (`carts.create`), dostaje pusty koszyk, a strona koszyka podaje powód.
- **W trakcie składania zamówienia.** Zamówienie ze starego koszyka jest odrzucane z kodem
  `409 VERSION_CONFLICT` (`details.code`: `cart_organization_changed`), a kupujący wraca do koszyka.

`GET /api/v1/cart` zwraca `previousOrganization` — `{ carriedLineCount, skippedLines,
quoteLeftBehind, creationNotAllowed }` — dopóki kupujący nie zmieni nowego koszyka. Połączenie organizacji samo przenosi
koszyki członków i pozostają one bez zmian.

Składanie zamówienia egzekwuje akceptację: koszyk członka, który nie jest `approved` — nigdy
nieprzekazany, czekający na akceptującego albo odrzucony — zostaje odrzucony przy składaniu
zamówienia z kodem `409 ORDER_CART_APPROVAL_REQUIRED`, zanim cokolwiek zostanie zarezerwowane lub
zapisane; koszyk pozostaje bez zmian. Reguła jest ta sama, którą stosuje przekazanie do akceptacji,
sprawdzana w chwili składania zamówienia: właściciel koszyka nie ma uprawnienia *Składanie zamówień
bez akceptacji*, a koszyk nie mieści się w [limicie akceptacji](#approval-limit). Obowiązuje
niezależnie od tego, co pokazuje storefront — zarówno dla `POST /api/v1/orders`, jak i dla strony
kasy. Strona modułu zamówień, w części *Akceptacja koszyka przy składaniu zamówienia*, wymienia
komunikaty.

Akceptacja obejmuje koszyk w takiej postaci, w jakiej został zaakceptowany: jego pozycje — produkt,
wariant, ilość i cenę jednostkową — oraz płatnika. Akceptacja je zapisuje, a składanie zamówienia
przyjmuje koszyk `approved` tylko wtedy, gdy nadal zawiera dokładnie to samo; koszyk o innych
pozycjach lub innym płatniku zostaje odrzucony w ten sam sposób, z kodem
`409 ORDER_CART_APPROVAL_REQUIRED`. Tak samo koszyk, którego kupon już nie obowiązuje: odmowa usuwa
kupon i odsyła koszyk do akceptującego. Koszyk zaakceptowany przed wydaniem 0.115.0 nie ma tego zapisu,
więc aktualizacja przeniosła każdy taki koszyk, z którego można jeszcze złożyć zamówienie, z powrotem
do `pending`, aby akceptujący zaakceptował go ponownie.

### Automatyczna akceptacja do kwoty {#approval-limit}

Organizacja może ustawić jeden limit — kwotę i walutę — do którego koszyki jej członków nie wymagają
akceptacji. Bez limitu nic się nie zmienia.

- **Co jest porównywane.** Wartość netto towarów po wszystkich rabatach, po cenach, po których można
  je teraz zamówić. Dostawa i opłata za płatność się nie liczą. Koszyk o wartości równej limitowi
  mieści się w nim. Koszyk z pozycją w innej walucie albo z pozycją bez ceny wymaga akceptacji; nic
  nie jest przeliczane.
- **Co widzi kupujący.** Koszyk w limicie prowadzi od razu do zamówienia: jego stan akceptacji
  pozostaje `not_required`, nikt nie dostaje e-maila i nie można go przekazać do akceptacji.
  Kupujący, którego rola wymaga akceptacji, widzi limit na stronie koszyka: *„Koszyki do 500,00 zł
  netto nie wymagają akceptacji.”*
- **Kiedy jest sprawdzany.** Przy każdym odczycie koszyka i ponownie przy składaniu zamówienia.
  Koszyk, który przekroczy limit z powodu nowej pozycji, ceny lub utraconego kuponu, od tej chwili
  wymaga akceptacji, a zamówienie z niego jest odrzucane z `409 ORDER_CART_APPROVAL_REQUIRED`.
- **Gdy nie da się go sprawdzić.** Koszyk, którego wartości nie można wyliczyć, bo ceny, VAT albo
  promocje nie odpowiadają, nadal można odczytać, a jego stan akceptacji się nie zmienia.
  Przekazanie go do akceptacji i złożenie zamówienia kończą się błędem, a żaden akceptujący nie
  dostaje e-maila.
- **Zmiana limitu.** Koszyk, który już czeka na akceptację, czeka dalej po podniesieniu limitu;
  kupujący wycofuje go, zmieniając go, i może go wtedy zamówić. Obniżony limit nie dotyczy złożonych
  zamówień. Po scaleniu organizacji ta, która pozostaje, zachowuje swój limit, a jeśli go nie miała,
  nie ma żadnego.
- **Co jest zapisywane.** W historii koszyka zamówionego tylko dzięki limitowi pojawia się
  `approval_auto_granted` z limitem, kwotą i walutą. Każda zmiana limitu trafia do dziennika audytu
  jako `cart.approval_limit_set`; wpis podaje zmienione pola, nie kwotę.

Limit ustawia członek, który ma oba uprawnienia: *Akceptowanie i odrzucanie koszyków
współpracowników* oraz *Składanie zamówień bez akceptacji* — w sklepie, na stronie koszyków organizacji. Członek, który
akceptuje koszyki, ale którego własne koszyki wymagają akceptacji, widzi tam limit i nie może go
zmienić. Limit ustawia też operator z uprawnieniem `carts:approval_limit:write`,
na karcie **Handel** organizacji w panelu administracyjnym. Wartość jest jedna i obowiązuje ostatnia
zmiana.

Limit dotyczy pojedynczego koszyka: członek może podzielić zakup na kilka mniejszych koszyków, z
których każdy się w nim mieści. Strona koszyków organizacji pokazuje je wszystkie, także zamówione.
Limitu nie używają członkowie, którzy zamawiają bez akceptacji, zamówienia złożone przez
operatora lub przez API zamówień ani zakupy jednym kliknięciem.

### E-maile o akceptacji

Każdy krok akceptacji wysyła e-mail, gdy krok zostanie już zapisany:

| E-mail (kod szablonu) | Kiedy | Do kogo |
| --- | --- | --- |
| Koszyk przekazany do akceptacji (`cart_approval_requested`) | Członek przekazuje koszyk do akceptacji albo system odsyła zaakceptowany koszyk, bo zmienił jego ceny lub usunął kupon | Każdy członek organizacji, którego rola ma uprawnienie *Akceptowanie i odrzucanie koszyków współpracowników* (także administratorzy) — osobna wiadomość dla każdego, nigdy dla nadawcy. Członek zablokowany, usunięty lub zanonimizowany nie dostaje wiadomości. |
| Koszyk zaakceptowany (`cart_approved`) | Akceptujący akceptuje koszyk | Członek, do którego koszyk należy, z informacją, kto go zaakceptował |
| Koszyk odrzucony (`cart_rejected`) | Akceptujący odrzuca koszyk | Członek, do którego koszyk należy, z powodem podanym przez akceptującego |

- Każda wiadomość jest pisana w języku odbiorcy zapisanym na jego koncie, o ile sklep (kanał
  sprzedaży), do którego należy koszyk, go oferuje, a w przeciwnym razie w domyślnym języku sklepu.
  Dwie osoby zatwierdzające ten sam koszyk mogą dostać ją w różnych językach.
- Temat i treść każdej wiadomości są dostarczane po angielsku i po polsku; można je edytować dla
  każdego języka i sklepu albo wyłączyć na ekranie szablonów e-maili (grupa *carts*).
- Każda wiadomość ma przycisk do strony, na której odbiorca działa (zmienna szablonu `cart.url`):
  akceptującemu otwiera ten koszyk wśród koszyków organizacji, a kupującemu stronę jego koszyka.
  Strona otwiera się w sklepie, do którego należy koszyk, i w języku wiadomości. Treść, którą
  zapisano samodzielnie, pozostaje bez zmian; aby miała przycisk, trzeba dodać do niej tę zmienną.
- Wiadomość, której nie da się wysłać — brak serwera poczty, wyłączony szablon, serwer poczty odbiorcy
  ją odrzuca — nigdy nie cofa ani nie przerywa kroku akceptacji. Trafia do logu serwera jako
  *„the cart approval e-mail was not sent”*, z koszykiem, kodem szablonu i powodem.

## API publiczne

### Storefront (kupujący)

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET /api/v1/cart` | Aktywny koszyk kanału sprzedaży żądania (tworzony przy pierwszym odczycie); odpowiedź zawiera `status`, `approvalStatus`, `salesChannelId`, `grandTotal`, `discount`, `primaryCta`, `droppedLines`, `couponDroppedThisRead`, `lastActivityAt`, `previousRejection`, `approvalReturn`, `approvalLimit`, `vat` (zobacz *Ceny pozycji*). Nie wymaga żadnego uprawnienia |
| `POST /api/v1/cart/items` | Dodanie pozycji (limit 200 pozycji); odpowiada pozycjami w zapisanych cenach, bez rabatu i VAT, które pokazuje dopiero następne `GET /api/v1/cart` — `carts.create` dla zalogowanego członka; gość nie jest sprawdzany |
| `POST /api/v1/cart/items/batch` | Dodanie kilku pozycji razem (`lines`, każda jak wyżej) — składników produktu grupowanego albo zestawu. Pozycja, której nie można zamówić, odrzuca wszystkie i nic nie zostaje dodane; na więcej niż 200 pozycji odpowiedzią jest `422 CART_LINE_CAP_EXCEEDED`, zanim którakolwiek zostanie sprawdzona; odpowiedź i uprawnienie jak wyżej |
| `PATCH /api/v1/cart/items/:itemId` | Zmiana ilości (`0` usuwa pozycję); odpowiada koszykiem tak jak `GET /api/v1/cart`, razem z rabatem i VAT — uprawnienie jak wyżej |
| `DELETE /api/v1/cart/items/:itemId` | Usunięcie pozycji; odpowiada koszykiem jak wyżej — uprawnienie jak wyżej |
| `POST /api/v1/cart/items/:itemId/save-to-shopping-list` | Przeniesienie pozycji na listę zakupów — `shopping_lists.create` |
| `POST /api/v1/cart/touch` | Jawny sygnał otwarcia strony; aktualizuje `last_activity_at` i przywraca porzucony koszyk |
| `GET /api/v1/cart/upsells?limit=N` | Pasek droższych zamienników z `product_links` katalogu (kind = `up_sell`); każdy zawiera `unitPrice` — cenę netto, którą katalog pokazuje kupującemu z tego koszyka (`null` dla produktu sprzedawanego tylko na zapytanie albo gdy cen nie udało się odczytać; najniższą, z `priceVariesByVariant`, gdy warianty różnią się ceną) — oraz `vatRate` — stawkę VAT, którą ten koszyk płaci za dany produkt |
| `POST /api/v1/cart/coupon` | Zastosowanie (albo zamiana, albo usunięcie) aktywnego kodu kuponu; odpowiada koszykiem tak jak `GET /api/v1/cart`, razem z rabatem; przy odrzuceniu 422 `CART_COUPON_REJECTED` z powodem — `carts.create` dla zalogowanego członka; gość nie jest sprawdzany |
| `DELETE /api/v1/cart/coupon` | To samo co `POST {code: null}` — jak wyżej |
| `POST /api/v1/cart/convert-to-quote-request` | Koszyk → zapytanie ofertowe; koszyk źródłowy przechodzi w stan `completed` z ustawionym `converted_to_quote_request_id` — `quote_requests.create` |
| `POST /api/v1/cart/from-quote-request/:qrId` | Zapytanie ofertowe → koszyk; ceny pozycji są wyznaczane ponownie według bieżących cen klienta — `carts.create`. Oferta, której operator nie udostępnił jeszcze klientowi, odpowiada `404`, tak samo jak nieznana |
| `POST /api/v1/cart/from-shopping-list/:listId` | Lista zakupów → koszyk; ceny są wyznaczane ponownie — `shopping_lists.convert`, sprawdzane najpierw, oraz `carts.create` |
| `POST /api/v1/cart/submit-for-approval` | Kupujący przekazuje koszyk do akceptacji. Odrzucane z `422 CART_APPROVAL_NOT_REQUIRED`, gdy rola kupującego ma `carts.order_without_approval` albo koszyk mieści się w limicie akceptacji, z `422 CART_APPROVAL_ALREADY_SUBMITTED` dla koszyka już przekazanego oraz dla koszyka poniżej minimum — zob. *Minimalne ilości zamówienia* |

Odmowa z powodu brakującego uprawnienia to `403 ORGANIZATION_PERMISSION_REQUIRED` z kodem uprawnienia
w `details.permission` i jego przetłumaczoną nazwą w `details.permissionLabel`.

### Storefront (akceptujący)

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET /api/v1/organization/carts` | Lista wszystkich koszyków w organizacji wywołującego |
| `GET /api/v1/organization/carts/:id` | Szczegóły koszyka członka organizacji wraz z pozycjami (`items`: nazwa, SKU, ilość, cena jednostkowa i wartość pozycji w zapisanej wysokości) oraz kwotami: `total` (wartość netto pozycji), `discount` z kodem kuponu, `appliedPromotions` (z czego składa się rabat, jak w koszyku kupującego), `grandTotal` (wartość netto po rabacie) i `vat`, obliczonymi tak jak w koszyku kupującego. `vat.grandTotalGross` to kwota do zapłaty bez kosztów dostawy i płatności |
| `POST /api/v1/organization/carts/:id/approve` | Akceptacja oczekującego koszyka; koszyk, który nie oczekuje na akceptację, daje `422 CART_APPROVAL_NOT_PENDING`, własny oczekujący koszyk — `422 CART_APPROVAL_SELF_APPROVE` |
| `POST /api/v1/organization/carts/:id/reject` | Odrzucenie oczekującego koszyka z wymaganym powodem; odmowy jak przy akceptacji |
| `GET /api/v1/organization/cart-approval-limit` | Limit akceptacji organizacji (`limit`, `null`, gdy go nie ma) i czas ostatniej zmiany |
| `PUT /api/v1/organization/cart-approval-limit` | Ustawienie limitu albo jego usunięcie przez `limit: null`. Wymaga też `carts.order_without_approval` |

Dostęp do każdej trasy `organization/*` wymaga uprawnienia organizacji `carts.approve`. Koszyki innej
organizacji zwracają 404 (tak samo jak nieistniejące, by nie ujawniać ich istnienia). Przełącznik
*Akceptacja koszyków* organizacji (`PATCH /api/v1/organization/policies/cart-approval`) i jego
odpowiednik dla operatora (`GET`/`PATCH /api/v1/admin/organizations/:id/cart-approval-policy`, wraz z
panelem w szczegółach organizacji w panelu administracyjnym) zostały usunięte: o akceptacji decydują
role.

### Panel administracyjny

| Metoda i ścieżka | Uprawnienie | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/admin/carts` | `carts:read` | Stronicowana lista koszyków w całej platformie (filtry: status, approvalStatus, organizacja, klient, kanał, data) |
| `GET /api/v1/admin/carts/:id` | `carts:read` | Szczegóły koszyka tylko do odczytu. `total` to kwota netto po rabacie, jak `grandTotal` koszyka; `totalGross` to kwota, którą płaci kupujący, jak `vat.grandTotalGross` koszyka, albo `null`, gdy nie da się ustalić stawki pozycji. `total` na liście to wartość netto pozycji przed rabatem |
| `GET /api/v1/admin/carts/:id/audit` | `carts:read` | Historia zmian koszyka |
| `POST /api/v1/admin/carts/:id/reject` | `carts:reject` | Awaryjne, ostateczne odrzucenie (wymaga powodu); koszyk zrealizowany lub odrzucony daje `422 CART_ALREADY_TERMINAL` |
| `GET`, `PUT /api/v1/admin/organizations/:id/cart-approval-limit` | `carts:approval_limit:write` | Odczyt, ustawienie lub usunięcie limitu akceptacji organizacji |

## Encje

- `Cart` (jeden aktywny dla każdej pary `(customer_account_id, sales_channel_id)`; pilnuje tego w
  PostgreSQL częściowy indeks unikalny).
- `CartItem` (pozycja z ceną `unit_price` — ceną, po której pozycja jest zamawiana — zapamiętanymi
  kolumnami `recomputed_*` oraz kolumnami `agreed_*` pozycji wypełnionej z zaakceptowanego zapytania
  ofertowego).
- `CartApprovalLimit` (`cart_approval_limits`, najwyżej jeden na organizację).
- `CartAuditEntry` (typowana historia zmian każdego koszyka; indeks na `(cart_id, occurred_at DESC)`).
  Każda zmiana stanu trafia też do istniejącej tabeli `audit_log_entries`, na wspólną oś czasu
  audytu platformy: zmiany wykonywane jako polecenia (przekazanie do akceptacji, akceptacja,
  odrzucenie, odrzucenie przez administratora, każde dodanie, zmiana i usunięcie pozycji,
  scalenie koszyka gościa przy logowaniu, otwarcie koszyka z pozycjami wcześniejszego oraz ponowne
  uzbrojenie akceptacji, które te zmiany pozycji wywołują) zapisuje tam Command Bus, a pozostałe
  zmiany `AuditPort`.

## Ceny pozycji

Pozycja koszyka jest zamawiana po zapisanej cenie `unit_price`, dlatego ta cena jest zawsze ceną dla
**bieżącej** ilości pozycji:

- Dodanie produktu, dodanie kolejnych sztuk produktu, który już jest w koszyku, zmiana ilości pozycji,
  łączenie koszyka anonimowego przy logowaniu i wypełnienie koszyka na podstawie dawnego zamówienia
  (ponowne zamówienie) zapisują cenę dla ilości wynikowej — próg ilościowy cennika dotyczy ilości,
  która jest faktycznie zamawiana.
- Cena pochodzi z cenników (moduł `price_lists`) — dla produktu **i wariantu** pozycji, w kanale
  sprzedaży koszyka, dla kupującego koszyka: cena bazowa, cena katalogowa dla wszystkich w kanale,
  cena organizacji lub grupy klientów kupującego oraz cena promocyjna, gdy jest niższa. Innego
  źródła nie ma: pozycji, której nie wycenia żaden cennik, nie można zamówić i jest odrzucana z
  kodem `422 CART_PRODUCT_UNPRICED` — kupujący może zamiast tego poprosić o ofertę. Produkt
  sprzedawany wyłącznie na zapytanie jest odrzucany z kodem `400 CART_PRODUCT_QUOTE_ONLY`.
- **Zestaw** (`bundle`) i **produkt grupowany** (`grouped`) są sprzedawane jako produkty, z których się
  składają: strona produktu dodaje osobną pozycję dla każdego z nich. Sam zestaw jest odrzucany na
  każdej drodze do koszyka z kodem `422 CART_PRODUCT_COMPOSITE` (`details.productId`,
  `details.productType`), bo pozycja samego zestawu nie mówi, co wysłać. Szybkie zamówienie zgłasza
  taką pozycję, a lista zakupowa i ponowne zamówienie pomijają ją i wymieniają (`composite_product`).
  Pozycja z zaakceptowanej oferty oraz taka, która była w koszyku przed wprowadzeniem tej reguły,
  zostaje.
- Produkt **sprzedawany w wariantach** (`configurable`) zamawia się jako jeden z jego wariantów.
  Pozycja, która nie wskazuje wariantu, jest odrzucana na każdej drodze do koszyka z kodem
  `422 PRODUCT_VARIANT_REQUIRED`, a pozycja z wariantem usuniętym albo należącym do innego produktu
  z kodem `422 PRODUCT_VARIANT_NOT_FOUND` (`details.lines`). Produkt bez żadnego wariantu nie jest
  w sprzedaży. Pozycja, która była w koszyku przed wprowadzeniem tej reguły albo której wariant
  usunięto później, zostaje w nim i jest oznaczona (`unavailableReason` `variant_required` albo
  `variant_unavailable`): kupujący wybiera wariant na stronie produktu i usuwa starą pozycję. Gdy
  produkt nie ma już żadnego wariantu, powodem jest `no_variants` i pozycję można tylko usunąć. Koszyk
  nigdy sam nie wybiera wariantu. Pozycja z wariantem zwraca jego SKU i etykietę (`variantSku`,
  `variantLabel`) w języku żądania, obok `productSku` produktu; pokazują je koszyk, kasa i ekran
  akceptacji. Przy pozycji z ceną z oferty powodem jest `awaiting_seller`:
  wariant ustala sprzedawca w ofercie.
- Pozycja wypełniona z zaakceptowanego zapytania ofertowego zachowuje uzgodnioną cenę tylko przy
  uzgodnionej ilości. Przy każdej innej ilości jest wyceniana z cenników, a po powrocie do
  uzgodnionej ilości odzyskuje uzgodnioną cenę.
- Cena jednostkowa jest zapisywana **z czterema miejscami po przecinku, bez zaokrąglenia**
  (`numeric(14,4)`, tak jak trzyma ją cennik): wkręt po 0,0125 jest niesiony jako 0,0125, nie 0,01.
  Zaokrąglana jest tylko wartość pozycji — cena jednostkowa × ilość — raz, połówkowo w górę, do dwóch
  miejsc: 10 000 sztuk to 125,00. Pozycja dodana przed wydaniem 0.108.0 ma cenę z dwoma miejscami i
  jest przeliczana przed złożeniem zamówienia, gdy bieżąca cena ma więcej miejsc.
- Koszyk i zamówienie są w **domyślnej walucie** kanału sprzedaży, bez względu na walutę wybraną przez
  kupującego w nagłówku. Gdy się różnią, mówi o tym strona produktu i koszyk.
- Każda pozycja zapisuje w `price_source`, **skąd pochodzi jej cena**: `agreed` (cena uzgodniona w
  ofercie), `base`, `catalogue`, `buyer` albo `sale` (krok wyceny w cennikach, który ją ustalił);
  na pozycji wycenionej przed wprowadzeniem cenników pole ma wartość `null`. Złożenie zamówienia
  kopiuje je na pozycję zamówienia.
- `GET /api/v1/cart` pokazuje każdą pozycję w cenie, którą teraz naliczyłoby złożenie zamówienia,
  tym samym łańcuchem, a pozycję, którą złożenie zamówienia by odrzuciło, pokazuje jako niedostępną.
- `GET /api/v1/cart` podaje też **VAT** koszyka, wyliczony tak, jak wylicza go zamówienie: stawkę
  każdej pozycji ustalają reguły podatkowe (moduł `taxes`) dla klasy podatkowej produktu, statusu
  VAT organizacji i kraju jej siedziby — 0 % dla organizacji zwolnionej z VAT albo rozliczającej
  odwrotne obciążenie — a VAT liczony jest **od sumy wartości netto pozycji w danej stawce,
  zaokrąglany raz, w górę od połowy**; brutto = netto + VAT.
  `vat` zawiera jeden wiersz na stawkę (`taxRate`, `net`, `vat`, `gross`) i `vatTotal`, dla towarów
  przed rabatem, oraz `subtotalGross`, `discountNet` i `grandTotalGross`; każda pozycja podaje swoją `taxRate` i `lineGross` — własne
  zaokrąglenie swojej kwoty brutto, które ma charakter informacyjny: kwoty brutto pozycji mogą
  w sumie różnić się od łącznej o grosz. Sklep pokazuje te kwoty i sam nie liczy VAT; gdy odczyt ich
  nie zawiera (`vat: null`), pokazuje kwoty netto.
- **`grandTotal` to kwota netto**: wartość netto towarów po rabacie,
  `subtotal − vat.discountNet`. `discount.amount` to kwota brutto, czyli tyle, ile obiecuje kupon
  albo promocja; `vat.discountNet` to jej część netto, bo rabat obniża VAT towarów tak samo jak na
  zamówieniu. Kwotę, którą płaci kupujący, podaje `vat.grandTotalGross`, czyli
  `vat.subtotalGross − discount.amount`. Strona koszyka pokazuje rabat netto kupującemu, który widzi
  ceny netto, z kwotą brutto kuponu przy jego kodzie, a brutto temu, który widzi ceny brutto.
- **VAT koszyka jest szacunkiem do chwili złożenia zamówienia; wiążące są kwoty złożonego
  zamówienia.** Koszyk ustala stawki dla **kraju siedziby** organizacji, bo adres rozliczeniowy nie
  jest jeszcze wybrany. Złożenie zamówienia ustala je dla **adresu rozliczeniowego** wybranego przy
  składaniu zamówienia, więc adres rozliczeniowy w innym kraju może przy składaniu zamówienia zmienić
  stawkę — a wraz z nią VAT i kwotę brutto. Zamówienie dolicza też koszt dostawy i dopłatę za
  płatność, których koszyk nie zawiera.
- Przy składaniu zamówienia moduł zamówień pyta ten moduł, czy każda zapisana cena jest nadal
  aktualna. Jeśli któraś nie jest — zwykle dlatego, że cennik zmienił się po dodaniu pozycji —
  złożenie zamówienia jest odrzucane z kodem
  `409 CART_PRICE_CHANGED` (`details.lines` wymienia każdą taką pozycję z poprzednią i bieżącą ceną
  jednostkową), ceny w koszyku są aktualizowane, a kupujący sprawdza koszyk przed ponownym złożeniem
  zamówienia.

**Dla programistów.** Cały łańcuch to jedna funkcja, `CartLinePricing.orderablePrices`
(`src/backend/services/cart-line-pricing.ts` w tym module): cena uzgodniona przy
uzgodnionej ilości, w przeciwnym razie cenniki — jednym zbiorczym wywołaniem `resolveLinePrices` dla
wszystkich pozycji koszyka (z `variantId` każdej pozycji) — a w przeciwnym razie nic. Wywołują ją
dodawanie, łączenie, zmiana ilości, odczyt koszyka (`CartPricingRecompute`) i kontrola przy
składaniu zamówienia, więc cena, którą kupujący widzi w koszyku, jest ceną, którą nalicza złożenie
zamówienia — pilnuje tego `backend/test/integration/carts/cart-read-equals-placement.test.ts`.
VAT liczy `cartVatMoney` (`src/backend/services/cart-money.ts`), wywołując `vatByRate` z kontraktów
— tę samą funkcję, której używają sumy zamówienia — ze stawkami ustalonymi przez
`createProductTaxRateResolver` (`@endora-commerce/contracts`) — tę samą regułę, której używa
`vatRate` katalogu, więc cena brutto produktu na jego stronie i w koszyku pochodzi z jednej stawki;
zgodność kwot koszyka z kwotami zamówienia
utrzymują `backend/test/unit/carts/cart-vat-equals-order.test.ts` i
`backend/test/integration/carts/cart-vat-equals-placement.test.ts`.

## Kupowanie dla płatnika powiązanego {#buying-for-a-related-payer}

Gdy moduł *Related payers* jest włączony, a powiązanie kupującego z płatnikiem jest na warunkach
handlowych **płatnika**, `PUT /api/v1/cart/buying-for` ustawia `buyingFor` aktywnego koszyka na tego
płatnika (`{ "payerOrganizationId": null }` je czyści). Koszyk jest wtedy przeliczany dla płatnika:
ceny pozycji, VAT pozycji (status VAT i kraj płatnika) i promocje, a wykorzystanie promocji jest
zapisywane na płatnika. Odpowiedź zawiera podsumowanie przeliczenia — dla każdej pozycji cenę przed
i po, pozycje, które zostały bez ceny, oraz dodane i usunięte promocje.

Każdy odczyt koszyka ponownie sprawdza powiązanie. Jeśli nie można go już użyć, jego warunki wróciły
do warunków kupującego albo moduł jest wyłączony, koszyk wraca do własnych cen kupującego, a
odpowiedź zawiera `buyingForReset` z powodem. Kontekst koszyka jest czyszczony, gdy koszyk zostaje
zrealizowany. Bez modułu *Related payers* nie można wybrać płatnika, a koszyk kupowany dla płatnika
przy następnym odczycie jest wyceniany dla kupującego.

## Ustawienia

| Klucz | Wartość domyślna | Opis |
| --- | --- | --- |
| `carts.abandonment.inactivity_minutes` | `10080` (7 dni) | Liczba minut bez aktywności, po których koszyk `active` jest uznawany za `abandoned`. `0` wyłącza wyszukiwanie porzuconych koszyków. |
| `carts.abandonment.notification_recipient` | `` (puste) | Adres e-mail, na który trafia powiadomienie o porzuconym koszyku. Puste = bez e-maila (status i tak się zmienia). |

Ustawienia tworzy przy starcie backendu ManifestReconciler cyklu życia modułów (zobacz
`packages/modules/carts/src/manifest.ts`).

## Łączenie koszyków przy logowaniu

`cart-service.ts#mergeAnonymousIntoCustomer()` jest wywoływane przez krok `carts.merge_guest_basket`,
który ten moduł rejestruje na zakończenie logowania
([kroki logowania](organizations.md#sign-in-steps)). Ilości powtarzających się pozycji są sumowane, a pozycje zsumowane i przeniesione
otrzymują cenę, po której klient może je zamówić; ciasteczko koszyka anonimowego jest unieważniane w
tej samej operacji. Anonimowy koszyk źródłowy dostaje `status` `'completed'` (a nie
`'abandoned'`), aby wyszukiwanie porzuconych koszyków nie wysłało później zbędnego powiadomienia.

Członek, którego rola nie ma uprawnienia *Tworzenie i edycja koszyków* (`carts.create`), nie jest
łączony: wynik to `skipped_permission`, żadna pozycja nie jest przenoszona, nic nie trafia do audytu, a
koszyk gościa pozostaje `active` ze swoim tokenem i pozycjami. Logowanie się udaje i nie zgłasza
łączenia.

## Wyszukiwanie porzuconych koszyków

`cart-abandonment-worker.ts` udostępnia zwykłą funkcję asynchroniczną `sweep(now?)`, wzorowaną na
`RfqExpiryWorker`. Przebieg:

1. Odczytuje `carts.abandonment.inactivity_minutes` (≤ 0 wyłącza wyszukiwanie).
2. Wybiera koszyki `active`, w których `last_activity_at < now - threshold` ORAZ
   `abandonment_notified_at IS NULL` (idempotencja).
3. Ustawia status `abandoned` i zapisuje `abandonment_notified_at = now`.
4. Zapisuje jeden wiersz `cart_audit_entries.abandonment_swept` dla każdego zmienionego koszyka.
5. Wysyła e-mail do skonfigurowanego odbiorcy **tylko** dla niepustych koszyków (puste koszyki
   zmieniają status, ale zgodnie ze specyfikacją nie wywołują powiadomienia).
6. Błędy wysyłki powiadomień nie cofają zmiany statusu.

Przywrócenie: otwarcie strony koszyka (`touch`), gdy kupujący nie ma aktywnego koszyka, przywraca jego
ostatni koszyk oznaczony przez wyszukiwanie jako `abandoned` do `active` i czyści `abandonment_notified_at`, aby następny cykl
porzucenia mógł ponownie wysłać powiadomienie.

Wyszukiwanie uruchamia się samo: harmonogram zadań BullMQ `carts.abandonment.sweep` odpala je co 15
minut w każdym procesie, który uruchamia konsumentów kolejek, a konsument zatrzymuje się, gdy moduł
`carts` jest niedostępny na platformie. Każde uruchomienie najpierw sprawdza, czy jakiś koszyk na to
czeka — bezczynny koszyk aktywny po przekroczeniu progu albo koszyk roboczy starszy niż godzina — i
wykonuje przebieg tylko wtedy, gdy taki jest, więc bezczynna instancja nie zapisuje z tego powodu
wiersza audytu `tenant.escape_hatch`. Powtórzone lub równoległe przebiegi niczego nie psują: przebieg
bierze tylko koszyki, które nadal na to czekają.

## Kolejka

Jeden proces obsługuje naraz określoną liczbę zamówień i zapytań ofertowych tworzonych z koszyków,
liczoną łącznie, w kolejności zgłoszeń. Razem zajmują najwyżej 60 % jego połączeń z bazą danych,
więc reszta sklepu zawsze ma wolne; zamówienie liczy się jako jedno połączenie, zapytanie z koszyka
jako dwa. Pozostałe czekają najwyżej 10 sekund, a potem dostają odpowiedź `409 VERSION_CONFLICT`
(`details.code: 'checkout_busy'`): nic nie zostało rozpoczęte i kupujący może spróbować ponownie.

Moduł, który składa zamówienia przez `orderCommandPort.place`, nie musi nic robić: każde złożenie
zamówienia czeka na swoją kolej. Zamówienie złożone przez hook innego zamówienia wykonuje się
w jego ramach.

## Zamiany

- **Koszyk → zapytanie ofertowe**: korzysta z `RfqService.createForCustomer`; zapisane w koszyku ceny
  jednostkowe kupującego są przekazywane jako **cena referencyjna** każdej pozycji
  (`options.lineReferencePrices`, zapisywana w polach `reference_unit_price` / `reference_currency`
  pozycji zapytania), a nie jako propozycja klienta: pozycje powstałego zapytania mają
  `desired_unit_price = null`, więc zamiana działa także dla klienta, który nie może proponować cen.
  Dział sprzedaży widzi cenę z koszyka jako *cenę z dnia zapytania* pozycji na ekranie zapytania
  ofertowego w panelu administracyjnym. Pozycje koszyka źródłowego są usuwane, a koszyk przechodzi
  w stan `'completed'` z ustawionym `converted_to_quote_request_id`. Pozycja w jednostce opakowania
  jest wysyłana z jej `packagingUnitId`; pozycja, której jednostkę w międzyczasie usunięto, jest
  wysyłana jako zwykłe sztuki, z niezmienioną liczbą sztuk.
  Z koszyka powstaje jedno zamówienie albo jedno zapytanie ofertowe, nigdy oba. Koszyk, z którego
  w międzyczasie złożono zamówienie, dostaje odpowiedź `409 VERSION_CONFLICT` (`details.code:
  'cart_ordered'`) i zapytanie nie powstaje. Ten sam koszyk zamieniany dwa razy jednocześnie daje jedno
  zapytanie, a oba żądania dostają je w odpowiedzi. Gdy zapytania nie da się utworzyć, koszyk pozostaje
  otwarty ze swoimi pozycjami. Zamiana czeka najwyżej 10 sekund na koszyk i na swoją kolej
  (zob. *Kolejka* niżej). Potem odpowiada `409 VERSION_CONFLICT` i niczego nie zmienia:
  `details.code: 'cart_busy'`, gdy koszyk był zajęty, `'checkout_busy'`, gdy kolej nie nadeszła.
- **Zapytanie ofertowe → koszyk**: dodaje pozycje zapytania jedną partią
  (`CartService.addItems`, zob. *Minimalne ilości zamówienia* niżej), wyceniane z cenników jak
  każda inna pozycja. `desired_unit_price` z zapytania jest celowo pomijane — źródłem prawdy są
  bieżące ceny kontraktowe kupującego. Pozycje niedostępne, bez ceny albo niemożliwe do kupienia są
  pomijane i zwracane w `droppedLines[]` z typowanym powodem; pozycja poniżej minimum produktu jest
  pomijana z powodem `below_minimum` i swoim `minimum` (wcześniej zgłaszano ją jako
  `no_price_in_customer_list`), a produkt, którego kupujący już nie widzi — z powodem
  `not_purchasable`. Każdy wpis ma też opcjonalne `message`: powód jako zdanie w języku odpowiedzi,
  dla klienta API, który nie ma własnego tekstu dla tego powodu. To samo dotyczy `skippedLines[]`
  w `previousRejection` i `previousOrganization` koszyka.
- **Zaakceptowane zapytanie ofertowe → koszyk** (`POST
  /api/v1/quote-requests/:id/convert-to-order`, należy do modułu zapytań ofertowych): koszyk jest
  czyszczony i wypełniany pozycjami zapytania w **uzgodnionych** cenach jednostkowych przez
  `CartWritePort.replaceItemsForCustomer`, a w `source_quote_request_id` zapamiętuje zapytanie, z
  którego został wypełniony. Każda pozycja pamięta ilość, dla której uzgodniono jej cenę, i zachowuje
  uzgodnioną cenę tylko przy tej ilości (zobacz *Ceny pozycji*). Dodanie pozycji, usunięcie jednej z
  nich albo zmiana ilości zachowuje oznaczenie; usunięcie ostatniej pozycji albo
  ponowne wypełnienie koszyka z innego źródła (ponowne zamówienie) usuwa oznaczenie. Zamówienie
  tworzone dla klienta przez administratora zostawia koszyk i jego oznaczenie bez zmian (zobacz
  *Koszyki robocze*). Moduł zamówień odczytuje je przy składaniu zamówienia i
  rozstrzyga, czy zamówienie może zapisać to zapytanie. Opisana wyżej kopia z ponowną wyceną nie
  ustawia oznaczenia.

  Pozycja zaakceptowanej oferty, której produkt tylko reguła witryny kanału sprzedaży trzyma poza
  kanałem koszyka (moduł reguł widoczności produktów), zostaje. Widok koszyka pokazuje ją jako
  dostępną i ocenia według jej minimów, ale nie podaje odnośnika do produktu (`productSlug: null`),
  bo strona produktu nadal odpowiada 404. Wysłanie do akceptacji ocenia ją tak samo, a moduł
  zamówień składa ją, dopóki oferta koszyka za nią poręcza. Pozycja spoza kanału z każdego innego
  powodu — nieaktywna w nim, poza oknem publikacji, ograniczona do innej organizacji — jest jak
  dotąd niedostępna. Opisana wyżej kopia z ponowną wyceną
  (`POST /api/v1/cart/from-quote-request/:id`) nadal pomija taką pozycję jako `not_purchasable`.
- **Lista zakupów → koszyk** oraz *Zapisz na liście* przy pozycji koszyka: pracę wykonuje moduł
  `shopping_lists`. Przy starcie sam rejestruje się w `cartShoppingListRegistry`, porcie należącym do
  modułu koszyków, więc każda instalacja ma obie funkcje bez żadnego podłączania. Gdy `shopping_lists`
  jest wyłączony albo go nie zainstalowano, obie są odrzucane. Kompozycja, która dostarcza własny
  `cartShoppingListBridge`, zachowuje go.

## Pozycje, których nie da się zrealizować {#lines-that-cannot-be-filled}

Widok koszyka (`GET /api/v1/cart`) mówi przy każdej pozycji, czy zamówienie zostałoby odrzucone z powodu
stanu, zanim kupujący je złoży. Sklep pokazuje to przy pozycji, w podsumowaniu zamówienia i na stronie po
odrzuconym zamówieniu, a dopóki jakiejś pozycji brakuje, nie pozwala złożyć zamówienia.

| `unavailableReason` | Znaczenie |
| --- | --- |
| `out_of_stock` | Nie można teraz zamówić ani jednej sztuki |
| `insufficient_stock` | Można zamówić mniej sztuk, niż jest w pozycji. `orderableQuantity` podaje ile, tylko gdy `inventory.display_mode` ma wartość `exact` |

- Odpowiada moduł stanów magazynowych (`inventoryOrderabilityPort`) i liczy tak samo jak składanie
  zamówienia: odejmuje sztuki zarezerwowane przez otwarte zamówienia, a pozycje korzystające z tego samego
  stanu ocenia po kolei. Opisuje to strona modułu stanów.
- Pozycja odrzucona z innego powodu (nie ma już produktu albo wariantu, brak ceny) podaje ten powód.
- Szybkie zamówienie i zapisana lista pomijają wyprzedaną pozycję, podają ją z kodem `STOCK_UNAVAILABLE`
  albo `out_of_stock` i dodają resztę; tak samo działa ponowienie zamówienia. Pozycja, z której część sztuk
  można zamówić, jest dodawana, a koszyk mówi, co jest z nią nie tak. Pozycja dodana pojedynczo na stronie
  produktu nie jest sprawdzana, podobnie jak pozycja dodana przez operatora i zaakceptowana oferta: koszyk
  powie o tym przy następnym odczycie.
- To stan na daną chwilę. Przy składaniu zamówienia stan jest sprawdzany jeszcze raz, pod blokadą, a
  odmowa to `409 STOCK_UNAVAILABLE`. Jej szczegóły podają produkt (`productId`, `sku`, `productName`),
  `variantId` i zamawianą ilość, nigdy to, ile zostało.
- Gdy moduł stanów jest wyłączony, żadna pozycja nie jest oznaczana jako brakująca, a zamówienia są
  składane bez sprawdzania stanu.

## Minimalne ilości zamówienia

Koszyk stosuje minimalne ilości zamówienia z katalogu — minimum produktu w sztukach i minimum
każdej jednostki opakowania w jednostkach, liczone ze wszystkich pozycji produktu w koszyku (oba
definiuje strona modułu Catalog).

- **Dodanie i edycja** (`POST /api/v1/cart/items`, `PATCH /api/v1/cart/items/:itemId`) oceniają
  koszyk w stanie, w jakim zostawiłaby go zmiana — po dotychczasowych sprawdzeniach ilości,
  produktu, kanału i jednostki opakowania, a przed wyceną. Zmiana, która zostawia pozycję poniżej
  minimum, jest odrzucana z kodem `422 PRODUCT_BELOW_MINIMUM_QUANTITY` albo
  `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY`; komunikat w języku odpowiedzi (z nagłówka
  `Accept-Language` żądania, z uwzględnieniem wag q, a w przeciwnym razie w domyślnym języku
  kanału) podaje produkt i minimum, a nic nie jest zapisywane. Edycja do `0` i `DELETE` zawsze usuwają pozycję. Edycja
  pozycji, której produkt już nie istnieje, kończy się `404 PRODUCT_NOT_FOUND`.
- **Widok koszyka** (`GET /api/v1/cart`) podaje dla każdej pozycji `minOrderQuantity` (minimum
  produktu w sztukach, `null`, gdy go nie ma) i `belowMinimum` (`{ kind, minimum,
  packagingUnitName? }`, gdy pozycja jest poniżej minimum i nie jest z niego zwolniona, w
  przeciwnym razie `null`); storefront oznacza taką pozycję i blokuje checkout. Pozycja, której
  rekord produktu zniknął, jest zgłaszana jako `unavailable: true` z
  `unavailableReason: 'not_purchasable'`. Tak samo zgłaszana jest pozycja, której produkt nie jest już
  dostępny w kanale sprzedaży i języku koszyka (wyłączony tam, poza oknem publikacji albo poza
  odbiorcami kanału); taka pozycja zachowuje `productName` i `productSku`, by kupujący wiedział,
  o którą pozycję chodzi, i ma `productSlug: null` — storefront pokazuje ją bez odnośnika, bo strona
  produktu odpowiada tam `404`. Złożenie zamówienia nadal ją odrzuca. **Jeśli katalogu nie da się odczytać, widok kończy się
  błędem `5xx`**, zamiast zwrócić koszyk bez tych oznaczeń. Widok skrócony (`?view=mini`) się nie
  zmienia.
- **Dodawanie partiami** — zapytanie ofertowe → koszyk, lista zakupów → koszyk, szybkie zamówienie
  oraz tworzenie zamówienia przez administratora i przez zewnętrzne API — przechodzi przez
  `CartWritePort.addItems`. Najpierw rozstrzyga każdą pozycję tymi samymi sprawdzeniami co
  pojedyncze dodanie: pozycja, której produkt jest nieznany, ukryty przed kupującym albo spoza
  kanału, dostaje odpowiedź „nieznany produkt”, bez nazwy i bez minimum. Potem ocenia rozstrzygnięte
  pozycje razem z koszykiem — pozycje jednego produktu w partii są sumowane, więc
  `A-red × 5 + A-blue × 5` spełnia minimum 10 — i dodaje tylko te, które przechodzą, zgłaszając
  pozostałe. Pozycje już obecne w koszyku nigdy nie są odrzucane. Wywołujący, który prosi o
  `throw`, dostaje teraz błąd **zanim cokolwiek zostanie dodane**, gdy pozycji nie da się
  rozstrzygnąć; ten, który prosi o `report`, dostaje każdą porażkę jako wynik. Wywołujący może też
  poprosić, by pozycja poniżej minimum odrzucała całą partię, zanim cokolwiek zostanie zapisane, a —
  dla klienta — by partia trafiła do nowego koszyka roboczego zamiast do aktywnego (zobacz *Koszyki
  robocze*), który powstaje dopiero po pozytywnej ocenie partii i jest ponownie usuwany, gdy zapis
  pozycji się nie powiedzie: w ten sposób tworzenie zamówienia przez administratora, zakup jednym
  kliknięciem i zewnętrzne API zamówień składają zamówienie, nie dotykając koszyka klienta. Zanim
  koszyk roboczy powstanie, partia wycenia też każdą pozycję, którą zamierza zapisać, więc produkt
  bez ceny albo sprzedawany wyłącznie na zapytanie odrzuca żądanie i nic nie zostaje zapisane.
  Najwyżej 200 pozycji na wywołanie. `CartWritePort.previewItem` podaje koszyk roboczy, jaki
  powstałby z jednej pozycji: z tymi samymi sprawdzeniami i bez zapisywania czegokolwiek.
- **Koszyk wypełniony z zaakceptowanego zapytania ofertowego** zachowuje wynegocjowane ilości
  zapytania: każda pozycja wypełniona z zapytania jest zwolniona z minimów, **dopóki jej ilość
  równa się ilości z zapytania** dla tej pozycji — ilości, przy której obowiązuje uzgodniona cena
  (`cart_items.agreed_quantity`). Zmiana ilości
  czyni ją zwykłą pozycją, dopóki ilość nie wróci do wartości z zapytania, co jest dozwolone nawet
  poniżej minimum. Pozycje dodane później są sprawdzane jak zwykle, a sztuki pozycji zwolnionej
  nadal liczą się do łącznej ilości produktu, gdy sprawdzana jest inna pozycja tego produktu.
  Koszyk przyjmuje oznaczenie zapytania na koszyku bez weryfikacji; checkout i składanie zamówienia
  potwierdzają, że zapytanie jest nadal ważne (strona modułu Orders). Ponowne wypełnienie koszyka —
  z innego zapytania albo przez ponowne zamówienie — zastępuje je, a wraz z nim każde wcześniejsze
  zwolnienie.
- **Przekazanie do akceptacji** (`POST /api/v1/cart/submit-for-approval`) odrzuca koszyk, którego
  nie dałoby się zamówić, po dotychczasowych odmowach tego punktu końcowego: pozycja, której rekord
  produktu zniknął, kończy się `404 PRODUCT_NOT_FOUND` z `cartItemIds` każdej takiej pozycji;
  pozycja poniżej minimum kończy się `422 PRODUCT_BELOW_MINIMUM_QUANTITY` albo
  `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY`, z każdą naruszającą pozycją w `details.lines` wraz z
  jej `cartItemId`, w języku odpowiedzi. Nic nie jest zapisywane, a koszyk pozostaje w stanie
  `not_required`. Inaczej niż widok koszyka, przekazanie nie przyjmuje oznaczenia zapytania bez
  weryfikacji: pozycja wypełniona z zapytania jest zwolniona dopiero wtedy, gdy moduł Orders
  potwierdzi, że zapytanie jest nadal ważne — należy do organizacji kupującego, ma status
  `Approved`, nie wygasło, nie zostało jeszcze zamówione, a w koszyku jest nadal uzgodniona
  pozycja — tym samym sprawdzeniem, które wykonuje podgląd checkoutu. Gdy moduł Quote Requests jest
  wyłączony, nic nie jest zwolnione. Koszyk, którego zapytanie straciło ważność, jest więc
  odrzucany przy przekazaniu, choć widok go nie oznacza; storefront pokazuje komunikat odmowy.

## Stosowanie kuponu

Moduł koszyków nigdy nie zawiera logiki promocji — przekazuje kod kuponu kupującego do
`PromotionService.applyToCart(snapshot)`. Metoda `CartCouponService.apply(cart, code)`:

1. Wyszukuje wiersz `Promotion` o podanej nazwie.
2. Wykonuje sprawdzenia wstępne (czy istnieje, okres ważności, organizacja, grupa klientów,
   kanał sprzedaży, limity użyć, minimalna wartość koszyka) i przy pierwszym niespełnionym zwraca typowany
   `CouponDropReason`: `wrong_channel` dla kuponu, którego kanał koszyka nie oferuje,
   `usage_limit_reached` dla kuponu już wykorzystanego, `wrong_organization`
   i `wrong_customer_group` dla kuponu przeznaczonego dla kogoś innego.
3. Gdy sprawdzenia przejdą, wywołuje `applyToCart` i weryfikuje, że wskazana promocja jest w zwróconym
   `appliedPromotions[]`.
4. Po powodzeniu: zapisuje `cart.applied_promotion_code = code`, zapisuje w audycie
   `coupon_applied` i wycofuje akceptację lub prośbę o nią, jeśli koszyk nie miał jeszcze tego kodu.
5. Przy każdym niepowodzeniu: zwraca `{outcome: 'dropped', reason, shortfall?}` i nie zmienia
   koszyka.

`GET /api/v1/cart` wywołuje `reevaluateOnRead(cart, items)`: kod, który już nie obowiązuje (wygasł,
jego limit użyć jest wykorzystany, kanał już go nie oferuje, jest
przeznaczony dla innej organizacji lub grupy klientów albo po usunięciu pozycji koszyk spadł
poniżej jego minimalnej wartości), jest usuwany, odpowiedź
zawiera `couponDroppedThisRead`, a zaakceptowany koszyk wraca do akceptującego (zobacz
*Cykl życia*). Regułę zawiera `CartCouponCheck`; pytają o nią także decyzja
akceptującego i składanie zamówienia. Kupon, który obowiązuje, ale nic nie daje, bo inna promocja jest
dla kupującego korzystniejsza, zostaje w koszyku. Składanie zamówienia odrzuca każdy koszyk, którego
kupon już nie obowiązuje, i usuwa ten kupon (`409 ORDER_COUPON_REMOVED`, a dla koszyka
zaakceptowanego `409 ORDER_CART_APPROVAL_REQUIRED`), więc kupujący nigdy nie płaci więcej, niż
pokazywał koszyk, bez informacji o tym.

Każdy wpis `appliedPromotions[]` koszyka zawiera kod, dzięki któremu promocja zadziałała (`code`), albo `null`
dla promocji działającej bez kodu, i nigdy nie zawiera nazwy promocji, która jest wewnętrzna. Strona koszyka,
kasa i strona, na której organizacja zatwierdza koszyk, pokazują kupon z jego własnym rabatem (usunąć go może
tylko kupujący), a promocje bez kodu razem w jednym wierszu *Promocja*; `discount.amount` to wszystkie razem,
a pojedynczy wiersz rabatu podaje kod tylko wtedy, gdy nie działa żadna inna promocja.

## Punkty rozszerzenia

- **Ponowne wyznaczanie cen przy odczycie** — `GET /api/v1/cart` wycenia każdą pozycję przez
  `CartPricingRecompute`, który wywołuje `CartLinePricing.orderablePrices`; wynik jest przechowywany
  w `CartRecomputeCache` (TTL 30 s w Redis), unieważnianym przy każdym zapisie koszyka. Odpowiedzi
  operacji zmieniających koszyk zwracają zapisaną wartość `unitPrice`.
- **Wysyłka e-maili** — e-maile o przekazaniu do akceptacji, akceptacji i odrzuceniu są wysyłane przez
  `transactional_emails` (zobacz *E-maile o akceptacji*). E-mail o porzuceniu koszyka to punkt
  rozszerzenia `cartAbandonmentNotifier`, który dostarcza wdrożenie; bez niego wyszukiwanie zmienia
  status i niczego nie wysyła.
- **Harmonogram wyszukiwania porzuconych koszyków** — wyszukiwanie jest powtarzalnym zadaniem BullMQ
  (`cart-abandonment-sweep-worker.ts`, `startCartAbandonmentSweep`), podłączonym przez
  `ctx.worker`, więc zatrzymuje się razem z modułem. Polecenie
  `pnpm run cli carts abandonment-sweep`, uruchomione w katalogu głównym instancji, wykonuje jeden
  dodatkowy przebieg ręcznie; w klonie repozytorium Endora Commerce ma postać
  `pnpm --filter backend run cart:abandonment-sweep`. To polecenie
  zadeklarowane w manifeście, które uruchamia host, więc przebieg korzysta z `cartAbandonmentWorker`
  z kompozycji — implementacja jest w
  `packages/modules/carts/src/backend/cli/abandonment-sweep.ts`, a deklaracja w eksporcie
  `cliCommands` w `packages/modules/carts/src/manifest.ts`.

## Przechowywanie historii zmian

`cart_audit_entries` to **dziennik działań w każdym koszyku** (dodanie i usunięcie pozycji, zmiana
ilości, zastosowanie, usunięcie lub odrzucenie kuponu, przekazanie do akceptacji, akceptacja,
odrzucenie, oznaczenie jako porzucony, zamiana na zapytanie ofertowe i z niego, zamiana z listy
zakupów). Każdy wiersz trafia też do wspólnej tabeli `audit_log_entries`, w tej samej transakcji:
dla koszyka przekazanego do akceptacji, zaakceptowanego, odrzuconego przez akceptującego lub
odrzuconego przez administratora platformy, dla każdej dodanej, zmienionej lub usuniętej pozycji,
dla koszyka gościa scalonego przy logowaniu — po jednym wpisie na każdą pozycję partii — oraz raz dla
koszyka otwartego z pozycjami odrzuconego koszyka albo koszyka poprzedniej organizacji zapisuje go
Command Bus, a dla pozostałych działań
`CartAuditService`. Wpis w dzienniku audytu zawiera tylko kody stanów; powód i szczegóły zostają w
wierszu koszyka w tej tabeli. Dlatego tabela koszyków to kanoniczny, zdenormalizowany widok, z którego
korzystają panele „Historia koszyka” administratora organizacji i administratora platformy.

Zasady przechowywania:

- **Nigdy nie usuwaj automatycznie `cart_audit_entries`.** Administratorzy organizacji i platformy
  potrzebują pełnej historii, aby uzasadniać decyzje o akceptacji i odtwarzać przebieg sporów z
  kupującymi. Do tabeli można tylko dopisywać — usługi nigdy nie wykonują na jej wierszach `UPDATE`
  ani `DELETE`, z jednym wyjątkiem opisanym niżej.
- **Anonimizacja usuwa uzasadnienia i tylko je.** Gdy okresowe zadanie anonimizacji z modułu klientów
  anonimizuje konto klienta, uzasadnienie, które operator albo osoba akceptująca podali, odrzucając
  każdy z koszyków tego konta, zostaje wyczyszczone: w samym koszyku i w każdym wpisie jego historii.
  Koszyk zachowuje status, czas odrzucenia i to, kto go odrzucił; historia zachowuje wszystkie wpisy,
  z działaniem, wykonawcą, czasem i stanami. Każdy zmieniony koszyk dostaje jeden wpis
  `cart.anonymized` we wspólnym dzienniku audytu, bez wykonawcy, który zapisuje tylko, czy koszyk miał
  uzasadnienie (`hadRejectedReason`). Koszyk, który to konto jedynie zaakceptowało albo odrzuciło
  współpracownikowi, należy do współpracownika i zachowuje swoje uzasadnienie. Kolejne uruchomienie nie
  znajduje już niczego do usunięcia i niczego nie zapisuje; żadne zdarzenie nie jest wysyłane.
- **Kaskada przy usunięciu koszyka.** `cart_audit_entries.cart_id` ma `ON DELETE CASCADE`. Obecnie na
  produkcji koszyków się nie usuwa; jeśli przyszły proces RODO (prawo do usunięcia danych) będzie to
  robił, historia zostanie usunięta razem z koszykiem. Gdy taki proces powstanie, *przed* uruchomieniem
  kaskady skopiuj wiersz koszyka i jego wpisy audytu do długoterminowej tabeli archiwum — nie trać
  historii po cichu.
- **Produkcyjne czyszczenie danych MUSI pomijać `cart_audit_entries`.** Każde zaplanowane zadanie,
  które usuwa koszyki, konta klientów albo organizacje, by odchudzić bazę, MUSI albo pomijać
  `cart_audit_entries`, albo najpierw je zarchiwizować. Recenzenci: gdy powstaną zasady przechowywania
  w `packages/modules/audit_logs/src/backend/retention-policy.ts`, dodajcie tę tabelę do listy
  wyjątków.
- **Wspólna tabela `audit_log_entries` podlega zasadom przechowywania modułu audit_logs** (ustalanym
  poza tą funkcją). Kopie wpisów po stronie koszyków w `cart_audit_entries` pozostają źródłem prawdy
  dla ekranów koszyków, nawet gdy wpisy we wspólnej tabeli zostaną już usunięte.

## Po scaleniu organizacji {#when-organizations-are-merged}

Otwarte koszyki przechodzą wraz z kupującymi do organizacji, która zostaje, i przy następnym
odczycie są przeliczane w jej kontekście; pozycja, która traci cenę, zostaje w koszyku oznaczona
jako bez ceny. Koszyk *Kupuję dla* duplikatu kupuje odtąd dla organizacji, która zostaje, a
ustawienie jest czyszczone, gdy jest to organizacja samego koszyka. Zobacz *Scalanie
zduplikowanych organizacji* w dokumentacji modułu Organizacje.
