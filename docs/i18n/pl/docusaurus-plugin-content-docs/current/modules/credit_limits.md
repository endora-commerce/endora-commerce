---
title: Limity kredytowe
description: Przyznawanie limitów kredytowych i atomowa rezerwacja
---

# Limity kredytowe (`credit_limits`)

Metoda płatności „limit kredytowy”. Administratorzy przyznają limit organizacji, a klienci
korzystają z niego przy składaniu zamówienia. Rezerwacje są atomowe i zwalniane idempotentnie po
opłaceniu faktury albo anulowaniu zamówienia.

## API publiczne

Wszystkie trasy administracyjne wymagają uprawnienia `credit_limits:manage`.

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/me/credit-limit` | klient | Podgląd przyznanego limitu i kwoty obecnie zarezerwowanej (404 `CREDIT_LIMIT_NOT_GRANTED`, gdy limitu nie ma) |
| `GET /api/v1/admin/credit-limits?page=&pageSize=` | administrator | Jedna strona przyznanych limitów z aktywnymi rezerwacjami, od najnowszego przyznania, z `meta: { page, pageSize, total }`; bez `pageSize` całe zestawienie (issue #1664) |
| `GET /api/v1/admin/organizations/:id/credit-limit` | administrator | Limit jednej organizacji z rezerwacjami |
| `POST /api/v1/admin/organizations/:id/credit-limit` | administrator | Przyznanie początkowego limitu |
| `PATCH /api/v1/admin/organizations/:id/credit-limit` | administrator | Korekta kwoty (odrzuca kwotę niższą niż aktywne rezerwacje, chyba że ustawiono `allowOverAllocation`) |

W storefroncie profil konta i strona checkoutu wyświetlają `CreditLimitWidget` (limit przyznany,
dostępny i rozbicie rezerwacji), gdy limit istnieje; metody płatności typu `credit_limit` są
ukrywane w checkoucie, gdy limit nie został przyznany albo suma koszyka przekracza dostępny kredyt.

W panelu ekran **Limity kredytowe** zawiera wszystkie przyznane limity; *Przyznaj limit
kredytowy* oraz *Koryguj limit* w wierszu otwierają jedno okno dialogowe. Zakładka **Handel** na
ekranie organizacji zawiera podsumowanie *Limit kredytowy* tylko do odczytu — kwotę przyznaną,
zarezerwowaną i dostępną oraz liczbę aktywnych rezerwacji albo informację, że limitu nie
przyznano — z odnośnikiem *Koryguj limit* / *Przyznaj limit kredytowy*, który otwiera to okno dla
tej organizacji (`/credit-limits?organizationId=<id>`). Podsumowanie widzi tylko osoba
z uprawnieniem `credit_limits:manage`, a gdy moduł jest wyłączony, nie ma go wcale (issue #1544).

Które rezerwacje widzi klient: limit jest wspólny, więc kwota przyznana, kwota dostępna
i `activeReservationCount` to zawsze wartości dla całej organizacji. Lista `activeReservations`
zawiera tylko rezerwacje zamówień, które klient może odczytać: jego własnych albo wszystkich
zamówień organizacji, gdy jego rola w organizacji ma uprawnienie `orders.view_organization`
(rola Administrator ma je domyślnie). Trasy administracyjne zawsze pokazują wszystkie rezerwacje.

Każda wymieniona rezerwacja ma `orderBusinessId`, numer zamówienia widoczny dla klienta (`null`
dla zamówienia, którego moduł `orders` nie zwrócił), zarówno w trasie klienta, jak i w trzech
widokach administracyjnych. Ekran limitów kredytowych w panelu pokazuje ten numer w tabeli
rezerwacji, z odnośnikiem do zamówienia.

Zamówienie, które powiązany kupujący złożył na limicie tej Organizacji, należy do Organizacji
kupującego, więc pierwszy odczyt go nie zwraca. Trasa klienta pyta wtedy moduł `orders` o
zamówienia, za które ta Organizacja płaci, a rezerwacja ma numer zamówienia oraz
`placedByOrganizationName`, czyli nazwę kupującego. Dla zamówienia złożonego przez samą Organizację
pole ma wartość `null`. Taką rezerwację widzi tylko członek, którego rola ma
`orders.view_organization`. Sklep otwiera to zamówienie w *Zamówieniach, za które płacimy* temu,
kto może je przeglądać, a pozostałym pokazuje numer bez odnośnika.

Członek, który ma `related_payers.view_paid_orders`, ale nie ma `orders.view_organization`, nie
widzi tych rezerwacji: sumy w tabeli dotyczą Organizacji, a same zamówienia są wymienione
w *Zamówieniach, za które płacimy*, więc `credit_limits` nie sprawdza żadnego uprawnienia
`related_payers`. Członek, który ma tylko `orders.view_organization`, widzi numer i kupującego
każdego takiego zamówienia bez odnośnika, bo pokazują one, na co idzie własny limit Organizacji.

## Współbieżność

`CreditLimitService.reserve()` wykonuje `SELECT … FOR UPDATE` na wierszu `credit_limits`, a
następnie wstawia rezerwację. Dwa równoczesne zamówienia, które łącznie przekroczyłyby limit, są
wykonywane po kolei; jedno się udaje, a drugie dostaje `409 LIMIT_INSUFFICIENT`. Zobacz
`backend/test/contract/credit_limits/concurrent-race.test.ts`.

## Encje

`CreditLimit`, `CreditLimitReservation` (status: `active | released`). Indeks na
`(credit_limit_id, status)` sprawia, że zapytanie o dostępne saldo jest szybkie.

## Zwroty zamówień kupionych na limit {#returns-of-an-order-on-credit}

Aktywna rezerwacja zamówienia to kwota, którą kupujący jest za nie jeszcze winien. Rozliczony zwrot
takiego zamówienia najpierw obniża tę kwotę o zatwierdzoną sumę zwrotu, razem z dostawą i dopłatą
(zgłoszenie #3377). Przyznany limit się o tę część nie zmienia; rośnie o nią dostępny kredyt.

- **Zwrot rozliczony jako środki** podnosi przyznany limit tylko o to, co zostaje, gdy za zamówienie
  nic już się nie należy, czyli o część zapłaconą przez klienta.
- **Zwrot pieniędzy, dowolną metodą**, wypłaca tylko tę część (zgłoszenie #3395). Gdy nic nie zostaje,
  zwrot tylko obniża dług.
- Jeśli zamówienie zostanie opłacone już po decyzji o zwrocie, a przed obniżeniem długu, nic się nie
  zmienia: operator dostaje ponowne pytanie z nowymi kwotami.
- We wdrożeniu, które zastępuje `paymentRefundPort`, zdecydowana odmowa wypłaty tej części sprawia, że
  kwota obniżona przez zwrot jest znów należna (`credit_limit.refund_from_return_undone`), a sprawę można
  rozliczyć inaczej. Port platformy pyta bramkę tylko o zamówienia opłacone przez bramkę, nigdy o
  zamówienie na limit kredytowy.
- Zwrot, po którym za zamówienie nic się już nie należy, zwalnia rezerwację z powodem `returned`.
  Późniejsze oznaczenie zamówienia jako opłaconego albo jego anulowanie zwalnia tylko to, co jest
  jeszcze zarezerwowane.
- Każda sprawa zwrotu liczy się raz, niezależnie od liczby powtórzeń rozliczenia.
- Za zamówienie oznaczone już jako opłacone nic się nie należy: jego zwrot podnosi limit albo jest
  wypłacany w całości.
- Kwota w innej walucie niż waluta rezerwacji niczego nie obniża.

Zwroty rozliczone przed wprowadzeniem tej zasady się nie zmieniają. Jeśli podniosły limit organizacji,
która nie zapłaciła za zamówienie, popraw limit ręcznie.

## Zanim go odinstalujesz {#before-you-uninstall}

Najpierw dokończ każde rozpoczęte rozliczenie zwrotu (zob. *Rozliczenie
rozpoczęte i niedokończone* w *Zwrotach*). Zwykłe
`module:uninstall` zachowuje zapis o tym, o ile zwrot zmniejszył dług: zainstaluj wtedy moduł ponownie i dokończ
rozliczenie. Nigdy nie odinstalowuj go z `--hard`, gdy jakieś rozliczenie jest
rozpoczęte: zapis o tym, co odjęto od długu, zostaje usunięty i nie da się go przywrócić.

## Emitowane zdarzenia

`credit_limit.granted.v1`, `credit_limit.adjusted.v1`. Są to zdarzenia działającej w procesie szyny
zdarzeń. `credit_limit.adjusted.v1` jest też oferowane webhookom wychodzącym (następna sekcja);
`credit_limit.granted.v1` nie jest. Zwolnienie rezerwacji nie emituje zdarzenia.

## Zdarzenie oferowane webhookom wychodzącym

Moduł wnosi jeden typ zdarzenia do rejestru `webhookEventRegistry` modułu `webhooks`, więc
subskrypcja webhooka może go wskazać, dopóki oba moduły są włączone. Treść zdarzenia jest wysyłana
w całości; ścisły schemat to `CreditLimitAdjustedEventV1Schema` w `@endora-commerce/contracts`.

| Zdarzenie | Kiedy jest wysyłane | Treść, poza `eventId` i `occurredAt` |
| --- | --- | --- |
| `credit_limit.adjusted.v1` | Administrator zmienia limit organizacji albo podnosi go rozliczony zwrot. Zwrot, który tylko obniża należną kwotę, niczego nie wysyła. | `organizationId` (UUID) — organizacja, która ma limit; `amount` (liczba) — przyznany limit **po** zmianie. |

- **`amount` to nowa suma**, a nie różnica, w walucie limitu. W treści nie ma waluty ani kwot
  zarezerwowanej i dostępnej, podanego powodu ani informacji, kto dokonał zmiany.
- **Dane jednej organizacji.** Subskrypcja obejmująca całą platformę dostaje zdarzenia wszystkich
  organizacji. Subskrypcja powiązana z organizacją dostaje tylko zdarzenia, których
  `organizationId` wskazuje tę organizację — nigdy innej. Organizacja, która *dziedziczy* limit
  organizacji nadrzędnej, nie jest wskazywana: zdarzenie wskazuje organizację, której limit
  przyznano.
- **Po zatwierdzeniu zapisu.** Zdarzenie jest wysyłane dla zmiany, która została zatwierdzona.
  Zmiana odrzucona (poniżej aktywnych rezerwacji) albo wycofana nie wysyła niczego, a zwrot już
  raz zaliczony nie jest ogłaszany po raz drugi.
- **Gdy moduł jest wyłączony**, typ nie jest oferowany, a nowa subskrypcja na niego jest
  odrzucana; zapisane subskrypcje zostają i nic nie dostają, dopóki moduł nie zostanie włączony
  ponownie.

## Zamówienia opłacane przez płatnika powiązanego {#orders-paid-by-a-related-payer}

Zamówienie złożone z płatnikiem powiązanym (moduł *Related payers*) rezerwuje kredyt **płatnika**,
albo właściciela jego kredytu, gdy płatnik korzysta ze wspólnej puli organizacji nadrzędnej; kredyt
kupującego pozostaje nietknięty. `credit_limits` publikuje `creditAvailabilityReadPort`, przez który
checkout odczytuje dostępny kredyt płatnika, żeby zdecydować, czy oferować metodę płatności w ramach
limitu kredytowego.

## W dzienniku audytu

Przyznanie, zmiana i zaliczenie limitu ze zwrotu to każde jeden wpis w dzienniku audytu całej
platformy (`credit_limit.grant`, `credit_limit.adjust`, `credit_limit.credit_from_return`,
`credit_limit.refund_from_return` dla zwrotu pieniędzy, który obniżył należną kwotę),
zapisany dla organizacji. Dziennik audytu czyta każdy, kto ma `audit_log:read`, bez względu na
to, które organizacje widzi, dlatego wpis mówi, co się zmieniło — `changedFields` (`grantedAmount`,
`reservationAmount`) oraz identyfikatory sprawy zwrotu i obniżonej rezerwacji — i nie zawiera żadnej kwoty. Bieżący limit jest na
ekranie limitu kredytowego organizacji. Wpisy zapisane przed tą zmianą zachowują kwoty, z którymi
zostały zapisane.

## Punkty rozszerzenia

- **Powody zwolnienia** — `releaseByOrder(reason)` przyjmuje dziś `'invoice_paid'`,
  `'order_cancelled'` i `'admin_revocation'`. `'returned'` zapisuje zwrot, po którym nic się już nie
  należy. Nowe powody (np. `'manual_override'`) dodaje się, rozszerzając wyliczenie i
  podłączając wywołanie.

## Po scaleniu organizacji {#when-organizations-are-merged}

Organizacja, która zostaje, zachowuje własny limit kredytowy; jeśli go nie ma, przejmuje limit
duplikatu. Otwarte rezerwacje i zasilenia ze zwrotów przechodzą do jej zaangażowania, które może
przekroczyć limit: podgląd scalania o tym ostrzega, ale scalanie nie jest z tego powodu
odrzucane.

Jeśli obie mają limit, a limity są w różnych walutach, scalanie jest odrzucane, dopóki na limicie
duplikatu jest niespłacone zamówienie: kwoty nie są ani przeliczane, ani sumowane. Scal organizacje,
gdy te zamówienia zostaną opłacone albo anulowane. Rezerwacje już rozliczone pozostają na limicie
duplikatu. Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
