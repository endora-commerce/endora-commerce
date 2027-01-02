---
title: Magazyn
description: Stany magazynowe, rezerwacje, powiadomienia o dostępności
---

# Magazyn (`inventory`)

Moduł stanów magazynowych w wielu magazynach: dane magazynów, liczniki stanu fizycznego (on-hand) i
zarezerwowanego (reserved) dla każdej pary `(product, warehouse)`, przypisanie magazynów do kanałów
sprzedaży, alerty o niskim stanie, przedziały dostępności wyświetlane w sklepie, sprzedaż na
zamówienie (backorder), produkty bez śledzenia stanu, powiadomienia o dostępności, import CSV, pełna synchronizacja
stanów wysyłana przez ERP oraz zapis alokacji `stock_allocations` dla każdej pozycji zamówienia.

Moduł zastępuje pierwotny model z jednym wspólnym stanem. Migracja
`20260503T182812_inventory_workflow.ts` zachowuje pierwotną tabelę
`stock_levels`, ale rozszerza unikalność do `(product_id, variant_id, warehouse_id)`, tworzy magazyn
`Default` ze stałym UUID `00000000-0000-4000-8000-00000000d017` i przypisuje do niego każdy aktywny
kanał sprzedaży przez nową tabelę `warehouse_channel_assignments`.

## Encje modułu

| Encja | Przeznaczenie |
| --- | --- |
| `Warehouse` | Dane magazynu (nazwa, kod, flaga aktywności, kontakt, adres) |
| `StockLevel` | Wiersz `(product_id, variant_id, warehouse_id)` z `on_hand` i `reserved` |
| `PerVariantProduct` | Produkty, które liczą stan osobno dla każdego wariantu; produkt bez wiersza dzieli swój stan między warianty |
| `WarehouseChannelAssignment` | Przypisanie wiele-do-wielu magazyn ↔ kanał sprzedaży; najwyżej jedno `is_default = true` na kanał |
| `InventoryThreshold` | Progi przedziałów dostępności w zakresie `global` / `category` / `product` |
| `StockAllocation` | Jeden wiersz na parę `(order_item, warehouse)` — skąd realizowana jest pozycja i podstawa zwolnienia rezerwacji |
| `AvailabilityNotification` | Zapis klienta albo anonimowego adresu e-mail na powiadomienie o ponownej dostępności |
| `StockSync` | Jedna pełna synchronizacja stanów wysłana przez ERP do jednego magazynu: jej stan, chwila odczytu stanów i — po zakończeniu — co przyjęła i co zmieniła |
| `StockSyncItem` | Jedna przyjęta pozycja `(sku, quantity)` otwartej synchronizacji; usuwana, gdy synchronizacja się kończy |

## Ustawienia modułu

Dziewięć kluczy w grupie `inventory`:

| Kod | Typ | Wartość domyślna | Uwagi |
| --- | --- | --- | --- |
| `inventory.enabled` | boolean | `true` | Włączanie i wyłączanie modułu przez operatora (dla całej platformy); wyłączenie zachowuje każdy magazyn, stan i oczekujące powiadomienie |
| `inventory.display_mode` | string | `band` | Sposób pokazywania stanu w storefroncie: `exact` / `band` / `available_or_not` |
| `inventory.fulfilment_strategy` | string | `default_first` | `any` / `default_first` / `lowest_stock_first` / `highest_stock_first` / `defined_order` |
| `inventory.fulfilment_strategy_warehouse_order` | json | `[]` | Kolejność magazynów dla strategii `defined_order` |
| `inventory.global_threshold_high` | number | `100` | Łączny stan, od którego produkt ma „wysoki stan” |
| `inventory.global_threshold_medium` | number | `20` | Od którego ma „średni stan” |
| `inventory.global_threshold_low` | number | `1` | Od którego ma „niski stan”; poniżej jest niedostępny |
| `inventory.low_stock_alert_recipient_email` | string | `''` | Dla wszystkich kanałów liczy się wartość domyślnego kanału sprzedaży. Gdy puste, używana jest zmienna środowiskowa `INVENTORY_LOW_STOCK_RECIPIENT` |
| `inventory.allow_negative_stock` | boolean | `false` | Globalna zgoda na zamówienia poniżej stanu, dla kanału sprzedaży: dopóki jest `false`, żaden produkt nie przyjmuje zamówienia poniżej dostępnego stanu, niezależnie od flagi `backorderEnabled` |

## API publiczne

Trasy administracyjne są chronione przez `inventory:read` (odczyt) i `inventory:write` (zapis) —
własne kody modułu od 2026-08-29. Wcześniej wszystkie 21 tras wymagało `orders:read` i
`catalog:write`; zobacz **Uprawnienia** niżej.

Tabela wymienia wszystkie 22 trasy administracyjne (21 przed odczytem ostatniej synchronizacji z `specs/219-erp-stock-sync/`). Do 2026-08-29 wymieniała dziesięć i pomijała
zapis progów dla par (produkt, magazyn) oraz obie trasy zachowane dla zgodności wstecznej — to ten
rodzaj luki, który każda z czterech wcześniejszych poprawek uprawnień znajdowała na stronie modułu.

| Metoda i ścieżka | Uprawnienie | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/admin/inventory` | `inventory:read` | Wskaźniki na stronę główną: śledzone produkty, łączny stan, liczba produktów niedostępnych i z niskim stanem, sumy dla magazynów. Z `?recent=true` odpowiedź może mieć do minuty: tak pyta strona główna panelu, bo odczyt przechodzi przez cały stan |
| `GET /api/v1/admin/inventory/levels` | `inventory:read` | Lista produktów z łącznym stanem, rozbiciem na magazyny i przedziałem dostępności |
| `PUT /api/v1/admin/inventory/levels` | `inventory:write` | Ustawienie bezwzględnego stanu dla `(productId, warehouseId, variantId?)`; emituje `inventory.adjusted.v1` |
| `GET /api/v1/admin/inventory/products/:productId/variant-levels` | `inventory:read` | Warianty produktu ze stanem każdego z nich w każdym magazynie oraz sposób liczenia stanu produktu |
| `POST /api/v1/admin/inventory/products/:productId/split-stock` | `inventory:write` | Nadanie każdemu wariantowi produktu własnego stanu, z ilościami wszystkich wariantów w `levels` |
| `POST /api/v1/admin/inventory/products/:productId/share-stock` | `inventory:write` | Powrót produktu do stanu wspólnego dla wariantów, z ilościami podanymi w `levels` |
| `PUT /api/v1/admin/inventory/warehouse-low-stock-thresholds` | `inventory:write` | Progi niskiego stanu dla par (produkt, magazyn) |
| `GET /api/v1/admin/inventory/low-stock` | `inventory:read` | Produkty, których stan jest równy [progowi niskiego stanu](#kiedy-produkt-ma-niski-stan) albo niższy, także 0. Produkt z progami dla magazynów ma `lowStockThreshold` równe `null` i wymienia magazyny, których to dotyczy, w `warehouses`. `?limit=` (1–100) zwraca tylko pierwsze z nich, a `?recent=true` odpowiedź mającą do minuty |
| `GET /api/v1/admin/inventory/thresholds` | `inventory:read` | Odczyt progów przedziałów dostępności — globalnych, dla kategorii i dla produktów |
| `PATCH /api/v1/admin/inventory/thresholds` | `inventory:write` | Aktualizacja progów |
| `GET /api/v1/admin/warehouses[/:id]` | `inventory:read` | Lista i szczegóły magazynów |
| `POST/PATCH/DELETE /api/v1/admin/warehouses[/:id]` | `inventory:write` | Zarządzanie magazynami; usunięcie jest odrzucane, gdy magazyn jest domyślny dla kanału albo ma stan |
| `GET /api/v1/admin/sales-channels/:id/warehouses` | `inventory:read` | Magazyny przypisane do kanału |
| `POST/PATCH/DELETE /api/v1/admin/sales-channels/:id/warehouses[/:assignmentId]` | `inventory:write` | Przypisanie kanał ↔ magazyn, z najwyżej jednym magazynem domyślnym na kanał |
| `GET /api/v1/admin/inventory/availability-notifications` | `inventory:read` | Podgląd kolejki powiadomień o ponownej dostępności |
| `PATCH /api/v1/admin/inventory/availability-notifications/:id` | `inventory:write` | Anulowanie zapisu na powiadomienie |
| `POST /api/v1/admin/inventory/import` | `inventory:write` | Import stanów z CSV (`?dryRun=true` sprawdza dane bez zapisu); wiersz produktu, który liczy stan osobno dla każdego wariantu, jest odrzucany jako `stock_kept_per_variant` |
| `GET /api/v1/admin/inventory/stock-syncs/latest` | `inventory:read` | Ostatnia zatwierdzona synchronizacja stanów albo `null` |
| `PUT /api/v1/admin/inventory` | `inventory:write` | **Wycofywany** zapis w pierwotnym modelu z jednym stanem; deleguje do `StockLevelService.setOnHand` dla magazynu Default |
| `GET /api/v1/admin/inventory/legacy` | `inventory:read` | **Wycofywana** lista w pierwotnym modelu z jednym stanem |

### Trasy publiczne

| Metoda i ścieżka | Odbiorca | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/storefront/inventory/display-mode` | anonimowy | Jak kanał sprzedaży żądania pokazuje stan |
| `GET /api/v1/storefront/inventory/stock/:id` | anonimowy | Stan produktu, jaki może objąć zamówienie: ilość na stanie pomniejszona o rezerwacje, w magazynach, z których realizowane są zamówienia w kanale wywołującego (dodatkowo zawężonych do listy dozwolonych magazynów jego organizacji, jeśli jest ustawiona), a w `variants` stan każdego wariantu, gdy każdy ma własny; `404` dla produktu, którego wywołujący nie może zobaczyć, oceniane w kanale i języku żądania (tagi `Accept-Language` od największej wagi `q`, każdy dopasowany do języków kanału, w przeciwnym razie język domyślny kanału) |
| `POST /api/v1/storefront/inventory/notify-when-available` | anonimowy lub zalogowany | Zapisuje adres e-mail podany w treści żądania na powiadomienie o ponownej dostępności |
| `POST /api/v1/catalog/products/:id/notify-when-available` | zalogowany klient | Zapisuje adres e-mail konta klienta na powiadomienie o ponownej dostępności |

### Trasy dla kluczy API

Wymagają klucza API z zakresem `inventory:write`, który może mieć tylko klucz niepowiązany. Zobacz
*Synchronizacja stanów z ERP* niżej.

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `POST /api/v1/external/inventory/stock-syncs` | Rozpoczęcie synchronizacji |
| `PUT /api/v1/external/inventory/stock-syncs/:syncId/batches/:batchNumber` | Przyjęcie jednej paczki (zastępuje paczkę wysłaną wcześniej pod tym samym numerem) |
| `POST /api/v1/external/inventory/stock-syncs/:syncId/complete` | Zastosowanie przyjętych stanów |
| `GET /api/v1/external/inventory/stock-syncs/:syncId` | Stan i liczniki |

## Uprawnienia

`inventory:read` i `inventory:write`, należące do modułu od 2026-08-29.

Wcześniej wszystkie 21 tras administracyjnych wymagało kodów dwóch innych modułów — dziewięć odczytów
`orders:read`, a dwanaście zapisów `catalog:write`. Kto mógł edytować opis produktu, mógł tworzyć,
zmieniać nazwy i usuwać magazyny, nadpisywać stany, uruchamiać import CSV obejmujący stany wszystkich
produktów i przypisywać magazyny do kanałów sprzedaży lub je odłączać; a kto mógł czytać zamówienia,
mógł wyliczyć wszystkie magazyny i ich adresy. Żaden z tych kodów nie opisuje danych, do których daje
dostęp — a właśnie to rozstrzyga, kto jest właścicielem uprawnienia: osobno dla każdej trasy, a nie dla
modułu.

**Nie ma migracji danych**: rola, która miała dostęp do tych ekranów dzięki `catalog:write` albo
`orders:read`, musi jawnie dostać nowe kody na `/admin-roles`, gdzie manifest dodaje je
automatycznie. Przyznanie ich każdemu, kto ma stare kody, odtworzyłoby nadmierne uprawnienia, które
ten podział usuwa.

`backend/test/contract/inventory/permission-authority.test.ts` sprawdza oba kierunki i oba stare kody.

### Wycofywane trasy

Dwie pierwotne trasy są starsze niż opisane wyżej API dla wielu magazynów i zawsze dotyczą magazynu
Default utworzonego przy instalacji. Nic w platformie nie wywołuje żadnej z nich — żaden ekran panelu,
żadne wywołanie klienta API panelu, żadne dane początkowe, żaden skrypt — więc istnieją wyłącznie dla
własnych integracji wdrożeń. Nie opieraj na nich nowego kodu.

| Metoda i ścieżka | Przeznaczenie | Zastępstwo |
| --- | --- | --- |
| `PUT /api/v1/admin/inventory` | Ustawienie bezwzględnego stanu dla `(productId, variantId?)` w magazynie Default | `PUT /api/v1/admin/inventory/levels`, który przyjmuje jawne `warehouseId` |
| `GET /api/v1/admin/inventory/legacy` | Płaskie wiersze `stock_levels`, od najnowszych, z opcjonalnym filtrem `productId` | `GET /api/v1/admin/inventory/levels` — zawiera wszystko oprócz `variantId` i `updatedAt` |

`PUT` deleguje teraz do tej samej usługi co `PUT .../levels`, więc emituje `inventory.adjusted.v1` i
dla nieznanego produktu odpowiada `404`, zamiast zapisywać dla niego wiersz stanu. Zostanie usunięty,
gdy logi dostępu z produkcji albo właściciel wdrożenia potwierdzą, że nic go nie wywołuje.

## Stan produktu z wariantami {#variant-stock}

Warianty produktu albo **dzielą** stan produktu, albo **każdy ma własny**. To jedna reguła na produkt, wspólna dla wszystkich magazynów, sprawdzana w jednym miejscu (`services/stock-scope.ts`) przez składanie zamówienia, rezerwację i jej zwolnienie, stronę produktu, listy, feedy, filtr „dostępne”, powiadomienia i panel.

- **Stan wspólny**, domyślnie. Ilość ustawiona dla produktu służy wszystkim wariantom. Dwa warianty w jednym zamówieniu korzystają z tych samych sztuk: 3 czerwone i 3 niebieskie zostaną odrzucone, gdy zostało 5.
- **Stan osobny dla każdego wariantu.** Każdy wariant korzysta tylko z własnej ilości. Wariant bez ilości jest niedostępny, a ilość ustawiona dla samego produktu nigdzie się nie liczy. Pozycja zamówienia bez wariantu albo z usuniętym wariantem nie znajduje żadnego stanu.

**Co to zmienia.** Pierwsza ilość zapisana dla jednego wariantu produktu, także 0, sprawia, że produkt liczy stan osobno dla każdego wariantu, we wszystkich magazynach. Robi to *Nadaj każdemu wariantowi własny stan* w edytorze produktu (`POST …/products/:productId/split-stock`, które przyjmuje od razu ilości wszystkich wariantów), `PUT /api/v1/admin/inventory/levels` z `variantId`, [synchronizacja stanów](#stock-synchronisation-from-an-erp), która wymienia wszystkie warianty produktu niemającego stanu w innym magazynie, albo plik stanów (*Import / eksport*) z `variant_id`; raport z pliku wymienia każdy taki produkt. Plik zapisuje takie produkty po kilka naraz, każdy ze wszystkimi jego wierszami, więc duży plik nie wstrzymuje zamówień. Gdy baza zawiedzie w trakcie, zapisane wiersze zostają, raport wymienia każdy, który mógł się nie zapisać, a ten sam plik można wysłać jeszcze raz: ilość już zapisana niczego nie zmienia. Podaj od razu ilości wszystkich wariantów. Rezerwacja ani sprzedaż na zamówienie nigdy tego nie zmienia, usunięcie wariantu też nie: ilość usuniętego wariantu przestaje się liczyć, a produkt nadal liczy stan osobno dla każdego wariantu. `variantId`, które nie jest wariantem tego produktu, jest odrzucane. Gdy produkt liczy stan osobno dla każdego wariantu, ilość podana dla samego produktu jest odrzucana przez plik stanów z *Import / eksport* i przez plik jednego magazynu (`stock_kept_per_variant`), tak jak synchronizacja stanów zgłasza ją jako nieużytą: nie liczyłaby się do żadnej sumy.

**Otwarte zamówienia.** Gdy produkt zaczyna liczyć stan osobno, otwarte rezerwacje przechodzą na warianty, dla których powstały. Wariant może mieć wtedy więcej rezerwacji niż sztuk. To stan prawdziwy: jest pokazywany bez zmian, a wariantu nie można kupić, dopóki stan nie pokryje rezerwacji. Pozycja zamówienia bez wariantu zostaje zarezerwowana na produkcie. Anulowanie oddaje sztuki tam, gdzie są w tej chwili zarezerwowane. Rezerwacja wariantu, który w międzyczasie usunięto, przechodzi na wiersz tego wariantu, który przestaje się liczyć zaraz po zapisaniu zmiany, przez którą produkt zaczął liczyć stan osobno, tak jak wiersze usuniętych wariantów: nie wchodzi do żadnej sumy ani do eksportu stanów, a anulowanie nadal oddaje sztuki właśnie tam. Wiersz, który usunięty wariant zachował z wcześniejszego okresu, również wtedy przestaje się liczyć. Gdyby ten krok się nie powiódł, zmiana i tak zostaje zapisana, a moduł dokończy go przy następnym starcie. Ilość zapisywana dla wariantu, którego wiersz już nigdzie się nie liczy, bo wariant usunięto, gdy zapis czekał, jest odrzucana, zamiast trafić tam, gdzie nigdy nie zostałaby sprzedana: `PUT /api/v1/admin/inventory/levels` odpowiada `422`, a plik stanów zgłasza ten wiersz jako `unknown variant_id` i zapisuje pozostałe.

**Dwóch operatorów.** `PUT /api/v1/admin/inventory/levels` przyjmuje opcjonalne `expectedStockMode` (`shared` albo `per_variant`), czyli sposób liczenia stanu, który widział wywołujący. Gdy ktoś go w tym czasie zmienił, nic nie jest zapisywane, a odpowiedź to `409 STOCK_MODE_CHANGED`. Edytor produktu zawsze wysyła to pole. `split-stock` odpowiada tak samo, gdy każdy wariant ma już własny stan. Gdy w tym czasie dodano albo usunięto wariant, odpowiada `409 STOCK_VARIANTS_CHANGED` i niczego nie zmienia.

**Powrót do stanu wspólnego.** `POST /api/v1/admin/inventory/products/:productId/share-stock` przyjmuje ilość, którą produkt ma **teraz**, łącznie dla wszystkich wariantów:

```json
{ "levels": [{ "warehouseId": "00000000-0000-4000-8000-00000000d017", "onHand": 12 }] }
```

Ilość zapisana na produkcie nie liczyła się w tym czasie i może być dawno nieaktualna, dlatego nigdy nie wraca do sprzedaży sama: pominięty magazyn dostaje 0, a odpowiedź wymienia takie magazyny w `zeroedWarehouses`. Ilości wariantów są zerowane. Otwarte rezerwacje zostają na swoim miejscu i pomniejszają stan wspólny. Wpis audytu `stock_level.share_product_stock` zachowuje wszystkie ilości sprzed zmiany. Ilość wariantu zapisana w tej samej chwili albo zostaje wyzerowana razem z innymi, albo sprawia, że produkt znowu liczy stan osobno; nigdy nie zostaje tam, gdzie się nie liczy.

**Alerty.** Obie zmiany porównują to, co produkt miał przed zmianą i po niej, łącznie albo w każdym magazynie, z jego [progiem niskiego stanu](#kiedy-produkt-ma-niski-stan).

**W edytorze produktu.** Zakładka *Magazyn* produktu z wariantami ma sekcję **Stan według wariantów**: jeden wiersz na wariant, z jego stanem, rezerwacjami podzielonymi na [jeszcze niewysłane i wysłane](#counting-the-shelf), liczbą sztuk, które można zamówić, i polem na nową ilość, dla magazynu wybranego nad tabelą. Dopóki stan jest wspólny, sekcja ma zamiast tego przycisk **Nadaj każdemu wariantowi własny stan**. Jego okno przyjmuje ilości wszystkich wariantów w każdym magazynie, obok obecnego stanu produktu, i zapisuje je razem, więc żaden wariant nie staje się po drodze niedostępny. Mówi też, że ilość podana dla produktu przestanie się liczyć, ile zarezerwowanych sztuk przejdzie na swoje warianty i co od tej pory musi wysyłać ERP. Puste pole oznacza 0, a każdy wariant potrzebuje co najmniej jednej ilości. O ilość wpisaną i niezastosowaną edytor pyta przed wyjściem z produktu. Gdy każdy wariant ma już własny stan, sekcja *Stan według magazynu* pokazuje sumy wariantów i nie przyjmuje ilości, a **Wróć do wspólnego stanu** pyta, ile sztuk produkt ma w każdym magazynie, i podpowiada łączny stan jego wariantów.

## Flagi produktu

Pięć nowych pól w `products`, zapisywanych przez `PATCH /api/v1/admin/catalog/products/:id`; zakładka Magazyn edytora produktu przygotowuje je i zapisuje jednym przyciskiem **Zapisz** edytora, w `changes.product` żądania `PUT /api/v1/admin/catalog/products/:id/scoped-values`:

- `manageStock` (domyślnie `true`) — gdy `false`, storefront traktuje produkt jako zawsze dostępny, a
  koszyk i zamówienia w ogóle pomijają rezerwację.
- `backorderEnabled` (domyślnie `false`) — gdy `true`, a `inventory.allow_negative_stock` jest włączone dla kanału, checkout przy zerowym stanie jest akceptowany;
  powstały wiersz `stock_allocations` ma `is_backorder = true`.
- `lowStockThreshold` — opcjonalna liczba całkowita, próg łącznego stanu produktu; gdy null, liczy się
  najwyższy domyślny próg jego magazynów. Używany, gdy `lowStockThresholdMode` ma wartość `cumulative`;
  przy `per_warehouse` każdy magazyn ma własny próg. Zobacz
  [Kiedy produkt ma niski stan](#kiedy-produkt-ma-niski-stan).
- `fulfilmentStrategy` — nadpisanie strategii globalnej dla produktu.
- `fulfilmentStrategyWarehouseOrder` — przy strategii `defined_order` uporządkowana lista UUID
  magazynów.

## Wyznaczanie przedziału dostępności

Wyszukiwanie progów w trzech zakresach `(product, category[], global)` odbywa się osobno dla każdego
klucza (high / medium / low), więc produkt może nadpisać tylko `low`, dziedzicząc `high` i `medium` z
wartości globalnych. Mechanizm znajduje się w
`packages/modules/inventory/src/backend/services/threshold-resolver.ts` i jest czystą funkcją w pełni
pokrytą testami jednostkowymi.

Osobny mechanizm przypisuje
liczbie sztuk jeden z przedziałów `high | medium | low | out_of_stock | available` (`available` to
osobna kategoria dla `manageStock = false`).

Odpowiedź o stanie dla sklepu, `GET /api/v1/storefront/inventory/stock/:id`, liczy sztuki, które zamówienie
może jeszcze objąć: w każdym magazynie ilość na stanie pomniejszoną o rezerwacje, według reguły składania
zamówienia. Produkt z 7 sztukami na stanie, z których wszystkie są zarezerwowane, jest tam niedostępny, a sklep
proponuje *Powiadom mnie*. Panel administracyjny pokazuje osobno ilość na stanie i ilość zarezerwowaną.
Liczba jest sumą z tych magazynów, więc przy strategii realizacji, która bierze pozycję tylko z jednego magazynu
(każda poza `default_first`), zamówienie może zostać odrzucone, chociaż suma na nie wystarcza.

Zewnętrzne API katalogu i feedy produktowe odpowiadają według tych samych sztuk dla swojego kanału, tak samo jak
powiadomienie o dostępności opisane niżej. Klucz API powiązany z organizacją dostaje odpowiedź dla tej organizacji, a feed nie należy do
żadnej, więc liczy wszystkie magazyny swojego kanału.

## Strategie realizacji

Pięć strategii znajduje się w `fulfilment-strategy-resolver.ts`:

| Strategia | Działanie |
| --- | --- |
| `any` | Wybiera pierwszy magazyn (według kodu, leksykograficznie), który w całości pokrywa pozycję |
| `default_first` | Jedyna strategia, która dzieli pozycję między magazyny; najpierw magazyn domyślny, potem pozostałe według kodu |
| `lowest_stock_first` | Magazyn z najmniejszym wystarczającym `available` (remisy według kodu) |
| `highest_stock_first` | Magazyn z największym `available` (remisy według kodu) |
| `defined_order` | Przechodzi skonfigurowaną listę magazynów w podanej kolejności; wygrywa pierwszy wystarczający |

`defined_order` wymaga co najmniej jednego magazynu na liście. Ustawienia, organizacja i produkt nie zapiszą tej
strategii bez niego (`422 FULFILMENT_WAREHOUSE_ORDER_REQUIRED`). Gdy zapisano ją tak wcześniej albo listę
przywrócono do wartości domyślnej, zamówienia biorą towar jak przy `default_first`. Lista, która wymienia tylko
magazyny niedostępne dla zamówienia, obowiązuje bez zmian: takie zamówienie jest odrzucane.

Gdy `backorderEnabled = true` (i `inventory.allow_negative_stock` jest włączone), każda z pięciu strategii pozwala złożyć zamówienie, a brakująca część
jest oznaczana jako sprzedaż na zamówienie w magazynie pierwszego wyboru. Dla `lowest_stock_first` i `highest_stock_first`
jest nim magazyn z największym `available` (remisy według kodu), który bierze całą pozycję.

Składanie zamówienia zapisuje jeden wiersz `stock_allocations` dla każdej pozycji. Anulowanie
zamówienia oddaje ten stan: zwolnienie dla każdej alokacji zmniejsza `stock_levels.reserved`
i zapisuje `released_at`. Co je uruchamia i co się dzieje, gdy nie może się zakończyć, opisuje
następna sekcja.

## Z których magazynów zamówienie bierze towar

Jedno pytanie, na które odpowiada jedno miejsce: `InventoryStockReadPort.listOrderWarehouses(salesChannelId, organizationId)`.

1. Aktywne magazyny przypisane do kanału sprzedaży zamówienia albo magazyn domyślny, gdy kanał nie ma żadnego.
2. Z nich te, które są przypisane do organizacji zamówienia, jeśli ma ona jakieś przypisane.

Gdy po kroku 2 nic nie zostaje, nie da się zamówić niczego, co ma stan magazynowy: składanie zamówienia
odpowiada `409 STOCK_UNAVAILABLE` i podaje produkt. Administrator, który składa zamówienie, dostaje w
`error.details.code` wartość `no_warehouse_for_organization` i komunikat, że powodem są przypisane magazyny;
kupujący czyta komunikat taki, jak przy każdym braku towaru.

O tę metodę pytają składanie zamówienia, koszyk, odpowiedź o stanie dla sklepu, powiadomienie o dostępności,
zewnętrzne API katalogu i feedy produktowe. Moduł, który mówi kupującemu, ile może
objąć zamówienie, też o nią pyta, a pustą odpowiedź czyta jako *nic*, nigdy jako *bez ograniczeń*.
`listChannelWarehouses` odpowiada tylko na krok 1.

## Rezerwacja i zwolnienie

`OrderService.placeOrder` w transakcji składania zamówienia blokuje wiersze stanów całego koszyka
jednym `SELECT … FOR UPDATE`: każdy wiersz `(product_id, variant_id, warehouse_id)` pozycji ze
śledzonym stanem, w każdym magazynie kandydującym kanału, rosnąco według produktu, wariantu (najpierw
wiersze bez wariantu) i magazynu — w tej samej kolejności, w jakiej blokują je zakończenie
synchronizacji stanów i zwolnienie przy anulowaniu. Dla produktu,
którego warianty dzielą stan, są to wszystkie wiersze produktu, bo każdy może mieć rezerwacje. Produkt bez śledzenia stanu niczego nie blokuje.
Każda pozycja jest planowana względem tego, co zostawiły pozycje przed nią w koszyku, więc dwie
pozycje tego samego produktu nie mogą obiecać tych samych sztuk. Magazyn domyślny jest wyznaczany z
`warehouse_channel_assignments` dla kanału sprzedaży zamówienia. Równoczesne zamówienia są
wykonywane po kolei; to, które przegra, kończy się `409 STOCK_UNAVAILABLE`, chyba że produkt ma
`backorderEnabled = true`, a `inventory.allow_negative_stock` jest włączone dla kanału — wtedy pozycja przechodzi z `is_backorder = true`.

**Przed zamówieniem.** `inventoryOrderabilityPort.shortagesFor` odpowiada, które pozycje koszyka zostałyby
odrzucone przy składaniu zamówienia, i nie zakłada przy tym blokady: te same magazyny kanału, te same
liczone wiersze pomniejszone o rezerwacje, te same strategie, a każda pozycja oceniana jest względem tego, co
zostawiły poprzednie. O odrzuconej pozycji mówi, czy produkt jest wyprzedany, czy zostało za mało sztuk; ile
można zamówić, podaje tylko wtedy, gdy `inventory.display_mode` ma wartość `exact`. Koszyk pyta o każdą
pokazywaną pozycję (zobacz stronę Koszyki).

Zwolnienie jest **działaniem następczym** anulowania. Moduł `orders` zapisuje je w tej samej
transakcji co status anulowania, podejmuje próbę w tym samym żądaniu i ponawia je w tle, aż się
zakończy — nieudane zwolnienie nie zostawia więc już anulowanego zamówienia, które trzyma stan
i którego nic nie może zwolnić. Obok zapisywane jest zwolnienie limitu kredytowego; oba są od
siebie niezależne i niepowodzenie jednego nie wstrzymuje drugiego. Działania następcze,
powiadomienie na stronie zamówienia w panelu oraz polecenie dla operatora, które naprawia
zamówienia pozostawione przez wcześniejszą wersję, opisuje strona modułu `orders`.

Sam zapis należy do tego modułu: `InventoryReservationApplyPort.releaseForOrderItems`
(`@endora-commerce/mod-inventory/ports`) aktualizuje `stock_allocations` i `stock_levels`
w transakcji otwartej przez wywołującego, więc zmniejszenie licznika i zapis `released_at` to
jedna operacja. Jest idempotentny — już zwolnione wiersze są pomijane dzięki
`released_at IS NULL`, więc ponowienie niczego nie zwalnia drugi raz — i nigdy nie sprowadza
`reserved` poniżej zera. Po zatwierdzeniu tej transakcji moduł `orders` wywołuje `announceRelease`,
które powiadamia klientów czekających na jeden z tych produktów.

Dopóki moduł `inventory` jest wyłączony, nic nie jest zwalniane: wiersze alokacji i liczniki
zostają dokładnie takie, jakie były, oczekiwanie nie liczy się jako nieudana próba, a zwolnienie
wykonuje się w ciągu minuty od ponownego włączenia modułu.

### Kiedy stan maleje {#stock-goes-down}

Sztuki zamówienia są rezerwowane przy jego złożeniu. **Gdy zamówienie zostanie wysłane, są zdejmowane ze stanu**: *Na stanie* i *Zarezerwowane* maleją o ilości z zamówienia, więc *Można zamówić* w tej chwili się nie zmienia. Każda sztuka jest zdejmowana raz:

- Zamówienie jest wysłane, gdy wejdzie w status wybrany w ustawieniu **Status zamówienia, w którym towar jest wysłany** (*Ustawienia* → *Zamówienia*, `orders.stock.sent_status`, domyślnie *Przesyłka wysłana*), albo w status *Zakończone*, który liczy się zawsze, **ze statusu, który nie jest statusem wysłania**. Przejście z jednego statusu wysłania do innego, na przykład z *Przesyłka wysłana* do *Zakończone*, niczego nie zdejmuje. Jeśli wybranego statusu już nie ma, ekran ustawień o tym ostrzega, a stan zdejmuje tylko *Zakończone*.
- Zamówienie cofnięte z wysłanego, na przykład do *Wstrzymane*, nie odzyskuje swoich sztuk. Ponowne wysłanie niczego nie zdejmuje drugi raz.
- *Na stanie* nigdy nie spada poniżej 0, podobnie *Zarezerwowane*.
- Produkt, który przy wysłaniu zamówienia osiąga swój próg niskiego stanu, dostaje jeden alert dla tego zamówienia, bez względu na liczbę pozycji.

**Anulowanie wysłanego zamówienia niczego nie oddaje na stan.** Sztuki opuściły magazyn, więc anulowanie niczego nie dodaje do *Na stanie*. Okno anulowania wysłanego zamówienia o tym mówi i wymienia produkty oraz ilości. **Gdy przesyłka wróci, dodaj je ręcznie**, w zakładce *Magazyn* produktu.

**Zamówienie w statusie wysłania, którego sztuk nigdy nie zdjęto ze stanu,** zachowuje rezerwację, dopóki nie zostanie wysłane ponownie. To zamówienie wysłane przed aktualizacją, zamówienie utworzone od razu w statusie wysłania i zamówienie wysłane przy wyłączonym przełączniku opisanym niżej. Przejście między statusami wysłania niczego nie zdejmuje. Cofnięcie do statusu, który nie jest statusem wysłania, i ponowne wysłanie zdejmuje wtedy jego sztuki, raz. Anulowanie zwalnia jego rezerwację, jak przed wprowadzeniem tej zmiany, i niczego nie dodaje do *Na stanie*. Okno anulowania mówi jednym zdaniem, że sztuki nie wrócą same na stan i że po anulowaniu trzeba sprawdzić stan. Zamówienia wysłane przed aktualizacją rozlicza się tak, jak [opisano niżej](#settling-sent-before-upgrade).

**Zwrot nie przywraca stanu.** Przyjęcie ani rozliczenie zgłoszenia zwrotu nie zmienia żadnej liczby stanu. Sztuki, które wróciły, dodaj ręcznie, gdy je sprawdzisz.

**Z ERP.** Zamówienie, które potwierdził Twój ERP (jego odwołanie zewnętrzne z tego systemu ma stan `synced`), zostaje dla ERP w każdym magazynie, który obejmuje [synchronizacja stanów](#stock-synchronisation-from-an-erp) tego ERP. Jego sztuki pozostają zarezerwowane do najbliższej synchronizacji ERP, która zapisuje własne stany ERP i zwalnia je. Anulowanie takiego zamówienia po wysłaniu tutaj też niczego tu nie zmienia: jego sztuki pozostają zarezerwowane do tej synchronizacji, bo stany z ERP już ich nie zawierają. Okno anulowania nie wymienia wtedy niczego do dodania ręcznie: mówi tylko, że sztuki nie wrócą same na stan, i że po anulowaniu trzeba sprawdzić stan. Każde inne zamówienie jest zdejmowane ze stanu przy wysłaniu, także w sklepie z ERP. Dotyczy to również zamówienia, które ERP potwierdza dopiero po jego wysłaniu: platforma zdjęła już jego sztuki, a najbliższe stany z ERP nadal je liczą, bo ERP nie wie, że zamówienie wyjechało. Do tej synchronizacji *Można zamówić* jest **za wysokie** o sztuki zamówienia. Trwa to od wysłania do pierwszej synchronizacji po tym, jak ERP ma zamówienie.

**Przełącznik.** **Zdejmuj wysłane sztuki ze stanu** (`orders.stock.consume_on_sent`, domyślnie włączony) wyłącza to wszystko. Gdy jest wyłączony, sztuki wysłanego zamówienia zostają w *Na stanie* i *Zarezerwowane* do inwentaryzacji albo synchronizacji, a anulowanie oddaje rezerwację, jak przed wprowadzeniem tej zmiany. Wyłączenie nie cofa niczego, co już zdjęto, a ponowne włączenie nie zdejmuje niczego z zamówienia wysłanego w tym czasie, dopóki to zamówienie nie zostanie wysłane ponownie. Nie działa, gdy moduł *Magazyn* jest wyłączony; zamówienie wysłane w tym czasie jest zdejmowane ze stanu po powrocie modułu.

**Zamówienia wysłane przed aktualizacją nie są zdejmowane ze stanu same.** Ich sztuki zostają w *Na stanie* i *Zarezerwowane*, a ekrany stanów liczą je jako *Wysłane, jeszcze nie zdjęte ze stanu*. Przeniesienie takiego zamówienia do *Zakończone* niczego nie zdejmuje, a anulowanie zwalnia jego rezerwację, jak opisano wyżej. Rozlicz je raz, jak [opisano niżej](#settling-sent-before-upgrade).

### Rozliczenie zamówień wysłanych przed aktualizacją {#settling-sent-before-upgrade}

Zamówienia wysłane przed 0.118.0 wciąż trzymają sztuki w rezerwacji, a *Na stanie* wciąż je liczy. Ekran **Stany zamówień wysłanych przed aktualizacją** (`/orders/stock-settlement`) rozlicza je raz. Nie ma go w menu bocznym: znajduje go paleta poleceń (*Rozlicz stany zamówień wysłanych przed aktualizacją*), prowadzi do niego liczba *Wysłane, jeszcze nie zdjęte ze stanu* w zakładce *Magazyn* produktu, a także komunikat przy **Zdejmuj wysłane sztuki ze stanu**, dopóki takie zamówienia czekają. Wymaga uprawnienia **Zarządzanie stanami i magazynami** (`inventory:write`); numery zamówień widzą tylko role, które mogą też czytać zamówienia. Rozliczenie obejmuje zamówienia wszystkich klientów, więc administrator, który widzi tylko część klientów (przedstawiciel handlowy), dostaje odmowę i nie prowadzi go tam zakładka *Magazyn* ani komunikat. Działa tylko wtedy, gdy ten przełącznik jest włączony, a *Magazyn* jest włączony. Nic nie jest rozliczane samo. Daty na ekranie są podane w strefie czasowej domyślnego kanału sprzedaży, ustawianej na stronie tego kanału, a przy każdej godzinie widnieje nazwa strefy.

**Przygotuj podgląd.** Przygotowanie nie zmienia stanów. Dla każdego wysłanego zamówienia, które wciąż trzyma sztuki, podgląd wyznacza jeden wynik na pozycję, na podstawie historii stanu od wysłania:

- **Zdjęte ze stanu** — nic nie policzyło wiersza od wysłania: sztuki schodzą z *Na stanie* i *Zarezerwowane*, jakby zamówienie wysłano dziś.
- **Zwolniona rezerwacja** — ręczne liczenie albo synchronizacja z ERP po wysłaniu już pominęły je w *Na stanie*: zwalniana jest tylko rezerwacja, a *Można zamówić* rośnie.
- **Zostawione najbliższej synchronizacji z ERP** — zamówienie potwierdził Twój ERP, który synchronizuje ten magazyn: rozliczy je jego najbliższa synchronizacja.
- **Do Twojej decyzji** — z historii nie wynika, czy *Na stanie* wciąż obejmuje te sztuki, na przykład gdy wiersz policzono ręcznie po wysłaniu.

Podgląd pokazuje te sumy, produkty, którym rośnie *Można zamówić*, oraz każdą pozycję z jej powodem; pozycje można filtrować według wyniku i powodu. W zakładce *Do decyzji* potwierdź pozycję dopiero po policzeniu półki, gdy *Na stanie* nie obejmuje już jej sztuk: wybierz **Zwolnij rezerwację (stan zgodny z półką)**, dla jednej pozycji albo dla zaznaczonych. Jeśli *Na stanie* wciąż je obejmuje, mogą zostać sprzedane dwa razy. Potwierdzenie zwalnia rezerwację i nigdy niczego nie zdejmuje z *Na stanie*. Podgląd, który nie ma czego zapisać, mówi to i nie proponuje wykonania.

**Wykonaj.** **Wykonaj…** mówi, o ile sztuk zmniejszy się *Na stanie*, o ile *Zarezerwowane*, w ilu produktach, i że tego nie można cofnąć; zaznacz pole, aby kontynuować. Niepotwierdzone pozycje do decyzji i pozycje zostawione ERP zachowują rezerwację. Rozliczenie biegnie w tle partiami, z paskiem postępu. Każda pozycja jest najpierw sprawdzana ponownie: pozycja, której zamówienie anulowano albo cofnięto, której wiersz policzono lub zsynchronizowano po podglądzie, albo której zamówienie potwierdził w tym czasie ERP, zostaje bez zmian i jest pokazana jako *Zmienione od podglądu*. Potwierdzona przez Ciebie pozycja zwalnia rezerwację tylko wtedy, gdy nic nie policzyło jej wiersza po potwierdzeniu. Jeśli partia się nie powiedzie, zostaje w całości wycofana; **Kontynuuj wykonywanie** idzie dalej od tego miejsca. Na końcu ekran pokazuje, co zapisano, co zmieniło się od podglądu i czy cokolwiek zapisano inaczej, niż pokazał podgląd. Jeden e-mail o niskich stanach obejmuje całe rozliczenie, a kto czeka na produkt, który zwolniona rezerwacja znów udostępniła, dostaje jedno powiadomienie.

**Towar, który wrócił i nie został przyjęty na stan, trzeba przyjąć ręcznie po rozliczeniu.** Rozliczenie nie widzi paczki, która wróciła: dodaj jej sztuki w zakładce *Magazyn* produktu.

**Z ERP zsynchronizuj stany przed przygotowaniem podglądu.** Podgląd czyta historię stanu: pozycja, której wiersz synchronizacja odczytała po wysłaniu, jest zwalniana (albo trafia do Twojej decyzji, gdy warianty produktu mają osobne stany) zamiast zdejmowana, bo ten odczyt już pominął sztuki w *Na stanie*. Synchronizacja, która przyjdzie po podglądzie, zmienia pozycję, a wykonanie zostawia ją jako *Zmienione od podglądu*. Zsynchronizuj, przygotuj podgląd, a potem wykonaj bez synchronizacji pomiędzy.

Bez ekranu administracyjnego `pnpm run cli orders stock-settlement` przygotowuje ten sam podgląd, `--apply --settlement=<id>` go wykonuje, a `--abandon` go zamyka.

### Liczenie półki, gdy zamówienia wychodzą {#counting-the-shelf}

*Na stanie* to to, co jest w magazynie, poza sztukami wysłanych zamówień, których jeszcze nie zdjęto ze stanu. Ekrany stanów pokazują obok trzy liczby dla każdego magazynu:

- **Zarezerwowane, jeszcze niewysłane** — sztuki zamówień, które nie opuściły magazynu. Leżą na półce.
- **Wysłane, jeszcze nie zdjęte ze stanu** — sztuki wysłanych zamówień, które *Na stanie* nadal liczy: zamówień wysłanych przed aktualizacją, zamówień potwierdzonych przez ERP, których jego najbliższa synchronizacja jeszcze nie rozliczyła, zamówień wysłanych przy wyłączonym przełączniku i zamówień, których zdjęcie ze stanu jeszcze czeka, na przykład na ponowne włączenie modułu *Magazyn*. Nie ma ich już na półce.
- **Można zamówić** — *Na stanie* minus wszystko, co zarezerwowane. Liczba ujemna oznacza sprzedaż na zamówienie (backorder).

Obie liczby zarezerwowanych zawsze sumują się do wszystkich zarezerwowanych. Liczą zamówienia każdej organizacji, niezależnie od tego, które organizacje widzi administrator, bo stan magazynowy jest wspólny dla wszystkich.

**Co wpisać po policzeniu półki.** Wpisz to, co jest na półce, **plus** sztuki wysłane i jeszcze niezdjęte ze stanu. Gdy w magazynie są takie sztuki, edytor produktu mówi o tym pod polem ilości: *Wpisz stan z półki plus N: sztuki już wysłane, które stan magazynowy jeszcze liczy, do rozliczenia zamówienia albo najbliższej synchronizacji z ERP.* Na przykład przy 8 sztukach na półce i 2 wysłanych, jeszcze niezdjętych, wpisz 10: *Można zamówić* pokaże wtedy to, co naprawdę jest wolne. Wpisanie samych 8 sztuk z półki odjęłoby 2 wysłane sztuki dwa razy, raz teraz i raz przy rozliczeniu ich zamówienia. Gdy podpowiedzi nie ma, wpisz to, co jest na półce.

Liczby zwracają `GET /api/v1/admin/inventory/levels` (`reservedNotSent`, `reservedSent` i `available` dla każdego magazynu oraz ich sumy `cumulative…`) i `GET /api/v1/admin/inventory/products/:productId/variant-levels` (to samo dla każdego poziomu oraz `sentByWarehouse` dla każdego wariantu). `inventory` pyta moduł `orders` o wysłane pozycje pokazanych produktów przez `orderReadPort.listSentLines` i sam sumuje otwarte rezerwacje tych pozycji; odpowiedzi zawierają wyłącznie sumy. Rezerwacja zdjęta ze stanu nie jest już otwarta, więc nie ma jej wśród nich. Rezerwacja utworzona przed 0.118.0 nie zapisała wiersza stanu; jest liczona na wierszu produktu, wariantu i magazynu swojej pozycji, tak jak liczy ją zwolnienie rezerwacji. Gdy `orders` nie może odpowiedzieć, obie trasy odpowiadają `503`, zamiast pokazać 0 wysłanych sztuk.

**Dla integratorów.** Zdjęcie sztuk ze stanu to `InventoryReservationApplyPort.consumeForOrderItems` (`@endora-commerce/mod-inventory/ports`), działanie następcze `stock.consume` pierwszego wejścia zamówienia w status wysłany, ponawiane tak jak zwolnienie. Zapisuje w rezerwacji `consumed_at` i `released_at` z jedną chwilą, więc każdy odczyt otwartych rezerwacji przestaje ją liczyć. Blokuje rezerwacje rosnąco według id, a potem wiersze stanu rosnąco według (produkt, wariant, magazyn), w kolejności, w jakiej biorą je wszystkie inne zapisy stanu. Jedna obsługa stanu zamówienia wykonuje czekające zdjęcie ze stanu przed zwolnieniem tego samego zamówienia, bez względu na to, które przyjdzie pierwsze. To, które systemy źródłowe synchronizują które magazyny, jest zapisane w `stock_sync_sources`, przez każdą zakończoną synchronizację, która podaje swój `sourceSystem`.

## Synchronizacja stanów z ERP {#stock-synchronisation-from-an-erp}

ERP, w którym są prawdziwe stany, wysyła je **w całości**, według własnego harmonogramu, a platforma
ma potem dokładnie te stany. Produkt pominięty przez ERP dostaje 0: brak w pełnej synchronizacji
oznacza *brak towaru* i nie ma przełącznika, który by to wyłączał. Pełne stany to kilka tysięcy
pozycji, więc przychodzą w numerowanych paczkach, a nic się nie zmienia, dopóki ERP nie zgłosi końca
synchronizacji.

**SKU musi się zgadzać dokładnie, więc drobna różnica zeruje produkt.** SKU różniące się od SKU
produktu wielkością liter albo spacją nie pasuje do żadnego produktu: jest zgłaszane jako nieznane,
a produkt, którego dotyczyło, liczy się jako pominięty — jego stan zostaje ustawiony na 0.

**Synchronizacja krok po kroku.**

1. `POST /api/v1/external/inventory/stock-syncs` z `snapshotAt` — chwilą, w której ERP **odczytał**
   stany — i opcjonalnie `warehouseCode` (bez niego magazyn domyślny) oraz `sourceSystem`. Odpowiedź
   zawiera `syncId`.
2. `PUT …/stock-syncs/{syncId}/batches/{n}` dla `n` = 1, 2, … z
   `{ "items": [ { "sku": "…", "quantity": 12 } ] }`, najwyżej 1000 pozycji w paczce i 1000 paczek.
   Paczki mogą przychodzić w dowolnej kolejności i równolegle. Ponowne wysłanie numeru zastępuje tę
   paczkę, więc ponowienie po przekroczeniu czasu jest bezpieczne. Każda odpowiedź wymienia SKU, którym
   nie odpowiada żaden produkt ani wariant.
3. `POST …/stock-syncs/{syncId}/complete` z `{ "batchCount": n }`. W jednej transakcji każdy
   wymieniony produkt dostaje swoją ilość, a każdy inny stan magazynu na poziomie produktu dostaje 0.
   Ponowne zatwierdzenie zwraca to samo i niczego nie stosuje drugi raz.

**Co jest odrzucane i co wtedy zostaje.** Zatwierdzenie z brakującą paczką albo z paczką o numerze
większym niż `batchCount` jest odrzucane z `409 STOCK_SYNC_INCOMPLETE`, z numerami tych paczek; nic się
nie zmienia, a synchronizacja pozostaje otwarta, więc ERP dosyła brakujące paczki i zatwierdza
ponownie. Synchronizacja, w której nie rozpoznano żadnego produktu, jest odrzucana z
`422 STOCK_SYNC_EMPTY` — pusta albo błędnie zakluczona synchronizacja nie może wyzerować całego
magazynu. To samo SKU wysłane dwa razy, w jednej paczce albo w dwóch, jest odrzucane z
`422 STOCK_SYNC_DUPLICATE_SKU`. Synchronizacja niezatwierdzona w ciągu 60 minut od rozpoczęcia wygasa,
a rozpoczęcie nowej w tym samym magazynie zastępuje otwartą; w obu przypadkach poprzednia niczego nie
zmienia i od tej chwili odpowiada `409 STOCK_SYNC_NOT_OPEN`. Wygaśnięcie jest zauważane przy
następnym użyciu synchronizacji — nie ma timera — a wygasła synchronizacja niczego nie zmienia
niezależnie od tego, czy ktoś to zauważył.

**Pozycje.** SKU musi być dokładnie równe SKU produktu albo wariantu. Nieznane SKU nie odrzuca
paczki: jest zgłaszane i pomijane. Ilość ujemna jest zapisywana jako 0; ułamek jest odrzucany.

**Produkty z wariantami.** Wyślij SKU wariantów, aby każdy miał własny stan,
albo SKU produktu, gdy warianty mają wspólny stan.

- **Stan jest wspólny, a synchronizacja wymienia wszystkie warianty**: od tej synchronizacji każdy
  wariant ma własny stan, w każdym magazynie, a otwarte rezerwacje przechodzą na swoje warianty.
  Dzieje się tak tylko wtedy, gdy produkt nie ma stanu w innym magazynie, bo tamta ilość przestałaby
  się liczyć.
- **Stan jest wspólny, a w synchronizacji brakuje wariantu albo produkt ma stan w innym magazynie**:
  nic się nie przełącza. Stan produktu w tym magazynie to odtąd **suma wymienionych wariantów** albo
  ilość wysłana pod jego własnym SKU, jeśli synchronizacja ją zawiera. Można z niego sprzedać każdy
  wariant. Produktowi ze stanem w kilku magazynach najpierw nadaj własne stany wariantów w edytorze
  produktu.
- **Produkt liczy już stan osobno dla każdego wariantu**: wymienione warianty dostają swoją ilość,
  a wariant **pominięty dostaje 0** w tym magazynie, tak jak pominięty produkt. Wariant, który się
  wyprzedał, lepiej wyślij z ilością 0, niż pomiń: stan będzie taki sam, a synchronizacja zgłosi
  wtedy tylko to, czego zabrakło przez pomyłkę.
- **Produkt liczy stan osobno dla każdego wariantu, a synchronizacja nie wymienia żadnego z nich**:
  gdy pomija cały produkt albo wysyła jego SKU z ilością 0, wszystkie warianty dostają 0 w tym
  magazynie. Ilość większa od 0 nie jest używana, bo nie wiadomo, których wariantów dotyczy;
  warianty zachowują swoje ilości.

Podsumowanie wymienia te produkty i warianty w `variantStock`, a ekran magazynu pokazuje je przy
ostatniej synchronizacji. Gdy synchronizacja przełączyła produkt, ustawiła pominiętemu wariantowi 0
albo nie mogła użyć tego, co dostała, operator dostaje też e-mail transakcyjny **Stany wariantów po
synchronizacji stanów** (`stock_sync_variants`), wysyłany do odbiorcy alertów o niskim stanie.
Kolejny e-mail jest wysyłany tylko wtedy, gdy pojawi się SKU, którego nie zgłosiła poprzednia
synchronizacja tego magazynu. `variantStock` wymienia pierwsze 100 SKU każdego rodzaju i podaje ich
liczbę, więc SKU, które zastąpi inne poza pierwszą setką, pozostanie niezauważone.

**Zamówienia.** Synchronizacja zapisuje tylko `on_hand`; `reserved` nadal odejmuje zamówienia złożone
na platformie, więc zamówienie czekające na płatność pozostaje odjęte. Zamówienie, które ERP już ma,
byłoby wtedy odjęte dwa razy — raz w stanie z ERP i raz w `reserved`. Gdy synchronizacja podaje
`sourceSystem`, zatwierdzenie zwalnia alokację każdego zamówienia, którego referencja zewnętrzna z
tego systemu ma stan `synced` i została zapisana najpóźniej w chwili `snapshotAt`. Późniejsze
zamówienie pozostaje odjęte do następnej synchronizacji: gdy czas jest niepewny, platforma zaniża
stan, nigdy go nie zawyża — z wyjątkiem zamówienia wysłanego tutaj, zanim ERP je ma (zob. [Kiedy stan maleje](#stock-goes-down)). Anulowanie zamówienia zwolnionego w ten sposób niczego nie oddaje na
platformie; ERP przywróci tę ilość w kolejnych stanach. Bez `sourceSystem` nic nie jest zwalniane.
Referencje zapisuje integracja przekazująca zamówienia do ERP przez
`orderCommandPort.setExternalReference`; dopóki żadna tego nie robi, sztuki zamówienia są zdejmowane ze stanu przy jego wysłaniu, jak w sklepie bez ERP: zob. [Kiedy stan maleje](#stock-goes-down).
Rezerwacji już zdjętej ze stanu synchronizacja ani nie zwalnia, ani nie odejmuje ponownie od *Zarezerwowane*.

Rezerwacja jest zwalniana tylko tam, gdzie synchronizacja ustawiła ilość, także 0 dla tego, co
pominęła. Rezerwacje produktu, który liczy stan osobno dla każdego wariantu, a został wysłany tylko
pod własnym SKU z ilością większą od 0, liczą się dalej.

**Poza zakresem.** Synchronizacja częściowa (różnicowa) nie istnieje: każda synchronizacja to pełne
stany.

**Co jest zapisywane.** Zatwierdzenie, które zmieniło stan albo zwolniło alokację, zapisuje jeden wpis
audytu, `stock_sync.complete`, z licznikami, bez pozycji, i po zatwierdzeniu transakcji emituje
`inventory.adjusted.v1` raz dla każdego zmienionego stanu, i powiadamia klientów czekających na
produkt, którego ilość wzrosła albo którego rezerwacja została zwolniona (patrz *Powiadomienia o
dostępności*). Każde z tych zdarzeń wskazuje synchronizację w polu `syncId`, którego nie
ustawia żadna inna zmiana. Sama synchronizacja zostaje zachowana — jej
liczniki i najwyżej 100 nieznanych SKU — a ekran Magazyn pokazuje ostatnią zatwierdzoną; zakończone
synchronizacje starsze niż 30 dni są usuwane, gdy zaczyna się nowa, z wyjątkiem ostatniej
zatwierdzonej synchronizacji każdego magazynu. Zdarzenia wychodzą po kilka naraz, a zatwierdzenie na
nie nie czeka. Produkty, których stan spadł w synchronizacji do progu niskiego stanu, trafiają do
jednego e-maila (patrz *Alerty o niskim stanie*).

**Wyłączenie.** Gdy ten moduł albo `api_keys` jest wyłączony, cztery trasy odpowiadają
`503 MODULE_DISABLED`. Dokładne kształty żądań i odpowiedzi opisuje przewodnik integracji partnerskiej.

## Powiadomienia o dostępności

Klient zapisuje się przez `POST /api/v1/catalog/products/:id/notify-when-available` (zalogowani
klienci; używany jest adres e-mail ich konta) albo przez
`POST /api/v1/storefront/inventory/notify-when-available` (anonimowo lub po zalogowaniu; adres e-mail
w treści żądania). Zapis jest
odrzucany z `PRODUCT_UNMANAGED_STOCK`, gdy produkt nie ma śledzenia stanu; ponowny zapis
niczego nie zmienia we wcześniejszym.

Obie trasy odpowiadają `202` z produktem, wariantem (albo `null`) i kodem kanału sprzedaży żądania
(`productId`, `variantId`, `salesChannelCode`). Odpowiedź jest taka sama niezależnie od tego, czy
adres był już zapisany.

Zapis jest przyjmowany, gdy zamówienie nie może objąć ani jednej sztuki produktu: według tych samych sztuk i w
tych samych magazynach, co odpowiedź o stanie dla sklepu w tym kanale i dla tej organizacji. Każdy produkt,
którego strona proponuje *Powiadom mnie*, przyjmuje więc zapis.

Wiadomość wychodzi, gdy zamówienie znów może objąć produkt, bez względu na przyczynę: nowy towar, anulowane
zamówienie albo synchronizację stanów, która zwalnia rezerwacje. Nikt nie jest powiadamiany, dopóki wszystkie
sztuki są zarezerwowane, ani wtedy, gdy zamówienie zostaje wysłane, bo ilość na stanie i rezerwacja spadają wtedy
razem. Każdy zapis jest oceniany w magazynach swojego kanału, a zapis sprzed zapamiętywania kanału — we wszystkich
magazynach. Gdy warianty produktu [dzielą stan](#variant-stock), wiadomość dostaje każdy, kto czeka na produkt albo
na dowolny jego wariant. Gdy każdy wariant ma własny stan, dostają ją osoby czekające na wariant, który można
zamówić, a te, które nie wskazały wariantu, gdy można zamówić którykolwiek.

Zanim cokolwiek zostanie wysłane, rozsyłka raz odczytuje produkt i sprawdza jego stan globalny:

- **Usunięty albo nieodnaleziony** — nic nie jest wysyłane, a każdy oczekujący zapis na ten produkt
  zostaje anulowany. Usunięcia nie da się cofnąć, więc produkt nie wróci.
- **Zarchiwizowany, wyłączony (`inactive`) albo poza oknem publikacji** — nic nie jest wysyłane, a
  zapisy pozostają w kolejce. Każdy z tych stanów da się odwrócić (przywrócenie, ponowne włączenie
  produktu, otwarcie okna), a subskrybent prosił o wiadomość, gdy będzie mógł kupić produkt.
- **W pozostałych przypadkach** — każdy oczekujący subskrybent dostaje e-mail, a zapis zostaje
  oznaczony jako powiadomiony.

Sprawdzany jest wyłącznie stan globalny produktu. Nadpisania statusu, okna publikacji czy grupy
odbiorców dla kanału sprzedaży albo języka nie są brane pod uwagę.

**Usunięty wariant.** Zapis na wariant, którego produkt już nie ma, zostaje anulowany i nikt nie dostaje e-maila; lista w panelu pokazuje go jako anulowany. Dzieje się to przy usunięciu wariantu, co ma największe znaczenie, gdy każdy wariant ma własny stan, bo żadna rozsyłka nigdy nie objęłaby takiego zapisu; przy starcie modułu, gdy wariant usunięto, kiedy moduł był wyłączony; a najpóźniej wtedy, gdy wraca wspólny stan produktu, o czym dowiadują się tylko osoby czekające na wariant, który produkt nadal ma, albo na żaden. Usunięcia wariantu nie da się cofnąć: wariant utworzony ponownie z tym samym SKU jest nowym wariantem, a zapisy na poprzedni nie są na niego przenoszone. Wariant usunięty razem z produktem albo wariant produktu, który zarchiwizowano i później przywrócono, nadal tu istnieje, więc jego zapisy zostają w kolejce; zapisy na usunięty produkt są anulowane przy jego następnej rozsyłce, jak opisano wyżej. Wiadomość wysyłana w chwili usunięcia wariantu zostaje dokończona, a jej zapis zostaje oznaczony jako powiadomiony; zapis anulowany przed wysłaniem wiadomości nigdy nie zostaje wysłany.

Zapis przechowuje kanał sprzedaży i język, w którym powstał: kanał, na który zostało rozwiązane
żądanie, oraz język wyznaczony z nagłówka `Accept-Language` spośród języków tego kanału (domyślny
język kanału, gdy kanał nie obsługuje żadnego z nich). E-mail podaje nazwę produktu taką, jaką
widział subskrybent — nazwę dla kanału i języka, a gdy jej nie ma, nazwę dla kanału, a w ostateczności
nazwę globalną. Zapis utworzony, zanim kanał i język były przechowywane, albo zapis, którego kanał
został później usunięty, dostaje nazwę globalną.

Sama wiadomość to e-mail transakcyjny **Back in stock notification** (`availability_back_in_stock`),
który operator edytuje w kreatorze e-maili jak każdy inny, i również on jest renderowany w kanale i
języku zapisu: nadpisanie kanału dla tego języka, a gdy go nie ma, nadpisanie globalne, a w
ostateczności treść domyślna (angielska i polska). Zapis utworzony, zanim kanał i język były
przechowywane, albo zapis, którego kanał został później usunięty, jest renderowany w domyślnym kanale
systemu i w jego domyślnym języku. Operator, który wyłączy ten e-mail, wyłącza go dla wszystkich
subskrybentów: zapisy zostają zużyte i nic nie jest wysyłane — także żaden tekst zastępczy.

**Po pliku ze stanami.** Plik ze stanami, ten z *Import / Eksport* i ten jednego magazynu, powiadamia
czekających klientów według tych samych reguł, każdego raz. Import nie czeka na wiadomości: wstawia
najwyżej dwa zadania do kolejki `inventory.stock-import-notices`, jedno z e-mailem o niskich stanach z
tego pliku i jedno z e-mailami do klientów. Z tej samej kolejki korzystają synchronizacja
stanów i anulowane zamówienie. Produkt, który w chwili wykonania tego drugiego znów jest
wyprzedany, zostaje pominięty, a jego klienci czekają dalej. Zadanie, które się nie powiodło, jest
ponawiane, najwyżej pięć razy w sumie. Klient jest oznaczany jako powiadomiony zaraz po swojej
wiadomości, więc kolejna próba pisze tylko do pozostałych i nie wysyła ponownie e-maila o niskich
stanach. Tylko proces zatrzymany między wiadomością a jej oznaczeniem może wysłać tę jedną drugi raz. Bez kolejki
wiadomości wysyła proces, który wykonał import, po udzieleniu odpowiedzi. Import przerwany w trakcie
powiadamia o tym, co zapisał.

Zdarzenie `inventory.adjusted.v1` z pliku jednego magazynu wskazuje plik w polu `importId`. Plik z
*Import / Eksport* nie emituje tego zdarzenia.

**Znane ograniczenie.** Rozsyłka uruchamia się, gdy ilość wzrośnie albo zostanie zwolniona rezerwacja. Jeśli produkt
zostanie przywrócony albo ponownie włączony, gdy ma już stan, albo magazyn z towarem zostanie włączony lub
przypisany do kanału, oczekujący subskrybenci dostaną powiadomienie dopiero wtedy, gdy znów się to zdarzy.

## Kiedy produkt ma niski stan

Jedna reguła (`services/low-stock-rule.ts`) decyduje o oznaczeniu i filtrze *Niski stan* na liście Magazyn,
o liczbie takich produktów na stronie modułu, o filtrze *Niski stan* na liście produktów katalogu, o ekranie
**Niskie stany** i o e-mailach. Dotyczy tylko produktów, których stan jest śledzony. O tym, który próg się
liczy, decyduje tryb progu niskiego stanu produktu:

- **Jeden próg dla łącznego stanu** (`cumulative`): własny próg produktu, a gdy go nie ma, najwyższy domyślny
  próg magazynów, w których produkt ma wiersz stanu. Porównywany jest z nim stan wszystkich magazynów razem.
- **Próg dla każdego magazynu** (`per_warehouse`): próg produktu dla tego magazynu, a gdy go nie ma, domyślny
  próg magazynu. Każdy magazyn jest porównywany osobno i wystarczy jeden. Wspólny próg produktu może pozostać
  zapisany sprzed przełączenia; nic go nie czyta.

Bez żadnego z tych progów produkt nigdy nie ma niskiego stanu. Lista Magazyn i oba filtry pokazują niski stan,
dopóki coś z produktu zostało: przy 0 produktu brak w magazynie. Ekran **Niskie stany** i e-maile obejmują też 0.

## Alerty o niskim stanie

`LowStockAlertService` nasłuchuje tego samego zdarzenia. Gdy zmiana sprowadza produkt z poziomu
powyżej progu do progu albo poniżej, wysyłany jest jeden e-mail do
odbiorcy z `inventory.low_stock_alert_recipient_email`. Wykrywanie działa dla całej platformy, a nie
osobno dla kanałów. Spadek od razu do 0 też się liczy; o produkcie, który już ma niski stan, kolejny e-mail
wychodzi dopiero wtedy, gdy jego stan był w międzyczasie powyżej progu.

Dla produktu z progami dla magazynów e-mail wymienia magazyny, których stan spadł w tej zmianie do ich progu,
każdy ze stanem i progiem: jeden e-mail na produkt i zmianę, bez względu na liczbę magazynów. W szablonie są to
`warehouseList`, po jednym wierszu na magazyn, oraz `warehouses` dla bloku `{{for}}` z polami `name`, `code`,
`onHand` i `threshold`; dla produktu z jednym progiem oba są puste.

Synchronizacja stanów i plik ze stanami (*Import / Eksport* oraz plik jednego magazynu) wysyłają
zamiast tego jeden e-mail na cały przebieg: e-mail transakcyjny **Niskie stany po aktualizacji
stanów** (`low_stock_digest`), do tego samego odbiorcy. Wymienia produkty, których stan spadł w tym
przebiegu do progu lub poniżej, od najniższego stanu, ze stanem i progiem, a przy progach dla magazynów osobno dla każdego z nich:
najwyżej 50, a potem liczbę pozostałych. Przebieg, w którym żaden produkt nie spadł do progu,
nie wysyła nic. Konektor, który wywołuje port importu partiami, powoduje jeden e-mail na partię, bo każde
wywołanie to osobny przebieg. To osobny e-mail transakcyjny, więc operator edytuje go oraz włącza i wyłącza
niezależnie od pojedynczego alertu (`low_stock_alert`), który nadal wysyła każda inna zmiana stanu.

Alert, zestawienie i wiadomość o wariantach są pisane w domyślnym języku domyślnego kanału systemu. Tego samego języka używa ich
szablon e-maila transakcyjnego i zwykła wiadomość tekstowa wysyłana, gdy szablon jest
niedostępny. Zwykły tekst pochodzi z pakietu tłumaczeń tego modułu (`lowStockAlert.email.*`,
`lowStockDigest.email.*`);
jest po angielsku, gdy język kanału nie jest włączony na ekranie Języki.

## Uzgadnianie przy starcie

`WarehouseChannelReconciler` wykonuje się przy starcie PO `DefaultChannelReconciler`, dzięki czemu
każdy aktywny kanał sprzedaży ma co najmniej jeden przypisany magazyn i dokładnie jedno przypisanie
`is_default`. Uzgadnianie jest idempotentne i obsługuje kanały utworzone po migracji.

## Stałe

- `DEFAULT_WAREHOUSE_ID` = `00000000-0000-4000-8000-00000000d017`
- `DEFAULT_WAREHOUSE_CODE` = `default`

Obie są eksportowane z `packages/modules/inventory/src/backend/entities/warehouse.entity.ts`.

## Po anonimizacji klienta {#anonymised-customers}

Po anonimizacji konta klienta prośby o powiadomienie o dostępności, które klient złożył po
zalogowaniu, są usuwane, niezależnie od tego, czy wiadomość została wysłana. Codzienny przebieg
(kolejka `inventory.customer-erasure`) robi to samo dla kont zanonimizowanych wcześniej i dla kont,
które już nie istnieją. Historia audytu dostaje jeden wpis na konto, z samą liczbą próśb. Prośba
gościa, który podał tylko adres e-mail, zostaje.

Konto tylko usunięte można jeszcze przywrócić, więc jego wiersze zostają do anonimizacji. Gdy ten
moduł jest wyłączony, nic nie jest usuwane: zobacz *Dane osobowe w wyłączonym module* w przewodniku
*Cykl życia modułu*.

## Po scaleniu organizacji {#when-organizations-are-merged}

Prośby o powiadomienie o dostępności złożone przez członków duplikatu przechodzą do organizacji,
która zostaje. Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
