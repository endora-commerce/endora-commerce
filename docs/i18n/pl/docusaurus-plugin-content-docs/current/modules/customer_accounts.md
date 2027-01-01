---
title: Konta klientów
description: Logowanie klientów, reset hasła, weryfikacja dwuetapowa, przypisanie roli
---

# Konta klientów (`customer_accounts`)

Dane każdego użytkownika po stronie klienta: logowanie, zarządzanie hasłem, opcjonalna weryfikacja dwuetapowa i rola
w organizacji. Moduł korzysta ze wspólnej usługi sesji z `auth`; odpowiada za tożsamość użytkowników
po stronie klienta.

## API publiczne

Trasy logowania, hasła i resetu obsługuje moduł `organizations`, korzystając z usług tego
modułu.

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `POST /api/v1/auth/customer/login` | E-mail i hasło. Gdy wymagany jest drugi składnik, odpowiada `mfaRequired` (z `challengeId`) lub `mfaSetupRequired` (z `setupTicket`) i nie ustawia sesji; drugi krok to `POST /api/v1/auth/customer/mfa/verify` modułu `mfa` |
| `POST /api/v1/auth/customer/logout` | Zakończenie sesji |
| `POST /api/v1/me/password` | Zmiana hasła (odrzuca błędne `currentPassword`). Udana zmiana wylogowuje konto ze wszystkich pozostałych sesji (sesja, z której wysłano żądanie, zostaje), unieważnia niewykorzystane tokeny resetu hasła i wycofuje każde rozpoczęte, a niedokończone logowanie. |
| `POST /api/v1/auth/password-reset/request` | Rozpoczęcie resetu hasła. Nowy link unieważnia wszystkie wcześniejsze niewykorzystane, więc działa tylko ten z najnowszej wiadomości. Powtarzane żądania dla jednego adresu są ograniczane (zob. niżej) |
| `POST /api/v1/auth/password-reset/confirm` | Użycie tokenu resetu hasła. Wykorzystanie tokenu wylogowuje konto ze **wszystkich** sesji, unieważnia pozostałe niewykorzystane tokeny resetu i wycofuje każde rozpoczęte, a niedokończone logowanie. Potwierdza też adres, na który wysłano link. Link działa tylko, dopóki konto ma ten adres; zmiana adresu kończy wszystkie otwarte linki. |
| `GET /api/v1/admin/customer-groups` | Panel: lista grup klientów (`customer_groups:read`) |
| `PUT /api/v1/admin/customer-groups/:code` | Panel: utworzenie lub aktualizacja grupy o tym kodzie — `name`, opcjonalnie `description` (`customer_groups:write`) |
| `DELETE /api/v1/admin/customer-groups/:id` | Panel: usunięcie grupy klientów, `204` (`customer_groups:write`) |

## Ograniczanie powtarzanych prób

Powtarzane błędne hasła, błędne kody drugiego składnika oraz powtarzane żądania
resetu hasła dla jednego konta klienta otrzymują odpowiedź **429
`CUSTOMER_AUTHENTICATION_THROTTLED`** — z nagłówkiem `Retry-After` i tą samą
liczbą sekund w `error.details.retryAfterSeconds` — dopóki nie upłynie czas
wstrzymania. W czasie wstrzymania odrzucane jest także poprawne hasło, bez
sprawdzania. Adres, który nie należy do żadnego konta, jest ograniczany tak samo
jak adres konta, więc odpowiedź nie zdradza, które adresy mają konta.

| Co jest liczone | Przed wstrzymaniem | Liczone przez |
| --- | --- | --- |
| Błędne hasła dla jednego konta z urządzeń, na których nigdy się na nie nie logowano | 50 | 30 minut od pierwszego |
| Błędne kody drugiego składnika dla jednego konta z takich urządzeń | 20 | 30 minut od pierwszego |
| Żądania resetu hasła dla jednego adresu z takich urządzeń | 5 | 1 godzinę od pierwszego |
| Każde z powyższych z jednego znanego urządzenia | 10 | 30 minut od pierwszego |

Pierwsze wstrzymanie trwa minutę (piętnaście minut dla żądań resetu), a każda
kolejna nieudana próba podwaja je, najwyżej do piętnastu minut (godziny dla
żądań resetu). Udane logowanie zeruje licznik.

**Znane urządzenia.** Ukończone logowanie — hasło oraz, jeśli jest wymagany,
drugi składnik — zostawia na urządzeniu podpisany plik cookie `httpOnly`
`b2b_customer_device`, ważny 90 dni. Nie jest sesją i nie daje żadnego dostępu;
próba, która go niesie, jest liczona w limicie tego urządzenia, a nie całego
konta, więc ktoś, kto zna adres e-mail klienta, nie odetnie go od urządzenia,
na którym już się logował. Plik cookie przestaje być honorowany po zmianie hasła
oraz dopóki konto jest zablokowane lub usunięte.

**Bez liczenia według adresu.** Sklep loguje klientów ze swojego serwera, więc
każda próba dociera do backendu z tego samego adresu; liczenie według adresu
pozwoliłoby jednemu klientowi zablokować wszystkich pozostałych. Sklep przekazuje
plik cookie `b2b_customer_device` przeglądarki przy logowaniu, w drugim kroku i
przy żądaniu resetu, a zapisuje ten, który ustawia backend.

Gdy dla istniejącego konta rozpoczyna się wstrzymanie, zapisywany jest jeden
wpis dziennika audytu `customer_account.authentication_throttled` — dla błędnych
haseł i kodów drugiego składnika. Żądanie resetu nie odczytuje żadnego konta, więc
dla żądań resetu wpis zapisuje asynchronicznie proces roboczy: pierwsze żądanie
odrzucone w danym wstrzymaniu umieszcza w kolejce jedno zadanie, a proces roboczy
zapisuje wpis, gdy adres należy do konta. Jeśli Redis
nie odpowie w ciągu trzech sekund, próba jest odrzucana z **503
`CUSTOMER_AUTHENTICATION_UNAVAILABLE`**.

## Role w organizacji

Każde konto ma dokładnie jedną **rolę w organizacji**, rolę własnej
Organizacji: *Administrator*, *Członek* albo rolę niestandardową zdefiniowaną
przez administratorów Organizacji (same role, ich uprawnienia i trasy należą do
modułu `organizations`). Przypisanie pilnuje baza danych: konto nie może
wskazywać roli innej Organizacji, a roli, którą ma jeszcze jakiekolwiek konto —
także zablokowane lub usunięte — nie da się usunąć.

- **Nowe konta.** Osoba rejestrująca firmę jest jej *Administratorem*. Klient
  indywidualny (B2C) jest *Administratorem* własnej, osobistej Organizacji — po
  samodzielnej rejestracji i po pierwszym logowaniu przez zewnętrznego dostawcę
  tożsamości. Zaproszony członek otrzymuje rolę wskazaną w zaproszeniu.
- **Przeniesienie konta.** Gdy operator przypisuje klienta do innej firmy,
  klient zostaje jej *Administratorem*, jeśli administrował firmą, z której
  przychodzi, a w przeciwnym razie jej *Członkiem*; rola niestandardowa nie
  przechodzi. Klient przenoszony z własnej osobistej Organizacji zostaje
  *Członkiem*. Odłączenie klienta od firmy lub ponowne przypisanie go do
  osobistej Organizacji, która wskazuje go jako właściciela, przywraca go jako
  jej *Administratora*. Każdy inny klient przypisany do osobistej Organizacji
  zachowuje rolę *Członka*, podobnie jak każdy członek starszej osobistej
  Organizacji, która nie wskazuje właściciela.
- **Ostatni administrator.** Organizacja zachowuje co najmniej jednego
  aktywnego administratora: degradacja lub usunięcie ostatniego jest odrzucane
  z **409 `CANNOT_DEMOTE_LAST_ADMIN`** / **409 `CANNOT_REMOVE_LAST_ADMIN`**.
  Zablokowany administrator się nie liczy. Gdy dwóch administratorów w tej
  samej chwili rezygnuje z tej roli, uda się to tylko jednemu. Jeśli w czasie,
  gdy żądanie czeka na swoją kolej, ten sam członek zostanie zmieniony w inny
  sposób, np. przeniesiony lub z inną rolą, żądanie jest odrzucane z **409
  `VERSION_CONFLICT`**. Odśwież dane i zdecyduj ponownie.
- **Następne żądanie.** Sesja odczytuje konto przy każdym żądaniu, więc zmiana
  roli obowiązuje od najbliższego żądania członka, na każdym serwerze.

Zmiany ról są poleceniami (Commands), a każde jest zapisywane w dzienniku
audytu przy Organizacji:

| Akcja | Kiedy |
| --- | --- |
| `customer_account.change_role` | Konto przechodzi do innej roli — także raz na członka, gdy usuwana jest rola, którą ma, a jej członkowie przechodzą do roli zastępczej |
| `customer_account.remove_member` | Członek zostaje usunięty z Organizacji |
| `customer_account.promote_organization_admin` | Operator przywraca dostęp Organizacji, która została bez administratora |

Po zatwierdzeniu zmiany roli ogłaszane jest też zdarzenie
`customer_account.organization_role_changed.v1`.

Gdy rola jest usuwana, `organizations` pyta
`customerAccountRoleCommandPort.holdersOfWithin(em, organizationId, roleId)`
o każde konto, które ją ma — łącznie z zablokowanymi i usuniętymi — na własnej
transakcji usuwania, i przenosi każde z nich poleceniem `change_role`, które
zwraca `changeRole(input)`, uruchomionym jako polecenie podrzędne.
`holdersOf(organizationId, roleId)`, ten sam odczyt na osobnym połączeniu, jest
przestarzałe od 0.115.0; użyj `holdersOfWithin`.

### Tworzenie konta z innego modułu

`customer_account.create` ma jedną implementację, udostępnioną na dwa sposoby:

- `customerAccountCommandPort.create(input, options?)` tworzy konto we własnej
  transakcji — korzysta z tego bezpośrednie dodanie członka przez operatora
  (zob. *Zapisy po stronie serwera* niżej);
- `customerAccountMemberCommandPort.prepareCreate(input)` haszuje hasło
  i zwraca obiekt budujący; `.command({ organizationId, organizationRoleId })`
  to polecenie, które wywołujący uruchamia jako polecenie **podrzędne** swojego
  polecenia przez `ctx.run`, więc konto zostaje zatwierdzone albo wycofane razem
  z zapisem wywołującego. Korzysta z tego samodzielna rejestracja w module
  `organizations`. Przygotuj je, zanim uruchomisz własne polecenie: haszowanie
  jest celowo wolne i nie może odbywać się wewnątrz transakcji.

W obu przypadkach organizacja osobista należy do klienta, dla którego ją
utworzono. Polecenie odrzuca konto w organizacji osobistej innego klienta z
`422 ORGANIZATION_PERSONAL`, tokenem `assign_member`, zanim cokolwiek zapisze;
uruchomione jako podrzędne wycofuje polecenie nadrzędne. Reguła jest czytana
we własnej transakcji polecenia, więc organizacja osobista, którą Twoje
polecenie założyło dla identyfikatora przygotowanego konta, przyjmuje to konto
i żadne inne.

Oba odrzucają adres, który jest już zarejestrowany, kodem **409
`EMAIL_ALREADY_REGISTERED`** — ze wstępnego sprawdzenia i z unikalnego indeksu.

### Gdy konto zostaje utworzone {#account-created}

Po utworzeniu i zatwierdzeniu konta polecenie ogłasza
`customer_account.created.v1` (`CUSTOMER_ACCOUNT_CREATED_EVENT`), raz dla każdego
konta, niezależnie od sposobu utworzenia: rejestracja firmy, rejestracja
z prośbą o dołączenie do firmy, przyjęte zaproszenie, operator, samodzielna
rejestracja klienta, pierwsze logowanie przez zewnętrznego dostawcę albo inny
moduł. Zdarzenie zawiera `eventId`, `occurredAt`, `customerAccountId`
i `organizationId`, bez danych osobowych. Moduł, który tworzy konto, sam go nie
ogłasza.

Dla klienta prywatnego `organizationId` to organizacja osobista. Samo zdarzenie
nie mówi, która to z nich. Subskrybent przeznaczony tylko dla firm sprawdza to
jednym odczytem i dla klienta prywatnego kończy pracę:

```ts
const organization = await organizationDetailsPort.findById(event.organizationId);
if (!organization || organization.isPersonal) return;
```

### Oznaczanie zweryfikowanego adresu z innego modułu

`customer_account.email_verified` jest udostępnione na te same dwa sposoby:
`customerAccountCommandPort.markEmailVerified(id, { verifiedAt })` uruchamia je
we własnej transakcji, a
`customerAccountMemberCommandPort.markEmailVerifiedCommand(id, { verifiedAt })`
zwraca je, by wywołujący uruchomił je jako polecenie **podrzędne** przez
`ctx.run`. Korzysta z tego link weryfikacyjny w module `organizations`:
oznaczenie konta, zużycie tokenu, przekazanie prośby o dołączenie i ich wpisy
w dzienniku audytu są zatwierdzane razem, a dwa kliknięcia w ten sam link
oznaczają konto tylko raz. Konto już zweryfikowane zachowuje pierwszą datę,
nie zapisuje nic w dzienniku i odpowiada `alreadyVerified: true`; nieznany identyfikator kończy się kodem
**404 `NOT_FOUND`**. Polecenie podrzędne przyjmuje też `expectedEmail`, czyli
adres, którego potwierdzenie ma wywołujący: jeśli konto ma już inny, kończy się
kodem **400 `TOKEN_INVALID_OR_EXPIRED`** i nie zostaje oznaczone.

`passwordResetService.redeemReset(token, newPassword)` ustawia hasło i zwraca
`{ customerAccountId, provenEmail }`: adres, na który wysłano link resetu
(`null` dla linku, który nie wskazuje adresu). Samo nie oznacza konta; robi to `organizations`
powyższym poleceniem podrzędnym. `confirmReset` robi to samo i nic nie zwraca.

### Co zawiera dziennik audytu

Dziennik audytu platformy czyta każdy, kto ma `audit_log:read`, bez względu na
to, które organizacje widzi, dlatego wpisy konta zawierają nazwy i strukturę,
nigdy jego wartości:

- zmiana profilu (`customer_account.update_profile`) wymienia zmienione pola
  jako `changedFields`, bez adresu e-mail i bez imienia i nazwiska. Od wersji 0.118.0 imię, nazwisko
  i pola niestandardowe przed zmianą i po niej są wierszem tabeli `customer_account_value_changes`,
  zapisanym w tej samej transakcji, a wpis wskazuje go przez `valueChangeId`. Wiersze czyta tylko
  historia klienta, przez `customerAccountValueChangeReadPort`. Są przechowywane tak długo jak konto;
  `customer_account.anonymized` je usuwa, a wiersz znaleziony przy koncie zanonimizowanym wcześniej
  przywraca je na listę zadania anonimizacji;
- utworzenie konta (`customer_account.create`, `.register_standalone`,
  `.register_social`) wymienia pola, z którymi konto powstało, jego rolę przez
  identyfikator i to, czy adres został potwierdzony. Od wersji 0.115.0
  `customer_account.create` wymienia też klucze pól niestandardowych, z którymi
  konto powstało, jako `changedCustomFields` — nigdy ich wartości i tylko wtedy,
  gdy jakieś są. `customer_account.create` jest poleceniem: pierwszego użytkownika rejestrującej się firmy tworzy ono
  w transakcji rejestracji, więc jego wpis powstaje razem z wpisem
  `organization.register` i ma ten sam identyfikator żądania. Od wersji 0.116.0
  tak samo jest przy samodzielnej rejestracji osoby: rejestracja w sklepie
  (`customer_account.register_standalone`) i pierwsze logowanie przez dostawcę
  tożsamości (`customer_account.register_social`) zapisują konto przez
  podrzędne `customer_account.create`, więc każda z nich zapisuje wpis
  `customer_account.create` obok własnego, dla tego samego konta i z tym samym
  identyfikatorem żądania. Własne `customer_account.create` lub
  `.register_standalone` kupującego, zgłoszone przez inny moduł z jego
  uprawnieniem wywołującego (samoobsługa kupującego), zapisuje też
  identyfikator tego modułu jako `buyerSelfServiceCaller` — `customers` przy
  rejestracji w sklepie, `organizations` przy przyjęciu zaproszenia. Utworzenie
  konta przez operatora oraz utworzenie uruchomione jako polecenie podrzędne
  innego polecenia nie mają tego klucza: wpis podrzędny samodzielnej rejestracji
  go nie ma, wywołującego wymienia tylko własny wpis rejestracji;
- przeniesienie między Organizacjami (`customer_account.organization_assigned`,
  `.organization_unassigned`, `.attach_organization`) jest zapisywane jako
  `changedFields: ['organizationId', 'organizationRoleId']`, z identyfikatorami
  ról, ale bez Organizacji;
- blokada (`customer_account.blocked`, `.unblocked`) zapisuje moment, źródło i
  `hasBlockReason`, nigdy sam powód;
- zmiana pól niestandardowych (`customer.custom_fields.update`) wymienia
  zmienione klucze jako `changedCustomFields`. Od wersji 0.118.0 zapis profilu lub pól
  niestandardowych, który nie zmienia żadnej wartości, nie tworzy wpisu;
- zmiana roli zapisuje rolę przez identyfikator i rodzaj, nigdy nazwę roli
  niestandardowej;
- zmiana preferowanego języka (`customer_account.set_preferred_language`)
  zapisuje `changedFields: ['preferredLanguage']` i jej źródło jako `source`
  (`self_service`, `sign_in` albo `null` dla każdego innego wywołującego), nigdy
  sam język. Kod przekazany przez wywołującego po stronie serwera trafia do
  pola `callerSource` wpisu;
- zmiana zbiorczego widoku (`customer_account.set_subtree_rollup`) zapisuje
  flagę `subtreeRollupEnabled` przed zmianą i po niej. To polecenie, więc wpis
  powstaje w transakcji zmiany;
- zgoda na e-maile (`communication_consent.grant`, `.withdraw`) zapisuje cel,
  źródło i kanał zgody, nigdy jej treść ani język.

Wartości przechowuje samo konto.

## Zapisy po stronie serwera

Inny moduł, moduł nakładki albo proces integracyjny (konektor ERP lub CRM) zapisuje konto
klienta przez **`customerAccountCommandPort`**, port zapisu konta, zadeklarowany jako
`CustomerAccountCommandPort` w `@endora-commerce/contracts`. Nigdy nie zapisuje sam tabeli tego
modułu. Pobieraj go przy każdym użyciu przez
`lazyPort<CustomerAccountCommandPort>(ctx, 'customerAccountCommandPort')`, z
`customer_accounts` w `dependencies` manifestu modułu wywołującego.

| Metoda | Akcja audytu | Co w panelu robi to samo |
| --- | --- | --- |
| `create(input, options?)` | `customer_account.create` | `POST /api/v1/admin/organizations/:id/members` |
| `createStandalone(input, options?)` | `customer_account.register_standalone`, z podrzędnym `customer_account.create` | — (rejestracja kupującego, `POST /api/v1/customers/register`) |
| `updateProfile(id, patch, options?)` | `customer_account.update_profile` | `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId` |
| `block(id, { reason? }, options?)` | `customer_account.blocked` | `POST /api/v1/admin/customers/:id/block` |
| `unblock(id, options?)` | `customer_account.unblocked` | `POST /api/v1/admin/customers/:id/unblock` |
| `softDelete(id, options?)` | `customer_account.deleted` | `DELETE /api/v1/admin/customers/:id` |
| `restore(id, options?)` | `customer_account.restored` | `POST /api/v1/admin/customers/:id/restore` |
| `setCustomerGroup(id, { customerGroupId }, options?)` | `customer_account.group_assigned` | `PUT /api/v1/admin/customers/:id/customer-group` |
| `setCustomFieldValues(id, merge, options?)` | `customer.custom_fields.update` | `PATCH /api/v1/admin/customers/:id/custom-fields` |
| `setSubtreeRollup(id, { enabled }, options?)` | `customer_account.set_subtree_rollup` | `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/rollup` |
| `promoteToOrganizationAdmin(id, options?)` | `customer_account.promote_organization_admin` | — |
| `markEmailVerified(id, { verifiedAt }, options?)` | `customer_account.email_verified` | — (link weryfikacyjny kupującego) |
| `changeRole(id, { organizationRoleId }, options?)` | `customer_account.change_role` | `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/role` |
| `setPreferredLanguage(id, { language }, options?)` | `customer_account.set_preferred_language` | — (strona konta kupującego) |
| `removeMember(id, options?)` | `customer_account.remove_member` | `DELETE /api/v1/admin/organizations/:id/members/:customerAccountId` |
| `anonymize(id, options?)` | `customer_account.anonymized` | — (cykliczna anonimizacja po okresie przechowywania) |
| `recordHistoryRedaction(id, version, options?)` | `customer_account.history_redaction_recorded` | — (cykliczna anonimizacja, gdy usunęła dane z historii konta) |

**Jedna ścieżka zapisu.** Endpointy panelu modułów `customers` i `organizations` wywołują ten
port, więc kliknięcie operatora i wywołanie po stronie serwera uruchamiają to samo polecenie
(Command): jeden wpis audytu z tym samym stanem, we własnej transakcji zapisu. Panel członków
nie zapisuje obok wpisu portu własnego wpisu `customer_account.admin_*`: od wersji 0.115.0
dodanie członka, edycja profilu i usunięcie członka zapisują tylko wpis portu. Dane wejściowe są walidowane w granicach endpointów, a odmowy to błędy
endpointów z ich kodami — `422 VALIDATION_FAILED` dla danych poza granicami, `404
CUSTOMER_NOT_FOUND` w metodach blokady, usunięcia, przywrócenia i grupy, a `404 NOT_FOUND`
w pozostałych, tak jak odpowiadają ich endpointy, oraz własne kody każdej operacji (`409
EMAIL_ALREADY_REGISTERED`, `409 CUSTOMER_ALREADY_DELETED`, `409 CUSTOMER_NOT_DELETED`, `409
CUSTOMER_RESTORE_WINDOW_ELAPSED`, `409 CANNOT_DEMOTE_LAST_ADMIN`, `409
CANNOT_REMOVE_LAST_ADMIN`). Blokada, usunięcie, zmiana roli, awans na *Administratora* i
usunięcie członka odpowiadają `409 VERSION_CONFLICT`, gdy inny zapis zmienił organizację lub
rolę konta w czasie, gdy operacja czekała na blokadę konta. Zmiana roli i awans odpowiadają
`404 NOT_FOUND`, gdy nadawana rola została usunięta w czasie oczekiwania.

**Blokowanie i usuwanie.** Obie operacje odmawiają z `409 ORG_OWNER_DEPLETION`, gdy organizacja
firmowa zostałaby bez aktywnego, niezablokowanego *Administratora*; posiadacze roli są blokowani
przed policzeniem, więc dwa takie zapisy nie mogą przejść jednocześnie. Jedynego członka
organizacji osobistej można zablokować i usunąć. Po zatwierdzeniu zapisu sesje konta są
kończone, więc zablokowany albo usunięty kupujący zostaje od razu wylogowany; gdy magazyn sesji
jest nieosiągalny, zapis pozostaje, a błąd trafia do logu. Zablokowanie konta już
zablokowanego albo odblokowanie niezablokowanego niczego nie zmienia ani nie zapisuje.

**Ogłoszenie wycofania.** Po zatwierdzeniu zablokowania, gdy sesje są już zakończone, ogłaszane
jest `customer_account.blocked.v1` (`CUSTOMER_ACCOUNT_BLOCKED_EVENT`); po zatwierdzeniu usunięcia
konta albo usunięcia członka z organizacji — `customer_account.deleted.v1`
(`CUSTOMER_ACCOUNT_DELETED_EVENT`). Każde niesie `eventId`, `occurredAt`, `customerAccountId`
i `organizationId`, a jego schemat jest w `@endora-commerce/contracts`. Zablokowanie, które
niczego nie zmienia, odblokowanie, przywrócenie i zapis, który nie został zatwierdzony, niczego
nie ogłaszają. Anonimizacja zachowuje własne `customer_account.anonymized.v1`. `api_keys`
unieważnia klucze konta na wszystkie trzy.

**Ogłoszenie zweryfikowanego adresu.** Gdy znacznik z `customer_account.email_verified` zostanie ustawiony
i zatwierdzony, ogłaszane jest `customer_account.email_verified.v1`
(`CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT`) z tymi samymi czterema polami i bez adresu. Ponowna weryfikacja
zweryfikowanego adresu niczego nie ogłasza. Moduł, który przechowuje coś według adresu e-mail, pyta
`customerAccountReadPort.findVerifiedByEmails(emails)` o istniejące konta, które zweryfikowały te adresy;
konta, które tylko mają dany adres, nie ma w odpowiedzi. Tak `newsletter` wiąże swoich subskrybentów.

**Kto zapisał.** Aktor jest aktorem z bieżącego kontekstu, nigdy parametrem: administrator w
żądaniu panelu albo w `withSystemScopeActingFor`; aktor **system** w `withSystemScope` w procesie
w tle, który nie zapisuje administratora — blokada przez system zostawia
`blockedByAdminUserId` puste. Bez żadnego kontekstu tenanta zapis jest odrzucany, zanim
cokolwiek zostanie zapisane. Port nie sprawdza uprawnień — o dostępie decyduje wywołujący — więc
nigdy nie pobieraj go dla trasy dostępnej dla klienta. Nie ma w nim też własnych reguł panelu:
uprawnienia `customers:manage`, zasięgu przedstawiciela handlowego, sprawdzenia
`expectedUpdatedAt` w panelu członków ani okna przywracania z
`customers.deletion_retention_days`, które endpoint panelu stosuje, zanim cykliczna
anonimizacja dotrze do usuniętego konta.

**Opcje** (ostatni parametr każdej metody):

- `source` — kod z małych liter nazywający integrację (`erp`, `erp.customer-master`, co najwyżej
  64 znaki), zapisywany w polu `callerSource` wpisu audytu obok aktora. Każda inna wartość jest
  odrzucana z `422 VALIDATION_FAILED`, zanim cokolwiek zostanie odczytane lub zapisane.
- `expectedVersion` — pomijana: konto nie ma wersji.
- `extensions` — dane dla hooków poleceń akcji, pod kluczem identyfikatora modułu hooka. Hooki
  mogą działać przed commitem i po nim na trzech akcjach: `customer_account.create` (`create`),
  `customer_account.update_profile` (`updateProfile`) i `customer.custom_fields.update`
  (`setCustomFieldValues`); ich referencje to `CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS` w
  `@endora-commerce/contracts`, gdzie jest też `changeOrganization`, czyli zmiana członkostwa:
  akcja dostępna dla hooków, której ten port nie oferuje. Klucz, którego nie przejmuje żaden obecny moduł hooka na danej
  akcji — a na każdej innej metodzie każdy klucz — jest odrzucany z
  `422 COMMAND_EXTENSION_UNCLAIMED`, zanim cokolwiek zostanie zapisane. Od wersji 0.116.0 hooki
  na `customer_account.create` działają też przy rejestracji w sklepie (`createStandalone`) i
  przy pierwszym logowaniu przez dostawcę tożsamości, których konto zapisuje podrzędne
  `customer_account.create`: hook `beforeCommit`, który je odrzuca, odrzuca rejestrację i nic —
  ani konto, ani jego osobista Organizacja — nie zostaje zapisane. Te uruchomienia nie mają
  `extensions`, a `createStandalone` nadal odrzuca każdy klucz.

**Czego port nie oferuje.** Przeniesienie konta do innej organizacji (metody
`setOrganization`, `detachToPersonalOrganization` i `attachToOrganization` starszych portów)
należy do członkostwa w organizacji, które ma własny port. Hasła, logowanie i jego limity to
uwierzytelnianie, a nie zapisy wykonywane przez integrację. Przechwycenie nieznanego
preferowanego języka przy logowaniu pozostaje w `customerAccountPreferencePort.captureIfUnset`,
a wybór kupującego na stronie konta — w `customerAccountPreferencePort.setPreferredLanguage`,
które uruchamia to samo polecenie z kodem `self_service`.

**Usunięte w 0.114.0.** Zapisy, które miały `customerAccountLifecycleWritePort` i
`customerAccountMemberWritePort`, przestarzałe od 0.113.0, zostały usunięte; wywołuj metodę o tej
samej nazwie tutaj. Oba porty zachowują tylko przeniesienia między organizacjami. Lista pracy
cyklicznej anonimizacji, `listDueForAnonymization` i `hasDueForAnonymization`, należy do
`customerAccountReadPort`.

## Anonimizacja usuniętych kont {#anonymization-of-deleted-accounts}

Konto usunięte w panelu albo przez samego klienta można przywrócić przez ustaloną liczbę dni. Potem ten moduł
trwale je anonimizuje, raz dziennie w procesie workera. Modułu nie można wyłączyć, więc dzieje się to także
wtedy, gdy moduł **Klienci**, w którym konta się usuwa i przywraca, jest wyłączony. Co i w jakiej kolejności
jest usuwane, opisuje dokumentacja modułu *Klienci*.

Liczbę dni określa ustawienie `customers.deletion_retention_days` (domyślnie 365) w grupie *Usunięte konta
klientów*. Liczy się wartość domyślnego kanału sprzedaży, a gdy nie ma on własnej, wartość dla wszystkich kanałów. Gdy
ustawienia nie da się odczytać, nic nie jest anonimizowane, a następny przebieg próbuje ponownie.

Harmonogram działa w kolejce `customer_accounts.anonymization-sweep`. Przy pierwszym uruchomieniu worker usuwa
kolejkę wydań sprzed 0.119.0, `customers.anonymization.sweep`, razem z jej harmonogramem.

## Okres przechowywania danych {#kept-data-retention}

Część zapisów zostaje po anonimizacji, bo sklep może musieć się z nich rozliczyć, na przykład notatka, którą
klient wpisał w zamówieniu. Ustawienie `customer_accounts.kept_data_retention_years` (*Okres przechowywania
danych*, grupa *Usunięte konta klientów*) mówi, przez ile pełnych lat są przechowywane, licząc od
końca roku, w którym sprawa się zakończyła. Przyjmuje pełne lata od 1 do 10, domyślnie 6. Jak przy okresie
przywracania, liczy się wartość domyślnego kanału sprzedaży, a gdy nie ma on własnej, wartość dla wszystkich kanałów.

Korzysta z niego moduł *Zamówienia* dla tych notatek (zobacz jego przewodnik) oraz opisane niżej archiwum
dowodów zgód na e-maile, dla kont i subskrybentów newslettera. Zmiana okresu nie przesuwa daty usunięcia
dowodu, który już jest w archiwum. Kod odczytuje je przez `keptDataRetentionPort.years()`, który zgłasza błąd, gdy nie ma użytecznej wartości:
wtedy nie usuwaj niczego.

## Preferowany język

Każde konto może zapisać język, w którym czyta jego właściciel, jako
`CustomerAccountRecord.preferredLanguage`: jeden znacznik języka, zapisany tak,
jak zapisuje go kanał sprzedaży, który go przechwycił (`pl-PL`, `en-US`), albo
`null`, dopóki nie jest znany. Wiadomość o zamówieniu jest pisana w
języku, w którym złożono zamówienie; język konta jest używany dla zamówienia,
którego nie złożono na stronie sklepu (zob. moduł `orders`), i dla każdej innej wiadomości do konta: o
zapytaniu ofertowym, koszyku czekającym na zatwierdzenie, prośbie do płatnika, reklamacji bez
zamówienia albo o samym koncie. Wewnątrz żądania nic się nie zmienia: język odpowiedzi
nadal wynika z nagłówka `Accept-Language` żądania.

**Skąd się bierze.**

- **Przy tworzeniu konta** — z żądania, które je tworzy: nagłówek
  `Accept-Language`, dopasowany do kanału sprzedaży żądania — znaczniki w
  kolejności preferencji (`q`), każdy dokładnie albo według języka bazowego
  (`en` → `en-US`); wygrywa pierwszy, który kanał oferuje, a w ostateczności
  domyślny język kanału.
  Dotyczy to rejestracji firmy, rejestracji klienta indywidualnego (B2C),
  przyjęcia zaproszenia (język zaproszonego, nie zapraszającego) i pierwszego
  logowania przez zewnętrznego dostawcę tożsamości (język strony, na której
  logowanie rozpoczęto). Konto utworzone przez operatora w panelu organizacji
  nie zapisuje żadnego.
- **Przy logowaniu, tylko dopóki jest nieznany** — dla konta sprzed wprowadzenia
  tego pola albo utworzonego przez operatora. Język jest zapisywany po
  zaakceptowaniu hasła, blokady i dostępu do sklepu, zanim padnie pytanie o drugi
  składnik; logowanie przez dostawcę tożsamości do istniejącego konta działa tak
  samo. Odrzucone logowanie niczego nie zapisuje, operator działający w imieniu
  klienta niczego nie zapisuje, a logowanie nigdy nie zastępuje języka, który
  konto już ma. Jeśli zapis się nie powiedzie, logowanie i tak się udaje.
- **Wybór samego klienta** na stronie konta w sklepie — jedyne, co zastępuje
  zapisany język. Zob. moduł `customers`.

**Odczyt.** `customerAccountReadPort` zwraca to pole w każdym rekordzie. Nadawca
dopasowuje je do kanału, dla którego tworzy wiadomość, funkcją
`accountMessageLanguage(channel, preferredLanguage)` z
`@endora-commerce/contracts` — dokładnie ten język, w
przeciwnym razie język o tym samym języku bazowym, a w ostateczności domyślny
język tego kanału. Język, którego kanał już nie oferuje, prowadzi więc do języka
zastępczego zamiast do błędu, a gdy kanał wycofuje język, niczego się nie
migruje.

**Zapis z innego modułu.** `customerAccountPreferencePort` ma dwie metody i obie
wykonują polecenie `customer_account.set_preferred_language`:
`setPreferredLanguage(customerAccountId, tag)` zapisuje znacznik w otrzymanej
postaci (wywołujący sprawdził go względem kanału żądania) i odpowiada 404
`NOT_FOUND` dla nieznanego konta; `captureIfUnset(customerAccountId, tag)`
zapisuje tylko wtedy, gdy konto nie ma języka, a w przeciwnym razie nic nie
robi — bez zapisu i bez wpisu audytu.

**Dane osobowe.** Język opisuje osobę. Nigdy nie trafia do wpisu audytu ani do
logów, a anonimizacja usuwa go razem z imieniem, nazwiskiem i adresem e-mail;
konto zanonimizowane przed wprowadzeniem tego pola, które nadal go ma, kończy
najbliższe przejście anonimizacji.

## Zgody na e-maile {#communication-consents}

Niektóre e-maile wolno wysyłać tylko klientowi, który się na nie zgodził. Ten moduł prowadzi jeden rejestr
takich zgód dla wszystkich modułów, które wysyłają takie wiadomości. Rejestr jest tutaj, bo tego modułu nie
można wyłączyć: klient zawsze może wycofać zgodę, niezależnie od tego, czy moduł wysyłający wiadomości jest
włączony. W tej wersji o taką zgodę prosi jeden moduł, `product_reviews`, na potrzeby próśb o opinię. Zgody na newsletter nie trafiają tutaj; prowadzi je moduł `newsletter`.

**Co jest zapisywane.** Jeden wiersz na zgodę, jako dowód jej udzielenia: kiedy, gdzie (przy składaniu
zamówienia czy na koncie), w którym kanale sprzedaży, w jakim języku, pełna nazwa nadawcy, treść dokładnie taka,
jaką klient widział, z brzmieniem ustawionym przez wdrożenie, tekst pod nią i adres polityki prywatności, oraz
to, z czym zgody udzielono, na przykład zamówienie. Wycofanie dopisuje do wiersza czas i sposób, a każdy e-mail
wysłany na podstawie zgody – czas wysłania. Poza tym wiersz się nie zmienia, a ponowna zgoda tworzy nowy.
Dziennik audytu odnotowuje każde udzielenie i wycofanie tylko za pomocą kodów i identyfikatorów, nigdy z
treścią.

Przy anonimizacji konta jego zgody trafiają do archiwum dowodów: zob.
[Dowody zgód na e-maile](#consent-proofs).

**Osobna zgoda dla każdego kanału sprzedaży.** Zgoda udzielona w jednym sklepie nie pozwala na e-mail z innego.
Link w e-mailu wycofuje zgodę dla kanału, z którego e-mail przyszedł, a lista na koncie klienta podaje sklep przy
każdej zgodzie.

### Kto wysyła e-maile {#consent-sender}

Zgoda wymienia firmę, która wysyła e-maile, i pokazuje, gdzie jest jej polityka prywatności. Podaj jedno i
drugie dla każdego kanału sprzedaży w **Ustawieniach → Zgody na e-maile**. Domyślnie oba pola są puste.

| Ustawienie | Kod | Co zawiera |
| --- | --- | --- |
| Pełna nazwa nadawcy | `customer_accounts.consent_sender_name` | Pełna nazwa firmy, do 200 znaków. Klient widzi ją jako nadawcę, w treści, na którą się zgadza, i jako administratora swoich danych osobowych, w tekście pod nią |
| Adres polityki prywatności | `customer_accounts.consent_privacy_policy_url` | Pełny adres internetowy, zaczynający się od `https://` lub `http://`. Link do niego jest pod treścią |

- **Dopóki któreś pole jest puste**, w kanale nie można wyrazić zgody i nic nie jest wysyłane na podstawie zgód
  udzielonych w nim wcześniej.
- **Zmiana pełnej nazwy** wstrzymuje e-maile do wszystkich, którzy zgodzili się pod poprzednią nazwą, bo zgodzili
  się na wiadomości od kogoś innego. Sklep zapyta ich ponownie. Ich zgody się nie zmieniają, więc przywrócenie
  poprzedniej nazwy przywraca też te zgody. Zgoda pod nową nazwą kończy poprzednią, która zostaje jako dowód.
- **Zmiana adresu** nie wpływa na wcześniejsze zgody. Każda zachowuje adres, który był pokazany.

Pod treścią, poza polem, klient czyta, że zgodę można wycofać w każdej chwili, że nie wpływa to na wcześniej
wysłane wiadomości i kto jest administratorem danych, z linkiem do polityki prywatności. Brzmienie można zmienić w
**Ustawieniach → Tłumaczenia** (`communicationConsents.notice`). Zostaw w nim `{company}`, tak samo jak
w treści zgody: bez tego sklep nie pyta o zgodę w danym języku. Zgody udzielone wcześniej pozostają ważne.

**Jak klient wycofuje zgodę.**

- **Linkiem z e-maila.** Otwiera on stronę z jednym przyciskiem i nie wymaga logowania. Samo otwarcie strony
  niczego nie wycofuje, więc program pocztowy, który sprawdza linki, nie wycofa zgody. Link użyty ponownie
  znów potwierdza i niczego nie zapisuje. Naciśnięcie przycisku później niż 15 minut po otwarciu linku albo w
  przeglądarce, która nie zapisuje plików cookie, kończy się prośbą o ponowne otwarcie linku.
- **Na koncie**, na stronie *Zgody na e-maile*, która pokazuje niewycofane zgody: sklep, treść, na którą klient
  się zgodził, i przycisk *Wycofaj* przy każdej. Menu konta pokazuje tę stronę, gdy jest na niej jakaś zgoda
  albo gdy włączony jest moduł, który o zgodę prosi.

**Zgody udziela tylko klient.** Administrator zalogowany jako klient nie może udzielić zgody w jego imieniu, może ją
wycofać. Do usuniętego konta nic nie jest wysyłane, dopóki można je jeszcze przywrócić.

**Administrator** widzi zgody klienta, także wycofane, na ekranie klienta w **Aktywność → Zgody na
e-maile**. Lista jest tylko do odczytu.

**Gdy moduł, który poprosił o zgodę, jest wyłączony**, niczego nie wysyła. Jego zgody pozostają ważne, można je
zobaczyć i wycofać, a po włączeniu modułu znów obowiązują.

**Gdy link już nie działa**, klient widzi jedną stronę, w języku e-maila, która o tym mówi i prowadzi do strony
*Zgody na e-maile*, w razie potrzeby przez logowanie. Strona nie podaje powodu. Klient, którego konto nie ma
dostępu do kanału sprzedaży, zamiast tego dowiaduje się, że ma skontaktować się ze sklepem; zgodę może wtedy wycofać
administrator zalogowany jako klient. Link przestaje działać, gdy:

- zmieniono klucz sesji instancji (`SESSION_COOKIE_SECRET`). Unieważnia to wszystkie wysłane linki, tak samo jak
  wylogowuje wszystkich i unieważnia linki gości modułu `returns`. Na stronie konta nadal można wycofać zgodę;
- klient wycofał zgodę, a potem udzielił jej ponownie. Stary link nie kończy nowej zgody; robi to link z nowszego
  e-maila.

Link do konta usuniętego lub zanonimizowanego nadal potwierdza wycofanie, bo nic już nie zostanie wysłane.

**Limit dla linku** to 60 żądań na dziesięć minut na odwiedzającego. Sklep wywołuje backend w imieniu
odwiedzającego i przekazuje jego adres, więc backend musi ufać sklepowi jako serwerowi pośredniczącemu:
`TRUSTED_PROXY_HOPS` lub `TRUSTED_PROXY_ADDRESSES`. Bez tego wszyscy odwiedzający mają wspólny limit i zalew żądań
od jednego z nich blokuje link wszystkim.

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET /api/v1/me/communication-consents` | Niewycofane zgody zalogowanego klienta, każda z `id` i nazwą sklepu, oraz informacja, czy włączony jest moduł, który o zgodę prosi (`offered`). `label` ma wartość `null`, gdy moduł danej zgody jest wyłączony. `proofKeeping` to `{ years, addressKept }`: przez ile lat dowód byłby przechowywany i czy z adresem, jak w części [Dowody zgód na e-maile](#consent-proofs) |
| `DELETE /api/v1/me/communication-consents/:consentId` | Wycofanie jednej zgody, `204`; tak samo, gdy już się skończyła. `404` dla nieznanego identyfikatora i dla zgody innego klienta |
| `POST /api/v1/communication-consents/withdraw` | Wycofanie za pomocą `token` z linku, bez logowania, `204`; `422 COMMUNICATION_CONSENT_LINK_INVALID` dla linku, który już nie działa |
| `POST /api/v1/communication-consents/withdraw/check` | Odpowiedź, której udzieliłaby trasa powyżej; niczego nie zapisuje |

### Dowody zgód na e-maile {#consent-proofs}

Sklep może musieć wykazać, że klient zgodził się na e-maile, także wtedy, gdy jego konta już nie ma. Przy
anonimizacji konta każda jego zgoda zostaje jako dowód: wszystko, co było z nią zapisane, oraz adres e-mail
klienta. Zgoda, której nikt nie wycofał, kończy się w tym momencie. Na podstawie dowodu nigdy nie jest wysyłany
e-mail i żaden link go nie wycofuje.

To samo archiwum przechowuje zgody subskrybentów newslettera, które moduł `newsletter` przekazuje przy
usuwaniu subskrybenta. Taki dowód zawiera kod i typ zgody, jej treść w postaci, w jakiej ją pokazano, czas i
miejsce jej udzielenia, potwierdzenie double opt-in, jeśli było, język oraz zaszyfrowany adres. Newsletter nie
zapisywał przy zgodach nadawcy, tekstu pod zgodą ani linku do polityki prywatności, dlatego ekran pokazuje je
jako *nie zapisano*.

- **Adres jest zaszyfrowany** kluczem `SETTINGS_SECRET_ENCRYPTION_KEY`. Bez tego klucza dowód zgody konta jest
  przechowywany bez adresu i można go znaleźć tylko po zamówieniu; zgoda newslettera nie jest wtedy
  przechowywana wcale, a subskrybent i tak zostaje usunięty. Klucz, który jest ustawiony, ale nie działa,
  wstrzymuje anonimizację konta ze zgodami do czasu poprawienia. Po zmianie klucza uruchom
  `settings reencrypt-secrets`, zgodnie ze stroną *Klucze szyfrowania i ponowne szyfrowanie* w przewodniku operacyjnym: polecenie obejmuje też te adresy. Adresu,
  którego klucz przepadł, nie da się już odczytać.
- **Dowód jest przechowywany przez okres ustawiony w sklepie**, *Okres przechowywania danych* (domyślnie 6 lat,
  zobacz [wyżej](#kept-data-retention)), od końca roku kalendarzowego, w którym zgoda się skończyła albo,
  jeśli to później, wysłano na jej podstawie ostatni e-mail. Potem usuwa go codzienne zadanie. Zgoda, która
  skończyła się w ostatnich godzinach roku, może być przechowywana o rok dłużej, bo w każdej strefie czasowej
  rok kończy się w innym momencie. Zadanie działa niezależnie od tego, czy moduł `customers` jest włączony.
  Datę ustala się przy zapisie dowodu, według okresu, który wtedy obowiązuje. Gdy ustawienia nie da się
  odczytać, nic nie jest archiwizowane ani anonimizowane, a następny przebieg próbuje ponownie.
- **Dowód to nadal dane osobowe.** Dopóki dowody nie zostaną usunięte, zanonimizowanego klienta, który zgodził
  się na e-maile, można na ich podstawie zidentyfikować. Uwzględnij to w rejestrze czynności przetwarzania i w
  polityce prywatności.
- **Konta zanonimizowane i subskrybenci newslettera usunięci, zanim zaczęto przechowywać dowody, nie mają
  ich.** Ich zgody zostały usunięte.

**Gdzie czytają o tym klient i operator.** Przy usunięciu konta nic nie jest wysyłane, dlatego obaj dowiadują
się o tym wcześniej, słowami dwóch punktów powyżej: jak długo dowód jest przechowywany, licząc od końca roku, i
czy zawiera adres, co ma miejsce tylko przy działającym kluczu.

- Klient czyta to pod wstępem strony **Zgody na e-maile** na swoim koncie, gdy ma co najmniej jedną zgodę.
- Operator czyta to w potwierdzeniu **Usuń** na stronie klienta, gdy klient wyraził co najmniej jedną zgodę,
  także wycofaną.
- Okres i to, czy adres jest przechowywany, oba miejsca biorą z odpowiedzi backendu, z pola `proofKeeping`
  w `GET /api/v1/me/communication-consents` powyżej i w zgodach klienta w module `customers`; gdy go brak, nie
  mówią o dowodzie nic.

**Aktualizacja własnego storefrontu.** Sklep ma własną kopię storefrontu, więc akapit trafi do niego dopiero po
skopiowaniu: akapit po wstępie i funkcja `proofKeepingNotice` w
`app/(account)/account/communication-consents/page.tsx` oraz klucze `communicationConsents.list.proofKept.*`
w `lib/i18n/messages/communication-consents.ts`, po angielsku i po polsku. Okres jest grupą form liczby
mnogiej, więc zachowaj wszystkie cztery formy.

**Aby znaleźć dowód**, otwórz **Dowody zgód na e-maile** z palety poleceń (⌘K lub Ctrl+K). Nie ma ich w menu
bocznym. Szukaj po adresie e-mail, co znajduje oba rodzaje dowodów, albo po numerze zamówienia, przy którym
udzielono zgody, co znajduje tylko dowody kont, i wybierz powód. Każdy dowód podaje swój rodzaj. Nie ma listy ani eksportu, a adres nigdy nie jest pokazywany. Ekran ostrzega, gdy części adresów nie
można odczytać skonfigurowanymi kluczami, bo wynik może być wtedy niepełny.

- Uprawnienie to `communication_consent_proofs:read`. Po instalacji nie ma go żadna rola, więc nadaj je
  świadomie; rola z pełnym dostępem (`*`) je ma. Administrator, który widzi tylko część klientów, na przykład
  przedstawiciel handlowy, dostaje odmowę nawet z tym uprawnieniem.
- Każde wyszukanie trafia do dziennika audytu jako `communication_consent_proof.lookup`: kto szukał, kiedy, z
  jakiego powodu, które dowody znaleziono i ile każdego rodzaju. To, co wpisano, nie jest zapisywane. Usunięcie dowodu to
  `communication_consent_proof.expired`.

| Metoda i ścieżka | Cel |
| --- | --- |
| `GET /api/v1/admin/communication-consent-proofs/search-options` | Czy można szukać po adresie (`byAddress`) i po numerze zamówienia (`byOrder`) |
| `POST /api/v1/admin/communication-consent-proofs/lookup` | `{ by: 'address', address, reason }` albo `{ by: 'order', orderNumber, reason }`; najwyżej 100 dowodów, od zgody zakończonej najpóźniej, i dziesięć wyszukań na minutę dla każdego administratora. `reason` to `customer_request`, `complaint`, `authority_request` albo `legal_claim`. `422 COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE` bez klucza, `422 COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE` bez `orders`, `403 COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED` dla administratora, który widzi tylko część klientów, `429 COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY`, gdy trwa inne wyszukiwanie po adresie |

### Prośba o zgodę z innego modułu

Zadeklaruj cel w haku `ctx.onBoot`, z `customer_accounts` w `dependencies` manifestu:

```ts
ctx.onBoot(() => {
  const purposes = lazyPort<CommunicationConsentPurposeRegistryPort>(ctx, 'communicationConsentPurposeRegistry');
  purposes.register({
    code: 'my_module.follow_up',
    contributorModuleId: 'my_module',
    resolveText: async ({ language, senderName }) =>
      (await i18n.translate('my_module', 'followUp.consentText', language)).replace('{company}', () => senderName),
    labelMessage: { scope: 'my_module', key: 'followUp.consentLabel' },
  });
});
```

Kod to identyfikator modułu, kropka i nazwa w `snake_case`. Treść może mieć do 2 000 znaków i musi zawierać
`senderName`, czyli pełną nazwę z ustawień; bez niej sklep nie pyta o zgodę, a zgody udzielone
wcześniej się nie zmieniają. `resolveText` dostaje też
`shopName` i `salesChannelId`. Następnie użyj
`communicationConsentPort` (`CommunicationConsentPort` w `@endora-commerce/contracts`):

- `offeredOn(salesChannelId)` odpowiada, czy podano nadawcę i politykę prywatności kanału. Gdy zwraca `false`, nie
  pytaj o zgodę i nie planuj e-maili;
- `state(accountId, code, { language, salesChannelId })` zwraca informację, czy zgoda jest aktywna w kanale, oraz
  `wording`: treść przy polu, tekst i link do polityki prywatności pod nią i skrót wszystkich trzech. Pokaż je
  wszystkie i odeślij skrót razem z decyzją klienta, dla tego samego języka i kanału. `wording` ma wartość `null`,
  gdy nie można wyrazić zgody: nie pokazuj wtedy pola, nawet jeśli `active` ma wartość `true`;
- `canBeAgreedTo(code, { language, salesChannelId })` zwraca `false`, gdy `wording` ma wartość `null`. Użyj tego, żeby
  powiedzieć sklepowi, że nikt nie jest pytany o zgodę;
- `grant(…)` zapisuje zgodę. Skrót czegokolwiek innego niż aktualna treść jest odrzucany kodem `409 COMMUNICATION_CONSENT_TEXT_CHANGED`, więc
  zapisana treść to zawsze ta, którą pokazano. Sesja otwarta przez administratora w imieniu klienta jest odrzucana kodem
  `403 COMMUNICATION_CONSENT_ON_BEHALF_REFUSED`; o tym, kto poza tym może udzielić zgody, decyduje trasa twojego modułu. `state` i `grant` odpowiadają `422 COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` dla celu, którego
  moduł jest wyłączony, a `grant` także tam, gdzie `wording` ma wartość `null`;
- `activeAmong(accountIds, code, salesChannelId)` zwraca konta, które zgodziły się w tym kanale na e-maile od jego
  obecnego nadawcy, bez usuniętych. Pytaj o to tuż przed wysłaniem, dla kanału, z którego wychodzi e-mail;
- `withdrawalToken({ customerAccountId, purposeCode, salesChannelId })` zwraca `token` do linku w e-mailu
  i `consentId` albo `null`, gdy żadna zgoda nie jest aktywna.
  Link to `/consent/withdraw/link?token=…` w sklepie danego kanału, z prefiksem URL języka e-maila;
- `emailSent(consentId)` zapisuje przy zgodzie, kiedy wysłano na jej podstawie e-mail. Wywołaj to po każdym,
  z `consentId` otrzymanym razem z tokenem.

## Encje

`CustomerAccount` (e-mail, passwordHash, organizationRoleId, preferredLanguage), `PasswordResetToken`,
`CustomerCommunicationConsent` (jedna zgoda na określone e-maile; zob. *Zgody na e-maile*),
`CustomerAccountValueChange` (wartości zastąpione jedną zmianą; zob. *Co zawiera dziennik audytu*).
`organizationRoleId` wskazuje rolę konta w organizacji. Starsze, dwuwartościowe
pole `role` (`organization_admin | regular_user`) jest nadal utrzymywane zgodnie
z nią, dopóki platforma z niego nie zrezygnuje, i zostanie usunięte.

## Punkty rozszerzenia

- **Reguły na polach profilu** — e-mail, imię i nazwisko konta tworzą zbiór pól
  `customer_account` (`CUSTOMER_ACCOUNT_FIELD_SET` w `@endora-commerce/contracts`). Poza etykietą,
  tekstem pomocy, podpowiedzią, pozycją i zachowaniem wdrożenie może zawęzić walidację każdego z
  tych pól albo wymagać do jego zmiany uprawnienia. Serwer egzekwuje taką regułę przy tworzeniu
  członka i edycji profilu przez administratora oraz przy rejestracji uruchomionej przez
  wywołanie systemowe. Nie egzekwuje jej przy własnym zapisie kupującego w sklepie (samodzielnej
  rejestracji, przyjęciu zaproszenia czy logowaniu przez zewnętrznego dostawcę). Anonimizacja wykonywana przez cykliczne czyszczenie po okresie przechowywania
  (`customer_account.anonymized`) jest zadeklarowana jako **usunięcie danych osobowych**: żadna
  taka reguła jej nie odrzuca, a nadal jest zapisem przez Command Bus z wpisem w dzienniku audytu
  (konstytucja, zasada XV, `specs/193-admin-form-extensions/` D-300.54).

  **Klucz API powiązany z organizacją nie może zmienić pola z uprawnieniem zapisu.** Gdy
  wdrożenie ustawi `writePermission` na jednym z tych trzech pól, zapis zmieniający to pole kluczem
  API powiązanym z organizacją jest odrzucany kodem `403 FIELD_WRITE_FORBIDDEN` z
  `details[].reason` równym `api-key-scopes-unresolved` i nic nie zostaje zapisane. Zakresy klucza
  nie docierają jeszcze do polecenia, więc platforma nie potrafi ustalić, czy klucz ma to
  uprawnienie, i zamiast zgadywać, odrzuca zapis. Zbiór pól organizacji działa tak samo. Klucz
  niepowiązany działa jako system: nie jest sprawdzany pod kątem uprawnienia, a walidacja wdrożenia
  nadal go obowiązuje. Jeśli integracja używająca klucza powiązanego musi zmieniać to pole, zostaw
  pole bez uprawnienia zapisu albo wykonuj ten zapis z sesji administratora, który ma to
  uprawnienie, albo kluczem niepowiązanym. Przewodnik *Rozszerzenia formularzy panelu* podaje, która
  reguła dotyczy którego wywołującego.
- **Polityka haseł** — `password-hasher.ts` platformy (`packages/platform/src/kernel/crypto/`)
  opakowuje argon2id; tam dostosowuje się parametry kosztu.
- **Kody zapasowe i drugie składniki uwierzytelniania** — nie należą do tego modułu. Weryfikację dwuetapową klientów
  i administratorów obsługuje moduł `mfa`, na tabeli `mfa_enrolments`, udostępniony pod
  `/api/v1/account/mfa/*`; kody odzyskiwania to tam jednorazowe wiersze. Zastąpiony szkielet, na
  który ten punkt wcześniej wskazywał (`totp-enrolment-service.ts`), usunięto 2026-08-25 — nigdy
  nie pozwalał dokończyć ani jednej rejestracji drugiego składnika.

## Przeniesienie konta do innej organizacji {#membership}

`membershipPort` (`MembershipPort` w `@endora-commerce/contracts`) to jedyny sposób zmiany
organizacji, do której należy konto. Każde wywołanie uruchamia Command
`customer_account.organization.change`, który zapisuje jeden wpis audytu i emituje jedno
zdarzenie `customer_account.organization_changed.v1`:

- `changeOrganization({ customerAccountId, organizationId, organizationRoleId?, source })`
  przenosi konto do innej organizacji. Bez roli konto dostaje rolę *Członek* tej organizacji.
  Jedynym wyjątkiem jest zapisany właściciel wracający do własnej osobistej organizacji, który
  dostaje rolę *Administrator*. Inne konto, które już jest w tej organizacji, dostaje rolę
  *Członek*, podobnie jak członek osobistej organizacji bez zapisanego właściciela.
  Rola innej organizacji daje odpowiedź `404`. Przeniesienie ostatniego aktywnego
  Administratora z firmy daje odpowiedź `409 ORG_OWNER_DEPLETION`. Prywatna organizacja
  źródłowa nigdy nie jest powodem odmowy. Przeniesienie konta do organizacji, do której już
  należy, z inną rolą jest zmianą roli: odebranie w ten sposób roli *Administrator* ostatniemu
  aktywnemu Administratorowi także daje odpowiedź `409 ORG_OWNER_DEPLETION`, niezależnie od tego,
  czy organizacja jest firmowa, czy osobista. Przeniesienie lub odłączenie daje odpowiedź `409
  VERSION_CONFLICT`, gdy inny zapis przeniósł konto lub zmienił jego rolę w czasie, gdy czekało
  ono na blokadę konta. Przeniesienie daje odpowiedź `404`, gdy nadawana rola została usunięta
  w czasie oczekiwania. Przeniesienie konta do organizacji prywatnej innego
  klienta daje odpowiedź `422 ORGANIZATION_PERSONAL`, token `assign_member`, niezależnie od
  `source`; właściciela zawsze można przenieść z powrotem do jego własnej. Reguła jest odczytywana
  w transakcji samego Commanda, więc z dwóch równoczesnych przeniesień do starszej osobistej
  organizacji bez zapisanego właściciela dokładnie jedno się udaje, a drugie zostaje odrzucone.
  Przeniesienie tam, gdzie konto już jest, niczego nie
  zmienia, nie zapisuje wpisu i nie emituje zdarzenia.
- `detachToPersonal({ customerAccountId, source })` przenosi konto z powrotem do jego własnej
  organizacji prywatnej i tworzy ją, jeśli nie istnieje.
- `changeCommand(…)` zwraca to samo przeniesienie lub odłączenie jako Command, dla
  wywołującego, który uruchamia go jako potomny w swojej transakcji. Tak robi zatwierdzona
  prośba o dołączenie, z `source: 'join_request'`.

`source` to jedna z wartości `MEMBERSHIP_CHANGE_SOURCES` (`operator`, `join_request`,
`integration`, `record_merge`, `personal_organization_repair`) albo inny kod w formacie źródła
komend agregatów. Wpis audytu zawiera `mode` i `source`, nigdy nazwę organizacji.

Zdarzenie niesie `customerAccountId`, `fromOrganizationId`, `toOrganizationId`,
`organizationRoleId`, `mode`, `source` i `mergeId`. Sesja przeniesionej osoby trwa dalej: jej
kolejne żądanie dotyczy już nowej organizacji. Jej koszyk w poprzedniej organizacji zostaje
tam, gdzie był.

**Wycofywane od 0.114.0** (usunięcie nie wcześniej niż w kolejnym wydaniu):
`CustomerAccountLifecycleWritePort.setOrganization` zastępuje
`membershipPort.changeOrganization`. `CustomerAccountLifecycleWritePort.detachToPersonalOrganization`
i `CustomerAccountMemberWritePort.attachToOrganization` zastępuje
`membershipPort.detachToPersonal`. `setOrganization` i `detachToPersonalOrganization` już delegują
do Commandu. `attachToOrganization` nadal zapisuje bezpośrednio, we własnej transakcji, i, tak jak Command, odrzuca
przypisanie konta do organizacji osobistej, która nie jest jego własną, z
`422 ORGANIZATION_PERSONAL`, tokenem `assign_member`, zanim cokolwiek zostanie zapisane.
`CustomerAccountOrganizationMoveInput.actorAdminUserId` jest ignorowane: aktorem jest aktor z
kontekstu.

## Po scaleniu organizacji {#when-organizations-are-merged}

Każdy członek duplikatu, łącznie z kontami usuniętymi i zablokowanymi, przechodzi do
organizacji, która zostaje, jedną audytowaną zmianą członkostwa na konto
(`customer_account.organization.change` w trybie `merge`). Role są dopasowywane po nazwie, a
rola niestandardowa, której organizacja, która zostaje, nie ma, jest najpierw kopiowana.
Członkowie pozostają zalogowani i od następnego żądania działają w imieniu organizacji, która
zostaje. Dwa konta jednej osoby pozostają dwoma kontami. Członek, który już należy do
organizacji, która zostaje, zachowuje swoją rolę w niej: scalanie nigdy jej nie zmienia, więc nie
może odebrać tej organizacji jej ostatniego administratora. Zobacz *Scalanie zduplikowanych
organizacji* w dokumentacji modułu Organizacje.
