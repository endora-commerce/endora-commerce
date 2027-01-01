---
title: Administratorzy
description: Konta administratorów platformy i logowanie jako klient
---

# Administratorzy (`admin_users`)

Konta administratorów platformy (oddzielne od kont klientów) oraz logowanie jako klient
(impersonacja).

## API publiczne

Zarządzanie użytkownikami i rolami wymaga uprawnienia `admin_users:manage`. Listę
administratorów zwraca też uprawnienie `admin_users:read`, które pozwala ją wyświetlić — na
potrzeby selektora administratora, np. filtra administratora w dzienniku audytu — i nic więcej.

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `POST /api/v1/auth/admin/login` | Logowanie administratora (z weryfikacją dwuetapową, gdy wymaga tego rola). Powtarzane błędne hasła są ograniczane: 429 `ADMIN_AUTHENTICATION_THROTTLED` z nagłówkiem `Retry-After` — patrz niżej |
| `POST /api/v1/auth/admin/logout` | Zakończenie sesji administratora |
| `GET /api/v1/admin/me` | Zalogowany administrator, z rolą, uprawnieniami i preferencjami Admin UI; dowolna sesja administratora, bez kodu uprawnienia |
| `PATCH /api/v1/admin/me` | Zalogowany administrator edytuje własne imię i nazwisko oraz zmienia własne hasło; nie jest potrzebne żadne uprawnienie. Nowe `password` musi być wysłane razem z `currentPassword`: bez niego żądanie jest odrzucane z 400 `VALIDATION_FAILED`, z błędnym — z 403 `CURRENT_PASSWORD_INVALID`, z nowym hasłem takim samym jak obecne — z 400 `NEW_PASSWORD_UNCHANGED`, a odrzucone żądanie niczego nie zmienia — imienia i nazwiska również. Przyjęta zmiana hasła wylogowuje wszystkie pozostałe sesje konta (zob. *Sesje a zmiana hasła*). Powtarzane błędne bieżące hasła są ograniczane tak samo jak błędne hasła przy logowaniu (429 `ADMIN_AUTHENTICATION_THROTTLED`) |
| `GET /api/v1/admin/admin-users` | Lista administratorów (usunięte konta są pomijane); `admin_users:read` lub `admin_users:manage` |
| `POST /api/v1/admin/admin-users` | Utworzenie administratora. Pole `adminRoleId` jest wymagane: konto bez roli jest odrzucane z 400 `ADMIN_USER_ROLE_REQUIRED`. Powtórzony e-mail jest odrzucany z `EMAIL_ALREADY_REGISTERED` |
| `PATCH /api/v1/admin/admin-users/:id` | Aktualizacja imienia, przypisanej roli lub statusu; nie ustawia hasła — pole `password` jest odrzucane z 400 `VALIDATION_FAILED`. Rolę można zmienić na inną, ale nie można jej usunąć: `adminRoleId: null` jest odrzucane z 400 `ADMIN_USER_ROLE_REQUIRED`. Ustawienie `status: 'inactive'` wylogowuje konto ze wszystkich sesji |
| `POST /api/v1/admin/admin-users/:id/password` | Ustawienie hasła innego administratora; wylogowuje konto ze wszystkich sesji (zob. *Sesje a zmiana hasła*) |
| `DELETE /api/v1/admin/admin-users/:id` | Usunięcie miękkie (ustawia `deletedAt` i `status='inactive'`) oraz wylogowanie konta ze wszystkich sesji |
| `GET /api/v1/admin/admin-roles` | Lista ról z tablicami uprawnień |
| `PUT /api/v1/admin/admin-roles/:code` | Utworzenie lub aktualizacja roli według kodu; nieznane uprawnienia zwracają 400 `VALIDATION_FAILED`. Włączenie `requiresTwoFactor` jest odrzucane z 409 `MFA_REQUIRED_FOR_ROLE_TWO_FACTOR`, gdy MFA jest wyłączone albo nie ma klucza szyfrowania; odpowiedź zawiera `signedOutAdministrators` (zob. *Role wymagające weryfikacji dwuetapowej*) |
| `GET /api/v1/admin/admin-roles/:code/two-factor-impact` | Ilu posiadaczy roli nie ma drugiego składnika i zostałoby wylogowanych po włączeniu jej wymogu (`unprotectedAdministrators`; `null`, gdy MFA jest wyłączone) |
| `DELETE /api/v1/admin/admin-roles/:id` | Usunięcie; odrzucane z 403 `ADMIN_ROLE_GRANT_EXCEEDED` dla roli, która ma uprawnienie, którego działający administrator nie ma, oraz z 409 `ADMIN_ROLE_IN_USE`, gdy rola jest nadal przypisana do jakiegokolwiek użytkownika — **także usuniętego miękko**, bo jego przypisanie wraca po przywróceniu konta. Odpowiedź wskazuje, która grupa ma tę rolę (`details.code` to `assigned` albo `assigned_to_deleted`) i ilu jest takich użytkowników |
| `GET /api/v1/admin/permissions` | Kanoniczny katalog uprawnień (moduł / kod / etykieta), z którego korzysta macierz uprawnień w panelu |
| `GET /api/v1/admin/me/preferences` | Własne preferencje panelu administracyjnego zalogowanego administratora; kod uprawnienia nie jest potrzebny (zob. *Preferencje panelu administracyjnego*) |
| `PATCH /api/v1/admin/me/preferences` | Zmiana jednej lub kilku z nich; niepoprawne żądanie jest odrzucane z 400 `VALIDATION_FAILED` i nic nie zostaje zapisane |
| `POST /api/v1/admin/me/preferences/legacy-import` | Jednorazowe przeniesienie rozmiarów stron z przeglądarki; nigdy nie nadpisuje wartości zapisanej na serwerze |
| `POST /api/v1/admin/organizations/:id/impersonate` | Rozpoczęcie logowania jako klient (`customers:impersonate`); przed wydaniem ciasteczka zapisuje wpis audytu `impersonation.start` i zwraca `storefrontHandoff` — link, który otwiera sesję w sklepie (zob. *Logowanie jako klient*) |
| `POST /api/v1/admin/impersonation/end` | Zakończenie sesji wsparcia. Z `admin_shadow_session` (panel administracyjny, na hoście API) przywraca pierwotną sesję administratora (`restored: true`); z samym ciasteczkiem sesji wsparcia (sklep) kończy sesję i niczego nie przywraca (`restored: false`) |
| `POST /api/v1/auth/impersonation/exchange` | Wymiana kodu `storefrontHandoff` przez sklep, serwer–serwer; nie wymaga sesji. Zwraca ciasteczko sesji wsparcia albo `400 IMPERSONATION_HANDOFF_INVALID` |

## Zasięg uprawnienia `admin_users:manage`

`admin_users:manage` otwiera ekrany użytkowników i ról, ale nie czyni posiadacza administratorem z
pełnym dostępem. Każdy zapis na tych ekranach jest ograniczony do uprawnień, które ma rola działającego
administratora, chyba że jego rola ma symbol wieloznaczny `*`:

- Rolę można zapisać tylko z uprawnieniami, które ma działający administrator, a roli, która ma już
  uprawnienie, którego on nie ma, nie można zmienić ani usunąć: 403 `ADMIN_ROLE_GRANT_EXCEEDED`, z
  brakującymi kodami w `details.permissions`.
- Rolę tworzoną przez platformę lub moduł (`platform_admin`, `blog_manager`, `content_manager`) może
  zmienić — zmienić jej nazwę, uprawnienia albo ustawienie weryfikacji dwuetapowej — tylko posiadacz `*`:
  409 `ADMIN_ROLE_PROTECTED` z `details.code: 'modify'`.
- Rolę można przypisać kontu, przy tworzeniu lub edycji, tylko wtedy, gdy działający administrator ma
  wszystkie uprawnienia tej roli: 403 `ADMIN_ROLE_GRANT_EXCEEDED`.
- Konta, którego rola ma uprawnienie, którego działający administrator nie ma, nie może on edytować,
  ustawić mu nowego hasła, dezaktywować ani usunąć: 403 `ADMIN_USER_OUTRANKS_ACTOR`.

Zapisy wykonywane bez działającego administratora — moduł tworzący swoje role przy starcie,
`admin_users create` — nie podlegają tym regułom.

## Każdy administrator ma rolę

Uprawnienia administratora i organizacje, do których ma dostęp, wynikają z roli przypisanej do
konta, dlatego konto ma zawsze dokładnie jedną rolę. Panel i API odmawiają utworzenia konta bez
roli oraz usunięcia roli z istniejącego konta, a polecenie `admin_users create` przypisuje rolę
`platform_admin`, chyba że `--role` wskazuje inną.

Konto, które mimo to nie ma roli — utworzone przed wprowadzeniem tej reguły — jest odrzucane,
a nie interpretowane: trasa chroniona uprawnieniem odpowiada 403 `ADMIN_ROLE_REQUIRED`, tak samo
jak pierwszy odczyt danych organizacji. Takie konto nigdy nie jest traktowane jak konto
z dostępem do wszystkich organizacji. Nadal może się zalogować, sprawdzić, kim jest
(`GET /api/v1/admin/me` zwraca `role: null`), i się wylogować.

Przy starcie moduł zapisuje ostrzeżenie z liczbą kont bez roli. Przypisz każdemu rolę na ekranie
Użytkownicy albo — gdy żaden administrator nie może się zalogować — z wiersza poleceń:

```bash
pnpm run admin:create -- --email=<adres e-mail konta> --password-stdin \
  --first-name=<imię> --last-name=<nazwisko> [--role=<kod>]
```

Polecenie aktualizuje istniejące konto, ustawia podane hasło i przypisuje rolę `platform_admin`,
chyba że `--role` wskazuje inną. Przy aktualizacji konta nie dostają roli automatycznie:
oznaczałoby to nadanie dostępu, o którym nikt nie zdecydował.

## Role wymagające weryfikacji dwuetapowej

Pole **Wymaga weryfikacji dwuetapowej od przypisanych użytkowników** w roli
(`requiresTwoFactor`) sprawia, że każdy posiadacz roli loguje się z drugim
składnikiem, tak jak ustawienie `mfa.admin.totp_enforced` wymaga tego od
wszystkich administratorów. Oba źródła się sumują: administrator musi użyć
drugiego składnika, gdy obowiązuje którekolwiek z nich.

Przy logowaniu — hasłem albo przez Google lub Microsoft — posiadacz, który ma
skonfigurowaną weryfikację dwuetapową, jest proszony o kod. Posiadacz, który
jej nie ma, zostaje przeprowadzony przez konfigurację i dostaje sesję dopiero
po jej zakończeniu. Ekran weryfikacji dwuetapowej posiadacza pokazuje ten wymóg
(`totpEnforcedForScope`).

**Kto zostaje wylogowany.** Sesja administratora trwa do dwunastu godzin, więc
wymóg nie czeka na następne logowanie:

- gdy rola zaczyna wymagać weryfikacji dwuetapowej, od razu zostają wylogowani
  wszyscy jej posiadacze, którzy jej nie skonfigurowali;
- gdy administrator bez skonfigurowanej weryfikacji dostaje taką rolę, zostaje
  od razu wylogowany.

Posiadacze, którzy już korzystają z weryfikacji dwuetapowej, pozostają
zalogowani. Administrator wprowadzający zmianę zachowuje sesję, z której ją
wprowadził, i przy następnym logowaniu zostanie poproszony o konfigurację.
Ekran ról przed zapisaniem podaje, ilu posiadaczy zostanie wylogowanych, a po
zapisaniu — ilu wylogowano. Odrzucony zapis nikogo nie wylogowuje. Każde
wylogowanie jest zapisywane w dzienniku audytu jako
`mfa.admin_sessions_ended_for_requirement`, z rolą i liczbą administratorów.

Włączenie `mfa.admin.totp_enforced` w **Ustawieniach** działa tak samo wobec
wszystkich administratorów: każdy, kto nie skonfigurował weryfikacji
dwuetapowej, zostaje od razu wylogowany, z wyjątkiem sesji, z której wprowadzono
zmianę. Ekran ustawień najpierw pyta o potwierdzenie i podaje, ilu
administratorów zostanie wylogowanych. Wpis w dzienniku audytu wskazuje wtedy
ustawienie zamiast roli (`objectType: 'setting'`, `trigger: 'setting_enabled'`).

**Kiedy wymogu nie da się włączyć.** Pole egzekwuje moduł MFA, dlatego:

- gdy MFA jest wyłączone, pole jest nieaktywne i rola nie może zacząć wymagać
  weryfikacji dwuetapowej (409 `MFA_REQUIRED_FOR_ROLE_TWO_FACTOR`,
  `details.reason: 'mfa_off'`). Rola, która już jej wymaga, zachowuje to
  ustawienie i zacznie ono znów obowiązywać po ponownym włączeniu MFA.
  Wyłączenie wymogu jest zawsze dozwolone;
- nie można wyłączyć MFA, dopóki którakolwiek rola wymaga weryfikacji
  dwuetapowej: ekran modułów odmawia z 409 `MFA_DEACTIVATION_BLOCKED` i podaje
  te role (`details.roleCodes`). Najpierw odznacz pole w tych rolach;
- bez `MFA_SECRET_ENCRYPTION_KEY` nie da się skonfigurować ani sprawdzić
  drugiego składnika, więc rola nie może też zacząć go wymagać
  (`details.reason: 'encryption_key_missing'`). Rola, która już go wymaga,
  **nie jest stosowana**: jej posiadacze logują się samym hasłem i nikt nie
  zostaje wylogowany z powodu otrzymania tej roli. Ekran ról pokazuje pod polem
  *Nie obowiązuje: brak klucza szyfrowania* (odczyt roli zawiera
  `twoFactorNotice.code: 'encryption_key_missing'`), a instancja przy każdym
  starcie zapisuje błąd z nazwami ról i liczbą ich posiadaczy bez drugiego
  składnika. Ustaw klucz i uruchom instancję ponownie, aby wymóg znów
  obowiązywał, albo odznacz pole w tych rolach.

Gdy wdrożenie całkowicie usuwa moduł MFA, logowanie nie wymaga drugiego
składnika, niezależnie od ustawień ról.

## Sesje a zmiana hasła

Sesja jest poświadczeniem, dlatego jest unieważniana wtedy, gdy przestaje obowiązywać to, co
potwierdzała:

| Zapis | Unieważniane sesje |
| --- | --- |
| Administrator zmienia własne hasło (`PATCH /api/v1/admin/me`) | Wszystkie sesje konta **poza tą, z której wysłano żądanie** |
| Inny administrator resetuje hasło (`POST /api/v1/admin/admin-users/:id/password`) | Wszystkie sesje konta |
| Konto zostaje dezaktywowane (`status: 'inactive'`) albo usunięte | Wszystkie sesje konta |
| Polecenie `admin_users create` (`admin:create`) zostaje uruchomione ponownie dla konta, które już istnieje | Wszystkie sesje konta. Zapis trafia do dziennika audytu jako `admin_user.change_password` z `via: 'cli'` i bez administratora wykonującego |
| Administrator wyłącza własną weryfikację dwuetapową (`POST /api/v1/admin/account/mfa/disable`) | Wszystkie sesje konta **poza tą, z której wysłano żądanie** |
| Rola konta zaczyna wymagać weryfikacji dwuetapowej albo konto dostaje taką rolę, a nie ma jej skonfigurowanej | Wszystkie sesje konta, **poza tą, z której wprowadzono zmianę, jeśli wprowadziło ją to konto** (zob. *Role wymagające weryfikacji dwuetapowej*) |

„Wszystkie sesje” to logowania w innych przeglądarkach i na innych urządzeniach oraz sesje
logowania jako klient rozpoczęte przez tego administratora. Te same zapisy wycofują każde
logowanie, które konto rozpoczęło i którego nie dokończyło — oczekującą weryfikację drugiego
składnika albo bilet konfiguracji weryfikacji dwuetapowej — dlatego logowania
rozpoczętego starym hasłem nie da się później dokończyć. Najpierw zapisywany jest nowy stan,
a dopiero potem unieważniane są sesje, więc po unieważnieniu nie da się już niczego uzyskać
starym hasłem. Po samodzielnej zmianie hasła
administrator pozostaje zalogowany tam, gdzie ją wykonał — nie jest wydawane nowe ciasteczko,
a ekran profilu pozostaje otwarty — natomiast wszędzie indziej musi zalogować się ponownie, już
nowym hasłem. Odrzucona zmiana (błędne albo brakujące `currentPassword`) nie unieważnia żadnej
sesji, podobnie jak żądanie zmieniające wyłącznie imię lub nazwisko.

Unieważnienie nie jest jedynym zabezpieczeniem. Strażnik tras administracyjnych odrzuca również
sesję konta, które nie jest już aktywne — dezaktywowanego, usuniętego albo nieistniejącego —
z kodem 401, na każdej chronionej trasie, niezależnie od tego, czy cokolwiek tę sesję unieważniło.
Aktywne konto bez wymaganego uprawnienia nadal otrzymuje 403.

Odrzucona zmiana hasła nie jest zapisywana w dzienniku audytu, podobnie jak nieudane logowanie.

Klucze API nie są sesjami i pozostają bez zmian, tak samo jak drugi składnik uwierzytelniania
konta. Ponowne uruchomienie `admin_users create` dla istniejącego konta zastępuje jego hasło, ale
nie unieważnia jego sesji.

Oba zapisy hasła trafiają do dziennika audytu jako `admin_user.change_password`. Rozróżnia je pole
`via` wpisu — `self_service` albo `peer_reset` — oraz wykonawca, a wpis nigdy nie zawiera hasła
ani jego skrótu. Samodzielne żądanie, które zmienia także imię lub nazwisko, zapisuje obok wpis
`admin_user.update`.

Utworzenie konta, jego edycja, ustawienie hasła i usunięcie są wykonywane jako polecenie
(Command), więc wpis audytu trafia do bazy w tej samej transakcji co zapis i wskazuje
wykonawcę: administratora, który działał, administratora edytującego własne konto albo brak
administratora w przypadku `admin_users create`. Samodzielne żądanie, które zmienia imię lub
nazwisko i hasło, zapisuje oba wpisy razem. Wpis spowodowany przez administratora zawiera także
adres IP i identyfikator przeglądarki (user agent) z żądania; przywrócenie z wiersza poleceń nie
zapisuje żadnego z nich, ponieważ działa poza żądaniem.

## Ograniczanie powtarzanych błędnych haseł i kodów

Hasło lub kod drugiego składnika dla konta administratora można podać błędnie
tylko kilka razy z rzędu. Potem próba otrzymuje odpowiedź **429
`ADMIN_AUTHENTICATION_THROTTLED`** — z nagłówkiem `Retry-After` i tą samą liczbą
sekund w `error.details.retryAfterSeconds` — dopóki nie upłynie czas
wstrzymania.

| Kto próbuje | Błędne próby przed wstrzymaniem | Liczone przez |
| --- | --- | --- |
| Jeden adres na jednym koncie | 5 | 30 minut od pierwszej błędnej próby |
| Jedno konto, ze wszystkich adresów, które nie są znanym urządzeniem | 20 | 30 minut od pierwszej błędnej próby |
| Jedno znane urządzenie na swoim koncie | 5 | 30 minut od pierwszej błędnej próby |

Pierwsze wstrzymanie trwa minutę. Każda kolejna błędna próba, podjęta po
zakończeniu wstrzymania, rozpoczyna następne, dwa razy dłuższe — dwie, cztery,
osiem minut — ale nie dłuższe niż piętnaście minut. Udana próba od razu zeruje
licznik; w przeciwnym razie próby są zapominane po 30 minutach od pierwszej
błędnej. Nic nie jest blokowane na stałe.

Adres to adres IPv4 klienta albo, dla IPv6, jego sieć /64 — wszystkie hosty
jednej sieci IPv6 /64 mają wspólny limit. Adres IPv4 zapisany w postaci IPv6
(`::ffff:203.0.113.9`) jest liczony jako adres IPv4.

Co to oznacza w praktyce:

- **W czasie wstrzymania odrzucane jest także poprawne hasło i poprawny kod.**
  Nie są w ogóle sprawdzane, więc odpowiedź jest taka sama niezależnie od tego,
  czy były poprawne. Odczekaj czas podany w `Retry-After` i spróbuj ponownie.
- **Adres e-mail, który nie należy do żadnego administratora, jest ograniczany
  tak samo**, więc odpowiedź nie zdradza, które adresy mają konta.
- **Hasła i kody drugiego składnika są liczone osobno.** Hasło jest liczone
  wszędzie tam, gdzie się o nie pyta — przy logowaniu, jako bieżące hasło, gdy
  administrator zmienia własne, oraz przy potwierdzaniu wyłączenia
  weryfikacji dwuetapowej — i tak samo kod: w drugim kroku
  logowania, przy potwierdzaniu wyłączenia weryfikacji dwuetapowej
  oraz przy ponownym generowaniu kodów odzyskiwania.
- **Jednocześnie sprawdzanych jest najwyżej pięć prób z jednego adresu** (20
  dla jednego konta). Próba ponad ten limit otrzymuje 429 z `Retry-After: 1`
  i nie jest sprawdzana; wysłana ponownie sekundę później — już tak. To właśnie
  zatrzymuje serię równoległych prób zgadywania i dotyczy także poprawnych
  danych: z dwunastu poprawnych logowań wysłanych w tej samej chwili z jednego
  adresu co najmniej pięć się powiedzie, a pozostałe dostaną polecenie
  ponowienia za sekundę. Nic nie jest za nie doliczane do konta.
- **Ile prób zgadywania pozostaje możliwych:** z jednego adresu 9 w ciągu 30
  minut; dla jednego konta, z dowolnej liczby adresów, 24 w ciągu 30 minut —
  około 1150 na dobę.

### Znane urządzenia

Ukończone logowanie — hasło oraz, jeśli konto go używa, drugi składnik —
zostawia na urządzeniu plik cookie `b2b_admin_device`. Jest podpisany sekretem
plików cookie serwera (`SESSION_COOKIE_SECRET`), ma atrybut `httpOnly` i jest
przechowywany przez 90 dni od ostatniego logowania. Nie jest sesją i nie daje
żadnego dostępu: urządzenie, które go ma, nadal musi podać hasło i kod.

Jedyne, na co wpływa, to ograniczanie prób. Próba ze znanego urządzenia jest
liczona w ramach własnego limitu pięciu prób tego urządzenia; nie jest ani
doliczana do limitu dwudziestu prób, który konto ma dla wszystkich pozostałych,
ani przez ten limit odrzucana. Dlatego:

- **Błędne hasła wysyłane przez kogoś innego nie odetną administratora od
  urządzenia, na którym już się logował.** Licznik całego konta to jedyny,
  który może zapełnić obca osoba, a znane urządzenie mu nie podlega.
- **Znane urządzenie nadal można wstrzymać jego własnymi błędnymi próbami** —
  pięć, a potem opisane wyżej wstrzymania, niezależnie od tego, skąd się łączy.
- **Urządzenie, na którym nigdy nie logowano się na to konto, nie jest
  chronione.** Ktoś, kto zna adres e-mail administratora, może opóźnić
  logowanie z takiego urządzenia, wysyłając 20 błędnych haseł z co najmniej
  czterech adresów, i podtrzymywać to opóźnienie mniej więcej 50 żądaniami na
  godzinę. Użyj urządzenia, na którym już się logowano, albo poproś osobę
  z dostępem do serwera o uruchomienie opisanego niżej polecenia odblokowania.
  (To „przypadek niechroniony”, do którego odwołują się dalsze punkty.)
- **Wyjątek jest związany z hasłem i z niczym innym.** Plik cookie przestaje
  być honorowany, gdy zmieni się hasło konta — zmienione przez samego
  administratora, przez reset wykonany przez innego administratora albo przez
  `admin_users create` — i każde urządzenie musi wtedy
  ponownie ukończyć logowanie, żeby stać się znanym. Nie jest honorowany, dopóki
  konto jest dezaktywowane lub usunięte, ale **ponowna aktywacja konta z tym
  samym hasłem przywraca pliki cookie, które jego urządzenia już mają**. Reset
  weryfikacji dwuetapowej, jej włączenie ani wyłączenie ich nie
  unieważnia. Żeby wszystkie urządzenia konta stały się nieznane, zmień jego
  hasło.
- **Plik cookie ustawia wyłącznie logowanie, które zweryfikowało hasło lub
  drugi składnik.** Konto, które loguje się tylko przez Google lub Microsoft i
  nie ma skonfigurowanego drugiego składnika, nigdy go nie otrzymuje, więc jego
  urządzenia nigdy nie są znane i zawsze podlegają licznikowi całego konta.
  Logowanie przez Google lub Microsoft, które przeszło do kodu weryfikacji
  dwuetapowej, ustawia go po przyjęciu kodu, tak jak logowanie hasłem.
- **Ochrona obejmuje wyłącznie urządzenia powracające.** Tam, gdzie każdy
  administrator loguje się z urządzenia, na którym nigdy nie używano tego konta
  — typowym przykładem jest publiczne demo ze wspólnymi danymi logowania — nikt
  nie ma pliku cookie, a ktoś wysyłający błędne hasła opóźnia logowanie
  wszystkim: to opisany wyżej przypadek niechroniony, tyle że dla każdego.
- Wyczyszczenie plików cookie w przeglądarce albo zmiana
  `SESSION_COOKIE_SECRET` sprawia, że urządzenie znów jest nieznane. Nic się
  nie psuje; następne ukończone logowanie ustawia nowy plik cookie.

### Odblokowanie konta z wiersza poleceń

`admin_users unlock` zapomina wszystkie liczniki jednego konta — haseł i kodów
drugiego składnika, wszystkich adresów i urządzeń — dzięki czemu następna próba
skądkolwiek zostanie dopuszczona. Wymaga powłoki na instancji i działa na tym
Redisie, który wskazuje jego środowisko. Pierwszy wiersz wyniku mówi, na którym
— host, port i numer bazy — żeby komunikatu „nic nie było wstrzymane”
z Redisa, którego instancja nie używa, nie dało się pomylić z kontem, które
nie było wstrzymane.

| Gdzie | Polecenie |
| --- | --- |
| Instancja, na własnym komputerze (z jej katalogu głównego) | `pnpm run cli admin_users unlock --email=<adres e-mail>` |
| Obraz produkcyjny | `node dist/cli.js admin_users unlock --email=<adres e-mail>`, uruchomione w kontenerze backendu |
| Klon repozytorium Endora Commerce | `pnpm --filter backend run cli -- admin_users unlock --email=<adres e-mail>` |

Zaloguj się zaraz po jego uruchomieniu: urządzenie staje się wtedy znane. Jeśli
błędne hasła nadal napływają, konto zostanie ponownie wstrzymane po kolejnych
20. Polecenie nie zmienia hasła, nie kończy żadnej sesji i nie dotyka drugiego
składnika. Zapisuje jeden wpis dziennika audytu,
`admin_user.authentication_throttle_cleared`, bez wskazania administratora,
który wykonał operację: polecenie uruchamia się z powłoki, a nie z konta
zalogowanej osoby.

### Za odwrotnym serwerem pośredniczącym

Ustaw `TRUSTED_PROXY_HOPS` albo `TRUSTED_PROXY_ADDRESSES`. Bez tego każde
żądanie wygląda tak, jakby pochodziło od serwera pośredniczącego, więc wszyscy
klienci mają jeden wspólny adres: pięć błędnych haseł od kogokolwiek wstrzymuje
wtedy każde urządzenie, które nie jest znane, dla każdego konta, na którym je
wypróbowano.

### Instancje demonstracyjne, które publikują hasło administratora

Limit dla całego konta — 20 błędnych haseł dla jednego konta ze wszystkich
adresów, które nie są znanym urządzeniem — zakłada, że hasło jest tajne.
Publiczne demo, które wypisuje adres e-mail i hasło administratora na stronie
logowania, łamie to założenie: każdy odwiedzający jest urządzeniem logującym
się po raz pierwszy, więc ktokolwiek może zablokować je wszystkie dwudziestoma
błędnymi hasłami i kilkoma kolejnymi co pół godziny.

Dla takiej instancji, i tylko dla takiej, ustaw

```bash
ADMIN_AUTH_ACCOUNT_WIDE_LIMIT=off
```

w środowisku backendu i uruchom go ponownie. Co się zmienia, a co nie:

- **Wyłączone:** liczenie błędnych **haseł** dla całego konta. Urządzenie
  logujące się po raz pierwszy jest wtedy odrzucane wyłącznie za błędne próby
  z własnego adresu.
- **Nadal włączone:** limit pięciu prób z jednego adresu na jednym koncie,
  limit pięciu prób dla znanego urządzenia, oba limity kodów drugiego
  składnika — łącznie z limitem dla całego konta — oraz same opóźnienia.
- Żądanie, które dociera do backendu bez żadnego adresu klienta, jest nadal
  liczone dla konta, aby żadna próba nie pozostała niepoliczona.

**Nie ustawiaj tej zmiennej na instancji, której hasła administratorów nie są
publiczne.** Tam limit dla całego konta ogranicza zgadywanie rozłożone na wiele
adresów: bez niego ktoś, kto ma tysiąc adresów, dostaje pięć prób z każdego
z nich co pół godziny.

To celowo zmienna środowiskowa, a nie ustawienie — ustawienie byłoby
przełącznikiem w panelu administracyjnym, który ten limit chroni. Limit wyłącza
tylko dokładna wartość `off` — małymi literami, bez żadnych znaków dookoła;
każda inna, także `OFF`, pozostawia go włączonym i zapisuje ostrzeżenie w logu. Gdy limit jest wyłączony, backend przy każdym starcie zapisuje w logu
ostrzeżenie:

```text
account-wide administrator attempt limit is OFF — intended for demo instances with published credentials
```

### Co widzi operator

Za każdym razem, gdy dla istniejącego konta rozpoczyna się wstrzymanie,
zapisywany jest jeden wpis dziennika audytu z akcją
`admin_user.authentication_throttled`: konto jako obiekt, adres klienta, a w
`stateAfter` pola `factor` (`password` albo `second_factor`), `scope`
(`address`, `account` albo `device`) i `retryAfterSeconds`. Próby odrzucone
w czasie wstrzymania nie zapisują niczego, podobnie jak wstrzymanie dla adresu,
który nie należy do żadnego konta — to drugie trafia wyłącznie do logu serwera
jako ostrzeżenie. Podane hasło ani kod nigdy nie są zapisywane.

Liczby podane na tej stronie są ustalone w module i nie są ustawieniami.

### Gdy Redis jest niedostępny

Liczniki są przechowywane w Redisie. Gdy nie odpowie on w ciągu trzech sekund,
próba jest odrzucana z **503 `ADMIN_AUTHENTICATION_UNAVAILABLE`** i
`Retry-After: 5`, bez sprawdzania. Nikt nie może się zalogować, dopóki Redis
nie wróci; sesje także są tam przechowywane.

Próba, która została dopuszczona, ale której wyniku nie udało się zapisać —
weryfikacja się zawiesiła, proces się zatrzymał albo Redis zniknął między
dwoma krokami — po 30 sekundach jest liczona jako błędna. Dlatego awaria
Redisa albo seria krótkich przerw może pozostawić kilka prób doliczonych do
konta, przy którym nikt się nie pomylił. Są zapominane jak wszystkie inne: po
następnym udanym logowaniu albo po 30 minutach od pierwszej.

### Dla autorów modułów

Inny moduł, który weryfikuje dane uwierzytelniające administratora, korzysta z
tych samych liczników przez port `adminAuthenticationThrottlePort`
(`AdminAuthenticationThrottlePort` w `@endora-commerce/contracts`), obejmując
porównanie jednym wywołaniem `verify(attempt, check)`. Próba niesie adres
klienta i zweryfikowaną wartość pliku cookie znanego urządzenia.

## Profil autora

Funkcja 171. Każdy administrator może prowadzić na swojej stronie profilu publiczny
**profil autora** — **avatar** (obraz z biblioteki, ten sam w każdym języku) oraz tekst
**o mnie** w każdym języku treści, do 2000 znaków. Blog pokazuje je przy wpisach, których
autorem jest ten administrator: imię i nazwisko, avatar oraz tekst w języku czytelnika
(a gdy go brak — w domyślnym języku kanału).

- `PATCH /api/v1/admin/me` oraz `PATCH /api/v1/admin/admin-users/:id` (ten drugi z
  uprawnieniem `admin_users:manage`) przyjmują `avatarAssetId` (`null` go usuwa) i `bio`
  (`{ "<język>": "<tekst>" }`, `null` je usuwa). Avatar, który nie wskazuje aktywnego zasobu
  biblioteki, jest odrzucany z `422 ADMIN_USER_AVATAR_NOT_FOUND`; gdy biblioteka zasobów jest
  wyłączona, avatara nie da się ustawić (`MODULE_DISABLED`), a reszta profilu się zapisuje.
  Zmiana trafia do wpisu audytu `admin_user.update`.
- Biblioteka liczy avatar jako użycie obrazu (*Administrator „…”*), więc nie da się go usunąć,
  dopóki administrator go wyświetla. Usunięty administrator nie ma avatara.
- Nic więcej o administratorze — e-mail, rola, status — nie trafia do storefrontu.

## Preferencje panelu administracyjnego

Układ panelu administracyjnego każdego administratora jest przechowywany na serwerze, razem z
jego kontem: pozycje przypięte w pasku bocznym, zwinięte grupy paska, to, czy pasek jest zwinięty
do ikon (tryb szyny), liczba wierszy na stronie każdej listy oraz to, czy panel ustawień obok
Page Buildera jest otwarty. Układ podąża za administratorem do każdej przeglądarki i do
zainstalowanej aplikacji, a nikt inny go nie widzi.

### Dla operatorów

- **Przypinanie pozycji** — wskaż pozycję paska bocznego albo przejdź do niej klawiaturą: za nią
  pojawi się przycisk przypinania (z klawiatury to kolejny przystanek klawisza Tab po pozycji).
  Po jego użyciu pozycja trafia na koniec sekcji **Przypięte** na górze paska; zostaje też w swoim
  miejscu. Na telefonie i tablecie przycisk jest widoczny zawsze.
- **Przypinanie z palety poleceń** (⌘K / Ctrl+K) — wynik, który otwiera pozycję paska bocznego,
  ma obok siebie przycisk przypinania, a **Alt+Enter** (⌥↵ na Macu) przypina lub odpina
  zaznaczony wynik. **Enter** nadal go otwiera. Paleta pozostaje otwarta z tym samym wyszukiwaniem.
- **Odpinanie** — tym samym przyciskiem, w przypiętym wierszu albo w wierszu samej pozycji. W
  zwiniętym pasku (trybie szyny) sekcja Przypięte jest pierwszą ikoną; jej wysuwane menu
  wymienia przypięte pozycje, każdą z przyciskiem odpinania.
- **Zmiana kolejności** — przeciągnij przypięty wiersz; albo ustaw fokus na jego uchwycie,
  naciśnij spację, przesuń strzałkami i ponownie naciśnij spację (Escape anuluje); na ekranie
  dotykowym użyj przycisków w górę i w dół. Każde przypięcie, odpięcie i przesunięcie jest
  ogłaszane czytnikom ekranu.
- **Przypięte pozycje, których nie możesz otworzyć, nie są pokazywane.** Gdy stracisz
  uprawnienie wymagane przez pozycję albo jej moduł zostanie wyłączony, przypięcie znika
  wszędzie — i wraca w to samo miejsce, gdy dostęp wróci. Nic nie jest usuwane.
- **Panel ustawień w Page Builderze** — **Ukryj ustawienia** i **Pokaż ustawienia** w edytorach
  strony, bloku, szablonu, wpisu i kategorii bloga są dla ciebie zapamiętywane: osobno dla ekranów
  o szerokości co najmniej 1800 pikseli, na których panel stoi obok obszaru edycji, i osobno dla
  węższych, na których na nim leży. Dopóki nie wybierzesz, na szerokich panel jest otwarty, a na
  pozostałych ukryty. Zmiana z innego urządzenia obowiązuje od następnego otwarcia edytora. Nowy
  wpis zawsze otwiera się z widocznym panelem. Wybór pamiętany dotąd przez przeglądarkę nie jest
  przenoszony, bo nie był przypisany do administratora.
- **Gdy zmiany nie da się zapisać** (na przykład bez połączenia), działa ona dalej na tym ekranie,
  a jeden komunikat pod górnym paskiem o tym informuje; zapis zostanie ponowiony, gdy wróci
  połączenie albo strona wróci na pierwszy plan. Zamknij komunikat przyciskiem **Zamknij**.
- **Po aktualizacji, która to wprowadziła**, każda lista otwiera się z rozmiarem strony wybranym
  wcześniej w tej przeglądarce — zostaje on przeniesiony raz, chyba że na serwerze był już
  zapisany — a pasek boczny otwiera się z rozwiniętymi grupami i niezwinięty, bo dawne wartości
  w przeglądarce nie były przypisane do administratora. Zwiń go ponownie raz; od tej chwili
  układ jest pamiętany wszędzie.

### Dla programistów

- **Przechowywanie.** Tabela `admin_user_preferences` (`AdminUserPreference`, encja globalna
  platformy): jeden wiersz na administratora i preferencję, wartość jako `jsonb`; wiersze są
  usuwane razem z wierszem administratora i zachowywane, gdy konto zostanie dezaktywowane lub
  usunięte miękko.
- **Zamknięty zbiór** to `ADMIN_PREFERENCE_KEYS` w `@endora-commerce/contracts`:
  `sidebarPins` (cele, najwyżej 200, każdy jest trasą paska bocznego), `sidebarCollapsedGroups`
  (klucze grup, najwyżej 32; sekcja Przypięte zwija się jako `pinned`), `sidebarRailMode`
  (wartość logiczna), `listPageSizes` (identyfikator listy → jedna z wartości 5, 10, 20, 50,
  100, 500; najwyżej 128 list), `listViewModes` (identyfikator listy → `list` albo `board`;
  najwyżej 128 list) i `pageBuilderSettingsPanel` (`wide` albo `narrow` → `open` albo `closed`).
  Limity chronią serwer; nie są limitami produktu, a panel nigdy nie
  odmawia przypięcia. Zapis jest ścisły (`adminPreferencesPatchSchema`): nieznany klucz, zły
  kształt, duplikat lub wartość ponad limit to 400 `VALIDATION_FAILED` i nic nie zostaje
  zapisane. Odczyt jest tolerancyjny: wartość, której późniejsze wydanie już nie rozumie, jest
  zwracana tak, jak zapisano, a panel ją pomija.
- **Trasy.** `GET` i `PATCH /api/v1/admin/me/preferences` oraz
  `POST /api/v1/admin/me/preferences/legacy-import` wymagają sesji i żadnego kodu uprawnienia, a
  żadna trasa nie przyjmuje identyfikatora administratora — więc nikt, także rola z symbolem
  wieloznacznym, nie może odczytać ani zmienić preferencji innego administratora. `PATCH`
  zastępuje każdą wskazaną preferencję paska bocznego i scala `listPageSizes` oraz `listViewModes` po
  liście, a `pageBuilderSettingsPanel` po klasie szerokości (`null` usuwa pozycję); import dodaje tylko listy, których serwer nie ma. Każda odpowiedź to cały
  dokument. `GET /api/v1/admin/me` też zawiera `preferences`, więc panel otwiera się już
  z przypięciami, zwiniętymi grupami i w trybie szyny; gdy nie da się ich odczytać, pole ma
  wartość `null`, logowanie mimo to się udaje, a panel niczego nie zapisuje, dopóki późniejszy
  odczyt się nie powiedzie.
- **Na ekranie** `usePageSizePreference(scope)` z `@endora-commerce/admin-kit/lib` daje liście
  zapamiętany rozmiar strony: wystarczy wybrać identyfikator listy (`'catalog-products'`). Dwa
  ekrany o tym samym identyfikatorze dzielą jedną wartość. Wartość jest odczytywana przy otwarciu
  listy, więc zmiana z innego urządzenia obowiązuje od następnego otwarcia.
  `useAdminPreference(key)` i `useAdminPreferencesStatus()` odczytują i zapisują preferencje paska
  bocznego, a `usePageBuilderSettingsPanelPreference()` panel Page
  Buildera; dostarcza je `AuthProvider`, więc nic więcej nie trzeba montować.
- **Bez wpisu w dzienniku audytu.** To osobiste ustawienia interfejsu, a nie dane biznesowe:
  zapisy nie przechodzą przez Command Bus i dziennik audytu ich nie rejestruje.

## Logowanie jako klient

`impersonation-service.ts` realizuje wzorzec przełączenia użytkownika: rozpoczyna nową sesję
przypisaną do docelowego klienta, z zapamiętanym w tle identyfikatorem administratora, i kończy ją
czysto, zapisując `impersonation.end`. Każda czynność wykonana w takiej sesji jest zapisywana w
dzienniku audytu zarówno z `actorAdminUserId`, jak i z `impersonatedCustomerAccountId`.

Wpis `impersonation.start` podaje kształt rozpoczęcia, nigdy jego wartości (zgłoszenie #470):
`hasReason`, `reasonLength`, gdy podano powód, `organizationScoped` (czy rozpoczęcie wskazało
organizację konta) oraz `valueChangeId`. Dziennik audytu to jedna ogólnoplatformowa tabela, którą
czyta każdy z uprawnieniem `audit_log:read`, niezależnie od tego, które organizacje widzi, dlatego
powód wpisany przez administratora jest przechowywany w `admin_impersonation_reasons`,
a `valueChangeId` to identyfikator tego wiersza. Wiersz i wpis są zapisywane w jednej transakcji,
zanim powstanie sesja: rozpoczęcie, które nie powiedzie się przy którymkolwiek zapisie, nie
zostawia żadnego z nich i nikogo nie loguje. Gdy konto klienta zostaje zanonimizowane, jego powody
są usuwane (`impersonation.reasons_erase`, z liczbą usuniętych). Żaden ekran nie pokazuje jeszcze
zapisanego powodu.

**Sklep na innym hoście.** Rozpoczęcie ustawia ciasteczko sesji na hoście API. Sklep działający na
innym hoście (`api.example.com` i `shop.example.com`) go nie widzi, dlatego oba rozpoczęcia, tego
modułu i modułu `customers`, zwracają też `storefrontHandoff`: link do
`/auth/impersonation/complete?code=…` w sklepie kanału sprzedaży, w którym rozpoczęto sesję. Jest to
ustawienie kanału *Adres sklepu* (`sales_channels.storefront_url`), a bez niego `STOREFRONT_BASE_URL`;
nic, co niesie żądanie, go nie wybiera. Sklep wymienia kod w `POST /api/v1/auth/impersonation/exchange`
i ustawia ciasteczko tej samej sesji na własnym hoście. Kod działa raz i przez dwie minuty. Wymienić
go może tylko sklep tego kanału i tylko wtedy, gdy administrator nadal ma `customers:impersonate`,
nie ma ograniczonej widoczności produktów, a sesja nie została zakończona. Każda inna próba
odpowiada `400 IMPERSONATION_HANDOFF_INVALID`, a strona logowania sklepu informuje, że link wygasł.
Przechowywany jest tylko skrót SHA-256 kodu, a sesja jest zaszyfrowana kluczem wyprowadzonym z kodu.
Kod nigdy nie trafia do logów. Zakończenie sesji z paska w sklepie albo z panelu kończy tę jedną
sesję. Na jednym hoście ciasteczko rozpoczęcia i tak trafia do sklepu, więc link od razu otwiera
konto. Dopóki sklep ma sesję wsparcia dla tego klienta, ponowne otwarcie linku także otwiera konto:
drugie kliknięcie, kliknięcie po dwóch minutach i kod odrzucony, bo sklep rozpoznaje inny kanał.
Link wskazuje konto klienta, dla którego jest (`customer`, obok kodu), i liczy się tylko sesja
wsparcia dla tego konta. Komunikat o wygasłym linku widzi przeglądarka bez niej, z sesją wsparcia
innego klienta albo ze zwykłą sesją klienta.

**Ograniczona widoczność produktów.** Gdy moduł `product_visibility_rules` jest włączony,
administrator, którego rola ma ograniczoną widoczność produktów, nie może rozpocząć logowania jako
klient: rozpoczęcie odpowiada `403 FORBIDDEN` z
`details: { reason: "product_visibility_restricted", code: "product_visibility_restricted_impersonation_start" }`,
po sprawdzeniu `customers:impersonate` i przed wyszukaniem klienta lub organizacji. Ta sama odmowa
chroni ścieżkę rozpoczęcia w module `customers`, przez `ImpersonationPort.assertMayStart`. Sesja,
która już trwa, nie jest kończona: działa, dopóki nie zostanie zakończona lub nie wygaśnie, najwyżej
30 dni od rozpoczęcia, i nie kończy jej ani zmiana roli, ani wylogowanie się z panelu
administracyjnego. Kończy ją dezaktywacja administratora lub reset jego hasła.
`GET /api/v1/admin/me` odpowiada `productVisibilityRestricted: true` dla takiego administratora, a w
pozostałych przypadkach pomija to pole, więc panel administracyjny może wyłączyć akcje, których
serwer odmawia. Gdy moduł jest nieobecny lub wyłączony, nikt nie dostaje odmowy, a pola nie ma.
Zasadę opisuje strona *Reguły widoczności produktów*.

## Encje

`AdminUser` (e-mail, passwordHash, stan weryfikacji dwuetapowej, jedno `adminRoleId`,
`status`, usunięcie miękkie przez `deletedAt`).

`AdminUserPreference` (administrator, klucz preferencji, wartość `jsonb`, `updatedAt`) — zob.
*Preferencje panelu administracyjnego*.

`ImpersonationReason` (konto klienta, jego organizacja, administrator, powód, `at`) —
`@CustomerScoped`, jeden wiersz na każde logowanie jako klient rozpoczęte z powodem; zob.
*Logowanie jako klient*.

`AdminRole` (kod, nazwa wyświetlana, JSONB `permissions[]`, `requiresTwoFactor`). Symbol
wieloznaczny `*` daje każde uprawnienie; lista, która go zawiera, jest zapisywana jako dokładnie
`['*']`, a zapisać go może tylko posiadacz `*` (zob. *Zasięg uprawnienia `admin_users:manage`*).

## Punkty rozszerzenia

- **Własne etapy logowania** — miejsce przed weryfikacją hasła w `admin-auth-service.ts`.
- **Odbiorcy audytu logowania jako klient** — każdy wpis audytu z akcją `impersonation.start|end`
  ma tę samą strukturę; raportowanie w dalszych systemach może łączyć dane właśnie po nich.

## Po scaleniu organizacji {#when-organizations-are-merged}

Powody personifikacji zapisane dla duplikatu pozostają takie, jak zostały zapisane: są historią.
Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
