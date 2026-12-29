---
title: Klucze szyfrowania i ponowne szyfrowanie
description: Jak zaszyfrowane wartości wskazują klucz, którym je zapisano, jak konfiguruje się oba klucze szyfrowania i listy poprzednich kluczy, jak zmienić klucz poleceniami reencrypt-secrets i co trzeba mieć w kopii zapasowej.
sidebar_label: Klucze szyfrowania
---

# Klucze szyfrowania i ponowne szyfrowanie

Platforma przechowuje część wartości zaszyfrowanych algorytmem AES-256-GCM: ustawienia sekretne,
sekretne pola konfiguracji poświadczeń, zapisaną kopię tokenu linku każdego feedu produktowego, adres
e-mail przechowywany z dowodem zgody zanonimizowanego klienta oraz każdy zarejestrowany sekret drugiego
składnika (TOTP). Są one zaszyfrowane jednym z dwóch kluczy,
ustawianych w środowisku backendu. Ta strona wyjaśnia, jak zapisana wartość wskazuje swój klucz, jak
konfiguruje się klucze, jak zmienić klucz i ponownie zaszyfrować zapisane wartości oraz co trzeba
mieć w kopii zapasowej.

Wydanie, które wprowadziło identyfikatory kluczy i obecne formaty zapisu, opisuje sekcja
[Rotacja kluczy szyfrowania](../upgrading-an-instance/0.115.0.md#after-0-115-0-rotating-encryption-keys)
w notach aktualizacji do 0.115.0. Ta strona jest stałym opisem; noty aktualizacji dotyczą tej jednej
aktualizacji.

## Co jest zaszyfrowane którym kluczem {#stores}

| Klucz | Co szyfruje | Gdzie jest zapisane | Ponownie szyfruje |
| --- | --- | --- | --- |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | Ustawienia sekretne, dla całej platformy i dla kanałów sprzedaży | `settings.global_value`, `setting_values.value` | `settings reencrypt-secrets` |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | Sekretne pola konfiguracji poświadczeń | `credential_configurations` | `settings reencrypt-secrets` |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | Zapisana kopia tokenu linku każdego feedu produktowego | `product_feeds` | `settings reencrypt-secrets` |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | Adres e-mail przechowywany z dowodem [zgody zanonimizowanego klienta](../modules/customer_accounts.md#consent-proofs) | `customer_communication_consent_proofs.address_envelope` | `settings reencrypt-secrets` |
| `MFA_SECRET_ENCRYPTION_KEY` | Każdy zarejestrowany sekret TOTP, zarówno administratorów, jak i klientów | `mfa_enrolments.secret_ciphertext`, `secret_iv`, `secret_auth_tag` | `mfa reencrypt-secrets` |

Ustawienia sekretne są magazynem jądra (`packages/platform/src/kernel/settings/`); ich polecenie
deklaruje moduł `settings`, bo to on odpowiada za administrację ustawieniami. Sekrety drugiego
składnika należą do modułu `mfa`. Ekrany administratorów modułu
`admin_users` pokazują tylko, czy `MFA_SECRET_ENCRYPTION_KEY` jest skonfigurowany; same nie
przechowują żadnych zaszyfrowanych danych.

Kluczem `SETTINGS_SECRET_ENCRYPTION_KEY` szyfrują wartości cztery moduły, a ponownie szyfruje je
wszystkie jedno polecenie: `settings reencrypt-secrets` obejmuje ustawienia sekretne i wartości, które
zgłaszają w nim `credentials`, `product_feeds` i `customer_accounts`.

## Jak zapisana wartość wskazuje swój klucz {#key-id}

Każda wartość zapisywana obecnie zawiera **identyfikator klucza** (key id), którym ją zaszyfrowano.

- **Identyfikator jest wyliczany, a nie konfigurowany.** To pierwsze 8 znaków szesnastkowych
  skrótu SHA-256 surowego, 32-bajtowego klucza (`encryptionKeyId` w
  `packages/platform/src/kernel/crypto/encryption-key-ring.ts`). Nie ma zmiennej, którą trzeba by
  utrzymywać zgodną z kluczem, a dwa wdrożenia z tym samym kluczem wyliczają ten sam identyfikator.
  Identyfikator wskazuje klucz, nie ujawniając go.
- **Gdzie jest zapisany:**
  - ustawienie sekretne, pole poświadczenia lub token feedu to koperta JSON, której pole `kid` jest
    identyfikatorem klucza, np. `{"v":2,"alg":"aes-256-gcm","kid":"…","iv":"…","ct":"…","tag":"…"}`;
  - bajty `secret_ciphertext` sekretu drugiego składnika zaczynają się 12-znakowym prefiksem
    `v3:<key id>:`.
- **Wersja formatu** mówi też, z czym wartość jest powiązana. Każdą wartość zapisaną dziś da się
  odszyfrować tylko w miejscu, w którym jest zapisana:
  - ustawienie sekretne (`v: 2`) — dane ustawienie oraz wartość dla całej platformy albo wiersz
    jednego kanału sprzedaży;
  - pole poświadczeń (`v: 2`) — wiersz konfiguracji poświadczeń i klucz pola;
  - token feedu (`v: 2`) — wiersz feedu;
  - sekret drugiego składnika (`v3`) — jego rejestracja.

  Wartość skopiowana gdzie indziej nie daje się odszyfrować, dokładnie tak jak uszkodzona. Starsze
  formaty (koperty `v: 1`, prefiksy `v2:` i wartości bez identyfikatora klucza) nie są z niczym
  powiązane i nadal dają się odczytać.
- **Ponowny zapis wartości szyfruje ją dla nowego miejsca.** Własne ścieżki panelu nigdy nie
  kopiują zapisanego szyfrogramu: zduplikowany feed dostaje własny token, a poświadczenie lub
  ustawienie sekretne wpisane ponownie jest szyfrowane dla wiersza, w którym zostaje zapisane.

Aby wyliczyć identyfikator posiadanego klucza, np. żeby ustalić, który z przechowywanych kluczy
wskazuje komunikat:

```bash
printf '%s' "<base64 key>" | base64 -d | sha256sum | cut -c1-8
```

### Jak odczyt wybiera klucz {#key-selection}

Odczyt korzysta z **pęku kluczy** (key ring): bieżącego klucza i kluczy poprzednich (zob.
[Konfiguracja kluczy](#configuring)).

- Wartość **z** identyfikatorem klucza jest odszyfrowywana dokładnie kluczem o tym identyfikatorze,
  bieżącym albo poprzednim.
- Wartość **bez** identyfikatora (zapisana, zanim identyfikatory istniały) jest próbowana bieżącym
  kluczem, a potem każdym poprzednim w podanej kolejności; o tym, który ją otwiera, decyduje znacznik
  uwierzytelniający GCM.
- Wartość, której identyfikator nie pasuje do **żadnego** skonfigurowanego klucza, jest odrzucana
  błędem `EncryptionKeyUnknown` (`ENCRYPTION_KEY_UNKNOWN`). Komunikat podaje identyfikator i
  zmienną do poprawienia:

  ```text
  A stored value was encrypted under key id "<id>", which is neither SETTINGS_SECRET_ENCRYPTION_KEY nor any key in SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS. Add the key whose id is "<id>" to SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS and restart.
  ```

  Żaden inny klucz nie jest próbowany. Co odrzucenie oznacza dla poszczególnych magazynów:
  - **ustawienie sekretne** — odczyt tego ustawienia kończy się błędem, więc moduł skonfigurowany za
    jego pomocą przestaje działać;
  - **pole poświadczenia** — nie da się użyć tej konfiguracji poświadczeń;
  - **token feedu** — panel pokazuje link feedu zamaskowany; sam feed nadal działa pod linkiem,
    który mają już jego odbiorcy. Wygeneruj nowy token, aby link znów był widoczny;
  - **sekret drugiego składnika** — kodu nie da się sprawdzić, więc to konto nie może dokończyć
    logowania z drugim składnikiem.

Każda nowa wartość jest zapisywana wyłącznie bieżącym kluczem.

## Konfiguracja kluczy {#configuring}

| Zmienna | Deklarowana w | Wartość |
| --- | --- | --- |
| `SETTINGS_SECRET_ENCRYPTION_KEY` | `packages/platform/src/env/index.ts` | Bieżący klucz: 32 losowe bajty, base64 |
| `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` | `packages/platform/src/env/index.ts` | Poprzednie klucze, rozdzielone przecinkami, każdy w tej samej postaci |
| `MFA_SECRET_ENCRYPTION_KEY` | Manifest modułu `mfa` | Bieżący klucz: 32 losowe bajty, base64 |
| `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS` | Manifest modułu `mfa` | Poprzednie klucze, rozdzielone przecinkami, każdy w tej samej postaci |

- Klucz wygenerujesz poleceniem `openssl rand -base64 32`.
- Obie zmienne `_PREVIOUS` zostawiaj puste, chyba że trwa rotacja. Białe znaki wokół każdego wpisu
  są obcinane, a puste wpisy pomijane.
- Backend i każdy proces workera odczytują zmienne przy starcie, więc zmiana działa po restarcie.
  `deploy/compose.prod.yml` przekazuje wszystkie cztery do backendu, a `deploy/.env.prod.example` je
  wymienia.
- Klucz, który po zdekodowaniu nie ma 32 bajtów, jest odrzucany. Dla bieżącego klucza komunikat to
  `SETTINGS_SECRET_ENCRYPTION_KEY is misconfigured — it must decode to 32 bytes (got N)…` albo
  `MFA_SECRET_ENCRYPTION_KEY must decode to 32 bytes (got N).`; dla poprzedniego klucza komunikat
  wskazuje zmienną `_PREVIOUS`.
- Ponowne podanie bieżącego klucza w `_PREVIOUS` albo dwukrotne podanie tego samego klucza nic nie
  psuje. Dwa **różne** klucze o tym samym identyfikatorze są odrzucane z prośbą o wygenerowanie
  nowego klucza, bo odczyt nie potrafiłby ich rozróżnić.

Co się dzieje, gdy bieżącego klucza brakuje, i jak produkcja sprawdza klucze przy starcie, opisuje
sekcja [B1. Wygeneruj wszystkie sekrety od nowa dla tego wdrożenia](../deployment/first-deployment-checklist.md#b1-wygeneruj-wszystkie-sekrety-od-nowa-dla-tego-wdrożenia) strony *Lista kontrolna pierwszego wdrożenia produkcyjnego*.

**Samo ustawienie nowego bieżącego klucza niczego ponownie nie szyfruje.** Bez starego klucza w
`_PREVIOUS` każda wartość nim zapisana jest odrzucana, jak opisano wyżej.

## Rotacja klucza {#rotating}

Kolejność jest zawsze ta sama: **kopia zapasowa, dodanie nowego klucza z zachowaniem możliwości
odczytu starym, ponowne szyfrowanie, weryfikacja, wycofanie starego klucza.** Poniższe kroki
dotyczą `SETTINGS_SECRET_ENCRYPTION_KEY`; dla `MFA_SECRET_ENCRYPTION_KEY` wykonaj te same kroki ze
zmiennymi `MFA_` i samym poleceniem `mfa reencrypt-secrets`. Oba klucze są niezależne i można je
zmieniać w różnym czasie.

1. **Zrób kopię zapasową bieżącego klucza i bazy danych** (zob.
   [Co mieć w kopii zapasowej](#backups)).
2. **Wygeneruj nowy klucz**: `openssl rand -base64 32`. Zapisz go tam, gdzie przechowujesz bieżący,
   zanim ustawisz go gdziekolwiek.
3. **Ustaw nowy klucz jako bieżący, a stary przenieś na listę poprzednich**, w środowisku, które
   odczytują backend i jego workery:

   ```bash
   SETTINGS_SECRET_ENCRYPTION_KEY=<new key>
   SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS=<old key>
   ```

   Jeśli wcześniejsza rotacja nie została dokończona, zostaw na liście także jej klucze, rozdzielone
   przecinkami.
4. **Uruchom ponownie każdy proces backendu i workera.** Od tej chwili każda nowa wartość jest
   zapisywana nowym kluczem, a wartości zapisane starym nadal dają się odczytać.
5. **Najpierw policz, potem zaszyfruj ponownie.** Uruchom polecenie najpierw z `--dry-run`,
   potem bez tej opcji (jak uruchomić polecenie tam, gdzie działa Twoja instancja:
   [Uruchamianie poleceń](#running)):

   ```bash
   pnpm run cli settings reencrypt-secrets --dry-run
   pnpm run cli settings reencrypt-secrets
   ```

6. **Sprawdź wynik.** Uruchom polecenie drugi raz. W każdym podsumowaniu *re-encrypted*
   i *unreadable* muszą wynosić `0`, a polecenie musi zakończyć się kodem `0`. Jeśli cokolwiek jest *unreadable*, zob.
   [Gdy wartości nie da się odczytać](#unreadable); nie przechodź dalej, dopóki tego nie rozwiążesz.
7. **Wycofaj stary klucz.** Opróżnij `SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS` i uruchom ponownie
   każdy proces backendu i workera. Każda zapisana wartość daje się teraz odczytać samym nowym
   kluczem. Stary klucz przechowuj razem z kopiami zapasowymi wykonanymi przed krokiem 5 (zob.
   [Co mieć w kopii zapasowej](#backups)).

`settings reencrypt-secrets` usuwa też ze współdzielonej pamięci podręcznej ustawień wpisy kodów
ustawień, które ponownie zaszyfrował. Działający proces może trzymać ich kopię w pamięci aż do
restartu w kroku 7 — to kolejny powód, by tego restartu nie pomijać.

## Polecenia `reencrypt-secrets` {#commands}

Każdy klucz ma jedno polecenie: `settings reencrypt-secrets` i `mfa reencrypt-secrets`. Oba korzystają
z jednej implementacji w `packages/platform/src/kernel/crypto/reencryption.ts` i przyjmują te same
argumenty:

```text
<module> reencrypt-secrets [--dry-run] [--batch-size=<n>]
```

| Argument | Działanie |
| --- | --- |
| `--dry-run` | Liczy, co zrobiłoby uruchomienie, i niczego nie zapisuje |
| `--batch-size=<n>` | Liczba wierszy wczytywanych i zatwierdzanych w jednej partii; dodatnia liczba całkowita, domyślnie `500` |
| `--help` | Wypisuje opis użycia polecenia i kończy się kodem `0` |

Każdy inny argument jest odrzucany: `Unknown argument: <arg>. Accepted: --dry-run, --batch-size=<n>.`

| Polecenie | Co wykonuje |
| --- | --- |
| `settings reencrypt-secrets` | `packages/platform/src/kernel/settings/secret-reencryption.ts` dla ustawień sekretnych, a potem każdy magazyn zgłoszony w `secretReencryptionRegistry` |
| `mfa reencrypt-secrets` | Sekrety drugiego składnika modułu `mfa` |
| `credentials reencrypt-secrets`, `product_feeds reencrypt-secrets` | Dawne nazwy polecenia `settings reencrypt-secrets`. Każde uruchamia to polecenie z tymi samymi argumentami i o tym informuje. Zostaną usunięte w następnym wydaniu |

Moduł, który przechowuje własne wartości pod kluczem `SETTINGS_SECRET_ENCRYPTION_KEY`, zgłasza
`SecretReencryptionStore` w `secretReencryptionRegistry` przy starcie; polecenie obejmuje je od tej
chwili.

### Uruchamianie poleceń {#running}

| Gdzie | Jak uruchomić |
| --- | --- |
| Katalog główny instancji (zbudowanej przez `endora new` lub instalator) | `pnpm run cli <module> reencrypt-secrets` |
| Kopia robocza tego repozytorium | `pnpm --filter backend run cli -- <module> reencrypt-secrets` |
| Serwer z `deploy/compose.prod.yml` | `docker compose --env-file .env -f compose.prod.yml run --rm backend node dist/cli.js <module> reencrypt-secrets` |

`pnpm run cli --list` wypisuje wszystkie polecenia dostępne w instancji. Polecenie odczytuje klucze
z tych samych zmiennych środowiskowych co backend, więc uruchamiaj je w środowisku, w którym działa
backend.

### Co robi polecenie {#what-it-does}

- Przechodzi każdą tabelę w kolejności identyfikatorów, partia po partii, i ocenia każdą zapisaną
  wartość:
  - **already current** — zostaje bez zmian: wartość w bieżącym formacie pod bieżącym kluczem;
  - **re-encrypted** — odszyfrowana kluczem, który wskazuje jej identyfikator (a bez identyfikatora
    pierwszym kluczem, który ją otwiera), i zaszyfrowana bieżącym kluczem;
  - **unreadable** — zostaje dokładnie w zapisanej postaci.
- Każde polecenie zapisuje bieżący format, powiązany z miejscem zapisu wartości, i sprawdza każdą
  wartość, odszyfrowując ją ponownie przed zapisaniem. Zgłasza wartość jako *unreadable*, gdy nie
  otwiera jej żaden skonfigurowany klucz albo gdy jej nowa wartość nie odszyfrowuje się z powrotem
  do tego samego tekstu jawnego.
- Wartość w starszym formacie jest szyfrowana ponownie nawet wtedy, gdy jest już pod bieżącym
  kluczem, więc pierwsze uruchomienie po aktualizacji może pokazać *re-encrypted* bez zmiany
  klucza.
- `settings reencrypt-secrets` szyfruje też ustawienie sekretne, które wciąż przechowuje tekst
  jawny — tak samo jak uzupełnianie przy starcie w
  `packages/platform/src/kernel/settings/plaintext-secret-backfill.ts`. Pusta wartość jest pomijana
  i nie jest liczona. W przypadku ustawień sekretnych wartości dla całej platformy są obsługiwane w
  jednej partii; `--batch-size` dotyczy wierszy dla kanałów.
- Po ustawieniach sekretnych `settings reencrypt-secrets` wypisuje takie samo podsumowanie dla każdego innego
  magazynu, który obejmuje. Magazyn wyłączonego modułu jest wymieniany i zostaje bez zmian, a polecenie
  kończy się kodem `1`: zachowaj poprzedni klucz, dopóki nie włączysz modułu i nie uruchomisz polecenia
  ponownie.
- Feed bez zapisanego tokenu i dowód przechowywany bez adresu są pomijane i nie są liczone.
- Każda partia jest zatwierdzana, zanim zostanie wczytana następna. Całe uruchomienie nie jest
  objęte jedną transakcją.

**Idempotentne i wznawialne.** Wartość, którą polecenie uznaje za *already current*, zostaje bez
zmian, więc drugie uruchomienie niczego ponownie nie szyfruje. Jeśli uruchomienie przerwie się w
połowie, zatwierdzone partie pozostają zatwierdzone; uruchom polecenie jeszcze raz, a zajmie się
resztą.

### Co wypisuje polecenie {#output}

Trzy liczniki pod wierszem z identyfikatorem bieżącego klucza:

```text
Stored secret setting values, current key id <id>:
  re-encrypted:    <n>
  already current: <n>
  unreadable:      <n>
```

Przedmiotem jest `secret setting values`, `secret credential fields`, `feed tokens`,
`e-mail addresses of consent proofs` albo `second-factor secrets`. Przebieg próbny wypisuje nad tym jeden wiersz:
`Dry run: the counts below are what a run would do; nothing was written.`

Każda nieczytelna wartość dodaje wcięty wiersz z miejscem zapisu i przyczyną:

| Wartości | Miejsce |
| --- | --- |
| Ustawienia sekretne | `setting <code> (global value): …` albo `setting <code> (value <row id>): …` |
| Pola poświadczeń | `configuration <code> (field <field>): …` |
| Tokeny feedów | `feed "<name>" (<id>): …` |
| Dowody zgody | `consent proof <id>: …` |
| Sekrety drugiego składnika | `enrolment <id>: …` |

Przyczyna po dwukropku to jedna z:

- `written under key id "<id>", which is not configured`
- `does not decrypt under the key with id "<id>"`
- `records no key id and no configured key decrypts it`
- `its re-encryption under the key with id "<id>" does not read back`
- `its location cannot be bound: …` (poświadczenia i feedy produktowe: wartość zapisana w miejscu,
  z którym nie da się jej powiązać, np. pod pustym kluczem pola; uruchomienie trwa dalej)

### Kody wyjścia {#exit-codes}

| Kod | Znaczenie |
| --- | --- |
| `0` | Każda wartość jest aktualna albo została ponownie zaszyfrowana; nic nie jest nieczytelne |
| `1` | Co najmniej jedna wartość jest nieczytelna — także w przebiegu próbnym, więc przebieg próbny wykrywa je, zanim cokolwiek zostanie zapisane |
| `1` | Zmienna bieżącego klucza nie jest ustawiona (`<VARIABLE> is not set: there is no current key to re-encrypt under.`), argument został odrzucony albo uruchomienie się nie powiodło |
| `1` | Tylko `settings reencrypt-secrets`: moduł przechowujący wartości pod tym kluczem jest wyłączony, więc zostały bez zmian |
| `3` | Moduł deklarujący polecenie jest wyłączony w tej instancji, więc jego polecenia się nie uruchamiają |

Wyłączony moduł zachowuje zapisane wartości pod kluczem, którym je zapisano. Włącz go na czas
uruchomienia polecenia albo trzymaj poprzedni klucz w `_PREVIOUS`, dopóki tego nie zrobisz.

### Gdy wartości nie da się odczytać {#unreadable}

- **`written under key id "<id>", which is not configured`** — klucza o tym identyfikatorze nie ma
  w żadnej ze zmiennych. Znajdź go wśród przechowywanych kluczy (identyfikator każdego wyliczysz jak
  w sekcji [Jak zapisana wartość wskazuje swój klucz](#key-id)), dodaj go do zmiennej `_PREVIOUS`,
  uruchom ponownie procesy i powtórz polecenie.
- **`does not decrypt under the key with id "<id>"`** albo **`records no key id and no configured
  key decrypts it`** — wartość jest uszkodzona, została skopiowana z innego miejsca albo zapisano ją
  kluczem, którego już nie masz. Ponowne szyfrowanie jej nie odzyska: wprowadź wartość jeszcze raz
  (ustawienie sekretne lub pole poświadczenia zapisz ponownie w panelu), wygeneruj nowy token feedu
  albo zresetuj drugi składnik konta, aby jego właściciel zarejestrował go ponownie.

## Co mieć w kopii zapasowej {#backups}

- **Przede wszystkim same klucze.** Przechowuj `SETTINGS_SECRET_ENCRYPTION_KEY` i
  `MFA_SECRET_ENCRYPTION_KEY` poza serwerem, oddzielnie od kopii bazy danych. Nowy klucz zapisz tam,
  zanim ustawisz go w środowisku.
- **Bazę danych przed ponownym szyfrowaniem.** Zrób kopię przed krokiem 5 rotacji oraz przed
  pierwszym uruchomieniem dowolnego polecenia `reencrypt-secrets` po aktualizacji.
  Wydanie starsze niż to, które zapisało bieżący format, nie potrafi go odczytać, więc ta kopia
  umożliwia też powrót do poprzedniej wersji.
- **Stary klucz — tak długo, jak przechowujesz kopie wykonane przed jego wycofaniem.** Kopia
  zawiera wartości zaszyfrowane kluczem, który był bieżący w chwili jej wykonania. Jej odtworzenie
  wymaga tego klucza, w zmiennej bieżącej albo w `_PREVIOUS`.
- **Co kosztuje utrata klucza.** Bez klucza, którym wartość zapisano, nic jej nie odszyfruje:
  - każde ustawienie sekretne i pole poświadczenia zapisane tym kluczem trzeba wprowadzić ponownie;
  - link każdego feedu jest pokazywany zamaskowany, dopóki nie wygenerujesz nowego tokenu;
  - żadnego sekretu drugiego składnika zapisanego tym kluczem nie da się już sprawdzić, więc każde
    takie konto wymaga zresetowania drugiego składnika. Jeśli `MFA_SECRET_ENCRYPTION_KEY` zostanie
    całkiem usunięty, backend przy każdym starcie zapisuje w dzienniku, ilu rejestracji nie da się
    sprawdzić. Usunięcie klucza wyłącza logowanie z drugim składnikiem dla tych kont; po
    przywróceniu klucza zarejestruj je ponownie.
- **Tekst jawny w starszych kopiach.** Gdy uzupełnianie przy starcie zaszyfruje ustawienie sekretne
  zapisane tekstem jawnym, zapisuje w dzienniku kody tych ustawień. Kopie zapasowe i migawki Redis
  wykonane przed tym startem wymieniaj lub usuwaj zgodnie ze swoją polityką retencji, a wartości
  wymienione w dzienniku rozważ do wymiany.
