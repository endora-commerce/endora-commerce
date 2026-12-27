---
title: Przesyłki
description: Rekord przesyłki z możliwością ponowienia i jego cykl życia — odpowiednik modułu payments po stronie dostawy
---

# Przesyłki (`shipments`)

Rekord przesyłki (`Shipment`) i jego cykl życia. To odpowiednik modułu `payments` po stronie
dostawy: *katalog* metod dostawy i rejestr adapterów należą do
[`delivery_methods`](./delivery_methods.md), a ten moduł odpowiada za pełnoprawny, możliwy do
ponowienia `Shipment` oraz przyjmowanie wyniku `receive_shipment`.

## Encja

`Shipment` — jedna próba utworzenia przesyłki dla zamówienia: `orderId`, `deliveryMethodId`,
`status` (`pending` → `success` | `failure`, a także `pending_manual`), `externalReference`,
`providerDetails` (JSONB), `failureReason`, `attemptNo`, znaczniki czasu. Zamówienie może mieć wiele
przesyłek (ponowienie po nieudanym utworzeniu; w przyszłości podział na kilka paczek). `status`
oznacza tu stan procesu wysyłki i jest czymś innym niż status zamówienia, na który przekłada go
metoda dostawy.

### `pending_manual` — przewoźnik nigdy nie dostał zlecenia

Przesyłka powstaje w stanie `pending_manual`, gdy adapter wskazany przez metodę dostawy dostarcza
moduł, którego **nie ma** — wyłączony przez operatora albo niedostępny w tym wdrożeniu. Rejestr
pomija taki adapter przy przeglądaniu wpisów (zasada dla punktów wpięcia), więc nic nie zostaje
wysłane: nie ma etykiety, numeru śledzenia ani odbioru. Wiersz zapisuje, co się stało, zamiast
wyglądać jak każda inna przesyłka:

- `status = 'pending_manual'` — to samo słowo i ta sama instrukcja dla tego samego operatora co przy
  zwrocie, którego platforma nie mogła rozliczyć automatycznie: *człowiek musi to dokończyć*;
- `failureReason` wskazuje moduł, np. `The "my_carrier" module is not switched on here, so the
  carrier was never asked to create this shipment. Switch the module back on and generate the
  shipment again.`;
- wpis audytu `shipment.carrier_not_contacted` dla przesyłki, zapisany w tej samej transakcji co
  wiersz;
- **brak** e-maila `shipment_created`. Mechanizm powiadomień zwraca
  `{ sent: false, reason: 'carrier_not_contacted' }` i zapisuje to w logu — poinformowanie
  kupującego o wysłaniu zamówienia, gdy nic nikomu nie przekazano, jest gorsze niż brak wiadomości,
  a takiej wiadomości nie da się cofnąć.

Celowo **nie** jest to `failure` — nic nie zostało odrzucone, bo nic nie wysłano — i celowo nie
zwykłe `pending`, które oznacza przewoźnika, który wie o przesyłce, ale jeszcze nie zgłosił wyniku.

Metoda dostawy, której klucza adaptera **nikt nigdy nie dostarczył**, działa jak dotąd: nadal
tworzy przesyłkę `pending`, bo nie ma modułu do włączenia, a metodę offline zawsze kończyło się
ręcznie. Oba przypadki rozróżnia `ShippingAdapterRegistry.absentOwnerFor`, a nie `get()`, które dla
obu zwraca `undefined`.

**Odzyskanie to czynność operatora, a nie automatyczne zadanie.** Ponowne włączenie modułu nie
zmienia już utworzonych przesyłek; operator ponownie generuje przesyłkę
(`POST /api/v1/admin/orders/:id/shipments`), co dodaje nową próbę i zleca ją przewoźnikowi.
Reagowanie na zmianę ustawienia aktywacji oznaczałoby, że platforma bez niczyjej prośby zleca
przewoźnikowi paczki, które operator mógł już obsłużyć ręcznie. Zakładka Dostawa zamówienia
pokazuje stan, powód i przycisk.

Kiedyś istniał tu drugi endpoint, `POST .../shipments/retry`, i został usunięty: dodawał próbę n+1,
ale w żadnym stanie nie kontaktował się z adapterem, więc operator, który go użył, dostawał nowy
wiersz `pending`, o który nikt nie został poproszony. Ponowienie **to** ponowne wygenerowanie —
endpoint generowania dodaje kolejną próbę, odmawia dopiero po sukcesie
(`409 SHIPMENT_ALREADY_GENERATED`, `details.code: "generate"`) i zleca ją przewoźnikowi.

`SHIPMENT_ALREADY_GENERATED` niesie w `details` pola `shipmentId` i `orderId`, a dla
`mark_failed` także `status` przesyłki. Do zgłoszenia #637 obie odmowy były odpowiedzią
`409 VALIDATION_FAILED`.

## E-mail o przesyłce {#shipment-email}

Kupujący dostaje e-mail, gdy dla jego zamówienia powstaje przesyłka (`shipment_created`): po
**Wygeneruj przesyłkę**, przez API albo automatycznie po płatności, ale nie dla przesyłki otwartej
jako `pending_manual`. Informuje, że przesyłka została przygotowana: przewoźnik niczego
jeszcze nie potwierdził, a e-mail nie zawiera danych do śledzenia. Każde ponowne wygenerowanie
przesyłki wysyła osobny e-mail. Przesyłki utworzone wcześniej nie wysyłają niczego później. E-mail
używa kanału sprzedaży zamówienia i języka potwierdzenia zamówienia (`orderEmailLanguagePort`
modułu `orders`).

Wyłącza się go w panelu na ekranie **Maile transakcyjne**, w wierszu **Utworzenie przesyłki**. Wdrożenie,
które dostarcza własny `shipmentEmailSender`, wysyła e-mail samo; platforma wtedy go nie wysyła.

**Kopie dla sklepu.** Ustawienie **Odbiorcy e-maili o przesyłce** (`shipments.created_email_recipients`, dla wszystkich kanałów sprzedaży albo dla
jednego) zawiera do 10 adresów, które dostają kopię każdego e-maila o przesyłce; własna lista kanału
zastępuje ogólną. Dopóki jej nie wypełnisz, jest pusta.

- Każdy adres dostaje osobną wiadomość w języku wiadomości klienta. Wpis, który nie jest adresem, jest
  pomijany i trafia do logu, a kopia, której nie udało się wysłać, nie zatrzymuje pozostałych.
- Kopie są wysyłane także wtedy, gdy klient nie ma adresu e-mail. Nikt ich nie dostaje, gdy e-mail jest
  wyłączony, ani dla przesyłki otwartej jako `pending_manual`.
- Te osoby widzą dane klienta zawarte w e-mailu. Nie umieszczaj w jego szablonie linków, które działają
  bez logowania: kopia ma tę samą treść. Szablon dostarczony z platformą takich linków nie ma. Własny
  `shipmentEmailSender` jest wywoływany także dla kopii, z `meta.copy` równym `true`; pomijaj w nich takie
  linki.
- Adresy do potwierdzeń zamówień — `orders.confirmation_recipients` i własna lista organizacji —
  dostają tylko potwierdzenia, nigdy ten e-mail.

## Cykl życia

| Zdarzenie | Co je wywołuje | Skutek |
| --- | --- | --- |
| `order_created` | Utworzenie zamówienia (storefront / panel / API) | Wywoływane jest `onOrderCreated` adaptera wysyłki. Adaptery offline nic nie robią; przesyłka **nie** powstaje w tym momencie. |
| `shipment_created` | „Wygeneruj przesyłkę” w panelu albo API | Powstaje przesyłka `pending` (`attemptNo = max+1`); wywoływane jest `onShipmentCreated` adaptera; emitowane jest `shipment.created.v1` ze stanem, w jakim powstał wiersz. Gdy modułu adaptera nie ma, wiersz powstaje jako `pending_manual`, a adapter nie jest wywoływany — zobacz wyżej. |
| `payment.received.v1` | Rozliczenie płatności za zamówienie | Gdy adapter wysyłki zamówienia na to pozwala (`shouldAutoCreateOnPaid()`), a ostatnia próba nie jest ani `pending`, ani `success`, przesyłka jest generowana jak wyżej. Best-effort: błąd adaptera nigdy nie blokuje rozliczenia i zostaje dla przycisku **Wygeneruj przesyłkę** operatora. |
| `receive_shipment` | Wynik od przewoźnika lub adaptera | Przesyłka zostaje rozstrzygnięta; zamówienie przechodzi do `statusOnSuccess` / `statusOnFailure` metody dostawy; emitowane jest `shipment.received.v1` / `shipment.failed.v1`. |

`receive_shipment` jest **idempotentne**: sukces po końcowym `success` niczego nie zmienia; porażka
po sukcesie jest odrzucana (`409 SHIPMENT_ALREADY_GENERATED`, `details.code: "mark_failed"`, bez cofania statusu); brakujące lub już rozstrzygnięte odwołanie
jest odrzucane bez uszkadzania rekordów. Nieudane utworzenie ponawia się, generując przesyłkę
ponownie — powstaje kolejna próba, która trafia do przewoźnika, a wcześniejsze próby pozostają bez
zmian.

## API publiczne

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `POST /api/v1/admin/orders/:id/shipments` | administrator (`orders:write`) | Wygenerowanie przesyłki (`shipment_created`) — także ponowienie po nieudanej próbie, przez wygenerowanie kolejnej |
| `GET /api/v1/admin/orders/:id/shipments` | administrator (`orders:read`) | Pełna historia przesyłek zamówienia |
| `POST /api/v1/shipments/receive` | adapter lub przewoźnik (w MVP chronione jak trasa administracyjna) | Przyjęcie wyniku `receive_shipment` |

## Przekładanie na status zamówienia

Po otrzymaniu wyniku `receive_shipment` handler zapisuje `orders.status` bezpośrednio (z pominięciem
grafu przejść `transitionStatus`) jako `statusOnSuccess` / `statusOnFailure` metody dostawy,
sprawdzane przez port `OrderStatusRegistry` należący do `delivery_methods`. Emitowane zdarzenia
trafiają na działającą w procesie szynę `EventBus` w zakresie transakcji handlera, więc wycofana
transakcja nigdy niczego nie wysyła.
