---
title: Płatności
description: Obsługa sterowników płatności i zdarzenia rozliczeń
---

# Płatności (`payments`)

Obsługa sterowników płatności i zdarzenia rozliczeń. Moduł jest właścicielem rekordu `Payment`
i czterech wbudowanych adapterów płatności (`src/backend/adapters/built-in-adapters.ts`), które
przekazuje do `paymentAdapterRegistry` modułu `payment_methods`; adaptery poszczególnych dostawców
znajdują się w osobnych modułach bramek płatności.

## Sterowniki

| Klucz adaptera | Zachowanie |
| --- | --- |
| `bank_transfer` | Zwraca `NextAction.kind='awaiting_transfer'` z referencją `ORDER-…`; rozliczenie następuje poza systemem, gdy operator oznaczy zamówienie jako opłacone |
| `pickup` | `NextAction.kind='none'` przy płatności przy odbiorze |
| `credit_limit` | `NextAction.kind='none'`; samą rezerwację wykonuje moduł `orders` (`order-service.ts#placeOrder()` wywołuje `CreditLimitService.reserve` modułu `credit_limits`) w transakcji składania zamówienia |
| `gateway` | Zaślepka zwracająca `NextAction.kind='none'`; moduł bramki płatności rejestruje własny adapter, który zwraca przekierowanie |

## API publiczne

Pięć tras administracyjnych, chronionych własnymi kodami uprawnień modułu:

| Metoda i ścieżka | Uprawnienie | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/admin/orders/:id/payments` | `payments:read` | Pełna historia płatności jednego zamówienia, łącznie z danymi od operatora płatności dla każdej próby |
| `POST /api/v1/admin/orders/:id/payments/retry` | `payments:write` | Otwiera kolejną próbę płatności (`Payment`) dla zamówienia |
| `POST /api/v1/admin/orders/:id/payments/:paymentId/refund-anomalies/:anomalyId/check` | `payments:write` | Oznacza [zwrot do sprawdzenia](#refund-anomalies) jako sprawdzony |
| `POST /api/v1/admin/orders/:id/payments/:paymentId/close` | `payments:write` | Zamyka próbę, która nie ma jeszcze wyniku |
| `POST /api/v1/payments/receive` | `payments:write` | Przyjęcie rozliczenia `receive_payment`: zgłasza, że płatność się udała albo nie |

Podział na dwa kody jest celowy. Odczyt historii płatności zamówienia to praca działu obsługi
klienta i finansów; otwarcie kolejnej próby i zgłoszenie rozliczenia to operacje na pieniądzach, a
organizacja operatora rozdziela te role. Dla przyjęcia rozliczenia nie ma trzeciego kodu, choć to
najbardziej ryzykowna z trzech tras, bo jest to trasa przejściowa, która zostanie zastąpiona
podpisanym uwierzytelnianiem webhooków od operatorów płatności — zobacz uzasadnienie w
`manifest.ts`.

Zanim `payments` zadeklarował własne kody, wszystkie trzy trasy chronione były przez
`catalog:read` i `catalog:write`, więc operator, który mógł edytować produkt, mógł też czytać dane
od operatora płatności dla każdej płatności i oznaczać dowolną płatność jako rozliczoną. **Po
aktualizacji rola, która odczytywała dane płatności dzięki `catalog:read`, musi jawnie dostać
`payments:read` na `/admin-roles`** — nie ma migracji, bo przyznanie `payments:read` każdemu, kto ma
`catalog:read`, odtworzyłoby dokładnie te nadmierne uprawnienia, które ta zmiana usuwa.

Treść żądania przyjęcia rozliczenia ogranicza `providerDetails` do płaskiej mapy wartości prostych
(`operatorProviderDetailsSchema`): kolumna jest zapisywana dosłownie i zwracana w całości, więc to,
co operator może w niej zapisać, ogranicza nasz schemat, a nie treść przesłana przez wywołującego.
Integracje bramek płatności budują te dane w kodzie i to ograniczenie ich nie dotyczy.

Poza tymi trasami zamówienia wywołują adaptery przez `order-service.ts#placeOrder()`, a
zmiany statusu płatności w panelu administracyjnym przechodzą przez
`/api/v1/admin/orders/:id/payment-status`, którego właścicielem jest `orders`.

Ponowienie płatności przez kupującego (`POST /api/v1/orders/:orderId/payments/retry`) to trasa
klienta i jest autoryzowane przez `requireCustomer`, a nie przez uprawnienie.

### Zapłata reszty po zwrocie {#paying-the-rest}

Zwrot nieopłaconego zamówienia obniża kwotę do zapłaty. Nowa próba płatności obejmuje wtedy tę
kwotę, u kupującego i u operatora. Sklep pokazuje ją na przycisku (*Zapłać 120,00 zł*), a pole
`restPayableOnline` w odpowiedzi zamówienia dla kupującego mówi, czy przycisk jest dostępny.
Potrzebne są wszystkie te warunki:

- zamówienie *oczekuje na płatność* albo płatność się *nie powiodła*, a złożyło je konto, które pyta;
- zamówienie nie jest anulowane. Żaden inny status nie przeszkadza, także *Zakończone* i dodany przez Ciebie
  status końcowy, bo towar zwraca się dopiero wtedy;
- adapter bramki deklaruje `takesAmountDue` (zob. [Metody
  płatności](payment_methods.md#taking-the-rest));
- dostawca nie zgłosił dla zamówienia pieniędzy, których nie zaksięgowano. Taką wpłatę najpierw
  sprawdź u dostawcy: może pochodzić od klienta.

W pozostałych przypadkach ponowienie zwraca `409 PAYMENT_AMOUNT_LOWERED`, a sklep prosi klienta o
kontakt z Tobą. Gdy nie ma już nic do zapłaty, zwraca `409 PAYMENT_NOT_DUE`.

Kwota jest odczytywana ponownie przy zablokowanym zamówieniu, więc zwrot rozliczony w tej samej
chwili też się liczy. Żądanie może zawierać `shownAmount`, czyli kwotę z przycisku. Gdy do zapłaty
jest więcej albo kwota zmieniła się w inny sposób, który trzeba sprawdzić, odpowiedzią jest
`409 PAYMENT_AMOUNT_CHANGED`, a płatność się nie rozpoczyna.

Otwartą próbę na inną kwotę zamyka naciśnięcie przycisku przez kupującego, tak samo jak robi to
operator, a dziennik audytu wskazuje kupującego. Platforma nie może wycofać strony, którą bramka już
otworzyła, więc klient może tam jeszcze zapłacić. Taka płatność jest zapisywana, a zamówienie mówi,
ile należy się klientowi. Ponowienie przez operatora nigdy samo nie zamyka próby: prosi, aby najpierw ją zamknąć.

### Powrót do rozpoczętej płatności

Dopóki próba jest otwarta, ponowienie przez kupującego niczego nie rozpoczyna w bramce. Zwraca
`opened: false` i stronę, na której próba się rozpoczęła (`nextAction.kind = 'redirect'`), więc
kupujący, który zamknął stronę bramki, może dokończyć płatność. Platforma zachowuje adres zwrócony
przez adapter, przy składaniu zamówienia i przy ponowieniu, a usuwa go, gdy próba zostanie opłacona
albo się nie powiedzie lub gdy zamówienie się zakończy. O tym, jak długo działa strona bramki,
decyduje bramka.

- Adres dostaje tylko kupujący, który może rozpocząć nową próbę, po tych samych sprawdzeniach. Nie
  ma go w odpowiedziach panelu, zdarzeniach, dzienniku audytu ani logach.
- Gdy zwrot obniżył kwotę do zapłaty, kupujący nie wraca na stronę, która żąda pierwotnej kwoty:
  zob. wyżej.
- `nextAction.kind = 'none'` przy `opened: false` oznacza, że adres nie jest znany: próbę rozpoczęto
  przed tym wydaniem, rozpoczął ją operator albo adapter nie zwraca adresu. Sklep prosi wtedy
  kupującego o dokończenie płatności na otwartej jeszcze stronie albo o kontakt.

### Zamknięcie próby, która pozostaje otwarta {#closing-an-attempt}

Strona bramki może przestać działać, choć próba jest nadal otwarta. Operator z uprawnieniem
`payments:write` zamyka taką próbę na karcie **Płatności i faktury** zamówienia, a następna próba klienta
rozpoczyna nową płatność. Przycisk ma tylko próba płatności przez bramkę.

- Bramka nie dostaje o tym informacji. Klient może jeszcze dokończyć płatność na jej stronie, a
  platforma ją wtedy zapisze: próba dostaje status `paid`, zamówienie również.
- Zamówienie zachowuje swój status płatności, a klient nie dostaje e-maila. Odmowa zgłoszona po
  zamknięciu zostaje zapisana przy próbie i nie zmienia niczego więcej.
- Zamknięcie próby, która ma już wynik, jest odrzucane z kodem `PAYMENT_ATTEMPT_ENDED`, a próby
  metody bez bramki z kodem `PAYMENT_ATTEMPT_NOT_AT_GATEWAY`.
- Dziennik audytu zapisuje zamknięcie przy zamówieniu (`order.payment_attempt.close`).

### Gdy zamówienie zostanie opłacone dwa razy {#paid-twice}

Płatność zgłoszona dla zamówienia, które było już opłacone, zostaje zapisana przy swojej próbie.
Każda osoba, której rola ma uprawnienie `payments:write`, dostaje jeden wpis w powiadomieniach panelu
o każdej takiej płatności. Wpis mówi, o który przypadek chodzi: pieniądze trzyma inna płatność
zamówienia, zamówienie wcześniej anulowano albo zwrócono, albo operator oznaczył je ręcznie jako
opłacone. Jedna płatność zgłoszona dwa razy nie daje żadnego wpisu.

Odmowa, którą bramka zgłosi dla płatności już zwróconej, w części albo w całości, jest zapisywana
przy próbie i potwierdzana bramce. Nic innego nie zmienia.

Dopóki z płatności zamówienia wpłynęło więcej, niż ono kosztuje, karty **Płatności i faktury** i **Przegląd**
mówią, ile wpłynęło, ile było do zapłaty i ile należy się klientowi. Znika to na dwa sposoby:

- Zwracasz nadmiarową płatność w bramce. Zamówienie pozostaje opłacone, bo pieniądze z drugiej
  płatności nadal na nim są. Gdy jest ich mniej, niż zamówienie kosztuje, zostaje ono w takim stanie
  jak po częściowym zwrocie. Zwrócone, i wstrzymane do sprawdzenia, staje się dopiero wtedy, gdy nie
  zostały na nim żadne pieniądze.
- Oddajesz pieniądze inaczej i zapisujesz to na karcie **Przegląd**, pod statusem zamówienia
  (`orders:write`). Faktura liczy zapisany zwrot jako oddane pieniądze.

Kwota, którą odjął od zamówienia rozliczony zwrot towaru, jest podana osobno, więc każda pada raz;
zapis pokrywa ją w pierwszej kolejności. Gdy płatność wpłynie po zwrocie pieniędzy za zamówienie albo po jego anulowaniu, karty
mówią, ile od tego czasu wpłynęło i ile należy się klientowi. Zamówienie, które operator oznaczył
ręcznie jako opłacone, ma jedną płatność, więc o drugiej mówi tylko powiadomienie. Gdy moduł `admin_notifications` jest
wyłączony, mówią o tym tylko te dwie karty.

## Odmowy

Ponowienie albo rozliczenie, którego nie pozwala stan samej płatności, ma własny kod i zdanie po
angielsku i po polsku, czytane w języku operatora (przy ponowieniu przez kupującego — w języku
kupującego). Do zgłoszenia #630 były to odpowiedzi `409 VALIDATION_FAILED`; status się nie zmienił.

| Kod | Status | Kiedy | `details` |
| --- | --- | --- | --- |
| `PAYMENT_ALREADY_PAID` | `409` | ponowienie płatności opłaconego zamówienia (`code` `retry`) albo `POST /api/v1/payments/receive` z `outcome: "failure"` dla opłaconej płatności (`code` `mark_failed`; status nie jest obniżany) | `orderId`, `paymentId`, `status` |
| `PAYMENT_ATTEMPT_ENDED` | `409` | operator zamyka próbę, która jest już opłacona, nieudana albo zwrócona | `orderId`, `paymentId`, `status` |
| `PAYMENT_ATTEMPT_NOT_AT_GATEWAY` | `409` | operator zamyka próbę metody bez bramki, na przykład przelewu | `orderId`, `paymentId` |
| `PAYMENT_REFUNDED` | `409` | ponowienie płatności zwróconej w całości lub w części | `orderId`, `paymentId`, `status` |
| `PAYMENT_SETTLED_OUT_OF_BAND` | `409` | ponowienie płatności zamówienia rozliczanego poza bramką (`deferred`) | `orderId`, `paymentId` |
| `PAYMENT_AMOUNT_LOWERED` | `409` | ponowienie płatności zamówienia, którego rozliczone zwroty obniżyły kwotę do zapłaty, gdy reszty [nie można zapłacić online](#paying-the-rest) | — |
| `PAYMENT_REFUND_EXCEEDS_REMAINING` | `422` | zwrot przez bramkę większy niż kwota, którą można jeszcze zwrócić z płatności (zob. *Zwroty przez bramkę płatności*) | `requested`, `maximum`, `currency`, a gdy zmieściłby się bez zwrotów, których nic nie potwierdza, także `unconfirmedKeys` |
| `PAYMENT_REFUND_AMOUNT_CHANGED` | `422` | zwrot przez bramkę z kluczem idempotencji użytym już dla innej kwoty | `requested`, `recorded`, `currency` |
| `PAYMENT_REFUND_REPORTED_AGAIN` | `409` | oznaczenie [zwrotu do sprawdzenia](#refund-anomalies) jako sprawdzonego z `seenCount` mniejszym niż liczba jednakowych zgłoszeń; bez `seenCount` nic nie jest porównywane | `seen`, `current` |

Ponowienie przez kupującego najpierw odpowiada z własnych sprawdzeń kodem `PAYMENT_NOT_DUE`,
`PAYMENT_ORDER_CLOSED` albo `PAYMENT_ADAPTER_UNAVAILABLE`; do trzech powyższych dochodzi tylko wtedy,
gdy ostatnia próba zmieniła się po tym, jak te sprawdzenia odczytały zamówienie.

## Gdy zamówienie odmawia zmiany

Status płatności zamówienia podlega grafowi przejść opisanemu przy module `orders` i rozliczenie
również go przestrzega. Gdy bramka zgłosi coś, na co bieżący status płatności zamówienia nie
pozwala — odrzucenie płatności zamówienia, które operator już oznaczył jako opłacone, powodzenie dla
zwróconego zamówienia, pełny zwrot zamówienia, które nigdy nie zostało opłacone — płatność i tak
zapisuje to, co zgłosiła bramka, a zamówienie zachowuje swój status płatności. Status metody na
wypadek powodzenia lub niepowodzenia nie jest wtedy stosowany, więc spóźnione odrzucenie nie
wstrzymuje opłaconego zamówienia. Odmowa trafia do logu z płatnością, zamówieniem i oboma statusami.
Pełny zwrot nieopłaconego zamówienia nadal wstrzymuje zamówienie do sprawdzenia przez operatora.

Zdarzenia `payment.received.v1` i `payment.failed.v1` są nadal emitowane, bo opisują płatność.
E-mail do kupującego o statusie płatności jest wysyłany tylko wtedy, gdy zgadza się z zamówieniem:
„opłacone”, gdy zamówienie jest opłacone, „nieudane”, gdy jest nieudane.

## E-mail o płatności {#payment-email}

Kupujący dostaje e-mail, gdy płatność za jego zamówienie zostanie odebrana albo się nie powiedzie
(`payment_status_changed`). E-mail wysyła zdarzenie, więc zamówienie opłacone wcześniej nie dostaje
niczego później. E-mail używa kanału sprzedaży zamówienia i języka potwierdzenia zamówienia
(`orderEmailLanguagePort` modułu `orders`).

Wyłącza się go w panelu na ekranie **Maile transakcyjne**, w wierszu **Zmiana statusu płatności**.
Wdrożenie, które dostarcza własny `paymentEmailSender`, wysyła e-mail samo; platforma wtedy go nie
wysyła.

**Kopie dla sklepu.** Ustawienie **Odbiorcy e-maili o płatności** (`payments.status_email_recipients`, dla wszystkich kanałów sprzedaży albo dla
jednego) zawiera do 10 adresów, które dostają kopię każdego e-maila o płatności; własna lista kanału
zastępuje ogólną. Dopóki jej nie wypełnisz, jest pusta.

- Każdy adres dostaje osobną wiadomość w języku wiadomości klienta. Wpis, który nie jest adresem, jest
  pomijany i trafia do logu, a kopia, której nie udało się wysłać, nie zatrzymuje pozostałych.
- Kopie są wysyłane także wtedy, gdy klient nie ma adresu e-mail. Nikt ich nie dostaje, gdy e-mail jest
  wyłączony albo gdy status płatności zamówienia jest inny.
- Te osoby widzą dane klienta zawarte w e-mailu. Nie umieszczaj w jego szablonie linków, które działają
  bez logowania: kopia ma tę samą treść. Szablon dostarczony z platformą takich linków nie ma. Własny
  `paymentEmailSender` jest wywoływany także dla kopii, z `meta.copy` równym `true`; pomijaj w nich takie
  linki.
- Adresy do potwierdzeń zamówień — `orders.confirmation_recipients` i własna lista organizacji —
  dostają tylko potwierdzenia, nigdy ten e-mail.

## Gdy rozliczona kwota różni się od należnej

Rozliczenie jest księgowane tylko wtedy, gdy jego kwota i waluta zgadzają się z tym, co było
należne za daną próbę płatności. Bramka zgłasza obie wartości razem z rozliczeniem (`amount` i
`currency` w `receivePaymentPort.receive` albo w treści `POST /api/v1/payments/receive`), a są one
porównywane z kwotą i walutą samej próby. Kwota jest porównywana dokładnie i **nigdy nie jest
zaokrąglana**: zgłoszone `100.004` nie jest równe `100.00`, a `100` i `100.00` to ta sama kwota.
Kod waluty jest porównywany bez względu na wielkość liter.

Gdy zwroty obniżyły [kwotę do zapłaty](orders.md#the-amount-to-pay-after-a-return), zgadza się także
rozliczenie na tę kwotę. Próba zapisuje ją wtedy jako swoją, więc nie można zwrócić więcej. Rozliczenie na
pierwotną kwotę próby nadal jest księgowane, bo taką pobiera płatność otwarta przed zwrotem.

Rozliczenie z inną kwotą lub walutą nie jest księgowane. Płatność pozostaje oczekująca, zamówienie
zachowuje swój status płatności i swój status, zdarzenie `payment.received.v1` nie jest emitowane i
e-mail „opłacone” nie jest wysyłany. Różnica zostaje zapisana przy próbie płatności do wyjaśnienia —
należna kwota i waluta, zgłoszona kwota i waluta, identyfikator w bramce i czas zapisu — jako
`providerDetails.settlementMismatches`, od najstarszej, nie więcej niż dwadzieścia ostatnich. Historia płatności
udostępnia je jako `settlementMismatches`, a pole `settlementMismatch` obok to najnowsza z nich. Zakładka
**Płatności i faktury** zamówienia pokazuje je przy próbie, dopóki nie jest rozliczona, a oprócz niej okno oznaczania
zamówienia jako opłaconego i rozliczenie zwrotu. Różnica trafia też do
logu. Operator sprawdza płatność w bramce i rozlicza ją ręcznie albo czeka na zgodne rozliczenie,
które jest księgowane jak zwykle. Zapis zostaje, gdy próba zostanie później opłacona albo odrzucona, bo tamte pieniądze
gdzieś wpłynęły.

Wywołanie kończy się normalnie, z niezmienionym statusem próby i polem `settlementMismatch` w
wyniku, więc webhook bramki potwierdza powiadomienie operatora płatności i nie otrzymuje go
ponownie. Powtórzenie tego samego powiadomienia odpowiada `idempotent: true` i niczego nowego nie
zapisuje; inne powiadomienie jest dopisywane do wcześniejszych. Rozliczenie, które nie zgłasza ani kwoty, ani waluty,
jest księgowane jak dotąd, dlatego moduł bramki powinien przekazywać obie wartości.

## Zwroty przez bramkę płatności

Bramka zgłasza każdy zwrot — wykonany w jej panelu albo przy rozliczeniu zwrotu towaru — przez swój
webhook, z łączną zwróconą kwotą, a płatność ją zapisuje. Kwota z więcej niż dwoma miejscami po
przecinku jest **odrzucana, a nie zaokrąglana**: zwrócona kwota i status płatności pozostają bez
zmian, odmowa trafia do logu z płatnością, zamówieniem, zgłoszoną kwotą i identyfikatorem zwrotu w
bramce, a pracownicy dostają prośbę o sprawdzenie, jak opisano niżej. Webhook i tak zostaje
potwierdzony, więc bramka nie wysyła go ponownie; operator sprawdza zwrot w bramce i rozlicza go
ręcznie.

### Zwroty, które ktoś musi sprawdzić {#refund-anomalies}

Niektórych zgłoszonych zwrotów nie da się po prostu zapisać. Każdy taki zwrot zostaje w płatności i
pojawia się jako ostrzeżenie nad płatnościami w zakładce *Płatności i faktury* zamówienia: co zgłoszono, kiedy i
co zrobić. Administratorzy z uprawnieniem `payments:read` dostają też wpis w dzwonku, który otwiera tę
zakładkę; wpis znika, gdy w płatności nie ma już nic do sprawdzenia. Administrator ograniczony do
niektórych organizacji może dostać wpis o zamówieniu, którego nie może otworzyć: jego treść nie podaje ani
zamówienia, ani kwoty. Na liście zamówień nie ma takiego filtra: lista należy do innego modułu, który musiałby
pytać o płatności każdego pokazywanego zamówienia.

| `reason` | Co się stało | Co zapisuje płatność |
| --- | --- | --- |
| `amount_precision_exceeded` | Zgłoszona kwota ma więcej niż dwa miejsca po przecinku | Nic |
| `refunded_more_than_paid` | Operator zgłosił, że zwrócono więcej, niż zapłacono | Kwotę tak, jak ją zgłoszono |
| `refund_failed_after_issue` | Operator przyjął zwrot, a potem zgłosił, że się nie powiódł | Zależy od modułu bramki |
| `refund_amount_missing` | Zgłoszono zwrot bez kwoty | Zależy od modułu bramki |

Porównaj zwroty z panelem operatora, popraw to, co się różni, a potem naciśnij **Oznacz jako
sprawdzone** (`payments:write`). Ostrzeżenie znika; zgłoszenie zostaje w płatności z czasem
sprawdzenia, a dziennik audytu mówi, kto je sprawdził. Nie zmienia to żadnej kwoty ani statusu.
Jeśli po otwarciu zamówienia przyszło jednakowe zgłoszenie, oznaczenie jest odrzucane, a ostrzeżenie
pokazuje nową liczbę.

**Dla modułu bramki.** Zapisz zgłoszenie pod `REFUND_ANOMALY_KEY` (`refundAnomaly`) przez
`paymentReferencePort.mergeProviderDetails` albo w `providerDetails` wywołania
`receivePaymentPort.reflectRefund`. Jego kształt to `refundAnomalyReportSchema` z
`@endora-commerce/contracts`. Wymagany jest tylko `reason`, a dozwolony jest dowolny tekst: nieznany
panelowi dostaje zdanie ogólne. Podaj też `externalRefundId` albo `reportedAt`, żeby powiadomienie
wysłane dwa razy było jednym zgłoszeniem. Bez obu zgłoszenie takie samo jak jeszcze otwarte nie dodaje
ostrzeżenia ani wpisu w dzwonku; otwarte ostrzeżenie pokazuje, ile takich zgłoszeń przyszło, bo dwa
zwroty mogą mieć tę samą kwotę. Po sprawdzeniu następne zgłoszenie jest nowym ostrzeżeniem. Wszystkie zgłoszenia
zostają w `refundAnomalies`, od najstarszego, ostatnie dwadzieścia; `refundAnomaly` to najnowsze.
Moduł, który sam prowadzi tę listę, zapisuje ją tak, jak ją odczytał, razem z `id`, i dodaje nowy wpis
z jego `reportedAt` i `externalRefundId` operatora. Dodawane są tylko wpisy, których płatność jeszcze
nie widziała: wpis usunięty przez limit nie wraca, a wpis listy bez `id`, czasu i numeru zwrotu
liczy się jako kolejny tylko wtedy, gdy lista ma takich wpisów więcej, niż zna ich płatność. Powód, którego platforma nie zna, trafia
do dziennika audytu jako `other`.

### O jaki zwrot można poprosić

Zwrot, o który platforma prosi bramkę — pozycje rozliczenia zwrotu towaru razem z kosztem dostawy i
dopłatą za płatność — przechodzi przez `paymentRefundPort` z kluczem idempotencji (identyfikatorem
zgłoszenia zwrotu). Zanim bramka zostanie wywołana, opłacona płatność zamówienia jest blokowana, a
klucz jest wyszukiwany w zapisach zwrotów (`payment_refund_records`, jeden wiersz na klucz):

- **Nowy klucz** jest ograniczony do kwoty, którą można jeszcze zwrócić z płatności: jej kwoty
  pomniejszonej o większą z dwóch wartości — zwróconą kwotę zgłoszoną przez bramkę albo zwroty, które
  platforma już wykonała lub zleciła pod innymi kluczami. Zwrot powyżej tej kwoty jest odrzucany kodem
  `422 PAYMENT_REFUND_EXCEEDS_REMAINING`, `maximum` podaje, ile można jeszcze zwrócić, bramka nie jest
  wywoływana i nic nie jest zapisywane. W granicach tej kwoty klucz zostaje zapisany jako oczekujący.
- **Klucz już zwrócony** z tą samą kwotą nie jest zwracany ponownie: zwracana jest wcześniejsza
  odpowiedź bramki, a bramka nie jest wywoływana. Dzięki temu rozliczenie zwrotu towaru ponowione po
  niepowodzeniu dalszego kroku — na przykład faktury korygującej — kończy się, choć z płatności nie
  zostało już nic do zwrotu.
- **Klucz użyty już dla innej kwoty** jest odrzucany kodem `422 PAYMENT_REFUND_AMOUNT_CHANGED`;
  `recorded` to kwota, o którą poproszono za pierwszym razem.
- **Klucz nadal oczekujący** — wywołanie bramki skończyło się bez odpowiedzi albo błędem, którego nic nie
  potwierdza — jest wysyłany do bramki ponownie z tym samym kluczem, aby moduł bramki go rozpoznał.
  Chyba że operator płatności zgłosił już ten zwrot: jego webhook podnosi zwróconą kwotę płatności. Gdy
  mieści ona cały ten zwrot, niczego nie zgłoszono przed nim, a płatność nie ma innego zapisanego zwrotu,
  klucz liczy się jako zwrócony i bramka nie jest pytana. W każdym innym przypadku kwota może należeć do
  innego zwrotu, zgłoszonego późno albo dwa razy, i o tym, co się stało, oświadcza pracownik sklepu po
  sprawdzeniu u operatora płatności.
- **Klucz, którego zwrotu na pewno nie wykonano**, jest ograniczany ponownie jak nowy.

Zwrot, którego nic nie potwierdza, zajmuje całą swoją kwotę w płatności, dopóki ktoś nie potwierdzi, co się
z nim stało. Dotyczy to też zwrotu, który wcześniejsza wersja zapisała jako nieudany. Gdy inny zwrot
zmieściłby się bez takich zwrotów, odmowa podaje ich klucze w `unconfirmedKeys`; kluczem zwrotu ze sprawy
jest identyfikator tej sprawy, a strona sprawy pokazuje do nich linki.

Moduł bramki odpowiada `failed` tylko wtedy, gdy bramka na pewno odmówiła zwrotu, zanim ruszyły
pieniądze, i ustawia wtedy `nothingMoved: true`. Gdy czegoś nie wie — przekroczony czas, zerwane
połączenie, błąd po przyjęciu zwrotu przez bramkę — rzuca wyjątek. Odpowiedź `failed` bez `nothingMoved`
pozostaje oczekująca, bo może kryć wykonany zwrot. Tak samo każda odpowiedź `failed` na powtórzoną
prośbę: bramka może ją odrzucić właśnie dlatego, że pierwsza się udała. Niepowodzenie zapisane przez
wcześniejszą wersję też jest odczytywane jako oczekujące. Taki zwrot kończy się, gdy potwierdzi go
bramka, gdy zgłosi go operator płatności albo gdy pracownik sklepu, po sprawdzeniu u operatora płatności,
oświadczy przy zwrocie towaru, co się z nim stało: że go wykonano, z numerem u operatora i datą
(`paymentRefundPort.stateMade`, w dzienniku audytu `payment.refund_stated_made`), albo że go nie wykonano
(`stateNotMade`, `payment.refund_stated_not_made`). To drugie nie jest przyjmowane, dopóki operator
płatności zgłasza zwrot, który może być właśnie tym. W sprawie, która się zakończyła, pracownik składa
oświadczenie raz, z powodem. Powód, osoba i data zostają przy zapisie zwrotu, a powód nigdy nie trafia do
dziennika audytu (zob. *Zwroty*). Moduł `returns` każe usunąć powód razem z danymi klienta
(`eraseStatementReasons`, w dzienniku audytu `payment.erase_refund_statement_reason`).

To, co operator płatności zgłosi po oświadczeniu, że zwrotu nie wykonano, ma pierwszeństwo przed
oświadczeniem (zgłoszenie #3342). Zwrot znów oczekuje (`reportedAfterStatement`), a nigdy sam z siebie
nie liczy się jako wykonany, bo zgłoszenie nie podaje, którego zwrotu dotyczy; ponowiona prośba nie
pyta bramki, dopóki operator nie oświadczy, że zwrot wykonano, a kwota zajmuje płatność. Zgłoszenie,
które tłumaczy potwierdzony zwrot tej płatności albo które było już w chwili oświadczenia, niczego nie zmienia. `returns` wykonuje oświadczenie
wewnątrz własnego Commandu (`stateNotMadeCommand`), gdy wycofuje rozpoczęte rozliczenie, więc dzieje się
jedno i drugie albo nic.

Operator, który kończy zwrot bez faktury korygującej, może oświadczyć, że wypłacił pieniądze ręcznie
(`paymentRefundPort.statePaidByHand`, `payment.refund_stated_paid_by_hand`). Zwrot przez bramkę, który
czekał na ręczną wypłatę, nie miał zapisu albo nie został wykonany, liczy się wtedy jako wykonany:
nikt nie wypłaci go drugi raz, a kwota pomniejsza to, co z płatności można jeszcze zwrócić.
Oświadczenie nie jest przyjmowane, dopóki bramka mogła ten zwrot wykonać.

`paymentRefundRouteReadPort` podaje, jak można zwrócić płatność za zamówienie, więc odstąpienie
konsumenta prosi o numer rachunku tylko wtedy, gdy zwrot go potrzebuje: tą samą drogą (bramka, która
obsługuje zwroty, także wyłączona, albo limit kredytowy), przelewem albo wcale tą drogą (płatność za
pobraniem, bramka bez zwrotów).

Do niczego z tego nie jest potrzebny moduł bramki. Gdy jest wyłączony lub odinstalowany, zwrot już
wykonany nadal jest odczytywany z zapisu. Oczekujący zwrot odinstalowanej bramki pozostaje oczekujący i nie
trafia do rozliczenia ręcznego, gdzie można by go wypłacić drugi raz.

Bramka jest wywoływana po zwolnieniu blokady płatności, a jej odpowiedź zostaje zapisana przy kluczu.
Zlecenie i jego wynik trafiają do dziennika audytu jako `payment.refund_claim` i
`payment.refund_record`, z identyfikatorem zapisu, kluczem i stanem, bez kwoty.

Zamówienie opłacone przez bramkę bez opłaconego wiersza płatności nie ma czego ograniczać: jego zwrot
trafia do bramki bez ograniczenia. Mimo to jest zapisywany, więc ponowienie z tym samym kluczem zostaje
rozpoznane, a gdy zamówienie ma już opłaconą płatność, zwrot się do niej wlicza.

## Zanim go odinstalujesz {#before-you-uninstall}

Najpierw dokończ każde rozpoczęte rozliczenie zwrotu (zob. *Rozliczenie
rozpoczęte i niedokończone* w *Zwrotach*). Zwykłe
`module:uninstall` zachowuje zapis o zwrotach pieniędzy: zainstaluj wtedy moduł ponownie i dokończ
rozliczenie. Nigdy nie odinstalowuj go z `--hard`, gdy jakieś rozliczenie jest
rozpoczęte: zapis o tym, co zwrócono, zostaje usunięty i nie da się go przywrócić.

## Emitowane zdarzenia

`payment.received.v1`, `payment.failed.v1`, `payment.refunded.v1`. Są to zdarzenia działającej w
procesie szyny zdarzeń; żadne z nich nie jest dostarczane do webhooków wychodzących.

## Zamówienia bez kwoty do zapłaty {#nothing-to-pay}

Zamówienie z sumą 0, na przykład po rabacie na cały koszyk, jest opłacone w chwili złożenia, przy
każdej metodzie płatności:

- jego płatność jest zapisana z kwotą 0 i statusem `paid`;
- zamówienie ma status `statusOnSuccess` metody, jeśli cykl życia zamówienia prowadzi do niego ze
  `statusOnPending`, a w przeciwnym razie `statusOnPending`;
- adapter płatności nie jest wywoływany, limit kredytowy nie jest obciążany, a kupujący nie dostaje
  danych do przelewu. Metoda z limitem kredytowym nadal wymaga limitu w walucie zamówienia;
- `payment.received.v1` jest emitowane po zapisaniu zamówienia, więc przesyłka, która czeka na
  płatność, zostaje utworzona. E-mail o płatności nie jest wysyłany;
- kupujący może je anulować tylko wtedy, gdy ma ono początkowy status zamówienia. Metoda przenosi
  opłacone zamówienie do statusu **paid**, chyba że ustawisz inny `statusOnSuccess`, a stamtąd może je
  anulować tylko sklep.

## Punkty rozszerzenia

- **Nowa bramka płatności** — dostarcz moduł, który implementuje `PaymentAdapter` i przekazuje go
  do `paymentAdapterRegistry` w swoim hooku startowym, jak opisuje strona modułu `payment_methods`
  (*Jak zbudować własny moduł metody płatności*).
- **Ochrona przed nadużyciami i 3DS** — wstaw je przed wywołaniem startu płatności przez adapter, zanim
  zostanie zatwierdzona transakcja składania zamówienia.
