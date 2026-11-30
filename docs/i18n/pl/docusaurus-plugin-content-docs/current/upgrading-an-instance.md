---
title: Aktualizacja instancji
description: Przeniesienie instancji Endora Commerce i jej storefrontu z jednego wydania na następne jednym poleceniem — co zmienia, czego nie rusza, co uruchomić ponownie i co zrobić w instancji, której CLI nie zna jeszcze tego polecenia.
sidebar_position: 4
---

# Aktualizacja instancji

Instancja nie zawiera kopii platformy: platforma, powłoka panelu administracyjnego i każdy moduł
to pakiety, od których zależy. Aktualizacja polega na przeniesieniu **wszystkich pakietów
wydania** razem na nową wersję, zainstalowaniu ich i uruchomieniu własnego `setup` instancji —
który generuje pliki, buduje, wykonuje migracje i instaluje każdy moduł zadeklarowany
w instancji. Moduł nowy w wydaniu nie jest jednym z nich, dopóki go nie zadeklarujesz: zobacz
[Dodawanie modułu, który jest nowy w wydaniu](#adding-a-new-module).

Robi to jedno polecenie:

```bash
pnpm run upgrade             # do najnowszego wydania
pnpm run upgrade 0.102.0     # do wskazanego wydania
```

Uruchom je w katalogu głównym instancji. Jeśli instancję utworzyło wydanie, którego CLI nie ma
polecenia `upgrade`, zobacz [Instancje utworzone przed tym poleceniem](#before-the-command).

## Nie używaj `pnpm update`

`pnpm update` wygląda na oczywisty wybór, a zostawia instancję w stanie, który działa — do czasu —
i kończy się kodem `0`:

- Twój `package.json` przypina pakiety wydania do **dokładnych** wersji, żeby drzewo instalowało
  to samo każdego dnia i tylko jedną kopię każdego pakietu. `pnpm update` nigdy nie przesuwa
  dokładnego przypięcia, więc w instancji utworzonej przez wydanie późniejsze niż `0.101.x` nie
  zmienia żadnego z nich. W instancji utworzonej przez `0.101.x` lub starsze dokładny jest tylko
  `@endora-commerce/contracts`: `pnpm update` przesuwa wszystkie pozostałe pakiety, a ten
  zostawia, więc instalują się dwie kopie i pnpm wypisuje ostrzeżenie *unmet peer* dla każdego
  modułu.
- Przed `1.0.0` zakres `^0.101.0` kończy się poniżej `0.102.0`, więc `pnpm update` w ogóle nie
  sięga następnego wydania minor.
- Przepisuje zakresy Twoich pozostałych zależności — `"react": "^19"` staje się `"^19.3.0"` —
  i nigdy nie przesuwa pakietu, który pnpm zainstalował sam jako peer, na przykład
  `@endora-commerce/page-builder-core`.

## Zanim zaczniesz

- **Zatwierdź (commit) bieżący stan**, żeby aktualizacja była jednym diffem do przeczytania
  i cofnięcia: `package.json` każdego członka, `pnpm-lock.yaml` i te same dwa pliki storefrontu.
- **Zrób kopię zapasową bazy danych.** `setup` wykonuje migracje nowego wydania, a migracje nie
  działają wstecz. Z tego samego powodu polecenie odrzuca wersję starszą niż zainstalowana.
- **Zatrzymaj API i jego workery (konsumentów kolejek)**, żeby nic nie obsługiwało żądań w czasie
  zmiany schematu.
- **Podejrzyj wynik** poleceniem `pnpm run upgrade --dry-run`: każdy zakres, który by przesunęło,
  każdy wpis pliku blokady, który by usunęło, i każde polecenie, które by uruchomiło. Niczego nie
  zapisuje i niczego nie uruchamia.

## Co robi

1. Najpierw wszystko sprawdza: że działa w instancji, że platforma jest zainstalowana, że wersja
   istnieje i że **każdy** pakiet wydania zadeklarowany w Twoich manifestach jest opublikowany
   w tej wersji. Każdy problem trafia do jednej odmowy i nic nie zostaje zapisane.
2. W każdym `package.json` instancji — w katalogu głównym, w `backend/`, `admin/` i `docs/` —
   oraz w storefroncie obok niej przesuwa każdy pakiet wydania na nową wersję. Dokładne
   przypięcie pozostaje dokładne, a `^` pozostaje `^`. Żadna inna linia się nie zmienia.
3. W każdym `pnpm-lock.yaml` usuwa wpisy, które wskazują pakiet wydania w innej wersji, żeby pnpm
   rozwiązał je ponownie — także peery, które zainstalował sam.
4. Uruchamia `pnpm install` i `pnpm run setup` w instancji, a potem `pnpm install` w repozytorium
   storefrontu. Każde polecenie jest wypisywane, zanim się wykona.

Jeśli instancja jest już w żądanej wersji, polecenie to mówi i niczego nie zmienia.

### Czego nie rusza

- **Pakietów, które nie należą do wydania.** O tym, które należą, decyduje samo wydanie, a nie
  zakres `@endora-commerce/`, więc moduł wersjonowany osobno, poza wydaniem, i każdy pakiet
  zewnętrzny zachowują zakres, który wpisałeś. Każdy pominięty pakiet z tego zakresu jest
  wymieniony w wyniku.
- **Zależności, która nie jest zakresem wersji** — `file:`, `link:`, `workspace:`, tag. Zostaje
  wymieniona i zachowana.
- **Własnych plików storefrontu.** Storefront to Twoje repozytorium; przesuwają się tylko jego
  pakiety wydania. `--no-storefront` zostawia go całkowicie w spokoju, a
  `--storefront-dir <path>` wskazuje storefront, który nie leży obok instancji. Storefront
  zachowuje więc źródła, z którymi powstał: gdy wydanie zmienia storefront, jaki dostaje nowa
  instalacja, Twój zyska tę zmianę dopiero wtedy, gdy sam ją przeniesiesz — zmianę z wydania
  `0.103.0` opisuje sekcja
  [Bloki modułów w istniejącym storefroncie](#storefront-block-renderers), a dwie z wydania
  `0.104.0` — sekcja [Po aktualizacji do wydania 0.104.0](#after-0-104-0), a zmiany z wydania
  `0.105.0` — sekcja [Po aktualizacji do wydania 0.105.0](#after-0-105-0).

## Po zakończeniu

Na koniec polecenie wymienia, co uruchomić ponownie:

```bash
pnpm run start                                   # API i jego workery
pnpm run preview:admin                           # setup zbudował panel od nowa
cd ../my-shop-storefront && pnpm run build && pnpm run start
```

Zaloguj się i otwórz **Modules** (`/platform/modules`), żeby sprawdzić, że lista się wczytuje.

Jeśli po aktualizacji pnpm zgłasza *unmet peer* dla pakietu zewnętrznego, nowe wydanie podniosło
zakres, który Twój `package.json` wciąż ma niższy. Podnieś go tam do zakresu podanego
w ostrzeżeniu i uruchom `pnpm install`.

### Dodawanie modułu, który jest nowy w wydaniu {#adding-a-new-module}

Aktualizacja przesuwa pakiety, które Twoja instancja już deklaruje. Moduł, który pojawia się
w wydaniu po raz pierwszy, do nich nie należy, więc po aktualizacji nie jest ani zainstalowany,
ani widoczny na ekranie **Modules** — chyba że wymaga go moduł zainstalowany w instancji: wtedy
pierwszy krok `setup`, `endora generate`, sam go deklaruje i instaluje. Żeby mieć każdy inny, zadeklaruj jego pakiet w głównym
`package.json` i uruchom `setup` — w katalogu głównym instancji:

```bash
pnpm add -w -E @endora-commerce/mod-<name>@<version>
pnpm run setup
```

`<version>` to wydanie, w którym jest instancja — wersja, jaką `@endora-commerce/platform` ma
w głównym `package.json`. Potem uruchom ponownie API i podgląd panelu, jak wyżej: `setup` wykonał
migracje modułu, zainstalował go i zbudował panel od nowa.

Obie flagi mają znaczenie:

- **`-w`** — katalog główny instancji jest katalogiem głównym workspace'u, a lista modułów to
  jego `dependencies`. Bez tej flagi pnpm 9 odmawia z błędem `ERR_PNPM_ADDING_TO_ROOT`.
- **`-E` i wersja** — każdy pakiet wydania jest w tym pliku przypięty dokładnie do jednej wersji.
  Bez nich pnpm zapisuje dla tego jednego pakietu zakres `^<version>`, a instalacja, która
  rozwiązuje go od nowa, może wybrać dla niego późniejsze wydanie poprawkowe niż dla reszty: to
  niespójny zestaw opisany w sekcji
  [Instancja niespójna od początku](#instancja-niespójna-od-początku). `pnpm run upgrade`
  zachowuje dokładne przypięcie jako dokładne, a `^` jako `^`, więc zakres zapisany tutaj
  pozostaje zakresem.

O tym, czy moduł jest po instalacji włączony, decyduje deklaracja samego modułu; podaje to sekcja
wydania, które go wprowadza.

## Jeśli krok się nie powiedzie

Polecenie kończy się kodem wyjścia tego kroku i wypisuje, co zostało, jako polecenia do wpisania.
Manifesty wskazują już nową wersję, więc ponowne `pnpm run upgrade <version>` zaczyna od
instalacji. Samo `pnpm run setup` zawsze można bezpiecznie uruchomić ponownie.

## Instancje utworzone przed tym poleceniem {#before-the-command}

Polecenie `upgrade` należy do `@endora-commerce/cli`. Instancja utworzona przez wydanie `0.101.x`
lub starsze ma CLI bez niego i nie ma skryptu `upgrade`. Zainstaluj CLI wydania, na które
przechodzisz, i uruchom polecenie przez nie:

```bash
pnpm add -D -w @endora-commerce/cli@<version>
pnpm exec endora upgrade <version>
```

Żeby od tej chwili mieć `pnpm run upgrade`, dodaj `"upgrade": "endora upgrade"` do `scripts`
w głównym `package.json`.

### Instancje utworzone w wydaniu 0.100.x

Zmierzone z `0.100.2` do `0.101.1`: powyższe polecenia aktualizują instancję i naprawiają to, co
naprawiły pakiety platformy — ekran **Modules** się wczytuje, a `module:enable`,
`module:disable` i `module:uninstall` działają. Trzech rzeczy nie naprawiają pakiety i aktualizacja
ich nie zmienia:

- Dwóch plików, których instalator `0.100.x` nie zapisał — linii `DEPLOYMENT` w `.env` i zależności
  `@endora-commerce/contracts`. Zobacz
  [Instancje utworzone w wydaniu 0.100.2 lub wcześniejszym](./create-your-first-module.md#older-instances).
- Instalator `0.100.x` nie zapisywał storefrontu poza klonem repozytorium. Utwórz go poleceniem
  `endora new storefront` — zobacz [Sklep](./getting-started.md#sklep).
- Instalator `0.100.x` nie zmieniał zajętego portu, więc zanim cokolwiek uruchomisz, sprawdź, czy
  `.env` nie wskazuje bazy danych innego środowiska.

### Instancje utworzone przed wydaniem 0.102.0 {#puck-rename}

Wydanie `0.102.0` przeniosło Page Builder z `@measured/puck` na `@puckeditor/core` — Puck
zmienił nazwę pakietu w wersji 0.21 — a aktualizacja nie zmienia tej nazwy w Twoich plikach. Gdy
`pnpm run upgrade` się zakończy, zastąp `"@measured/puck"` wpisem
`"@puckeditor/core": "^0.23.0"` w każdym `package.json`, który go deklaruje (w katalogu głównym
instancji i w storefroncie), a w swoich plikach — w `app/`, `components/` i `test/` storefrontu
oraz we wszystkim, co Twoje, w `admin/src` lub w module nakładkowym (overlay) — zmień importy
`'@measured/puck'` na `'@puckeditor/core'` i `'@measured/puck/puck.css'` na
`'@puckeditor/core/puck.css'`. Znajdzie je w każdym z drzew
`grep -rl "@measured/puck" --exclude-dir=node_modules .`. Potem uruchom `pnpm install` w obu.
Bez tej zmiany `pnpm run build` storefrontu kończy się błędem sprawdzania typów. Zapisane strony,
bloki i szablony nie wymagają zmian.

### Po aktualizacji do wydania 0.103.0 {#after-0-103-0}

Wydanie `0.103.0` usuwa błąd izolacji tenantów w każdej instancji utworzonej z opublikowanych
pakietów do wydania `0.102.0` włącznie: żądania nie były ograniczane do organizacji klienta ani
klucza API, który je wysyłał, zasięg administratora nie wynikał z jego roli, a wpisy audytu nie
zapisywały administratora, który wykonał operację. **Poprawką jest sama aktualizacja.** Niczego
w instancji nie trzeba w tym celu edytować — `backend/src/index.ts` zostaje bez zmian.

**Przenieś wszystkie pakiety `@endora-commerce/*` razem.** `pnpm run upgrade` tak robi. Jeśli
ustawiasz wersje ręcznie, nie zostaw żadnego z tyłu: gdy platforma jest zaktualizowana,
a `@endora-commerce/mod-organizations` zostaje we wcześniejszej wersji, żaden administrator —
także administrator platformy — nie ma dostępu do żadnej organizacji, a ekrany ograniczone do
organizacji są puste. Backend zapisuje wtedy przy starcie ostrzeżenie, w którym pada nazwa
`adminTenantScopePort`.

Trzy rzeczy, których aktualizacja nie zrobi za Ciebie.

**Przypisz rolę każdemu kontu administratora, które jej nie ma.** Uprawnienia administratora
i organizacje, do których ma dostęp, wynikają z roli przypisanej do konta. Konto bez roli było
dotąd traktowane jak konto z dostępem do wszystkich organizacji; od wydania `0.103.0` jest
odrzucane. Nadal może się zalogować i wylogować, a każda trasa panelu chroniona uprawnieniem —
oraz pierwszy odczyt danych organizacji na każdej innej — odpowiada `403 ADMIN_ROLE_REQUIRED`.
Aktualizacja nie przypisuje takim kontom żadnej roli, bo każda domyślna oznaczałaby nadanie
dostępu, o którym nikt nie zdecydował. Backend przy każdym starcie zapisuje ostrzeżenie z liczbą
takich kont; brak ostrzeżenia oznacza, że ich nie ma.

Administrator, który może się zalogować, wybiera rolę na ekranie **Użytkownicy**. Gdy nie może
żaden, uruchom w katalogu głównym instancji:

```bash
pnpm run admin:create -- --email=<adres e-mail konta> --password-stdin \
  --first-name=<imię> --last-name=<nazwisko> [--role=<kod>]
```

Polecenie znajduje konto po adresie e-mail i je aktualizuje: przypisuje rolę administratora
platformy (`platform_admin`) albo rolę wskazaną przez `--role`, **i ustawia podane hasło** —
dotychczasowe hasło konta przestaje działać. Ustawia też konto jako aktywne, więc nie uruchamiaj
go dla konta, które celowo zdezaktywowano. `--password-stdin` wczytuje hasło, co najmniej
12 znaków, ze standardowego wejścia. Od tego wydania każda instancja ma rolę `platform_admin`:
każdy start upewnia się, że istnieje, i nie da się jej już usunąć. Zobacz
[Każdy administrator ma rolę](./modules/admin_users.md#każdy-administrator-ma-rolę).

Jeśli coś Twojego tworzy konta administratorów przez API, musi teraz przesyłać rolę już przy
tworzeniu: `POST /api/v1/admin/admin-users` bez `adminRoleId` oraz `PATCH`, który ustawia je na
`null`, odpowiadają `400 ADMIN_USER_ROLE_REQUIRED`.

**Uruchom raz przebieg próbny naprawy zamówień.** Wcześniejsze wydanie mogło zostawić zamówienie
anulowane albo opłacone, a mimo to nadal trzymające stan magazynowy lub rezerwację limitu
kredytowego — i nic nie zwalnia ich samo. W katalogu głównym instancji, gdy `pnpm run upgrade`
się zakończy:

```bash
pnpm run cli orders transition-effects-repair           # wypisuje, niczego nie zapisuje
pnpm run cli orders transition-effects-repair --apply   # zwalnia to, co wymieniła lista
```

Przeczytaj listę, zanim ją zastosujesz: zwolnienie zmienia liczniki zarezerwowanego stanu
i dostępny limit. `--except=<identyfikator zamówienia>` pomija zamówienie,
a `--order=<identyfikator zamówienia>` naprawia tylko wskazane — zobacz
[Naprawa zamówień pozostawionych przez wcześniejszą wersję](./modules/orders.md#naprawa-zamówień-pozostawionych-przez-wcześniejszą-wersję).
Polecenie, które wypisuje `No projects matched the filters`, niczego nie uruchomiło, niezależnie
od kodu wyjścia: to `pnpm --filter backend …`, czyli postać dla klonu repozytorium Endora
Commerce, wpisana w instancji.

**Dodaj jedną linię do `vitest.config.mts` storefrontu.** Własne testy `.tsx` storefrontu kończą
się błędem *Failed to parse source for import analysis*, gdy jego instalacja wybierze Vite 8.
Obok bloku `esbuild` w tym pliku dodaj:

```ts
oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
```

#### Bloki modułów w istniejącym storefroncie {#storefront-block-renderers}

Od wydania `0.103.0` pakiet modułu może zawierać komponenty, które wyświetlają w storefroncie
jego własne bloki Page Buildera, a storefront utworzony przez wydanie `0.103.0` lub nowsze
podłącza je sam. **Storefront utworzony wcześniej nie zyskuje tego przez aktualizację**:
aktualizacja przesuwa jego pakiety, a nie źródła. Po aktualizacji buduje się i wyświetla strony,
które wyświetlał wcześniej. Czego mu brakuje:

- blok, który wyświetla wyłącznie pakiet modułu, nie jest rysowany — nie ma skryptu
  `blocks:generate`, który znalazłby pakiet, ani niczego, co zaimportowałoby jego komponent;
- blok modułu, który wyłączyłeś, nie jest ukrywany, podczas gdy nowszy storefront nie wyświetla
  w jego miejscu niczego;
- nie ma pliku `lib/page-builder/local-blocks.tsx` na blok, który storefront wyświetla sam.

Jeśli nie korzystasz z żadnej z tych rzeczy, możesz zostawić storefront bez zmian. Żeby go
uzupełnić, weź pliki ze storefrontu zapisanego przez nowe CLI. Utwórz go obok swojego — ustawienia
wczyta z pliku `.env`, który skopiujesz, a nic nie zostanie zainstalowane ani uruchomione:

```bash
mkdir ../storefront-0.103.0
cp ../my-shop-storefront/.env ../storefront-0.103.0/.env
pnpm exec endora new storefront ../storefront-0.103.0
```

Następnie przenieś z tego katalogu do swojego storefrontu:

1. **Skopiuj pliki, które są nowe**: `components/BlockRenderScope.tsx`, katalog
   `lib/page-builder/`, `scripts/block-discovery.mjs`, `scripts/generate-blocks.mjs`,
   `app/blocks.generated.css` oraz testy `test/block-registry.test.ts`
   i `test/ssr/module-blocks.test.tsx`.
2. **Weź nową wersję plików, które się zmieniły** — a jeśli któryś edytowałeś, nanieś różnicę
   ręcznie: `components/PageBuilderRender.tsx`, `app/layout.tsx`, `app/globals.css`,
   `app/blog/_components/BlogCategoryPage.tsx`, `app/blog/_components/BlogPostBody.tsx`,
   `components/Megamenu/MenuCmsBlockEmbed.tsx`, `lib/api/module-presence.ts`,
   `scripts/theme-discovery.mjs` oraz testy `test/lib/module-presence.test.ts`
   i `test/ssr/block-degradation.test.tsx`.
   `diff -ru ../my-shop-storefront ../storefront-0.103.0` pokazuje każdą różnicę, obok Twoich
   własnych zmian.
3. **Dodaj skrypt do `package.json`** i uruchamiaj go w `dev` i `build`, po `themes:generate`:

   ```json
   "dev": "pnpm run themes:generate && pnpm run blocks:generate && node --env-file-if-exists=.env node_modules/next/dist/bin/next dev",
   "build": "pnpm run themes:generate && pnpm run blocks:generate && next build && pnpm run check:themes",
   "blocks:generate": "node scripts/generate-blocks.mjs",
   ```

4. Jeśli Twój storefront gdziekolwiek sam montuje komponent `<Render>` z Pucka, użyj tam
   `PageBuilderRender`: to jedyne miejsce, w którym stosowane są bloki modułów i reguła
   wyłączonego modułu.
5. Uruchom `pnpm run typecheck`, `pnpm test` i `pnpm run build`, a potem usuń katalog, z którego
   kopiowałeś.

Na ile ta procedura została sprawdzona: na storefroncie utworzonym przez wydanie `0.102.0`
i od tego czasu nieedytowanym daje te same pliki, które ma storefront `0.103.0`, a sprawdzanie
typów, testy i build przechodzą. Nie sprawdzono jej na storefroncie, którego pliki zmieniono, ani
przez wyświetlenie bloku modułu w storefroncie uzupełnionym w ten sposób — przed wdrożeniem
sprawdź strony, które zawierają treść z Page Buildera.

### Po aktualizacji do wydania 0.104.0 {#after-0-104-0}

`pnpm run upgrade 0.104.0` to cała aktualizacja: niczego w instancji nie trzeba w tym celu
edytować. Poniżej: jeden moduł, którego aktualizacja nie dodaje, trzy rzeczy, które po niej
działają inaczej, oraz to, co warto przenieść do istniejącego storefrontu i do własnego kodu.

**Nowy moduł, CRM, nie zostaje dodany przez aktualizację.** `0.104.0` to pierwsze wydanie modułu
`crm` (`@endora-commerce/mod-crm`): szanse sprzedaży z konfigurowalnym przepływem statusów,
tablicą, kalendarzem i analityką, w panelu administracyjnym. Instancja utworzona w wydaniu
`0.103.x` lub wcześniejszym po aktualizacji go nie ma — nie widać go na ekranie **Modules**, a
`/crm/board` odpowiada *Page not found*. (Instancja utworzona przez instalator wydania `0.104.0`
już deklaruje ten pakiet, a `pnpm add` odpowiada *Already up to date*.) Żeby go dodać, w katalogu
głównym instancji:

```bash
pnpm add -w -E @endora-commerce/mod-crm@0.104.0
pnpm run setup
```

Jeśli instancja jest już w nowszym wydaniu, wpisz jego wersję zamiast `0.104.0` — obie flagi
opisuje sekcja [Dodawanie modułu, który jest nowy w wydaniu](#adding-a-new-module). Potem uruchom
ponownie API i podgląd panelu.

- **Po instalacji jest włączony.** `setup` go instaluje, a od ponownego uruchomienia moduł jest
  aktywny, z sekcją **CRM** w menu bocznym. Jeśli chcesz mieć pakiet bez tej funkcji, wyłącz moduł
  na ekranie **Modules** (`/platform/modules`): jego ekrany, uprawnienia i ustawienia znikają,
  jego trasy odpowiadają `503 MODULE_DISABLED`, a nic nie zostaje usunięte.
- **Żadna rola nie dostaje jego uprawnień.** `crm:read`, `crm:write`, `crm:configure`
  i `crm:analytics` nie są automatycznie nadawane żadnej roli. Administrator platformy ma
  wszystkie uprawnienia i widzi moduł od razu; każdej innej roli, która ma z niego korzystać,
  nadaj te cztery.
- **Dane demonstracyjne.** W instancji z załadowanym sklepem demonstracyjnym
  `pnpm run cli demo seed` dodaje demonstracyjny lejek sprzedaży. `pnpm run cli demo reset`
  wycofuje go niezależnie od tego, czy CRM jest włączony; trzy demonstracyjne etykiety wycofuje
  tylko reset uruchomiony przy włączonym CRM.

Co robi moduł, opisuje strona [CRM](./modules/crm.md).

**Trzy rzeczy działają po aktualizacji inaczej.** Żadna nie wymaga kroku, chyba że chcesz
zachować wcześniejsze zachowanie.

- **Na frazę wyszukiwania odpowiada moduł wyszukiwania.** `GET /api/v1/catalog/products` z frazą
  (`q`) — to, co czyta strona `/search` storefrontu — było dotąd obsługiwane z bazy danych,
  chyba że ustawiono `CATALOG_SEARCH_BACKEND=meilisearch`. Gdy zmienna nie jest ustawiona, fraza
  trafia teraz do modułu `search`, o ile jest włączony: wyniki są uporządkowane według trafności
  i wybaczają literówkę, a fragment ze środka słowa lub SKU już nie pasuje. Żeby zachować
  wcześniejsze zachowanie, ustaw `CATALOG_SEARCH_BACKEND=postgres` w pliku `.env` instancji.
- **Zapytania ofertowego z niewycenioną pozycją nie da się zatwierdzić ani zamienić na
  zamówienie.** Akceptacja, zatwierdzenie i zamiana zapytania ofertowego na zamówienie odpowiadają
  teraz `409`, dopóki któraś pozycja nie ma uzgodnionej ceny jednostkowej. Zapytania, które już
  ma status `Approved` i taką pozycję, nie da się zamienić na zamówienie; w tym statusie jego
  pozycji nie można edytować, więc pozostaje złożyć je ponownie (`resubmit`). Żeby je znaleźć:

  ```sql
  select distinct qr.id, qr.business_id
    from quote_requests qr
    join quote_request_items it on it.quote_request_id = qr.id
   where qr.status = 'Approved' and it.agreed_unit_price is null;
  ```

  To samo zapytanie z `qr.status = 'Completed'` wypisuje zapytania ofertowe, z których w ten
  sposób już złożono zamówienia; same zamówienia pozostają bez zmian.
- **Słownik zawiera każdy język ISO 639-1.** Brakujące wiersze są dodawane przy pierwszym starcie
  po aktualizacji jako nieaktywne, więc nic, co czyta aktywne języki, się nie zmienia; `en-US`
  i `pl-PL` pozostają jedynymi aktywnymi, dopóki nie aktywujesz kolejnego. Dodany wiersz, który
  usuniesz, wraca przy następnym starcie — zamiast usuwać, zostaw go nieaktywnym.

**W istniejącym storefroncie**, który zachowuje źródła, z którymi powstał:

- W `lib/api/cms.ts` zmień tag pamięci podręcznej przy pobraniu `getCmsPageIndex` z `'cms:page'`
  na `CMS_STOREFRONT_CACHE_TAGS.pageIndex`, importowany z `@endora-commerce/contracts`. Bez tej
  zmiany wszystko działa dalej, a nowo opublikowana strona CMS trafia do `sitemap.xml` dopiero
  po upływie 60-sekundowego okna pamięci podręcznej.
- Kategoria może teraz mieć treść z Page Buildera, edytowaną przez akcję **Content** w drzewie
  kategorii. Storefront pokazuje ją tylko wtedy, gdy ją wyświetla. Storefront zapisany przez CLI
  wydania `0.104.0` to robi: `app/(catalog)/c/[slug]/page.tsx` wywołuje
  `getCategoryPageContent(node.id, ctx)`, funkcję z `lib/api/catalog.ts`, i rysuje wynik
  komponentem `components/CategoryContent.tsx`. Żeby je przenieść, utwórz storefront, z którego
  skopiujesz pliki, tak jak w sekcji
  [Bloki modułów w istniejącym storefroncie](#storefront-block-renderers).

**`@dnd-kit/core` to nowa zależność peer pakietu `@endora-commerce/admin-kit`.** pnpm sam
instaluje brakujący peer, o ile tego nie wyłączyłeś, więc instancja nie musi nic robić. Jeśli
Twój `.npmrc` ustawia `auto-install-peers=false`, dodaj `"@dnd-kit/core": "^6.3.1"` do
`dependencies` w `admin/package.json`, który deklaruje ten pakiet, i uruchom `pnpm install`.

**Jeśli Twój własny kod implementuje port platformy albo buduje jeden z jej rekordów** — moduł
nakładkowy albo dubler testowy — cztery kształty z `@endora-commerce/contracts` zyskały wymagany
element i taki kod nie skompiluje się, dopóki go nie ma: `CartRecord.sourceQuoteRequestId`
(`null`, gdy koszyk nie powstał z zapytania ofertowego), `CatalogAttributeView.isPriceRule`
(`false`), `AuthSessionReadPort.lastSeenByAdminUser` i `LanguageSeedPort.ensureSeeded`.

Na ile zostało to sprawdzone: aktualizacja z `0.103.1`, w instancji utworzonej z demonstracyjnym
zestawem modułów, przeszła do końca z pnpm 9 i bez żadnej ręcznej edycji, a panel i niezmieniony
storefront zbudowały się potem i wyświetlały swoje strony; następnie dodano `crm` poleceniami
`pnpm add -w` i `setup` — po instalacji był włączony. Dokładną postać `pnpm add` podaną wyżej
uruchomiono w pomocniczym workspace'ie, a nie w zaktualizowanej instancji. Nie sprawdzono
wyłączenia `crm`, obu zmian w storefroncie, instancji z `auto-install-peers=false` ani instancji
z modułami nakładkowymi; to, co ta sekcja o nich mówi, pochodzi z dzienników zmian wydania.

### Po aktualizacji do wydania 0.105.0 {#after-0-105-0}

`pnpm run upgrade 0.105.0` przenosi pakiety i wykonuje migracje wydania, a instancja uruchamia się
potem bez edycji żadnego ze swoich plików. To wydanie zmienia zachowanie: sposób logowania
administratorów i czas życia sesji, kanał sprzedaży, do którego należy zamówienie i metoda, to,
kto odczytuje pole niestandardowe, oraz szereg odpowiedzi API. Ta sekcja mówi, co zrobić i w
jakiej kolejności, a potem — co działa inaczej, osobno dla każdego czytelnika:
[operatorów](#after-0-105-0-operators), [klientów API i integratorów](#after-0-105-0-api),
[autorów modułów i modułów nakładkowych](#after-0-105-0-authors) oraz właściciela
[istniejącego storefrontu](#after-0-105-0-storefront).

#### Co zrobić i w jakiej kolejności {#after-0-105-0-steps}

Przed aktualizacją:

1. **Odczytaj `quote_requests.expiry_days`** — *Automatyczne wygaszenie oczekujących po (dni)* na
   karcie Zapytania ofertowe w **Ustawieniach** — dla domyślnego kanału sprzedaży. Przy `0`,
   wartości domyślnej, nic z tego nie wynika. Przy każdej innej wartości zadanie wygaszające,
   które od tego wydania rzeczywiście działa, w pierwszych przebiegach po aktualizacji wygasza
   każde otwarte zapytanie ofertowe nieaktywne przez tyle dni. Jeśli chcesz najpierw przejrzeć
   otwarte zapytania, ustaw wcześniej `0`; regułę opisuje punkt *Zapytania ofertowe wygasają* w
   części [Dla operatorów](#after-0-105-0-operators).
2. **W instancji z jednym kanałem sprzedaży odczytaj `orders.min_order_value`.** Ustawione dla
   kanału domyślnego, a nie dla wszystkich kanałów, nie było egzekwowane dla zamówień ze
   storefrontu, a teraz jest.
3. **Jeśli Twoje zadanie uruchamia `demo reset`**, zdecyduj, czy jego wiersz poleceń potrzebuje
   `--force-delete-financial-records`: bez tej flagi reset odmawia teraz wycofania danych
   demonstracyjnych, w których przyjęto płatność albo wystawiono fakturę.

Po aktualizacji, zanim instancja znów przyjmie ruch:

4. **Za reverse proxy sprawdź, czy ustawiono `TRUSTED_PROXY_HOPS` albo `TRUSTED_PROXY_ADDRESSES`**
   w środowisku backendu. Żadna z tych zmiennych nie jest nowa. Nowy jest limit błędnych haseł
   administratora liczony dla adresu klienta: bez jednej z nich każde żądanie ma adres proxy, więc
   pięć błędnych haseł do jednego konta, wysłanych przez kogokolwiek, opóźnia logowanie na to
   konto z każdego urządzenia, na którym wcześniej się na nie nie zalogowano. Jak dobrać wartość,
   mówi
   [punkt G3 listy kontrolnej pierwszego wdrożenia](./deployment/first-deployment-checklist.md#g3-wskaż-backendowi-któremu-serwerowi-pośredniczącemu-wolno-podawać-adres-ip-klienta).
5. **W instancji z więcej niż jednym kanałem sprzedaży** — a jest nią każda instancja z
   załadowanymi danymi demonstracyjnymi — przejrzyj każdą metodę dostawy i
   płatności (*Metody dostawy i płatności są udostępniane w wybranych kanałach sprzedaży* poniżej)
   i wprowadź zmiany z części [W istniejącym storefroncie](#after-0-105-0-storefront).
6. **Przejrzyj definicje pól niestandardowych** na ekranie Pola niestandardowe. Aktualizacja
   oznacza każdą istniejącą definicję jako `customer`, więc nic, co klienci i integracje dotąd
   otrzymywali, nie zostaje wycofane. Każde pole, którego wartości są przeznaczone tylko dla
   administratorów, przestaw na `internal`.
7. **Jeśli skrypt albo integracja wywołuje `POST /api/v1/admin/i18n/reload` lub
   `GET /api/v1/admin/i18n/coverage`**, nadaj roli administratora, jako który się loguje,
   uprawnienie `settings:write` dla pierwszej trasy i `settings:read` dla drugiej.
8. **Tylko w publicznej instancji demonstracyjnej, która celowo publikuje hasło administratora**,
   rozważ `ADMIN_AUTH_ACCOUNT_WIDE_LIMIT=off` — punkt *Logowanie administratora jest ograniczane*
   poniżej mówi, kiedy i co ta zmienna wyłącza.
9. **Zbuduj własne moduły ponownie z tym wydaniem.** Źródła, które implementują jeden z portów
   wymienionych w części [Dla autorów modułów i modułów nakładkowych](#after-0-105-0-authors), nie
   skompilują się, dopóki ich nie zmienisz, a moduł, który tworzy metodę dostawy lub płatności,
   trzeba wydać ponownie.

W dowolnym momencie:

10. Dodaj trzy wiersze do pliku `.gitignore` instancji, który zachowuje treść, z jaką powstał:

    ```
    docs/build/
    docs/.docusaurus/
    backend/var/
    ```

    Zbudowanie strony dokumentacji instancji zapisuje dwa pierwsze katalogi, a gdy git je śledzi,
    różnica po aktualizacji to już nie `package.json` każdego członka workspace'u i plik
    blokady — w aktualizacji opisanej na końcu tej sekcji były to 162 pliki. Jeśli któryś z nich
    jest już w repozytorium, uruchom raz `git rm -r --cached docs/build docs/.docusaurus`: git
    nigdy nie ignoruje pliku, który śledzi. `backend/var/` to miejsce, w którym zapisywane są
    pliki przesłane do biblioteki zasobów, dopóki `assets.local.base_dir` ma wartość domyślną
    `var/assets`. Plik `.gitignore` z żadnego wydania go nie obejmuje, więc katalog pojawia się
    jako nieśledzony obok różnicy z aktualizacji. To dane Twojego sklepu, a nie źródła: trzymaj
    go poza repozytorium i twórz jego kopię zapasową razem z bazą danych — baza odtworzona bez
    niego zawiera zasoby, których plików brakuje.
11. W instancji z załadowanym sklepem demonstracyjnym uruchom ponownie `pnpm run cli demo seed`.
    Demonstracyjna rola `sales_representative` dostała przy tworzeniu kod uprawnienia, którego
    nie deklaruje żaden moduł, przez co edytor ról odrzuca każdy zapis tej roli odpowiedzią
    `400 Unknown permission(s): organizations:read.assigned`; ponowne załadowanie danych wycofuje
    ten kod z roli i niczego więcej w niej nie zmienia.

#### Dla operatorów {#after-0-105-0-operators}

**Logowanie administratora jest ograniczane.** Hasło albo kod drugiego składnika dla konta
administratora można próbować tylko kilka razy z rzędu: pięć błędnych prób z jednego adresu na
jedno konto albo dwadzieścia na jedno konto ze wszystkich adresów łącznie rozpoczyna opóźnienie
jednej minuty, które podwaja się z każdą kolejną błędną próbą, najwyżej do piętnastu minut. W
czasie opóźnienia próba otrzymuje odpowiedź `429 ADMIN_AUTHENTICATION_THROTTLED`, a poprawne hasło
również jest odrzucane. Nic nie jest blokowane na stałe: licznik zeruje udana próba, a bez niej
jest zapominany trzydzieści minut po pierwszej błędnej.

- Zakończone logowanie hasłem zostawia na urządzeniu plik cookie `b2b_admin_device`. To nie jest
  sesja i niczego nie daje; urządzenie, które go ma, jest liczone we własnym limicie pięciu prób,
  a nie w limicie dwudziestu dla konta, więc błędne hasła wysyłane przez kogoś innego nie
  odcinają administratora od urządzenia, z którego już korzystał.
- Żeby wyzerować wszystkie liczniki jednego konta, w katalogu głównym instancji:

  ```bash
  pnpm run cli admin_users unlock --email=<their e-mail>
  ```

  W obrazie produkcyjnym to samo polecenie to
  `node dist/cli.js admin_users unlock --email=<their e-mail>`, uruchomione w kontenerze backendu.
  Pierwszy wiersz jego wyjścia podaje, na której instancji Redis zadziałało.
- Każde opóźnienie rozpoczęte dla istniejącego konta zapisuje jeden wpis w dzienniku audytu,
  `admin_user.authentication_throttled`.
- Liczniki są przechowywane w Redis. Dopóki Redis nie odpowiada, logowanie jest odrzucane
  odpowiedzią `503 ADMIN_AUTHENTICATION_UNAVAILABLE`.
- **Publiczna instancja demonstracyjna.** Limit dwudziestu prób zakłada, że hasło jest tajne. W
  instancji, która celowo publikuje adres e-mail i hasło administratora, każdy odwiedzający jest
  urządzeniem logującym się po raz pierwszy i korzysta z tego wspólnego limitu. W takiej
  instancji, i tylko w takiej, ustaw `ADMIN_AUTH_ACCOUNT_WIDE_LIMIT=off` w środowisku backendu i
  uruchom go ponownie. Zmienna wyłącza liczenie błędnych **haseł** dla całego konta i nic więcej —
  limit dla adresu, limit dla znanego urządzenia, oba limity kodów drugiego składnika i
  opóźnienia pozostają — a backend, dopóki limit jest wyłączony, zapisuje ostrzeżenie w logu
  przy każdym starcie. Działa wyłącznie dokładna wartość `off`. To nie jest ustawienie i nie da
  się go zmienić w panelu administracyjnym. Plik `compose.prod.yml` zapisany przez wcześniejsze
  wydanie nie przekazuje tej zmiennej do backendu: dodaj
  `ADMIN_AUTH_ACCOUNT_WIDE_LIMIT: ${ADMIN_AUTH_ACCOUNT_WIDE_LIMIT}` obok wiersza
  `TRUSTED_PROXY_ADDRESSES`. Nie ustawiaj jej tam, gdzie hasła administratorów nie są publiczne.

Liczby są stałymi modułu, a nie ustawieniami. Zobacz
[Ograniczanie powtarzanych błędnych haseł i kodów](./modules/admin_users.md#ograniczanie-powtarzanych-błędnych-haseł-i-kodów).

**Zmiana danych uwierzytelniających kończy sesje uzyskane przed nią.** Spodziewaj się, że
administratorzy i klienci zostaną wylogowani na pozostałych urządzeniach tam, gdzie dotąd nie
byli:

- administrator, który zmienia własne hasło albo wyłącza własną weryfikację dwuetapową,
  kończy wszystkie pozostałe sesje konta i zachowuje tę, z której dokonano zmiany;
- dezaktywacja albo usunięcie administratora kończy wszystkie sesje konta, a sesja konta, które
  nie jest aktywne, jest odrzucana niezależnie od tego, czy cokolwiek ją unieważniło;
- `pnpm run admin:create` uruchomione ponownie dla istniejącego konta zastępuje jego hasło, jak
  dotąd, a teraz kończy też wszystkie sesje tego konta;
- klient, który zmienia hasło albo wyłącza weryfikację dwuetapową, kończy wszystkie
  pozostałe sesje konta; użycie odnośnika resetującego hasło kończy je wszystkie, podobnie jak
  zresetowanie drugiego składnika klienta przez administratora.

Każda z tych operacji wycofuje też logowanie rozpoczęte i niedokończone — oczekujące wyzwanie
drugiego składnika albo bilet konfiguracji. Klucze API nie są sesjami i pozostają bez zmian.
Zobacz [Sesje a zmiana hasła](./modules/admin_users.md#sesje-a-zmiana-hasła).

**Żeby zmienić własne hasło, administrator podaje obecne.** Ekran profilu ma pole *Obecne hasło*
nad polem *Nowe hasło*, wymagane tylko wtedy, gdy wpisano nowe hasło, a nowe hasło równe obecnemu
jest odrzucane. Reset hasła innego administratora na ekranie **Users** oraz `admin:create`
pozostają bez zmian.

**Czas bezczynności do wylogowania obowiązuje każdego administratora.**
`admin.idle_logout_minutes` trafia teraz do każdego zalogowanego administratora. Administrator,
którego rola nie obejmuje `settings:read`, był wylogowywany po wbudowanych 60 minutach niezależnie
od ustawienia, a teraz jest wylogowywany po skonfigurowanym czasie.

**Pole niestandardowe ma odbiorców.** Każda definicja mówi, komu zwracane są jej wartości:
`internal` — tylko administratorom — albo `customer` — także w odpowiedziach dla klienta
dotyczących jego zamówień i zapytań ofertowych oraz w zewnętrznych (dla klucza API) odpowiedziach
z zamówieniami. Definicje istniejące przed aktualizacją mają `customer`; pole utworzone od teraz
ma `internal`, chyba że autor wybierze inaczej w formularzu definicji (*Kto widzi wartość*).
Zmiana odbiorców działa od następnego odczytu, a do każdego procesu API może dotrzeć z opóźnieniem
do pięciu sekund. Zobacz
[Widoczność: kto odczytuje wartości pola](./architecture/custom-fields.md#widoczność-kto-odczytuje-wartości-pola).

**Zapytania ofertowe wygasają.** Zadanie wygaszające, które opisuje dokumentacja modułu
`quote_requests`, teraz działa: co 30 minut, w każdym procesie obsługującym kolejki, dopóki moduł
jest włączony. `quote_requests.expiry_days = 0`, wartość domyślna, wyłącza je. W przeciwnym razie
zapytanie, które nadal ma status `Pending` albo `Created from admin`, od tylu dni nie dostało
żadnego wpisu w historii i nie zawiera oferty, której termin ważności jeszcze nie minął,
otrzymuje status `Expired`.

- **Włączenie ustawienia albo obniżenie jego wartości wygasza zaległości.** Reguła dotyczy
  wszystkiego, co jest otwarte, a nie liczy się od dnia ustawienia — a instancja, która ma już to
  ustawienie, trafia na te zaległości w pierwszych przebiegach po tej aktualizacji.
- Jeden przebieg wygasza najwyżej 500 zapytań, od najstarszych; większe zaległości są
  obsługiwane w kolejnych przebiegach.
- Dla zapytania, które powinno było wygasnąć ponad 24 godziny przed przebiegiem, który do niego
  dotarł, nie jest zapisywany rekord powiadomienia. Wpis w historii nadal powstaje, a
  `rfq.expired.v1` nadal jest emitowane.
- Zadanie odczytuje wartość domyślnego kanału sprzedaży i stosuje ją do zapytań z każdego kanału;
  kanał ustawiony na `0` nie jest wyjątkiem.

Zobacz [Zadania w tle](./modules/quote_requests.md#zadania-w-tle).

**Zamówienie złożone w storefroncie jest zapisywane w kanale sprzedaży, w którym wykonano
żądanie.** `POST /api/v1/orders` brał dotąd kanał zamówienia z opcjonalnego pola `salesChannelId`
w treści żądania, a gdy go nie było — używał kanału domyślnego; teraz używa kanału rozpoznanego dla
żądania — `X-Sales-Channel`, `?salesChannel=`, mapa hostów, a w ostatniej kolejności kanał
domyślny — i odrzuca treść żądania, która wskazuje inny kanał. Co to oznacza, zależy od liczby
kanałów sprzedaży w instancji. Instancja z załadowanymi danymi demonstracyjnymi ma dwa —
`pl_retail`, domyślny, oraz `pl_b2b_vip` — więc dotyczy jej przypadek *Więcej niż jeden*, tutaj i
przy metodach poniżej.

- **Jeden kanał sprzedaży.** Zmienić może się jedna rzecz. Jeśli `orders.min_order_value` jest
  ustawione **dla kanału domyślnego**, a nie dla wszystkich kanałów, to nie było egzekwowane dla
  zamówień ze storefrontu, a teraz jest. Jeśli nie masz pewności, który to przypadek, sprawdź
  wartość w **Ustawieniach** przed aktualizacją.
- **Więcej niż jeden.** Nowe zamówienia składane w storefroncie kanału innego niż domyślny są
  zapisywane w tym kanale, a nie w domyślnym, i obowiązują dla nich jego minimalna wartość
  zamówienia, magazyny, ustawienia realizacji, numeracja zamówień, dane sprzedawcy i numeracja
  faktur oraz język wiadomości e-mail. Istniejące zamówienia nie są zmieniane. Koszyki nadal
  powstają w kanale domyślnym, więc ceny pozycji i promocje takiego zamówienia są nadal z kanału
  domyślnego, a każdy produkt został sprawdzony względem kanału żądania, które dodało go do
  koszyka, a nie względem kanału zamówienia — zobacz *Który kanał sprzedaży zapisuje zamówienie*
  na stronie modułu `orders`.

**Metody dostawy i płatności są udostępniane w wybranych kanałach sprzedaży.** Na ekranach
`/delivery-methods` i `/payment-methods` każda metoda ma teraz pole **Kanały sprzedaży**, a wybór
jest egzekwowany: storefront pokazuje tylko metody dostępne w kanale, w którym kupuje klient, a
zamówienie z metodą niedostępną w jego kanale jest odrzucane. Metoda nieprzypisana do żadnego
kanału jest dostępna w każdym kanale.

- **Jeden kanał sprzedaży.** Nic się nie zmienia: każda metoda jest dostępna w jedynym kanale,
  niezależnie od tego, czy jest do niego przypisana, czy nie jest przypisana do żadnego.
- **Więcej niż jeden: przejrzyj każdą metodę.** Kolumna **Kanały sprzedaży** na obu ekranach
  pokazuje stan każdej z nich.
  - Przypisane **tylko do kanału domyślnego**, a więc po aktualizacji niedostępne przy składaniu
    zamówienia w pozostałych kanałach: każda metoda utworzona dotąd w panelu administracyjnym, bo
    ekrany nie dawały innej możliwości, oraz każda metoda utworzona przez moduł bramki płatności
    lub przewoźnika **we wcześniejszym wydaniu** w instancji, która była już uruchomiona. Nic nie
    poszerza ich za Ciebie — takiej metody nie da się odróżnić od ograniczonej celowo.
  - Nieprzypisane **do żadnego kanału**, a więc dostępne w każdym kanale: każda metoda tworzona
    przez moduł od tego wydania, niezależnie od chwili instalacji; metody utworzone przez moduł we
    wcześniejszym wydaniu podczas pierwszej konfiguracji instancji, przed jej pierwszym
    uruchomieniem; oraz metody z danych demonstracyjnych.

  Otwórz każdą metodę i wybierz jej kanały albo odznacz wszystkie, aby była dostępna wszędzie.
- **Metoda dostawy utworzona w panelu administracyjnym we wcześniejszym wydaniu może nie być
  oferowana przy składaniu zamówienia w żadnym kanale**, niezależnie od liczby kanałów w
  instancji — i nie była też przed aktualizacją. Ekran nie wysyłał adaptera, więc metoda została
  zapisana z własnym kodem jako adapterem, a jeśli ten kod nie jest kluczem zarejestrowanego
  adaptera, nie ma czym jej oferować. To wydanie oznacza taki wiersz jako *Nieoferowana przy
  składaniu zamówienia*, wraz z przyczyną. Otwórz metodę i wybierz adapter w nowym polu
  **Adapter** — *Wysyłka własna (ręczna)* dla przesyłek, które nadajesz samodzielnie. Od tej
  chwili jest oferowana w kanałach, do których jest przypisana, czyli dla metody utworzonej w ten
  sposób — tylko w kanale domyślnym. Metod płatności to nie dotyczy: nie dało się utworzyć metody
  z adapterem, który nie jest zarejestrowany.

Przypisywanie kanałów sprzedaży wymaga `delivery_methods:write` / `payment_methods:write` i
niczego więcej; uprawnienia kanałów sprzedaży nie są potrzebne.

**Listy dozwolonych metod organizacji obowiązują przy każdym sposobie składania zamówienia.**
Metoda dostawy lub płatności spoza niepustej listy dozwolonych metod organizacji, dla której
składane jest zamówienie, jest odrzucana przy składaniu zamówienia i przy jego podglądzie — w
storefroncie, przy przyjmowaniu zamówień z kluczem API oraz wtedy, gdy administrator tworzy
zamówienie dla klienta. Żadne ustawienie nie zwalnia z tego administratora: formularz tworzenia
pokazuje każdą metodę, a podgląd i utworzenie odrzucają tę, której organizacja nie dopuszcza.
Pusta lista, jak dotąd, niczego nie ogranicza. Zobacz
[Listy dozwolonych metod przy składaniu zamówienia](./modules/orders.md#listy-dozwolonych-metod-przy-składaniu-zamówienia).

**Adapter metody dostawy wybiera się na ekranie `/delivery-methods`.** Formularz ma wymagane pole
wyboru **Adapter**. Metoda, której adaptera nie dostarcza żaden włączony moduł, jest oznaczona
jako *Nieoferowana przy składaniu zamówienia* wraz z przyczyną, a naprawia się ją, otwierając ją
i wybierając zarejestrowany adapter; nic nie jest za Ciebie przepisywane ani usuwane. Adaptera
metody, do której odwołują się przesyłki, nie da się zmienić: ustaw metodę jako nieaktywną i
utwórz drugą dla innego adaptera.

**Ekran Webhooks oferuje te typy zdarzeń, które są dostarczane, i żadnych innych.** Zapisana
subskrypcja, która wskazuje typ przez nic niedostarczany, zostaje zachowana, jest na ekranie
oznaczona jako niedostarczana i niczego nie otrzymuje, jak dotąd. Dostarczanych jest sześć typów,
których dotąd nie dostarczano: `product.created.v1`, `product.updated.v1`,
`product.archived.v1`, `rfq.created.v1`, `rfq.expired.v1` i `credit_limit.adjusted.v1`. Nic nie
jest grupowane — subskrypcja `product.updated.v1` otrzymuje jedno dostarczenie na każdy produkt
zapisany przez import albo edycję zbiorczą. Zobacz
[Które zdarzenia są dostarczane](./modules/webhooks.md#które-zdarzenia-są-dostarczane).

**Wiadomość e-mail, która została tylko zapisana w logu serwera, nie jest odnotowywana jako
wysłana.** W instancji bez `SMTP_URL` wiersze `email_deliveries` są zapisywane z
`status = 'logged'` zamiast `'sent'` (wiersze zapisane wcześniej zachowują `sent`), wystawienie
faktury albo ponowne wysłanie jej wiadomości z panelu administracyjnego informuje, że wiadomości
nie wysłano, bo nie skonfigurowano serwera poczty, a przypomnienie o wydarzeniu CRM jest
odnotowywane jako dostarczone wyłącznie do dzwonka powiadomień.

**`demo reset` to jedna transakcja i odmawia, gdy dane demonstracyjne obejmują dokumenty
finansowe.** Albo kończy się w całości, albo niczego nie zmienia. Wycofuje też to, co zostało po
korzystaniu ze sklepu demonstracyjnego w ramach organizacji demonstracyjnej — zamówienia, koszyki,
zapytania ofertowe, adresy i podobne; te wiersze są usuwane, a dane innej organizacji pozostają
nietknięte. Polecenie kończy się kodem 1, zanim cokolwiek usunie, gdy organizacja demonstracyjna
ma płatność opłaconą lub zwróconą, fakturę albo korektę, rekord systemu księgowego albo zwrot, i
wypisuje, ile każdego z nich znalazło. Zamówienia złożone i nigdy nieopłacone się nie liczą. Żeby
usunąć dokumenty finansowe razem z resztą:

```bash
pnpm run cli demo reset --force-delete-financial-records
```

Flaga jest odczytywana wyłącznie z tego wiersza poleceń. Pełną listę tego, co się liczy, podaje
strona [Pierwsze kroki](./getting-started.md).

**Endpoint stanu podaje wydanie.** Pole `version` w `GET /api/v1/_health` to wersja pakietu
`@endora-commerce/platform` załadowanego przez proces — `0.105.0` — albo `unknown`, podczas gdy
dotąd każda instancja podawała `0.0.0`. Monitoring, który porównywał to pole z `0.0.0`, albo
wdrożenie, które sterowało nim zmienną `npm_package_version`, wymaga zmiany. Panel administracyjny
pokazuje to samo wydanie jako znaczek pod logotypem w menu bocznym. Zobacz
[Pole `version`](./operations/health-endpoint.md#pole-version).

**W dzienniku audytu przybywa wpisów i ubywa szumu.** Każdy zapis bloku, szablonu albo hooka CMS
wykonany w panelu zostawia teraz wpis w dzienniku audytu (`cms_block.*`, `cms_template.*`,
`cms_hook.*`), tak jak dotąd zapisy stron. Zmiana własnego hasła przez administratora jest
zapisywana jako `admin_user.change_password` z `via: 'self_service'`, a nie jako
`admin_user.update`. A cztery zadania cykliczne — domykanie następstw zamówień, przypomnienia o
wydarzeniach CRM, porządkowanie przebiegów plików produktowych i przegląd statusów cenników —
nie zapisują już wiersza `tenant.escape_hatch` w przebiegu, który nie ma nic do zrobienia, co w
spokojnej instancji dawało kilka tysięcy wierszy dziennie.

Trzy drobniejsze rzeczy: administrator, którego konto nie ma roli, widzi o tym komunikat w panelu
administracyjnym; karty szansy sprzedaży w CRM pokazują liczniki, a migracja, która dodaje
liczniki nieprzeczytanych wiadomości, oznacza każdą wiadomość napisaną przed nią jako przeczytaną
przez wszystkich; a kampania newslettera bez kanału sprzedaży jest podglądana i wysyłana z
identyfikacją wizualną kanału domyślnego.

#### Dla klientów API i integratorów {#after-0-105-0-api}

Uwierzytelnianie i autoryzacja:

- **Zabezpieczenie trasy odpowiada przed walidacją treści żądania.** Na każdej trasie, która
  deklaruje zabezpieczenie sesją, uprawnieniem albo kluczem API, żądanie bez ważnych danych
  uwierzytelniających otrzymuje `401`, a bez uprawnienia `403`, niezależnie od treści. Klient,
  który dla niepoprawnej treści wysłanej bez danych uwierzytelniających oczekiwał
  `400 VALIDATION_FAILED`, zobaczy `401`/`403`. Uprawniony klient z niepoprawną treścią otrzymuje
  to samo `400` co dotąd, a treść odrzucana przez sam parser — błędny JSON, nieobsługiwany typ
  mediów, treść ponad limit — nadal otrzymuje odpowiedź jako pierwsza.
- **`PATCH /api/v1/admin/me` wymaga `currentPassword` do zmiany hasła.** `password` bez tego pola
  to `400 VALIDATION_FAILED`; błędne — `403 CURRENT_PASSWORD_INVALID`; nowe hasło równe obecnemu —
  `400 NEW_PASSWORD_UNCHANGED`. Odrzucone żądanie niczego nie zmienia, także imienia i nazwiska
  wysłanych razem z nim. Żądanie bez `password` działa jak dotąd.
- **Trasy danych uwierzytelniających administratora mogą odpowiedzieć
  `429 ADMIN_AUTHENTICATION_THROTTLED`**, z nagłówkiem `Retry-After` i tą samą liczbą w
  `error.details.retryAfterSeconds`, albo `503 ADMIN_AUTHENTICATION_UNAVAILABLE`:
  `POST /api/v1/auth/admin/login`, obecne hasło w `PATCH /api/v1/admin/me`,
  `POST /api/v1/auth/admin/mfa/verify`, `POST /api/v1/admin/account/mfa/disable` i
  `POST /api/v1/admin/account/mfa/recovery-codes/regenerate`. Trasy klientów pozostają bez zmian.
- **Jedno wyzwanie drugiego składnika dopuszcza pięć kodów**, dla klientów i administratorów,
  niezależnie od tego, jak są wysyłane; kolejny kod to `429 MFA_TOO_MANY_ATTEMPTS`, a logowanie
  zaczyna się od nowa.
- **Sesja konta administratora, które jest zdezaktywowane albo usunięte, otrzymuje
  `401 UNAUTHORIZED`** na każdej trasie panelu; trasa z kodem uprawnienia odpowiadała jej
  `403 FORBIDDEN`. Aktywne konto bez uprawnienia nadal otrzymuje `403`.
- **Przy logowaniu klienta `403 ACCOUNT_BLOCKED` pojawia się tylko wtedy, gdy hasło jest
  poprawne.** Błędne hasło do zablokowanego konta to `401 INVALID_CREDENTIALS`.
- **`POST /api/v1/admin/i18n/reload` wymaga `settings:write`, a
  `GET /api/v1/admin/i18n/coverage` wymaga `settings:read`**; sesja bez tego kodu otrzymuje `403`.
- **Subskrypcje push należą do tego, kto je utworzył.**
  `DELETE /api/v1/storefront/pwa/subscriptions` usuwa subskrypcję tylko wtedy, gdy żądanie zawiera
  jej własne klucze — `{ endpoint, keys: { p256dh, auth } }` — albo sesję klienta, do którego
  należy; w obu przypadkach odpowiada `204`. `POST` na tę samą ścieżkę aktualizuje już
  zarejestrowany endpoint na podstawie tego samego dowodu, a w przeciwnym razie odpowiada `201` z
  nowym `id` i niczego nie zapisuje.

Zamówienia, metody i zapytania ofertowe:

- **`POST /api/v1/orders` zapisuje kanał rozpoznany dla żądania.** `salesChannelId` w treści,
  które wskazuje inny kanał, to `422 VALIDATION_FAILED` z
  `details.code = "order_sales_channel_mismatch"`. Przestań wysyłać to pole i podaj kanał w
  `X-Sales-Channel`.
- **Składanie zamówienia i jego podgląd odrzucają metodę, której nie dopuszcza kanał zamówienia
  albo organizacja** — `400 VALIDATION_FAILED` z `error.details.code` równym
  `delivery_method_not_in_sales_channel`, `payment_method_not_in_sales_channel`,
  `delivery_method_not_allowed_for_organization` albo
  `payment_method_not_allowed_for_organization`, na `POST /api/v1/orders`,
  `POST /api/v1/orders/preview-total`, `POST /api/v1/admin/orders`,
  `POST /api/v1/admin/orders/preview` i `POST /api/v1/external/orders`. Na ostatniej z nich odmowa
  z powodu listy dozwolonych metod już istniała; jej `error.message` kończy się teraz *"… is not
  available to this Organization."*, `error.details` jest obecne, a gdy obie metody są spoza
  list, wskazywana jest metoda dostawy. Dopasowuj po `error.details.code`.
- **`GET /api/v1/delivery-methods` i `GET /api/v1/payment-methods` zwracają metody kanału
  rozpoznanego dla żądania.** Klient, który nie wysyła `X-Sales-Channel`, otrzymuje odpowiedź dla
  kanału domyślnego. Zakup jednym kliknięciem działa tak samo:
  `GET /api/v1/quick-order/one-click/eligibility` odpowiada
  `{ enabled: false, reason: "missing_defaults" }`, gdy domyślna metoda kupującego nie jest
  dostępna w kanale żądania.
- **`salesChannelIds` w `PUT /api/v1/admin/{delivery,payment}-methods/:code`**: pominięte —
  zostawia przypisanie bez zmian (a nową metodę przypisuje do kanału domyślnego), jak dotąd;
  **`[]` usuwa teraz wszystkie przypisania**, udostępniając metodę w każdym kanale, podczas gdy
  dotąd było ignorowane; identyfikator, który nie wskazuje żadnego kanału sprzedaży, to
  `400 VALIDATION_FAILED`, a nie `500`.
- **`PUT /api/v1/admin/delivery-methods/:code` odpowiada `409` na zmianę `adapter`** metody, do
  której odwołują się przesyłki. Wiersze `GET /api/v1/admin/delivery-methods` zawierają
  `availability: { ownerModule, available, ownerPresence }`, a
  `GET /api/v1/admin/delivery-methods/adapters` wymienia adaptery do wyboru. Utworzenie metody bez
  `adapter` nadal przyjmuje kod metody jako adapter: wysyłaj to pole i odczytuj
  `availability.available` z odpowiedzi.
- **Odpowiedzi z zamówieniami.** Odpowiedzi dla klienta i zewnętrzne zawierają
  `placedOnBehalf: boolean` i nie zawierają już `placedOnBehalfByAdminUserId`; odpowiedzi dla
  panelu zawierają oba pola. Zastąp `order.placedOnBehalfByAdminUserId !== null` przez
  `order.placedOnBehalf`. `customFieldValues` w tych odpowiedziach zawiera tylko pola, których
  odbiorcą jest `customer`.
- **Odpowiedzi dla klienta nie zawierają identyfikatorów administratorów.** Odpowiedzi z
  zapytaniami ofertowymi dla klienta nie zawierają już `createdByAdminUserId` i
  `assignedAdminUserId`, a ich `events[]` — `actorAdminUserId` (`actorRoleLabel` nadal mówi, kto
  działał); odpowiedzi z komentarzami do zamówienia dla klienta nie zawierają już
  `authorAdminUserId` — komentarz, którego `authorCustomerAccountId` ma wartość `null`, napisał
  pracownik. Odpowiedzi dla panelu pozostają bez zmian.
- **Z dwóch równoczesnych przejść jednego zapytania ofertowego wygrywa jedno.** Akceptacja albo
  odrzucenie przez kupującego, edycja przez klienta oraz zatwierdzenie, rewizja, anulowanie albo
  przypisanie przez sprzedawcę, które przegrywają z innym przejściem albo z zadaniem
  wygaszającym, otrzymują `409 VERSION_CONFLICT`.

Pola niestandardowe, webhooki i zdarzenia:

- **`POST /api/v1/admin/custom-fields/definitions` bez `audience` tworzy pole `internal`.** Wyślij
  `"audience": "customer"` dla pola, które mają odczytywać klienci i integracje. Ponowne
  utworzenie, jako `customer`, usuniętego klucza, który nadal ma zapisane wartości, to
  `409 CUSTOM_FIELD_DEFINITION_INVALID`: utwórz pole jako `internal`, a potem zmień odbiorców.
  `PATCH …/definitions/:id` przyjmuje `audience` i nie zeruje już `config`, gdy treść go nie
  wymienia.
- **`eventTypes` webhooka są walidowane.** `POST /api/v1/admin/webhooks` i
  `PATCH /api/v1/admin/webhooks/:id` odpowiadają `422 WEBHOOK_EVENT_TYPE_NOT_DELIVERABLE`, z
  odrzuconymi nazwami w `error.details.eventTypes`, dla typu, który nie jest ani wbudowany, ani
  wniesiony przez włączony moduł. Sprawdzana jest tylko nazwa, którą zapis dodaje; zapisana
  subskrypcja zachowuje nazwy, które ma. Dostarczane w tym wydaniu: `order.created.v1` i
  `order.status_changed.v1`; `crm.opportunity.created.v1`, `crm.opportunity.status_changed.v1` i
  `crm.opportunity.closed.v1`, dopóki `crm` jest włączony; oraz sześć nowych, dopóki ich moduł
  jest włączony — `product.created.v1`, `product.updated.v1`, `product.archived.v1`,
  `rfq.created.v1`, `rfq.expired.v1` i `credit_limit.adjusted.v1`.
  `GET /api/v1/admin/webhooks/event-types` zwraca typy wniesione przez moduły. Zdarzenia
  produktów trafiają wyłącznie do subskrypcji ogólnoplatformowych.
- **Wniesiony typ zdarzenia jest dostarczany tylko wtedy, gdy jego moduł jest włączony**; zapisane
  subskrypcje zostają zachowane i w tym czasie niczego nie otrzymują.
- **`order.created.v1` jest ogłaszane po zatwierdzeniu transakcji zamówienia**, więc nieudane
  złożenie zamówienia niczego nie ogłasza. `rfq.expired.v1` zyskuje `organizationId` i występuje
  tylko tam, gdzie działa zadanie wygaszające. `product.archived.v1` jest teraz emitowane zawsze,
  gdy status produktu zmienia się na `inactive`.

Kody błędów i drobniejsze zmiany:

- **Dwie odmowy dotyczące pozycji koszyka mają własny kod zamiast `VALIDATION_FAILED`**:
  `400 CART_PRODUCT_QUOTE_ONLY` (`details.productId`), którym poza `POST /api/v1/cart/items` mogą
  odpowiedzieć także szybkie zamówienie, zakup jednym kliknięciem, dodanie listy zakupów do
  koszyka, tworzenie zamówienia w panelu i przyjmowanie zamówień z kluczem API; oraz
  `422 CART_QUANTITY_INVALID`, do którego nie prowadzi żadna trasa HTTP — otrzymuje go moduł
  wywołujący `CartWritePort.addItem` w procesie.
- **`details` zyskało pola**, przy niezmienionym kodzie i statusie: `409 LIMIT_INSUFFICIENT` —
  `availableAmount`, `orderTotal` (napisy z dwoma miejscami po przecinku) i `currency`;
  `409 STOCK_UNAVAILABLE` — `productId`, `sku`, `productName` i `requestedQuantity`;
  `413 ASSET_UPLOAD_TOO_LARGE` — `maxFileSizeMb`; `403 API_KEY_OUT_OF_SCOPE` — `requiredScope`.
  Klient, który porównywał `error.message`, zobaczy dłuższe zdania, teraz także po polsku.
- **`details` zmieniło kształt w `400 SETTING_VALUE_SHAPE_MISMATCH`.** To obiekt z
  `details.code` — `wrong_type` albo `not_an_option` — oraz `settingCode`; tablica
  `{ path, issue }`, którą odmowa z powodu typu zwracała jako samo `details`, to teraz
  `details.issues`, a odmowa z powodu opcji zawiera `allowedValues` i `enumOptions`.
- **Niepoprawny identyfikator to `404`, a nie `500`**, na każdej trasie
  `/api/v1/admin/customers/:id…` (`CUSTOMER_NOT_FOUND`) i na samoobsługowych trasach adresów
  (`CUSTOMER_ADDRESS_NOT_FOUND`).
- **`GET /api/v1/catalog/products` wycina stronę z produktów, które pasują.** Na domyślnej
  ścieżce listy strona zawiera `limit` pasujących produktów, o ile tyle istnieje, a `hasMore` ma
  wartość `true` tylko wtedy, gdy istnieje kolejny. `filter[category]` wskazujące kategorię,
  która nie istnieje, zwraca jedną pustą stronę z `hasMore: false`. Kształt odpowiedzi i format
  kursora pozostają bez zmian.
- **`POST /api/v1/organizations/register` odpowiada `emailVerificationSent: false`** w instancji
  bez serwera poczty, w której wiadomość została tylko zapisana w logu.
- **Nowe elementy**: `idleLogoutMinutes` w `GET /api/v1/admin/me`;
  `GET /api/v1/admin/platform-info` (`{ "version": string | null }`, dla każdego zalogowanego
  administratora); `noteCount`, `attachmentCount` i `unreadMessageCount` w szansie sprzedaży CRM
  oraz `POST /api/v1/admin/crm/opportunities/:id/messages/read`.

#### Dla autorów modułów i modułów nakładkowych {#after-0-105-0-authors}

**Zabezpieczenie zadeklarowane na trasie działa przed walidacją.** Łańcuch `preHandler`, który
trasa deklaruje we własnych opcjach, jest przy rejestracji trasy przenoszony do jej
`preValidation`; żadne miejsce wywołania się nie zmienia, a moduł zbudowany z wcześniejszą
platformą jest objęty bez ponownego budowania. Dwie rzeczy do sprawdzenia we własnym kodzie:

- Funkcja przekazana jako `preHandler` trasy widzi `request.body` sparsowane, ale
  **niezwalidowane** — dowolną wartość JSON — oraz `request.params` / `request.query` bez
  konwersji i wartości domyślnych ze schematu. Praca wymagająca zwalidowanego żądania należy do
  handlera, do interceptora API albo do `preHandler` dodanego przez `addHook` w zasięgu Twojej
  wtyczki.
- `addHook('preHandler')` w zasięgu wtyczki działa teraz **po** zabezpieczeniach trasy. To, co
  zabezpieczenie trasy odczytuje z żądania, musi się tam znaleźć w `onRequest` albo
  `preValidation`.

Zobacz [Kiedy działa zabezpieczenie](./architecture/permissions.md#kiedy-działa-zabezpieczenie).

**Kod, który implementuje opublikowany port albo buduje jeden z jego rekordów, nie skompiluje
się, dopóki nie ma nowego elementu** — własna implementacja w module nakładkowym albo dubler
testowy o typie portu:

| Gdzie | Nowy wymagany element |
| --- | --- |
| `AdminPermissionChecker` (`@endora-commerce/platform`) | `isActiveAdministrator(adminUserId)` |
| `SalesChannelMembershipPort` (`@endora-commerce/platform`) | `entityIdsInChannelSubquery`, `filterEntityIdsAvailableInChannel`, `clearChannelsForEntity` |
| `MfaLoginPort` | `invalidatePending(subject)` |
| `CustomFieldValuePort` | `projectForCustomer(entityType, bag)` |
| `DeliveryMethodReadPort`, `PaymentMethodReadPort` | `isAvailableInChannel(id, salesChannelId)` |
| `CustomFieldDefinitionRecord`, `CreateCustomFieldDefinitionRequest` | `audience` |
| `Order` (typ wywnioskowany) | `customFieldValues` (`{}`), `placedOnBehalf` |

Wiersze bez podanego pakietu dotyczą `@endora-commerce/contracts`. Moduł, który zwraca wartości pól
niestandardowych komuś innemu niż administrator, przepuszcza zapisany zbiór wartości przez
`CustomFieldValuePort.projectForCustomer` w swoim serializatorze.

**Usunięte.** `AdminAuthService.changePassword` w `@endora-commerce/mod-admin-users`, razem z
czwartym argumentem konstruktora tej klasy — jedyną implementacją jest
`AdminUserService.updateSelf`, a `AdminUserService.update` nie przyjmuje już `password`.
`ChallengeStore.recordFailedAttempt` w `@endora-commerce/mod-mfa`, zastąpione przez `takeAttempt`
i `returnAttempt`. Oraz `bindToDefaultChannel`:

**Jeśli Twój własny moduł tworzy metodę dostawy lub płatności w swoim `installHook`**, funkcja
`bindToDefaultChannel` zniknęła z interfejsu tworzenia metod: usuń jej wywołanie po
`ensureMethodForAdapter`. Nic jej nie zastępuje — utworzona metoda jest dostępna w każdym kanale.
Źródła modułu nie skompilują się, dopóki tego nie zrobisz. Wcześniej opublikowana wersja modułu
nie jest kompilowana ponownie, więc zawiedzie później — błędem `TypeError` w `installHook`, gdy po
raz pierwszy będzie tworzyć swoją metodę — i trzeba ją wydać ponownie dla tego wydania. Instancji,
która ma już wiersz tej metody, to nie dotyczy, bo hook wykonuje to wywołanie tylko dla wiersza,
który właśnie utworzył. Nie ma mechanizmu tworzenia metody ograniczonej do wybranych kanałów;
ogranicz ją w panelu administracyjnym.

**Wyniki wysyłki poczty zyskały `logged`.** `EmailMailerSendOutcome`, `TransactionalSendOutcome`,
`EmailDeliveryStatus` i `InvoiceEmailNotSentReason` mają nowy element, którym konsolowy mailer
odpowiada zamiast `sent`. Kod z wyczerpującym `switch` po jednym z nich przestaje się kompilować,
dopóki nie obsłuży `logged`; kod, który odczytuje `outcome.reason` po
`outcome.status !== 'sent'`, musi najpierw zawęzić typ do `'suppressed'`; kod, który porównuje z
`=== 'sent'`, kompiluje się dalej i traktuje teraz wiadomość zapisaną w logu jako niewysłaną.
`logged` nie jest błędem i nie ma czego ponawiać.

**Kompozycja danych demonstracyjnych i kod resetu działają wewnątrz transakcji resetu.**

- Obiekt zwracany przez `createDemoComposition` musi deklarować
  `withdrawsInsideTransaction: true`. Reset na kompozycji, która tego nie robi, jest odrzucany,
  zanim się zacznie.
- Kod `demo.reset` modułu i `withdraw` kompozycji muszą zapisywać przez `EntityManager`, który
  otrzymują (`em.nativeDelete`, `em.execute`), a nie przez `em.getConnection().execute(…)`: samo
  połączenie jest poza transakcją, a w czasie resetu drugie połączenie jest odrzucane komunikatem
  *a reset body wrote outside the reset transaction*.
- `@endora-commerce/platform/demo` eksportuje `DemoResetRefusedError`, którym kompozycja odmawia
  resetu z komunikatem, oraz `DEMO_FORCE_DELETE_FINANCIAL_RECORDS_FLAG`.

**Zachowania, na które może trafić Twój kod.**

- `AdminPasswordVerificationPort.verifyPassword` może teraz odrzucić wywołanie odpowiedzią `429`
  albo `503` limitu logowania, zamiast zawsze zwracać wartość logiczną, i przyjmuje opcjonalny
  trzeci argument opisujący pochodzenie żądania. Moduł, który sam weryfikuje dane uwierzytelniające
  administratora, korzysta z tych samych liczników przez `adminAuthenticationThrottlePort`.
- `AuthSessionPort.destroyAllForAdmin` i `destroyAllForCustomer` przyjmują opcjonalne
  `{ exceptSessionId }`. Implementacja, która je ignoruje, nadal przechodzi sprawdzenie typów i
  kończy także sesję wywołującego.
- `validateUseOnStorefront` adaptera płatności lub dostawy otrzymuje identyfikator kanału
  zamówienia w `salesChannelId` przy zamówieniu ze storefrontu, podczas gdy dotąd otrzymywało
  `null`.
- Subskrybent `order.created.v1` albo `promotion.used.v1` na szynie zdarzeń w procesie działa po
  zatwierdzeniu transakcji zamówienia. `product.archived.v1` jest teraz emitowane na każdej
  ścieżce, która zmienia status produktu na `inactive`, a zapis czeka na subskrybentów.
- Moduł udostępnia własne zdarzenia webhookom, dopisując ich nazwy do `webhookEventRegistry` w
  hooku startowym i deklarując krawędź jako `contributes-to`.
- `CustomFieldValuesPanel` w `@endora-commerce/admin-kit` przekazuje do `save` i `onChange`
  `null`, a nie `undefined`, dla wyczyszczonej liczby, daty albo pola wyboru.
- Nadpisanie motywu, które styluje dolną krawędź `.b2b-sidebar__brand`, należy przenieść na
  `.b2b-sidebar__brand-row`, do którego należy teraz linia oddzielająca.
- `npm_package_version` nie jest już zadeklarowaną zmienną środowiskową platformy.

**Jeśli sam konstruujesz te klasy**, a nie przez `composeApp` albo zestaw testowy:
`CmsBlockService`, `CmsTemplateService` i `CmsHookService` przyjmują `CommandBus` jako drugi
argument konstruktora; `PasswordResetService` przyjmuje port sesji jako drugi argument, a port
audytu jako trzeci; `makeEnqueuer` w `@endora-commerce/mod-google-analytics` przyjmuje drugi,
wymagany argument; a cykliczne konsumenty z `mod-orders`, `mod-crm`, `mod-product-feeds` i
`mod-price-lists` przyjmują pytanie, czy przebieg ma coś do zrobienia — dziennik zmian każdego
pakietu wymienia te elementy.

#### W istniejącym storefroncie {#after-0-105-0-storefront}

**W istniejącym storefroncie**, który zachowuje źródła, z jakimi go utworzono, ani wywołania
dotyczące zamówień, ani oba katalogi metod nie informują backendu, w którym kanale jest kupujący:
są wykonywane bez kontekstu żądania, więc nagłówek `X-Sales-Channel` nie jest wysyłany i backend
rozpoznaje dla nich kanał domyślny. W instancji z jednym kanałem sprzedaży to poprawna odpowiedź i
niczego nie trzeba zmieniać. W instancji z więcej niż jednym wprowadź wszystkie poniższe zmiany
razem — przy tylko części z nich składanie zamówienia pokazywałoby metody jednego kanału, a
zamówienie trafiałoby do innego i byłoby odrzucane:

- W `lib/api/orders.ts` dodaj `import type { RequestContext } from './client';`, dodaj ostatni
  parametr `ctx: RequestContext` do funkcji `placeOrder`, `previewOrderTotal` i
  `cloneOrderToQuote` oraz dodaj `ctx,` do obiektu opcji, który każda z nich podaje do `apiMutate`.
- W `lib/api/quick-order.ts`, który już importuje `RequestContext`, zrób to samo dla
  `placeOneClickOrder` (`apiMutate`) i `getOneClickEligibility` (`apiGetAuthed`).
- W `lib/api/methods.ts`:
  - zmień pierwszy import na `import { apiGet, type RequestContext } from './client';`;
  - dodaj parametr do obu eksportowanych funkcji i przekaż go dalej —
    `listDeliveryMethods(ctx: RequestContext)` zwracające
    `withModuleAbsence(() => fetchDeliveryMethods(ctx), [])` oraz
    `listPaymentMethods(ctx: RequestContext)` zwracające
    `withModuleAbsence(() => fetchPaymentMethods(ctx), [])`;
  - dodaj ten sam parametr do obu prywatnych funkcji, `fetchDeliveryMethods(ctx: RequestContext)`
    i `fetchPaymentMethods(ctx: RequestContext)`, i w każdej przekaż `ctx` jako drugi argument jej
    wywołania `apiGet`.
- W plikach `test/checkout/delivery-catalogue-absence.test.tsx` i
  `test/checkout/payment-catalogue-absence.test.tsx`, które utworzony storefront zawiera i które
  obejmuje jego `tsconfig.json`, obie funkcje są wywoływane bez argumentu — po cztery razy w każdym
  pliku. Zmień każde `listDeliveryMethods()` na `listDeliveryMethods({})` i każde
  `listPaymentMethods()` na `listPaymentMethods({})`. Bez tego sprawdzenie typów storefrontu kończy
  się błędem `Expected 1 arguments, but got 0` w tych dwóch plikach. Pomiń ten krok, jeśli je
  usunąłeś.
- Przekaż kontekst w miejscach wywołań. `getServerContext` jest już importowany we wszystkich
  czterech plikach:
  - `app/(commerce)/checkout/page.tsx`: komponent strony zawiera
    `const { locale } = await getServerContext();` — zmień to na
    `const { locale, ctx } = await getServerContext();` i przekaż `ctx` do znajdujących się niżej
    wywołań `listDeliveryMethods` i `listPaymentMethods`. W `submitAction`, osobnej funkcji, dodaj
    `const { ctx } = await getServerContext();` przed wywołaniem `placeOrder` i przekaż `ctx` jako
    ostatni argument.
  - `app/(account)/preferences/page.tsx`: ta sama zmiana wiersza
    `const { locale } = await getServerContext();` i `ctx` przekazane do obu wywołań list.
  - `app/(catalog)/p/[slug]/page.tsx`: komponent strony **ma już** `ctx` w zasięgu, więc przekaż
    go do `getOneClickEligibility` i niczego nie deklaruj; w `oneClickAction`, osobnej funkcji,
    dodaj `const { ctx } = await getServerContext();` przed wywołaniem `placeOneClickOrder` i
    przekaż `ctx`.
  - `app/(account)/orders/[id]/page.tsx`, w `reorderToQuoteAction`: dodaj
    `const { ctx } = await getServerContext();` przed wywołaniem `cloneOrderToQuote` i przekaż
    `ctx`.

`getServerContext()` bierze kanał z nagłówka `x-sales-channel` żądania, które otrzymuje sam
storefront — tego samego, który Twoje reverse proxy albo middleware już ustawia dla każdego hosta,
aby strony renderowały się we właściwym kanale.

Trzy kolejne zmiany, których storefront utworzony we wcześniejszym wydaniu nie otrzymuje:

- **Usuwanie subskrypcji push.** W `lib/api/pwa.ts` funkcja `unsubscribeFromPush()` wysyła sam
  endpoint, na co backend reaguje teraz tylko dla zalogowanego klienta, do którego subskrypcja
  należy. Wysyłaj razem z nim klucze — przed `fetch` odczytaj
  `const json = subscription.toJSON();` i ustaw treść żądania na

  ```ts
  body: JSON.stringify({
    endpoint: subscription.endpoint,
    keys: { p256dh: json.keys?.['p256dh'] ?? '', auth: json.keys?.['auth'] ?? '' },
  }),
  ```

  Bez tego wyłączenie powiadomień w przeglądarce bez zalogowanego klienta zostawia subskrypcję
  zarejestrowaną w backendzie, dopóki usługa push nie zgłosi, że już jej nie ma.
- **Bloki katalogu w HTML renderowanym na serwerze.** `ProductGrid`, `ProductSlider`,
  `ProductCard`, `CategoryList` i `CategoryGrid` na stronie CMS nadal pobierają dane w
  przeglądarce, jak dotąd, dopóki storefront nie rozwiąże ich danych na serwerze. Storefront
  zapisany przez CLI wydania `0.105.0` to robi: weź z niego `components/CatalogBlockData.tsx` i
  `lib/page-builder/catalog-block-data.ts`, weź jego `components/CmsPageRenderer.tsx` i
  `components/Hook.tsx` oraz przekaż `ctx` do `CmsPageRenderer` w `app/page.tsx` i
  `app/(content)/[...slug]/page.tsx` — ta właściwość jest tam wymagana. Utwórz storefront, z
  którego skopiujesz pliki, tak jak w sekcji
  [Bloki modułów w istniejącym storefroncie](#storefront-block-renderers).
- **Twoje własne typy.** `lib/api/rfq.ts` deklaruje `createdByAdminUserId`, `assignedAdminUserId`
  i `actorAdminUserId`, których odpowiedzi dla klienta już nie zawierają; referencyjny storefront
  nie odczytywał żadnego z nich. Jeśli Twój kod je odczytuje — albo
  `placedOnBehalfByAdminUserId` zamówienia — odczyta teraz `undefined`.

Storefront zapisany przez CLI wydania `0.105.0` ma też w stopce wzmiankę o platformie; istniejący
jej nie zyskuje.

Na ile zostało to sprawdzone: instancję utworzoną przez instalator wydania `0.104.0` z danymi
demonstracyjnymi — API, panel i storefront — zaktualizowano poleceniem `pnpm run upgrade 0.105.0`
z pnpm 9, z pakietami wydania udostępnionymi z lokalnego rejestru, i polecenie przeszło do końca.
Co w niej zaobserwowano:

- wykonały się dokładnie dwie migracje, odbiorców pól niestandardowych i znaczników przeczytania
  wiadomości CRM; endpoint stanu i znaczek w panelu administracyjnym podają `0.105.0`;
- pięć błędnych haseł administratora otrzymuje `401`, a szóste
  `429 ADMIN_AUTHENTICATION_THROTTLED` z `Retry-After: 60`, co ustępuje po upływie opóźnienia albo
  po poleceniu `unlock`; żądanie bez sesji i z niepoprawną treścią otrzymuje `401`;
- metody utworzone w panelu przed aktualizacją są dostępne tylko w kanale domyślnym, metody
  utworzone przez moduły — w każdym kanale, a metoda przypisana do innego kanału jest tam
  dostępna; metoda dostawy utworzona w panelu była oznaczona jako *Nieoferowana przy składaniu
  zamówienia*, a wybranie adaptera to naprawiło;
- zamówienie albo jego podgląd są odrzucane dla metody, której kanał nie oferuje, dla treści
  wskazującej inny kanał i dla metody spoza listy dozwolonych metod organizacji, a po każdej
  odmowie koszyk i liczba zamówień były bez zmian;
- ze storefrontem w postaci zapisanej przez `0.104.0` składanie zamówienia w kanale innym niż
  domyślny pokazuje metody kanału domyślnego, a zamówienie jest zapisywane w kanale domyślnym; z
  powyższymi zmianami — naniesionymi dokładnie tak, jak je opisano, na siedem plików źródłowych i
  dwa pliki testów, przy czym każdy cytowany fragment został znaleziony — pokazuje metody tego
  kanału, zamówienie jest zapisywane w tym kanale, a `tsc --noEmit`, testy storefrontu i
  `next build` kończą się powodzeniem;
- każda istniejąca definicja pola niestandardowego zachowuje `customer`, a jej wartość nadal jest
  w zamówieniu kupującego; definicja utworzona później ma `internal` i jej wartości tam nie ma;
- szansa sprzedaży CRM sprzed aktualizacji nie pokazuje nikomu licznika nieprzeczytanych, a
  wiadomość napisana później jest nieprzeczytana tylko dla drugiego administratora;
- subskrypcja webhooka sprzed aktualizacji się wczytuje, a nieznany typ zdarzenia to `422`.

Nie sprawdzono: instancji starszej niż `0.104.0`, instancji z modułami nakładkowymi ani modułu,
który nadal wywołuje `bindToDefaultChannel`; zmiennych proxy, limitu dla całego konta i
`ADMIN_AUTH_ACCOUNT_WIDE_LIMIT`, limitu kodów drugiego składnika ani sesji kończonych przez zmianę
danych uwierzytelniających; zadania wygaszającego zapytania ofertowe; zakupu jednym kliknięciem,
strony preferencji ani ponownego zamówienia jako zapytania ofertowego w działaniu; formularza
tworzenia zamówienia w panelu ani przyjmowania zamówień z kluczem API; `demo reset`; dostarczenia
webhooka; zmian w storefroncie dotyczących subskrypcji push i bloków katalogu, wiersza w
`compose.prod.yml` ani wierszy `.gitignore` dla `backend/var/`; ani odtworzenia kopii zapasowej.
To, co ta sekcja o nich mówi, pochodzi z dzienników zmian wydania, sprawdzonych ze źródłami tego
wydania.

### Po aktualizacji do wydania 0.106.0 {#after-0-106-0}

`pnpm run upgrade 0.106.0` przenosi 73 pakiety wydania z `0.105.0` i wykonuje jego jedyną migrację,
która dodaje kolumnę do tabeli `settings` i nie przepisuje żadnego wiersza; instancja uruchamia się
potem bez edycji żadnego ze swoich plików, a wydanie nie dodaje żadnej zmiennej środowiskowej ani
żadnego uprawnienia. To, co dodaje, znajduje się na karcie SEO w **Ustawieniach**: storefront
kanału sprzedaży można wyłączyć z wyszukiwarek, dopisać mu własne reguły do `robots.txt` i nadać
mu plik `llms.txt` — i żadna z tych trzech rzeczy nie dociera do storefrontu utworzonego we
wcześniejszym wydaniu, dopóki jego pliki nie zostaną zaktualizowane. Ta sekcja mówi, co zrobić i w
jakiej kolejności, a potem — co działa inaczej, osobno dla każdego czytelnika:
[operatorów](#after-0-106-0-operators), [klientów API i integratorów](#after-0-106-0-api),
[autorów modułów i modułów nakładkowych](#after-0-106-0-authors) oraz właściciela
[istniejącego storefrontu](#after-0-106-0-storefront).

#### Co zrobić i w jakiej kolejności {#after-0-106-0-steps}

Przed aktualizacją: nic poza tym, co opisuje [Zanim zaczniesz](#zanim-zaczniesz). Migracja
`Migration20261011T135250CoreSettingsMultiline` dodaje kolumnę `settings.multiline boolean not null
default false`, nie wymaga żadnego uzupełnienia danych i nie zmienia wartości ani znaczenia
żadnego ustawienia. Cofaj ją wyłącznie razem z pakietami: kod tego wydania oczekuje tej kolumny,
więc cofnięcie samej migracji zostawia instancję, która nie uruchomi się, podczas gdy cofnięcie
jej w ramach obniżenia wersji `@endora-commerce/platform` i `@endora-commerce/mod-settings` traci
tylko tę flagę.

Po aktualizacji, zanim instancja znów przyjmie ruch:

1. **Zdecyduj, czy storefront przejmie pliki z tego wydania.** Trzy nowe ustawienia na karcie SEO —
   *Domyślne robots*, *Własne instrukcje robots.txt* i *Dodatkowa treść llms.txt* — pojawiają się w
   każdej zaktualizowanej instancji, a storefront utworzony we wcześniejszym wydaniu nie reaguje na
   żadne z nich: kanał ustawiony na `NOINDEX` nadal jest indeksowany, `robots.txt` pozostaje
   plikiem, z którym storefront został zbudowany, i nic nie serwuje `llms.txt`. Wiersz *Domyślne
   robots* i oba podglądy informują o tym, dopóki tak jest. Zmiany opisuje część
   [W istniejącym storefroncie](#after-0-106-0-storefront); dopóki nie zostaną wprowadzone, nie
   polegaj na tych ustawieniach.
2. **W storefroncie, który obsługuje więcej niż jeden kanał sprzedaży za reverse proxy albo siecią
   CDN**, spraw, by proxy samo ustawiało nagłówek `X-Sales-Channel`, osobno dla każdego hosta, i nie
   przekazywało dalej wartości przysłanej przez odwiedzającego. Po zaktualizowaniu storefrontu
   `robots.txt` i `llms.txt` różnią się między kanałami, a kanał wskazuje właśnie ten nagłówek. W
   nginx to jeden wiersz w bloku `location` storefrontu —
   `proxy_set_header X-Sales-Channel "<kod kanału tego hosta>";` we wdrożeniu wielokanałowym albo
   `proxy_set_header X-Sales-Channel "";`, aby usunąć nagłówek we wdrożeniu jednokanałowym, którego
   poza tym zmiana nie dotyczy. Plik `nginx.example.conf`, z którym utworzono instancję, nie
   zawiera tego wiersza; `deploy/nginx.example.conf` w repozytorium platformy pokazuje oba warianty,
   zakomentowane. Współdzielona pamięć podręczna, która ignoruje `Vary` dla tego nagłówka, musi
   włączyć go do klucza albo nie buforować `/robots.txt`.
3. **Ustaw *Domyślne robots* dla każdego kanału sprzedaży, którego storefront ma pozostać poza
   wyszukiwarkami** — `NOINDEX, FOLLOW` albo `NOINDEX, NOFOLLOW`, w **Ustawienia → SEO** — i nie
   dopisuj do tego `Disallow: /` we własnych instrukcjach `robots.txt`: robot, któremu nie wolno
   pobrać strony, nigdy nie odczyta jej `noindex`. Przy zaktualizowanym storefroncie
   `curl -sI https://<twój sklep>/ | grep -i x-robots-tag` pokazuje nagłówek w ciągu minuty lub
   dwóch.
4. **Sprawdź, czy `robots.txt` storefrontu nadal serwuje to, co powinien.** Po wprowadzeniu zmian
   z części [W istniejącym storefroncie](#after-0-106-0-storefront) lista tras w wyniku budowania
   musi pokazywać `ƒ /robots.txt`, a nie `○ /robots.txt`, a
   `curl -sI https://<twój sklep>/robots.txt | grep -i x-endora-crawler-files` musi wypisać
   nagłówek. Jeśli lista tras nadal pokazuje `○`, plik `app/robots.ts` nie został usunięty i stary
   plik z czasu budowania nadal wygrywa — po cichu. Jeśli edytowano listę `disallow` w
   `app/robots.ts`, te same wiersze muszą teraz być w `ROBOTS_SYSTEM_RULES` w
   `lib/seo/robots-system-rules.ts`.

W dowolnym momencie:

5. Jeśli utrzymujesz ustawienie `cms.reserved_slug_segments`, dodaj do niego `robots.txt` i
   `llms.txt`, tak jak zmiany w storefroncie dodają je do `RESERVED_TOP_LEVEL_SEGMENTS` w
   `app/reserved-segments.ts`.
6. **Zbuduj własne moduły ponownie z tym wydaniem tylko wtedy**, gdy któryś z Twoich testów
   konstruuje `SettingWriteValidationInput` albo renderuje samodzielnie `SettingRowEditor` lub
   `SettingsPage` — część [Dla autorów modułów i modułów nakładkowych](#after-0-106-0-authors)
   mówi, czego każdy z nich potrzebuje. Moduł, który tylko dostarcza `SettingWriteValidator` albo
   tylko deklaruje ustawienia, nie wymaga zmian.

#### Dla operatorów {#after-0-106-0-operators}

**Storefront kanału sprzedaży można wyłączyć z wyszukiwarek jednym ustawieniem: Ustawienia → SEO →
Domyślne robots.** Do wyboru są `INDEX, FOLLOW` (wartość domyślna), `NOINDEX, FOLLOW`,
`INDEX, NOFOLLOW` i `NOINDEX, NOFOLLOW`, dla wszystkich kanałów sprzedaży albo osobno dla kanału.
Dla kanału, którego wartość coś ogranicza, zaktualizowany storefront dodaje dyrektywę do tego, co
serwuje w tym kanale: nagłówek `X-Robots-Tag` na stronach (także na stronach „nie znaleziono” i na
stronie offline), na `/sitemap.xml`, na `/_next/image` i na plikach z katalogu `public/`, oraz
jeden dodatkowy element `<meta name="robots">` w `<head>` stron renderowanych dla żądania. Strony
„nie znaleziono” i statycznie zbudowana strona `/offline` niosą nagłówek bez dodatkowego elementu —
obie same deklarują `noindex, nofollow` — a przekierowania zadeklarowane w `next.config.js` i pliki
w `/_next/static` nie niosą ani jednego, ani drugiego. Ustawienie tylko dodaje ograniczenia: strona,
która sama deklaruje `noindex`, zachowuje własny tag, a `robots.txt` się nie zmienia. Przy
wartości domyślnej nic nie jest dodawane. Zapisana zmiana obowiązuje w storefroncie w ciągu minuty
lub dwóch. Dwa ograniczenia: pliki serwowane przez backend (zdjęcia produktów i inne przesłane
media) nie niosą `X-Robots-Tag`, a storefront uruchomiony, gdy jego backend jest nieosiągalny,
serwuje strony bez domyślnej dyrektywy aż do pierwszego udanego odczytu. Ustawienie jest też
osiągalne z palety poleceń jako *Roboty wyszukiwarek* dla posiadacza `settings:read`. Zobacz
[Roboty wyszukiwarek](./modules/seo.md#roboty-wyszukiwarek).

**Do `robots.txt` kanału sprzedaży można dopisać reguły: Ustawienia → SEO → Własne instrukcje
robots.txt.** Tekst jest dopisywany po regułach, które storefront generuje sam — za nimi,
oddzielony jednym pustym wierszem — dla wszystkich kanałów sprzedaży albo osobno dla kanału.
Generowane reguły (zamknięte rodziny adresów i wiersz `Sitemap:`) się nie zmieniają i nie można ich
edytować ani usunąć z ekranu Ustawień. Bez tekstu `robots.txt` jest bajt w bajt tym, czym był;
zresetowanie ustawienia usuwa tekst; zapisana zmiana jest serwowana w ciągu około dwóch minut.

- Tekst jest serwowany tak, jak go napisano: każdy znak jest zachowany, w tej samej kolejności, i
  nic w nim nie jest walidowane. Dwie rzeczy dotyczące końców wierszy są ujednolicane — każdy
  koniec wiersza jest serwowany jako znak nowej linii (`LF`), niezależnie od tego, czy zapisano go
  jako `LF`, `CRLF` czy `CR`, a plik kończy się dokładnie jednym — a jeden znacznik kolejności
  bajtów (`U+FEFF`) na samym początku tekstu nie jest serwowany, bo robot nie rozpoznaje wiersza, do
  którego jest doklejony.
- Generowanych wierszy nie da się zmienić, ale ich skutek dla jednego robota — tak: grupa
  napisana dla robota wskazanego z nazwy zastępuje dla niego grupę `*`. Powtórz w takiej grupie
  generowane reguły, jeśli mają go nadal dotyczyć. Indeksowanie od tego nie zależy — strony, które
  te reguły zamykają, same deklarują `noindex`.
- Tekst może mieć najwyżej **64 KiB** (65 536 bajtów UTF-8). Większy jest odrzucany przy zapisie
  odpowiedzią `400 SEO_CRAWLER_TEXT_TOO_LARGE` z komunikatem podającym limit, a zapisany wcześniej
  tekst zostaje zachowany.
- **`robots.txt` nie usuwa stron z wyników wyszukiwania.** Decyduje o tym, co robot może pobrać.
  Aby storefront pozostał poza wyszukiwarkami, użyj *Domyślne robots* = `NOINDEX` i nie dopisuj do
  tego `Disallow: /`. Opis ustawienia mówi o tym, po angielsku i po polsku.

Zobacz [Własne instrukcje `robots.txt`](./modules/seo.md#własne-instrukcje-robotstxt).

**Pod polem znajduje się podgląd pliku, który serwuje storefront wybranego kanału**, jako jeden
blok będący tym plikiem: wiersze generowane przez storefront, oznaczone jako tylko do odczytu,
potem pusty wiersz, potem Twoje wiersze, oznaczone paskiem i etykietą. Gdy nic nie jest
niezapisane, nagłówek brzmi *robots.txt serwowany obecnie*; w miarę pisania blok podąża za polem,
a nagłówek zmienia się na *robots.txt po zapisaniu* — plik, który storefront będzie serwował po
zapisaniu; do tego czasu serwuje poprzednią wersję. W widoku **Wszystkie kanały** wybierasz kanał
do podglądu, a podgląd wymienia kanały, które mają własną wartość i których zmiana w związku z tym
nie dotyczy. W kanale, którego *Domyślne robots* to `NOINDEX`, mówi, że `robots.txt` celowo
pozostaje otwarty, i ostrzega, gdy Twój tekst zabrania wszystkim robotom pobierania czegokolwiek.
Administrator, który może odczytywać ustawienia, ale nie może ich zmieniać, też go widzi, a temu,
kto nie może wyświetlać listy kanałów sprzedaży, pokazywany jest systemowy kanał domyślny.
Podgląd niczego nie zmienia w tym, co serwuje storefront.

Generowane reguły nie są kopiowane do backendu ani do panelu administracyjnego: za każdym razem
backend pyta o nie storefront kanału. Dlatego **storefront musi być osiągalny z backendu pod
adresem skonfigurowanym dla kanału** — ustawienie **Storefront URL** kanału, a w jego braku
`STOREFRONT_BASE_URL`. Gdy nie jest, podgląd o tym informuje i pokazuje sam Twój tekst; zapis
nigdy nie jest blokowany. Trzy komunikaty i co z każdym zrobić:

- *Nie udało się połączyć ze sklepem* — brak odpowiedzi w ciągu trzech sekund, odrzucone
  połączenie, błąd, przekierowanie albo odpowiedź, która nie jest plikiem tekstowym. Sprawdź, czy
  storefront działa i czy skonfigurowany adres to ten, pod którym sam odpowiada. Wiersz dziennika
  serwera `seo: the crawler-file preview could not show the storefront’s part` podaje przyczynę.
- *Ten kanał sprzedaży nie ma skonfigurowanego adresu sklepu* — ustaw **Storefront URL** dla
  kanału albo `STOREFRONT_BASE_URL`.
- *Ten sklep nie potwierdził, że obsługuje własne instrukcje* — odpowiedział bez nagłówka
  `X-Endora-Crawler-Files`. Zwykle storefront został utworzony w wydaniu sprzed tych ustawień:
  serwuje tylko swoje generowane reguły i ignoruje zarówno własne instrukcje, jak i *Domyślne
  robots*. Tak samo wygląda proxy, które usuwa ten nagłówek, albo storefront zaktualizowany tylko
  częściowo. Odpowiednia informacja pojawia się w wierszu *Domyślne robots*, żeby nie uznać sklepu
  za wyłączony z wyszukiwarek, gdy jego storefront może ignorować to ustawienie. Wprowadź zmiany z
  części [W istniejącym storefroncie](#after-0-106-0-storefront) i sprawdź, czy nagłówek dociera.

Backend wysyła jedno żądanie na podgląd: `GET <origin>/robots.txt?part=system`, wyłącznie do
originu skonfigurowanego adresu, z kodem kanału w nagłówku `X-Sales-Channel`. Nie podąża za
przekierowaniem, czeka najwyżej trzy sekundy, czyta najwyżej 512 KiB, przyjmuje wyłącznie
`text/plain`, nie wysyła ciasteczek ani danych uwierzytelniających i niczego nie zapisuje. Ścieżka
ani zapytanie w skonfigurowanym adresie nie są używane. Adresy prywatne i pętli zwrotnej **nie**
są odrzucane, bo własny storefront instancji jest rutynowo osiągany pod takim adresem; o tym, kto
może wskazać adres kanału, decyduje jak dotąd posiadanie `settings:write`.

**Storefront serwuje `llms.txt` osobno dla każdego kanału sprzedaży, a Ty możesz go uzupełnić:
Ustawienia → SEO → Dodatkowa treść llms.txt.** `/llms.txt` to plik tekstowy, który mówi
asystentom AI, czym jest sklep i gdzie są jego publiczne strony. Zaktualizowany storefront serwuje
po jednym dla każdego kanału sprzedaży: część generowaną — nazwę sklepu, odnośniki do strony
głównej, katalogu, wyszukiwania, bloga i strony kontaktowej oraz do mapy witryny — a po niej tekst
zapisany w tym ustawieniu. Ustawienie jest domyślnie puste, przyjmuje wartość dla wszystkich
kanałów sprzedaży i wartość osobno dla kanału jak każde inne i mieści najwyżej 64 KiB — limit
instrukcji `robots.txt`. Zapisana zmiana jest serwowana w ciągu około dwóch minut. Adresy w
generowanej części używają jedynego publicznego originu storefrontu (`NEXT_PUBLIC_SITE_URL`,
ustalonego przy budowaniu storefrontu), tak jak mapa witryny: storefront obsługujący kilka kanałów
sprzedaży podaje ten origin w pliku każdego kanału, z nazwą sklepu właściwą dla tego kanału. Dwie
rzeczy, które warto wiedzieć, zanim na nim polegasz:

- **Kanał sprzedaży, którego *Domyślne robots* to `NOINDEX`, nie ma `llms.txt`.** Storefront
  odpowiada tam na `/llms.txt` „nie znaleziono”, niezależnie od zawartości ustawienia: sklep, który
  prosi wyszukiwarki, by trzymały się z daleka, nie zaprasza asystentów AI. Tekst jest zachowany i
  serwowany ponownie, gdy kanał zezwoli na indeksowanie. `robots.txt` to nie dotyczy — w takim
  kanale pozostaje otwarty, jak dotąd.
- **Wyłączenie modułu `seo` wycofuje ten plik**, razem z polityką *Domyślne robots* i własnymi
  instrukcjami `robots.txt` (poniżej).

Pod polem znajduje się podgląd, taki sam jak przy *Własnych instrukcjach robots.txt*: jeden blok
będący plikiem, z Twoimi wierszami oznaczonymi w środku, pod nagłówkiem *llms.txt serwowany
obecnie* albo *llms.txt po zapisaniu*. W kanale `NOINDEX` zamiast bloku mówi *llms.txt nie jest
serwowany*, z podaniem przyczyny. Komunikaty dla storefrontu, z którym nie udało się połączyć,
który nie ma skonfigurowanego adresu albo nie potwierdził, że serwuje plik, są tymi, które pokazuje
podgląd `robots.txt`, a żądanie, które backend wysyła w tym celu, jest ograniczone tak samo — jedno
`GET <origin>/llms.txt?part=base`, bez podążania za przekierowaniem, trzy sekundy, 512 KiB,
wyłącznie `text/plain`, nic z żądania administratora w środku. Jak dotąd adresy prywatne i pętli
zwrotnej nie są odrzucane, a ten podgląd mówi posiadaczowi `settings:read` nieco więcej o
skonfigurowanym adresie niż podgląd `robots.txt`: `404` bez nagłówka storefrontu jest zgłaszane
jako „nie potwierdził, że serwuje plik llms.txt”, a nie jako „nie udało się połączyć”, więc adres,
pod którym odpowiada jakiś serwer HTTP, da się odróżnić od takiego, pod którym nie odpowiada nic.
Zobacz [Dodatkowa treść `llms.txt`](./modules/seo.md#dodatkowa-treść-llmstxt).

**Wyłączenie modułu `seo` wycofuje wszystkie trzy.** Storefront nie wysyła domyślnej dyrektywy
robots, więc kanał ustawiony na `NOINDEX` znów jest indeksowany, dopóki moduł nie zostanie
ponownie włączony; `robots.txt` jest serwowany z samymi generowanymi regułami; a `llms.txt` nie
jest serwowany. Zapisane wartości są zachowane i obowiązują ponownie po włączeniu modułu. Opis
modułu i jego ustawienie aktywacji na ekranie `/platform/modules` mówią o tym. Zobacz
[Gdy moduł jest wyłączony](./modules/seo.md#gdy-moduł-jest-wyłączony).

**`robots.txt` nie zależy już od tego, czy *Domyślne robots* da się odczytać.** Wartość *Domyślne
robots* spoza czterech dostępnych — co wymaga wiersza zapisanego z pominięciem API ustawień —
sprawiała, że `GET /api/v1/storefront/seo/crawler-files` odpowiadało `500`, więc świeżo
uruchomiony storefront odpowiadał na `robots.txt` tego kanału kodem `503`, choć ten plik nigdy od
tego ustawienia nie zależał. Endpoint odpowiada teraz i wskazuje, czego nie udało się odczytać.
Taki kanał zachowuje swój `robots.txt`; jego `llms.txt`, który od tego ustawienia zależy, odpowiada
`503`, dopóki wartość nie zostanie naprawiona przez ponowne zapisanie *Domyślne robots*. Korzysta
na tym także niezaktualizowany storefront: jego `robots.txt` również jest serwowany.

**Ślad audytowy zmiany wartości ustawienia zapisuje wartość sprzed zmiany.** Dotąd
`setting.global_value_set` i `setting.value_set` niosły tylko `stateAfter`, a oba resety
(`setting.global_value_reset`, `setting.value_reset`) odnotowywały, że wartość została usunięta,
nie odnotowując której. Każde z tych czterech zdarzeń niesie teraz także `stateBefore`:

```json
{ "settingCode": "your_module.base_url", "value": "https://old.example", "valueType": "string", "stored": true }
```

a w dwóch akcjach dotyczących kanału dodatkowo `salesChannelId`. Przeglądarka dziennika audytu już
renderuje `stateBefore` obok `stateAfter`, więc poprzednia wartość pojawia się tam bez żadnej
dalszej zmiany. `value` to wartość **zapisana** na poziomie, na którym następuje zapis — wartość
dla wszystkich kanałów przy zapisie lub resecie dla wszystkich kanałów, własna wartość danego
kanału przy zapisie lub resecie dla kanału — a nie wartość, do której kanał się rozstrzygnął:
pierwszy zapis odnotowuje `"value": null, "stored": false`, nie wartość domyślną z manifestu ani
odziedziczoną wartość dla wszystkich kanałów. `stored` odróżnia „nic nie było zapisane” od
zapisanego `null`, który ustawienie typu `json` może zgodnie z prawem przechowywać. Poprzednia
wartość ustawienia typu `secret` jest odnotowywana jako `"[redacted]"`, dokładnie tak, jak już
była odnotowywana jego nowa wartość — ani tekst jawny, ani zapisany szyfrogram nie trafia do śladu
audytowego — a `credential_ref` odnotowuje po obu stronach kod konfiguracji, jak dotąd. Sam zapis
się nie zmienia, odrzucony zapis nadal niczego nie odnotowuje, a wpisy zapisane przed tym wydaniem
zachowują pusty stan sprzed zmiany.

**Ekran Ustawień może pokazywać nazwę i opis ustawienia w języku administratora.** Dotąd pokazywał
`name` i `description` zadeklarowane w manifeście ustawień, po angielsku, niezależnie od języka, w
którym pracuje administrator. Teraz najpierw szuka ich we własnym pakiecie tłumaczeń modułu
będącego właścicielem ustawienia, a gdy brakuje klucza, wraca do zadeklarowanego tekstu; filtr na
ekranie dopasowuje przetłumaczoną nazwę i opis tak samo jak zadeklarowane, a opcje ustawienia z
`enumOptions` są wartościami zapisywanymi i pozostają nieprzetłumaczone. **Dla operatora nic się
nie zmienia, dopóki moduł nie dostarczy tych kluczy.** Wydanie dodaje tylko sam mechanizm
wyszukiwania i żadne istniejące wcześniej ustawienie nie jest przez niego tłumaczone; jedynym
modułem, który w tym wydaniu dostarcza klucze, jest `seo` — dla swojej grupy i czterech ustawień
(*SEO włączone*, *Domyślne robots*, *Własne instrukcje robots.txt*, *Dodatkowa treść llms.txt*), po
angielsku i po polsku. Własny moduł dodaje je tak, jak opisuje część
[Dla autorów modułów i modułów nakładkowych](#after-0-106-0-authors).

**Ustawienie może być wielowierszowe.** Ustawienie typu `string`, które jego moduł tak zadeklaruje,
jest edytowane na ekranie Ustawień w polu wielowierszowym, które dokładnie zachowuje końce
wierszy, puste wiersze, wcięcia i końcowy znak nowej linii; pole jest nazwane po ustawieniu na
potrzeby technologii wspomagających, a wiersz pod nim, który podgląda wartość domyślną i bieżącą,
pokazuje jeden skrócony wiersz zamiast całego tekstu. W tym wydaniu takimi ustawieniami są oba
teksty SEO. Każde istniejące wcześniej ustawienie pozostaje jednowierszowe, więc ekran Ustawień
wygląda i zachowuje się dokładnie tak jak dotąd, dopóki zainstalowany moduł nie zadeklaruje tej
flagi.

#### Dla klientów API i integratorów {#after-0-106-0-api}

- **Dwa publiczne endpointy storefrontu rozstrzygane dla kanału.**
  `GET /api/v1/storefront/seo/robots-policy` odpowiada `{ "data": { "index", "follow" } }` z
  `Cache-Control: no-store`; `503 MODULE_DISABLED`, gdy moduł `seo` jest wyłączony; i `500` — nigdy
  odpowiedzią zezwalającą — gdy zapisana wartość nie jest jedną z czterech dostępnych.
  `GET /api/v1/storefront/seo/crawler-files` odpowiada
  `{ "data": { "index", "follow", "robotsTxtCustom", "llmsTxtAdditional", "shop": { "name" } } }` z
  `Cache-Control: no-store`, `503 MODULE_DISABLED`, gdy moduł jest wyłączony, i `500` — nigdy pustym
  tekstem — gdy zapisanych instrukcji `robots.txt` nie da się zaserwować. Jego `data` ma opcjonalny
  element **`unreadable`**: nazwy elementów, których backend nie zdołał odczytać z tego, co
  zapisano — `'policy'` (`index` i `follow` są wtedy oba `false` i znaczą „nieznane”) oraz
  `'llmsTxtAdditional'` (ten element jest wtedy `''` i znaczy „nieznane”). Brakuje go, gdy
  wszystko udało się odczytać, a konsument, który odczytuje z tego endpointu `index`, `follow` lub
  `llmsTxtAdditional`, powinien traktować wymieniony element jako nieznany, a nie jako jego
  wartość. Oba schematy odrzucają elementy, których nie znają, więc późniejsze wydanie może dodać
  nowy bez odrzucenia odpowiedzi przez starszego konsumenta. Kanał sprzedaży to rozstrzygnięty
  kanał żądania, jak na każdej trasie storefrontu.
- **Endpoint podglądu dla administratorów.**
  `GET /api/v1/admin/seo/crawler-files/preview?file=robots|llms&salesChannelCode=<code>`, chroniony
  uprawnieniem `settings:read`. `salesChannelCode` jest opcjonalny i oznacza systemowy kanał
  domyślny; odpowiedź wskazuje kanał, którego dotyczy, i jeden z pięciu stanów: `ok`,
  `storefront-outdated` (storefront odpowiedział bez nagłówka `X-Endora-Crawler-Files`; brak
  `base`), `not-served` (`404` **z** nagłówkiem — brak pliku dla tego kanału, czym jest `llms.txt` w
  kanale `NOINDEX`), `storefront-unreachable` i `address-unknown`.
- **Zapis zbyt długiego tekstu dla robotów odpowiada `400 SEO_CRAWLER_TEXT_TOO_LARGE`** z
  komunikatem podającym limit 65 536 bajtów UTF-8; zapisany wcześniej tekst zostaje zachowany.
- **`SettingDto` zyskuje `multiline: boolean`**, które `GET /api/v1/admin/settings` i
  `GET /api/v1/admin/settings/:code` teraz zawsze wysyłają. Odczytaj je, jeśli renderujesz własny
  edytor ustawienia.
- **Cztery akcje audytu zyskują `stateBefore`** — `setting.global_value_set`, `setting.value_set`,
  `setting.global_value_reset` i `setting.value_reset` — w kształcie podanym w części
  [Dla operatorów](#after-0-106-0-operators). `stateAfter` zachowuje swój kształt.
- **Szczegóły automatyzacji newslettera** — `GET /api/v1/admin/newsletter/automations/:id` oraz
  odpowiedź każdego zapisu, który zwraca szczegóły — niosą `salesChannelId: null` dla
  automatyzacji bez przypisanego kanału sprzedaży, także po ponownym wczytaniu rekordu z bazy
  danych; wcześniej tego elementu w nich brakowało. Lista, która nigdy tego elementu nie niosła,
  się nie zmienia.
- **Nowe w `@endora-commerce/contracts`**, wszystko eksportowane z korzenia pakietu i z podścieżki
  `seo`: `storefrontRobotsPolicySchema`, `storefrontRobotsPolicyResponseSchema` oraz typy
  `StorefrontRobotsPolicy` i `StorefrontRobotsPolicyResponse`; `storefrontCrawlerFilesSchema`,
  `storefrontCrawlerFilesResponseSchema`, typy `StorefrontCrawlerFiles` i
  `StorefrontCrawlerFilesResponse`, `CRAWLER_FILES_UNREADABLE_POLICY` i
  `CRAWLER_FILES_UNREADABLE_LLMS_TXT`; `composeCrawlerFile(base, extra)` — opisane wyżej złączenie
  części generowanej z tekstem operatora, którym storefront serwuje plik, a podgląd go renderuje;
  `CRAWLER_TEXT_MAX_BYTES` i `ERROR_CODES.SEO_CRAWLER_TEXT_TOO_LARGE`;
  `adminCrawlerFilePreviewQuerySchema`, `adminCrawlerFilePreviewResponseSchema`,
  `adminCrawlerFilePreviewSchema`, `adminCrawlerFilePreviewStateSchema`, `adminCrawlerFileSchema`
  i ich wywnioskowane typy; oraz `CRAWLER_FILES_CAPABILITY_HEADER` (`X-Endora-Crawler-Files`) —
  nagłówek odpowiedzi, którym storefront informuje, że serwuje pliki dla robotów w bieżący sposób.
- **`SettingWriteValidationInput` zyskuje `proposedValue`** — wartość, którą proponuje zapis
  ustawienia, obok rzutowania na kanały, które już niósł. Zapis dla wszystkich kanałów nie dociera
  do żadnego kanału mającego własną wartość, więc w instancji, w której każdy kanał ją ma,
  proponowana wartość nie była w rzutowaniu żadnego kanału i walidator, którego reguła dotyczy
  samej wartości, nie mógł jej zobaczyć. Kod, który *konstruuje* to wejście, musi teraz podać ten
  element; zobacz [Dla autorów modułów i modułów nakładkowych](#after-0-106-0-authors).

#### Dla autorów modułów i modułów nakładkowych {#after-0-106-0-authors}

**Ustawienie typu `string` można zadeklarować jako wielowierszowe.** Dodaj `multiline: true` do
jego wpisu w manifeście ustawień modułu:

```ts
defineModuleSettingsManifest({
  moduleCode: 'your_module',
  settings: [
    {
      code: 'your_module.footer_note',
      name: 'Footer note',
      valueType: 'string',
      defaultValue: '',
      multiline: true,
    },
  ],
});
```

Nic więcej się nie zmienia: wartość nadal jest typu `string`, jest odczytywana przez
`SettingsService.get` jak dotąd i rozstrzyga się dla kanału sprzedaży jak każde inne ustawienie.
To, co wpisano, jest tym, co zapisano. `SettingManifestEntrySchema` przyjmuje `multiline` tylko
przy `valueType: 'string'` i nie razem z `enumOptions`; każda inna kombinacja zawodzi przy
parsowaniu manifestu, z błędem wskazanym na `multiline`. Flaga dotyczy prezentacji, `ManifestReconciler`
utrzymuje ją w zgodzie z manifestem przy każdym starcie w obu kierunkach, więc jej późniejsze
dodanie lub usunięcie nie jest zmianą łamiącą zgodność i nigdy nie dotyka zapisanej wartości.

**Moduł może dołożyć coś pod ustawieniem, które zadeklarował: strefa `settings.setting.after`.**
`AdminZoneNameSchema` ma nowy element, montowany przez ekran Ustawień raz na wiersz ustawienia,
pod polem. Dołóż do niej, aby pokazać, co z ustawienia wynika — podgląd, konsekwencję, ostrzeżenie:

```ts
import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';

export const contributions: AdminContributions = {
  zones: [
    zoneComponent('settings.setting.after', () => import('./zones/FooterNotePreview.js'), {
      match: { settingCode: 'your_module.footer_note' },
      requiredPermission: 'settings:read',
    }),
  ],
};
```

Komponent otrzymuje `SettingsSettingAfterZoneProps`: `settingCode`, `ownerModule`, `channelCode`
(edytowany kanał sprzedaży albo `null` dla wartości dla wszystkich kanałów), `draftText` (tekst w
polu **w tej chwili**, zapisany lub nie, dla ustawienia typu `string`; `null` dla każdego innego
typu wartości) oraz `dirty`. Zawęź przez `match` po `settingCode` albo `ownerModule` — fragment
niedopasowanego wkładu nigdy nie jest pobierany. Właściwości płyną w jedną stronę: wkład nie może
zmienić wartości ani wstrzymać zapisu wiersza i powinien powiedzieć słowami, gdy to, co pokazuje,
nie jest jeszcze zapisane. Strefa nie jest montowana dla ustawienia typu `secret`, więc wkład nigdy
nie otrzymuje roboczej wartości sekretu. Wkład znika razem ze swoim modułem, a zawodzący wkład nie
pociąga za sobą wiersza. Oba podglądy SEO są wkładami do tej strefy.

**Jeśli sam renderujesz `SettingRowEditor`.** Edytor wiersza w `@endora-commerce/mod-settings`
montuje teraz strefę, więc musi być renderowany pod `AdminContributionsProvider` i dostawcami
sesji, jak każdy ekran hosta montujący strefę. Panel administracyjny już to robi; test, który
renderuje wiersz albo `SettingsPage` samodzielnie, potrzebuje wokół nich tych dostawców.

**Moduł może tłumaczyć nazwy i opisy własnych ustawień.** Ekran Ustawień szuka ich w pakiecie
tłumaczeń modułu będącego właścicielem pod trzema rodzinami kluczy i wraca do zadeklarowanego
tekstu, gdy klucza brakuje:

| Klucz | Zastępuje |
| --- | --- |
| `settingLabels.<kod ustawienia>.name` | `name` ustawienia |
| `settingLabels.<kod ustawienia>.description` | `description` ustawienia |
| `settingGroups.<kod grupy>.name` | `name` grupy |

Kod jest zapisywany w całości, z kropkami, a klucze są płaskie jak każdy inny klucz w pakiecie
tłumaczeń. Dla modułu `your_module`, który deklaruje ustawienie `your_module.base_url` w grupie
`your_section`, dodaj do `i18n/pl.json` (a angielskie brzmienie do `i18n/en.json`):

```json
{
  "settingGroups.your_section.name": "Twoja sekcja",
  "settingLabels.your_module.base_url.name": "Bazowy adres URL",
  "settingLabels.your_module.base_url.description": "Adres, pod którym usługa jest dostępna."
}
```

Rozstrzyganie odbywa się dla każdego klucza z osobna — język administratora, potem angielski,
potem tekst z manifestu — więc ustawienia można tłumaczyć pojedynczo. Odczytywany jest wyłącznie
pakiet tłumaczeń modułu, którego manifest ustawień zadeklarował dany wiersz (jego `moduleCode`,
który musi być równy `id` modułu); klucz dla ustawienia innego modułu jest ignorowany. Tekst jest
pokazywany tak, jak go napisano, bez podstawiania parametrów. `name` i `description` w manifeście
pozostają wymagane: to je zwraca API i to one są ostatnim wariantem zapasowym.

**Kod, który konstruuje `SettingWriteValidationInput`, musi podać `proposedValue`** — zwykle
test wywołujący walidator bezpośrednio. Moduł, który dostarcza `SettingWriteValidator`, nie
wymaga zmian, a taki, którego reguła dotyczy samej wartości, może ją teraz tam odczytać.

**`check:channel-resolution` nie zgłasza już nagłówka, który jest wysyłany.** Pierwszy sygnał tej
reguły oznacza każdy literał tekstowy `x-sales-channel`, bo moduł nie może odczytywać tego nagłówka
z żądania — robi to resolver. Zgłaszany był również moduł, który sam wysyła żądanie do innego
serwera i wskazuje w nim kanał sprzedaży. Klucz literału obiektu pod właściwością `headers:` —
`fetch(url, { headers: { 'X-Sales-Channel': channel.code } })` — jest teraz wyłączony z reguły, tak
jak już wcześniej tablica `allowedHeaders` polityki CORS. Co nadal jest zgłaszane: dostęp
indeksowy do obiektu nagłówków, argument `.get(...)`, nazwa trzymana w stałej, klucz obliczany,
deklaracja destrukturyzująca oraz *przypisanie* destrukturyzujące
(`({ headers: { 'x-sales-channel': code } } = request)`, także jako zmienna pętli `for…of` lub
`for…in`), które ma wyłączony kształt, a jest odrzucane ze względu na swoje położenie.

**`@endora-commerce/mod-seo` deklaruje `lucide-react` jako opcjonalną zależność peer**, tak jak
pozostałe pakiety modułów z powierzchnią w panelu administracyjnym; aplikacja, która ma panel
administracyjny, już ją ma.

#### W istniejącym storefroncie {#after-0-106-0-storefront}

**Istniejący storefront nie zmienia się przez aktualizację i dopóki nie zostanie zaktualizowany,
ignoruje wszystkie trzy ustawienia.** `endora new storefront` kopiuje wzorzec raz, a potem projekt
należy do Ciebie. Przy zaktualizowanym backendzie i starszym storefroncie ekran Ustawień pokazuje
trzy ustawienia i nic na nie nie reaguje: kanał ustawiony na `NOINDEX` nadal jest indeksowany,
`robots.txt` pozostaje plikiem, z którym storefront został zbudowany, i nic nie serwuje
`llms.txt`. Aby przejąć te funkcje, przenieś poniższe zmiany ze wzorcowego storefrontu do projektu
storefrontu, zachowując własne edycje. Storefront do kopiowania utwórz tak, jak opisuje
[Bloki modułów w istniejącym storefroncie](#storefront-block-renderers). Trzy grupy budują jedna na
drugiej i **trzeba je wprowadzać w tej kolejności**; każdą można przejąć bez następnych.

**1. *Domyślne robots* — cztery pliki, bez podnoszenia zależności.** Nie importują niczego z
pakietu, którego wcześniejszy storefront by nie miał, więc nic nie trzeba podnosić, aby się
zbudowały i działały:

- `lib/seo/crawler-policy.ts` — nowy: odczytuje politykę, buforuje ją na minutę dla kanału i
  zachowuje ostatnio odczytaną wartość, gdy backend jest nieosiągalny;
- `lib/seo/robots-directive.ts` — nowy: co polityka umieszcza w odpowiedzi;
- `middleware.ts` — zmieniony: odczyt polityki, nagłówek odpowiedzi, nagłówek żądania dla layoutu
  i rozszerzony `config.matcher`. Middleware działa teraz dla każdej ścieżki poza `/_next/static`
  (dotąd pomijał pliki publiczne, `/sitemap.xml`, `/robots.txt`, `/manifest.webmanifest` i
  `/_next/image`); dla tych ścieżek tylko dodaje nagłówek. Zmierzone na wzorcowym storefroncie,
  kosztuje to plik publiczny około jednej milisekundy. Storefront, który już zna politykę kanału,
  nigdy nie czeka na odświeżenie dłużej niż ułamek sekundy; czeka się tylko na pierwszy odczyt po
  starcie, najwyżej dwie sekundy, raz;
- `app/layout.tsx` — zmieniony: renderuje dodatkowy `<meta name="robots">` w obu dokumentach,
  które zwraca. Nie przenoś dyrektywy do eksportu `metadata` layoutu: własne `robots` strony
  zastępuje tam `robots` layoutu, więc zostałaby pominięta na każdej stronie, która je deklaruje.

Potem zbuduj storefront ponownie. `curl -sI https://<twój sklep>/ | grep -i x-robots-tag` pokazuje
nagłówek po zapisaniu wartości ograniczającej. Testy wzorcowego storefrontu dla tych plików
(`test/seo/crawler-policy.test.ts`, `robots-directive.test.ts`, `middleware-robots.test.ts`,
`middleware-effect.test.ts`, `layout-robots.test.ts`, `layout-outage-render.test.tsx` i
`test/conformance/robots-directive.spec.ts`) można skopiować opcjonalnie; jeden z nich,
`crawler-policy.test.ts`, porównuje własne sprawdzenie odpowiedzi w storefroncie z opublikowanym
schematem i dlatego wymaga w projekcie storefrontu `@endora-commerce/contracts` w tym wydaniu lub
nowszym; nic innego w tej grupie tego nie wymaga.

**2. Własne instrukcje `robots.txt` — `robots.txt` staje się trasą, a projekt potrzebuje
`@endora-commerce/contracts` w wersji `0.106.0` lub nowszej.** `lib/seo/robots-txt.ts` importuje
`composeCrawlerFile` z `@endora-commerce/contracts/seo`, czego cztery powyższe pliki nie
potrzebowały. `middleware.ts` i `app/layout.tsx` nie zmieniają się w tej grupie:

- **usuń** `app/robots.ts`. Musi zniknąć i nic Ci nie powie, jeśli nie zniknął: gdy istnieje
  razem z `app/robots.txt/route.ts`, Next buduje się bez ostrzeżenia, dalej serwuje stary plik z
  czasu budowania i nigdy nie dociera do nowej trasy. Lista tras w wyniku budowania pokazuje, który
  wygrał — `○ /robots.txt` to stary plik, `ƒ /robots.txt` to nowa trasa;
- **dodaj** `app/robots.txt/route.ts` — trasę;
- **dodaj** `lib/seo/robots-txt.ts` — to, czym trasa odpowiada, i kiedy odpowiada `503`;
- **dodaj** `lib/seo/robots-system-rules.ts` — generowane reguły, przeniesione bez zmian z
  `app/robots.ts`. **Jeśli edytowano listę `disallow` w Twoim `app/robots.ts`, przenieś te zmiany
  do `ROBOTS_SYSTEM_RULES` w tym pliku**;
- **zastąp** `lib/seo/crawler-policy.ts` nową wersją. Odczytuje teraz pliki dla robotów obok
  domyślnej polityki robots i porzuca odczyt z backendu, który zamrożony proces zostawił w
  zawieszeniu, zamiast czekać na niego w nieskończoność;
- **edytuj** `app/reserved-segments.ts`: dodaj `'robots.txt'` do `RESERVED_TOP_LEVEL_SEGMENTS` i
  dodaj ten sam wpis do ustawienia `cms.reserved_slug_segments` wdrożenia, jeśli je utrzymujesz;
- w `test/seo/route-declarations.test.ts`, jeśli go skopiowano, zastąp import z
  `'../../app/robots'` importem `ROBOTS_SYSTEM_RULES` i `robotsSitemapUrl` z
  `'../../lib/seo/robots-system-rules'`, tak jak robi to wersja wzorcowa.

Potem zbuduj storefront ponownie;
`curl -sI https://<twój sklep>/robots.txt | grep -i x-endora-crawler-files` pokazuje nagłówek, gdy
serwuje już nowa trasa. Czym trasa odpowiada:

- `200` z generowanymi regułami i tekstem kanału; `Content-Type: text/plain; charset=utf-8`,
  `Cache-Control: public, max-age=60`, `Vary: X-Sales-Channel`, `X-Endora-Crawler-Files: 1`. Dotąd
  plik był prerenderowany i wysyłany z `Cache-Control: public, max-age=0, must-revalidate` i
  `Content-Type: text/plain`;
- samymi generowanymi regułami, gdy moduł `seo` jest wyłączony, oraz wobec backendu, który nie ma
  tej funkcji;
- **`503` z `Retry-After: 120`**, gdy tekstu kanału nie da się odczytać, a proces storefrontu nigdy
  go nie odczytał — zamiast plikiem, który po cichu pomija reguły operatora. Proces, który raz
  odczytał tekst, serwuje tę wersję tak długo, jak backend jest nieosiągalny. Storefront
  uruchomiony, gdy jego backend nie działa, odpowiada więc na `robots.txt` kodem `503`, dopóki
  backend nie wróci; stron to nie dotyczy;
- `GET /robots.txt?part=system` odpowiada samymi generowanymi regułami, bez pytania backendu przez
  trasę, i jest wysyłane z `Cache-Control: no-store`.

Origin w wierszu `Sitemap:` to nadal `NEXT_PUBLIC_SITE_URL` wkompilowany przy budowaniu. Testy
wzorcowego storefrontu dla tych plików (`test/seo/robots-system-rules.test.ts` z jego fixture
`test/seo/__fixtures__/robots-before.txt`, `test/seo/robots-txt-route.test.ts` oraz uzupełnienia
w `test/seo/crawler-policy.test.ts`) można skopiować opcjonalnie. Fixture to własne generowane
reguły wzorca z originem `http://localhost:3000`; projekt, który zmienił swoją listę, dostosowuje
fixture do niej.

**3. `llms.txt` — zakłada, że grupy 1 i 2 są na miejscu**: `lib/seo/crawler-policy.ts`,
`lib/seo/robots-txt.ts`, `lib/seo/robots-system-rules.ts`, `lib/seo/robots-directive.ts` i
`app/robots.txt/route.ts` istnieją, a `app/robots.ts` jest usunięty. `middleware.ts` i
`app/layout.tsx` nie zmieniają się także w tej grupie:

- **dodaj** `app/llms.txt/route.ts` — trasę;
- **dodaj** `lib/seo/llms-txt.ts` — to, czym trasa odpowiada, i kiedy odpowiada `404` i `503`;
- **dodaj** `lib/seo/llms-txt-base.ts` — część generowaną. Wymienia `SITEMAP_STATIC_ROUTES` z
  Twojego `app/sitemap.ts`; **jeśli zmieniono tę listę, nadaj każdej ze swoich tras tytuł w
  `LLMS_TXT_PAGE_TITLES`** i wskaż w `LLMS_TXT_CONDITIONAL_PAGES` te z nich, które mogą odpowiedzieć
  „nie znaleziono”;
- **dodaj** `lib/seo/llms-txt-pages.ts` — czy strona warunkowa jest w tej chwili serwowana (dziś:
  blog), zapamiętywane dla kanału w pamięci podręcznej eksportowanej przez
  `lib/seo/crawler-policy.ts`;
- **dodaj** `lib/seo/crawler-file-response.ts` — nagłówki i tymczasową awarię wspólne dla obu
  plików;
- **zastąp** `lib/seo/robots-txt.ts` i `lib/seo/crawler-policy.ts` nowymi wersjami. Pierwszy bierze
  teraz nagłówki z `crawler-file-response.ts`; drugi odczytuje `unreadable` i eksportuje pamięć
  podręczną kanału, z której korzysta pytanie o stronę;
- **edytuj** `lib/seo/robots-directive.ts`: `isDocumentPath` musi odpowiadać `false` dla
  `/llms.txt`, tak jak wersja wzorcowa. **Nie pomijaj tego kroku**: bez niego storefront nadal
  serwuje plik, ale gdy backend jest nieosiągalny, odpowiada na `/llms.txt` stroną awarii zamiast
  ostatnią znaną wersją;
- **edytuj** `app/reserved-segments.ts`: dodaj `'llms.txt'` do `RESERVED_TOP_LEVEL_SEGMENTS` i
  dodaj ten sam wpis do ustawienia `cms.reserved_slug_segments` wdrożenia, jeśli je utrzymujesz;
- **upewnij się, że nie ma pliku `public/llms.txt`.** Plik w tym miejscu jest serwowany zamiast
  trasy — dla każdego kanału, bez tekstu operatora i w kanale ustawionym na `NOINDEX` — a ani
  budowanie, ani serwer tego nie zgłaszają.
  `curl -sI https://<twój sklep>/llms.txt | grep -i x-endora-crawler-files` pokazuje nagłówek, gdy
  odpowiada trasa.

Potem zbuduj storefront ponownie — lista tras w wyniku budowania pokazuje `ƒ /llms.txt`. Testy
wzorcowego storefrontu dla tych plików (`test/seo/llms-txt-base.test.ts`,
`test/seo/llms-txt-route.test.ts` oraz uzupełnienia w `test/seo/crawler-policy.test.ts`,
`test/seo/robots-txt-route.test.ts`, `test/seo/middleware-robots.test.ts` i
`test/seo/middleware-effect.test.ts`) można skopiować opcjonalnie.

**Podpis w stopce.** Storefront utworzony przez CLI `0.106.0` pokazuje podpis „Built with ❤️ using
Endora Commerce” jako ostatni wiersz stopki — osobny wiersz pod wszystkim, co stopka renderuje
(kolumnami, wierszem praw autorskich i tym, co moduł dodaje przez hooki `footer.bottom` i
`footer.copyright`), wyśrodkowany, w jednym wierszu, dopóki szerokość na to pozwala, ze znakiem
Endora Commerce obok nazwy produktu — podczas gdy dotąd siedział wewnątrz wiersza praw autorskich,
między danymi firmy a odnośnikami prawnymi. Odnośnik i jego parametry UTM się nie zmieniają.
Istniejący storefront się nie zmienia; aby przejąć ten układ, wprowadź tę samą zmianę w
`components/Footer.tsx` w projekcie storefrontu.

**Własny storefront**, który nie pochodzi od wzorca, serwuje pliki na tych samych zasadach:
`GET /robots.txt?part=system` odpowiada samymi jego generowanymi regułami, a
`GET /llms.txt?part=base` generowaną częścią `llms.txt`, oba jako `text/plain` z
`X-Endora-Crawler-Files: 1`, a kanał bez `llms.txt` odpowiada `404` z tym samym nagłówkiem; bez
nagłówka podgląd traktuje storefront jako nieaktualny. Odpowiada `503` zamiast plikiem, dopóki
`unreadable` w `GET /api/v1/storefront/seo/crawler-files` wskazuje `policy` lub
`llmsTxtAdditional`. Zobacz [Dla własnego sklepu](./modules/seo.md#dla-własnego-sklepu).

Jak dalece to sprawdzono: to, co mówi ta sekcja, pochodzi z dzienników zmian wydania, sprawdzonych
ze źródłami tego wydania — trasami i manifestem ustawień modułu `seo`, migracją platformy,
kontraktami, plikami wzorcowego storefrontu i przykładową konfiguracją nginx. W chwili pisania tej
sekcji żadna instancja nie została zaktualizowana z `0.105.0` poleceniem
`pnpm run upgrade 0.106.0` i w żadnym storefroncie utworzonym we wcześniejszym wydaniu nie
wprowadzono trzech powyższych grup plików; kolejność kroków, wiersz dla proxy i zmiany w
storefroncie nie były wypróbowane.

### Po aktualizacji do wydania 0.107.0 {#after-0-107-0}

`pnpm run upgrade 0.107.0` przenosi pakiety wydania z `0.106.0` i wykonuje jego migracje — piętnaście,
w tym jedną należącą do nowego modułu szablonów dokumentów. Wydanie przynosi trzy pakiety, których
wcześniej nie było — `@endora-commerce/mod-document-templates`, `@endora-commerce/mod-admin-search`
i `@endora-commerce/llm-client` — i **jeden z nich nie jest opcjonalny**: instancja, która
deklaruje `@endora-commerce/mod-invoices`, potrzebuje także
`@endora-commerce/mod-document-templates`, a krok `setup` aktualizacji sam go deklaruje i instaluje. Wydanie nie dodaje żadnej zmiennej środowiskowej. Dodaje
pięć uprawnień (`platform.api_description.read`, `document_templates:read`,
`document_templates:write`, `admin_search:configure` i `cms.translate`) i przenosi uprawnienia
importu i eksportu do modułów, do których należą dane.

Najwięcej zmienia się w tym, kto może korzystać z kanału sprzedaży. Każdy kanał ma teraz
przełącznik *Open to anonymous visitors*, który po aktualizacji jest włączony, a zalogowany klient
jest obsługiwany w kanale tylko wtedy, gdy jego organizacja jest do tego kanału przypisana.
Migracja danych tworzy te przypisania dla istniejących organizacji, więc nic się nie zmienia dla
klienta, który składał zamówienia tam, gdzie kupuje — ale przypisania warto przejrzeć, zanim
instancja znów przyjmie ruch. Koszyki należą do kanału, w którym zostały napełnione, złożenie
zamówienia sprawdza ceny koszyka, opis API nie jest już publiczny, a kilka ekranów i odpowiedzi się
zmienia. Ta sekcja mówi, co zrobić i w jakiej kolejności, a potem — co działa inaczej, osobno dla
każdego czytelnika: [operatorów](#after-0-107-0-operators),
[klientów API i integratorów](#after-0-107-0-api),
[autorów modułów i modułów nakładkowych](#after-0-107-0-authors) oraz właściciela
[istniejącego storefrontu](#after-0-107-0-storefront).

#### Co zrobić i w jakiej kolejności {#after-0-107-0-steps}

Przed aktualizacją:

1. **Jeśli projektowano szablony faktur, zapisz, co zawierają.** Szablony faktur przeniesiono do
   nowego modułu *Document templates* i nic nie jest przenoszone automatycznie:
   `Migration20261017T075839InvoicesDropInvoiceTemplates` usuwa tabelę `invoice_templates`, a PDF-y
   faktur — zarówno pobierane, jak i dołączane do e-maili — używają wbudowanego układu typu
   dokumentu faktury (dawnego szablonu ogólnego), dopóki operator nie ustawi szablonu faktury jako
   domyślnego w **Document templates**. Cofnięcie migracji odtwarza pustą tabelę, nie jej wiersze;
   jedyną kopią jest kopia zapasowa bazy danych.
2. **Odczytaj `assets.soft_delete_retention_days`** — *Soft-delete retention before hard-delete
   (days)* w grupie *Storage* w **Ustawieniach**, domyślnie 30. Od tego wydania zasoby przeniesione
   do kosza są trwale usuwane przez cogodzinne zadanie, gdy od ich usunięcia minie tyle dni, a
   **pierwsze uruchomienia po aktualizacji usuwają każdy zasób, który leży w koszu dłużej**, do 500
   na uruchomienie. Jeśli chcesz te zasoby zachować, wydłuż to ustawienie przed aktualizacją.
   Wartość mniejsza niż jeden jest odczytywana jako jeden dzień.
3. **W instancji z więcej niż jednym kanałem sprzedaży odczytaj `quote_requests.expiry_days`** —
   *Auto-expire pending after (days)* na karcie Quote Requests w **Ustawieniach** — dla każdego
   kanału, który ma własną wartość. Zadanie wygaszania trzyma się teraz wartości kanału danego
   zapytania ofertowego, podczas gdy wcześniej stosowało wartość kanału domyślnego do wszystkich:
   przy pierwszych uruchomieniach kanał z niższą wartością niż domyślna wygasza zaległe zapytania,
   które były nieaktywne tak długo, a kanał ustawiony na `0` przestaje wygaszać.

Sama aktualizacja:

4. **Uruchom `pnpm run upgrade 0.107.0`.** `invoices` wymienia teraz `document_templates` wśród
   `dependencies` w swoim manifeście i **jeśli instancja deklaruje `@endora-commerce/mod-invoices`**,
   krok `setup` aktualizacji dodaje `@endora-commerce/mod-document-templates` do głównego
   `package.json`, w wersji, w której zadeklarowana jest platforma, i instaluje go przed
   czymkolwiek innym. Jego pierwszy krok, `endora generate`, pochodzi już z właśnie
   zainstalowanego wydania i wypisuje wiersz:

   ```text
   declared @endora-commerce/mod-document-templates 0.107.0 in package.json — invoices needs document_templates (dependencies)
   ```

   Zatwierdź zmienione `package.json` i `pnpm-lock.yaml` razem z resztą aktualizacji. Jeśli krok
   `setup` się nie zakończył, uruchom `pnpm run setup` ponownie — kontynuuje od tego miejsca.
   Ręcznie musi go zadeklarować tylko instancja, w której `setup` pominięto albo która nie
   uruchamia `generate`:

   ```bash
   pnpm add -w -E @endora-commerce/mod-document-templates@0.107.0
   pnpm run setup
   ```

   Bez tego modułu wdrożenie, które składa `invoices`, odmawia uruchomienia i go wymienia:

   ```text
   This deployment will not boot: it composes modules whose declarations it does not satisfy.

     document_templates — not shipped by this deployment, and it is needed:
         invoices — dependencies
   ```

   Reszta opisu [Dodawanie modułu, który jest nowy w wydaniu](#adding-a-new-module) obowiązuje —
   flagi i to, co uruchomić ponownie. *Document templates* startuje włączony i nie da się go
   wyłączyć, dopóki włączony jest `invoices`. Pozostałe zależności dodane w wydaniu — `quote_requests`
   od `price_lists` i `transactional_emails`, `invoices` i `api_keys` od `admin_roles`,
   `assets_library` od `admin_users` — wskazują moduły, których nie da się wyłączyć i które każda
   instancja już deklaruje, więc nie wymagają niczego.

   Migracje, które wykonuje `setup`, w kolejności ich znaczników czasu:

   | Migracja | Moduł | Co robi |
   | --- | --- | --- |
   | `Migration20261014T115049QuoteRequestsItemReferencePrice` | `quote_requests` | Trzy kolumny dopuszczające `null` w `quote_request_items` na cenę referencyjną |
   | `Migration20261014T115053QuoteRequestsNegotiationPolicies` | `quote_requests` | Dwie tabele, `quote_request_org_policies` i `quote_request_account_policies` |
   | `Migration20261014T170531CatalogProductListSavedViews` | `catalog` | Tabela `product_list_saved_views` |
   | `Migration20261014T173236QuoteRequestsQuoteRequestListSavedViews` | `quote_requests` | Tabela `quote_request_list_saved_views` |
   | `Migration20261016T131148PriceListsPriceMatrixEntries` | `price_lists` | Tabela `price_list_matrix_entries` |
   | `Migration20261016T172243PwaPushNotificationPreferences` | `pwa` | Tabela `push_notification_preferences` |
   | `Migration20261017T071754DocumentTemplatesInit` | `document_templates` | Tabela `document_templates`, gdy moduł zostanie zadeklarowany |
   | `Migration20261017T075839InvoicesDropInvoiceTemplates` | `invoices` | Usuwa `invoice_templates` — zob. krok 1 |
   | `Migration20261017T142116QuoteRequestsQuoteRequestDocumentTemplate` | `quote_requests` | Kolumna `quote_requests.document_template_id` dopuszczająca `null` |
   | `Migration20261017T142121QuoteRequestsQuoteRequestEventPdfSent` | `quote_requests` | Dopuszcza typ zdarzenia `pdf-sent` |
   | `Migration20261018T074021CartsCartItemAgreedPrice` | `carts` | Trzy kolumny dopuszczające `null` w `cart_items` na uzgodnioną ilość i cenę z oferty |
   | `Migration20261018T101912CoreSalesChannelsAnonymousAccess` | platforma | `sales_channels.anonymous_access boolean not null default true` |
   | `Migration20261018T104644OrganizationsChannelAccessBackfill` | `organizations` | Przypisuje każdej organizacji jej kanały sprzedaży — zob. krok 7 |
   | `Migration20261018T141739AssetsLibraryAssetVersionsPermalinks` | `assets_library` | Jedenaście kolumn w `assets`, dwie tabele na stałe linki i sprzątanie magazynu |
   | `Migration20261019T043854CartsChannelBackfill` | `carts` | Zapisuje koszyk bez kanału w domyślnym kanale systemowym |

   Instancja, która deklaruje `@endora-commerce/mod-admin-search`, nie wykonuje dla niego żadnej
   migracji: moduł nie ma własnych tabel.

Po aktualizacji, zanim instancja znów przyjmie ruch:

5. **Nadaj ponownie uprawnienia do importu i eksportu.** Każda encja na ekranie Import / Export
   wymaga teraz uprawnienia, które chroni te same wiersze w module, do którego należą, podczas gdy
   wcześniej każda encja wymagała `catalog:write`:

   | Encja | Eksport | Import |
   | --- | --- | --- |
   | `products`, `categories` | `catalog:read` | `catalog:write` |
   | `stock` | `inventory:read` | `inventory:write` |
   | `customers` | `customers:read` | — |
   | `orders` | `orders:read` | — |

   Rola, która eksportowała klientów, zamówienia lub stany magazynowe albo importowała stany na
   podstawie `catalog:write`, potrzebuje `customers:read`, `orders:read`, `inventory:read` lub
   `inventory:write` nadanych w **Admin roles** (`/admin-roles`). Rola z `catalog:read` może teraz
   eksportować produkty i kategorie. Ekran i jego pozycja w menu bocznym otwierają się dla roli z
   którymkolwiek kodem z tabeli, a karta każdej encji pokazuje tylko te kontrolki, na które rola
   pozwala.
6. **Nadaj `platform.api_description.read` tym, którzy czytają opis API.**
   `GET /api/v1/_openapi.json` i `GET /api/v1/_docs` odpowiadają tylko administratorowi, którego
   rola ma ten kod, albo kluczowi API wydanemu z tym kodem w zakresach; wszyscy inni dostają `401`
   (brak sesji administratora i klucza) albo `403` (sesja lub klucz bez kodu). Rola administratora
   platformy ma wszystkie uprawnienia i nie wymaga niczego. Skrypt lub proces budowania, który pobiera
   dokument — generator klienta, test kontraktu — potrzebuje klucza API z zakresem
   `platform.api_description.read`, wydanego przez administratora, który ma ten kod, i wysyła go tak
   jak każdy klucz. W panelu administracyjnym dokument jest na nowym ekranie
   **System → API description**.
7. **Przejrzyj przypisania organizacji do kanałów sprzedaży i nie zamykaj żadnego kanału, dopóki
   storefront nie zostanie zaktualizowany.** Po aktualizacji każdy kanał jest otwarty dla
   niezalogowanych odwiedzających, tak jak każdy kanał był wcześniej, a zalogowany klient jest
   obsługiwany w kanale tylko wtedy, gdy jego organizacja jest do tego kanału przypisana. Migracja
   `Migration20261018T104644OrganizationsChannelAccessBackfill` przypisała każdej organizacji
   domyślny kanał systemowy oraz każdy kanał, w którym ma co najmniej jedno zamówienie. W instancji
   z jednym kanałem sprzedaży obejmuje to wszystkich i nic się nie zmienia. W instancji z kilkoma
   kanałami **organizacja, której klienci korzystają z innego kanału, nie składając w nim
   zamówienia** — zarejestrowana w drugim sklepie i bez zamówień albo wysyłająca tam tylko zapytania
   ofertowe — dostaje teraz w tym kanale odmowę przy logowaniu, z komunikatem *„To konto nie ma
   dostępu do tego sklepu.”* Otwórz każdą taką organizację w panelu administracyjnym i zaznacz kanał
   w jej panelu **Kanały sprzedaży**. Potem zdecyduj dla każdego kanału, czy pozostaje otwarty dla
   niezalogowanych odwiedzających — [Kanały sprzedaży i to, kto może z nich korzystać](#after-0-107-0-channel-access)
   mówi, co oznacza każdy wybór — ale **wyłączaj *Open to anonymous visitors* dopiero wtedy, gdy
   storefront ma pliki z części [W istniejącym storefroncie](#after-0-107-0-storefront)**, a w
   domyślnym kanale systemowym dopiero wtedy, gdy wiesz, jak docierają wywołania zwrotne płatności i
   przewoźników z modułów spoza wydania.
8. **W storefroncie, który obsługuje więcej niż jeden kanał sprzedaży przez nagłówek
   `X-Sales-Channel`**, a nie przez `SALES_CHANNEL_HOST_MAP`, zaktualizuj storefront, zanim klienci
   znów zaczną napełniać koszyki. Koszyk należy teraz do kanału, w którym jest napełniany, a storefront
   utworzony we wcześniejszym wydaniu wskazuje kanał tylko w tych wywołaniach backendu, które
   przekazują go jawnie; każde inne wywołanie backend przypisuje sam — według mapy hostów, a bez niej
   do domyślnego kanału systemowego. Do tego wydania nie miało to znaczenia dla koszyka, który
   istniał w kanale domyślnym bez względu na sklep. Od teraz koszyk kanału domyślnego i koszyk
   sklepu to dwa różne koszyki.
9. **Sprawdź, kto może nadawać jakie uprawnienia.** Administrator nadaje teraz tylko uprawnienia,
   które ma jego własna rola — w roli, w roli konta administratora, w zakresach klucza API — a rolę
   tworzoną przez platformę lub moduł, w tym `platform_admin`, może zmienić tylko posiadacz
   uprawnienia wieloznacznego `*`. Jeśli administrator z delegowanymi uprawnieniami zarządza rolami,
   użytkownikami lub kluczami API dla innych, nadaj jego roli uprawnienia, które on rozdaje, albo
   zostaw te zmiany posiadaczowi `*`.

W dowolnym momencie:

10. **Zdecyduj o powiadomieniach push dla ofert.** W sklepie z włączonymi powiadomieniami push
    zapytania ofertowe teraz je wysyłają: gdy administrator tworzy zapytanie dla klienta, modyfikuje,
    zatwierdza lub anuluje je i gdy zapytanie wygasa. Wcześniej nie wysyłały ich nigdy, choć
    przełącznik istniał. Jeśli ich nie chcesz, wyłącz tę kategorię ustawieniem
    `pwa.push_quote_status_enabled` na ekranie PWA.
11. **Zainstaluj `@endora-commerce/mod-admin-search`, jeśli paleta poleceń ma znajdować rekordy** —
    zamówienia, zapytania ofertowe, szanse sprzedaży, organizacje, klientów, produkty i kategorie.
    Moduł jest opcjonalny; bez niego paleta znajduje ekrany i akcje jak dotąd. Zadeklaruj go tak, jak
    opisuje [Dodawanie modułu, który jest nowy w wydaniu](#adding-a-new-module); startuje włączony.
12. **Zbuduj własne moduły ponownie z tym wydaniem.** Kod, który implementuje lub konstruuje któryś z
    portów i kształtów wymienionych w części
    [Dla autorów modułów i modułów nakładkowych](#after-0-107-0-authors), nie skompiluje się, dopóki
    nie zostanie zmieniony, a moduł, który odbiera wywołanie zwrotne dostawcy, ma deklarację do
    dodania.
13. **Zaktualizuj storefront** zgodnie z częścią [W istniejącym storefroncie](#after-0-107-0-storefront).
    Bez tego zamówienie, strona produktu i logowanie działają jak wcześniej; zamknięte sklepy, ekran
    braku dostępu, wybór powiadomień push, blokada negocjacji cen i język PDF-a porównania — nie.

#### Dla operatorów {#after-0-107-0-operators}

##### Kanały sprzedaży i to, kto może z nich korzystać {#after-0-107-0-channel-access}

**Każdy kanał sprzedaży ma przełącznik *Open to anonymous visitors*** w formularzu kanału w
**Sales channels**. Jest włączony w każdym istniejącym kanale i w każdym nowym.

- **Włączony** — każdy może przeglądać sklep; zalogowany klient może z niego korzystać, gdy jego
  organizacja jest przypisana do kanału.
- **Wyłączony** — sklep obsługuje wyłącznie zalogowanych klientów. Zaktualizowany storefront z każdej
  strony kieruje niezalogowanego odwiedzającego na stronę logowania z komunikatem, że sklep jest dla
  zalogowanych klientów biznesowych; nie dostaje on niczego z katalogu, cen ani treści, mapa strony
  sklepu jest pusta, jego `robots.txt` zabrania wszystkiego i nie wskazuje mapy strony, a jego
  `llms.txt` podaje nazwę sklepu i mówi, że treść jest tylko dla zalogowanych klientów. Rejestracja
  firmy pozostaje na stronie logowania, a zarejestrowana tam organizacja otrzymuje ten kanał — więc
  przy automatycznej moderacji wchodzi każdy, kto zarejestruje firmę, a przy ręcznej nikt, dopóki
  operator nie zatwierdzi organizacji. Samodzielna rejestracja klienta indywidualnego (B2C) nie jest
  oferowana, a logowanie przez zewnętrznego dostawcę (Google, Microsoft) nie tworzy tam nowego konta.
  Lista kanałów oznacza zamknięty kanał etykietą *Sign-in required*. Pokazywanie cen niezalogowanym
  odwiedzającym to osobne ustawienie i ma znaczenie tylko w sklepie otwartym.

Backend stosuje regułę do każdego żądania spoza `/api/v1/admin/`, gdy jego kanał zostanie wyznaczony:
żądanie anonimowe w zamkniętym kanale dostaje `403 SALES_CHANNEL_SIGN_IN_REQUIRED`, a żądanie
klienta — także administratora działającego jako klient — w kanale, do którego jego organizacja nie
jest przypisana, `403 SALES_CHANNEL_NOT_PERMITTED`. Reguła nie dotyczy administratorów ani kluczy
API. Kilka tras jest osiągalnych w każdym aktywnym kanale, bo wywołujący musi do nich dotrzeć, aby
zostać klientem sklepu, albo nim nie jest: logowanie i wylogowanie, drugi składnik i logowanie przez
zewnętrznego dostawcę, reset hasła, weryfikacja e-maila, rejestracja firmy, zaproszenia, tożsamość
kanału, konfiguracja języków, słowniki czytane przez formularz rejestracji, polityka robotów i pliki
dla robotów, pobieranie plików produktowych i linki newslettera w e-mailach.

**To, które organizacje mogą korzystać z kanału, ustawia się w organizacji**, w nowym panelu
**Kanały sprzedaży** na jej stronie: odczyt z `customers:read` lub `customers:manage`, zmiana z
`customers:manage`. Organizacja zachowuje co najmniej jeden kanał. Każdy dodany lub usunięty kanał to
jeden wiersz w dzienniku audytu, a zmiana obowiązuje od razu na serwerze, który ją wprowadził, i na
każdym innym w ciągu 30 sekund. Klient, którego organizacja nie jest przypisana, dostaje odmowę przy
logowaniu — hasłem, drugim składnikiem lub przez zewnętrznego dostawcę — zanim powstanie sesja;
klient, któremu przypisanie usunięto w trakcie sesji, widzi w zaktualizowanym storefroncie ekran
*Brak dostępu do tego sklepu* z listą sklepów, z których może korzystać, każdy jako link, gdy
ustawienie **Storefront URL** kanału jest wypełnione.

**Jaki kanał dostaje nowa organizacja.** Firma zarejestrowana w sklepie dostaje kanał tego sklepu;
organizacja osobista utworzona przy rejestracji klienta indywidualnego lub logowaniu przez
zewnętrznego dostawcę dostaje kanał, w którym odwiedzający się zarejestrował; organizacja utworzona w
panelu administracyjnym dostaje kanały wybrane w formularzu; każda inna ścieżka tworzenia daje
domyślny kanał systemowy. Przyjęcie zaproszenia nie zmienia żadnego przypisania. **New
organization** (`/organizations/new`, przycisk na liście organizacji i akcja palety
`new-organization`, `customers:manage`) tworzy organizację w panelu administracyjnym — zduplikowany
NIP jest odrzucany, tak jak przy rejestracji.

**Zanim zamkniesz domyślny kanał systemowy**, dowiedz się, gdzie docierają wywołania zwrotne
dostawców. Powiadomienie bramki płatności, webhook przewoźnika czy adres powrotu od dostawcy
przychodzą bez sesji i zwykle bez kanału, więc są żądaniem anonimowym w domyślnym kanale
systemowym: jeśli moduł, który je odbiera, nie zadeklaruje trasy jako otwartej, po zamknięciu tego
kanału dostają `403`, a powiadomienia dostawcy przestają docierać. `POST /api/v1/payments/receive` i
`POST /api/v1/shipments/receive` są wywoływane z sesją administratora lub kluczem API, których
reguła nie dotyczy; moduł bramki lub przewoźnika, który odbiera żądanie samego dostawcy, musi
zadeklarować tę trasę, jak opisuje część
[Dla autorów modułów i modułów nakładkowych](#after-0-107-0-authors).

Zobacz [Otwieranie i zamykanie sklepu dla niezalogowanych odwiedzających](./modules/sales_channels/admin-usage.md#anonymous-access)
oraz [Kanały sprzedaży](./modules/organizations.md#kanały-sprzedaży) na stronie modułu organizacji.

##### Koszyki, ceny i składanie zamówień

**Koszyk należy do sklepu, w którym jest napełniany.** Klient ma jeden aktywny koszyk na kanał
sprzedaży, wyceniany, objęty promocjami i sprawdzany pod kątem „tylko na zapytanie” w tym kanale,
podczas gdy wcześniej każdy koszyk był tworzony i wyceniany w domyślnym kanale systemowym. Token
koszyka niezalogowanego odwiedzającego wskazuje koszyk tylko w jednym sklepie, a napełnianie koszyka
w innym sklepie zaczyna nowy. Łączenie przy logowaniu łączy tylko koszyk anonimowy ze sklepu, w
którym klient się loguje. Złożenie zamówienia z koszykiem innego kanału jest odrzucane z
`422 ORDER_SALES_CHANNEL_MISMATCH`, zanim cokolwiek zostanie zarezerwowane lub zapisane, a koszyk
zostaje zachowany. Migracja `Migration20261019T043854CartsChannelBackfill` zapisała każdy koszyk bez
kanału w domyślnym kanale systemowym; jeśli klient miał już tam aktywny koszyk, koszyk bez kanału
pozostaje bez zmian i nie jest już osiągalny. Zobacz
[Jeden koszyk na sklep](./modules/carts.md#jeden-koszyk-na-sklep).

**Cena pozycji koszyka jest zawsze ceną dla jej bieżącej ilości**, a złożenie zamówienia to
sprawdza:

- dodanie kolejnych sztuk produktu, zmiana ilości, łączenie koszyka przy logowaniu i ponowne
  zamówienie zapisują cenę dla ilości wynikowej, więc próg ilościowy dotyczy zamawianej ilości, a
  ponowne zamówienie jest wyceniane według dzisiejszych cen;
- produkt, któremu cenę nadaje ani cennik, ani jego własna cena, jest odrzucany z
  `422 CART_PRODUCT_UNPRICED`, podczas gdy wcześniej był dodawany po `0.00`; produkt sprzedawany
  tylko na zapytanie jest odrzucany z `400 CART_PRODUCT_QUOTE_ONLY` niezależnie od tego, czy jest w
  cenniku;
- pozycja utworzona z zaakceptowanego zapytania ofertowego zachowuje uzgodnioną cenę tylko przy
  uzgodnionej ilości, a przy każdej innej jest wyceniana z cennika. Koszyk przekształcony z oferty
  **przed** tym wydaniem nie ma uzgodnionej ilości, więc jego pozycje są przy składaniu zamówienia
  wyceniane z cennika; ponowne przekształcenie oferty przywraca uzgodnione ceny;
- przy składaniu zamówienia pozycja, której zapisana cena nie jest już ceną, po jakiej można ją
  zamówić, daje `409 CART_PRICE_CHANGED`. Nic nie jest zapisywane, koszyk jest aktualizowany, a
  kupujący składa zamówienie ponownie po jego przejrzeniu. Istniejący storefront pokazuje tę odmowę
  na stronie błędu zamówienia z kodem błędu przed zdaniem; zaktualizowany pokazuje samo zdanie.

Zobacz [Ceny pozycji](./modules/carts.md#ceny-pozycji).

**Tworzenie zamówienia w panelu administracyjnym używa wybranego kanału.**
`POST /api/v1/admin/orders` sprawdza produkty względem asortymentu kanału zamówienia, a nie żądania
administratora, i odrzuca nieistniejący kanał sprzedaży z `404`, podczas gdy wcześniej składał
zamówienie w domyślnym kanale systemowym. Ekran **Create order** pokazuje *Items* i podsumowanie po
wybraniu klienta i kanału, dodaje produkty przez wspólną przeglądarkę produktów (do 200 naraz) lub
szybkie wyszukiwanie i mówi przy każdej pozycji, dlaczego produktu nie można zamówić: klient go nie
widzi albo nie ma go w asortymencie kanału. Podgląd zamówienia również odrzuca nieznany kanał z
`404`.

##### Uprawnienia i to, kto może je nadawać

- **Import i eksport** podlegają uprawnieniom modułów, do których należą dane — tabela jest w kroku 5.
- **Opis API** odczytuje się z `platform.api_description.read` — krok 6. Nowy ekran
  **System → API description** (`/api-description`, dostępny też w palecie poleceń) pokazuje tytuł,
  wersję i liczbę punktów końcowych dokumentu, pobiera go jako JSON i otwiera interaktywną dokumentację
  pod własnym adresem API. Strona dokumentacji ładuje z jsDelivr przypiętą wersję `swagger-ui-dist`,
  `5.33.3`, z sumą integralności dla każdego pliku, podczas gdy wcześniej ładowała wersję aktualną
  w danej chwili.
- **Administrator nadaje tylko to, co ma jego rola.** Zapisanie roli z uprawnieniem, którego
  wykonujący nie ma, albo zmiana roli, która już je ma, daje `403 ADMIN_ROLE_GRANT_EXCEEDED` z
  listą kodów; rolę tworzoną przez platformę lub moduł zmienia tylko posiadacz `*` (w przeciwnym
  razie `409 ADMIN_ROLE_PROTECTED`). Przypisanie roli daje `403 ADMIN_ROLE_GRANT_EXCEEDED`, jeśli
  wykonujący nie ma każdego uprawnienia, które ona nadaje, a administratora, którego rola ma coś,
  czego wykonujący nie ma, ten nie może edytować, ustawić mu hasła, dezaktywować ani usunąć
  (`403 ADMIN_USER_OUTRANKS_ACTOR`). Klucz API jest wydawany tylko z zakresami, które ma rola
  wydającego administratora (`403 API_KEY_SCOPE_NOT_HELD`).
- **Nowe uprawnienia.** `document_templates:read` i `document_templates:write` (jednorazowy krok
  przy pierwszym uruchomieniu nadaje pierwsze każdej roli z `invoices:read`, a każdej roli z
  `invoices:write` także drugie, i zapisuje to w dzienniku audytu), `admin_search:configure` (po
  których polach szuka wyszukiwanie globalne, gdy ten moduł jest zainstalowany), `cms.translate`
  (akcja *Translate* w Page Builderze) i `platform.api_description.read`. `invoices:write` ma teraz
  etykietę *Issue/correct invoices and configure invoicing*.

##### Logowanie i konta

- **Modułu `mfa` nie da się wyłączyć, dopóki administratorzy muszą używać drugiego składnika.**
  Wyłączenie go na ekranie **Modules** daje `409 MFA_DEACTIVATION_BLOCKED`, dopóki włączone jest
  `mfa.admin.totp_enforced`, i niczego nie zmienia; najpierw wyłącz ten wymóg. Ponowne włączenie
  `mfa` nigdy nie jest odrzucane.
- **Zmiana miejsca, do którego zapisane poświadczenie wysyła swoje sekrety, wymaga ponownego
  wpisania sekretów.** Zapisanie poświadczenia ze zmienionym polem punktu końcowego — *Base URL*
  modelu LLM, host SMTP — daje `422 CREDENTIAL_SECRET_REENTRY_REQUIRED`, chyba że każdy zapisany
  sekret rekordu zostanie wpisany ponownie w tym samym zapisie; formularz oznacza te pola, gdy tylko
  punkt końcowy zostanie zmieniony. Poświadczenie zapisane bez zmiany punktu końcowego zachowuje
  swoje sekrety jak wcześniej.
- **Logowanie klienta, drugi składnik klienta i prośby o reset hasła mają limity na konto**, tak jak
  logowanie administratora: 50 błędnych haseł w 30 minut z urządzenia, na którym konto się nie
  logowało, 10 z takiego, na którym się logowało; 20 błędnych kodów drugiego składnika w 30 minut,
  10 ze znanego urządzenia; 5 próśb o reset na godzinę. Powyżej limitu odpowiedź to
  `429 CUSTOMER_AUTHENTICATION_THROTTLED` z `Retry-After`. Udane logowanie ustawia plik cookie
  `b2b_customer_device`, który oznacza znane urządzenie — istniejący storefront go nie przekazuje,
  więc jego klienci są liczeni według pierwszego limitu, dopóki storefront nie zostanie
  zaktualizowany. Prośba o nowy link resetujący unieważnia wcześniejsze, niewykorzystane.
- **Logowanie przez zewnętrznego dostawcę podlega regułom logowania hasłem**, w storefroncie i w
  panelu administracyjnym: kończy się tylko w przeglądarce, która je rozpoczęła, konto z drugim
  składnikiem trafia na ekran drugiego kroku zamiast zostać zalogowane, a zablokowane konto klienta
  dostaje odmowę z tym samym zdaniem co przy logowaniu hasłem. Sesja klienta, którego konto jest
  zablokowane, usunięte lub nie istnieje, jest traktowana jak wylogowana.
- **Błędny kod lub hasło na ekranach drugiego składnika po zalogowaniu nie wylogowuje już
  administratora.** Potwierdzenie konfiguracji, wyłączenie drugiego składnika i ponowne generowanie
  kodów odzyskiwania odpowiadają na błędny kod `403 MFA_INVALID_CODE`, a na błędne hasło
  `403 CURRENT_PASSWORD_INVALID`; wcześniej odpowiadały `401`, które panel administracyjny traktuje
  jak wygasłą sesję.

##### Biblioteka mediów

- **Nie można przesyłać plików HTML, XHTML, XML (w tym XSL) ani JavaScript**, niezależnie od
  `assets.allowed_file_types`: `415 ASSET_UPLOAD_TYPE_NOT_ALLOWED`, według zadeklarowanego typu i
  rozszerzenia. SVG jest nadal przyjmowany i zapisywany jako `image/svg+xml`. Plik tych typów
  przesłany wcześniej pozostaje w bibliotece i jest serwowany do pobrania.
- **Pliki są serwowane ze stałym nagłówkiem polityki treści** i `X-Content-Type-Options: nosniff`;
  obrazy rastrowe, SVG, wideo, audio, PDF i zwykły tekst są wyświetlane w przeglądarce, każdy inny
  typ jest pobierany. Prywatny zasób w S3 lub GCS jest przekierowywany do magazynu tylko z ważnym
  podpisanym linkiem, tak jak zasób lokalny już był (w przeciwnym razie `403 ASSET_ACCESS_DENIED`).
- **Plik zasobu można podmienić w miejscu**, z zachowaniem identyfikatora, folderu, etykiety,
  widoczności, każdego odwołania i każdego wydanego już adresu; podmieniony plik można przywrócić
  jako poprzednią wersję przez `assets.soft_delete_retention_days`. Zasób może mieć **stały link**,
  serwowany pod `/assets/file/<permalink>`. Oba są w panelu zasobu, za uprawnieniem `assets.write`;
  biblioteka jest też w palecie poleceń jako *Assets library*.
- **Osadzane adresy zasobów mają `?v=<wersja treści>`**, więc podmieniony plik zostaje pobrany, a
  osadzenie może być buforowane przez rok; `GET /assets/file/<id>` jest teraz wysyłany z
  `Cache-Control: public, no-cache`. Strona CMS zbuforowana przed podmianą może przez maksymalnie
  pięć minut serwować poprzednią wersję.
- **Zasoby w koszu są trwale usuwane** po `assets.soft_delete_retention_days` — krok 2. Każde
  uruchomienie zadania zapisuje jeden wiersz dziennika `assets_library.retention.sweep`.

Zobacz [Które adresy są stałe](./modules/assets-library/index.md#które-adresy-są-stałe) oraz
[Przechowywanie i trwałe usuwanie](./modules/assets-library/index.md#retention-and-purge).

##### Dokumenty i PDF-y

- **Document templates** (`document_templates`) to miejsce, w którym projektuje się układy PDF, w
  Page Builderze, dla typu dokumentu i kanału sprzedaży, po jednym układzie na język. Obsługuje
  fakturę, porównanie produktów i zapytanie ofertowe. Ekrany szablonów faktur przeniesiono tam:
  `/invoices/templates` przekierowuje do nich, a PDF faktury wysyłany e-mailem jest teraz
  generowany dokładnie tak jak pobierany. Zobacz [Document templates](./modules/document-templates.md).
- **Ekran zapytania ofertowego oferuje *Export PDF* i *Send PDF to customer*** w każdym stanie,
  dopóki szablony dokumentów są włączone. Wysyłka przesyła PDF na maksymalnie pięć adresów przez nowy
  e-mail transakcyjny `quote_request_pdf`, edytowalny i wyłączalny jak każdy inny, i pojawia się w
  historii oferty.
- **PDF porównania** korzysta z szablonu, w języku, w którym kupujący przegląda sklep, jeśli kanał go
  oferuje: kupujący przeglądający sklep po polsku dostaje teraz polski PDF.

##### Zapytania ofertowe

- **Każda pozycja oferty zapisuje cenę referencyjną** — ile klient zapłaciłby w zwykłym zamówieniu w
  kanale zapytania — pokazywaną w panelu administracyjnym obok propozycji klienta i ceny uzgodnionej.
  Koszyk przekształcony w zapytanie ofertowe nie zapisuje już swoich cen jako propozycji klienta.
- **Blokada negocjacji cen dla klienta.** W organizacji (domyślnie dozwolone) oraz, jako nadpisanie,
  na koncie klienta administrator decyduje, czy klienci mogą proponować ceny. Utworzenie lub edycja
  szkicu z proponowaną ceną, gdy właścicielowi zapytania nie wolno, jest odrzucana z
  `422 RFQ_PRICE_PROPOSAL_NOT_ALLOWED`. Panele wymagają `customers:read` do odczytu i
  `customers:manage` do zmiany.
- **Czytelna historia** na ekranie zapytania ofertowego, łącząca zapisy jednej decyzji i wskazująca,
  kto działał.
- **Przedstawiciel handlowy spoza organizacji zapytania dostaje `404`**, jak dla nieistniejącego
  zapytania, podczas gdy wcześniej dostawał `403`.
- **Najwyżej 200 pozycji** przy tworzeniu lub edycji szkicu przez klienta (powyżej `400`). Klient
  może wielokrotnie edytować oczekujący szkic, dopóki administrator go nie zmodyfikuje, do 30 edycji
  na minutę na zapytanie.

##### Ceny, katalog i listy

- **Cenniki zyskują macierz cen** (karta *Price matrix* cennika): jeden wpis wycenia produkt,
  kategorię, wartość atrybutu, kategorię z wartością atrybutu albo wszystkie produkty, opcjonalnie
  dla organizacji i przedziału ilości, ceną stałą lub rabatem procentowym. Wybór według atrybutu
  używa atrybutów oznaczonych *Price list rules*. Zobacz [Cenniki](./modules/price_lists.md).
- **Dodawanie produktów do cennika** otwiera wspólną przeglądarkę produktów i dodaje do 200 produktów
  w jednym kroku. Systemowy cennik *Default* nadal nie przyjmuje produktów w ten sposób.
- **Odczyty katalogu w storefroncie mogą być wyceniane w walucie kupującego**, jeśli kanał ją
  obsługuje. W walucie innej niż domyślna waluta kanału produkt, któremu cenę nadaje tylko jego
  własna cena, nie ma ceny na liście, zamiast pokazywać własną cenę w niewłaściwej walucie.
- **Zapisane widoki** na liście produktów i liście zapytań ofertowych, a na liście zamówień zapis i
  usuwanie przez okna dialogowe zamiast monitów przeglądarki. Dwa widoki jednego administratora na
  jednej liście nie mogą różnić się tylko wielkością liter.
- **Nowo utworzony produkt jest od razu wyszukiwalny**, bez pierwszej edycji.
- **Listy CMS** — Pages, Blocks, Templates, Hooks — są w palecie poleceń.

##### Powiadomienia, newsletter i AI

- **Powiadomienia push o statusie.** Dwa ustawienia, `pwa.push_order_status_enabled` i
  `pwa.push_quote_status_enabled` (domyślnie włączone, globalnie i dla kanału), włączają obie
  kategorie; klient wybiera dla swojego konta w zaktualizowanym storefroncie. Powiadomienia o
  zamówieniach są w języku kanału, nazywają status tak jak sklep i otwierają zamówienie.
  Powiadomienia o ofertach zaczynają być wysyłane — krok 10.
- **Śledzenie otwarć i kliknięć newslettera** włączają dwa nowe ustawienia,
  `newsletter.tracking.opens_enabled` i `newsletter.tracking.clicks_enabled`, domyślnie wyłączone.
  Gdy są wyłączone, kampanie są wysyłane bez śledzenia, jak wcześniej.
- **Page Builder potrafi tłumaczyć** płótno karty języka lub zaznaczenie modelem LLM skonfigurowanym
  w *Settings → Page Builder* (`cms.page_builder.translation.enabled`, domyślnie wyłączone), za
  uprawnieniem `cms.translate`. Każde żądanie jest zapisywane w dzienniku audytu.
- **Konfiguracje LLM obsługują DeepSeek i dowolny punkt końcowy zgodny z OpenAI** przez nowego
  dostawcę *OpenAI-compatible (custom endpoint)*; każdy *Base URL* modelu LLM musi być bezwzględnym
  adresem `http://` lub `https://`.

##### Wszystko inne, co widzi operator

- **Globalne wyszukiwanie w panelu administracyjnym**, gdy zainstalowano
  `@endora-commerce/mod-admin-search` (krok 11): paleta szuka rekordów od minimalnej długości
  (`admin_search.minimum_query_length`, domyślnie 3), a każdy typ podlega widoczności swojej listy w
  panelu; `/global-search` pokazuje pełne wyniki. Zobacz [Admin search](./modules/admin-search.md).
- **Ekran ustawień** nie pokazuje już wartości jednego kanału sprzedaży pod nagłówkiem innego, gdy
  lista jeszcze się wczytywała w chwili zmiany „Editing for”.
- **Menu boczne** pokazuje numer wydania w osobnej sekcji, pod logo.
- **Podglądy e-maili** w edytorze e-maili i w podglądzie kampanii newslettera są rysowane w ramkach,
  które nie uruchamiają skryptów.
- **`order.cancelled.v1` jest emitowane** przy anulowaniu zamówienia, więc subskrybent napisany pod
  to zdarzenie teraz działa.

#### Dla klientów API i integratorów {#after-0-107-0-api}

- **Opis API wymaga uprawnienia.** `GET /api/v1/_openapi.json` i `GET /api/v1/_docs` wymagają sesji
  administratora, którego rola ma `platform.api_description.read`, albo klucza API z tym zakresem:
  `401 UNAUTHORIZED` bez żadnego z nich, także z sesją klienta, `403 FORBIDDEN` bez kodu. Obie
  odpowiedzi mają `Cache-Control: private, no-store`. `GET /api/v1/admin/api-description` serwuje
  ten sam dokument w przestrzeni administracyjnej. `apiKeyScopeSchema` przyjmuje nowy zakres.
- **Dostęp do kanału sprzedaży.** Każde żądanie storefrontu jest rozstrzygane po wyznaczeniu kanału:
  `403 SALES_CHANNEL_SIGN_IN_REQUIRED` dla żądania anonimowego w zamkniętym kanale,
  `403 SALES_CHANNEL_NOT_PERMITTED` dla klienta, którego organizacja nie jest przypisana, oba z
  `details.channelCode`. `POST /api/v1/auth/customer/login` odpowiada tym drugim po poprawnym haśle
  (błędne nadal daje najpierw `401`) i nie ustawia pliku cookie.
  `GET /api/v1/storefront/sales-channel` zawiera `anonymousAccess`, a nowe
  `GET /api/v1/storefront/sales-channel/access` mówi wywołującemu, czy może korzystać ze sklepu, a
  klientowi z odmową — z których sklepów może; nigdy nie odmawia. Panel administracyjny:
  `GET`/`PUT /api/v1/admin/organizations/:id/sales-channels`,
  `GET /api/v1/admin/organizations/sales-channel-options`, `POST /api/v1/admin/organizations`;
  `anonymousAccess` w kształtach administracyjnych kanału sprzedaży (przy tworzeniu domyślnie
  `true`). `GET /api/v1/storefront/seo/crawler-files` zawiera opcjonalne `anonymousAccess` — brak
  traktuj jako `true`.
- **Koszyki per kanał.** Każda trasa koszyka storefrontu dotyczy koszyka kanału żądania; pozycja
  koszyka innego kanału daje `404`. Złożenie zamówienia z koszykiem innego kanału daje
  `422 ORDER_SALES_CHANNEL_MISMATCH`.
- **Złożenie zamówienia sprawdza ceny.** `409 CART_PRICE_CHANGED` z `details.lines` — `productId`,
  `variantId`, `quantity`, `previousUnitPrice`, `currentUnitPrice` (`null`, gdy pozycji nie można
  już zamówić) i `currency`. Odczytaj koszyk ponownie i złóż zamówienie jeszcze raz. Dodanie
  produktu bez ceny daje `422 CART_PRODUCT_UNPRICED`.
- **Zamówienia w panelu administracyjnym.** `POST /api/v1/admin/orders` i
  `POST /api/v1/admin/orders/preview` odpowiadają na nieznany `salesChannelId` `404 NOT_FOUND`.
  Podgląd podaje dwa nowe powody niedostępności pozycji, `PRODUCT_NOT_VISIBLE_TO_CUSTOMER` i
  `PRODUCT_NOT_IN_SALES_CHANNEL`, po jednym na pozycję w kolejności, jaką podaje
  `ADMIN_ORDER_PREVIEW_MESSAGE_PRECEDENCE`; `messages[].code` pozostaje ciągiem znaków, więc
  nieznany kod traktuj jako ogólne „niedostępne”.
- **Import i eksport.** `GET /api/v1/admin/import-export/entities` wymienia tylko to, co wywołujący
  może eksportować lub importować, każdą pozycję z `canExport` i `canImport`; trasy eksportu i
  importu odpowiadają `403` bez uprawnienia danej encji, a `405` przy imporcie encji tylko do
  eksportu, którą wywołujący może eksportować.
- **Zmienione kody odpowiedzi.**
  - Trasy samoobsługi drugiego składnika (`…/activate`, `…/disable`, `…/recovery-codes/regenerate`
    pod `/api/v1/admin/account/mfa` i `/api/v1/account/mfa`) odpowiadają `403 MFA_INVALID_CODE` i
    `403 CURRENT_PASSWORD_INVALID`, podczas gdy wcześniej odpowiadały `401`. Wyzwania przy
    logowaniu zachowują `401`.
  - Przedstawiciel handlowy spoza organizacji zapytania ofertowego dostaje `404` na każdej
    administracyjnej trasie zapytań ofertowych.
  - Żądanie ograniczone limitem odpowiada `429 RATE_LIMITED` w standardowej kopercie błędu, z
    `Retry-After`, podczas gdy wcześniej odpowiadało `500 INTERNAL`.
  - Treść, której serwer nie potrafi odczytać, daje `400` (pusta z
    `Content-Type: application/json` lub niepoprawna), `413` (ponad limit rozmiaru) albo `415`
    (brak parsera dla typu), każda z `VALIDATION_FAILED`, podczas gdy wcześniej dawała `500`.
  - `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId` dla bloku, który nie jest dołączony,
    odpowiada `404 CMS_BLOCK_NOT_FOUND`.
  - `POST /api/v1/admin/assets` z dwiema częściami plikowymi odpowiada `201` dla pierwszej z nich.
- **Nowe odmowy.** `415 ASSET_UPLOAD_TYPE_NOT_ALLOWED` przy przesyłaniu HTML, XHTML, XML lub
  JavaScript; `409 MFA_DEACTIVATION_BLOCKED` przy wyłączaniu `mfa`, gdy wymuszony jest TOTP
  administratorów; `422 CREDENTIAL_SECRET_REENTRY_REQUIRED` (`details.fields`) przy zmianie punktu
  końcowego poświadczenia bez jego sekretów; `403 ADMIN_ROLE_GRANT_EXCEEDED`,
  `409 ADMIN_ROLE_PROTECTED`, `403 ADMIN_USER_OUTRANKS_ACTOR` i `403 API_KEY_SCOPE_NOT_HELD` z
  reguły nadawania; `429 CUSTOMER_AUTHENTICATION_THROTTLED` i
  `503 CUSTOMER_AUTHENTICATION_UNAVAILABLE` przy logowaniu klienta;
  `422 RFQ_PRICE_PROPOSAL_NOT_ALLOWED`; oraz `400` dla ponad 200 pozycji przy tworzeniu lub edycji
  szkicu zapytania ofertowego przez klienta.
- **Przyjmowanie zdarzeń analitycznych.** `POST /api/v1/analytics/events` zapisuje tożsamość
  wyznaczoną przez serwer — zalogowanego klienta, kanał żądania — i ignoruje `customerAccountId`,
  `organizationId` i `salesChannelId` w treści, które nadal przechodzą walidację. Limit to 60 partii
  na minutę na adres klienta.
- **Linki śledzące newslettera** to `GET /api/v1/newsletter/open.gif?token=…` i
  `GET /api/v1/newsletter/click?token=…&u=…`. Dawne formy ze ścieżką, do których podpisany token był
  za długi, zostały usunięte.
- **Adresy zasobów.** `url` i `storageUrl` zasobu publicznego zawierają `?v=<contentVersion>`;
  stałą formą jest nowe `fileUrl`. Podsumowania i szczegóły zyskują `fileUrl`, `permalink`,
  `permalinkUrl` i `contentVersion`; szczegóły zyskują `previousVersion`, `retentionDays` i
  `replaceable`. Nowe trasy: `POST /api/v1/admin/assets/:id/replace`,
  `POST …/previous-version/restore`, `PUT`/`DELETE …/permalink`,
  `GET /api/v1/admin/assets/folders/:folderId/permalink-count`.
- **Usunięte: API szablonów faktur.** `/api/v1/admin/invoice-templates` i jego trasy zostały
  usunięte; użyj `/api/v1/admin/document-templates` z `documentType: 'invoices.invoice'`.
- **Nowe w tym wydaniu**, wszystko addytywne: historia zapytania ofertowego
  (`GET /api/v1/admin/quote-requests/:id/history`), negocjacja cen
  (`…/organizations/:id/quote-price-negotiation`, `…/customers/:id/quote-price-negotiation`,
  `GET /api/v1/quote-requests/price-negotiation`), PDF zapytania ofertowego
  (`/api/v1/admin/quote-requests/:id/pdf`, `…/pdf/send`, `…/document-templates`,
  `…/document-template`), macierz cen (`/api/v1/admin/price-lists-engine/:id/matrix`) i dodawanie
  zbiorcze (`…/:id/products/bulk-add`), zapisane widoki
  (`/api/v1/admin/catalog/products/list-views`, `/api/v1/admin/quote-requests/list-views`),
  preferencje push (`GET`/`PUT /api/v1/storefront/pwa/preferences`), wyszukiwanie globalne
  (`/api/v1/admin/global-search…`), tłumaczenie w Page Builderze
  (`/api/v1/admin/cms/page-builder/translat…`), `?currency=` w odczytach katalogu oraz
  `salesChannelId` w `GET /api/v1/admin/products/:id/resolved-price`, który teraz odpowiada `404`
  dla kupującego, który nie istnieje albo którego przedstawiciel handlowy nie może widzieć.
- **Zapisane widoki zamówień.** Pozycje mają `ownedByCaller` i `canModify`; nazwa zajęta przez inny
  widok właściciela daje `409 ORDER_SAVED_VIEW_NAME_TAKEN`; `PATCH`, który niczego nie zmienia,
  niczego nie zapisuje; identyfikator, który nie jest UUID, daje `404`; brak sesji administratora
  daje `401`.

#### Dla autorów modułów i modułów nakładkowych {#after-0-107-0-authors}

**Zadeklaruj jako otwartą dla reguły dostępu do kanału każdą trasę, do której odwiedzający dociera
przed zalogowaniem albo która przychodzi bez kanału storefrontu.** Dotyczy to tras logowania,
rejestracji i odzyskiwania konta, linków w e-mailach, pobierania plików produktowych i — przypadku
najłatwiejszego do przeoczenia — **wywołań zwrotnych dostawców płatności i przewoźników oraz
adresów powrotu od dostawców**:

```ts
app.post(
  '/api/v1/payments/acme/notify',
  { config: { salesChannelAccess: 'open' } },
  async (request, reply) => {
    // Still resolved to a channel, and still behind this route's own guards.
  },
);
```

Bez tego trasa dostaje `403` w chwili, gdy operator zamknie kanał, do którego jest przypisywana — dla
wywołania zwrotnego jest to domyślny kanał systemowy. Opcja jest otypowana w `FastifyContextConfig`
Fastify przez barrel `./http` platformy. Pomija tylko krok dostępu: trasa nadal jest przypisywana do
kanału i zachowuje własne warunki dostępu. Nie deklaruj jej na niczym, co pokazuje lub zmienia
katalog, ceny, koszyk lub zamówienia sklepu. `SalesChannelAccessPort` (`salesChannelAccessPort`,
`./kernel`) rozstrzyga regułę dla ścieżki, która nie ma jeszcze sesji. Zobacz
[Dostęp do kanału: trasy, które muszą pozostać otwarte](./modules/sales_channels/developer-guide.md#dostęp-do-kanału-trasy-które-muszą-pozostać-otwarte).

**Zmiany, po których kod się nie kompiluje albo nie składa.** Kod, który implementuje, konstruuje lub
wywołuje którykolwiek z poniższych elementów, wymaga zmiany:

| Co | Zmiana |
| --- | --- |
| `CartCustomerContext` (`@endora-commerce/contracts`) | `salesChannelId` jest **wymagane**: każdy wywołujący `CartReadPort` / `CartWritePort` wskazuje kanał, o którego koszyk chodzi |
| `PersonalOrganizationProvisionInput` (`@endora-commerce/mod-organizations/ports`) | wymagane `salesChannelId: string \| null` |
| `CatalogProductReadPort` | nowa wymagana metoda `listProductIdsByAttributeValue({ key, value, match })` |
| `OrderReadPort` | nowa wymagana metoda `findStatusDefinition(code)` |
| `DocumentRenderPort` | nowa wymagana metoda `listChoices({ documentType, salesChannelId })` |
| `CartPlacementApplyPort` (`@endora-commerce/mod-carts/ports`) | nowe `findPriceDrift` i `refreshLinePrices` |
| `CartService` | nowy wymagany argument konstruktora `ProductDisplayModePort` po `channelMembership`; `getOrCreateForAnon(em, token, salesChannelId)` zwraca `Cart \| null` |
| `CartsDeps` | `cartCouponService`, `cartConversionService`, `pushLineToShoppingList` i `appendShoppingListToCart` są wymagane |
| `PriceListTargetReads` | wymagane `catalogAttributeRead` — dla ręcznie budowanego `PriceListService` lub `PricingService` |
| `MfaModuleOptions` | wymagane `customerChannelAccess` |
| `AnalyticsIngestService.ingest` | wymagany `context` (`IngestContext`) |
| `customerOrgResolver` (`mod-customer-accounts`) | odpowiada `{ organizationId, active }` lub `null`; aktualizuj razem z nim `mod-auth` |
| `customerSocialLoginPort` | `resolveByEmail` odpowiada `{ id, organizationId, blocked }`, `autoCreate(email, { salesChannelId })` odpowiada `{ id, organizationId }` |
| `AssetSummary`, `AssetDetail`, `AssetRecord` | nowe wymagane pola (`fileUrl`, `permalink`, `permalinkUrl`, `contentVersion`; `retentionDays`, `replaceable`) dla kodu, który je buduje |
| `OrderSavedView` | wymagane `ownedByCaller` i `canModify` dla kodu, który go buduje |
| `buildServer` | nie montuje już tras opisu API; w procesie czytaj `app.apiDescription()`, a `registerOpenApiRoutes` usunięto |

**Nowe porty i punkty styku.** `BuyerLinePricePort` (`buyerLinePricePort`, z `price_lists`) — cena
jednostkowa netto, jaką kupujący zapłaciłby za każdą pozycję w kanale; `ProductDisplayModePort`
(`productDisplayModePort`); `MfaDeactivationGuardPort`; `CustomerAuthenticationThrottlePort` oraz,
w `./kernel`, `AuthenticationAttemptThrottle`; `AdminSearchProviderRegistryPort`
(`adminSearchProviderRegistry`) — dodaj dostawcę z haka startowego, który tylko wnosi wkład, aby
rekordy modułu dało się znaleźć; `DocumentTypeRegistryPort` (`documentTypeRegistry`) i
`DocumentRenderPort` (`documentRenderPort`) — rejestracja typu dokumentu i jego generowanie;
`AdminRolePort.upsertByCode(input, { grantor })` — przekaż `grantor` dla zapisu wykonywanego w
imieniu administratora; `createLlmAdapter` z `@endora-commerce/llm-client`, przeniesiony z
`mod-prompt-actions`. `BlockDefinition` zyskuje opcjonalne ścieżki `translatable`, a blok bez nich
nigdy nie jest wysyłany do modelu. Pole poświadczenia, które wskazuje, dokąd wysyłane są sekrety,
deklaruje `endpoint: true`, chyba że jest polem `format: 'url'`, które liczy się domyślnie.

**`order.cancelled.v1` jest emitowane**, a jego treść rośnie z `{ orderId }` do `orderId`,
`organizationId`, `salesChannelId`, `from`, `actor`, `reason` i `businessId`. Pozostaje na
wewnątrzprocesowej szynie zdarzeń; webhooki wychodzące nadal dostarczają anulowanie jako
`order.status_changed.v1`.

**Admin kit.** `ProductBrowserDialog`, `ProductBrowserTrigger` i `productSelectability`;
`ModalDialog` i `SavedViewsControl`; `AssetUploader` zyskuje `upload` i `accept`. Ich teksty są w
pakiecie `core` modułu `@endora-commerce/mod-i18n` w tym wydaniu.

**Zależności równorzędne.** `mod-quote-requests` deklaruje `@fastify/rate-limit` (`^10`), które host
platformy już rejestruje; `mod-cms` i `mod-prompt-actions` deklarują `@endora-commerce/llm-client`,
który pnpm instaluje razem z nimi, tak jak inne zależności równorzędne.

#### W istniejącym storefroncie {#after-0-107-0-storefront}

**Istniejący storefront nie zmienia się przez aktualizację.** `endora new storefront` kopiuje
wzorzec raz, a potem projekt należy do Ciebie; aktualizacja przenosi jego pakiety, których poniższe
pliki potrzebują w wersji `0.107.0`. Dopóki jego pliki nie zostaną zaktualizowane, działa z
zaktualizowanym backendem w sklepie otwartym dla niezalogowanych odwiedzających: katalog, koszyk,
zamówienie i logowanie działają jak wcześniej, w granicach podanych przy każdej grupie. To, czego
nie robi, opisano przy każdej grupie. Storefront do kopiowania utwórz tak, jak opisuje
[Bloki modułów w istniejącym storefroncie](#storefront-block-renderers), i przejmuj grupy w tej
kolejności. Tam, gdzie edytowano plik, nanieś jego różnicę ręcznie; `diff -ru` między Twoim
storefrontem a nowym pokazuje każdą różnicę obok Twoich własnych zmian. Kilka plików należy do więcej
niż jednej grupy — nową wersję weź raz.

**1. Dostęp do kanału sprzedaży — wymagany, zanim jakikolwiek kanał zostanie zamknięty dla
niezalogowanych odwiedzających, oraz w storefroncie, który obsługuje kilka kanałów przez
`X-Sales-Channel`.** Storefront wskazuje swój kanał w każdym wywołaniu backendu, kieruje
odwiedzającego zamkniętego sklepu na stronę logowania, pokazuje odmowę logowania i ekran braku
dostępu oraz przestaje oferować rejestrację klienta indywidualnego w zamkniętym sklepie. Bez tego
zamknięty sklep odpowiada na wywołania stron storefrontu `403`, a klient z odmową nie ma ekranu,
który mówi dlaczego.

- **nowe**: `components/ChannelAccessDenied.tsx`, `lib/api/channel-headers.ts`,
  `lib/auth/sign-in-errors.ts`, `lib/channel/channel-header.ts`, `lib/channel/channel-identity.ts`,
  `lib/channel/closed-store.ts`, `lib/actions/sign-out.ts`, `lib/dictionary/browser.ts`,
  `lib/dictionary/types.ts`, `components/account/SignOutButton.tsx`, `lib/cart-action-failure.ts`;
- **zmienione**: `middleware.ts` — oznacza `x-sales-channel` kanałem, który backend wyznacza dla
  tego storefrontu, gdy nie zrobiło tego proxy, i kieruje odwiedzającego zamkniętego sklepu do
  logowania; `app/layout.tsx`, `app/page.tsx`, `app/sitemap.ts`, `app/globals.css`;
  `app/(auth)/login/page.tsx`, `app/(auth)/login/mfa/page.tsx`,
  `app/(auth)/register-customer/page.tsx`; `app/(catalog)/c/[slug]/page.tsx`,
  `app/(catalog)/catalog/page.tsx`, `app/(catalog)/p/[slug]/page.tsx`,
  `app/(catalog)/search/page.tsx`; `app/compare/page.tsx`, `app/compare/share/[token]/page.tsx`;
  `app/pwa/subscriptions/route.ts`; komponenty `CompareToggle`, `ComparisonTable`, `Header`,
  `MfaCodeForm`, `ProductCard`, `ProductCardActions`, `ProductGrid`, `SearchAutocomplete`,
  `SharedComparisonTable`, `SocialLoginButtons`, `analytics/AnalyticsProvider`,
  `analytics/GtmProvider`, `inventory/NotifyWhenAvailableDialog` i `mobile/MobileSearchOverlay`;
  oraz w `lib/`: `analytics/gtag.ts`, `analytics/gtm/dataLayer.ts`, `api/cart.ts`, `api/client.ts`,
  `api/comparisons.ts`, `api/mutations.ts`, `api/newsletter.ts`, `api/pwa-server.ts`, `api/rfq.ts`,
  `api/sales-channel.ts`, `api/search.ts`, `api/speculation-rules.ts`,
  `dictionary/DictionaryProvider.tsx`, `dictionary/client.ts`, `i18n/messages.ts` i
  `server-context.ts`. Ta sama zmiana dotyka `lib/seo/crawler-policy.ts` i
  `lib/seo/crawler-file-response.ts`, które istnieją tylko w storefroncie, który przejął grupy SEO z
  wydania 0.106.0; grupa 2 je zastępuje.

Wzorzec pilnuje statycznym testem, by każde wywołanie backendu przechodziło przez pomocnika kanału;
jeśli utrzymujesz testy storefrontu z `test/`, skopiuj je razem z plikami.

**2. Pliki dla robotów w zamkniętym sklepie — zakłada trzy grupy SEO z wydania
[0.106.0](#after-0-106-0-storefront) i grupę 1 powyżej.** Zastąp `lib/seo/crawler-policy.ts`,
`lib/seo/crawler-file-response.ts`, `lib/seo/robots-txt.ts`, `lib/seo/llms-txt.ts` i
`lib/seo/llms-txt-base.ts` oraz dodaj nową funkcję `renderClosedStoreRobotsTxt` do
`lib/seo/robots-system-rules.ts` — reszta tego pliku, `ROBOTS_SYSTEM_RULES` z ewentualnymi Twoimi
regułami, się nie zmienia. W zamkniętym sklepie `robots.txt` zabrania wtedy wszystkiego i nie wskazuje
mapy strony, a `llms.txt` podaje nazwę sklepu i mówi, że treść jest tylko dla zalogowanych klientów;
własne instrukcje i dodatkowa treść operatora są zachowane i wracają po otwarciu sklepu. Pliki
otwartego sklepu się nie zmieniają.

**3. Limity logowania klientów.** `lib/session.ts`, `lib/api/auth.ts`, `lib/api/mfa.ts` i
`app/(auth)/password-reset/request/page.tsx`: storefront przekazuje plik cookie `b2b_customer_device`
przy logowaniu, drugim kroku i prośbie o reset oraz zachowuje ten, który ustawia backend. Bez nich
każda próba jest liczona według limitu urządzenia, na którym konto się nie logowało.

**4. Wybór powiadomień push i wylogowanie.** `app/(account)/account/page.tsx`,
`app/(account)/layout.tsx`, `components/account/SignOutButton.tsx`,
`components/pwa/PushNotificationsToggle.tsx` (nowy), `components/pwa/PushPreferencesForm.tsx`
(nowy), `components/pwa/PushOptIn.tsx`, `lib/api/pwa.ts` i `lib/api/pwa-server.ts`. Profil konta
zyskuje wybór powiadomień o zamówieniach i ofertach oraz przełącznik wyłączający powiadomienia;
wylogowanie zwalnia subskrypcję push przeglądarki. Bez nich klient dostaje obie kategorie, które
oferuje operator.

**5. Blokada negocjacji cen w szkicu zapytania ofertowego.** `app/(commerce)/quote-request/actions.ts`,
`app/(commerce)/quote-request/page.tsx`, `components/rfq/RfqDraftView.tsx` i `lib/api/rfq.ts`. Bez
nich klient z zablokowanymi propozycjami widzi pole propozycji i dostaje `422` przy wysłaniu
propozycji.

**6. Mniejsze poprawki.** `app/(commerce)/checkout/page.tsx` — strona błędu pokazuje zdanie
backendu, także dla `CART_PRICE_CHANGED`, bez kodu na początku; `app/(catalog)/p/[slug]/page.tsx`,
`lib/cart-action-failure.ts` i `lib/i18n/messages.ts` — strona produktu opisuje błędy koszyka w
języku kupującego; `app/compare/page.tsx`, `components/ComparisonTable.tsx` i
`lib/api/comparisons.ts` — PDF porównania jest zamawiany w wyświetlanym języku i z wyświetlanymi
wierszami; `lib/api/catalog.ts` — odczyty katalogu w wybranej walucie; `components/Breadcrumbs.tsx`
i `app/(catalog)/p/[slug]/page.tsx` — dane strukturalne produktu i ścieżki nawigacji renderowane
przez `JsonLd`.

Następnie uruchom `pnpm run typecheck`, `pnpm test` i `pnpm run build` i usuń katalog, z którego
kopiowano. **Własny storefront**, który nie wywodzi się ze wzorca, musi zrobić trzy rzeczy, aby
działać z zamkniętym sklepem: wskazywać swój kanał w każdym wywołaniu backendu, także z
przeglądarki; kierować odwiedzającego do logowania przy `403 SALES_CHANNEL_SIGN_IN_REQUIRED`; oraz
pokazywać `403 SALES_CHANNEL_NOT_PERMITTED`, odczytując z
`GET /api/v1/storefront/sales-channel/access` sklepy, z których klient może korzystać.

Jak dalece to sprawdzono: to, co mówi ta sekcja, pochodzi z opisów zmian (changesetów) wydania,
sprawdzonych ze źródłami tego wydania — manifestami, migracjami, trasami i historią wzorcowego
storefrontu między `v0.106.0` a `0.107.0`. W chwili pisania tej sekcji żadna instancja nie została
zaktualizowana z `0.106.0` poleceniem `pnpm run upgrade 0.107.0`, do żadnej instancji deklarującej
`mod-invoices` nie dodano po aktualizacji `mod-document-templates` i w żadnym storefroncie
utworzonym we wcześniejszym wydaniu nie wprowadzono powyższych grup plików; kolejność kroków i
zmiany w storefroncie nie były wypróbowane.

### Po aktualizacji do wydania 0.108.0 {#after-0-108-0}

`pnpm run upgrade 0.108.0` przenosi pakiety wydania z `0.107.0` i wykonuje jego migracje —
dwadzieścia osiem, z czego dwanaście dotyczy nowego modelu cen i jego edytora, trzy poszerzają
ceny jednostkowe do czterech miejsc po przecinku, a trzy zapisują, jak naliczono VAT i rabat.
**Wydanie zastępuje
sposób przechowywania i wyliczania cen w jednym kroku, bez okresu zgodności**: cenniki wcześniejszych
wydań, z ich regułami stosowania (Application rule), listami produktów i przedziałami ilościowymi,
stają się **cennikami w nowym modelu**, a produkt nie ma już własnej ceny. Ceny bazowe, które
instancja naliczała z cennika *Default*, zostają zachowane; **każdy inny cennik aktualizacja
usuwa** i nic go nie przenosi — jedynym wyjątkiem jest cennik, do którego przypięty jest feed
produktowy: zostaje jako pusty, wygasły cennik (krok 3). Przeczytaj poniższe kroki, zanim
uruchomisz polecenie. Pozostałe zmiany wydania następują w każdej części tej sekcji po zmianie cen:
minimalne ilości zamówienia i produkty podlegające zwrotowi, grupy pozycji w zapytaniach ofertowych
i zamówieniach, filtry list według pól niestandardowych i przenoszenie wartości pól
niestandardowych między rekordami, ceny jednostkowe z czterema miejscami po przecinku od cennika
po fakturę, edycja szans sprzedaży w miejscu, teksty produktów dla kanału
sprzedaży w storefroncie, akcja operatora przygotowująca koszyk klienta z oferty oraz nowy moduł
`admin_feedback`. Sekcja mówi, co zrobić i w jakiej kolejności, a potem — co działa inaczej dla
[operatorów](#after-0-108-0-operators),
[klientów API i integratorów](#after-0-108-0-api),
[autorów modułów i modułów nakładkowych](#after-0-108-0-authors) oraz właściciela
[istniejącego storefrontu](#after-0-108-0-storefront). Sam model opisuje strona
[Cenniki](./modules/price_lists.md), a pełną listę tego, co usunięto, wraz z zamiennikami —
[uwaga migracyjna](./modules/price_lists/developer-guide.md#upgrading-from-the-old-model-migration-note)
w przewodniku dla deweloperów.

#### Co zrobić i w jakiej kolejności {#after-0-108-0-steps}

Przed aktualizacją:

1. **Zapisz każdy cennik inny niż *Default*: jego ceny, kogo wyceniał i w których kanałach.**
   `Migration20261022T111815PriceListsPriceBooksConversion` usuwa każdy cennik z regułą stosowania —
   kontrakty grup klientów i organizacji, promocje, cenniki katalogowe — razem z listą produktów,
   przedziałami, regułą i pozycjami macierzy cen, a potem usuwa stare tabele. Cennik, do którego
   przypięty jest feed produktowy, zostaje zamiast tego wycofany z użycia (krok 3), ale jest pusty,
   więc jego ceny i tak przepadają. To, co wyceniały, trzeba po aktualizacji wprowadzić ponownie jako
   cenniki; kopia bazy danych z
   [Zanim zaczniesz](#zanim-zaczniesz) jest jedyną kopią tych wierszy.
2. **Zapisz cenę każdego produktu, który ma *Default unit price*, ale nie ma wiersza w cenniku
   *Default*.** `Migration20261022T111811CatalogPriceFieldsRemoved` usuwa `defaultPrice` i `price`
   z wartości atrybutów każdego produktu oraz kolumnę `product_variants.price_override`; żadne z nich
   nie jest przenoszone. Produkt wyceniany tylko przez *Default unit price* po aktualizacji **nie ma
   ceny** — koszyk odrzuca go z kodem `422 CART_PRODUCT_UNPRICED` — dopóki nie wpisze się dla niego
   ceny bazowej. *Price override* wariantu nigdy nie był naliczany, więc jego usunięcie nie zmienia
   żadnej ceny.
3. **Feed produktowy przypięty do cennika innego niż *Default*: nic nie trzeba robić.** Feed
   produktowy przypięty do cennika, który aktualizacja usuwa, pozostaje przypięty do wycofanej kopii
   tego cennika: pustego, wygasłego cennika dla wszystkich, bez kanału sprzedaży i z tym samym id, o
   nazwie `<name> (removed by the 0.108.0 upgrade)` (dawna nazwa jest skracana tak, by całość
   mieściła się w 200 znakach). Strona feedu ostrzega, że jego cennik nie jest aktywny, a następne
   generowanie feedu wycofuje opublikowany plik, więc link odpowiada tak, jakby feed nigdy nie
   został wygenerowany — dopóki nie przypniesz feedu do cennika, który obowiązuje, albo go nie
   odepniesz (krok 9). Wycofany cennik możesz usunąć, gdy przestanie być potrzebny; feed nadal do
   niego przypięty ostrzega wtedy, że jego cennik już nie istnieje.
4. **Jeśli Twoja integracja zapisuje ceny przez `priceListAdminPort`** — zwykle import cen
   konektora PIM — przygotuj jej nową wersję: port został usunięty, a zastępuje go
   `priceBookWritePort`. Konektor zbudowany dla starego portu nie może w tym wydaniu zapisywać cen.
   Odpowiedniki metoda po metodzie są w
   [uwadze migracyjnej](./modules/price_lists/developer-guide.md#upgrading-from-the-old-model-migration-note)
   przewodnika dla deweloperów.

Sama aktualizacja:

5. **Uruchom `pnpm run upgrade 0.108.0`.** `setup` wykonuje migracje moduł po module, w kolejności
   zależności modułów, a migracje jednego modułu — w kolejności ich znaczników czasu; dlatego każda
   migracja `catalog`, w tym usunięcie pól cen, wykonuje się przed konwersją. Według modułów:

   | Migracja | Moduł | Co robi |
   | --- | --- | --- |
   | `Migration20261016T082008CatalogOrderRules` | `catalog` | `products.min_order_quantity`, `products.returnable`, `product_packaging_units.min_order_units` |
   | `Migration20261022T111811CatalogPriceFieldsRemoved` | `catalog` | Usuwa `product_variants.price_override`, `defaultPrice` i `price` — zob. krok 2 |
   | `Migration20261022T182523CatalogAdminNameKeys` | `catalog` | Zapisane, zindeksowane klucze nazwy i wyszukiwania w panelu na `products` oraz rozszerzenie `pg_trgm` |
   | `Migration20261019T103522CustomFieldsDefinitionListFilter` | `custom_fields` | `custom_field_definitions.list_filter`, `false` dla każdego istniejącego pola |
   | `Migration20261020T110920CustomFieldsDefinitionCarryTo` | `custom_fields` | `custom_field_definitions.carry_to`, puste dla każdego istniejącego pola |
   | `Migration20261016T082022OrdersOrderItemReturnableAtPurchase` | `orders` | `order_items.returnable_at_purchase`, może być `null` |
   | `Migration20261020T172007OrdersOrderItemGroups` | `orders` | Tabela `order_item_groups`, `order_items.group_id` i `position` |
   | `Migration20261021T164807OrdersOrderCommentSystemNote` | `orders` | `order_comments.system_note`, może być `null` |
   | `Migration20261021T165247OrdersOrderItemsPriceSource` | `orders` | `order_items.price_source`, może być `null` |
   | `Migration20261024T145147OrdersVatMethod` | `orders` | `orders.vat_method`, może być `null`; `per_rate` dla zamówienia złożonego w tym wydaniu, bez uzupełniania istniejących |
   | `Migration20261025T031732OrdersUnitPriceFourPlaces` | `orders` | Poszerza `order_items.unit_price` do `numeric(14,4)` |
   | `Migration20261018T122118QuoteRequestsItemPackagingUnitId` | `quote_requests` | `quote_request_items.packaging_unit_id`, może być `null` |
   | `Migration20261020T171341QuoteRequestsQuoteRequestItemGroups` | `quote_requests` | Tabela `quote_request_item_groups`, `quote_request_items.group_id` i `position` |
   | `Migration20261021T164808QuoteRequestsQuoteRequestEventCarrySkipped` | `quote_requests` | Dopuszcza typ zdarzenia `custom-field-carry-skipped` |
   | `Migration20261025T031736QuoteRequestsUnitPriceFourPlaces` | `quote_requests` | Poszerza `quote_request_items.desired_unit_price`, `agreed_unit_price` i `reference_unit_price` do `numeric(14,4)` |
   | `Migration20261020T131018PwaPreferencesOrganizationAttributionCheck` | `pwa` | Ograniczenie `CHECK` na `push_notification_preferences` |
   | `Migration20261021T165244CartsCartItemsPriceSource` | `carts` | `cart_items.price_source`, może być `null` |
   | `Migration20261025T031727CartsUnitPriceFourPlaces` | `carts` | Poszerza `cart_items.unit_price`, `recomputed_unit_price` i `agreed_unit_price` do `numeric(14,4)` |
   | `Migration20261024T145631InvoicesVatSummary` | `invoices` | `invoices.vat_summary`, może być `null` — podsumowanie według stawek, z którym wystawiono dokument; bez uzupełniania istniejących |
   | `Migration20261024T174052ReturnsCaseItemDiscount` | `returns` | `return_case_items.default_discount_amount`, `0` dla każdej istniejącej pozycji |
   | `Migration20261023T195611ProductFeedsRunWithdrawalReason` | `product_feeds` | `product_feed_runs.withdrawal_reason`, może być `null` — dla generowania, które wycofało opublikowany plik |
   | `Migration20261023T234605ProductFeedsPriceListFkDropped` | `product_feeds` | Usuwa `product_feeds_price_list_fk`, więc wycofany cennik można później usunąć; wykonuje się po konwersji |
   | `Migration20261021T165239PriceListsPriceBooksExpand` | `price_lists` | Nagłówek cennika, zbiory odbiorców i kanałów, rozszerzone wiersze, wersja kolejności 1, tabele powierzchni cen |
   | `Migration20261021T232310PriceListsPriceBooksVersion` | `price_lists` | `price_lists.version` i `ever_activated` |
   | `Migration20261022T012134PriceListsPriceSurfaceGenerations` | `price_lists` | Generacje powierzchni cen |
   | `Migration20261022T111815PriceListsPriceBooksConversion` | `price_lists` | Konwersja — zob. krok 1 i niżej |
   | `Migration20261022T182527PriceListsProductLines` | `price_lists` | Tabela `price_list_product_lines`, wypełniona na podstawie zapisanych wierszy |
   | `Migration20261023T152351PriceListsPriceSurfaceTargetedMarks` | `price_lists` | Tabela `price_profile_stale_products` i `price_profiles.revision` do odświeżania powierzchni cen tylko tam, gdzie to potrzebne |

   Konwersja wykonuje się w jednej transakcji: tworzy jeden **cennik cen bazowych** na każdą walutę
   użytą w przedziale cennika *Default* oraz na domyślną walutę platformy; zamienia każdy przedział
   cennika *Default* w stały wiersz cennika cen bazowych swojej waluty; usuwa każdy inny cennik
   poza tym, do którego odwołuje się jeszcze inna tabela — przypięty feed — który wycofuje z użycia
   jako pusty, wygasły cennik z tym samym id (krok 3);
   usuwa stare tabele i kolumny. `Migration20261022T182523CatalogAdminNameKeys` dodaje do
   `products` cztery kolumny generowane, a każda z nich przepisuje tabelę pod blokadą wyłączną —
   w pomiarze platformy 3,5–7 s na kolumnę przy 50 000 produktów — co jest jeszcze jednym powodem,
   by API pozostało zatrzymane.

Po aktualizacji, zanim instancja znów przyjmie ruch:

6. **Upewnij się, że działa konsument kolejek.** Listy sortowane i filtrowane według ceny są
   porządkowane według cen, które z wyprzedzeniem wylicza worker `price_lists.surface`; działa on w
   procesie, który obsługuje kolejki (`BACKEND_ROLE` nieustawione, `all` albo `worker`) i ma
   połączenie Redis dla kolejek — [Konsumenci kolejek](./operations/queue-consumers.md).
   Aktualizacja niczego nie buduje: pierwsze żądanie sortowane według ceny w każdym kanale
   sprzedaży i walucie rejestruje to, czego potrzebuje, i zleca to workerowi, a do czasu, aż worker
   to zbuduje, dostaje domyślny porządek katalogu — z poprawnymi cenami na kartach produktów. Bez
   konsumenta sortowanie według ceny nigdy nie porządkuje według ceny.
7. **Sprawdź ceny bazowe.** Otwórz zakładkę *Pricing* kilku produktów: ceny pochodzące z cennika
   *Default* są tam, dla każdej waluty. Wpisz cenę bazową każdego produktu z kroku 2.
8. **Utwórz ponownie cenniki**, które zastępują cenniki z kroku 1, w **Cennikach** (`/price-lists`
   albo ⌘K / CTRL+K → *Cenniki*). Cennik ma jedną walutę, zbiór kanałów sprzedaży, odbiorców —
   wszystkich, wybrane grupy klientów albo wybrane organizacje — i linie; niczego nie wycenia,
   dopóki nie zostanie aktywowany. *Wyjaśnienie ceny* (`/price-lists/explain`) pokazuje dla
   kupującego i produktu, która linia zdecydowała o cenie.
9. **Przypnij ponownie feedy z kroku 3 albo je odepnij** przez API feedów produktowych
   (`PATCH /api/v1/admin/product-feeds/:id` z `priceListId` — id cennika albo `null`); w panelu nie
   ma jeszcze do tego kontrolki (zgłoszenie #414). Przypnij każdy do cennika, który obowiązuje
   kogokolwiek w kanale feedu: *Aktywny* albo *Zaplanowany* w swoich datach, przypisany do kanału feedu i dla wszystkich. Feed przypięty do
   każdego innego cennika nie publikuje z niego żadnych cen — strona feedu mówi dlaczego — a jego
   następne generowanie kończy się stanem *Wycofany* i wycofuje opublikowany plik, więc link
   odpowiada tak jak dla feedu nigdy niewygenerowanego, dopóki cennik znów nie zacznie obowiązywać.
   Wycofanie nie jest błędem: nie wywołuje powiadomienia i niczego nie dostarcza.
10. **Oznacz produkty, które kupujący mogą zwracać.** `Migration20261016T082008CatalogOrderRules`
    dodaje każdemu produktowi flagę **Podlega zwrotowi**, wyłączoną: pozycja zamówienia złożonego po
    aktualizacji podlega zwrotowi tylko wtedy, gdy jej produkt podlegał zwrotowi w chwili złożenia
    zamówienia, a zwrot (`kind: 'return'`) obejmujący każdą inną pozycję jest odrzucany z kodem
    `422 RETURN_LINE_NOT_RETURNABLE`. Zamówienia złożone przed aktualizacją się nie zmieniają — ich
    pozycje nie mają zapisanej wartości i nadal podlegają zwrotowi — a reklamacje nigdy nie są
    ograniczane. Zaznacz produkty na liście produktów i użyj **Edycja masowa → Podlega zwrotowi →
    Tak — podlega zwrotowi**; flaga jednego produktu jest na karcie **Zasady zamawiania** w jego
    zakładce *Inventory*.

W dowolnym momencie:

11. **Nadaj `catalog:read` każdej roli, która ma `price_lists:write`.** Dodawanie linii produktów do
    cennika korzysta z przeglądarki produktów katalogu, którą chroni `catalog:read`; edytor ról w
    *Admin roles* (`/admin-roles`) pokazuje brak dla roli, która go nie ma, z dodaniem jednym
    kliknięciem. Oba kody uprawnień cenników się nie zmieniły; ich etykiety brzmią teraz *View price
    books and display modes* oraz *Edit price books, base prices and display modes*.
12. **W instancji z danymi sklepu demonstracyjnego** uruchom `pnpm run cli demo reset`, a potem
    `pnpm run cli demo seed`: konwersja usunęła dawne cenniki wersji demonstracyjnej, a ponowne
    wczytanie przywraca jej ceny bazowe i cenniki przykładów ze strony
    [Cenniki](./modules/price_lists.md).
13. **Zdecyduj, czy dodać `admin_feedback`.** Wydanie wprowadza nowy pakiet
    `@endora-commerce/mod-admin-feedback`, który pozwala administratorowi wysłać opinię twórcom
    Endora Commerce przez link *Wyślij opinię* na pasku bocznym panelu. Żaden moduł od niego nie
    zależy, więc aktualizacja go nie deklaruje; jak to zrobić, mówi sekcja [Dodawanie modułu, który
    jest nowy w wydaniu](#adding-a-new-module). Po zadeklarowaniu jest **włączony i wysyła dane do
    Endora** (`admin_feedback.relay_url`, domyślnie
    `https://commerce.endora.software/api/platform-feedback/`): każda wiadomość zawiera wpisany
    tekst, adres e-mail nadawcy i opcjonalny telefon, język i adres panelu, wydanie, na którym
    działa instancja, jej skonfigurowany publiczny adres API oraz imię i nazwisko i id
    administratora, który ją wysłał. Wyłącz moduł w **Ustawienia → Feedback**
    (`admin_feedback.module_enabled`) albo wyczyść adres przekaźnika, jeśli instancja nie może
    wysyłać danych do Endora. Instancja niczego nie zapisuje.
14. **Oznacz pola niestandardowe, według których listy w panelu mają filtrować.** Listy zamówień,
    zapytań ofertowych i szans sprzedaży oferują filtr dla każdego pola niestandardowego zamówienia,
    zapytania ofertowego albo szansy sprzedaży, które ma włączoną nową opcję *Używaj jako filtra
    listy*, a każde istniejące pole ma ją wyłączoną. Włącz ją w edytorze pola na `/custom-fields`,
    który teraz pozwala edytować istniejące pola.
15. **Podnieś `vite` i `nodemailer` we własnych manifestach.** Opcjonalny zakres peer powłoki
    panelu dla `vite` to teraz `^7.3.7`; instancja, której człon panelu wciąż rozwiązuje wcześniejszy
    `vite` 7, dostaje ostrzeżenie *unmet peer* ([Po zakończeniu](#po-zakończeniu)) — podnieś `vite`
    w `admin/package.json` do `^7.3.7`. `mod-email` i `mod-newsletter` nadal przyjmują każdy
    `nodemailer` 10, więc instancja zachowuje ten, który rozwiązała; platforma buduje się teraz z
    `^10.1.4` (10.2.1 w jej pliku blokady), który zaostrza parsowanie adresów, usuwa dane
    uwierzytelniające przy przekierowaniu do innego źródła i ogranicza pracę, jaką może wywołać jedna
    wiadomość. Podnieś `nodemailer` tam, gdzie instancja go deklaruje, do `^10.1.4`, żeby mieć te
    poprawki, a potem uruchom `pnpm install`.

#### Dla operatorów {#after-0-108-0-operators}

##### Ceny

- **Cenniki działają w nowym modelu.** Pozycja paska bocznego *Cenniki* otwiera listę cenników; pole
  *Default unit price* w edytorze produktu, kolumna *Price override* w tabeli wariantów i strefa
  *Linked price lists* produktu zniknęły, a ceny bazowe produktu są w jego zakładce *Pricing*.
  *Ustawienia cenowe* (⌘K / CTRL+K) zawierają tryby prezentacji, przełącznik pokazywania ceny
  katalogowej obok ceny kupującego (`pricing.show_list_price`, domyślnie wyłączony) i kolejność cen,
  tylko do odczytu.
- **Jak ustalana jest cena** — cena bazowa, cena katalogowa dla wszystkich w kanale, cena
  kontraktowa kupującego i cena promocyjna naliczana tylko wtedy, gdy jest niższa — opisuje strona
  [Cenniki](./modules/price_lists.md), z przykładami.
- **Zmiana ceny pojawia się na liście sortowanej według ceny w ciągu około pół sekundy** w
  pomiarach platformy; zmiana, która sięga całego katalogu — linia dla wszystkich produktów albo
  tylko dla wartości atrybutu, ponad 10 000 produktów naraz, zmiana kanału sprzedaży — trwa poniżej
  około półtorej minuty przy mniej więcej 200 grupach kupujących z własnymi cennikami (zmierzono
  85 s przy 202, na 50 000 produktów, wobec około 4,5 minuty przed zgłoszeniem #416). Ceny na
  kartach produktów nigdy się nie opóźniają.
- **Import produktów odrzuca plik z kolumną ceny** — `default_price`, `defaultPrice`, `price`,
  `price_override` albo `priceOverride` — z kodem `400 PRICE_SET_IN_PRICE_BOOKS` i niczego nie
  importuje. Ceny importuje się przez import CSV cenników albo konektorem PIM przez
  `priceBookWritePort`.
- **Zalogowany klient jest wyceniany według własnej grupy klientów**, gdy jego konto ma grupę inną
  niż jego organizacja — na listach, na stronie produktu, w wyszukiwaniu i podpowiedziach, w
  porównaniach, w koszyku i przy składaniu zamówienia. Koszyk pokazuje też cenę, jaką naliczy
  złożenie zamówienia: pozycja z zaakceptowanej oferty pokazuje cenę uzgodnioną przy uzgodnionej
  ilości, a pozycja, którą składanie zamówienia by odrzuciło, jest oznaczona jako niedostępna.
- **Ponowne zamówienie pomija pozycje, których nic już nie wycenia** dla kupującego albo które są
  sprzedawane tylko na zapytanie, i informuje o nich; wcześniej taka pozycja trafiała do koszyka w
  cenie ze starego zamówienia, a koszyk był potem odrzucany przy składaniu zamówienia.

##### Kwoty, VAT i faktury

- **VAT jest liczony w jeden sposób na każdym dokumencie**: dla każdej stawki od sumy kwot netto w
  tej stawce, z zaokrągleniem „połówkowym w górę” jeden raz, a kwota brutto to netto plus ten VAT
  (art. 106e ust. 1 pkt 13–14 ustawy o VAT). Te same kwoty pokazują checkout, zamówienie, otwarta
  przez nie płatność i proforma, faktura, korekta i zwrot. Koszyk z pozycjami w dwóch stawkach VAT
  może kosztować o grosz więcej lub mniej niż przed aktualizacją: 29,50 w stawce 23 % z 4,30 w
  stawce 5 % dawało 40,80 brutto, a daje 40,81 — tyle samo, ile mówi jego faktura. Kwota brutto
  pozycji w zamówieniu, jego potwierdzeniu, na fakturze i na ekranach zamówień to **własne
  zaokrąglenie pozycji** — 29,50 w stawce 23 % pokazuje 36,29 — podawane informacyjnie; VAT i sumy
  to kwoty według stawek, więc kwoty brutto pozycji dokumentu mogą sumować się do grosza więcej
  lub mniej niż jego suma.
- **Faktury wystawione przed aktualizacją dla zamówień czynnych podatników VAT zawyżały kwotę netto,
  VAT i brutto.** Przy wystawianiu kwota brutto każdej pozycji zamówienia była odczytywana jako jej
  kwota netto i opodatkowana ponownie: pozycja 100,00 netto w stawce 23 % trafiała na fakturę jako
  123,00 netto i 151,29 brutto. Aktualizacja zmienia sposób wystawiania faktur od teraz. **Nie
  poprawia faktur już wystawionych, a platforma nie wystawia do nich korekt**; zachowują kwoty, z
  którymi je wystawiono, a ich podsumowanie według stawek jest pokazywane tak, jak je wystawiono.
- **Zamówienie złożone przed aktualizacją zachowuje to, co naliczyło.** Jego zwroty oddają to, co
  zapisało i co zostało zapłacone. Faktura wystawiona do niego po aktualizacji liczy VAT według
  stawek i może być o grosz wyższa od zapłaconej kwoty — 40,81 dla zamówienia, które naliczyło
  40,80 — a jako zapłacone zapisuje tylko to, co zapłacono, więc grosz pokazuje jako należny
  (*Do zapłaty: 0,01*), a nie jako zapłacony.
- **Zwroty domyślnie oddają to, co zapłacono, łącznie ze wszystkich zwrotów zamówienia.** Każdy
  zwrot oddaje wartość wszystkiego, co dotąd zwrócono, pomniejszoną o to, co oddały wcześniejsze
  zwroty, więc żaden ciąg zwrotów nie odda więcej, niż naliczyło zamówienie, a zwrot całości oddaje
  dokładnie tyle: dwa zwroty po jednej z dwóch sztuk po 29,50 w stawce 23 % oddają 36,29, a potem
  36,28 (zapłacono 72,57), gdzie każdy oddawał 36,29. Reklamacja pozycji, której nie można zwrócić,
  liczy się do tej samej sumy, a rabat na całe zamówienie jest odejmowany od tego, co oddaje zwrot
  towaru — zamówienie naliczyło towar pomniejszony o rabat, więc zwrot całości oddaje tyle, nigdy
  pełnej ceny towaru. Korekta uznaje tak samo: VAT towaru tak, jak naliczyła go faktura, a rabat na
  osobnej pozycji, więc wszystkie korekty jednej faktury razem uznają dokładnie to, co naliczyła. Dla
  zamówienia złożonego przed aktualizacją zwrot oddaje to, co naliczyło zamówienie, a korekta uznaje
  dokładnie tyle.
- **Rozliczenie sprawdza korektę, zanim przesunie jakiekolwiek pieniądze.** Odmowa — ta sama pozycja
  zgłoszenia podana dwa razy, pozycja faktury, której korekta nie może dopasować, wyłączony moduł
  `invoices` — zostawia zgłoszenie nierozliczone, bez zwrotu i bez uznania. Rozliczenie zwraca
  wszystkie pozycje zgłoszenia: pozycja pominięta w żądaniu jest zwracana i uznawana w zapisanej
  zatwierdzonej kwocie, więc zwrot i korekta zawsze się zgadzają. Dwa zwroty jednego zamówienia są
  rozliczane jeden po drugim.
- **Zamówienie zwrócone w całości przed wystawieniem faktury nie jest fakturowane.** Wystawienie
  jego faktury VAT jest odrzucane — *Płatności za to zamówienie zostały w całości zwrócone przed
  wystawieniem faktury, więc nie ma sprzedaży do zafakturowania.* — i nie pobiera numeru, a
  automatyczne wystawianie po zmianie statusu zamówienia je pomija. Zamówienie zwrócone w części
  jest fakturowane, a jako zapłacone wykazuje tylko to, co zostało zatrzymane.
- **Kwota z więcej niż dwoma miejscami po przecinku jest odrzucana, a nie zaokrąglana** — koszt
  dostawy, dopłata do metody płatności, zatwierdzona kwota zwrotu, koszt zwrotu, limit kredytowy,
  wartość szansy sprzedaży oraz kwota stała, próg i minimalna wartość koszyka w promocji. Ekran
  odpowiada komunikatem *Kwota może mieć najwyżej dwa miejsca po przecinku.* Cena jednostkowa nie
  jest kwotą: zob. następną sekcję.

##### Ceny jednostkowe z czterema miejscami po przecinku

- **Ceny jednostkowe nie są już zaokrąglane do groszy w koszyku.** Cennik zawsze przechowywał
  cztery miejsca po przecinku, ale do tego wydania koszyk zaokrąglał cenę do dwóch, przyjmując ją:
  wkręt w cenie 0,0125 zł był liczony po 0,01 zł, więc 10 000 sztuk kosztowało 100,00 zł zamiast
  125,00 zł, a wkręt po 0,0150 zł był liczony po 0,02 zł — o jedną trzecią za drogo. Cena
  jednostkowa zachowuje teraz cztery miejsca, bez zaokrąglania, w pozycji koszyka, pozycji
  zamówienia, pozycjach zapytania ofertowego i pozycji faktury.
- **Zaokrąglana jest wartość pozycji.** Wartość netto pozycji to cena jednostkowa × ilość,
  zaokrąglona raz, połówkowo w górę, do grosza: 0,0125 × 10 000 = 125,00, a 0,0150 × 3 = 0,045,
  czyli 0,05. VAT pozostaje taki, jak opisano wyżej — dla każdej stawki od sumy wartości pozycji.
  Zwroty i korekty liczą się, jak dotąd, z tego, co zamówienie zapisało i pobrało.
- **Kolumny zostały poszerzone**: `cart_items.unit_price`, `recomputed_unit_price` i
  `agreed_unit_price`, `order_items.unit_price` oraz `quote_request_items.desired_unit_price`,
  `agreed_unit_price` i `reference_unit_price` mają teraz typ `numeric(14,4)`, jak cenniki i
  `invoice_lines.unit_net_price`. Poszerzenie jest bezstratne: żadna zapisana wartość się nie
  zmienia, a zamówienia złożone przed aktualizacją zachowują dwumiejscowe ceny, po których je
  złożono.
- **Cena jednostkowa pokazuje swoje znaczące miejsca, do czterech**: 0,0125 zł, 1,505 zł — oraz
  dwa miejsca, gdy trzecie i czwarte są zerami (1,50 zł). Wartości pozycji i sumy zawsze mają dwa
  miejsca. Dotyczy to panelu, storefrontu, kolumny *Cena netto* na fakturze PDF, oferty PDF i
  e-maili. Feed produktowy nadal publikuje dwa miejsca.
- **Uzgodnioną lub proponowaną cenę jednostkową w zapytaniu ofertowym można wpisać z czterema
  miejscami po przecinku**; piąte jest odrzucane komunikatem *Cena jednostkowa może mieć najwyżej
  cztery miejsca po przecinku.*
- **Pozycja koszyka dodana przed aktualizacją** ma dwumiejscową cenę. Jeśli cena produktu ma
  trzecie lub czwarte miejsce po przecinku, nie jest to już cena bieżąca i koszyk przelicza
  pozycję przed złożeniem zamówienia — np. po 0,0125 zamiast 0,01.

##### Minimalne ilości zamówienia i produkty podlegające zwrotowi

- **Produkt może mieć minimalną ilość zamówienia** (w sztukach, dla produktów prostych i
  konfigurowalnych), a jednostka opakowania — minimalną liczbę jednostek: karta **Zasady
  zamawiania** w zakładce *Inventory* produktu i kolumna **Minimum (w jednostkach)** jego jednostek
  opakowania. Istniejące produkty nie mają minimum, więc nic się nie zmienia, dopóki go nie
  ustawisz. Minimum jest oceniane na sumie produktu ze wszystkich pozycji i wariantów koszyka.
- **Gdzie jest egzekwowane.** Koszyk odrzuca dodanie albo zmianę, po której produkt byłby poniżej
  minimum, a przesłanie koszyka do akceptacji, finalizacja zamówienia, zakup jednym kliknięciem, ponowne
  zamówienie, *Utwórz zamówienie* w panelu i zewnętrzne API zamówień odrzucają koszyk poniżej
  minimum. Pozycja z zaakceptowanego zapytania ofertowego jest zwolniona przy uzgodnionej ilości,
  dopóki oferta jest ważna. Zapytanie ofertowe kupującego poniżej minimum jest odrzucane; to, które
  tworzy albo modyfikuje operator, zostaje zapisane, a pozycja dostaje znaczek *Poniżej minimum*.
  Import szybkiego zamówienia przez operatora oznacza takie wiersze jako ostrzeżenia, a import
  kupującego je odrzuca. Zakup jednym kliknięciem zamawia minimalną ilość produktu zamiast 1.
- **Zwroty uwzględniają flagę Podlega zwrotowi** (krok 10): zwrot pozycji, która nie podlegała
  zwrotowi w chwili zakupu, jest odrzucany; reklamacja takiej pozycji jest przyjmowana z
  zatwierdzoną kwotą zwrotu `0` wpisaną domyślnie, a sprawa oznacza ją jako *Bez prawa zwrotu przy
  zakupie*.
- **Limity.** *Utwórz zamówienie* w panelu, zewnętrzne API zamówień i budowanie szybkiego
  zamówienia przyjmują najwyżej 200 pozycji; `quick_order.import_max_rows` jest ograniczane do
  1–10 000 niezależnie od zapisanej wartości.

##### Grupy pozycji w zapytaniach ofertowych i zamówieniach

- **Pozycje zapytania ofertowego można układać w nazwane, uporządkowane grupy** w jego zakładce
  *Modify* i na ekranie tworzenia, z podsumowaniem każdej grupy; *Podziel pozycję* przenosi część
  ilości pozycji na nową pozycję, a jeden produkt może być na kilku pozycjach. Zamówienie złożone z
  zaakceptowanej oferty przejmuje jej grupy, a *Utwórz zamówienie* w panelu ma ten sam edytor. Grup
  zamówienia nie można zmienić po jego złożeniu. PDF oferty drukuje grupy jako sekcje, podobnie jak
  każdy szablon dokumentu, którego tabela pozycji nie ma wybranego grupowania, także szablony
  zapisane przed aktualizacją — jej domyślnym ustawieniem są teraz *Grupy z dokumentu*. Dokument
  bez grup drukuje się jak wcześniej; wybierz *Bez grupowania* w edytorze szablonu, aby tabela
  pozostała płaska niezależnie od dokumentu.

##### Pola niestandardowe

- **Filtry list** (krok 14) na listach zamówień, zapytań ofertowych i szans sprzedaży: zapisywane
  w adresie, w zapisanych widokach i — na liście zamówień — w eksporcie CSV.
- **Istniejące definicje można edytować** na `/custom-fields`: etykiety, *Wymagane*, *Używaj jako
  filtra listy* i opcje pola wyboru; klucz i typ wartości pozostają stałe.
- **Wartości mogą być przenoszone między rekordami.** Opcje *Przenoś wartość do: …* definicji
  przenoszą jej wartości z zapytania ofertowego do złożonego z niego zamówienia i do jego szansy
  sprzedaży, z zamówienia do jego szansy sprzedaży oraz z szansy sprzedaży do zapytania ofertowego
  albo zamówienia, które administrator z niej tworzy — tylko do pustych pól. Wartość, której nie da
  się przenieść, jest wymieniona w wewnętrznej notatce systemowej zamówienia albo w historii
  zapytania ofertowego. Żadna istniejąca definicja niczego nie przenosi.
- **Pola niestandardowe zapytań ofertowych podlegają modułowi `quote_requests`**: gdy jest
  wyłączony, nie są wyświetlane ani zapisywalne na `/custom-fields`, a wracają bez zmian razem z
  nim.
- **Historia zmian szansy sprzedaży pokazuje wartości pól niestandardowych tylko roli z
  uprawnieniem `custom_fields:read`.**

##### Szanse sprzedaży

- **Ekran szansy sprzedaży jest edytowany w miejscu** — tytuł, opis, przewidywana data
  zamknięcia, osoba kontaktowa, kanał sprzedaży i wartości typowane, każde tam, gdzie jest
  pokazywane — a opisy, notatki, wiadomości i opisy zdarzeń pisze się w edytorze tekstu
  sformatowanego. Odwołanie do zamówienia pokazuje jego stan, sumę, datę i klienta.

##### Zapytania ofertowe

- **Akcja *Przygotuj koszyk klienta*** zatwierdzonego zapytania ofertowego umieszcza jego pozycje
  w koszyku klienta, do którego należy, po uzgodnionych cenach, zastępując zawartość tego koszyka;
  klient kończy zamówienie przy finalizacji. Wcześniejszy przycisk *Place order* wylogowywał
  administratora.

##### Teksty produktów w storefroncie

- **Teksty produktu dla kanału sprzedaży trafiają do storefrontu.** Nazwa, opis, pola SEO i
  wartości atrybutów zapisane dla kanału sprzedaży w edytorze zakresu produktu są tym, co pokazuje
  strona produktu w storefroncie w tym kanale, a zapisana tam nazwa — tym, co pokazują karty list,
  wyniki wyszukiwania i podpowiedzi.

##### Opinie z panelu

- **`admin_feedback`** (krok 13) dodaje *Wyślij opinię* obok numeru wydania na pasku bocznym, dla
  każdego zalogowanego administratora, najwyżej pięć wiadomości na administratora w ciągu dziesięciu
  minut.

#### Dla klientów API i integratorów {#after-0-108-0-api}

##### Ceny

- **Dawne trasy cen w API administracyjnym zostały usunięte**: `/api/v1/admin/price-lists-engine/…`,
  `/api/v1/admin/pricing/rule-targets/…`, `/api/v1/admin/products/:id/price-lists` i
  `/api/v1/admin/products/:id/resolved-price`. Zastępuje je `/api/v1/admin/price-books/…`:
  `GET ?productId=` dla cenników produktu i `POST /api/v1/admin/price-books/resolve` dla wyliczonej
  ceny z wyjaśnieniem.
- **Zapis katalogu, który podaje cenę, jest odrzucany**: `POST`/`PATCH
  /api/v1/admin/catalog/products[/:id]` z `attributeValues.defaultPrice` albo
  `attributeValues.price` oraz zapis wariantu z `priceOverride` zwracają
  `400 PRICE_SET_IN_PRICE_BOOKS` i niczego nie zapisują. Ceny bazowe zapisuje się przez
  `PUT /api/v1/admin/price-books/base-prices/:productId`.
- **`GET /api/v1/storefront/products/:id/resolved-price` uczciwie opisuje produkt bez ceny**:
  `baseListId`, `basePrice` i `quantityBracket` mają wszystkie wartość `null`, podczas gdy wcześniej
  `baseListId` był pustym tekstem. Kwoty są tekstami dziesiętnymi
  (`{ "amount": "199.0000", "currency": "PLN" }`), tak jak trasa zawsze je wysyłała. Odpowiedź
  zawiera też `source` (który krok wycenił produkt), `compareAt` oraz — gdy sklep ją pokazuje —
  `listPrice`.
- **Kody błędów macierzy cen zniknęły** (`PRICE_MATRIX_ENTRY_NOT_FOUND`,
  `PRICE_MATRIX_ENTRY_OVERLAP`, `PRICE_MATRIX_ATTRIBUTE_NOT_ELIGIBLE`, `PRICE_MATRIX_ENTRY_LIMIT`);
  zastępują je kody cenników, `PRICE_BOOK_*` i `PRECEDENCE_CHANGE_UNAVAILABLE`.
- **Feed produktowy przypięty do cennika** publikuje tylko wtedy, gdy cennik jest *Aktywny* albo
  *Zaplanowany* w swoich datach, w kanale feedu i dla wszystkich. Generowanie feedu, którego cennik
  nie obowiązuje, kończy się nowym stanem `withdrawn` z `withdrawalReason` (powód; `null` w każdym
  innym generowaniu), czyści opublikowany plik, a publiczny URL odpowiada `404`; klient, który
  obsługuje wyczerpująco każdy stan generowania, ma jeden przypadek więcej. Kod błędu
  `price_list_unavailable`, którego nic nie zgłaszało, został usunięty. Feed w API administracyjnym (`GET /api/v1/admin/product-feeds`, `GET …/:id`)
  zawiera `pinnedPriceBookWarning`: powód, dla którego cennik nie jest publikowany, albo `null`.
- **`POST /api/v1/orders/:id/reorder`** zgłasza pozycję pominiętą, bo nic jej nie wycenia, z
  `reason: 'no_price'` w `unavailableItems`.

##### Kwoty i VAT

- **Wpisana kwota pieniężna z więcej niż dwoma miejscami po przecinku zwraca
  `400 AMOUNT_PRECISION_EXCEEDED`** (nowy kod) i nie jest zapisywana; wcześniej była zaokrąglana.
  Dotyczy to pól: `cost` metody dostawy, `additionalPrice` metody płatności, `approvedRefundAmount` rozliczenia,
  `returnCost` metody dostawy zwrotu, `amount` zwrotu zamówienia w panelu, `grantedAmount` limitu
  kredytowego, `manualValue` szansy sprzedaży, `amount`, `spendStep`, `minCartSubtotal` promocji i
  `value` promocji `amount_off`, a także `netTotal`, `taxTotal`, `grossTotal` i `paidTotal`
  dokumentu sprzedaży z integracji ERP. `details` wskazuje każde pole z problemem
  `AMOUNT_PRECISION_EXCEEDED`, a komunikat jest w języku czytelnika. Żądanie, które nie spełnia
  także innych warunków, zwraca `400 VALIDATION_FAILED` z tym samym problemem wśród szczegółów.
  Końcowe zera nie są znaczące (`"123.4500"` to 123,45); ciąg, który w ogóle nie jest liczbą
  dziesiętną, zwraca `400 VALIDATION_FAILED` z problemem formatu.
- **Cena jednostkowa ma do czterech miejsc po przecinku.** `desiredUnitPrice` i `agreedUnitPrice`
  pozycji zapytania ofertowego (`POST /api/v1/quote-requests`, trasy tworzenia i `PATCH` w panelu)
  przyjmują cztery miejsca; piąte zwraca `400 UNIT_PRICE_PRECISION_EXCEEDED` (nowy kod, *Cena
  jednostkowa może mieć najwyżej cztery miejsca po przecinku.*), a `details` wskazuje pole.
  Żądanie odrzucone jednocześnie za kwotę i za cenę jednostkową zwraca `400 VALIDATION_FAILED`.
  Odpowiedzi niosą czteromiejscową cenę jednostkową: liczby (`unitPrice` pozycji koszyka i
  zamówienia, `agreedUnitPrice`, `unitNetPrice` pozycji faktury) jako wartość — `0.0125` — a
  napisy dziesiętne z czterema miejscami — `unitPrice` podglądu zamówienia w panelu to `"0.0125"`
  lub `"29.4950"`, gdzie wcześniej było zaokrąglone do `"29.50"`; tak samo `previousUnitPrice` i
  `currentUnitPrice` w `details.lines` odpowiedzi `409 CART_PRICE_CHANGED`. **Wartość pozycji to
  `unitPrice × quantity`, zaokrąglona raz, połówkowo w górę, do dwóch miejsc**: licz ją w ten
  sposób, a nie z ceny jednostkowej zaokrąglonej do dwóch miejsc. Zamówienie złożone przed
  aktualizacją zachowuje dwumiejscowe ceny.
- **VAT jest liczony dla każdej stawki od sumy kwot netto w tej stawce**, z jednym zaokrągleniem
  „połówkowym w górę”: `taxTotal` i `total` zamówienia, podglądy w checkoucie i w panelu,
  `vatSummary`, `taxTotal` i `grossTotal` faktury oraz kwoty korekty. `lineTotal` pozycji
  zamówienia i `grossValue` pozycji faktury to własne zaokrąglenie pozycji,
  `round(net × (1 + rate))`, i mogą sumować się do grosza więcej lub mniej niż suma. Kształty się nie
  zmieniają. Zamówienie w dwóch stawkach może różnić się o grosz od tego samego koszyka sprzed
  aktualizacji.
- **`paidTotal` faktury to to, co zapłacono za zamówienie** — każda przechwycona płatność
  pomniejszona o to, co z niej zwrócono, albo zapisana suma zamówienia, gdy jest ono oznaczone jako
  opłacone bez przechwyconej płatności — nigdy własna kwota brutto faktury, więc `amountDue` może
  wynosić `0.01` dla zamówienia sprzed aktualizacji. Zamówienie zwrócone częściowo przed wystawieniem
  faktury dostaje fakturę, z zapłaconą kwotą równą temu, co zatrzymano.
- **Zamówienie zwrócone w całości przed wystawieniem faktury nie jest fakturowane.** Gdy zwroty jego
  płatności są równe temu, co pobrano, i pokrywają całą kwotę zamówienia, nie ma już sprzedaży do
  udokumentowania: wystawienie faktury VAT zwraca `422 INVOICE_ORDER_REFUNDED` (*Płatności za to
  zamówienie zostały w całości zwrócone przed wystawieniem faktury, więc nie ma sprzedaży do
  zafakturowania. Niczego nie wystawiono.*) i nie pobiera numeru, a automatyczne wystawianie po
  zmianie statusu zamówienia pomija je i zapisuje w logu
  `[invoices] the order was not auto-invoiced: its payments were refunded in full`.
- **Rozliczenie, które podaje tę samą pozycję zgłoszenia dwa razy, zwraca `400 VALIDATION_FAILED`**
  (problem `duplicate_line`) i niczego nie przesuwa; rozliczenie, którego korekta zostałaby
  odrzucona, jest odrzucane przed zwrotem.
- **`totalRefundAmount` rozliczenia obejmuje wszystkie pozycje zgłoszenia**, nie tylko te z
  `lines`: pozycja pominięta liczy się w zapisanej kwocie `approvedRefundAmount`, a korekta uznaje
  te same pozycje. Rozliczenia jednego zamówienia wykonują się jedno po drugim; rozliczenie, które
  czeka na inne dłużej niż 15 sekund, zwraca `409 VALIDATION_FAILED`
  (`details.code: settlement_in_progress`), niczego nie przesuwa i można je ponowić.
- **Korekta zamówienia z rabatem** uznaje towar według wartości z faktury, a rabat na ujemnej
  pozycji 0 %; anulowana korekta nie liczy się już do kolejnych.
- **Korekta odrzuca `total` wyższy od sumy jej pozycji** odpowiedzią `400 VALIDATION_FAILED`
  (`details.code: correction_total_exceeds_lines`), a korekty jednej faktury uznają narastająco:
  razem nigdy więcej, niż naliczyła.
- **Faktury wystawione przed aktualizacją się nie zmieniają.** Faktura wystawiona dla zamówienia
  czynnego podatnika VAT zawyża `netTotal`, `taxTotal` i `grossTotal` (netto każdej pozycji było
  kwotą brutto pozycji zamówienia); jej podsumowanie według stawek jest pokazywane tak, jak ją
  wystawiono.

##### Minimalne ilości zamówienia i produkty podlegające zwrotowi

- **Nowe odmowy.** `422 PRODUCT_BELOW_MINIMUM_QUANTITY` i
  `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` (`details.lines[]`) przy dodawaniu i zmianie pozycji
  koszyka, `POST /api/v1/cart/submit-for-approval`, składaniu zamówienia, w zewnętrznym API
  zamówień i przy zapisach zapytań ofertowych kupującego; `422 PACKAGING_UNIT_MISMATCH` dla pozycji
  zapytania ofertowego, której jednostka opakowania nie należy do produktu;
  `422 RETURN_LINE_NOT_RETURNABLE` z `POST /api/v1/returns` z `kind: 'return'`. Nazwa produktu w
  takiej odmowie jest w języku, w którym udzielana jest odpowiedź — według kolejności `q` w
  `Accept-Language`, a w przeciwnym razie w domyślnym języku kanału — podobnie jak nazwy pozycji w
  `GET /api/v1/cart`, które nie są już domyślnie po angielsku.
- **Limit 200 pozycji.** `POST /api/v1/admin/orders`, `POST /api/v1/admin/orders/preview`,
  `POST /api/v1/external/orders` i budowanie szybkiego zamówienia odrzucają ponad 200 pozycji z
  kodem `422 VALIDATION_FAILED`, `details: { code: 'too_many_items', maximum: 200 }`; w zewnętrznym
  API jest to sprawdzane, zanim wymagany jest nagłówek `Idempotency-Key`.
- **Nowe pola.** `minOrderQuantity` w podsumowaniach produktu, wyszukiwania i porównania;
  `minOrderUnits` w jednostkach opakowania; `minOrderQuantity` i `belowMinimum` w pozycjach
  koszyka; `belowMinimumLines[]` w `POST /api/v1/orders/preview-total`; `returnable` i
  `notReturnableReason` w pozycjach `GET /api/v1/orders/:orderId/returnable`, którego
  `eligible: false` z powodem `no_returnable_lines` nadal pozwala na reklamację. Zapis produktu w
  panelu przyjmuje `minOrderQuantity` i `returnable`.
- **`GET /api/v1/cart` odpowiada `5xx`**, gdy nie da się odczytać katalogu, zamiast koszyka bez
  oznaczeń minimum.

##### Grupy pozycji

- **Każda odpowiedź z zamówieniem i zapytaniem ofertowym** zawiera `itemGroups` oraz `groupId` i
  `position` każdej pozycji, a `items` są w kolejności wyświetlania — wcześniej odpowiedzi nie miały
  określonej kolejności. Panelowe `POST`/`PATCH` zapytania ofertowego i `POST /api/v1/admin/orders`
  przyjmują `groups` i `groupKey` pozycji. `POST /api/v1/admin/orders/preview` zwraca `taxRate`
  każdej wycenionej pozycji.

##### Pola niestandardowe

- **Filtry list.** Lista zamówień w panelu i jej eksport CSV, lista zapytań ofertowych i lista
  szans sprzedaży przyjmują `customFieldFilters` (JSON z kluczami pól niestandardowych); klucz,
  którego lista nie oferuje, jest odrzucany z kodem `400 CUSTOM_FIELD_FILTER_UNAVAILABLE`. Pola
  oferowane przez każdą listę są pod `GET /api/v1/admin/orders/custom-field-filters`,
  `GET /api/v1/admin/quote-requests/custom-field-filters` i
  `GET /api/v1/admin/crm/opportunities/custom-field-filters`. W
  `GET /api/v1/admin/crm/opportunities` bez `cardValues=true` odwołanie `custom:` w `fieldFilters`
  podlega teraz opcji filtra listy, a nie karcie tablicy.
- **Definicje.** Definicje mają `listFilter` i `carryTo`; trzy odmowy 409, które dzieliły kod
  `CUSTOM_FIELD_DEFINITION_INVALID`, mają teraz własne kody (`CUSTOM_FIELD_OPTION_IN_USE`,
  `CUSTOM_FIELD_VALUE_TYPE_LOCKED`, `CUSTOM_FIELD_STORED_VALUES_EXIST`), a `PATCH` opcji zmienia
  tylko podane w nim pola. Włączenie przenoszenia do pola, które nie może przyjąć wartości, jest
  odrzucane z kodem `422 CUSTOM_FIELD_CARRY_INCOMPATIBLE`.
- **Zapisy przenoszenia.** `GET /api/v1/admin/orders/:id/comments` zwraca dla każdego komentarza
  `systemNote` (`null` dla zwykłego); odczyt komentarzy przez klienta nigdy nie zawiera notatki
  systemowej. Historia zapytania ofertowego w panelu zyskuje wpis `custom_field_carry_skipped`.
  Historia szansy sprzedaży pomija `customFieldValues` dla wywołującego bez `custom_fields:read`.

##### Zapytania ofertowe

- **`POST /api/v1/admin/quote-requests/:id/prepare-customer-basket`** (`rfqs:handle`) przygotowuje
  koszyk klienta, do którego należy zatwierdzone zapytanie; panel nie wywołuje już klienckiej trasy
  `convert-to-order`.

##### Odczyty produktów w storefroncie

- **`GET /api/v1/catalog/products/:idOrSlug`, `GET /api/v1/catalog/products` oraz wyniki i
  podpowiedzi wyszukiwania** zwracają nadpisanie produktu dla kanału sprzedaży i języka żądania;
  produkt bez nadpisania odpowiada dokładnie tak jak wcześniej.

##### Opinie

- **`POST /api/v1/admin/feedback`**, gdy moduł `admin_feedback` jest obecny: każdy zalogowany
  administrator; `204`, gdy przekaźnik przyjmie wiadomość, `429 RATE_LIMITED`,
  `502 ADMIN_FEEDBACK_DELIVERY_FAILED` albo `503 ADMIN_FEEDBACK_NOT_CONFIGURED`, gdy adres
  przekaźnika jest pusty albo nie jest adresem `http(s)`.

#### Dla autorów modułów i modułów nakładkowych {#after-0-108-0-authors}

##### Ceny

- **`priceListAdminPort` został usunięty; zastępuje go `priceBookWritePort`** — ceny bazowe dla
  każdej waluty, wskazywane produktem i walutą zamiast id cennika, zapisywane jednym audytowanym
  poleceniem.
- **`@endora-commerce/contracts` nie zawiera już reguły stosowania ani dawnych kształtów cennika,
  przedziałów i macierzy**, `ListingPrice` traci wariant `source: 'product'`, a `PriceListRecord` /
  `PriceListReadPort` mają nowy kształt dla cenników. Każde usunięcie jest wymienione razem z
  zamiennikiem w dzienniku zmian pakietu.
- **Moduł nakładkowy, który dekoruje `pricingService`,** musi dekorować także zbiorcze punkty
  wejścia (`resolveLinePrices`, `resolveListingPrices`), a nie tylko pojedyncze wywołania; koszyk,
  kontrola przy składaniu zamówienia i ceny referencyjne zapytań wyceniają przez partię.
- **Moduł, którego zdarzenia decydują o cenie,** podbija `PricingGeneration` jak dotąd;
  `bump(change?)` przyjmuje teraz `SurfaceChange`, który mówi, co zmiana przesunęła, a podbicie bez
  niego sprawia, że powierzchnia cen przebudowuje każdy profil.
- **Własny port wyceny feedów** musi implementować `namedListPublishability` obok
  `namedListPrices`, która przyjmuje teraz `salesChannelId` feedu.

##### Arytmetyka kwot

- **`@endora-commerce/contracts` zawiera arytmetykę kwot platformy**: `money-decimal`
  (`roundHalfUp`, dokładne sumy i iloczyny, `vatByRate` — jedyna metoda VAT, dla każdej stawki od
  sumy kwot netto — oraz jej odwrotność `netForGrossAtRate`) i `money-input` (`twoDecimalAmount`,
  `twoDecimalAmountString`, `addAmountPrecisionIssue` i `ERROR_CODES.AMOUNT_PRECISION_EXCEEDED`).
  Moduł nakładkowy, który liczy kwotę z ceny, używa ich zamiast `Number#toFixed(2)` czy
  `Math.round(x * 100) / 100`, a nowe pole kwoty wpisywanej przez człowieka używa tego zawężenia.
- **Cena jednostkowa jest przenoszona z czterema miejscami, a zaokrąglana jest wartość pozycji**
  (decyzja właściciela z 25.10.2026). `@endora-commerce/contracts` dodaje `unitPriceHalfUp` (cena
  jednostkowa z czterema miejscami, tak jak zapisuje ją `numeric(14,4)`), `unitPriceFractionDigits`
  i `unitPriceDisplayText` (jedna reguła wyświetlania), `grossUnitPriceHalfUp`, a w `money-input`
  `fourDecimalUnitPrice`, `fourDecimalUnitPriceString`, `isUnitPricePrecisionIssue` i
  `ERROR_CODES.UNIT_PRICE_PRECISION_EXCEEDED`. Moduł nakładkowy, który zapisuje wyliczoną lub
  wpisaną cenę jednostkową, zachowuje ją przez `unitPriceHalfUp` — nigdy `roundAmountHalfUp`, który
  zaokrągla do dwóch miejsc — a pozycję liczy przez `lineAmountHalfUp(unit, quantity)`.
  `formatMoney` w `@endora-commerce/admin-kit/lib` przyjmuje `{ unitPrice: true }`, a wartość
  dokumentu rodzaju `money` — `unitPrice: true`, by pokazać cenę jednostkową według reguły.
- **`OrderReturnContext` zyskuje `vatMethod`, `productsPaidTotal` (zapisane netto + podatek −
  rabat) i `discountTotal`, a `OrderReturnContextLine` zyskuje `unitNetPrice` i `taxRate`**;
  `paidLineAmount` to suma pozycji zapisana w zamówieniu. Implementacja `OrderReturnContextPort` w
  module nakładkowym musi podawać te pola i czytać je z tego, co zamówienie zapisało, nigdy ich nie
  przeliczając.
- **`CorrectiveInvoicePort` zyskuje `validateCorrection(input)`**, które odrzuca to, co odrzuciłoby
  `createCorrection`, niczego nie zapisując, a `CorrectiveInvoiceLine` zyskuje opcjonalne pole
  `discount`; implementacja w module nakładkowym musi dostarczać tę metodę.
- **Dwie nowe kolumny dopuszczające `null` zapisują, według której metody powstał dokument**:
  `orders.vat_method` (`per_rate` od 0.108.0) i `invoices.vat_summary` (podsumowanie według stawek,
  z którym wystawiono fakturę lub korektę). `null` oznacza dokument sprzed aktualizacji; nic nie
  jest uzupełniane wstecz. Trzecia, `return_case_items.default_discount_amount` (domyślnie `0`),
  zapisuje rabat, który niesie zwrot.

##### Inne porty i kształty

- **`CatalogProductReadPort`** zyskuje `listPackagingUnitsByProductIds`, a jego rekordy —
  `minOrderQuantity`, `returnable` i `minOrderUnits`: typowana atrapa portu musi je dodać.
- **`CartWritePort.addItems`** dodaje pozycje partiami do 200 (`onBelowMinimum`,
  `replaceExisting`, `keepRepeatedLines`); nowy `OrderQuoteSourcePort` (`orderQuoteSourcePort`,
  właściciel `orders`) mówi, czy pozycje koszyka pochodzące z oferty zachowują zwolnienie.
- **Klucze odpowiedzi z wartością domyślną** (`itemGroups`, `groupId`, `position` oraz `groups` w
  danych dokumentu oferty) sprawiają, że wywnioskowane typy ich wymagają: kod budujący literał
  `QuoteRequest`, `QuoteRequestItem`, `Order`, `OrderItem` albo `QuoteRequestDocumentData` musi je
  teraz podać. `adminPatchQuoteRequestSchema` i `adminCreateQuoteRequestSchema` są obiektami
  z `.superRefine`, więc `.extend()` i `.omit()` nie są już na nich dostępne.
- **`CustomFieldDefinitionRecord`** wymaga `carryTo`, a `CustomFieldEntityTypeInfo` ma
  `carryTargets`; ręcznie budowana wartość ich potrzebuje. `customFieldListFilterPort` i
  `customFieldCarryPort` są nowe.
- **`request.responseLanguage()`** jest dostępne w każdym żądaniu kompozycji, która rejestruje
  kopertę błędów; ponowna rejestracja koperty z innym resolverem języka zgłasza teraz wyjątek.
- **Zapisane `grouping: null`** w tabeli pozycji szablonu dokumentu oznacza teraz *grupy z
  dokumentu* (wcześniej: bez grupowania); tabela, która ma pozostać płaska, zapisuje
  `{ by: 'none' }`.
- **Warstwa panelu `mod-crm`** ma opcjonalne zależności równorzędne `@tiptap/react` i
  `@tiptap/starter-kit` (`^3`), które aplikacja panelu już zawiera.

#### W istniejącym storefroncie {#after-0-108-0-storefront}

Trasy cen, które wywołuje storefront, zachowują swoje ścieżki, więc storefront utworzony we
wcześniejszym wydaniu nadal pokazuje ceny. Czego nie pokazuje, dopóki nie przeniesie się do niego
plików ze storefrontu wydania: własnej ceny wybranego wariantu na stronie produktu, ceny promocyjnej
pokazanej jako przekreślona cena katalogowa obok *Twojej ceny*, ceny kupującego jako ceny
porównawczej na kartach produktów i ceny katalogowej obok niższej ceny kupującego. Te pliki to
`app/(catalog)/p/[slug]/page.tsx`, `app/page.tsx`, `components/ProductCard.tsx`,
`components/PriceTag.tsx`, `components/VariantPicker.tsx`, `components/SearchAutocomplete.tsx`,
`components/pricing/BaseSalePriceBlock.tsx`, `components/pricing/PdpPriceToggle.tsx`,
`lib/api/pricing.ts` (gdzie `ResolvedPrice.baseListId` ma teraz typ `string | null`) i teksty cen w
`lib/i18n/messages.ts`. Selektor wariantów wcześniejszego storefrontu pokazywał *Price override*
wariantu; to pole nie jest już wysyłane, więc selektor nie pokazuje ceny wariantu, dopóki nie
przeniesie się `VariantPicker.tsx`.

Storefront wydania pokazuje też cenę jednostkową z jej znaczącymi miejscami, do czterech
(`0,0125 zł`) — karty i wiersze produktów, strona produktu, koszyk, strony zamówienia i zapytania
ofertowego — przez `formatMoney(…, { unitPrice: true })` i `grossUnitPriceFromNet` w
`lib/i18n/money.ts`, i pozwala wpisać propozycję ceny z czterema miejscami. Storefront utworzony
wcześniej pokazuje taką cenę zaokrągloną do dwóch miejsc, a koszyk nalicza cenę czteromiejscową:
przenieś `lib/i18n/money.ts`, `components/ProductCard.tsx`, `components/ProductRow.tsx`,
`components/PriceTag.tsx`, `components/VariantPicker.tsx`, `components/SearchAutocomplete.tsx`,
`components/pricing/BaseSalePriceBlock.tsx`, `components/CartLine.tsx`,
`components/orders/OrderItemRows.tsx`, `components/rfq/RfqDraftView.tsx`,
`app/(account)/quote-requests/[id]/page.tsx` i `lib/analytics/ecommerce.ts`.

Storefront wydania pokazuje też minimalne ilości zamówienia (strona produktu, karta, koszyk,
finalizacja zamówienia, szybkie zamówienie, szkic zapytania ofertowego, lista zakupów), to, czy
pozycja podlega zwrotowi, w formularzu zwrotu, oraz grupy pozycji oferty i zamówienia. Storefront
utworzony wcześniej tego nie robi: jego kupujący trafiają na odmowy serwera —
`422 PRODUCT_BELOW_MINIMUM_QUANTITY`, `422 RETURN_LINE_NOT_RETURNABLE` — z komunikatem serwera i
widzą pozycje zamówienia albo oferty bez grup, w kolejności wyświetlania. Zmiany są we wzorcowym
storefroncie między `v0.107.0` a `v0.108.0`: wymienia je `git diff v0.107.0 v0.108.0 -- storefront`
w repozytorium platformy.

Tę sekcję napisano 23, 24 i 25.10.2026 na podstawie gałęzi wydania zmiany cen
(`feat/160-pricing-model-v2`) i gałęzi `master` od `v0.107.0`, sprawdzając opisy zmian
(changesety) wydania z jego migracjami, manifestami, trasami i historią wzorcowego storefrontu. W chwili pisania żadna instancja nie została zaktualizowana
poleceniem `pnpm run upgrade 0.108.0`; kolejność kroków i zmiany w storefroncie nie były
wypróbowane.

### Po aktualizacji do wydania 0.109.0 {#after-0-109-0}

`pnpm run upgrade 0.109.0` przenosi pakiety wydania z `0.108.0` i wykonuje jego migracje —
dwadzieścia cztery dla modułów z wcześniejszych wydań (każda wykonuje się tam, gdzie jej moduł jest zadeklarowany), i sześć kolejnych dla dwóch nowych
modułów, `tasks` i `projects`, wykonywanych dopiero wtedy, gdy instancja je zadeklaruje. **Dwie
zmiany łamią zgodność zapisanych danych i wymagają twojej decyzji**: status produktu to `active` albo
`inactive`, statusu `draft` już nie ma, a archiwizacja jest osobną akcją
([Produkty](#after-0-109-0-product-status)); megamenu staje się paskiem nawigacji storefrontu, a
każda zapisana pozycja najwyższego poziomu — zakładką ([Pasek nawigacji](#after-0-109-0-megamenu)).
Blok *Slider obrazów* kreatora stron zostaje usunięty na rzecz *Karuzeli*
([Kreator stron](#after-0-109-0-page-builder)). Obok nich wydanie umieszcza język w adresie URL
storefrontu, nadaje danym produktu wartość per kanał sprzedaży i język, sprawia, że ważność oferty
wiąże składanie zamówienia, składa zamówienia przyjęte za klienta bez naruszania jego koszyka,
restartuje storefront, który przestał odpowiadać, przechowuje na serwerze preferencje panelu każdego
administratora, ukrywa plik biblioteki przed czytelnikiem, który nie może zobaczyć używających go
rekordów, i udostępnia teksty storefrontu dla kupujących po angielsku i po polsku. Poniższe kroki
mówią, co zrobić i w jakiej kolejności; każdy wpis po nich jest samodzielny, więc przeczytaj te, które
dotyczą używanych przez ciebie części platformy.

#### Co zrobić i w jakiej kolejności {#after-0-109-0-steps}

Przed aktualizacją:

1. **Zatrzymaj wszystkie procesy poprzedniego wydania przed migracją**, zarówno API, jak i workery.
   `Migration20261028T173317CoreSalesChannelsRetireIsPublic` usuwa kolumnę `sales_channels.is_public`,
   którą czyta poprzednie wydanie. Na bazie, na której platforma nigdy nie była uruchomiona, najpierw
   uruchom raz poprzednie wydanie — powód jest w [Kanałach sprzedaży](#after-0-109-0-channel-prices).
2. **Zanotuj strony CMS, które używają bloku *Slider obrazów*.** Blok zostaje usunięty: jego treść
   pozostaje zapisana, ale storefront nic dla niej nie renderuje i nic jej nie konwertuje
   ([Kreator stron](#after-0-109-0-page-builder)).

Sama aktualizacja:

3. **Uruchom `pnpm run upgrade 0.109.0`.** `setup` wykonuje migracje moduł po module, w kolejności
   zależności modułów, a migracje jednego modułu — w kolejności ich znaczników czasu. Według
   modułów:

   | Migracja | Moduł | Co robi |
   | --- | --- | --- |
   | `Migration20261028T173317CoreSalesChannelsRetireIsPublic` | `core` | Każdemu kanałowi z wyłączonym `is_public` nadaje własne `pricing.unauthenticated_display_mode = none`, a potem usuwa `sales_channels.is_public` — zob. [Kanały sprzedaży](#after-0-109-0-channel-prices) |
   | `Migration20261029T152922CoreSalesChannelsPrefixDefaultLanguage` | `core` | `sales_channels.prefix_default_language`, wyłączone dla każdego istniejącego kanału — zob. [język w adresie URL](#after-0-109-0-language-in-url) |
   | `Migration20261030T145645AdminActionsKeywordsKey` | `admin_actions` | `module_actions.keywords_key`, może być `null`, wypełniane przy następnej rekoncyliacji instalacji lub startu |
   | `Migration20261027T160234AdminUsersAdminUserPreferences` | `admin_users` | Tabela `admin_user_preferences` — zob. [Panel administracyjny](#after-0-109-0-admin) |
   | `Migration20261022T035133CatalogProductScopes` | `catalog` | Tabele `product_channel_scopes` i `product_channel_language_scopes`, puste |
   | `Migration20261022T054223CatalogProductUrlKeys` | `catalog` | Tabele `product_url_keys` i `product_url_redirects` |
   | `Migration20261025T222634CatalogProductStatusDropDraft` | `catalog` | Archiwizuje każdy produkt `inactive`, a potem zmienia każdy `draft` na `inactive` — zob. [Produkty](#after-0-109-0-product-status) |
   | `Migration20261026T033453CatalogProductMediaScopes` | `catalog` | `gallery_items.alt_text`, tabele `gallery_item_channel_hidden` i `gallery_item_channel_labels` |
   | `Migration20261026T084533CatalogAttachmentPackagingTranslations` | `catalog` | Nazwy i opisy załączników oraz jednostek opakowania per język, tabela `product_attachment_channel_hidden` |
   | `Migration20261025T215911SeoMetaOverrideChannelScope` | `seo` | `seo_meta_overrides.sales_channel_id`, może być `null`; `locale` może być `null`, wymagane jest jedno z dwóch |
   | `Migration20261022T163218CmsBrandTokens` | `cms` | Tabela `cms_brand_tokens`, pusta: każdy blok czyta domyślne tokeny, dopóki nie ustawisz własnych |
   | `Migration20261023T052237CmsPageTreeAndShare` | `cms` | `cms_pages.parent_page_id`, `breadcrumbs_visible` (`true`), `breadcrumbs_scheme` (`light`) i `share_image_asset_id` |
   | `Migration20261027T165458CmsPageParentPathInUrl` | `cms` | `cms_pages.parent_path_in_url`, `false` dla każdej strony, więc żaden adres URL się nie zmienia |
   | `Migration20261028T090524CmsPageBreadcrumbsOverlay` | `cms` | `cms_pages.breadcrumbs_overlay`, `false` |
   | `Migration20261029T131218CmsPageTranslations` | `cms` | `cms_pages.translations`, puste: każda strona czyta się jak wcześniej |
   | `Migration20261023T063013BlogPostMainImage` | `blog` | `blog_posts.main_image_asset_id`, może być `null` |
   | `Migration20261029T162855MegamenuNavigationBar` | `megamenu` | `presentation`, `alignment` i `audience` w `megamenu_items`; każda pozycja najwyższego poziomu staje się zakładką `mega` wyrównaną do początku, dla wszystkich — zob. [Pasek nawigacji](#after-0-109-0-megamenu) |
   | `Migration20261029T190956MegamenuTabClickNavigates` | `megamenu` | `megamenu_items.click_navigates`, `false` |
   | `Migration20261027T020030CrmOpportunityReferenceDocuments` | `crm` | Dopuszcza odwołania do zapytań ofertowych i zadań |
   | `Migration20261028T143444CrmOpportunityReferenceKinds` | `crm` | Dopuszcza odwołania do szans sprzedaży i projektów |
   | `Migration20261102T121950CartsCartItemQuoteRequest` | `carts` | `cart_items.quote_request_id`, może być `null`, uzupełniane dla uzgodnionych pozycji koszyka napełnionego z oferty — zob. [Ważność oferty](#after-0-109-0-quote-validity) |
   | `Migration20261102T122014CartsCartStatusWorking` | `carts` | Dopuszcza status koszyka `working` — zob. [Koszyki robocze](#after-0-109-0-working-basket) |
   | `Migration20261025T145041ProductFeedsGoogleTemplatePackFields` | `product_feeds` | Trzy pola opakowania w zainstalowanym szablonie Google Merchant Center — zob. [Feedy produktowe](#after-0-109-0-feed-packs) |

   Zadeklarowanie `tasks` dodaje `Migration20261026T133731TasksInit` i
   `Migration20261028T140002TasksTaskManagement`; zadeklarowanie `projects` dodaje
   `Migration20261026T144350ProjectsInit`, `Migration20261026T231555ProjectsLinkOrganization`,
   `Migration20261027T172441ProjectsValueChanges` i `Migration20261028T143448ProjectsReferenceKinds`
   (krok 13). Wszystkie sześć tworzy wyłącznie własne tabele modułów i zapisuje ich domyślne
   statusy, priorytety i role.

Po aktualizacji, zanim instancja znów zacznie obsługiwać ruch:

4. **Uruchom jedno przeindeksowanie wyszukiwarki dla każdego kanału sprzedaży** (strona akcji
   masowych), aby indeks zawierał stan każdego produktu per kanał i per język
   ([Produkty](#after-0-109-0-product-status)).
5. **Przywróć produkty, które chcesz znów sprzedawać.** Każdy produkt, który był `inactive`, jest
   teraz zarchiwizowany, a ustawienie go jako `active` go nie przywraca. Otwórz **Zarchiwizowane
   produkty** (`/catalog/products/archived`), zaznacz je i wybierz **Przywróć**.
6. **Przenieś storefront.** Storefront utworzony we wcześniejszym wydaniu nadal działa z tym, ale nie
   pokazuje nowych zakładek paska nawigacji, adresów URL z prefiksem języka, dwujęzycznych tekstów,
   ostrzeżenia o ważności oferty przy zamówieniu ani formularza kontaktowego, i nie jest restartowany,
   gdy przestaje odpowiadać. Czego potrzebuje każda z tych rzeczy, mówią wpisy poniżej; najkrócej jest
   przenieść storefront wydania w całości — `git diff v0.108.0 v0.109.0 -- storefront` w repozytorium
   platformy wymienia każdą zmianę. Co najmniej skopiuj `scripts/supervise.mjs` i ostatni etap
   `Dockerfile` oraz ustaw `init: true` w usłudze storefrontu
   ([Nadzorca storefrontu](#after-0-109-0-storefront-supervisor)).
7. **Sprawdź `REVALIDATE_SECRET`**: musi mieć tę samą wartość w `.env` backendu i storefrontu. Przy
   różnych wartościach storefront odrzuca każdą rewalidację, więc strona w pamięci podręcznej — teraz
   także strona produktu — pozostaje nieaktualna do końca swojego okna czasowego; backend zapisuje
   odmowę w logu ([Rewalidacja pamięci podręcznej](#after-0-109-0-revalidation)).

Kiedy będzie ci wygodnie:

8. **Przejrzyj pasek nawigacji** w edytorze menu (*Megamenu*): każda zapisana pozycja najwyższego
   poziomu jest teraz zakładką *mega*, a nagłówek storefrontu z tego wydania nie dodaje już sam
   przycisków *Wszystkie kategorie* ani Szybkiego zamówienia — dodaj je jako zakładki, jeśli ich
   chcesz ([Pasek nawigacji](#after-0-109-0-megamenu)).
9. **Odbuduj strony z kroku 2** za pomocą *Karuzeli* z jednym obrazem karuzeli na slajd.
10. **W kanale, który miał wyłączoną flagę kanału publicznego, sprawdź, co widzą zalogowani
    kupujący**: widzą teraz ceny zgodnie ze swoim trybem wyświetlania
    ([Kanały sprzedaży](#after-0-109-0-channel-prices)).
11. **Dodaj główny skrypt `worker`**, jeśli uruchamiasz konsumentów kolejek w osobnym procesie
    ([Skrypt worker](#after-0-109-0-worker-script)).
12. **Ustaw nowe ustawienia, których potrzebujesz**: odbiorców *Formularza kontaktowego* per kanał
    sprzedaży (`cms.contact_form_recipients`, potrzebne, zanim blok *Formularz kontaktowy* cokolwiek
    wyśle), logo i profile społecznościowe sklepu (`shop.logo_asset_id`, `shop.social_profiles`,
    używane w danych strukturalnych storefrontu) oraz *Strefę czasową raportów*
    (`analytics.reporting_time_zone`, domyślnie `UTC`).
13. **Zdecyduj, czy dodać `tasks` i `projects`** ([Zadania i Projekty](#after-0-109-0-tasks-projects)).
14. **Sprawdź nowe zależności peer** ([Zależności](#after-0-109-0-dependencies)).

#### Feedy produktowe: cena poniżej jednego grosza jest publikowana jako opakowanie {#after-0-109-0-feed-packs}

- **Co się zmieniło.** Do tego wydania feed produktowy zaokrąglał każdą cenę do dwóch miejsc po
  przecinku, więc produkt w cenie 0,0125 PLN trafiał do pliku jako 0,01 PLN, podczas gdy strona
  produktu pokazywała 0,0125 zł — niezgodność ceny, za którą Google Merchant Center odrzuca
  produkty. Cena z więcej niż dwoma znaczącymi miejscami po przecinku jest teraz publikowana jako
  cena **opakowania** 10, 100, 1 000 albo 10 000 sztuk — najmniejszego, przy którym jest dokładna co
  do grosza: 0,0125 PLN trafia do pliku jako 100 sztuk za 1,25 PLN (1,54 PLN w feedzie brutto przy
  23 %). Wielkość opakowania trafia do pól opakowania szablonu. **Cena z dwoma miejscami po przecinku
  jest publikowana dokładnie tak jak wcześniej**, bajt w bajt.
- **Predefiniowany szablon Google Merchant Center dostaje trzy pola**, po `g:sale_price`:
  `g:multipack`, `g:unit_pricing_measure` i `g:unit_pricing_base_measure`. Na istniejącej instancji
  dodaje je do zainstalowanego szablonu migracja
  `Migration20261025T145041ProductFeedsGoogleTemplatePackFields`. Dla każdego produktu z ceną co do
  grosza są puste i pomijane w pliku.
- **Produkt, którego szablon nie potrafi opublikować jako opakowania, jest pomijany w feedzie**,
  podczas gdy wcześniej trafiał do niego z zaokrągloną ceną. Dotyczy to każdego takiego produktu w
  feedzie na szablonie Meta, Amazon, eBay albo Allegro oraz w feedzie na własnej kopii szablonu
  Google. Wynik generowania wymienia każdy z nich pod nowym powodem
  `sub_cent_price_without_pack_field`. Co zrobić: po aktualizacji otwórz ostatnie generowanie każdego
  feedu; jeśli ten powód się pojawia, a produkt powinien być w tym feedzie, dodaj do szablonu pole
  powiązane ze źródłem *Wielkość opakowania (ceny poniżej grosza)* — w kopii szablonu Google jako
  `g:multipack`, z `g:unit_pricing_measure` i `g:unit_pricing_base_measure` powiązanymi z dwoma
  źródłami *opakowania jako liczby sztuk*. Generowanie, które pomija więcej niż połowę pozycji,
  kończy się błędem `skip_threshold_exceeded` i dalej udostępnia poprzedni plik — który wciąż ma
  zaokrąglone ceny — więc nie zostawiaj takiego błędu bez reakcji.
- **Strona docelowa.** Strona produktu w storefroncie pokazuje cenę jednej sztuki. Zasady Google dla
  opakowań zbiorczych wymagają, by strona docelowa pokazywała cenę opakowania, więc obserwuj
  diagnostykę Merchant Center dla produktów publikowanych jako opakowania.
- **Dla klientów API i integratorów**: `feedFieldSourceKindSchema` dostaje `pack_quantity`,
  `pack_unit_pricing_measure` i `pack_unit_pricing_base_measure`, a `feedRunIssueReasonSchema` —
  `sub_cent_price_without_pack_field` i `sub_cent_price_beyond_pack_limit`. Klient, który sprawdza
  szablon, wyeksportowany dokument szablonu albo problemy generowania względem zamkniętej listy, musi
  je przyjmować.
- **Dla autorów modułów nakładkowych**: `FeedItemPrice` dostaje `taxRatePercent: number | null`, a
  `ResolveFeedItemInput` — opcjonalne `templateFields`. Moduł nakładkowy, który zastępuje resolver pól
  pozycji, dostaje oba i publikuje to, co sam zapisze: aby opublikować cenę poniżej grosza jako
  opakowanie, stosuje tę samą regułę, z `feedPackQuantity` z `services/feed-pack.ts`.

#### Oferty: rabat poniżej jednego grosza jest drukowany jako „—” {#after-0-109-0-quote-discount}

- **W PDF-ie oferty** i w podglądzie edytora szablonów dokumentów rabat pozycji albo suma rabatów,
  które są rzeczywiste, ale zaokrąglają się do 0,00 — na przykład 0,0001 PLN na sztuce przy trzech
  sztukach — są drukowane jako „—” zamiast „0,00 zł”, które czytało się jako „brak rabatu”. Sama
  kwota się nie zmienia, więc na dokumencie nadal wartość katalogowa − rabat = netto. Nic nie trzeba
  robić.
- **Na ekranie zapytania ofertowego w panelu administracyjnym** kolumna *Różnica* pokazuje różnicę
  cen jednostkowych z jej znaczącymi miejscami, do czterech — −0,0001 PLN — zamiast zaokrąglać ją do
  0,00.
- **Dla autorów modułów i modułów nakładkowych**: wartość dokumentu rodzaju `money` może mieć
  `belowMinorUnit: true`. `formatDocumentValue` drukuje ją jako „—”, a `sumDocumentValues` zachowuje
  ten znacznik, gdy suma nadal wynosi zero; własny blok, który formatuje wartości inaczej, powinien
  robić to samo.

#### Faktury, płatności i sumy zamówień: zasady kwot ze zgłoszenia #428 {#after-0-109-0-money}

**Dla operatorów.**

- **Faktura uwzględnia każdy zwrot wykonany przed jej wystawieniem** (zgłoszenie #428). Do tego
  wydania faktura VAT odejmowała od zapłaconej kwoty tylko zwroty zgłoszone przez bramkę płatności.
  Teraz odejmuje także zwrot towaru rozliczony przelewem, dla zamówienia nieopłaconego przez bramkę,
  oraz zwrot rozliczony uznaniem limitu kredytowego; zamówienie, które operator oznaczył jako
  zwrócone, liczy się jako zwrócone w całości — bez pobranej płatności, a także z pobraną płatnością
  zwróconą ręcznie (na przykład po anomalii zwrotu, niżej), nigdy nie dodając oznaczenia do zwrotu
  przez bramkę, który już zapisano. Zamówienie zwrócone w ten
  sposób w całości przed wystawieniem faktury **nie jest już fakturowane** — wystawienie zwraca
  `422 INVOICE_ORDER_REFUNDED`, a automatyczne wystawianie je pomija i zapisuje powód w logu — a
  zwrócone częściowo jest fakturowane tylko z zatrzymaną kwotą jako zapłaconą. Faktury wystawione
  przed aktualizacją się nie zmieniają. Gdy moduł `returns` jest wyłączony, odejmowane są tylko
  zwroty z bramki.
- **Faktura nigdy nie pokazuje ujemnej kwoty do zapłaty** (zgłoszenie #428). Gdy zapłacono więcej niż
  kwota brutto faktury, do zapłaty jest 0, a różnica jest pokazana jako **nadpłata** — wiersz na
  ekranie faktury i linia *Nadpłata* na PDF. Szablon faktury edytowany przed aktualizacją też
  drukuje tę linię, z etykietą *Nadpłata*; etykietę i przełącznik ukrywający linię ma blok
  podsumowania w edytorze szablonów. Korekta, której kwota brutto jest ujemna, pokazuje teraz 0 do
  zapłaty, a kwotę do zwrotu jako nadpłatę.
- **Minimalna wartość zamówienia ma najwyżej dwa miejsca po przecinku** (zgłoszenie #428). Zapisanie
  `orders.min_order_value` z większą liczbą miejsc jest odrzucane z `400 AMOUNT_PRECISION_EXCEEDED`,
  jak każda inna wpisywana kwota; zapisana już wartość jest odczytywana jak dotąd. Nic nie trzeba
  robić, chyba że jakiś skrypt zapisuje to ustawienie z większą liczbą miejsc.
- **Kwota zwrotu z bramki z więcej niż dwoma miejscami po przecinku jest odrzucana, a nie
  zaokrąglana** (zgłoszenie #428). Płatność zachowuje zwróconą kwotę i status, odmowa trafia do logu
  z płatnością, zamówieniem, zgłoszoną kwotą i identyfikatorem zwrotu w bramce, a historia płatności
  zawiera `providerDetails.refundAnomaly`. Webhook bramki i tak zostaje potwierdzony, więc nie jest
  wysyłany ponownie: sprawdź taki zwrot w bramce i rozlicz go ręcznie.
- **Podsumowanie grupy pozycji zamówienia liczy VAT tą samą metodą co zamówienie** (zgłoszenie
  #428). Podsumowania grup na ekranie zamówienia w panelu brały kwotę brutto złożonego zamówienia
  jako sumę wartości pozycji, z których każda jest zaokrąglona osobno, co mogło różnić się o grosz
  od VAT liczonego według stawek, który zamówienie naliczyło. Teraz biorą VAT według stawek od sumy
  kwot netto grupy; wartości pozycji pozostają takie jak dotąd.

**Dla klientów API i integratorów.**

- **Faktura zawiera `overpayment`, a `amountDue` nigdy nie jest ujemne** (zgłoszenie #428): w
  `GET /api/v1/admin/invoices/:id` i każdej odpowiedzi ze szczegółami faktury `amountDue` to
  `max(0, grossTotal − paidTotal)`, a nowe pole `overpayment` to `max(0, paidTotal − grossTotal)`.
  Klient, który odczytywał ujemne `amountDue` jako nadpłatę, odczytuje teraz `overpayment`. Pole
  scalające szablonu `{{var invoice.overpayment}}` jest nowe, obok `{{var invoice.amountDue}}`.
- **`paidTotal` faktury wystawionej po aktualizacji odejmuje zwroty wykonane poza `payments`**, a
  `POST /api/v1/admin/orders/:orderId/invoices` zwraca `422 INVOICE_ORDER_REFUNDED` dla zamówienia
  zwróconego w ten sposób w całości — zob. punkt dla operatorów powyżej.
- **Moduł bramki wywołujący `receivePaymentPort.reflectRefund` z więcej niż dwoma miejscami po
  przecinku** dostaje `{ paymentId, changed: false }` i nic nie zostaje zapisane, podczas gdy
  wcześniej kwota była zaokrąglana połówkowo w górę. Podawaj kwotę z bramki w jednostkach głównych,
  z najwyżej dwoma miejscami po przecinku.

**W istniejącym storefroncie.**

Storefront z tego wydania bierze podsumowanie grupy pozycji na stronie zamówienia z VAT według
stawek od kwot netto grupy (`orderSectionTotals` w `components/line-groups/GroupedLineRows.tsx`,
wywoływane przez `components/orders/OrderItemRows.tsx`), podczas gdy wcześniejszy storefront sumuje
wartości pozycji i może pokazać podsumowanie różniące się o grosz od VAT zamówienia. Przenieś te
dwa pliki, aby to wyrównać; bez nich nic się nie psuje.

Ten wpis został napisany 2026-10-25 na podstawie `master` w `9e43c3412` i gałęzi zgłoszenia #428
(`fix/428-money-followups`). W chwili jej pisania żadna instancja nie była zaktualizowana do
0.109.0.

#### Kanały sprzedaży: flaga kanału publicznego zastąpiona trybami wyświetlania {#after-0-109-0-channel-prices}

**Dla operatorów.**

- **Co się zmieniło** (zgłoszenie #492). Kanał sprzedaży miał własną flagę widoczności cen
  (`is_public`, nigdy niepokazywaną w panelu). Gdy była wyłączona — a tak było w każdym kanale
  utworzonym w panelu, przez uzgadnianie kanału domyślnego przy starcie i w demonstracyjnym
  *PL B2B VIP* — kanał nie wysyłał ceny **nikomu**, także zalogowanym kupującym. Flaga zniknęła. O
  tym, czy oglądający widzi cenę, decydują wyłącznie tryby wyświetlania: *Ustawienia cenowe* dla
  wszystkich kanałów, ekran *Ustawienia* dla jednego kanału oraz nadpisania organizacji, kategorii i
  produktu.
- **Co robi migracja.** `Migration20261028T173317CoreSalesChannelsRetireIsPublic` nadaje każdemu
  kanałowi, który miał flagę wyłączoną, `pricing.unauthenticated_display_mode = none` jako własną
  wartość tego kanału, więc jego niezalogowani odwiedzający nadal nie widzą cen, a następnie usuwa
  kolumnę. Kanał, który miał już własną wartość tego ustawienia, zachowuje ją.
- **Co zobaczysz.** W kanale, który miał flagę wyłączoną, **zalogowani kupujący widzą teraz ceny**
  zgodnie ze swoim trybem wyświetlania i mogą sortować oraz filtrować po cenie. Jeśli nie tego
  chcesz w danym kanale, ustaw jego *Default price display mode* (`pricing.default_display_mode`)
  na *Żaden* na ekranie *Ustawienia* dla tego kanału albo ustaw nadpisanie dla właściwych
  organizacji. Nadpisanie trybu dla produktu lub kategorii dotyczy także niezalogowanych
  odwiedzających, tak jak dotąd, więc produkt nadpisany na *Tylko brutto* pokazuje w takim kanale
  cenę gościom.
- **Przed migracją** zatrzymaj procesy poprzedniego wydania: kolumna, którą czytają, jest usuwana.
  Migracja odmawia bazie, która ma kanał z wyłączoną flagą, ale nie ma zarejestrowanego ustawienia
  `pricing.unauthenticated_display_mode` (platforma nigdy na niej nie wystartowała); uruchom raz
  poprzednie wydanie, aby ustawienia zostały zarejestrowane, i ponów migrację.

**Dla klientów API i autorów modułów.** Żadna odpowiedź HTTP nie zawierała flagi, więc żadna nie
zmienia kształtu; oglądający, którego tryb wyświetlania to `none`, dostaje odpowiedź opisaną w
dokumentacji modułu `price_lists` (`resolvedPrice.displayMode: 'none'` i brak kwoty, gdzie taki
kanał odpowiadał wcześniej `resolvedPrice: null`). W kodzie usunięto `SalesChannel.isPublic`,
`CachedChannel.isPublic`, `ResolvedSearchChannel.isPublic` i `CatalogResolvedChannel.isPublic` —
usuń je z obiektów, które budujesz — a klucz pamięci podręcznej kanałów zmienia się na
`sales-channels:v4:`.

Ten wpis został napisany 2026-10-28 na gałęzi zgłoszenia #492 (`fix/492-retire-ispublic`).

#### Produkty: dwa statusy, Archiwizuj i Przywróć oraz dane per kanał i język {#after-0-109-0-product-status}

To wydanie nadaje statusowi produktu, oknu publikacji, odbiorcom, kluczowi URL, tekstom SEO, galerii,
załącznikom, nazwom jednostek opakowania i zasadom zamawiania wartość per kanał sprzedaży i per język
oraz zmienia model statusu produktu. **Zmiana statusu jest niezgodna wstecz**; reszta tylko dodaje
nowe możliwości.

**Dla operatorów.**

- **Status produktu to `active` albo `inactive`; `draft` znika.** Migracja wydania zamienia każdy
  produkt `draft` i każde nadpisanie `draft` w kanale lub parze kanał × język na `inactive`, niczego
  nie archiwizując. Nowe i zduplikowane produkty zaczynają jako `inactive`.
- **`inactive` już nie archiwizuje.** Wyłącza produkt tam, gdzie jest ustawiony — produkt nie jest
  wyświetlany na liście, wyszukiwany ani zamawiany, a jego strona odpowiada jak dla produktu, który
  nie istnieje — i nic więcej. Archiwizacja to osobna akcja, **Archiwizuj** / **Przywróć**, w
  edytorze produktu, zbiorczo na liście produktów i z asystenta AI panelu, za uprawnieniem
  `catalog:write`.
- **Każdy produkt, który w chwili aktualizacji jest `inactive`, pozostaje zarchiwizowany i wymaga
  jawnego Przywróć.** Do tego wydania produkt archiwizowało się, ustawiając go jako `inactive`, więc
  migracja zostawia takie produkty zarchiwizowane (z ich czasem archiwizacji albo, gdy go nie miały,
  z czasem ostatniej zmiany). Ustawienie `active` **nie** przywraca produktu: otwórz kartę
  **Zarchiwizowane** listy produktów (`/catalog/products/archived` albo **Zarchiwizowane produkty**
  w palecie poleceń), zaznacz produkty, które mają wrócić do sprzedaży, i wybierz **Przywróć**.
- **Zarchiwizowany produkt odpowiada „usunięty” (`410`) tylko kupującemu, który w przeciwnym razie
  mógłby go zobaczyć** — w jego kanale, języku i grupie odbiorców; wszyscy inni dostają `404`
  produktu nieistniejącego. Zarchiwizowanego produktu nie da się już dodać do koszyka ani umieścić
  w zapytaniu ofertowym.
- **Zapisany widok listy produktów, który używał statusu Draft**, otwiera się na karcie
  **Wszystkie**, z informacją o tym.
- **Po wdrożeniu na istniejącą bazę danych uruchom jedno przeindeksowanie wyszukiwarki na każdy
  kanał sprzedaży** (strona akcji zbiorczych), aby indeks znał stan każdego produktu per kanał i
  per język.

**Dla klientów API i integratorów.**

- `status` przyjmuje tylko `active` albo `inactive`. `draft` i dawny alias zapisu `archived` są
  odrzucane z `400 VALIDATION_FAILED` — w `POST` / `PATCH /api/v1/admin/catalog/products`, w
  aktualizacji zbiorczej, w `POST …/products/resolve-ids`, w zapisie kluczem API
  `PUT /api/v1/catalog/products/by-sku/:sku` i w imporcie katalogu. Wyślij `inactive` tam, gdzie
  wysyłano `draft`; aby zarchiwizować, wywołaj `POST /api/v1/admin/catalog/products/:id/archive`
  (`…/restore`, aby przywrócić) albo aktualizację zbiorczą z `fields: { archived: true }` (`false`
  przywraca) jako jedynym polem.
- **Lista produktów w panelu:** `counts.archived` zastępuje `counts.draft` (`counts` to
  `{ all, active, inactive, archived }`), a `archived=only` — filtr `status=archived`
  (`archived=exclude|include|only`, domyślnie `exclude`; `includeArchived=1` nadal oznacza
  `include`).
- **`product.archived.v1`** oznacza „zarchiwizowany akcją Archiwizuj”, a nie „status zmieniony na
  `inactive`”; Przywróć wysyła `product.updated.v1` z `changedFields: ['archivedAt']`.
- **Zapytania ofertowe** odrzucają zarchiwizowany produkt: utworzenie i edycja przez operatora
  odpowiadają `409 PRODUCT_ARCHIVED` z `details.productIds`, drogi klienta — `404` produktu
  nieistniejącego.
- Strony modułów Catalog i Quote requests opisują resztę — wartości per kanał i per język, klucze URL
  i przekierowania oraz `404 PRODUCT_NOT_FOUND` zewnętrznego przyjmowania zamówień dla produktu,
  którego organizacja klucza nie widzi w jego kanale.

**Dla autorów modułów i modułów nakładkowych.**

- **`productStatusSchema`** to `active | inactive`; `coerceProductStatusWrite` i
  `productStatusWriteSchema` zostały usunięte — używaj `productStatusSchema`.
- **`CatalogGalleryPort.listForProducts(productIds, channelId)`** i
  **`CatalogGalleryPort.baseImageUrls(productIds, channelId)`** przyjmują wymagany `channelId`
  (`string | null`): przekaż kanał sprzedaży, który obsługujesz, albo `null`, aby dostać dotychczasową,
  globalną odpowiedź. Moduł nakładkowy implementujący port pomija elementy ukryte w tym kanale.
- **`CatalogBulkImportPort`** ma nową wymaganą metodę `exportScopedStatuses()`.
- **`ProductDetail`** ma wymagane pole `paths` (`productPagePathsSchema`): literał, który budujesz,
  musi je zawierać.
- **`seoMetaOverrideSchema.locale`** i **`cartViewLineSchema.productSlug`** mogą mieć wartość `null`.
- **Nowa strefa panelu, `product.editor.seo.after`**, na końcu karty SEO edytora produktu. Jej
  właściwości to `ProductEditorZoneProps` (`productId`). Link modułu `seo` do edytora metatagów jest
  wkładem do tej strefy, więc moduł Catalog nie wymienia już `seo`:

  ```ts
  import { zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';

  export const contributions: AdminContributions = {
    zones: [
      zoneComponent('product.editor.seo.after', () => import('./zones/ProductSeoNote.js'), {
        requiredPermission: 'catalog:read',
      }),
    ],
  };
  ```

  Wkład znika razem ze swoim modułem, a wkład, który zawiedzie, nie psuje całej karty.

**W istniejącym storefroncie.** Storefront z tego wydania buduje kanoniczny link strony produktu i
linki do wersji językowych z pola `paths` odpowiedzi, a na stronie produktu parametr `?lang=` z
linku ma pierwszeństwo przed ciasteczkiem języka. Przenieś storefront z tego wydania, aby linki strony
produktu korzystały z kluczy URL per język.

Ten wpis został napisany 2026-10-27 na podstawie gałęzi specyfikacji `163-product-data-scopes`
(`feat/163-product-data-scopes`).

#### Sklep: język jest częścią adresu URL {#after-0-109-0-language-in-url}

- **Co się zmieniło.** Adres strony sklepu wskazuje teraz jej język pierwszym segmentem
  ścieżki — `/pl/p/wiertarka`, `/en/p/drill` — więc jeden adres oznacza jeden język dla każdego
  odwiedzającego i każdej wyszukiwarki. Każdy język kanału dostaje wyliczony prefiks; ustawienie
  kanału sprzedaży **Prefiks języka domyślnego w adresach URL** decyduje, czy język domyślny też
  ma prefiks.
- **Istniejące kanały zachowują swoje adresy.** Migracja aktualizacji
  (`Migration20261029T152922CoreSalesChannelsPrefixDefaultLanguage`) ustawia to ustawienie na
  **wyłączone** w każdym kanale istniejącym w chwili jej uruchomienia: adresy języka domyślnego
  pozostają bez prefiksu (`/p/wiertarka`). Kanały utworzone później startują z **włączonym**.
- **Pozostałe języki i tak dostają prefiksy.** Link do produktu w języku innym niż domyślny miał
  postać `/p/<klucz>?lang=<język>`; teraz odpowiada trwałym przekierowaniem (308) na
  `/<prefiks>/p/<klucz>`. Mapy witryny, feedy produktowe, linki kanoniczne i `hreflang` oraz
  e-maile używają adresów z prefiksem.
- **Aby wprowadzić prefiks także dla języka domyślnego**, otwórz *Kanały sprzedaży*, edytuj kanał
  i włącz **Prefiks języka domyślnego w adresach URL**. Wszystkie adresy języka domyślnego
  przechodzą wtedy pod jego prefiks; adres bez prefiksu jest przekierowywany (307) do języka
  wskazanego przez `?lang=`, ciasteczko `lang` lub języki przeglądarki. Nic zaindeksowanego ani
  zapisanego w zakładkach nie przestaje działać. Przeglądarki mogą pamiętać zapisane trwałe
  przekierowanie do godziny po zmianie ustawienia.
- **Strony CMS.** Nie można już zapisać strony, której slug zaczyna się od prefiksu języka kanału
  (`en`, `pl/…`). Istniejąca jest oznaczona na liście stron CMS jako zasłonięta prefiksem języka:
  zmień jej slug.
- **Kod zewnętrzny** wywołujący `productPath` z `@endora-commerce/contracts` musi przekazać fakty
  URL kanału: `productPath({ key, languageCode, channel })` zastępuje
  `productPath({ key, languageCode, channelDefaultLanguage })`.

#### Sklep: katalog komunikatów podzielony na przestrzenie nazw {#after-0-109-0-message-namespaces}

- **Co się zmieniło.** Katalog komunikatów storefrontu, `lib/i18n/messages.ts`, był jednym plikiem:
  unia `MessageKey` oraz bloki `en-US` i `pl-PL`. Jego nagłówek zachęcał motyw do zastąpienia pliku
  albo rozszerzenia rekordu. Bloki znajdują się teraz w plikach przestrzeni nazw w
  `lib/i18n/messages/`: `core.ts` zawiera każdy klucz starego pliku, w tym samym brzmieniu, a
  `commerce.ts`, `account.ts`, `auth.ts`, `chrome.ts` i `content.ts` — teksty, które storefront
  pokazywał tylko w jednym języku, a teraz pokazuje w obu. Każda przestrzeń nazw jest zapisana za
  pomocą `defineMessages` z `messages/define.ts`, które już przy sprawdzaniu typów odrzuca blok
  polski bez klucza z bloku angielskiego albo z kluczem, którego angielski nie ma. `messages.ts` je
  składa: `MessageKey` jest wyprowadzany z kluczy przestrzeni nazw, a `MESSAGES`, `tForLocale`,
  `CATALOGUE_LOCALES` i `SupportedLocale` zachowują swój kształt. Nowa funkcja pomocnicza,
  `lib/i18n/format.ts`, wypełnia symbole zastępcze `{name}` w komunikacie.
- **Komponenty dostają język.** Komponenty, które wyświetlały tekst tylko po angielsku albo tylko
  po polsku, czytają teraz swoje słowa z katalogu, a komponent kliencki dostaje język strony jako
  właściwość `locale` od komponentu serwerowego, który go renderuje — na przykład
  `components/contact/ContactForm.tsx`. Własna strona, która renderuje taki komponent, przekazuje
  mu `locale` z `getServerContext()`.
- **Jeśli Twój storefront nie zmieniał `lib/i18n/messages.ts`**, przenieś razem
  `lib/i18n/messages.ts`, cały katalog `lib/i18n/messages/` i `lib/i18n/format.ts`, wraz z
  komponentami.
- **Jeśli zmieniono brzmienie w `lib/i18n/messages.ts`**, przenieś pliki, a następnie wprowadź tę
  samą zmianę tam, gdzie klucz jest teraz zadeklarowany: `git grep "'<key>'" lib/i18n/messages/`
  wskaże plik — `core.ts` dla każdego klucza ze starego pliku. Prowadź listę tych zmian: to zmiany
  w plikach wydania i trzeba je powtórzyć po każdej aktualizacji.
- **Jeśli dodano własne klucze**, nie dopisuj ich do `core.ts`. Umieść je we własnym pliku
  przestrzeni nazw — na przykład `lib/i18n/messages/theme.ts`, zapisanym za pomocą
  `defineMessages({ 'en-US': {…}, 'pl-PL': {…} })` jak pozostałe — i dodaj go do
  `MESSAGE_NAMESPACES` w `lib/i18n/messages.ts`. Klucz może być zadeklarowany tylko w jednej
  przestrzeni nazw: druga deklaracja po cichu zastąpiłaby pierwszą.
- **Jeśli `lib/i18n/messages.ts` zastąpiono własnym katalogiem**, komponenty wydania używają
  kluczy, których Twój plik nie ma, więc storefront przestaje przechodzić sprawdzanie typów.
  Przenieś katalog wydania i przenieś do niego swoje brzmienia jak wyżej, zamiast ponownie
  zastępować plik.

Ten wpis został napisany 2026-10-31 na gałęzi zgłoszenia #85
(`debt/85-storefront-i18n-infra` i gałęzi obszarów opartych na niej). W chwili jego pisania żadna
instancja nie była zaktualizowana z jego uwzględnieniem.

#### Zamówienia: ważność oferty wiąże składanie zamówienia {#after-0-109-0-quote-validity}

**Dla operatorów.**

- **Co się zmieniło** (zgłoszenie #167). Data *ważna do* oferty wiązała dotąd tylko jej zamianę na
  koszyk: koszyk napełniony z zaakceptowanej oferty można było potem zamówić po uzgodnionych cenach
  w dowolnym momencie. Składanie zamówienia sprawdza teraz każdą pozycję koszyka, która nadal ma cenę
  z uzgodnienia. **Koszyka napełnionego z oferty, której ważność minęła, nie można już zamówić**, tak
  samo jak koszyka, którego oferta przestała obowiązywać — ponownie otwartej, anulowanej, wygasłej
  albo usuniętej. Kupujący nadal może usunąć te pozycje albo poprosić o nową ofertę.
- **Przy wyłączonym module `quote_requests` taki koszyk także jest odrzucany**, bo nic nie może
  potwierdzić uzgodnionych cen. Do tego wydania był składany po uzgodnionych cenach.
- **Co robi migracja.** `Migration20261102T121950CartsCartItemQuoteRequest` zapisuje przy każdej
  pozycji koszyka, z której oferty pochodzi, z uzupełnieniem dla uzgodnionych pozycji każdego koszyka
  już napełnionego z oferty, więc zasada obowiązuje także koszyki napełnione przed aktualizacją.

**Dla klientów API i integratorów.** Składanie zamówienia odpowiada `410 QUOTE_VALIDITY_ENDED` z
`details.code` `lapsed`, `withdrawn` albo `unavailable`; podgląd sum zamówienia zawiera ten sam
werdykt jako `quoteCommitmentRefusal` (`null`, gdy nic nie jest odrzucane).

**W istniejącym storefroncie.** Storefront z tego wydania ostrzega przy zamówieniu, zanim kupujący
spróbuje je złożyć (`components/checkout/QuoteValidityNotice.tsx`, używany przez
`app/(commerce)/checkout/page.tsx`, z `lib/checkout/place-order-gate.ts` i `lib/api/orders.ts`).
Wcześniejszy storefront pokazuje odmowę serwera w chwili składania zamówienia; przenieś te pliki, aby
ostrzegać wcześniej.

#### Zamówienia złożone za klienta nie naruszają jego koszyka {#after-0-109-0-working-basket}

- **Co się zmieniło** (zgłoszenie #169). Zamówienie utworzone przez operatora w panelu, zakup jednym
  kliknięciem i zamówienie przyjęte przez zewnętrzny import zamówień opróżniały i zamykały aktywny
  koszyk klienta — także napełniony z zaakceptowanej oferty — i składały z niego zamówienie. Teraz
  składają je z osobnego **koszyka roboczego** utworzonego z pozycji zamówienia; koszyk klienta
  pozostaje dokładnie taki, jaki był, niezależnie od tego, czy zamówienie zostanie złożone, czy
  odrzucone.
- **Co zobaczysz.** Nic nowego: koszyk roboczy nigdy nie pojawia się na ekranach koszyków i nigdy nie
  jest usuwany jako porzucony. Kończy się stanem `completed` razem z zamówieniem albo jest usuwany,
  gdy zamówienie zostanie odrzucone. `Migration20261102T122014CartsCartStatusWorking` dopuszcza nowy
  status koszyka `working`.
- **Dla klientów API i integratorów**: `status` koszyka może mieć wartość `working`
  (`cartStatusSchema`); klient, który sprawdza statusy według zamkniętej listy, musi ją przyjąć.
- **Dla autorów modułów i modułów nakładkowych**: opcję `replaceExisting: true` metody
  `CartWritePort.addItems` zastępuje `workingBasket: true`, które zwraca nowy koszyk; przekaż jego id
  do `OrderPlacementPort.placeOrder` jako `workingBasketId`. Implementacja `CartPlacementApplyPort`
  musi dostarczyć nowe `readWorkingForPlacement` i `discardWorkingBasket`.

#### Storefront: serwer, który przestaje odpowiadać, jest restartowany {#after-0-109-0-storefront-supervisor}

- **Co się zmieniło** (zgłoszenie #152). Docker restartuje kontener, który się **kończy**, nigdy taki,
  który jest tylko *unhealthy*, więc proces storefrontu, który żył, ale przestał odpowiadać, pozostawał
  niedostępny, dopóki ktoś go nie zrestartował. Obraz storefrontu z tego wydania uruchamia serwer pod
  nadzorującym procesem nadrzędnym, `scripts/supervise.mjs`, który odpytuje `/robots.txt` i po trzech
  kolejnych próbach bez odpowiedzi kończy serwer i wychodzi z kodem `1`, więc polityka restartu
  uruchamia nowy kontener. Liczy się każda odpowiedź HTTP, także `500` i `503`. Przy wartościach
  domyślnych zawieszony serwer jest kończony w ciągu około 50 sekund.
- **Nowe, opcjonalne zmienne środowiskowe** usługi storefrontu: `STOREFRONT_SUPERVISOR_PROBE`,
  `STOREFRONT_SUPERVISOR_PROBE_URL`, `STOREFRONT_SUPERVISOR_INTERVAL_SECONDS`,
  `STOREFRONT_SUPERVISOR_TIMEOUT_SECONDS`, `STOREFRONT_SUPERVISOR_FAILURES`,
  `STOREFRONT_SUPERVISOR_START_GRACE_SECONDS` i `STOREFRONT_SUPERVISOR_KILL_GRACE_SECONDS`. Wartości
  domyślne nie wymagają żadnej; wartość, której nadzorca nie umie odczytać, zatrzymuje kontener przy
  starcie. Ich znaczenie opisuje strona
  [Nadzorca procesu storefrontu](./deployment/storefront-supervisor.md).
- **`init: true`.** Przykłady compose (`deploy/compose.prod.yml`,
  `deploy/three-host/compose.storefront.yml`) ustawiają je teraz w usłudze storefrontu, więc proces
  init Dockera sprząta procesy pozostawione przez serwer.
- **Co zrobić w istniejącym storefroncie.** `endora upgrade` nie zmienia własnych plików
  storefrontu. Skopiuj `scripts/supervise.mjs` ze storefrontu wydania i ostatni etap jego
  `Dockerfile`, którego polecenie to teraz
  `CMD ["node", "storefront/scripts/supervise.mjs", "storefront/server.js"]`, a potem dodaj
  `init: true` do usługi storefrontu w swoim pliku compose (`docker run --init` dla kontenera
  uruchamianego ręcznie). Nic więcej się nie zmienia; bez tych zmian storefront działa jak wcześniej,
  bez nadzoru.

#### Instancja: główny skrypt `worker` {#after-0-109-0-worker-script}

Główny `package.json` nowej instancji deklaruje `worker`, więc osobną warstwę workerów uruchamia się
poleceniem `pnpm run worker` obok `pnpm run start` dla API, jak opisuje strona
[Konsumenci kolejek i przetwarzanie w tle](./operations/queue-consumers.md). `endora upgrade` nie dodaje go do istniejącej
instancji: uruchom `pnpm -C backend run worker`, czyli to samo polecenie, albo dodaj
`"worker": "pnpm -C backend run worker"` do głównych `scripts`. Polecenia operatora w całej tej
dokumentacji są teraz zapisane w postaci, w jakiej uruchamia je instancja — z jej katalogu głównego.

#### Rewalidacja pamięci podręcznej storefrontu: `REVALIDATE_SECRET` i ostrzeżenia {#after-0-109-0-revalidation}

- **Strony produktów od razu nadążają za produktem.** Backend prosi teraz storefront o usunięcie
  zapisanej strony produktu po jego zmianie, archiwizacji, usunięciu albo wyjściu z kanału sprzedaży,
  tym samym wywołaniem `/api/revalidate`, którego używał już dla kategorii i stron CMS
  (`STOREFRONT_BASE_URL` i `REVALIDATE_SECRET`; bez nich o nic nie prosi).
- **Odmowa trafia do logu.** Każde wywołanie jest ograniczone do pięciu sekund, a odmowa — `401`, gdy
  obie strony mają różne wartości `REVALIDATE_SECRET`, `400`, `5xx` — jest zapisywana jako ostrzeżenie
  z kodem statusu i liczbą tagów, nigdy z sekretem. Ostrzeżenie powtórzone w ciągu minuty jest
  zliczane zamiast zapisywane ponownie, a następne zawiera `suppressed`, liczbę wstrzymanych. Jeśli
  takie ostrzeżenia pojawią się po aktualizacji, ustaw tę samą wartość po obu stronach.
- **Instancja zainstalowana poleceniem `endora install --no-storefront`** ma pusty
  `REVALIDATE_SECRET`; instalator mówi to teraz wprost i wypisuje polecenie, które dodaje storefront z
  tą samą wartością.

#### Storefront: megamenu staje się paskiem nawigacji {#after-0-109-0-megamenu}

**Dla operatorów.**

- **Co się zmieniło** (specyfikacja 168). Pozycja najwyższego poziomu menu jest **zakładką** z
  prezentacją — *Link*, *Lista rozwijana*, panel *Mega* albo *Panel z listą boczną* — i wyrównaniem,
  do początku albo do końca. Dwa nowe rodzaje pozycji, **Grupa** (nagłówek i kolumna panelu mega) i
  **Drzewo kategorii** (bieżące kategorie pod wskazanym korzeniem, na jednym do trzech poziomów), oraz
  **odbiorcy** każdej pozycji — wszyscy, goście, zalogowani klienci albo wybrane grupy klientów.
  Zakładka z własnym linkiem i panelem może po kliknięciu przechodzić pod swój link.
- **Co robi migracja.** `Migration20261029T162855MegamenuNavigationBar` zamienia każdą zapisaną
  pozycję najwyższego poziomu w zakładkę *Mega* wyrównaną do początku, widoczną dla wszystkich, i
  niczego więcej nie konwertuje. Zapis menu odrzuca teraz zakładkę rodzaju, który nie może nią być,
  zakładkę *Link* z elementami podrzędnymi oraz grupę, link zewnętrzny albo przycisk bez etykiety.
- **Co zobaczysz.** Nagłówek storefrontu z tego wydania renderuje zakładki menu i nic poza nimi:
  zakodowany na stałe przycisk *Wszystkie kategorie*, przycisk Szybkiego zamówienia i jego promocja w
  menu mobilnym znikają. Dodaj je jako zakładki, jeśli ich chcesz — zakładkę *Panel z listą boczną*
  nad drzewem kategorii i zakładkę-link do Szybkiego zamówienia wyrównaną do końca, tak jak w menu
  demonstracyjnym.

**Dla klientów API i integratorów.** Kontrakt megamenu zmienia się bez okresu zgodności: `id` i
`parentId` pozycji rozwiązanej to ciągi znaków, nie uuid (kategoria, w którą rozwija się drzewo, ma
id `<id pozycji drzewa>:<id kategorii>`), zakładki zawierają `presentation` i `alignment`, a pozycja
`category-tree` nigdy nie pojawia się w rozwiązanym drzewie. Rozpoznany wywołujący dostaje odpowiedź
z `Cache-Control: private, no-store`, bo zależy ona od jego grupy odbiorców. Prefiks pamięci
podręcznej zmienia się na `megamenu:v2:`.

**W istniejącym storefroncie.** Wcześniejszy storefront nadal renderuje zapisane menu, jako panele
mega, z własnymi przyciskami *Wszystkie kategorie* i Szybkiego zamówienia, ale nie umie renderować
grup, drzew kategorii, pozostałych prezentacji ani nowego zachowania kliknięcia zakładki. Przenieś
`components/Header.tsx`, katalog `components/Megamenu/` (`NavigationBar.tsx` i `panels.tsx` są nowe),
`lib/api/megamenu.ts` i style nawigacji w `app/globals.css`.

#### Kreator stron: Karuzela zastępuje Slider obrazów, nowe bloki {#after-0-109-0-page-builder}

**Dla operatorów.**

- **Blok *Slider obrazów* (`cms.ImageSlider`) zostaje usunięty.** Strona, która go używa, zachowuje
  blok w zapisie, ale storefront nic w jego miejscu nie renderuje, a reszta strony renderuje się jak
  wcześniej. Odbuduj go za pomocą **Karuzeli** (dawnego *Slidera treści*) z jednym obrazem karuzeli na
  slajd: każda opcja slidera obrazów ma tam swój odpowiednik. Zapisany *Slider treści* zachowuje swój
  wygląd — strzałki nad krawędziami, kropki poniżej.
- **Nowe bloki i opcje.** Karuzela zyskuje nagłówek, kilka slajdów w widoku per punkt przełamania,
  efekt przenikania, położenia kontrolek i autoodtwarzanie, domyślnie wyłączone, i przyjmuje nowe bloki
  elementów: obraz karuzeli, układ dzielony karuzeli, kafel z linkiem i kafel pliku do pobrania. Nowe
  bloki: *Formularz kontaktowy*, nawigacja strony (linki do sekcji tej samej strony), najnowsze wpisy
  bloga i przebudowany *Zapis do newslettera*, który może zbierać atrybuty subskrybenta. Większość
  bloków zyskuje opcje układu, tekstu i odstępów per punkt przełamania.
- **Tokeny marki.** Jeden zestaw kolorów, schematów kolorów, krojów pisma, skali typograficznej,
  rozmiarów przycisków, odstępów i szerokości, który czyta każdy blok, ustawiany globalnie i opcjonalnie
  per kanał sprzedaży ([Marka](./modules/cms/brand.md)). Aktualizacja żadnych nie zapisuje, więc każda
  strona wygląda jak wcześniej, dopóki ich nie ustawisz.
- **Strony.** Strona może mieć rodzica w okruszkach, opcje wyświetlania okruszków, obraz do
  udostępniania oraz własną nazwę, slug i opis w każdym ze swoich języków. Nic z tego nie zmienia
  zapisanej strony: rodzic kształtuje tylko ścieżkę okruszków, a ścieżka rodzica wchodzi do adresu URL
  tylko wtedy, gdy dla tej strony włączono *ścieżkę rodzica w adresie URL*.
- **Formularz kontaktowy niczego nie wysyła, dopóki nie ma odbiorców.** Ustaw odbiorców *Formularza
  kontaktowego* (`cms.contact_form_recipients`, do dziesięciu adresów per kanał sprzedaży, na ekranie
  *Ustawienia* albo przez ⌘K / CTRL+K). Bez nich formularz odpowiada, że jest niedostępny. Każdą
  wiadomość wysyła e-mailem przez mailer platformy, z odwiedzającym w Reply-To, i niczego nie
  przechowuje; zgłoszenia są ograniczone do dziesięciu na adres klienta w ciągu dziesięciu minut
  ([Formularz kontaktowy](./modules/cms/contact-form.md)).
- **Blog.** Wpis ma obraz główny wybierany z biblioteki, a jego powiązane produkty są pokazywane jako
  karty produktów z cenami dla oglądającego.

**Dla autorów modułów i modułów nakładkowych.** `@endora-commerce/cms-components` nie eksportuje już
`ImageSlider`, `imageSliderTitleStyle`, ścieżki `components/image-slider-item` ani ich typów;
`carouselImageFromImageSliderItem(item)` mapuje zapisany element slidera obrazów dla kodu, który
konwertuje treść. `EmailMailerSendInput` zyskuje opcjonalne `replyTo`. `blogProductCardSchema`,
`BlogProductCard` i `blogResolvedPostSchema.relatedProducts` są przestarzałe i znikną w jednym z
kolejnych wydań minor: czytaj `relatedProductIds` i pobieraj produkty przez
`GET /api/v1/catalog/products?ids=…` jako oglądający.

**W istniejącym storefroncie.** Bloki renderuje `@endora-commerce/cms-components`, który aktualizacja
przenosi, ale formularz kontaktowy wysyła do własnego `app/forms/contact/route.ts` storefrontu (z
`lib/api/contact-form.ts`), zapis do newslettera do `app/newsletter/subscribe/route.ts`, a słowa
bloków w języku strony pochodzą z `lib/page-builder/` i `components/LocalizedCmsRenderProvider.tsx`;
tokeny marki czyta `lib/api/brand.ts`, a powiązane produkty wpisu
`app/blog/_components/RelatedProductsStrip.tsx`. Przenieś je razem z resztą storefrontu (krok 6).

#### Zadania i Projekty: dwa nowe moduły {#after-0-109-0-tasks-projects}

Wydanie przynosi dwa nowe pakiety. Żaden inny moduł ich nie wymaga, więc aktualizacja ich nie
deklaruje; jak to zrobić, mówi [Dodawanie modułu, który jest nowy w wydaniu](#adding-a-new-module).

- **`@endora-commerce/mod-tasks`** (id modułu `tasks`): Zadania dla administratorów — numer, tytuł,
  opis, osoby przypisane, termin, status i priorytet — samodzielne albo powiązane z rekordami innych
  modułów: zamówieniami, produktami, zapytaniami ofertowymi, szansami sprzedaży i projektami. Statusy,
  przejścia między nimi, priorytety i tagi są konfigurowalne; przypomnienia i dzienne podsumowanie są
  wysyłane e-mailem. Uprawnienia `tasks:read`, `tasks:write`, `tasks:see_private` i
  `tasks:configure`. Zob. [Zadania](./modules/tasks.md).
- **`@endora-commerce/mod-projects`** (id modułu `projects`): Projekty dla jednej lub wielu
  Organizacji albo wewnętrzne, prowadzone przez Etapy przez Członków z Rolami w projekcie, z szablonów,
  z analityką. Uprawnienia `projects:read`, `projects:write`, `projects:see_all`,
  `projects:configure` i `projects:analytics`. Działa bez Zadań i oferuje Zadania, gdy ten moduł jest
  włączony. Zob. [Projekty](./modules/projects.md).
- **Po zadeklarowaniu każdy jest włączony** (`tasks.enabled`, `projects.enabled`) i można go wyłączyć
  na `/platform/modules` bez utraty danych. Rolom, które mają z nich korzystać, nadaj powyższe
  uprawnienia w *Rolach administratorów*.
- **Bez nich** nic się nie zmienia, poza tym, że szanse sprzedaży mogą teraz odwoływać się także do
  innych szans sprzedaży, zapytań ofertowych i — gdy moduły są obecne — Zadań i Projektów.

#### Pliki biblioteki dziedziczą widoczność rekordów, które ich używają {#after-0-109-0-asset-visibility}

- **Co się zmieniło** (specyfikacja 166). Plik w bibliotece zasobów używany wyłącznie przez rekordy,
  których czytelnik nie może zobaczyć — prywatne lub robocze Zadanie, Projekt, w którym nie jest
  członkiem, szansę sprzedaży poza jego zasięgiem — jest przed tym czytelnikiem ukryty: nie ma go na
  liście biblioteki, w jej wyszukiwaniu, w folderach ani w wyborze plików, a każda trasa panelu, która
  przyjmuje jego id, odpowiada jak dla pliku, który nie istnieje. Plik, którego nikt nie używa, albo
  używany przez produkt, kategorię, stronę CMS, wpis bloga lub menu, jest jak wcześniej widoczny dla
  każdego czytelnika biblioteki. Administrator platformy widzi każdy plik.
- **Powiązanie pliku przez id** — z galerią, załącznikami lub plikami do pobrania produktu, obrazem
  kategorii lub bloga, pozycją menu — odrzuca plik, którego administrator nie może zobaczyć, dokładnie
  tak jak brakujący.
- **Usunięcie folderu razem z zawartością** jest teraz odrzucane z `409 ASSET_REFERENCED`, gdy
  którykolwiek plik w środku jest nadal używany (zgłoszenie #535). Dotąd takie pliki były usuwane.
- Nic nie trzeba robić: nie ma migracji ani nowego uprawnienia.

#### Weryfikacja dwuetapowa {#after-0-109-0-two-step}

- **Jeden kod wpuszcza jedno logowanie.** Ten sam poprawny kod z aplikacji uwierzytelniającej albo
  kod odzyskiwania wysłany jednocześnie do kilku prób logowania był dotąd przyjmowany przez każdą z
  nich; teraz jest przyjmowany raz.
- **Konfiguracja pokazuje kod QR** obok klucza do wpisania ręcznego, w *Bezpieczeństwie konta* panelu
  i w każdej odpowiedzi konfiguracji (`qrSvg`, dokument SVG do wyświetlenia jako obraz, nigdy jako
  HTML).
- **Jedna nazwa.** Logowanie wieloskładnikowe nazywa się **weryfikacją dwuetapową** (po angielsku
  *two-step verification*) na każdym ekranie, w nazwach ustawień, etykietach uprawnień i komunikatach,
  zamiast „uwierzytelniania dwuskładnikowego” i „2FA”. Identyfikatory, kody uprawnień, klucze ustawień
  i kody błędów się nie zmieniają, a paleta nadal znajduje *dwuskładnikowe* i *2fa*.
- `@endora-commerce/mod-mfa` ma teraz zależność peer `uqr` ([Zależności](#after-0-109-0-dependencies)).

#### Panel administracyjny: preferencje, przypięcia, powiadomienia i paleta {#after-0-109-0-admin}

- **Preferencje są przechowywane na serwerze, dla każdego administratora** (specyfikacja 164):
  przypięcia na pasku bocznym, zwinięte grupy paska, tryb wąskiego paska, rozmiar strony każdej listy i
  wybór widoku listy lub tablicy towarzyszą administratorowi w każdej przeglądarce i na każdym
  urządzeniu. Przy pierwszym wczytaniu po aktualizacji rozmiary stron zapamiętane przez przeglądarkę dla
  zalogowanego administratora są jednorazowo przenoszone; zwinięte grupy i tryb wąskiego paska nie były
  przypisane do administratora i zostają wyzerowane, więc każdy raz otworzy panel w domyślnym układzie
  paska. Nic nie jest już przechowywane w pamięci przeglądarki.
- **Przypięcia.** Każda pozycja paska bocznego ma przycisk przypięcia; przypięte pozycje są pierwsze,
  w sekcji *Przypięte*, której kolejność zmienia się przeciąganiem albo z klawiatury. Wynik palety,
  który prowadzi do pozycji paska, można przypiąć skrótem `Alt+Enter`.
- **Każdy administrator czyta własne powiadomienia** w dzwonku, niezależnie od roli (zgłoszenie #518).
  `admin:read` — teraz z etykietą o wyświetlaniu powiadomień wysłanych do wszystkich administratorów —
  decyduje już tylko o tym, czy pokazywane są komunikaty do wszystkich administratorów.
- **Ekrany każdego modułu są dostępne z palety poleceń**, a paleta znajduje akcję po słowie w języku
  operatora, a także po angielskim. Polskie słowa pochodzą teraz z pakietów językowych modułów;
  `Migration20261030T145645AdminActionsKeywordsKey` przechowuje klucz zapisywany przy następnej
  rekoncyliacji.
- **Pola niestandardowe** tworzy się w tym samym formularzu, który je edytuje, z etykietą w każdym
  języku i opcjami z własnymi etykietami.
- **Panel wczytuje mniej kodu** (zgłoszenie #175): zestaw komponentów panelu i powłoka mogą być teraz
  przycinane przez bundler (tree-shaking), a we własnym buildzie platformy główny fragment panelu
  zmalał do około jednej trzeciej rozmiaru.

#### Ceny wstrzymywane w trybie wyświetlania *Brak* {#after-0-109-0-display-mode-none}

- **Co się zmieniło** (zgłoszenie #491). Oglądający, którego tryb wyświetlania to *Brak* — zwykle gość
  w sklepie pokazującym ceny dopiero po zalogowaniu — miał dotąd ceny ukryte tylko przez storefront,
  podczas gdy API nadal je wysyłało: cenę, ceny bazową i promocyjną, cenę katalogową i każdy próg.
  Serwer nie wysyła teraz takiemu oglądającemu żadnej kwoty — na listach, na stronie produktu, w
  wyszukiwaniu, w porównaniach i w trasie rozwiązanej ceny; storefront nadal pokazuje „cena na
  zapytanie”.
- **Kursory list sortowanych według ceny są zapieczętowane** (zgłoszenie #497): kursora nie da się już
  odkodować tak, by ujawnił produkt albo cenę, których oglądający nie może zobaczyć. Stronicowanie się
  nie zmienia.
- Nic nie trzeba robić. Klient, który czytał ceny gościa z API, nie dostaje żadnych.

#### Komunikaty i dokumenty w języku czytelnika {#after-0-109-0-languages}

- **Tekst pisany przez backend podąża za językiem, zamiast być po polsku w kodzie** (zgłoszenia #94,
  #95): powiadomienie o nowej organizacji każdy administrator czyta w swoim języku, jego zapasowy
  e-mail i potwierdzenie zamówienia generowane w kodzie są pisane w języku kanału sprzedaży, komunikaty
  moderacji widziane przez kupującego podążają za językiem żądania, a dziennik operacji masowej jest
  pokazywany w języku czytelnika. Polski kanał lub czytelnik widzi ten sam tekst co wcześniej; gdzie
  indziej powiadomienie o nowej organizacji, jego zapasowy e-mail, komunikaty moderacji i dziennik
  operacji masowej są teraz po angielsku tam, gdzie były po polsku.
- **Faktury się nie zmieniają**: są drukowane po polsku i to renderowanie jest identyczne bajt w bajt;
  ich etykiety pochodzą teraz z pakietu językowego modułu.
- **Komunikaty błędów są zdaniami** po angielsku i po polsku tam, gdzie po 137 w każdym języku było
  kodem błędu pisanym wielkimi literami. Kody błędów i statusy HTTP się nie zmieniają.
- **Teksty storefrontu dla kupujących są w obu językach** w każdym obszarze — katalog, koszyk,
  zamówienie, konto, logowanie, treści i elementy stałe strony (zgłoszenie #85); o istniejącym
  storefroncie mówi wpis o [katalogu komunikatów](#after-0-109-0-message-namespaces).

#### Zależności {#after-0-109-0-dependencies}

Wydanie dodaje zależności peer, które instancja musi rozwiązać:

| Pakiet | Zależność peer | Zadeklaruj w |
| --- | --- | --- |
| `@endora-commerce/mod-mfa` | `uqr` `^0` (platforma buduje się z `^0.1.3`) | `backend/package.json` |
| `@endora-commerce/admin-kit` | `@tiptap/react` i `@tiptap/starter-kit` `^3.22.5` | `admin/package.json` |
| `@endora-commerce/mod-cms` | `@fastify/rate-limit` `^10` | `backend/package.json` |
| `@endora-commerce/mod-analytics` | `zod` `^4` | `backend/package.json` (już zadeklarowane dla platformy) |

pnpm sam instaluje brakującą zależność peer, dopóki opcja `auto-install-peers` jest włączona, co jest
jej wartością domyślną, więc aktualizacja przechodzi bez tych zmian; zadeklarowanie ich przypina
wersję we własnym manifeście i jest wymagane tam, gdzie ta opcja jest wyłączona. Potem uruchom
`pnpm install`. `endora upgrade` przenosi wyłącznie własne pakiety wydania.

#### Dla autorów modułów i modułów nakładkowych {#after-0-109-0-authors}

- **Moduły przekierowujące eksporty `@endora-commerce/admin-shell` do `@endora-commerce/admin-kit`
  zostały usunięte** (zgłoszenie #97). Żaden nie był osiągalny przez `exports` pakietu, więc żaden
  import się nie zmienia; test, który podmienia jeden z nich przez `vi.mock`, musi wskazać ścieżkę
  zestawu, na przykład `vi.mock('@endora-commerce/admin-kit/lib', …)`.
- **`AuditLogEntry` z `@endora-commerce/contracts` to teraz `AuditLogEntryResponse`.** Stara nazwa
  pozostaje przestarzałym aliasem i zniknie w następnym wydaniu minor; kształt się nie zmienia.
- **Zapisy tożsamości kanału sprzedaży przechodzą przez Command Bus.** `SalesChannelsService.create`
  i `update` wymagają otaczającego TenantContext — wywołanie poza żądaniem opakuj w
  `withSystemScope('<reason>', …)` z `@endora-commerce/platform/tenancy` — i tracą opcjonalny argument
  `context`. Wpis audytu `sales_channel.identity.changed` zawiera teraz migawkę sprzed zapisu i po
  nim.
- **Schematy widoku koszyka opisują to, co odpowiadają trasy** (zgłoszenie #128): kilka pól może teraz
  mieć wartość `null` albo jest opcjonalnych i żadne nie zostało zawężone, więc wszystko, co
  przechodziło walidację wcześniej, przechodzi nadal.
- **Słowa kluczowe palety w manifeście są po angielsku**; słowa w innym języku trafiają do pakietu
  językowego modułu pod `keywordsKey` akcji (zgłoszenia #560, #573) i są rozwiązywane w języku
  operatora.
- **`endora new module` zapisuje testy obok ich przedmiotów** i sprawdza ich typy. Pakiet utworzony
  wcześniej nadal działa; changelog `@endora-commerce/cli` mówi, jak przenieść jego pliki z
  `test/unit/`.
- **`@endora-commerce/cli/lib/sql-tables.js`** umie czytać DDL dotyczące istniejącej tabeli
  (`{ ddl: true }`), więc `check:module-boundary` zgłasza teraz migrację, która indeksuje lub zmienia
  tabelę innego modułu (zgłoszenie #108).

Ta sekcja została napisana 2026-11-02 na gałęzi wydania `release/version-0.109.0`, na podstawie
changesetów wydania zestawionych z jego migracjami, manifestami, trasami i historią storefrontu
referencyjnego; wpisy od *Feedów produktowych* do *katalogu komunikatów* zostały napisane wcześniej,
przez pull requesty, które wprowadziły każdą zmianę. W chwili jej pisania żadna instancja nie była
zaktualizowana poleceniem `pnpm run upgrade 0.109.0`; kolejność kroków i zmiany w storefroncie nie
zostały wypróbowane.

### Po aktualizacji do wydania 0.110.0 {#after-0-110-0}

`pnpm run upgrade 0.110.0` przenosi pakiety wydania z `0.109.0` i wykonuje jego migracje —
dwadzieścia sześć dla modułów z wcześniejszych wydań (każda wykonuje się tam, gdzie jej moduł jest
zadeklarowany), i jedną dla nowego modułu `forms`, wykonywaną dopiero wtedy, gdy instancja go
zadeklaruje. **Cztery zmiany usuwają lub przepisują zapisane dane i wymagają twojej decyzji przed
migracją**: wartości produktu mają teraz trzy zakresy — Globalny, Kanał oraz Kanał × język — a
**migracje usuwają każdą wartość zapisaną tylko dla języka**, w tym nazwy i opisy produktów w językach
innych niż globalny ([Zakresy produktu](#after-0-110-0-product-scopes)); dawną dwuwartościową rolę w
organizacji zastępują role z uprawnieniami, a zasada akceptacji koszyka organizacji staje się
uprawnieniem jej roli *Członek* ([Role w organizacji](#after-0-110-0-organization-roles)); składanie
zamówienia egzekwuje teraz akceptację koszyka ([Akceptacja koszyka](#after-0-110-0-cart-approval));
a osobista książka adresowa zostaje wycofana
([Osobista książka adresowa](#personal-address-book-retired-1)). Obok nich wydanie anonimizuje
usunięte konta klientów według harmonogramu, egzekwuje wymóg weryfikacji dwuetapowej w roli,
udostępnia wpis bloga tylko w przypisanych mu językach, składa zamówienia z panelu i przez klucz API
tylko w kanałach organizacji, przy odstąpieniu konsumenta zwraca koszt dostawy i dopłatę oraz dodaje
moduł `forms`. Poniższe kroki mówią, co zrobić i w jakiej kolejności; każdy wpis po nich jest
samodzielny, więc przeczytaj te, które dotyczą używanych przez ciebie części platformy.

#### Co zrobić i w jakiej kolejności {#after-0-110-0-steps}

Przed aktualizacją:

1. **Wyeksportuj tłumaczenia produktów, które chcesz zachować.** Migracje `catalog` i `seo`
   zostawiają jedną globalną nazwę i jeden opis na produkt (tekst `en-US`, w przeciwnym razie
   pierwszy niepusty język, a dla nazwy w ostateczności SKU) i usuwają każdy inny język, każdą
   wartość atrybutu zapisaną tylko dla języka, tekst alternatywny galerii, nazwy załączników i
   jednostek opakowania oraz każde nadpisanie SEO produktu zapisane dla języka bez kanału. Nic ich nie
   przenosi. Przed aktualizacją wyeksportuj plik CSV produktów, aby potem wpisać je ponownie na
   poziomie Kanał × język ([Zakresy produktu](#after-0-110-0-product-scopes)).
2. **Upewnij się, że rola wykonująca migracje może utworzyć rozszerzenie `btree_gist`**, albo utwórz
   je raz jako superużytkownik: `create extension if not exists btree_gist;`. Jest dostarczane z
   PostgreSQL, a potrzebuje go `Migration20261030T113904CatalogScopeModelUrlKeys`.
3. **Policz usunięte konta klientów, które zanonimizuje pierwszy przebieg**, i podnieś
   `customers.deletion_retention_days`, jeśli chcesz któreś zachować
   ([Anonimizacja](#customer-anonymization-sweep)). Po aktualizacji nie da się tego cofnąć.
4. **Wypisz osoby, które zatrzyma wymóg weryfikacji dwuetapowej w roli**, oraz klucze API i
   operatorów, którzy składają zamówienia w kanałach nieprzypisanych do organizacji
   ([Weryfikacja dwuetapowa w roli](#role-two-factor-enforced),
   [Zamówienia przez klucz API](#api-key-intake-organization-channels),
   [Zamówienia z panelu](#after-0-110-0-order-channels)).
5. **Zapisz ustawienia Biblioteki zasobów jako wartości dla całej platformy**, jeśli
   konfigurowałeś je per kanał sprzedaży: wartość `assets.*` per kanał nie jest już odczytywana
   ([Ustawienia zasobów](#after-0-110-0-assets-settings)).
6. **Sprawdź opublikowane wpisy bloga przypisane do języka, w którym nie są napisane**: od tego
   wydania odpowiadają w tym języku kodem 404 ([Blog](#after-0-110-0-blog)).
7. **Przed migracją zatrzymaj wszystkie procesy poprzedniego wydania**, zarówno API, jak i workery.
   Migracje usuwają kolumny, które czyta poprzednie wydanie (`customer_accounts.role`,
   `organizations.requires_cart_approval`, `organization_invitations.role`), i zmieniają typ
   `products.name` oraz `products.description`.

Sama aktualizacja:

8. **Uruchom `pnpm run upgrade 0.110.0`.** `setup` wykonuje migracje moduł po module, w kolejności
   zależności między modułami, a migracje każdego modułu w kolejności ich znaczników czasu.
   Pogrupowane według modułów:

   | Migracja | Moduł | Co robi |
   | --- | --- | --- |
   | `Migration20261103T162518CoreAuditActorCustomerAccount` | `core` | Kolumna `audit_log_entries.actor_customer_account_id` (może być `null`): klient, który wykonał akcję, dla wpisów zapisywanych od teraz |
   | `Migration20261103T140300AdminUsersAuthorProfile` | `admin_users` | Opcjonalny awatar i biografia per język w profilu autora administratora — zob. [Blog](#after-0-110-0-blog) |
   | `Migration20261103T173304OrganizationsOrganizationRoles` | `organizations` | Tabela `organization_roles` z rolami *Administrator* i *Członek* dla każdej organizacji; odbiera roli *Członek* `carts.order_without_approval` i `quick_order.one_click` tam, gdzie organizacja wymagała akceptacji koszyka — zob. [Role w organizacji](#after-0-110-0-organization-roles) |
   | `Migration20261104T094535OrganizationsDropLegacyRoleColumns` | `organizations` | Usuwa `organizations.requires_cart_approval` i `organization_invitations.role` |
   | `Migration20261105T121034OrganizationsRegistryLookupProvenance` | `organizations` | `origin`, `registry_details` i `submitted_values` w `organization_tax_id_validations` oraz dostawca `gus_pl` — zob. [Rejestracja](#after-0-110-0-registration) |
   | `Migration20261103T190132CustomerAccountsOrganizationRoleAssignment` | `customer_accounts` | `customer_accounts.organization_role_id` dla każdego konta: *Administrator* dla `organization_admin` i dla każdego członka organizacji osobistej, w pozostałych przypadkach *Członek* |
   | `Migration20261104T094540CustomerAccountsDropLegacyRoleColumn` | `customer_accounts` | Usuwa `customer_accounts.role` |
   | `Migration20261105T180317CustomersAddressBookRetirement` | `customers` | Kolumny pochodzenia zapisywane przez zadanie wycofujące książkę adresową — zob. [Osobista książka adresowa](#personal-address-book-retired-1) |
   | `Migration20261030T113855CatalogScopeModelTexts` | `catalog` | `products.name` i `description` stają się tekstem globalnym; **usuwa każdy inny język** i każdą wartość atrybutu zapisaną tylko dla języka — zob. [Zakresy produktu](#after-0-110-0-product-scopes) |
   | `Migration20261030T113859CatalogScopeModelOrderRules` | `catalog` | Flaga własnej minimalnej ilości zamówienia w kanale |
   | `Migration20261030T113904CatalogScopeModelUrlKeys` | `catalog` | Odtwarza `product_url_keys` i `product_url_redirects` na poziomach Kanał oraz Kanał × język; **usuwa każdy klucz językowy i każde przekierowanie**; wymaga `btree_gist` |
   | `Migration20261030T113908CatalogScopeModelMedia` | `catalog` | Jedna tabela nadpisań dla galerii, załączników i jednostek opakowania; usuwa tabele per kanał i kolumny `*_translations` |
   | `Migration20261104T121504CatalogProductContentValues` | `catalog` | Tabela `product_content_values`, pusta — zob. [Atrybuty treści produktu](#after-0-110-0-product-content) |
   | `Migration20261107T093126CatalogSkuUniqueAmongLive` | `catalog` | Usunięty produkt i jego warianty zwalniają SKU: unikalność obowiązuje tylko wśród nieusuniętych wierszy |
   | `Migration20261107T120008CatalogProductCreatedAtMilliseconds` | `catalog` | `products.created_at` z dokładnością do milisekundy, więc lista produktów storefrontu nie pomija już zaimportowanych wierszy |
   | `Migration20261103T171312SeoProductMetaThreeLevels` | `seo` | **Usuwa każde nadpisanie SEO produktu zapisane dla języka bez kanału**; nadpisania kategorii i stron CMS się nie zmieniają |
   | `Migration20261103T112345BlogUrlPrefixes` | `blog` | Tabela `blog_url_prefixes`: prefiksy, które każdy kanał obsługuje i obsługiwał |
   | `Migration20261103T134216BlogUrlKeysAndRedirects` | `blog` | Klucze URL per język dla wpisów i kategorii oraz dawne klucze, które przekierowują |
   | `Migration20261103T140555BlogPostAuthor` | `blog` | Kolumna `blog_posts.author_id` (może być `null`) |
   | `Migration20261103T154219ImportExportImportProfiles` | `import_export` | Tabela profili importu (mapowanie lokalizacji dla importu produktów), pusta |
   | `Migration20261107T110328DocumentTemplatesInvoiceSeededLabels` | `document_templates` | Opróżnia angielskie etykiety skopiowane z wbudowanego układu faktury do szablonu — zob. [Dokumenty](#after-0-110-0-documents) |
   | `Migration20261108T000543OrdersCompletedAt` | `orders` | `orders.completed_at`, wypełnione wartością `updated_at` każdego zrealizowanego zamówienia — zob. [Terminy zwrotu](#return-window-from-completion) |
   | `Migration20261108T073238OrdersChargeLines` | `orders` | Kolumna `orders.charge_lines` (może być `null`) i metoda VAT `per_rate_charges`; na razie nic ich nie zapisuje |
   | `Migration20261108T073244InvoicesInvoiceLineKind` | `invoices` | Kolumna `invoice_lines.line_kind` (może być `null`), zapisywana dla dokumentów wystawianych od teraz |
   | `Migration20261108T023047ReturnsConsumerWithdrawal` | `returns` | Kolumny odstąpienia konsumenta w `return_cases`; sprawy złożone wcześniej pozostają niesklasyfikowane — zob. [Odstąpienie konsumenta](#consumer-withdrawal-consent) |
   | `Migration20261108T125405ReturnsCaseChargeRefunds` | `returns` | Cztery kolumny `0.00` na zwrócony koszt dostawy i dopłatę — zob. [Zwroty przy odstąpieniu](#withdrawal-refunds-charges) |

   Zadeklarowanie `forms` dodaje `Migration20261102T111501FormsInit`, która tworzy tylko cztery
   własne tabele modułu (krok 15).

Po aktualizacji, zanim instancja znów zacznie obsługiwać ruch:

9. **Utrzymuj uruchomiony proces, który wykonuje workery.** Jego pierwsze uruchomienie instaluje
   harmonogram anonimizacji, którego pierwszy przebieg startuje od razu, i wykonuje zadanie
   wycofujące książkę adresową ([Osobista książka adresowa](#personal-address-book-retired-1)).
10. **Wykonaj jedno pełne przeindeksowanie wyszukiwarki** (*Reindex products* w panelu albo
    `pnpm run cli search reindex`): dokument wyszukiwania zawiera teraz jeden blok tekstów na każdy
    język kanału, a dopóki indeks nie zostanie przebudowany, jest odpytywany bez ograniczenia do
    języka ([Zakresy produktu](#after-0-110-0-product-scopes)).
11. **Przejrzyj organizacje, które wymagały akceptacji koszyka**: ich rola *Członek* nie ma już
    `carts.order_without_approval`, więc koszyki ich członków wymagają akceptacji przed złożeniem
    zamówienia ([Akceptacja koszyka](#after-0-110-0-cart-approval)).
12. **Przenieś storefront.** Storefront utworzony przez wcześniejsze wydanie nie ma ekranów ról w
    organizacji, ekranu akceptacji koszyka, adresów bloga per język ani kodów błędów w adresach URL,
    a jego strony osobistych adresów wywołują punkty końcowe, które odpowiadają teraz kodem `410`.
    Najkrótsza droga to przenieść storefront wydania w całości —
    `git diff v0.109.0 v0.110.0 -- storefront` w repozytorium platformy wypisuje każdą zmianę
    ([Storefront](#after-0-110-0-storefront)).

Kiedy będzie ci wygodnie:

13. **Wpisz ponownie tłumaczenia produktów** z kroku 1 na poziomie Kanał × język, w edytorze
    produktu albo plikiem CSV produktów w nowej składni kolumn
    ([Zakresy produktu](#after-0-110-0-product-scopes)).
14. **Zapisz ponownie dane uwierzytelniające S3 lub GCS**, gdy `SETTINGS_SECRET_ENCRYPTION_KEY` jest
    ustawiony, i zmień je, jeśli stare kopie zapasowe przechowują je jawnym tekstem
    ([Ustawienia zasobów](#after-0-110-0-assets-settings)).
15. **Zdecyduj, czy dodać `forms`** ([Formularze](#after-0-110-0-forms)).
16. **Sprawdź rejestrację B2C per kanał** oraz etykiety faktur, które zostawiłeś po angielsku
    ([Rejestracja](#after-0-110-0-registration), [Dokumenty](#after-0-110-0-documents)).

#### Produkty: trzy zakresy, a wartości zapisane tylko dla języka są usuwane {#after-0-110-0-product-scopes}

- **Co się zmieniło.** Edytor produktu edytuje jeden zakres naraz: **Globalny**, **kanał sprzedaży**
  albo **kanał i język**. Zakresu samego języka z wydania 0.109.0 już nie ma. Wartość na poziomie
  Kanał lub Kanał × język nadpisuje wartość z poziomu wyżej i pokazuje wartość, którą dziedziczy.
  `products.name` i `description` przechowują tekst globalny.
- **Co usuwają migracje.** Każdą nazwę i każdy opis w języku innym niż globalny, każdą wartość
  atrybutu zapisaną tylko dla języka, tekst alternatywny galerii oraz nazwy załączników i jednostek
  opakowania, każdy klucz URL języka z wydania 0.109.0 i każde przekierowanie URL produktu, wiersze
  galerii i załączników per kanał z wydania 0.109.0 oraz każde nadpisanie SEO produktu zapisane dla
  języka bez kanału. `down` przywraca schemat z wydania 0.109.0 bez tych danych. Wpisz tłumaczenia
  ponownie na poziomie Kanał × język.
- **Klucze URL** ustawia się na poziomach Kanał oraz Kanał × język, a tekst klucza należy do jednego
  produktu w danym kanale sprzedaży we wszystkich jego językach. Dopóki klucz nie jest ustawiony,
  produkt jest dostępny pod swoim slugiem.
- **Wyszukiwarka.** Dokument wyszukiwania zawiera `texts.<language>` dla każdego języka, który oferuje
  kanał, a zapytanie przeszukuje tylko język kupującego. Po aktualizacji wykonaj jedno pełne
  przeindeksowanie.
- **CSV produktów.** Nagłówki mają postać `<field>`, `<field>@<channel code>` i
  `<field>@<channel code>/<language>`. Pusta komórka oznacza brak zmiany, `NULL` — wartość celowo
  pustą, a `INHERIT` usuwa własną wartość. **Plik z nagłówkiem per język z wydania 0.109.0, takim jak
  `name_en`, jest odrzucany w całości**: zmień go na `name@<channel>/en-US` albo na `name` dla wartości
  globalnej. Profile importu mapują lokalizacje i kanały pliku źródłowego na zakresy.
- **Konektory PIM** mapują każdą lokalizację na poziom Globalny albo na kanał i język i zapisują przez
  port zapisu zakresów v2 ([Dla autorów modułów i modułów nakładkowych](#after-0-110-0-authors)).
- **Klienci API.** `GET|PUT /api/v1/admin/catalog/products/:id/scoped-values` odczytują i zapisują
  jeden zakres, z warunkiem `version` (`409 VERSION_CONFLICT`). `…/scope-context`,
  `…/value-overrides` i `…/gallery/channel-roles` zostały usunięte. W każdym zapisie zakresu `null`
  oznacza wartość *celowo pustą*; aby usunąć nadpisanie, wyślij `{ "inherit": true }`. SEO produktu
  zapisuje się razem z produktem: ogólne `PUT` i `DELETE /api/v1/admin/seo/meta/product/:id`
  odpowiadają `422 VALIDATION_FAILED` (`reason: product_seo_saved_with_product`).

#### Role i uprawnienia w organizacji {#after-0-110-0-organization-roles}

- **Co się zmieniło.** Każda organizacja ma role *Administrator* i *Członek* oraz do 50 ról własnych,
  z których każda jest zbiorem uprawnień organizacji deklarowanych przez moduły. Członek ma jedną
  rolę, a to, co może zrobić, wynika z jej uprawnień: między innymi tworzenie koszyków
  (`carts.create`), ich akceptacja (`carts.approve`), zamawianie bez akceptacji
  (`carts.order_without_approval`), zarządzanie adresami (`addresses.manage`), zapytania ofertowe,
  szybkie zamówienie i listy zakupowe. Administrator organizacji zarządza rolami w storefroncie;
  operator — na karcie *Role* organizacji, z nowymi uprawnieniami `organizations:read-roles` i
  `organizations:manage-roles`.
- **Migracja.** Każdy `organization_admin` dostaje rolę *Administrator*, każdy inny członek — rolę
  *Członek*, a każdy członek organizacji osobistej — rolę *Administrator*. Tam, gdzie organizacja
  wymagała akceptacji koszyka, *Członek* nie ma `carts.order_without_approval` ani
  `quick_order.one_click`. Dawne kolumny `role` i flaga zasady akceptacji koszyka są usuwane.
- **Co zrobić.** Nadaj operatorom zarządzającym organizacjami dwa nowe uprawnienia w *Rolach
  administratorów*. Poinformuj administratorów organizacji firmowych, że mogą teraz definiować role.
- **Klienci API.** Żądania wskazują rolę przez id (`roleId`), a treść, która nadal wysyła `role`,
  dostaje `400 VALIDATION_FAILED`. Odpowiedzi zawierają `organizationRole: { id, name, kind }` i
  `permissions` zamiast `role`. Członek, którego rola nie ma uprawnienia, dostaje
  `403 ORGANIZATION_PERMISSION_REQUIRED` z nazwą tego uprawnienia. Punkty końcowe zasady akceptacji
  koszyka (`PATCH /api/v1/organization/policies/cart-approval`,
  `GET`/`PATCH /api/v1/admin/organizations/:id/cart-approval-policy`) zostały usunięte.

#### Akceptacja koszyka jest egzekwowana przy składaniu zamówienia {#after-0-110-0-cart-approval}

- **Składanie zamówienia.** Koszyk członka, którego rola nie ma `carts.order_without_approval`, a który
  nie jest `approved`, jest odrzucany przez `POST /api/v1/orders` z kodem
  `409 ORDER_CART_APPROVAL_REQUIRED`, zanim cokolwiek zostanie zarezerwowane. Dotąd takie koszyki były
  składane. Zamówienia składane z koszyka roboczego (tworzenie zamówienia w panelu, zakup jednym
  kliknięciem, zewnętrzne API zamówień) się nie zmieniają.
- **Edycja oczekującego koszyka wycofuje go.** Zmiana koszyka oczekującego na akceptację przywraca go
  do stanu *niewysłany*, a kupujący wysyła go ponownie. Administrator nie może już zaakceptować innej
  zawartości niż wysłana.
- **E-maile.** Wysyłane są `cart_approval_requested`, `cart_approved` i `cart_rejected`, w domyślnym
  języku kanału sprzedaży koszyka; można je edytować lub wyłączyć na ekranie szablonów e-maili.
- **Co zrobić.** Tam, gdzie członkowie zamawiali bez wysyłania koszyków do akceptacji, niech wysyłają
  koszyk, a osoba akceptująca go zatwierdza — albo nadaj ich roli `carts.order_without_approval`.
  Akceptacja własnego koszyka odpowiada `422 CART_APPROVAL_SELF_APPROVE`.

#### Zamówienia z panelu trafiają tylko do kanałów organizacji {#after-0-110-0-order-channels}

`POST /api/v1/admin/orders` i `POST /api/v1/admin/orders/preview` dla kanału sprzedaży, który nie jest
jednym z aktywnych przypisanych kanałów organizacji klienta, odpowiadają
`422 ORDER_SALES_CHANNEL_NOT_ALLOWED` tam, gdzie odpowiadały `201` / `200` (albo `404` dla kanału,
który nie istnieje). `GET` i `PUT /api/v1/admin/organizations/:id/sales-channels` dla organizacji
spoza zasięgu przedstawiciela handlowego odpowiadają `404`. Przed aktualizacją przypisz każdą
organizację do kanałów, w których operatorzy składają za nią zamówienia (panel *Kanały sprzedaży*
organizacji). Ta sama zasada obowiązuje teraz zamówienia przez klucz API
([Zamówienia przez klucz API](#api-key-intake-organization-channels)).

Odmowy na ścieżkach zamówień mają też własne kody zamiast `VALIDATION_FAILED`, z tym samym statusem
HTTP: `ORDER_DELIVERY_METHOD_UNAVAILABLE`, `ORDER_PAYMENT_METHOD_UNAVAILABLE`,
`ORDER_BELOW_MINIMUM_VALUE` (którego `minimum` i `subtotal` są teraz tekstami z dwoma miejscami po
przecinku, razem z `currency`), `ORDER_COMMENTS_CLOSED` i `ORDER_CLONE_NO_LINES`; podobnie sześć
odmów koszyka. Klient, który w tych przypadkach rozpoznawał `VALIDATION_FAILED`, musi rozpoznawać
nowe kody.

#### Ustawienia Biblioteki zasobów są odczytywane dla całej platformy {#after-0-110-0-assets-settings}

- Moduł odczytuje każde ustawienie `assets.*` przez ustawienia platformy, więc wartość zapisana jako
  wartość dla całej platformy zaczyna działać: adapter magazynu, magazyn lokalny, każde ustawienie
  `assets.s3.*` i `assets.gcs.*` oraz zasady wgrywania. **Wartość per kanał nie jest już
  odczytywana.** Jeśli konfigurowałeś magazyn lub zasady wgrywania per kanał, przed aktualizacją
  zapisz te same wartości jako wartość dla całej platformy, w przeciwnym razie moduł wróci do wartości
  domyślnych: magazyn lokalny w `var/assets`, dowolny typ pliku, brak limitu rozmiaru.
- `assets.s3.secret_access_key` i `assets.gcs.service_account_json` są ustawieniami typu `secret`.
  Zapisany jawnym tekstem sekret, w tym te dwa, jest szyfrowany przy pierwszym uruchomieniu, gdy
  `SETTINGS_SECRET_ENCRYPTION_KEY` jest ustawiony; to uruchomienie zapisuje w logu
  `[settings] encrypted the stored plaintext of N secret setting(s): <codes>`. Dopóki klucz nie jest
  ustawiony, każde uruchomienie zapisuje ostrzeżenie dla każdego kodu, który nadal przechowuje jawny
  tekst. Kopie zapasowe i migawki Redis wykonane przed tym uruchomieniem nadal przechowują jawny
  tekst: zmień dane uwierzytelniające, które wymienia log, jeśli te kopie są słabiej chronione niż
  same dane.
- Okres przechowywania usuniętych plików (`assets.soft_delete_retention_days`) mieści się w
  przedziale 1–3650 dni.

#### Blog: języki, adresy i autorzy {#after-0-110-0-blog}

- **Wpis lub kategoria są udostępniane tylko w przypisanych im językach**; w innym języku odpowiadają
  kodem 404. Przed aktualizacją napisz opublikowane wpisy w językach, do których są przypisane, albo
  odepnij te języki. Kategoria bez przypisanego języka jest w każdym. Publikacja jest odrzucana z
  kodem `422 BLOG_LANGUAGE_INCOMPLETE`, dopóki przypisany język nie ma nazwy lub treści.
- **Prefiks URL bloga ustawiony per kanał (`blog.url_prefix`) zaczyna działać.** Storefront
  udostępniał blog pod `/blog` niezależnie od ustawienia; teraz udostępnia go pod prefiksem, a
  `/blog/…` odpowiada `301`. Prefiks per język to `blog.url_prefix_by_language`. Niepoprawny,
  zarezerwowany lub kolidujący prefiks jest odrzucany przy zapisie.
- Wpisy i kategorie mają klucz URL per język, dawny klucz przekierowuje, dopóki jest obecny moduł
  `seo`, a **Blog → Adresy** wypisuje każdy prefiks, który kanał obsługiwał. Wpis może wskazywać
  autora — administratora z publicznym profilem autora — a listy bloga są stronicowane.

#### Rejestracja {#after-0-110-0-registration}

- **Rejestracja B2C podlega ustawieniu każdego kanału sprzedaży.** Instalacja, która włączyła ją tylko
  dla kanału domyślnego, oferowała ją w każdym kanale; od tego wydania oferuje ją tylko kanał
  domyślny, a rejestracja przez zewnętrznego dostawcę tożsamości podlega temu samemu ustawieniu.
  Ustaw wartość dla każdego kanału, który ma oferować rejestrację.
- **Wyszukiwanie firmy w rejestrach publicznych** przy rejestracji — GUS REGON, Biała Lista VAT
  Ministerstwa Finansów i VIES — jest domyślnie wyłączone
  (`organizations.registration.registry_lookup_enabled`).

#### Dokumenty: etykiety faktur i ofert w języku dokumentu {#after-0-110-0-documents}

Szablon faktury utworzony z wbudowanego układu zapisywał jego angielskie etykiety, więc polska faktura
drukowała *Paid*. Migracja opróżnia te etykiety i są one teraz drukowane w języku dokumentu. Jeśli
celowo zostawiłeś angielską etykietę, wpisz ją w bloku ponownie. Etykiety na kanwie szablonów faktur
i ofert podążają za językiem edytowanego drzewa.

#### Atrybuty treści produktu {#after-0-110-0-product-content}

Nowy typ atrybutu, **Treść kreatora stron**, przechowuje jeden dokument kreatora stron na język i
produkt, wyświetlany na karcie opisu strony produktu. Usunięcie atrybutu jest teraz odrzucane, dopóki
wartość ma nadpisanie kanału lub wariant, a wartość należąca tylko do usuniętego produktu już go nie
blokuje.

#### Formularze: nowy moduł {#after-0-110-0-forms}

Wydanie przynosi nowy pakiet, **`@endora-commerce/mod-forms`** (id modułu `forms`): kreator
formularzy, które umieszcza się na stronach CMS jako blok *Formularz*, ze zgłoszeniami, notatkami,
eksportem CSV, powiadomieniami e-mail, ochroną przed spamem (honeypot, limit zgłoszeń, opcjonalnie
Cloudflare Turnstile lub hCaptcha) i okresem przechowywania. Żaden moduł go nie wymaga, więc
aktualizacja go nie deklaruje; jak to zrobić, mówi
[Dodawanie modułu, który jest nowy w wydaniu](#adding-a-new-module). Po zadeklarowaniu jest włączony
(`forms.enabled`); nadaj rolom, które mają z niego korzystać, uprawnienia `forms:read`, `forms:write`,
`forms:entries_read`, `forms:entries_write` i `forms:entries_export`. Zob.
[Formularze](./modules/forms.md).

#### Logowanie i błędy niosą kody {#after-0-110-0-error-codes}

- Odrzucone logowanie przez zewnętrznego dostawcę (Google, Microsoft) przekierowuje do
  `/login?error=<code>` zarówno w panelu, jak i w storefroncie, nigdy ze zdaniem. Weź `admin-kit`,
  `admin-shell` i `mod-mfa` z tego samego wydania.
- Niepoprawny lub nieznany identyfikator rekordu odpowiada `404` na każdej trasie z identyfikatorem,
  tam gdzie niektóre odpowiadały `500`.
- Storefront przenosi w adresach URL kody błędów, nigdy dowolny tekst.
- Zapisane widoki listy zwrotów podlegają zasadom pozostałych list: identyfikator, który nie jest
  UUID, i prywatny widok innego administratora odpowiadają `404`, nazwy są przycinane i mają najwyżej
  160 znaków, `shared` jest wymagane w `POST`, a `DELETE` odpowiada
  `{ "data": { "deleted": "<id>" } }`.
- W `GET /api/v1/admin/audit-log/recent-activity` pole `actorKind` może mieć wartość `'customer'`.

#### W istniejącym storefroncie {#after-0-110-0-storefront}

Storefront wydania ma ekrany ról i członków organizacji, ekran akceptacji koszyka i powiadomienie o
odrzuceniu, adresy bloga per język, kody błędów w adresach URL, książkę adresową organizacji jako
jedyną książkę adresową oraz ukrywa linki modułów, gdy moduł jest wyłączony. Storefront utworzony
przez wcześniejsze wydanie nadal się renderuje, ale jego strony osobistych adresów wywołują punkty
końcowe, które odpowiadają `410 CUSTOMER_ADDRESS_BOOK_RETIRED`, a jego formularze członków i
zaproszeń wysyłają `role`, które jest odrzucane. Przenieś storefront wydania —
`git diff v0.109.0 v0.110.0 -- storefront` wypisuje każdą zmianę.

#### Zależności {#after-0-110-0-dependencies}

Nowe zależności peer, wszystkie już obecne w instancji, która uruchamia platformę:
`@endora-commerce/mod-customers` od `bullmq` i `ioredis` `^5`, `@endora-commerce/mod-quick-order` od
`ioredis` `^5` oraz `@endora-commerce/mod-import-export` od `@mikro-orm/core`,
`@mikro-orm/migrations` i `@mikro-orm/postgresql` `^6` oraz `zod` `^4`. `@endora-commerce/mod-forms`
deklaruje zależności peer takie jak każdy moduł tego rodzaju.

#### Dla autorów modułów i modułów nakładkowych {#after-0-110-0-authors}

- **Dawna rola w organizacji została usunięta** z `@endora-commerce/contracts`: `OrganizationRole`,
  `organizationRoleSchema` i `CustomerAccountRole` ustępują miejsca `OrganizationRoleRef` i
  `OrganizationRoleKind`; odczytuj i zapisuj `organizationRoleId`; zamiast `isOrgAdmin` pytaj
  `OrganizationPermissionPort` (`can`, `assert`, `isAdministrator`). Changelog
  `@endora-commerce/contracts` zawiera pełną listę zmian.
- **`catalogProductValueOverrideWritePort` i `seoMetaWritePort` zostały wycofane.** Konektor zapisuje
  przez `catalogProductScopeWritePort.applyScopes` v2: komórki `{ scope, field, value }`, odrzucane
  pojedynczo. `name` i `description` w `CatalogProductRecord` są tekstami, a czytelnik znający kanał
  rozwiązuje obowiązujące teksty przez `catalogProductAvailabilityPort.effectiveTexts`.
- **`CartWritePort.clearForCustomer` zostało usunięte**; żaden kod platformy go nie wywoływał.
- `CmsPageReadPort` zyskuje `firstSegmentsInChannel`: implementacja portu musi ją dodać.
- Nowy port platformy pozwala modułowi zredagować historię audytu zanonimizowanego podmiotu.
- `endora new module` odrzuca `--name` zapisane wielkimi literami na początku każdego słowa: zapisz
  nazwę tak, jak zdanie.

#### Wycofanie osobistej książki adresowej (wydanie 1 z 2) {#personal-address-book-retired-1}

Wydanie, które wprowadza `CUSTOMER_ADDRESS_BOOK_RETIRED`, daje każdemu klientowi **jedną** książkę
adresową — książkę jego organizacji (`specs/173-b2c-address-book-merge/`). Osobista książka adresowa
modułu `customers` (`customer_addresses`) zostaje wycofana dla wszystkich. Na żaden jej adres nie
dało się nigdy złożyć zamówienia, więc nie znika żadna działająca funkcja. Tabelę usuwa późniejsze
wydanie, drugie z dwóch, a jego migracja odmawia, dopóki zostaje w niej choćby jeden wiersz.
Dlatego najpierw przejdź przez to wydanie, tak jak opisano tutaj.

**Co się zmienia:**

- W sklepie *Moje adresy* (`/addresses`) klienta indywidualnego pokazują książkę jego organizacji
  osobistej — tę samą, którą proponuje i do której zapisuje kasa. Członek firmy ma jedną pozycję,
  *Adresy organizacji*, a `/addresses` przekierowuje go tam. Z `lib/api/customers.ts` sklepu znikają
  `listMyAddresses`, `createMyAddress`, `deleteMyAddress` i `setMyDefaultAddress`. Sklep, który z
  nich korzystał, czyta i zapisuje `/api/v1/organizations/mine/addresses`
  (`lib/api/organization.ts`).
- Każdy dawny punkt końcowy osobistej książki odpowiada `410 Gone` z kodem
  `CUSTOMER_ADDRESS_BOOK_RETIRED`, po polsku lub po angielsku, każdemu wywołującemu: `GET` i
  `POST /api/v1/me/customer/addresses`, `PATCH` i `DELETE /api/v1/me/customer/addresses/:addressId`,
  `PUT /api/v1/me/customer/addresses/:addressId/default`,
  `POST /api/v1/admin/customers/:id/addresses` oraz `PUT /api/v1/me/customer/defaults`, którego
  treść podaje `billingAddressId` lub `shippingAddressId`. `GET /api/v1/me/customer/defaults` zwraca
  adresy domyślne z książki organizacji.
- Karta *Adresy* klienta w panelu administracyjnym jest tylko do odczytu. Pokazuje książkę
  organizacji, a pod nią wiersze osobistej książki, których poniższe zadanie nie przeniosło, wraz z
  powodem.
- Gdy proces anonimizacji anonimizuje klienta indywidualnego, adresy jego organizacji osobistej też
  zostają wyczyszczone i miękko usunięte. Złożone zamówienia zachowują swoje kopie adresów.

**Zadanie.** Jednorazowe zadanie w tle w module `customers` przetwarza pozostałe wiersze osobistej
książki. Jest kolejkowane przy każdym starcie procesu, który uruchamia workery, i działa tylko
wtedy, gdy moduł `customers` jest włączony:

- wiersze klienta indywidualnego są **przenoszone** do książki jego organizacji osobistej. Adres,
  który już w niej jest, nie jest kopiowany drugi raz, a istniejący adres domyślny pozostaje
  domyślny;
- każdy inny wiersz — członka firmy, klienta indywidualnego, którego organizacja osobista została
  już zanonimizowana, albo konta, którego organizacji nie da się znaleźć — jest **usuwany**: czyszczony i miękko usuwany;
- wiersz, którego książka adresowa nie przyjmuje, na przykład z krajem, który nie jest już aktywny,
  zostaje, oznaczony powodem, i jest widoczny tylko na karcie w panelu administracyjnym.

Każdy wiersz zostawia wpis w dzienniku audytu (`customer_address.merge`, `customer_address.erased`
lub `customer_address.merge_refused`). Worker zapisuje podsumowanie na poziomie `info`, zaczynające
się od `customers: personal address book retirement finished`. Przy kolejnym starcie zadanie nie ma
już nic do zrobienia.

**Co zrobić:**

1. **Nie wyłączaj modułu `customers` i uruchom proces, który uruchamia workery**, dopóki zadanie
   się nie zakończy. Jest to każdy proces z `BACKEND_ROLE` nieustawionym albo równym `all` (wartość
   domyślna — wystarczy samo `pnpm run start`) lub `worker` (`pnpm run worker`). Proces z
   `BACKEND_ROLE=api` ani nie kolejkuje zadania, ani go nie uruchamia, więc wdrożenie, które
   rozdziela warstwy, potrzebuje działającej warstwy workerów. Gdy `customers` jest wyłączony,
   zadanie nie działa, a strony adresów i kasa działają mimo to.
2. **Spodziewaj się krótkiego okna po aktualizacji.** Od startu do pierwszego przebiegu zadania
   dawne adresy osobiste klienta indywidualnego nie są jeszcze na jego jedynej liście.
3. **Policz, co zostało.** Uruchom to zapytanie tylko do odczytu przed aktualizacją, żeby wiedzieć,
   co zrobi zadanie, i po niej, żeby potwierdzić, że się zakończyło:

   ```sql
   select
     count(*) filter (where ca.deleted_at is null)                           as live,
     count(*) filter (where ca.deleted_at is null and o.is_personal and o.deleted_at is null)       as live_b2c,    -- moved by the job
     count(*) filter (where ca.deleted_at is null
                        and (o.is_personal = false or o.deleted_at is not null))                     as live_erased, -- company members and anonymized personal orgs: erased by the job
     count(*) filter (where ca.deleted_at is null and o.id is null)          as live_no_org    -- erased by the job
   from customer_addresses ca
   join customer_accounts acc on acc.id = ca.customer_account_id
   left join organizations o on o.id = acc.organization_id;
   ```

   Po zakończeniu zadania `live` równa się liczbie wierszy nieprzeniesionych
   (`select count(*) from customer_addresses where deleted_at is null and merge_refusal is not null`).
   Wydanie, które usuwa tabelę, wymaga, żeby `live` wynosiło `0`.
4. **Zdecyduj o każdym nieprzeniesionym wierszu.** Usuń przyczynę — na przykład ponownie aktywuj
   kraj — a potem zdejmij oznaczenie
   (`update customer_addresses set merge_refusal = null where id = '…'`), a zadanie spróbuje ponownie
   przy następnym starcie. Albo przyjmij, że adres przepada
   (`delete from customer_addresses where merge_refusal is not null`): klient może wpisać go ponownie
   w kasie.
5. **Klienci API**, którzy wywoływali punkty końcowe osobistej książki, przechodzą na
   `/api/v1/organizations/mine/addresses`. Zapis wymaga uprawnienia organizacji `addresses.manage`,
   które klient indywidualny, jako administrator swojej organizacji osobistej, zawsze ma.
   **Autorzy modułów:** `@endora-commerce/contracts` nie eksportuje już `CustomerAddressReadPort`,
   `CustomerAddressRecord`, `customerAddressInputSchema` ani `ERROR_CODES.CUSTOMER_ADDRESS_NOT_FOUND`,
   portu `customerAddressReadPort` już nie ma, a `AddressServicePort` zyskuje
   `anonymizeForOrganization`.

#### Usunięte konta klientów są anonimizowane według harmonogramu {#customer-anonymization-sweep}

Wydanie, które wprowadza kolejkę `customers.anonymization.sweep`, uruchamia zadanie anonimizacji po
okresie przechowywania, które wcześniejsze wydania zbudowały, ale nigdy nie uruchamiały (zgłoszenie
#677). Do tej pory miękko usunięte konto klienta zachowywało dane osobowe bezterminowo, niezależnie
od `customers.deletion_retention_days`. Od tego wydania konto usunięte dawniej niż okres
przechowywania (domyślnie 365 dni) jest trwale anonimizowane: usuwane są jego adres e-mail, imię i
nazwisko, hasło oraz wartości pól niestandardowych, a w przypadku klienta indywidualnego także jego
organizacja osobista i jej zapisane adresy. Złożone zamówienia zachowują swoje kopie adresów. Dla
każdego konta wysyłane jest zdarzenie `customer_account.anonymized.v1`, więc moduły, które go
nasłuchują, na przykład `forms`, usuwają dane, które dla niego przechowują.

**Kiedy następuje pierwszy przebieg.** Zadanie to harmonogram zadań BullMQ uruchamiany raz dziennie.
Działa tylko w procesie, który obsługuje kolejki (`BACKEND_ROLE` nieustawione, `all` albo `worker`),
i tylko wtedy, gdy moduł `customers` jest włączony. Pierwsze uruchomienie workera po aktualizacji
instaluje harmonogram, a **jego pierwszy przebieg startuje natychmiast**. Kolejne uruchomienia
zachowują istniejący harmonogram i nie wywołują dodatkowego przebiegu. Każde konto, któremu okres
przechowywania upłynął przed dniem aktualizacji, zostaje więc zanonimizowane w ciągu kilku minut od
pierwszego uruchomienia workera. **Tego nie da się cofnąć**, a konta po upływie okresu nie można już
przywrócić (`409 CUSTOMER_RESTORE_WINDOW_ELAPSED`), niezależnie od tego, czy zadanie już do niego
dotarło.

**Usuwana jest też historia audytu każdego zanonimizowanego konta** (zgłoszenie #844). Dotyczy to
wpisów o koncie, a w przypadku klienta indywidualnego także o jego organizacji osobistej i jej
adresach. Każdy wpis zachowuje akcję, wykonawców, czas i obiekt, ale zapisane wartości osobowe
zmieniają się w `[erased]`, podobnie jak adres IP i identyfikator przeglądarki (user agent) we
wpisach, które klient zapisał sam. Tego również nie da się cofnąć. Każde konto otrzymuje jeden wpis
`audit.redacted`. Regułę opisuje dokumentacja modułu dziennika audytu, w sekcji *Usuwanie danych
przy anonimizacji*.

**Co zrobić:**

1. **Policz konta, które zanonimizuje pierwszy przebieg.** Przed aktualizacją uruchom to zapytanie
   (tylko do odczytu). Zastąp `365` swoją wartością `customers.deletion_retention_days`, ustawioną
   dla wszystkich kanałów albo dla kanału domyślnego; zadanie odczytuje wartość kanału domyślnego:

   ```sql
   select count(*) as due
   from customer_accounts
   where deleted_at is not null
     and anonymized_at is null
     and deleted_at < now() - interval '365 days';
   ```

2. **Aby zachować któreś z nich, wydłuż okres przechowywania przed aktualizacją.** Podniesienie
   `customers.deletion_retention_days` (dla wszystkich kanałów albo przynajmniej dla kanału
   domyślnego) powyżej wieku najstarszego usunięcia, które chcesz zachować, przywraca te konta do
   okresu przechowywania, więc pierwszy przebieg ich nie rusza i można je przywrócić. To jedyny
   sposób, by zachować konto: przywrócenie jest odrzucane po upływie okresu, a późniejsze obniżenie
   wartości anonimizuje je w najbliższym dziennym przebiegu.
3. **Przywróć konta, które chcesz zachować**, a potem, jeśli wydłużyłeś okres, ustaw go z powrotem
   na wybraną wartość.
4. **Po pierwszym przebiegu** worker zapisuje w logu na poziomie `info` komunikat
   `customers: anonymization sweep finished` z liczbą zanonimizowanych kont, a każde konto ma wpisy
   audytu `customer_account.anonymized` i `audit.redacted`. Konto, którego nie udało się zanonimizować, jest zgłaszane
   z identyfikatorem w ostrzeżeniu (`customers: the anonymization sweep failed; the next tick
   retries`) i ponawiane następnego dnia. Powyższe zapytanie zwraca wtedy `0`.

#### Zamówienia przez klucz API trafiają tylko do kanałów organizacji {#api-key-intake-organization-channels}

Wydanie, które zawiera tę zmianę, stosuje do zewnętrznego API zamówień
(`POST /api/v1/external/orders`, zgłoszenie #699) tę samą zasadę co przy tworzeniu zamówienia w
panelu. Klucz API jest powiązany z organizacją i kanałem sprzedaży, a zamówienie złożone tym kluczem
musi teraz trafić do jednego z **aktywnych przypisanych** kanałów tej organizacji. Warunek jest
sprawdzany przy każdym składaniu zamówienia, a nie przy wydaniu klucza. Dotąd przyjmowanie
zamówień tego nie sprawdzało. Klucz, którego organizacja nie jest przypisana do kanału klucza albo
została od niego później odłączona, dostaje teraz odpowiedź `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`
(„This sales channel is not one of the organization's active sales channels.”) i nic nie zostaje
zapisane: nie powstaje zamówienie, a koszyk konta serwisowego się nie zmienia. Wyłączony kanał
powiązany z kluczem był odrzucany już wcześniej, odpowiedzią `400 INACTIVE_SALES_CHANNEL`.

**Po aktualizacji:**

1. **Sprawdź, które klucze zostaną odrzucone.** Uruchom to zapytanie tylko do odczytu. Każdy
   wiersz to aktywny klucz z zakresem `orders:write`, którego organizacja nie jest przypisana do
   kanału klucza:

   ```sql
   select k.id, k.name, o.name as organization, sc.code as channel, sc.active as channel_active
   from api_keys k
   join sales_channels sc on sc.id = k.sales_channel_id
   left join organizations o on o.id = k.organization_id
   where k.status = 'active'
     and k.scopes::jsonb ? 'orders:write'
     and k.organization_id is not null
     and not exists (
       select 1 from sales_channel_organizations sco
       where sco.sales_channel_id = k.sales_channel_id
         and sco.organization_id = k.organization_id
     )
   order by k.name;
   ```

2. **Popraw każdy wiersz na jeden z dwóch sposobów.** Przypisz kanał do organizacji (*Kanały
   sprzedaży* organizacji w panelu administracyjnym), jeśli organizacja rzeczywiście w nim kupuje,
   albo powiąż klucz z jednym z kanałów organizacji: wydaj nowy klucz powiązany z tym kanałem,
   przekaż go integracji i unieważnij stary. Powiązania istniejącego klucza nie da się edytować.
3. **Uruchom zapytanie ponownie.** Gdy nie zwraca żadnego wiersza, każda integracja może składać
   zamówienia.

#### Pozycje zapytań ofertowych mają walutę swojego kanału {#quote-line-currency}

Do tego wydania każda pozycja zapytania ofertowego była zapisywana z walutą `PLN`, niezależnie od
domyślnej waluty kanału sprzedaży, w którym zapytanie złożono (zgłoszenie #303). Od tego wydania
pozycje nowego zapytania mają domyślną walutę tego kanału. Jest ona ustalana raz, przy tworzeniu
zapytania — przez klienta albo przez operatora w jego imieniu — i zachowywana przy każdej
późniejszej edycji, wersji sprzedawcy i ponownym złożeniu. Listy zapytań ofertowych pokazują
zapytanie bez pozycji w walucie jego kanału.

**Istniejące zapytania nie są zmieniane.** Ich ceny wpisano i uzgodniono na ekranach, które
podawały PLN, więc zmiana etykiety zmieniłaby znaczenie dawnych ofert. Zapytanie już zapisane
zachowuje `PLN` w swoich pozycjach, podobnie jak jego ponowne złożenie. Instancja, której wszystkie
kanały sprzedaży używają PLN, nie musi nic robić.

**Co zrobić:** wypisz zapytania ofertowe złożone w kanale, którego domyślną walutą nie jest PLN. To
zapytanie, tylko do odczytu, pokazuje każde z nich wraz z walutą kanału i walutami, w których
zapisano jego pozycje:

```sql
select qr.id, qr.business_id, qr.status, qr.created_at,
       sc.code as channel, sc.default_currency as channel_currency,
       array_agg(distinct qi.line_currency) as line_currencies
from quote_requests qr
join sales_channels sc on sc.id = qr.sales_channel_id
left join quote_request_items qi on qi.quote_request_id = qr.id
where sc.default_currency <> 'PLN'
group by qr.id, sc.code, sc.default_currency
order by qr.created_at;
```

Każde zwrócone zapytanie przejrzyj z jego sprzedawcą. Nie ma automatycznej korekty: zmiana waluty
zapisanego zapytania jest decyzją o tym, co znaczyły jego ceny, więc podejmuj ją dla każdego
zapytania osobno, ręcznie i tylko wtedy, gdy sprzedawca potwierdzi, że ceny miały być w walucie
kanału.

#### Wymóg weryfikacji dwuetapowej w roli jest egzekwowany {#role-two-factor-enforced}

Wydanie, które wprowadza `MFA_REQUIRED_FOR_ROLE_TWO_FACTOR`, sprawia, że pole roli **Wymaga
weryfikacji dwuetapowej od przypisanych użytkowników** (`requiresTwoFactor`) działa zgodnie z
opisem (zgłoszenie #349). Do tej pory było zapisywane, wyświetlane i edytowane, ale żadne
logowanie go nie odczytywało. Od tego wydania posiadacz takiej roli loguje się z drugim
składnikiem, tak jak `mfa.admin.totp_enforced` wymaga tego od każdego administratora. Działanie
opisuje strona modułu użytkowników panelu, sekcja *Role wymagające weryfikacji dwuetapowej*.

**Zmiana zachowania po aktualizacji:**

- Operator mógł zaznaczyć to pole w przekonaniu, że już działa. Przy następnym logowaniu każdy
  posiadacz takiej roli, który nie skonfigurował weryfikacji dwuetapowej, zostanie przeprowadzony
  przez jej konfigurację i dostanie sesję dopiero po niej; posiadacz, który ją skonfigurował,
  zostanie poproszony o kod. Logowanie przez Google i Microsoft działa tak samo.
- **Sama aktualizacja nikogo nie wylogowuje.** Sesje kończą się dopiero wtedy, gdy wymóg zaczyna
  kogoś obowiązywać po aktualizacji: gdy w roli zostanie zaznaczone pole albo gdy taka rola
  zostanie nadana administratorowi bez skonfigurowanej weryfikacji. Posiadacze zalogowani przed
  aktualizacją zachowują sesje do ich wygaśnięcia lub wylogowania.
- Modułu MFA nie można wyłączyć, dopóki którakolwiek rola wymaga weryfikacji dwuetapowej: ekran
  modułów odpowiada `409 MFA_DEACTIVATION_BLOCKED` i podaje te role. Najpierw odznacz pole w tych
  rolach. Gdy MFA jest wyłączone, pola nie można zaznaczyć.
- **Włączenie Admin UI — enforce two-step verification (`mfa.admin.totp_enforced`) teraz
  wylogowuje administratorów**, tak jak zaznaczenie pola w roli (zgłoszenie #349). Wcześniej
  działało dopiero przy następnym logowaniu każdego administratora, które mogło nastąpić za
  trzydzieści dni. Teraz każdy administrator bez skonfigurowanej weryfikacji dwuetapowej zostaje od
  razu wylogowany, z wyjątkiem sesji, z której wprowadzono zmianę; **Ustawienia** najpierw pytają o
  potwierdzenie i podają, ilu ich jest. Sama aktualizacja nikogo nie wylogowuje.

**Przed aktualizacją:**

1. **Sprawdź, kto zostanie poproszony o konfigurację weryfikacji dwuetapowej.** Uruchom to
   zapytanie tylko do odczytu. Każdy wiersz to rola, która jej wymaga, z liczbą jej aktywnych
   administratorów i liczbą tych, którzy jej nie skonfigurowali:

   ```sql
   select r.code,
          count(u.id) as admins,
          count(u.id) filter (where e.id is null) as not_enrolled
   from admin_roles r
   join admin_users u on u.admin_role_id = r.id and u.deleted_at is null
   left join mfa_enrolments e
     on e.subject_type = 'admin' and e.subject_id = u.id and e.status = 'active'
   where r.requires_two_factor
   group by r.code
   order by r.code;
   ```

2. **Sprawdź, czy da się skonfigurować drugi składnik.** Bez `MFA_SECRET_ENCRYPTION_KEY` nie da
   się zarejestrować ani sprawdzić drugiego składnika, więc wymóg **nie jest stosowany**:
   posiadacze logują się samym hasłem, jak przed aktualizacją. Ekran ról pokazuje pod polem
   *Nie obowiązuje: brak klucza szyfrowania*, a backend przy każdym starcie zapisuje błąd z nazwami
   ról i liczbą ich administratorów bez drugiego składnika. Ustaw klucz i uruchom backend ponownie,
   jeśli wymóg ma obowiązywać; w przeciwnym razie odznacz pole w tych rolach, aby ekran pokazywał
   to, co faktycznie się dzieje (zobacz
   [Wymuszona weryfikacja dwuetapowa bez klucza szyfrowania](#admin-two-step-without-key)).
3. **Zachowaj co najmniej jednego administratora, który może się zalogować.** Jeśli Twoja rola
   jest wśród wierszy, skonfiguruj weryfikację dwuetapową przed aktualizacją (*Bezpieczeństwo
   konta* w panelu administracyjnym) albo upewnij się, że administrator innej roli może się
   zalogować i zmienić rolę.

#### Odstąpienie konsumenta zwraca koszt dostawy i dopłatę {#withdrawal-refunds-charges}

Przy odstąpieniu konsumenta od umowy sprzedawca musi zwrócić wszystkie otrzymane płatności, w tym
koszt dostawy (art. 13 ust. 1 dyrektywy 2011/83/UE; art. 32 ust. 1 ustawy o prawach konsumenta).
Do tego wydania zwrot B2C zwracał tylko towar, więc koszt dostawy i dopłata za płatność zostawały
w sklepie i na fakturze (zgłoszenie #876).

Od tego wydania zwrot, z którym wraca ostatnia sztuka zamówienia B2C, zwraca też koszt dostawy
i dopłatę za płatność zamówienia. Zamówienie B2C to zamówienie, którego organizacja jest organizacją
osobistą. Formularz rozliczenia wypełnia obie kwoty w całości, gdy sprawę otwarto w ciągu 14 dni od
zakończenia realizacji zamówienia albo w terminie `returns.free_return_days` kanału, jeśli ten jest
dłuższy. Po tym terminie kwoty zaczynają się od 0 i możesz je podnieść do tego, co zapłacono.
Zwrot częściowy, reklamacja i zwrot klienta firmowego działają bez zmian.

**Co się dla ciebie zmienia:**

- Sprawa B2C zamykająca odstąpienie przekazuje więcej pieniędzy niż suma jej pozycji. Jej
  `totalRefundAmount` obejmuje opłaty.
- Klient API, który rozlicza taką sprawę bez `deliveryRefundAmount` i `surchargeRefundAmount`,
  zwraca kwoty z formularza. Wyślij `0`, żeby nie zwracać żadnej z nich, albo niższą kwotę, gdy
  klient wybrał droższą dostawę niż najtańszy zwykły sposób (art. 13 ust. 2).
- W zamówieniu z fakturą korekta zwraca dostawę i dopłatę w osobnych pozycjach. W zamówieniu bez
  faktury faktura nalicza tylko to, co zostało z każdej opłaty. Zamówienie B2C zwrócone w całości
  nie jest fakturowane.

Migracja `20261108T125405_returns_case_charge_refunds.ts` dodaje do `return_cases` cztery kolumny,
domyślnie `0.00`. Sprawy rozliczone przed aktualizacją pozostają bez zmian, a platforma nie zwraca
za nie opłat wstecz.

**Zamówienia już zwrócone w całości.** Aby znaleźć zamówienia B2C zwrócone w całości przed
aktualizacją, w których nie zwrócono dostawy ani dopłaty, uruchom po aktualizacji to zapytanie
(tylko do odczytu):

```sql
with returned as (
  select rc.order_id, rci.order_item_id, sum(rci.quantity) as quantity
  from return_cases rc
  join return_case_items rci on rci.return_case_id = rc.id
  where rc.kind = 'return'
    and rc.resolution_type in ('refund', 'credit')
  group by rc.order_id, rci.order_item_id
),
returned_in_full as (
  select oi.order_id
  from order_items oi
  left join returned r on r.order_id = oi.order_id and r.order_item_id = oi.id
  group by oi.order_id
  having bool_and(coalesce(r.quantity, 0) >= oi.quantity)
)
select o.id as order_id,
       o.placed_at,
       o.currency,
       o.delivery_total,
       coalesce((o.payment_method_snapshot ->> 'additionalPrice')::numeric, 0) as payment_surcharge
from orders o
join returned_in_full f on f.order_id = o.id
join organizations org on org.id = o.organization_id
where org.is_personal
  and (o.delivery_total > 0
       or coalesce((o.payment_method_snapshot ->> 'additionalPrice')::numeric, 0) > 0)
  and not exists (
    select 1 from return_cases rc
    where rc.order_id = o.id
      and (rc.approved_delivery_refund > 0 or rc.approved_surcharge_refund > 0)
  )
order by o.placed_at;
```

Każdy wiersz to zamówienie, którego każda pozycja wróciła w zwrotach rozliczonych zwrotem pieniędzy
albo zasileniem limitu, a którego dostawy ani dopłaty nie zwróciła żadna sprawa. Zdecyduj dla
każdego z nich, czy zwrócić je ręcznie, na przykład przelewem, i odnotuj to w zamówieniu.

#### Wymuszona weryfikacja dwuetapowa bez klucza szyfrowania {#admin-two-step-without-key}

Wydanie, które zawiera `MFA_ENFORCEMENT_UNAVAILABLE`, usuwa blokadę dostępu (zgłoszenie #930). Bez
`MFA_SECRET_ENCRYPTION_KEY` moduł MFA nie może skonfigurować drugiego składnika: nie udostępnia ani
kroku konfiguracji, ani kroku wpisania kodu. Mimo to przy włączonym ustawieniu **Admin UI — enforce
two-step verification** (`mfa.admin.totp_enforced`) logowanie nadal kierowało każdego
administratora bez drugiego składnika do kroku konfiguracji, którego nie dało się ukończyć, więc
żaden z nich nie mógł się zalogować.

**Zmiana zachowania po aktualizacji:**

- Włączenie `mfa.admin.totp_enforced` jest odrzucane, dopóki klucz nie jest ustawiony:
  `409 MFA_ENFORCEMENT_UNAVAILABLE`, z `details.reason: 'encryption_key_missing'`. Wyłączenie
  ustawienia jest zawsze dozwolone, podobnie jak ponowne zapisanie go, gdy jest już włączone.
- **Na instancji, na której ustawienie jest już włączone, a klucz nie jest ustawiony**, ustawienie
  nie jest stosowane: administratorzy bez drugiego składnika logują się hasłem, tak jak przy
  wyłączonym ustawieniu. Samo ustawienie się nie zmienia. **Ustawienia** pokazują pod nim
  komunikat *Nie obowiązuje: brak klucza szyfrowania* (odczyty ustawień w API zawierają
  `notice.code: 'encryption_key_missing'`), a backend zapisuje błąd w logu przy każdym starcie,
  dopóki klucz nie zostanie ustawiony albo ustawienie wyłączone. Wcześniej ci administratorzy nie
  mogli się w ogóle zalogować.
- Na instancji z kluczem nic się nie zmienia: wymuszanie działa jak dotąd.
- **Bez klucza drugi składnik nie jest wymagany w ogóle** (zgłoszenie #948):
  - wymóg weryfikacji dwuetapowej w roli również nie jest stosowany; ekran ról pokazuje pod polem
    ten sam komunikat (odczyt roli zawiera `twoFactorNotice.code: 'encryption_key_missing'`), a
    błąd zapisywany przy każdym starcie podaje te role (zobacz
    [Wymóg weryfikacji dwuetapowej w roli jest egzekwowany](#role-two-factor-enforced));
  - administratorzy i klienci, którzy skonfigurowali weryfikację dwuetapową, gdy klucz był
    ustawiony, nie są proszeni o kod, bo nic nie może go sprawdzić. Wcześniej nie mogli się w ogóle
    zalogować. Backend przy każdym starcie zapisuje błąd z liczbą takich rejestracji;
  - nikt nie zostaje wylogowany z powodu otrzymania roli, która wymaga weryfikacji dwuetapowej.
  - bez klucza klienci również nie są proszeni o drugi składnik, niezależnie od tego, czy go
    zarejestrowali, czy obowiązuje ich wymuszanie w sklepie lub w organizacji.

**Po aktualizacji,** jeśli pojawi się komunikat albo błąd w logu, ustaw `MFA_SECRET_ENCRYPTION_KEY`
(zobacz [listę kontrolną pierwszego wdrożenia](./deployment/first-deployment-checklist.md)) i
uruchom backend ponownie, aby wymuszanie znów działało, albo wyłącz to ustawienie w
**Ustawieniach** i odznacz pole w rolach. Ustaw ten klucz, z którym utworzono rejestracje:
rejestracji utworzonej innym kluczem nie da się nim sprawdzić.

#### Terminy zwrotu liczą się od realizacji zamówienia {#return-window-from-completion}

Wydanie, które zawiera tę zmianę, zapisuje, kiedy zamówienie zostało zrealizowane
(`orders.completed_at`, zgłoszenie #905), i od tej chwili liczy terminy zwrotu. Dotąd liczyły się od
ostatniej edycji zamówienia, która przesuwała się do przodu przy każdej zmianie zrealizowanego
zamówienia. Migracja wypełnia nową kolumnę wartością `updated_at` każdego zrealizowanego zamówienia —
chwilą, według której te zamówienia były oceniane wcześniej — więc w chwili aktualizacji nic się nie
zmienia dla istniejących zamówień.

Od tej pory zmieniają się dwie rzeczy:

- **Dni kalendarzowe.** Okres bezpłatnego zwrotu (`returns.free_return_days`) kończy się teraz z
  końcem ostatniego dnia kalendarzowego, a ostatni dzień przypadający w sobotę lub niedzielę
  przesuwa się na poniedziałek. Wcześniej kończył się dokładnie `free_return_days × 24 h` po chwili
  odniesienia. Sprawa może teraz kwalifikować się do bezpłatnego zwrotu do jednego dnia później niż
  dotąd (do trzech przy weekendzie), nigdy wcześniej.
- **Strefa czasowa.** Dni liczy się w nowym ustawieniu `returns.time_zone` (domyślnie
  `Europe/Warsaw`, ustawiane także dla kanału sprzedaży).

**Po aktualizacji:**

1. **Jeśli sklep nie działa w strefie `Europe/Warsaw`**, ustaw `returns.time_zone` na jego strefę,
   np. `Europe/Berlin`, na ekranie ustawień w panelu (grupa *Zwroty*).
2. **Poproś operatorów, by realizowali zamówienie, gdy towar został doręczony.** Termin konsumenta na
   odstąpienie od umowy liczy się od realizacji zamówienia, bo platforma nie zna daty doręczenia.

#### Odstąpienie konsumenta rozlicza się zwrotem pieniędzy, chyba że zapisano zgodę {#consumer-withdrawal-consent}

Wydanie z tą zmianą oznacza każdy zwrot zgłoszony przez konsumenta jako **odstąpienie konsumenta od
umowy** (zgłoszenie #905): zwrot organizacji osobistej zgłoszony w terminie na odstąpienie, w
dłuższym okresie bezpłatnego zwrotu kanału albo w 7 dniach karencji po nich. Taką sprawę rozlicza
się zwrotem tym samym sposobem płatności, chyba że konsument zgodził się na inny (dyrektywa 2011/83
art. 13 ust. 1), dlatego:

- **Środki na przyszłe zamówienia, wymiana i naprawa wymagają zapisanej zgody konsumenta.** Bez niej
  rozliczenie odpowiada `422 RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED`. Operator zapisuje zgodę
  wraz z dowodem w panelu *Odstąpienie konsumenta od umowy* sprawy.
- **Zwrot pieniędzy proponuje sposób płatności zamówienia.** Inny jest przyjmowany z ostrzeżeniem, a
  wpis rozliczenia w dzienniku zdarzeń to odnotowuje.

Zwroty firm i reklamacje się nie zmieniają. **Sprawy zgłoszone przed aktualizacją nie są
klasyfikowane**: rozlicza się je jak dotąd. Otwarte sprawy sklasyfikuje jedno z kolejnych wydań.

**Po aktualizacji:** poinformuj operatorów rozliczających zwroty, że środki na przyszłe zamówienia,
wymiana albo naprawa dla konsumenta wymagają teraz najpierw zapisania zgody, a w dowodzie należy
wskazać, gdzie konsument się zgodził (e-mail, zgłoszenie).

Ta sekcja została napisana 2026-11-09 na gałęzi wydania `release/version-0.110.0`, na podstawie
changesetów wydania zestawionych z jego migracjami i manifestami; wpisy od *Wycofania osobistej
książki adresowej* do *Odstąpienia konsumenta rozliczanego zwrotem pieniędzy* zostały napisane
wcześniej, przez pull requesty, które wprowadziły każdą zmianę. W chwili jej pisania żadna instancja
nie była zaktualizowana poleceniem `pnpm run upgrade 0.110.0`; kolejność kroków i zmiany w
storefroncie nie zostały wypróbowane.

### Po aktualizacji do wydania 0.111.0 {#after-0-111-0}

`pnpm run upgrade 0.111.0` przenosi pakiety wydania z `0.110.0` i stosuje jego migracje —
dwadzieścia cztery dla modułów z wcześniejszych wydań (każda działa tam, gdzie zadeklarowano jej
moduł) i jeszcze jedną dla nowego modułu `customer_notifications`, która działa dopiero wtedy, gdy
instancja go zadeklaruje. **Najstarsza wersja, z której można aktualizować, to `0.100.0`**: na
starszej bazie pierwsza migracja `organizations` odmawia działania i niczego nie zmienia. **Dwie
migracje mogą odmówić działania na istniejących danych, a jedna blokuje tabelę na czas jej
przepisania**, więc przed migracją przeczytaj [Numery NIP](#after-0-111-0-tax-ids). Poza tym wydanie
wyprowadza wartości najemców z dziennika audytu platformy moduł po module, stosuje jedną regułę
zasięgu przedstawiciela handlowego na wszystkich ekranach panelu, zapisuje język wiadomości e-mail
każdego konta klienta, kończy logowanie przez Google i Microsoft na własnym hoście storefrontu,
restartuje backend, który przestał odpowiadać, i dodaje centrum powiadomień kupującego. Kroki
poniżej mówią, co zrobić i w jakiej kolejności; każdy wpis po nich jest samodzielny, więc przeczytaj
te, które dotyczą używanych przez Ciebie części platformy.

#### Co zrobić i w jakiej kolejności {#after-0-111-0-steps}

Przed aktualizacją:

1. **Sprawdź wersję, z której aktualizujesz.** Instancję starszą niż `0.100.0` najpierw zaktualizuj do
   wydania `0.100.x`–`0.110.x` ([Numery NIP](#after-0-111-0-tax-ids)).
2. **Znajdź organizacje, których numery NIP po normalizacji staną się jednym numerem**, i nadaj każdej
   własny. `Migration20261110T183238OrganizationsTaxIdNormalise` odmawia działania i niczego nie
   zmienia, dopóki takie zostają ([Numery NIP](#after-0-111-0-tax-ids)).
3. **Zaplanuj okno serwisowe dla `organizations`.** `Migration20261110T135941OrganizationsTaxIdScope`
   dodaje zapisywaną kolumnę generowaną, co przepisuje tabelę pod blokadą wyłączną.
4. **Upewnij się, że rola uruchamiająca migracje może utworzyć rozszerzenie `btree_gist`**, albo utwórz
   je raz jako superużytkownik: `create extension if not exists btree_gist;`. Instancja, która
   uruchomiła `0.110.0`, już je ma.
5. **Zatrzymaj wszystkie procesy poprzedniego wydania przed migracją**, API i workery. `quote_requests`
   usuwa tabelę, do której poprzednie wydanie zapisuje, a `organizations` zezwala na pustą wartość
   `organizations.tax_id` i przepisuje każdą wartość.

Sama aktualizacja:

6. **Uruchom `pnpm run upgrade 0.111.0`.** `setup` stosuje migracje moduł po module, w kolejności
   zależności modułów, a migracje każdego modułu w kolejności ich znaczników czasu. Według modułów:

   | Migracja | Moduł | Co robi |
   | --- | --- | --- |
   | `Migration20261110T140633CoreSchemaExtensionsLedger` | `core` | Tabela `schema_extensions`: kolumny i indeksy dodane przez zadeklarowane rozszerzenie schematu — zob. [Rozszerzenia schematu](#schema-extensions-instance-command) |
   | `Migration20261112T124348CoreCommandOutbox` | `core` | Tabela `command_outbox`: dostarczenia hooków po zatwierdzeniu, które Command jest winien, dostarczane co najmniej raz |
   | `Migration20261114T003519LanguagesDictionaryColumns` | `languages` | Tworzy `languages.native_label`, `is_rtl` i `fallback_code`, gdzie nie utworzyła ich starsza migracja innego modułu; na instancji, która je ma, nic się nie zmienia |
   | `Migration20261114T002913AdminUsersPreferredLanguage` | `admin_users` | Tworzy `admin_users.preferred_language`, gdzie jej brakuje; na instancji, która ją ma, nic się nie zmienia |
   | `Migration20261115T190121AdminUsersImpersonationReasons` | `admin_users` | Tabela `admin_impersonation_reasons`, pusta — zob. [Powody impersonacji](#impersonation-reason-store) |
   | `Migration20261116T131329AdminUsersImpersonationReasonAttribution` | `admin_users` | Ograniczenie D-187 przypisania do organizacji na `admin_impersonation_reasons` (wiersz konta wskazuje jego organizację); obie kolumny są już `not null`, więc żaden wiersz go nie narusza |
   | `Migration20261109T144721OrganizationsReachGovernor` | `organizations` | Tabela `organization_reach_governor`, wypełniona ze ścieżki każdej organizacji i przypisań przedstawicieli handlowych — zob. [Zasięg przedstawiciela](#sales-rep-reach-async-helpers) |
   | `Migration20261110T135922OrganizationsPersonalTaxIdRemoval` | `organizations` | **Czyści zastępczy NIP każdej organizacji osobistej** i zapisuje jej konto w `personal_account_id`; odmawia poniżej `0.100.0` — zob. [Numery NIP](#after-0-111-0-tax-ids) |
   | `Migration20261110T135941OrganizationsTaxIdScope` | `organizations` | Zapisywana kolumna generowana `organizations.root_id` (**przepisuje tabelę pod blokadą wyłączną**), `btree_gist` i zakres NIP instalacji, `global` |
   | `Migration20261110T173752OrganizationsTaxIdWriteLock` | `organizations` | Wyzwalacz, dzięki któremu dwa zapisy jednego NIP-u wykonują się po kolei |
   | `Migration20261110T183238OrganizationsTaxIdNormalise` | `organizations` | Przepisuje każdy NIP bez spacji i myślników, wielkimi literami; **odmawia, dopóki dwie organizacje miałyby jeden numer** |
   | `Migration20261115T145934CustomerAccountsPreferredLanguage` | `customer_accounts` | Kolumna `customer_accounts.preferred_language` dopuszczająca pustą wartość, bez uzupełniania — zob. [Język wiadomości e-mail](#after-0-111-0-email-language) |
   | `Migration20261106T094044CustomFieldsDefinitionCustomerInputAdminAccess` | `custom_fields` | Miejsca, w których kupujący podaje wartość pola dodatkowego, i dostęp w panelu; istniejące definicje zachowują się jak dotąd |
   | `Migration20261114T000706CatalogCategoryMainImage` | `catalog` | Tworzy `categories.main_image_asset_id`, gdzie jej brakuje |
   | `Migration20261110T073922PriceListsValueChanges` | `price_lists` | Tabela `price_list_value_changes`: własna historia cen zmienionych przez polecenia cennika |
   | `Migration20261115T065605InventoryAvailabilityNotificationScope` | `inventory` | Kanał sprzedaży i język, w których zapisano subskrypcję powiadomienia o dostępności; starsze subskrypcje mają `NULL`, a ich e-mail zachowuje globalną nazwę produktu |
   | `Migration20261115T182156InventoryAvailabilityNotificationNotifiedStatus` | `inventory` | Oznacza jako `notified` subskrypcje, które worker stanów zużył, ale zostawił jako `queued` |
   | `Migration20261110T143322OrdersOrderExternalReferences` | `orders` | Tabela `order_external_references`, pusta |
   | `Migration20261114T001851PaymentsProcessColumns` | `payments` | Tworzy `payments.provider_details`, `failure_reason` i `attempt_no`, gdzie ich brakuje |
   | `Migration20261113T081826QuoteRequestsNotificationsRedesign` | `quote_requests` | **Usuwa `quote_request_notification_events`** (zapisywaną przy każdym przejściu, nieczytaną przez nic) i tworzy rekordy dostarczeń `quote_request_notifications`; żaden wiersz nie jest przenoszony |
   | `Migration20261109T163616CrmOpportunityValueChanges` | `crm` | Tabela własnej historii wartości szansy sprzedażowej — zob. [Wartości szans](#crm-audit-names-only) |
   | `Migration20261110T054810TasksValueChanges` | `tasks` | Tabela własnej historii wartości zadania — zob. [Wartości zadań](#tasks-audit-names-only) |
   | `Migration20261114T145439ProjectsStageAlertInterrupted` | `projects` | Wynik `interrupted` dla alertu terminu etapu, którego przebieg się przerwał |
   | `Migration20261114T153132ProjectsConfigurationVersions` | `projects` | Tokeny wersji, które odrzucają nieaktualną edycję konfiguracji projektu |

   Zadeklarowanie `customer_notifications` dodaje `Migration20261113T082045CustomerNotificationsInit`,
   która tworzy tylko własną tabelę modułu (krok 9).

Po aktualizacji, zanim instancja znów przyjmie ruch:

7. **Przenieś storefront.** Storefront skopiowany z wcześniejszego wydania nie ma tras przekazania
   logowania federacyjnego, bez których każde logowanie klienta przez Google lub Microsoft jest
   odrzucane ([Logowanie federacyjne](#federated-sign-in-storefront-handoff)), jednego przycisku
   *Zapisz zmiany* listy zakupów, centrum powiadomień ani wiersza języka wiadomości e-mail na stronie
   konta. Najkrótsza droga to przeniesienie storefrontu wydania w całości — `git diff v0.110.0 v0.111.0
   -- storefront` w repozytorium platformy wypisuje każdą zmianę.
8. **Ustaw `ADMIN_BASE_URL` na pełny adres panelu**, jeśli backend odmawia startu, wskazując tę zmienną,
   albo jeśli instancja nie ma `mfa` i nigdy jej nie ustawiła ([Adres panelu](#admin-base-url-platform-input)).
   W każdym kanale sprzedaży obsługiwanym na własnym hoście ustaw **Storefront URL** na ten host.

W dowolnym momencie:

9. **Zadeklaruj `customer_notifications`**, jeśli kupujący mają mieć centrum powiadomień w storefroncie
   ([Dodawanie modułu nowego w wydaniu](#adding-a-new-module)). Zapytania ofertowe działają bez niego.
10. **Uruchamiaj backend pod nadzorcą**: skopiuj `backend/scripts/supervise.mjs` i zmień polecenie
    obrazu backendu ([Nadzorca backendu](#backend-supervisor)). Bez tego backend działa jak dotąd.
11. **Własny kod**, który wywoływał `isOrgInScope` lub `ruleVisibleForScope`, dopasowywał wariant
    `'set'` typu `OrgConstraint`, czytał `taxId` organizacji jako tekst, czytał wartości najemców
    z dziennika audytu platformy, montował jedną z sześciu stref edytorów albo rozpoznawał odmowę po
    ogólnym kodzie błędu, wymaga zmian opisanych w [Zmianach niezgodnych wstecz](#after-0-111-0-breaking).

#### Numery NIP {#after-0-111-0-tax-ids}

Cztery migracje `organizations` zmieniają sposób zapisu NIP-u (`specs/177-tax-id-scope/`):

- **Organizacja osobista (B2C) nie ma NIP-u.** Miała 32-znakowy szesnastkowy numer zastępczy
  utworzony z identyfikatora konta; migracja go czyści i zapisuje konto w `personal_account_id`.
  Wiersz osobisty, którego NIP nie był takim numerem, jest czyszczony i zostaje bez powiązania, a ich
  liczba jest zgłaszana jako komunikat. **Dokumenty zapisane przed aktualizacją nie są przepisywane**:
  zamówienie, faktura, dokument oferty lub wpis audytu utworzony wcześniej dla organizacji osobistej
  nadal pokazuje numer zastępczy. Zamówienia, które go zawierają, wypisze
  `select id from orders where billing_address->>'taxId' ~ '^[0-9a-f]{32}$';`.
- **Każdy NIP jest zapisywany bez spacji i myślników, wielkimi literami**, więc `526-025-09-95` i
  `5260250995` to jeden numer. Migracja odmawia działania i niczego nie zmienia, dopóki dwie
  organizacje miałyby jeden NIP po normalizacji; wypisuje do 50 takich grup. Znajdź je przed
  aktualizacją i nadaj każdej organizacji własny NIP:

  ```sql
  select upper(regexp_replace(tax_id, '[[:space:]-]', '', 'g')) as tax_id, array_agg(id)
  from organizations where tax_id is not null group by 1 having count(*) > 1;
  ```

- **Instalacja ma zakres NIP**, po aktualizacji `global`: jeden NIP należy do jednej organizacji, jak
  dotąd. Operator może przełączyć go na *per korzeń drzewa*, gdzie centrala i jej oddziały dzielą
  jeden numer (zob. stronę modułu `organizations`). Dodanie `organizations.root_id` przepisuje tabelę
  pod blokadą wyłączną.
- **Najstarsza wersja, z której można aktualizować, to `0.100.0`.** Na bazie, która ma organizacje, ale
  nie zastosowała `Migration20260825T141659CustomerAccountsOrganizationRequired` modułu
  `customer_accounts` (pierwszy raz w `0.100.0`), pierwsza migracja odmawia działania.

#### Język wiadomości e-mail {#after-0-111-0-email-language}

Konto klienta zapisuje język, w którym czyta jego właściciel (zgłoszenie #652): z żądania, które je
tworzy, oraz przy logowaniu, dopóki go nie ma; kupujący może go zmienić na stronie konta w
storefroncie, a strona klienta w panelu pokazuje go tylko do odczytu. Istniejące konta zaczynają bez
niego i uzupełniają go przy następnym logowaniu. To wydanie tylko go zapisuje: wiadomości
transakcyjne nadal wychodzą w języku kanału. Storefront skopiowany z wcześniejszego wydania przekazuje
język strony przy logowaniu i rejestracji dopiero po przeniesieniu (krok 7); do tego czasu konta
zapisują domyślny język kanału.

#### Zmiany niezgodne wstecz {#after-0-111-0-breaking}

- **`taxId` organizacji ma typ `string | null`** (`organizationSchema.taxId`,
  `OrganizationRecord.taxId`): organizacja osobista go nie ma. Kod, który czytał go jako tekst, obsługuje
  `null`.
- **`@endora-commerce/platform/tenancy` usuwa `isOrgInScope(id, ctx?)` i
  `ruleVisibleForScope(ids, ctx?)`**: zasięg przedstawiciela handlowego jest ładowany na żądanie, a
  pomocnicze funkcje zakresu są asynchroniczne — zob.
  [Zasięg przedstawiciela ładowany na żądanie](#sales-rep-reach-async-helpers).
- **Wariant `'set'` typu `OrgConstraint` został usunięty**: teraz to `{ kind: 'allowed', organizationIds }`,
  obok nowego `{ kind: 'excluded', excludedOrganizationIds, assignedOrganizationIds }`.
- **Wartości najemców znikają z dziennika audytu platformy** w modułach `crm`, `tasks`, `projects`,
  `orders`, `customer_accounts`, `quote_requests`, `credit_limits`, `returns`, `invoices`, `newsletter`,
  `organizations`, `quick_order`, `addresses`, `customers`, `forms` i `admin_users`: wpis podaje nazwy
  pól zmienionych przez zapis i, tam gdzie moduł ją prowadzi, wskazuje własną historię wartości
  modułu. Wpisy zapisane przed aktualizacją nie są przepisywane. Wpis każdego modułu poniżej mówi, co
  i dokąd przeniesiono.
- **Sześć stref panelu administracyjnego wymaga właściwości `saveSession`** (`ProductEditorZoneProps`,
  `ProductEditorFieldZoneProps`, `CategoryEditorZoneProps`, `SalesChannelEditorZoneProps`,
  `OrganizationDetailZoneProps`, `CustomerDetailZoneProps`; zgłoszenie #407): kod, który montuje jedną
  z nich przez `<AdminZone>` lub `useAdminZone()`, przekazuje sesję zapisu gospodarza albo
  `INERT_SAVE_SESSION` z `@endora-commerce/admin-kit/lib`. Wkład, który nie czyta tej właściwości, nie
  wymaga zmian.
- **Odmowy domenowe mają własne kody błędów** (zgłoszenie #86) w modułach `catalog`, `delivery_methods`,
  `dictionaries`, `invoices`, `megamenu`, `newsletter`, `orders`, `payment_methods`, `payments`,
  `price_lists`, `product_feeds`, `projects`, `promotions`, `quick_order`, `returns`, `shipments`,
  `tasks`, `crm`, `transactional_emails`, `api_keys`, `import_export` i `invoice_ledger`: odmowa, która
  odpowiadała `VALIDATION_FAILED` lub innym ogólnym kodem, odpowiada własnym kodem, z wartościami w
  `details`. Wywołujący, który rozpoznawał ogólny kod, rozpoznaje nowy; `CHANGELOG.md` każdego modułu
  dla 0.111.0 wymienia jego odmowy i ich kody.

Ta sekcja została napisana 2026-11-16 na gałęzi wydania `release/version-0.111.0`, na podstawie
changesetów wydania zestawionych z jego migracjami i manifestami; wpisy od *Jednej reguły zasięgu
przedstawiciela handlowego na wszystkich ekranach* do *Logowania federacyjnego kończonego na własnym
hoście storefrontu* zostały napisane wcześniej, przez pull requesty, które wprowadziły każdą zmianę.
W chwili jej pisania żadna instancja nie była zaktualizowana poleceniem `pnpm run upgrade 0.111.0`;
kolejność kroków nie została wypróbowana.

#### Jedna reguła zasięgu przedstawiciela handlowego na wszystkich ekranach {#sales-rep-reach-one-rule}

Wydanie z tą zmianą stosuje jedną regułę zasięgu przedstawicieli handlowych na każdym ekranie panelu
(zgłoszenie #305). Przedstawiciel handlowy sięga do każdej organizacji, której **nie prowadzi inny
przedstawiciel**: do przypisanych mu organizacji (z `organizations:rollup` — do ich poddrzew, przy
czym wygrywa najbliższe przypisanie) i do każdej organizacji, do której nikt nie jest przypisany.
Dotąd ekrany organizacji stosowały tę regułę, odczyty objęte izolacją tenantów — członkowie, klienci,
zamówienia, faktury, koszyki, zwroty, zapytania ofertowe — uwzględniały tylko przypisania, a lista
organizacji i wyszukiwarka panelu pokazywały każdą organizację. Dla każdego przedstawiciela
handlowego zmieniają się dwie rzeczy:

- **Zyskuje dostęp do danych każdej nieprzypisanej organizacji**, łącznie z organizacjami
  osobistymi (B2C): do organizacji osobistej nie można przypisać przedstawiciela, więc każdy
  przedstawiciel czyta teraz zamówienia, faktury, koszyki i zwroty każdego klienta B2C i może na nich
  działać. Właściciel potwierdził to 2026-11-08.
- **Lista organizacji, jej pola wyboru i wyszukiwarka panelu przestają pokazywać organizacje
  przypisane innym przedstawicielom.** Dotąd je pokazywały, a otwarcie takiej organizacji kończyło się
  odpowiedzią `404`.

Nic nie jest migrowane i nic nie trzeba konfigurować; administratorzy platformy nie widzą zmian.

**Po aktualizacji:**

1. **Sprawdź, co zmienia się dla każdego przedstawiciela.** Uruchom to zapytanie tylko do odczytu.
   Dla każdego przedstawiciela handlowego `gains_tenant_data_of` liczy organizacje, do których
   członków, zamówień, faktur, koszyków, zwrotów i zapytań ofertowych teraz sięga (z tego
   `of_which_personal` to organizacje B2C), a `leaves_list_and_search` — organizacje firmowe, których
   lista i wyszukiwarka panelu już mu nie pokazują:

   ```sql
   with reps as (
     select au.id, au.email,
            (ar.permissions ? 'organizations:rollup' or ar.permissions ? '*') as rollup
     from admin_users au
     join admin_roles ar on ar.id = au.admin_role_id
     where ar.code = 'sales_representative' and au.deleted_at is null
   ),
   gov as (
     select a.organization_id as id, o.path, array_agg(a.admin_user_id) as reps
     from organization_sales_rep_assignments a
     join organizations o on o.id = a.organization_id
     group by a.organization_id, o.path
   ),
   orgs as (
     select o.id, o.is_personal,
            (select g.reps from gov g where g.id = o.id) as own_reps,
            (select g.reps from gov g
              where o.path like g.path || '%'
              order by length(g.path) desc limit 1) as nearest_reps
     from organizations o
     where o.deleted_at is null
   ),
   decided as (
     select r.email, o.is_personal,
            case when r.rollup then o.nearest_reps else o.own_reps end as governed_by,
            r.id as rep_id
     from reps r cross join orgs o
   )
   select email as sales_representative,
          count(*) filter (where governed_by is null) as gains_tenant_data_of,
          count(*) filter (where governed_by is null and is_personal) as of_which_personal,
          count(*) filter (where governed_by is not null and not is_personal
                             and not (rep_id = any (governed_by))) as leaves_list_and_search
   from decided
   group by email
   order by email;
   ```

2. **Jeśli przedstawiciel nie powinien sięgać do nieprzypisanej organizacji**, przypisz ją
   przedstawicielowi, który się nią opiekuje: wtedy jest prowadzona, a każdy inny przedstawiciel traci
   do niej dostęp. Organizacji osobistej nie można przypisać; ukrycie danych B2C przed
   przedstawicielami byłoby inną regułą i nie da się go skonfigurować.

#### Wymagania weryfikacji dwuetapowej klientów bez klucza szyfrowania {#customer-two-step-without-key}

Wydanie z tą zmianą rozszerza na wymagania wobec klientów to, co
[Wymuszona weryfikacja dwuetapowa bez klucza szyfrowania](#admin-two-step-without-key) wprowadziła
dla wymagania wobec administratorów (zgłoszenie #947). Bez `MFA_SECRET_ENCRYPTION_KEY` klienci już
teraz nie są proszeni o drugi składnik; wymagania dało się jednak nadal włączyć i nic nie mówiło,
że nie obowiązują.

**Zmiana zachowania po aktualizacji:**

- Włączenie ustawienia **Storefront — enforce two-step verification**
  (`mfa.storefront.totp_enforced`), dla wszystkich kanałów sprzedaży albo dla części z nich, jest
  odrzucane, dopóki klucz nie jest ustawiony: `409 MFA_ENFORCEMENT_UNAVAILABLE`, z
  `details.reason: 'encryption_key_missing'`. Tak samo odrzucana jest polityka organizacji, która
  wymaga weryfikacji dwuetapowej od jej członków, niezależnie od tego, czy ustawia ją administrator
  organizacji w sklepie, czy operator przez Admin API. Wyłączenie każdego z nich jest zawsze
  dozwolone, podobnie jak ponowne zapisanie, gdy jest już włączone.
- Wcześniej bez klucza nie istniał żaden z dwóch zapisów polityki organizacji, więc polityki
  ustawionej, gdy klucz był skonfigurowany, nie dało się zdjąć. Teraz oba zapisy działają także bez
  klucza.
- Gdy ustawienie sklepu jest włączone, **Ustawienia** pokazują pod nim komunikat *Nie obowiązuje:
  brak klucza szyfrowania*. Backend przy każdym starcie zapisuje w logu błąd dotyczący ustawienia,
  z nazwami kanałów sprzedaży, dla których jest włączone, oraz drugi błąd z liczbą organizacji,
  które wymagają weryfikacji dwuetapowej.
- Na instancji, która ma klucz, nic się nie zmienia.

**Po aktualizacji,** jeśli pojawi się komunikat albo błąd w logu, ustaw `MFA_SECRET_ENCRYPTION_KEY`
(zobacz [listę kontrolną pierwszego wdrożenia](./deployment/first-deployment-checklist.md)) i
uruchom backend ponownie, aby wymagania znów obowiązywały, albo wyłącz ustawienie sklepu w
**Ustawieniach** i zdejmij polityki organizacji. Ustaw ten klucz, z którym utworzono rejestracje:
rejestracji utworzonej innym kluczem nie da się nim sprawdzić.

#### Trasa pliku prywatnego zasobu odpowiada 404 bez podpisu {#private-asset-file-404}

Wydanie z tą zmianą sprawia, że publiczna trasa plików nie odróżnia już prywatnego zasobu od
zasobu, który nie istnieje (zgłoszenie #542).

**Zmiana zachowania po aktualizacji:**

- `GET /assets/file/<asset id>` odpowiada na żądanie **prywatnego** zasobu bez podpisu albo z
  podpisem wygasłym lub nieprawidłowym kodem `404 ASSET_NOT_FOUND`: z tym samym statusem, treścią i
  nagłówkami co dla identyfikatora, który niczego nie wskazuje. Dotąd odpowiadała
  `403 ASSET_ACCESS_DENIED`, przez co każdy, kto znał identyfikator, mógł potwierdzić, że prywatny
  zasób istnieje. Odnośnik stały (permalink) już wcześniej odpowiadał `404`.
- `ERROR_CODES.ASSET_ACCESS_DENIED` zostaje usunięty z `@endora-commerce/contracts`, bo nic go już
  nie zgłasza.
- Podpisany odnośnik do prywatnego pliku w magazynie S3 lub GCS niesie teraz typ pliku i sposób
  jego wyświetlenia — w przeglądarce albo jako załącznik (zgłoszenie #815) — a `?download=1` prosi
  tam o załącznik, tak jak już wcześniej w magazynie lokalnym.

**Po aktualizacji,** jeśli klient lub integracja traktuje `403` z trasy pliku jako „istnieje, ale
wymaga podpisanego odnośnika”, niech tak samo traktuje `404` i pobiera podpisany adres jak dotąd.
Kod porównujący z `ERROR_CODES.ASSET_ACCESS_DENIED` przestaje się kompilować: usuń porównanie albo
porównuj z `ERROR_CODES.ASSET_NOT_FOUND`. Przy magazynie w chmurze dodaj nagłówek
`X-Content-Type-Options: nosniff` przed bucketem, jak opisuje strona biblioteki zasobów.

#### Ostatni drugi składnik zostaje, gdy weryfikacja dwuetapowa jest wymagana {#last-factor-required}

Wydanie z tą zmianą zamyka lukę w wymaganiach weryfikacji dwuetapowej (zgłoszenie #935).
Administrator albo klient, od którego polityka wymagała drugiego składnika, mógł wyłączyć jedyny,
jaki miał, na własnym ekranie bezpieczeństwa; przy następnym logowaniu był proszony o ponowną
konfigurację.

**Zmiana zachowania po aktualizacji:**

- `POST /api/v1/admin/account/mfa/disable` i `POST /api/v1/account/mfa/disable` odmawiają usunięcia
  ostatniego drugiego składnika konta, dopóki obowiązuje wobec niego wymaganie:
  `409 MFA_LAST_FACTOR_REQUIRED`. Odmowa pada przed sprawdzeniem kodu albo hasła, więc nie zużywa
  ani jednego, ani drugiego.
- Liczy się każde źródło wymagania, i to dokładnie tak, jak przy logowaniu: dla administratora
  ustawienie **Admin UI — enforce two-step verification** (`mfa.admin.totp_enforced`) oraz rola z
  opcją *Wymaga weryfikacji dwuetapowej od przypisanych użytkowników*; dla klienta ustawienie
  **Storefront — enforce two-step verification** (`mfa.storefront.totp_enforced`) w kanale
  sprzedaży, z którego przyszło żądanie, oraz polityka organizacji.
- Bez `MFA_SECRET_ENCRYPTION_KEY` żadne wymaganie nie obowiązuje, a te ścieżki nie są udostępniane,
  więc tam nic się nie zmienia.
- `GET …/mfa/status` zwraca dwa nowe pola, `canDisable` i `disableBlockedReason`
  (`'factor_required'` albo `null`). Ekran **Bezpieczeństwo konta** w panelu administracyjnym i
  strona bezpieczeństwa konta w sklepie ukrywają formularz wyłączenia, gdy jest ono odrzucane, i
  wyjaśniają dlaczego.
- Reset weryfikacji dwuetapowej innej osoby przez administratora działa bez zmian: to droga powrotu
  po utracie urządzenia.

**Po aktualizacji** nic nie trzeba robić. Klient API, który oferuje wyłączenie weryfikacji
dwuetapowej, powinien odczytywać `canDisable` zamiast zgadywać i obsługiwać
`409 MFA_LAST_FACTOR_REQUIRED`.

#### Wartości szans sprzedażowych znikają z dziennika audytu platformy {#crm-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać wartości szansy sprzedażowej w dzienniku audytu całej
platformy (zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez każdego, kto ma
`audit_log:read`, bez względu na to, które organizacje widzi, dlatego teraz mówi tylko, czego
dotyczyła zmiana szansy.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `crm.opportunity.*` nie zawiera
  już tytułu szansy, opisu, wartości, waluty, osoby kontaktowej, organizacji, nazw etykiet,
  wartości pól niestandardowych, powodu zmiany statusu, nazwy wydarzenia ani nazwy pliku
  załącznika. Zawiera numer szansy, jej status i inne kody, identyfikatory przypisanej osoby i
  kanału sprzedaży, daty oraz `changedFields` / `changedCustomFields`, czyli nazwy tego, co się
  zmieniło.
- Karta **Historia zmian** szansy się nie zmienia: nadal pokazuje wartości sprzed zmiany i po
  niej, teraz odczytywane z magazynu, który moduł CRM prowadzi przy szansie
  (`crm_opportunity_value_changes`, tworzonego przez migrację tego wydania), i tylko
  czytającemu, który może czytać tę szansę. Wartości pól niestandardowych nadal wymagają
  `custom_fields:read`.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują swoje wartości, na ekranie
  Dziennik audytu i w historii zmian.

**Po aktualizacji** nie trzeba nic robić. Raport lub eksport, który odczytywał wartości szansy z
dziennika audytu, odczytuje je z samej szansy albo z jej historii zmian
(`GET /api/v1/admin/crm/opportunities/:id/history`).

#### Ograniczenie ilości w pozycji i liczby pozycji {#line-quantity-bound}

Wydanie z tą zmianą ogranicza ilość w pozycji żądania do **1 000 000** — tyle samo, ile wynosi
górna granica minimów zamówienia — na każdej ścieżce, która ją przyjmuje, a listy pozycji
zapytania ofertowego tworzonego przez operatora i zwrotu do **200**, tak jak już były ograniczone
koszyk, szybkie zamówienie, przyjmowanie zamówień i zapytanie ofertowe klienta (zgłoszenie #351).
Większa ilość przechodziła wcześniej walidację i kończyła się błędem bazy danych z odpowiedzią
`500 INTERNAL`.

**Zmiana zachowania po aktualizacji:**

- Ilość w pozycji większa niż 1 000 000 jest odrzucana z nowym kodem błędu,
  `400 LINE_QUANTITY_EXCEEDED`, z przetłumaczonym komunikatem, a `details` wskazują pole. Dotyczy
  to dodawania do koszyka i zmiany pozycji koszyka, tworzenia i edycji zapytania ofertowego przez
  klienta i przez operatora, tworzenia zamówienia przez operatora i jego podglądu, szybkiego
  zamówienia (budowanie i zakup jednym kliknięciem), list zakupowych (dodawanie i zmiana), zwrotów,
  podglądu promocji oraz ilości bazowej jednostki opakowania. Żądanie, które jest błędne także pod
  innym względem, dostaje `400 VALIDATION_FAILED`, a `LINE_QUANTITY_EXCEEDED` jest jednym z
  elementów `details`.
- W zewnętrznym API `POST /api/v1/external/orders` i `POST /api/v1/external/catalog/prices`
  odpowiadają `422 VALIDATION_FAILED`, tak jak na każde niepoprawne żądanie; `issue` w elemencie
  `details` to `LINE_QUANTITY_EXCEEDED`.
- Dodanie do koszyka jest odrzucane z `422 LINE_QUANTITY_EXCEEDED`,
  `details: { quantity, maximum }`, gdy pozycja, do której dodaje, przekroczyłaby 1 000 000, albo
  gdy przekroczyłaby tę granicę liczba sztuk jednostki opakowania (ilość bazowa jednostki razy
  zamówiona liczba jednostek). Nic nie jest zapisywane. Dotyczy to też dodawania kilku produktów
  naraz, ponownego zamówienia i przeniesienia listy zakupowej do koszyka. Gdy przy logowaniu koszyk
  anonimowy jest sumowany z koszykiem klienta, zsumowana pozycja zostaje zatrzymana na 1 000 000.
- Zmiana ilości w pozycji koszyka przyjmuje każdą ilość do 1 000 000; wcześniej kończyła się na 999.
- `POST /api/v1/admin/quote-requests`, `PATCH /api/v1/admin/quote-requests/:id` i
  `POST /api/v1/returns` odrzucają więcej niż 200 pozycji z `400 VALIDATION_FAILED`. Granica to te
  same 200 co gdzie indziej, ale odpowiedź nie jest ta sama: przyjmowanie zamówień i szybkie
  zamówienie nadal odpowiadają `422 VALIDATION_FAILED` z `details.code: 'too_many_items'`, a koszyk
  `422 CART_LINE_CAP_EXCEEDED`.
- Wiersz pliku szybkiego zamówienia z ilością większą niż 1 000 000, a także każdy wiersz
  powtórzonego produktu, którego wiersze sumują się do większej ilości, trafia na listę
  odrzuconych z powodu ilości, zamiast zostać rozpoznany.
- W panelu administracyjnym ekrany tworzenia zamówienia i zapytania ofertowego oznaczają taką
  pozycję jako niepoprawną. W sklepie pola ilości szybkiego zamówienia, koszyka, szkicu zapytania
  ofertowego i mobilnego paska zakupu zatrzymują się na tej granicy, a wpisana większa wartość jest
  pokazywana jako 1 000 000.
- Zapisane dane się nie zmieniają: pozycja albo jednostka opakowania, która już przekracza granicę,
  zostaje bez zmian. Dodanie do koszyka w takiej jednostce jest odrzucane.

**Po aktualizacji** integracja, która wysyła większe ilości albo więcej niż 200 pozycji do
zapytania ofertowego operatora lub do zwrotów, musi podzielić żądanie, a integracja rozróżniająca
kody błędów powinna obsłużyć `LINE_QUANTITY_EXCEEDED`.

#### Wartości zamówień znikają z dziennika audytu platformy {#orders-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać wartości zamówienia w dzienniku audytu całej platformy
(zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez każdego, kto ma `audit_log:read`, bez
względu na to, które organizacje widzi, dlatego teraz mówi tylko, czego dotyczyła zmiana zamówienia.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `order.custom_fields.update` lub
  `order.custom_fields.carry` nie zawiera już wartości pól niestandardowych. Wymienia zmienione
  klucze jako `changedCustomFields`.
- Nowy wpis `order.place_on_behalf` nie zawiera już sumy i waluty zamówienia, a jego `groups` podają
  liczbę pozycji każdej grupy bez jej nazwy.
- Nowy wpis `order.place_via_api_key` nie zawiera już organizacji ani klienta, w imieniu których
  klucz składa zamówienia. Zachowuje identyfikator klucza API i numer zamówienia.
- Wpisy zapisane przed aktualizacją nie są przepisywane.

**Po aktualizacji** nie trzeba nic robić. Raport lub eksport, który odczytywał te wartości z
dziennika audytu, odczytuje je z samego zamówienia (`GET /api/v1/admin/orders/:id`).

#### Wartości zadań znikają z dziennika audytu platformy {#tasks-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać wartości zadania w dzienniku audytu całej platformy
(zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez każdego, kto ma `audit_log:read`, bez
względu na to, co widzi, dlatego teraz mówi tylko, czego dotyczyła zmiana zadania.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `tasks.*` nie zawiera już tytułu
  zadania, jego notatki z rekordu, dla którego zostało utworzone, wartości pól niestandardowych ani
  nazwy pliku załącznika. Zawiera numer zadania, status, daty, typ i identyfikator kontekstu oraz
  `changedFields` / `changedCustomFields`, czyli nazwy tego, co się zmieniło.
- Karta **Historia** zadania się nie zmienia: nadal pokazuje wartości, teraz odczytywane z
  magazynu, który moduł Zadania prowadzi przy zadaniu (`task_value_changes`, tworzonego przez
  migrację tego wydania), i tylko czytającemu, który może zobaczyć to zadanie.
- Historia zadania pokazuje teraz wartości pól niestandardowych i nazwy pól niestandardowych,
  których dotyczyła zmiana, tylko czytającemu, który ma także `custom_fields:read`, tak jak już
  robią to historie szans sprzedażowych i projektów. Rola z `tasks:read` bez tego uprawnienia nie
  odczytuje ich już tam.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują swoje wartości, na ekranie
  Dziennik audytu i w historii.

**Po aktualizacji** nie trzeba nic robić. Raport lub eksport, który odczytywał wartości zadania z
dziennika audytu, odczytuje je z samego zadania albo z jego historii
(`GET /api/v1/admin/tasks/:id/history`).

#### Wartości kont klientów znikają z dziennika audytu platformy {#customer-accounts-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać wartości konta klienta w dzienniku audytu całej platformy
(zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez każdego, kto ma `audit_log:read`, bez
względu na to, które organizacje widzi, dlatego teraz mówi tylko, czego dotyczyła zmiana konta.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `customer_account.*` nie zawiera
  już adresu e-mail konta, imienia ani nazwiska, jego organizacji, powodu blokady ani nazwy
  niestandardowej roli w organizacji, a `customer.custom_fields.update` nie zawiera już wartości
  pól niestandardowych.
- Zamiast tego zmiana profilu, utworzenie konta i przeniesienie między organizacjami wymieniają
  pola jako `changedFields`. Zmiana pól niestandardowych wymienia klucze jako
  `changedCustomFields`. Blokada zapisuje `hasBlockReason`. Zmiana roli zapisuje identyfikator i
  rodzaj roli.
- Wpisy zapisane przed aktualizacją nie są przepisywane. Usunięcie danych klienta po jego
  skasowaniu (`customers.deletion_retention_days`) nadal je redaguje, jak dotąd.

**Po aktualizacji** nie trzeba nic robić. Raport lub eksport, który odczytywał te wartości z
dziennika audytu, odczytuje je z samego konta (`GET /api/v1/admin/customers/:id`).

#### Tytuły projektów znikają z dziennika audytu platformy {#projects-title-out-of-audit}

Wydanie z tą zmianą przestaje zapisywać tytuł projektu w dzienniku audytu całej platformy
(zgłoszenie #470, decyzja właściciela z 2026-11-10: tytuł jest wartością). Wartość i wartości pól
niestandardowych projekty już wcześniej trzymały poza nim.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `projects.project.*` nazywa projekt
  jego numerem i nie zawiera już tytułu. Zmiana tytułu jest zapisywana jako
  `changedFields: ['title']`.
- Karta **Historia zmian** projektu się nie zmienia: tytuł przed zmianą i po niej jest odczytywany z
  własnej tabeli projektu `project_value_changes`, i tylko dla czytającego, który może zobaczyć
  projekt. Migracja nie jest potrzebna: tabela już istnieje.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują tytuł, z którym zostały zapisane.

**Po aktualizacji** nie trzeba nic robić.

#### Nazwy etapów, tytuły zadań i nazwy plików znikają z wpisów audytu projektów {#projects-stage-names-out-of-audit}

Wydanie z tą zmianą przestaje zapisywać w dzienniku audytu całej platformy wolny tekst etapów
projektu, zadań etapów i załączników (zgłoszenie #1226, D-288, decyzja właściciela z 2026-11-10:
tytuł jest wartością). Tytuł projektu już wcześniej z niego zniknął.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `projects.project.*` nazywa etap
  jego identyfikatorem (`stageId`), zadanie etapu jego miejscem (`position`), a plik przez
  `attachmentId` / `assetId`. `stage_move`, `close` i `reopen` nie zapisują już `stageName`;
  `projects.project.create` zapisuje `stageIds` zamiast listy nazw etapów; `stage_create`,
  `stage_update` i `stage_delete` nie zawierają już `name`; zadania w `tasks` wpisu
  `stage_tasks_set` nie zawierają już `title`; `attachment_add` nie zawiera już `fileName`.
- Zmiana nazwy etapu jest zapisywana jako `changedFields: ['name']`, zmiana tytułów zadań etapu jako
  `changedFields: ['taskTitles']`, a nazwy przed zmianą i po niej trafiają do własnej tabeli
  projektu `project_value_changes`, na której wiersz wpis wskazuje przez `valueChangeId`. Wpis
  usunięcia etapu ma oba klucze w stanie sprzed zmiany.
- Karta **Historia zmian** projektu nadal nazywa etapy, zadania i pliki: odczytuje nazwy z tej
  tabeli, i tylko dla czytającego, który może zobaczyć projekt. Zadanie etapu, którego tytułu zmiana
  nie dotyczyła, jest nazywane swoim miejscem (*Zadanie 1*). Migracja nie jest potrzebna.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują nazwy, z którymi zostały zapisane.

**Po aktualizacji** nie trzeba nic robić. Raport, który odczytywał nazwy etapów z dziennika audytu,
odczytuje je z samego projektu (`GET /api/v1/admin/projects/:id`).

#### Wartości zapytań ofertowych znikają z dziennika audytu platformy {#quote-requests-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać wartości zapytania ofertowego w dzienniku audytu całej
platformy (zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez każdego, kto ma
`audit_log:read`, bez względu na to, które organizacje widzi, dlatego teraz mówi tylko, czego
dotyczyła zmiana zapytania.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `quote_request.cancel` zapisuje
  `hasReason` zamiast powodu.
- `quote_request.modify` i `quote_request.create_on_behalf` zapisują liczbę pozycji każdej grupy
  bez jej nazwy.
- `quote_request.send_document` zapisuje `recipientCount` i `failedRecipientCount` zamiast
  adresów.
- `quote_request.prepare_customer_basket` nie zapisuje już klienta.
- `quote_request.custom_fields.carry` wymienia przeniesione klucze jako `changedCustomFields` zamiast
  wartości pól niestandardowych.
- Karta **Historia** zapytania się nie zmienia. Nadal pokazuje powód, nazwy grup i adresy,
  odczytywane z rewizji i zdarzeń samego zapytania.
- Wpisy zapisane przed aktualizacją nie są przepisywane.

**Po aktualizacji** nie trzeba nic robić. Raport lub eksport, który odczytywał te wartości z
dziennika audytu, odczytuje je z historii zapytania
(`GET /api/v1/admin/quote-requests/:id/history`).

#### Kwoty limitów kredytowych znikają z dziennika audytu platformy {#credit-limits-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać kwoty limitów kredytowych w dzienniku audytu całej
platformy (zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez każdego, kto ma
`audit_log:read`, bez względu na to, które organizacje widzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `credit_limit.grant`,
  `credit_limit.adjust` albo `credit_limit.credit_from_return` nie zawiera już przyznanej kwoty,
  waluty ani identyfikatora organizacji. Mówi, co się zmieniło (`changedFields`, na przykład
  `['grantedAmount']`), a zaliczenie ze zwrotu zachowuje identyfikator sprawy zwrotu. Wpis jest
  nadal zapisywany dla organizacji.
- Sam limit i ekran limitu kredytowego organizacji się nie zmieniają.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują swoje kwoty.

**Po aktualizacji** nie trzeba nic robić. Raport, który odczytywał przyznane kwoty z dziennika
audytu, odczytuje je z samego limitu kredytowego.

#### Zasięg przedstawiciela handlowego jest wczytywany na żądanie; funkcje pomocnicze zakresu są asynchroniczne {#sales-rep-reach-async-helpers}

Wydanie z tą zmianą przestaje wyznaczać zasięg przedstawiciela handlowego przy każdym żądaniu panelu
(issue #955; rozstrzygnięcie właściciela z 2026-11-10). Filtr izolacji już teraz odczytuje zasięg jako
podzapytanie należące do modułu `organizations`; listy wykluczonych i przypisanych organizacji są
wczytywane dopiero wtedy, gdy żądanie zadaje pytanie o pojedynczą organizację albo układa kolejność
wyników wyszukiwania, i najwyżej raz na żądanie. Niczyj zasięg się nie zmienia i nic nie jest
buforowane.

**Zmiana niezgodna wstecz dla kodu opartego na platformie:**

- `isOrgInScope(id, ctx?)` i `ruleVisibleForScope(ids, ctx?)` zostały usunięte z
  `@endora-commerce/platform/tenancy`. Używaj `await orgInScope(id, ctx?)` i
  `await ruleInScope(ids, ctx?)`. Dla sprawdzenia powtarzanego na wierszach, które już masz, pobierz
  raz predykat synchroniczny: `const inScope = await orgScopeTest(ctx?)`, a potem `inScope(id)`.
- `assignedOrganizationIdsForRanking(ctx?)` zwraca obietnicę (promise).
- Gałąź `excluding` typu `AdminTenantScope` (`@endora-commerce/contracts`) nie zawiera już
  `excludedOrganizationIds` / `assignedOrganizationIds`; zawiera `excludedOrganizationsQuery` i
  `loadReach()`. Tak samo zmieniła się gałąź `excluded` typu `OrgConstraint`, a
  `salesperson.reaches(id)` w `PreferenceActor` zwraca obietnicę.
- Funkcje usunięto, zamiast zmienić ich typ, celowo: `if (!isOrgInScope(x))` na obietnicy jest zawsze
  fałszem, więc zabezpieczenie zostawione przy starej pisowni przestałoby odmawiać. Kod, który wciąż
  ich używa, się nie skompiluje. Włącz `@typescript-eslint/no-floating-promises` i
  `@typescript-eslint/no-misused-promises` dla plików, które zadają to pytanie.

**Po aktualizacji** przebuduj każdy pakiet rozszerzenia i moduł nakładkowy, który importuje te funkcje,
i popraw błędy kompilacji. Nic więcej nie trzeba robić: migracja dostarczona ze zmianą zasięgu
(`organization_reach_governor`) się nie zmienia.

#### Kwoty i powody zwrotów znikają z dziennika audytu platformy {#returns-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać kwoty zwrotów i powody wpisywane wolnym tekstem w dzienniku
audytu całej platformy (zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez każdego, kto
ma `audit_log:read`, bez względu na to, które organizacje widzi.

**Zmiana zachowania po aktualizacji:**

- Nowy wpis `return.settled` nie zawiera już `amount`, `charges` (maksimum i zatwierdzonej kwoty
  każdej opłaty), `recomputedDefaults` ani `lineCeilings`. Zamiast nich wymienia, czego dotyczyły:
  `refundedCharges` (rodzaje opłat), `recomputedDefaultItemIds` i `ceilingBoundItemIds`
  (identyfikatory pozycji). Sposób rozliczenia, waluta, stan rozliczenia i wynik korekty zostają.
- Nowy wpis `return.status_changed` nie zawiera już `reason` wpisanego przy zmianie; zapisuje
  `hasReason: true | false`. Powód nadal trafia do zdarzeń statusu tej zmiany, ale **nie jest już
  nigdzie przechowywany**: jeśli operatorzy odczytują powody zmian statusu z dziennika audytu,
  poproś ich o wpisywanie powodu w komentarzu sprawy.
- Sprawy zwrotów, zwroty pieniędzy i ich kwoty się nie zmieniają. Wpisy zapisane przed
  aktualizacją nie są przepisywane: zachowują swoje kwoty i powody.

**Po aktualizacji** sprawdź, czy ktoś nie polega na odczytywaniu powodów zmian statusu z ekranu
Dziennik audytu (patrz wyżej).

#### Kwoty faktur znikają z dziennika audytu platformy {#invoices-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać kwoty faktur w dzienniku audytu całej platformy
(zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez każdego, kto ma `audit_log:read`,
bez względu na to, które organizacje widzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `invoice.issued` nie zawiera już
  `grossTotal`, a nowy wpis `invoice.corrected` nie zawiera już `credited` ani kwot skorygowanych
  opłat (`charges`). Korekta wymienia teraz rodzaje skorygowanych opłat w `chargeKinds`. Numer,
  rodzaj, zamówienie, kanał sprzedaży i faktura pierwotna zostają.
- Faktury, korekty, ich pliki PDF i kwoty się nie zmieniają.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują swoje kwoty.

**Po aktualizacji** nie trzeba nic robić. Raport, który odczytywał kwoty faktur z dziennika
audytu, odczytuje je z samych faktur.

#### Polecenia rozszerzeń schematu działają w instancji {#schema-extensions-instance-command}

Wydanie z tą zmianą dodaje `module:schema-extensions` do szkieletu instancji, obok pięciu poleceń
`module:*` (zgłoszenie #1036). W katalogu głównym instancji:

```bash
pnpm run module:schema-extensions list                      # zadeklarowane kolumny rozszerzeń i osierocone
pnpm run module:schema-extensions drop <moduleId>           # wypisuje plan
pnpm run module:schema-extensions drop <moduleId> --confirm # usuwa osierocone elementy, jeden wpis audytu
pnpm run module:schema-extensions audit-packages            # czego migrate by odmówiło, nic nie wykonując
```

`drop` usuwa wyłącznie elementy osierocone, których żaden zainstalowany pakiet już nie deklaruje;
to jedyny sposób usunięcia kolumn pozostawionych przez odinstalowany moduł. `audit-packages` czyta
migracje wszystkich zainstalowanych pakietów, nie wykonując żadnej z nich, i wypisuje każdą
instrukcję, której strażnik obcego schematu odmawia przy `migrate` (kod wyjścia 65, dopóki taka
istnieje). `migrate` zatrzymuje się na pierwszej takiej instrukcji i wycofuje cały przebieg;
`audit-packages` wymienia wszystkie.

**Instancja utworzona przed tym wydaniem** nie ma tego polecenia: `pnpm run upgrade` nie zmienia
żadnego pliku twojego drzewa. Dodaj je ręcznie, a następnie uruchom `pnpm run build:backend`:

1. `backend/src/module-commands/schema-extensions.ts`:

   ```ts
   import { runInstanceSchemaExtensionsCommand } from '@endora-commerce/platform/lifecycle';
   import config from '../mikro-orm.config.js';

   await runInstanceSchemaExtensionsCommand({ ormConfig: config });
   ```

2. W `backend/package.json`, w `scripts`:
   `"module:schema-extensions": "node --env-file-if-exists=../.env dist/module-commands/schema-extensions.js"`.
3. W głównym `package.json` instancji, w `scripts`:
   `"module:schema-extensions": "pnpm -C backend run module:schema-extensions"`.

**Po aktualizacji**, jeśli `migrate` zostało odrzucone z `foreign-schema-write`, uruchom
`pnpm run module:schema-extensions audit-packages`, aby zobaczyć każdą instrukcję, której by
odmówiło, i poproś autora pakietu o wydanie, które zamiast tego deklaruje swoje kolumny.

#### Katalog odczytuje cały nagłówek `Accept-Language` {#catalog-accept-language}

Wydanie z tą zmianą sprawia, że katalog odczytuje `Accept-Language` zgodnie z definicją tego
nagłówka, jako listę języków z wagami (zgłoszenie #397). Publiczne API katalogu (`/api/v1/catalog/*`) i zewnętrzne API katalogu
(`/api/v1/external/catalog/*`) brały dotąd pierwszy wpis nagłówka dosłownie, razem z ewentualną
wagą `;q=`.

**Zmiana zachowania po aktualizacji:**

- Tagi są odczytywane według wagi `q`, od najwyższej. Katalog odpowiada w pierwszym języku, który
  oferuje kanał sprzedaży, dopasowanym dokładnie albo po samym języku, więc `pl` pasuje do `pl-PL`
  kanału. Jeśli kanał nie oferuje żadnego z nich, odpowiada w domyślnym języku kanału.
  `en;q=0.1, pl-PL;q=0.9` dostaje teraz odpowiedź po polsku. Wcześniej odpowiedź była po
  angielsku.
- Język, którego kanał nie oferuje, nie jest już serwowany, nawet jeśli nazwa kategorii albo
  etykieta atrybutu ma w nim tekst. Odpowiedź jest w domyślnym języku kanału.
- Sklep wysyła język, który ustalił dla kanału, więc zwykle zmiana go nie dotyczy. Nie dotyczy też
  żądania bez tego nagłówka.

**Po aktualizacji** sprawdź integracje, które wywołują API katalogu z własnym `Accept-Language`.
Integracja, która potrzebuje konkretnego języka, musi prosić o język oferowany przez kanał
sprzedaży. Jeśli go brakuje, dodaj go do kanału na ekranie **Kanały sprzedaży**.

#### Adresy subskrybentów znikają z dziennika audytu platformy {#newsletter-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać adresy e-mail subskrybentów newslettera i powody wypisania
w dzienniku audytu całej platformy (zgłoszenie #470). Ten dziennik to jedna tabela, czytana przez
każdego, kto ma `audit_log:read`, bez względu na to, co widzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `newsletter_subscribe`,
  `newsletter_resubscribe`, `newsletter_bounce`, `newsletter_complaint` albo `newsletter_delete`
  nie zawiera już adresu e-mail, a nowy wpis `newsletter_unsubscribe` nie zawiera już powodu;
  zapisuje `hasReason`. Wpisy nazywają subskrybenta identyfikatorem. Zablokowanie adresu, który nie
  ma subskrybenta, jest zapisywane dla wiersza blokady (`newsletter_suppression` i identyfikator
  wiersza), a nie dla samego adresu.
- Subskrybenci, ich powody wypisania i lista blokad się nie zmieniają.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują swoje adresy i powody.

**Po aktualizacji** nie trzeba nic robić. Raport, który wyszukiwał subskrybentów po adresie w
dzienniku audytu, wyszukuje ich na ekranie **Newsletter**.

#### Wartości edytowanej organizacji znikają z dziennika audytu platformy {#organization-admin-patch-audit-names-only}

Wydanie z tą zmianą przestaje zapisywać wartości organizacji w dzienniku audytu całej platformy,
gdy operator ją edytuje (zgłoszenie #470, decyzja właściciela O-2: nazwa organizacji, jej NIP i
powody to wartości klienta). Ten dziennik to jedna tabela, czytana przez każdego, kto ma
`audit_log:read`, bez względu na to, które organizacje widzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `organization.admin_patch`
  (`PATCH /api/v1/admin/organizations/:id`) nie zawiera już migawki organizacji: nazwy, nazwy
  prawnej, NIP-u, adresu rejestrowego, adresów e-mail do potwierdzeń zamówień, powodu blokady ani
  odrzucenia ani wartości pól niestandardowych.
- Zamiast tego zapisuje kody statusu, statusu VAT i strategii realizacji przed zmianą i po niej
  oraz nazywa to, co się zmieniło: pola jako `changedFields`, klucze pól niestandardowych jako
  `changedCustomFields`.
- Organizacja i jej wartości się nie zmieniają.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują migawkę, z którą zostały
  zapisane.

**Po aktualizacji** nie trzeba nic robić. Raport albo eksport, który odczytywał wartości
organizacji z dziennika audytu, odczytuje je z organizacji (`GET /api/v1/admin/organizations/:id`).

#### Pozostałe wpisy organizacji nie zapisują wartości w dzienniku audytu {#organizations-audit-names-only}

Wydanie, które wprowadza tę zmianę, przestaje zapisywać wartości w ogólnoplatformowym dzienniku
audytu ze wszystkich pozostałych zapisów modułu `organizations` (zgłoszenie #470, decyzje
właściciela O-1 i O-2: nazwa organizacji, jej numer identyfikacji podatkowej i powody oraz nazwa
roli niestandardowej to wartości klienta). Ten dziennik to jedna tabela, którą czyta każdy
z uprawnieniem `audit_log:read`, niezależnie od tego, które organizacje widzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `organization.create` lub
  `organization.register` nie zawiera już nazwy organizacji, numeru identyfikacji podatkowej ani
  adresu siedziby; podaje je jako nazwy w `changedFields`. Wpis `organization.delete` zapisuje
  status, status VAT, informację, czy to organizacja osobista, organizację nadrzędną i wersję
  zamiast całej organizacji.
- `organization.approved`, `.rejected`, `.blocked` i `.unblocked` zapisują, czy podano powód
  (`hasBlockedReason`, `hasRejectedReason`), nigdy sam powód, i nie powtarzają już identyfikatora
  organizacji w swoim stanie.
- Zapisy członków na stronie organizacji (`customer_account.admin_create`,
  `.admin_profile_update`, `.admin_rollup_change`, `.admin_remove`) nie zawierają już adresu
  e-mail, imienia ani nazwiska członka ani identyfikatora organizacji; zapisują identyfikator roli,
  flagi członka, a po zmianie — nazwy tego, co się zmieniło, w `changedFields`.
- `organization_invitation.create`, `.revoke` i `organization.invite_accept` nie zawierają już
  adresu e-mail zaproszonej osoby. Rola zaproszenia jest zapisywana jako identyfikator i rodzaj,
  bez nazwy roli niestandardowej.
- `organization_role.create`, `.update` i `.delete` nie zawierają już nazwy ani opisu roli
  niestandardowej: rola jest zapisywana jako identyfikator, rodzaj i kody uprawnień, a edycja
  podaje nazwy tego, co się zmieniło, w `changedFields` (`name`, `description`, `permissions`).
- Same organizacje, członkowie, zaproszenia i role się nie zmieniają.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują wartości, z którymi zostały
  zapisane.

**Po aktualizacji** nie trzeba nic robić. Raport albo eksport, który odczytywał te wartości
z dziennika audytu, odczytuje je z organizacji (`GET /api/v1/admin/organizations/:id`), jej
członków i jej ról.

#### Domyślne ustawienia zamawiania nie zapisują organizacji ani konta w dzienniku audytu {#quick-order-preferences-audit-names-only}

Wydanie, które wprowadza tę zmianę, przestaje zapisywać identyfikator organizacji albo konta
klienta w ogólnoplatformowym dzienniku audytu przy zmianie domyślnych ustawień zamawiania
(zgłoszenie #470). Ten dziennik to jedna tabela, którą czyta każdy z uprawnieniem
`audit_log:read`, niezależnie od tego, które organizacje widzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis
  `quick_order.default_preference.update` nie zawiera już `scopeId`, czyli identyfikatora
  organizacji albo konta klienta, którego ustawienia się zmieniły. Zachowuje zakres
  (`organization` albo `customer`) i identyfikatory wybranej metody płatności, metody dostawy
  i adresów, a jego `stateAfter` podaje teraz nazwy zmienionych pól w `changedFields`. Wpis nadal
  jest przypisany do ustawień po ich identyfikatorze.
- Same ustawienia się nie zmieniają.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują `scopeId`.

**Po aktualizacji** nie trzeba nic robić. Dziennik audytu nadal podaje, kto zmienił ustawienia,
kiedy i co się zmieniło; nie podaje już, czyje to były ustawienia. Raport, który odczytywał to
z `scopeId`, odczytuje aktualne ustawienia domyślne organizacji albo klienta z
`GET /api/v1/quick-order/preferences?scope=…&scopeId=…`.

#### Adresy organizacji znikają z dziennika audytu platformy {#addresses-audit-names-only}

Wydanie, które wprowadza tę zmianę, przestaje zapisywać identyfikator organizacji
w ogólnoplatformowym dzienniku audytu przy zapisach adresów organizacji, a wpis zmiany adresu
podaje, co się zmieniło (zgłoszenie #470). Ten dziennik to jedna tabela, którą czyta każdy
z uprawnieniem `audit_log:read`, niezależnie od tego, które organizacje widzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `address.create`,
  `address.update`, `address.delete` lub `address.anonymized` nie zawiera już identyfikatora
  organizacji. Wpis nadal jest przypisany do adresu po jego identyfikatorze.
- `address.create` i `address.update` podają teraz nazwy pól w `changedFields` (przy zmianie tylko
  te pola, których wartość się zmieniła) obok rodzaju adresu. Jak dotąd żaden z nich nie zawiera
  odbiorcy, ulicy, miejscowości, kodu pocztowego ani telefonu.
- Same adresy się nie zmieniają.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują identyfikator organizacji.

**Po aktualizacji** nie trzeba nic robić. Raport, który znajdował wpisy adresów organizacji po
`organizationId` w ich stanie, najpierw pobiera listę adresów organizacji
(`GET /api/v1/organizations/mine/addresses` albo `addressReadPort.listIdsForOrganization`),
a potem filtruje dziennik audytu po tych identyfikatorach.

#### Wpisy wycofanej osobistej książki adresowej nie zawierają konta ani organizacji {#customers-address-audit-names-only}

Wydanie, które wprowadza tę zmianę, przestaje zapisywać identyfikator konta klienta
i identyfikator organizacji osobistej w ogólnoplatformowym dzienniku audytu we wpisach o wierszach
wycofanej osobistej książki adresowej (zgłoszenie #470). Ten dziennik to jedna tabela, którą czyta
każdy z uprawnieniem `audit_log:read`, niezależnie od tego, które organizacje widzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `customer_address.merge`,
  `customer_address.merge_refused`, `customer_address.erased` lub `customer_address.anonymized` nie
  zawiera już identyfikatora konta klienta, a wpis przeniesienia nie zawiera już identyfikatora
  organizacji. Wpis nadal jest przypisany do wiersza po jego identyfikatorze. Przeniesienie nadal
  wskazuje adres organizacji, do którego trafił wiersz (`mergedIntoAddressId`), a odmowa — kod
  błędu.
- Same wiersze, książka adresowa organizacji i zadanie wycofania się nie zmieniają.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują identyfikatory.

**Po aktualizacji** nie trzeba nic robić. Usuwanie historii audytu klienta przez zadanie retencji
znajduje te wpisy po identyfikatorach wierszy, a nie po ich stanie, więc zmiana go nie dotyczy.

#### Tekst wyszukiwania eksportu zgłoszeń formularza znika z dziennika audytu platformy {#forms-export-audit-names-only}

Wydanie, które wprowadza tę zmianę, przestaje zapisywać tekst wyszukiwania eksportu zgłoszeń
formularza w ogólnoplatformowym dzienniku audytu (zgłoszenie #470). Ten dziennik to jedna tabela,
którą czyta każdy z uprawnieniem `audit_log:read`, niezależnie od tego, które organizacje widzi,
a tekst wyszukiwania to to, co wpisał pracownik — często adres e-mail zgłaszającego albo fragment
jego odpowiedzi.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `forms.entries.export` nie
  zawiera już `filter.q`. Gdy eksport był filtrowany tekstem wyszukiwania, `filter` zapisuje
  `hasQuery: true` oraz `queryLength`, czyli liczbę wpisanych znaków. Formularz, statusy, daty
  zgłoszenia, kanał sprzedaży i liczba wierszy są zapisywane jak dotąd.
- Sam eksport się nie zmienia.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują tekst wyszukiwania.

**Po aktualizacji** nie trzeba nic robić. Dziennik audytu nadal podaje, kto wyeksportował
zgłoszenia którego formularza, kiedy, z jakimi filtrami i ile wierszy; nie podaje już, czego
szukano.

#### Powody logowania jako klient i organizacje znikają z dziennika audytu platformy {#impersonation-reason-store}

Wydanie, które wprowadza tę zmianę, przestaje zapisywać w ogólnoplatformowym dzienniku audytu
powód, który administrator podaje przy logowaniu jako klient, oraz organizację, z której je
rozpoczęto (zgłoszenie #470). Ten dziennik to jedna tabela, którą czyta każdy z uprawnieniem
`audit_log:read`, niezależnie od tego, które organizacje widzi. Wydanie dodaje jedną tabelę,
`admin_impersonation_reasons`, którą tworzy krok migracji aktualizacji.

**Zmiana zachowania po aktualizacji:**

- Na ekranie **Dziennik audytu** i w `audit_logs read` nowy wpis `impersonation.start` nie
  zawiera już `reason` ani `organizationId`. Zapisuje `hasReason`, `reasonLength`, gdy podano
  powód, `organizationScoped` (czy logowanie rozpoczęto z ekranu organizacji) oraz
  `valueChangeId`, czyli identyfikator wiersza `admin_impersonation_reasons`, w którym jest powód.
  Wpis nadal jest przypisany do konta klienta i do administratora, który rozpoczął logowanie.
- Sam powód jest przechowywany w `admin_impersonation_reasons` i zapisywany w tej samej transakcji
  co wpis audytu. Żaden ekran jeszcze go nie pokazuje.
- Gdy konto klienta zostaje zanonimizowane, jego powody logowania jako klient są usuwane, a wpis
  `impersonation.reasons_erase` podaje, ile ich było.
- Rozpoczynanie i kończenie logowania jako klient działa jak dotąd.
- Wpisy zapisane przed aktualizacją nie są przepisywane: zachowują powód i organizację.

**Po aktualizacji** nie trzeba nic robić. Raport, który odczytywał powód z dziennika audytu,
odczytuje go z `admin_impersonation_reasons` po `valueChangeId` wpisu.

#### Adres panelu administracyjnego jest ustawieniem platformy {#admin-base-url-platform-input}

Wydanie, które wprowadza tę zmianę, czyni `ADMIN_BASE_URL` — adres panelu administracyjnego —
zmienną środowiskową platformy zamiast modułu `mfa` (zgłoszenie #185), dzięki czemu każdy moduł,
który wysyła e-maile do administratora, a nie tylko `mfa`, może z niej budować linki do panelu.

**Zmiana zachowania po aktualizacji:**

- `.env.example` instancji wymienia `ADMIN_BASE_URL` niezależnie od tego, czy `mfa` jest
  zainstalowany, a `endora install` wpisuje do niego adres panelu w tych samych przypadkach, w
  których robił to już dla `mfa`.
- Wartość musi być bezwzględnym adresem `http` lub `https` z hostem, ze ścieżką, jeśli panel ją
  ma (`https://shop.example.com/admin`), bez zapytania i bez fragmentu. Wartość ustawiona, która
  taka nie jest (`admin.example.com`, `/admin`), **blokuje start** backendu w każdym środowisku:
  backend kończy pracę z komunikatem `ADMIN_BASE_URL="…" is not an absolute http(s) URL with a
  host, and no query or fragment`. Do tej pory `mfa` używał takiej wartości bez zmian i budował
  przekierowanie logowania, które niczego nie otwierało.
- Bez tej wartości przekierowanie logowania `mfa` do panelu używa `http://localhost:3002` tylko
  poza produkcją. W produkcji nie zawiera bezwzględnego adresu — to ścieżka na hoście, który
  obsłużył powrót z logowania — i nigdy nie prowadzi na `localhost`.
- Poprawna wartość działa jak dotąd. Ukośnik na końcu jest pomijany.

**Po aktualizacji:**

1. Jeśli backend nie startuje, wskazując `ADMIN_BASE_URL`, ustaw pełny adres panelu, na przykład
   `https://admin.example.com`, albo usuń tę zmienną, i uruchom backend ponownie.
2. Jeśli instancja nie ma `mfa` i nigdy nie ustawiała `ADMIN_BASE_URL`, ustaw go teraz, aby
   e-maile do administratorów mogły zawierać link do panelu; bez niego linku nie ma.
3. Własny moduł, który czytał `process.env['ADMIN_BASE_URL']`, czyta zamiast tego
   `configuredAdminBaseUrl()` z `@endora-commerce/platform/kernel`. Funkcja zwraca adres bez
   ukośnika na końcu albo `null`, gdy adres jest nieustawiony — wtedy pomiń link.
   Własny moduł, który deklarował `ADMIN_BASE_URL` w polu `env` swojego manifestu, usuwa tę
   deklarację: należy ona do platformy, a `check:env-inputs` zgłasza moduł, który ją deklaruje.

#### Backend, który przestaje odpowiadać, jest restartowany {#backend-supervisor}

Wydanie, które wprowadza tę zmianę, uruchamia backend pod procesem nadzorującym, tak jak storefront
od wersji 0.109.0 (zgłoszenie #596). Docker restartuje kontener, który się **zakończył**, nigdy
taki, który jest jedynie *unhealthy*, więc proces backendu, który działał, ale przestał
odpowiadać — a w domyślnym `BACKEND_ROLE=all` razem z nim każdy konsument kolejek — pozostawał
niedostępny, dopóki ktoś go nie zrestartował.

**Zmiana zachowania po aktualizacji:**

- Poleceniem obrazu backendu jest `CMD ["node", "scripts/supervise.mjs", "dist/index.js"]`.
  Nadzorca odpytuje `/api/v1/_health` i po trzech kolejnych zapytaniach bez odpowiedzi kończy API
  i sam kończy pracę z kodem `1`, więc polityka restartu uruchamia nowy kontener. Liczy się każda
  odpowiedź HTTP, także `503` przy awarii bazy danych lub wyszukiwarki. Przy ustawieniach
  domyślnych zawieszone API zostaje zakończone w ciągu około 70 sekund.
- Przy `docker stop` nadzorca przekazuje `SIGTERM` i czeka do 25 sekund, aż konsumenci kolejek
  skończą pracę, zanim wyśle `SIGKILL`. Przykłady compose ustawiają w usłudze backendu
  `stop_grace_period: 30s` oraz `init: true`.
- Nowe, opcjonalne zmienne środowiskowe usługi backendu: `BACKEND_SUPERVISOR_PROBE`,
  `BACKEND_SUPERVISOR_PROBE_URL`, `BACKEND_SUPERVISOR_INTERVAL_SECONDS`,
  `BACKEND_SUPERVISOR_TIMEOUT_SECONDS`, `BACKEND_SUPERVISOR_FAILURES`,
  `BACKEND_SUPERVISOR_START_GRACE_SECONDS` i `BACKEND_SUPERVISOR_KILL_GRACE_SECONDS`. Ustawienia
  domyślne nie wymagają żadnej; wartość, której nadzorca nie potrafi odczytać, zatrzymuje kontener
  przy starcie. Ich znaczenie opisuje strona
  [Nadzorca procesu backendu](./deployment/backend-supervisor.md).
- `backend-migrate`, `backend-install` i osobna usługa workera uruchamiająca `node dist/worker.js`
  zachowują własne polecenia i nie są nadzorowane.
- Nowa instancja dostaje `backend/scripts/supervise.mjs` oraz opisane wyżej przykłady obrazu
  i compose.

**Po aktualizacji:**

1. `endora upgrade` nie zmienia przykładów wdrożenia ani własnych plików backendu. Skopiuj
   `backend/scripts/supervise.mjs` z nowo utworzonej instancji (albo z repozytorium platformy) do
   swojego backendu i zmień ostatnią linię Dockerfile backendu na
   `CMD ["node", "scripts/supervise.mjs", "dist/index.js"]`. Katalogiem roboczym obrazu musi być
   katalog backendu (w przykładzie `/app/backend`).
2. Dodaj `init: true` i `stop_grace_period: 30s` do usługi backendu w pliku compose
   (`docker run --init --stop-timeout 30` dla kontenera uruchamianego ręcznie).
3. Własna usługa, która nadpisuje `command` obrazu backendu — zadania migracji i instalacji,
   warstwa workerów — nie wymaga zmian: nadal uruchamia własne polecenie.

Bez tych zmian backend działa jak dotąd, bez nadzoru.

#### Logowanie federacyjne kończy się na własnym hoście sklepu {#federated-sign-in-storefront-handoff}

Wydanie, które zawiera tę zmianę, sprawia, że logowanie przez Google i Microsoft działa w sklepie
także wtedy, gdy API jest obsługiwane z innego hosta (issue #1279). Dostawca wraca na host API, a
ciasteczko sesji, które `callback` tam ustawiał, należało do tego hosta, więc sklep nigdy go nie
widział.

**Zmiana zachowania po aktualizacji:**

- `callback` klienta `GET /api/v1/auth/customer/oauth/{provider}/callback` nie ustawia już
  `b2b_session`, `b2b_mfa_challenge` ani `b2b_cart_merge_flash`. Odsyła przeglądarkę do
  `/auth/federated/complete?code=…` w sklepie tego kanału sprzedaży, na którym logowanie się
  zaczęło — do **Storefront URL** kanału (`sales_channels.storefront_url`), a bez niego do
  `STOREFRONT_BASE_URL` — a odmowy trafiają na `/login?error=…` tego sklepu.
- Sklep wymienia kod przez nowe `POST /api/v1/auth/customer/oauth/exchange`: raz, w ciągu
  sześćdziesięciu sekund, na tym samym kanale sprzedaży i tylko z sekretem wiążącym przeglądarkę.
  Odpowiedź niesie sesję w `Set-Cookie` i `{ status: 'authenticated', redirectPath, cartMerge }`
  albo `{ status: 'mfaRequired', challengeId, redirectPath }`; każda odmowa to
  `400 MFA_FEDERATED_HANDOFF_INVALID`. Koszyk z czasu przed zalogowaniem jest przenoszony w tym
  wywołaniu.
- `start` klienta `GET /api/v1/auth/customer/oauth/{provider}/start` wymaga parametru `binding`,
  czyli skrótu SHA-256 (hex) tego sekretu. Bez niego przeglądarka trafia na
  `/login?error=sign_in_failed`.
- Adresy przekierowania u dostawców się nie zmieniają, podobnie jak logowanie federacyjne w panelu
  administracyjnym.
- `deploy/compose.prod.yml` i `deploy/.env.prod.example` przekazują backendowi `MFA_OAUTH_*`;
  wcześniej tego nie robiły, więc stos produkcyjny zbudowany na ich podstawie nie mógł skonfigurować
  dostawcy.

**Po aktualizacji:**

1. Sklep skopiowany z wersji referencyjnej dodaje dwa route handlery
   `app/auth/federated/start/route.ts` i `app/auth/federated/complete/route.ts` wraz z modułami
   pomocniczymi `lib/auth/federated-sign-in-routes.ts` i `lib/auth/federated-sign-in-start-path.ts`,
   wywołanie wymiany `exchangeFederatedSignIn` w `lib/api/federated-sign-in.ts` oraz obie ścieżki w
   `HANDLERS_SINCE` w `lib/seo/robots-directive.ts`, dzięki czemu middleware nie dodaje do nich
   prefiksu języka ani ich nie przekierowuje. `SocialLoginButtons` prowadzi do
   `/auth/federated/start?provider=…&next=…` i traci właściwości `backendBaseUrl` oraz
   `salesChannelCode`; usuń je tam, gdzie strona logowania go renderuje. Sklep, który nadal
   prowadzi do `start` w API, dostaje odmowę `sign_in_failed` przy każdym logowaniu federacyjnym
   klienta.
2. Na każdym kanale sprzedaży obsługiwanym pod własnym hostem ustaw **Storefront URL** na ten host.
3. Wdrożenie zbudowane z własnego pliku compose przekazuje backendowi
   `MFA_OAUTH_GOOGLE_CLIENT_ID`, `MFA_OAUTH_GOOGLE_CLIENT_SECRET`, `MFA_OAUTH_MICROSOFT_CLIENT_ID`,
   `MFA_OAUTH_MICROSOFT_CLIENT_SECRET` i `MFA_OAUTH_MICROSOFT_TENANT`, jeśli oferuje logowanie
   federacyjne. Strona modułu `mfa` wymienia adresy przekierowania do zarejestrowania.

### Po aktualizacji do wydania 0.112.0 {#after-0-112-0}

`pnpm run upgrade 0.112.0` przenosi pakiety wydania z `0.111.0` i stosuje jego migracje — dwanaście
dla modułów z wcześniejszych wydań (każda działa tam, gdzie zadeklarowano jej moduł) i jeszcze jedną
dla nowego modułu `related_payers`, która działa dopiero wtedy, gdy instancja go zadeklaruje. **Żadna
migracja nie odmawia działania na istniejących danych i żadna nie przepisuje tabeli**; trzy z nich
tylko przenoszą instrukcje z zamrożonych migracji innego modułu i niczego nie zmieniają na instancji,
która je uruchomiła. Wydanie zamyka audyt UX panelu (zgłoszenie #1567): jeden system wizualny, jedna
strona listy, jeden przycisk *Zapisz* i jedna akcja główna na ekran w całym panelu, co **usuwa
dawne klasy `b2b-*` zestawu admin kit**, które może jeszcze renderować Twój własny moduł lub motyw.
Poza tym promocje są liczone od kwoty brutto, którą płaci kupujący, status płatności zamówienia
podlega grafowi przejść, zapis identyfikatora pliku, którego administrator nie widzi, jest odrzucany,
lista zapytań ofertowych w panelu jest stronicowana na serwerze, a `returns` przyjmuje reklamacje
towarów kupionych poza platformą i reklamacje gości bez konta. Kroki poniżej mówią, co zrobić i w
jakiej kolejności; każdy wpis po nich jest samodzielny, więc przeczytaj te, które dotyczą używanych
przez Ciebie części platformy.

#### Co zrobić i w jakiej kolejności {#after-0-112-0-steps}

Przed aktualizacją:

1. **Na instancji produkcyjnej, która wysyła newslettery, wybierz dane dostępowe SMTP** w ustawieniu
   *Email credentials* modułu `newsletter`. Bez nich wysyłka kampanii jest odrzucana z kodem
   `422 NEWSLETTER_PROVIDER_NOT_CONFIGURED`, zamiast trafiać do logu serwera
   ([Wysyłka newslettera](#after-0-112-0-newsletter)).
2. **Przejrzyj promocje, których minimalna kwota zamówienia lub próg „wydaj X” ustawiono jako kwotę
   netto.** Progi, limity rabatów kwotowych i rabaty procentowe są teraz liczone od brutto
   ([Promocje od brutto](#after-0-112-0-promotions)).

Sama aktualizacja:

3. **Uruchom `pnpm run upgrade 0.112.0`.** `setup` stosuje migracje moduł po module, w kolejności
   zależności modułów, a migracje każdego modułu w kolejności ich znaczników czasu. Według modułów:

   | Migracja | Moduł | Co robi |
   | --- | --- | --- |
   | `Migration20261117T065542CurrenciesTable` | `currencies` | Tworzy tabelę `currencies`, jej indeksy, kolumny, ograniczenia i wiersze `PLN` oraz `EUR`, gdzie nie utworzyła ich starsza migracja innego modułu; **na instancji, która je ma, nic się nie zmienia** |
   | `Migration20261117T065601DictionariesDefaultCurrencyFk` | `dictionaries` | Dodaje `countries_default_currency_fk`, gdzie go brakuje; na instancji, która go ma, nic się nie zmienia |
   | `Migration20261117T033143OrganizationsCustomerGroupColumn` | `organizations` | Tworzy `organizations.customer_group_id` i jej indeks, gdzie ich brakuje; na instancji, która je ma, nic się nie zmienia |
   | `Migration20261119T090000CartsBuyingFor` | `carts` | Kolumny `carts.buying_for_organization_id` i `buying_for_terms` dopuszczające pustą wartość: płatnik powiązany, dla którego kupowany jest koszyk |
   | `Migration20261118T162646OrdersPayerOnOrder` | `orders` | Cztery kolumny płatnika w `orders` dopuszczające pustą wartość i indeks na `payer_organization_id`; żadne istniejące zamówienie nie ma płatnika |
   | `Migration20261116T204304InvoicesInvoiceLineKindRetained` | `invoices` | `invoice_lines.line_kind` dopuszcza `retained`, kwotę zatrzymaną przy zwrocie |
   | `Migration20261113T145001ReturnsAuthorizerStatusNotifications` | `returns` | `return_cases.authorized_by_admin_user_id`, uzupełniana z dziennika audytu, i `return_statuses.notify_customer_on_entry`, wyłączona dla każdego statusu |
   | `Migration20261113T155433ReturnsOffPlatformComplaints` | `returns` | `return_cases.order_id` dopuszcza pustą wartość, z kolumnami reklamacji bez zamówienia z platformy; `return_case_attachments` ma `organization_id`, uzupełnianą z jej sprawy; tabela `return_case_clauses` — zob. [Zwroty](#after-0-112-0-returns) |
   | `Migration20261116T104415ReturnsGuestComplaints` | `returns` | `return_cases.customer_account_id` dopuszcza pustą wartość, z kolumnami gościa w sprawach, komentarzach i załącznikach; tabela `return_guest_verifications` |
   | `Migration20261117T120057QuoteRequestsRenumberResubmittedPlaceholders` | `quote_requests` | **Nadaje numer z sekwencji każdemu zapytaniu ofertowemu, które wciąż nazywa się `QR-<uuid>`**, od najstarszego; nieodwracalna, a teksty już wygenerowane zachowują numer zastępczy |
   | `Migration20261122T074243CrmOpportunityListSavedViews` | `crm` | Tabela `crm_opportunity_list_saved_views`, pusta |
   | `Migration20261122T074256ProjectsListSavedViews` | `projects` | Tabela `project_list_saved_views`, pusta |

   Zadeklarowanie `related_payers` dodaje `Migration20261118T144820RelatedPayersLinksAndRequests`,
   która tworzy tylko dwie własne tabele modułu (krok 7).

Po aktualizacji, zanim instancja znów przyjmie ruch:

4. **Przenieś storefront.** Storefront skopiowany z wcześniejszego wydania nie ma stron reklamacji
   gościa i śledzenia sprawy, ekranów płatników na koncie ani załączników i klauzul formularza zwrotu.
   Najkrótsza droga to przeniesienie storefrontu wydania w całości —
   `git diff v0.111.0 v0.112.0 -- storefront` w repozytorium platformy wypisuje każdą zmianę.
5. **Zwolnij rezerwacje kredytu zamówień z limitem kredytowym rozliczonych przez
   `POST /api/v1/payments/receive`** przed tym wydaniem: uruchom `pnpm run cli orders
   transition-effects-repair`, przejrzyj, co wypisze, a potem uruchom je ponownie z `--apply`
   ([Status płatności](#after-0-112-0-payment-status)).

W dowolnym momencie:

6. **Włącz to, co teraz oferuje `returns`**, dla każdego kanału sprzedaży: reklamacje towarów kupionych
   poza platformą (`returns.off_platform_complaints_enabled`), potem reklamacje gości
   (`returns.guest_complaints_enabled`) oraz odbiorców nowych spraw (`returns.new_case_recipients`).
   Po aktualizacji wszystko jest wyłączone ([Zwroty](#after-0-112-0-returns)).
7. **Zadeklaruj `related_payers`**, jeśli organizacja kupująca ma składać zamówienia, za które płaci
   inna organizacja ([Dodawanie modułu nowego w wydaniu](#adding-a-new-module)). Moduł startuje
   wyłączony; włącz go na ekranie **Modules** i w kanale sprzedaży.
8. **Własny kod**, który renderuje klasy `b2b-*` zestawu admin kit, montuje samodzielnie `ScopePicker`,
   `RuleBuilder` lub jeden z paneli zestawu, wywołuje API załączników zwrotów, zapisuje identyfikatory
   plików, wysyła `status` organizacji w `PATCH`, ustawia statusy płatności albo czyta listę zapytań
   ofertowych panelu jednym wywołaniem, wymaga zmian opisanych w
   [Zmianach niezgodnych wstecz](#after-0-112-0-breaking).

#### Promocje od brutto {#after-0-112-0-promotions}

Promocje są liczone od kwoty brutto, którą płaci kupujący (zgłoszenia #1350 i #1396). Promocje
procentowe i z darmowymi sztukami biorą swoją część brutto towarów, więc za tę samą promocję kupujący
płaci mniej niż dotąd: „10 % taniej na koszyk” przy VAT 23 % odejmowało około 8,1 % kwoty, którą
płacił kupujący, a teraz odejmuje 10 %, a darmowa sztuka jest darmowa razem z VAT. `minCartSubtotal`,
suma koszyka w kreatorze reguł i progi „wydaj X” porównują brutto towarów przed rabatem, a rabaty
kwotowe są ograniczone do brutto, więc niektóre promocje obejmują koszyki, które dotąd pomijały:
minimalna kwota 500 wymagała 500 netto, a teraz wymaga 500 brutto. Zamówienia złożone przed
aktualizacją się nie zmieniają. Wywołujący `POST /api/v1/admin/promotions/preview` wysyła `taxRate`
w każdej pozycji, aby dostać rabat, jaki dostałoby zamówienie.

#### Status płatności {#after-0-112-0-payment-status}

Status płatności zamówienia podlega grafowi przejść (zgłoszenie #1574). Trasa panelu odrzuca `paid`
dla zamówienia `refunded` oraz `refunded` dla zamówienia nigdy nieopłaconego z kodem
`409 ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED`; prośba o status, który zamówienie już ma, niczego
nie zmienia i nie zapisuje wpisu audytu. Rozliczenie podlega temu samemu grafowi: spóźniona odmowa nie
wstrzymuje już opłaconego zamówienia, a wiersz płatności nadal zapisuje to, co zgłosiła bramka.
Zamówienie z limitem kredytowym rozliczone przez `POST /api/v1/payments/receive` zwalnia teraz
rezerwację kredytu po zatwierdzeniu (zgłoszenie #1576); rozliczone przed aktualizacją może ją nadal
trzymać, co naprawia krok 5.

#### Zwroty {#after-0-112-0-returns}

`returns` sam przechowuje pliki sprawy, wysyła cztery wiadomości e-mail (nowa sprawa, zgłoszenie,
komentarz i wejście w status), zapisuje, kto autoryzował sprawę, i przyjmuje dwa nowe rodzaje spraw,
każdy wyłączony, dopóki kanał sprzedaży go nie włączy (`specs/180-off-platform-complaints/`,
`specs/181-guest-complaints/`):

- **Reklamacja bez zamówienia z platformy**, dotycząca towaru kupionego gdzie indziej; rozstrzyga się
  ją wymianą, naprawą lub *rozliczeniem poza platformą*, nigdy zwrotem pieniędzy ani uznaniem. Klauzule,
  które klient akceptuje lub które mu się pokazuje, edytuje się na nowym ekranie *Warunki zwrotów
  i reklamacji*.
- **Reklamacja gościa** bez konta klienta, który potwierdza adres e-mail jednorazowym linkiem
  i śledzi sprawę przez prywatny link śledzenia. Link jest zapieczętowany pieczęcią kursora platformy,
  więc **zmiana `SESSION_COOKIE_SECRET` unieważnia każdy link gościa**. Dane kontaktowe, adres i pliki
  gościa są usuwane po `returns.guest_data_retention_days` dniach od zamknięcia sprawy (domyślnie 90).

Wiersze załączników zapisane przez dawne API zachowują `asset_id` i mają typ `other`; zostają w bazie,
ale nie są wypisywane w sprawie i nie da się ich pobrać. `returns` wiąże się teraz z `_i18n`,
`admin_users`, `assets_library` i `catalog`; `setup` deklaruje je, jeśli instancja tego nie zrobiła.

#### Wysyłka newslettera {#after-0-112-0-newsletter}

Na instancji produkcyjnej (`NODE_ENV=production`) wysyłka kampanii newslettera wymaga działających
danych dostępowych e-mail: ustawienia `newsletter.email_credentials` wskazującego dane `email_adapter`
rodzaju SMTP, które się rozwiązują (zgłoszenie #1334). Bez nich wysyłka jest odrzucana z kodem
`422 NEWSLETTER_PROVIDER_NOT_CONFIGURED`, a kampania zachowuje swój status; dotąd trafiała do logu
serwera, nie docierała do żadnej skrzynki i wyglądała na wysłaną. Instancje deweloperskie i testowe
zachowują ujście konsolowe.

#### Zmiany niezgodne wstecz {#after-0-112-0-breaking}

Dla klientów API i integratorów:

- **Załączniki zwrotów** (`specs/180-off-platform-complaints/`): `attachmentAssetIds` w
  `POST /api/v1/returns` oraz treść JSON `{ assetId }` w `POST /api/v1/returns/:id/attachments` są
  usunięte. Prześlij każdy plik przez `POST /api/v1/returns/uploads` (multipart `file` i `type`)
  i złóż sprawę z `attachments: [{ uploadId }]`; plik do złożonej sprawy dodaje się jako multipart.
  `returnAttachmentSchema` nie ma już `assetId`. `customerAccountId` w podsumowaniu i szczegółach
  sprawy to `uuid | null`, `null` dla sprawy gościa.
- **Identyfikatory plików dodawane przez zapis są sprawdzane** (zgłoszenia #544, #1354): zapisy CMS,
  katalogu, bloga, szablonów dokumentów, ustawień, PWA, kanałów sprzedaży i wiadomości transakcyjnych
  odrzucają z kodem `404` identyfikator pliku, którego administrator nie widzi lub który nie istnieje;
  identyfikatory, które rekord już przechowuje, nie są sprawdzane. W treści Page Buildera odwołaniem
  do pliku jest tylko klucz kończący się na `assetId` (zgłoszenie #1359), a zapisy treści katalogu
  i bloga odpowiadają `ASSET_NOT_FOUND` zamiast `NOT_FOUND`.
- **`PATCH /api/v1/admin/organizations/:id` odrzuca `status`** (zgłoszenie #1468): zmienia się go przez
  `…/approve`, `…/reject`, `…/block` lub `…/unblock`. Cztery odmowy `organizations` odpowiadają
  `ORGANIZATION_PERSONAL` lub `ORGANIZATION_STATUS_INVALID` zamiast `VALIDATION_FAILED` (zgłoszenie
  #629).
- **Przejścia statusu płatności** są odrzucane tak, jak opisuje
  [Status płatności](#after-0-112-0-payment-status); `orderPaymentStatusApplyPort` odpowiada polem
  `outcome`.
- **`GET /api/v1/admin/quote-requests` odpowiada jedną stroną** (zgłoszenie #317): przeglądaj ją przez
  `page` i `pageSize` (domyślnie 25, najwyżej 200) albo czytaj `pagination.total`.
- **Dwie odmowy treści Page Buildera z kodem `ATTRIBUTE_VALUE_REJECTED`** niosą `details.code` i klucz
  zamiast listy `{ path, issue }` (zgłoszenie #1223).
- **`GET /api/v1/admin/audit-log/recent-activity`** odpowiada na błędne zapytanie kodem
  `VALIDATION_FAILED` w standardowej kopercie zamiast `validation_error` (zgłoszenie #1339).

Dla autorów modułów, motywów i nakładek:

- **Dawne klasy zestawu admin kit są usunięte z `theme.css`** (zgłoszenia #1436, #1488, #1492, #1502):
  `.b2b-page-head*`, `.b2b-card*`, `.b2b-btn*`, `.b2b-field*`, `.b2b-select`, `.b2b-label`,
  `.b2b-help`, `.b2b-input-wrap`, `.b2b-tbl`, `.b2b-table`, `.b2b-bulkbar`, `.b2b-row`, `.b2b-col`,
  `.b2b-grow`, `.b2b-mono`, `.b2b-tabular` i `.b2b-hr`. Moduł, który renderuje jedną z nich, dostaje
  nieostylowane znaczniki. Użyj `PageHeader`, `Card`, `Button`, `Input`, `Select`, `FormField`,
  `Table` i `ListToolbarSearch` z zestawu albo narzędzi Tailwind; dziennik zmian
  `@endora-commerce/admin-kit` dla 0.112.0 przypisuje każdą klasę. Nadpisanie jednej z nich w motywie
  przenosi się na tokeny (`--card-pad`, `--fs-section-title`). Usunięty jest też blok tokenów `.dark`
  (zgłoszenie #1810).
- **Karty są gęstsze, a panele zestawu są sekcjami** (zgłoszenia #1437, #1438, #1488, #1503): `Card`
  ma wypełnienie 16 px, `CardTitle` to `h2`; `CustomFieldValuesPanel`, `FieldProtectionSummary`,
  `FieldProtectionPricePanel`, `ScopePicker` i `RuleBuilder` nie rysują własnej ramki — przekaż
  `chrome="card"` tam, gdzie któryś stoi na stronie sam.
- **`@endora-commerce/page-builder-admin` usuwa `PageBuilderTemplateActions` i
  `PageBuilderHeaderShell`** (zgłoszenie #1494): przekaż ich właściwości do `PageBuilderHeaderActions`.
  **`SectionPreset.build` z `@endora-commerce/cms-components`** przyjmuje rozwiązane teksty zamiast
  funkcji tłumaczącej (zgłoszenie #1684).
- **`ChannelMembershipListResponseSchema`** jest usunięty z `@endora-commerce/contracts` (zgłoszenie
  #1162); użyj `ChannelMemberIdListResponseSchema`. `importChannelTargetSchema` wymaga `name`.
- **Porty zyskują metody**, które implementacja spoza platformy musi dodać:
  `SalesRepAssignmentPort.listOrganizationIdsWithAssignments()`, `InvoicePdfPort.renderInvoice()`,
  `SettingsAdminPort.resetValuesForSubset()` i `AuditPort.queryFacets()`.
  `ModerationActionsPanel` przyjmuje wymaganą właściwość `canModerate`.
- **Klucze tłumaczeń są usunięte** z kilku pakietów, bo zmieniły się ekrany, które je czytały;
  wdrożenie, które nadpisuje taki klucz, usuwa go. `CHANGELOG.md` każdego modułu dla 0.112.0 je
  wymienia.

Ta sekcja została napisana 23 listopada 2026 r. na gałęzi wydania `release/version-0.112.0`, na
podstawie zestawów zmian wydania porównanych z jego migracjami i manifestami. Żaden pull request tego
cyklu nie dopisał na tej stronie własnego wpisu. W chwili jej pisania żadna instancja nie była
aktualizowana przez `pnpm run upgrade 0.112.0`; kolejność kroków nie jest sprawdzona.

### Po aktualizacji do wydania 0.113.0 {#after-0-113-0}

`pnpm run upgrade 0.113.0` przenosi pakiety wydania z `0.112.0` i stosuje jego migracje — siedem,
dla scalania rekordów, pól niestandardowych w notatkach i operatorskiego układu formularzy. **Żadna migracja nie odmawia działania na
istniejących danych i żadna nie przepisuje tabeli.** To wydanie dotyczy przede wszystkim kodu, który
instancja pisze sama, a trzy jego zmiany dotykają każdej instancji, która taki kod ma: platforma i
wszystkie moduły działają na **MikroORM 7**, więc własne zakresy `@mikro-orm/*` instancji trzeba
zmienić ręcznie przed aktualizacją; **moduły nakładkowe (overlay) są kompilowane i sprawdzane pod
względem typów**, więc instancja aktualizowana z `0.112.0` wymaga **dwóch uruchomień**
`pnpm run upgrade`; a wąskie porty zapisu dziewięciu agregatów są **wycofane** i zostaną usunięte w
`0.114.0`. Poza tym moduł nakładkowy może mieć własne encje, migracje, porty i ekran panelu, tabele
poboczne są deklarowane i weryfikowane, obok hooków poleceń pojawia się middleware poleceń, operatorzy
mogą scalać zduplikowane organizacje i projekty, a notatki szans sprzedaży i projektów mają pola
niestandardowe. Storefront nie zmienia się w tym wydaniu: aktualizacja przenosi jego pakiety i nie ma
nic do przeniesienia ręcznie. Kroki poniżej mówią, co zrobić i w jakiej kolejności; każdy wpis po nich
jest samodzielny, więc przeczytaj te, które dotyczą używanych przez Ciebie części platformy.

#### Co zrobić i w jakiej kolejności {#after-0-113-0-steps}

Przed aktualizacją:

1. **Przenieś własne pakiety MikroORM instancji na wersję 7.** W **głównym** `package.json`
   instancji, w `devDependencies` (tam umieścił je `create-endora-commerce`; `backend/package.json`
   nie deklaruje żadnych), ustaw `@mikro-orm/core`, `@mikro-orm/postgresql` i `@mikro-orm/migrations`
   na `^7.2.11`, dodaj
   `@mikro-orm/decorators` w wersji `^7.2.11` i `reflect-metadata` w wersji `^0.2.2`, a usuń
   `@mikro-orm/cli`, jeśli instancja je dodała. `pnpm run upgrade` nie zmienia tych zakresów
   ([MikroORM 7](#mikro-orm-7)).
2. **Dostosuj własny kod do MikroORM 7 i do budowania nakładek**, jeśli instancja go ma: moduł
   nakładkowy, encję, migrację, skrypt. Dekoratory pochodzą z `@mikro-orm/decorators/legacy`, a kod
   nakładki nie może używać `enum`, `namespace` ani właściwości parametru konstruktora
   ([MikroORM 7](#mikro-orm-7), [Moduły nakładkowe](#after-0-113-0-overlays)). Obie zmiany kompilują
   się także na `0.112.0`, więc można je zatwierdzić wcześniej.
3. **Na instancji z dużym dziennikiem audytu zarezerwuj czas na jeden indeks.** Migracja `core` tworzy
   `audit_log_entries_merge_id_idx` bez `concurrently`, więc zapisy do `audit_log_entries` czekają, aż
   indeks powstanie. Gdy API i jego workery są zatrzymane, nic nie zapisuje.

Sama aktualizacja:

4. **Uruchom `pnpm run upgrade 0.113.0`, a z `0.112.0` uruchom je dwa razy.** Pierwsze uruchomienie
   wykonuje CLI z `0.112.0`: przenosi każdy pakiet wydania na `0.113.0` i uruchamia `setup`. Drugie
   wykonuje zainstalowane przez nie CLI z `0.113.0`, które przepisuje okablowanie instancji do nowej
   postaci ([Moduły nakładkowe](#after-0-113-0-overlays)) i ponownie uruchamia `setup`. Od `0.113.0`
   jedno uruchomienie robi jedno i drugie. Pierwsze uruchomienie wykonuje `setup` jeszcze na
   okablowaniu z `0.112.0`, którego `backend/src/migrate.ts` importuje `refuseOverlaySchema`: to
   wydanie zachowuje tę funkcję jako przestarzałą i niewykonującą niczego, więc ten plik nadal się
   wczytuje. Drugie uruchomienie usuwa import i wywołanie z nieedytowanego pliku; jeśli go edytowałeś,
   usuń je sam przed `0.114.0`, które tę funkcję usuwa. Jeśli uruchomienie zatrzyma się w `setup`,
   gdy pakiety są już w `0.113.0`, usuń przyczynę, a potem uruchom `pnpm install` i
   `pnpm run setup`: ponowne `pnpm run upgrade` zastaje instancję w `0.113.0` i nie instaluje
   pakietów ponownie.
   `setup` stosuje migracje moduł po module, w kolejności zależności modułów, a migracje każdego
   modułu w kolejności ich znaczników czasu:

   | Migracja | Moduł | Co robi |
   | --- | --- | --- |
   | `Migration20261125T082017CoreRecordMerges` | `core` | Tabele `record_merges`, `record_merge_steps` i `record_merge_locks`, puste, oraz indeks częściowy na `audit_log_entries ((state_after ->> 'mergeId'))` — zob. krok 3 |
   | `Migration20261128T190224CustomFieldsFormLayoutOverrides` | `custom_fields` | Tabela `custom_field_form_layout_overrides`, pusta, unikalna na formularzu i kluczu pola |
   | `Migration20261128T220617CustomFieldsFormLayoutOperations` | `custom_fields` | Tabela `custom_field_form_layout_operations`, pusta, i sekwencja `custom_field_form_layout_version_seq`; `version` nadpisań staje się `bigint` |
   | `Migration20261125T082019OrganizationsMergePointer` | `organizations` | Kolumny `merged_into_organization_id`, `merged_at` i `merge_id` dopuszczające pustą wartość; scalony wiersz musi być zarchiwizowany; warunek obecności NIP-u firmy jest złagodzony tylko dla scalonych wierszy |
   | `Migration20261127T091624CrmOpportunityCommentCustomFieldValues` | `crm` | `crm_opportunity_comments.custom_field_values`, `jsonb not null default '{}'` |
   | `Migration20261125T124200ProjectsMergePointer` | `projects` | Kolumny `merged_into_project_id`, `merged_at` i `merge_id` dopuszczające pustą wartość |
   | `Migration20261127T091628ProjectsCommentCustomFieldValues` | `projects` | `project_comments.custom_field_values`, `jsonb not null default '{}'` |

5. **Nanieś ponownie swoje zmiany na pliki okablowania, które zgłosi drugie uruchomienie.** Plik
   okablowania jest przepisywany tylko wtedy, gdy jest dokładnie taki, jaki zapisało `0.112.0`; plik,
   który zmieniłeś, jest wymieniany z nazwy i zostawiany bez zmian. Nanieś zmianę na nową postać, którą
   pokazuje `endora new instance`, a potem uruchom `pnpm run build`.
6. **Jeśli `setup` zatrzyma się w `generate`, uzupełnij nowe wpisy rozbieżności.** `pnpm run generate`
   generuje na nowo `divergence.generated.md` i `.json`, a po ich zapisaniu kończy się kodem `1`,
   dopóki któryś wpis nie ma uzasadnienia. To wydanie zapisuje trzy nowe rodzaje wpisów —
   `column-extension`, `command-middleware` i `form-override` — i nie zapisuje już portu, który jeden
   moduł nakładkowy pobiera od drugiego. Dodaj zdanie w `reasons` w `apps/<deployment>/divergence.ts`
   dla każdego nowego wpisu, usuń każde uzasadnienie `port-consumed:<module>:<port>`, które raport
   oznacza jako nieopisujące niczego, zatwierdź oba wygenerowane pliki i uruchom `pnpm run setup`.

Po aktualizacji, zanim instancja znów przyjmie ruch:

7. **Buduj obraz panelu dla wdrożenia.** W swojej kopii `deploy/Dockerfile.admin` dodaj
   `ARG DEPLOYMENT=<deployment>` i `ENV DEPLOYMENT=$DEPLOYMENT` przed `RUN pnpm run build:admin` i
   przekaż `--build-arg DEPLOYMENT=<deployment>`. Bez nich obraz jest czystym rdzeniem i nie zawiera
   żadnego ekranu nakładek wdrożenia.
   Własny `typecheck` członu panelu potrzebuje typów Reacta, których instancja utworzona przed tym
   wydaniem nie deklaruje (zgłoszenie #1955): uruchom raz
   `pnpm --filter ./admin add -D @types/react@^19.2.14 @types/react-dom@^19.2.3`. Drugie uruchomienie
   aktualizacji przepisuje nieedytowany `admin/tsconfig.json`; jego nowe `compilerOptions.paths['*']`
   wymienia `./node_modules/@types/*` jako pierwsze, więc typy są odczytywane. Edytowany plik zostaje
   bez zmian i w postaci zapisanej przez `0.112.0` nie ma wpisu `'*'`, więc nic w nim nie trzeba.
8. **Uruchom ponownie API, jego workery i podgląd panelu.** Scalanie organizacji i projektów działa na
   kolejce BullMQ `platform.record-merge`, którą obsługuje tylko proces uruchamiający workery. Od teraz
   po każdej zmianie w `apps/` uruchom `pnpm run build` przed startem: proces odmawia startu na
   zbudowanych nakładkach, które nie odpowiadają już źródłom.
9. **Przejrzyj log startu pod kątem dwóch ostrzeżeń**, które w `0.114.0` staną się odmowami:
   `undeclared-entity-extension` (tabela poboczna do zadeklarowania, zob.
   [Tabele poboczne](#after-0-113-0-authors)) i `kernel.decoration.deprecated` (dekoracja punktu
   zabezpieczeń do zastąpienia, zob. [Middleware poleceń](#after-0-113-0-authors)).

W dowolnym momencie, ale przed `0.114.0`:

10. **Nadaj `organizations:merge`**, a także `projects:merge`, na ekranie ról (`/admin-roles`)
    administratorom, którzy mają scalać duplikaty ([Dla operatorów](#after-0-113-0-operators)).
11. **Przenieś własny kod z wycofanych portów** ([Wycofane porty](#after-0-113-0-deprecations)).
    Zostaną usunięte w `0.114.0`.
12. **Zaktualizuj filtry dziennika audytu, raporty i integracje**, które wybierają wpisy newslettera
    lub edycji masowej po akcji ([Dla klientów API i integratorów](#after-0-113-0-api)).

#### Dla operatorów {#after-0-113-0-operators}

**Scalanie zduplikowanych organizacji i projektów** (`specs/192-organization-merge/`). *More → Merge a
duplicate into this organization…* na stronie organizacji firmowej albo **Merge organizations** w
⌘K / CTRL+K scala duplikat z organizacją, która zostaje: jej członkowie, adresy, koszyki, zamówienia,
zapytania ofertowe, faktury, zwroty i rekordy każdego innego modułu przechodzą do niej, a duplikat
jest archiwizowany ze wskazaniem na nią. Scalenia nie da się cofnąć. Lista scaleń
(`/organizations/merges`) pokazuje najpierw te, które wymagają uwagi, z przyciskiem **Resume**.
Scalanie wymaga nowego uprawnienia `organizations:merge`, którego nie ma predefiniowana rola
przedstawiciela handlowego, a administrator musi mieć dostęp do obu organizacji. Projekty scala się
tak samo z ekranu projektu, z uprawnieniem `projects:merge`, którego nie ma żadna predefiniowana rola.
W trakcie scalania zapis wskazujący duplikat jest odrzucany; scalenie nie może się zacząć, dopóki
duplikat ma nierozliczone złożenie zamówienia lub płatność bramki wciąż u dostawcy. Zobacz stronę
modułu `organizations` *Scalanie zduplikowanych organizacji*.

**Potwierdzenie adresu e-mail pierwszego użytkownika nie aktywuje już organizacji** (zgłoszenie
#1893). Przy `organizations.moderation.mode` równym `manual` organizacja zarejestrowana samodzielnie
czeka, aż operator ją zatwierdzi, a link weryfikacyjny nie przywraca już organizacji odrzuconej lub
zablokowanej przez operatora. `auto` nadal zatwierdza przy rejestracji.

**Automatyzacje newslettera zapisują subskrybentów** (zgłoszenie #1833). Dotąd aktywna automatyzacja
nigdy się nie uruchamiała. Zapis na newsletter lub potwierdzenie podwójnej zgody zapisuje teraz
subskrybenta do każdej aktywnej automatyzacji, do której właśnie zaczął pasować. Aktywacja
automatyzacji nie zapisuje subskrybentów, którzy już do niej pasują, a subskrybenci automatyzacji
aktywowanej przed tym wydaniem nie są zapisywani teraz: wyślij im tę sekwencję jako kampanię.

**Pola niestandardowe organizacji i klientów mogą być filtrami list** (zgłoszenie #1903): *Use as list
filter* w definicji pola obu typów, a listy organizacji i klientów pokazują pole w *More filters*
administratorowi z uprawnieniem `custom_fields:read`.

**Notatki szans sprzedaży i projektów mają pola niestandardowe** (zgłoszenie #2005). Ekran **Custom
fields** oferuje dwa nowe typy rekordów, *Opportunity note* i *Project note*; zakładka *Notes* szansy
sprzedaży lub projektu pokazuje pola przy pisaniu i edycji notatki oraz wartości każdej notatki. Pole
oznaczone tam jako wymagane jest wymagane w każdej nowej notatce, także przez API. Na przykład, aby
klasyfikować notatki według typu, dodaj do typu rekordu *Opportunity note* pole *Select*, np. *Typ
notatki*, z jego opcjami: od razu pojawi się w formularzu notatki, bez kodu i bez wdrożenia. Pola
widzą administratorzy, których rola ma uprawnienie `custom_fields:read`, bo formularz odczytuje ich
definicje; nadaj je każdej roli, która pisze notatki.

**Układ formularza panelu można dostosować, na razie przez API** (`specs/193-admin-form-extensions/`
WP-L1). Administrator z nowym uprawnieniem `custom_fields:forms` (*Manage form layout*, obok
`custom_fields:read`) może zmienić etykietę, przenieść, ukryć lub ustawić jako tylko do odczytu pole
zadeklarowanego formularza oraz cofnąć taką zmianę. Zmienia to wyłącznie to, co formularz pokazuje:
żadne API nie przyjmuje ani nie zwraca niczego inaczej. Ekran do tej edycji pojawi się w kolejnym
wydaniu; do tego czasu na instancji, na której nikt nie wywołuje tych tras, nic się nie zmienia
([Dla klientów API i integratorów](#after-0-113-0-api)).

**Odrzucona przez regułę pola automatyczna szansa jest zgłaszana** (#2048). Dotyczy tylko wdrożenia,
które zaostrza regułę pól szansy: gdy szansa, którą utworzyłoby złożone zamówienie lub zapytanie
ofertowe, ją narusza, dokument zostaje bez szansy, API zapisuje w logu `refused-by-field-rule` na
poziomie warn, a domyślny opiekun handlowy organizacji dostaje powiadomienie
`opportunity_auto_create_refused` z odnośnikiem do dokumentu. Bez domyślnego opiekuna albo przy
wyłączonych powiadomieniach jedynym śladem jest log.

**PDF zapytania ofertowego** drukuje nazwy produktów w języku układu, odczytywane z katalogu w chwili
tworzenia PDF-a, a kolumna tabeli pozycji może **Print as a link** do strony produktu w storefroncie
kanału (zgłoszenie #1904). Istniejące szablony drukują się jak dotąd, dopóki kolumna nie zostanie
zaznaczona; tam, gdzie katalog nie podaje nazwy, drukowana jest nazwa zapisana w pozycji.

**Wpis audytu może podawać inną akcję lub innego wykonawcę niż dotąd:**

- każda akcja subskrybenta i blokady newslettera ma nową nazwę, `newsletter_subscribe` →
  `newsletter_subscriber.subscribe` itd. ([Dla klientów API](#after-0-113-0-api));
- zapisy produktów w edycji masowej to `product.bulk_update.item` zamiast `product.update`;
- progi stanów magazynowych kategorii to `category.inventory_thresholds.set` modułu `catalog`, a
  `low_stock_threshold.update` modułu `inventory` nie zawiera już `perCategoryCount`;
- zastąpienie kanałów sprzedaży organizacji zapisuje jeszcze jeden wpis `organization` z
  identyfikatorami kanałów przed i po;
- samodzielne anulowanie zamówienia przez kupującego wskazuje klienta działającego we własnym imieniu
  (`actorCustomerAccountId`) zamiast wypełniać kolumnę impersonacji;
- zapis, który integracja po stronie serwera wykonuje przez port agregatu, wskazuje aktora
  systemowego i kod `source` integracji.

Wpisy zapisane przed aktualizacją nie są przepisywane.

#### Dla klientów API i integratorów {#after-0-113-0-api}

- **Akcje audytu newslettera mają nowe nazwy** (zgłoszenie #1843), bez aliasu: `newsletter_subscribe`,
  `newsletter_resubscribe`, `newsletter_confirm`, `newsletter_unsubscribe`, `newsletter_deactivate`
  i `newsletter_delete` stają się `newsletter_subscriber.subscribe`, `.resubscribe`, `.confirm`,
  `.unsubscribe`, `.deactivate` i `.delete`; `newsletter_bounce` i `newsletter_complaint` stają się
  `newsletter_suppression.bounce` i `.complaint`. Zapytanie o dziennik audytu po akcji pyta o obie
  nazwy, aby objąć wpisy sprzed i po aktualizacji.
- **Produkty w edycji masowej są audytowane jako `product.bulk_update.item`**; filtr, który liczył je
  w `product.update`, czyta nową akcję.
- **`POST /api/v1/admin/quote-requests/:id/assign` odrzuca nieuprawnionego przypisanego** z kodem
  `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` (zgłoszenie #1906): administrator musi być aktywny, mieć
  `rfqs:handle` i dostęp do organizacji zapytania. Wyczyszczenie przez `null` jest dozwolone.
  `adminUserId` w `rfq.created_by_admin.v1` może być `null` dla oferty utworzonej przez workera.
- **Scalony rekord odpowiada inaczej** (`specs/192-organization-merge/`). Zapis wskazujący scaloną
  organizację jest odrzucany z kodem `409 ORGANIZATION_MERGED`, z organizacją docelową w
  `details.survivorId`, a scalony projekt z kodem `409 PROJECT_MERGED`; zapis wskazujący duplikat
  trwającego scalenia jest odrzucany z kodem `409 RECORD_MERGE_IN_PROGRESS`. Szczegóły scalonej
  organizacji lub projektu zawierają `mergedIntoOrganizationId` / `mergedIntoProjectId`, `mergedAt` i
  `mergeId`. Dostępne są dwa nowe typy zdarzeń webhooków: `organization.merged.v1` i
  `project.merged.v1`.
- **Pola niestandardowe notatek** (zgłoszenie #2005): `POST` i `PATCH` dla
  `/api/v1/admin/crm/opportunities/:id/comments…` i `/api/v1/admin/projects/:id/comments…`
  przyjmują `customFieldValues`, sprawdzane regułami administratora
  (`422 CUSTOM_FIELD_VALUE_INVALID`), a listy komentarzy je zwracają (`{}` dla wiadomości). Wiadomość
  z niepustym `customFieldValues` jest odrzucana z kodem `422 VALIDATION_FAILED`. Klient, który tworzy
  notatki, kończy się błędem na polu oznaczonym przez operatora jako wymagane, dopóki go nie wyśle.
- **Filtry pól niestandardowych** w `GET /api/v1/admin/organizations` i `GET /api/v1/admin/customers`
  (`customFieldFilters`), z oferowanymi polami pod `…/organizations/custom-field-filters` i
  `…/customers/custom-field-filters`; pole, którego lista nie oferuje, jest odrzucane z kodem
  `400 CUSTOM_FIELD_FILTER_UNAVAILABLE`.
- **Operatorski układ formularzy** (`specs/193-admin-form-extensions/` WP-L1): `GET
  /api/v1/admin/custom-fields/forms` i `GET …/forms/:formId` z uprawnieniem `custom_fields:read` oraz
  `PUT …/forms/:formId`, `POST …/forms/:formId/reset` i `POST …/forms/operations/:operationId/undo`
  z uprawnieniem `custom_fields:forms`. Odrzucony wpis to `422 FORM_LAYOUT_OVERRIDE_INVALID`, wiersz
  zmieniony od odczytu to `409 FORM_LAYOUT_VERSION_CONFLICT`, a operacja już cofnięta to
  `409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED`. Wiersze trafiają do formularzy przez
  `GET /api/v1/admin/effective-forms`, którego formularze mogą teraz zawierać `slots`; klucza nie ma,
  a treść i jej `ETag` się nie zmieniają, gdy żaden wiersz nie dotyczy slotu.
- **`extensions` szansy** (#2048): `POST /api/v1/admin/crm/opportunities` i
  `PATCH …/opportunities/:id` je przyjmują, a klucz, którego nie przejmuje żaden obecny moduł,
  odrzucają kodem `422 COMMAND_EXTENSION_UNCLAIMED`; `GET` i `PATCH …/opportunities/:id` zwracają je
  dla `?extensions=<moduleId>`. Bez nich nic się nie zmienia.
- **`PATCH` projektu z `extensions`** (#2059) uruchamia aktualizację nawet wtedy, gdy nie wskazuje
  żadnego pola rdzenia, także przy `extensions: {}`: wymaga `version` z treści żądania
  (`409 PROJECT_CHANGED`), podnosi ją i zapisuje jeden wpis `projects.project.update`. `PATCH` bez
  `extensions` działa jak dotąd.
- **Nowe odmowy, których żaden zapis rdzenia jeszcze nie zgłasza**: `422 FIELD_RULE_VIOLATION`,
  `403 FIELD_WRITE_FORBIDDEN` i `422 FIELD_SLOT_INPUT_INVALID` (rozszerzenia formularzy panelu) oraz
  `503 COMMAND_ADMISSION_TIMEOUT` / `COMMAND_ADMISSION_FAILED` (middleware poleceń). Dotrą do klienta
  dopiero wtedy, gdy wdrożenie zadeklaruje regułę pola lub middleware `admit`.

#### Dla autorów modułów i nakładek {#after-0-113-0-authors}

**MikroORM 7.** Każda zależność równorzędna `@mikro-orm/*` to `^7.2.11`, a dekoratory encji importuje
się z `@mikro-orm/decorators/legacy`; [MikroORM 7](#mikro-orm-7) poniżej podaje stare i nowe wywołanie
dla każdego API, którego może używać kod instancji. Migracja pakietu nie ma już dostępu do surowych
uchwytów bazy danych (zgłoszenie #1889): jej instrukcje uruchamia się przez
`this.execute(sql, params)` lub `addSql`, nigdy przez `getKnex().raw(…)`, obiekt transakcji, `client`
połączenia ani `loadFile()`.

**Każda utrwalana encja ma dokładnie jedną klasyfikację tenanta** (zgłoszenie #1849): `@OrgScoped`,
`@CustomerScoped`, `@TransitivelyScoped`, `@RuleScoped` lub `@GlobalEntity`. Encja bez klasyfikacji
albo z dwiema zatrzymuje każdy proces konfigurujący ORM błędem `UnclassifiedEntityError`, który
wymienia klasę oraz pakiet lub nakładkę, z której pochodzi.

**Kod, który implementuje opublikowany typ lub buduje jego wartości, nie skompiluje się, dopóki nie ma
nowych wymaganych elementów** — fałszywy port w teście, własna implementacja nakładki:

| Gdzie | Nowy wymagany element |
| --- | --- |
| `ModuleContext` (`@endora-commerce/platform/kernel`) | `merge`, `commandMiddleware`, `entityExtensionLoaders`, `fieldSets` i `fieldFormats` — kontekst budowany ręcznie w teście dodaje wszystkie pięć |
| `CustomFieldHostBinding` | `entityClassName` i `aggregatePort` |
| `OrderReadPort` | `isTerminal(orderId)` |
| `ProjectRecord` | `customFieldValues`, `version`, `configurationVersion`, `mergedIntoProjectId`, `mergedAt`, `mergeId` |
| `ProjectReadPort` | `listNotes`, `previewMerge`, `resolveMerged`, `getMerge` |
| `OpportunityReadPort` | `listNotes` |
| `OrganizationDetailsPort` | `previewMerge`, `resolveMerged`, `getMerge` |
| `TaskRecord` | `customFieldValues` |
| `OpportunityComment`, `ProjectComment`, `OpportunityNoteRecord`, `ProjectNoteRecord` | `customFieldValues` (wystarczy `{}`) |
| `SearchReindexPort` | `reindexProducts(productIds)` |

Wiersze bez nazwy pakietu dotyczą `@endora-commerce/contracts`. Wyczerpujący `switch` lub `Record`
po `SupportedEntityType` dodaje `opportunity_note` i `project_note`; po `DivergenceKind` — dodaje
`column-extension`, `command-middleware`, `form-override` i `form-override-grant`. Manifest nie może
już zawierać klucza `origin`. Kod, który buduje usługi modułu ręcznie, uwzględnia zmiany konstruktorów
wymienione w `CHANGELOG.md` każdego modułu dla 0.113.0. Kod, który wywołuje
`salesChannelMembershipPort` z `em` pochodzącym ze zwykłego `em.transactional(…)`, poza poleceniem,
opakowuje tę transakcję w `eventBus.run(…)`; w przeciwnym razie usunięcie pamięci podręcznej dostępu
organizacji następuje przed zatwierdzeniem (zgłoszenie #1926).

**Zapisy idą przez port agregatu** (`specs/186-aggregate-ports/`). Organizacja, konto klienta,
zamówienie, zapytanie ofertowe, produkt, kategoria, szansa sprzedaży, projekt i zadanie publikują
każde jeden `<aggregate>CommandPort`, który uruchamia to samo polecenie co endpoint panelu, z tymi
samymi odmowami, zdarzeniami i wpisem audytu. Worker wywołuje go w `withSystemScope` i przedstawia się
przez `options.source`; notatka, wiadomość lub projekt wymaga administratora za wywołaniem
(`withSystemScopeActingFor`). Porty, które zastępuje, wymienia sekcja
[Wycofane porty](#after-0-113-0-deprecations).

**Tabele poboczne są deklarowane** (`specs/187-side-table-extensions/`). Własna tabela, której
jednokolumnowy klucz główny jest kaskadowym kluczem obcym do klucza głównego hosta pól
niestandardowych, jest tabelą poboczną, a moduł, do którego należy, deklaruje ją w manifeście:

```ts
extends: [{ entity: 'organizations.Organization', table: 'example_erp_keys_organization_keys' }],
```

Platforma weryfikuje każdą zadeklarowaną tabelę podczas `migrate` i przy starcie — klucz obcy, jego
`on delete cascade`, klasyfikację tenanta encji — i przy niezgodności zatrzymuje się błędem
`EntityExtensionDriftError`. **Niezadeklarowana tabela jest w 0.113.0 zgłaszana w logu na poziomie
`warn`** (`undeclared-entity-extension`, z wpisem do dodania), **a od następnego wydania jest
odrzucana podczas `migrate` i przy starcie.** `pnpm run module:schema-extensions list` wypisuje każdą
tabelę poboczną z jej stanem (`verified`, `violation:<rule>`, `undeclared`, `unowned`). Moduł, który ją
deklaruje, może zarejestrować zbiorczy loader przez `ctx.entityExtensionLoaders(…)`; każdy moduł
odczytuje wtedy jej wartości przez port odczytu hosta z `include: ['extensions.<moduleId>']`,
dołączane jako `extensions.<moduleId>` do rekordów, które wywołujący może zobaczyć. `include`, którego
nie obsługuje żaden loader, jest odrzucane z kodem `422 ENTITY_EXTENSION_UNCLAIMED`. Bez `include`
każdy port odczytu odpowiada jak dotąd.
Odczyt panelu administracyjnego przyjmujący `?extensions=<moduleId>` może teraz obsługiwać także
tabelę poboczną (`specs/193-admin-form-extensions/` FR-015). Loader zarejestrowany z
`adminReads: true` jest wywoływany raz na odpowiedź z identyfikatorami wszystkich rekordów, a jego
wartość jest parsowana schematem loadera. Wartość modułu to obiekt kluczowany polami albo `null`,
gdy moduł jest obsługiwany, ale rekord nie ma wartości; loader, który zwraca cokolwiek innego,
powoduje błąd odczytu. Brak klucza nadal oznacza, że moduł nie jest tam obsługiwany. **Klienci
API:** `extensions.<moduleId>` może teraz mieć wartość `null`, więc parsujcie je jako pole
dopuszczające `null`. **Autorzy modułów:** moduł nie może obsługiwać jednego hosta jednocześnie
loaderem i zadeklarowanymi kolumnami z `adminReads`; kompozycja odrzuca taką parę jako
`loader-and-columns-on-one-host`.

**Middleware poleceń i punkty zabezpieczeń** (`specs/189-command-middleware/`). Moduł może
zadeklarować `commandMiddleware` w manifeście i zarejestrować je przez `ctx.commandMiddleware(…)`:
`admit` działa przed każdym pasującym poleceniem i może je tylko przepuścić albo odrzucić z kodem
zadeklarowanym przez swój moduł, a `observe` dostaje po wykonaniu wynik zawierający tylko nazwy.
Zainstalowany pakiet może dostarczać tylko `observe`. **`ctx.di.decorate` nakładki dla `commandBus`,
`auditLogService`, `eventBus` lub `emFactory` jest wycofane**: w 0.113.0 nadal się składa, raz zapisuje
w logu `kernel.decoration.deprecated` i jest ostrzeżeniem `deprecated-decoration` w raporcie
rozbieżności, a **od 0.114.0 kompozycja je odrzuca** błędem `GuardSeamDecorationError`. Zastąp je:

| Opakowana nazwa | Zastępnik |
| --- | --- |
| `commandBus` | middleware poleceń: `admit`, by odrzucać, `observe`, by mierzyć; hook polecenia dla jednej zadeklarowanej akcji |
| `auditLogService` | middleware `observe` dla dodatkowego ujścia albo odczyt `audit_log_entries` dla trwałego; samego zapisu audytu nie da się zastąpić |
| `eventBus` | `ctx.subscribe` dla reakcji; hook `afterCommit` dla trwałego dostarczenia |
| `emFactory` | brak. Zawężania do tenanta nie da się nadpisać (zasada XI). Poproś moduł właściciela o port |

Każdą inną rejestrację dostarczaną przez composition root nadal można dekorować. Zobacz
[Przeniesienie wrappera szyny na middleware poleceń](./architecture/overlay-pattern.md#moving-a-bus-wrap-to-command-middleware).
Command Bus, który punkt wejścia operatora buduje sam, poza `composeApp` — dziś polecenia
`module:schema-extensions` — **nie uruchamia middleware poleceń ani hooków poleceń**, tak jak
dotąd; jego polecenia są nadal audytowane. Nie polegaj na regule `admit`, by zatrzymać polecenie
serwisowe.

**Więcej akcji ma hooki.** Moduł, który wymienia właściciela w `dependencies`, może zarejestrować hook
`beforeCommit` lub handler `afterCommit` dla `PROMOTION_HOOKABLE_ACTIONS`, `PROJECT_HOOKABLE_ACTIONS`,
`NEWSLETTER_HOOKABLE_ACTIONS`, `QUOTE_REQUEST_HOOKABLE_ACTIONS` (`create`, `resubmit`),
`CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS`, `OPPORTUNITY_HOOKABLE_ACTIONS`, `PRODUCT_HOOKABLE_ACTIONS` i
`ORGANIZATION_HOOKABLE_ACTIONS.mergeStart`. Masowa edycja produktów nie ma hooków: nasłuchuj
`product.updated.v1`.

**Udział w scalaniu organizacji** (`specs/192-organization-merge/`). Każdy moduł, którego encje
przechowują odwołanie do organizacji lub projektu — właściwość `organizationId`, `*OrganizationId(s)`,
`projectId` lub `*ProjectId` — deklaruje w `merge.participates` w manifeście, co scalenie z nim robi,
i rejestruje uczestnika przez `ctx.merge.participate(…)`, gdy dyspozycja przenosi rekordy. Dopóki
każdy obecny moduł nie pokryje swoich odwołań, każde rozpoczęcie scalania organizacji jest odrzucane z
kodem `409 RECORD_MERGE_PARTICIPATION_INCOMPLETE`, który wymienia moduł. **Na instancji z
zainstalowanymi modułami komercyjnymi** (bramkami płatności online lub integracją Comarch XL) udział
w scalaniu deklarują ich następne wydania. Mają one własne numery wersji i ukazują się po rdzeniu,
więc dopóki nie zostaną zainstalowane, każde rozpoczęcie scalania organizacji na tej instancji jest
odrzucane z tym kodem. Wszystko inne działa jak dotąd. Nakładka z tabelą kluczowaną
organizacją deklaruje ją; referencyjny moduł nakładkowy
`backend/src/apps/example/modules/example_erp_keys/` robi to w `manifest.ts` i `merge.ts`:

```ts
merge: {
  participates: [
    {
      host: 'organization',
      key: 'erp-keys',
      phase: 'configuration',
      references: [
        { entity: 'ExampleErpOrganizationKey', property: 'organizationId', disposition: 'survivor_wins_fill_gaps' },
      ],
    },
  ],
},
```

`endora check` sprawdza tę regułę w pakiecie modułu (`check:merge-participation`), a moduł, który
ustawia odwołanie także w SQL lub w natywnym wywołaniu ORM, deklaruje `freeze: 'guarded'` i przed
każdym takim zapisem wywołuje `assertMergeWritable`.

**Rozszerzenia formularzy panelu: kontrakty, część serwerowa i admin-kit**
(`specs/193-admin-form-extensions/`). W tym wydaniu: `defineFieldSet` i `defineAdminForm` oraz pola
manifestu `fieldSets`, `adminForms`, `formOverrides` i `inputControls`; `ctx.fieldSets(…)` i
`ctx.fieldFormats(…)`; kontrola reguł pól w Command Bus (`422 FIELD_RULE_VIOLATION`,
`403 FIELD_WRITE_FORBIDDEN`); `GET /api/v1/admin/effective-forms`; analiza formularzy panelu w
`endora generate`; oraz zapisy z hookami dla kont klientów, szans sprzedaży CRM i produktów katalogu.
Admin-kit potrafi wyrenderować zadeklarowany formularz: `useDeclaredForm`, `DeclaredFormProvider` i
`DeclaredFormSection`, kontrolki platformy oraz `EffectiveFormsProvider`, który admin-shell montuje raz
dla wszystkich ekranów. To zmiany wyłącznie dodające. **Formularze organizacji jako pierwsze formularze rdzenia deklarują swoje pola** (#2037):
*New organization* i strona organizacji renderują się przez zadeklarowany formularz, więc wdrożenie
może dodać pole slotu w zadeklarowanym punkcie zaczepienia i dostosować zadeklarowane pole w sposób,
na który to pole pozwala. `catalog` deklaruje też zestaw pól produktu, `PRODUCT_FIELD_SET` z formularzem `product.edit` (#2057),
więc sekcje edytora produktu mogą przejść na niego od kolejnych wydań. Na razie nic nie renderuje się
inaczej, a nadpisanie ani pole slotu nie może jeszcze wskazywać `product.edit`, dopóki edytor go nie
renderuje. Klucze zestawu to istniejące ścieżki strefy `product.editor.field.after`, więc dla modułu,
który do tej strefy coś dodaje, nic się nie zmienia. **Strona klienta** renderuje zadeklarowany
formularz `customer_account.edit` (#2046). Pola slotów modułów pojawiają się w sekcji *Additional
details* i zapisuje je jedno Save strony: `PATCH /api/v1/admin/customers/:id/custom-fields` przyjmuje
`extensions` obok wartości pól niestandardowych, edycja i tworzenie członka (`PATCH` i
`POST /api/v1/admin/organizations/:id/members…`) również przyjmują `extensions`, a
`GET /api/v1/admin/customers/:id` zwraca je dla `?extensions=<moduleId>`. Klucz `extensions` jest więc
zarezerwowany w polach klienta, co jest zmianą łamiącą dla wdrożenia, które go używa: zob.
[Pole klienta z kluczem `extensions`](#customer-field-extensions-key). Bez modułu ze slotem strona się
nie zmienia. **New project** renderuje zadeklarowany formularz `project.create` (#2059), którego
zestaw pól `PROJECT_FIELD_SET` dopuszcza wyłącznie prezentację (etykieta, pomoc, pozycja oraz
placeholder szablonu i tytułu): pola slotów modułu zapisuje jedno żądanie tworzenia,
`POST /api/v1/admin/projects` i `PATCH /api/v1/admin/projects/:id` przyjmują `extensions`, a szczegóły
projektu i odpowiedź `PATCH` zwracają je dla `?extensions=<moduleId>`. Strona projektu przejdzie na
ten mechanizm w kolejnym wydaniu. **New opportunity i strona szansy** renderują zadeklarowane
formularze `opportunity.create` i `opportunity.edit` (#2048), oparte na `OPPORTUNITY_FIELD_SET`. Na
stronie szansy, której fakty zapisują się każdy osobno, pole slotu edytuje się w miejscu, z własnym
*Save*, które wysyła tę jedną wartość jako `extensions` edycji z nagłówkiem `If-Match`; robi to
`useDeclaredForm({ slotSave: { mode: 'inline', save } })` z admin-kit, ze stanami wczytywania i
nieudanego odczytu (`extensionsFailed`). `POST` i `PATCH /api/v1/admin/crm/opportunities[/:id]`
przyjmują `extensions`, a szczegóły i odpowiedź `PATCH` zwracają je dla `?extensions=<moduleId>`.
`fieldSlotInputInvalid(moduleId, [{ key, message }])` z `@endora-commerce/platform/kernel` odrzuca
kontrolę między kluczami modułu slotu kodem `422 FIELD_SLOT_INPUT_INVALID`, przy zapisanym kluczu.
Zaostrzona przez wdrożenie reguła zestawu pól szansy wiąże każdy zapis, także automatyczne tworzenie
dla złożonego zamówienia lub zapytania ofertowego: reguła `title` musi dopuszczać tytuł wyprowadzony,
`<numer dokumentu> — <nazwa organizacji>`. Pozostałe formularze rdzenia przechodzą na ten mechanizm w kolejnym
wydaniu, więc na razie nie ma tam czego szukać. **Warstwa operatora** leży nad zadeklarowanymi
formularzami: `custom_fields` przechowuje etykiety, pozycje, `hidden` i `readOnly` operatora dla
formularza i pola, a rejestr formularzy serwuje je przez port `formLayoutOverrideSource`, który
odczytuje; `FormLayoutRegistry` (w `./kernel`) i `sealedFormRegistry` z test-kit
(`@endora-commerce/test-kit/forms`) pozwalają testowi modułu zapytać o to, o co moduł pyta
`formRegistry`. Ustawienie `hidden` lub `readOnly` operatora na polu, które obecny moduł czyni
wymaganym, nie jest stosowane, dopóki ten moduł jest włączony. Polecenie, które ustawia `buyerSelfService: true`, co
pomija kontrolę reguł pól dla własnego zapisu kupującego, musi mieć swoją akcję wymienioną w
`buyerSelfServiceActions` w manifeście swojego modułu; każde inne szyna odrzuca błędem
`UndeclaredBuyerSelfServiceActionError`, zanim cokolwiek zostanie zapisane.
Co wdrożenie w organizacjach zmienia dla własnego kodu (`.changeset/193-e1-*.md`):

- **Zmiana łamiąca dla wywołującego `@endora-commerce/mod-organizations/ports`:**
  `PersonalOrganizationProvisionApi.provisionFor(em, input)` to teraz `provisionFor({ em, run }, input)`,
  z `em` i `run` z `CommandContext` twojego polecenia, więc tworzenie organizacji działa jako jego
  polecenie potomne, w jego transakcji. `PersonalOrganizationService.provisionFor(em, input)`, które
  zapisywało z pominięciem szyny, bez kontroli reguł i bez audytu, zostało usunięte (D-300.34);
  jedyną drogą jest `provisionCommand`.
- `POST /api/v1/admin/organizations` i `PATCH /api/v1/admin/organizations/:id` przyjmują opcjonalne
  pole `extensions`, kluczowane identyfikatorem modułu, które polecenie hosta przekazuje do hooka tego
  modułu.
- `organization.merge.start` podlega zestawowi pól organizacji: wybrana wartość łamiąca zaostrzoną
  regułę wdrożenia jest odrzucana z `422 FIELD_RULE_VIOLATION`, a zmienione pole, którego
  administrator nie może zapisać, z `403 FIELD_WRITE_FORBIDDEN`. W obu przypadkach nic nie jest
  zapisywane.
- `FieldDeclaration.systemValues` wymienia wartości, które właściciel pola zapisuje sam (`vat_exempt` w
  `vatStatus` dla organizacji osobistej). Zaostrzenie wdrożenia, które odrzuciłoby taką wartość, jest
  odrzucane przy starcie z kodem `rule-excludes-system-value`.
- `customerAccountCommandPort.createStandalone` przyjmuje w opcjach `buyerSelfService: true`, tak jak
  przekazuje je rejestracja w storefroncie, więc zaostrzona reguła wdrożenia nie odrzuca odwiedzającego.
- `OrganizationConvertToCompanyHookData` zyskuje `organization`, a `OrganizationMergeStartHookData`
  zyskuje `survivor`. Obie zmiany są wyłącznie dodające.
- **Zmiana zachowania dla wywołującego `projectCommandPort`:** `update(id, {}, …, { extensions })`
  dotąd niczego nie zapisywało i niczego nie odrzucało. Teraz uruchamia `projects.project.update`, tak
  jak `PATCH` panelu: bierze blokadę wiersza, podnosi `version`, zapisuje jeden wpis audytu i odrzuca
  klucz, którego nie przejmuje żaden obecny moduł, z kodem `422 COMMAND_EXTENSION_UNCLAIMED`. Pusta
  zmiana bez `extensions` nadal niczego nie uruchamia. `create` odrzuca klucz `extensions` w swoich
  danych wejściowych (`422 VALIDATION_FAILED`): wartości slotów przekaż w `options.extensions`.
- **Zmiana łamiąca dla modułu, który rejestruje `fieldSlotHook`:** jego schemat musi przyjmować `{}`,
  bo operator może ukryć slot, a ukryty slot nigdy nie jest wysyłany. Schemat z wymaganym kluczem
  zgłasza błąd podczas rejestracji modułu, wskazując hook; ustaw każdy klucz jako opcjonalny.
- W admin-kit `DeclaredFormProvider` wymaga `form`, czyli deklaracji, którą renderuje. `overrideControl`
  renderera `field` jest teraz funkcją, `(control) => ReactNode`, albo `null`. `Combobox` i
  `OrganizationPicker` przyjmują `ariaRequired`.

**Konstytucja 4.3.0 → 4.6.0.** Zasada XV mówi teraz, że moduł nakładkowy jest pełnym modułem — encje,
migracje, porty i warstwa panelu — pod tymi samymi zabezpieczeniami co pakiet: jego migracje
przechodzą przez zabezpieczenie obcego schematu bez wyjątku dla wdrożenia, każda zarejestrowana przez
niego encja jest sklasyfikowana, a jeden build na poziomie wdrożenia go kompiluje i sprawdza pod
względem typów. Żaden moduł nie dekoruje punktu zabezpieczeń; zachowanie przekrojowe w poleceniach to
zadeklarowane middleware poleceń; formularz rdzenia rozszerza się tylko tam, gdzie deklaruje to jego
właściciel.

#### Moduły nakładkowe są kompilowane i mogą mieć własny schemat {#after-0-113-0-overlays}

Moduły nakładkowe w `apps/<deployment>/modules/` były ładowane przez usuwanie typów w Node i nic ich
nie sprawdzało (`specs/190-overlay-full-modules/`). Teraz są kompilowane i sprawdzane pod względem
typów jak reszta backendu:

- **Sprawdzanie typów.** `backend/tsconfig.apps.json` obejmuje `apps/*/modules/**/*.ts` i
  `apps/*/*.ts` z `erasableSyntaxOnly`, a `typecheck` uruchamia go po własnym programie backendu;
  `setup` uruchamia `typecheck` między `build` a `migrate` (zgłoszenie #1847). `enum`, `namespace` lub
  właściwość parametru konstruktora są zgłaszane jako `TS1294`. Zastąp `enum` unią literałów
  tekstowych, a właściwość parametru polem przypisywanym w konstruktorze:

  ```ts
  // before
  constructor(private readonly emFactory: () => EntityManager) {}
  // after
  readonly #emFactory: () => EntityManager;
  constructor(emFactory: () => EntityManager) {
    this.#emFactory = emFactory;
  }
  ```

  Ta opcja przychodzi z budowaniem nakładek, nie z MikroORM 7, i dotyczy tylko kodu nakładek.
- **Budowanie** (zgłoszenie #1848). `endora build overlays` kompiluje `apps/` do `backend/dist/apps`
  i kopiuje `i18n/` każdego modułu; `build` backendu je uruchamia, a `dev` uruchamia je z `--watch`.
  Przed zaimportowaniem kodu nakładki proces porównuje każdą skompilowaną jednostkę z jej źródłem i
  odrzuca jednostkę `stale`, `unbuilt` lub `orphan`, podając obie ścieżki i
  `Rebuild: pnpm run build`. Moduł nakładkowy jest płaski i nie jest pakietem: `manifest.ts` poniżej
  jego katalogu głównego albo `package.json`, `tsconfig*.json`, konfiguracja bundlera lub testów w jego
  wnętrzu są odrzucane.
- **Co przepisuje drugie uruchomienie aktualizacji**, o ile każdy z plików jest dokładnie taki, jaki
  wygenerowało `0.112.0`: `backend/src/index.ts`, `worker.ts`, `cli.ts`,
  `module-commands/runtime.ts`, `migrate.ts` i `mikro-orm.config.ts`; `backend/tsconfig.apps.json`
  (zapisywany, jeśli go brak); skrypty `build`, `dev` i `typecheck` backendu, główny `typecheck` i
  `setup`; a przy członku panelu także `admin/src/main.tsx`, `admin/vite.config.ts` i
  `admin/tsconfig.json` oraz wiersz `admin/src/deployments/*.generated.ts` w `.gitignore`. Jeśli
  zmieniłeś `migrate.ts` lub `mikro-orm.config.ts`, usuń import i wywołanie `refuseOverlaySchema` i
  przekaż `deploymentRoot: fileURLToPath(new URL('.', import.meta.url))` do `configuredEntitiesFrom`
  oraz jako trzeci argument `discoverConfiguredMigrations`; bez tego migracje nakładek nie są
  stosowane.
- **Schemat** (zgłoszenie #1850). Moduł nakładkowy może mieć własne tabele: `backend.ts` eksportuje
  `entities`, tablicę klas, każdą z jedną klasyfikacją tenanta i dekoratorami z
  `@mikro-orm/decorators/legacy`; jego `migrations/` zawiera jedną klasę na plik, nazwany
  `<YYYYMMDDTHHmmss>_<module>_<slug>.ts`, bez pliku zbiorczego. Działają pod zabezpieczeniem obcego
  schematu bez wyjątku, a `module:uninstall --hard` je cofa. `endora new module --entities` i
  `endora new migration <moduleId> --name <slug>` tworzą ich szkielet, a
  `pnpm run module:status <id>` wypisuje migracje modułu i to, czy każda jest zastosowana.
- **Porty i warstwa panelu** (zgłoszenia #1854, #1855). Moduł nakładkowy może publikować typy portów
  dla sąsiedniego modułu w `ports.ts`; sąsiad importuje je przez `import type`, tylko z `ports.ts` i
  tylko wtedy, gdy jego manifest zależy od dostawcy — w przeciwnym razie `endora generate` zgłasza
  `[overlay-boundary]`. Może też zawierać `admin/index.tsx`; `endora generate` zapisuje jeden rejestr
  panelu na wdrożenie, build panelu wybiera go według `DEPLOYMENT`, a każda strona panelu z nakładki
  potrzebuje własnej akcji w palecie poleceń.

Istniejący moduł nakładkowy bez tabeli wymaga tylko powyższych poprawek typów. Przeczytaj
[Wzorzec nakładki](./architecture/overlay-pattern.md#an-overlay-module-owns-its-schema) i skopiuj
`backend/src/apps/example/modules/example_erp_keys/`, referencyjny moduł nakładkowy, który używa
każdego punktu rozszerzenia raz: zadeklarowanej tabeli pobocznej, hooka `beforeCommit` na
`organization.create`, loadera tabeli pobocznej, opublikowanego portu, ekranu panelu z uprawnieniem i
akcją w palecie, kontroli aktywacji oraz udziału w scalaniu.

#### Wycofane porty: stare i nowe wywołanie {#after-0-113-0-deprecations}

Każdy wąski port zapisu dziewięciu agregatów jest wycofany w 0.113.0 i **zostanie usunięty w
0.114.0** (`specs/186-aggregate-ports/` OD-4). W 0.113.0 każda wycofana metoda deleguje do swojego
zastępnika, zapisuje te same wpisy audytu i uruchamia te same hooki, więc wywołanie można przenieść w
dowolnym momencie. Tam, gdzie krawędź zależności w manifeście wskazuje stary port, wskaż nowy. Wpis
audytu wskazuje teraz bieżącego aktora — administratora żądania albo aktora systemowego w
`withSystemScope` — i `source` wywołującego; `actor` lub `actorAdminUserId` przekazany do wycofanej
metody jest ignorowany.

| Wycofane wywołanie | Zamiast tego |
| --- | --- |
| `organizationWritePort.findByTaxId(taxId)` | `organizationDetailsPort.findByTaxId(taxId)` |
| `organizationWritePort.create(input)` | `organizationCommandPort.create(input)` |
| `organizationWritePort.update(id, patch, { expectedVersion })` | `organizationCommandPort.update(id, patch, { expectedVersion })` |
| `organizationCustomFieldWritePort.setCustomFieldValues(id, merge, { extensions })` | `organizationCommandPort.setCustomFieldValues(id, merge, { extensions })` |
| `customerAccountLifecycleWritePort.createStandalone(input)` | `customerAccountCommandPort.createStandalone(input)` |
| `customerAccountLifecycleWritePort.block(id, { actorAdminUserId, reason, audit })` | `customerAccountCommandPort.block(id, { reason })` |
| `customerAccountLifecycleWritePort.unblock(id, { actorAdminUserId, audit })` | `customerAccountCommandPort.unblock(id)` |
| `customerAccountLifecycleWritePort.softDelete(id, { actorAdminUserId })` | `customerAccountCommandPort.softDelete(id)` |
| `customerAccountLifecycleWritePort.restore(id, { actorAdminUserId })` | `customerAccountCommandPort.restore(id)` |
| `customerAccountLifecycleWritePort.setCustomerGroup(id, groupId, { actorAdminUserId })` | `customerAccountCommandPort.setCustomerGroup(id, { customerGroupId: groupId })` |
| `customerAccountLifecycleWritePort.setCustomFieldValues(id, merge)` | `customerAccountCommandPort.setCustomFieldValues(id, merge)` |
| `customerAccountLifecycleWritePort.anonymize(id)` | `customerAccountCommandPort.anonymize(id)` |
| `customerAccountLifecycleWritePort.listDueForAnonymization(cutoff)` | `customerAccountReadPort.listDueForAnonymization(cutoff)` |
| `customerAccountLifecycleWritePort.hasDueForAnonymization(cutoff)` | `customerAccountReadPort.hasDueForAnonymization(cutoff)` |
| `customerAccountMemberWritePort.create(input)` | `customerAccountCommandPort.create(input)` |
| `customerAccountMemberWritePort.updateProfile(id, patch)` | `customerAccountCommandPort.updateProfile(id, patch)` |
| `customerAccountMemberWritePort.setSubtreeRollup(id, enabled)` | `customerAccountCommandPort.setSubtreeRollup(id, { enabled })` |
| `customerAccountMemberWritePort.promoteToOrganizationAdmin(id)` | `customerAccountCommandPort.promoteToOrganizationAdmin(id)` |
| `customerAccountMemberWritePort.markEmailVerified(id, verifiedAt)` | `customerAccountCommandPort.markEmailVerified(id, { verifiedAt })` |
| `orderTransitionPort.applyStatus({ orderId, to, actor, reason })` | `orderCommandPort.applyStatus(orderId, { to, reason }, { source })` |
| `orderTransitionPort.isTerminal(orderId)` | `orderReadPort.isTerminal(orderId)` |
| `orderExternalReferencePort.set(orderId, system, value)` | `orderCommandPort.setExternalReference(orderId, system, value)` |
| `catalogProductWritePort.createProduct(req, auditCtx)` | `catalogProductCommandPort.create(req)` |
| `catalogProductWritePort.updateProduct(id, { …patch, version })` | `catalogProductCommandPort.update(id, patch, { expectedVersion: Number(version) })` |
| `catalogProductWritePort.createVariant` / `updateVariant` / `deleteVariant` | `catalogProductCommandPort.createVariant` / `updateVariant` / `deleteVariant` |
| `catalogProductWritePort.listAttributes()` | `catalogAttributeReadPort.listAll()` |
| `catalogProductWritePort.listAttributesByFlag(flag)` | `catalogAttributeReadPort.listByFlag(flag)`; dla `isRequired` i `isMassEditable` filtruj `listAll()` |
| `catalogProductWritePort.createAttribute(req)` | `catalogAttributeCommandPort.create(req)` |
| `catalogProductWritePort.updateAttributeByIdOrKey(idOrKey, req)` | `catalogAttributeCommandPort.update(idOrKey, req)` |
| `catalogProductWritePort.addAttributeOption` / `patchAttributeOption` | `catalogAttributeCommandPort.addOption` / `updateOption` |
| `catalogProductScopeWritePort.applyScopes(id, input, { source })` | `catalogProductCommandPort.applyScopedValues(id, input, { source })` |
| `catalogCategoryWritePort.listAll()` | `catalogCategoryReadPort.listAll({ liveOnly: true })` |
| `catalogCategoryWritePort.create(input)` | `catalogCategoryCommandPort.create(input, options?)` |
| `catalogCategoryWritePort.update(id, input)` | `catalogCategoryCommandPort.update(id, input, options?)` |
| `catalogCategoryWritePort.setInventoryThresholds(id, patch)` | `catalogCategoryCommandPort.setInventoryThresholds(id, patch, options?)` |
| `opportunityTransitionPort.applyStatus({ opportunityId, to, actor, reason })` | `opportunityCommandPort.transition(opportunityId, { to, reason }, { source })` |
| `taskWritePort.createMany({ context, tasks })` | `taskCommandPort.createMany({ context, tasks })` |
| `taskWritePort.deleteInContext({ contextType, contextId })` | `taskCommandPort.deleteInContext({ contextType, contextId })` |

Przy przenoszeniu spodziewaj się trzech różnic. Nowe `catalogCategoryCommandPort.create` i `update`
sprawdzają dane wejściowe schematem endpointu panelu (`422 VALIDATION_FAILED`), podczas gdy wycofane
przyjmowały więcej. `organizationWritePort.update` sprawdza opcje przed zmianami. A
`catalogProductCommandPort.applyScopedValues` przyjmuje dowolny kod `source`, nie tylko identyfikator
zarejestrowanego modułu.

**Niewycofane w tym wydaniu:** `customerAccountLifecycleWritePort.setOrganization` i
`detachToPersonalOrganization`, `customerAccountMemberWritePort.attachToOrganization` (przejdą do
`membershipPort` ze `specs/191-membership-join-requests/`) oraz `orderPlacementPort.placeOrder` (jego
zastępnik, `orderCommandPort.place`, nie został jeszcze dostarczony). `orderPaymentStatusApplyPort`,
odczyty `orderExternalReferencePort`, `customerAccountPreferencePort`,
`customerAccountRoleCommandPort`, `customerAccountMemberCommandPort` i `catalogBulkImportPort`
zostają. Blok dokumentacji każdego wycofanego elementu brzmi `@deprecated since 0.113.0; use …
instead`, więc edytor przekreśla każde wywołanie; aby je wypisać, przeszukaj kod pod kątem jedenastu
nazw portów z lewej kolumny. Zobacz [Powierzchnia kontraktu](./architecture/contract-surface.md).

Ta sekcja powstawała od 28 do 30 listopada 2026 r., od `master` w `cd124eff0` do końcowego `master` w
`8f9c2fc98`, na podstawie changesetów wydania porównanych z jego migracjami, manifestami i kodem; wpisy
*CLI MikroORM nie jest obsługiwane* i *MikroORM 7* napisały wcześniej pull requesty, które wprowadziły
każdą zmianę. 30 listopada 2026 r. jedną instancję utworzoną przez `create-endora-commerce@0.112.0`
zaktualizowano według tych kroków do gałęzi wydania `release/version-0.113.0-r2` w `4f1a29eb4`,
spakowanej i serwowanej z lokalnego rejestru. Oba uruchomienia zakończyły się kodem 0, siedem migracji
zostało zastosowanych w kolejności z tabeli w kroku 4, drugie uruchomienie przepisało nieedytowane
okablowanie i usunęło `refuseOverlaySchema`, członek panelu przeszedł kontrolę typów i zbudował się po
kroku 7, a API, po nim worker, oraz podgląd panelu uruchomiły się bez żadnego ostrzeżenia ani błędu w logu.
Edytowane pliki okablowania, moduły nakładkowe, storefront i obraz panelu nie były częścią tego
przebiegu.

#### CLI MikroORM nie jest obsługiwane {#mikro-orm-cli-removed}

Platforma nie instaluje już `@mikro-orm/cli`, a jej `backend/package.json` nie zawiera już bloku
`mikro-orm`, który wskazywał CLI plik konfiguracji (zgłoszenie #1865). Instancja utworzona przez
`create-endora-commerce` nigdy nie deklarowała żadnego z nich, więc w instancji, która nie dodała ich
sama, nic się nie zmienia.

Instancja, która dodała `@mikro-orm/cli`, by uruchamiać `mikro-orm debug`, `mikro-orm migration:up`
lub `mikro-orm schema:update`, traci te polecenia: nie są obsługiwane, a następna główna wersja
MikroORM (zgłoszenie #1073) przenosi wszystkie pakiety `@mikro-orm/*` razem, więc CLI pozostawione na
innej głównej wersji się nie załaduje. Usuń je wraz z ewentualnym blokiem `mikro-orm` i używaj
własnych poleceń instancji: `pnpm run migrate` stosuje migracje w kolejności wyliczonej z
zainstalowanych manifestów, `pnpm run setup` buduje, migruje i instaluje każdy zadeklarowany moduł, a
`pnpm run module:status` pokazuje, co jest zainstalowane. `mikro-orm debug` nie ma zastępnika —
konfiguracja ORM należy do platformy (`mikroOrmConfigFrom` w `@endora-commerce/platform/db`). Nigdy
nie uruchamiaj `mikro-orm schema:update` ani `schema:create` na bazie danych instancji: zmieniają
schemat poza migracjami, które przestają go wtedy opisywać.

#### MikroORM 7 {#mikro-orm-7}

Platforma i wszystkie pakiety modułów działają teraz na **MikroORM 7.2.11** (zgłoszenie #1866, część
#1073), a ich zależności równorzędne `@mikro-orm/*` to `^7.2.11`. To zmiana łamiąca zgodność dla
instancji: `pnpm run upgrade` przenosi tylko pakiety wydania, więc własne zakresy `@mikro-orm/*`
instancji trzeba zmienić ręcznie, a własny kod instancji korzystający z MikroORM — moduł nakładkowy,
encja, migracja, skrypt — musi przejść na nową główną wersję. W bazie danych nic się nie zmienia: ze
zmianą nie przychodzi żadna migracja, a tabela historii migracji jest odczytywana jak dotąd.

**Przed uruchomieniem `pnpm run upgrade`**, w głównym `package.json` instancji, w `devDependencies`
(instancja utworzona przez `create-endora-commerce` deklaruje MikroORM właśnie tam, a nie w
`backend/package.json`; zakres pozostawiony tam na 6 wygrywa dla platformy, a backend nie przechodzi
wtedy sprawdzania typów):

1. Ustaw `@mikro-orm/core`, `@mikro-orm/postgresql` i `@mikro-orm/migrations` na `^7.2.11`.
2. Dodaj `@mikro-orm/decorators` w wersji `^7.2.11`. MikroORM 7 przeniósł dekoratory encji z
   `@mikro-orm/core` do tego pakietu.
   Obok niego dodaj `reflect-metadata` w wersji `^0.2.2`: `@mikro-orm/decorators/legacy` go
   ładuje, a bez niego backend zatrzymuje się na pierwszym imporcie z błędem
   `Cannot find package 'reflect-metadata'`.
3. Usuń `@mikro-orm/cli`, jeśli instancja je dodała ([CLI MikroORM nie jest
   obsługiwane](#mikro-orm-cli-removed)); CLI pozostawione na wersji 6 się nie załaduje.

**We własnym kodzie instancji**, jeśli go ma:

| MikroORM 6 | MikroORM 7 |
| --- | --- |
| `import { Entity, Property, … } from '@mikro-orm/core'` | `import { Entity, Property, … } from '@mikro-orm/decorators/legacy'` — każdy dekorator, także dekoratory relacji i zaczepów. Typy (`Collection`, `OptionalProps`, `EntityManager`, …) zostają tam, gdzie były. `experimentalDecorators` pozostaje włączone; `emitDecoratorMetadata` nie jest potrzebne i można je usunąć |
| `em.persistAndFlush(x)` / `em.removeAndFlush(x)` | `em.persist(x).flush()` / `em.remove(x).flush()` |
| `em.getKnex()`, `getConnection().getKnex()`, `this.getKnex()` w migracji | `em.execute(sql, params)` z wartościami `?` i identyfikatorami `??`; w migracji `this.addSql(…)` z tekstem albo `raw(sql, params)` |
| `orm.getMigrator()`, `getPendingMigrations()`, `getExecutedMigrations()` | `orm.migrator`, `getPending()`, `getExecuted()` |
| `orm.getMetadata().getAll()` jako obiekt (`Object.values(…)`) | `Map`: `[...orm.getMetadata().getAll().values()]` — `Object.values` z niej jest puste, bez błędu |
| encja wskazana napisem (`em.find('Product', …)`) | klasa (`em.find(Product, …)`) |
| `MikroORM.initSync(options)` | `new MikroORM(options)` |
| `MetadataStorage.getMetadataFromDecorator(cls)` | własne metadane klasy, `cls[MetadataStorage.META_SYMBOL]` |

`check:entity-decorators` — oraz `endora check` dla pakietu modułu — zgłasza dekorator importowany
skądkolwiek poza `@mikro-orm/decorators/legacy`, więc pierwszego wiersza nie da się w pakiecie
przeoczyć.

**Co się nie zmienia.** Konfiguracja ORM platformy zachowuje z MikroORM 6 ładowanie `joined`,
`forceUtcTimezone: false` i późne zaczepy `onCreate`, więc zapytanie wysyła te same instrukcje co
wcześniej, a znacznik czasu odczytuje się tak samo; domyślne wartości MikroORM 7 dla tych trzech
ustawień nie są przyjmowane. `em.execute(sql, params)` nadal wstawia wartości po stronie klienta
(`Platform.formatQuery`), jak w wersji 6: za mało wartości zostawia w miejscu znacznika `NULL`, a
tablica JavaScript podana do jednego `?` staje się listą rozdzieloną przecinkami. Filtry dzierżawy
odpowiadają na pusty zbiór organizacji warunkiem zawsze fałszywym także w złączeniu `populate`, gdzie
MikroORM 6 wysyłał `in ()` i kończył się błędem.

**Migracja pakietu ma mniej surowych uchwytów.** Strażnik obcego schematu odmawia `getKysely()` na
menedżerze encji migracji pakietu, a `Migration` z MikroORM 7 nie oferuje własnego konstruktora
zapytań; instrukcję dla `addSql` zbuduj jako tekst albo jako `raw(sql, params)`, które strażnik ocenia
w postaci wyrenderowanej.

#### Pole klienta z kluczem `extensions` {#customer-field-extensions-key}

Strona klienta w panelu administracyjnym przyjmuje teraz pola dodawane do niej przez moduły i zapisuje
je w swoim dotychczasowym żądaniu pól niestandardowych (`PATCH /api/v1/admin/customers/:id/custom-fields`)
pod kluczem `extensions`, obok pól niestandardowych. Ten klucz jest więc **zarezerwowany dla pól
klienta**: nowe pole typu *Klient* z kluczem `extensions` jest odrzucane kodem
`422 CUSTOM_FIELD_KEY_RESERVED`. Na instancji nic nie jest migrowane ani odrzucane przy starcie.

- **Żadne pole klienta nie ma klucza `extensions`** — typowy przypadek. Nic nie trzeba robić. W tym
  żądaniu `extensions` to zawsze wartości pól modułów, a wartość, która nie jest ich obiektem, jest
  odrzucana kodem `422 VALIDATION_FAILED`.
- **Pole klienta ma klucz `extensions`** (utworzone przed tym wydaniem). Nadal działa: w tym żądaniu
  klucz wciąż oznacza to pole, a jego wartości zostają na miejscu. Dopóki ono istnieje, strona klienta
  nie może zapisać pól dodanych przez moduły, a żądanie, które je wysyła, jest odrzucane kodem
  `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`. **Aby korzystać ze slotów na stronie klienta, wycofaj pole
  klienta z kluczem `extensions`**: jeśli potrzebujesz jego wartości, utwórz nowe pole klienta z innym
  kluczem i skopiuj je do niego, a następnie usuń pole `extensions` w **Polach niestandardowych**.
  Klucza pola nie można zmienić po jego utworzeniu.

Inne typy rekordów nie są objęte zmianą: żaden inny ekran nie wysyła płaskiej treści pól
niestandardowych obok pól modułów.

### Oferty operatora startują jako nieudostępnione {#quote-requests-unshared-operator-quotes}

Zapytanie ofertowe, które operator tworzy dla klienta w panelu administracyjnym albo przez
`POST /api/v1/admin/quote-requests`, startuje teraz jako **nieudostępnione**: klient go nie widzi
i nikt po stronie kupującego nie dostaje powiadomienia, dopóki operator nie udostępni oferty
przyciskiem **Udostępnij klientowi** albo przez `POST /api/v1/admin/quote-requests/:id/share`
(`specs/192-quote-request-draft-share/`). Nie ma ustawienia, które to wyłącza. Strona modułu
`quote_requests` opisuje to w części *Oferty nieudostępnione i udostępnianie*.

- **Oferty istniejące w chwili aktualizacji pozostają bez zmian.** Migracja oznacza każdą istniejącą
  ofertę jako udostępnioną, więc klienci nadal je widzą. Zapytania składane przez klienta,
  *Skopiuj do zapytania* z zamówienia i szybkie zamówienie są widoczne od razu, jak dotąd.
- **E-mail *oferta przygotowana* jest wysyłany przy udostępnieniu, a nie przy utworzeniu.**
  `quote_request_customer_prepared`, wpis w centrum powiadomień i push wychodzą teraz, gdy operator
  udostępnia ofertę. Jego `quote.validUntil` to termin zapisany przez udostępnienie. Operator, który
  przywykł, że oferta trafia do klienta przy utworzeniu, musi ją teraz także udostępnić; uprzedź
  dział sprzedaży.
- **Ważność liczy się od udostępnienia.** Nowe ustawienie `quote_requests.default_validity_days`
  (0–3650, domyślnie `0` = bez terminu) wypełnia liczbę dni nowej oferty.
- **`0` dni w rewizji udostępnionej oferty oznacza brak terminu.** Wcześniej oznaczało „wygasa
  natychmiast”; teraz usuwa termin ważności, a klient nadal może zaakceptować ofertę. Aby zamknąć
  ofertę, anuluj ją. Integracja, która wysyłała `expiresInDays: 0`, by zakończyć ofertę, musi zamiast
  tego wywołać `POST /api/v1/admin/quote-requests/:id/cancel`.
- **`expiresInDays` powyżej 3650 jest odrzucane** z `400 VALIDATION_FAILED`, przy tworzeniu i przy
  zmianie oferty przez administratora.

Ten wpis napisał pull request, który wprowadził zmianę, przed wydaniem, które ją zawiera.

## Instancja niespójna od początku

Instalator `0.101.x` lub starszy zapisywał każdy pakiet wydania z `^` poza
`@endora-commerce/contracts`. Uruchomiony po opublikowaniu nowszego wydania poprawkowego,
instalował to wydanie poprawkowe każdego pakietu poza `@endora-commerce/contracts`, który
zostawał przy starszym; instalacja wypisuje *unmet peer @endora-commerce/contracts* raz na moduł.
`pnpm run upgrade` — albo, przed tym poleceniem, dwa polecenia powyżej — ustawia wszystkie
pakiety na jedną wersję. Późniejsze instalatory zapisują każdy pakiet wydania dokładnie w wersji,
którą instalujesz, więc nowa instancja nigdy nie jest niespójna.

## Bez CLI

To, co robi polecenie, można zrobić ręcznie: w każdym `package.json` instancji i storefrontu
ustaw każdy pakiet `@endora-commerce/*` należący do wydania na nową wersję, zachowując `^`
i dokładne przypięcia; usuń `pnpm-lock.yaml` i uruchom `pnpm install` (co przesuwa też Twoje
pozostałe zależności w ramach ich zakresów); potem uruchom `pnpm run setup`, a w repozytorium
storefrontu `pnpm install`.
