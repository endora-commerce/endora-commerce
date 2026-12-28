---
title: Edytor cenników
sidebar_label: Edytor cenników
sidebar_position: 1
description: Ekrany cenników w panelu administracyjnym — lista, tworzenie cennika, siatka cen, import i eksport CSV, duplikowanie, ceny bazowe w produkcie, wyjaśnienie ceny i ustawienia cenowe.
---

# Edytor cenników

Ta strona prowadzi przez ekrany modułu `price_lists` w panelu administracyjnym. Czym jest cennik i jak
platforma wybiera cenę, którą płaci kupujący, opisano na [głównej stronie modułu](../price_lists.md);
przeczytaj jej pierwsze sekcje, zanim zaczniesz konfigurować ceny.

| Ekran | Gdzie | Wymaga |
| --- | --- | --- |
| **Cenniki** — lista | pasek boczny *Cenniki*, `/price-lists`, ⌘K / CTRL+K *Cenniki* | `price_lists:read` |
| **Nowy cennik** | przycisk *Nowy cennik* na liście, `/price-lists/new`, ⌘K *Nowy cennik* | `price_lists:write` |
| **Cennik** — zakładki *Ustawienia*, *Ceny* i *Historia cen* | `/price-lists/<id>`, `?tab=prices` dla siatki, `?tab=history` dla historii cen | `price_lists:read`; zmiany wymagają `price_lists:write` |
| **Wyjaśnienie ceny** | `/price-lists/explain`, ⌘K *Wyjaśnienie ceny* oraz odnośniki z cennika, komórki siatki, produktu i organizacji | `price_lists:read` |
| **Ustawienia cenowe** | odnośnik *Ustawienia cenowe* na liście, `/price-lists/display-modes`, ⌘K *Ustawienia cenowe* | `price_lists:read`; zmiany wymagają `price_lists:write` |
| **Ceny bazowe** w produkcie | *Katalog → Produkty → (produkt) → Pricing* | `price_lists:read`; zmiany wymagają `price_lists:write` |
| **Wyjaśnij cenę dla tej organizacji** | strona szczegółów organizacji | `price_lists:read` |

Kontrolki, której nie możesz użyć, nie ma na ekranie, zamiast być wyłączoną: administrator z
uprawnieniem do odczytu widzi każdy ekran bez akcji edycji, zapisu, importu i usuwania.

## Lista cenników

Lista pokazuje każdy cennik, który możesz zobaczyć — cenniki cen bazowych, katalogowe, dla kupujących
i promocyjne — z nazwą, typem, stanem, walutą, liczbą kanałów sprzedaży, odbiorcami, priorytetem i
liczbą wierszy cen. Cennik, który nie może obowiązywać, ma oznaczenie *Nie obowiązuje nikogo* (cennik
grup klientów lub organizacji bez odbiorców) albo *Nie obowiązuje nigdzie* (brak kanału sprzedaży,
który sprzedaje w jego walucie). Cenniki cen bazowych są oznaczone jako *Ceny bazowe — PLN* i tak
dalej, po jednym na walutę.

Filtruj po nazwie, typie, stanie, walucie, kanale sprzedaży, rodzaju odbiorców i odbiorcy. Filtry są
przechowywane w adresie strony, więc przefiltrowaną listę można dodać do zakładek albo wysłać
współpracownikowi.

**Zapisane widoki** przechowują zestaw filtrów listy pod nazwą, tak jak na listach zamówień,
produktów i projektów: lista wyboru **Zapisane widoki** na pasku narzędzi, z przyciskami **Zapisz
widok** i **Usuń widok** obok. Widok jest tylko twój albo udostępniony każdemu administratorowi,
który może przeglądać cenniki, a jego wybór zastępuje wszystkie filtry. Dopóki nie wybierzesz widoku,
o tym, co pokazuje lista, decyduje adres strony. Widok przechowuje wartości filtrów, nigdy wyniki:
lista jest potem odczytywana z *twoim* zasięgiem, więc udostępniony widok nigdy nie pokaże cennika,
którego nie możesz zobaczyć. Udostępniony widok może usunąć tylko osoba, która go zapisała, albo
administrator mający dostęp do każdej organizacji.

## Tworzenie cennika

*Nowy cennik* prowadzi przez pięć kroków, w tej kolejności, i tworzy cennik jako **szkic**:

1. **Nazwa i typ** — *Ceny regularne* albo *Ceny promocyjne*.
2. **Waluta** — jedna, na stałe. Krok wymienia waluty, w których sprzedają twoje kanały sprzedaży,
   wraz z kanałami sprzedającymi w każdej z nich.
3. **Kanały sprzedaży** — oferowane są tylko kanały, które sprzedają w wybranej walucie; krok wymienia
   pominięte kanały i podaje powód. Można utworzyć cennik bez kanału i dodać kanał później, ale do
   tego czasu cennik nigdzie nie obowiązuje.
4. **Odbiorcy** — *Wszyscy*, *Grupy klientów* albo *Organizacje*, z listą wyboru odbiorców wybranego
   rodzaju.
5. **Harmonogram i priorytet** — zostaw daty puste, aby cennik obowiązywał od aktywacji i bez końca.
   Priorytet rozstrzyga tylko między cennikami, które wyceniają ten sam rodzaj linii dla tego samego
   kupującego.

Handlowiec ma do wyboru tylko *Organizacje*, i tylko własne organizacje.

## Zakładka *Ustawienia* cennika

Nagłówek pokazuje nazwę cennika, oznaczenie cennika cen bazowych (jeśli nim jest), stan, typ i walutę
oraz trzy akcje: **Duplikuj**, **Wyjaśnij cenę** (wyjaśnienie ceny wypełnione kanałem i walutą tego
cennika oraz — dla cennika z jedną organizacją — tą organizacją) i **Historia cen** (zakładka
*Historia cen* tego cennika).

Zakładka *Ustawienia* pozwala zmienić nazwę, kanały sprzedaży, odbiorców, harmonogram i priorytet, a
zapisuje je przycisk **Zapisz zmiany**. Waluta jest widoczna, ale nigdy nie można jej edytować — aby
ustalić ceny w innej walucie, zduplikuj cennik. Rodzaj odbiorców nie zmienia się, odkąd cennik był
aktywny. Kanał, który nie sprzedaje już w walucie cennika, jest pokazywany jako *Nieaktywny — kanał
nie oferuje już PLN*.

**Aktywuj** i **Przenieś do szkiców** zmieniają stan cennika. Gdy cennika nie można aktywować, ekran
mówi, czego brakuje — kanału sprzedaży, który sprzedaje w tej walucie, albo odbiorcy — i proponuje
krok, który to naprawia.

**Usuń** jest w osobnej sekcji na dole, z dala od zapisu, i prosi o potwierdzenie, podając nazwę
cennika i liczbę jego wierszy cen. Usunięcia nie można cofnąć.

Cenniki cen bazowych nie mają żadnej z tych akcji: nie można zmienić ich nazwy, zaplanować ich, nadać
im priorytetu, przenieść ich do szkiców, zduplikować ich ani ich usunąć.

Jeśli ktoś inny zapisał cennik po tym, jak go otworzyłeś, twój zapis jest odrzucany z komunikatem
*Ten cennik zmienił się od chwili otwarcia* i akcją **Wczytaj ponownie**; nic nie jest po cichu
nadpisywane.

## Siatka cen (zakładka *Ceny*)

Siatka to edytor wierszy cennika: **jedna linia na wybór** — cały katalog, wartość atrybutu,
kategoria, kategoria i wartość atrybutu, produkt, wariant — i **jedna kolumna na próg ilościowy**
używany gdziekolwiek w cenniku („Od 1”, „Od 10”, „Od 100”). Linie biegną od najogólniejszej do
najbardziej szczegółowej, alfabetycznie w obrębie rodzaju; notka nad siatką przypomina, że o tym,
która linia wygrywa dla kupującego, decyduje kolejność cen, i prowadzi do niej w *Ustawieniach
cenowych*.

### Dodawanie linii

**Dodaj linie** oferuje:

- **Produkty…** — przeglądarkę produktów katalogu, w której zaznaczasz wiele produktów naraz.
  Produkt, który już jest w cenniku, nie jest dodawany ponownie; siatka podaje jego nazwę.
  Przeglądarka wymaga `catalog:read`.
- **Kategoria…**, **Wartość atrybutu…**, **Kategoria i wartość atrybutu…** — listy wyboru, które
  oferują tylko atrybuty oznaczone jako *Reguły cennika*, mogące wybierać ceny.
- **Wszystkie produkty** — linię dla całego katalogu (tylko procent albo korekta).

**Dodaj próg ilościowy** dodaje kolumnę od ilości 2 lub większej. Linia produktu z wariantami ma
**Pokaż warianty**: każdy wariant jest podlinią, pustą, dopóki wariant nie ma własnej ceny.

### Wpisywanie cen

Wpisz w komórkę:

| Wpisujesz | Komórka zawiera |
| --- | --- |
| `95`, `95,50`, `1 234,50 zł` | cenę stałą (akceptowane są przecinek lub kropka dziesiętna, spacje i symbol waluty) |
| `-5%`, `+20%` | rabat 5 %, narzut 20 % |
| `-3`, `+3` | korektę kwotową −3 albo +3 |

Zapisana cena jest pokazywana z separatorem dziesiętnym Twojego języka panelu — przecinkiem po polsku
lub niemiecku, kropką po angielsku — a przy wpisywaniu komórka przyjmuje oba.

Komórka pokazuje rodzaj ceny słowami i ikoną, nigdy samym kolorem. Procent mówi, od czego jest
liczony: *ceny bazowej* w cenniku katalogowym, *ceny katalogowej* w cenniku dla kupujących lub
promocyjnym, *ceny bazowej produktu* w linii wariantu cennika cen bazowych. Wartość, której nie da się
odczytać, ma za dużo miejsc po przecinku albo jest procentem spoza −100 % … +1000 %, jest oznaczana w
komórce z przyczyną i nigdy nie jest wysyłana.

**Pusta komórka dziedziczy** najbliższy niższy próg linii, pokazany przygaszonym tekstem —
*dziedziczy od 1: −5 %*. Gdy linia nie ma niższego progu, komórka pokazuje *brak ceny*: linia nie
wycenia tej ilości, a wycenia ją inna linia albo cena bazowa.

**Szczegóły komórki** (z menu komórki) pozwalają ustawić zakres ilości niezgodny z kolumnami, na
przykład 25–49 (dostaje własną kolumnę), pokazują, co dziedziczy pusta komórka, czyszczą komórkę i
otwierają **Skąd ta cena?** — wyjaśnienie ceny dla tego produktu.

### Praca z klawiaturą i arkuszem kalkulacyjnym

Z siatki można w pełni korzystać bez myszy: strzałki, Home/End, PageUp/PageDown, Tab i Shift+Tab
przesuwają; Enter albo F2 zaczyna edycję, a Enter ją zatwierdza; Escape anuluje; Delete czyści;
Ctrl/⌘+C i Ctrl/⌘+V kopiują i wklejają prostokątne bloki z arkusza kalkulacyjnego i do niego
(rozdzielane tabulatorem lub średnikiem); Ctrl/⌘+D wypełnia w dół; Ctrl/⌘+Z i Ctrl/⌘+Shift+Z cofają i
ponawiają. Wklejenie wypełnia komórki od komórki z fokusem; wiersze wykraczające poza widoczne linie
są pomijane z komunikatem.

**Zmień zaznaczone…** wprowadza jedną zmianę w każdej zaznaczonej komórce — *Ustaw procent*, *Ustaw
korektę kwotową*, *Pomnóż ceny stałe przez* albo *Wyczyść zaznaczone komórki* — i cofa się ją jednym
krokiem.

### Zapisywanie

Każda zmiana pozostaje **niezapisana**, dopóki nie naciśniesz **Zapisz ceny**; obok widać liczbę
niezapisanych zmian, a opuszczenie strony wymaga potwierdzenia. Zapis wysyła wszystkie zmiany jedną
partią i tworzy jeden wpis w dzienniku audytu. W trakcie zapisu przycisk pokazuje postęp i nie da się
go nacisnąć dwa razy.

- Jeśli serwer odrzuci część wierszy — nachodzenie na inny wiersz tej samej linii, cenę stałą w linii
  wszystkich produktów, produkt albo kategorię, które już nie istnieją — oznaczana jest **każda**
  odrzucona komórka z przyczyną, a wszystkie twoje zmiany zostają, gotowe do poprawienia.
- Jeśli ktoś inny zapisał cennik po tym, jak go otworzyłeś, siatka o tym informuje, zachowuje twoje
  niezapisane zmiany i po ponownym wczytaniu proponuje **Zastosuj ponownie moje zmiany** albo
  **Odrzuć moje zmiany**.

### Duże cenniki

Siatka dzieli się na strony według **linii** — 50, 100 albo 200 linii na stronę — i nigdy nie rozdziela
progów jednej linii ani wariantów produktu między strony. **Szukaj linii** znajduje linie po nazwie
produktu, SKU, kategorii albo wartości atrybutu na wszystkich stronach, a filtr **Rodzaj linii**
zawęża do jednego rodzaju. Niezapisane zmiany na innych stronach są zachowywane podczas przechodzenia
między stronami i wyszukiwania.

Linie, które niczego nie wyceniają, są pokazywane jako *Nieaktywne* z przyczyną — atrybut, który
stracił *Reguły cennika* albo został usunięty, usunięty produkt lub wariant — i nadal się otwierają.

Linia **usuniętej kategorii** działa inaczej: jej cena nadal obowiązuje, bo produkty pozostają
przypisane do kategorii. Linia o tym informuje. Aby usunąć cenę, wyczyść komórki linii i zapisz.
Ceny w takiej linii nie można już zmienić na inną.

Cennik inny niż cennik cen bazowych może mieć najwyżej 5 000 wierszy cen; siatka odrzuca zmianę, która
przekroczyłaby ten limit, jeszcze przed zapisem.

### Cenniki cen bazowych w siatce

Cennik cen bazowych otwiera się w tej samej siatce, ograniczonej do **linii produktów i wariantów**.
Cena bazowa produktu jest ceną stałą; linia wariantu to cena stała, procent albo korekta kwotowa ceny
bazowej jego produktu.

## Eksport i import CSV

**Plik CSV → Eksportuj do pliku CSV** pobiera cennik (albo linie, które pokazuje bieżące wyszukiwanie i
filtr) w stałym formacie cennika — jeden wiersz na próg, UTF-8 ze znacznikiem kolejności bajtów,
rozdzielany średnikiem, z przecinkiem dziesiętnym, gdy panel jest po polsku, a z kropką w przeciwnym
razie, co mówi nazwa pliku (`<cennik>-<data>-pl.csv` albo `-en.csv`). Plik otwiera się poprawnie w
arkuszu kalkulacyjnym z polskimi ustawieniami. Ponad 5 000 wierszy jest zapisywanych w numerowanych
plikach po najwyżej 5 000 wierszy, z których każdy można zaimportować osobno.

| Kolumna (angielska) | Kolumna (polska) | Wartość |
| --- | --- | --- |
| `kind` | `rodzaj` | `all`, `attribute`, `category`, `category_attribute`, `product`, `variant` |
| `product_sku` | `sku_produktu` | dla `product` i `variant` |
| `variant_sku` | `sku_wariantu` | dla `variant` |
| `category_path` | `sciezka_kategorii` | slugi kategorii od korzenia, połączone znakiem `/` |
| `attribute_key` | `kod_atrybutu` | dla `attribute` i `category_attribute` |
| `attribute_value` | `wartosc_atrybutu` | kod opcji |
| `min_quantity` | `od_ilosci` | liczba całkowita, 1 lub więcej |
| `max_quantity` | `do_ilosci` | liczba całkowita albo puste pole, gdy zakres nie ma końca |
| `price_kind` | `typ_ceny` | `fixed`, `percent`, `amount` |
| `value` | `wartosc` | cena stała; procent ze znakiem (`+20`, `-5`); kwota ze znakiem |

**Plik CSV → Importuj z pliku CSV…** czyta plik w tym formacie — z przecinkiem albo średnikiem, z
przecinkiem albo kropką dziesiętną, w UTF-8 ze znacznikiem kolejności bajtów albo bez niego, albo w
Windows-1250 (gdy plik nie jest w UTF-8, ekran pokazuje jego pierwsze wiersze i prosi o potwierdzenie
kodowania). Plik większy niż 5 MB albo z ponad 5 000 wierszy, z nieznaną, brakującą lub zdublowaną
kolumną albo pusty jest odrzucany przed czymkolwiek innym.

Wybierz sposób importu:

- **Scal** (domyślnie) — wiersze z pliku są dodawane albo zmieniane; pozostałe wiersze cennika
  zostają.
- **Zastąp** — wiersze cennika stają się dokładnie takie jak w pliku; podgląd podaje, ile wierszy
  zostałoby usuniętych.

**Podgląd** pochodzi z serwera, który sprawdza dokładnie tę partię, którą by zapisał, i niczego nie
zapisuje: liczby i listy wierszy dodanych, zmienionych (przed → po) oraz — w trybie zastępowania —
usuniętych, a także każdy wiersz, którego nie da się zaimportować, z numerem wiersza pliku i
przyczyną (nieznane SKU, wariant, ścieżka kategorii albo wartość atrybutu, atrybut, który nie może
wybierać cen, nieczytelna liczba, nachodzenie zakresów, wiersz, którego cennik cen bazowych nie może
zawierać). Podglądu z jakimkolwiek odrzuconym wierszem nie można zatwierdzić: popraw plik i prześlij
go ponownie albo użyj **Pobierz odrzucone wiersze** — w tym samym formacie z dodatkową kolumną
`reason`, którą import pomija, więc poprawiony plik importuje się w takiej postaci.

**Importuj zmiany: N** zapisuje partię jako jedną zmianę w dzienniku audytu, względem wersji cennika,
z której powstał podgląd. Jeśli w międzyczasie ktoś zapisał cennik, import jest odrzucany i
proponowany jest nowy podgląd. Importu nie można wykonać, gdy siatka ma niezapisane zmiany tego samego
cennika — najpierw je zapisz albo odrzuć. Wyeksportowany cennik zaimportowany bez zmian daje podgląd
*Brak zmian*.

## Zakładka *Historia cen* cennika

Zakładka *Historia cen* wymienia każdą zmianę wartości cen w cenniku, od najnowszej, po jednej
stronie naraz (**Pokaż wcześniejsze zmiany**). Przy każdej zmianie widać, kto ją wprowadził i kiedy —
*System* przy zmianie, której nie wprowadził administrator (klucz API, zadanie automatyczne), *Były administrator* przy koncie, którego już nie ma — oraz co
zrobiła: *Utworzono cennik*, *Zmieniono ustawienia*, *Zmieniono ceny*, *Utworzono jako kopię*,
*Ustawiono ceny bazowe*, *Ustawiono ceny produktu* albo *Usunięto ceny produktu*.

- **Ustawienia** zmienione przez zmianę są pokazane jako przed → po: nazwa, priorytet, dla kogo są
  ceny oraz — przy kopii — mnożnik zastosowany do cen stałych. Handlowiec widzi z nazwy organizacje,
  którymi się opiekuje; pozostałe są liczone (*jeszcze 2 poza Twoim zasięgiem*), a nie nazywane.
- **Linie cen**: zmiana, która ustawiła ceny, ma przycisk **Pokaż linie cen (N)**, otwierający tabelę
  jej linii — czego dotyczy, czy linię dodano, zmieniono czy usunięto, zakres ilości oraz cenę przed i
  po. Kwoty są pokazane dokładnie tak, jak zapisano, nigdy niezaokrąglone. Produkt, wariant albo
  kategoria usunięte później z katalogu zachowują swoją linię, nazwaną *Usunięty produkt*,
  *Usunięty wariant* albo *Usunięta kategoria*.
- **Historia jednego produktu**: produkt albo wariant w linii prowadzi do historii tego produktu,
  `?tab=history&product=<id>` — każdej zmiany jego linii i linii jego wariantów w tym cenniku. Linia
  kategorii albo atrybutu, która również obejmuje produkt, nie jest tu pokazywana. **Wszystkie zmiany
  cen** wraca do pełnej listy cennika.

Historia zawiera tylko wartości cen. Zmiany stanu, kanałów sprzedaży, harmonogramu i aktywacji są w
dzienniku audytu. **Zmiany cen są zapisywane od wydania 0.111.0, a zmiany ustawień cennika od
0.112.0**; cennik zmieniany tylko wcześniej pokazuje *Nie zapisano jeszcze zmian cen*, a koniec listy
powtarza, od kiedy sięga historia. Usunięcie cennika usuwa jego historię.

## Duplikowanie cennika

**Duplikuj** otwiera okno wypełnione danymi cennika: nazwą z dopiskiem *(kopia)*, tymi samymi
kanałami sprzedaży, walutą i odbiorcami oraz polem **Pomnóż ceny stałe przez** równym 1. Zmień
dowolne z nich — inną walutę z mnożnikiem kursu, inną organizację jako odbiorcę. Ceny stałe i korekty
kwotowe są mnożone (z zaokrągleniem połówkowym w górę do czterech miejsc po przecinku); **procenty są
kopiowane bez zmian**. Kanały, które nie sprzedają w nowo wybranej walucie, są oznaczane przed
wysłaniem. Kopia jest szkicem i otwiera się po utworzeniu; oryginał pozostaje nietknięty. Kopia
zachowuje typ, priorytet i harmonogram oryginału.

## Ceny bazowe w produkcie

Zakładka **Pricing** edytora produktu kończy się panelem **Ceny bazowe**, dostarczanym przez ten
moduł. Jest dostępny, gdy produkt już istnieje.

- Jeden blok na każdą walutę, w której sprzedaje którykolwiek kanał sprzedaży: cena produktu *od 1* i
  **Dodaj próg** dla kolejnych progów, z których każdy zaczyna się powyżej poprzedniego.
- Dla produktu z wariantami każdy wariant: *Dziedziczy cenę produktu*, *Własna cena*, *Procent* albo
  *Korekta kwotowa*, z wynikową ceną pokazaną jako oznaczony **podgląd**, zaokrąglony tak jak na
  serwerze. Wariant, którego własna cena ma progi ilościowe, edytuje się w siatce cennika cen bazowych.
- Panel informuje, gdy produkt nie ma ceny bazowej w danej walucie — kupujący płacący w niej nie mogą
  go zamówić — albo nie ma jej wcale.
- Ceny zapisuje **przycisk Zapisz edytora produktu**, razem z własnymi zmianami produktu: jego
  licznik obejmuje zmienione waluty, a edytor prosi o potwierdzenie przed opuszczeniem strony lub
  zmianą zakresu z niezapisanymi cenami. Przełączanie zakładek ich nie traci. Najpierw zapisywane są
  własne zmiany produktu, potem ceny bazowe; zanim cokolwiek zostanie zapisane, serwer sprawdza ceny,
  więc cena, której by odmówił, zatrzymuje cały zapis i jest zgłaszana w panelu. Jeśli produkt
  zostanie zapisany, a ceny bazowe nie, edytor o tym informuje, a kolejny zapis zapisuje już tylko
  ceny bazowe. Błędna wartość jest zgłaszana przy jej polu.
  Panel nie ma własnego przycisku odrzucania zmian: pytanie edytora przy opuszczaniu strony lub zmianie
  zakresu — **Zapisz i kontynuuj**, **Odrzuć zmiany** albo **Zostań tutaj** — zachowuje lub odrzuca ceny bazowe razem z pozostałymi
  zmianami produktu.
- **Otwórz ceny bazowe** otwiera siatkę cennika cen bazowych; **Skąd ta cena?** otwiera wyjaśnienie
  ceny dla tego produktu. **Historia cen w PLN** (po jednym dla każdej waluty z cennikiem cen
  bazowych) otwiera historię cen tego produktu w cenniku cen bazowych.

Pod nim, tylko do odczytu, **Cenniki ustalające cenę tego produktu** wymieniają każdy cennik z
wierszem wskazującym bezpośrednio ten produkt albo jeden z jego wariantów — cennik, jego odbiorców i
cenę ustalaną przez każdy wiersz — z odnośnikiem do siatki cennika.

Handlowiec widzi ceny bazowe, ale nie może ich zmieniać.

## Wyjaśnienie ceny

Wyjaśnienie ceny odpowiada na pytanie *„ile ten kupujący płaci za ten produkt i dlaczego?”*. Wybierz:

- **kanał sprzedaży** (gdy żadnego nie wybierzesz — kanał domyślny) i **walutę** (gdy żadnej nie
  wybierzesz — walutę kanału);
- **kupującego** — gościa, organizację albo klienta (wybór klienta wymaga `customers:read`);
  handlowiec ma do wyboru tylko własne organizacje;
- jedną lub więcej **linii** — produkt, opcjonalnie wariant, i ilość.

**Wyjaśnij** pokazuje dla każdej linii cenę; jej **źródło** — *Cena bazowa*, *Cena katalogowa*, *Cena
kupującego* albo *Cena promocyjna*; komórkę, która o niej zdecydowała, słowami (*Cennik organizacji,
linia produktu*); cennik (z odnośnikiem) i wiersz (**Otwórz wiersz** otwiera siatkę na tej linii);
**cenę odniesienia**, od której liczono procent albo korektę; wersję kolejności; oraz **przegrane** —
pozostałych kandydatów kroku, który zdecydował o cenie (najwyżej dziesięciu), w kolejności rangi. Przy
naliczonej cenie promocyjnej pokazuje też cenę regularną, z którą promocja wygrała. Dla linii bez ceny
mówi, że nie stosuje się do niej żadna cena bazowa, katalogowa, kupującego ani promocyjna, i proponuje
**Ustaw cenę bazową**.

Otwarte z cennika, komórki siatki, produktu albo organizacji wyjaśnienie ceny jest wypełnione danymi
z tego miejsca.

## Ustawienia cenowe

*Ustawienia cenowe* (`/price-lists/display-modes`) zawierają trzy rzeczy:

- **Tryby prezentacji** — tryby dla całej platformy dla zalogowanych i anonimowych odwiedzających
  (`pricing.default_display_mode`, `pricing.unauthenticated_display_mode`) oraz nadpisania dla
  organizacji, kategorii i produktu. Własna wartość kanału sprzedaży dla któregokolwiek z trybów,
  ustawiona na ekranie *Ustawienia*, wygrywa z wartością dla całej platformy. Nadpisanie produktu
  lub kategorii ma pierwszeństwo przed oboma trybami, także dla anonimowych odwiedzających — mówi o
  tym karta pod dwoma trybami; nadpisanie organizacji dotyczy tylko zalogowanych kupujących.
- **Ceny w sklepie** — *Pokazuj cenę katalogową obok ceny kupującego* (`pricing.show_list_price`,
  domyślnie wyłączone). Zapis tego ustawienia trafia do dziennika audytu, a kupujący widzą zmianę od
  następnej odsłony strony. Co wtedy widzą kupujący, opisano na
  [głównej stronie](../price_lists.md#where-prices-appear).
- **Kolejność cen** (`#precedence`) — obowiązujące ustawienie, jego wersję, dwanaście komórek w
  kolejności z przykładem każdej, informację, czy linia kategorii wygrywa z linią wartości atrybutu, i
  uwagę, że zmiana kolejności będzie możliwa w jednym z kolejnych wydań. Niczego tu nie można zmienić.

Nadpisanie organizacji lub kategorii można też ustawić tam, gdzie edytuje się ten rekord — w wierszu
*Tryb prezentacji ceny*, który ten moduł dodaje do ekranu organizacji i do edytora kategorii. Wiersz
nie ma tam własnego zapisu: wybór trybu czeka na zapis, jeden przycisk Zapisz edytora go liczy i
zapisuje po własnych zmianach organizacji lub kategorii, a opuszczenie strony z niezapisanym trybem
wymaga potwierdzenia. Jeśli organizacja lub kategoria zostanie odrzucona, tryb nie jest zapisywany;
jeśli nie powiedzie się tylko zapis trybu, edytor o tym informuje, a kolejne Zapisz zapisuje tylko
tryb.

## Handlowcy

Handlowiec pracuje na tych samych ekranach, z tymi różnicami. *Jego organizacje* to organizacje, do
których sięga: przypisane do niego (z `organizations:rollup` także ich organizacje podrzędne) i każda
organizacja, do której nie jest przypisany żaden handlowiec.

- Lista pokazuje cenniki organizacji, w których każdy odbiorca jest jedną z jego organizacji, oraz
  cenniki dla wszystkich i dla grup klientów. Cennika wskazującego jakąkolwiek inną organizację nie
  ma na liście, a jego adres pokazuje *Nie znaleziono cennika*, dokładnie tak jak dla cennika, który
  nie istnieje. Tak samo brakuje na liście cennika organizacji, który nie wskazuje jeszcze żadnej
  organizacji.
- Cenniki dla wszystkich, cenniki grup klientów i cenniki cen bazowych otwierają się tylko do
  odczytu, bez akcji edycji, zapisu, importu, duplikowania i usuwania.
- Tworzenie albo duplikowanie cennika oferuje tylko *Organizacje*, i tylko własne; listy wyboru
  odbiorców i wybór kupującego w wyjaśnieniu ceny wymieniają tylko jego organizacje. W wyjaśnieniu
  ceny cena ustalona przez cennik spoza jego zakresu — na przykład cennik organizacji nadrzędnej — jest
  pokazana tak, jak jest naliczana, z napisem *Cennik spoza Twojego zakresu* w miejscu cennika, a
  przegrani kandydaci z takich cenników nie są wymieniani i nie zajmują żadnego z dziesięciu miejsc. Cennik, który
  tworzy, duplikuje albo zmienia, musi wskazywać co najmniej jedną z nich, a jego odbiorców nie można
  zmienić na wszystkich ani na grupy klientów.
