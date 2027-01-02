---
title: Metody płatności
description: Skonfigurowane metody płatności
---

# Metody płatności (`payment_methods`)

Zarządzanie skonfigurowanymi metodami płatności, które klienci wybierają w checkoucie. Za każdym
wierszem `PaymentMethod` stoi zarejestrowany **adapter** (zobacz *Mechanizm adapterów* niżej) oraz
lista kanałów sprzedaży, w których metoda jest widoczna.

## API publiczne

Trasy administracyjne są chronione przez `payment_methods:read` (odczyt) i
`payment_methods:write` (zmiany) — własne kody modułu od 2026-08-28. Wcześniej były to
`catalog:read` / `catalog:write`, co oznaczało, że każdy, kto mógł edytować produkt, mógł też
decydować o tym, jak sklep przyjmuje płatności. Rola, która korzystała z kodów katalogu przy tym
ekranie, musi dostać nowe kody na `/admin-roles`; nic nie przyznaje ich automatycznie — celowo.

**Wybór kanałów sprzedaży metody wymaga tych kodów i żadnych innych.** To, gdzie metoda jest
dostępna, jest częścią konfiguracji metody, więc `payment_methods:write` wystarcza, aby przypisać, zmienić i
usunąć jej kanały sprzedaży, a `payment_methods:read` — aby zobaczyć kanały do wyboru
(`GET /api/v1/admin/payment-methods/sales-channels`). Ani `sales_channels:read`, ani
`sales_channels:write` nie są wymagane — to decyzja, nie przeoczenie — a kody `payment_methods` nie dają
żadnych uprawnień na ekranach kanałów sprzedaży.

Jedynym wyjątkiem jest `GET /api/v1/admin/order-statuses` i jest to warunek „jedno z”, a nie
poszerzenie uprawnień: trasa jest zarejestrowana w tym module i akceptuje kod odczytu tego modułu
albo `delivery_methods`, bo korzystał z niej także ekran metod dostawy. Drugim kodem było
`catalog:read`, dopóki `delivery_methods` korzystało z uprawnień katalogu; po wprowadzeniu przez
tamten moduł własnej pary kodów stało się nim `delivery_methods:read`, więc samo uprawnienie do
katalogu nie daje dostępu do tej listy. Ekran metod dostawy pobiera teraz własną
`GET /api/v1/admin/delivery-methods/order-statuses`, więc ma statusy także przy wyłączonym tym
module; ta trasa zachowuje swój warunek dla klientów API.

| Metoda i ścieżka | Kto | Uprawnienie | Przeznaczenie |
| --- | --- | --- | --- |
| `GET /api/v1/payment-methods` | publiczny, uwzględnia sesję kupującego | — | Metody dostępne przy składaniu zamówienia i wyborze ustawień domyślnych |
| `GET /api/v1/admin/payment-methods` | administrator | `payment_methods:read` | Pełna konfiguracja (aktywne i nieaktywne), łącznie z `adapter`, `additionalPrice`, `currency`, `statusOn*` i kanałami sprzedaży |
| `GET /api/v1/admin/payment-methods/adapters` | administrator | `payment_methods:read` | Zarejestrowane klucze adapterów, do listy wyboru w panelu |
| `GET /api/v1/admin/payment-methods/currencies` | administrator | `payment_methods:read` | Kody aktywnych walut do wyboru dla dopłaty, w formacie `{ data: [{ code }] }`; bez dodatkowego uprawnienia do walut |
| `GET /api/v1/admin/payment-methods/sales-channels` | administrator | `payment_methods:read` | Kanały sprzedaży, do których można przypisać metodę — `{ id, code, name, active }` dla każdego kanału, także nieaktywnych |
| `GET /api/v1/admin/order-statuses` | administrator | `payment_methods:read` **albo** `delivery_methods:read` | Statusy zamówienia skonfigurowane w sklepie, do list wyboru `statusOn*`: `{ data: [{ code, name, defaultName, isTerminal }] }` w kolejności cyklu życia, a `name` zawiera każdy język, w którym sklep nazwał status. `503 ORDER_STATUSES_UNAVAILABLE`, gdy nie można ich odczytać |
| `PUT /api/v1/admin/payment-methods/:code` | administrator | `payment_methods:write` | Utworzenie lub aktualizacja według kodu; dodatnie `additionalPrice` wymaga `currency` w tym samym żądaniu. `adapter` domyślnie przyjmuje wartość `kind`, a `statusOn*` jest sprawdzane względem statusów zamówienia skonfigurowanych w sklepie — zobacz [Statusy zamówienia](#order-statuses) |
| `PATCH /api/v1/admin/payment-methods/:id/status` | administrator | `payment_methods:write` | Wyłącznie dostępność — jedyna zmiana, do której odsyłają cztery ekrany bramek płatności |
| `DELETE /api/v1/admin/payment-methods/:id` | administrator | `payment_methods:write` | Usunięcie — zablokowane odpowiedzią `409 PAYMENT_METHOD_IN_USE` (`details`: `paymentMethodId`, `paymentMethodCode`, `paymentCount`), gdy metoda jest używana przez płatność `Payment`, oraz odpowiedzią `409 PAYMENT_METHOD_USAGE_UNKNOWN` (`details`: `paymentMethodId`, `module: "payments"`), gdy moduł `payments` jest wyłączony; zamiast tego ustaw `inactive`. Do zgłoszenia #635 obie były odpowiedzią `409 VALIDATION_FAILED` |

## Encje

`PaymentMethod` — `code`, `kind`, **`adapter`** (klucz w rejestrze), `name` domyślne i dla
poszczególnych języków, `status`, **`additionalPrice`** (stała dopłata, kwota brutto, w której VAT zależy od
towarów), **`currency`** (waluta dopłaty lub `null` w przypadku metody bez dopłaty) oraz
trzy odwołania do statusów zamówienia: **`statusOnPending` / `statusOnSuccess` / `statusOnFailure`**.
Przypisanie do kanałów sprzedaży przez `sales_channel_payment_methods`; dostępność dla organizacji
przez `organization_payment_methods`.

## Statusy zamówienia {#order-statuses}

Trzy listy wyboru statusu zamówienia podają statusy skonfigurowane dla zamówień w tym sklepie,
w kolejności cyklu życia zamówienia i pod nazwami, jakie sklep nadał im w języku panelu — także
statusy dodane przez sklep. Formularz mówi to jednym zdaniem: stan magazynowy, kredyt kupiecki i
termin na odstąpienie od umowy zależą od statusów wysłania, zakończenia i anulowania, więc własny
status ich nie uruchamia.

- **Zapis sprawdza względem tej listy to, co zmienia.** Status wysłany i różny od zapisanego oraz
  każdy status, z którym powstaje nowa metoda — także domyślne `new` / `paid` / `on_hold` — musi
  być statusem sklepu; w przeciwnym razie zapis zostaje odrzucony odpowiedzią
  `422 VALIDATION_FAILED`, `details` wskazuje pole (`statusOnPending`, `statusOnSuccess` lub
  `statusOnFailure`), a odrzucony status domyślny jest nazwany domyślnym. Komunikat jest w języku
  czytającego.
- **Usunięty status pozostaje widoczny i niczego więcej nie blokuje.** Metoda, która zapisała
  status usunięty później przez sklep, pokazuje na tej liście *Usunięty status (`code`)* z
  ostrzeżeniem pod polem, a lista metod oznacza ją etykietą *Używa usuniętego statusu zamówienia*.
  Zapis, który odsyła ten status bez zmian albo nie wysyła żadnego, nie jest z jego powodu
  odrzucany — zmiana nazwy czy wyłączenie metody przechodzi — ale płatność nie przeniesie
  zamówienia do tego statusu, dopóki nie wybierzesz innego.
- **Status oczekiwania na płatność nie może być końcowy.** Status końcowy (*Anulowane*,
  *Zakończone* lub własny status sklepu, z którego nie wychodzi żadne przejście) ustawiany na nowo
  jako `statusOnPending` zostaje odrzucony odpowiedzią `422 VALIDATION_FAILED`: zamówienie złożone
  z tą metodą zaczęłoby się w nim i pominęło to, co dzieje się po drodze. Metoda, która już go ma,
  zachowuje go, z ostrzeżeniem pod listą wyboru i oznaczeniem *Oczekująca płatność kończy
  zamówienie* na liście.
- **Metoda zainstalowana przez adapter zachowuje statusy wskazane przez adapter.** Krok instalacji
  modułu płatności zapisuje swoją metodę bez tego sprawdzenia — przy instalacji nie ma kogo zapytać
  o statusy sklepu — i nigdy nie zamienia statusu na inny; status, którego sklep nie ma, lista
  oznacza jak wyżej.
- **Płatność, która nie może przenieść zamówienia, zostawia notatkę.** Gdy zostanie zarejestrowana
  płatność, a zamówienia nie da się przenieść do statusu wskazanego przez metodę — bo status już
  nie istnieje albo cykl życia zamówienia nie prowadzi do niego z bieżącego statusu — zamówienie
  pozostaje w swoim statusie, a w jego historii pojawia się wewnętrzna notatka z wyjaśnieniem.
  Notatka powstaje raz dla danego zamówienia, statusu metody i statusu wyjściowego; nie powstaje,
  gdy zamówienie jest już dalej niż ten status. Kupujący nigdy jej nie widzi i nie jest o niej
  wysyłany żaden e-mail.
- **Gdy statusów nie można odczytać**, `GET /api/v1/admin/order-statuses` odpowiada
  `503 ORDER_STATUSES_UNAVAILABLE`, listy wyboru są wyłączone i pokazują zapisane kody bez zmian,
  a zapis, który nie zmienia żadnego statusu, nadal przechodzi. Zapis wysyłający zmieniony status
  zostaje odrzucony tym samym kodem z `details.code: "change_status"`.

## Konfiguracja dopłaty {#surcharge-configuration}

`additionalPrice` musi być liczbą skończoną, nieujemną i mieć najwyżej dwa miejsca po przecinku.
Dla dodatniej kwoty podaj skonfigurowany trzyliterowy kod `currency` zapisany wielkimi literami, np.
`"additionalPrice": 10.25, "currency": "PLN"`. Kwota jest wyrażona w tej walucie; nie jest
przeliczana ani traktowana jako kwota w walucie zamówienia. Dla zera pomiń `currency` lub
podaj `null`. Pominięcie obu pól przy aktualizacji zachowuje obie dotychczasowe wartości.
Ustawienie kwoty na zero usuwa walutę dopłaty. Nadmierna liczba miejsc po przecinku skutkuje
odpowiedzią `400 AMOUNT_PRECISION_EXCEEDED`, a nieprawidłowe połączenie kwoty i waluty —
`400 VALIDATION_FAILED`. Nieznana waluta również jest odrzucana. Przy aktualizacji
zmiana samej waluty jest sprawdzana względem zapisanej kwoty. Zapisana nieaktywna
waluta nadal należy do konfiguracji i może zostać zachowana przy aktualizacji,
choć nie ma jej na liście wyboru walut.

`PaymentMethodSeedApi.ensureMethodForAdapter` przyjmuje tę samą parę przy tworzeniu metody:
do dodatniego `additionalPrice` (w tym interfejsie kwota jest ciągiem znaków) dodaj `currency`.
Dotychczasowe wywołania API i kodu tworzącego dane początkowe mogą nadal pomijać `currency`, jeśli
przy tworzeniu nie podają kwoty albo podają zero. Odpowiedzi publicznego `GET`, administracyjnego
`GET` i administracyjnego zapisu zawierają `additionalPrice` i `currency`. Dla metody bez dopłaty
`currency` ma wartość `null`.

Na ekranie `/payment-methods` wybór waluty jest wymagany tylko przy dodatniej dopłacie. Jeśli
nie uda się wczytać listy walut, operator może ponowić próbę w edytorze. Lista metod oraz
tworzenie i edycja metod bez dopłaty nadal działają.

## Zgodność katalogu metod i koszyka {#catalogue-and-checkout-compatibility}

Katalog uwzględnia status aktywności, przypisania do rozpoznanego kanału sprzedaży, listę metod
dozwolonych dla organizacji (lub dla zweryfikowanego płatnika powiązanego), dostępność
zarejestrowanego adaptera oraz `validateUseOnStorefront`. Zgodność waluty dodatkowo zawęża wyniki:

- **Składanie zamówienia** korzysta z `GET /api/v1/payment-methods`. Przekaż sesję
  kupującego dla ograniczeń organizacji i płatnika oraz kanał sprzedaży dla jego domyślnej waluty.
  Metody z dopłatą muszą odpowiadać tej walucie, także przy koszyku pochodzącym z oferty lub
  zawierającym nieaktualne ceny. Metody bez dopłaty pozostają niezależne od waluty. Podgląd
  i złożenie zamówienia odrzucają koszyk z cenami w innej walucie.
- **Preferencje** korzystają z tego samego katalogu `GET /api/v1/payment-methods` z sesją
  kupującego i kanałem. Lista opiera się na domyślnej walucie rozpoznanego kanału niezależnie od
  bieżącego koszyka. Pozostałe ograniczenia nadal działają. Zapis innych zmian nie usuwa
  niedostępnej zapisanej metody, chyba że użytkownik wyraźnie ją wyczyści lub wybierze inną.
  Ten katalog nie rozstrzyga, czy zapisana metoda będzie dostępna przy składaniu zamówienia.

Podgląd i składanie zamówienia również sprawdzają zgodność dopłaty z domyślną walutą kanału.
Niezgodna dopłata skutkuje odpowiedzią `409 ORDER_CURRENCY_MISMATCH`, zanim złożenie zamówienia
wywoła skutki finansowe. W przypadku płatności odpowiedź zawiera dodatkowo
`details.code: "payment_surcharge_currency_mismatch"` obok dotychczasowych pól `orderCurrency`,
`lineCurrencies` (diagnostyczny stan koszyka), `paymentCurrency` i `methodType`. `orderCurrency`
oznacza domyślną walutę kanału. Odpowiedź
dla niezgodnej waluty dostawy pozostaje bez zmian. Przy składaniu zamówienia odśwież dostępne
metody i wybierz zgodną metodę płatności; odmowę dotyczącą dostawy obsłuż oddzielnie.

## Mechanizm adapterów

Działanie metody płatności zapewnia **`PaymentAdapter`** zarejestrowany w `PaymentAdapterRegistry`.
Platforma rozpoznaje moduł jako dostawcę metody płatności **wtedy i tylko wtedy, gdy rejestruje
adapter** — nie ma innego warunku. Wbudowane adaptery `bank_transfer`, `pickup`, `credit_limit` i
`gateway` to implementacje wzorcowe (`packages/modules/payments/src/backend/adapters/built-in-adapters.ts`).

### Kontrakt

`PaymentAdapter` (z `@endora-commerce/contracts`) zawiera:

- `adapterKey` — stały identyfikator; odpowiada `payment_methods.adapter`.
- `type` — jedno z `bank_transfer | pickup | credit_limit | gateway`.
- `validateUseOnStorefront` / `validateUseOnAdmin` / `validateUseInApi` — dodatkowe warunki
  dostępności dla poszczególnych miejsc; zwracaj stałe `true`, gdy nie ma ograniczeń.
- `onStorefrontOrderCreated` — wywoływane przy **`storefront_order_created`**; zwraca
  `StartPaymentResult` (`awaiting_transfer | redirect | none`).
- `onReceivePayment` — przekłada powiadomienie zwrotne **`receive_payment`** na wynik
  `PaymentOutcome` (sukces albo porażka).
- `takesAmountDue?` — opcjonalne; adapter pobiera od kupującego dokładnie przekazaną kwotę `amount`.
  Zob. [Zapłata reszty za zamówienie](#taking-the-rest).
- `renderers?` — opcjonalne klucze szablonów `{ storefront?, admin?, email? }`; brak ⇒ używany jest
  szablon domyślny platformy.

### Cykl życia

1. **`storefront_order_created`** — `order-service.placeOrder` tworzy zamówienie w statusie
   `statusOnPending` metody, dolicza `additionalPrice` do wartości zamówienia, zamyka koszyk, otwiera
   oczekującą płatność `Payment` i wywołuje `adapter.onStorefrontOrderCreated`. Koszyk jest
   porównywany i blokowany przed tym wywołaniem, więc zmieniony koszyk nigdy nie dociera do adaptera,
   a z dwóch zamówień z jednego koszyka dociera najwyżej jedno. Zamówienie **nie jest jeszcze
   zatwierdzone** w bazie: adapter dostawy, rezerwacja kredytu, proforma, zaczep `beforeCommit` albo
   samo zatwierdzenie mogą się jeszcze nie udać. Takie zamówienie nigdy nie istniało, a kolejna próba
   kupującego wywoła adapter ponownie z nowym `orderId`. Na odpowiedź adaptera czeka się przy
   zablokowanym koszyku, więc wywołanie dostawcy powinno mieć limit czasu.
2. **`receive_payment`** — `POST /api/v1/payments/receive` odnajduje płatność `Payment` (po
   `paymentId` albo `orderId + externalReference`), zapisuje wynik i przestawia status zamówienia
   przez `statusOnSuccess` / `statusOnFailure`. Działa idempotentnie: ponowny sukces niczego nie
   zmienia; porażka po końcowym stanie `paid` jest odrzucana. Nieudaną płatność ponawia się przez
   `POST /api/v1/admin/orders/:id/payments/retry`, co otwiera nową płatność `Payment`
   (`attemptNo + 1`), a wcześniejsze próby pozostają bez zmian.

`Payment.status` (stan procesu płatności: `awaiting_payment → paid | failed`, a także `deferred` dla
limitu kredytowego) jest **niezależny** od przekładania na statusy zamówienia. `statusOn*` odwołują
się do *statusów zamówienia* skonfigurowanych w module zamówień, odczytywanych przez
`OrderReadPort.listStatusDefinitions()`.

### Jak zbudować własny moduł metody płatności

1. Utwórz pakiet modułu (`packages/modules/<your_module>/`) z plikiem `src/manifest.ts`
   deklarującym `dependencies: ['payment_methods']`, a następnie uruchom
   `pnpm --filter backend run composer:generate`, aby wygenerowany rejestr manifestów go uwzględnił.
2. Zaimplementuj `PaymentAdapter`: ustaw `adapterKey`, `type`, trzy funkcje `validateUse*` (zwracaj
   `true`, gdy nie ma ograniczeń), `onStorefrontOrderCreated` (zwracaj `redirect` /
   `awaiting_transfer` / `none`) oraz `onReceivePayment` (przełóż powiadomienie od operatora
   płatności na `success` / `failure`).
3. Dodaj adapter w **hooku startowym** modułu, podając moduł jako właściciela:

   ```ts
   import { paymentAdapterRegistry } from '.../payment_methods/services/registry-singleton.js';

   ctx.onBoot(() => {
     paymentAdapterRegistry.register(myAdapter, 'my_module');
   });
   ```

   Identyfikator właściciela to nie ozdobnik: rejestr pomija adapter, którego moduł nie jest
   faktycznie obecny, więc bramka wyłączona przez operatora przestaje być oferowana w checkoucie bez
   wyrejestrowywania. Hooki startowe wykonują się niezależnie od stanu modułu — na pytanie o
   obecność odpowiada *przeglądanie wpisów*, a nie rejestracja.
4. Wiersze metod dostarcz jako **migrację** należącą do modułu. Kody, rodzaje i domyślne nazwy są
   stałe w czasie kompilacji, więc to statyczne dane słownikowe, a nie uzgadnianie przy każdym
   starcie: `insert … on conflict (code) do nothing`, z wartością `inactive`, aby operator świadomie
   je włączył. Dokładnie tak robią cztery wbudowane bramki
   (`stripe/migrations/…_stripe_seed_payment_methods.ts`).
   `PaymentMethodReconciler.ensureMethodForAdapter` pozostaje dostępny w `installHook` dla modułu,
   który musi utworzyć wiersz w kodzie; jest idempotentny, nigdy nie nadpisuje zmian administratora i
   nie zmienia przypisań do kanałów sprzedaży.
5. (Opcjonalnie) zarejestruj szablony dla storefrontu, panelu i e-maili pod kluczami, które deklaruje
   adapter; w przeciwnym razie użyte zostaną szablony domyślne.
6. Włącz moduł → na `/payment-methods` pojawia się konfigurowalna metoda płatności. Zmiany w rdzeniu
   nie są potrzebne.

### Zapłata reszty za zamówienie {#taking-the-rest}

Zwrot nieopłaconego zamówienia obniża kwotę do zapłaty, więc `amount` w `onStorefrontOrderCreated`
może być mniejsze niż suma zamówienia. Zadeklaruj `takesAmountDue: true`, gdy dostawca żąda wtedy od
kupującego dokładnie `amount`. Jeśli wysyłasz pozycje zamówienia, a ich suma nie równa się `amount`,
wyślij zamiast nich jedną pozycję na kwotę `amount`. Każdą płatność zgłaszaj z otrzymanym
`paymentId`: takie zamówienie ma próby na różne kwoty, a zgłoszenie z nieznaną referencją i bez
`paymentId` jest przypisywane do najnowszej. Bez tej deklaracji sklep nie pozwala zapłacić
reszty online.

Zanim ją dodasz, sprawdź:

1. Złóż zamówienie z dwiema pozycjami i nie płać za nie.
2. Zwróć jedną z pozycji i rozlicz zwrot jako zwrot środków z opcją
   *Nic nie jest wypłacane, a kwota do zapłaty maleje*.
3. Na stronie zamówienia w sklepie naciśnij *Zapłać*.
4. Porównaj kwotę na stronie dostawcy i w wysłanym żądaniu z kwotą *Pozostało do zapłaty* na
   zamówieniu. Obie muszą być równe.
5. Zapłać i sprawdź, czy zgłoszenie zawiera `paymentId` tej próby. Zamówienie jest oznaczone jako opłacone, a klientowi nic się nie należy.

`paymentAdapterRegistry` to **singleton procesu** (`registry-singleton.ts`): jedna tabela adapterów
na proces, niezależnie od tego, ile razy platforma jest składana, podłączona do sprawdzania
dostępności, panelu administracyjnego i składania zamówień. Każdy wpis zapisuje moduł, który go
dodał, a każdy odczyt przeznaczony dla kupującego (`get`, `resolve`, `list`) pomija wpis, którego
właściciela nie ma. Odczyty dla panelu (`entry`, `ownerOf`, `isRegistered`, `listAll`) celowo tego
nie robią: wyłączenie modułu to nie jego odinstalowanie, więc ekran `/payment-methods` zachowuje
wiersz i pokazuje, dlaczego metoda jest niedostępna.

## Kanały sprzedaży

Każda metoda płatności jest dostępna w tych kanałach sprzedaży, które wybierze dla niej
operator. Na ekranie `/payment-methods` formularz ma pole **Kanały sprzedaży**, a lista pokazuje kanały
każdej metody.

**Przypisanie jest ograniczeniem, a metoda bez przypisania jest dostępna w każdym kanale.**
Metoda przypisana do jednego lub kilku kanałów jest dostępna dokładnie w nich. Metoda
nieprzypisana do żadnego kanału — *Wszystkie kanały* w formularzu — jest dostępna w każdym kanale,
także w kanałach utworzonych później. To celowo inna reguła niż dla produktów, gdzie produkt bez
kanału nie jest opublikowany nigdzie: metody płatności istnieją bez przypisania w zwykłych
sytuacjach, więc potraktowanie „żadnego” jako „nigdzie” odebrałoby istniejącym sklepom metody
dostępne przy składaniu zamówienia. Stan metody, której nikt nie przypisał ręcznie:

- Moduł dostarczający własną metodę tworzy ją podczas instalacji modułu i nie przypisuje jej do
  **żadnego** kanału, więc jest dostępna w każdym kanale — niezależnie od tego, kiedy moduł
  zostanie zainstalowany: w nowej instancji czy w działającej od lat. Wydania sprzed tej reguły
  działały inaczej: metoda była przypisywana do kanału domyślnego, jeśli ten kanał istniał w
  chwili instalacji, a istnieje on w każdej instancji uruchomionej przynajmniej raz. Metody
  utworzone wtedy zachowują to przypisanie.
- Dane demonstracyjne nie przypisują żadnego kanału.
- Metoda utworzona przez API bez `salesChannelIds` zostaje przypisana do kanału domyślnego;
  metoda utworzona w formularzu panelu bez zaznaczenia kanału nie jest przypisana do żadnego.

Przypisanie jest egzekwowane tam, gdzie spotyka je kupujący:

- `GET /api/v1/payment-methods` zwraca tylko metody dostępne w kanale sprzedaży rozpoznanym dla żądania
  (`X-Sales-Channel`, `?salesChannel=`, mapa hostów, a w ostatniej kolejności kanał domyślny).
  Sklep musi więc wskazać swój kanał przy tym odczycie: referencyjny sklep przekazuje
  `X-Sales-Channel`, a sklep utworzony z wcześniejszego wydania wymaga tej samej zmiany w
  `lib/api/methods.ts` — w przeciwnym razie otrzyma metody kanału domyślnego.
- Złożenie zamówienia i podgląd jego sumy odrzucają metodę, która nie jest dostępna w kanale
  sprzedaży zamówienia, odpowiedzią `400 ORDER_PAYMENT_METHOD_UNAVAILABLE` z
  `details.code = "payment_method_not_in_sales_channel"`. Dotyczy to zakupu w sklepie, zakupu
  jednym kliknięciem, zamówienia tworzonego przez administratora w imieniu klienta (kanał wybrany
  dla zamówienia) oraz zamówienia złożonego kluczem API (kanał klucza). Formularz tworzenia
  zamówienia w panelu zawęża listy metod do wybranego kanału.

Pole `salesChannelIds` w `PUT /api/v1/admin/payment-methods/:code` ma trzy znaczenia:

| `salesChannelIds` | Skutek |
| --- | --- |
| pominięte | Aktualizacja nie zmienia przypisania. **Nowa** metoda zostaje przypisana tylko do kanału domyślnego. |
| `[]` | Wszystkie przypisania są usuwane: metoda jest dostępna w każdym kanale. |
| jeden lub więcej identyfikatorów | Metoda jest dostępna dokładnie w tych kanałach. |

Formularz w panelu zawsze wysyła to pole, więc metoda utworzona w nim bez zaznaczenia żadnego
kanału jest dostępna w każdym kanale. Jeśli formularz nie może wczytać listy kanałów sprzedaży,
informuje o tym i nie wysyła pola, a zapis pozostawia przypisanie bez zmian.

Poza tym nadal obowiązuje reguła co najmniej jednego kanału: usunięcie **ostatniego** kanału metody
od strony kanału sprzedaży jest odrzucane, a usunięcie kanału sprzedaży, który jest jedynym
kanałem metody, jest odrzucane albo przepina metodę do kanału domyślnego. Przypisanie nie znika
więc jako skutek uboczny innej operacji: metoda jest dostępna wszędzie tylko dlatego, że zapisano
ją bez wybranego kanału albo utworzono bez przypisania, jak opisano wyżej. Zapis wskazujący kanał
sprzedaży, który nie istnieje, jest odrzucany odpowiedzią `400 VALIDATION_FAILED`, zanim cokolwiek
zostanie zapisane. Jeśli przypisanie kanałów **nowej** metody mimo to się nie powiedzie,
utworzenie jest wycofywane: metoda zostaje usunięta — bez pytania modułu `payments`, bo do metody
utworzonej w tym samym żądaniu nic nie może się odwoływać, więc działa to także przy wyłączonym
`payments` — a żądanie kończy się błędem. Gdyby samo usunięcie się nie powiodło, metoda pozostaje
**nieaktywna**, a nie aktywna bez kanału, więc w najgorszym razie po prostu nie jest oferowana.

**Aktualizacja instancji z więcej niż jednym kanałem sprzedaży: przejrzyj każdą metodę.**
Dotychczas sklep pokazywał każdą aktywną metodę w każdym kanale i pomijał przypisanie. Kolumna
**Kanały sprzedaży** na ekranie `/payment-methods` pokazuje obecny stan każdej metody:

- przypisana **tylko do kanału domyślnego**, a więc niedostępna przy składaniu zamówienia w
  pozostałych kanałach, dopóki tego nie zmienisz — każda metoda utworzona dotąd w panelu oraz
  każda metoda utworzona przez moduł **we wcześniejszym wydaniu** w instancji, która była już
  uruchomiona. Nic nie poszerza ich automatycznie: takiego wpisu nie da się odróżnić od metody
  ograniczonej celowo;
- nieprzypisana **do żadnego kanału**, a więc dostępna wszędzie — każda metoda tworzona przez
  moduł od tego wydania, metody utworzone przez moduł we wcześniejszym wydaniu podczas pierwszej
  konfiguracji instancji oraz metody z danych demonstracyjnych.

Otwórz każdą metodę i wybierz jej kanały albo odznacz wszystkie, aby była dostępna wszędzie. W
instancji z jednym kanałem sprzedaży nic się nie zmienia.

Przypisania są przechowywane w tabeli `sales_channel_payment_methods` i są odczytywane oraz zapisywane wyłącznie przez
usługę przypisań kanałów sprzedaży platformy.

## Dostępność dla organizacji

`organization_payment_methods` to **lista dozwolonych**: pusta ⇒ oferowane są wszystkie aktywne
metody; niepusta ⇒ tylko wymienione. Służy do ograniczania metod, z których może korzystać dana
organizacja. Zarządza nią usługa ograniczeń modułu organizacji i odpowiedni ekran w panelu.

## Metody dla płatnika powiązanego {#methods-for-a-related-payer}

`GET /api/v1/payment-methods?payerOrganizationId=` wyświetla metody dla zamówienia opłacanego przez
płatnika powiązanego (moduł *Related payers*): port zasad modułu najpierw potwierdza, że kupujący może
użyć tego płatnika, a potem obowiązuje lista dozwolonych **płatnika** zamiast listy kupującego. Gdy
moduł jest wyłączony, żądanie wskazujące płatnika odpowiada `503 MODULE_DISABLED`; pozostałe listy
metod działają bez zmian.
