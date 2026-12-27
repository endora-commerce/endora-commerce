---
title: Command Bus (jednolity audyt zapisów i cofanie zmian)
---

# Command Bus

Wrażliwe zapisy są audytowane przez **ścieżkę poleceń zapewnianą przez framework**, a nie przez
ręcznie wstawiane wywołania audytu. Wrażliwa zmiana — utworzenie, aktualizacja lub usunięcie
rekordu domenowego — wykonuje się jako nazwane **polecenie** (Command) przez `CommandBus`, który
jest jedynym, gwarantowanym autorem jej wpisu w dzienniku audytu. Usługi w modułach przeniesionych
na ten mechanizm nigdy nie wywołują zapisu audytu bezpośrednio.

## Co gwarantuje wykonanie polecenia

`commandBus.run(command)` wykonuje w **jednej** transakcji, na osobnym forku EntityManagera z
kontekstem tenanta:

1. ustala użytkownika z bieżącego `TenantContext` (z odmową w razie wątpliwości — bez kontekstu
   rzuca wyjątek, zanim cokolwiek zapisze; użytkownik nigdy nie pochodzi z treści żądania);
2. zapamiętuje stan przed zmianą, wykonuje zapis na transakcyjnym `em` i w tej samej transakcji
   zapisuje **dokładnie jeden** wpis audytu;
3. buforuje opcjonalne zdarzenie domenowe i wysyła je **raz, po zatwierdzeniu** transakcji.

Zatwierdzone polecenie zapisuje więc jeden wiersz audytu i raz emituje zdarzenie; wycofane polecenie
nie zapisuje wiersza audytu i nie emituje zdarzenia. Zapis, wpis audytu i zdarzenie nigdy nie mogą
sobie przeczyć.

### Praca, która musi poczekać na zatwierdzenie: `EventBus.afterScope`

Zdarzenie jest wstrzymywane, ponieważ `CommandBus.run` obejmuje swoją transakcję zakresem
`EventBus.run`, a zakres buforuje każde `emit()`, dopóki jego funkcja się nie zakończy. Zapis, który
musi zrobić coś **jeszcze** dopiero po zatwierdzeniu — na przykład usunąć z pamięci podręcznej dane,
które zatwierdzenie czyni nieaktualnymi — odkłada to do tego samego zakresu przez
`eventBus.afterScope(fn)`:

- wewnątrz zakresu `fn` trafia do kolejki najbardziej wewnętrznego z nich. Gdy zakres zakończy się
  powodzeniem, funkcje z kolejki są wykonywane po kolei, każda z oczekiwaniem na wynik, i dopiero
  **potem** wysyłane są zbuforowane zdarzenia — subskrybent nigdy nie zobaczy tego, co `fn` miała
  zastąpić;
- jeśli zakres zgłosi błąd, kolejka jest odrzucana razem ze zdarzeniami;
- poza jakimkolwiek zakresem `fn` jest wykonywana od razu, z oczekiwaniem na wynik.

Odłożona funkcja jest odizolowana tak samo jak procedura obsługi zdarzenia: jeśli zgłosi błąd,
błąd jest zapisywany w logu, pozostałe odłożone funkcje nadal są wykonywane, a zbuforowane zdarzenia
nadal są wysyłane. Zakres nie kończy się błędem, ponieważ zapis został już zatwierdzony. Moduł zapisujący przynależność do kanałów sprzedaży używa
jej do usunięcia wpisu z pamięci podręcznej dostępu, gdy wywołujący przekazuje `em` swojej transakcji
(zgłoszenie #1926). Zwykłe `em.transactional(...)` poza poleceniem nie ma własnego zakresu; aby
uzyskać tę samą kolejność, należy objąć je wywołaniem `eventBus.run(...)`.

To nie jest procedura `afterCommit`: te są deklarowane dla akcji z hookami i wykonywane później z
kolejki dostarczeń, co najmniej raz i w dowolnej kolejności — to właściwy kontrakt dla zewnętrznego
efektu ubocznego i niewłaściwy dla usunięcia danych z pamięci podręcznej, od którego zależy już
następne żądanie.

## Budowa polecenia

```ts
interface Command<TResult> {
  action: string;         // dot-namespaced, e.g. 'product.update', 'credit_limit.adjust'
  objectType: string;     // e.g. 'product'
  objectId: string;
  capture?(ctx): Promise<AuditState>;                 // optional pre-state
  run(ctx): Promise<{ result: TResult; before?; after?; skipAudit? }>;
  event?(result): CommandEvent | undefined;           // dispatched once on commit
  hookData?(result): unknown;                         // required when the action is hookable
  outboxData?(result): OutboxData;                    // afterCommit data, ids and codes only
  extensions?: Record<string, unknown>;               // caller input for hook modules, by module id
}
```

`skipAudit: true` pozwala poleceniu, które zdecydowało, że **niczego** nie zmieni, zatwierdzić
transakcję bez wiersza audytu (wynik biznesowy „nic do zrobienia”), dzięki czemu reguła „brak
zapisu ⇒ brak audytu” pozostaje prawdziwa.

## Dwie ścieżki audytu

Wpis audytu zapisują dwa mechanizmy, a gwarancję pokrycia spełnia tylko pierwszy (zob. niżej);
oba zapisują **jeden** wpis audytu w tej samej transakcji i ustalają użytkownika z bieżącego `TenantContext`:

- **`CommandBus.run(command)`** — zarządza własną transakcją. Używaj go, gdy zapis da się wyrazić
  jako samodzielną jednostkę pracy (to ścieżka domyślna i jedyna, która obsługuje cofanie zmian i
  buforowane zdarzenia domenowe).
- **`recordAuditFromContext(auditLog, em, input)`** — lżejsze uzupełnienie
  (`packages/platform/src/commands/audit-from-context.ts`). Zapisuje wpis audytu w `em`, którym
  wywołujący już dysponuje, a zatwierdza go istniejące wywołanie `flush()`. Używaj go, gdy zapis
  już działa we własnej transakcji albo w `persist(...).flush()` i nie da się go objąć transakcją
  Command Busa bez przebudowy. Użytkownik jest tu ustalany w miarę możliwości: bez kontekstu (np.
  w workerze, który go nie otworzył) zapisuje puste identyfikatory użytkownika zamiast rzucać
  wyjątek, więc zapisy w tle też są audytowane. Kod, który *musi* znać użytkownika, używa Command
  Busa. Żądanie anonimowe nie jest takim przypadkiem: ma kontekst systemowy, więc zapis przed
  zalogowaniem, na przykład samodzielna rejestracja w storefroncie, działa jako polecenie
  (`organization.register`) z pustym użytkownikiem.

Wiele starszych zapisów w modułach korzysta z małej prywatnej metody pomocniczej
`#audit(em, action, objectId, before, after)`, delegującej do `recordAuditFromContext`, dzięki
czemu wywołanie audytu zajmuje w każdym miejscu zapisu jeden wiersz. Od zgłoszenia #1383 kontrola
pokrycia nie uznaje tego za pokrycie: każde takie miejsce jest zgłaszane jako `hand-written-audit`,
a miejsca sprzed tej reguły są wpisane do rejestru, dopóki ich zapisy nie staną się poleceniami
(zob. *Kontrola pokrycia* niżej). Nowy zapis wykonuje się jako polecenie. `recordAuditFromContext`
pozostaje prymitywem wyłącznie dla wiersza, który kontrola akceptuje z komentarzem
`command-coverage-ignore`; jakie to wiersze, opisuje w jednym miejscu nagłówek pliku
`packages/cli/src/rules/command-coverage.ts`.

## Co zawiera wpis audytu

Dziennik audytu to jedna tabela całej platformy, czytana z jednym uprawnieniem
(`audit_log:read`) bez względu na to, które Organizacje czytający widzi. Dlatego dla **rekordu
o zakresie dzierżawcy** (encji `@OrgScoped`, `@CustomerScoped`, `@TransitivelyScoped` lub
`@RuleScoped`) stan przed i po zapisany przez polecenie zawiera **nazwy i strukturę, nigdy
wartości**: identyfikatory, numery dokumentów, kody statusów i inne kody, wartości logiczne,
liczniki, daty oraz `changedFields` / `changedCustomFields`, czyli listę tego, co się zmieniło.
Tytuły, opisy, kwoty, wartości pól własnych, dane osobowe ani identyfikator Organizacji lub Konta
klienta, do którego rekord należy, do niego nie trafiają. Moduł, którego historia rekordu pokazuje
wartości, trzyma je we własnym magazynie, zapisywanym w tym samym poleceniu i czytanym wyłącznie
przez ścieżkę dostępu rekordu z jego zakresem; wpis audytu wskazuje ten wiersz przez
`valueChangeId`. Rekordy globalne platformy (katalog, ustawienia, słowniki) nadal mogą zapisywać
wartości. Regułę i obowiązek testowy opisuje w repozytorium `specs/conventions/audit-state.md`
(zgłoszenie #470).

## Hooki modułów (`beforeCommit`) {#command-hooks-beforecommit}

Moduł może brać udział w **zapisie innego modułu** bez jego forkowania, ale tylko w zapisie, który
moduł-właściciel otworzył dla hooków. Właściciel **deklaruje** akcję polecenia jako dostępną dla
hooków: publikuje typowaną referencję w `@endora-commerce/contracts` i wymienia ją w
`hookableActions` swojego manifestu. `organizations` deklaruje kilka; wymienia je strona modułu. Każdy
moduł — moduł rdzenia, moduł nakładki wdrożenia albo zainstalowany pakiet — rejestruje wtedy hook:

```ts
import { ORGANIZATION_HOOKABLE_ACTIONS as ORG } from '@endora-commerce/contracts';
import { CommandHookRefusal } from '@endora-commerce/platform/commands';

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks([
    {
      id: 'refuse-unserved-country',
      on: ORG.register,
      phase: 'beforeCommit',
      handler: ({ data }) => {
        if (!SERVED.has(data.organization.registeredAddress.country)) {
          throw new CommandHookRefusal(409, ACME_COUNTRY_NOT_SERVED, 'We do not serve this country.');
        }
      },
    },
  ]);
}
```

**Kiedy działa.** Wewnątrz transakcji polecenia, po `run` właściciela i przed jego wpisem audytu:
`capture → run → hooki → wpis audytu → zdarzenie → commit`. Hook dostaje zadeklarowane przez
właściciela `data` (typowane przez referencję, odzwierciedlające niezatwierdzony zapis), to samo
`em` i tego samego aktora oraz `ctx.run(child)`, by uruchomić w tej samej transakcji własne
polecenie albo polecenie innego właściciela, z jego własnym wpisem audytu.

**Weto.** Hook odmawia, rzucając `HttpError` z kodem, który jego moduł deklaruje i tłumaczy
(`CommandHookRefusal` to czytelniejsza podklasa). Całe polecenie jest wycofywane — wiersz
właściciela, każde polecenie potomne, każdy wpis i zdarzenie — a wywołujący dostaje ten status i
kod. Każdy inny wyjątek również wycofuje zapis i daje odpowiedź `500`.

**To, co hook zapisał, jest nazwane w jedynym wpisie właściciela.** Hook zapisujący własne tabele
wywołuje `ctx.noteAuditChanges(['x_acme_erp_code'])`, a wpis właściciela dostaje
`stateAfter.extensions.<moduleId>.changedFields`. Tylko nazwy: szyna odrzuca wszystko, co nie jest
nazwą pola, więc reguła „nazwy, nie wartości” w audycie obowiązuje także hooki. Zgłoszone zmiany
wymuszają wpis: jeśli właściciel odpowiedział `skipAudit`, a hook zgłosił zapis, wpis i tak powstaje,
z `stateBefore: null` i `stateAfter: { extensions }`.

**Dane rozszerzeń.** Wywołujący może przekazać w poleceniu `extensions: { <moduleId>: … }`. Każdy
hook widzi tylko fragment własnego modułu jako `ctx.extension` i sam go waliduje. Klucz, którego nie
przejmuje żaden obecny moduł z hookiem na tej akcji, jest odrzucany kodem
`422 COMMAND_EXTENSION_UNCLAIMED`, zanim cokolwiek zostanie zapisane, więc literówka albo wyłączony
moduł nigdy nie gubią danych po cichu. `currentCommandHookOrigin()` mówi kodowi na ścieżce
asynchronicznej hooka, który hook właśnie działa.

**Wyłączony znaczy wyłączony.** Hook, którego moduł jest wyłączony — na dowolnej z dwóch osi
obecności — jest pomijany dla danego polecenia; decyzja zapada przy każdym wywołaniu, bez
restartu. Zapis zachowuje się tak, jakby modułu nie zainstalowano.

**Polecenia operatora nie uruchamiają hooków.** Command Bus, który polecenie operatora buduje dla
siebie poza aplikacją — dziś polecenia cyklu życia rozszerzeń schematu — nie ma rejestru hooków,
więc jego polecenia nie uruchamiają żadnego hooka `beforeCommit` i nie kolejkują żadnego
dostarczenia `afterCommit`. Nadal są audytowane. Ta sama szyna nie uruchamia też
[middleware poleceń](#command-middleware).

**Kompozycja odrzuca to, czego nie da się uporządkować albo co nie jest oferowane.** Przy starcie,
po rejestracji wszystkich modułów i przed jakimkolwiek hookiem startowym, platforma odrzuca: hook na
akcji, której nie deklaruje żaden moduł; fazę, której właściciel nie oferuje; jedną akcję
zadeklarowaną przez dwa moduły; powtórzony identyfikator hooka w module; moduł z hookiem, którego
`dependencies` w manifeście nie sięgają właściciela; oraz dwa moduły z hookami na jednej akcji bez
ścieżki zależności między nimi. Hooki działają w kolejności zależności (moduł po każdym module, od
którego zależy; hooki jednego modułu w kolejności rejestracji). Gdy dwa moduły są niezależne,
kolejność ustala wdrożenie w swoim `divergence.ts`:

```ts
commandHookOrder: { 'organization.register': ['acme_erp', 'acme_crm'] }, // first runs first
```

Wpis sprzeczny z zależnością jest odrzucany. Hooki pojawiają się w raporcie rozbieżności wdrożenia
jako `command-hook`, a `GET /api/v1/admin/command-hooks` (za uprawnieniem `platform.modules.read`)
zwraca bieżący plan wykonania.

**Zasady dla autorów hooków.** Zapisuj tylko tabele własnego modułu albo uruchamiaj polecenie
właściciela przez `ctx.run` — nigdy tabelę innego modułu. Nie wywołuj usług zdalnych: transakcja
jest otwarta, a wolny hook trzyma blokady wierszy właściciela. Hook zagnieżdżający polecenia, które
powtarzają się we własnym łańcuchu, albo zagnieżdżający głębiej niż osiem poziomów, jest
odrzucany kodem `500 COMMAND_HOOK_CYCLE`.

**Zasady dla właścicieli.** Deklaruj tylko polecenie, którego `run` jest kompletny i które nie jest
odwracalne (cofnięcie przywraca tylko to, co zapisał właściciel). Dostarcz `hookData` — szyna
odrzuca polecenie z hookami bez niego (`500 COMMAND_HOOK_DATA_MISSING`) — oraz `outboxData` dla fazy
`afterCommit` (odrzucane tak samo) i sprawdzaj każde zadeklarowane polecenie wobec jego referencji funkcją
`expectHookableCommand` z `@endora-commerce/test-kit/command-hooks`. Nazwa akcji, fazy i typy danych
są publicznym kontraktem.

**Przestrzeń nazw należy do jednego modułu.** Przestrzeń nazw akcji to jej część przed pierwszą
kropką (`organization` w `organization.register`). Każda akcja z hookami, którą moduł deklaruje,
leży w przestrzeni nazw, w której żaden inny moduł nie deklaruje akcji z hookami: akcje modułu
nakładki lub pakietu nazywaj we własnej przestrzeni nazw, nigdy w przestrzeni modułu rdzenia.
Platforma odczytuje właściciela akcji z jej przestrzeni nazw, gdy żaden manifest nie wskazuje go
inaczej, na przykład dla zapisu objętego tylko kontrolą reguł pól, którego żaden manifest nie
wymienia w `ruleCheckActions`. Dlatego przy starcie odrzuca dwa moduły deklarujące akcje z hookami
w jednej przestrzeni nazw kodem `shared-action-namespace`, wskazując oba moduły i przestrzeń nazw.

## Po zatwierdzeniu: odbiorcy `afterCommit` i kolejka dostarczeń {#aftercommit-outbox}

Praca, która musi się wykonać **po** zapisie właściciela — na przykład powiadomienie systemu ERP o
rejestracji organizacji — trafia do odbiorcy `afterCommit` na tej samej zadeklarowanej akcji.
Rejestruje się go tym samym wywołaniem `ctx.commandHooks` i nigdy nie jest uruchamiany wewnątrz
zapisu:

```ts
import { ORGANIZATION_HOOKABLE_ACTIONS as ORG } from '@endora-commerce/contracts';
import { PermanentOutboxFailure } from '@endora-commerce/platform/commands';

ctx.commandHooks([
  {
    id: 'notify-erp',
    on: ORG.register,
    phase: 'afterCommit',
    handler: async ({ messageId, data, causation }) => {
      const answer = await erp.registered(data.organizationId, { idempotencyKey: messageId });
      if (answer.rejected) throw new PermanentOutboxFailure('acme-erp-rejected', answer.reason);
    },
  },
]);
```

**Zapisywane w transakcji właściciela.** Dla każdego obecnego odbiorcy `afterCommit` szyna poleceń
zapisuje jeden wiersz w platformowej tabeli `command_outbox`, na `em` samego polecenia, po wpisie
audytu: `capture → run → hooki → wpis audytu → zdarzenie → wiersze kolejki dostarczeń → zatwierdzenie`. Wiersze
zatwierdzają się razem z zapisem albo wcale — wycofane polecenie nie zostawia żadnego — a odbiorca,
którego moduł jest wyłączony, nie dostaje wiersza. Polecenie, które niczego nie zapisało, też nie
zostawia żadnego: gdy właściciel odpowiedział `skipAudit`, a żaden hook nie zgłosił zapisu, hooki
`beforeCommit` już zadziałały, ale nie ma o czym powiadamiać. Na tym polega różnica wobec subskrybenta zdarzeń,
który działa „w miarę możliwości” w procesie żądania po zatwierdzeniu i ginie, jeśli ten proces
zakończy się wcześniej.

**Tylko identyfikatory i kody.** Wiersz przechowuje `outboxData` właściciela, czyli listę 1 z
`audit-state.md`: identyfikatory, kody, wartości logiczne, liczniki, daty i nazwy pól. Tabela jest
globalna dla platformy, więc szyna odrzuca dane kolejki dostarczeń z zagnieżdżonym obiektem albo z ciągiem
dłuższym niż kod lub zawierającym białe znaki albo `@` (adres e-mail to jedyna dana osobowa o kształcie
kodu) — podaje klucz, nigdy wartość. Wszystko inne odbiorca
odczytuje ponownie przez porty właściciela.

**Dostarczane co najmniej raz.** Tabelę opróżnia proces roboczy: harmonogram zadań BullMQ uruchamia
się co 10 sekund, a zatwierdzenie, które zapisało wiersze, dodaje jeszcze jedno zdeduplikowane
wybudzenie, na które szyna nie czeka. Jeśli w chwili zatwierdzenia Redis nie działa, ginie
wybudzenie, a nie wiersz: dostarczy go następny cykl. Wiersze są pobierane przez
`for update skip locked` z pięciominutową dzierżawą, więc dwa procesy robocze nigdy nie przekażą
jednego wiersza dwóm odbiorcom naraz. Partia jest dostarczana wiersz po wierszu w ramach dzierżawy
uzyskanej przy pobraniu, a wiersz, na który kolej przychodzi po jej wygaśnięciu, zostaje dla
następnego odzyskania, zamiast być dostarczony z opóźnieniem. Pojedynczy odbiorca, który sam działa
dłużej niż dzierżawa, może jednak zobaczyć swój wiersz odzyskany i dostarczony ponownie, zanim
skończy, więc odbiorca może zostać uruchomiony dwa razy: deduplikuj po `messageId`, czyli identyfikatorze wiersza, stałym
między ponownymi próbami.

**W kontekście organizacji.** Każdy wiersz jest dostarczany w zakresie przypiętym do organizacji,
której dotyczy (`single-org`, z systemem jako aktorem), albo w systemowym zakresie procesu
opróżniającego, gdy wiersz nie ma organizacji. Aktor i identyfikator żądania zapisane przy
zatwierdzeniu trafiają do `causation`, a identyfikator żądania jest też identyfikatorem żądania
zakresu dostarczenia, więc polecenie uruchomione przez odbiorcę zapisuje żądanie, które je
spowodowało. Uprawnienia pierwotnego aktora nigdy nie są przywracane.

**Ponowne próby, potem martwe wiersze.** Nieudane dostarczenie jest ponawiane po
`min(30 s · 2^(n-1), 1 h)`, maksymalnie 10 razy, po czym wiersz staje się martwy. Odbiorca rzuca
`PermanentOutboxFailure(code, message)`, aby od razu oznaczyć wiersz jako martwy. Wiersz przechowuje
kod błędu i klasę błędu, nigdy jego komunikat. Wiersz, którego moduł odbiorcy jest wyłączony, czeka,
nie zużywając próby, i zostaje dostarczony po ponownym włączeniu modułu. Wiersz, którego moduł jest
obecny, ale nie rejestruje już odbiorcy, staje się martwy z kodem `hook-unregistered`. Dostarczone
wiersze są usuwane po 7 dniach, martwe po 90. `module:uninstall --hard <moduł>` usuwa wiersze tego
modułu; zwykła deinstalacja je zachowuje.

W odróżnieniu od hooków `beforeCommit` odbiorcy `afterCommit` na jednej akcji nie są względem siebie
uporządkowani — każdy to osobny wiersz, dostarczany osobno — i nie potrzebują wpisu w
`commandHookOrder`. Wewnątrzprocesowy `EventBus` i jego subskrybenci pozostają bez zmian; kolejka
dostarczeń to druga, trwała ścieżka tylko dla tych odbiorców.

## Podgląd: ekran *Hooki modułów* {#command-hooks-screen}

**Platforma → Hooki modułów** w panelu administracyjnym (`/platform/command-hooks` albo ⌘K / CTRL+K
*hooki modułów*; *kolejka dostarczeń* otwiera od razu drugą kartę) pokazuje obie połowy. To ekran samej
platformy, a nie żadnego modułu. Otwiera go uprawnienie do dowolnej z kart, a karta, do której
administrator nie ma dostępu, nie jest pokazywana: ktoś z samym uprawnieniem do kolejki trafia od razu
na kolejkę.

- **Plan wykonania** — za uprawnieniem `platform.modules.read`, z
  `GET /api/v1/admin/command-hooks`. Jedna karta na każdą zadeklarowaną akcję z jej właścicielem,
  hookami `beforeCommit` jako listą numerowaną w kolejności wykonania i odbiorcami `afterCommit` jako
  listą nienumerowaną: w odpowiedzi mają `position: null`, bo kolejka dostarczeń nie obiecuje kolejności między
  wierszami, a kolejność listy (identyfikator modułu, potem kolejność rejestracji) służy tylko
  stabilnemu widokowi. Przy każdym hooku widać, czy jego moduł jest włączony; wyłączony jest pomijany.
- **Kolejka dostarczeń** — za uprawnieniem `platform.command_outbox.read`, z
  `GET /api/v1/admin/command-outbox?status=dead|pending|in_flight&limit=&cursor=` (domyślnie martwe;
  stronicowanie po kluczu `sequence` wiersza, od najnowszych). Wiersz pokazuje akcję, typ
  i identyfikator obiektu, odbiorcę (`moduł#id`), liczbę prób, ostatni błąd, datę utworzenia oraz —
  dla martwego wiersza datę niepowodzenia, dla oczekującego następną próbę — i nic więcej: `data`
  wiersza nigdy nie jest zwracane, a błąd zapisano tylko jako kod i klasę.
- **Ponowienie** — za uprawnieniem `platform.command_outbox.manage`, dostępne tylko przy martwym
  wierszu. `POST /api/v1/admin/command-outbox/:id/retry` uruchamia polecenie `command_outbox.retry`,
  które przywraca wiersz do stanu `pending`, gotowy od razu, bez zużytych prób, i zapisuje w audycie
  `{ status: 'dead' } → { status: 'pending' }`. Nieznany identyfikator daje `404`; wiersz, który nie
  jest martwy, daje `409 COMMAND_OUTBOX_NOT_DEAD`.

**Przetłumacz swoje kody błędów.** Ekran pokazuje kod błędu w zapisanej postaci, a obok zdanie, jeśli
istnieje: najpierw w paczce tłumaczeń modułu **odbiorcy**, potem platformy, pod kluczem
`errors.<kod>`, a następnie `commandOutbox.failure.<kod>`. Kod `HttpError` zadeklarowany
w `errorCodes` ma już swoje zdanie `errors.<KOD>`; kodowi `PermanentOutboxFailure`
(`acme-erp-rejected`) daj wpis `commandOutbox.failure.<kod>` we własnych `i18n/en.json` i `pl.json` —
rodzina `errors.*` należy do koperty błędu i przyjmuje wyłącznie kody SCREAMING_SNAKE. Platforma
tłumaczy swoje trzy: `hook-unregistered`, `permanent-failure` i `handler-failed`. Kod, którego nikt nie
tłumaczy, jest pokazywany bez zmian.

## Middleware poleceń: `admit` i `observe` {#command-middleware}

Hook bierze udział w jednym zapisie zadeklarowanym przez właściciela. **Middleware poleceń** działa
dla każdego polecenia, którego akcja pasuje do filtra zadeklarowanego przez jego moduł — `'*'`,
pełnej akcji albo prefiksu zakończonego kropką — niezależnie od tego, kto jest jego właścicielem, w
tym dla poleceń podrzędnych. Ma dwie fazy i żadnej trzeciej:

```text
admit(root) → transaction: run → hooks → audit entry → event → outbox rows → commit → observe
```

- **`admit`** działa, zanim polecenie cokolwiek zrobi, przed otwarciem transakcji, i ponownie dla
  każdego pasującego polecenia podrzędnego. Dostaje wyłącznie metadane i może jedynie przepuścić
  polecenie albo rzucić `CommandRefusedError` z kodem zadeklarowanym przez swój moduł. Odrzucone
  polecenie niczego nie zapisuje i nie tworzy wpisu w dzienniku audytu; `admit`, które rzuca coś
  innego albo nie odpowiada w swoim limicie czasu, odmawia z kodem `503 COMMAND_ADMISSION_FAILED`
  albo `503 COMMAND_ADMISSION_TIMEOUT`. Zainstalowany pakiet rozszerzenia nie może go wnieść.
- **`observe`** działa po zatwierdzeniu albo wycofaniu przebiegu, niezależnie od wywołującego, z
  wynikiem w postaci identyfikatorów, kodów i wartości logicznych. Nie może zmienić zapisu, a
  wyjątek rzucony w nim trafia do logu i jest pomijany.

Middleware deklaruje się w polu `commandMiddleware` manifestu i rejestruje przez
`ctx.commandMiddleware`; kompozycja odrzuca jedno bez drugiego. Jest pomijane, gdy jego moduł jest
wyłączony, a kod działający w nim nie może uruchomić polecenia (`500
COMMAND_MIDDLEWARE_REENTRY`). Który punkt rozszerzenia wybrać i kto może z niego korzystać, opisuje
stopień 2c [drabiny dostosowań](./customisation-ladder.md#2c--command-middleware).

**Polecenia operatora nie uruchamiają middleware.** Command Bus, który polecenie operatora buduje
dla siebie poza aplikacją — dziś polecenia cyklu życia rozszerzeń schematu — nie ma rejestru
middleware, więc jego polecenia nie uruchamiają ani `admit`, ani `observe`, ani też hooków. Nadal są
audytowane. `admit` to biznesowa bramka reguł dla ścieżek aplikacji: nie polegaj na nim, aby
zatrzymać polecenie serwisowe uruchomione przez kogoś z dostępem do powłoki i bazy danych.

**`admit` obejmujące wszystko nigdy nie odrzuca usunięcia danych** (od 0.114.0). Zadeklarowane
usunięcie danych (erasure) — polecenie, które właściciel wymienia w `erasures` swojego zestawu pól
(`customer_account.anonymized`, `organization.anonymized`) albo, gdy żaden zestaw pól go nie niesie,
w `erasureActions` swojego manifestu (`newsletter_subscriber.erase_for_account`,
`forms.entries.erase_for_account`, `return_case.erase_personal_data`,
`return_case.guest_data.erase`, `organization.join_request.erase_texts`) — to zapis, który platforma jest
winna osobie, której dane dotyczą, niezależnie od reguł wdrożenia. `admit` zadeklarowane z `'*'`
albo z prefiksem, np. `'customer_account.'`, nie pasuje do niego ani do żadnego polecenia
uruchomionego pod nim, więc przełącznik prac serwisowych ani limit częstotliwości nie zatrzyma
przeglądu retencyjnego. `observe` nadal je widzi. Odrzucić usunięcie danych może tylko `admit`,
które wymienia jego akcję dokładnie — tak wdrożenie utrzymuje wstrzymanie, np. blokadę prawną. Taka
reguła jest wymieniona w `erasures` swojego wpisu w linii startowej `kernel.command-middleware`, a
przy starcie pojawia się dla niej ostrzeżenie `kernel.command-middleware.erasure-admission`. Przegląd
retencyjny zapisuje każdy odrzucony podmiot jako `customers.anonymization.admission_refused` na
poziomie `error`, z identyfikatorem konta i kodem odmowy; podmiot pozostaje do przetworzenia, a
codzienny przebieg ponawia próbę. To co innego niż polecenie aktywacji, którego żadne `admit` nie
może odrzucić, nawet wymieniając je dokładnie.

**Usunięcie danych niesie swoje uprawnienie** (od 0.114.0). Szyna poleceń nie uznaje polecenia za
usunięcie danych na podstawie samej nazwy akcji. Podczas kompozycji jądro wydaje jedno zamrożone
**uprawnienie do usunięcia danych** (erasure grant) na każde zadeklarowane usunięcie, dla modułu,
który je zadeklarował. Moduł pobiera je podczas rejestracji przez `ctx.erasureGrant(action)`, a jego
polecenie usunięcia danych niesie je w `Command.erasure`. Uprawnienie nigdy nie trafia do kontenera.
Kompozycja kończy się błędem `ErasureGrantCompositionError`, gdy moduł prosi o uprawnienie dla akcji,
która nie jest zadeklarowanym usunięciem danych, albo dla usunięcia zadeklarowanego przez inny moduł.
Szyna odrzuca z `500 COMMAND_ERASURE_UNBOUND` polecenie, którego akcja jest zadeklarowanym usunięciem
danych, a które nie niesie uprawnienia, oraz polecenie niosące uprawnienie inne niż wydane dla jego
własnej akcji: uprawnienie innego modułu, uprawnienie na poleceniu, które nie jest usunięciem danych,
albo kopię o tym samym kształcie. Polecenie główne jest odrzucane przed dopuszczeniem i przed
otwarciem transakcji, a polecenie podrzędne przed własnym dopuszczeniem, niezależnie od tego, czy
skomponowano jakiekolwiek middleware.

```ts
// W registerModule modułu-właściciela:
const anonymization = ctx.erasureGrant('customer_account.anonymized');
// …i w fabryce polecenia usunięcia danych:
return { action: 'customer_account.anonymized', objectType: 'customer_account', objectId: id,
  erasure: anonymization, run: async ({ em }) => { /* czyszczenie danych */ } };
```

Przez `admit` obejmujące wszystko lub prefiksowe przechodzi tylko usunięcie danych z ważnym
uprawnieniem. Polecenia, które uruchamia jako **podrzędne**, dziedziczą to przez swoje pochodzenie i
nie potrzebują własnego uprawnienia. Dotyczy to także poleceń podrzędnych uruchamianych pod nim przez
hook `beforeCommit`. Polecenie podrzędne, którego własna akcja jest zadeklarowanym usunięciem danych,
nadal potrzebuje własnego uprawnienia. Polecenie uruchomione poza usunięciem danych, np. przez
subskrybenta zdarzenia po zatwierdzeniu, jest nowym poleceniem głównym i jest dopuszczane jak każde
inne.

**Deklaracja samoobsługi kupującego niesie swoje uprawnienie** (od 0.114.0). `Command.buyerSelfService`
oznacza własny zapis kupującego w storefroncie, który [kontrola reguł pól](./admin-form-extensions.md)
pomija. Szyna nie przyjmuje tej deklaracji na słowo. Podczas kompozycji jądro wydaje jedno zamrożone
**uprawnienie samoobsługi kupującego** (buyer-self-service grant) na każdą akcję, którą manifest
wymienia w `buyerSelfServiceActions`, dla modułu, którego manifest ją wymienia. Moduł pobiera je
podczas rejestracji przez `ctx.buyerSelfServiceGrant(action)`, a fabryka jego polecenia storefrontu
ustawia je jako `Command.buyerSelfService`. Uprawnienie nigdy nie trafia do kontenera. Akcje pochodzą
z manifestów i są znane, zanim jakikolwiek moduł się zarejestruje, więc prośba jest oceniana od razu:
kompozycja kończy się błędem `BuyerSelfServiceGrantCompositionError`, gdy moduł prosi o akcję, której
nie wymienia żaden manifest, albo o akcję z manifestu innego modułu.

Deklarację na akcji, której nie wymienia żaden manifest, szyna odrzuca jak dotąd błędem
`UndeclaredBuyerSelfServiceActionError`. Każdą inną deklarację, która nie jest uprawnieniem wydanym
dla własnej akcji polecenia, odrzuca z `500 COMMAND_BUYER_SELF_SERVICE_UNBOUND`. Dotyczy to samego
`true`, którym deklarowano ją przed 0.114.0, kopii o tym samym kształcie, uprawnienia innego modułu i
uprawnienia z innej kompozycji. Odrzuca w tych samych miejscach co usunięcie danych bez uprawnienia:
polecenie główne przed dopuszczeniem i przed otwarciem transakcji, a polecenie podrzędne przed
własnym dopuszczeniem, niezależnie od tego, czy skomponowano middleware. `checkFieldRules` wiąże
deklarację swojej próby tak samo, więc próba na sucho i właściwe uruchomienie dają ten sam wynik.

```ts
// W registerModule modułu-właściciela:
const registration = ctx.buyerSelfServiceGrant('organization.register');
// …i w fabryce polecenia storefrontu:
return { action: 'organization.register', objectType: 'organization', objectId: id,
  buyerSelfService: registration, run: async ({ em }) => { /* rejestracja */ } };
```

Polecenia, które deklaracja z ważnym uprawnieniem uruchamia jako **podrzędne**, dziedziczą ją i nie
potrzebują własnego uprawnienia. Polecenie podrzędne, które samo ustawia deklarację, potrzebuje
uprawnienia własnej akcji. Oba rodzaje uprawnień to osobne typy: uprawnienie do usunięcia danych nigdy
nie jest uprawnieniem samoobsługi kupującego, nawet dla tej samej akcji i modułu.

**Wywołanie portu deklarujące samoobsługę kupującego niesie uprawnienie wywołującego** (od 0.114.0).
Port, który przyjmuje opcję `buyerSelfService` od innego modułu, np.
`customerAccountCommandPort.createStandalone` i `create`, również nie przyjmuje deklaracji na słowo.
Moduł wywołujący wymienia akcję właściciela w `buyerSelfServiceCalls` swojego manifestu, a jądro
wydaje jedno zamrożone **uprawnienie wywołującego** na każdy wpis, pieczętowane w tym samym kroku co
uprawnienia właścicieli, zanim zarejestruje się pierwszy moduł. Kompozycja kończy się błędem
`BuyerSelfServiceCallGrantCompositionError` dla akcji, której nie wymienia `buyerSelfServiceActions`
żadnego manifestu, dla własnej akcji wywołującego oraz gdy właściciel nie jest wśród krawędzi
`dependencies`, `acknowledgedDependencies` ani `refuses-without` wywołującego. Wywołujący pobiera
uprawnienie przez `ctx.buyerSelfServiceCallGrant(action)` i przekazuje je jako opcję. Właściciel
pobiera `ctx.buyerSelfServiceCallCheck(action)` dla jednej ze swoich akcji i wywołuje kontrolę na
opcji, zanim zbuduje polecenie: wszystko poza uprawnieniem wywołującego wydanym przez tę kompozycję
dla tej akcji, w tym samo `true`, jest odrzucane z `500 COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND`, a
nic nie jest zapisywane ani audytowane. Potem właściciel kładzie na polecenie własne uprawnienie.
Szyna nigdy nie przyjmuje uprawnienia wywołującego jako `Command.buyerSelfService`.

```ts
// W manifeście i registerModule modułu wywołującego:
buyerSelfServiceCalls: ['customer_account.register_standalone'],
const registration = ctx.buyerSelfServiceCallGrant('customer_account.register_standalone');
// …i tam, gdzie wywołuje port właściciela:
await accounts.createStandalone(input, { buyerSelfService: registration });
```

## Cofanie zmian

Polecenie może zapisać stan przed zmianą i po niej dla każdego rekordu, aby operator mógł je
**cofnąć**. Stan do cofnięcia trafia do magazynu operacji należącego do modułu właściciela,
zapisywanego w tym samym poleceniu — nigdy nie jest odczytywany z dziennika audytu ani przyjmowany
od klienta:

- Masowa edycja produktów przechowuje `RevertRecord[]` w `catalog_bulk_operations`;
  `POST /api/v1/admin/catalog/bulk-operations/:id/undo` przywraca każdy produkt, którego bieżący
  stan nadal odpowiada operacji, **odrzuca każdy rekord zmieniony w międzyczasie, zgłaszając
  konflikt** (nigdy nie nadpisuje go po cichu), można je bezpiecznie wywołać ponownie i samo
  cofnięcie też jest audytowane.
- Operatorski układ formularzy (`custom_fields`) przechowuje stan do cofnięcia każdego
  `custom_fields.form_layout.set` i `.reset` w `custom_field_form_layout_operations`;
  `POST /api/v1/admin/custom-fields/forms/operations/:operationId/undo` wykonuje
  `custom_fields.form_layout.undo`, które porównuje każdy wiersz po identyfikatorze, wersji i
  treści, ponownie waliduje to, co miałoby przywrócić, zostawia wiersz zmieniony w międzyczasie i
  zgłasza go jako konflikt, pozwala ponowić cofnięcie tego, co zostało, i odpowiada
  `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED`, gdy wszystko jest już cofnięte. Zob.
  [Rozszerzenia formularzy panelu](./admin-form-extensions.md#operator-layer).

Nie ma ogólnego cofania z dziennika audytu. Zmiany, których nie da się cofnąć (np. zmiany powiązań
kategorii), są oznaczone jako nieodwracalne i nie oferują cofnięcia.

## Zapis audytowany a jawne wyłączenie

Nie każda zmiana jest audytowanym zdarzeniem domenowym. Zapis należy do jednej z dwóch grup:

- **Audytowany** — zainicjowana przez operatora lub klienta zmiana trwałego rekordu domenowego
  (utworzenie, aktualizacja lub usunięcie w katalogu, zamówieniach, cenach, organizacjach…),
  zdarzenie bezpieczeństwa (zmiana hasła, roli, MFA, klucz API) albo konfiguracja finansowa
  (podatki, promocje). Takie zapisy wykonują polecenie; miejsce z `recordAuditFromContext` jest
  zgłaszane, dopóki nie zostanie przeniesione.
- **Jawnie wyłączony** — zapis, który *nie jest* audytowanym zdarzeniem domenowym, oznaczony w
  metodzie komentarzem `command-coverage-ignore: <reason>`. Uznane kategorie, każda opisana w
  miejscu wywołania:
  - **przejściowy stan roboczy** — koszyki, listy życzeń i listy zakupów, stan kuponu w koszyku
    (trwały, audytowany rekord powstaje dopiero jako zamówienie albo zapytanie ofertowe);
  - **telemetria** — zbieranie danych analitycznych, zapisywanie fraz wyszukiwania, śledzenie
    zaangażowania;
  - **infrastruktura uwierzytelniania i sesji** — cykl życia sesji, aktualizacja
    `lastLoginAt`/`lastUsedAt` (stanem sesji zarządza `SessionService`);
  - **wysyłka, wykonanie i synchronizacja z dostawcami** — wysyłka e-maili i newslettera,
    ponawianie i dostarczanie webhooków, przyjmowanie i odwzorowywanie zdarzeń od dostawców
    Stripe, płatności i wysyłek (same *przejścia* statusu zamówienia lub płatności, które te
    zdarzenia wywołują, są audytowane w obsłudze zamówień);
  - **idempotentne uzgadnianie i dane początkowe przy starcie** — uzgadnianie ustawień, akcji,
    hooków CMS i słowników oraz domyślne dane początkowe (naprawy niezmienników systemu, a nie
    zapisy operatora).

Reguła ogólna: audytuj trwałą zmianę stanu, którą da się przypisać operatorowi; jawnie wyłączaj
zapisy przejściowe, telemetrię, infrastrukturę oraz zapisy wyprowadzone i synchronizacyjne —
zawsze tam, gdzie audytowane zdarzenie jest rejestrowane gdzie indziej, i zawsze z jednym zdaniem
uzasadnienia.

## Kontrola pokrycia (wymuszana w CI)

`scripts/check-command-coverage.ts` statycznie wskazuje — dla każdej metody **i każdego handlera
trasy**, w każdym pliku `.ts` w katalogach, w których może leżeć kod modułu (każdy pakiet modułu,
drzewo aplikacji i drzewo nakładki, wyznaczane przez `resolveModuleLayout()`) — wrażliwą zmianę
(`persist*`, `nativeUpdate`, `nativeDelete`, `remove*`, `flush`, `create`, `upsert`, `upsertMany`
— cztery ostatnie tylko na EntityManagerze, bo `remove`, `create` i `upsert` są też zwykłymi
nazwami metod serwisów), która nie jest ani audytowana,
ani jawnie wyłączona, a także **podwójny audyt** (jednostkę, która jednocześnie wykonuje polecenie
i audytuje ręcznie). Jednostka jest uznawana za pokrytą, gdy wykonuje polecenie, definiuje literał
polecenia, zapisuje audyt (`auditLog.record`/`recordWithin`, `recordAuditFromContext` albo
rejestrator `.audit`), deleguje do takiej jednostki (`this.<runner>()`, funkcja pomocnicza na
poziomie modułu albo lokalna zmienna funkcyjna, np. `const audit = …` w pliku tras), sama jest
funkcją pomocniczą wywoływaną przez pokrytą jednostkę (delegacja wsteczna) albo ma komentarz
`command-coverage-ignore`.

### Ręcznie zapisany wiersz audytu jest zgłaszany (zgłoszenie #1383)

Jednostka, która zapisuje wiersz audytu ręcznie — bezpośrednio albo przez wywołanie funkcji
pomocniczej, która to robi — jest zgłaszana jako `hand-written-audit`, niezależnie od tego, czy
zapisuje coś jeszcze. Uznawanie takiego wiersza za pokrycie sprawiało, że zapis, który w ogóle
nie przechodził przez Command Bus, wyglądał na poprawny, i tak samo trasa, która wykonuje
polecenie przez port, a potem zapisuje własny, drugi wiersz: sama trasa niczego nie zapisuje,
więc ten wiersz jest jedynym, co widać. Zapis audytowany ręcznie jest zgłaszany raz, jako
`hand-written-audit`, a nie dodatkowo jako nieaudytowany; jednostka, która wykonuje polecenie i
audytuje ręcznie, pozostaje **podwójnym audytem**.

Niektóre ręcznie zapisywane wiersze są uprawnione; ich kategorie opisuje w jednym miejscu nagłówek
pliku `packages/cli/src/rules/command-coverage.ts`. Opisz taki wiersz komentarzem
`command-coverage-ignore: <reason>` w miejscu, gdzie jest zapisywany; jednostka wywołująca tak
oznaczoną funkcję pomocniczą nie jest zgłaszana. Drugi wiersz o **tym samym** obiekcie co własny
wpis polecenia to właśnie duplikat, który ta reguła ma znajdować.

Miejsca sprzed tej reguły są wpisane, po jednym na jednostkę, do `HAND_WRITTEN_AUDIT_TO_DRAIN`
(`backend/scripts/lib/command-coverage-ledger.ts`), a każdy wpis wskazuje zgłoszenie, w ramach
którego zniknie. Rejestr działa w obie strony: wpisane miejsce jest wypisywane jako `[ledgered]`
i nie powoduje błędu, niewpisane miejsce powoduje błąd, a wpis, który nie opisuje już żadnego
miejsca, też powoduje błąd. Przeniesienie wpisanego zapisu usuwa więc jego wpis w tej samej
zmianie. `endora check` uruchomione dla pakietu modułu nie ma rejestru i ocenia każde miejsce.

### Co obejmuje

Kontrola dopasowywała kiedyś tylko `**/services/<file>.ts` — jeden poziom i nic więcej, czyli
**472 z 1152 plików modułów** w drzewie. `pim_ergonode/services/import/`,
`product_feeds/services/delivery/` i `services/queues/` leżały o poziom za głęboko;
`workers/`, `queues/`, `jobs/`, `commands/`, wszystkie pliki `routes*.ts`, wszystkie hooki startowe
w `backend.ts`, wszystkie punkty wejścia w `scripts/` i wszystkie mechanizmy uzgadniania w
`seeds/` były całkowicie poza zakresem — czyli kontrola przechodziła bez uwag akurat dla
konsumentów kolejek i handlerów tras administracyjnych, dwóch miejsc, w których naprawdę odbywają
się zapisy. Po rozszerzeniu znalazła dziesięć nieaudytowanych zapisów widocznych dla operatora
(dziewięć handlerów tras administracyjnych w siedmiu modułach i jedno tworzenie konta przy
logowaniu przez zewnętrznego dostawcę tożsamości).

Zostały cztery wyłączenia, każde uzasadnione, a nie przeoczone: `migrations/` (DDL bez żądania i
bez użytkownika), `*.test.ts` / `*.d.ts` (kod, który nie trafia do produkcji) i `audit_logs/`
(sam zapis audytu — wymaganie audytu audytu byłoby błędnym kołem). `seeds/` i `scripts/` **są**
objęte kontrolą i zamiast tego mają opisane jawne wyłączenia.

Rozszerzenie wymagało dwóch zawężeń. `remove` liczy się jako zmiana przez ORM tylko wtedy, gdy
jest wywoływane na EntityManagerze — 30 zgłoszeń z pierwszego przebiegu to było
`deps.<x>Service.remove(id)` w handlerze trasy, czyli wywołanie audytowanej usługi — natomiast
część wykrywająca nieaktualne wyłączenia nadal liczy je wszędzie. Plik tras jest też oceniany
**osobno dla każdego handlera**: oceniany jako całość, jeden `commandBus.run` w dowolnym miejscu
pliku zaliczałby wszystkie pozostałe handlery, a to jest dokładnie to maskowanie, przed którym
chroni reguła „osobno dla każdej metody”, tylko o poziom wyżej.

Wdrożenie na całej platformie jest **zakończone** — wszystkie moduły backendu zostały przeniesione
(207 zarejestrowanych akcji poleceń, ok. 120 udokumentowanych jawnych wyłączeń). CI uruchamia
kontrolę z `--strict` w etapie `quality`, więc **każde** zgłoszenie w **dowolnym** module — także
całkiem nowym — przerywa build. Pokrycie nie może się po cichu pogorszyć.

### Jawne wyłączenia są sprawdzane pod kątem aktualności

Komentarz wyłączający ma 185 metod, a kiedyś nikt go ponownie nie czytał: wyłączenie napisane dla
zapisu, który potem przeniesiono — do polecenia albo do audytowanej usługi innego modułu — nadal
zwalniało metodę, która już tego nie potrzebowała, a kolejny dodany tam zapis po cichu
dziedziczył zwolnienie. Znacznik na metodzie, która **w ogóle już niczego nie zapisuje**, jest
teraz zgłaszany jako `stale-ignore` i przerywa build, więc wyłączenia działają jak zapadka w obie
strony, tak jak każdy inny rejestr w repozytorium. Przy pierwszym uruchomieniu znaleziono cztery,
wszystkie w usługach bramek płatności, których lokalne odwzorowywanie przeniesiono do
`ReceivePaymentHandler`; ich opisy zostały jako zwykłe komentarze.

Część wykrywająca nieaktualne wyłączenia celowo szuka zapisów **szerzej** niż część zgłaszająca
— liczy też surowe instrukcje zapisu SQL, zapisy w kolejce lub w Redis (`removeJobScheduler`,
`obliterate`, `del`, …), niejednoznaczne `remove` na dowolnym obiekcie i każdy zapis osiągalny
przez wywołanie w tym samym pliku — więc znacznik chroniący prawdziwy zapis, którego sama kontrola
nie widzi, zostaje nietknięty. Oba rodzaje błędów są więc bezpieczne: w najgorszym razie znacznik
przetrwa swój zapis o jeden refaktoring dłużej, nigdy odwrotnie. Zanim można było rozszerzyć
skanowanie, trzeba było rozszerzyć tę część: `product_feeds/workers/taxonomy-refresh-worker.ts`
opisuje swoje `queue.removeJobScheduler(…)` jako „Redis-only”, a kontrola znająca tylko ORM i SQL
zażądałaby usunięcia poprawnej decyzji w chwili, gdy `workers/` weszły w zakres.

Znacznik musi też znajdować się **na** jednostce, którą wyłącza: w jej treści albo w komentarzu
dokumentującym bezpośrednio nad nią. Cztery pliki poleceń opisują politykę swojego modułu w
nagłówku pliku, który cytuje ten token, a odczytywanie wszystkich komentarzy poprzedzających
jednostkę pozwalało temu nagłówkowi wyłączyć tę deklarację, która akurat była pierwsza — a potem,
po wprowadzeniu sprawdzania aktualności, zgłaszać ją jako martwy znacznik, którego nikt nie
napisał.

## Przenoszenie zapisu na ten mechanizm

Dla polecenia: wydziel sam zapis tak, by działał na transakcyjnym `em`, i wykonaj go przez
`commandBus.run(...)`; w tej samej zmianie usuń wcześniejsze ręczne wywołanie audytu (aby nie
powstał podwójny audyt) i usuń wpis tego miejsca z `HAND_WRITTEN_AUDIT_TO_DRAIN`. Dla nowego
zapisu nie ma już lżejszej ścieżki: metoda pomocnicza `#audit(...)` delegująca do
`recordAuditFromContext` jest zgłaszana jako `hand-written-audit`. Dla zapisu, który nie podlega
audytowi: dodaj komentarz `command-coverage-ignore: <reason>`.

**Nigdzie nie trzeba rejestrować akcji.** Wcześniej ten akapit kończył się zdaniem *„zarejestruj
każdą nową akcję polecenia w `backend/src/commands/command-registry.ts`”*, a nagłówek tamtego pliku
wymieniał dwóch odbiorców listy — tę kontrolę i funkcje cofania dla operatora. Oba stwierdzenia
były błędne od dnia napisania: `check-command-coverage.ts` nigdy go nie importował i o pokryciu
decyduje na podstawie wywołania `commandBus.run(...)` w tej samej metodzie, a jedyna funkcja
cofania w drzewie odczytuje **kolumnę** `reversible` w `catalog_bulk_operations`, ustawianą dla
każdego wiersza, gdy operacja zapisała stan do przywrócenia. `CommandBus.run` nigdy z tej listy
nie korzystał, a `Command.action` to zwykły `string`. Ręcznie utrzymywana lista 258 dozwolonych
wpisów wyglądała więc jak zabezpieczenie, a niczego nie zabezpieczała — co jest gorsze niż brak
listy: następny autor pytający *„czy ten zapis jest pokryty?”* dostawał od niej pewną siebie, błędną
odpowiedź. Została usunięta. **`action` polecenia to dowolny string, który polecenie deklaruje**;
o tym, że zapis jest audytowany, decyduje to, że przechodzi przez `CommandBus.run`, a sprawdza to
wyłącznie kontrola opisana powyżej.
