---
title: Strony docelowe filtrów
description: Wybrane kombinacje filtrów kategorii, każda podawana jako osobna strona dla kanału sprzedaży i języka
---

# Strony docelowe filtrów (`filter_landing_pages`)

Strona docelowa filtrów to wybrana kombinacja filtrów kategorii — na przykład *Wiertarki* zawężone
do marki *Bosch* — podawana pod własnym adresem, z własnym tytułem, opisem, nagłówkiem i treścią, w
jednym kanale sprzedaży i w każdym z jego języków.

Zapisu ani usunięcia strony docelowej nie można cofnąć. Każdy zapis i każde usunięcie trafia do
dziennika audytu, który zawiera rozmiar i skrót treści, a nie samą treść.

## Plik stron docelowych

*Import / eksport* udostępnia **Strony filtrów**, dopóki ten moduł jest włączony:
`filter_landing_pages:read` pozwala eksportować, `filter_landing_pages:write` importować. Plik ma jeden
wiersz na stronę docelową i język. Nie ma w nim wstępu ani stopki: import nigdy ich nie zmienia, a
strona, którą tworzy, zaczyna bez nich.

| Kolumna | Wymagana | Zawartość |
| --- | --- | --- |
| `channel` | tak | Kod kanału sprzedaży |
| `code` | tak | Kod strony: małe litery, cyfry, `-` i `_`, najwyżej 64 znaki. Razem z `channel` wskazuje stronę |
| `language` | tak | Język, który ma kanał, na przykład `pl-PL` |
| `category` | dla nowej strony | Identyfikator kategorii (zapisuje go eksport), jej globalny klucz URL albo ścieżka kluczy URL od kategorii najwyższej, na przykład `elektronarzedzia/wiertarki` |
| `filters` | dla nowej strony | Klucze atrybutów i wartości opcji: `brand=bosch\|makita;cordless=true`. Kolejność nie ma znaczenia. Wewnątrz klucza lub wartości zapisz `%25`, `%3B`, `%7C` i `%3D` zamiast `%`, `;`, `\|` i `=` |
| `active` | nie | `true` albo `false`. Nowa strona bez tej wartości jest aktywna |
| `position` | nie | Liczba całkowita od 0. Nowa strona bez tej wartości ma 0 |
| `slug` | tak | Klucz URL w tym języku: małe litery, cyfry i pojedyncze łączniki, najwyżej 160 znaków |
| `title` | tak | Najwyżej 160 znaków |
| `metaDescription` | nie | Najwyżej 400 znaków. Pusta komórka usuwa opis; plik bez tej kolumny go zachowuje |
| `heading` | tak | Najwyżej 255 znaków |

`channel`, `code`, `category`, `filters`, `active` i `position` należą do strony, więc wszystkie jej
wiersze mówią to samo. Pusta komórka `category`, `filters`, `active` lub `position` nic nie mówi:
strona zachowuje to, co ma. Kategorii istniejącej strony nie można zmienić.

### Co robi import

Plik jest najpierw sprawdzany, a stosowany dopiero po potwierdzeniu. Odrzucony wiersz nie zatrzymuje
pozostałych, a raport wymienia każdy odrzucony wiersz po numerze, z powodem. Błąd w kolumnie wspólnej
dla strony odrzuca wszystkie jej wiersze; błąd w jednym języku odrzuca ten wiersz.

- **Nic nie jest usuwane.** Strona lub język, których nie ma w pliku, pozostają bez zmian.
- **Niezmieniony wiersz niczego nie zmienia**, więc wyeksportowany plik wraca w całości jako *bez
  zmian*, także gdy strona używa atrybutu, kategorii lub języka, których już nie ma.
- **Klucze URL i zestawy filtrów muszą być wolne po zastosowaniu całego pliku**, więc dwie strony mogą
  się nimi wymienić w jednym pliku. Gdy dwa wiersze chcą tego samego, dostaje go wcześniejszy.
- Wskazanie kategorii i zmiana filtrów wymagają `catalog:read` obok `filter_landing_pages:write`. Bez
  tego uprawnienia taki wiersz jest z tego powodu odrzucany; inne zmiany działają.

Dwa ostrzeżenia nie zatrzymują wiersza: żaden produkt nie pasuje teraz do filtrów strony (nowa strona
lub zmienione filtry; szuka tego sprawdzenie, a nie sam import) oraz kanał sprzedaży nie ma już tego języka (istniejąca wersja).

Zastosowany import to jeden wpis w dzienniku audytu, `filter_landing_page.import`, z nazwą pliku,
liczbami i zmienionymi stronami. **Nie można go cofnąć w całości.** Jeśli obecne strony mogą być
potrzebne, najpierw je wyeksportuj. Import tego eksportu przywraca teksty, filtry i przełączniki stron,
które w nim są, z dwoma ograniczeniami. Nie usuwa stron ani wersji językowych dodanych przez import. I
odrzuca dawny klucz URL lub zestaw filtrów, który ma teraz dodana strona: najpierw ją usuń.

Plik ma najwyżej 50 000 wierszy i 20 MiB; raport wymienia pierwsze 1 000 wierszy wartych przeczytania,
zaczynając od odrzuconych. Sprawdzenie 10 000 nowych wierszy trwa około pół minuty przy kategoriach z
tysiącem produktów, bo dla każdej strony sprawdzane jest, czy coś pokazuje. Większy plik podziel według
kanału sprzedaży lub kategorii. Adres eksportu przyjmuje `salesChannelId`, `categoryId` i `isActive`,
które go zawężają: `GET /api/v1/admin/export/filter-landing-pages.csv?salesChannelId=<id>&isActive=true`.

### Przejście z Magento 2

Rozszerzenia nawigacji warstwowej Magento zwykle eksportują jeden wiersz na stronę docelową i widok
sklepu:

| Eksport z Magento | Ten plik |
| --- | --- |
| Widok sklepu | `channel` i `language` |
| Identyfikator strony | `code`, taki sam w każdym widoku sklepu jednej strony |
| Klucz URL | `slug` |
| Kategoria | `category`, przez jej globalny klucz URL albo ścieżkę kluczy URL |
| Zastosowane filtry (kod atrybutu i opcja) | `filters`, z kluczami atrybutów i wartościami opcji tej platformy |
| Meta tytuł, meta opis | `title`, `metaDescription` |
| Tytuł strony | `heading` |

Starych adresów Magento nie ma w tym pliku. Zaimportuj je jako przekierowania URL do nowych stron.

Ta strona rośnie razem z funkcją; sekcje o sklepie, mapie witryny i przekierowaniach dojdą wraz z
kolejnymi częściami.
