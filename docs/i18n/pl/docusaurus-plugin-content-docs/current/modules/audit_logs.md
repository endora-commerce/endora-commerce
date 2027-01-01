---
title: Dziennik audytu
description: Dziennik audytu wrażliwych operacji
---

# Dziennik audytu (`audit_logs`)

Dziennik audytu każdej wrażliwej operacji, do którego można wyłącznie dopisywać, z jednym
wyjątkiem: usuwaniem danych przy anonimizacji (zobacz *Usuwanie danych przy anonimizacji* niżej).
Każdy wpis zapisuje, kto, co i kiedy zrobił — a podczas logowania jako klient także w czyim
imieniu.

Wykonawca jest jednym z trzech. Administrator (`actorAdminUserId`) jest pokazywany z imieniem,
nazwiskiem i adresem e-mail. Klient działający we własnym imieniu w sklepie
(`actorCustomerAccountId`), na przykład administrator organizacji zarządzający rolami,
zaproszeniami lub członkami, jest pokazywany jako *Klient: …*. Wpis bez żadnego z nich jest
pokazywany jako *system*. Podczas logowania jako klient wpis wskazuje faktycznego administratora,
a klienta zapisuje w `impersonatedCustomerAccountId`; `actorCustomerAccountId` pozostaje wtedy puste.

Integracja, która zapisała przez port modułu po stronie serwera, przedstawia się krótkim kodem,
zapisywanym w `callerSource` i pokazywanym pod wykonawcą jako *Źródło: …* (zgłoszenie #2672).
Kod zapisują tam także inni: `self_service`, `import_export`, kod moderacji albo identyfikator
modułu hooka, który przypisał zapytanie ofertowe podczas wysyłania go przez kupującego. Mówi on,
co zapisało, a nie kto działał: wykonawca nadal jest jednym z trzech. Wpis zapisany przed 0.116.0
trzyma taki kod w `stateAfter.source`.

## API publiczne

Wymaga uprawnienia `audit_log:read`. Filtr administratora w przeglądarce dziennika pobiera
listę administratorów przez `admin_users:read`, a filtr klienta — listę klientów przez
`customers:read`; `audit_log:read` deklaruje oba, więc edytor ról proponuje ich dodanie. Rola bez
nich otwiera przeglądarkę z pustymi tymi dwoma filtrami.

| Metoda i ścieżka | Przeznaczenie |
| --- | --- |
| `GET /api/v1/admin/audit-log` | Zapytanie do dziennika. Filtry: `filter[actor]`, `filter[customer]`, `filter[action]`, `filter[objectType]`, `filter[objectId]`. Domyślnie `limit=100`, najwyżej 200. Stronicowanie kursorem: dopóki są dalsze wpisy, odpowiedź zawiera `pagination.cursor`, a `?cursor=` czyta następną stronę, w kolejności `actedAt desc, id desc` (zgłoszenie #1555). Każdy wiersz zawiera od razu JSON `stateBefore` / `stateAfter`, aby przeglądarka w panelu mogła pokazać zmianę pole po polu, przed → po, bez drugiego zapytania; zapisany JSON jest dostępny po rozwinięciu. Wiersz zawiera też `actorCustomerAccountId` i `actorCustomerLabel` — etykietę klienta w dzienniku audytu: osobę w postaci *Imię Nazwisko (e-mail)*, a gdy konto nie ma imienia ani nazwiska — sam adres e-mail. Klient, pod którego podszywa się administrator, jest opisywany tak samo. Wiersz zawiera też `callerSource`: kod integracji, która zapisała przez port po stronie serwera, albo `null` (zgłoszenie #2672). |
| `GET /api/v1/admin/audit-log/facets` | Wartości, które podpowiadają filtry *Akcja* i *Typ obiektu* w przeglądarce: akcje zapisane w dzienniku, każda z modułem, którego pakiet tłumaczeń ją opisuje, oraz typy obiektów, dla których je zapisano (zgłoszenie #1555). Jedno sięgnięcie do indeksu na każdą odrębną akcję, nigdy przegląd całej tabeli; akcja zapisana dla dwóch typów obiektów podaje jeden z nich |
| `GET /api/v1/admin/audit-log/recent-activity` | Kanał ostatniej aktywności na pulpicie (`limit` 1–12) |
| `GET /api/v1/admin/audit-log/recent-activity/visibility` | Które moduły trafiają do tego kanału — tu zamiast tego wymagane jest `platform.modules.activate` |
| `POST /api/v1/admin/audit-log/recent-activity/visibility/:moduleId` | Pokazanie lub ukrycie wpisów jednego modułu w kanale (`{ visible }`), z uprawnieniem `platform.modules.activate` |

Ten sam dziennik odczytuje się z hosta poleceniem CLI `audit_logs read`
(`pnpm --filter backend run audit:read -- [--actor] [--action] [--object-type] [--object-id] …`).

## Zapisywanie

**Co zawiera wpis.** Dziennik to jedna tabela całej platformy, odczytywana z uprawnieniem
`audit_log:read` bez zasięgu organizacji, więc wpis o rekordzie dzierżawcy (organizacji, koncie
klienta, adresie, limicie kredytowym, logowaniu jako klient itp.) zawiera nazwy i strukturę,
nigdy wartości: identyfikatory, kody, wartości logiczne, daty, liczności oraz `changedFields` /
`changedCustomFields`, posortowane nazwy tego, co się zmieniło. Wartości takie jak nazwy, adresy
e-mail, numery NIP, kwoty i powody zostają w samym rekordzie. Wpisy zapisane, zanim moduł przyjął
tę zasadę, nie są przepisywane. Zasadę opisuje `specs/conventions/audit-state.md`.

`AuditPort.record({ ... })` jest wywoływany przy każdej wrażliwej zmianie: zmianie ceny w katalogu,
zmianie roli, korekcie limitu kredytowego, zmianie statusu zamówienia lub płatności „w imieniu”
klienta, rozpoczęciu i zakończeniu logowania jako klient, użyciu klucza API poza jego zakresem i
innych. Dodanie nowej wrażliwej zmiany to dwa wiersze w miejscu wywołania.

Port to typ, którego używa moduł, a publikuje jądro (`packages/platform/src/kernel/ports/audit.ts`);
nazwa w kontenerze, pod którą jest rejestrowany, to `auditLogService` i się nie zmieniła.
Implementacja za nim, `AuditLogService`, należy do platformy i jest dostępna tylko przez ścieżkę
względną — moduł, który odwoływałby się do tej klasy, zależałby od kształtu mechanizmu zapisu,
który jednolity audyt zapisów omija, bo zapis domenowy przechodzi przez `CommandBus.run`, a to
Command Bus zapisuje wpis.

## Usuwanie danych przy anonimizacji

Gdy proces retencji anonimizuje usuniętego klienta, platforma usuwa też dane osobowe tego klienta
z historii audytu, w miejscu. To jedyna zmiana, jaka kiedykolwiek dotyka istniejącego wpisu.

**Zakres.** Wpisy o koncie klienta, jego organizacji osobistej, adresach tej organizacji (także
tych, które klient wcześniej usunął) i jego dawnych adresach klienta. Wpisy o czymkolwiek innym
zachowują stan, akcję, obiekt i czas, tak jak same obiekty: zamówienie złożone przez klienta
zachowuje swoją historię, choć to klient ją zapisał. Usuwane są w nich tylko adres IP i
identyfikator przeglądarki klienta (zob. niżej). Usuwanie zapisuje tabelę audytu i nic poza nią:
zgody i oświadczenia o ich wycofaniu pozostają we własnych magazynach, z własnym okresem
przechowywania.

**Co zostaje.** Każdy wpis, jego akcja, wykonawcy, czas, obiekt, identyfikator żądania i
`callerSource`. W
`stateBefore` i `stateAfter` zostaje każdy klucz, więc historia nadal pokazuje, *które* pola się
zmieniły. Wartość zostaje tylko wtedy, gdy jest jedną z poniższych:

| Zostaje | Na przykład |
| --- | --- |
| identyfikator (klucz `id` lub kończący się na `Id`/`Ids`) zawierający UUID | `organizationId` |
| znacznik czasu (klucz kończący się na `At`) zawierający datę i godzinę ISO-8601 | `blockedAt` |
| krótki kod pod kluczem kodu (`status`, `kind`, `type`, `source`, `action`, `version`, `statusCode` lub klucz wskazany przez moduł, do którego należy obiekt) | `status: "blocked"` |
| lista nazw kluczy pod kluczem kończącym się na `Keys` | `customFieldKeys` |
| wartość logiczna albo `null` | `isDefault: true` |

Każda inna wartość zmienia się w znacznik `"[erased]"`. Dotyczy to imion i nazwisk, adresów
e-mail, adresów i numerów telefonów, każdego dowolnego tekstu oraz **każdej wartości pola
niestandardowego**, niezależnie od jej typu. Numer NIP czy identyfikator zewnętrzny też jest
usuwany, bo nie jest UUID.

**Adres IP i identyfikator przeglądarki.** Są usuwane z każdego wpisu, który spowodował klient,
niezależnie od tego, jakiego rekordu dotyczy wpis, a z wpisu o innym rekordzie nie jest usuwane nic
więcej. Rozstrzyga jedna reguła, w tej kolejności:

1. Wpis, który jako wykonawcę wskazuje administratora, zachowuje je: należą do administratora,
   także gdy działa on w imieniu klienta.
2. Wpis, który wskazuje działającego klienta, traci je, gdy to klient anonimizowany, a w
   przeciwnym razie je zachowuje, także dla współpracownika z tej samej firmy na koncie klienta.
3. Wpis, który wskazuje klienta tylko jako klienta, w imieniu którego działano, bez
   administratora, traci je.
4. Wpis `tenant.escape_hatch` traci je, gdy zapisanym w nim wykonawcą jest ten klient.
5. Wpis, który nie wskazuje nikogo, traci je, gdy dotyczy konta klienta albo jego organizacji
   osobistej, a przy każdym innym rekordzie je zachowuje. W takich wpisach, które zapisujący przed
   wersją 0.110.0 zostawiali bez wykonawcy, adres jest usuwany nawet wtedy, gdy może należeć do
   integracji albo operatora.

Wpisy o innym rekordzie są wyszukiwane wyłącznie po identyfikatorze klienta, w kształtach z reguł
od 2 do 4, i tylko dopóki zawierają adres IP albo identyfikator przeglądarki.

**Ślad operacji.** Każdy zanonimizowany klient dostaje jeden wpis `audit.redacted`, zapisany przez
system, dotyczący konta klienta. Zawiera tylko liczby i identyfikatory: ile wpisów było w zakresie
i ile się zmieniło, w podziale na typy obiektów, a pod kluczem `outsideTargets` także ile wpisów o
innych rekordach znaleziono i ile z nich się zmieniło.

**Idempotentne i nieodwracalne.** Wpis już wyczyszczony nie jest zapisywany ponownie, więc drugie
uruchomienie niczego nie zmienia i nie zapisuje drugiego wpisu `audit.redacted`. Uruchomienie
przerwane w połowie kończy następne. Usuniętych wartości nic nie przechowuje: nie da się ich
przywrócić.

**W przeglądarce dziennika.** Przeglądarka dziennika audytu w panelu pokazuje usuniętą wartość jako
*Usunięto*, a ostatnia aktywność na pulpicie nigdy nie pokazuje znacznika jako nazwy. Surowy JSON,
polecenie CLI `audit_logs read` i każdy eksport pokazują zapisany `"[erased]"`.

Ten zapis należy do właściciela tabeli. To `AuditRedactionPort` platformy, zarejestrowany jako
`auditRedactionService` obok `auditLogService`
(`packages/platform/src/kernel/ports/audit-redaction.ts`), a jego jedynym wywołującym jest proces
retencji modułu kont klientów (`customer_accounts`).

## Encje

`AuditLogEntry` — `actorAdminUserId`, opcjonalne `impersonatedCustomerAccountId`, opcjonalne
`actorCustomerAccountId`, `action`,
`objectType`, `objectId`, `stateBefore`, `stateAfter`, `ipAddress`, `userAgent`, `requestId`,
`callerSource`, `actedAt`. U zanonimizowanego klienta wartość w `stateBefore`, `stateAfter`, `ipAddress` lub
`userAgent` może być znacznikiem `"[erased]"`.

`requestId` jest zapisywany przy każdym wpisie zapisanym w żądaniu. `ipAddress` i `userAgent` są
zapisywane tylko wtedy, gdy działającym jest administrator (także podczas logowania jako klient)
albo klucz API. We wpisie spowodowanym przez klienta — działającym jest klient; albo zapisał go
system podczas obsługi żądania wykonanego w sesji klienta — są puste. Puste są też we wpisie bez
działającego zapisanym podczas obsługi żądania, które nikogo nie identyfikuje (bez sesji i bez
klucza API, jak anonimowa rejestracja albo weryfikacja adresu e-mail), chyba że jego typ obiektu
moduł deklaruje jako zachowujący je: `admin_users` deklaruje `admin_user`, dla logowania samego
administratora. Adres takiego żądania znajdziesz, łącząc `requestId` z dziennikiem żądań. Wpisy
zapisane przed 0.116.0 pozostają bez zmian.

## Punkty rozszerzenia

- **Wysyłka do zewnętrznego systemu SIEM** — emituj zdarzenie domenowe przy każdym nowym wpisie
  audytu i pozwól integracji przekazywać strumień do Splunk, Elastic itp.
- **Okres przechowywania** — dziś wpisy nie są usuwane po upływie czasu; okres przechowywania
  określa ten, kto utrzymuje platformę. Opisane wyżej usuwanie danych dotyczy jednego klienta, przy
  anonimizacji, i nie usuwa żadnego wpisu.
