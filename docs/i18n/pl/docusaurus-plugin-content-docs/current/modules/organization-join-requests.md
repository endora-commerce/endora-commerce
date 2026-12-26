---
title: Prośby o dołączenie
description: Jak osoba rejestrująca się z NIP-em istniejącej firmy prosi o dołączenie do niej i jak administratorzy firmy lub operator zatwierdzają prośbę, wybierają miejsce i rolę.
---

# Prośby o dołączenie

Zdarza się, że ktoś rejestruje się z NIP-em firmy, która ma już konto w sklepie, na przykład
nowy pracownik istniejącego klienta. Domyślnie rejestracja nie tworzy drugiego konta dla takiego
NIP-u: osoba dostaje e-mail, że firma ma już konto, z prośbą o zaproszenie od jej administratora.
Gdy sklep na to pozwala, osoba może zamiast tego **poprosić o dołączenie** do firmy. Decyzję podejmują wtedy
administratorzy firmy albo operator. Zatwierdzenie przenosi osobę do firmy lub do jednego z
jej oddziałów, z rolą wybraną przez decydującego.

## Włączanie {#switching-it-on}

Na ekranie **Ustawienia**, grupa *Organizacje*:

| Ustawienie | Domyślnie | Znaczenie |
| --- | --- | --- |
| `organizations.registration.conflict_policy` | `refuse` | `refuse`: dla istniejącego NIP-u nie powstaje żadne konto, a rejestrujący dostaje o tym e-mail. `join_request`: rejestrujący może poprosić o dołączenie do firmy, która ma ten NIP. |
| `organizations.join_requests.decided_by` | `organization_administrators` | Kto decyduje: administratorzy firmy albo zawsze operator (`operator`). |
| `organizations.join_requests.expiry_days` | `14` | Prośba, o której nikt nie zdecydował, wygasa po tylu dniach (1 – 90). |
| `organizations.join_requests.daily_limit_per_organization` | `20` | Najwięcej próśb, jakie jedna firma otrzymuje w ciągu dnia sklepu (1 – 1000). Powyżej tego dnia nie powstaje żadna prośba, a rejestrujący dostaje e-mail, jak przy `refuse`. |
| `organizations.join_requests.time_zone` | `Europe/Warsaw` | Kiedy zaczyna się dzień sklepu dla limitu dziennego. Podaj strefę czasową IANA. |

Gdy polityka ma wartość `join_request`, formularz rejestracji w sklepie pokazuje opcjonalną
**wiadomość do firmy**.

## Strona rejestrującego {#the-registrants-side}

1. Osoba rejestruje się z NIP-em firmy. Dostaje własne konto w organizacji prywatnej, prośba
   zostaje zapisana, a na adres e-mail przychodzi wiadomość z prośbą o jego potwierdzenie.
   Sklep pokazuje *Sprawdź skrzynkę e-mail*, jak po każdej rejestracji, i nie podaje nazwy
   firmy. Nic w odpowiedzi nie zdradza, czy NIP ma konto, do jakiej firmy należy ani jak się ona
   nazywa.
2. Potwierdzenie adresu wysyła prośbę. Od tej chwili jest **oczekująca**.
3. Na stronie konta osoba widzi *Oczekiwanie na dołączenie do …* z nazwą firmy i NIP-em w
   brzmieniu, w jakim je wpisała. Dopóki prośba jest otwarta, może ją **wycofać**. Decyzja jest
   tam widoczna przez 30 dni.

W trakcie oczekiwania osoba może się logować, ale to, czy może kupować, zależy od kanału
sprzedaży. Jeśli kanał nie dopuszcza kupujących bez firmy
(`customers.allow_registration_without_organization` jest wyłączone), jej organizacja prywatna
czeka na weryfikację i nie może składać zamówień. Jeśli kanał na to pozwala, osoba może kupować
dla siebie, dopóki prośba nie zostanie rozpatrzona.

Jedna osoba ma najwyżej jedną otwartą prośbę.

## Kto decyduje {#who-decides}

Przy wysłaniu prośba jest raz **kierowana**:

- do **administratorów firmy**, gdy `decided_by` ma wartość `organization_administrators`, firma
  jest aktywna i ma co najmniej jednego aktywnego Administratora. Każdy Administrator dostaje
  e-mail w swoim języku, o ile kanał sprzedaży go oferuje, a w przeciwnym razie w domyślnym języku kanału, z linkiem do ekranu członków w sklepie;
- w pozostałych przypadkach do **operatora**: z powodu ustawienia, braku aktywnego
  Administratora albo nieaktywnej firmy. Operatorzy dostają powiadomienie w panelu, które
  otwiera prośbę w kolejce.

Operator może zdecydować o każdej prośbie, niezależnie od tego, dokąd ją skierowano.

## Decyzja w sklepie {#deciding-on-the-storefront}

Administrator firmy otwiera **Organizacja → Członkowie**, zakładka **Prośby o dołączenie**.
Zakładka jest widoczna, gdy jakaś prośba oczekuje albo w ostatnich 90 dniach zapadła decyzja.
Przy każdej oczekującej prośbie widać osobę, jej e-mail i wiadomość oraz przyciski
**Zatwierdź** i **Odrzuć**:

- **Zatwierdź** otwiera okno. Lista ról zawiera role firmy, a **Członek** jest wybrany domyślnie.
- **Odrzuć** pyta o opcjonalny powód (do 500 znaków). Osoba otrzyma ten powód e-mailem.

Decydować może tylko rola *Administrator*, bez względu na uprawnienia ról własnych.
Administrator widzi i rozpatruje wyłącznie prośby skierowane do jego własnej firmy.

## Zatwierdzenie do oddziału {#approving-into-a-branch}

Zatwierdzenie może umieścić osobę w firmie albo w jednym z jej **oddziałów** (organizacji
niżej w hierarchii). Gdzie można ją umieścić, zależy od tego, kto decyduje:

- **Administrator firmy bez wglądu w strukturę** może umieścić osobę tylko w samej firmie,
  więc okno nie pokazuje wyboru miejsca;
- **Administrator firmy z wglądem w strukturę** może wybrać firmę albo dowolny jej aktywny
  oddział;
- **operator** może wybrać firmę albo dowolny aktywny oddział, który widzi. Operator, który
  widzi wszystkie organizacje, może wybrać dowolny oddział.

Gdy możliwe jest więcej niż jedno miejsce, okno pokazuje **Dodaj do**. Firma jest na liście
pierwsza, z dopiskiem *(ta firma)*, a pod nią oddziały z wcięciem według poziomu. Lista ról
pokazuje wtedy role wybranego miejsca, z jego rolą *Członek* wybraną domyślnie. Oddział
zablokowany, oczekujący albo usunięty nigdy nie jest proponowany. Jeśli oddział zostanie
zablokowany lub usunięty, gdy okno jest otwarte, zatwierdzenie jest odrzucane komunikatem
*Wybrany oddział nie jest już dostępny*. Okno pozostaje otwarte i wczytuje miejsca ponownie.

Po zatwierdzeniu kolejne żądanie osoby dotyczy już firmy lub oddziału. Nie musi się ona
logować ponownie. Produkty z jej koszyka przechodzą razem z nią, z cenami i dostępnością firmy; produkt, którego firma nie może kupić, jest pomijany i wymieniony na
stronie koszyka.

## Kolejka operatora {#the-operators-queue}

**Organizacje → Prośby o dołączenie** w menu bocznym albo ⌘K / CTRL+K → **Prośby o dołączenie**.

- Aby zobaczyć kolejkę, potrzebujesz uprawnienia **Podgląd próśb o dołączenie do organizacji**
  (`organizations:read-join-requests`). Aby decydować, potrzebujesz **Zatwierdzanie i
  odrzucanie próśb o dołączenie do organizacji** (`organizations:decide-join-requests`). Żadne
  z nich nie należy do roli predefiniowanej.
- Kolejka pokazuje oczekujące prośby wszystkich organizacji, które widzisz, od najstarszej.
  Możesz filtrować po stanie i po tym, kto decyduje. Prośba do firmy, której nie widzisz, się
  nie pojawia.
- Kliknij osobę, aby otworzyć szczegóły prośby. Zatwierdzona prośba pokazuje **Dodano do** i
  rolę. Oddział, którego nie widzisz, jest opisany jako *oddział poza Twoim zasięgiem*.
- Na ekranie organizacji sekcja członków pokazuje **Prośby o dołączenie (n)**, gdy prośby
  czekają. Link otwiera kolejkę zawężoną do tej organizacji.

## Powiadomienia {#notifications}

| Szablon e-maila | Odbiorca | Kiedy |
| --- | --- | --- |
| `organization_join_request_email_confirmation` | rejestrujący | po rejestracji. Nie można go wyłączyć. |
| `organization_join_request_received` | każdy aktywny Administrator firmy | gdy zostanie wysłana prośba skierowana do nich |
| `organization_join_request_approved` | rejestrujący | po zatwierdzeniu. Gdy osoba trafiła do oddziału, podaje oddział i firmę. |
| `organization_join_request_rejected` | rejestrujący | po odrzuceniu, z powodem, jeśli go podano |
| `organization_join_request_expired` | rejestrujący | gdy nikt nie zdecydował na czas |

Gdy zainstalowane jest centrum powiadomień klienta, rejestrujący widzi decyzję także tam.
Wycofanie prośby nikogo nie powiadamia.

## Gdy konto rejestrującego zostaje zanonimizowane {#when-the-account-is-anonymised}

Prośba zostaje, ze swoim stanem i decyzją, i traci to, co wpisała osoba: notatkę, wpisaną nazwę
firmy i powód odrzucenia. Reguła wdrożenia, która na pewien czas odrzuca każdy zapis — przełącznik
prac serwisowych, tryb tylko do odczytu na weekend — zapisana jako middleware poleceń `admit` z `'*'`
albo prefiksem, tego nie zatrzymuje. Wstrzymać to może tylko reguła, która wymienia
`organization.join_request.erase_texts` dokładnie, np. z powodu blokady prawnej; teksty zostają
wtedy, dopóki reguła nie przepuści usunięcia.

Codzienny przebieg nadrabia to, co usunięcie pominęło: przebieg odrzucony przez taką blokadę,
przebieg zakończony błędem albo konto zanonimizowane, gdy moduł `organizations` był wyłączony. Usuwa
teksty każdej prośby, której konto jest zanonimizowane. Konto, którego usunięcie blokada nadal
odrzuca albo które kończy się błędem, jest pomijane i ponawiane następnego dnia, a przebieg obsługuje
pozostałe; na końcu zapisuje jedno ostrzeżenie z liczbą pominiętych kont i identyfikatorami
pierwszych pięciu. Działa razem z przeglądem wygasania próśb o dołączenie, w procesach obsługujących
kolejki.

## Dla programistów {#for-developers}

**Odpowiedź rejestracji jest taka sama dla każdego NIP-u.** `POST /api/v1/organizations/register`
odpowiada `202 { outcome: 'registration_received' }` niezależnie od tego, czy zarejestrowała firmę,
utworzyła prośbę o dołączenie, czy nie zrobiła żadnej z tych rzeczy; rejestrujący dowiaduje się
o tym e-mailem (*Jedna odpowiedź dla każdego NIP-u* na stronie Organizacji). Firma, która wyczerpała
dzienny limit albo zmieniła się w trakcie rejestracji, jest zgłaszana w ten sam sposób, a nie przez
`429 ORGANIZATION_JOIN_REQUEST_LIMIT` czy `409 REGISTRATION_CONFLICT_CHANGED`. Kod limitu pozostaje
odpowiedzią metody `requestToJoin` portu, którą wywołuje kod serwera dla istniejącego konta.

**Punkt polityki.** Wybór między `refuse` a `join_request` to punkt polityki
`organizations.registrationConflict` (`REGISTRATION_CONFLICT_POLICY_POINT` w
`@endora-commerce/contracts`). Ustawienie jest jego wartością domyślną. Wdrożenie może dodać
uczestnika przez `ctx.policyParticipants`, na przykład by odmawiać próśb o dołączenie w jednym
kanale sprzedaży. Uczestnik, który rzuci wyjątek, przekroczy czas albo odpowie spoza schematu,
jest traktowany jak `refuse`. Dane wejściowe nie zawierają ani nazwy firmy, ani NIP-u.

**Hooki.** Rejestracja, która staje się prośbą o dołączenie, **nie** uruchamia Commandu
`organization.register`, więc hook na `organization.register` jej nie zobaczy. Użyj
`organization.join_request.create`. Sześć akcji jest w `ORGANIZATION_HOOKABLE_ACTIONS`:
`joinRequestCreate` i `joinRequestApprove` przyjmują hooki `beforeCommit` i `afterCommit`, a
`joinRequestSubmit`, `joinRequestReject`, `joinRequestWithdraw` i `joinRequestExpire` tylko
`afterCommit`. Zatwierdzenie uruchamia przeniesienie członkostwa
`customer_account.organization.change` jako Command potomny z `source: 'join_request'`. Weto
któregokolwiek z nich sprawia, że nic nie zostaje zapisane.

**Port.** `organizationJoinRequestPort` (`OrganizationJoinRequestPort`) tworzy, zatwierdza,
odrzuca i wycofuje prośby po stronie serwera, tak jak zrobiłby to import albo integracja. Nie
sprawdza uprawnień, więc to wywołujący decyduje o dostępie.

**Zdarzenia.** `organization.join_request.created.v1` i `organization.join_request.decided.v1`.
Zdarzenie decyzji niesie `placementOrganizationId`, gdy prośbę zatwierdzono.

**API sklepu.**

| Metoda i ścieżka | Kto |
| --- | --- |
| `GET /api/v1/me/join-request` | zalogowany rejestrujący: jego ostatnia prośba, otwarta albo rozpatrzona w ostatnich 30 dniach |
| `POST /api/v1/me/join-request/:id/withdraw` | rejestrujący (`{ expectedVersion }`) |
| `GET /api/v1/organizations/mine/join-requests?state=pending\|decided` | Administrator firmy |
| `GET /api/v1/organizations/mine/join-requests/:id/placements` | Administrator firmy |
| `POST /api/v1/organizations/mine/join-requests/:id/approve` | Administrator firmy (`{ placementOrganizationId?, organizationRoleId?, expectedVersion }`) |
| `POST /api/v1/organizations/mine/join-requests/:id/reject` | Administrator firmy (`{ reason?, expectedVersion }`) |

`GET /api/v1/organizations/mine/members` odpowiada też polem `pendingJoinRequestCount`.

**API panelu.** `GET /api/v1/admin/organization-join-requests` (`state`, `routing`,
`organizationId`, `sort`, `page`, `pageSize`) i `GET …/:id` wymagają uprawnienia do podglądu.
`GET …/:id/placements`, `POST …/:id/approve` i `POST …/:id/reject` wymagają uprawnienia do
decyzji. Prośba do firmy, której operator nie widzi, odpowiada `404`.
