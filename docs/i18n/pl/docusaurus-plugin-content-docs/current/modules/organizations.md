---
title: Organizacje
description: Organizacje klientów, rejestracja, zaproszenia
---

# Organizacje (`organizations`)

Organizacje klientów — rejestracja, weryfikacja e-mailem, zarządzanie członkami, zaproszenia i
zawieszanie. Pierwszy użytkownik rejestrujący organizację otrzymuje jej rolę Administrator
(zob. *Role* niżej).

## API publiczne

Trasy oznaczone *administrator organizacji* są zastrzeżone dla członka z rolą Administrator
organizacji — sprawdza to serwer przez `organizationPermissionPort.isAdministrator` i odmawia
z `403 FORBIDDEN`; żadne uprawnienie ich nie nadaje (zob. *Role* niżej). Odczyty administracyjne
platformy (`GET /api/v1/admin/*`) przyjmują `customers:read` albo `customers:manage`, a zapisy
wymagają `customers:manage`, chyba że wiersz podaje inny kod.

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `POST /api/v1/organizations/register` | anonimowy | Rejestracja organizacji i jej pierwszego członka; przenosi pola niestandardowe otwarte przy rejestracji (zob. *Pola niestandardowe przy rejestracji* niżej). Zawsze `202 { outcome: 'registration_received' }`, jakikolwiek jest NIP; wynik trafia e-mailem na podany adres (zob. *Jedna odpowiedź dla każdego NIP-u* niżej) |
| `POST /api/v1/auth/email-verification/verify` | anonimowy | Użycie tokenu weryfikacyjnego. Ten sam link otwarty ponownie w okresie ważności daje tę samą odpowiedź co za pierwszym razem i niczego nie zapisuje. Link potwierdza tylko adres, na który został wysłany: gdy konto ma już inny, odpowiedzią jest `400 TOKEN_INVALID_OR_EXPIRED` |
| `POST /api/v1/me/email-verification/resend` | klient | *Wyślij ponownie*: kolejny e-mail weryfikacyjny na adres własnego konta (zob. *Weryfikacja adresu e-mail klienta* niżej). Zawsze puste 202; `403 IMPERSONATION_NOT_PERMITTED` w sesji otwartej w imieniu klienta |
| `POST /api/v1/auth/customer/login` | anonimowy | Logowanie klienta → ustawia ciasteczko `b2b_session`; łączy koszyk anonimowy |
| `POST /api/v1/auth/customer/logout` | klient | Zakończenie sesji |
| `POST /api/v1/auth/password-reset/request` | anonimowy | Zawsze pusta odpowiedź 202 (ochrona przed sprawdzaniem, czy konto istnieje). Po sprawdzeniu limitu żądanie trafia do kolejki dla każdego adresu i w samym żądaniu nic więcej się nie dzieje; proces roboczy wyszukuje adres i, gdy należy on do konta, tworzy token i wysyła e-mail `customer_password_reset` z linkiem do resetu hasła — w sklepie kanału sprzedaży, z którego przyszło żądanie, pod prefiksem jego języka |
| `POST /api/v1/auth/password-reset/confirm` | anonimowy | Użycie tokenu resetu z e-maila. Wykorzystanie tokenu wylogowuje konto ze **wszystkich** sesji, unieważnia pozostałe niewykorzystane tokeny resetu i wycofuje każde rozpoczęte, a niedokończone logowanie. Potwierdza też adres, na który wysłano link, i działa tylko, dopóki konto ma ten adres (patrz *Weryfikacja adresu e-mail klienta* niżej). |
| `GET /api/v1/me` | klient | Bieżący klient (z `organizationRole`, `permissions` i `preferredLanguage`, `null`, dopóki nieznany) i jego organizacja oraz `impersonation: { impersonatorAdminUserId }`, gdy administrator działa jako kupujący |
| `POST /api/v1/me/password` | klient | Zmiana hasła (odrzucana przy błędnym `currentPassword`). Udana zmiana wylogowuje konto ze wszystkich pozostałych sesji (sesja, z której wysłano żądanie, zostaje), unieważnia niewykorzystane tokeny resetu hasła i wycofuje każde rozpoczęte, a niedokończone logowanie. |
| `GET /api/v1/organizations/mine/members` | administrator organizacji | Lista członków, każdy z `organizationRole` |
| `DELETE /api/v1/organizations/mine/members/:id` | administrator organizacji | Usunięcie członka (z ochroną ostatniego administratora) |
| `PATCH /api/v1/organizations/mine/members/:id/role` | administrator organizacji | Przypisanie roli (`{ roleId }`; z ochroną ostatniego administratora) |
| `GET /api/v1/organizations/mine/invitations` | administrator organizacji | Lista oczekujących zaproszeń (nieprzyjętych, nieunieważnionych i niewygasłych), każde z `organizationRole` |
| `POST /api/v1/organizations/mine/invitations` | administrator organizacji | Zaproszenie nowego użytkownika (`{ email, roleId? }`, domyślnie rola Członek); e-mail z linkiem wysyła wstrzyknięty mechanizm poczty. `201` dla każdego adresu, który nie ma konta w tej organizacji (zob. *Członkowie, zaproszenia i sesja* niżej); najwyżej 30 na godzinę na organizację, potem `429 RATE_LIMITED` |
| `DELETE /api/v1/organizations/mine/invitations/:id` | administrator organizacji | Unieważnienie oczekującego zaproszenia |
| `POST /api/v1/organizations/invitations/accept` | anonimowy | Przyjęcie zaproszenia (`{ token, password, firstName, lastName }`), utworzenie konta klienta z rolą wskazaną w zaproszeniu. Token jest przesyłany w treści żądania, więc nie trafia do adresu URL zapisywanego w dzienniku żądań |
| `POST /api/v1/organizations/invitations/inspect` | anonimowy | Czy link do zaproszenia można jeszcze wykorzystać (`{ token }` → `{ data: { usable } }`); strona zaproszenia pyta o to, zanim pokaże formularz. `usable: false` jednakowo dla zaproszenia wykorzystanego, wygasłego, cofniętego i nieznanego tokenu; limit 60 żądań na 10 minut z adresu odwiedzającego (tego, który przekazuje sklep zaufany jako proxy) (`429 RATE_LIMITED`). Tylko odczyt |
| `POST /api/v1/organizations/invitations/:token/accept` | anonimowy | Przestarzałe od 0.115.0, do usunięcia od 0.116.0: to samo przyjęcie z tokenem w ścieżce, zachowane dla sklepu, który nie został jeszcze zaktualizowany. Dziennik żądań maskuje segment z tokenem |
| `GET /api/v1/organizations/mine/addresses` | klient | Lista adresów dostawy i do faktury |
| `POST /api/v1/organizations/mine/addresses` | klient (`addresses.manage`) | Utworzenie adresu |
| `PATCH /api/v1/organizations/mine/addresses/:id` | klient (`addresses.manage`) | Aktualizacja |
| `DELETE /api/v1/organizations/mine/addresses/:id` | klient (`addresses.manage`) | Usunięcie |
| `GET /api/v1/organizations/mine/custom-fields` | klient | Pola niestandardowe organizacji widoczne dla klientów, z wartościami, każde oznaczone jako edytowalne (`editable`) albo nie (zob. *Pola niestandardowe na koncie kupującego* poniżej) |
| `PATCH /api/v1/organizations/mine/custom-fields` | klient (`organizations.edit_custom_fields`) | Edycja pól otwartych na koncie kupującego (`{ values }`) |
| `GET /api/v1/admin/organizations` | administrator | Lista z `filter[status]` / `filter[vatStatus]` / `q` (nazwa albo NIP, zob. *Numery podatkowe* niżej). Organizacje osobiste są pomijane, chyba że podano `includePersonal=true`; wtedy `filter[isPersonal]=true\|false` zostawia jeden rodzaj. `customFieldFilters` — pola niestandardowe organizacji oznaczone jako filtry listy, jako JSON, w kształcie przyjmowanym przez listy zamówień i projektów; pole, którego lista nie oferuje, daje `400 CUSTOM_FIELD_FILTER_UNAVAILABLE` z jego nazwą. Przedstawiciel handlowy widzi tylko organizacje ze swojego zasięgu (zob. pod tabelą), z filtrem czy bez. Pozycja w stanie `pending_verification` ma pole `moderation`: ostatnią ocenę moderacji albo `null`, gdy żadnej nie zapisano (zob. *Polityka moderacji* niżej) |
| `GET /api/v1/admin/organizations/:id/moderation-evaluations` | administrator | `{ items: ModerationEvaluationRecord[] }` — dziesięć ostatnich ocen polityki moderacji, od najnowszej, każda z werdyktem, wyzwalaczem, czasem, powodami (z etykietami w języku czytającego), regułami, które nie zadziałały lub zostały pominięte, oraz kodami, które widziały reguły (zob. *Polityka moderacji* niżej). `404 NOT_FOUND` poza zasięgiem przedstawiciela handlowego |
| `GET /api/v1/admin/organizations/custom-field-filters` | administrator (`customers:read` lub `customers:manage`) | `{ data: CustomFieldListFilterField[] }` — pola niestandardowe organizacji oznaczone jako filtry listy |
| `POST /api/v1/admin/organizations` | administrator (`customers:manage`) | Utworzenie organizacji z jej kanałami sprzedaży (zob. *Kanały sprzedaży* niżej) i wartościami pól niestandardowych (`customFieldValues`). Opcjonalne `parentId` tworzy ją jako oddział (tylko administrator platformy, zob. *Numery podatkowe* niżej) |
| `GET /api/v1/admin/organizations/tax-id-scope` | administrator (`organizations:manage-tax-id-scope`, administrator platformy) | Obowiązujący zakres unikalności NIP, kiedy i przez kogo został ustawiony, ile numerów jest współdzielonych i czy baza danych go egzekwuje (zob. *Zakres unikalności NIP* niżej) |
| `PUT /api/v1/admin/organizations/tax-id-scope` | administrator (`organizations:manage-tax-id-scope`, administrator platformy) | Zmiana zakresu unikalności NIP (`{ scope: 'global' \| 'per-tree-root' }`) |
| `POST /api/v1/admin/organizations/:id/convert-to-company` | administrator (`organizations:convert-to-company`; z `validateTaxId: true` także `customers:manage`) | Zamiana organizacji osobistej na firmową (zob. *Zamiana organizacji osobistej na firmową* niżej) |
| `POST /api/v1/admin/organizations/:id/change-tax-id` | administrator (`organizations:change-tax-id`; z `validateTaxId: true` także `customers:manage`) | Korekta NIP organizacji firmowej (`{ taxId, validateTaxId? }` → `{ data, changed, vatValidation }`; zob. *Korekta NIP* niżej) |
| `GET /api/v1/admin/organizations/sales-channel-options` | administrator (`customers:manage`) | Kanały oferowane w formularzu tworzenia |
| `GET /api/v1/admin/organizations/:id/sales-channels` | administrator (`customers:read` lub `customers:manage`) | Kanały przypisane do organizacji i kanały, które można jej przypisać. `404 NOT_FOUND` dla organizacji spoza zasięgu przedstawiciela handlowego (zob. pod tabelą), jak dla organizacji, która nie istnieje |
| `PUT /api/v1/admin/organizations/:id/sales-channels` | administrator (`customers:manage`) | Zastąpienie przypisanych kanałów (`{ salesChannelIds }`, co najmniej jeden); `404 NOT_FOUND` poza zasięgiem przedstawiciela handlowego, jak przy odczycie |
| `GET /api/v1/admin/organizations/:id` | administrator | Organizacja z listą członków (`updatedAt`, członkowie z `lastLoginAt` i `organizationRole`; `predefinedRoles` podaje role Administrator i Członek) |
| `PATCH /api/v1/admin/organizations/:id` | administrator | Zmiana nazwy, `vatStatus`, `orderConfirmationEmails` lub `fulfilmentStrategy` (z `fulfilmentStrategyWarehouseOrder`) i scalenie wartości pól niestandardowych (`customFieldValues`); opcjonalne `expectedUpdatedAt` → `409 VERSION_CONFLICT`, gdy dane są nieaktualne. **`status` jest odrzucany** odpowiedzią `400 VALIDATION_ERROR` przy `status` i nic z żądania nie zostaje zapisane: status zmienia się wyłącznie przez `POST …/approve`, `…/reject`, `…/block` i `…/unblock`. Jeden wpis audytu, `organization.admin_patch`, zapisywany razem ze zmianą: kody statusu (jako kontekst; PATCH nigdy go nie zmienia), statusu VAT i strategii realizacji przed zmianą i po niej oraz nazwy zmienionych pól (`changedFields`) i pól niestandardowych (`changedCustomFields`) — nigdy nazwa, adresy e-mail do potwierdzeń zamówień ani wartość pola niestandardowego |
| `DELETE /api/v1/admin/organizations/:id` | administrator (`customers:manage`) | Usunięcie miękkie (`204`); odrzucane z `409 ORGANIZATION_HAS_CHILDREN`, dopóki organizacja ma organizację podrzędną (zob. *Hierarchia organizacji*) |
| `GET /api/v1/admin/organizations/:id/history` | administrator (`customers:read` lub `customers:manage`) | Historia zmian organizacji, od najnowszych (`?limit&cursor`), z wartościami (zob. *Historia zmian* niżej). `404 NOT_FOUND` poza zasięgiem przedstawiciela handlowego, tak jak dla organizacji, która nie istnieje; dla scalonej odpowiada |
| `GET /api/v1/admin/organizations/:id/addresses` | administrator | Książka adresowa organizacji |
| `POST /api/v1/admin/organizations/:id/addresses` · `PATCH/DELETE .../:addressId` | administrator (`customers:manage`) | Dodanie, zmiana lub usunięcie adresu (zobacz *Edycja adresów w panelu administracyjnym* w dokumentacji adresów) |
| `POST /api/v1/admin/organizations/:id/members/invite` | administrator | Zaproszenie e-mailem (`{ email, roleId? }`, domyślnie rola Członek; z poziomu platformy) |
| `POST /api/v1/admin/organizations/:id/members` | administrator | Bezpośrednie utworzenie członka z hasłem (`roleId?`, domyślnie rola Członek) i wartościami pól niestandardowych konta (`customFieldValues`). `extensions`, według identyfikatora modułu, jest przekazywane bez zmian do `customer_account.create`; klucz, którego nie przejmuje żaden obecny moduł z hookiem, daje `422 COMMAND_EXTENSION_UNCLAIMED` i nikt nie zostaje utworzony |
| `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/role` | administrator | Przypisanie roli (`{ roleId, expectedUpdatedAt? }`) |
| `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/rollup` | administrator | Włączenie lub wyłączenie wglądu członka w organizacje podrzędne (`{ subtreeRollupEnabled, expectedUpdatedAt? }`) |
| `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId` | administrator | Edycja `firstName`, `lastName` lub `email` członka (co najmniej jednego; `expectedUpdatedAt?` → `409 VERSION_CONFLICT`, gdy nieaktualne). `extensions`, według identyfikatora modułu, jest przekazywane bez zmian do `customer_account.update_profile`; klucz, którego nie przejmuje żaden obecny moduł z hookiem, daje `422 COMMAND_EXTENSION_UNCLAIMED` i nic nie jest zapisywane |
| `DELETE /api/v1/admin/organizations/:id/members/:customerAccountId` | administrator | Usunięcie miękkie członka (z ochroną ostatniego administratora) |
| `POST /api/v1/admin/organizations/:id/recover-admin-access` | administrator | Procedura awaryjna — nadanie istniejącemu członkowi roli Administrator |

**Edycja profilu członka: reguły egzekwowane przez serwer.** Okna *Dodaj członka* (utworzenie konta
od razu) i *Edytuj członka* na stronie organizacji edytują `email`, `firstName` i `lastName` ze
zbioru pól `customer_account`. Nie są formularzem deklarowanym, więc reguły, które wdrożenie ustawia
na tych polach, odczytują z reguł zbiorów pól w efektywnych formularzach (zgłoszenie #2115). Pole,
którego `writePermission` operator nie ma, jest pokazywane tylko do odczytu. Walidacja zawężona
przez wdrożenie oraz `requiredWhen`, który czyta tylko te trzy pola, są sprawdzane przed zapisem, z
tymi samymi zdaniami co odmowa serwera. Utworzenie konta zapisuje wszystkie trzy pola, więc gdy
któreś z nich jest tylko do odczytu, okno odmawia utworzenia i mówi dlaczego pod tym polem.
Wysłanie zaproszenia nie tworzy konta i te reguły go nie dotyczą. Serwer nadal egzekwuje każdą
regułę przy zapisie, także `requiredWhen` czytający inne pole. Odmowa jest pokazywana pod polem,
którego dotyczy (`403 FIELD_WRITE_FORBIDDEN`, `422 FIELD_RULE_VIOLATION` albo szczegół walidacji
żądania), a komunikat odpowiedzi pod formularzem. Nadpisania prezentacji, które wdrożenie albo
układ formularzy operatora ustawia na formularzach (etykieta, pomoc, kolejność, tylko do odczytu,
ukrycie), nie dotyczą tych okien.

**Do których organizacji sięga przedstawiciel handlowy.** Reguła jest jedna i stosuje ją każdy ekran panelu: przedstawiciel handlowy sięga do każdej organizacji, której **nie prowadzi inny przedstawiciel**. O tym, kto prowadzi organizację, decydują jej własne przypisania; z `organizations:rollup` — najbliższa organizacja w łańcuchu „ona sama i jej organizacje nadrzędne”, która ma jakiekolwiek przypisanie. Przedstawiciel sięga więc do organizacji przypisanych do niego (z roll-upem także do poddrzewa poniżej, bez gałęzi przypisanych komuś innemu) i do każdej organizacji, do której nie przypisano żadnego przedstawiciela — rejestracji oczekującej na zatwierdzenie oraz każdej organizacji osobistej (B2C), do której nie można nikogo przypisać.

Ta sama reguła rozstrzyga na każdym ekranie: na każdej trasie `/api/v1/admin/organizations/:id` (odczyty i zapisy, także zagnieżdżone), na liście organizacji i w polach wyboru, w wyszukiwarce panelu oraz przy każdym odczycie i zapisie objętym izolacją tenantów — członkowie, klienci, zamówienia, faktury, koszyki, zwroty, zapytania ofertowe i ustawienia na poziomie klienta. Organizacja spoza zasięgu odpowiada `404 NOT_FOUND`, dokładnie tak jak organizacja, która nie istnieje, i nie pojawia się na żadnej liście; nieznany identyfikator odpowiada tak samo każdemu administratorowi. Każda inna rola administratora sięga do wszystkich organizacji. Przed zgłoszeniem #305 odczyty objęte izolacją uwzględniały tylko przypisania, więc organizacja nieprzypisana otwierała się na swoim ekranie, ale nie pokazywała członków ani zapytań, a lista pokazywała organizacje, których ekran odpowiadał potem `404`.

Ustaw **`SMTP_URL`** w środowisku backendu, aby poczta była wysyłana przez SMTP, a nie wypisywana do
konsoli.

## Encje

`Organization`, `OrganizationInvitation`, `EmailVerificationToken`, jednowierszowa
`OrganizationTaxIdPolicy` (tabela `organization_tax_id_policy`), w której zapisany jest zakres
unikalności NIP instalacji, `OrganizationModerationEvaluation` (tabela
`organization_moderation_evaluations`): jeden wiersz na każdą zastosowaną ocenę polityki moderacji,
same kody i identyfikatory (zob. *Polityka moderacji* niżej), oraz `OrganizationValueChange` (tabela
`organization_value_changes`): wartości przed zmianą i po niej, dla własnej historii organizacji
(zob. *Historia zmian* niżej). Organizacja firmowa zawsze ma NIP, a osobista nigdy; to, gdzie ten sam
NIP może się powtórzyć, rozstrzyga zakres unikalności NIP, a egzekwuje baza danych (zob. *Numery
podatkowe* niżej).

## Emitowane zdarzenia

`organization.registered.v1`, `organization.verified.v1`,
`organization.status_changed.v1` (`{ organizationId, newStatus, previousStatus, reason,
notifyCustomer }`, po zatwierdzeniu, odrzuceniu, zablokowaniu lub odblokowaniu; `reason` to powód
podany przez operatora przy odrzuceniu lub zablokowaniu, w pozostałych przypadkach `null`;
`notifyCustomer` mówi, czy klient zostaje powiadomiony — `true` przy zatwierdzeniu i przy
odrzuceniu, chyba że wywołujący wyłączył powiadomienie, `false` przy zablokowaniu i odblokowaniu.
Na jego podstawie własny subskrybent tego modułu wysyła e-maile o zatwierdzeniu i odrzuceniu, po
zatwierdzeniu zmiany), `organization_role.permissions_changed.v1` (`{ organizationId,
roleId, added, removed }`, po zmianie uprawnień roli),
`organization.converted_to_company.v1` (`OrganizationConvertedToCompanyEvent`: `{ eventId,
occurredAt, organizationId, convertedAt }` — bez nazwy i bez NIP; wysyłane raz, po zatwierdzeniu
zamiany), `organization.tax_id_changed.v1` (`OrganizationTaxIdChangedEvent`: `{ eventId,
occurredAt, organizationId, changedAt }` — bez starego i bez nowego NIP; wysyłane raz, po
zatwierdzeniu korekty NIP, i nie dla korekty na wartość, która jest już zapisana),
`organization.tax_id_validation.resolved.v1` (`OrganizationTaxIdValidationResolvedEvent`:
`{ eventId, occurredAt, organizationId, outcome }` — wysyłane po walidacji NIP, gdy poprzedni wynik
organizacji był `deferred`, nowy nie jest, a organizacja nadal czeka na weryfikację; subskrybent
tego modułu ponownie ocenia na nim politykę moderacji, gdy bierze w niej udział co najmniej jedna
dodana reguła).

## Usuwanie członka {#member-removed}

Administrator firmy usuwa członka w sklepie, a operator na stronie organizacji (**Członkowie i role**,
*Usuń*). W obu przypadkach konto klienta zostaje zamknięte i członek nie może się już zalogować.

Ta osoba dostaje e-mail `organization_member_removed`: że jej dostęp do konta firmy się skończył, a jeśli
konto zostało zamknięte, to także o tym. E-mail nie mówi, kto ją usunął, i nie podaje powodu. Jeśli konto
ma aktywny lub oczekujący zapis na newsletter, e-mail dodaje, że zapis obowiązuje dalej, z linkiem, który
kończy go bez logowania. Bez użycia linku nic się nie zmienia. Gdy `newsletter` jest wyłączony, e-mail o
nim nie wspomina.

- Wychodzi na kanale sprzedaży firmy (tak jak w części *Weryfikacja adresu e-mail klienta*) i w języku
  e-maili zapisanym na koncie, około minuty po usunięciu.
- Dostaje go tylko adres zweryfikowany przez konto. Członek, którego operator w tym czasie przywrócił, nie
  dostaje nic.
- Treść zmienisz w **E-mailach transakcyjnych** (*Usunięcie członka (klient)*, po angielsku i po polsku),
  tam też go wyłączysz. **W nowej instalacji jest włączony, a po aktualizacji z wersji, która go nie miała,
  wyłączony.** Poza szablonem nie ma żadnej innej wersji tego e-maila.
- Wysyła go proces roboczy z kolejki `organizations.member_removed`, w najwyżej pięciu próbach. Zadanie
  zawiera dwa identyfikatory, nigdy adres ani link. Bez Redisa e-mail nie jest wysyłany. Usunięcie nigdy
  nie czeka na e-mail i nie kończy się przez niego błędem.
- Usunięcie przez `customerAccountCommandPort.removeMember` w nakładce nie wysyła e-maila.

Okno operatora pyta też, co ma się zakończyć razem z kontem: przy włączonym `newsletter`, czy zapis
członka. Pytanie, potrzebne uprawnienia i skutek są takie same jak w oknie usuwania klienta. Administrator
firmy nie jest pytany o newsletter.

Dla autorów modułów: pytanie jest wkładem do strefy panelu `organization.member.remove.choices`, która
przekazuje `{ customerId, saveSession }`. `customerId` to konto klienta tego członka, a `saveSession`
należy do okna: wybór zgłoszony przez `useSaveParticipant` jest zapisywany po usunięciu, a gdy usunięcie
zostanie odrzucone, nie jest zapisywany wcale. Samo okno to `ConfirmWithChoicesDialog` z
`@endora-commerce/admin-kit/components`.

## Weryfikacja adresu e-mail klienta

Klient prywatny dostaje e-mail `customer_email_verification`:

- po rejestracji w sklepie,
- po kliknięciu *Wyślij ponownie* obok adresu na stronie `/account`; przycisk jest widoczny, dopóki
  adres nie jest zweryfikowany,
- po zmianie adresu przez administratora, bo nowy adres wymaga własnego potwierdzenia.

E-mail wychodzi na kanale sprzedaży i w języku żądania. Po zmianie przez administratora są to kanał, na
którym organizacja klienta się zarejestrowała, a bez niego jej jedyny aktywny kanał albo domyślny, oraz język
e-maili zapisany na koncie. Treść jest szablonem w **E-mailach
transakcyjnych**, po angielsku i po polsku; tego e-maila nie można wyłączyć, a bez definicji szablonu
wysyłana jest zwykła wiadomość po angielsku. Link otwiera stronę `/verify`, na której adres
weryfikuje jeden przycisk; samo otwarcie strony niczego nie weryfikuje. Link działa przez 48 godzin
albo do wysłania nowszego. Dziennik dostarczania nie przechowuje linku.
Klient, którego prośba o dołączenie do firmy czeka na potwierdzenie adresu, dostaje zamiast niego
wiadomość o tej prośbie, z linkiem tego samego rodzaju.

*Wyślij ponownie* jest ograniczone do 5 e-maili na godzinę dla jednego konta i dla jednego adresu oraz
do 10 na dobę dla jednego adresu.
Odpowiedź jest taka sama niezależnie od tego, czy e-mail wychodzi, a strona mówi, ile odczekać.

E-mail wychodzi z kolejki `organizations.email_verification.request` w procesie roboczym, w najwyżej
pięciu próbach. Zadanie zawiera konto, kanał sprzedaży i język, nigdy adres, token ani link.

Dokończony reset hasła także weryfikuje adres, bo jego link otwarto w tej samej
skrzynce: konto zostaje zweryfikowane tak jak linkiem weryfikacyjnym, a prośba
o dołączenie do firmy, która czeka na potwierdzenie adresu, zostaje zgłoszona.
Dotyczy to resetu zamówionego przez klienta i rozpoczętego przez administratora.
Weryfikacja konta jest zapisywana raz, z jednym zdarzeniem `organization.verified.v1`;
otwarty później link weryfikacyjny nadal odpowiada, że adres jest zweryfikowany.
Link resetu ustawia hasło tylko raz i działa tylko, dopóki konto ma adres, na który go wysłano: gdy konto ma
już inny, link kończy się kodem `400 TOKEN_INVALID_OR_EXPIRED`, a strona pozwala
poprosić o nowy.

**Niezweryfikowany klient prywatny może wszystko to, co zweryfikowany**: logować się, zamawiać i
korzystać z konta. Konta niezweryfikowane przed tą wersją nie dostają e-maila same z siebie; ich
właściciele używają *Wyślij ponownie*. Pierwsze logowanie przez zewnętrznego dostawcę tożsamości,
który zweryfikował adres, tworzy konto od razu zweryfikowane.

## Punkty rozszerzenia

- **Wysyłka weryfikacji** — trasa rejestracji wysyła e-mail weryfikacyjny szablonem
  `email_verification`, gdy jest zdefiniowany, a w przeciwnym razie przez skomponowany `emailMailer`
  (`EmailMailerPort`, z modułu `email`); `SMTP_URL` (albo `SMTP_HOST` + `SMTP_PORT`) decyduje, czy
  jest to SMTP, czy wypisywanie do konsoli.
- **Prośba o weryfikację** — `customerEmailVerificationPort.request({ customerAccountId,
  salesChannelId, language })` umieszcza w kolejce e-mail weryfikacyjny istniejącego konta, po
  zatwierdzeniu własnego zapisu wywołującego. Port nie ma limitu: trasa, z której może skorzystać
  człowiek, sama liczy prośby.
- **Kanał e-maila** — `organizationMailChannelPort.mailChannelIdFor(organizationId)` podaje kanał
  sprzedaży, dla którego powstaje e-mail do klienta, gdy nie wskazuje go żądanie: kanał rejestracji
  organizacji, jeśli nadal jest z nim połączona i kanał jest aktywny, w przeciwnym razie jedyny
  aktywny kanał, z którym jest połączona, a gdy nie ma żadnego lub ma kilka, domyślny.
- **Kanał zaproszenia** — zaproszenie od administratora firmy dotyczy kanału sprzedaży, z którego je
  wysłał, a wysłane z panelu administracyjnego — kanału tej firmy, według powyższej reguły. E-mail
  korzysta z szablonu i domyślnego języka tego kanału, a link otwiera jego sklep: adres
  z `sales_channels.storefront_url`, a bez niego `STOREFRONT_BASE_URL`.
- **Wysyłka resetu hasła** — samodzielne żądanie resetu wysyła szablon `customer_password_reset`
  w języku kanału sprzedaży, z którego przyszło żądanie, z linkiem do `/password-reset/confirm`
  pod adresem `sales_channels.storefront_url` tego kanału (w przeciwnym razie
  `STOREFRONT_BASE_URL`). Bez definicji szablonu wysyłana jest zwykła wiadomość po angielsku przez
  `emailMailer`. Tego e-maila nie można wyłączyć, bo to dzięki niemu klient, który zapomniał hasła,
  odzyskuje dostęp do konta. Wysyłka odbywa się w procesie roboczym, z kolejki
  `organizations.password_reset.request`: zadanie zawiera znormalizowany adres, kanał sprzedaży,
  język i adres sklepu, nigdy token ani link, i jest ponawiane do pięciu razy. Ponowienie po
  nieudanej wysyłce tworzy nowy token, który unieważnia ten niewysłany; zadanie, którego e-mail
  został wysłany, nie jest wysyłane ponownie. Żądanie odrzucone przez limit umieszcza zamiast tego
  w tej samej kolejce zadanie `throttled` — najwyżej jedno na adres na jedno wstrzymanie — a proces
  roboczy zapisuje wpis dziennika audytu `customer_account.authentication_throttled`, gdy adres
  należy do konta. Zadanie nie zapisuje wyniku, znika z Redis po godzinie od wykonania i po dobie
  od niepowodzenia, a gdy potrzebny mu moduł jest wyłączony, od razu kończy się niepowodzeniem, bez
  ponowień; wpisy procesu roboczego w logu wskazują zadanie bez adresu, który ono zawiera.
- **Ochrona ostatniego administratora** — zapisana w Commandach modułu `customer_accounts`
  `customer-account-change-role.command.ts` i `customer-account-remove-member.command.ts` oraz
  w `organization-invitation-revoke.command.ts` tego modułu; nowe miejsca, w których „musi zostać
  co najmniej jeden administrator”, dodawaj właśnie tam.
- **Zapisy po stronie serwera** — publikowany port `organizationCommandPort`, port zapisu
  organizacji, dla każdej operacji, którą wykonuje na niej administrator (zob. *Zapisy po stronie
  serwera* niżej).
- **Zadeklarowane kolumny rozszerzeń** — `organizations` to rozszerzalna tabela: zainstalowany
  pakiet modułu zależny od tego modułu może zadeklarować w niej własne kolumny `x_<moduleId>_*`, a
  odczyty szczegółów i listy w panelu administracyjnym (`GET /api/v1/admin/organizations/:id`,
  `GET /api/v1/admin/organizations`) przyjmują `?extensions=<moduleId>[,…]` i dołączają te
  wartości jako `extensions`. Bez parametru odpowiedzi się nie zmieniają. Zobacz *Zadeklarowane
  kolumny rozszerzeń* w przewodniku po architekturze.
- **Hooki poleceń** — sześć zapisów organizacji są zadeklarowane jako dostępne dla hooków, więc inny
  moduł może brać w nich udział wewnątrz ich transakcji (zob. *Akcje dostępne dla hooków* poniżej).
- **Reguły moderacji** — punkt polityki `organizations.moderation` rozstrzyga, czy nowa organizacja
  zostaje zatwierdzona automatycznie, czy czeka na operatora; wdrożenie albo pakiet, któremu wdrożenie
  to przyznało, dodaje do niego reguły (zob. *Polityka moderacji* niżej).
- **Reguły na polach organizacji a anonimizacja retencyjna** — zawężona przez wdrożenie walidacja,
  warunkowa wymagalność ani uprawnienie do zapisu na zestawie pól organizacji
  (`ORGANIZATION_FIELD_SET` w `@endora-commerce/contracts`) nigdy nie odrzucają anonimizacji, którą
  zadanie retencyjne wykonuje na organizacji osobistej bez żadnego aktywnego członka. Ta anonimizacja
  (`organization.anonymized`) jest zadeklarowana jako **usunięcie danych** (erasure): zmienia nazwę
  organizacji na *Deleted customer*, czyści wiersze adresu rejestrowego i opróżnia listę odbiorców
  potwierdzeń zamówień bez względu na regułę ustawioną na tych polach. Działa na szynie poleceń i
  zapisuje jeden wpis audytu (konstytucja XV, `specs/193-admin-form-extensions/` T134). Zanonimizowana
  organizacja, której zapisane wartości łamią regułę dodaną później, pozostaje bez zmian. Middleware
  poleceń obejmujące wszystkie akcje (`actions: '*'`) nadal uruchamia się na anonimizacji, a takie,
  które ją odrzuca, wstrzymuje zadanie dla tej organizacji (zgłoszenie #2161).

### Akcje dostępne dla hooków

Inny moduł — moduł nakładki wdrożenia albo zainstalowany pakiet — może uruchomić wewnątrz tych
zapisów hook poleceń `beforeCommit`. Rejestruje go wobec referencji z
`ORGANIZATION_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`) i musi wymienić `organizations` w
`dependencies` swojego manifestu. Hook widzi zapis w niezatwierdzonej transakcji, może zapisywać własne
tabele albo uruchomić polecenie przez `ctx.run` i może odrzucić zapis własnym kodem błędu, co
wycofuje cały zapis. Jak hooki są uruchamiane, porządkowane i odrzucane, opisuje strona
architektury *Command Bus*.

| Akcja | Referencja | Zapisywana przez | Dane hooka |
| --- | --- | --- | --- |
| `organization.create` | `ORGANIZATION_HOOKABLE_ACTIONS.create` | `POST /api/v1/admin/organizations`, `organizationCommandPort.create` | `organization`, `salesChannelIds` |
| `organization.register` | `ORGANIZATION_HOOKABLE_ACTIONS.register` | `POST /api/v1/organizations/register` | `organization`, `customerAccountId`, `salesChannelId`, `registryLookupOutcome` |
| `organization.admin_patch` | `ORGANIZATION_HOOKABLE_ACTIONS.adminPatch` | `PATCH /api/v1/admin/organizations/:id` | `organization`, `changedFields`, `changedCustomFields` |
| `organization.set_custom_field_values` | `ORGANIZATION_HOOKABLE_ACTIONS.setCustomFieldValues` | `organizationCommandPort.setCustomFieldValues` | `organization`, `changedFields`, `changedCustomFields` |
| `organization.convert_to_company` | `ORGANIZATION_HOOKABLE_ACTIONS.convertToCompany` | `POST /api/v1/admin/organizations/:id/convert-to-company`, `organizationCommandPort.convertToCompany` | `organization`, `organizationId`, `status`, `vatStatus`, `changedFields`, `approvalStamped` |
| `organization.tax_id.change` | `ORGANIZATION_HOOKABLE_ACTIONS.changeTaxId` | `POST /api/v1/admin/organizations/:id/change-tax-id`, `organizationCommandPort.changeTaxId` | `organizationId`, `changedFields`, `vatValidationReset` |

Wszystkie sześć oferuje obie fazy. Odbiorca `afterCommit` jest obsługiwany przez kolejkę dostarczeń platformy
po zatwierdzeniu zapisu, co najmniej raz i w kontekście przypiętym do organizacji; jego `data` zawiera
tylko identyfikatory i kody — `organizationId`, a do tego `customerAccountId` i `status` przy
rejestracji, `status` przy utworzeniu, `changedFields` / `changedCustomFields` przy obu
aktualizacjach, `status` i `changedFields` przy zamianie na firmę oraz `changedFields` przy korekcie
NIP-u. Zmiany
zgłoszone przez hook trafiają do jedynego wpisu audytu organizacji jako nazwy, w
`extensions.<moduleId>.changedFields`. Hook rejestracji nigdy nie widzi tokenu weryfikacji e-mail.
Hooki zamiany na firmę dostają też przekształconą organizację (`organization`, jej stan po zmianie),
więc NIP, nazwa i adres trafiają teraz do ich hooków `beforeCommit`, tak jak już trafiają do hooków
`admin_patch`; dane outboxa nadal zawierają tylko identyfikatory, kody i nazwy pól. Hooki korekty NIP
dostają wyłącznie identyfikatory, kody i nazwy pól — nigdy NIP-u. Korekta NIP-u na tę samą wartość niczego nie zmienia, a jej hooki i tak
są uruchamiane z pustym `changedFields`: wpis audytu powstaje, a odbiorca `afterCommit` dostaje
powiadomienie, tylko wtedy, gdy hook zgłosił zapis, i wtedy ten jeden wpis wymienia wyłącznie pola hooka. Dane rozszerzeń (`extensions`) może przekazać
tylko kod po stronie serwera, w ostatnim argumencie każdej metody `organizationCommandPort` — a
żadne ciało żądania HTTP ich jeszcze nie przenosi. Przenoszenie organizacji w hierarchii,
moderacja, ograniczenia i przypisywanie przedstawicieli handlowych nie są zadeklarowane jako
dostępne dla hooków.

**Hook, który ma widzieć każdą zmianę wartości pól niestandardowych, rejestruje się zarówno na
`organization.admin_patch`, jak i na `organization.set_custom_field_values`.** Edycja w panelu
zapisuje wartości razem z pozostałymi polami w jednym `organization.admin_patch`; kod po stronie
serwera zapisuje je osobno przez `organizationCommandPort.setCustomFieldValues`.

## Zapisy po stronie serwera

Inny moduł, moduł nakładki albo proces integracyjny (konektor ERP lub CRM) zapisuje organizację
przez **`organizationCommandPort`**, port zapisu agregatu organizacji, zadeklarowany jako
`OrganizationCommandPort` w `@endora-commerce/contracts`. Nigdy nie zapisuje sam tabel tego
modułu. Pobieraj go przy każdym użyciu przez
`lazyPort<OrganizationCommandPort>(ctx, 'organizationCommandPort')`, z `organizations` w
`dependencies` manifestu modułu wywołującego.

| Metoda | Akcja audytu | Co w panelu robi to samo |
| --- | --- | --- |
| `create(input, options?)` | `organization.create` | `POST /api/v1/admin/organizations` |
| `update(id, patch, options?)` | `organization.update` | — (pola identyfikacyjne i kontaktowe) |
| `setParent(id, { parentId }, options?)` | `organization.set_parent`, `organization.move` | `POST /api/v1/admin/organizations/:id/parent` |
| `approve(id, options?)` | `organization.approved` | `POST /api/v1/admin/organizations/:id/approve` |
| `reject(id, { reason, notifyCustomerEmail? }, options?)` | `organization.rejected` | `POST /api/v1/admin/organizations/:id/reject` |
| `block(id, { reason? }, options?)` | `organization.blocked` | `POST /api/v1/admin/organizations/:id/block` |
| `unblock(id, options?)` | `organization.unblocked` | `POST /api/v1/admin/organizations/:id/unblock` |
| `delete(id, options?)` | `organization.delete` | `DELETE /api/v1/admin/organizations/:id` |
| `setCustomFieldValues(id, merge, options?)` | `organization.set_custom_field_values` | — (panel wysyła wartości w `PATCH`) |
| `convertToCompany(id, input, options?)` | `organization.convert_to_company` | `POST /api/v1/admin/organizations/:id/convert-to-company` |
| `changeTaxId(id, { taxId }, options?)` | `organization.tax_id.change` | `POST /api/v1/admin/organizations/:id/change-tax-id` |
| `setSalesChannels(id, { salesChannelIds }, options?)` | `organization.sales_channels.set` | `PUT /api/v1/admin/organizations/:id/sales-channels` |
| `setRestrictions(id, lists, options?)` | `organization.allow_lists_replace` | `PUT /api/v1/admin/organizations/:id/restrictions` |
| `patchRestriction(id, kind, { add?, remove? }, options?)` | `organization.allow_list_patch` | `PATCH /api/v1/admin/organizations/:id/restrictions/*` |
| `setCreditInheritanceMode(id, { mode }, options?)` | `organization.set_credit_mode` | `PUT /api/v1/admin/organizations/:id/credit-inheritance-mode` |
| `assignSalesRep(id, { adminUserId }, options?)` | `organization.sales_rep_assign` | `POST /api/v1/admin/organizations/:id/sales-reps` |
| `unassignSalesRep(id, { adminUserId }, options?)` | `organization.sales_rep_unassign` | `DELETE /api/v1/admin/organizations/:id/sales-reps/:adminUserId` |

**Jedna ścieżka zapisu.** Każda metoda uruchamia to samo polecenie (Command), które uruchamia
endpoint panelu, zbudowane przez tę samą fabrykę, więc oba zapisy nie mogą się różnić: jeden wpis
audytu z tym samym stanem i to samo zdarzenie. Zatwierdzenie i odrzucenie wysyłają klientowi
powiadomienie po zatwierdzeniu zmiany, dokładnie tak jak z panelu — powiadomienie wysyła
subskrybent `organization.status_changed.v1` tego modułu, więc wychodzi także wtedy, gdy
zatwierdzenie odbywa się wewnątrz innego polecenia. Dane wejściowe to ciała żądań endpointów bez
ich `version`, walidowane w tych samych granicach, a odmowy to błędy endpointów z ich kodami
(`422 VALIDATION_FAILED` dla danych poza granicami, `404 NOT_FOUND`,
`422 ORGANIZATION_STATUS_INVALID`, `409 VERSION_CONFLICT` i własne kody każdej operacji). Jedyna
różnica: `create` i `setSalesChannels` odpowiadają na kanał sprzedaży, który nie istnieje, kodem
`422 UNKNOWN_SALES_CHANNEL`, a endpointy panelu kodem `422 VALIDATION_FAILED`.

**Kto zapisał.** Aktor jest aktorem z bieżącego kontekstu, nigdy parametrem: administrator w
żądaniu panelu albo w `withSystemScopeActingFor`; aktor **system** w `withSystemScope` w procesie
w tle, który nie zapisuje administratora — zatwierdzenie przez system nie zapisuje
zatwierdzającego administratora. Bez żadnego kontekstu tenanta zapis jest odrzucany, zanim
cokolwiek zostanie zapisane. Port nie sprawdza uprawnień — o dostępie decyduje wywołujący — więc
nigdy nie pobieraj go dla trasy dostępnej dla klienta. Nie ma w nim też własnych reguł panelu:
w panelu tylko administrator platformy może zmienić organizację nadrzędną, tryb kredytu i
przedstawicieli handlowych, a przedstawiciel handlowy sięga tylko do części organizacji; kod
serwera działający w czyimś imieniu sam stosuje te reguły.

**Opcje** (ostatni parametr każdej metody):

- `source` — kod z małych liter nazywający integrację (`erp`, `erp.customer-master`, co najwyżej
  64 znaki), zapisywany w polu `callerSource` wpisu audytu obok aktora. To on odróżnia dwie
  integracje, gdy obie zapisują jako system. Każda inna wartość jest odrzucana z
  `422 VALIDATION_FAILED`, zanim cokolwiek zostanie odczytane lub zapisane.
- `expectedVersion` — odczytana wartość `version` organizacji; gdy organizacja zmieniła się w
  międzyczasie, zapis jest odrzucany z `409 VERSION_CONFLICT` i `currentVersion`. Uwzględniają ją
  `update`, cztery metody moderacji i dwie metody ograniczeń, bo ich endpointy panelu sprawdzają
  wersję; bez niej zapisują na odczytanej wersji, a reguły statusu nadal obowiązują
  (zatwierdzenie organizacji, która jest już aktywna, jest odrzucane). Pozostałe metody ją
  pomijają.
- `extensions` — dane dla hooków poleceń akcji (zob. *Akcje dostępne dla hooków* wyżej). Klucz,
  którego nie przejmuje żaden zainstalowany moduł hooka, jest odrzucany z
  `422 COMMAND_EXTENSION_UNCLAIMED`, zanim cokolwiek zostanie zapisane.

**Moderacja.** `reject` wymaga powodu długości od 1 do 2000 znaków; jest on zapisywany w
organizacji i wysyłany w powiadomieniu, nigdy nie trafia do wpisu audytu. Przekaż
`notifyCustomerEmail: false`, gdy klienta powiadamiasz sam. `block` przyjmuje opcjonalny powód i
nie wysyła powiadomienia; `unblock` też nie.

**Umieszczanie organizacji w drzewie.** `setParent` z identyfikatorem organizacji nadrzędnej
przypisuje pierwszą organizację nadrzędną (`organization.set_parent`) albo przenosi oddział pod
inną (`organization.move`); `parentId: null` odłącza organizację, która staje się korzeniem.

**Kanały sprzedaży.** `setSalesChannels` zastępuje cały zestaw przekazanymi identyfikatorami —
co najmniej jednym, każdym raz; można przypisać kanał nieaktywny. Oprócz własnego wpisu
`organization.sales_channels.set` w tej samej transakcji zapisywany jest jeden wpis audytu na
każdy dodany lub usunięty kanał, a członkowie organizacji od następnego żądania są oceniani według
nowego zestawu. Przekazanie zestawu, który organizacja już ma, niczego nie zmienia i niczego nie
zapisuje.

**Same wartości pól niestandardowych.** `setCustomFieldValues` przyjmuje `merge` — funkcję z
bieżących wartości w nowe — i uruchamia ją wewnątrz swojego polecenia. Moduł nie waliduje:
wywołaj `CustomFieldValuePort.validateAndMerge` wewnątrz `merge` (zob. *Ustawianie wartości pól
niestandardowych z kodu po stronie serwera* niżej). Edycja w panelu, `organization.admin_patch`,
która zapisuje pola i wartości razem, celowo nie jest w porcie: pola obsługuje `update`, a
wartości `setCustomFieldValues`.

**Celowo nieoferowane:** członkowie, zaproszenia i role (przeniesienie konta to `membershipPort`);
zakres unikalności NIP, który jest ustawieniem platformy; walidacje numeru VAT, które nie są
zapisem organizacji.

Modułu `organizations` nie można wyłączyć, więc port jest zawsze dostępny.

### Tworzenie i aktualizacja z konektora

Konektor synchronizujący zewnętrzną kartotekę klientów wyszukuje organizację przez
`organizationDetailsPort.findByTaxId`, zakłada ją przez `organizationCommandPort.create`, a
późniejsze zmiany zapisuje przez `organizationCommandPort.update`. Wąskie porty
`organizationWritePort` i `organizationCustomFieldWritePort`, które robiły to wcześniej, usunięto
w 0.114.0. `create` i `update` przyjmują `OrganizationWriteCreateInput` i
`OrganizationWriteUpdatePatch`:

- **`create`** uruchamia polecenie `organization.create`, to samo co *Nowa organizacja* w panelu
  administracyjnym, z tymi samymi kontrolami: nazwa, NIP i adres rejestrowy w granicach formularza,
  kraj udostępniony przez operatora, co najmniej jeden kanał sprzedaży przypisany w tej samej
  transakcji oraz NIP dozwolony w obowiązującym zakresie unikalności. NIP jest normalizowany przed
  sprawdzeniem i zapisem. Przyjmuje też `legalName`, `customFieldValues` (walidowane według reguł
  administratora) i `parentId`, który zakłada organizację jako oddział tego drzewa — w zakresie
  `per-tree-root` oddział może mieć NIP swojej centrali. Status to `active` albo
  `pending_verification`.
- **`update`** uruchamia polecenie `organization.update` dla nazwy, nazwy prawnej (`null` ją
  usuwa), statusu VAT, adresu rejestrowego i adresów e-mail do potwierdzeń zamówień. Pominięty klucz
  pozostaje bez zmian, a każdy inny klucz jest odrzucany — zwłaszcza NIP: jego korekta to
  `changeTaxId` (zob. *Korekta NIP* niżej). Aktualizacja, która niczego nie zmienia, niczego nie
  zapisuje i nie tworzy wpisu w dzienniku audytu, więc ponowne wysłanie tego samego rekordu jest
  bezpieczne.

Ich odmowy:

| Kod | Kiedy |
| --- | --- |
| `422 VALIDATION_FAILED` | Dane poza powyższymi granicami (pusta nazwa, NIP, który po normalizacji nie ma od 8 do 32 znaków, kod kraju inny niż dwuliterowy, pusta lub powtarzająca się lista kanałów, nieprawidłowy e-mail) albo klucz `update`, którego port nie zapisuje |
| `409 DICTIONARY_ENTRY_NOT_FOUND` / `DICTIONARY_ENTRY_INACTIVE` | Kraj, który nie jest dostępny. Przy `update` sprawdzany tylko, gdy kraj się zmienia |
| `409 ORGANIZATION_TAX_ID_EXISTS` | `create` z NIP, na który nie pozwala obowiązujący zakres unikalności. Usunięte organizacje też się liczą, więc `findByTaxId` może zwrócić `[]`, a `create` mimo to odmówić |
| `422 ORGANIZATION_TAX_ID_INVALID` | `create` z polskim NIP-em, którego ostatnia cyfra się nie zgadza (zob. *Cyfra kontrolna polskiego NIP-u* niżej) |
| `422 UNKNOWN_SALES_CHANNEL` | `create` z kanałem, który nie istnieje |
| `422 CUSTOM_FIELD_VALUE_INVALID` | `create` z wartościami pól niestandardowych, które odrzucają reguły administratora |
| `422 ORGANIZATION_TREE_INVALID` | `create` pod organizacją nadrzędną na maksymalnej głębokości drzewa |
| `404 NOT_FOUND` | `create` pod organizacją nadrzędną, która nie istnieje lub została usunięta; `update` organizacji, która nie istnieje lub została usunięta |
| `409 VERSION_CONFLICT` | `update` z `expectedVersion`, którą organizacja już przekroczyła |
| `409 ORGANIZATION_WRITE_CONTENDED` | Równoległa zmiana organizacji trzymała blokadę; ponów próbę |

## Kanały sprzedaży

Członkowie organizacji mogą logować się i kupować dokładnie w tych sklepach, których kanały
sprzedaży są przypisane do organizacji. Brak przypisania oznacza brak dostępu; organizacja zawsze
zachowuje co najmniej jeden kanał.

- **Logowanie.** Członek, którego organizacja nie jest przypisana do sklepu, w którym się loguje,
  dostaje odmowę `403 SALES_CHANNEL_NOT_PERMITTED` — *„To konto nie ma dostępu do tego sklepu.”* — po
  sprawdzeniu hasła, a przed prośbą o drugi składnik i utworzeniem sesji. Logowanie przez
  zewnętrznego dostawcę tożsamości jest odrzucane tak samo i wraca na stronę logowania sklepu z tym
  komunikatem. Błędne hasło nadal dostaje najpierw `401`, więc odmowa nie zdradza niczego o
  przypisaniach komuś, kto nie zna hasła.
- **Zalogowany, gdy dostęp zostaje odebrany.** Następna strona członka w tym sklepie pokazuje ekran
  *Brak dostępu do tego sklepu* z listą sklepów, z których może korzystać, i przyciskiem
  wylogowania.

### Kto dostaje który kanał

| Jak powstaje organizacja | Przypisane kanały |
| --- | --- |
| Rejestracja firmy w storefroncie (`POST /api/v1/organizations/register`) | dokładnie kanał sklepu, w którym się zarejestrowała — także w sklepie zamkniętym dla niezalogowanych odwiedzających, gdzie o wejściu firmy decyduje moderacja |
| Samodzielna rejestracja klienta indywidualnego (organizacja osobista) | dokładnie kanał sklepu, w którym się zarejestrował; w sklepie zamkniętym dla niezalogowanych odwiedzających odrzucana |
| *Nowa organizacja* w panelu administracyjnym | kanały wybrane w formularzu |
| Inny moduł, przez `organizationCommandPort.create` | kanały, które wskaże |
| Każda inna ścieżka — logowanie przez zewnętrznego dostawcę tożsamości, które zakłada nowe konto, importy, dane demonstracyjne | domyślny kanał systemowy |

Przyjęcie zaproszenia dodaje członka do istniejącej organizacji i nie zmienia żadnego z jej kanałów.

Przy wprowadzeniu tej reguły każda istniejąca organizacja otrzymała domyślny kanał systemowy oraz
każdy kanał, w którym miała już zamówienia.

### W panelu administracyjnym

- **Panel Kanały sprzedaży** — na stronie organizacji, z etykietą *Działa od razu* w nagłówku.
  Z uprawnieniem `customers:manage` to lista pól wyboru, po jednym na kanał, a każde zaznaczenie lub
  odznaczenie jest zapisywane od razu — panel nie ma własnego przycisku Zapisz i nie jest częścią
  zapisu strony. Podczas zapisu panel o tym informuje (*„Dodawanie kanału Trade…”*) i do jego końca nie
  przyjmuje kolejnej zmiany; zmiana, której nie udało się zapisać, przywraca pole wyboru i podaje
  powód. Bez tego uprawnienia — lista tylko do odczytu. Nieaktywne kanały są oznaczone *(nieaktywny)*,
  a domyślny kanał systemowy ma etykietę. Odznaczenie ostatniego kanału jest odrzucane: *„Organizacja
  musi mieć przypisany co najmniej jeden kanał sprzedaży.”* Usunięcie kanału nie wymaga potwierdzenia:
  ponowne zaznaczenie go przywraca.
  Każda zmiana zapisuje jeden wpis audytu organizacji (`organization.sales_channels.set`) i jeden
  wpis na każdy dodany lub usunięty kanał. Zmiana obowiązuje od razu na
  serwerze, który ją zapisał, a na każdym innym serwerze w ciągu 30 sekund.
- **Nowa organizacja** — przycisk na liście organizacji i akcja w palecie poleceń (⌘K / Ctrl+K),
  widoczne z uprawnieniem `customers:manage`. Formularz pyta o nazwę, NIP, adres siedziby, status
  (*Aktywna* lub *Oczekuje na weryfikację*) i kanały sprzedaży, z domyślnym kanałem systemowym
  zaznaczonym na starcie. Administrator platformy (nie przedstawiciel handlowy) dostaje też
  opcjonalną *organizację nadrzędną*, pod którą organizacja powstaje jako oddział; po jej wybraniu
  pole NIP podpowiada, że oddział może mieć NIP centrali, gdy zakres unikalności NIP to *Jedno
  drzewo na numer*. Utworzenie to jedno polecenie zapisywane w dzienniku audytu; po zapisie
  otwiera się strona nowej organizacji. Członków zaprasza się z tej strony, gdy organizacja już
  istnieje.
- **Pobierz dane firmy** — przycisk obok NIP w formularzu *Nowa organizacja*. Pyta publiczne
  rejestry firm o numer podatkowy — GUS REGON i białą listę VAT dla polskiego NIP, VIES dla
  innego unijnego numeru VAT, tak jak wyszukiwanie przy rejestracji — i uzupełnia nazwę oraz adres
  siedziby. Uzupełnia **tylko pola, które są jeszcze puste albo nadal zawierają to, co wpisało
  wcześniejsze pobranie** — ponowne pobranie po poprawieniu NIP zastępuje więc dane pierwszej
  firmy, a pole, które pierwsza firma miała, a druga nie, zostaje opróżnione. Pobranie dla innego NIP,
  które niczego nie znajduje — brak firmy, nieprawidłowy numer albo brak odpowiedzi — także
  opróżnia to, co uzupełniło poprzednie pobranie, i wymienia opróżnione pola; pobranie dla tego
  samego NIP bez odpowiedzi rejestru zostawia je. Wartość wpisana
  ręcznie zostaje, a komunikat pod polem wymienia pola uzupełnione, pozostawione bez zmian, bo
  różnią się od danych z rejestru, oraz te, których nie dało się uzupełnić, żeby można je było
  poprawić. Pola, które nadpisanie formularza ukrywa albo blokuje przed edycją, nigdy nie są
  uzupełniane. Zmiana NIP albo kraju czyści komunikat. Przycisk nigdy nie zapisuje formularza. Kraj pochodzi z
  pola *Kraj* albo z unijnego prefiksu na początku numeru (`DE123456789`); bez żadnego z nich
  przycisk prosi najpierw o kraj, a gdy prefiks wskazuje inny kraj niż wpisany, prosi o ich
  ujednolicenie. Gdy rejestr nie zna numeru, numer jest nieprawidłowy dla kraju,
  żaden rejestr nie obsługuje kraju albo rejestr nie odpowiada — także dla polskiego NIP, gdy
  *Rejestracja — rejestry dla polskich NIP-ów* to *Tylko GUS REGON*, a nie skonfigurowano danych dostępowych GUS —
  komunikat to mówi, a formularz zostaje taki, jak wpisano. Działa niezależnie od przełącznika
  sklepu *Rejestracja — wyszukiwanie w rejestrze firm* i korzysta z tej samej pamięci podręcznej.
  Pobrania wszystkich administratorów razem mogą zużyć **jedną trzecią** limitu każdego rejestru
  dla całej platformy — 20 z 60 dziennych zapytań do białej listy VAT — więc rejestracje w sklepie
  zachowują resztę; po wyczerpaniu tej części komunikat mówi, że rejestr nie odpowiedział, a odpowiedź, na którą
  mogło wpłynąć wyczerpanie tej części — brak odpowiedzi albo brak jednego z rejestrów — nie trafia
  do pamięci podręcznej, więc następna rejestracja z tym NIP sama pyta rejestry. Każdy
  administrator może ponadto pobrać dane 30 razy na 10 minut.

## Organizacja jako strona transakcji i jej moderacja

Organizacja jest pełnoprawną stroną transakcji handlowych. Ta sekcja opisuje, jak to działa.

### Status (`pending_verification` → `active` → `blocked` / `rejected`)

Każda nowo zarejestrowana organizacja zaczyna w stanie `pending_verification`. Polityka moderacji
(niżej), której domyślną regułą jest ustawienie dla całej platformy `organizations.moderation.mode`
(`manual` / `auto`), decyduje, czy zostaje zatwierdzona automatycznie, czy przed pierwszą transakcją
czeka na administratora. Gdy status jest inny niż `active`, platforma
odrzuca składanie zamówień, wysyłanie zapytań ofertowych i dodawanie pozycji do koszyka z HTTP 423.

Każde przejście — zatwierdzenie, odrzucenie, zablokowanie, odblokowanie — jest jednym poleceniem:
`organization.approved`, `organization.rejected`, `organization.blocked` i `organization.unblocked`.
Zmiana statusu i jej wpis w dzienniku audytu zapisują się w jednej transakcji, a wpis wskazuje, kto
działał: administratora albo nikogo przy zatwierdzeniu, którego dokonuje polityka moderacji (aktor
`system`, z `callerSource: 'organizations.moderation'` we wpisie). Zdarzenie `organization.status_changed.v1` wychodzi dopiero po zatwierdzeniu
zmiany w bazie i nigdy dla zmiany odrzuconej lub wycofanej. Wiadomość e-mail do klienta o
zatwierdzeniu lub odrzuceniu wysyłana jest po zapisie, a wiadomość, której nie udało się wysłać, nie
cofa przejścia.

Wiadomość jest napisana w języku zapisanym na koncie kupującego, według szablonu kanału sprzedaży, na
którym firma się zarejestrowała (`organizations.registered_sales_channel_id`). Gdy firma nie jest już
połączona z tym kanałem albo kanał jest nieaktywny lub usunięty, używany jest jedyny
aktywny kanał, z którym jest połączona, a gdy nie ma żadnego lub ma kilka, kanał domyślny. Tak samo jest
z firmą zarejestrowaną przed wersją 0.117.0, która nie ma takiego zapisu. Konto
bez zapisanego języka albo z językiem, którego ten kanał nie oferuje, dostaje wiadomość w domyślnym
języku kanału. Tę samą zasadę stosuje e-mail potwierdzający adres.

Dawny status `suspended` zmieniono na `blocked` w migracji
`20260611T140349_organizations_consolidation.ts`, która w każdym przepisanym wierszu zapisuje
wyjaśniający `blocked_reason` (nie tworzy wpisu w dzienniku audytu).

Endpointy administracyjne:

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `POST /api/v1/admin/organizations/:id/approve` | Przejście `pending_verification` → `active` |
| `POST /api/v1/admin/organizations/:id/reject` | Przejście `pending_verification` → `rejected` (końcowe) |
| `POST /api/v1/admin/organizations/:id/block` | Przejście `active` → `blocked` (decyzja operatora) |
| `POST /api/v1/admin/organizations/:id/unblock` | Przejście `blocked` → `active` |

Każda treść żądania zawiera `expectedVersion: number` (token blokady optymistycznej z kolumny
`organizations.version`), a operacja jest wykonywana w `em.transactional`. Nieaktualne
`expectedVersion` zwraca `409 VERSION_CONFLICT` z `currentVersion` w treści. Niedozwolone przejście
statusu (np. zatwierdzenie już aktywnej organizacji) zwraca `422 ORGANIZATION_STATUS_INVALID` z
`details.currentStatus` i `details.requiredStatus` oraz ich etykietami w języku odbiorcy jako
`currentStatusLabel` i `requiredStatusLabel`, które wymienia komunikat (zgłoszenie #629; wcześniej
`422 VALIDATION_FAILED`).

Po stronie klienta: storefront dostaje przetłumaczony komunikat „dlaczego nie możesz składać
zamówień” w polach `organization.canTransact` i `organization.moderationMessage` z `GET /api/v1/me`.
Ten komunikat, podobnie jak `reason` w odpowiedzi 423 ze wstępnej weryfikacji checkoutu, jest
napisany w języku, w którym udzielana jest odpowiedź (`Accept-Language` storefrontu, a w jego braku
domyślny język kanału sprzedaży), na podstawie kluczy `moderation.*` z bundla tego modułu.
Strony koszyka i checkoutu wyświetlają nad formularzem `<OrganizationModerationBanner>`, gdy
`canTransact === false`.

### Polityka moderacji

To, czy nowa organizacja zostaje zatwierdzona automatycznie, jest **punktem polityki**
`organizations.moderation` (`specs/188-policy-points/`; mechanizm opisuje sekcja *Punkty polityki*
w przewodniku po jądrze). Jest oceniany po zatwierdzeniu samodzielnej rejestracji i ponownie, gdy
odroczone (`deferred`) sprawdzenie w rejestrze organizacji czekającej na weryfikację rozstrzygnie się
— automatycznie albo po **Weryfikuj teraz** — ta druga ocena jest zapisywana i stosowana tylko wtedy, gdy
bierze w niej udział co najmniej jedna dodana reguła, więc bez nich rozstrzygnięte sprawdzenie, jak
dotąd, niczego nie zmienia. Inaczej samo ustawienie zatwierdziłoby organizację zarejestrowaną w
trybie `manual`, gdy ustawienie zmieniło się na `auto`. Gdy dodana reguła bierze udział, ponowna
ocena jest nową decyzją według **bieżącego** ustawienia: organizacja wciąż czekająca z trybu
`manual` może wtedy zostać zatwierdzona, jeśli ustawienie to teraz `auto`, a żadna reguła nie
wstrzymuje — na przykład gdy twoja reguła zawsze zatwierdza.

- **Domyślną regułą jest ustawienie.** `auto` zatwierdza (powód `mode_auto`), `manual` wstrzymuje
  (`mode_manual`), a ustawienie, którego nie da się odczytać, wstrzymuje (`default_unreadable`).
- **Dodane reguły są oceniane obok niej.** Każda odpowiada `approve` albo `hold`, z jednym
  zadeklarowanym przez siebie kodem powodu. Reguły są od siebie niezależne, a ich kolejność nie ma
  znaczenia.
- **Wstrzymanie wygrywa.** Jedno `hold` wstrzymuje organizację, cokolwiek powiedzą inne reguły;
  decyzja niesie powody każdej reguły, która wstrzymała. Zatwierdzenie niesie powody każdej reguły,
  która zatwierdziła.
- **Nic nie odrzuca.** Werdykt `reject` nie istnieje. Odrzucenie jest, jak dotąd, decyzją operatora.
- **Reguła, która zawiodła, wstrzymuje.** Reguła, która rzuci wyjątek, przekroczy swój 5-sekundowy
  limit czasu albo odpowie niezgodnie z kontraktem, liczy się jako `hold`, z powodem
  `participant_failed` wskazującym tę regułę. Ocena odbywa się, zanim rejestracja w sklepie
  odpowie, więc wolna reguła może wydłużyć rejestrację o swój limit, do 5 sekund.
- **`manual` nigdy nie zatwierdza.** Ponieważ wstrzymanie wygrywa, a `manual` wstrzymuje, żadna
  dodana reguła nie zatwierdzi organizacji w trybie `manual`. Aby zatwierdzać automatycznie *z
  wyjątkami*, ustaw `auto` i zapisz każdy wyjątek jako regułę, która wstrzymuje. Reguła, która
  zatwierdza, znaczy „brak zastrzeżeń, z tego powodu”: jej kod jest zapisywany i nigdy nie przeważa
  nad wstrzymaniem.
- **Reguły wyłączonego modułu są pomijane** i wymieniane w ocenie jako pominięte. Ponowne włączenie
  nie wymaga restartu.

**Co jest zapisywane.** Decyzję stosuje jedno polecenie, `organization.moderation.record_evaluation`,
wykonywane przez aktora `system`. Zapisuje jeden wiersz `organization_moderation_evaluations` i jeden
wpis audytu — wyzwalacz, werdykt, powody oraz reguły, które zawiodły lub zostały pominięte, jako kody
i identyfikatory modułów, nigdy nazwę, NIP ani e-mail — a przy `approve` uruchamia polecenie
zatwierdzenia jako swoje polecenie podrzędne, w tej samej transakcji, z
`callerSource: 'organizations.moderation'`. E-mail o zatwierdzeniu i `organization.status_changed.v1`
następują po zapisie, tak jak po zatwierdzeniu przez administratora. Jeśli organizacja zmieniła się,
gdy reguły decydowały — administrator ją zatwierdził lub odrzucił albo cokolwiek innego zmieniło jej
wersję — nic nie jest zapisywane, a organizacja zostaje taka, jak zostawił ją administrator. Bez
dodanych reguł wyniki, e-maile i zdarzenia są takie same jak przed wprowadzeniem tej polityki; wiersz
oceny i jego wpis audytu to jedyne nowości. Organizacje zarejestrowane wcześniej nie mają oceny.

**Powody w kolejce.** Akcja palety *Kolejka moderacji* otwiera `/organizations/moderation`: listę
organizacji przefiltrowaną do `pending_verification` (lista czyta też `?status=` jako pierwszy
filtr), z kolumną *Czeka, ponieważ* — pierwszy powód i liczba pozostałych, wszystkie pod przyciskiem
ⓘ. Strona organizacji pokazuje ostatnią ocenę (werdykt, wyzwalacz i czas, powody, reguły, które
zawiodły lub zostały pominięte) i wcześniejsze; „Brak automatycznej oceny” dla organizacji, dla
której żadnej nie zapisano. Każdy powód ma etykietę w języku czytającego z pakietu tłumaczeń modułu,
który wyemitował kod, pod kluczem `organizations.moderation.reason.<code>`; kod bez etykiety jest
pokazywany jako kod.

#### Pisanie reguły

Reguła mieszka w Twoim własnym module — module nakładki Twojego wdrożenia albo pakiecie modułu.
Czyta przekazane jej dane wejściowe i, jeśli potrzebuje, tabele własnego modułu; nigdy nie zapisuje,
nie emituje zdarzeń i nie uruchamia poleceń (każda z tych prób jest wewnątrz reguły odrzucana).
Zadeklaruj ją w manifeście, zarejestruj w kodzie, opisz etykietami jej kody i przetestuj na
prawdziwym punkcie.

```ts
// manifest.ts
policyContributions: [
  {
    point: 'organizations.moderation',
    id: 'domains',
    reasonCodes: ['no_objection', 'domain_listed'],
    reason: 'Holds a registration whose first account e-mail domain is on our review list.',
  },
],
```

```ts
// backend.ts
import { ORGANIZATION_POLICY_POINTS } from '@endora-commerce/contracts';

ctx.policyParticipants([
  {
    id: 'domains',
    point: ORGANIZATION_POLICY_POINTS.moderation,
    decide: (input) =>
      REVIEW_LIST.has(input.firstAccountEmailDomain ?? '')
        ? { verdict: 'hold', reasonCode: 'domain_listed' }
        : { verdict: 'approve', reasonCode: 'no_objection' },
  },
]);
```

```json
// i18n/pl.json (i te same klucze w en.json)
{
  "organizations.moderation.reason.no_objection": "Nasze reguły nie mają zastrzeżeń",
  "organizations.moderation.reason.domain_listed": "Domena e-mail jest na liście do sprawdzenia"
}
```

Reguła otrzymuje identyfikator organizacji, informację, czy jest osobista, jej kraj, znormalizowany
NIP, kanał sprzedaży rejestracji, wynik i dostawcę sprawdzenia w rejestrze, domenę (nigdy adres)
e-maila jej pierwszego administratora oraz wyzwalacz. Działa w zakresie systemowym, więc reguła
czytająca własne tabele musi je zawęzić do otrzymanego identyfikatora organizacji. Reguła
odpytująca usługę zewnętrzną przekazuje dalej `ctx.signal`: jest przerywany, gdy minie 5-sekundowy
limit.

Przetestuj regułę funkcją `expectPolicyParticipantConformance` z `@endora-commerce/test-kit/policies`,
która uruchamia ją na prawdziwych schematach i kombinatorze tego modułu, z regułą i bez niej, i
sprawdza Twoje etykiety angielskie i polskie. Przykładem jest `moderation_policy_fixture` wdrożenia
przykładowego (`backend/src/apps/example/modules/moderation_policy_fixture/`): dwie reguły, ich
pakiety tłumaczeń i test zgodności.

#### Przyznawanie reguły pakietu zewnętrznego

Reguła dostarczona przez zainstalowany pakiet zewnętrzny bierze udział tylko wtedy, gdy wdrożenie
przyzna temu pakietowi punkt w swoim zatwierdzonym w repozytorium pliku
`backend/src/apps/<deployment>/divergence.ts`:

```ts
policyParticipantGrants: {
  'organizations.moderation': [
    {
      moduleId: 'acme_vendor_rules',
      packageName: '@acme/endora-vendor-rules',
      reason: 'The vendor rule list is reviewed and pinned by this deployment.',
    },
  ],
},
```

Bez przyznania platforma odmawia startu i wskazuje to pole. Po przyznaniu reguły pakietu są
równorzędne z każdą inną regułą: ich `hold` wstrzymuje, ich `approve` nie przeważa nad niczyim
`hold`, a ich błąd wstrzymuje z `participant_failed`. Przyznanie jest wymienione w raporcie
rozbieżności wdrożenia. Nieaktualne przyznanie — pakiet odinstalowany albo już niedodający reguły —
również blokuje start, dopóki wpis nie zostanie usunięty.

### Powiadomienia w panelu

Za powiadomienia w panelu (ikonę dzwonka) odpowiada niewielki moduł `admin_notifications`. Przy
każdej nowej rejestracji organizacji `OrgRegistrationNotifier` zapisuje jedno powiadomienie dla
wszystkich (`audience='all_admins'`, `kind='organization.registered'`) i wysyła po jednym e-mailu na
każdy adres z ustawienia `organizations.notifications.new_registration_recipients`. Panel odpytuje
`GET /api/v1/admin/notifications` co 30 s.

Wpis w dzwonku zawiera tekst angielski oraz klucze `notifications.newRegistration.*` z bundla tego
modułu, więc każdy administrator czyta go we własnym języku. E-mail korzysta z szablonu
`new_org_registration`, jeśli taki jest zdefiniowany; w przeciwnym razie moduł składa go sam, z tego
samego bundla, w domyślnym języku domyślnego systemowego kanału sprzedaży, o ile ten język jest
włączony na ekranie **Języki**, a w przeciwnym razie po angielsku. Prowadzi do organizacji w panelu
administracyjnym pod adresem z `ADMIN_BASE_URL` (zmienna szablonu `adminUrl`); gdy nie jest on
ustawiony, e-mail nie ma odnośnika.

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET /api/v1/admin/notifications` | Stronicowana lista z `isRead` wyznaczanym dla każdego administratora |
| `POST /api/v1/admin/notifications/:id/read` | Oznaczenie jednego powiadomienia jako przeczytanego |
| `POST /api/v1/admin/notifications/mark-all-read` | Oznaczenie wszystkich widocznych jako przeczytane |

### Ograniczenia handlowe organizacji

Trzy listy dozwolonych wartości określają, z czego organizacja może korzystać w checkoucie:

- `organization_payment_methods` (tabela łącząca `(organization_id, payment_method_id)`)
- `organization_delivery_methods` (tabela łącząca `(organization_id, delivery_method_id)`)
- `organization_warehouses` (tabela łącząca `(organization_id, warehouse_id)`)

**Pusta lista ⇒ obowiązują ustawienia domyślne platformy.** Niepusta lista filtruje w storefroncie
`GET /api/v1/payment-methods`, `GET /api/v1/delivery-methods` oraz endpointy stanów magazynowych,
ograniczając je do części wspólnej z przypisaniami organizacji wywołującego.

Listy metod płatności i dostawy obowiązują także przy **składaniu zamówienia**: zamówienie dla
organizacji, które wskazuje metodę spoza niepustej listy, jest odrzucane odpowiedzią
`400 VALIDATION_FAILED` wszędzie tam, gdzie zamówienie się składa lub podgląda — w checkoucie
storefrontu, przy tworzeniu zamówienia przez administratora w imieniu klienta i przy przyjęciu
zamówienia kluczem API — a zakup jednym kliknięciem nie jest oferowany, dopóki metoda domyślna jest
wykluczona. Kody odmowy opisuje moduł `orders`, *Listy dozwolonych metod przy składaniu zamówienia*.

Lista magazynów także obowiązuje przy składaniu zamówienia. Zamówienie organizacji bierze towar tylko
z tych magazynów kanału sprzedaży zamówienia, które są na niepustej liście, niezależnie od tego, kto je
składa: kasa storefrontu, zakup jednym kliknięciem, przyjęta oferta, administrator w imieniu klienta,
przyjęcie zamówienia kluczem API. Administratorów też to obowiązuje, tak jak obie listy metod. Strona
produktu liczy stan z tych samych magazynów.

- Lista, na której nie ma żadnego magazynu kanału, sprawia, że nie da się tam zamówić niczego, co ma
  stan magazynowy, także na zamówienie przy braku towaru. Lista *Przypisane Magazyny* na stronie
  organizacji ostrzega o każdym takim kanale, zanim ją zapiszesz.
- Produkt, którego stan nie jest zarządzany, sprzedaje się jak dotąd.
- Sprzedaż mimo braku towaru zapisuje się na pierwszy z przypisanych magazynów, a strategia realizacji
  *Zdefiniowana kolejność* pomija pozostałe.
- Złożone już zamówienia zachowują rezerwacje. Oferta przyjęta przed ustawieniem listy podlega jej
  w chwili składania zamówienia.

Zob. moduł `inventory`, *Z których magazynów zamówienie bierze towar*.

Endpointy administracyjne:

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET /api/v1/admin/organizations/:id/restrictions` | Odczyt trzech list i `version` organizacji |
| `PUT /api/v1/admin/organizations/:id/restrictions` | Atomowa zamiana wszystkich trzech |
| `PATCH .../restrictions/payment-methods` | Wybiórcza zmiana `{ add?, remove? }` |
| `PATCH .../restrictions/delivery-methods` | To samo |
| `PATCH .../restrictions/warehouses` | To samo |

Wstępne sprawdzenie w storefroncie:

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `POST /api/v1/storefront/checkout/preflight` | Zwraca `{ canTransact, allowedPaymentMethodIds, allowedDeliveryMethodIds, assignedWarehouseIds }` albo 423, gdy organizacja nie może składać zamówień |

### Cenniki obowiązujące organizację i promocje dla organizacji

Strona szczegółów organizacji w panelu administracyjnym pokazuje, tylko do odczytu, **cenniki, które
obecnie obowiązują organizację**: cenniki, których odbiorcy wskazują samą organizację, cenniki
wskazujące którąś z jej organizacji nadrzędnych (dziedziczone w hierarchii) oraz cenniki jej grupy
klientów. Każdy ma oznaczenie, jak dociera do organizacji — `direct_organization_match`,
`ancestor_organization_match` albo `customer_group_match` — a cenniki dla wszystkich nie są
wymieniane. O tym, który z nich wygrywa dla danego produktu, decyduje kolejność cen modułu
`price_lists`; odnośnik **Wyjaśnij cenę dla tej organizacji** na tej samej stronie otwiera dla niej
wyjaśnienie ceny.

Dla programistów: `OrganizationEffectivePriceListsService.listApplicable(orgId)` pyta moduł
`price_lists` przez `PriceListReadPort.listForOrganization({ organizationChain, customerGroupId })`
(kontener `priceListReadPort`), przekazując łańcuch organizacji od najbliższej oraz jej własną grupę
klientów. Odpowiedź jest dostępna pod `GET /api/v1/admin/organizations/:id/applicable-price-lists`.
Gdy modułu `price_lists` nie ma, wywołanie jest odrzucane, zamiast zwracać pustą listę. Powody
`sales_channel_inheritance` i `segment_rule_match` nie są już zwracane.

Promocje: gdy promocja jest skierowana do konkretnej organizacji (`promotions.organization_id` jest
ustawione), platforma stosuje ją tylko wtedy, gdy organizacja koszyka ma status `active`. Sprawdzenie
jest podłączone przez wymagany argument konstruktora `resolveOrganizationStatus` w
`PromotionService`, który moduł `promotions` podłącza do
`organizationReadPort.loadEffectiveOrganization`.

### Przypisanie handlowców

`organization_sales_rep_assignments` (tabela łącząca `(organization_id, admin_user_id)`) wiąże
handlowców z organizacjami. Gdy rola administratora wywołującego to `sales_representative`, każdy
ekran panelu jest ograniczany do organizacji z zasięgu tego handlowca (zob. *Do których organizacji
sięga przedstawiciel handlowy*): zakresem tenanta każdego żądania panelu jest „każda organizacja
oprócz prowadzonych przez innego przedstawiciela”, obliczany raz na żądanie z tej tabeli i z tabeli
`organization_reach_governor`, która dla każdej organizacji przechowuje najbliższego przodka (lub ją samą)
z przypisanym handlowcem i jest aktualizowana w transakcji każdego zapisu, który może to zmienić. Nic nie
jest buforowane. Administratorzy platformy widzą wszystko.

Tę relację obsługują trzy endpointy, należące do tego modułu i przez niego rejestrowane:

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET /api/v1/admin/organizations/:id/sales-reps` | Lista handlowców przypisanych do organizacji. `404 NOT_FOUND` dla organizacji spoza zasięgu przedstawiciela handlowego (zob. *Do których organizacji sięga przedstawiciel handlowy*), jak dla organizacji, która nie istnieje. |
| `POST /api/v1/admin/organizations/:id/sales-reps` | Przypisanie handlowca. Organizacja osobista jest odrzucana z `422 ORGANIZATION_PERSONAL` (token `sales_rep`, `details.organizationId`, `organizationName`). |
| `DELETE /api/v1/admin/organizations/:id/sales-reps/:adminUserId` | Usunięcie przypisania. |

Są chronione przez `organizations:assign-sales-rep`. Do 2026-08 rejestrował je moduł zapytań
ofertowych i chronił je `rfqs:handle`, co oznaczało, że wyłączenie zapytań ofertowych odbierało też
możliwość przypisywania handlowców — a kod chroniący ten ekran znikał z macierzy ról. Przypisanie
handlowca dotyczy organizacji, więc należy do tego modułu, z kodem, który ten moduł deklaruje. Po
stronie zapytań ofertowych pozostał jeden endpoint, listowanie w odwrotnym kierunku,
`GET /api/v1/admin/sales-reps/:adminUserId/organizations`: podaje, ile zapytań ofertowych jest
otwartych w każdej organizacji — a to fakt dotyczący tamtego modułu.

Inne moduły odczytują tę relację przez `organizationSalesRepScopePort` tego modułu, nigdy przez
bezpośrednie zapytanie do tabeli łączącej.

### Walidacja numeru VAT i NIP

Port `VatValidator` mają dwie produkcyjne implementacje klienta HTTP:

- `ViesClient` → `POST` na endpoint REST VIES (`/check-vat-number`). Limit czasu 5 s; jedno
  przerwanie przy błędzie sieci.
- `MinisterstwoFinansowClient` → `GET` na `wykazpodatnikowvat.mf.gov.pl/api/search/nip/{nip}`. Ograniczenie do
  10 żądań na sekundę w procesie; 7-dniowa pamięć podręczna z kluczem `(nip, today)`, oparta na
  historii w usłudze `OrganizationTaxIdValidation` (jeden wiersz na próbę).

`OrganizationTaxIdValidationService` sam wybiera dostawcę na podstawie przedrostka numeru (polski
10-cyfrowy → MF; inny dwuliterowy przedrostek ISO → VIES; pozostałe → tylko sprawdzenie formatu). Gdy
`applyAutoFill=true` ORAZ wynik to `validated`, `legalName` organizacji jest aktualizowane, a
`version` rośnie, aby następna edycja w panelu uwzględniała blokadę optymistyczną.

Wszystkie adaptery bezpiecznie obsługują awarię dostawcy: `outcome: 'deferred'`. Zapis organizacji
nigdy nie kończy się błędem z powodu problemu zewnętrznego.

#### Gdy rejestr nie odpowiada {#tax-id-retry}

Sprawdzenie, które kończy się jako `deferred`, jest powtarzane automatycznie po 5 minutach,
30 minutach, 2 godzinach i 12 godzinach, za każdym razem licząc od poprzedniej próby. *Nie
zarejestrowano* jest odpowiedzią i nie jest powtarzane. Panel walidacji VAT na karcie **Podatki** mówi,
kiedy będzie następna próba i która to z kolei; w historii taka próba ma pochodzenie *Automatycznie*.
Po ostatniej próbie, a najpóźniej 72 godziny po pierwszym sprawdzeniu, panel informuje, że automatyczne
sprawdzanie się zakończyło i ile prób wykonano: użyj **Weryfikuj teraz**. Czas, gdy moduł albo proces
roboczy był wyłączony, wlicza się do 72 godzin.

- **Polski numer nie jest sprawdzany ponownie**, gdy ustawienie
  *Rejestracja — rejestry dla polskich NIP-ów* wskazuje samo GUS REGON: to ustawienie wyklucza Białą listę, a GUS nie podaje, czy firma płaci VAT.
- **Próba nie jest zużywana**, gdy VIES zgłasza kraj firmy jako niedostępny albo odpowiada, że jest
  niedostępny lub przeciążony (kolejne sprawdzenie po 30 minutach), gdy trwa przerwa techniczna Białej listy (tak samo) albo wyczerpano jej dzienny limit
  (po północy czasu warszawskiego) oraz gdy wyczerpano własny budżet platformy dla tego rejestru (od
  następnej godziny, a dla Białej listy od następnego dnia).
- **Rejestry są mało obciążone:** jedno zapytanie naraz, najwyżej 20 organizacji co 5 minut i najwyżej
  jedna trzecia budżetu wyszukiwania przy rejestracji (*Limity i pamięć podręczna*, niżej), który te
  zapytania obejmuje. Automatyczna próba czeka na odpowiedź 10 sekund.
- **Decyzja operatora ma pierwszeństwo.** Zatwierdzenie, odrzucenie, zablokowanie albo edycja
  organizacji, a także poprawienie jej numeru podatkowego, kończy automatyczne próby, a odpowiedź,
  która przyjdzie później, nie jest zapisywana. **Weryfikuj teraz** też je kończy, gdy rejestr
  odpowie, a gdy nie odpowie, zaczyna je od nowa. Automatyczne zatwierdzenie ich nie kończy: numer
  nadal nie jest sprawdzony.
- **Niczego nie uzupełnia.** Automatyczna próba zapisuje wynik, nigdy nazwę firmy. Gdy organizacja
  nadal czeka na weryfikację, po odpowiedzi polityka moderacji jest oceniana ponownie, jak wyżej.

Czasy i limity są stałymi (`registry-lookup/retry-schedule.ts`), nie ustawieniami. API panelu podaje
ten stan w polu `vatValidation.retry` organizacji.

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `POST /api/v1/admin/organizations/:id/vat-validations` | Jedna próba walidacji (`providerHint`, `applyAutoFill`) |
| `GET /api/v1/admin/organizations/:id/vat-validations` | Historia, od najnowszych |

Każdy wpis historii mówi, skąd pochodzi: `origin: 'admin'` dla „Weryfikuj teraz”, `'registration'` dla
danych z rejestru, które przyniosła samodzielna rejestracja (zobacz niżej). Wpis z rejestracji ma też
`registryDetails`, `submittedValues` i `divergence`; wpis administratora ma we wszystkich trzech `null`.
Kształt opisuje `organizationTaxIdValidationRecordSchema` w `@endora-commerce/contracts`.

### Samodzielna rejestracja: wszystko albo nic

Firma rejestrująca się w storefroncie tworzy naraz pięć rzeczy: Organizację
(w stanie `pending_verification`), jej powiązanie z kanałem sprzedaży, jej
pierwszego użytkownika — *Administratora* Organizacji — dane z rejestru, gdy
kupujący z nich skorzystał, oraz token weryfikacji adresu e-mail. Są zapisywane
w **jednej transakcji**: po rejestracji istnieją albo wszystkie, albo żadna. Gdy
rejestracja nie powiedzie się na którymkolwiek etapie — adres e-mail zajęła
przed chwilą inna rejestracja, wystąpił błąd bazy danych, proces się przerwał —
nie zostaje po niej Organizacja bez administratora, więc kupujący może po prostu
spróbować ponownie z tym samym NIP-em.

Sprawdzenia, które niczego nie zapisują, odbywają się najpierw, zanim cokolwiek
zostanie zapisane: kraj, to, czy adres e-mail jest już zarejestrowany, wartości
pól niestandardowych, to, czy NIP jest już zarejestrowany, i dane z rejestru.
Hasło również jest haszowane
przed transakcją. `organization.registered.v1` i `customer_account.created.v1`
są wysyłane po jednym razie, po zatwierdzeniu rejestracji.

Dla programisty: zapis to polecenie `organization.register`
(`commands/register-organization.command.ts`) uruchamiane przez Command Bus.
Pierwsze konto tworzy polecenie `customer_account.create` modułu
`customer_accounts`, przygotowane przez `customerAccountMemberCommandPort`
i uruchomione jako polecenie **podrzędne** przez `ctx.run`.

### Jedna odpowiedź dla każdego NIP-u {#one-reply-for-every-tax-id}

`POST /api/v1/organizations/register` odpowiada **`202 { outcome: 'registration_received' }`**
bez względu na NIP: nowy, należący do firmy, do której sklep pozwala zarejestrowanemu poprosić
o dołączenie, albo należący do konta firmowego, do którego dołączyć nie może. Status, treść
i nagłówki są w tych trzech przypadkach takie same, więc odpowiedź nigdy nie mówi, czy NIP ma konto
w sklepie. To, co się stało, trafia na podany adres e-mail:

| NIP | Co zostaje zapisane | E-mail (kod) |
| --- | --- | --- |
| Nie ma konta | Organizacja i jej pierwszy użytkownik | *Zweryfikuj swój adres e-mail — …* (`email_verification`) |
| Należy do firmy, a `organizations.registration.conflict_policy` to `join_request` | Własne konto zarejestrowanego i prośba o dołączenie (zob. *Prośby o dołączenie*) | *Potwierdź adres e-mail, aby wysłać prośbę o dołączenie do …* (`organization_join_request_email_confirmation`) |
| Należy do firmy, do której zarejestrowany nie może poprosić o dołączenie — polityka to `refuse`, NIP pasuje do więcej niż jednej firmy, firma wyczerpała dzienny limit próśb o dołączenie albo zmieniła się w trakcie rejestracji | Nic | *Twoja rejestracja firmy …* (`organization_registration_tax_id_registered`), który mówi, że firma ma już konto, i prosi o kontakt z administratorem firmy |

Wszystkie trzy to e-maile transakcyjne, które operator edytuje na ekranie **E-maile transakcyjne**,
po angielsku i po polsku, i żadnego nie można wyłączyć: każdy jest jedyną odpowiedzią dla
zarejestrowanego. Storefront po każdej rejestracji pokazuje jedną stronę *Sprawdź skrzynkę e-mail*.

Odmowy, które nie zależą od NIP-u, się nie zmieniły i są sprawdzane najpierw, w tej samej
kolejności dla każdego NIP-u: `422` dla nieprawidłowego żądania albo wartości pola
niestandardowego (sprawdzane są pola i organizacji, i pierwszego użytkownika, także gdy żadna firma
nie powstaje) oraz `409 EMAIL_ALREADY_REGISTERED` dla adresu e-mail, który ma już konto. Wszystkie
wartości żądania są sprawdzane przed adresem. Odpowiedź nie zawiera już `organization`, `customerAccount`, `emailVerificationSent` ani
`emailConfirmationSent` i nigdy nie jest `201`, `409 ORGANIZATION_TAX_ID_EXISTS`,
`429 ORGANIZATION_JOIN_REQUEST_LIMIT` ani `409 REGISTRATION_CONFLICT_CHANGED`. Klient API, który
potrzebuje nowej Organizacji, odczytuje ją z `GET /api/v1/me`, gdy zarejestrowany potwierdzi adres
i się zaloguje.

### Pobieranie danych firmy z rejestru przy rejestracji

Firma rejestrująca się w sklepie może pobrać swoje dane z publicznego rejestru po numerze podatkowym,
a formularz rejestracji wypełnia się nimi. Każde uzupełnione pole można zmienić; dane mają charakter
wyłącznie informacyjny i żaden wynik wyszukiwania — brak w rejestrze, firma niebędąca czynnym
podatnikiem VAT, awaria rejestru — nie blokuje rejestracji. **Funkcja jest domyślnie wyłączona.**

**Rejestry i wybór rejestru.** Numer jest najpierw normalizowany (usuwane są spacje, myślniki i
kropki, rozpoznawany jest unijny przedrostek kraju, `GR` jest czytane jako `EL` z VIES), a suma
kontrolna polskiego NIP-u jest sprawdzana **zanim** zostanie odpytany jakikolwiek rejestr: błędny numer
albo kraj spoza UE nie powodują żadnego zapytania.

- **Polskie NIP-y** trafiają do rejestrów wybranych w ustawieniu *rejestry dla polskich NIP-ów*:
  - `gus_mf` (domyślnie) — **GUS REGON** (BIR1.1) i **Biała lista podatników VAT** Ministerstwa
    Finansów równolegle. GUS dostarcza pełną nazwę, REGON i uporządkowany adres; Biała lista — status
    VAT, a także dane, gdy GUS nie jest skonfigurowany, nie odpowiada albo nie zna numeru.
  - `gus` — wyłącznie GUS REGON. Biała lista nie jest odpytywana, więc jej dzienny limit zostaje dla
    „Weryfikuj teraz”; status VAT jest pokazywany jako *niesprawdzony*. **Bez działających danych
    dostępowych GUS ustawienie `gus` oznacza, że dla polskich NIP-ów nie ma wyszukiwania wcale** — każde
    polskie wyszukiwanie odpowiada „rejestr niedostępny”. Wybierz je dopiero wtedy, gdy dane dostępowe
    GUS działają.
  - `mf` — wyłącznie Biała lista. Klucz GUS nie jest potrzebny, ale adres przychodzi jako jeden wiersz i
    jest dzielony na ulicę, kod pocztowy i miasto najlepiej, jak się da; czego nie da się podzielić,
    uzupełnia kupujący.
- **Pozostałe unijne numery VAT** zawsze trafiają do **VIES**, niezależnie od ustawienia dla Polski.
  Niektóre państwa (m.in. Niemcy) nie udostępniają nazwy ani adresu: kupujący dowiaduje się, że numer
  jest prawidłowy, i wpisuje dane sam.

**Ustawienia** (grupa *Organizations* na ekranie Ustawienia; otwiera go akcja palety poleceń
*Ustawienia pobierania danych firmy przy rejestracji*):

| Ustawienie | Wartość domyślna | Znaczenie |
| --- | --- | --- |
| `organizations.registration.registry_lookup_enabled` | `false` | Włącza wyszukiwanie. Po wyłączeniu sklep pokazuje formularz do ręcznego wypełnienia, a `POST /api/v1/organizations/registry-lookup` odpowiada dokładnie tak jak nieistniejąca ścieżka. Działa bez restartu. |
| `organizations.registration.registry_lookup_pl_sources` | `gus_mf` | `gus_mf` \| `gus` \| `mf`, jak wyżej. Odczytywane przy każdym wyszukiwaniu; nieczytelna wartość liczy się jako `gus_mf`. Ekran Ustawienia ostrzega obok niego, gdy wybrano `gus`, a nie wybrano danych dostępowych GUS. |
| `organizations.registration.gus_credentials` | puste | Dane dostępowe GUS REGON używane przez wyszukiwanie. Opcjonalne przy `gus_mf` i `mf`. |

`organizations.registration.gus_credentials` wymaga uprawnień tego modułu **oprócz** uprawnień
ustawień: rola widzi je na ekranie Ustawienia i odczytuje przez ogólne trasy ustawień, mając
`customers:read` i `settings:read`, a zmienia je, mając `customers:manage` i `settings:write`. Rola
mająca tylko `settings:read` lub `settings:write` go nie widzi; rola z `customers:read`, ale bez
`customers:manage`, widzi je tylko do odczytu. Ostrzeżenie obok ustawienia rejestrów dla Polski
odczytuje to ustawienie, więc rola, która nie może go odczytać, nie dostaje tam ostrzeżenia. Pozostałe
ustawienia powyżej wymagają tylko `settings:read` / `settings:write`.

**Dane dostępowe GUS.** Utwórz je na ekranie **Dane dostępowe** z typem *GUS REGON registry (BIR1.1)*:
**klucz użytkownika** wydany przez GUS (tajny — przechowywany w postaci zaszyfrowanej, pokazywany
zamaskowany, nigdy nie zwracany w całości) oraz **środowisko**, *Production* albo *Test*. Zmiana
środowiska wymaga ponownego podania klucza. Aby wypróbować wyszukiwanie bez klucza produkcyjnego,
użyj środowiska *Test* z publicznym kluczem testowym GUS `abcde12345abcde12345`; rejestr testowy
zawiera dane zanonimizowane. Następnie wskaż te dane dostępowe w
`organizations.registration.gus_credentials`. Gdy moduł `credentials` jest wyłączony, gdy danych
dostępowych nie da się odczytać albo gdy GUS odrzuci klucz, polskie wyszukiwania działają tak jak bez
danych dostępowych.

Klient GUS korzysta z wbudowanego w Node magazynu certyfikatów, który akceptuje serwery GUS i VIES;
wdrożenie, które go zastępuje (`--use-openssl-ca`, własny pakiet urzędów certyfikacji), musi zadbać o to,
by nadal im ufało.

**Limity i pamięć podręczna.** Wyszukiwanie nie jest otwartym pośrednikiem do rejestrów:

- **Na klienta:** 10 wyszukiwań na 10 minut z jednego adresu (powyżej `429 RATE_LIMITED`). Sklep
  przekazuje `X-Forwarded-For` kupującego, więc limit liczy kupującego tylko tam, gdzie backend ufa
  sklepowi jako pośrednikowi (`TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES`); bez tego wszyscy
  kupujący sklepu renderowanego po stronie serwera dzielą jeden limit.
- **Na rejestr, dla całej platformy:** GUS i VIES — 300 zapytań na godzinę (UTC); Biała lista — 60 na
  dobę według czasu warszawskiego (razem z automatycznymi powtórzeniami), co zostawia resztę jej dziennego limitu na adres IP (100 zapytań
  `search`) dla „Weryfikuj teraz”. Po wyczerpaniu limitu rejestr jest traktowany jako niedostępny;
  rejestr wyłączony ustawieniem dla Polski nie zużywa limitu wcale.
- **Pamięć podręczna:** odpowiedzi są zapamiętywane według kraju, wyboru rejestrów dla Polski i numeru
  — znalezione na 6 godzin, nieznalezione na 30 minut, niedostępne na 60 sekund — więc powtórne
  wyszukiwanie nie odpytuje rejestru, a zmiana wyboru rejestrów nigdy nie zwraca odpowiedzi pobranej
  przy poprzednim wyborze.
- **Czas:** wyszukiwanie odpowiada w ciągu 8 sekund, niezależnie od rejestrów.
- **Redis:** pamięć podręczna, limity i identyfikatory wyszukiwań są przechowywane w Redisie. Gdy Redis
  zawodzi, wyszukiwanie odpowiada „rejestr niedostępny” zamiast działać bez limitów; rejestracja działa
  normalnie.

Odpowiedź nigdy nie zdradza, czy dany numer należy już do organizacji na tej platformie, i nie
zdradza tego też odpowiedź rejestracji (zob. *Jedna odpowiedź dla każdego NIP-u*).

**Co widzą moderatorzy.** Rejestracja poprzedzona wyszukiwaniem zapisuje jeden wpis w historii
walidacji VAT, oznaczony jako *Rejestracja*, z odpowiedzią rejestru (źródło, pełna nazwa, adres, REGON,
status VAT i działalności, obowiązujący wybór rejestrów dla Polski, rejestry, które zawiodły albo nie
zostały odpytane) i danymi wpisanymi przez klienta. Panel pokazuje kartę *Dane z rejestru przy
rejestracji* z jednym i drugim obok siebie i oznacza każde pole, które **się różni**; różnice wyłącznie
w wielkości liter, znakach diakrytycznych, odstępach, interpunkcji albo popularnym zapisie formy
prawnej (`sp. z o.o.`, `S.A.` …) się nie liczą. Organizacja oczekująca na weryfikację, której dane się
różnią, pokazuje komunikat w akcjach moderacji. Pola samej organizacji zawierają to, co wpisał klient —
pełną nazwę z rejestru można przejąć wyłącznie przez „Zweryfikuj i uzupełnij pełną nazwę”.

**To, co wpisał kupujący, zostaje.** Odpowiedź uzupełnia tylko pola, których kupujący nie zmienił od
chwili zapytania, a gdy w tym czasie zmienił się NIP lub kraj, jest pomijana bez komunikatu. Zmiana
jednego z nich po udanym pobraniu czyści nazwę i adres uzupełnione wyłącznie przez rejestr, więc adres
jednej firmy nigdy nie stoi obok numeru innej. Ten sam numer zapisany inaczej (spacje, myślniki, kropki,
prefiks `PL`) nie jest zmianą.

**Bez JavaScriptu.** Przycisk *Pobierz dane firmy* wysyła formularz na serwer, a strona wraca z
uzupełnionymi polami firmy i wszystkim innym, co wpisał kupujący — poza hasłem, które nigdy nie jest
odsyłane — bez żadnych danych w pasku adresu. Naciśnięcie Enter w polu poniżej NIP-u pobiera wtedy dane
zamiast rejestrować; z JavaScriptem Enter pobiera dane tylko w polu NIP.

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET /api/v1/organizations/registration-options` | Czy wyszukiwanie jest włączone i dla których krajów (sklep zapamiętuje odpowiedź do 5 minut i odświeża ją po zmianie ustawienia) |
| `POST /api/v1/organizations/registry-lookup` | Jedno wyszukiwanie (`{ taxId, country }`); odpowiada `found`, `not_found`, `unavailable`, `invalid_tax_id` albo `unsupported_country` wraz z `lookupId` |
| `POST /api/v1/organizations/register` | Przyjmuje opcjonalne `registryLookupId` na najwyższym poziomie; dane z rejestru są odczytywane z magazynu platformy, nigdy z żądania |
| `POST /api/v1/admin/organizations/registry-lookup` | *Pobierz dane firmy* w formularzu *Nowa organizacja* w panelu, z uprawnieniem `customers:manage` (`{ taxId, country }`); te same statusy, dane firmy w nazwach pól formularza (`name`, `street`, `postalCode`, `city`, `country`, `vatStatus`, `activityStatus`) i bez `lookupId`. Korzysta z jednej trzeciej limitu każdego rejestru (po jej wyczerpaniu `unavailable`); `429` po 30 zapytaniach jednego administratora w ciągu 10 minut |

### Pola niestandardowe przy rejestracji

Administrator może poprosić rejestrującą się firmę o więcej niż własne pola
platformy — skąd wie o sklepie, z jakiej jest branży, numer telefonu — bez
zmiany kodu: definiuje pole na ekranie **Pola niestandardowe** dla
*Organizacji* albo *Klientów* i zaznacza **Zbieraj od kupującego podczas
rejestracji**. Formularz rejestracji pokazuje je wtedy z etykietą w języku
sklepu i z oznaczeniem, gdy jest wymagane: pola organizacji w sekcji firmy, pola
klienta w sekcji danych osobowych. To, co wypełniono, zapisuje się w nowej
organizacji i na koncie osoby, która się rejestruje, razem z samą rejestracją;
moderator odczytuje to w panelach *Pola niestandardowe* organizacji i klienta.

- **Przyjmowane są tylko pola zaznaczone do rejestracji.** Wartość dla każdego
  innego pola — wewnętrznego, pola drugiego typu rekordu, nieistniejącego — jest
  odrzucana, nigdy pomijana, podobnie jak wartość złego typu albo kształtu.
  Tekst ma najwyżej 1 000 znaków, a pól każdego typu rekordu można wysłać
  najwyżej 50.
- **Odrzucona rejestracja niczego nie tworzy**: ani organizacji, ani konta, ani
  powiązania z kanałem sprzedaży. Każda odmowa jest podana przy swoim polu, w
  języku kupującego, a formularz wraca ze wszystkim, co wpisano, poza hasłem.
- **Wymagane pole zaznaczone do rejestracji trzeba wypełnić**; wymagane pole,
  które nie jest zaznaczone, nie jest wymagane przy rejestracji.
- Wpis rejestracji w dzienniku audytu zapisuje, **które** pola wypełniono,
  nigdy ich wartości.

Formularz *Nowa organizacja* i formularz bezpośredniego tworzenia członka
pokazują te same pola — każde, które administrator może edytować — i wysyłają je
razem z utworzeniem; pole wymagane trzeba wypełnić także tam, a odmowa jest
pokazywana przy polu. Utworzenia w panelu sprawdzają wartości według reguł
administratora — wypełnić można każde pole danego typu rekordu, nie tylko te
otwarte przy rejestracji.

**Żądanie.** `POST /api/v1/organizations/register` przyjmuje dwie opcjonalne
grupy, każda to mapa kluczy pól na wartości, a żądanie bez nich działa dokładnie
tak jak wcześniej:

```json
{
  "organization": {
    "name": "Acme Sp. z o.o.",
    "taxId": "PL5260250274",
    "registeredAddress": { "street": "ul. Prosta 1", "city": "Warszawa", "postalCode": "00-001", "country": "PL" },
    "customFieldValues": { "acquisition_source": "trade_fair" }
  },
  "firstUser": {
    "email": "anna@acme.example",
    "password": "…",
    "firstName": "Anna",
    "lastName": "Nowak",
    "customFieldValues": { "phone": "+48 600 000 000" }
  },
  "acceptedTermsVersion": "2025-01"
}
```

`organization.customFieldValues` zawiera pola organizacji,
`firstUser.customFieldValues` — pola osoby. Pole *Tak / Nie* to `true` albo
`false`, liczba to liczba JSON, data to `YYYY-MM-DD`, wybór to zapisana wartość
opcji, wielokrotny wybór to tablica takich wartości.

**Odmowa.** `422` `CUSTOM_FIELD_VALUE_INVALID`, jeden wpis `details` na każde
odrzucone pole. `field` podaje grupę i klucz (`organization.<key>`,
`firstUser.<key>`; samą grupę, gdy przeniosła więcej niż 50 pól), `code` to
powód, a `message` to zdanie dla kupującego w języku żądania, które nie podaje
ani klucza, ani wartości:

```json
{ "error": { "code": "CUSTOM_FIELD_VALUE_INVALID", "message": "Some fields are missing or invalid. Correct them and try again.", "details": [
  { "field": "organization.acquisition_source", "code": "missing_required", "message": "This field is required.", "path": "organization.acquisition_source", "issue": "This field is required." },
  { "field": "firstUser.credit_tier", "code": "not_open_for_input", "message": "This field cannot be filled in here.", "path": "firstUser.credit_tier", "issue": "This field cannot be filled in here." }
] } }
```

Kody to `not_open_for_input`, `too_many_keys`, `missing_required`,
`wrong_type`, `out_of_range`, `unknown_option` i `duplicate_option`. Pokazuj
`message`; od `code` uzależniaj działanie tylko wtedy, gdy tego potrzebujesz.

#### Dodanie pól do storefrontu utworzonego przed tym wydaniem

Referencyjny storefront sam pokazuje otwarte pola. Storefront utworzony z
wcześniejszego wydania ma własną kopię strony rejestracji i potrzebuje trzech
zmian, wszystkich opartych na powyższym API.

1. **Odczytaj otwarte pola** na stronie rejestracji, po stronie serwera:
   `GET /api/v1/custom-fields/input-surfaces/organization.register`, z językiem
   strony w `Accept-Language`. Nie wymaga sesji i odpowiada także w sklepie
   zamkniętym dla anonimowych odwiedzających. `data.entities.organization` i
   `data.entities.customer` to pola obu sekcji, każde
   `{ key, valueType, required, label, options: [{ value, label }], sortOrder }`
   w kolejności wyświetlania; typu bez otwartego pola nie ma w odpowiedzi albo
   ma `[]`, a nieznana powierzchnia daje `200` z `entities: {}`. Zapisuj odpowiedź
   w pamięci podręcznej (referencyjny storefront robi to na pięć minut) i
   traktuj **każdy** błąd jako „brak dodatkowych pól”, żeby strona nigdy nie
   zawiodła z ich powodu.
2. **Pokaż jedną kontrolkę na pole** w jego sekcji, z jego `label`, z
   oznaczeniem, gdy `required`: pola tekstowe i liczbowe, pole daty, pole
   wyboru dla *Tak / Nie* (wyślij `false`, gdy nie jest zaznaczone), listę
   rozwijaną albo grupę przycisków opcji dla pojedynczego wyboru i grupę pól
   wyboru dla wielokrotnego wyboru.
3. **Wyślij i pokaż z powrotem.** Umieść wartości w
   `organization.customFieldValues` i `firstUser.customFieldValues`, pomijając
   pola pozostawione puste. Przy `422` `CUSTOM_FIELD_VALUE_INVALID` umieść
   `message` każdego wpisu `details` przy polu, które wskazuje jego `field`, i
   pokaż formularz ponownie z tym, co wpisano — nigdy w adresie strony.

Minimalny Server Component dla kroku 1 i pierwszej sekcji kroku 2 (Next.js App
Router; `API_URL` to adres backendu):

```tsx
type OpenField = {
  key: string;
  valueType: 'text' | 'number' | 'boolean' | 'date' | 'select' | 'multiselect';
  required: boolean;
  label: string;
  options: { value: string; label: string }[];
};

async function openRegistrationFields(language: string): Promise<{ organization: OpenField[]; customer: OpenField[] }> {
  try {
    const response = await fetch(`${process.env.API_URL}/api/v1/custom-fields/input-surfaces/organization.register`, {
      headers: { 'Accept-Language': language },
      next: { revalidate: 300 },
    });
    if (!response.ok) return { organization: [], customer: [] };
    const { data } = (await response.json()) as { data: { entities: Record<string, OpenField[]> } };
    return { organization: data.entities.organization ?? [], customer: data.entities.customer ?? [] };
  } catch {
    return { organization: [], customer: [] };
  }
}

export async function CompanyExtraFields({ language }: { language: string }) {
  const { organization } = await openRegistrationFields(language);
  return organization.map((field) => (
    <label key={field.key}>
      {field.label}
      {field.required ? ' *' : null}
      {field.valueType === 'select' ? (
        <select name={`cf.organization.${field.key}`} required={field.required}>
          <option value="" />
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      ) : (
        <input
          name={`cf.organization.${field.key}`}
          type={field.valueType === 'date' ? 'date' : 'text'}
          required={field.required}
        />
      )}
    </label>
  ));
}
```

Akcja serwera odczytuje następnie każdą wartość formularza `cf.organization.<key>`
do `organization.customFieldValues` (a `cf.customer.<key>` do
`firstUser.customFieldValues`), zamieniając pole liczbowe przez `Number(...)`.
Przykład pomija kontrolki *Tak / Nie* i wielokrotnego wyboru oraz rozmieszczenie
błędów z kroku 3.

### Pola niestandardowe na koncie kupującego

Wartości pól niestandardowych organizacji można też pokazać kupującemu na
stronie jego firmy, a niektóre z nich tam edytować, już po rejestracji. Każde
pole ustawia się w **Polach niestandardowych** w jednym z trzech stanów:

| Pole jest… | Ustawienie pola |
| --- | --- |
| wewnętrzne | *Kto widzi wartość*: *Wewnętrzne* |
| pokazywane kupującemu | *Kto widzi wartość*: *Klient* |
| pokazywane i edytowalne przez administratorów organizacji | *Klient* i zaznaczone **Kupujący może edytować na swoim koncie** |

Ustawienie można zmienić w każdej chwili, bez wdrożenia, a tabela definicji
oznacza pola edytowalne na koncie etykietą *Konto kupującego*. **Kupujący może
edytować na swoim koncie** jest dostępne tylko dla pól organizacji, z regułami
rejestracji: pole musi być widoczne dla klientów, a pola Page Builder nie można
otworzyć. Pole może być otwarte przy rejestracji, na koncie albo w obu
miejscach.

- **Każdy członek widzi** pola widoczne dla klientów, z wartościami, z
  etykietami w języku sklepu. Pole wewnętrzne i jego wartość nigdy nie są
  zwracane.
- **Edycja wymaga uprawnienia organizacji
  `organizations.edit_custom_fields`** (*Edytowanie dodatkowych pól
  organizacji*). Nie jest domyślne dla członka: mają je administratorzy
  organizacji, a administrator może nadać je roli niestandardowej. Członek bez
  niego dostaje odmowę `403 ORGANIZATION_PERMISSION_REQUIRED` z nazwą
  uprawnienia.
- **Przyjmowane są tylko pola otwarte na koncie.** Wartość dowolnego innego
  pola — wewnętrznego, otwartego tylko przy rejestracji, nieistniejącego — jest
  odrzucana, nigdy pomijana, i nic nie zostaje zapisane.
- **Sprawdzane są tylko wysłane pola.** Pusta wartość czyści pole opcjonalne i
  jest odrzucana dla wymaganego. Wymagane pole, którego kupujący nie wysłał,
  nawet puste, ani żadne pole wewnętrzne nigdy nie blokują zapisu; każda
  niewysłana wartość zostaje bez zmian.
- Zapis to Command `organization.set_custom_field_values`, ten sam, którego
  używa integracja: jeden wpis audytu przy organizacji, z klientem, który
  dokonał zmiany, i z nazwami zmienionych pól, nigdy z ich wartościami. Hooki
  Commandów tej akcji widzą także zapis kupującego.

**Odczyt.** `GET /api/v1/organizations/mine/custom-fields` zwraca pola w
kolejności wyświetlania. `value` to `null`, gdy organizacja nie ma wartości;
`editable` to `true` dla pola otwartego na koncie, gdy czytający ma
uprawnienie:

```json
{ "data": [
  { "key": "ksef_invoice_type", "valueType": "select", "required": false, "label": "KSeF invoice type",
    "options": [{ "value": "b2b", "label": "Business" }, { "value": "b2c", "label": "Consumer" }],
    "sortOrder": 1, "value": "b2b", "editable": true },
  { "key": "industry", "valueType": "text", "required": false, "label": "Industry",
    "options": [], "sortOrder": 2, "value": "Wholesale", "editable": false }
] }
```

**Edycja.** `PATCH /api/v1/organizations/mine/custom-fields` przyjmuje pola do
zmiany, z kluczami jak przy rejestracji, i po zapisie zwraca odczyt:

```json
{ "values": { "ksef_invoice_type": "b2c" } }
```

Odmowa to `422 CUSTOM_FIELD_VALUE_INVALID` z jednym wpisem `details` na pole, w
kształcie jak przy rejestracji, z tą różnicą, że `field` to sam klucz:
`{ "field": "industry", "code": "not_open_for_input", "message": "This field cannot be filled in here.", "path": "industry", "issue": "…" }`.
Treść bez `values` albo z dowolnym innym polem to `400`.

**W sklepie.** Strona firmy w referencyjnym storefroncie (`/organization`)
pokazuje pola w sekcji *Dodatkowe informacje*: każdą wartość tak, jak czyta ją
kupujący — etykietę opcji, *Tak* albo *Nie*, *Nie podano*, gdy wartości brak —
a członkowi, który może edytować, formularz z polami edytowalnymi, zbudowany z
tych samych kontrolek co formularz rejestracji. Zapis wysyła tylko pola,
których wartość się zmieniła, a wyczyszczone jako `null`; nigdy nie wysyła pola,
które było puste i nadal jest — dzięki temu wymagane pole, którego Organizacja
nigdy nie wypełniła, nie blokuje zapisu innego, a nieustawione pole tak/nie nie
zamienia się w *Nie*. Odmowa jest podana przy swoim polu, a formularz zachowuje
wszystko, co wpisano. Storefront utworzony przed tym
wydaniem nie pokazuje niczego, dopóki w ten sam sposób nie odczyta
`GET /api/v1/organizations/mine/custom-fields`.

### Ustawianie wartości pól niestandardowych z kodu po stronie serwera

Niektórych wartości nikt nie wpisuje: źródło pozyskania, które integracja
ustala po rejestracji firmy, segment wyliczany przez moduł nakładki,
identyfikator, który worker przynosi z zewnętrznego systemu. Takie pole jest
zwykle *wewnętrzne*, więc rejestracja nie przyjmie go od kupującego, a kod,
który zna wartość, nie ma żądania administratora, z którym mógłby ją wysłać.

Taki kod zapisuje przez `organizationCommandPort.setCustomFieldValues` (zob. *Zapisy po stronie
serwera* wyżej), pobierany przez
`lazyPort<OrganizationCommandPort>(ctx, 'organizationCommandPort')`, z `organizations` w
`dependencies` manifestu modułu wywołującego.

```ts
setCustomFieldValues(
  organizationId: string,
  merge: (current: Record<string, unknown>) => Promise<Record<string, unknown>>,
  options?: AggregateCommandOptions,
): Promise<OrganizationRecord>;
```

- **Scalasz i walidujesz ty.** Port wczytuje organizację, przekazuje `merge`
  jej bieżące wartości i zapisuje to, co `merge` zwróci — odczyt, scalenie i
  zapis w jednej transakcji, więc równoległa zmiana nie ginie. Port nie
  waliduje: wywołaj `CustomFieldValuePort.validateAndMerge` wewnątrz `merge`.
  Stosuje ono reguły administratora, więc pole wewnętrzne jest przyjmowane,
  nieznane klucze są pomijane, a każde pole wymagane jest sprawdzane:

  ```ts
  ctx.subscribe('organization.registered.v1', async (payload) => {
    const { organizationId } = payload as unknown as { organizationId: string };
    await organizationWrites.setCustomFieldValues(organizationId, (current) =>
      customFieldValues.validateAndMerge('organization', current, { acquisition_source: 'trade_fair' }),
    );
  });
  ```

- **Błąd niczego nie zmienia.** Gdy `merge` rzuci wyjątek — także błąd
  walidacji — nic nie zostaje zapisane ani zarejestrowane w audycie, a wyjątek
  dociera do ciebie w niezmienionej postaci. Nieznana albo usunięta organizacja
  daje `404 NOT_FOUND`, zanim `merge` zostanie wywołane.
- **Jeden wpis audytu**, `organization.set_custom_field_values`, z nazwami
  kluczy, których wartość się zmieniła (`changedCustomFields`), nigdy z samymi
  wartościami: dziennik audytu platformy jest globalny, więc wartości klienta
  do niego nie trafiają. Wykonawcą jest ten, w czyim imieniu działa wywołanie:
  nikt (system) w subskrybencie albo workerze, administrator wewnątrz jego
  żądania. Subskrybent `organization.registered.v1` działa jako system, bo
  rejestracja jest anonimowa. Kod działający poza jakimkolwiek żądaniem czy
  zadaniem, na przykład zwykły timer, najpierw otwiera zakres przez
  `enterSystemScope`.
- **Po rejestracji, nie razem z nią.** Subskrybent `organization.registered.v1`
  działa, gdy rejestracja jest już zatwierdzona. Jeśli jego zapis się nie uda,
  organizacja pozostaje zarejestrowana bez tej wartości; błąd trafia do logu i
  nigdy nie dociera do kupującego.

Nigdy nie zapisuj kolumny `organizations.custom_field_values` bezpośrednio.
Bezpośredni zapis omija walidację, wpis audytu i granicę modułu.

### Lista wyboru i wyszukiwanie bez polskich znaków

Panel dostarcza komponenty wielokrotnego użytku `<OrganizationPicker>` (wybór jednej organizacji) i
`<OrganizationPickerMulti>` (wybór wielu), zbudowane na istniejącym `<Combobox>`. Korzystają z
`GET /api/v1/admin/organizations?q=`, gdzie parametr `q` nie wymaga znaków diakrytycznych: zapytanie
`lodz` znajduje „Bauhaus Łódź” dzięki zdenormalizowanej kolumnie `name_search`, wypełnianej przez hooki
`@BeforeCreate` / `@BeforeUpdate` encji Organization. `normalizeOrganizationName` to usunięcie
diakrytyków i reguły dotyczące odstępów, których wymaga ta kolumna. Samo usuwanie diakrytyków to
`foldDiacritics` (`packages/contracts/src/text-normalization.ts`), wspólne z panelem: rozkład NFD,
usunięcie znaków łączących, a potem jawna tabela dla liter łacińskich, których NFD nie rozkłada
(`ł`/`Ł`, `ø`/`Ø`, `đ`/`Đ`, `ð`/`Ð`, `þ`/`Þ`, `ß`, `æ`, `œ`). Zmiana tej tabeli sprawi, że nowe
wiersze będą przekształcane inaczej niż stare, więc wymaga migracji `name_search`, a nie zwykłej
edycji.

### Nowe ustawienia (zadeklarowane w manifeście)

| Kod | Typ | Wartość domyślna | Przeznaczenie |
| --- | --- | --- | --- |
| `organizations.moderation.mode` | wyliczenie `string` | `'manual'` | Domyślna reguła polityki moderacji: `manual` wstrzymuje nową organizację w pending_verification; `auto` ją zatwierdza, chyba że dodana reguła ją wstrzyma |
| `organizations.notifications.new_registration_recipients` | tablica `json` | `[]` | Adresy e-mail powiadamiane o nowej organizacji |
| `organizations.hierarchy.credit_inheritance_mode` | wyliczenie `string` | `'shared_pool'` | `shared_pool` \| `independent_default`: jak oddział bez własnego limitu kredytowego korzysta z limitu organizacji nadrzędnej (zob. *Hierarchia organizacji*) |
| `organizations.registration.registry_lookup_enabled` | `boolean` | `false` | Pobieranie danych firmy z rejestru przy rejestracji (zobacz wyżej) |
| `organizations.registration.registry_lookup_pl_sources` | wyliczenie `string` | `'gus_mf'` | Rejestry odpytywane o polski NIP: `gus_mf` \| `gus` \| `mf` |
| `organizations.registration.gus_credentials` | `credential_ref` | `''` | Dane dostępowe GUS REGON (typ `organizations_gus_bir`) |

### Migracje

- `20260611T140349_organizations_consolidation.ts` — dodaje `legal_name`, kolumny walidacji VAT, kolumny audytu
  blokady, odrzucenia i zatwierdzenia, `version` do blokady optymistycznej, zdenormalizowaną kolumnę
  `name_search`, trzy tabele list dozwolonych, tabelę historii walidacji, indeks B-Tree
  `organizations_name_search_idx` i zamienia każdy wiersz `suspended` na `blocked`.
- `20260611T140350_admin_notifications_init.ts` (należy do `admin_notifications`) — dodaje tabelę `admin_notifications` i tabelę łączącą
  `admin_notification_reads` dla każdego administratora.
- `20260611T140351_customer_accounts_organization_optional.ts` (należy do `customer_accounts`) — dopuściła `NULL` w
  `customer_accounts.organization_id` dla kont gościnnych. **To rozwiązanie jest martwe**: zastąpiły
  je organizacje osobiste, a kolumnę ponownie zaostrzono — zobacz
  `20260825T141659_customer_accounts_organization_required` w `customer_accounts`.
- `20260717T151403_organizations_personal_organizations.ts` — dodaje `organizations.is_personal` i tworzy organizację osobistą
  dla każdego wcześniej istniejącego konta bez organizacji (zobacz „Organizacje osobiste” niżej).
- `20261103T173304_organizations_organization_roles.ts` — tworzy `organization_roles`, daje każdej organizacji role
  Administrator i Członek (oraz wyzwalacz, który robi to dla każdej nowej), odbiera roli Członek dwa kody akceptacji
  koszyka tam, gdzie organizacja wymagała akceptacji koszyków, i daje każdemu zaproszeniu odwołanie do roli (zobacz
  „Role” niżej).
- `20261105T121034_organizations_registry_lookup_provenance.ts` — dodaje do `organization_tax_id_validations`
  kolumny `origin` (`admin` dla każdego istniejącego wiersza), `registry_details` i `submitted_values` oraz dopuszcza
  dostawcę `gus_pl` (zobacz „Pobieranie danych firmy z rejestru przy rejestracji” wyżej).
- `20261109T144721_organizations_reach_governor.ts` — tworzy `organization_sales_rep_assignments`, jeśli ta tabela
  jeszcze nie istnieje, a potem tworzy `organization_reach_governor` (dla każdej organizacji
  najbliższy przodek lub ona sama z przypisanym handlowcem), wypełnia ją i dodaje wyzwalacze na `organizations` i
  `organization_sales_rep_assignments`, które utrzymują ją aktualną w transakcji zapisu (zobacz „Przypisanie
  handlowców” wyżej).

  **Kto tworzy tabelę przypisań.** Właścicielem `organization_sales_rep_assignments` jest ten moduł, a to
  pierwsza z jego migracji, która jej potrzebuje, więc tworzy ją tutaj. Przed zgłoszeniem #1033 tworzyła ją
  wyłącznie migracja `20260503T141344_quote_requests_workflow.ts` modułu `quote_requests`, więc platforma
  składająca ten moduł bez `quote_requests` zatrzymywała się na tej migracji. Teraz obie migracje tworzą tabelę
  z `if not exists`, z tymi samymi kolumnami i nazwami ograniczeń, a jej dwa indeksy, `orgsa_admin_user_idx`
  i `orgsa_organization_idx`, tworzy wyłącznie ta migracja. Tabelę tworzy migracja, która uruchomi się
  pierwsza, a druga jej nie zmienia. W bazie, która zastosowała już obie migracje, nic nie uruchamia
  się ponownie i nic się nie zmienia. Zainstalowanie `quote_requests` po tym module pozostawia tabelę i jej
  wiersze bez zmian. Metoda `down()` tej migracji nigdy nie usuwa tabeli.

  **Odtwarzanie danych z wyłączonymi wyzwalaczami.** Odtworzenie samych danych przez
  `pg_restore --disable-triggers` (albo każdy inny zapis tych dwóch tabel przy wyłączonych
  wyzwalaczach) pozostawia `organization_reach_governor` nieaktualną, a nieaktualny wiersz poszerza
  zasięg przedstawiciela handlowego. Po odtworzeniu uruchom
  `select organizations_reach_governor_rebuild(null);`.
- `20261110T135922_organizations_personal_tax_id_removal.ts` — czyści NIP każdej organizacji
  osobistej, zapisuje jej konto w `personal_account_id` (odczytane z dawnego zastępczego numeru;
  wiersz osobisty, którego NIP nie był takim numerem, jest czyszczony i pozostaje bez powiązania, a
  ich liczba jest zgłaszana jako komunikat) i dodaje `organizations_tax_id_presence`. **Odmawia
  uruchomienia i niczego nie zmienia w bazie, która ma organizacje, ale nie zastosowała migracji
  `20260825T141659_customer_accounts_organization_required` modułu `customer_accounts`
  (0.100.0)**: najpierw zaktualizuj do wydania 0.100.x–0.110.x.
- `20261110T135941_organizations_tax_id_scope.ts` — dodaje zapisaną kolumnę generowaną
  `organizations.root_id` (pierwszy segment `path`; jej dodanie przepisuje tabelę pod wyłączną
  blokadą), rozszerzenie `btree_gist` i jednowierszową tabelę `organization_tax_id_policy`
  z wartością `global` (zob. „Numery podatkowe” niżej).
- `20261110T173752_organizations_tax_id_write_lock.ts` — wyzwalacz wierszowy
  `organizations_tax_id_write_lock` przy wstawianiu i przy zmianie `tax_id` lub `path`: dwie
  transakcje zapisujące ten sam NIP wykonują się po kolei, więc druga dostaje 409 zamiast
  zakleszczenia.
- `20261110T183238_organizations_tax_id_normalise.ts` — przepisuje każdy NIP do postaci
  znormalizowanej i dodaje `organizations_tax_id_normalised`. **Odmawia uruchomienia i niczego nie
  zmienia, gdy po normalizacji dwie organizacje miałyby ten sam NIP** tam, gdzie zakres tego
  zabrania, i wypisuje do 50 takich grup; przed aktualizacją znajdziesz je zapytaniem
  `select upper(regexp_replace(tax_id, '[[:space:]-]', '', 'g')), array_agg(id) from organizations where tax_id is not null group by 1 having count(*) > 1;`
  i nadaj każdej organizacji własny NIP.
- `20261130T221738_organizations_moderation_evaluations.ts` — tworzy
  `organization_moderation_evaluations`, jeden wiersz na każdą zastosowaną ocenę polityki moderacji,
  z kluczem obcym do `organizations` (kaskadowo przy twardym usunięciu) i indeksem, przez który
  kolejka moderacji czyta ostatnią ocenę. Żadne dane nie są migrowane: organizacja zarejestrowana
  wcześniej nie ma oceny.
- `20261224T141309_organizations_personal_vat_status.ts` — każda istniejąca organizacja osobista z
  `vat_status = vat_exempt` staje się `vat_payer`, tak jak nowo tworzona. Organizacja, której status VAT
  ustawił operator albo integracja (według dziennika audytu), zachowuje go. Wiersz logu migracji podaje,
  ile organizacji zmieniono, a ile pozostawiono. Złożone zamówienia się nie zmieniają.
- `20261224T230137_organizations_registered_sales_channel.ts` — dodaje kolumnę
  `organizations.registered_sales_channel_id`: kanał, na którym firma się zarejestrowała. Istniejące
  firmy mają w niej `null`.
- `20261228T055245_organizations_value_changes.ts` — tworzy `organization_value_changes`: wartości
  przed zmianą i po niej (zob. *Historia zmian*). Żadne dane nie są migrowane: wcześniejsze zmiany
  mają nadal tylko nazwy pól.

### Organizacje osobiste (B2C)

Organizacja jest jedynym pojęciem tenanta w platformie. Klient B2C, czyli osoba fizyczna, **nie** jest
przypadkiem „bez organizacji”: każda samodzielna rejestracja klienta tworzy jednoosobową
**organizację osobistą** (`is_personal = true`). Organizacja i konto są zapisywane **w jednej
transakcji**, przez moduł, który jest właścicielem wiersza konta, na obu ścieżkach tworzenia konta —
przy samodzielnej rejestracji i przy logowaniu przez zewnętrznego dostawcę tożsamości. Oznacza to, że:

- **Transakcje działają bez zmian.** `organization_id` ma `NOT NULL`, więc zamówienia, zapytania
  ofertowe, limity kredytowe, faktury i adresy nie potrzebują ścieżki „bez organizacji” — a odmowę
  zapewnia kolumna, a nie zabezpieczenie w kodzie: MikroORM stosuje filtr tenanta do `SELECT` /
  `UPDATE` / `DELETE`, ale nie do `INSERT`.
- **Izolacja wynika ze struktury.** Zabezpieczenie izolacji tenantów traktuje każdą organizację
  osobistą jako osobnego tenanta — dwóch klientów B2C nigdy nie widzi swoich danych, bez żadnego
  szczególnego przypadku dla braku organizacji.
- **Wartości domyślne dla osób fizycznych.** `status = active`, `vat_status = vat_payer`
  (przed 0.117.0: `vat_exempt`), więc osobie prywatnej nalicza się VAT tak jak każdemu innemu
  kupującemu. Panel administracyjny opisuje ten status jako *Naliczany VAT*. Do tego `name` z
  imienia i nazwiska klienta (albo z części adresu e-mail przed `@`) i **brak NIP** (`tax_id` ma
  wartość `NULL`, a każde API odpowiada `taxId: null`). Konto, dla którego organizację utworzono,
  jest zapisane w `personal_account_id` — dzięki temu tworzenie jest idempotentne i zawsze
  odnajduje „własną organizację osobistą klienta”.
- **Niewidoczne na ekranach B2B w panelu.** Organizacje osobiste są domyślnie pomijane na listach i
  listach wyboru w panelu, nie można przypisać do nich handlowca i nie trafiają do kolejki moderacji
  (powstają jako `active`). Lista organizacji w panelu przyjmuje `?includePersonal=true`, aby je w
  razie potrzeby pokazać. Ponieważ nie można do nich przypisać handlowca, każdy przedstawiciel
  handlowy sięga do każdej organizacji osobistej oraz do jej zamówień, faktur, koszyków i zwrotów.
- **Dostępność zależna od kanału.** Samodzielną rejestrację (B2C) w każdym kanale sprzedaży włącza
  ustawienie `customers.allow_registration_without_organization`; kanał tylko dla B2B odrzuca
  rejestrację i niczego nie tworzy. Nazwa ustawienia to pozostałość po wcześniejszym rozwiązaniu —
  dotyczy rejestracji poza organizacją *firmową*, a nie rejestracji bez organizacji.
- **Odłączenie członka od firmy przenosi go tutaj.** `DELETE /api/v1/admin/customers/:id/organization`
  w panelu zapisywało kiedyś `organization_id = NULL`; teraz tworzy (albo odnajduje) organizację
  osobistą klienta i przenosi go do niej, zachowując w audycie akcję
  `customer_account.organization_unassigned`.
- **Bez walidacji VAT.** Walidacja NIP organizacji osobistej jest odrzucana
  `422 VALIDATION_FAILED` (*„This organization has no tax ID.”*), zanim zostanie zapytany
  jakikolwiek rejestr, a strona organizacji nie pokazuje dla niej panelu walidacji VAT.

Do tego wydania organizacja osobista miała syntetyczny, 32-znakowy szesnastkowy NIP utworzony z
identyfikatora konta. Migracja aktualizacyjna go czyści i przenosi powiązanie do
`personal_account_id`. **Dokumenty zapisane przed aktualizacją nie są przepisywane**: zamówienie,
faktura, dokument oferty czy wpis audytu utworzony wcześniej dla organizacji osobistej nadal
pokazuje ten zastępczy numer tam, gdzie pokazywał go wtedy. Zamówienia, które go zawierają, można
znaleźć zapytaniem
`select id from orders where billing_address->>'taxId' ~ '^[0-9a-f]{32}$'`.

Operator dodający członka bezpośrednio do organizacji osobistej
(`POST /api/v1/admin/organizations/:id/members`) dostaje odmowę
`422 ORGANIZATION_PERSONAL` (token `add_member`, `details.organizationId`,
`organizationName`).

Organizacja osobista jest na stałe związana z klientem, dla którego ją utworzono. Przeniesienie do
niej **każdego innego** klienta jest odrzucane `422 ORGANIZATION_PERSONAL` (token `assign_member`,
`details.organizationId`, `organizationName`) — zarówno z ekranu klienta w panelu administracyjnym
(`POST /api/v1/admin/customers/:id/organization`), jak i przy przeniesieniu członkostwa — także po
usunięciu lub zanonimizowaniu właściciela. Właściciela zawsze można przenieść z powrotem do jego
własnej organizacji. Organizacja osobista utworzona, zanim istniało powiązanie z kontem (bez
`personalAccountId`), odrzuca klienta, dopóki aktywnym członkiem jest w niej inny klient.

Organizacje firmowe (B2B) pozostają bez zmian — reguła
(`PersonalOrganizationPort.assertMembershipAllowed`) odrzuca tylko organizację osobistą.

### Zamiana organizacji osobistej na firmową

Klient, który kupował jako osoba prywatna, a potem założył firmę, może zachować swoją historię:
operator zamienia jego organizację osobistą na firmową **w miejscu**. Klient nie może zrobić tego
sam — żadna trasa storefrontu, klienta ani publiczna nie prowadzi do tej zamiany.

**Kto i gdzie.** Operator z uprawnieniem `organizations:convert-to-company` (*Zamiana organizacji
osobistych na firmowe*) widzi na stronie organizacji osobistej przycisk **Zamień na firmę**; na
organizacji firmowej go nie ma. Ten sam formularz jest dostępny z palety poleceń (⌘K / Ctrl+K,
*Zamień organizację osobistą*) i z menu w nagłówku listy organizacji, pod adresem
`/organizations/convert-to-company`: najpierw wybierasz organizację osobistą (wyszukiwaną po
nazwisku klienta), potem wpisujesz dane firmy.

**Formularz** pyta o nazwę firmy, opcjonalną nazwę prawną, numer podatkowy (spacje i myślniki są
usuwane po wyjściu z pola; od 8 do 32 znaków), adres siedziby, status VAT (domyślnie *Czynny
podatnik VAT*) i *Zweryfikuj numer podatkowy po zamianie* (domyślnie zaznaczone). Weryfikacja
wymaga też uprawnienia `customers:manage`, czyli uprawnienia samej walidacji VAT, więc pole jest
widoczne tylko dla operatora, który je ma; bez niego formularz zamienia organizację bez weryfikacji.
Przez API `validateTaxId: true` bez `customers:manage` powoduje odrzucenie całego żądania `403`.

**Co się zmienia** — w jednej transakcji zapisywanej w dzienniku audytu
(`organization.convert_to_company`):

- Organizacja staje się firmową, z wpisaną nazwą, nazwą prawną, NIP, adresem siedziby i statusem
  VAT. **Jej identyfikator się nie zmienia**, a zamówienia, koszyki, adresy, ceny i kanały
  sprzedaży pozostają przy niej.
- Jej członek zachowuje rolę *Administrator*, więc może teraz zapraszać współpracowników i
  zarządzać rolami; zakładka **Członkowie i role** strony organizacji pokazuje role, a storefront przy
  następnej stronie oferuje członkowi ekrany firmowe.
- **Status jest zachowany** (aktywny klient pozostaje aktywny; zamiana nie wysyła organizacji do
  kolejki moderacji). Jeśli organizacja nigdy nie została zatwierdzona, zostaje oznaczona jako
  zatwierdzona przez operatora, który ją zamienił.
- Powiązanie z kontem klienta jest usuwane, a czas zamiany zapisywany. Jeśli ten członek zostanie
  później odłączony od firmy, dostaje **nową** organizację osobistą; zamieniona firma zachowuje
  swój identyfikator. Ponieważ jedyny członek zamienionej firmy jest jej ostatnim administratorem,
  jego odłączenie wymaga najpierw drugiego administratora — jak w każdej firmie.
- Zwrot zamówienia złożonego **przed** zamianą nadal jest traktowany jako odstąpienie od umowy
  przez konsumenta; zamówienia złożone później należą do firmy.
- Wpis audytu zapisuje, które pola się zmieniły, czy dopisano zatwierdzenie, i zakres unikalności
  NIP — nigdy nazwy, NIP ani adresu.
- Po zatwierdzeniu transakcji raz wysyłane jest zdarzenie `organization.converted_to_company.v1`.

**Weryfikacja NIP.** Gdy pole jest zaznaczone, walidacja VAT uruchamia się **po** zatwierdzeniu
zamiany, tą samą ścieżką co *Zweryfikuj teraz* (Biała lista Ministerstwa Finansów dla polskiego
NIP, VIES dla innego prefiksu UE, w pozostałych przypadkach tylko sprawdzenie formatu). Jej wynik
jest pokazany w potwierdzeniu; awaria rejestru ani negatywny wynik nigdy nie cofają zamiany —
ponów weryfikację w panelu walidacji VAT.

**Odmowy.** Gdy zamiana zostaje odrzucona, nic się nie zmienia:

| Odpowiedź | Kiedy |
| --- | --- |
| `409 ORGANIZATION_TAX_ID_EXISTS` | NIP należy już do innej organizacji tam, gdzie zakres unikalności NIP zabrania go współdzielić (zob. *Zakres unikalności NIP*) |
| `409 ORGANIZATION_CONVERSION_REFUSED` `not_personal` | Organizacja już jest firmowa |
| `409 ORGANIZATION_CONVERSION_REFUSED` `deleted` | Organizacja jest usunięta albo jej klient został zanonimizowany przez proces retencji |
| `409 ORGANIZATION_CONVERSION_REFUSED` `owner_not_administrator` | Członek nie ma roli *Administrator* — to błąd danych do zgłoszenia, a nie błąd operatora |
| `409 ORGANIZATION_CONVERSION_REFUSED` `no_active_administrator` | Organizacja nie ma aktywnego, niezablokowanego *Administratora*: jej członek jest zablokowany albo usunięty. Odblokuj lub przywróć członka, a potem zamień organizację |
| `409 ORGANIZATION_WRITE_CONTENDED` | Równoległa zmiana organizacji (na przykład zmiana zakresu unikalności NIP) trzymała blokadę; spróbuj ponownie |
| `404 NOT_FOUND` | Nieznana albo poza zasięgiem przedstawiciela handlowego |

**Zamiany nie można cofnąć**; nie ma operacji, która zamienia firmę z powrotem na organizację
osobistą.

**Dla kodu serwerowego.** Wpis kontenera `organizationCommandPort`
(`OrganizationCommandPort.convertToCompany(organizationId, input)` w
`@endora-commerce/contracts`) uruchamia to samo polecenie z bieżącym aktorem — na przykład w
imporcie z ERP albo w module nakładki. **Nie sprawdza żadnego uprawnienia i nie uruchamia walidacji
VAT**: bramką jest wywołujący, więc nigdy nie pobieraj go w trasie dostępnej dla klienta.

## Numery podatkowe

### Jak zapisywany jest NIP

NIP jest zapisywany w jednej, kanonicznej postaci: **bez spacji i myślników, wielkimi literami**
(`normalizeTaxId` w `@endora-commerce/contracts`), więc `pl 526-025-09-95` zostaje zapisany jako
`PL5260250995`. Rejestracja, tworzenie w panelu i zamiana normalizują wpisaną wartość, a potem
wymagają **od 8 do 32 znaków**; krótsza albo dłuższa wartość jest odrzucana `400` (więc `--------`
zostaje odrzucone, a nie zapisane jako pusty numer). Kropki i inne znaki interpunkcyjne **nie** są
usuwane — to osobne, szersze czyszczenie wyszukiwania w rejestrze, które nie zmienia tego, co
zostaje zapisane. Ograniczenie bazy danych `organizations_tax_id_normalised` odrzuca każdą inną
postać od każdego zapisującego, w tym od danych testowych, seedów i kodu nakładek.

Organizacja firmowa zawsze ma NIP, a osobista nigdy; ograniczenie `organizations_tax_id_presence`
odrzuca wiersz, który łamie którąkolwiek z tych reguł.

NIP wpisuje się przy tworzeniu (albo zamianie) organizacji. `PATCH /api/v1/admin/organizations/:id`
go nie przyjmuje; błędny NIP poprawia się przyciskiem **Zmień numer podatkowy** (zob. *Korekta NIP*
niżej) — osobną operacją zapisywaną w dzienniku audytu.

### Cyfra kontrolna polskiego NIP-u

Polski NIP ma dziesięć cyfr, a ostatnia jest wyliczana z dziewięciu pozostałych. **Nowy** polski
NIP, którego ostatnia cyfra się nie zgadza, jest odrzucany, zanim cokolwiek zostanie zapisane —
z nazwą pola i zdaniem *Sprawdź numer NIP: ostatnia cyfra się nie zgadza.* NIP jest polski, gdy
zaczyna się od `PL` albo gdy nie ma dwuliterowego prefiksu, a adres rejestrowy jest w Polsce
(przy zamówieniu: adres do faktury). Numer podatkowy innego kraju jest przyjmowany jak dotąd,
także z polskim adresem.

| Gdzie jest wpisywany | Odmowa |
| --- | --- |
| Rejestracja (`POST /api/v1/organizations/register`) | `422 ORGANIZATION_TAX_ID_INVALID`, `details: { field: 'organization.taxId', problem: 'tax_id_checksum' }` |
| *Nowa organizacja* w panelu, `create` z konektora, nowa organizacja płatnika utworzona z *Płatników powiązanych* | `422 ORGANIZATION_TAX_ID_INVALID`, `details: { field: 'taxId', problem: 'tax_id_checksum' }` |
| *Zamiana na firmę* | to samo |
| *Zmień numer podatkowy* | to samo, tylko dla nowej wartości |
| NIP do faktury wpisany przy zamówieniu | `422 ORDER_BILLING_TAX_ID_INVALID`, `details: { field: 'billingTaxId', problem: 'tax_id_checksum' }` |

NIP, który jest już zapisany, nigdy nie jest sprawdzany: organizacja zarejestrowana przed
wprowadzeniem tej kontroli zachowuje swój NIP, *Zmień numer podatkowy* wysłane z zapisaną
wartością (ze spacjami, myślnikami, kropkami lub prefiksem `PL` albo bez nich) niczego nie
zmienia, oddział tworzony pod organizacją nadrzędną może mieć jej zapisany NIP, a domyślny NIP
przy zamówieniu — własny NIP organizacji — jest przyjmowany taki, jaki jest. NIP wskazanego
płatnika też nie jest sprawdzany przy zamówieniu.

Przy rejestracji cyfra jest sprawdzana na podstawie samego wpisanego numeru, zanim NIP zostanie
wyszukany, więc odpowiedź na błędną ostatnią cyfrę jest taka sama bez względu na to, czy jakaś
firma ma już ten numer i czy dołączanie jest włączone. **Kupującemu, który nie może się
zarejestrować, bo zapisany NIP jego firmy ma błędną ostatnią cyfrę**, pomaga operator: poprawia
NIP firmy (zob. *Korekta NIP* niżej) albo zaprasza kupującego do firmy. Formularze sklepu i panelu stosują
tę samą regułę, zanim cokolwiek wyślą, i pokazują zdanie przy polu. Kod serwera bierze regułę z
`@endora-commerce/contracts` (`taxIdProblem`, `polishTaxIdChecksumValid`, `sameTaxId`);
wyszukiwanie w rejestrze używa tej samej funkcji.

Odmowa dotyczy tylko zapisu, który niósł ten NIP: konektor tworzący organizacje po jednym
wywołaniu `create` dostaje ją tylko dla tej organizacji i może ją zgłosić, a resztę przetworzyć
dalej.

### Korekta NIP

NIP błędnie wpisany przy tworzeniu albo oddział, któremu nadano NIP centrali, choć w
rzeczywistości jest osobnym podatnikiem, poprawia się **w miejscu**: organizacja zachowuje
identyfikator, członków, role, zamówienia i historię. Klient nie może zrobić tego sam — żadna trasa
storefrontu, klienta ani publiczna nie prowadzi do tej operacji.

**Kto i gdzie.** Operator z uprawnieniem `organizations:change-tax-id` (*Zmiana numeru podatkowego
organizacji firmowej*) widzi na stronie organizacji firmowej przycisk **Zmień numer podatkowy**; na
organizacji osobistej go nie ma, bo nie ma ona NIP (zamień ją najpierw na firmową). Ten sam
formularz jest dostępny z palety poleceń (⌘K / Ctrl+K, *Zmień numer podatkowy organizacji*), pod
adresem `/organizations/change-tax-id`: najpierw wybierasz organizację firmową, potem poprawiasz
NIP.

**Formularz** zaczyna od zapisanego NIP. Spacje i myślniki są usuwane po wyjściu z pola i, jak przy
tworzeniu, wymagane jest od 8 do 32 znaków. Pole *Zweryfikuj nowy numer podatkowy po zmianie* jest
oferowane (domyślnie zaznaczone) operatorowi, który ma też uprawnienie `customers:manage`, czyli
uprawnienie samej walidacji VAT.

**Co się zmienia** — w jednej transakcji zapisywanej w dzienniku audytu
(`organization.tax_id.change`):

- NIP jest normalizowany i sprawdzany według **obowiązującego zakresu unikalności NIP**, dokładnie
  tak jak przy tworzeniu: w zakresie *Globalny* nie może go mieć żadna inna organizacja, łącznie z
  usuniętymi (soft delete); w zakresie *Jedno drzewo na numer* nie może go mieć żadna organizacja z
  innego drzewa (z tego samego drzewa — może).
- Weryfikacja VAT organizacji zaczyna się od nowa jako **niezweryfikowana** — data, dostawca i wynik
  ostatniej walidacji są czyszczone, bo dotyczyły starego NIP. Status VAT (*Czynny podatnik VAT*,
  *Zwolniony z VAT*, *Odwrotne obciążenie*) zostaje bez zmian.
- **Wystawione już dokumenty nie są przepisywane.** Zamówienie zachowuje NIP nabywcy, z którym je
  złożono; faktury, dokumenty ofert i wcześniejsze wpisy audytu zachowują to, co zawierają.
  Dokumenty wystawione później mają nowy NIP.
- Wpisanie NIP, który jest już zapisany (po normalizacji), niczego nie zmienia, nie zapisuje wpisu
  audytu i nie wysyła zdarzenia; odpowiedź zawiera `changed: false`.
- Wpis audytu zapisuje `changedFields: ['taxId']`, informację o wyzerowaniu weryfikacji VAT
  (`vatStatusReset: true`) i zakres unikalności NIP — nigdy starego ani nowego NIP.
- Po zatwierdzeniu transakcji raz wysyłane jest zdarzenie `organization.tax_id_changed.v1`.

**Weryfikacja nowego NIP.** Gdy pole jest zaznaczone, walidacja VAT uruchamia się **po**
zatwierdzeniu zmiany, tą samą ścieżką co *Zweryfikuj teraz*. Jej wynik jest pokazany w
potwierdzeniu; awaria rejestru ani negatywny wynik nigdy nie cofają zmiany — ponów weryfikację w
panelu walidacji VAT.

**Odmowy.** Gdy korekta zostaje odrzucona, nic się nie zmienia:

| Odpowiedź | Kiedy |
| --- | --- |
| `409 ORGANIZATION_TAX_ID_EXISTS` | NIP należy już do organizacji tam, gdzie zakres unikalności NIP zabrania go współdzielić — także do usuniętej |
| `409 ORGANIZATION_TAX_ID_CHANGE_REFUSED` `not_company` | Organizacja jest osobista (tylko kod serwerowy; panel tego nie oferuje) |
| `409 ORGANIZATION_TAX_ID_CHANGE_REFUSED` `deleted` | Organizacja jest usunięta (tylko kod serwerowy; trasa panelu odpowiada `404`) |
| `409 ORGANIZATION_WRITE_CONTENDED` | Równoległa zmiana organizacji (na przykład zmiana zakresu unikalności NIP) trzymała blokadę; spróbuj ponownie |
| `404 NOT_FOUND` | Nieznana, usunięta albo poza zasięgiem przedstawiciela handlowego |

Gdy dwóch operatorów w tej samej chwili poprawia dwie organizacje na ten sam NIP, rozstrzyga baza
danych: jedna zmiana się udaje, druga dostaje `409 ORGANIZATION_TAX_ID_EXISTS`, nigdy 500.

**Dla kodu serwerowego.** `OrganizationCommandPort.changeTaxId(organizationId, { taxId })` we wpisie
kontenera `organizationCommandPort` uruchamia to samo polecenie z bieżącym aktorem. Tak jak
`convertToCompany`, **nie sprawdza żadnego uprawnienia i nie uruchamia walidacji VAT**: nigdy nie
pobieraj go w trasie dostępnej dla klienta.

### Zakres unikalności NIP

Niektóre firmy rejestrują każdy oddział jako osobną organizację pod centralą, a oddziały prawnie
mają NIP centrali. **Zakres unikalności NIP** rozstrzyga, gdzie ten sam NIP może wystąpić więcej
niż raz:

| Zakres | Na ekranie | Reguła | Egzekwuje |
| --- | --- | --- | --- |
| `global` (domyślny) | *Globalny* — każdy numer podatkowy należy do jednej organizacji | NIP ma co najwyżej jedna organizacja, łącznie z usuniętymi (soft delete) | ograniczenie unikalności `organizations_tax_id_unique` |
| `per-tree-root` | *Jedno drzewo na numer* — centrala i jej oddziały mogą mieć ten sam numer podatkowy; niepowiązane organizacje nie mogą | Organizacje mogą mieć ten sam NIP tylko wtedy, gdy mają ten sam korzeń (centralę na szczycie drzewa, zob. *Hierarchia organizacji*) | odroczone ograniczenie wykluczające `organizations_tax_id_one_tree` na zapisanej kolumnie `organizations.root_id` |

Każda nowa i zaktualizowana instalacja zaczyna w zakresie `global`, czyli z regułą, którą platforma
miała zawsze. Zakres **nie jest ustawieniem**: jest zapisany w wierszu `organization_tax_id_policy`
i zmienia go wyłącznie polecenie `organization.tax_id_scope.set`, zapisywane w dzienniku audytu,
które zmienia wiersz i ograniczenie bazy danych razem, w jednej transakcji. Każdy zapis odczytuje
zakres z bazy danych we własnej transakcji, więc żaden serwer nie działa według nieaktualnego
zakresu.

**Zmiana zakresu.** *Organizacje → Zakres unikalności NIP* (`/organizations/tax-id-scope`; także
*Zakres unikalności NIP* w palecie poleceń, ⌘K / Ctrl+K, i w menu w nagłówku listy organizacji)
pokazuje obowiązujący zakres, czas ostatniej zmiany, znaczenie każdego zakresu i liczbę obecnie
współdzielonych numerów. Wybierz drugi zakres, kliknij **Zastosuj** i potwierdź.

- **Kto.** Uprawnienie `organizations:manage-tax-id-scope` (*Zarządzanie zakresem unikalności
  NIP*), u administratora, którego zasięg obejmuje całą platformę. Przedstawiciel handlowy dostaje
  `403` nawet z tym uprawnieniem, bo zakres dotyczy wszystkich organizacji.
- **Zmiana wstrzymuje zapisy organizacji na kilka sekund.** Na czas budowania nowego ograniczenia
  bierze wyłączną blokadę tabeli `organizations`, czekając na nią najwyżej 5 sekund. Zmiana
  organizacji, która trafi na tę operację — albo inny zapis, który przegra z nią blokadę —
  dostaje odpowiedź `409 ORGANIZATION_WRITE_CONTENDED` (*„W tym samym czasie trwała inna zmiana
  organizacji. Spróbuj ponownie za chwilę.”*); ponowienie się udaje.
- **Na *Jedno drzewo na numer*** można przejść zawsze. Gdy choć jeden NIP jest współdzielony,
  powrót jest możliwy dopiero wtedy, gdy żaden numer nie jest już współdzielony: NIP aktywnej
  organizacji można poprawić przyciskiem **Zmień numer podatkowy**, ale usunięta organizacja
  zachowuje swój, więc NIP współdzielonego z usuniętą organizacją nie da się zwolnić z poziomu
  panelu. Okno potwierdzenia mówi o tym, zanim ją potwierdzisz.
- **Powrót do *Globalny*** jest odrzucany `409 ORGANIZATION_TAX_ID_SCOPE_DUPLICATES`, dopóki
  jakiś NIP ma więcej niż jedna organizacja (`details: { code: 'shared_tax_ids',
  sharedTaxIdCount, examples }`, najwyżej 20 przykładów, każdy z NIP i identyfikatorami
  organizacji). Ekran podaje, ile numerów jest współdzielonych, linkuje organizacje i niczego nie
  zmienia. Organizacja, która ma współdzielony NIP **przez pomyłkę** — w rzeczywistości jest
  osobnym podatnikiem — dostaje własny przyciskiem **Zmień numer podatkowy** (zob. *Korekta NIP*);
  gdy żaden NIP nie jest już współdzielony, powrót się udaje. **Organizacje usunięte (soft delete)
  też się liczą**, więc oddział, który **słusznie** ma NIP centrali, także usunięty, utrzymuje
  instalację w zakresie *Jedno drzewo na numer*.
- **Zastosowanie zakresu, który już obowiązuje,** niczego nie zmienia i nie zapisuje wpisu audytu;
  odtwarza ograniczenie zakresu, jeśli usunięto je ręcznie. Ekran proponuje **Zastosuj ponownie**,
  gdy wykryje, że baza danych nie egzekwuje obowiązującego zakresu, a serwer przy starcie zapisuje
  w logu jeden błąd z nazwą zakresu i znalezionych ograniczeń.
- Wpis audytu zapisuje dwa kody zakresu, przed zmianą i po niej.

**Na co wpływa zakres.**

- **Tworzenie.** Tworzenie w panelu jest odrzucane `409 ORGANIZATION_TAX_ID_EXISTS`, gdy NIP
  istnieje tam, gdzie zakres tego zabrania; rejestracja nie tworzy wtedy organizacji i odpowiada
  tak jak dla każdego NIP-u (zob. *Jedna odpowiedź dla każdego NIP-u*). W `per-tree-root` oznacza to, że nowa
  organizacja **główna** — każda samodzielna rejestracja i utworzenie w panelu bez organizacji
  nadrzędnej — nie może mieć NIP, który ma jakiekolwiek drzewo, a organizacja tworzona w panelu
  **pod** centralą (albo pod którymkolwiek z jej potomków) może mieć NIP tego drzewa. Rejestracja z
  NIP, który ma oddział, też niczego nie tworzy; dołączenie do istniejącej firmy przy rejestracji nie
  jest oferowane.
- **Przenoszenie.** W `per-tree-root` przypisanie, przeniesienie albo odłączenie organizacji, po
  którym jeden NIP znalazłby się w dwóch drzewach, jest odrzucane (zob. *Hierarchia organizacji*).
- **Równoległe zapisy**, które razem złamałyby regułę, rozstrzyga baza danych: jeden się udaje, a
  drugi dostaje ten sam kod 409, który dałoby sprawdzenie — nigdy 500.

### Wyszukiwanie po NIP

Pole wyszukiwania na liście organizacji w panelu (`q`) i wyszukiwanie globalne (⌘K) dopasowują NIP
tak samo jak nazwę. Zapytanie jest normalizowane tak jak zapisana wartość, więc `pl 526-025`
znajduje `PL526025…`. Organizacja osobista nie ma NIP i nigdy nie zostanie po nim znaleziona — ani
po swoim dawnym zastępczym numerze.

### Wyszukiwanie organizacji po NIP (kod serwerowy)

`organizationDetailsPort` (`OrganizationDetailsPort` w `@endora-commerce/contracts`) poprawnie
odpowiada na pytanie „która organizacja ma ten NIP?” w obu zakresach. Obie funkcje najpierw
normalizują wejście.

- `findByTaxId(taxId, { includeDeleted? })` — każda organizacja z tym NIP, **najpierw korzeń
  drzewa**, potem według głębokości, czasu utworzenia i identyfikatora. Organizacje usunięte tylko z
  `includeDeleted: true`. Brak dopasowania to `[]`.
- `resolveByTaxId(taxId)` — `{ kind: 'none' }` albo `{ kind: 'one', organization }` wskazujące
  korzeń (a gdy korzeń jest usunięty — najstarsze żywe dopasowanie), albo
  `{ kind: 'ambiguous', organizations }`, na które nie pozwala ograniczenie żadnego z zakresów i
  które istnieje z myślą o przyszłych zakresach.

Rejestracja, tworzenie w panelu oraz seed i reset danych demonstracyjnych korzystają z tych dwóch
funkcji zamiast odpytywać kolumnę — integracje powinny robić tak samo.

## Role

Każda organizacja ma role, a każdy członek ma dokładnie jedną z nich. Rola to
zestaw **uprawnień organizacji** — działań kupującego, takich jak *tworzenie
koszyków* czy *akceptowanie koszyków* — z których każde deklaruje moduł, którego
działanie ono chroni, w swoim manifeście (`organizationPermissions`). Uprawnienia
organizacji to inny słownik niż uprawnienia operatora z `/admin-roles`
(`<moduł>.<działanie>` wobec `<obszar>:<działanie>`) i te dwa słowniki nigdy się
nie mieszają.

- **Administrator** — rola predefiniowana. Ma wszystkie uprawnienia wszystkich
  włączonych modułów, także uprawnienia dodane później, i jako jedyna może
  zarządzać członkami, zaproszeniami i rolami. Nie można jej edytować ani usunąć.
- **Członek** — rola predefiniowana. Domyślna rola nowego członka. Jej
  uprawnienia można zmieniać, ale nie można jej przemianować ani usunąć.
  Uprawnienie, które moduł deklaruje jako *domyślne dla członka*, rola Członek
  ma od chwili, gdy ten moduł zostanie po raz pierwszy zaoferowany organizacji;
  gdy administrator zapisze rolę Członek bez niego, nie zostanie ono nadane
  ponownie.
- **Role własne** — do 50 w organizacji, każda z nazwą niepowtarzalną w obrębie
  organizacji (nigdy równą nazwie roli predefiniowanej w żadnym języku
  włączonym na ekranie Języki, w tłumaczeniu z ekranu Tłumaczenia) i
  opcjonalnym opisem. Nazwy są porównywane w jednej postaci: znaki
  zgodności, takie jak litery pełnej szerokości i ligatury, liczą się jak
  zwykłe litery, niewidoczne znaki formatujące są pomijane, kilka spacji z
  rzędu liczy się jak jedna, a wielkość liter nie ma znaczenia. Litery z
  różnych alfabetów pozostają różne, podobnie jak `ß` i `ss`. Nazwa złożona
  wyłącznie z niewidocznych znaków jest odrzucana jak pusta. Nazwa jest
  sprawdzana przy tworzeniu roli i przy zmianie nazwy; rola zapisana z
  niezmienioną nazwą zachowuje ją. Dwie role, które przed aktualizacją
  wprowadzającą to porównanie miały już taką samą nazwę w tej postaci,
  zostają obie (późniejsza jest oznaczona `name_collision_kept`), dopóki
  jedna z nich nie zmieni nazwy. Scalanie organizacji dopasowuje role po
  nazwie, pomijając tylko wielkość liter i otaczające spacje, więc dwie role,
  które jedynie wyglądają podobnie, pozostają dwiema rolami, każda z własnymi
  uprawnieniami.

Obie role predefiniowane powstają razem z organizacją, niezależnie od tego,
która ścieżka ją tworzy (wyzwalacz w bazie danych). Organizacja osobista (B2C)
także ma obie role, ale nie ma zarządzania rolami: jej jedyny członek jest jej
Administratorem.

Uprawnienia modułu, który jest wyłączony, nie ma nikt i nie pokazuje go edytor;
rola, która je nadawała, zachowuje to nadanie, więc ponowne włączenie modułu je
przywraca. Zmiany ról obowiązują od następnego żądania: każdy proces przechowuje
role organizacji w pamięci najwyżej 30 sekund i usuwa wpis, gdy tylko którykolwiek
proces ogłosi zmianę.

Każda zmiana roli to Komenda — `organization_role.create`,
`organization_role.update`, `organization_role.delete` — audytowana na
organizacji, ze wskazaniem członka lub operatora, który jej dokonał, oraz z
identyfikatorem, rodzajem i posortowaną listą uprawnień roli przed zmianą i po
niej, a przy edycji — z nazwami tego, co się zmieniło (`changedFields`: `name`,
`description`, `permissions`). Nazwa i opis roli niestandardowej nigdy nie są
zapisywane. Zapisanie roli bez zmian niczego nie rejestruje.

| Metoda + ścieżka | Kto | Cel |
| --- | --- | --- |
| `GET /api/v1/organizations/mine/roles` | administrator organizacji | Wszystkie role z liczbą członków i oczekujących zaproszeń (oczekujące: nieprzyjęte, nieanulowane i niewygasłe) |
| `GET /api/v1/organizations/mine/roles/:id` | administrator organizacji | Jedna rola |
| `POST /api/v1/organizations/mine/roles` | administrator organizacji | Utworzenie roli własnej (`{ name, description?, permissions }`) |
| `PATCH /api/v1/organizations/mine/roles/:id` | administrator organizacji | Edycja roli (`{ expectedVersion, name?, description?, permissions? }`) |
| `DELETE /api/v1/organizations/mine/roles/:id` | administrator organizacji | Usunięcie roli własnej (`{ expectedVersion, replacementRoleId? }`) |
| `GET /api/v1/organizations/mine/permission-catalogue` | administrator organizacji | Dostępne uprawnienia pogrupowane według modułów, w języku żądania |
| `GET /api/v1/organizations/mine/role` | klient | Własna rola członka i to, na co pozwala |
| `GET /api/v1/admin/organizations/:id/roles` | admin (`organizations:read-roles` lub `organizations:manage-roles`) | Jak lista w sklepie |
| `GET /api/v1/admin/organizations/:id/permission-catalogue` | admin (`organizations:read-roles` lub `organizations:manage-roles`) | Jak katalog w sklepie |
| `POST /api/v1/admin/organizations/:id/roles` | admin (`organizations:manage-roles`) | Utworzenie roli własnej |
| `PATCH /api/v1/admin/organizations/:id/roles/:roleId` | admin (`organizations:manage-roles`) | Edycja roli |
| `DELETE /api/v1/admin/organizations/:id/roles/:roleId` | admin (`organizations:manage-roles`) | Usunięcie roli własnej |

Każde ciało żądania jest ścisłe: ciało, które wciąż wysyła dawne pole `role`, jest
odrzucane z `400 VALIDATION_FAILED`. Rola innej organizacji oraz każda ścieżka ról
organizacji osobistej odpowiada `404`. Odmowy to
`409 ORGANIZATION_ROLE_NAME_TAKEN`, `409 ORGANIZATION_ROLE_STALE` (rola zmieniła
się od chwili odczytu), `422 ORGANIZATION_ROLE_LIMIT_REACHED`,
`409 ORGANIZATION_ROLE_PROTECTED`, `422 ORGANIZATION_ROLE_REPLACEMENT_REQUIRED`
i `422 ORGANIZATION_PERMISSION_UNKNOWN`. Działanie kupującego odrzucone z powodu
braku uprawnienia odpowiada `403 ORGANIZATION_PERMISSION_REQUIRED`, z kodem
uprawnienia i jego etykietą w `details`.

Inne moduły pytają, czy członek może coś zrobić, przez
`organizationPermissionPort` (`can`, `assert`, `isAdministrator`, `effective`,
`rolesHolding`) i chronią swoje ścieżki funkcją `organizationPermissionPreHandler`
z `@endora-commerce/contracts`. `organizationRoleReadPort.predefinedRoleId` podaje
identyfikator roli Administrator lub Członek organizacji.

### Role w storefroncie

Administratorzy organizacji zarządzają rolami w obszarze konta. To, co widzi każdy członek, zależy
od jego roli i od rodzaju organizacji:

- **Nawigacja konta.** *Członkowie* i *Role* są widoczne dla członków z rolą *Administrator*;
  *Koszyki do akceptacji* — dla członków, których rola ma uprawnienie *Akceptowanie i odrzucanie
  koszyków współpracowników* (`carts.approve`), z liczbą oczekujących koszyków. Członek
  organizacji osobistej (B2C) nie widzi żadnej z tych trzech pozycji, choć ma rolę
  *Administrator*, a te strony odsyłają go do `/account`. Organizacja osobista nie jest firmą,
  więc taki członek nie widzi też pozycji *Organizacja* ani *Adresy organizacji*: `/organization`
  odsyła go do `/account`, a `/organization/addresses` do jego własnej książki adresowej,
  `/addresses`, na której adresy organizacji nadal są widoczne obok jego własnych. Profil nie ma
  dla niego wiersza *Organizacja*, a pole NIP w danych firmy do rozliczenia przy składaniu
  zamówienia jest puste, bo organizacja osobista nie ma NIP. Każdy inny, kto otworzy taką stronę,
  dowiaduje się, kto może z niej korzystać — na przykład *„Rolami mogą zarządzać tylko
  administratorzy organizacji.”*
- **Role** (`/organization/roles`) to lista wszystkich ról z rodzajem (*Wbudowana* albo
  *Własna*), liczbą członków, oczekujących zaproszeń i uprawnieniami, oraz przycisk **Nowa
  rola**. Każda rola otwiera się na własnej stronie (`/organization/roles/<id>`): *Administrator*
  jest pokazany jako rola ze wszystkimi uprawnieniami i nie można go zmienić; *Członek* zachowuje
  nazwę i przyjmuje tylko zmiany uprawnień; rolę własną można przemianować, opisać, edytować i
  usunąć. Usunięcie roli, którą mają członkowie lub oczekujące zaproszenia, wymaga wskazania
  roli, do której zostaną przeniesieni; usunięcia nie można cofnąć.
- **Nowa rola zaczyna bez żadnych uprawnień.** Strona tworzenia (`/organization/roles/new`)
  otwiera się z odznaczonymi wszystkimi uprawnieniami i nie proponuje „skopiuj z innej roli”;
  rola utworzona bez zaznaczeń na nic nie pozwala. Uprawnienia są pogrupowane według modułów, z
  etykietą i opisem w języku strony, a przy *Zakupie jednym kliknięciem* widnieje uwaga, że działa
  on tylko razem z uprawnieniem *Składanie zamówień bez akceptacji*.
- **Dwóch administratorów edytuje tę samą rolę.** Drugi zapis jest odrzucany; strona zachowuje
  wpisane dane i proponuje wczytanie aktualnego stanu roli.
- **Członkowie** (`/organization/members`) pokazuje rolę każdego członka jako listę wyboru ról
  organizacji, a formularz zaproszenia wskazuje rolę nowego członka, z domyślnie wybraną rolą
  *Członek*.
- **Strona konta** pokazuje członkowi jego rolę w podsumowaniu profilu. Obok niej odnośnik *Na
  co pozwala Twoja rola* otwiera okno dialogowe ze zrozumiałą listą tego, na co rola pozwala,
  przetłumaczoną przez API; rola, która na nic nie pozwala, mówi o tym wprost. Członek
  organizacji osobistej nie widzi ani roli, ani listy.

### Role w panelu administracyjnym

Ekran szczegółów organizacji ma sekcję **Role**, na zakładce **Członkowie i role**. Widzi ją operator z uprawnieniem
`organizations:read-roles` lub `organizations:manage-roles`, i nigdy dla organizacji osobistej.
Z uprawnieniem do odczytu sekcja jest tylko do odczytu; z `organizations:manage-roles` operator
tworzy, edytuje i usuwa role według tych samych reguł co w storefroncie — formularz tworzenia
również otwiera się z odznaczonymi wszystkimi uprawnieniami, a rolę, którą ktoś ma, można usunąć
tylko ze wskazaniem roli zastępczej. Sekcja *Członkowie* na tym samym ekranie wymienia każdego
członka z jego rolą. Operatorowi z `customers:manage` oferuje **Dodaj członka** — okno, w którym
wybiera się wysłanie zaproszenia albo utworzenie konta od razu, i tylko ta druga droga pyta o imię,
nazwisko, hasło tymczasowe i pola niestandardowe członka — a przy każdym członku **Edytuj**, okno
z profilem i rolą zapisywanymi razem, oraz **Usuń**, które przed wykonaniem prosi o potwierdzenie.
Ostatniego administratora nie można tam ani usunąć, ani pozbawić roli, a organizacja osobista nie
oferuje *Dodaj członka*. Zakładka prowadzi do historii organizacji w dzienniku audytu, gdzie
zapisana jest każda zmiana roli.

### Członkowie, zaproszenia i sesja

Rola członka jest wskazywana przez swój identyfikator wszędzie, gdzie żądanie ją
podaje, i pokazywana jako `organizationRole: { id, name, kind }` wszędzie, gdzie
odpowiedź ją pokazuje — w odpowiedzi logowania, `GET /api/v1/me`,
`GET /api/v1/me/customer`, przyjęciu zaproszenia, listach członków i zaproszeń,
liście członków w panelu operatora i odpowiedzi rozpoczęcia impersonacji. `name`
roli predefiniowanej jest tłumaczone na język odpowiedzi; rola własna ma swoją
nazwę. Widoki sesji (logowanie, `GET /api/v1/me`, `GET /api/v1/me/customer`,
przyjęcie zaproszenia) zawierają też `permissions` — kody uprawnień, które członek
faktycznie ma — aby sklep mógł ukryć to, czego członek nie może zrobić. Żadne
żądanie ani odpowiedź nie zawiera już dawnego pola `role`
(`organization_admin` / `regular_user`).

- **Zastrzeżone dla Administratora.** Zarządzanie członkami (lista, zmiana ról,
  usuwanie), zaproszeniami i rolami oraz ustawianie zasad uwierzytelniania
  dwuskładnikowego organizacji są zastrzeżone dla roli Administrator. Rola
  własna mająca wszystkie uprawnienia wciąż otrzymuje odmowę.
- **Ostatni administrator.** Przeniesienie ostatniego aktywnego Administratora do
  innej roli jest odrzucane z `409 CANNOT_DEMOTE_LAST_ADMIN`, jego usunięcie
  z `409 CANNOT_REMOVE_LAST_ADMIN`, a unieważnienie jedynego oczekującego
  zaproszenia z rolą Administrator w organizacji bez aktywnego Administratora
  z `409 CANNOT_REVOKE_LAST_ADMIN_INVITE`; wygasłe zaproszenie nie jest
  oczekujące. Zablokowani administratorzy się nie
  liczą.
- **Zaproszenia.** Zaproszenie wskazuje rolę organizacji — rolę Członek, gdy
  żądanie nie wskazuje żadnej; rola innej organizacji daje `404`. E-mail
  z zaproszeniem pokazuje etykietę roli w języku e-maila — domyślnym języku
  jego kanału sprzedaży, o ile jego język główny jest włączony na
  ekranie Języki, a w przeciwnym razie po angielsku (rola własna — swoją
  nazwę). Lista oczekujących pomija zaproszenia przyjęte, unieważnione
  i wygasłe.
- **Zaproszenia na adres, który jest już w użyciu.** Adres należący do członka
  tej organizacji jest odrzucany `409 EMAIL_ALREADY_IN_ORGANIZATION`, jak
  dotąd: administrator i tak widzi tego członka na liście członków. Każdy inny
  adres dostaje `201` z identyfikatorem i terminem ważności zaproszenia oraz
  zwykłe zaproszenie, także adres należący już do konta **innej** organizacji:
  storefront odczytuje konta tylko w obrębie zapraszającej organizacji, więc
  nie odróżni takiego adresu od nowego. Przyjęcie takiego zaproszenia jest
  odrzucane `409 EMAIL_ALREADY_REGISTERED`, bo konto należy do jednej
  organizacji. Operator zapraszający z panelu administracyjnego nadal dostaje
  tam `409 EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION`.
- **Limit zaproszeń.** Organizacja tworzy w storefroncie najwyżej 30 zaproszeń
  na godzinę; 31. dostaje platformowe `429 RATE_LIMITED` z nagłówkiem
  `Retry-After`. Licznik jest przechowywany w Redis, jeden na organizację, więc
  wszystkie procesy API wdrożenia korzystają z tej samej puli 30 zaproszeń.
  Dopóki Redis nie odpowiada, zaproszenie jest odrzucane tym samym
  `429 RATE_LIMITED` z `Retry-After: 5` i nic nie zostaje wysłane.
- **Adresy.** Tworzenie, edycja i usuwanie wspólnych adresów organizacji wymaga
  uprawnienia `addresses.manage` (deklarowanego przez `addresses`, domyślnie
  w roli Członek); ich odczyt — nie.
- **Organizacje osobiste.** Jedyny członek organizacji osobistej ma jej rolę
  Administrator. Trasy członków i zaproszeń odpowiadają mu jak każdemu
  administratorowi (lista członków zawiera tylko jego, lista zaproszeń jest
  pusta); zaproszenie jest odrzucane z `422 ORGANIZATION_PERSONAL` (token
  `invite`, `details.organizationId`), bo organizacja jest osobista, zanim rola
  zostanie sprawdzona. Sklep ukrywa tam ekrany
  organizacji na podstawie `organization.isPersonal`, nigdy roli.
- **Logowanie i koszyk gościa.** Gdy loguje się członek, którego rola nie ma
  uprawnienia *Tworzenie i edycja koszyków*, jego koszyk gościa nie jest łączony:
  logowanie odpowiada `basketMerge.outcome = 'noop'` i zachowuje ciasteczko
  `b2b_cart_anon`, więc koszyk gościa wciąż istnieje.

Przypisanie roli, usunięcie członka i awaryjne nadanie roli Administrator
uruchamiają polecenia `customer_account.change_role` /
`customer_account.remove_member` modułu `customer_accounts`; utworzenie
i unieważnienie zaproszenia — `organization_invitation.create` /
`organization_invitation.revoke`. Każde jest audytowane względem organizacji,
z członkiem lub operatorem, który działał.

### Co logowanie robi dla innych modułów {#sign-in-steps}

Po utworzeniu sesji klienta `organizations` wykonuje kroki zarejestrowane przez
inne moduły: `carts` łączy koszyk gościa, a `comparisons` przejmuje porównanie
gościa. Te same kroki są wykonywane po logowaniu hasłem, po drugim kroku
logowania, po logowaniu przez Google lub Microsoft oraz po rejestracji klienta
prywatnego, która od razu go loguje. Moduł, który sam tworzy sesję klienta, musi
wywołać `customerSignInCompletionPort`.

Moduł dodaje własny krok w porcie `customerSignInStepRegistry`:

```ts
ctx.onBoot(() =>
  lazyPort<CustomerSignInStepRegistryPort>(ctx, 'customerSignInStepRegistry').register({
    code: 'my_module.greet', // <identyfikator modułu>.<snake_case>, niepowtarzalny
    contributorModuleId: 'my_module',
    run: async ({ customerAccountId, organizationId, cookies, salesChannelId }) => {
      /* … */
    },
  }),
);
```

- Kroki są wykonywane jeden po drugim, w kolejności kodów, przed odpowiedzią na
  logowanie. Nie ma limitu czasu, więc wolny krok opóźnia logowanie.
- Krok wyłączonego modułu jest pomijany; sprawdza się to przy każdym logowaniu.
- Krok zakończony błędem trafia do dziennika jako `customer_sign_in_step_failed`
  razem ze swoim kodem. Logowanie i pozostałe kroki są kontynuowane.
- `salesChannelId` jest ustawione, gdy logowanie wskazuje swój kanał (Google i
  Microsoft); w pozostałych przypadkach ma wartość `null` i obowiązuje kanał
  żądania.

Odpowiedź na logowanie podaje wynik łączenia koszyka w polu `basketMerge`
(`outcome` i `destinationCartId`). Do wersji 0.116.0 pole nazywało się
`cartMerge`; nie jest już wypełniane.

Hook `organizationsLoginHook` dostarczany przez kompozycję jest przestarzały.
Nadal jest wykonywany, przed krokami, a połączony przez niego koszyk nie jest
łączony ponownie.

## Ekran organizacji

Ekran organizacji (`/organizations/:id`) to jedna karta z zakładkami. Pasek adresu zapamiętuje
otwartą zakładkę (`?tab=members`, `commerce`, `tax`, `sales`, `history`), więc link może otworzyć ją od razu.

| Zakładka | Co zawiera |
| --- | --- |
| **Przegląd** | Moderację (status i dozwolone dla niego działania), dodawane pod nią panele innych modułów, adres rejestrowy, adresy używane przy zamawianiu (zobacz *Edycja adresów w panelu administracyjnym* w dokumentacji adresów), hierarchię, pola własne |
| **Członkowie i role** | Członków, **Dodaj członka** i role |
| **Handel** | Kanały sprzedaży, e-maile z potwierdzeniem zamówienia, ograniczenia, strategię realizacji, obowiązujące cenniki oraz panele dodawane przez inne moduły (tryb wyświetlania cen, domyślne ustawienia zamówień, płatników, negocjację cen) |
| **Podatki** | Numer podatkowy i status VAT z **Zmień numer podatkowy**, **Zmień status VAT…** albo, dla organizacji osobistej, **Zamień na firmę**; dalej weryfikację VAT |
| **Sprzedaż** | Opiekunów handlowych (z `organizations:assign-sales-rep`), a po nich panele dodawane przez inne moduły o sprzedaży tej organizacji (szanse sprzedaży CRM, projekty). Widoczna tylko wtedy, gdy jest w niej któraś z tych części |
| **Historia** | Co zmieniono, kto i kiedy, z wartościami przed zmianą i po niej (zob. *Historia zmian* niżej) |

Zakładka Handel jest długa, więc jej sekcje są zwijane: każda pokazuje nagłówek i jednozdaniowy
opis, a rozwija się po kliknięciu nagłówka; **Kanały sprzedaży** są od początku rozwinięte.
Zwinięta sekcja zachowuje to, co w niej wpisano, pokazuje **Niezapisane zmiany**, dopóki ma
zmianę niewysłaną przez **Zapisz**, i sama się rozwija, gdy zapis odrzuci któreś z jej pól albo
list, lub gdy zaczyna pokazywać błąd albo ostrzeżenie (na przykład przekroczony limit kredytowy),
a potem zostaje rozwinięta, dopóki to poprawiasz. Jeśli zwiniesz ją ponownie, gdy ostrzeżenie
nadal jest widoczne, zostaje zwinięta. Panele dodawane przez inne moduły zwijają się tak samo jak własne sekcje zakładki.

Dla autorów modułów: panel w zwijanej sekcji zgłasza niezapisane zmiany od wewnątrz własnej
`EditorSection`. `useSaveParticipant` robi to, gdy jest wywołany w komponencie wewnątrz sekcji;
panel, który wywołuje go nad swoją sekcją, renderuje w niej `<EditorSectionWork dirty invalid>`
na podstawie stanu uczestnika. Treść, która ma rozwinąć zwiniętą sekcję bez przerywania czytnika
ekranu, jak zrobiłby to `role="alert"`, nosi atrybut `data-section-attention`. Pełny kontrakt
opisuje README pakietu `admin-kit`, sekcja *Folding sections*.

Dla autorów modułów: panele zakładki Handel to strefa panelu administracyjnego
`organization.detail.after`, a zakładki Sprzedaż — `organization.detail.sales`, która przekazuje
wkładowi `{ organizationId }` i żadnej sesji zapisu — zakładka Sprzedaż nie należy do jednego
przycisku Zapisz tego ekranu. Wkłady do `organization.detail.after` działają bez zmian.

Zakładka Przegląd ma własną strefę, `organization.detail.overview`, bezpośrednio pod panelem
moderacji, gdy organizacja czeka na weryfikację, jest zablokowana albo została odrzucona, więc
najpierw widać decyzję do podjęcia albo jej powód. Dla aktywnej organizacji strefa otwiera
zakładkę, a sekcja moderacji ją zamyka, więc zakładka zaczyna się od tego, czego potrzebują osoby
sprzedające tej organizacji. O miejscu decyduje status, z jakim
otwarto stronę: **Zatwierdź** zostawia sekcję tam, gdzie jest. Strefa przekazuje wkładowi `{ organizationId, saveSession, status }`: `status` to bieżący
status organizacji, więc panel może pokazywać się tylko wtedy, gdy organizacja ma status
`pending_verification`, a po decyzji moderacyjnej otrzymuje nowy status. Panel, który coś edytuje,
dołącza przez `saveSession` do jednego przycisku Zapisz ekranu, a jego niezapisane zmiany oznaczają
zakładkę Przegląd. Bez żadnego wkładu zakładka wygląda tak samo jak bez tej strefy.

Inne moduły mogą też dodawać do tego ekranu całe karty, po **Historii**, przez strefę zakładek
rekordu `organization.detail.tabs`, która przekazuje wkładowi `{ organizationId, saveSession }`:
dodana karta albo od razu zapisuje własne dane, albo dołącza do jednego przycisku Zapisz ekranu.
Ten moduł nie wymienia żadnego wkładu. Jak to zrobić, wyjaśnia przewodnik *Zakładki rekordów w panelu* w części Architektura tej dokumentacji.

Przełączenie zakładki zachowuje każdą niezapisaną zmianę. Zakładka z niezapisanymi zmianami ma
kropkę, a czytnik ekranu słyszy przy jej nazwie „niezapisane zmiany”.

**Moderacja** oferuje tylko działania dozwolone dla statusu: **Zatwierdź** i **Odrzuć** dla
organizacji oczekującej na weryfikację, **Zablokuj** dla aktywnej, **Odblokuj** dla zablokowanej i
żadnego dla odrzuconej. Oczekująca organizacja, której dane w rejestrze różnią się od podanych,
pokazuje komunikat; **Otwórz weryfikację VAT** otwiera zakładkę Podatki przy weryfikacji VAT.

### Historia zmian {#change-history}

Zakładka **Historia** pokazuje, co zrobiono z organizacją, od najnowszych: działanie, kto je
wykonał i kiedy. Historia sięga 499 wpisów wstecz; jeśli są wcześniejsze, zakładka o tym mówi.

Wartość przed zmianą i po niej pokazuje dla tych pól: nazwa, numer podatkowy, status VAT,
strategia realizacji z kolejnością magazynów oraz pola własne. Dotyczy to każdego zapisu, także wykonanego przez integrację albo przez kupującego. Inne zmiany są tylko nazwane:

- nazwa prawna, adres rejestrowy, grupa klientów i odbiorcy potwierdzeń zamówień — tylko nazwa pola;
  adresów odbiorców historia w ogóle nie przechowuje;
- pole własne typu *page builder* — tylko nazwa pola;
- zmiana zapisana przed wersją 0.118.0 podaje nazwy zmienionych pól, bez ich wartości;
- utworzenie organizacji nie pokazuje wartości: są na stronie, dopóki ktoś ich nie zmieni.

Tekst dłuższy niż 500 znaków jest zapisywany w skróconej postaci, a lista do 50 pozycji; zakładka
podaje wtedy *(skrócone)*. Jeśli dwie wartości różnią się dopiero dalej, pole jest tylko nazwane.

Pola własne wymagają `custom_fields:read`. Bez tego uprawnienia historia nie pokazuje ani ich
wartości, ani nazw. Wartości nigdy nie trafiają do dziennika audytu platformy, jego eksportu ani do
webhooków: są wierszami `organization_value_changes`, które czyta tylko ta historia.

Historia firmy przechowuje wartości jej pól własnych, więc nie wpisuj w nie danych osobowych.

Wiersze są przechowywane tak długo jak wpisy audytu organizacji, których platforma nie usuwa.
**Anonimizacja organizacji klienta prywatnego usuwa jej wiersze** w tej samej transakcji. Tak samo
działa zamiana na firmę: historia podaje wtedy, że organizację zamieniono i kiedy, i nie zawiera
niczego o osobie prywatnej. Przy scaleniu to, co przejmuje pozostająca organizacja, jest jej
własnym wierszem; scalona zachowuje swoje wiersze, a jej zarchiwizowana strona pokazuje historię
tylko do odczytu.

## Jeden przycisk Zapisz na ekranie organizacji

Ekran organizacji (`/organizations/:id`) ma **jeden przycisk Zapisz**, w nagłówku strony. Obejmuje
każde ustawienie na ekranie, które się edytuje, a nie wykonuje:

- własne ustawienia organizacji — adresy e-mail potwierdzeń zamówień (w sekcji **Kontakt
  i powiadomienia**), strategię realizacji, ograniczenia (dozwolone metody płatności, metody dostawy
  i magazyny) oraz pola niestandardowe. Nie zapisują się już przy zmianie, przy opuszczeniu pola ani
  własnym przyciskiem;
- panele dodawane przez inne moduły, każdy, gdy jego moduł jest włączony: **domyślne ustawienia
  zamówień** (Szybkie zamówienia), **tryb prezentacji ceny** (Cenniki) i **negocjację cen** w
  zapytaniach ofertowych (Zapytania ofertowe).

Zapisz pokazuje „Zapisz”, gdy nie ma nic do zapisania, i „Zapisz 3 zmiany”, gdy jest, licząc razem
własne zmiany organizacji i zmiany paneli.

- **Najpierw wszystko jest sprawdzane.** Jeśli którakolwiek część zostanie odrzucona, nic nie jest
  zapisywane, a wszystkie zmiany zostają; podsumowanie nad sekcjami wymienia każdą część z jej
  problemami, z przyciskiem **Pokaż**, który do niej przechodzi.
- **Najpierw zapisywana jest organizacja**, jedną zmianą zawierającą tylko to, co zmieniono — a zaraz
  po niej ograniczenia, jeśli się zmieniły. Potem panele, jeden po drugim.
- **Jeśli ktoś inny zmienił organizację od chwili otwarcia ekranu**, nic nie jest zapisywane: ekran
  wczytuje aktualne wartości, odrzuca wszystkie niezapisane zmiany na stronie i o tym informuje.
  Żaden panel nie jest zapisywany.
- **Jeśli organizacja zostanie zapisana, a panel nie**, podsumowanie mówi, co zapisano, a czego nie
  („Zapisano: Organizacja. Nie zapisano: Domyślne ustawienia zamówień — *powód*”). Panel, którego nie
  zapisano, zachowuje zmiany, a kolejne Zapisz zapisuje tylko to, co nadal czeka.
- **Moduł wyłączony**, gdy jego panel ma niezapisane zmiany: panel znika, jego zmiany są odrzucane, a
  ekran o tym informuje.
- **Opuszczenie strony** — link w inne miejsce panelu albo zamknięcie lub odświeżenie karty
  przeglądarki — z niezapisanymi zmianami wymaga potwierdzenia.

Bez `customers:manage` własne ustawienia organizacji są tylko do odczytu, a ekran pokazuje Zapisz
tylko wtedy, gdy któryś z paneli możesz zmienić.

**Co działa od razu.** Działania na organizacji nie są częścią zapisu. Są zapisywane w chwili użycia
i nie ruszają niezapisanych zmian. Każda taka sekcja ma etykietę **Działa od razu**: zapraszanie i
bezpośrednie dodawanie członków, lista członków, hierarchia, moderacja (zatwierdzenie, odrzucenie,
blokada, odblokowanie), walidacja VAT, kanały sprzedaży, role i opiekunowie handlowi.

**Status i status VAT.** Każdy z nich zmienia się w jednym miejscu i żaden nie jest częścią zapisu:

- **Status** organizacji (oczekuje na weryfikację, aktywna, zablokowana, odrzucona) jest zmieniany
  wyłącznie w sekcji **Moderacja**, przez zatwierdzenie, odrzucenie, blokadę lub odblokowanie;
  nagłówek strony pokazuje go tylko do odczytu. Te działania sprawdzają, jaka zmiana jest dozwolona z bieżącego statusu, zapisują
  daty i powód oraz powiadamiają klienta. Są dostępne tylko z `customers:manage`; bez niego sekcja
  pokazuje jedynie status i powód.
- **Status VAT** (czynny podatnik VAT, zwolniony z VAT, odwrotne obciążenie) jest pokazywany w nagłówku
  strony, po numerze podatkowym. U osoby prywatnej zamiast *Czynny podatnik VAT* widać *Naliczany VAT*. Aby go zmienić, użyj **Zmień status VAT…** na zakładce **Podatki**, obok
  **Zmień numer podatkowy**. Wymaga `customers:manage`, działa od razu i jest zapisywany w dzienniku
  audytu. Status VAT decyduje o podatku w każdym zamówieniu, które organizacja złoży od tej chwili;
  wystawione już zamówienia, faktury i dokumenty ofert zachowują swój. Weryfikacja numeru
  podatkowego nie zmienia statusu VAT.

## Prośby o dołączenie {#join-requests}

Gdy ustawienie `organizations.registration.conflict_policy` ma wartość `join_request`, osoba
rejestrująca się z NIP-em istniejącej firmy nie dostaje odmowy. Zamiast tego dostaje konto w
organizacji prywatnej i **prośbę o dołączenie** do tej firmy. W zależności od
`organizations.join_requests.decided_by` i stanu firmy decydują Administratorzy firmy w sklepie
albo operator w kolejce. Zatwierdzenie przenosi konto do firmy albo do oddziału, który może
wybrać decydujący, przez `customer_account.organization.change` z `membershipPort` z
`source: 'join_request'`. Prośba jest rekordem firmy docelowej (`@OrgScoped` na
`organization_id`). Scalenie organizacji przenosi otwarte prośby scalanej organizacji do tej,
która zostaje, i kieruje je ponownie.

Ustawienia, obie strony procesu, zatwierdzanie do oddziału, kolejkę operatora, powiadomienia,
punkt polityki, hooki i ścieżki API opisuje
[przewodnik po prośbach o dołączenie](./organization-join-requests.md).

## Scalanie zduplikowanych organizacji {#merging-duplicate-organizations}

**Scalenie** oznacza, że dwie organizacje od początku były jedną: duplikat (organizacja
*scalana*) zostaje zarchiwizowany ze wskazaniem organizacji, która zostaje (organizacji
*docelowej*), a wszystko, co należało do duplikatu, przechodzi do organizacji docelowej.
Scalenie działa **tylko w przód** — nie można go cofnąć, a dla żadnego polecenia scalania nie
jest dostępne cofnięcie przez Command Bus.

Mechanizm scalania należy do platformy, a ten moduł obsługuje w nim typ rekordu
`organization`. Każdy inny moduł przenosi własne rekordy wskazujące na duplikat, we własnym
kroku i własnymi audytowanymi poleceniami. Dopóki każdy moduł z takim odwołaniem nie zadeklaruje,
co dzieje się z jego rekordami, podgląd działa, a rozpoczęcie scalania jest odrzucane kodem
`409 RECORD_MERGE_PARTICIPATION_INCOMPLETE` z listą modułów w `details.modules` i każdym
niezadeklarowanym odwołaniem w `details.references` (`module`, `entity`, `property`). Dotyczy to
też tabel własnych modułów nakładkowych instancji oraz klucza każdej tabeli pobocznej
organizacji.

Jak operator scala organizacje, śledzi scalanie i je wznawia w panelu administracyjnym, opisuje
[przewodnik po scalaniu](./organization-merge.md).

### Kto może scalać i jakie pary {#merge-who-and-which-pairs}

- Wymagane uprawnienie to `organizations:merge`. Nie należy ono do predefiniowanej roli
  handlowca. Użytkownik musi też mieć dostęp do **obu** organizacji według reguły dostępu
  handlowców; organizacja poza zasięgiem daje `404`, tak jakby nie istniała.
- Organizacji osobistej (B2C) nigdy się nie scala: `409 ORGANIZATION_MERGE_PERSONAL`.
- Scalić można dwie organizacje główne albo dwie organizacje z tego samego drzewa. Duplikat nie
  może leżeć w drzewie nad organizacją docelową (`409 ORGANIZATION_MERGE_TREE_INVALID`,
  `details.code: ancestor`), a organizacje podrzędne z dwóch różnych drzew są odrzucane
  (`different_trees`). Organizacje podrzędne duplikatu przechodzą pod organizację docelową.
- Organizacja usunięta, odrzucona albo już scalona jest odrzucana
  (`RECORD_MERGE_RECORD_UNAVAILABLE`), podobnie jak para, której rekord bierze udział w innym
  trwającym scalaniu (`RECORD_MERGE_ALREADY_RUNNING`). Tak samo jest z duplikatem, który
  wchłonął inną organizację w scalaniu, którego część dla wyłączonego modułu nie została jeszcze
  nadrobiona (`RECORD_MERGE_ALREADY_RUNNING`, z identyfikatorem tamtego scalania
  i modułami w `details.modules`): włącz ten moduł, poczekaj, aż tamto scalanie się zakończy,
  i dopiero wtedy scal.

### API panelu administracyjnego {#merge-admin-api}

| Metoda i ścieżka | Uprawnienie | Działanie |
| --- | --- | --- |
| `POST /api/v1/admin/organizations/:id/merge-preview` | `organizations:merge` | `{ loserId }` — odmowy, liczba rekordów do przeniesienia w każdym obszarze i różniące się wartości. Każde różniące się pole niesie `writable`: `false`, gdy przyjęcie wartości scalanej organizacji zmieniłoby pole, do którego `writePermission` nie masz, więc rozpoczęcie odrzuciłoby ten wybór z `403`. Reguły walidacji nie są tu oceniane, bo zależą od wybranej wartości. Gdy suma e-maili do potwierdzeń zamówień zmienia listę organizacji, która zostaje, `orderConfirmationEmails: { writable, permission? }` mówi to samo o nich, a `permission` wymienia brakujące uprawnienie, gdy `writable` ma wartość `false`; w przeciwnym razie go nie ma. Niczego nie zapisuje. |
| `POST /api/v1/admin/organizations/:id/merges` | `organizations:merge` | `{ loserId, fieldChoices?, customFieldChoices?, acknowledgeIrreversible: true }` — ponownie sprawdza podgląd i rozpoczyna scalanie (`202`). Reguły pól wdrożenia obowiązują wynik w organizacji docelowej: wybrana wartość, która łamie zaostrzoną regułę, daje `422 FIELD_RULE_VIOLATION`, a zmieniane pole, do którego `writePermission` nie masz, daje `403 FIELD_WRITE_FORBIDDEN`; `details[].path` wskazuje pole i nic nie zostaje zapisane, zamrożone ani zakolejkowane. |
| `GET /api/v1/admin/organization-merges` | `organizations:merge` | `?state=&organizationId=` — scalenia, do których obu organizacji masz dostęp. |
| `GET /api/v1/admin/organization-merges/:mergeId` | `customers:read` | Jedno scalenie wraz z krokami. |
| `POST /api/v1/admin/organization-merges/:mergeId/resume` | `organizations:merge` | `{ expectedVersion }` — scalenie wymagające uwagi rusza ponownie; zakończone kroki nie są powtarzane. |
| `POST /api/v1/admin/organization-merges/:mergeId/cancel` | `organizations:merge` | `{ expectedVersion }` — tylko zanim jakikolwiek rekord został przeniesiony. |

Każda trasa zwracająca scalenie podaje obok identyfikatorów także `survivorName`, `loserName`
i `actorName` (`OrganizationMergeView`), dzięki czemu ekrany scalania nie odczytują organizacji
osobno dla każdego wiersza. Nazwa duplikatu jest zwracana także po jego zarchiwizowaniu, a nazwa,
której nie da się odczytać, ma wartość `null`.

`fieldChoices` przyjmuje dla każdego pola `survivor` albo `loser`: dla nazwy, nazwy prawnej,
NIP-u, statusu VAT, adresu rejestrowego, grupy klientów, sposobu dziedziczenia limitu kredytowego
i strategii realizacji. Domyślnie wygrywa wartość organizacji docelowej, a puste pole organizacji
docelowej przejmuje wartość duplikatu. Adresy do potwierdzeń zamówień są zawsze sumą obu list.
Wartości pól niestandardowych podlegają tej samej zasadzie dla każdego pola i są sprawdzane
względem aktualnych definicji. Status, znaczniki moderacji i miejsce w drzewie nigdy nie są do
wyboru. Gdy organizacja docelowa przejmuje NIP duplikatu, duplikat zwalnia go w tym samym zapisie,
a razem z NIP-em przechodzi ostatni wynik walidacji VAT duplikatu.

### W trakcie scalania i po nim {#merge-during-and-after}

- Od rozpoczęcia do zakończenia duplikat jest **zamrożony**: każdy zapis, który go wskazuje albo
  przenosi z niego rekord — od operatora, kupującego, klucza API czy innego modułu — jest
  odrzucany kodem `409 RECORD_MERGE_IN_PROGRESS`. Przeniesienie członka, adresu, zapytania
  ofertowego czy webhooka z duplikatu do organizacji docelowej albo do innej organizacji czeka na
  scalanie, które przenosi je samo; ponów je po jego zakończeniu. Tak samo jest z przeniesieniem
  organizacji podrzędnej duplikatu pod innego rodzica (`POST /api/v1/admin/organizations/:id/parent`):
  scalanie samo przenosi organizacje podrzędne duplikatu pod organizację docelową. Usunięcie rekordu
  duplikatu nie jest odrzucane. Zapisy do organizacji docelowej działają bez zmian.
- Scalanie działa jako zadanie w tle, w fazach (struktura, konfiguracja, adresy, członkowie,
  rekordy, finalizacja). Nieudany krok jest ponawiany; gdy próby się wyczerpią, scalanie
  zatrzymuje się w stanie *wymaga uwagi* i można je wznowić. Nową przyczyną jest reguła pola
  wdrożona w trakcie scalania: finalizacja jest ponownie sprawdzana pod kątem walidacji, a wartość
  odrzucona przez nową regułę zatrzymuje ją w tym miejscu; *wznowienie* kończy scalanie, gdy
  reguła dopuści wartość. Moduł wyłączony w chwili, gdy
  scalanie do niego dochodzi, jest pomijany, a jego część wykonuje się automatycznie po
  ponownym włączeniu modułu.
- Po zakończeniu duplikat jest zarchiwizowany: jest miękko usunięty, ma
  `mergedIntoOrganizationId`, `mergedAt` i `mergeId` i nie pojawia się na żadnej liście, w żadnym
  polu wyboru ani w wyszukiwaniu. `GET /api/v1/admin/organizations/:id` nadal go zwraca, z
  identyfikatorem organizacji docelowej; zapis, który go wskazuje, jest odrzucany kodem
  `409 ORGANIZATION_MERGED` z `details.survivorId`. Kod serwerowy rozwiązuje stary identyfikator
  przez `organizationDetailsPort.resolveMerged(id)`. Organizacja scalona wcześniej z duplikatem
  wskazuje teraz na organizację docelową, więc wskaźnik nigdy nie ma więcej niż jednego kroku.
- Dla autorów modułów: zamrożenie i odmowa obejmują każde odwołanie, które manifest deklaruje w
  `merge.participates`, poza odwołaniem zostawianym przy duplikacie jako historia, bez względu na
  klasyfikację encji — platforma sprawdza każdy zapis przez ORM. Zapis ustawiający takie
  odwołanie w SQL albo natywnym wywołaniu ORM (`nativeUpdate`, `nativeInsert`, `upsert`) jest
  tam niewidoczny: zadeklaruj uczestnictwo z `freeze: 'guarded'` i przed nim wywołaj
  `assertMergeWritable(host, ids)` z `@endora-commerce/platform/tenancy`.
  `check:merge-participation` znajduje każde takie miejsce. Aktualizacja przez ORM, która zmienia
  takie odwołanie **z** zamrożonego rekordu na inny, też jest odrzucana — na podstawie wartości,
  którą zastępuje; miejsce w SQL albo natywne, które zmienia takie odwołanie, powinno też wywołać
  `assertMergeWritable(host, currentIds)` dla wartości, którą zastępuje, odczytanej `for update` w
  tej samej transakcji — sprawdzenie nie znajduje miejsca, które tego nie robi.
- Dla autorów modułów: `check:merge-participation` i sprawdzenie kompletności przy rozpoczęciu
  scalania rozpoznają odwołanie wyłącznie po nazwie właściwości — `organizationId`,
  `organizationIds` i `*OrganizationId(s)` (`projectId` i `*ProjectId` dla projektu). Odwołanie
  do organizacji zapisane w inny sposób **nie jest wykrywane**: moduł jest uznawany za kompletny,
  a scalanie zostawia jego wiersze wskazujące na zarchiwizowany duplikat. Dotyczy to
  identyfikatora organizacji przechowywanego jako **tekst** (mapowanie tożsamości z systemu
  zewnętrznego, kolumna klucza typu `varchar`) oraz kolumny **polimorficznej**, której znaczenie
  zależy od dyskryminatora (`entityType = 'organization'`, `targetType`, `scope`). Takie
  odwołanie **trzeba** zadeklarować w `merge.participates` z dyspozycją (`re_point`,
  `survivor_wins`, `kept`, …), a polimorficzne — z `polymorphic: { discriminator, value }`:

  ```ts
  references: [
    // `targetId` holds an Organization id when `targetType` is 'organization'.
    {
      entity: 'NoteLink',
      property: 'targetId',
      polymorphic: { discriminator: 'targetType', value: 'organization' },
      disposition: 're_point',
    },
    // An external system's key for the Organization, kept as text.
    { entity: 'ExternalCustomerMapping', property: 'organizationRef', disposition: 'survivor_wins' },
  ],
  ```

  Sprawdzenie wypisuje ostrzeżenie doradcze — nigdy błąd — dla kolumny `<p>Type` lub `<p>Kind`
  obok kolumny `<p>Id`, `<p>Key` lub `<p>Ref`, której manifest nie deklaruje. Gdy dyskryminator
  nigdy nie wskazuje organizacji ani projektu, zaznacz to komentarzem
  `// merge-participation: no-host-reference — <reason>` przy jednej z tych właściwości. Odwołanie
  tekstowe o innej nazwie nie wywołuje ostrzeżenia: jego deklaracja należy do Ciebie.
- Zdarzenie `organization.merged.v1` jest publikowane jeden raz, z polami `organizationId`
  (organizacja docelowa), `mergedOrganizationId`, `mergeId`, `mergedAt` i `source`. Jest dostępne
  dla webhooków wychodzących. `organization.merge.start` jest akcją dostępną dla hooków, więc
  wdrożenie może zablokować scalanie, zanim się rozpocznie. Jej dane hooka zawierają wynik, który
  ustala w organizacji docelowej (`survivor`: wartości po wyborach i sumie e-maili oraz zmieniane
  klucze); dane outboxa nadal zawierają tylko identyfikatory i kody.
- Każdy wpis audytu zapisany przez scalanie zawiera jego `mergeId`, z nazwami pól i kodami, nigdy
  z wartościami.
- Gdy scalanie zatrzyma się w stanie *wymaga uwagi*, każdy aktywny administrator z uprawnieniem
  `organizations:merge`, który ma dostęp do obu organizacji, otrzymuje powiadomienie z odnośnikiem
  do scalania; po zakończeniu powiadomienie dostaje administrator, który je rozpoczął. Przy
  wyłączonym module `admin_notifications` nikt nie jest powiadamiany, a scalanie przebiega bez zmian.

## Wpisy audytu

Dziennik audytu platformy to jedna tabela, którą czyta każdy operator z
uprawnieniem `audit_log:read`, niezależnie od tego, do których organizacji ma
dostęp, dlatego każdy wpis tego modułu zapisuje **nazwy i strukturę, nigdy
wartości**: identyfikatory, statusy i inne
kody, wartości logiczne, liczności, daty oraz posortowane nazwy zmienionych pól
(`changedFields`, `changedCustomFields`). Nigdy nazwy organizacji, nazwy
prawnej, numeru identyfikacji podatkowej, adresu, adresów e-mail do
potwierdzeń zamówień, powodu zablokowania lub odrzucenia ani wartości pól
niestandardowych; nigdy adresu e-mail ani imienia i nazwiska członka czy
zaproszonej osoby; nigdy nazwy ani opisu roli niestandardowej.

- **`organization.create`** — status i status VAT, kanały sprzedaży
  i organizacja nadrzędna jako identyfikatory oraz nazwy pól, z którymi
  organizację utworzono (`changedFields`, np. `name`, `taxId`,
  `registeredAddress`), i zapisanych pól niestandardowych.
- **`organization.register`** — jeden wpis dla całej samodzielnej rejestracji:
  status, nazwy pól, z którymi Organizację utworzono (`changedFields`), klucze
  pól niestandardowych wypełnionych przez kupującego dla Organizacji i dla jej
  pierwszego użytkownika (`changedCustomFields`, jako `organization.<klucz>`
  i `firstUser.<klucz>`) oraz kody dostawcy i wyniku sprawdzenia w rejestrze,
  jeśli z niego skorzystano. Konto pierwszego użytkownika ma własny wpis
  `customer_account.create` (zobacz moduł `customer_accounts`). Oba są
  zapisywane w transakcji rejestracji i mają ten sam identyfikator żądania.
- **`organization.admin_patch`**, **`organization.set_custom_field_values`**,
  **`organization.convert_to_company`** — kody przed zmianą i po niej oraz
  nazwy tego, co się zmieniło.
- Wpis, którego wartości przechowuje historia, zawiera `valueChangeId`: identyfikator ich wiersza.
  Bez tego wiersza nic nie mówi (zob. *Historia zmian*).
- **`organization.update`** (`organizationCommandPort.update`) — status VAT przed
  zmianą i po niej oraz nazwy pól, które się zmieniły.
- **`organization.delete`** — status, status VAT, informacja, czy to
  organizacja osobista, organizacja nadrzędna jako identyfikator i wersja.
- **`organization.approved`**, **`.rejected`**, **`.blocked`**,
  **`.unblocked`** — status, daty moderacji, identyfikator zatwierdzającego
  operatora, wersja oraz informacja, czy podano powód zablokowania lub
  odrzucenia (`hasBlockedReason`, `hasRejectedReason`); sam powód widać na
  stronie organizacji.
- **`organization.allow_lists_replace`**, **`organization.allow_list_patch`** — identyfikatory
  dozwolonych metod płatności, metod dostawy i magazynów (przy zmianie częściowej: jej rodzaj oraz
  dodane i usunięte identyfikatory), zapisywane w transakcji zmiany.
- **`organization.sales_channels.set`** — identyfikatory kanałów sprzedaży przed zmianą i po niej,
  zapisywane w transakcji zmiany obok jednego wpisu `sales_channel.membership.changed` na każdy
  dodany lub usunięty kanał. Zapisanie zestawu, który organizacja już ma, niczego nie zapisuje.
- **`organization.sales_rep_assign`**, **`.sales_rep_unassign`** — identyfikator przedstawiciela.
  Przypisanie przedstawiciela, który jest już przypisany, albo usunięcie takiego, który nie jest,
  niczego nie zmienia i niczego nie zapisuje.
- Dodanie członka zapisuje jeden wpis, **`customer_account.create`** modułu
  `customer_accounts`, w transakcji utworzenia konta i ze wskazaniem operatora:
  nazwy pól, z którymi członek powstał, identyfikator jego roli, to, czy adres
  jest potwierdzony, oraz klucze pól niestandardowych, z którymi powstał
  (`changedCustomFields`), nigdy ich wartości. Przed wersją 0.115.0 ekran
  zapisywał też drugi wpis, `customer_account.admin_create`, który nie jest już
  zapisywany.
- **`customer_account.update_profile`** — edycja profilu członka: nazwy pól,
  które się zmieniły (`email`, `firstName`, `lastName`, `emailVerifiedAt`),
  nigdy ich wartości. Jeden wpis na edycję, zapisywany w transakcji edycji i
  wskazujący operatora. Przed wersją 0.115.0 ekran zapisywał też drugi wpis,
  `customer_account.admin_profile_update`, który nie jest już zapisywany.
- **`customer_account.remove_member`** — usunięcie członka, zapisywane przy
  organizacji: identyfikator członka oraz identyfikator i rodzaj jego roli.
  Jeden wpis na usunięcie, zapisywany w transakcji usunięcia. Przed wersją 0.115.0
  ekran zapisywał też drugi wpis przy członku, `customer_account.admin_remove`,
  który nie jest już zapisywany.
- **`customer_account.set_subtree_rollup`** — flaga zbiorczego widoku członka
  przed zmianą i po niej.
- **`organization_invitation.create`**, **`.revoke`** — identyfikator
  zaproszenia oraz identyfikator i rodzaj jego roli.
  **`organization.invite_accept`** — nowe konto i jego rola jako
  identyfikatory; od wersji 0.115.0 polecenie (Command), zapisywane w transakcji,
  która oznacza zaproszenie jako przyjęte. Nowe konto ma własny wpis
  `customer_account.create`.
- **`organization.tax_id_validation`** — walidacja VAT: dostawca i wynik jako
  kody oraz to, czy uzupełniono nazwę prawną (`appliedAutoFill`), nigdy numer
  podatkowy ani nazwa prawna. Od wersji 0.115.0 polecenie (Command), zapisywane
  w transakcji, która zapisuje walidację.
- **`organization_role.create`**, **`.update`**, **`.delete`** — jak opisano
  przy rolach powyżej.
- **`organization.anonymized`** — anonimizacja organizacji osobistej bez aktywnego członka przez
  zadanie retencyjne, bez aktora: czy organizacja była już usunięta, czy istniały nazwa prawna oraz
  powód blokady lub odrzucenia, ilu było odbiorców potwierdzeń zamówień i które klucze pól
  niestandardowych miały wartość. Zapisywany tylko wtedy, gdy anonimizacja coś zmieniła, w jej
  transakcji.

Wpisy zapisane, zanim instancję zaktualizowano do wydania, które wprowadziło tę
zmianę, pozostają takie, jakie zostały zapisane.

## Wyszukiwanie globalne

Wyszukiwanie globalne w panelu administracyjnym (paleta poleceń, ⌘K / Ctrl+K) znajduje organizacje. Ten moduł udostępnia poniższe pola; to, które z nich są używane, wybiera się na ekranie konfiguracji wyszukiwania globalnego.

| Pole | Przeszukiwane domyślnie |
| --- | --- |
| Nazwa | tak |
| NIP | tak |
| Nazwa prawna | nie |

Nazwy są dopasowywane bez względu na polskie znaki diakrytyczne, więc `lodz` znajduje *Łódź*; NIP jest dopasowywany w postaci znormalizowanej (bez spacji i myślników, wielkimi literami), więc `pl 526-025` znajduje `PL526025…`. Wynikami są organizacje, które administratorowi pokazuje lista organizacji — organizacje firmowe, które nie zostały usunięte — dla roli z uprawnieniem `customers:read` lub `customers:manage`. Przedstawicielowi handlowemu są to organizacje z jego zasięgu; przypisane mu organizacje są pokazywane jako pierwsze, a pozostałe po nich.
