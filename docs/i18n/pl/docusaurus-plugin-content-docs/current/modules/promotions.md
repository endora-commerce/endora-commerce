---
title: Promocje
description: Rabaty na poziomie koszyka — procentowe, kwotowe i darmowa dostawa — z warunkami, które muszą być spełnione
---

# Promocje (`promotions`)

Moduł promocji to konfigurowalny silnik rabatów oparty na regułach, zbudowany na pierwotnym
mechanizmie rabatów w koszyku. **Promocja** łączy **regułę**, która określa, kiedy promocja
obowiązuje, z **akcją**; silnik sprawdza każdą aktywną promocję względem koszyka, stosuje pasujące w
kolejności priorytetu i pokazuje wynik w koszyku oraz w złożonym zamówieniu.

## Pojęcia

- **Reguła** — typowane drzewo (`all` | `condition` | `group`) oparte na wbudowanych polach koszyka
  (wartość koszyka, metoda płatności, metoda dostawy, kraj dostawy, kod pocztowy dostawy,
  organizacja, grupa klientów, kategoria produktu) oraz atrybutach produktów, które mogą być
  używane w promocjach. Warunki mają operator
  (*jest równe*, *jest różne od*, *więcej niż*, *od*, *mniej niż*, *do*, *pomiędzy*, *jest jednym z*,
  *nie jest żadnym z*, *zawiera*, *zaczyna się od*; *od*, *do* i *pomiędzy* obejmują podane wartości;
  zapisywane jako `eq`/`neq`/`gt`/`gte`/`lt`/`lte`/`between`/`in`/`notIn`/`contains`/`startsWith`)
  i wartości;
  grupy łączą elementy podrzędne przez `AND`/`OR` (najwyżej 5 poziomów). Regułę można zapisać
  bezpośrednio w promocji albo odwołać się do biblioteki **nazwanych reguł** (`promotion_rules`).
  Zapisana wartość, której nie ma na liście wyboru, na przykład organizacja, do której nie masz
  dostępu albo która już nie istnieje, jest pokazana jako *Spoza listy* i zostaje w warunku, dopóki
  jej nie usuniesz. Biblioteka ma te same listy wyboru co reguła promocji. Lista organizacji
  pokazuje pierwsze 200 według nazwy; wpisz część nazwy, aby znaleźć każdą inną.
- **Wpisywane wartości** — kwota przyjmuje przecinek albo kropkę jako znak dziesiętny: `500,50`
  i `500.50` znaczą to samo. *Pomiędzy* ma dwa pola. *Jest jednym z* i *nie jest żadnym z* przyjmują
  listę: jej wartości rozdziel średnikiem, nowym wierszem albo przecinkiem i spacją. Gdy opuścisz
  pole, wiersz pod nim mówi, jak wartość została odczytana; tekst, który nie jest liczbą,
  i pusta kwota zostają tam odrzucone. Zapisany warunek, który ma więcej wartości, niż używa jego operator, jest pokazany razem
  z tym, co się liczy i o co prawdopodobnie chodziło, a regułę zapiszesz dopiero po wyborze. Do tego
  czasu promocja działa jak dotąd.
- **Akcja** — jeden skonfigurowany skutek z rejestru. Wbudowane: `free_delivery`,
  `percentage_off_cart`, `amount_off_cart`, `buy_x_get_y_free` (gratis najtańszy albo najdroższy
  produkt), `spend_x_percent_off`, `spend_x_amount_off`, `every_nth_product_percent_off`,
  `buy_x_units_y_free`, `buy_x_units_percent_off`, `buy_x_units_amount_off`. Inne moduły rejestrują
  dodatkowe typy akcji przez `PromotionActionRegistry.register(...)`.
- **Starsze promocje** — promocja utworzona przez API albo import może mieć
  starsze pola `kind` i `value` zamiast akcji. Formularz pokazuje wtedy jej
  rabat, a zapis go zachowuje. Tak samo jest z typem akcji, który zarejestrował
  inny moduł: jego ustawień nie można zmienić w formularzu. Wybranie typu akcji
  zastępuje starszy rabat. Nadal działają wtedy daty, minimalna wartość koszyka,
  organizacja, grupa klientów i kod promocji, ale nie działa ograniczenie do
  produktu, kategorii ani innych kryteriów: akcja czyta tylko regułę, a starszy
  rabat nigdy jej nie czyta.
- **Daty** — początek i koniec, oba z godziną, w strefie czasowej domyślnego kanału
  sprzedaży, także gdy promocja jest przypisana do innego kanału; formularz i lista
  podają jej nazwę. Działa dokładnie od chwili początku do
  chwili końca włącznie, a zaraz po niej przestaje: aby objąć cały ostatni dzień,
  wpisz 00:00 następnego dnia. Koniec, który nie jest późniejszy niż początek,
  zostaje odrzucony.
- **Status** — lista pokazuje, na jakim etapie jest każda promocja, i można ją
  według tego filtrować: *Wyłączona*, gdy jest wyłączona, niezależnie od dat;
  w pozostałych przypadkach *Zaplanowana* przed początkiem, *Zakończona* po końcu,
  a pomiędzy nimi *Wykorzystana* od osiągnięcia łącznego limitu użyć i *Aktywna* do
  tego momentu. Limit, który każdy kupon albo partia ma osobno, nie zmienia statusu
  promocji na *Wykorzystana*.
- **Ograniczenia** — poza regułą promocja może wymagać minimalnej wartości koszyka
  (towary z VAT, przed rabatami i bez dostawy, w walucie koszyka), jednej
  organizacji i jednej grupy klientów. Te trzy ograniczenia czyta każda promocja,
  a formularz pozwala je ustawić i usunąć. Ograniczenie do produktu lub kategorii
  oraz inne kryteria starszej promocji są wymienione z nazwy i można je tylko
  usunąć; formularz informuje, gdy pomija je wybrana akcja albo darmowa dostawa.
  Nowe warunki tego rodzaju dodaje się do reguły. Rekord usunięty albo taki, do
  którego administrator nie ma dostępu, jest pokazany jako niedostępny, a zapis go
  zachowuje. Takiej organizacji nie można w formularzu zmienić ani usunąć.
- **Powiązana zapisana reguła** — promocja utworzona przez API może wskazywać
  zapisaną regułę (`ruleId`). Formularz pokazuje tę regułę, a promocja zachowuje
  powiązanie, dopóki nie zmienisz reguły w formularzu. Gdy reguły nie da się
  wczytać, formularz o tym informuje, a zapis zachowuje powiązanie.
- **Priorytet i łączenie** — pasujące promocje są stosowane w kolejności malejącego `priority`
  (remisy rozstrzyga deterministycznie `createdAt`, a potem `id`). Promocja z flagą `stopFurther`
  wstrzymuje promocje o niższym priorytecie. Rabaty nigdy nie obniżają poniżej zera wartości
  pozycji, sumy częściowej, dostawy ani całego zamówienia.
- **Kupony** — promocja może mieć kupony (`promotion_coupons`): jeden konkretny kod albo
  wygenerowaną partię (`coupon_batches`). Promocja z kuponem obowiązuje tylko po podaniu pasującego
  kodu. Dawna kolumna `promotions.code` nadal jest uwzględniana.
- **Limity użycia** — opcjonalne limity globalne, dla organizacji i dla klienta. Partie kuponów mają
  zakres `per_coupon` albo `shared_batch` dla puli globalnej. Użycie liczy się dopiero po
  skutecznym złożeniu zamówienia.
- **Statystyki** — `promotion_usages` zapisuje każde wykorzystanie promocji wraz z danymi do analizy
  i sumuje je w podziale na klientów, grupy klientów, organizacje i kanały sprzedaży.
  Administrator ograniczony do wybranych organizacji widzi statystyki tych organizacji. Limity
  wykorzystania zawsze liczą użycia ze wszystkich organizacji. Każdy słupek ma nazwę tego, czego
  dotyczy; klienta bez imienia i nazwiska pokazuje adres e-mail. Nazwy klientów i organizacji osobistych widzi administrator
  z uprawnieniem `customers:read`; pozostali widzą przy ich słupkach *Brak dostępu*. Rekord, którego
  już nie ma, jest opisany na przykład jako *Usunięty klient*. Liczby są widoczne w każdym przypadku.

## Stosowanie promocji

1. `PromotionService.applyToCart(snapshot)` wczytuje aktywne promocje, odnajduje podany kod kuponu,
   pomija promocje z wyczerpanym limitem, sprawdza każdą regułę, wykonuje akcję przez rejestr na
   bieżących sumach i zwraca skorygowane sumy wraz z rozbiciem na promocje.
2. Odczyt koszyka wywołuje to przy każdym odczycie, więc koszyk pokazuje rzeczywistą kwotę rabatu i
   `appliedPromotions[]`.
3. Przy składaniu zamówienia usługa zamówień ponownie oblicza rabaty, zapisuje
   `order_applied_promotions` i `orders.discount_total` oraz **zapisuje wykorzystanie** w transakcji
   składania zamówienia.

## Od czego liczony jest rabat

Rabat to kwota, której kupujący nie płaci: kwota **brutto**, razem z VAT.
Zamówienie odejmuje ją od towarów pozycja po pozycji, więc obniża ona ich VAT
(zob. *Rabat na zamówieniu* w dokumentacji zamówień).

- **Akcje procentowe** — `percentage_off_cart`, `buy_x_units_percent_off`,
  `spend_x_percent_off`, `every_nth_product_percent_off` i dawny rodzaj
  `percentage_off` — liczą procent od kwoty **brutto**, którą kupujący płaci za
  towary: 10 % rabatu to 10 % tej kwoty brutto.
- **Akcje z gratisem** — `buy_x_get_y_free` i `buy_x_units_y_free` — odejmują
  kwotę brutto gratisowych sztuk, więc gratis jest darmowy razem z VAT.
  Najtańsza albo najdroższa sztuka to ta o najniższej albo najwyższej cenie
  brutto.
- **Kwoty stałe** — `amount_off_cart`, `buy_x_units_amount_off`,
  `spend_x_amount_off` i dawny rodzaj `amount_off` — odejmują skonfigurowaną
  kwotę, najwyżej do sumy **brutto**: kwota stała może sprawić, że towary są
  darmowe razem z VAT.
- **Progi** — kroki „wydaj X”, `minCartSubtotal`, sprawdzenie minimalnej
  wartości zamówienia przy kuponie i wartość koszyka w kreatorze reguł —
  porównują kwotę **brutto**, którą kupujący płaci za towary, przed rabatem.
  Kupon odrzucony poniżej minimalnej wartości podaje brakującą kwotę brutto.

Kwota brutto to VAT liczony dla każdej stawki od sumy netto pozycji, ta sama,
którą naliczają koszyk i zamówienie. Każda pozycja `CartSnapshot` niesie swoją
stawkę VAT jako `taxRate`, ułamek (`0.23`). Pozycja bez stawki nie ma VAT.
Koszyk, szczegóły koszyka w panelu, podgląd w kasie i składanie zamówienia
przekazują stawki, które naliczają, więc wszystkie cztery pokazują ten sam
rabat. Wywołanie `POST /api/v1/admin/promotions/preview` musi podać `taxRate` w
każdej pozycji, żeby otrzymać rabat, jaki naliczy zamówienie. Do zmiany z
issue #1350 akcje procentowe i z gratisem liczyły rabat od cen netto; do zmiany
z issue #1396 progi porównywały sumę netto, a kwoty stałe były do niej
ograniczone.

**Do których pozycji należy rabat.** Promocja na wybrane produkty albo dająca
sztukę gratis odejmuje rabat od pozycji z tymi sztukami. Promocja na cały koszyk
dzieli go na wszystkie pozycje, proporcjonalnie do tego, ile kupujący jeszcze za
każdą płaci, więc 10 % na koszyk to 10 % na każdej pozycji. Kwoty sumują się do
rabatu co do grosza: grosze, które zostają z podziału, trafiają do pozycji z
największą resztą, a przy równych resztach do wcześniejszej. Żadna pozycja nie
traci więcej, niż kosztuje.

Rabat nigdy nie wychodzi poza pozycje, których dotyczy. Jeśli wcześniejsza promocja
odjęła już część ich ceny, kolejna odejmuje tylko to, co tam zostało, a jej kwota w
`appliedPromotions` to kwota faktycznie odjęta. Gdy nie zostało nic, promocja nie jest
naliczana i nie liczy się jako wykorzystana. `PromotionApplication` podaje to jako
`lineDiscounts`: jedną kwotę brutto na pozycję, w kolejności pozycji. Własny
silnik promocji, który tego pola nie podaje, działa dalej: zamówienie dzieli
wtedy cały rabat proporcjonalnie do kwot brutto pozycji.

Akcja wskazuje pozycje przez `lineWeights` (jaka część rabatu przypada na każdą
z nich). Odpowiedź akcji w `perLine`, według produktu, jest dzielona na pozycje
tego produktu według ich kwot brutto, a bez obu pól — na cały koszyk.

## Zapisywanie wykorzystania (odporne na wyścigi)

`finalizeUsage` działa w transakcji składania zamówienia. Każdy licznik w danym zakresie jest
zwiększany przez `UPDATE promotion_usage_counters SET count = count + 1 WHERE (scope_type, scope_key) = … AND count < :limit`.
Brak zmienionych wierszy oznacza, że limit został osiągnięty, więc rzucany jest
`409 PROMOTION_USAGE_LIMIT_REACHED` i całe składanie zamówienia jest wycofywane. Dwa koszyki
rywalizujące o ostatnie użycie nigdy nie wygrają obydwa. Kupujący czyta zdanie, które wymienia
zastosowany przez niego kupon (`details.code` `with_coupon`, `couponCode`), albo mówi o promocji bez
jej nazwy, gdy kuponu nie było — nigdy identyfikator promocji, który trafia tylko do
`details.promotionId`.

Koszyk i zamówienie pomijają promocję, której limit jest już wykorzystany: przez tego klienta, jego
organizację albo przez wszystkich. Gość, który się nie zalogował, nie ma jeszcze limitu na klienta,
więc promocja może zniknąć po zalogowaniu. Powyższa odmowa dotyczy tylko zamówienia, które w tej
samej chwili przegrało ostatnie użycie z innym. Przy promocji bez kuponu podaje, ile zamówienie
kosztuje teraz, w `details.total` i `details.currency`; złożone ponownie, przechodzi w tej kwocie.
Gdy ostatnie użycie straci kupon z własnego koszyka klienta, `orders` odpowiada zamiast tego
`409 ORDER_COUPON_REMOVED`, a kupon znika z koszyka.

`promotionCodePort.resolveByCode(code, buyer)` zwraca `refusal` dla podanego kupującego:
`wrong_channel`, `usage_limit_reached` albo `null`. Bez kupującego odpowiedź nie zawiera `refusal`.
`organizationId` i `customerGroupId` mówią, dla kogo jest promocja (`null` oznacza wszystkich);
z kupującym porównuje je wywołujący.

## API publiczne (panel administracyjny, chronione przez `promotions:read|write|delete`)

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET/POST/PUT/DELETE /api/v1/admin/promotions[/:id]` | Zarządzanie promocjami |
| `GET /api/v1/admin/promotions?page=&pageSize=` | Jedna strona promocji według nazwy, z `meta: { page, pageSize, total }`; bez `pageSize` cała lista (issue #1664) |
| `GET /api/v1/admin/promotions?status=` | Tylko promocje, które są teraz `scheduled`, `active`, `used_up`, `ended` albo `off`; każda promocja w odpowiedzi ma pole `status` |
| `GET /api/v1/admin/promotions/time-zone` | Strefa czasowa, w której panel zapisuje daty promocji: strefa domyślnego kanału sprzedaży |
| `GET /api/v1/admin/promotions/action-types` | Katalog akcji dla edytora |
| `GET /api/v1/admin/promotions/rule-targets/attributes` | Atrybuty, których można używać w promocjach |
| `GET /api/v1/admin/promotions/rule-targets/{categories,customer-groups,delivery-methods,organizations,payment-methods,sales-channels}` | Pozostałe listy wyboru edytora reguł. `organizations` zwraca pierwsze 200 według nazwy; `?search=` znajduje inne po części nazwy, a `?ids=` (najwyżej 100, rozdzielone przecinkami) podaje nazwy tych, które są w regule. Lista metod płatności lub dostawy jest pusta, gdy moduł, do którego należą, jest wyłączony. |
| `GET /api/v1/admin/promotions/rule-targets/products?ids=` | Nazwy najwyżej 100 produktów; usunięty produkt jest pomijany |
| `POST /api/v1/admin/promotions/preview` | Podgląd zastosowania dla `CartSnapshot` |
| `GET/POST /api/v1/admin/promotions/:id/coupons` | Zarządzanie pojedynczymi kuponami |
| `POST /api/v1/admin/promotions/:id/coupons/bulk-active` | Aktywowanie lub dezaktywowanie wielu kuponów naraz |
| `POST /api/v1/admin/promotions/:id/coupon-batches` | Generowanie kuponów hurtowo |
| `GET .../coupon-batches/:batchId/export` | Eksport wygenerowanych kodów do CSV |
| `GET /api/v1/admin/promotions/:id/stats` | Statystyki wykorzystania. Z `?groupBy=` wpis w `breakdown` ma nazwę swojego `key` w polu `label` albo pole `unnamed` (`deleted`, `no_access`); bez obu pól nazwy nie udało się odczytać |
| `GET /api/v1/admin/promotions/coupons/:couponId/stats` | Statystyki wykorzystania jednego kuponu |
| `GET/POST/PUT/DELETE /api/v1/admin/promotion-rules[/:id]` | Biblioteka nazwanych reguł |

W `PUT /api/v1/admin/promotions/:id` pominięte pole zachowuje zapisaną wartość,
a `null` ją usuwa, także w `minCartSubtotal`.

## Akcje dostępne dla hooków

Inny moduł — moduł nakładki wdrożenia albo zainstalowany pakiet — może brać udział w opisanych niżej
zapisach promocji i kuponów przez hook poleceń. Rejestruje hook wobec referencji z
`PROMOTION_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`) i musi wymienić `promotions` w
`dependencies` swojego manifestu. Hook `beforeCommit` widzi zapis w niezatwierdzonej transakcji. Może
zapisywać własne tabele albo uruchomić polecenie przez `ctx.run` i może odrzucić zapis własnym kodem
błędu, co wycofuje cały zapis. Jak hooki są uruchamiane, porządkowane i odrzucane, opisuje strona
architektury *Command Bus*.

| Akcja | Referencja | Zapisywana przez | Dane hooka |
| --- | --- | --- | --- |
| `promotion.create` | `PROMOTION_HOOKABLE_ACTIONS.create` | `POST /api/v1/admin/promotions` | podsumowanie promocji |
| `promotion.update` | `PROMOTION_HOOKABLE_ACTIONS.update` | `PUT /api/v1/admin/promotions/:id` | podsumowanie promocji, `changedFields`, `activationChange` |
| `coupon.create_single` | `PROMOTION_HOOKABLE_ACTIONS.createCoupon` | `POST /api/v1/admin/promotions/:id/coupons` | `promotionId`, `couponId`, `code`, `limitScope` |
| `coupon.generate_batch` | `PROMOTION_HOOKABLE_ACTIONS.generateCouponBatch` | `POST /api/v1/admin/promotions/:id/coupon-batches` | `promotionId`, `batchId`, `generated`, `limitScope`, `codes` |
| `promotion.delete` | `PROMOTION_HOOKABLE_ACTIONS.delete` | `DELETE /api/v1/admin/promotions/:id` | `promotionId`, `kind`, `actionType`, `couponCount` |
| `coupon.set_active_bulk` | `PROMOTION_HOOKABLE_ACTIONS.setCouponsActive` | `POST /api/v1/admin/promotions/:id/coupons/bulk-active` | `promotionId`, `isActive`, `count`, `couponIds` |

Podsumowanie promocji to jej identyfikatory, kody i typ — nigdy nazwa, opis, kwoty ani ustawienia
akcji. Zawiera `promotionId`, `code`, `kind`, `actionType`, `isActive`, `ruleId`, identyfikatory
kierowania (`organizationId`, `customerGroupId`, `categoryId`, `productId`), `currency`, `validFrom` i
`validUntil`. Zawiera też `usageLimitScopes`, czyli nazwy limitów, które promocja ustawia (`global`,
`per_organization`, `per_customer`), bez ich wartości. Nie ma osobnego zapisu aktywacji: włączenie lub
wyłączenie promocji jest aktualizacją, a `activationChange` ma wartość `activated`, `deactivated` albo
`null`. Nowa promocja jest przypisywana do domyślnego kanału sprzedaży dopiero po zatwierdzeniu jej
zapisu, więc hook tego przypisania nie widzi.

Promocję utworzoną od razu jako aktywną zgłasza wyłącznie `promotion.create`, z
`isActive: true`; ten zapis nie ma `activationChange`. Hook, który reaguje na aktywację promocji, musi
więc obsłużyć obie akcje: `promotion.create` z `isActive: true` oraz `promotion.update` z
`activationChange: 'activated'`.

Hook akcji `promotion.delete` działa po usunięciu, w tej samej transakcji. Promocji, jej kuponów ani
ich partii nie da się już w niej odczytać, więc moduł, który potrzebuje więcej niż dane hooka,
przechowuje własny zapis według `promotionId`. Odrzucenie zapisu przywraca wszystko. `couponCount` to
liczba kuponów usuniętych razem z promocją. Usunięcie promocji, która nie istnieje, niczego nie
zapisuje i nie uruchamia hooka.

`coupon.set_active_bulk` to jeden zapis i jedno wywołanie hooka na całe zaznaczenie. `count` i
`couponIds` obejmują wszystkie zaznaczone kupony tej promocji, także te, które już były w tym stanie.

Każda akcja oferuje obie fazy. Odbiorca `afterCommit` jest obsługiwany przez kolejkę
dostarczeń platformy po zatwierdzeniu zapisu, co najmniej raz. Jego `data` zawiera tylko
identyfikatory i kody z zamkniętego zbioru:

- dla promocji `promotionId`, `kind`, `actionType`, `isActive`, `ruleId` i `usageLimitScopes`, a przy
  aktualizacji także `changedFields` i `activationChange`;
- dla kuponu `promotionId`, `couponId` i `limitScope`;
- dla partii `promotionId`, `batchId`, `generated` i `limitScope`;
- dla usunięcia promocji `promotionId`, `kind`, `actionType` i `couponCount`;
- dla zbiorczego włączenia lub wyłączenia kuponów `promotionId`, `isActive` i `count`, bez
  identyfikatorów kuponów.

Kod promocji lub kuponu to dowolny tekst, więc nigdy nie trafia do kolejki dostarczeń. Zmiany
zgłoszone przez hook trafiają do jedynego wpisu audytu zapisu jako nazwy, w
`extensions.<moduleId>.changedFields`. Zapisy kuponów są rejestrowane wobec swojej promocji
(`objectType: 'promotion'`), tak jak przed przejściem na polecenia. Żadne ciało żądania HTTP nie
przenosi jeszcze danych rozszerzeń (`extensions`).

Niedostępne dla hooków:

- zapisy nazwanych reguł (`promotion_rule.create`, `.update` i `.delete`). Każdy z nich działa jako
  polecenie, więc zapis i jego jedyny wpis audytu są zatwierdzane razem, ale żaden nie przyjmuje hooka.
  Usunięcie reguły, która nie istnieje, niczego nie zapisuje;
- realizacja kuponu, którą złożenie zamówienia zapisuje we własnej transakcji. Można na nią reagować
  przez zdarzenie wewnątrzprocesowe `promotion.used.v1` emitowane przy składaniu zamówienia
  (zgłoszenie #1887).

## Odmowy

Każda odmowa ma własny kod i zdanie po angielsku i po polsku, które wymienia wartości z `details`.
Do zgłoszenia #628 były to odpowiedzi `VALIDATION_FAILED` z tokenem maszynowym na początku
komunikatu; status się nie zmienił.

| Kod | Status | Kiedy | `details` |
| --- | --- | --- | --- |
| `PROMOTION_USAGE_LIMIT_REACHED` | `409` | `POST /api/v1/orders` — limit użyć promocji wyczerpał się między koszykiem a złożeniem zamówienia | `promotionId`; z kuponem także `code: 'with_coupon'` i `couponCode`; bez kuponu `total` i `currency`: ile zamówienie kosztuje bez tej promocji |
| `PROMOTION_CODE_TAKEN` | `409` | `POST`, `PUT /api/v1/admin/promotions[/:id]` — ten kod ma już inna promocja, także wyłączona lub zakończona | `promotionCode` |
| `PROMOTION_COUPON_CODE_TAKEN` | `409` | `POST …/coupons` — inny kupon ma już ten kod | `couponCode` |
| `PROMOTION_COUPON_SPACE_EXHAUSTED` | `400` | `POST …/coupon-batches` — długość i format mieszczą mniej unikalnych kodów, niż zamówiono | `requested`, `generated` |
| `PROMOTION_RULE_NAME_TAKEN` | `409` | `POST`, `PUT /api/v1/admin/promotion-rules[/:id]` — inna reguła ma już tę nazwę | `name` |
| `PROMOTION_RULE_IN_USE` | `409` | `DELETE /api/v1/admin/promotion-rules/:id` — z reguły korzystają promocje | `ruleId`, `promotionCount` |
| `PROMOTION_ATTRIBUTE_NOT_ELIGIBLE` | `400` | `POST`, `PUT /api/v1/admin/promotions[/:id]` — kryterium wskazuje atrybut, którego nie można używać w regułach promocyjnych | `attributeKey` |
| `PROMOTION_RULE_VALUES_INVALID` | `400` | `POST`, `PUT /api/v1/admin/promotions[/:id]`, `POST`, `PUT /api/v1/admin/promotion-rules[/:id]` — wartości warunku nie pasują do jego operatora. Zapisana reguła odesłana bez zmian jest przyjmowana | `code` (`too_many_values`, `two_values_needed` albo `not_a_number`), `ruleField`, `op` |

Partia większa niż limit generatora, nieznany typ akcji, reguła lub atrybut, operator niedozwolony
dla typu atrybutu i opcja, której atrybut nie ma, nadal dają `VALIDATION_FAILED`.

Kupony w storefroncie realizuje się przez istniejące endpointy kuponu w koszyku
(`POST /api/v1/cart/coupon`), które odnajdują kod w tabeli kuponów albo w dawnej kolumnie.

## Uprawnienia

- `promotions:read` — podgląd promocji, reguł, kuponów i statystyk.
- `promotions:write` — tworzenie i edycja promocji i reguł, zarządzanie kuponami.
  Wybór produktu w akcji po nazwie wymaga też `catalog:read`; bez tego uprawnienia
  formularz przyjmuje identyfikator produktu.
- `promotions:delete` — usuwanie promocji i reguł.

## Wydajność

Wyznaczanie cen w koszyku wczytuje aktywne promocje jednym indeksowanym zapytaniem oraz odczytem
kuponów i liczników. W docelowej skali platformy to wystarcza; pamięć podręczna kandydatów dla
kanału w Redis (unieważniana przez pub/sub cyklu życia modułów) to udokumentowana kolejna
optymalizacja, gdy profilowanie wykaże duże obciążenie na każde żądanie — zgodnie z YAGNI celowo
odłożona do tego czasu.

## Po scaleniu organizacji {#when-organizations-are-merged}

Promocje ograniczone do duplikatu i ich wykorzystanie przechodzą do organizacji, która zostaje.
Liczniki wykorzystania na organizację są sumowane, więc scalanie nie zeruje limitu
wykorzystania. Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
