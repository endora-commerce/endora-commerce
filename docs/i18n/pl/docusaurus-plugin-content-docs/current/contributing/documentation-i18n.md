---
title: Tłumaczenie witryny dokumentacji
description: Ręczny, dwujęzyczny proces pracy nad angielskimi stronami źródłowymi i ich polskimi odpowiednikami w witrynie Docusaurus.
sidebar_label: Tłumaczenie dokumentacji
---

# Tłumaczenie witryny dokumentacji

Witryna Docusaurus w katalogu `docs/` udostępnia treści dla użytkowników **po angielsku i po
polsku**. Językiem roboczym repozytorium — kodu, specyfikacji i komunikatów commitów — pozostaje
angielski. Polską dokumentację **pisze się ręcznie**, w tym samym pull requeście co zmianę
angielską: ani CI, ani build produkcyjny nie zawierają kroku tłumaczenia maszynowego.

Ta strona opisuje proces tłumaczenia **witryny dokumentacji**. Pakiety tekstów panelu
administracyjnego (katalog `i18n/` każdego modułu, w katalogu głównym jego pakietu) to osobny
system — zobacz [Tłumaczenia panelu administracyjnego](./translations.md).

## Co trzeba przetłumaczyć

`pnpm --filter backend run check:docs-translations` wylicza wszystkie angielskie źródła i dla
każdego języka z `docs/locales.config.json` → `translateLocales` (w v1 tylko `pl`) oczekuje
przypięcia tłumaczenia oraz gotowego pliku markdown:

| Warstwa | Źródło angielskie | Klucz `sourcePath` przypięcia |
| --- | --- | --- |
| Strony witryny pisane ręcznie | `docs/docs/**/*.md` (bez kategorii generowanych) | ścieżka względem katalogu głównego repozytorium, np. `docs/docs/intro.md` |
| Referencja modułów (generowana) | `docs/docs/module-reference/*.md` | `generated:module-reference/<slug>` |
| Mapa modułów (generowana) | `docs/docs/modules/module-map.generated.md` | ścieżka względem katalogu głównego repozytorium |
| Strony należące do modułów | `docs/**/*.md` w katalogu głównym pakietu każdego modułu | ścieżka względem katalogu głównego repozytorium |

Ścieżki wymienione w `docs/translation-skip.json` są pomijane (dziś jest to
`docs/docs/contributing/translations.md`, czyli słownik tłumaczeń panelu administracyjnego).

Warstwa stron pisanych ręcznie obejmuje też strony, które witryna utrzymuje sama w
`docs/docs/modules/`, takie jak `README.md` i `lifecycle.md`. Strony modułów, które
`composer:generate` kopiuje do tego katalogu, nie są tam źródłami: każda jest sprawdzana
raz, pod ścieżką własnego modułu.

Elementy stałe witryny — pasek nawigacji, stopkę i etykiety **kategorii** paska bocznego
zadeklarowane w `docs/sidebars.js` i `docs/sidebars.modules.generated.js` — tłumaczy się w
plikach, z których Docusaurus je odczytuje, a tym plikiem **nie jest** `code.json`. Zasadę opisuje
następna sekcja. Pomyłka w tym miejscu niczego nie tłumaczy i niczego nie zgłasza — właśnie dlatego
cała polska nawigacja trafiła kiedyś na produkcję po angielsku.

## Gdzie należy identyfikator komunikatu

Każdy identyfikator komunikatu ma dokładnie jeden plik, z którego Docusaurus go odczyta. Wpisany
gdziekolwiek indziej nic nie robi: build się udaje, strona się wyświetla, a tekst zostaje w języku
źródłowym.

**Identyfikatory wyprowadzane z konfiguracji należą do plików tłumaczeń motywu i wtyczki.** To
identyfikatory, które Docusaurus wyprowadza z `themeConfig` w `docs/docusaurus.config.js` oraz z
`docs/sidebars.js`:

| Identyfikatory | Plik w `docs/i18n/<locale>/` |
| --- | --- |
| `title`, `logo.alt`, `item.label.<Label>` — pasek nawigacji | `docusaurus-theme-classic/navbar.json` |
| `copyright`, `logo.alt`, `link.title.<Title>`, `link.item.label.<Label>` — stopka | `docusaurus-theme-classic/footer.json` |
| `sidebar.<name>.category.<key>` wraz z `.link.generated-index.title` / `.description`, `sidebar.<name>.link.<key>` | `docusaurus-plugin-content-docs/current.json` |

`<key>` kategorii to `category.key ?? category.label`. Identyfikatory paska nawigacji i stopki
zapisuje się w ich własnych plikach **bez prefiksu** — `title`, nigdy `theme.navbar.title`.

**Identyfikatory emitowane przez komponenty należą do `code.json`.** To teksty, które wyświetlają
*komponenty* motywu i wtyczek — własne teksty motywu Docusaurus, takie jak
`theme.navbar.mobileLanguageDropdown.label`, oraz teksty wtyczki wyszukiwania.
`docs/i18n/<locale>/code.json` jest dla nich właściwym miejscem i nie zawiera niczego innego.

**`sidebar.<name>.doc.*` nie działa nigdzie.** Wpis w postaci samej ścieżki, `'some/doc'`, w
którymkolwiek pliku paska bocznego wtyczka content-docs normalizuje z `translatable: false`, więc
żaden taki identyfikator nie jest odczytywany z żadnego pliku. Polska etykieta dokumentu w pasku
bocznym pochodzi z tytułu samej polskiej strony — z `sidebar_label` albo `title` w jej front
matterze. Wpisy typu `doc` nie wymagają żadnego wpisu w pliku tłumaczeń.

`pnpm --filter backend run check:docs-translations` **wyprowadza** oczekiwany zbiór
identyfikatorów z obu plików konfiguracyjnych, a nie z listy
(`backend/scripts/lib/docs-chrome-messages.ts`). Nowa pozycja paska nawigacji albo nowa kategoria
zostaje więc zgłoszona przy pierwszym pojawieniu się — jako `chrome-message-missing`, gdy brakuje
jej we właściwym pliku, i jako `chrome-message-inert`, gdy trafiła do `code.json`.

## Edycja w trzech krokach

Postępuj tak, gdy zmieniasz jedną stronę angielską i jej polskie tłumaczenie. Kroki 1–2 to edycja
plików, krok 3 to lokalna kontrola.

1. **Zmień angielskie źródło** — stronę pisaną ręcznie w `docs/docs/` albo stronę w katalogu
   `docs/` modułu, w katalogu głównym jego pakietu (nie w `src/`).
2. **Napisz lub zaktualizuj polską stronę** w tym samym pull requeście, w pliku
   `docs/i18n/pl/docusaurus-plugin-content-docs/current/<docId>.md` (np. `docs/docs/intro.md` →
   `.../current/intro.md`, własny `docs/catalog.md` modułu `catalog` →
   `.../current/modules/catalog.md`). Ta strona jest tłumaczeniem — to z niej Docusaurus buduje
   witrynę.
   - Jeśli zmieniasz etykietę **kategorii** paska bocznego albo tekst paska nawigacji lub stopki,
     dodaj odpowiedni identyfikator do pliku wskazanego w sekcji *Gdzie należy identyfikator
     komunikatu* powyżej. Wpis **dokumentu** w pasku bocznym nie wymaga identyfikatora.
3. **Przypnij stronę na nowo, a potem uruchom kontrolę kompletności**:

   ```bash
   pnpm --filter backend run docs:translations:pin docs/docs/intro.md
   pnpm --filter backend run check:docs-translations
   ```

   Polecenie przypinające zapisuje linie tej treści strony angielskiej, z którą polska strona jest
   teraz zgodna (sekcja *Przypięcia tłumaczeń* poniżej). Podaj strony, które przetłumaczyłeś —
   ścieżką strony angielskiej albo kluczem przypięcia. Bez argumentów polecenie przypina na nowo
   każdą stronę, której angielska treść się zmieniła. Przypięcie mówi kontroli, że tłumaczenie jest
   aktualne, więc przypinaj tylko strony, które naprawdę zaktualizowałeś.

   Kod wyjścia `0` oznacza, że każde źródło ma aktualne przypięcie, gotowy plik, z którego
   Docusaurus potrafi odczytać tytuł i którego nagłówki odpowiadają stronie angielskiej, a każdy
   identyfikator elementów stałych jest w pliku, który go odczytuje. Kod wyjścia `2` wypisuje
   zgłoszenia `missing-translation`, `stale-translation`, `malformed-pin`,
   `missing-sidebar-message`, `chrome-message-missing`, `chrome-message-inert`,
   `doc-title-unresolvable` albo `structure-divergence`.

   **`structure-divergence`** porównuje układ nagłówków aktualnie przypiętej strony z jej
   tłumaczeniem, bo przypięcie mówi tylko, z której angielskiej treści powstało tłumaczenie:
   scalenie, które usuwa sekcję angielską i przypina stronę na nowo, przechodzi kontrolę skrótu,
   choć polska strona nadal tę sekcję zawiera. Nagłówki są łączone w pary po identyfikatorze, pod
   którym się renderują — jawnej kotwicy `{#anchor}` albo slugu, który Docusaurus wyprowadza z
   tekstu nagłówka angielskiego — dlatego polskiemu nagłówkowi nadawaj identyfikator angielski
   (`## Wyłączanie modułu {#switching-the-module-off}`), a nie własny. Zgłoszeniem jest para
   nagłówków na różnych poziomach, jawna kotwica tylko po jednej stronie albo różna liczba
   pozostałych nagłówków na jednym poziomie. Ograniczenie: nagłówki bez jawnej kotwicy są
   porównywane tylko jako liczba na poziom, więc usunięcie jednej sekcji i dodanie innej na tym
   samym poziomie po tej samej stronie nie zostanie zauważone.

### Przypięcia tłumaczeń

Przypięcie to mały plik JSON w `docs/translation-cache/<locale>/<sourceKey>.json`. Ukośniki w
ścieżce źródłowej zamieniają się w `--`, np. `docs/docs/intro.md` → `docs--docs--intro.md.json`.
Plik mówi, z której treści strony angielskiej powstało tłumaczenie, i nic poza tym:

```json
{
  "sourcePath": "docs/docs/intro.md",
  "locale": "pl",
  "sourceLines": [
    "<digest of the first line>",
    "",
    "<digest of the third line>",
    "end"
  ]
}
```

`sourceLines` zawiera po jednym skrócie na każdą linię znormalizowanej **treści** strony
angielskiej, bez front mattera YAML (`sourceBodyLines()` w
`backend/scripts/lib/docs-translation-cache.ts`), a dla pustej linii pusty tekst. Linia zmieniona,
dodana, usunięta albo przeniesiona sprawia, że tłumaczenie staje się nieaktualne. Sama zmiana front mattera
strony angielskiej tego nie powoduje. Przypięcia zapisuj
poleceniem `docs:translations:pin`, a nie ręcznie. Polecenie odmawia i niczego nie zapisuje, gdy
strona do przypięcia nie ma polskiej wersji, gdy treść polskiej strony jest treścią angielską albo
gdy podana nazwa nie jest źródłem dokumentacji. Aktualnego przypięcia nie zmienia.

Przypięcia zapisane przed wydaniem 0.118.0 mają jeden `sourceHash` dla całej strony i datę.
Kontrola nadal je czyta, a zastępuje je następne przypięcie danej strony.

Przypięcie zawierające cokolwiek innego kontrola zgłasza jako `malformed-pin`. Dotyczy to
nierozwiązanego znacznika konfliktu oraz kopii całej strony w polu `content`, którą wpisy
zawierały przed zgłoszeniem #671.

**Scalanie i konflikty.** Dwie gałęzie, które zmieniają różne części tej samej strony angielskiej,
scalają się same, a ich przypięcia razem z nimi. Przypięcie jest w konflikcie tam, gdzie sama
strona: gdy obie gałęzie zmieniają tę samą linię albo linie, które się stykają. Konflikt pojawia
się też jeden raz, gdy jedna z gałęzi ma jeszcze przypięcie z jednym skrótem. Weź którąkolwiek stronę konfliktu, upewnij się, że polska
strona odpowiada scalonej stronie angielskiej, i uruchom
`pnpm --filter backend run docs:translations:pin <page>`. Przypięcie jest wyliczane, więc
generuje się je na nowo, a nie poprawia ręcznie.

W polskim tekście zostaw bez zmian bloki kodu, kod w treści, adresy URL, ścieżki plików, polecenia
CLI, literały JSON/YAML, metody i ścieżki HTTP oraz identyfikatory modułów.

### Polska terminologia

Polskie strony pisz terminami z sekcji
[Terminologia witryny dokumentacji](./translations.md#documentation-site-terminology) — jeden
słownik obowiązuje panel administracyjny i tę witrynę, dzięki czemu moduł nakładkowy jest modułem
nakładkowym na każdej stronie, a nie tylko na niektórych. Tłumacz sens, a nie zdanie: polski szyk,
żadnych angielskich czasowników z polską końcówką i zapożyczenie tylko tam, gdzie słownik je
zostawia. Jeśli potrzebnego terminu brakuje, dodaj jego wiersz w tym samym pull requeście.

## Wygenerowane strony angielskie

`pnpm --filter backend run composer:generate` generuje **wyłącznie po angielsku**:

- strony referencji modułów w `docs/docs/module-reference/`,
- mapę modułów w `docs/docs/modules/module-map.generated.md`,
- wygenerowany fragment paska bocznego `docs/sidebars.modules.generated.js`.

Po ponownym wygenerowaniu **ręcznie odwzoruj wersję polską** w `docs/i18n/pl/`:

- gotowe pliki w `docs/i18n/pl/docusaurus-plugin-content-docs/current/module-reference/` oraz
  `.../modules/`,
- identyfikator `sidebar.main.category.<key>` w
  `docs/i18n/pl/docusaurus-plugin-content-docs/current.json` dla każdej **nowej kategorii**
  zadeklarowanej w ponownie wygenerowanym `docs/sidebars.modules.generated.js`. Nowe wpisy typu
  `doc` niczego nie wymagają — ich polska etykieta to tytuł gotowej strony.

Następnie uruchom `docs:translations:pin` dla ponownie wygenerowanych stron. Ich przypięcia mają
klucze `generated:module-reference/<slug>`, a mapy modułów — ścieżkę względem katalogu głównego
repozytorium.

Nie zmieniaj wygenerowanych plików angielskich z myślą o wersji polskiej. Aktualizuj drzewo i18n,
a potem przypnij strony na nowo.

`pnpm --filter backend run docs:collect` (kopiuje strony angielskie do `docs/docs/modules/`) nie
zapisuje niczego po polsku; polską wersję językową w czasie budowania dostarczają pliki i18n
zatwierdzone w repozytorium.

## Weryfikacja dodatkowa

Gdy `check:docs-translations` przejdzie, sprawdź, czy budują się obie wersje językowe:

```bash
pnpm --filter docs run build
```

`onBrokenLinks: 'throw'` musi przejść zarówno dla wersji angielskiej, jak i polskiej.

## Dodawanie kolejnego języka

Kolejne języki się **dokłada** — bez przebudowy procesu. Aby dodać na przykład niemiecki:

1. Dopisz `"de"` do `locales` i `translateLocales` w `docs/locales.config.json`.
2. Dodaj `label` (i powiązane teksty motywu) dla `de` w `docs/docusaurus.config.js` →
   `i18n.localeConfigs`.
3. Przygotuj pliki tłumaczeń elementów stałych, kopiując pliki z `pl` i tłumacząc je —
   `docs/i18n/de/docusaurus-theme-classic/navbar.json` i `footer.json`,
   `docs/i18n/de/docusaurus-plugin-content-docs/current.json`, a także `docs/i18n/de/code.json`,
   wyłącznie dla identyfikatorów emitowanych przez komponenty (sekcja *Gdzie należy identyfikator
   komunikatu* powyżej).
4. Ręcznie napisz gotowy markdown w `docs/i18n/de/docusaurus-plugin-content-docs/current/` dla
   każdego angielskiego źródła (te same warstwy co dla polskiego), a potem uruchom
   `pnpm --filter backend run docs:translations:pin`, które zapisze przypięcia w
   `docs/translation-cache/de/`.
5. Uruchom `pnpm --filter backend run check:docs-translations` oraz
   `pnpm --filter docs run build` — oba muszą zakończyć się kodem `0`.

Wszystkie miejsca, które z tego korzystają (`check-docs-translations.ts`,
`pin-docs-translations.ts`, konfiguracja Docusaurus,
przyszłe hooki), odczytują `loadDocsLocales()` z `docs/locales.config.json` — nie wpisuj kodów
języków na stałe w skryptach.

## Zobacz także

- [Tłumaczenia panelu administracyjnego](./translations.md) — polski słownik i proces pracy z
  pakietami `i18n/` każdego modułu.
