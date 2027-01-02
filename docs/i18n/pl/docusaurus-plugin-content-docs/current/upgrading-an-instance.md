---
title: Aktualizacja instancji
description: Przeniesienie instancji Endora Commerce i jej storefrontu z jednego wydania na następne jednym poleceniem — co zmienia, czego nie rusza, co uruchomić ponownie i co zrobić w instancji, której CLI nie zna jeszcze tego polecenia.
sidebar_position: 4
---

import LatestRelease from '@site/src/components/LatestRelease';
import MovedAnchors from '@site/src/components/MovedAnchors';
import ReleaseUpgradeNotes from '@site/src/components/ReleaseUpgradeNotes';

# Aktualizacja instancji

Najnowsze wydanie: **<LatestRelease />**. To, czego każde wydanie wymaga od instancji poza samym
poleceniem, opisują jego [noty aktualizacyjne wydań](#release-upgrade-notes).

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
   przypięcie pozostaje dokładne, a `^` pozostaje `^`. Żadna inna linia się nie zmienia, poza zakresami
   z kroku 3.
3. W głównym `package.json` instancji podnosi każdy zakres `@mikro-orm/*` oraz zakres
   `ioredis`, jeśli jest niższy niż zadeklarowany przez nową platformę. Zobacz
   [MikroORM i ioredis](#mikro-orm-and-ioredis).
4. W każdym `pnpm-lock.yaml` usuwa wpisy, które wskazują pakiet wydania w innej wersji, żeby pnpm
   rozwiązał je ponownie — także peery, które zainstalował sam. To samo robi z biblioteką
   zewnętrzną, która jest starsza, niż potrzebuje wydanie. Zobacz
   [Biblioteki, których potrzebuje wydanie](#libraries-the-release-needs).
5. Uruchamia `pnpm install --no-frozen-lockfile` i `pnpm run setup` w instancji, a potem tę samą
   instalację w repozytorium storefrontu. Każde polecenie jest wypisywane przed uruchomieniem. Dzięki tej
   fladze polecenie działa także w pipeline, gdzie pnpm domyślnie odmawia zmiany `pnpm-lock.yaml`.
   Polecenie wykonuje wydanie, z którego wychodzisz: z `0.118.x` lub starszego w pipeline wpisz
   `CI=false pnpm run upgrade`.

Jeśli instancja jest już w żądanej wersji, polecenie to mówi i niczego nie zmienia.

### MikroORM i ioredis {#mikro-orm-and-ioredis}

Instancja deklaruje `@mikro-orm/*` i `ioredis` w głównym `package.json`, a pakiety wydania używają
wersji zainstalowanych właśnie dla niej. Od wydania `0.118.0` polecenie pilnuje, żeby jedno i drugie do
siebie pasowało. Robi to CLI wydania, z którego **wychodzisz**, więc przy aktualizacji ze starszego
wydania te zakresy nadal zmieniasz ręcznie.

- Polecenie odczytuje z rejestru, co deklaruje nowa platforma, i podnosi niższy zakres: `^6` staje
  się `^7.2.11`, a dokładne przypięcie pozostaje dokładne. Każda zmiana jest w wyniku i w podglądzie
  `--dry-run`.
- Zakres, który jest już taki sam albo nowszy, zostaje bez zmian. Nowszy jest wymieniony w wyniku.
- Pakiet spośród nich, którego platforma nie deklaruje, zostaje wymieniony i bez zmian.
- Zakres, którego polecenie nie umie porównać — `>=6`, tag, `file:` — zatrzymuje aktualizację, zanim
  cokolwiek zostanie zapisane. Komunikat mówi, jaki zakres wpisać zamiast niego.
- Jeśli rejestr nie odpowiada, aktualizacja też zatrzymuje się, zanim cokolwiek zapisze.

### Biblioteki, których potrzebuje wydanie {#libraries-the-release-needs}

Pakiet wydania może potrzebować biblioteki, której Twoja instancja nigdy nie deklarowała, na
przykład `web-push`. pnpm instaluje taką bibliotekę sam i potem trzyma jej wersję, nawet gdy nowe
wydanie potrzebuje późniejszej. Od wydania `0.119.0` polecenie się tym zajmuje:

- **Biblioteka, której nie deklarujesz**, instaluje się ponownie w wersji potrzebnej wydaniu. Każda
  jest w wyniku i w podglądzie `--dry-run`, razem z pakietem, który jej potrzebuje.
- **Biblioteka, którą któryś z Twoich plików `package.json` deklaruje zbyt nisko**, zatrzymuje
  aktualizację, zanim cokolwiek zostanie zapisane. Komunikat podaje plik, zakres i polecenie, które
  to poprawia. Tak samo jest z wpisem w `overrides` albo w katalogu pnpm, który trzyma bibliotekę
  w starszej wersji.
- **Plik `pnpm-lock.yaml` zapisany przez pnpm 8 lub starszy** też zatrzymuje aktualizację, bo nie mówi,
  które biblioteki są zainstalowane. Uruchom `pnpm install` w pnpm 9 lub nowszym, który zachowa
  wersje, i zaktualizuj jeszcze raz.
- Zainstalowane biblioteki są sprawdzane jeszcze raz po `pnpm install`, **przed** budowaniem
  i migracjami. Jeśli któraś nadal jest za stara, aktualizacja zatrzymuje się w tym miejscu, a baza
  danych pozostaje bez zmian.

Ostatnie sprawdzenie wykonuje wydanie, **na które** przechodzisz, więc działa ono także przy
aktualizacji z wydania starszego niż `0.119.0`.

### Czego nie rusza

- **Pakietów, które nie należą do wydania.** O tym, które należą, decyduje samo wydanie, a nie
  zakres `@endora-commerce/`, więc moduł wersjonowany osobno, poza wydaniem, i każdy pakiet
  zewnętrzny zachowują zakres, który wpisałeś. Każdy pominięty pakiet z tego zakresu jest
  wymieniony w wyniku. Wyjątkiem są MikroORM i `ioredis`: zobacz
  [wyżej](#mikro-orm-and-ioredis).
- **Zależności, która nie jest zakresem wersji** — `file:`, `link:`, `workspace:`, tag. Zostaje
  wymieniona i zachowana.
- **Własnych plików storefrontu.** Storefront to Twoje repozytorium; przesuwają się tylko jego
  pakiety wydania. `--no-storefront` zostawia go całkowicie w spokoju, a
  `--storefront-dir <path>` wskazuje storefront, który nie leży obok instancji. Storefront
  zachowuje więc źródła, z którymi powstał: gdy wydanie zmienia storefront, jaki dostaje nowa
  instalacja, Twój zyska tę zmianę dopiero wtedy, gdy sam ją przeniesiesz — zmianę z wydania
  `0.103.0` opisuje sekcja
  [Bloki modułów w istniejącym storefroncie](./upgrading-an-instance/0.103.0.md#storefront-block-renderers), a dwie z wydania
  `0.104.0` — strona [Aktualizacja do wydania 0.104.0](./upgrading-an-instance/0.104.0.md), a zmiany z wydania
  `0.105.0` — strona [Aktualizacja do wydania 0.105.0](./upgrading-an-instance/0.105.0.md).

## Po zakończeniu

Na koniec polecenie wymienia, co uruchomić ponownie:

```bash
pnpm run start                                   # API i jego workery
pnpm run preview:admin                           # setup zbudował panel od nowa
cd ../my-shop-storefront && pnpm run build && pnpm run start
```

Zaloguj się i otwórz **Modules** (`/platform/modules`), żeby sprawdzić, że lista się wczytuje.

Jeśli pnpm zgłasza *unmet peer* dla pakietu zewnętrznego, zobacz
[Biblioteki, których potrzebuje wydanie](#libraries-the-release-needs).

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

## Noty aktualizacyjne wydań {#release-upgrade-notes}

Każde wydanie ma własną stronę z tym, czego polecenie nie robi: krokami do wykonania po nim
i zmianami, o których powinni wiedzieć operatorzy, klienci API, autorzy modułów i modułów
nakładkowych oraz storefronty. Przeczytaj strony wszystkich wydań nowszych niż to, na którym
jest instancja, aż do wydania docelowego włącznie, od najstarszego. Od najnowszego:

<ReleaseUpgradeNotes />

Pull request wydania dodaje stronę kolejnego wydania, po angielsku i po polsku, razem z podbiciem
wersji; powyższa lista, pasek boczny i odnośnik do najnowszego wydania na pasku nawigacji są
odczytywane ze stron na dysku.

### Przeniesione kotwice {#moved-anchors}

Zanim każde wydanie dostało własną stronę, jego noty były sekcjami tej strony. Odnośnik do jednej
z tych sekcji nadal prowadzi tutaj, do pozycji poniżej, która wskazuje jej nowe miejsce:

<MovedAnchors />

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
