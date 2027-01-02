---
sidebar_position: 2
title: Dostęp partnerski do API
---

# Dostęp partnerski do API (`/api/v1/external/*`)

Ta strona opisuje partnerskie API HTTP platformy: osobną przestrzeń `/api/v1/external/*`. To
**jedyna** przestrzeń przeznaczona dla partnerów zewnętrznych (dystrybutorów, resellerów, systemów
zakupowych) i jedyna część dokumentu OpenAPI na żywo (`GET /api/v1/_openapi.json`), która jest
dokumentowana dla partnerów. Publiczne endpointy storefrontu (`/api/v1/catalog/…`) i endpointy sesji
klienta (`/api/v1/orders…`) nie są API partnerskim — całkowicie ignorują klucze API.

Ten dokument wymienia parametry i treść żądania każdej trasy `/api/v1/external/*`, więc można z niego
wygenerować klienta. Odpowiedzi i nagłówki opisuje ta strona; co jeszcze dokument zawiera, a czego nie,
mówią [Kontrakty API](../contracts/README.md#co-dokument-mówi-o-trasie).

## Uwierzytelnianie

Każde żądanie do `/api/v1/external/*` musi zawierać token bearer klucza API:

```http
GET /api/v1/external/catalog/products?limit=50 HTTP/1.1
Host: api.example.com
Authorization: Bearer sk_live_REDACTED
```

- Żądania anonimowe dostają `401 UNAUTHORIZED`.
- Klucze unieważnione i **wygasłe** wszędzie dostają `401 UNAUTHORIZED`.
- Klucz bez wymaganego zakresu dostaje `403 API_KEY_OUT_OF_SCOPE` (zapisywane w audycie).

Klucze tworzy się w **Panel administracyjny → API Keys**. Token jest pokazywany tylko raz, przy
utworzeniu; przechowywany jest wyłącznie jego skrót SHA-256.

## Dwa rodzaje kluczy

| | Klucz niepowiązany | Klucz powiązany |
|---|---|---|
| Tożsamość | Dane uwierzytelniające platformy (kontekst systemowy) | Działa **w imieniu jednej organizacji**, w jednym przypiętym kanale sprzedaży, przez wskazane techniczne konto klienta |
| Typowe zastosowanie | Synchronizacja PIM, generowanie feedów, synchronizacja stanów magazynowych z ERP | Integracja dystrybutora: katalog z cenami organizacji, składanie zamówień |
| Odczyty katalogu | Ceny kanału dla wszystkich (bez organizacji); kanał z nagłówka `X-Sales-Channel`, hosta albo domyślny | Ceny obowiązujące organizację, dostępność i progi ilościowe; zawsze powiązany kanał |
| Ceny hurtowe / zamówienia | Odmowa (`403 API_KEY_NOT_BOUND`) | Dozwolone z odpowiednim zakresem |
| Dozwolone zakresy | `catalog:read`, `catalog:write`, `inventory:write` | `catalog:read`, `orders:read`, `orders:write` (`catalog:write` i `inventory:write` są zabronione dla kluczy powiązanych) |
| Ważność | Opcjonalne `expiresAt` | Opcjonalne `expiresAt` |

Powiązania (organizacja, kanał sprzedaży i techniczne konto klienta) **nie można zmienić** po
utworzeniu — aby powiązać klucz inaczej, unieważnij go i utwórz nowy. Reguły tworzenia opisuje
[dokumentacja modułu `api_keys`](../modules/api_keys.md).

### Katalog zakresów

| Zakres | Klucz niepowiązany | Klucz powiązany |
|---|---|---|
| `catalog:read` | Odczyty zewnętrznego API katalogu (ceny kanału dla wszystkich) i odczyty zestawów atrybutów PIM | Odczyty zewnętrznego API katalogu (ceny organizacji) i ceny hurtowe |
| `catalog:write` | Zapis produktu w PIM według SKU | Nie można przyznać (reguła tworzenia) |
| `orders:read` | Nie można przyznać bez powiązania | Lista i szczegóły zamówień przez zewnętrzne API |
| `orders:write` | Nie można przyznać bez powiązania | Składanie zamówień przez zewnętrzne API |
| `inventory:write` | Pełna synchronizacja stanów magazynowych (`/api/v1/external/inventory/stock-syncs`) | Nie można przyznać (reguła tworzenia) |
| `platform.api_description.read` | Opis API (`GET /api/v1/_openapi.json`) | Opis API (`GET /api/v1/_openapi.json`) |

### Przypięcie kanału (klucze powiązane)

Klucz powiązany zawsze działa w powiązanym kanale sprzedaży. Nagłówek `X-Sales-Channel` wskazujący
**inny** kanał jest odrzucany z `403 API_KEY_CHANNEL_MISMATCH` (i zapisywany w audycie). Gdy
powiązany kanał jest nieaktywny, żądania są odrzucane standardowym błędem nieaktywnego kanału — bez
przełączania na inny kanał.

## Zasada dotycząca pamięci podręcznej (wiążąca)

Każda odpowiedź z `/api/v1/external/*` ma nagłówek:

```http
Cache-Control: private, no-store
```

Odpowiedzi zależą od danych uwierzytelniających (ceny organizacji, dane zamówień) i nigdy nie wolno
ich umieszczać we współdzielonej ani trwałej pamięci podręcznej. Nie przechowuj ich po swojej stronie
dłużej niż trwa żądanie, które je zwróciło; pobieraj je ponownie.

## Odczyty katalogu

Wymagany zakres: `catalog:read`.

- `GET /api/v1/external/catalog/products` — lista stronicowana (`limit` 1–100, `cursor`), filtry
  `categorySlug`, `q` i `changedSince` (ISO 8601). Zwracana deterministycznie z PostgreSQL
  (`x-search-backend: postgres`). Żądanie z `q` ma w bazie danych 5 sekund. Gdy potrzebuje więcej,
  odpowiedzią jest `503 CATALOG_LISTING_TIMED_OUT` bez `data` i `pagination`: zobacz niżej *Strona, której nie udało
  się pobrać*.
- `GET /api/v1/external/catalog/products/:idOrSlug` — szczegóły; dla kluczy powiązanych zawierają
  `priceTiers` (drabinę progów ilościowych organizacji: cenę przy każdej ilości, od której zaczyna
  się próg jednego z cenników, które jej dotyczą).
- `GET /api/v1/external/catalog/categories` — drzewo kategorii wyznaczonego kanału.

Wywołujący z kluczem powiązanym widzą opublikowany asortyment powiązanego kanału dokładnie tak jak
storefront; produkty wykluczone z kanału nie występują, a ich adresy szczegółów zwracają `404` — tak
samo jak dla nieistniejących. Pozycje zwracane dla klucza powiązanego zawierają dodatkowo:

- `price` — cenę jednostkową obowiązującą organizację przy ilości 1, obliczoną tą samą wyceną z
  cenników co w koszyku (`null`, gdy żaden cennik nie wycenia produktu dla tej organizacji);
- `priceUnavailable: true` — znacznik, gdy nie udało się wyznaczyć ceny organizacji;
- `availability` — `{ band, inStock }`, według sztuk, które zamówienie w powiązanym kanale może
  jeszcze objąć: ilość na stanie pomniejszona o rezerwacje, w magazynach, z których realizowane są zamówienia tej
  organizacji. `inStock` mówi, czy są sztuki. Gdy nie ma żadnej, a produkt i tak można zamówić (włączone są
  **Pozwól zamawiać poniżej stanu (backorder)** w produkcie i *Zezwalaj na zamówienia poniżej stanu (stan ujemny)* w kanale), `availability` zawiera też `backorder: true`; bez tego pola
  produkt jest wyprzedany.

### Synchronizacja przyrostowa z `changedSince`

Przy pełnym eksporcie przechodź przez strony z `cursor`, aż się skończą. Przy synchronizacji
przyrostowej pytaj z `changedSince=<początek ostatniej udanej synchronizacji>`. Zawsze stosuj
nakładające się okna: zapisz znacznik czasu **przed** rozpoczęciem synchronizacji i przekaż go w
następnym przebiegu, aby nie pominąć zmian dokonanych w trakcie przebiegu. Usuwaj duplikaty według
identyfikatora produktu.

### Strona, której nie udało się pobrać

Lista kończy się dopiero wtedy, gdy odpowiedź `200` zawiera `pagination.cursor: null`. Odpowiedź
`5xx` albo jej brak nic nie mówi o produktach: odczekaj tyle, ile podaje `Retry-After`, a bez niego kilka sekund, i wyślij **to samo żądanie z tym
samym `cursor`** jeszcze raz. Kursor pozostaje ważny. Nie zaczynaj listy od początku i nie traktuj
nieodczytanych jeszcze produktów jako usuniętych. Jeśli żądanie z `q` nadal się nie udaje, zawęź je:
podaj dłuższe `q`, `categorySlug` albo `changedSince`.

## Ceny hurtowe

Wymagany zakres: `catalog:read`, **tylko klucze powiązane**.

```http
POST /api/v1/external/catalog/prices
{ "lines": [ { "sku": "SKU-1", "quantity": 10 }, … ] }   // 1–200 lines
```

Odpowiedź zachowuje kolejność pozycji. Każda pozycja ma albo cenę (`amount`, `currency`, `isSale`,
`bracketStartQuantity`, `priceListId`), albo `price: null` z `reason` równym
`sku_not_in_assortment` lub `price_unavailable`. `priceListId` to cennik, który wycenił pozycję, a
`bracketStartQuantity` — ilość, od której zaczyna się jej próg ilościowy; nazwy pól pochodzą sprzed
obecnych cenników i zostały zachowane dla zgodności. Pozycja wskazuje SKU tak samo jak
pozycja zamówienia (patrz *Idempotentne składanie zamówień*): SKU produktu albo, gdy produkt jest
sprzedawany w wariantach, SKU wariantu. Braki w pojedynczych pozycjach to dane, a nie
błędy — zawsze dostajesz odpowiedź dla całego zestawu. Ponad 200 pozycji to `422 VALIDATION_FAILED`.

Gwarancja: dla dowolnej pary `(sku, quantity)` zwrócona kwota jest równa, co do grosza, kwocie, którą
koszyk i składanie zamówienia naliczyłyby powiązanej organizacji w powiązanym kanale przy tej ilości.
Cena jest wyceniana dla organizacji i jej grupy klientów; własna grupa klientów powiązanego konta
serwisowego, jeśli ją ma, nie jest tu stosowana.

## Idempotentne składanie zamówień

Wymagany zakres: `orders:write`, tylko klucze powiązane.

```http
POST /api/v1/external/orders
Idempotency-Key: acme-order-1001
{
  "lines": [ { "sku": "SKU-1", "quantity": 10 } ],
  "deliveryMethodId": "…", "paymentMethodId": "…",
  "deliveryAddressId": "…", "billingAddressId": "…",
  "customerReference": "PO-2026-0042"
}
```

- Nagłówek `Idempotency-Key` (1–128 znaków) jest **wymagany**; jego brak ⇒
  `422 IDEMPOTENCY_KEY_REQUIRED`.
- Ponowne wysłanie tego samego klucza z tą samą treścią — także równoległe — zwraca **to samo
  zamówienie** (`200`); zawsze powstaje dokładnie jedno zamówienie.
- Ponowne użycie klucza z **inną** treścią ⇒ `409 IDEMPOTENCY_KEY_REUSED`.
- Adresy: podaj identyfikatory istniejących adresów organizacji albo obiekty `deliveryAddress` /
  `billingAddress` bezpośrednio w treści.
- `sku` pozycji to SKU produktu. Dla produktu sprzedawanego w wariantach wyślij **SKU wariantu**:
  o asortymencie i dostępności decyduje produkt, a cena jest ceną wariantu. SKU samego takiego
  produktu jest przyjmowane, gdy ma on dokładnie jeden wariant, i zamawia ten wariant; gdy ma ich
  kilka albo żadnego, zamówienie jest odrzucane z kodem `422 PRODUCT_VARIANT_REQUIRED`. SKU
  usuniętego wariantu jest nieznane.
- Odrzucenie pojedynczych pozycji daje odpowiedź `422 ORDER_INTAKE_LINES_REFUSED` dla całego
  zamówienia, której `details` to tablica problemów przy każdej pozycji (`{ path, issue, sku }`,
  `issue` `SKU_NOT_IN_ASSORTMENT` albo `PRICE_UNAVAILABLE`); nic nie zostaje zapisane. Do zgłoszenia
  #627 kodem było `VALIDATION_FAILED`; tablica się nie zmieniła.
- Inne przyjmowanie zamówienia dla tego samego klucza wciąż trwa ⇒ `409 ORDER_INTAKE_BUSY`. Ponów
  żądanie z tym samym `Idempotency-Key`: ponowienie trafi na zamówienie złożone przez to drugie
  przyjmowanie. Do zgłoszenia #627 była to odpowiedź `409 VALIDATION_FAILED` z `details.code`
  `intake_busy`, którego już nie ma.
- Pozycja, której SKU należy do asortymentu kanału, ale której produkt nie jest teraz dostępny dla
  Twojej organizacji w tym kanale — wyłączony w kanale, zarchiwizowany, poza oknem publikacji albo
  ograniczony do innych klientów — odrzuca całe zamówienie odpowiedzią `404 PRODUCT_NOT_FOUND`, bez nazwy
  produktu; nic nie zostaje zapisane. To sprawdzenie następuje po sprawdzeniu pozycji, więc `422`
  ma pierwszeństwo. Różnica między tymi odpowiedziami jest zamierzona: klucz jest powiązany z jedną
  organizacją i jednym kanałem — Twoją własną integracją — a numery SKU są zwykle publiczne.
- Odpowiedź po powodzeniu (`201`) to standardowa struktura zamówienia — taka sama jak w sesjach
  klientów. Zamówienia można śledzić przez `GET /api/v1/external/orders` i
  `GET /api/v1/external/orders/:id` (`orders:read`); identyfikatory spoza zakresu widoczności zwracają
  `404`.

### Granice możliwości organizacji

Klucz powiązany nigdy nie może zrobić więcej niż kupujący z danej organizacji. Zamówienie składa ta
sama ścieżka kodu domenowego, więc każda reguła działa identycznie: zawieszona organizacja ⇒ `423`;
metoda płatności albo dostawy spoza listy dozwolonych dla organizacji ⇒ ta sama odmowa co w checkoucie
klienta (`400 ORDER_PAYMENT_METHOD_UNAVAILABLE` albo `400 ORDER_DELIVERY_METHOD_UNAVAILABLE`,
`error.details.code` `payment_method_not_allowed_for_organization` albo
`delivery_method_not_allowed_for_organization`); przekroczony limit kredytowy ⇒ ten sam błąd zabezpieczenia limitu; minimalna wartość
zamówienia, asortyment, strategia magazynowa i automatyczne promocje działają dokładnie tak jak w
storefroncie. Nie ma parametru, który by to nadpisywał lub omijał.

## Synchronizacja stanów magazynowych {#stock-synchronisation}

Wymagany zakres: `inventory:write`, **tylko klucze niepowiązane**. Administrator może nadać ten zakres
tylko wtedy, gdy jego własna rola ma `inventory:write`.

ERP, w którym są prawdziwe stany, wysyła je **w całości**: rozpoczyna synchronizację, przesyła stany w
numerowanych paczkach i ją zatwierdza. Do zatwierdzenia nic się nie zmienia, a zatwierdzenie stosuje
wszystko w jednej transakcji: każdy wymieniony produkt dostaje swoją ilość, a **każdy pozostały produkt
magazynu dostaje 0**. Przerwana synchronizacja niczego nie zmienia.

:::warning SKU musi się zgadzać dokładnie
SKU różniące się od SKU produktu wielkością liter albo spacją — `abc-1` albo `ABC-1 ` zamiast
`ABC-1` — nie pasuje do żadnego produktu. Trafia do `unknownSkus`, a produkt, którego dotyczyło,
liczy się jako pominięty, **więc jego stan zostaje ustawiony na 0**. Wysyłaj SKU dokładnie w takiej
postaci, w jakiej ma je platforma, i sprawdzaj `unknownSkus`.
:::

```http
POST /api/v1/external/inventory/stock-syncs
{ "snapshotAt": "2026-12-22T10:00:00+01:00", "warehouseCode": "main", "sourceSystem": "erp" }

PUT /api/v1/external/inventory/stock-syncs/{syncId}/batches/1
{ "items": [ { "sku": "SKU-1", "quantity": 50 }, { "sku": "SKU-2", "quantity": 0 } ] }

POST /api/v1/external/inventory/stock-syncs/{syncId}/complete
{ "batchCount": 5 }

GET /api/v1/external/inventory/stock-syncs/{syncId}
```

Każda odpowiedź udana ma postać `{ "data": … }`.

### Rozpoczęcie {#start}

| Pole | Typ | |
| --- | --- | --- |
| `snapshotAt` | ISO 8601 ze strefą | Wymagane. Chwila, w której ERP **odczytał** stany, a nie chwila wysyłki. Najwyżej 5 minut w przyszłości i później niż ostatnia zatwierdzona synchronizacja magazynu |
| `warehouseCode` | tekst | Opcjonalne; bez niego magazyn domyślny |
| `sourceSystem` | klucz systemu | Opcjonalne. Klucz, pod którym integracja przekazująca zamówienia do ERP zapisuje referencje zamówień (małe litery, cyfry, `_`, `-`, `.`, na początku litera, najwyżej 64 znaki). Bez niego żadna rezerwacja zamówienia nie jest zwalniana (zob. *Zamówienia* niżej) |

`201` zwraca `{ syncId, status: "open", snapshotAt, warehouseCode, sourceSystem, expiresAt,
maxItemsPerBatch: 1000, maxBatches: 1000 }`. Rozpoczęcie synchronizacji **zastępuje** otwartą
synchronizację tego samego magazynu; poprzednia jest od tej chwili odrzucana. Synchronizacja
niezatwierdzona w ciągu 60 minut od rozpoczęcia **wygasa** i już nigdy niczego nie zmieni.

### Paczki {#batches}

`batchNumber` to `1`–`1000`; paczka ma `1`–`1000` pozycji. Paczki mogą przychodzić w dowolnej
kolejności i równolegle. Ponowne wysłanie tego samego numeru **zastępuje** tę paczkę, więc ponowienie
po przekroczeniu czasu jest bezpieczne.

- `sku` musi być dokładnie równe SKU produktu albo wariantu (bez przycinania spacji i bez
  ujednolicania wielkości liter). Nieznane SKU nie odrzuca paczki: trafia do `unknownSkus` i jest
  pomijane.
- `quantity` to liczba całkowita. Ilość ujemna jest zapisywana jako 0; ułamek daje
  `400 VALIDATION_FAILED`.
- To samo SKU dwa razy w paczce albo w dwóch paczkach daje `422 STOCK_SYNC_DUPLICATE_SKU`, z listą
  SKU w `details.skus`; odrzucona paczka niczego nie zapisuje.

`200` zwraca `{ syncId, batchNumber, received, recognised, unknownSkus }`.

### Zatwierdzenie {#complete}

`batchCount` to liczba wysłanych paczek; muszą to być dokładnie paczki `1..batchCount`.

- Brakująca paczka albo paczka o numerze większym niż `batchCount`: `409 STOCK_SYNC_INCOMPLETE` z
  `details.missingBatches` i `details.unexpectedBatches`. Nic się nie zmienia, a synchronizacja
  **pozostaje otwarta**: wyślij brakujące paczki i zatwierdź ponownie.
- Żadne SKU nie zostało rozpoznane: `422 STOCK_SYNC_EMPTY`, a synchronizacja pozostaje otwarta —
  pusta albo błędnie zakluczona synchronizacja nigdy nie wyzeruje magazynu.
- Ponowne zatwierdzenie udanej synchronizacji zwraca to samo podsumowanie i niczego nie stosuje
  drugi raz.
- `409 TRANSACTION_CONFLICT` (przeszkodził równoległy zapis) albo odpowiedź `5xx`
  pozostawia synchronizację otwartą; ponów zatwierdzenie.

`200` zwraca poniższe podsumowanie ze `status: "completed"`.

### Stan i podsumowanie {#status-and-summary}

`GET …/stock-syncs/{syncId}` i zatwierdzenie zwracają:

```json
{
  "syncId": "…", "status": "completed", "snapshotAt": "…", "warehouseCode": "main",
  "sourceSystem": "erp", "startedAt": "…", "expiresAt": "…", "completedAt": "…",
  "receivedBatches": [1, 2, 3, 4, 5],
  "counts": { "received": 4980, "recognised": 4975, "unknown": 5, "changed": 312, "zeroed": 7, "releasedAllocations": 3 },
  "unknownSkus": ["…"],
  "variantStock": {
    "switchedToPerVariant": { "count": 1, "skus": ["SHIRT"] },
    "stockLeftElsewhere": { "count": 0, "skus": [] },
    "partialProducts": { "count": 0, "skus": [] },
    "variantsNotInRun": { "count": 0, "skus": [] },
    "ignoredProductQuantities": { "count": 0, "skus": [] }
  }
}
```

`status` to `open`, `completed`, `superseded` albo `expired`. `received` liczy przyjęte pozycje,
`recognised` te, którym odpowiada produkt albo wariant, a `unknown` pozostałe; `unknownSkus` wymienia najwyżej 100
z nich, rosnąco. `changed` liczy stany wymienionych produktów i wariantów, których ilość się zmieniła, `zeroed`
stany pominiętych produktów i wariantów, które zmieniły się z niezerowych na 0, a `releasedAllocations` zwolnione
rezerwacje zamówień (niżej); wszystkie trzy wynoszą 0 do chwili zatwierdzenia.

### Produkty z wariantami {#products-with-variants}

Warianty produktu mają wspólny stan albo każdy ma własny. Wyślij SKU produktu, gdy stan jest wspólny,
a SKU **wszystkich** jego wariantów, aby każdy miał własny. Odpowiedź na zatwierdzenie mówi
w `variantStock`, co zrobiono; każda lista ma `count` i najwyżej 100 SKU.

| Pole | Co wymienia |
| --- | --- |
| `switchedToPerVariant` | Produkty, których stan był wspólny. Synchronizacja wymieniła wszystkie ich warianty, a produkt nie miał stanu w innym magazynie, więc od teraz każdy wariant ma własny stan, **w każdym magazynie** |
| `stockLeftElsewhere` | Produkty ze wspólnym stanem, których wszystkie warianty wymieniono, a które mają stan w innym magazynie. **Nic nie zostało przełączone**: produkt ma w tym magazynie sumę swoich wariantów albo ilość wysłaną pod własnym SKU. Nadaj każdemu wariantowi własny stan w edytorze produktu albo ustaw 0 w drugim magazynie |
| `partialProducts` | Produkty ze wspólnym stanem, w których zabrakło wariantu. **Nic nie zostało przełączone**: produkt ma sumę wymienionych wariantów albo ilość wysłaną pod własnym SKU |
| `variantsNotInRun` | Pominięte warianty produktów, których inne warianty wymieniono. **Dostały 0** w tym magazynie. Wariant, który się wyprzedał, lepiej wyślij z ilością 0, niż pomiń |
| `ignoredProductQuantities` | Produkty, które liczą stan osobno dla każdego wariantu, a zostały wysłane tylko pod własnym SKU, z ilością większą od 0. Ta ilość nie została użyta, a warianty zachowały swoje |

Produkt, który liczy stan osobno dla każdego wariantu, a którego synchronizacja nie wymienia albo
wysyła pod własnym SKU z ilością 0, nie ma stanu w tym magazynie: wszystkie jego warianty dostają 0.

`variantStock` to `null` do chwili zatwierdzenia synchronizacji.

### Zamówienia {#orders}

Synchronizacja zapisuje tylko ilość na stanie. Zamówienia złożone na platformie nadal są od niej
odejmowane, więc zamówienie czekające na płatność nie zostanie sprzedane drugi raz. Zamówienie, które
ERP już ma, jest już uwzględnione w jego stanie; gdy synchronizacja podaje `sourceSystem`,
zatwierdzenie przestaje odejmować każde zamówienie, którego referencja zewnętrzna z tego systemu ma
stan `synced` i została zapisana najpóźniej w chwili `snapshotAt`. Zamówienie przyjęte po `snapshotAt`
pozostaje odjęte do następnej synchronizacji — gdy czas jest niepewny, platforma zaniża stan, nigdy go
nie zawyża. Anulowanie zamówienia zwolnionego w ten sposób niczego nie oddaje na platformie; ERP
przywróci tę ilość w kolejnych stanach.

### Odmowy {#refusals}

| Kod | HTTP | Znaczenie |
| --- | --- | --- |
| `VALIDATION_FAILED` | 400 | Nieprawidłowa treść albo ścieżka; `details` wymienia każde `{ path, issue }` |
| `WAREHOUSE_NOT_FOUND` | 404 | Brak magazynu o tym `warehouseCode` |
| `STOCK_SYNC_NOT_FOUND` | 404 | Nie ma takiej synchronizacji |
| `STOCK_SYNC_NOT_OPEN` | 409 | Synchronizacja jest `completed`, `superseded` albo `expired` (`details.status`); rozpocznij nową |
| `STOCK_SYNC_INCOMPLETE` | 409 | Brakuje paczek albo są paczki powyżej `batchCount`; nic się nie zmieniło, synchronizacja pozostaje otwarta |
| `TRANSACTION_CONFLICT` | 409 | Równoległy zapis zablokował żądanie; nic się nie zmieniło, wyślij je ponownie |
| `STOCK_SYNC_DUPLICATE_SKU` | 422 | To samo SKU wysłane dwa razy (`details.skus`) |
| `STOCK_SYNC_EMPTY` | 422 | Nie rozpoznano żadnego SKU; nic się nie zmieniło, synchronizacja pozostaje otwarta |
| `STOCK_SYNC_SNAPSHOT_INVALID` | 422 | `snapshotAt` jest ponad 5 minut w przyszłości albo nie jest późniejsze niż ostatnia zatwierdzona synchronizacja magazynu |
| `MODULE_DISABLED` | 503 | Moduł stanów magazynowych albo kluczy API jest wyłączony na platformie |

## Webhooki (ograniczone do organizacji)

Zdarzenia zamówień są wysyłane do subskrypcji webhooków (transport, weryfikację HMAC i zasady
ponawiania opisuje [przegląd integracji](./README.md)). Dla partnerów istotne są dwa fakty:

- Subskrypcję można **ograniczyć do jednej organizacji** (ustaw opcjonalną organizację w formularzu
  webhooka). Subskrypcje ograniczone do organizacji dostają tylko zdarzenia `order.created.v1` /
  `order.status_changed.v1` tej organizacji; subskrypcje obejmujące całą platformę (bez organizacji)
  dostają wszystkie. Zdarzenie bez przypisanej organizacji nigdy nie trafia do subskrypcji
  ograniczonej do organizacji (w razie wątpliwości — odmowa).
- **Wysyłka już działa.** Subskrypcje webhooków zarejestrowane, zanim ta funkcja powstała, były
  przyjmowane, ale zdarzenia zamówień nie były wysyłane. Mechanizm wysyłki już działa: każda
  istniejąca subskrypcja zdarzeń `order.created.v1` lub `order.status_changed.v1` zacznie je
  otrzymywać. Przed aktualizacją upewnij się, że odbiorcy są idempotentni.

## Słownik błędów (API partnerskie)

| Kod | HTTP | Znaczenie |
|---|---|---|
| `UNAUTHORIZED` | 401 | Brak klucza albo klucz nieprawidłowy, unieważniony lub wygasły |
| `INTERNAL` | 500 | Serwer nie mógł odpowiedzieć. Odczyt można po przerwie wysłać ponownie bez zmian |
| `DATABASE_BUSY` | 503 | Serwer był zbyt obciążony, by odpowiedzieć. Odczekaj czas podany w `Retry-After`. Odczyt wyślij ponownie bez zmian, zapis według zasad dla odpowiedzi `5xx` |
| `CATALOG_LISTING_TIMED_OUT` | 503 | Lista produktów z `q` trwała ponad 5 sekund. Wyślij to samo żądanie ponownie po przerwie podanej w `Retry-After` |
| `API_KEY_OUT_OF_SCOPE` | 403 | Kluczowi brakuje wymaganego zakresu (zapisywane w audycie) |
| `API_KEY_NOT_BOUND` | 403 | Endpoint tylko dla kluczy powiązanych wywołany kluczem niepowiązanym |
| `API_KEY_CHANNEL_MISMATCH` | 403 | Klucz powiązany wskazał inny kanał sprzedaży |
| `IDEMPOTENCY_KEY_REQUIRED` | 422 | Brak `Idempotency-Key` przy składaniu zamówienia |
| `IDEMPOTENCY_KEY_REUSED` | 409 | Ten sam klucz idempotencji, inna treść |
| `ORDER_INTAKE_BUSY` | 409 | Trwa inne przyjmowanie zamówienia dla tego klucza; ponów z tym samym `Idempotency-Key` |
| `ORDER_INTAKE_LINES_REFUSED` | 422 | Odrzucono co najmniej jedną pozycję; `details` podaje problem każdej pozycji |
| `SKU_NOT_IN_ASSORTMENT` | 422 (dla pozycji) | SKU nie występuje w asortymencie powiązanego kanału |
| `PRICE_UNAVAILABLE` | 422 (dla pozycji) | Nie da się wyznaczyć ceny dla organizacji |
| `PRODUCT_NOT_FOUND` | 404 | Produkt z asortymentu nie jest teraz dostępny dla organizacji w kanale |
| `STOCK_UNAVAILABLE` | 409 | Niewystarczający stan magazynowy przy składaniu zamówienia |
| `STOCK_SYNC_*` | 404 / 409 / 422 | Odmowy synchronizacji stanów magazynowych — zob. *Synchronizacja stanów magazynowych* |
| `FORBIDDEN` (`organization_cannot_transact`) | 423 | Organizacja jest zawieszona albo nie może składać zamówień |
