---
title: CRM — szanse sprzedażowe
description: Szanse sprzedażowe z konfigurowalnym przepływem statusów, za którym podążają powiązane zamówienia
---

# CRM — szanse sprzedażowe (`crm`)

Moduł CRM prowadzi **szanse sprzedażowe**: transakcje, nad którymi
handlowiec pracuje z jedną organizacją klienta — od pierwszego kontaktu do chwili, gdy szansa zostaje wygrana albo przegrana.

## Co robi

Szansa należy do dokładnie jednej organizacji i przechodzi przez **przepływ
statusów** konfigurowany przez operatora: zbiór statusów oraz dozwolonych
przejść między nimi. Każdy status jest jednego z trzech rodzajów:

- **open** — nad szansą nadal trwa praca;
- **won** — szansa jest zamknięta, a transakcja doszła do skutku;
- **lost** — szansa jest zamknięta bez transakcji.

Świeża instalacja zaczyna od domyślnego przepływu sześciu statusów:

| Kod | Rodzaj | Przechodzi do |
| --- | --- | --- |
| `new` (status początkowy) | open | `qualified`, `lost` |
| `qualified` | open | `proposal`, `lost` |
| `proposal` | open | `negotiation`, `won`, `lost` |
| `negotiation` | open | `won`, `lost` |
| `won` | won | — |
| `lost` | lost | `new` |

Zamknięta szansa nie musi być zakończona: ze statusu `lost` można wrócić do
`new`, więc transakcję, która odżywa, otwiera się ponownie, zamiast wprowadzać
ją od nowa.

Szanse są widoczne zgodnie z organizacjami, które administrator może
oglądać. Administrator ograniczony do wybranych organizacji widzi wyłącznie
ich szanse; z jego perspektywy szansa innej organizacji nie istnieje.

## W Admin UI

Moduł dodaje do menu bocznego grupę **CRM**, bezpośrednio pod grupą
*Sprzedaż*. Administrator widzi te pozycje, na które pozwala jego rola, a samą
grupę — tylko wtedy, gdy widoczna jest przynajmniej jedna z nich.

| Ekran | Gdzie | Uprawnienie | Do czego służy |
| --- | --- | --- | --- |
| Szanse sprzedażowe | **CRM → Szanse sprzedażowe** (`/crm/opportunities`) | `crm:read` | Wszystkie szanse, które możesz zobaczyć, jako lista albo — przełącznikiem **Lista / Tablica** w nagłówku — jako tablica. Lista ma wyszukiwanie i filtry: stan, status, organizacja, handlowiec, etykiety, kanał sprzedaży, data utworzenia i pola niestandardowe oznaczone jako filtry listy; oba widoki mają zapisane widoki. |
| Nowa szansa | przycisk **Nowa szansa** (`/crm/opportunities/new`) | `crm:write` | Ręczne utworzenie szansy: tytuł, organizacja i waluta są wymagane; osoba kontaktowa, kanał sprzedaży, szacowana wartość, planowana data zamknięcia i opis — opcjonalne. |
| Szansa sprzedażowa | wiersz listy (`/crm/opportunities/:id`) | `crm:read` | Nagłówek ze statusem obok tytułu, pasek etapów z dozwolonymi z tego statusu zmianami — wstecz i dalej — panel informacji po prawej oraz karty: *Przegląd*, **Powiązania** (zamówienia i zapytania ofertowe szansy), **Wydarzenia** (to, co dla niej zaplanowano, z przypomnieniami), *Notatki*, *Wiadomości*, *Załączniki* i **Historia zmian**. Zobacz *Ekran szansy sprzedażowej*. |
| Tablica | **Tablica** w przełączniku *Lista / Tablica* ekranu **CRM → Szanse sprzedażowe** (`/crm/opportunities?view=board`) | `crm:read` | Te same szanse jako karty, w kolumnie dla każdego statusu. Posiadacz uprawnienia `crm:write` przenosi kartę do innego statusu. Dawny adres `/crm/board` nadal ją otwiera. |
| Kalendarz | **CRM → Kalendarz** (`/crm/calendar`) | `crm:read` | Wydarzenia zaplanowane w otwartych szansach, które możesz zobaczyć — w miesiącu, tygodniu, dniu albo jako lista. Każde wydarzenie otwiera swoją szansę. Zobacz *Kalendarz*. |
| Analityka | **CRM → Analityka** (`/crm/analytics`) | `crm:analytics` | Pięć wskaźników dla wybranego zakresu dni: czas obsługi, czas w każdym statusie, najskuteczniejsi handlowcy, najcenniejsze szanse i średnia wartość. |
| Etykiety | karta **Etykiety** w **CRM → Konfiguracja** (`/crm/workflow/tags`) | `crm:configure` | Lista etykiet: dodawanie, zmiana nazwy i koloru oraz usuwanie oznaczeń, które można nadawać szansom. Dawny adres `/crm/tags` nadal ją otwiera. |
| Statusy i przepływ | **CRM → Konfiguracja** (`/crm/workflow`) | `crm:configure` | Cztery karty przed kartą **Etykiety**, każda z jednym sposobem zapisu. **Statusy i przejścia** (`/crm/workflow`): statusy i przejścia między nimi, każda zmiana stosowana od razu. **Synchronizacja zamówień** (`/crm/workflow/order-sync`): status zamówienia ustawiany przez każdy status szansy i status szansy, do którego prowadzi każdy status zamówienia, pod jednym przyciskiem Zapisz. **Wartość** (`/crm/workflow/value`): statusy liczone do wartości wyliczanej. **Karta na tablicy** (`/crm/workflow/board-card`): pola widoczne na karcie na tablicy. |

Codzienne ekrany są też w palecie poleceń (`⌘K` / `Ctrl+K`):
**Szanse sprzedażowe**, **Nowa szansa sprzedażowa**, **Tablica szans
sprzedażowych**, **Analityka CRM** i **Kalendarz CRM**.

Pierwsze przejście przez moduł, od początku do końca:

1. Na ekranie **Statusy i przepływ** sprawdź statusy — który jest początkowy,
   które zamykają szansę jako wygraną lub przegraną — oraz strzałki między
   nimi. W sekcji *Status zamówienia dla każdego statusu szansy* wybierz, co
   każdy status ma zrobić z powiązanym zamówieniem, i zapisz.
2. Na ekranie **Szanse sprzedażowe** kliknij **Nowa szansa**, podaj tytuł,
   organizację i walutę, a następnie utwórz szansę. Trafisz na jej ekran.
3. Na karcie **Powiązania**, w sekcji *Powiązane zamówienia*, wyszukaj
   zamówienie tej organizacji po numerze i je powiąż. Będzie podążać za
   statusem szansy, chyba że to dla niego odznaczysz.
4. Na pasku etapów u góry kliknij status, na który chcesz zmienić. Widać tylko
   zmiany dozwolone przez przepływ z obecnego statusu, w grupach *Wstecz*
   i *Dalej*.
5. W sekcji *Zmiany statusów zamówień*, pod paskiem, przeczytaj, co stało się
   z każdym powiązanym zamówieniem. Zamówienie, którego nie udało się przenieść, jest
   tam wymienione z przyczyną i dwoma przyciskami: **Ponów** i **Pomiń**;
   pozostaje tam przy każdej kolejnej wizycie, dopóki handlowiec nie użyje
   jednego z nich.

Administrator, który może tylko przeglądać, widzi te same ekrany bez
elementów, które cokolwiek zmieniają.

## Ekran szansy sprzedażowej

Pod nagłówkiem ekran jednej szansy ma dwie kolumny: po lewej to, nad czym
pracujesz — jej status, a pod nim karty — a po prawej, obok tego wszystkiego,
panel z informacjami o niej.

**Nagłówek** zawiera tytuł ze statusem obok, a pod nim jeden dyskretny wiersz:
numer, organizację, osobę prowadzącą szansę — albo *Nieprzypisana* — oraz kanał
sprzedaży, jeśli jest ustawiony. Po prawej jest przycisk **Usuń**
(`crm:configure`). Nie ma przycisku **Edytuj** ani osobnego formularza edycji:
każde pole, które można zmienić, zmienia się tam, gdzie jest pokazane (zob.
*Edycja i usuwanie szansy*). Tytuł ma swój ołówek obok nagłówka.

**Pasek etapów**, na górze lewej kolumny, pokazuje pod etykietą **Przenieś do…**,
dokąd szansa może przejść ze swojego statusu — i nic więcej. Sam status to
plakietka obok tytułu; pasek go nie powtarza. Przepływ nie jest prostą
linią, więc pasek jej nie rysuje: statusu, na który Twój przepływ nie pozwala
z obecnego miejsca, nie ma na ekranie.

- **Wstecz** to zmiany na status wcześniejszy w kolejności ustawionej na
  ekranie **CRM → Konfiguracja → Statusy i przejścia** oraz zmiany, które ponownie otwierają
  zamkniętą szansę.
- **Dalej** to zmiany na status późniejszy oraz każda zmiana zamykająca szansę,
  oznaczona jako *wygrana* albo *przegrana* — niezależnie od tego, które
  miejsce status zamykający zajmuje na Twojej liście.
- Strona, po której nie ma żadnej zmiany, nie jest pokazywana. Gdy przepływ nie
  pozwala na żadną zmianę, pasek o tym informuje; przy zamkniętej szansie widać
  też, jak i kiedy została zamknięta.
- Dla posiadacza uprawnienia `crm:write` **każda zmiana jest przyciskiem**,
  a jego naciśnięcie to ta sama zmiana statusu, z tymi samymi regułami, co
  w pozostałych miejscach modułu. Opcjonalny **powód** dodaje się przyciskiem
  **Dodaj powód** pod zmianami. Osoba mająca tylko `crm:read` widzi te same zmiany jako zwykły tekst.
- **Pasek nie udaje historii i nie liczy etapów.** Mówi, gdzie szansa jest
  i dokąd może przejść; gdzie była, mówi karta *Historia zmian*.
- Jeśli nie uda się wczytać kolejności statusów, wszystkie zmiany nadal są
  dostępne: zamykające szansę w grupie *Dalej*, pozostałe w grupie *Możliwe
  zmiany*, z informacją, że nie udało się ich uporządkować.

To, co stało się z powiązanymi zamówieniami po zmianie statusu — oraz każda
zmiana, której zamówienie odmówiło, dopóki nie zostanie ponowiona albo
pominięta — jest wypisane bezpośrednio pod paskiem, niezależnie od otwartej
karty.

**Karty**, pod nim w lewej kolumnie:

| Karta | Co na niej jest |
| --- | --- |
| **Przegląd** | Opis — sformatowany i zmieniany na miejscu jego ołówkiem — oraz pola niestandardowe. |
| **Powiązania** | *Powiązane zamówienia* i *Powiązane zapytania ofertowe*: wiązanie, odłączanie, przełącznik *Podąża za szansą*, przyciski **Utwórz zamówienie** i **Utwórz zapytanie ofertowe**. Na karcie widać liczbę powiązanych dokumentów. |
| **Wydarzenia** | To, co zaplanowano dla szansy — rozmowa, spotkanie, termin — jako lista i we własnym kalendarzu, każde z opcjonalnym przypomnieniem. Na karcie widać liczbę wydarzeń, które jeszcze się nie zakończyły. Zobacz *Wydarzenia i przypomnienia*. |
| **Zadania** | Zadania powiązane z szansą, z przyciskiem *Dodaj zadanie*. Na karcie widać, ile z nich jest jeszcze otwartych. Kartę dodaje moduł **Zadania**, jest więc widoczna tylko wtedy, gdy ten moduł jest włączony, i tylko dla osoby, która może odczytywać zadania — zobacz stronę modułu Zadania. |
| **Notatki**, **Wiadomości** | Dwie rozmowy. Na karcie **Notatki** widać liczbę notatek, a na karcie **Wiadomości** — liczbę wiadomości, których jeszcze nie przeczytałeś. |
| **Załączniki** | Pliki. Na karcie widać liczbę załączonych plików. |
| **Historia zmian** | Wszystko, co zrobiono z szansą, od najnowszych zmian. |

**Liczba przy etykiecie karty** mówi, ile się za nią kryje, a karta, za którą
nic się nie kryje, nie pokazuje liczby — liczba zawsze więc oznacza, że jest co
otworzyć. Na kartach *Powiązania*, *Notatki* i *Załączniki* jest to liczba
pozycji: powiązanych dokumentów, notatek, plików. Na karcie *Wydarzenia* —
liczba wydarzeń, które jeszcze się nie zakończyły. Na karcie *Wiadomości* —
liczba wiadomości, których jeszcze nie przeczytałeś; zobacz *Notatki i
wiadomości wewnętrzne*. Na karcie *Zadania* — liczba powiązanych zadań, które
są jeszcze otwarte. Liczby przychodzą razem z szansą, są więc widoczne, zanim
otworzysz którąkolwiek kartę, a każda zmienia się, gdy dodasz lub usuniesz
pozycję na jej karcie; liczba na karcie *Zadania* jest odczytywana tuż po
otwarciu ekranu, a jeśli nie uda się jej odczytać, karta po prostu jej nie
pokazuje. To, co w tym czasie doda ktoś inny, pojawi się po odświeżeniu strony.
Czytnik ekranu odczytuje każdą liczbę razem z tym, co ona liczy — „Notatki,
liczba pozycji: 3”, „Wydarzenia, nadchodzące: 2”, „Zadania, otwarte: 3”,
„Wiadomości, nieprzeczytane: 1”.

Otwarta karta jest częścią adresu — `/crm/opportunities/:id?tab=links`,
i odpowiednio `events`, `tasks`, `notes`, `messages`, `attachments` oraz `history` — dzięki
czemu zostaje po odświeżeniu strony i można ją wysłać innej osobie. Adres bez
nazwy karty, z nazwą karty, która nie istnieje, albo karty, której nie widzisz
(`tasks`, gdy moduł Zadania jest wyłączony), otwiera *Przegląd*. Powrót z
ekranu **Utwórz zamówienie** albo **Utwórz zapytanie ofertowe** otwiera kartę
**Powiązania**, na której pojawia się nowy dokument.

Dla autorów modułów: moduł dodaje do tego paska własną kartę — etykietę,
opcjonalną liczbę i panel — przez strefę panelu administracyjnego
`opportunity.detail.tabs`, deklarowaną funkcją `recordTabComponent()`
z `@endora-commerce/admin-kit/contributions`. Dodane karty stoją po karcie
*Wydarzenia*; karta, której identyfikator jest identyfikatorem jednej z kart
samego ekranu, nie jest pokazywana. CRM nie wymienia żadnego modułu, który
dodaje karty, i od żadnego nie zależy.

**Powrót do szansy.** Każda droga, którą szansa prowadzi do zamówienia albo
zapytania ofertowego — karta *Powiązania*, zamówienie wspomniane w opisie,
notatce albo wiadomości, to, co stało się z powiązanymi zamówieniami po zmianie
statusu, dokumenty pominięte w wartości wyliczanej, historia zmian oraz
odnośnik do właśnie utworzonego dokumentu — otwiera go z adresem szansy, razem
z otwartą kartą, w parametrze `?returnTo=`. Odnośnik powrotu w nagłówku tego
zamówienia albo zapytania ofertowego brzmi wtedy **Wstecz** i prowadzi do
szansy, na kartę, którą opuszczono. Otwarty w inny sposób, odnośnik powrotu
jest zwykły i prowadzi do listy.

**Informacje**, w jednym panelu po prawej — od nagłówka w dół, obok paska
etapów i dowolnej otwartej karty — każda jako mała etykieta nad wartością. Na
wąskim ekranie panel jest po pasku etapów, a przed kartami, więc wartość
i termin nigdy nie trafiają pod długą kartę:

| Grupa | Informacje | Co można tu zmienić |
| --- | --- | --- |
| **Wartość i termin** | Wartość oraz to, czy jest wpisana ręcznie, czy wyliczana; planowana data zamknięcia. | Sposób ustalania wartości, jednym przyciskiem; kwotę, gdy jest wpisana ręcznie; planowaną datę zamknięcia. |
| **Klient i handlowiec** | Organizacja (odnośnik do jej ekranu), osoba kontaktowa, handlowiec. | Osobę kontaktową; handlowca. |
| **Klasyfikacja** | Kanał sprzedaży, źródło szansy, jej etykiety. | Kanał sprzedaży; etykiety. |
| **Rekord** | Numer, data utworzenia i ostatniej zmiany oraz — po zamknięciu — data zamknięcia. | — |

Informacja bez wartości jest pokazana jako pusta, a nie pominięta. Informacja,
którą można zmienić, ma obok siebie ołówek — dla posiadacza uprawnienia
`crm:write`; organizacja, waluta, źródło, numer i daty rekordu go nie mają, bo
nie można ich zmienić.

## Konfigurowanie przepływu

Przepływ należy do operatora. Status ma **kod** (małe litery, cyfry
i podkreślenia; po utworzeniu nigdy się nie zmienia), nazwę w każdym języku,
rodzaj, kolor oraz miejsce w kolejności, w jakiej statusy są wyświetlane,
także na tablicy. Nowy status trafia na koniec; strzałki w każdym wierszu
ekranu **Przepływ** przesuwają go w górę lub w dół, jedna zmiana na każde
przesunięcie. Jeśli ktoś inny zmienił w tym czasie listę, przesunięcie jest
odrzucane, lista wczytuje się ponownie, a ekran o tym informuje. Dokładnie
jeden status jest **statusem początkowym** — tym, w którym zaczyna nowa
szansa — i musi to być status otwarty.

Nazwa statusu jest wymagana; obok niej status można nazwać w każdym języku
włączonym na ekranie **Języki**, w osobnym polu dla każdego języka, z których
każde jest opcjonalne. Czytelnik widzi status w swoim języku, potem pod nazwą
zapisaną dla tego samego języka podstawowego, potem pod jego nazwą, potem po
angielsku, a na końcu pod kodem. Nazwa zapisana w języku, który nie jest już
włączony, nadal jest widoczna, a zapis ją zachowuje.

Przejście to skierowany krok z jednego statusu do drugiego. Szansa może
wykonać tylko skonfigurowany krok, więc zbiór przejść wyznacza to, co kontrolka
statusu proponuje handlowcowi. Status zamykający może mieć
przejścia wychodzące: ponowne otwarcie jest przejściem jak każde inne. Na
ekranie **Statusy i przepływ** przejścia są narysowane jako graf; nowe dodaje
się, wybierając jego dwa końce pod grafem albo klikając **Połącz** i dwa
statusy, a usuwa — zaznaczając jego strzałkę.

Zmiana, która zepsułaby przepływ, jest odrzucana, a odmowa wskazuje regułę,
którą by naruszyła:

| Reguła | Co chroni |
| --- | --- |
| `exactly_one_initial` | Status początkowy jest jeden — nigdy żaden i nigdy dwa. |
| `initial_must_be_open` | Nowa szansa nie zaczyna jako zamknięta. |
| `won_status_required` | Szansę zawsze da się zamknąć jako wygraną. |
| `lost_status_required` | Szansę zawsze da się zamknąć jako przegraną. |
| `transition_unknown_status` | Przejście łączy dwa istniejące statusy. |
| `mapping_unknown_status` | Mapowanie wskazuje istniejący status szansy. |
| `mapping_duplicate` | Status szansy mapuje się na jeden status zamówienia, a nie na kilka. |
| `mapping_duplicate_order_status` | Status zamówienia przesuwa szansę do jednego statusu, a nie do kilku. |

Statusu, w którym znajdują się szanse, nie można usunąć ani zmienić jego
rodzaju; najpierw trzeba przenieść szanse. Statusu początkowego również nie
można usunąć — należy oznaczyć inny status jako początkowy, a dopiero potem
usunąć ten. Usunięcie statusu usuwa razem z nim jego przejścia i mapowania.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/workflow` | `crm:read` | Skonfigurowane statusy wraz z liczbą szans w każdym z nich, przejścia między nimi, mapowania statusów zamówień, statusy liczone do wartości wyliczanej oraz status, który ustawia udostępnienie oferty (`quoteSharedStatusCode`). |
| `POST /api/v1/admin/crm/statuses` | `crm:configure` | Dodanie statusu. |
| `PATCH /api/v1/admin/crm/statuses/:code` | `crm:configure` | Zmiana nazwy lub koloru statusu, zmiana jego rodzaju albo oznaczenie go jako początkowego. |
| `PUT /api/v1/admin/crm/statuses/order` | `crm:configure` | Zmiana kolejności statusów: `{ orderedCodes }` wymienia każdy skonfigurowany status dokładnie raz, w nowej kolejności. Wszystko inne — kod, który nie jest skonfigurowany (usunięty lub przemianowany w międzyczasie), pominięty status, status podany dwa razy — daje `409` `ORDER_STALE`: lista się zmieniła, więc wczytaj ją ponownie. |
| `DELETE /api/v1/admin/crm/statuses/:code` | `crm:configure` | Usunięcie statusu, w którym nie ma żadnej szansy. |
| `PUT /api/v1/admin/crm/transitions` | `crm:configure` | Dodawanie i usuwanie przejść. |
| `PUT /api/v1/admin/crm/order-status-mappings` | `crm:configure` | Zastąpienie zbioru mapowań statusów zamówień. |
| `PUT /api/v1/admin/crm/value-counting-statuses` | `crm:configure` | Zastąpienie statusów liczonych do wartości wyliczanej (zob. *Które statusy się liczą*). |

Każdy z tych zapisów zwraca cały przepływ w stanie po zmianie — poza ostatnim,
który odpowiada `202` (zob. *Które statusy się liczą*).

## Praca z szansą

Szansę tworzy się dla jednej organizacji i w jednej walucie; żadnej z nich nie
można później zmienić. Szansa otrzymuje własny numer (`OPP-000123`) i zaczyna
w statusie początkowym. Może mieć opis, osobę kontaktową — która musi należeć
do tej organizacji — kanał sprzedaży, wartość oraz przewidywaną datę
zamknięcia.

Przeniesienie szansy zapisuje, kto ją przeniósł, kiedy, z którego statusu do
którego oraz powód, jeśli został podany. Wejście w status rodzaju **won** lub
**lost** zamyka szansę i zapisuje ten moment; wyjście z takiego statusu otwiera
ją ponownie.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/opportunities` | `crm:read` | Lista z wyszukiwaniem (tytuł, numer, nazwa organizacji), filtrami według statusu, stanu (`open` / `won` / `lost`), organizacji, handlowca, etykiet, kanału sprzedaży i daty utworzenia, `stalled` i `overdue` (`true` / `false`), z sortowaniem i stronicowaniem. Każde podsumowanie ma `stall`, gdy szansa utknęła, i `overdue: true`, gdy jest po terminie. |
| `POST /api/v1/admin/crm/opportunities` | `crm:write` | Utworzenie szansy. |
| `GET /api/v1/admin/crm/opportunities/:id` | `crm:read` | Jedna szansa wraz ze statusami, do których może przejść, powiązanymi zamówieniami i każdą odrzuconą zmianą zamówienia. |
| `PATCH /api/v1/admin/crm/opportunities/:id` | `crm:write` | Edycja. Odczytaną wersję należy przesłać w nagłówku `If-Match`; nieaktualna jest odrzucana kodem `409`, a nagłówek, który nie jest wersją — w cudzysłowie, jak podaje ją `ETag`, albo bez — kodem `400`. Edycja, która niczego nie zmienia — każde przesłane pole jest równe zapisanemu albo nie przesłano żadnego — dostaje w odpowiedzi szansę taką, jaka jest: wersja się nie zmienia, `ETag` również, a historia zmian nie dostaje wpisu. |
| `DELETE /api/v1/admin/crm/opportunities/:id` | `crm:configure` | Usunięcie szansy razem z jej powiązaniami i historią. |
| `POST /api/v1/admin/crm/opportunities/:id/transition` | `crm:write` | Przeniesienie szansy do innego statusu. |

## Edycja i usuwanie szansy

**Pole zmieniasz tam, gdzie je czytasz.** Nie ma przycisku **Edytuj** ani
formularza edycji: dla posiadacza uprawnienia `crm:write` każde pole, które
można zmienić, ma obok siebie przycisk z ołówkiem — widoczny zawsze, nie tylko
po najechaniu kursorem — który czytnik ekranu odczytuje jako *Edytuj:* i nazwę
pola. Jego naciśnięcie zamienia to jedno pole w kontrolkę edycji, z przyciskami
**Zapisz** i **Anuluj**:

| Pole | Gdzie | Jak |
| --- | --- | --- |
| **Tytuł** | Obok nagłówka strony. | **Enter** zapisuje, **Escape** anuluje. |
| **Opis** | Własna sekcja na karcie *Przegląd*. | Edytor formatowania (zob. *Tekst sformatowany*); zapisuje **Ctrl+Enter** (**Cmd+Enter** na Macu) albo **Zapisz**. |
| **Planowana data zamknięcia** | Panel informacji. | Data. |
| **Osoba kontaktowa** | Panel informacji. | Proponowane są tylko osoby z organizacji szansy. |
| **Handlowiec** | Panel informacji. | Wybranie osoby jeszcze jej nie przypisuje: przypisuje **Zapisz**. Wyczyszczony wybór zdejmuje przypisanie. |
| **Kanał sprzedaży** | Panel informacji. | |
| **Wartość** — kwota | Panel informacji. | Tylko gdy wartość jest **wpisana ręcznie**. Wartość wyliczana nie ma ołówka: najpierw trzeba przełączyć sposób jej ustalania. |

Etykiety i sposób ustalania wartości już wcześniej zmieniało się na miejscu
i tak zostaje. Organizacji, waluty, źródła, numeru ani dat rekordu nie
można zmienić i nie mają ołówka. Pola niestandardowe mają nadal własną sekcję
i własny przycisk **Zapisz pola niestandardowe** (zob. *Pola niestandardowe*).

**Zapis wysyła to jedno pole i nic więcej**, razem z wersją szansy, którą
miałeś przed sobą (`If-Match`). Co dalej:

- **Zapisano** — pole pokazuje nową wartość, a krótki komunikat to potwierdza.
- **Ktoś zapisał wcześniej** — inna osoba albo zmiana statusu wykonana w
  międzyczasie przez Ciebie (`409 VERSION_CONFLICT`). Nic nie jest nadpisywane:
  ekran pokazuje szansę w obecnym stanie, komunikat mówi, że w międzyczasie
  została zmieniona, a **to, co wpisałeś, zostaje w polu**. Sprawdź nowszą
  wersję i naciśnij **Zapisz** jeszcze raz, aby zapisać swoją wartość na niej —
  albo **Anuluj**, aby ją porzucić.
- **Odmowa z innego powodu** — na przykład pusty tytuł — pole pokazuje
  komunikat serwera i zachowuje to, co wpisałeś.

Zmiana statusu może mieć **powód**: naciśnij **Dodaj powód** pod zmianami,
wpisz go, a potem naciśnij status. Powód jest opcjonalny, zostaje zapisany
razem ze zmianą, a po zmianie pole znów się zwija.

**Usuń**, w nagłówku ekranu, jest dla posiadacza uprawnienia `crm:configure`.
Najpierw pyta o potwierdzenie, a następnie usuwa szansę razem z historią
statusów i powiązaniami; same powiązane zamówienia pozostają bez zmian.

## Tablica

Widok **Tablica** ekranu **CRM → Szanse sprzedażowe** — przełącznik **Lista /
Tablica** w nagłówku strony — pokazuje szanse, które możesz zobaczyć, jako karty — po
jednej kolumnie dla każdego statusu, w kolejności przepływu. Nagłówek kolumny
podaje liczbę szans w tym statusie i ich wartość, osobną sumę dla każdej
waluty; karta pokazuje tytuł szansy oraz pola wybrane dla karty — dopóki nikt
ich nie zmieni: numer, organizację, wartość, osobę, do której jest przypisana,
oraz etykiety (zob. *Co pokazuje karta* poniżej). Tytuł na karcie otwiera
szansę.

Kartę można przenieść do innego statusu na dwa sposoby i oba robią dokładnie
to samo, co pasek etapów na ekranie szansy — łącznie z powiązanymi
zamówieniami:

- **Przeciągnij ją** do innej kolumny: myszą; na ekranie dotykowym — po
  krótkim przytrzymaniu karty; albo klawiaturą — ustaw fokus na uchwycie przy
  lewej krawędzi karty, naciśnij spację lub Enter, aby ją podnieść, strzałki w
  lewo i w prawo, aby wybrać kolumnę, spację lub Enter, aby ją upuścić, oraz
  Escape, aby anulować. Gdy karta jest podniesiona, kolumny, do których
  przepływ nie pozwala jej przenieść, są przygaszone i oznaczone, a upuszczenie
  na taką kolumnę niczego nie zmienia.
- **Użyj menu „Przenieś do…” na karcie**, które zawiera dokładnie te statusy,
  na które przepływ pozwala z bieżącego statusu karty. Nie wymaga ono żadnego
  przeciągania.

Karta przenosi się od razu. Jeśli zmiana zostanie odrzucona — przepływ już na
nią nie pozwala, zablokowała ją reguła biznesowa albo ktoś przeniósł szansę
wcześniej — karta wraca do swojej kolumny, a przyczyna pojawia się nad tablicą.
Jeśli zmiana się powiedzie, ale powiązane zamówienie nie mogło za nią podążyć,
szansa pozostaje przeniesiona: karta zostaje oznaczona, a powiadomienie nad
tablicą wymienia każde takie zamówienie z przyczyną i prowadzi do szansy, gdzie
zmianę można ponowić albo pominąć.

Pole wyszukiwania oraz filtry organizacji, handlowca, etykiet, kanału sprzedaży
i daty utworzenia są takie same jak na liście i zawężają każdą kolumnę — jej
karty, liczbę i sumy. Kolumna, która zawiera więcej szans, niż pokazuje, podaje
ich liczbę i ma przycisk **Pokaż więcej**.

Tablica nigdy nie jest wyższa niż okno: kolumna z wieloma kartami przewija się
osobno, pod nagłówkiem, który zostaje na miejscu, więc pozostałe kolumny są
cały czas pod ręką. Przepływ, który ma więcej statusów, niż mieści się obok
siebie, przewija się w poziomie — paskiem przewijania pod tablicą, gestem
przesunięcia albo strzałkami, gdy fokus jest na samej tablicy.

Administrator, który może tylko przeglądać, widzi tablicę bez uchwytów i bez
menu.

### Co pokazuje karta

Karta zawsze pokazuje tytuł szansy. To, co widać pod tytułem, wybierasz
samodzielnie: na ekranie **CRM → Konfiguracja** karta **Karta na
tablicy** zawiera listę pól widocznych na karcie, w kolejności, oraz pola,
które można dodać. Osoba, która może konfigurować CRM, trafia tam również z
tablicy, przyciskiem **Pola na karcie**.

- **Pola szansy sprzedażowej**: numer, organizacja, osoba kontaktowa,
  handlowiec, wartość, kanał sprzedaży, etykiety, planowana data zamknięcia,
  źródło (utworzona ręcznie, z zamówienia albo z zapytania ofertowego), daty
  utworzenia, ostatniej zmiany i zamknięcia oraz liczba powiązanych zamówień i
  powiązanych zapytań ofertowych — ta ostatnia tylko wtedy, gdy moduł Zapytań
  ofertowych jest włączony.
- **Pola niestandardowe**: każde pole zdefiniowane dla szans sprzedażowych na
  ekranie **Pola niestandardowe**. Zdefiniuj tam „Źródło pozyskania”, dodaj je
  tutaj — i jest na karcie.

Karta pokazuje **najwyżej sześć** pól poza tytułem, żeby dało się ją odczytać
jednym spojrzeniem; sekcja podaje, ile pól wybrano, i przestaje proponować
kolejne, gdy karta jest pełna. Przyciski **Przesuń wyżej** i **Przesuń niżej**
ustalają kolejność, a nic się nie zmienia, dopóki nie klikniesz **Zapisz**.
Wybór jest jeden dla całej platformy — każdy użytkownik widzi taką samą kartę.

Dopóki nikt tego nie zmieni, karta pokazuje to, co zawsze: numer i
organizację, wartość, handlowca i etykiety. Pole, dla którego szansa nie ma
wartości, nie pojawia się na karcie tej szansy, a długi tekst jest ucinany po
dwóch wierszach. Pole niestandardowe, które zostanie później usunięte, po
prostu znika z kart, z filtrów i z tej sekcji; niczego nie trzeba porządkować.

### Filtrowanie po tym, co pokazują karty

Tablica ma filtr dla każdego pola widocznego na kartach, odpowiedni do rodzaju
pola:

| Pole | Filtr |
| --- | --- |
| Niestandardowe pole tekstowe | tekst, który zawiera |
| Liczba albo kwota — wartość, niestandardowa liczba, liczby powiązanych dokumentów | wartość najmniejsza i największa |
| Data — planowana data zamknięcia, ostatnia zmiana, zamknięcie, niestandardowa data | od dnia, do dnia |
| Tak / nie | tak albo nie; „nie” obejmuje też szanse, w których pola nigdy nie ustawiono |
| Jedna z listy, kilka z listy, źródło | jedna lub więcej opcji; szansa pasuje, gdy ma dowolną z nich |
| Osoba kontaktowa | jedna osoba, po wybraniu organizacji — dla użytkowników, którzy mogą edytować szanse |

Filtry organizacji, handlowca, etykiet, kanału sprzedaży i daty utworzenia są
dostępne zawsze, niezależnie od tego, co pokazuje karta, a pole wyszukiwania
znajduje szansę po numerze. Filtry się łączą:
pokazywane, liczone i sumowane są tylko szanse spełniające wszystkie naraz.
Filtr wartości porównuje kwotę niezależnie od waluty.

**Filtry są zapisane w adresie strony.** Odśwież stronę, dodaj ją do zakładek
albo wyślij link współpracownikowi — zostaną zastosowane te same filtry. Lista
i tablica mają wspólny adres: wyszukiwanie, organizacja, handlowiec, etykiety,
kanał sprzedaży i daty utworzenia ustawione w jednym widoku obowiązują w drugim
po przełączeniu, a filtr, który ma tylko jeden widok, czeka na niego. Przycisk
**Wyczyść wszystkie filtry** usuwa filtry obu widoków. Link zapisany przed
zmianą karty nadal się otwiera: filtr po polu, którego nie ma już na karcie,
jest pomijany.

### Filtry pól niestandardowych na liście

**Lista szans sprzedażowych** nie kieruje się kartą. Oferuje filtr dla każdego pola
niestandardowego szansy z włączoną opcją **Używaj jako filtra listy** (ustawianą na ekranie **Pola
niestandardowe**), niezależnie od tego, czy karta pokazuje to pole, obok pozostałych filtrów.
Filtry działają jak filtry tablicy dla pól tego samego rodzaju, z tą różnicą, że szansa bez
wartości nigdy nie pasuje — także do *Nie*. Są zapisane w adresie strony, a ich zmiana wraca do
pierwszej strony listy. Panel pokazuje pierwsze trzy; pozostałe kryją się pod **Więcej filtrów (n)**,
a ukryte pole z aktywnym filtrem jest zawsze widoczne.

Te dwie reguły są niezależne: pole może być filtrem tablicy, bo pokazuje je karta, a nie być
filtrem listy — albo odwrotnie. **Pole karty, które nie jest filtrem listy, nie filtruje listy**:
link, który filtrował nim listę, dostaje błąd z nazwą pola i przyciskiem **Usuń ten filtr**, dopóki
opcja nie zostanie włączona. Tablica — łącznie z *Pokaż więcej* — działa bez zmian.

### Zapisane widoki

Pasek narzędzi **CRM → Szanse sprzedażowe** ma listę wyboru **Zapisane widoki** z przyciskami
**Zapisz widok** i **Usuń widok** obok — tak samo na liście i na tablicy. Działają jak na listach
zamówień, zapytań ofertowych i zadań:

- **Jeden widok dla obu.** Widok zapamiętuje wszystkie filtry strony — filtry listy (stan, status,
  filtry pól niestandardowych), filtry tablicy (filtry pól karty) i te, które obie mają wspólne —
  oraz sortowanie listy. Nie zapamiętuje, czy byłeś na liście, czy na tablicy: wybór widoku
  zastępuje wszystkie filtry i sortowanie i zostawia cię tam, gdzie jesteś, więc widok zapisany na
  liście otwiera na tablicy te same szanse.
- **Widok nigdy nie poszerza tego, co widzisz.** Przechowuje wartości filtrów, nigdy wyniki; strona
  jest potem odczytywana z *twoimi* uprawnieniami i organizacjami. *Ja* jako handlowiec oznacza
  tego, kto stosuje widok.
- **Prywatny albo udostępniony.** Okno **Zapisz widok** pyta o nazwę (najwyżej 160 znaków) i o to,
  czy udostępnić widok każdemu administratorowi, który może otworzyć stronę; udostępniony widok ma
  po nazwie dopisek **(udostępniony)**. Nie możesz mieć dwóch widoków, których nazwy różnią się
  tylko wielkością liter albo spacjami na początku i końcu.
- **Usuwanie.** **Usuń widok** jest dostępne dla twoich własnych widoków; cudzy udostępniony widok
  może usunąć tylko administrator, który ma dostęp do każdej organizacji.

### Dla integratorów

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/board` | `crm:read` | Po jednej kolumnie dla każdego statusu, w kolejności przepływu: status, `count`, `valueTotals` dla każdej waluty, pierwsze `perColumn` szans (domyślnie 50, najwyżej 200) oraz `hasMore`; a także `cardFields` — pola widoczne na karcie, w kolejności. Przyjmuje filtry listy z wyjątkiem `statusCode` i `state` — także filtr handlowca i filtr etykiet, w tym samym znaczeniu — oraz `fieldFilters`. |
| `GET /api/v1/admin/crm/board/card-fields` | `crm:read` | `fields`: pola widoczne na karcie, w kolejności. `available`: wszystkie pola, które można wybrać. `maxFields`: 6. |
| `PUT /api/v1/admin/crm/board/card-fields` | `crm:configure` | Treść `{ "fields": ["builtin:organization", "custom:lead_source"] }` — odwołania do pól, w kolejności. W odpowiedzi konfiguracja po zmianie. `422` dla odwołania, które nie wskazuje żadnego pola. |
| `GET`, `POST /api/v1/admin/crm/opportunities/list-views`; `PATCH`, `DELETE …/list-views/:id` | `crm:read` | Zapisane widoki strony: twoje własne i każdy udostępniony. Widok to `{ name, shared, filters, sort }`; `filters` zawiera parametry adresu strony. `409` `CRM_SAVED_VIEW_NAME_TAKEN` dla nazwy, której już używasz. |

Przeniesienie karty to `POST /api/v1/admin/crm/opportunities/:id/transition`;
tablica nie ma do tego własnej operacji zapisu. Kolejne karty kolumny pochodzą
z punktu końcowego listy, zawężonego do tego statusu.

Pole wskazuje się odwołaniem: `builtin:<klucz>` dla pola szansy (`number`,
`organization`, `contact`, `assignee`, `value`, `salesChannel`, `tags`,
`expectedCloseDate`, `source`, `createdAt`, `updatedAt`, `closedAt`,
`linkedOrders`, `linkedQuoteRequests`) oraz `custom:<klucz pola>` dla pola
niestandardowego.

Każda karta tablicy zawiera `cardValues`: obiekt o kluczach będących
odwołaniami, z wartością każdego wybranego pola, które nie jest już składową
karty — imię i nazwisko osoby kontaktowej, nazwa kanału sprzedaży, źródło,
liczby powiązanych dokumentów i wartości niestandardowe — i żadnego pola,
którego nie wybrano. Punkt końcowy listy zwraca tę samą składową, gdy zostanie
wywołany z `cardValues=true`.

`fieldFilters`, na tablicy i na liście, to zakodowany w adresie obiekt JSON o
kluczach będących odwołaniami: `{"custom:lead_source":{"in":["referral"]},"builtin:value":{"min":"1000"}}`.
Operatory to `contains` (tekst), `min` / `max` (liczby i kwoty, jako napisy
dziesiętne), `from` / `to` (daty, `YYYY-MM-DD`, oba dni włącznie), `is` (tak /
nie) oraz `in` (opcje oraz identyfikator konta klienta osoby kontaktowej).
Parametr, który nie jest poprawnym obiektem JSON tej postaci, kończy się
odpowiedzią `400`.

To, które odwołania się liczą, zależy od żądania:

- **Tablica** oraz **lista z `cardValues=true`** (kolumna tablicy kontynuowana przez *Pokaż
  więcej*): odwołanie do pola, którego nie ma na karcie, jest pomijane.
- **Lista w pozostałych przypadkach**: odwołanie `custom:` filtruje, gdy opcja filtra listy pola
  jest włączona, niezależnie od tego, czy karta pokazuje pole, a gdy nie jest — kończy się
  odpowiedzią `400` `CUSTOM_FIELD_FILTER_UNAVAILABLE` (klucz w `details.key`); odwołania `builtin:`
  zachowują regułę karty. Dostępne pola zwraca
  `GET /api/v1/admin/crm/opportunities/custom-field-filters` (`crm:read`). Odwrócony zakres (`min` większe niż `max`, `from` późniejsze niż `to`) lub operator niepasujący do typu pola daje `400` `VALIDATION_FAILED`.

`cardValues` wybiera regułę, nigdy zakres widoczności: obie działają w obrębie szans, które możesz
zobaczyć.

## Wiązanie zamówień

Istniejące zamówienie można powiązać z szansą. Zamówienie musi należeć do
organizacji szansy, a jedno zamówienie należy do **co najwyżej jednej**
szansy — próba powiązania zamówienia już powiązanego jest odrzucana ze
wskazaniem szansy, do której ono należy.

Ręczne powiązanie zamówienia nie przenosi żadnej wartości pola niestandardowego
w żadną stronę — przenosi je tylko zamówienie złożone z powiązanego zapytania
ofertowego albo utworzone z poziomu szansy (zob. *Pola niestandardowe*).

Każde powiązanie ma przełącznik **podążaj za statusem szansy**, domyślnie
włączony. Wyłącz go dla zamówienia, które ma pozostać powiązane — dla
informacji albo ze względu na jego wartość — ale nie ma być przenoszone.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `POST /api/v1/admin/crm/opportunities/:id/links` | `crm:write` i `orders:read` | Powiązanie zamówienia. |
| `PATCH /api/v1/admin/crm/opportunities/:id/links/:linkId` | `crm:write` i `orders:read` | Włączenie lub wyłączenie podążania za statusem. |
| `DELETE /api/v1/admin/crm/opportunities/:id/links/:linkId` | `crm:write` | Usunięcie powiązania. |

**Zamówienie pokazuje moduł Zamówienia.** Powiązanie zamówienia i decyzja, czy
ma ono podążać za szansą, wymagają `orders:read` oprócz `crm:write` — bez niego
odpowiedzią jest `403`; usunięcie powiązania wymaga tylko `crm:write`. Osoba,
która czyta szansę bez `orders:read`, widzi, że zamówienie jest powiązane, i
nic poza tym — jest ono na liście jako **niedostępne**, bez numeru, statusu i
kwoty, a odrzucona zmiana statusu zamówienia jest pokazywana bez jego numeru.
Admin UI pokazuje wybór zamówienia i przełącznik podążania osobie, która ma oba
uprawnienia, a pozostałym mówi, czego brakuje.

Numer powiązanego zamówienia otwiera ekran zamówienia, którego przycisk
**Wstecz** prowadzi z powrotem do tej szansy (zob. *Powrót do szansy* w sekcji
*Ekran szansy sprzedażowej*).

Przeniesienie szansy przenosi podążające za nią zamówienia **bez względu na
to, kto ją przenosi**: o tym, jakiego statusu zamówienia wymaga dane przejście,
zdecydowała osoba z uprawnieniem `crm:configure`, więc przenoszący szansę nie
potrzebuje `orders:write`.

## Zamówienia podążające za szansą

**Mapowanie** mówi: gdy szansa wchodzi w *ten* status, poproś jej powiązane
zamówienia o przejście w *tamten* status zamówienia. Jeden status szansy
mapuje się na co najwyżej jeden status zamówienia, a status bez mapowania
nikogo o nic nie prosi.

Gdy szansa się przesuwa, każde powiązane zamówienie, które za nią podąża,
jest proszone osobno. Prośba przechodzi przez własne reguły przepływu
zamówień — przejścia skonfigurowane dla zamówień i wszystko inne, co może
odrzucić zmianę zamówienia — dokładnie tak, jakby administrator zmienił
zamówienie ręcznie. Niczego się nie wymusza.

**Przesunięcie szansy pozostaje w mocy bez względu na odpowiedź zamówień.**
Odmowa nie jest błędem: szansa została przesunięta, a obok podany jest los
każdego zamówienia.

| Wynik | Co stało się z zamówieniem |
| --- | --- |
| `applied` | Przeszło do zmapowanego statusu. |
| `already_there` | Było już w zmapowanym statusie; nic się nie zmieniło. |
| `not_permitted` | Przepływ zamówień nie ma przejścia z bieżącego statusu zamówienia do zmapowanego — albo zamówienie jest w statusie końcowym. |
| `vetoed` | Coś, co obserwuje zmiany zamówień, odrzuciło tę zmianę; podany jest powód. |
| `unknown_status` | Mapowanie wskazuje status zamówienia, który już nie istnieje. Popraw mapowanie. |
| `not_found` | Powiązane zamówienie już nie istnieje. |
| `failed` | Prośba nie została dokończona. Podany jest powód i można ją ponowić. |

Każdy wynik poza dwoma pierwszymi pozostaje przy szansie jako **nierozwiązany**,
dopóki ktoś się nim nie zajmie:

- **Ponów** prosi zamówienie jeszcze raz — po poprawieniu mapowania albo gdy
  zamówienie przeszło do statusu, z którego zmapowany jest osiągalny.
  Zamówienie jest proszone o to, na co status szansy mapuje się *teraz*.
- **Pomiń** przyjmuje odmowę do wiadomości i zostawia zamówienie tam, gdzie
  jest.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `POST /api/v1/admin/crm/opportunities/:id/propagations/:propagationId/retry` | `crm:write` | Ponowna prośba do zamówienia. |
| `POST /api/v1/admin/crm/opportunities/:id/propagations/:propagationId/dismiss` | `crm:write` | Przyjęcie odmowy do wiadomości. |

## Zamówienie, które przesuwa swoją szansę

Mapowanie działa też w drugą stronę: gdy powiązane zamówienie osiągnie *ten*
status zamówienia, szansa sprzedażowa przechodzi do *tamtego* statusu. Jeden
status zamówienia mapuje się na najwyżej jeden status szansy; kilka statusów
zamówienia może prowadzić do tego samego.

Nie ma znaczenia, kto zmienił zamówienie — administrator, zaksięgowana
płatność czy nadana przesyłka. Szansa podąża za nim przez własny przepływ:
przejście musi istnieć, wszystko, co zarejestrowano, aby je odrzucać, może je
odrzucić, a wszystko, co nasłuchuje zmiany statusu szansy, usłyszy także tę.
Zmiana jest zapisywana jako spowodowana przez zamówienie i wskazuje je; żaden
administrator nie jest zapisywany jako jej autor.

| Sytuacja | Co się dzieje |
| --- | --- |
| Zamówienie nie podąża za szansą (podążanie za statusem jest wyłączone) albo nie jest powiązane z żadną | Nic. |
| Szansa jest już zamknięta — wygrana albo przegrana | Nic. **Mapowanie nigdy nie otwiera ponownie zamkniętej szansy.** |
| Przepływ nie ma przejścia ze statusu szansy do statusu z mapowania albo coś je odrzuciło | Szansa zostaje tam, gdzie była, a pominięta zmiana jest na niej zapisywana razem z powodem. |
| Mapowanie jest oznaczone *tylko gdy każde powiązane zamówienie tam jest* | Szansa czeka, aż każde powiązane zamówienie, które za nią podąża, znajdzie się w statusie zamówienia zmapowanym na ten sam status szansy. |

**Mapowania w obu kierunkach nie tworzą pętli.** Zmiana przechodzi jeden krok
i się zatrzymuje:

- gdy szansa zmienia status, a jej zamówienia za nią podążają, zmiany tych
  zamówień są rozpoznawane jako własne zmiany szansy i nie przesuwają jej
  ponownie;
- gdy zamówienie przesuwa swoją szansę, żadne inne zamówienie tej szansy nie
  jest proszone o podążanie.

Na karcie **Synchronizacja zamówień** ekranu **CRM → Konfiguracja** te mapowania to druga tabela, *Status szansy
dla każdego statusu zamówienia*: jeden wiersz dla każdego statusu zamówienia,
wybór statusu szansy, do którego on prowadzi, oraz pole wyboru **Dopiero gdy są
tam wszystkie powiązane zamówienia**. Pole jest zaznaczane automatycznie, gdy
wybrany status zamyka szansę — jedno dostarczone zamówienie z trzech nie
powinno wygrywać transakcji — a w pozostałych przypadkach zostaje puste; przed
zapisaniem można je zmienić w obie strony. Mapowanie, którego status zamówienia
został w międzyczasie usunięty z przepływu zamówień, zostaje w tabeli z
oznaczeniem *już nie istnieje*, dopóki w jego wierszu nie zostanie wybrane *Nie
zmieniaj szansy*. Przycisk **Zapisz mapowania** zapisuje obie tabele naraz.

W API mapowanie wysyła się na ten sam adres co mapowania w przód, z
`direction: "order_to_opportunity"` i opcjonalnie z `requireAllOrders`. Zbiór
jest zastępowany w całości, oba kierunki razem:

```json
{
  "mappings": [
    { "direction": "opportunity_to_order", "opportunityStatusCode": "won", "orderStatusCode": "completed" },
    { "direction": "order_to_opportunity", "orderStatusCode": "completed", "opportunityStatusCode": "won", "requireAllOrders": true }
  ]
}
```

`GET /api/v1/admin/crm/workflow` podaje `orderStatusKnown` dla każdego
mapowania. Wartość zmienia się na `false`, gdy moduł Zamówień odpowie, że taki
status zamówienia nie istnieje, i wraca do `true`, gdy zamówienie następnym
razem go przyjmie; mapowanie, którego nikt jeszcze nie użył, ma `true`.

Gdy moduł jest wyłączony, zmiana statusu zamówienia niczego nie przesuwa i nie
jest później nadrabiana.

## Kto prowadzi szansę

Każda szansa sprzedażowa ma najwyżej jedną **osobę przypisaną** — tę, która nad
nią pracuje. Przypisany może zostać każdy aktywny administrator, który ma
dostęp do organizacji szansy.

Gdy szansa jest tworzona bez wskazania, kto ją prowadzi, osoba przypisana jest
wybierana spośród handlowców przypisanych do organizacji tej szansy:

1. osoba tworząca szansę, jeśli jest jednym z nich;
2. w przeciwnym razie handlowiec przypisany do organizacji najdłużej;
3. w przeciwnym razie nikt — szansa powstaje jako nieprzypisana.

Handlowiec, którego konto zostało dezaktywowane, jest pomijany. Żądanie, które
wskazuje osobę przypisaną albo wprost mówi, że jej nie ma, jest wykonywane
dosłownie i reguła nie ma zastosowania.

Handlowców przypisuje się do organizacji na ekranie samej organizacji, na
karcie handlowców — ta lista należy do modułu Organizacje, a opisana wyżej
reguła tylko ją odczytuje.

**Przypisanie nie decyduje o tym, kto widzi szansę.** Handlowiec ograniczony do
wybranych organizacji widzi każdą szansę organizacji, do których ma dostęp, niezależnie od tego,
kto ją prowadzi — i nie widzi szansy innej organizacji, nawet jeśli jest do
niego przypisana.

W Admin UI:

- **W formularzu nowej szansy** pole *Handlowiec* jest opcjonalne. Jeśli
  zostanie puste, wybiera opisana wyżej reguła; jeśli wskażesz osobę, szansa
  jest jej.
- **Na ekranie szansy** pole *Handlowiec* — w panelu informacji po prawej —
  pokazuje, kto ją prowadzi.
  Posiadacz uprawnienia `crm:write` zmienia to w tym samym miejscu ołówkiem,
  jak każdą inną informację: wybierz osobę albo wyczyść pole, aby zostawić
  szansę nieprzypisaną, i naciśnij **Zapisz**. Odmowa — osoba została
  w międzyczasie dezaktywowana — pojawia się pod polem, które zachowuje wybór.
- **Na liście** jest kolumna *Handlowiec*, a lista i tablica mają filtr
  *Handlowiec*: **Dowolny**, **Moje**, **Nieprzypisane** albo **Wybrana
  osoba…** — ta ostatnia opcja dodaje pole wyboru osoby.
- Handlowiec, którego konto zostało w międzyczasie dezaktywowane, jest
  oznaczony jako **nieaktywny** wszędzie, gdzie pojawia się jego imię i
  nazwisko: na liście, na kartach tablicy i na ekranie szansy. Szansa pozostaje
  jego, dopóki ktoś jej nie przypisze komuś innemu.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `POST /api/v1/admin/crm/opportunities/:id/assign` | `crm:write` | Przypisanie, zmiana przypisania albo — z `{ "adminUserId": null }` — jego zdjęcie. Odpowiedzią jest szansa. |
| `GET /api/v1/admin/crm/opportunities?assignedAdminUserId=…` | `crm:read` | `me` — szanse wywołującego, `unassigned` — nieprzypisane, albo identyfikator administratora. |

Osoby, która nie jest aktywnym administratorem albo nie ma dostępu do
organizacji szansy, nie można przypisać: żądanie jest odrzucane z kodem
`CRM_ASSIGNEE_INVALID`. Edycja szansy również może
zmienić osobę przypisaną — na tej samej zasadzie.

Osoba dowiaduje się, że szansa została jej przypisana — z dzwonka powiadomień
w Admin UI, z odnośnikiem do szansy. Wpis nazywa szansę jej numerem, nigdy
tytułem, i nie powstaje dla osoby, która nie ma już dostępu do organizacji
szansy. To samo dotyczy szansy utworzonej automatycznie. Nikt nie jest
powiadamiany o tym, że sam wziął szansę. Dzwonek należy do modułu
**Powiadomienia administratora**: gdy ten moduł jest wyłączony, przypisywanie
działa dokładnie tak samo, a nikt nie dostaje powiadomienia. **Wpis jest
wyświetlany w języku czytającego**, po angielsku albo po polsku — ten sam wpis
brzmi inaczej dla dwóch osób, które używają różnych języków. Moduł zapisuje
zdanie po angielsku obok zdania tłumaczonego, więc wpis pozostaje czytelny, po
angielsku, także wtedy, gdy moduł CRM jest wyłączony.

Każde przypisanie trafia do historii zmian szansy, a inne moduły mogą na nie
reagować: `crm.opportunity.assigned.v1` niesie nową i poprzednią osobę
przypisaną.

## Etykiety

**Etykieta** to krótkie oznaczenie z kolorem — *Klient kluczowy*, *Przetarg*,
*Odnowienie* — które szansa sprzedażowa może nosić, w dowolnej liczbie. Lista
etykiet jest jedna dla całej platformy.

- Nazwy etykiet są unikalne bez względu na wielkość liter: *Przetarg*
  i *PRZETARG* to ta sama nazwa, a druga zostanie odrzucona z kodem
  `CRM_TAG_NAME_TAKEN`.
- Zmiana nazwy albo koloru etykiety zmienia ją na każdej szansie, która ją
  nosi.
- Usunięcie etykiety zdejmuje ją z każdej szansy, która ją nosiła. Nic innego
  w tych szansach się nie zmienia.
- Listę szans można filtrować po etykietach. Kilka etykiet oznacza *wszystkie
  naraz*: szansa pojawia się na liście tylko wtedy, gdy nosi każdą ze
  wskazanych etykiet.
- Przy każdej etykiecie widać, ile szans ją nosi — liczone po szansach, które
  pytająca osoba może zobaczyć, a nie po całej platformie.

Zarządzanie listą etykiet jest konfiguracją i wymaga `crm:configure`.
Nadawanie etykiet szansie to codzienna praca i wymaga `crm:write`.

W Admin UI:

- **CRM → Konfiguracja → Etykiety** to lista etykiet z informacją, ile widocznych dla Ciebie
  szans ma każdą z nich. Przycisk **Dodaj etykietę** otwiera krótki formularz
  z nazwą i kolorem; ołówek zmienia nazwę lub kolor; kosz usuwa etykietę — po
  potwierdzeniu, które podaje, ile szans ją straci.
- **Na ekranie szansy** pole *Etykiety* — w panelu informacji po prawej —
  pokazuje jej etykiety. Posiadacz
  uprawnienia `crm:write` zaznacza je i odznacza na liście poniżej; każda
  zmiana jest zapisywana od razu.
- **W formularzu nowej szansy** pole *Etykiety* pozwala nadać je od początku.
- **Na liście i na tablicy** filtr *Etykiety (wszystkie naraz)* zawęża widok do
  szans, które mają każdą zaznaczoną etykietę. Lista pokazuje etykiety szansy
  pod jej tytułem, a tablica — na karcie.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/tags` | `crm:read` | Lista etykiet według nazwy, każda z `usageCount`. |
| `POST /api/v1/admin/crm/tags` | `crm:configure` | Utworzenie etykiety: `{ "name", "color"? }`. |
| `PATCH /api/v1/admin/crm/tags/:id` | `crm:configure` | Zmiana nazwy albo koloru. |
| `DELETE /api/v1/admin/crm/tags/:id` | `crm:configure` | Usunięcie etykiety i zdjęcie jej z każdej szansy. |
| `PUT /api/v1/admin/crm/opportunities/:id/tags` | `crm:write` | Zastąpienie etykiet szansy: `{ "tagIds": [...] }`. Odpowiedzią jest szansa. |
| `GET /api/v1/admin/crm/opportunities?tagId=…&tagId=…` | `crm:read` | Szanse noszące każdą ze wskazanych etykiet. |

Tworzenie i edycja szansy również mogą ustawić jej etykiety, przez `tagIds`.
Etykieta, która nie istnieje, jest odrzucana i nic się nie zmienia.

## Notatki i wiadomości wewnętrzne

Osoby pracujące nad szansą sprzedażową piszą w niej na dwa sposoby.

**Notatka** to coś do zapamiętania — co powiedział klient, co ustalono, co
zrobić dalej. Autor notatki może ją edytować albo usunąć; nikt inny nie może,
bez względu na uprawnienia. Przy edytowanej notatce widać, że była edytowana.
Usunięta notatka znika z listy. Historia zmian szansy odnotowuje, że notatka
została napisana, zmieniona albo usunięta, przez kogo i jak była długa —
nigdy jej treść.

**Wiadomość** jest częścią rozmowy między osobami pracującymi nad szansą.
Wiadomości są wyświetlane w kolejności wysłania, a **wiadomości nie można
zmienić ani usunąć po wysłaniu** — nie może tego zrobić ani autor, ani nikt
inny: próba jest odrzucana z kodem `CRM_MESSAGE_IMMUTABLE`. O wiadomości
dowiadują się osoba przypisana do szansy i wszyscy, którzy już napisali w tej
rozmowie — poza nadawcą — z dzwonka powiadomień w Admin UI, z odnośnikiem do
szansy. Wpis nazywa szansę jej numerem i nie zawiera niczego z treści
wiadomości, a nie powstaje dla osoby, która nie ma już dostępu do organizacji
szansy. **Nikt inny nie jest powiadamiany, chyba że wiadomość o nim
wspomina** (zob. *Wspominanie osoby, dokumentu albo produktu przez @*):
pierwsza wiadomość w szansie, która nie ma przypisanej osoby i nie wspomina
nikogo, nie powiadamia nikogo. Wpis jest wyświetlany w języku czytającego,
tak jak wpis o przypisaniu. Gdy moduł **Powiadomienia administratora** jest
wyłączony, wiadomość jest zapisywana tak samo, a nikt nie dostaje powiadomienia.

**Jedno i drugie jest tekstem sformatowanym.** Notatkę i wiadomość pisze się w
tym samym edytorze co opis — pogrubienie, kursywa, przekreślenie, listy i
odnośniki — i mogą one wspominać osobę, zamówienie, zapytanie ofertowe, zadanie
albo produkt (zob. *Tekst sformatowany* oraz *Wspominanie osoby, dokumentu albo
produktu przez @*).
Notatka albo wiadomość mieści do 10 000 znaków.

**Jedno i drugie jest wewnętrzne.** Ani notatka, ani wiadomość nie ma
ustawienia, które pokazałoby ją klientowi, i nic, co klient może otworzyć —
zamówienie, zapytanie ofertowe, jego konto — ich nie zawiera.

W Admin UI szansa ma kartę **Notatki** i kartę **Wiadomości**. Każda pokazuje
wpisy od najstarszego, z autorem i datą, a posiadaczowi uprawnienia `crm:write`
— także pole pod listą, w którym pisze się następny wpis.

- Na karcie **Notatki** przy własnych notatkach są przyciski **Edytuj** i
  **Usuń**; przy notatkach innych osób ich nie ma. Zmieniona notatka jest
  oznaczona jako *edytowano*. Usunięcie wymaga potwierdzenia.
- Na karcie **Wiadomości** niczego nie można edytować ani usunąć, o czym karta
  informuje nad rozmową.

**Nieprzeczytane wiadomości.** Karta *Wiadomości* pokazuje, ilu wiadomości
szansy jeszcze nie przeczytałeś, a otwarcie karty oznacza ich przeczytanie:
liczba znika, gdy tylko rozmowa pojawi się na ekranie. Licznik jest wyłącznie
twój — to, że rozmowę przeczytał ktoś inny, niczego u ciebie nie zmienia — i
działa tak samo dla osoby, która może czytać szanse, ale nie może w nich pisać.
Wiadomość, którą napisałeś sam, nigdy nie jest nieprzeczytana. Wiadomość, która
nadejdzie po otwarciu karty, znów jest nieprzeczytana i pokaże się przy
następnym wczytaniu szansy. Czytanie nie zostawia śladu w szansie: w historii
zmian nic się nie pojawia.

Po aktualizacji modułu do wydania, które wprowadza licznik, nikt nie zastaje
dotychczasowych rozmów jako nieprzeczytanych: dla szansy, której od tego czasu
nie otwierałeś, liczą się tylko wiadomości napisane po aktualizacji.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/opportunities/:id/comments?kind=note` | `crm:read` | Notatki szansy, od najstarszej. `kind=message` — rozmowa. Parametr `kind` jest wymagany. |
| `POST /api/v1/admin/crm/opportunities/:id/comments` | `crm:write` | Dodanie: `{ "kind": "note" \| "message", "body", "customFieldValues"? }` — wartości tylko dla notatki. |
| `PATCH /api/v1/admin/crm/opportunities/:id/comments/:commentId` | `crm:write` | Edycja notatki: `{ "body", "customFieldValues"? }`, wartości scalane klucz po kluczu. Tylko autor. |
| `DELETE /api/v1/admin/crm/opportunities/:id/comments/:commentId` | `crm:write` | Usunięcie notatki. Tylko autor. |
| `POST /api/v1/admin/crm/opportunities/:id/messages/read` | `crm:read` | Informacja, że przeczytałeś rozmowę aż do wskazanej wiadomości: `{ "throughMessageId" }`. Odpowiedź: `{ "unreadMessageCount" }` — ile wiadomości pozostaje dla ciebie nieprzeczytanych. |

Edycja albo usunięcie cudzej notatki kończy się odpowiedzią 403; próba zrobienia
tego z wiadomością — odpowiedzią 409 `CRM_MESSAGE_IMMUTABLE`, niezależnie od
tego, kto pyta.

`GET /api/v1/admin/crm/opportunities/:id` zawiera pola `noteCount`,
`attachmentCount` i `unreadMessageCount`. Ostatnie jest liczone dla
administratora, który pyta: dwóch administratorów czytających tę samą szansę
dostaje dwie liczby. Oznaczenie wiadomości jako przeczytanych przesuwa wyłącznie
twój własny znacznik i nigdy wstecz; `throughMessageId` musi wskazywać
wiadomość tej szansy, w przeciwnym razie odpowiedzią jest 404. To, jak daleko
przeczytał każdy administrator, jest przechowywane w tabeli
`crm_opportunity_message_reads` — jeden wiersz na administratora i szansę — i
znika razem z szansą, gdy zostanie ona usunięta. Tabela
`crm_message_read_baselines` przechowuje jedną chwilę, od której w ogóle liczone
są nieprzeczytane wiadomości: wiadomość jest nieprzeczytana, gdy jest nowsza
zarówno od tej chwili, jak i od twojego znacznika, więc znacznik starszy od tej
chwili nie sprawia, że cokolwiek znów staje się nieprzeczytane. Liczone są
wyłącznie wiadomości, które pokazuje karta *Wiadomości*.

### Pola niestandardowe notatki

Operator dodaje do notatek własne pola — na przykład **Typ** z wyborem
*telefon*, *spotkanie* i *e-mail* — na ekranie **Pola niestandardowe**
(`/custom-fields`), gdzie *Notatka szansy sprzedażowej* jest jednym z typów
rekordów. Każde pole ma typ (tekst, liczba, tak/nie, data, jeden wybór albo
kilka) i może być wymagane. Nie trzeba niczego programować.

- Pola są pod treścią, gdy piszesz notatkę, i w formularzu notatki, gdy
  edytujesz własną. Każda notatka pokazuje swoje wartości w jednym wierszu pod
  treścią. Pola są oferowane, a ich wartości pokazywane, administratorowi,
  który może też przeglądać pola niestandardowe (`custom_fields:read`).
- Wartość niezgodna z polem — puste pole wymagane, liczba, która nie jest
  liczbą, wybór spoza listy — jest odrzucana, a pole zostaje wskazane; notatka
  nie jest zapisywana. Pole wymagane jest wymagane przy każdej nowej notatce,
  także napisanej przez API albo przez integrację.
- Edycja notatki zmienia tylko te pola, które zmieniłeś; pozostałe zachowują
  swoje wartości.
- **Wiadomość** nie ma pól: wiadomość wysłana z wartościami jest odrzucana.
- Historia zmian szansy podaje nazwy pól, które notatka otrzymała albo zmieniła,
  nigdy ich wartości — dziennik audytu platformy nie jest prowadzony osobno dla
  każdej organizacji.
- Gdy moduł CRM jest wyłączony, *Notatka szansy sprzedażowej* nie jest
  oferowana na ekranie pól niestandardowych; jej pola i wszystkie wartości są
  zachowane i wracają razem z modułem.

Dla programistów: typ encji to `opportunity_note`. Wartości to
`customFieldValues` w `POST` i `PATCH /api/v1/admin/crm/opportunities/:id/comments…`
oraz w każdym komentarzu zwracanym przez API administracyjne;
`opportunityCommandPort.addComment` przyjmuje je tak samo jak trasa, a
`opportunityReadPort.listNotes` zwraca je przy każdej notatce. Ponieważ notatka
jest hostem pól niestandardowych, zainstalowany moduł może też rozszerzyć
`crm.CrmOpportunityComment` tabelą poboczną.

## Załączniki

Brief, rysunek, podpisana oferta — do szansy sprzedażowej można dołączać pliki.

**Do dodania pliku wystarcza uprawnienie `crm:write`.** Plik trafia do
mechanizmu przesyłania samego CRM, który zapisuje go w **bibliotece mediów**
jako plik prywatny i w tym samym kroku dołącza do szansy. Żadne uprawnienie
biblioteki mediów nie jest potrzebne, więc handlowiec, który nie ma dostępu do
biblioteki mediów, nadal może dodać plik do szans, nad którymi pracuje.

Sam plik jest przechowywany w bibliotece mediów, a szansa przechowuje odnośnik
do niego. Wynikają z tego trzy rzeczy.

**O tym, jaki plik jest dopuszczalny, decyduje biblioteka mediów.** Dozwolone
typy plików i limit rozmiaru ustawione dla biblioteki mediów obowiązują
załącznik dokładnie tak, jak każdy inny przesyłany plik, a plik, którego
biblioteka nie przyjmie, jest odrzucany z jej własną odpowiedzią. Niezależnie
od tego załącznik może mieć najwyżej **25 MB**, bez względu na to, na co
pozwala biblioteka.

**Załącznik jest plikiem prywatnym.** Plik, który biblioteka mediów
przechowuje jako publiczny, ma adres, który może otworzyć każdy, dlatego plik
przesłany przez CRM jest zawsze zapisywany jako prywatny, a plik publiczny jest
odrzucany jako załącznik.

**Pliku, który jest załączony, nie można usunąć z biblioteki mediów.**
Biblioteka odmawia i wskazuje szansę po jej numerze. Najpierw trzeba usunąć
załącznik. Dotyczy to także czasu, gdy moduł CRM jest wyłączony — załączniki
nadal istnieją, a ochrona razem z nimi.

**Biblioteka mediów pokazuje załącznik tylko tym, którzy mogą czytać jego
szansę**: plik używany wyłącznie przez szanse organizacji spoza zasięgu
czyjegoś dostępu jest przed nim ukryty w bibliotece, tak jak przed każdym bez
`crm:read`, a opisana wyżej odmowa wskazuje szansę tylko tym, którzy mogą ją
zobaczyć.

Każdy, kto może czytać szansę, może pobrać jej załączniki; żadne uprawnienie
biblioteki mediów nie jest potrzebne. Każdy załącznik na liście ma odnośnik do
pobrania ważny przez kilka minut — aby dostać świeży, wystarczy ponownie
odczytać listę. Odnośnik pobiera plik; plik nigdy nie jest otwierany jako
strona.

**Plik, który przeglądarka by uruchomiła, nie jest przyjmowany jako
załącznik**: HTML, SVG, XML i JavaScript — rozpoznawane po nazwie pliku i po
jego typie; wystarczy jedno z nich. Przesłanie pliku i załączenie po `assetId`
odpowiadają wtedy `415 ASSET_UPLOAD_TYPE_NOT_ALLOWED` i nic nie jest
zapisywane.

W Admin UI szansa ma kartę **Załączniki**: listę plików z nazwą, rozmiarem,
osobą, która plik dodała, i datą dodania.

- **Dodaj plik** — albo upuszczenie pliku na obszar z przerywaną ramką —
  przesyła jeden plik i dołącza go do szansy. Przycisk jest dostępny dla
  każdego, kto ma uprawnienie `crm:write`. Plik większy niż 25 MB jest
  odrzucany jeszcze przed wysłaniem; plik, którego biblioteka mediów nie
  przyjmuje, jest odrzucany z podaną przez nią przyczyną.
- Przycisk pobierania przygotowuje świeży odnośnik w chwili kliknięcia i
  pobiera plik. Jeśli pliku nie ma już w bibliotece mediów,
  ekran o tym informuje i niczego nie otwiera.
- Kosz usuwa załącznik po potwierdzeniu. Plik pozostaje w bibliotece mediów.

Osoba, która może tylko czytać, widzi listę i przyciski pobierania.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/opportunities/:id/attachments` | `crm:read` | Załączniki, od najstarszego: nazwa pliku, typ, rozmiar, kto załączył oraz `url`. |
| `POST /api/v1/admin/crm/opportunities/:id/attachments/upload` | `crm:write` | Przesłanie pliku i załączenie go: `multipart/form-data` z jedną częścią `file`. |
| `POST /api/v1/admin/crm/opportunities/:id/attachments` | `crm:write` i `assets.read` | Załączenie pliku, który już jest w bibliotece mediów jako prywatny: `{ "assetId" }`. Plik publiczny daje `422` `CRM_ATTACHMENT_NOT_PRIVATE` (`details`: `assetId`, `visibility`; do zgłoszenia #639 `VALIDATION_FAILED`); plik, którego nie ma w bibliotece albo którego wywołujący nie może widzieć, daje `422` `VALIDATION_FAILED`. |
| `DELETE /api/v1/admin/crm/opportunities/:id/attachments/:attachmentId` | `crm:write` | Usunięcie załącznika. Plik zostaje w bibliotece mediów. |

Odpowiedzią na przesłanie pliku jest nowy załącznik. Dla pliku większego niż
25 MB odpowiedzią jest 413 `CRM_ATTACHMENT_TOO_LARGE`, a odmowy samej
biblioteki mediów — 413 `ASSET_UPLOAD_TOO_LARGE`, 415
`ASSET_UPLOAD_TYPE_NOT_ALLOWED` — są przekazywane bez zmian. Dla szansy
niedostępnej dla pytającej osoby odpowiedzią jest 404, zanim cokolwiek zostanie
zapisane, a plik, który został zapisany, ale nie dał się załączyć, jest z
biblioteki mediów usuwany.

Załączanie po `assetId` jest przeznaczone dla integracji, która sama umieściła
plik w bibliotece mediów; Admin UI z niego nie korzysta. Wymaga uprawnienia
odczytu biblioteki mediów, `assets.read`, oprócz `crm:write`: wskazanie pliku
biblioteki po identyfikatorze jest odczytem biblioteki, więc załączyć go może
tylko osoba, która mogłaby otworzyć go w bibliotece. Przesłanie własnego pliku
wymaga samego `crm:write`. Załączenie pliku,
który szansa już ma, niczego nie zmienia, a odpowiedzią jest istniejący
załącznik. Plik, którego nie ma w bibliotece mediów — albo który jest załączony
do szansy niedostępnej dla pytającej osoby — jest odrzucany jak plik, który nie
istnieje. Jeśli plik zniknął z biblioteki mediów, jego załącznik nadal jest na
liście, pod dawną nazwą, bez odnośnika.

## Utknięte szanse

Szansa sprzedażowa **utknęła**, gdy jest w jednym otwartym statusie dłużej, niż
pozwala **próg alertu** tego statusu. Status nie ma progu, dopóki ktoś mu go nie
nada, i tylko jego szanse mogą utknąć: szansa w statusie bez progu albo w
statusie wygranym, przegranym lub zamkniętym nigdy nie jest utknięta.

**Dzień to okres 24 godzin** liczony od chwili, w której szansa weszła w status
— nie dzień kalendarzowy i nie dzień roboczy. Próg 7 zostaje przekroczony
dokładnie 7 × 24 godziny po wejściu szansy w status, bez względu na porę dnia i
zmianę czasu w międzyczasie. Wyjście ze statusu i powrót do niego zaczyna
liczenie od nowa; nic innego tego nie robi — edycja szansy, notatka, wydarzenie
czy zmiana handlowca go nie przerywają.

Szansa jest **po terminie**, gdy jest otwarta, a jej przewidywana data
zamknięcia minęła w strefie czasowej raportów (zob. [Analityka](#analityka)).
To co innego niż utknięcie: szansa może być jednym, oboma albo żadnym.

### Ustawianie progu

W **CRM → Konfiguracja → Statusy i przejścia** edytuj otwarty status i wpisz
**Próg alertu (dni)** — liczbę całkowitą od 1 do 365; puste pole oznacza brak
alertu. To samo okno przyjmuje **Prawdopodobieństwo wygranej (%)** statusu, od 0
do 100, którym w analityce ważona jest wartość utkniętych szans (zob.
[Analityka utknięć](#stall-analytics)); puste pole oznacza brak i żadna wartość
nie jest za nie zgadywana. Żadne z tych pól nie
jest dostępne dla statusu wygranego, przegranego ani zamkniętego, a zmiana
statusu na taki czyści oba. Tabela statusów pokazuje próg w kolumnie **Próg
alertu**.

Ustawienie albo zmiana progu nie wysyła alertów o szansach, które już go
przekroczyły: od razu są oznaczone jako utknięte i zapisane po cichu.

### Gdzie to widać

- **Lista** i **tablica** pokazują oznaczenie *Utknęła* — klepsydrę i słowa
  „Utknęła · 12 dni (limit 7 dni)” obok statusu na liście, „Utknęła · 12 dni”
  na karcie — oraz oznaczenie *Po terminie od*. Ikona ⓘ obok **Tylko utknięte**
  mówi, czym jest dzień.
- **Tylko utknięte** i **Tylko po terminie** zawężają listę i tablicę; oba są
  zapisywane w adresie i w zapisanych widokach.
- Kolumna tablicy, której status ma próg, podaje, ile jej szans utknęło,
  licząc to, co przepuszczają filtry.
- **Ekran szansy** pokazuje oba oznaczenia obok tytułu i statusu, z tą samą
  ikoną ⓘ.
- Strona **Utknięte szanse sprzedażowe** (`/crm/opportunities/stalled`,
  otwierana z palety poleceń) to lista pokazująca tylko utknięte szanse; zamiast
  przełącznika *Tylko utknięte* ma odnośnik **Wszystkie szanse sprzedażowe** do
  pełnej listy, z zachowaniem pozostałych filtrów. Widok zapisany na tej stronie
  zachowuje *Tylko utknięte*. Gdy nic nie utknęło, strona to mówi — a dopóki
  żaden otwarty status nie ma progu, mówi, że żaden go nie ma, z odnośnikiem do
  konfiguracji statusów dla tych, którzy mogą ją zmieniać. W trybie prowadzonym
  ofertą listy nie ma: użyj przełącznika *Tylko utknięte* na tablicy.

W trybie prowadzonym ofertą szansa, której oferta zakończyła się — odrzucona,
anulowana, porzucona, wygasła, zastąpiona nowszą ofertą albo zamieniona na
zamówienie — bez przesunięcia szansy, nie jest utknięta: czeka na ofertę, a nie
na człowieka.

### Kto dostaje powiadomienie

Co 15 minut moduł sprawdza, które szanse utknęły, zapisuje każdą raz na dany
pobyt w statusie i dodaje jeden wpis w **dzwonku powiadomień** jednej osoby —
e-maila nie ma:

- osobie, do której szansa jest przypisana, jeśli jest aktywna, ma `crm:read`
  i nadal widzi organizację szansy;
- w przeciwnym razie domyślnemu opiekunowi organizacji — osobie, którą
  wybrałaby dziś reguła domyślnego przypisania — na tych samych trzech
  warunkach; jej wpis mówi, że nie jest przypisany nikt, kto może się szansą
  zająć;
- w przeciwnym razie nikomu, i to też jest zapisywane.

Szansa jest ogłaszana raz na pobyt w statusie. Zmiana handlowca w czasie, gdy
szansa jest utknięta, nikogo ponownie nie powiadamia; nowy handlowiec widzi
oznaczenie. Gdy w jednym sprawdzeniu utknie więcej niż pięć szans jednej osoby,
dostaje ona jeden wpis zbiorczy, który otwiera utknięte szanse, jakie ta osoba
może zobaczyć — stronę *Utknięte szanse sprzedażowe*, która w trybie
prowadzonym ofertą prowadzi do tablicy z włączonym *Tylko utknięte*.

Nikt nie jest powiadamiany o utknięciu, które nastąpiło przed ustawieniem
progu, ani o takim, które wykryto ponad 24 godziny po fakcie — gdy CRM albo
zadanie przez jakiś czas nie działało; oba są zapisywane po cichu. Wpis,
którego nadal nie udało się dodać 24 godziny po utknięciu — bo dzwonek wciąż
zawodził — też jest zapisywany po cichu i nigdy nie zostaje wysłany później. Gdy dzwonek
powiadomień jest wyłączony, utknięcia są zapisywane, ale nikt nie jest o nich
powiadamiany, ani wtedy, ani później. Gdy CRM jest wyłączony, nic nie jest
sprawdzane; po ponownym włączeniu najbliższe sprawdzenie nadrabia zaległości na
tych samych zasadach.

### Filtry dat na liście i tablicy

Filtry **Utworzone od** i **Utworzone do** na liście i tablicy liczą dni w
strefie czasowej raportów, tak jak ekran analityki: data obejmuje cały dzień,
od północy do północy, w tej strefie.

## Wydarzenia i przypomnienia

**Wydarzenie** to coś zaplanowanego dla szansy sprzedażowej — rozmowa,
spotkanie, termin. Należy do tej jednej szansy i nie da się go przenieść do
innej; nie ma wydarzenia bez szansy.

Wydarzenie ma:

- **nazwę** (wymaganą, do 200 znaków) i opcjonalny **opis** do 5000 znaków.
  Opis jest tekstem sformatowanym, pisanym w tym samym edytorze co notatka
  (zob. *Tekst sformatowany*), ale nie przyjmuje wzmianek: skróty z `@`
  i przyciski wstawiania nie są w nim dostępne;
- **jeden dzień**. Albo godzinę początku i końca tego samego dnia, przy czym
  koniec jest późniejszy niż początek, albo **Cały dzień** — samą datę, bez
  godzin. Wydarzenie nie może trwać przez północ: takie spotkanie to dwa
  wydarzenia;
- opcjonalnie **jedno przypomnienie** — datę i godzinę.

Wydarzenia są planem szansy, a nie własnością autora. Inaczej niż notatkę,
**każde** wydarzenie szansy może edytować i usunąć każdy posiadacz uprawnienia
`crm:write`, który tę szansę widzi — bez względu na to, kto je dodał. Gdy dwie
osoby zapisują to samo wydarzenie, obowiązuje późniejszy zapis. Dodanie albo
zmiana wydarzenia nie liczy się jako edycja szansy, więc nigdy nie powoduje
odrzucenia zapisu pola, który wykonuje ktoś inny.

Usunięcie szansy usuwa jej wydarzenia i żadne z ich przypomnień nie zostaje
wysłane. Zamknięcie szansy niczego nie usuwa — zobacz niżej *Zamknięte
szanse*.

### Karta Wydarzenia

**Wydarzenia** to trzecia karta szansy, po karcie *Powiązania*. Jej etykieta
podaje liczbę wydarzeń, które jeszcze się nie zakończyły.

- **Dodaj wydarzenie** (`crm:write`) otwiera okno. **Otwórz kalendarz**
  prowadzi do ekranu **CRM → Kalendarz**.
- Wydarzenia są wypisane w dwóch grupach: **Nadchodzące** — jeszcze
  niezakończone, od najbliższego — i **Minione**, od najnowszego; widać
  pierwsze dziesięć, a potem przycisk *Pokaż wszystkie minione wydarzenia*.
  Wiersz pokazuje termin wydarzenia, jego nazwę, pierwsze dwie linie opisu i
  to, co stało się z przypomnieniem. Posiadacz uprawnienia `crm:write` ma przy
  każdym wierszu **Edytuj** i **Usuń**; usunięcie wymaga potwierdzenia.
- Pod listą te same wydarzenia są narysowane w kalendarzu tej jednej szansy,
  w widoku **Miesiąc** albo **Tydzień**. Kalendarza nie ma, dopóki szansa nie
  ma wydarzeń, ani na ekranie węższym niż 640 px, gdzie kalendarzem jest
  lista.
- Osoba, która ma tylko `crm:read`, widzi listę i kalendarz, ale nic, co
  dodaje, zmienia albo usuwa.

Okno dodawania i edycji:

| Pole | Co zawiera |
| --- | --- |
| **Nazwa** | Wymagana. |
| **Cały dzień** | Po zaznaczeniu obie godziny znikają z formularza, a wydarzenie obejmuje całą datę. |
| **Data** | Nowe wydarzenie otwiera się z dzisiejszą datą. |
| **Od**, **Do** | Nowe wydarzenie dostaje propozycję: od najbliższej pełnej godziny, na jedną godzinę. Zmiana pola *Od* przesuwa *Do* o tyle samo. Koniec, który nie jest późniejszy niż początek, jest odrzucany, zanim cokolwiek zostanie wysłane. |
| **Opis** | Opcjonalny. |
| **Ustaw przypomnienie** | Domyślnie odznaczone. Podpowiedź pod polem mówi, kto dostanie przypomnienie. |
| **Data i godzina przypomnienia** | Pojawia się po zaznaczeniu *Ustaw przypomnienie*, od razu ustawiona na początek wydarzenia — albo na 9:00 w jego dniu, gdy wydarzenie trwa cały dzień. Podąża za początkiem, dopóki nie zmienisz jej ręcznie. Czas, który nie jest w przyszłości, jest odrzucany. |

Przy edycji wydarzenia czas przypomnienia, którego nie ruszono, nie jest
ponownie porównywany z zegarem, więc wydarzeniu, którego przypomnienie już
wysłano, nadal można zmienić nazwę. Zapisanie **innego** czasu przypomnienia,
w przyszłości, uzbraja przypomnienie od nowa: zostanie wysłane jeszcze raz, o
nowej porze. Odznaczenie *Ustaw przypomnienie*, przeniesienie przypomnienia
na inną porę albo usunięcie wydarzenia zatrzymuje oczekujące przypomnienie —
nawet w minucie, w której przypada jego termin, gdy platforma już je pobrała
do wysyłki.

### Kto dostaje przypomnienie i jak

Przypomnienie w chwili zapisania nie ma adresata. **O tym, kto je dostanie,
rozstrzyga się w chwili, gdy przypada jego termin:**

1. osoba, do której szansa jest przypisana **w tej chwili** — a nie ta, do
   której była przypisana, gdy dodawano wydarzenie;
2. w przeciwnym razie osoba, która dodała wydarzenie. Tak jest, gdy szansa nie
   ma handlowca, a także wtedy, gdy handlowiec nie spełnia warunków;
3. w przeciwnym razie nikt: nic nie jest wysyłane, a przy wydarzeniu widać, że
   nie było kogo powiadomić.

Osoba spełnia warunki, gdy w tej chwili zachodzą wszystkie trzy: jej konto
jest **aktywne**, jej rola ma uprawnienie **`crm:read`** i **widzi ona
organizację szansy**. Te same trzy warunki dotyczą handlowca i osoby, która
dodała wydarzenie — kto nie mógłby już otworzyć szansy, nie dowiaduje się, co
w niej zaplanowano.

Przypomnienie trafia więc do tego, kto prowadzi szansę, gdy nadejdzie termin
— niekoniecznie do osoby, która zaznaczyła *Ustaw przypomnienie*.

Przypomnienie trafia do odbiorcy najwyżej dwiema drogami:

- **Dzwonek powiadomień — zawsze.** Wpis podaje nazwę wydarzenia, jego
  początek i numer szansy — *Przypomnienie: Oddzwonić w sprawie oferty,
  12 października 2026, 10:00 (Europe/Warsaw) — szansa sprzedażowa
  OPP-000042* — i otwiera szansę na karcie **Wydarzenia** z zaznaczonym tym
  wydarzeniem. Data i godzina są zapisane w języku odbiorcy — *October 12,
  2026, 10:00 AM (Europe/Warsaw)* dla osoby, której Admin UI jest po
  angielsku — i w strefie czasowej, w której zapisano wydarzenie, podanej
  obok; przy wydarzeniu całodniowym jest sama data. Powstają w chwili wysyłki
  przypomnienia, więc osoba, która później zmieni język, zachowuje datę w
  dawnym zapisie. Znak nowej linii w nazwie wydarzenia jest oddawany jako
  spacja.
- **Dodatkowo e-mail, gdy osoba nie jest online.** Kto jest online, dostaje
  tylko wpis w dzwonku.

**Co znaczy „online”.** Osoba jest online, gdy w ciągu ostatnich pięciu minut
Admin UI wykonał w jej imieniu jakieś żądanie. Otwarty Admin UI pyta o nowe
powiadomienia co 30 sekund, więc w praktyce online znaczy *ma Admin UI otwarty
w przeglądarce* — na dowolnym urządzeniu. Nie wiadomo, czy ktokolwiek patrzy
na ekran: osoba, która odeszła od biurka i zostawiła otwartą kartę
przeglądarki, dostanie wpis w dzwonku, a e-maila nie. Po zamknięciu
przeglądarki albo wylogowaniu osoba przestaje być online najpóźniej po pięciu
minutach.

**E-mail** to mail transakcyjny **Event reminder** (`crm_event_reminder`).
Zawiera te same trzy informacje co wpis w dzwonku — nazwę wydarzenia, jego
początek i numer szansy — i jest napisany w języku Admin UI odbiorcy, o ile
ten język jest włączony na ekranie **Języki**, a po angielsku, gdy nie jest
albo gdy odbiorca nie zapisał języka. Wysyłany jest z oprawą wspólną dla całej platformy, a nie z oprawą kanału
sprzedaży.

**E-mail prowadzi do wydarzenia, gdy adres panelu administracyjnego jest
znany.** Gdy ustawiono `ADMIN_BASE_URL`, e-mail ma przycisk **Otwórz
wydarzenie**, który otwiera szansę na karcie *Wydarzenia* z zaznaczonym
wydarzeniem, czyli tam, dokąd prowadzi wpis w dzwonku. Bez tej zmiennej e-mail
nie ma odnośnika ani przycisku. Nadal wskazuje szansę jej numerem i prosi o
otwarcie jej w Admin UI. Adres względny ani zgadywany nigdy nie jest wysyłany.
Ani wpis w dzwonku, ani e-mail nigdy nie zawierają opisu wydarzenia ani tytułu
szansy.

Temat i treść e-maila operator zmienia, osobno dla każdego języka, na ekranie
**Maile transakcyjne** (`/transactional-emails`) i tam też może go wyłączyć.
Dostępne zmienne to `event.name`, `event.when`, `opportunity.number` oraz
`event.adminUrl`, czyli odnośnik do wydarzenia. Ta ostatnia jest pusta, gdy nie
ustawiono `ADMIN_BASE_URL`, i wtedy przycisk, którego adresem jest tylko ta
zmienna, zostaje pominięty. Szablon zmieniony, zanim odnośnik się pojawił, nie
używa tej zmiennej i wygląda tak jak wcześniej.
**E-mail, który nie wyszedł, nigdy nie kosztuje wpisu w dzwonku** — wyłączony
przez operatora, brak adresu na koncie odbiorcy, serwer poczty, który
odmawia: wpis w dzwonku i tak powstaje, przy wydarzeniu widać przypomnienie
wysłane przez dzwonek, a w logu serwera jest powód, dla którego e-mail nie
został wysłany.

Gdy moduł **Powiadomienia administratora** jest wyłączony, dzwonka nie ma, więc e-mail
jest wysyłany bez względu na to, czy osoba jest online. Gdy nie ma ani
dzwonka, ani wysłanego e-maila, przy wydarzeniu widać, że przypomnienia nie
udało się dostarczyć.

**Instancja bez skonfigurowanego serwera poczty.** Bez połączenia SMTP
(`SMTP_URL` albo `SMTP_HOST` z pozostałymi polami) platforma zapisuje każdy
e-mail w logu serwera, zamiast go wysłać, i uznaje go za wysłany.
Przypomnienie dla osoby, która nie jest online, jest wtedy pokazywane jako
wysłane przez dzwonek *oraz* e-mailem, choć żadna wiadomość nie dotarła do
skrzynki. Wpis w dzwonku czeka na powrót tej osoby; zanim zaczniesz polegać na
e-mailu, skonfiguruj SMTP.

### Kiedy przypomnienie jest wysyłane, a kiedy nie

Przypomnienia są sprawdzane raz na minutę, więc przypomnienie przychodzi
najpóźniej minutę po swoim terminie. Każde jest dostarczane **najwyżej raz**.

- **Z opóźnieniem — do 24 godzin.** Przypomnienie, którego nie dało się wysłać
  w terminie — platforma nie działała, CRM był wyłączony, szansa była
  zamknięta — jest wysyłane, gdy tylko stanie się to możliwe, o ile mieści się
  to w 24 godzinach od jego terminu.
- **Spóźnione o więcej niż 24 godziny jest pomijane**: nie zostaje wysłane i
  jest pokazywane jako takie, które *przepadło*.
- **Wstrzymane, dopóki szansa jest zamknięta.** Dla zamkniętej szansy nic nie
  jest wysyłane, a przypomnienie się nie zużywa: otwórz szansę ponownie w
  ciągu 24 godzin od terminu przypomnienia, a zostanie wysłane wtedy. Później
  *przepada* — i tak jest pokazywane, nawet gdy szansa nadal jest zamknięta.
- **Nie jest wysyłane, gdy CRM jest wyłączony** — z tym samym limitem 24
  godzin.
- **Przerwane.** Jeśli serwer zatrzyma się w trakcie dostarczania, nie da się
  ustalić, czy wpis w dzwonku powstał. Przypomnienie nie jest ponawiane —
  groziłoby to drugim wpisem — a po dziesięciu minutach przy wydarzeniu widać,
  że wysyłka została przerwana i przypomnienie mogło nie dotrzeć.

Co karta Wydarzenia mówi o każdym przypomnieniu:

| Karta mówi | Znaczenie |
| --- | --- |
| *Przypomnienie zaplanowane na …* | Jeszcze przed terminem. |
| *Przypomnienie na … jest wstrzymane, dopóki szansa jest zamknięta* | Nic nie zostanie wysłane, dopóki szansa nie zostanie ponownie otwarta. |
| *Przypomnienie wysłane … — dzwoneczek powiadomień* (oraz, albo zamiast niego, *e-mail*) | Dostarczone: kiedy i którą z dwóch dróg. |
| *Przypomnienie na … przepadło — nie zostało wysłane* | Znaleziono je spóźnione o więcej niż 24 godziny. |
| *Przypomnienie na …: nie było kogo powiadomić* | Ani handlowiec, ani osoba, która dodała wydarzenie, nie spełniali warunków. |
| *Przypomnienia na … nie udało się dostarczyć* | Dzwonek jest wyłączony i żaden e-mail nie wyszedł. |
| *Wysyłka przypomnienia na … została przerwana — mogło nie dotrzeć* | Proces, który je wysyłał, zatrzymał się, zanim zapisał wynik. Wysyłka nie jest powtarzana. |

### Zamknięte szanse

Zamknięta szansa — wygrana albo przegrana — **zachowuje kartę Wydarzenia**,
swoje wydarzenia i możliwość ich edycji. Dopóki jest zamknięta, zmieniają się
dwie rzeczy, o czym karta informuje w notce: jej wydarzeń **nie widać w
Kalendarzu**, a jej przypomnienia są **wstrzymane**. Ponowne otwarcie szansy
przywraca jedno i drugie; zamknięcie ani ponowne otwarcie nie zmienia żadnego
wydarzenia.

### Strefy czasowe

CRM nie ma ustawienia strefy czasowej dla wydarzeń, więc wydarzenie ma własną:
strefę czasową przeglądarki, z której je zapisano.

- Wydarzenie **z godzinami** to jedna chwila, ta sama dla wszystkich. Każdy
  widzi ją według własnego czasu lokalnego.
- Wydarzenie **całodniowe** to data, ta sama dla wszystkich, gdziekolwiek je
  czytają.
- **Regułę jednego dnia ocenia się w strefie czasowej, z której wydarzenie
  jest zapisywane.** Wydarzenie od 23:00 do 23:30 w Warszawie mieści się w
  jednym dniu i jest przyjmowane, choć dla osoby w Tokio wypada następnego
  dnia rano. W drugą stronę: wydarzenie zaplanowane w Warszawie na
  16:30 – 17:30, którego godzinę ktoś później **zmienia z przeglądarki w
  Tokio**, jest oceniane tam — gdzie trwa od 23:30 do 00:30 — i odrzucane.
  Zmiana samej nazwy albo opisu nie powoduje ponownej oceny godzin.
- Wpis w dzwonku i e-mail nie mają przeglądarki, za którą mogłyby podążać,
  więc podają czas w strefie czasowej samego wydarzenia i ją nazywają.

### W historii zmian

Dodanie, zmiana i usunięcie wydarzenia są wpisami w historii zmian szansy —
*Dodano wydarzenie*, *Zmieniono wydarzenie*, *Usunięto wydarzenie* — z
informacją, kto i kiedy, z nazwą wydarzenia, tym, czy trwa cały dzień, jego
początkiem i końcem oraz czasem przypomnienia. Treści opisu w historii nie
ma: jest tylko jego długość. To, co stało się z przypomnieniem, również nie
jest wpisem; widać to na karcie Wydarzenia.

### Dla integratorów i operatorów

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/opportunities/:id/events` | `crm:read` | Wydarzenia szansy, według początku; najwyżej 500. |
| `POST /api/v1/admin/crm/opportunities/:id/events` | `crm:write` | Dodanie wydarzenia: `{ "name", "description", "allDay", "startsAt", "endsAt", "timeZone", "remindAt" }`. |
| `PATCH /api/v1/admin/crm/opportunities/:id/events/:eventId` | `crm:write` | Zmiana przesłanych pól. Reguły są stosowane do wydarzenia w kształcie, jaki miałoby po zmianie. `"remindAt": null` usuwa przypomnienie. |
| `DELETE /api/v1/admin/crm/opportunities/:id/events/:eventId` | `crm:write` | Usunięcie wydarzenia. |

- `startsAt` i `endsAt` to chwile w formacie ISO 8601 z przesunięciem;
  `endsAt` jest wyłączne. `timeZone` to nazwa IANA strefy, w której wybrano
  godziny — `Europe/Warsaw`. Dla `"allDay": true` obie chwile to lokalna
  północ rozpoczynająca datę i następna lokalna północ, w tej strefie.
- Wydarzenie w odpowiedzi ma `allDayDate` — datę wydarzenia całodniowego,
  `null` dla wydarzenia z godzinami — oraz `reminder`: `null` albo
  `{ at, state, handledAt, channels }`, gdzie `state` to jedno z:
  `scheduled`, `paused`, `sent`, `missed`, `no_recipient`, `undeliverable`,
  `interrupted`, a `channels` wymienia `bell`, `email` albo oba, gdy stan to
  `sent`.
- `GET /api/v1/admin/crm/opportunities/:id` zwraca `upcomingEventCount` —
  liczbę, którą pokazuje etykieta karty.
- Szansa, której pytająca osoba nie może zobaczyć, odpowiada na wszystkich
  czterech trasach 404 `CRM_OPPORTUNITY_NOT_FOUND`, dokładnie tak jak szansa,
  która nie istnieje; `:eventId`, który nie jest wydarzeniem tej szansy,
  odpowiada 404 `NOT_FOUND`. Niepoprawnie zbudowana treść żądania odpowiada
  400 `VALIDATION_FAILED` — tak samo jak `startsAt`, `endsAt` albo `remindAt`
  spoza zakresu `0001-01-03T00:00:00Z` … `9999-12-30T00:00:00Z`. Poprawnie zbudowane wydarzenie, które odrzucają
  reguły, odpowiada **422** `VALIDATION_FAILED` z polami `details.field` i
  `details.rule`: `ends_before_start`, `spans_days`, `not_whole_day`,
  `unknown_time_zone` albo `reminder_in_past`.

Wydarzenia są przechowywane w tabeli `crm_opportunity_events`, którą tworzy
migracja modułu. Wydarzenie nie ma własnej organizacji: dociera się do niego
przez jego szansę i widzą je dokładnie te osoby, które mogą zobaczyć tę
szansę.

Przypomnienia dostarcza worker działający w tle na kolejce
`crm-event-reminders`, który budzi się co 60 sekund i odczytuje z tabeli to,
czego termin już przypadł. **Instancja, w której nie działa proces workerów,
nie dostarcza żadnego przypomnienia**; to, czego termin minął, zostanie
wysłane — z opóźnieniem do 24 godzin — gdy worker zacznie działać. W Redis
jest tylko zegar, więc wyczyszczenie Redis nie gubi żadnego przypomnienia, a
kilka procesów workerów może działać jednocześnie i żadne przypomnienie nie
zostanie wysłane dwa razy.

Dodanie, zmiana ani usunięcie wydarzenia nie publikuje żadnego zdarzenia
platformy i nie jest oferowane webhookom wychodzącym.

## Kalendarz

**CRM → Kalendarz** (`/crm/calendar`) pokazuje wydarzenia z wielu szans
naraz. Otwiera się dla roli z uprawnieniem `crm:read` i jest w palecie
poleceń jako **Kalendarz CRM**.

### Które wydarzenia są widoczne

- **Tylko wydarzenia otwartych szans.** Szansa w statusie, który ją zamyka —
  jako wygraną albo przegraną — nie ma w Kalendarzu żadnego ze swoich
  wydarzeń. Po ponownym otwarciu wracają. Na jej karcie Wydarzenia widać je
  przez cały czas.
- **Tylko wydarzenia szans, które możesz zobaczyć** — jak wszędzie w module.
- **Czyje wydarzenia** — to zależy od zasięgu twojego dostępu:

| Kto | Co pokazuje Kalendarz |
| --- | --- |
| Administrator, który może zobaczyć **każdą** organizację | Wydarzenia każdej otwartej szansy. Przełącznik **Moje / Wszystkie** zawęża Kalendarz do szans przypisanych do tej osoby. Kalendarz otwiera się na *Wszystkie*, gdzie przy każdym wydarzeniu jest też podany handlowiec szansy. |
| Administrator ograniczony do zbioru organizacji — handlowiec | Tylko wydarzenia szans **przypisanych do tej osoby**, w obrębie organizacji, do których ma dostęp. Przełącznika nie ma. |

Kalendarz handlowca nigdy nie pokazuje więc szansy innej osoby, nawet z
organizacji, którą mają wspólną — choć handlowiec może taką szansę otworzyć i
przeczytać jej kartę Wydarzenia. Szansy nadal przypisanej do kogoś, kto
stracił dostęp do jej organizacji, również nie ma w jego Kalendarzu.

**Zmiana handlowca przenosi wszystkie wydarzenia szansy naraz.** Wydarzenie
nie ma własnego handlowca: to, w czyim Kalendarzu jest, wynika z tego, do
kogo szansa jest przypisana w chwili odczytu Kalendarza. Po zmianie handlowca
wydarzenia są w Kalendarzu nowej osoby, a u poprzedniej już ich nie ma — nie
trzeba niczego przenosić — a każde przypomnienie, którego termin jeszcze nie
przypadł, trafi do nowego handlowca.

### Widoki i nawigacja

| Widok | Co pokazuje |
| --- | --- |
| **Miesiąc** | Sześć tygodni, od poniedziałku. Do trzech wydarzeń dziennie — całodniowe jako pierwsze — oraz *+N więcej*, które otwiera ten dzień w widoku *Dzień*. |
| **Tydzień** | Siedem dni od poniedziałku: wiersz wydarzeń całodniowych, a pod nim godziny dnia, każde wydarzenie o swojej porze i o swojej długości. Wydarzenia, które się nakładają, stoją obok siebie. Linia wskazuje bieżącą godzinę w dzisiejszym dniu. Widok otwiera się przewinięty do 7:00. |
| **Dzień** | To samo dla jednego dnia. |
| **Lista** | Lista dni, w których są wydarzenia, na 30 dni od wybranej daty. |

- **Dziś**, **Poprzedni** i **Następny** przesuwają o miesiąc, tydzień, dzień
  albo 30 dni, zależnie od widoku; **Przejdź do daty** przenosi do wskazanej
  daty; tytuł nazywa pokazywany zakres.
- Widok, data i wybór *Moje / Wszystkie* są w adresie —
  `/crm/calendar?view=week&date=2026-10-12&scope=mine` — więc odświeżenie
  strony i przesłany odnośnik pokazują to samo. `view` to `month`, `week`,
  `day` albo `agenda`; `scope` to `mine` albo `all`. Wartości domyślnych w
  adresie nie ma, więc sam `/crm/calendar` zawsze otwiera bieżący miesiąc na
  dzisiejszym dniu. Adres z `scope=all` otwarty przez osobę, która nie ma
  takiego wyboru, pokazuje jej własne wydarzenia, a nie błąd.
- **Na telefonie Kalendarz jest Listą.** Przy szerokości poniżej 640 px
  pokazuje listę bez względu na widok podany w adresie i nie ma przełącznika
  widoków.
- **Każde wydarzenie jest odnośnikiem do swojej szansy.** Otwiera szansę na
  karcie **Wydarzenia** z zaznaczonym tym wydarzeniem
  (`/crm/opportunities/:id?tab=events&event=…`). Przy wydarzeniu widać godzinę
  początku, nazwę oraz numer i tytuł szansy; dzwonek oznacza wydarzenie z
  przypomnieniem.
- **Kalendarz niczego nie zmienia.** Nie ma przycisku dodającego wydarzenie i
  niczego nie da się przeciągnąć: wydarzenie dodaje się, edytuje i usuwa w
  jego szansie.

Godziny są podane w strefie czasowej twojej przeglądarki, którą ekran nazywa
pod paskiem narzędzi. Są zapisane tak, jak zapisuje je język twojego Admin UI
— 13:05 po polsku, 01:05 PM po angielsku. Tydzień zaczyna się w poniedziałek
w obu językach.

Gdy w zakresie nic nie zaplanowano, Kalendarz to mówi i proponuje powrót do
dzisiejszego dnia; mówi też, że wczytuje dane i że wczytywanie się nie udało
— wtedy z przyciskiem **Ponów**.

### Limity

- Jeden odczyt obejmuje **najwyżej 45 dni** — tyle, ile potrzeba na sześć
  tygodni miesiąca z zapasem dnia z każdej strony. Szerszy zakres odpowiada
  400, tak samo jak `from` albo `to` spoza zakresu `0001-01-03T00:00:00Z` …
  `9999-12-30T00:00:00Z`.
- Jeden odczyt zwraca **najwyżej 500 wydarzeń**, pierwsze 500 według
  początku. Gdy było ich więcej, Kalendarz informuje, że zakres jest
  niepełny, i proponuje krótszy zakres albo *Moje*.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/calendar/events?from=…&to=…&scope=…` | `crm:read` | Wydarzenia, które nachodzą na zakres od `from` (włącznie) do `to` (wyłącznie) — obie wartości to chwile w formacie ISO 8601 — według początku. `scope` to `mine` albo `all` i jest opcjonalne. |

Odpowiedź to `{ data, meta }`. Pozycja `data` zawiera `id`, `name`, `allDay`,
`startsAt`, `endsAt`, `allDayDate`, `hasReminder` oraz `opportunity` — `id`,
`number`, `title` i `assignee` — i nigdy opisu. `meta` to
`{ scope, scopes, truncated }`: `scope` to zakres faktycznie zastosowany,
`scopes` — te, o które pytająca osoba może prosić, a `truncated` ma wartość
`true`, gdy pasowało więcej niż 500 wydarzeń. **O zakresie decyduje serwer**:
osoba ograniczona do zbioru organizacji dostaje odpowiedź dla `mine`, o
cokolwiek zapytano. Ta trasa nie odpowiada 404 — zwraca tylko to, co pytająca
osoba może zobaczyć.

Wydarzenie całodniowe to data w jego **własnej** strefie czasowej, więc dla
osoby daleko na wschód albo zachód ta data może się zaczynać poza dniami,
które pokazuje jej ekran. Dlatego Admin UI prosi o jeden dzień więcej z
każdej strony tego, co rysuje, a wydarzenie całodniowe umieszcza według
`allDayDate`.

## Analityka

Ekran **CRM → Analityka** pokazuje, jak przebiegały szanse sprzedażowe w
wybranym zakresie dni. Otwiera się dla roli z uprawnieniem `crm:analytics`.

Wybierz zakres — bieżący miesiąc, poprzedni miesiąc, ostatnie 90 dni, bieżący
rok albo dwie własne daty — oraz, jeśli chcesz, jeden kanał sprzedaży i jednego
handlowca. Wszystkie wskaźniki są od razu przeliczane. Kierownik, który ma
dostęp tylko do wybranych organizacji, dostaje wskaźniki wyłącznie dla nich.

| Wskaźnik | Co oznacza | Które szanse są liczone |
| --- | --- | --- |
| Średni czas obsługi szansy | Średni czas od utworzenia szansy do jej zamknięcia. Podawany łącznie dla wszystkich zamkniętych szans oraz osobno dla wygranych i przegranych. | Zamknięte w wybranym zakresie. Szansa otwarta ponownie nie jest liczona, dopóki nie zostanie znów zamknięta. |
| Średni czas w statusie | Jak długo szansa pozostaje w statusie: od zmiany, która ją do niego wprowadziła, do jej następnej zmiany — średnio dla każdego wejścia w ten status. Szansa, która nadal jest w statusie, jest liczona do chwili obecnej. Można wybrać pokazywane statusy albo zobaczyć wszystkie. Status z progiem alertu pokazuje też ten próg — zaznaczony na wykresie — i liczbę pobytów dłuższych od niego. | Każde wejście w status, które nastąpiło w wybranym zakresie. |
| Najskuteczniejsi handlowcy | Ile szans każdy handlowiec zamknął jako wygrane i ile były warte — za cały zakres oraz miesiąc po miesiącu (miesiące kalendarzowe, w strefie czasowej raportów). Handlowiec to osoba, do której szansa jest przypisana **teraz**: szansa przypisana komuś innemu już po wygranej liczy się obecnej osobie. | Zamknięte jako wygrane w wybranym zakresie i przypisane do kogoś. |
| Najcenniejsze szanse | Dziesięć szans o najwyższej wartości, każda z odnośnikiem do szansy. Można wybrać, czy zakres dotyczy daty utworzenia, czy daty zamknięcia. | Utworzone — albo zamknięte — w wybranym zakresie i mające wartość. |
| Średnia wartość szansy | Średnia wartość szansy sprzedażowej. | Utworzone w wybranym zakresie i mające wartość. |

**Kwoty w różnych walutach nigdy nie są sumowane.** Platforma nie ma kursów
walut, dlatego każdy wskaźnik dotyczący wartości jest podawany osobno dla
każdej waluty: średnia dla każdej waluty, lista najcenniejszych szans dla
każdej waluty oraz wartość wygranych szans handlowca dla każdej waluty.

**Wartość** szansy to ta, która jest na niej pokazana: kwota wpisana ręcznie
albo — gdy szansa ma wartość wyliczaną — kwota wyliczona z powiązanych z nią
dokumentów. „Najcenniejsze” oznacza najwyższą wartość i nic więcej: moduł nie
zna kosztów ani marży, więc żaden wskaźnik nie jest tu zyskiem.

**Dni i miesiące są liczone w strefie czasowej raportów** — ustawieniu *Strefa
czasowa raportów* w sekcji *Analityka* ekranu ustawień, domyślnie `UTC` — a
zakres obejmuje obie swoje daty w całości: zaczyna się o północy jego pierwszego
dnia i kończy o północy po ostatnim, obie w tej strefie. Gdy moduł Analityka
jest wyłączony, dni i miesiące są liczone w `UTC`. Ekran podaje tę strefę pod
filtrami, a gotowe zakresy (*Ten miesiąc*, …) biorą dzisiejszą datę w tej
strefie, a nie z Twojego komputera.

Czas w statusie i ranking handlowców są przedstawione na wykresach. Pod każdym
wykresem jest tabela z tymi samymi liczbami, więc żadna informacja nie jest
podana wyłącznie na wykresie.

Wskaźniki są obliczane w chwili, gdy ekran o nie pyta; nic nie jest zapisywane
z wyprzedzeniem.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/analytics/handling-time` | `crm:analytics` | `averageSeconds` i `closedCount` oraz ta sama para dla `won` i dla `lost`. |
| `GET /api/v1/admin/crm/analytics/time-in-status` | `crm:analytics` | Wiersz dla każdego statusu: `statusCode`, `averageSeconds`, `sampleCount`, `thresholdDays` (dzisiejszy próg alertu statusu, `null` bez progu) i `overThresholdCount` (ile pobytów było dłuższych od niego, `null` bez progu). Powtórzony parametr `statusCode=` wybiera statusy; bez niego — wszystkie statusy przepływu w jego kolejności. |
| `GET /api/v1/admin/crm/analytics/rep-effectiveness` | `crm:analytics` | Wiersz dla każdego miesiąca kalendarzowego i handlowca: `month` (`YYYY-MM`), `adminUser`, `wonCount` oraz `wonValue` dla każdej waluty. |
| `GET /api/v1/admin/crm/analytics/top-opportunities` | `crm:analytics` | Szanse o najwyższej wartości: `limit` (domyślnie 10, najwyżej 100) **dla każdej waluty**, w kolejności walut, a potem od najwyższej. `basis=created`, o ile nie podano `basis=closed`. |
| `GET /api/v1/admin/crm/analytics/average-value` | `crm:analytics` | Wiersz dla każdej waluty: `currency`, `average`, `count`. |

Każdy punkt przyjmuje `from` i `to` (`YYYY-MM-DD`, oba włącznie, dni w strefie
czasowej raportów, `analytics.reporting_time_zone`, którą moduł `analytics`
posiada i udostępnia przez bramkowany `reportingTimeZonePort` — domyślnie
`UTC`, a gdy `analytics` jest wyłączony, też `UTC`: krawędź `degrades-without`,
sprawdzana przed portem w `services/reporting-time-zone.ts`) oraz opcjonalnie
`salesChannelId` i `assignedAdminUserId`. Dla zakresu, który kończy się przed
swoim początkiem, odpowiedzią jest 422. Każdy odpowiada `{ data, timeZone }`:
wskaźnikiem i nazwą IANA strefy, w której liczono jego dni i miesiące.
Wskaźnik, dla którego nie ma czego uśredniać, ma wartość `null`, a nie zero.

### Analityka utknięć {#stall-analytics}

Pod pozostałymi wskaźnikami sekcja **Utknięte szanse sprzedażowe** pokazuje, jak
szanse utykają (co znaczy *utknięta* i *po terminie*, opisuje
[Utknięte szanse](#utknięte-szanse)). Dzień oznacza tu
ten sam okres 24 godzin liczony od chwili, w której szansa weszła w status.

| Wskaźnik | Co oznacza | Które szanse są liczone |
| --- | --- | --- |
| Utknięte teraz | Ile otwartych szans utknęło, ile jest po terminie, a ile jedno i drugie, wraz z ich wartością. | Otwarte szanse w ich **obecnym** stanie. Zakres go nie zawęża; kanał sprzedaży i handlowiec — tak. |
| Utknięcia w czasie | Ile szans utknęło dzień po dniu — miesiąc po miesiącu dla zakresu dłuższego niż 62 dni — osobno te, które przekroczyły próg, i te zapisane bez powiadomienia, wraz z ich wartością w chwili utknięcia. | Każde utknięcie zapisane w zakresie. Szansa, która utknęła dwa razy, jest liczona dwa razy. |
| Po utknięciu | Co się stało z każdą szansą, która utknęła: wygrana, przegrana, zamknięta bez wyniku, przeszła do innego statusu (albo wyszła ze statusu i do niego wróciła) albo nadal tkwi w tym samym pobycie. | Każda szansa z utknięciem zapisanym w zakresie, raz, według jej pierwszego utknięcia w nim i jej ówczesnej wartości. |

*Utknięte teraz* i *Po utknięciu* można podzielić według **statusu**,
**handlowca**, **źródła** albo **organizacji**; wybrany podział należy do
danego wskaźnika i nie zmienia pozostałych. W *Utknięte teraz* status i
handlowiec są obecne. W *Po utknięciu* są to te, które szansa miała **w chwili
utknięcia** — szansa przypisana potem komuś innemu zostaje przy handlowcu, u
którego utknęła, i filtr handlowca też wybiera według niego — a źródło i
organizacja są obecne: po scaleniu dwóch organizacji utknięcie liczy się
organizacji, do której szansa należy teraz. Podział według organizacji
pokazuje 50 organizacji z największą liczbą szans i mówi, gdy jest ich więcej;
sumy obejmują wszystkie.

**Wartość ważona.** Obok wartości wskaźnik pokazuje wartość **ważoną**:
wartość × prawdopodobieństwo wygranej statusu — obecne prawdopodobieństwo
statusu w *Utknięte teraz*, a w pozostałych dwóch to zapisane w chwili
utknięcia. Obejmuje tylko szanse, których status ma prawdopodobieństwo, i podaje,
ile ich nie ma. Dopóki żaden status we wskaźniku nie ma prawdopodobieństwa,
wartości ważonej nie ma wcale — nie jest to 0 — a wskaźnik to mówi, z
odnośnikiem do przepływu dla tego, kto może go zmienić. Dopóki żaden status nie
ma progu alertu, nic nie może utknąć: wskaźniki mówią to zamiast „nic nie
utknęło”, z tym samym odnośnikiem, a *Utknięcia w czasie* zacieniają dni przed
pierwszym zapisanym utknięciem jako niezapisywane. Wartości są podawane dla każdej waluty osobno, jak wszędzie na tym
ekranie.

**Czego nie pokaże historia sprzed zapisywania utknięć.** Utknięcie jest
zapisywane od chwili, gdy moduł je sprawdza, więc *Utknięcia w czasie* i *Po
utknięciu* zaczynają się od pierwszego zapisanego utknięcia: sekcja podaje
„Utknięcia są zapisywane od …” z jego datą, a przed pierwszym utknięciem mówi,
że jeszcze nic nie zapisano. Dla wcześniejszego czasu żadne utknięcie nie jest
dopisywane: gdy statusy szans nie miały progów, nic nie powie, czy pobyt utknął
według progu obowiązującego wtedy, kiedy zostałby zauważony, kto dostałby
powiadomienie ani ile szansa była wtedy warta. Wcześniejsze pobyty pokazuje
tylko *Średni czas w statusie*, który mierzy każdy pobyt względem progu, jaki
status ma **dziś**, i to mówi. Późniejsza zmiana progu zmienia tę kolumnę, nigdy
już zapisanego utknięcia.

Kierownik, który ma dostęp tylko do wybranych organizacji, i handlowiec, który
sięga tylko do przypisanych mu organizacji, widzą wskaźniki utknięć wyłącznie
dla tych organizacji, jak każdy inny wskaźnik. Gdy CRM jest wyłączony, trzy
punkty odpowiadają 503.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/analytics/stalled-now` | `crm:analytics` | `groupBy` (`status`, o ile nie podano `assignee`, `source` albo `organization`), opcjonalnie `salesChannelId` i `assignedAdminUserId`, bez zakresu. Wiersz dla każdej grupy: `key` (`kind`, `id`, `name`), `stalled` i `overdue` (`count` oraz `values`: `currency`, `total`, `weighted`, `unweightedCount`), `both` (`count`); dalej `totals` i `truncated`. |
| `GET /api/v1/admin/crm/analytics/stall-trend` | `crm:analytics` | Zakres i filtry pozostałych wskaźników. `bucket` (`day` albo `month`), `firstRecordedAt` (najwcześniejsze utknięcie widoczne dla czytającego, `null` przed pierwszym) i wiersz dla każdego okresu z utknięciem: `period` (`YYYY-MM-DD` albo `YYYY-MM`), `crossed`, `silent`. |
| `GET /api/v1/admin/crm/analytics/stall-outcomes` | `crm:analytics` | Zakres i filtry pozostałych wskaźników oraz `groupBy`. Wiersz dla każdej grupy: `key`, dalej `won`, `lost`, `closed`, `movedOn`, `stillStalled`; potem `totals` i `truncated`. |

Każdy odpowiada `{ data, timeZone }`, jak pozostałe wskaźniki.

## Zapytania ofertowe i wartość wyliczana

### Wiązanie zapytań ofertowych

Zapytanie ofertowe wiąże się z szansą sprzedażową tak samo jak zamówienie, tym
samym punktem końcowym, z `"documentKind": "quote_request"`. Musi należeć do
organizacji szansy i należy do co najwyżej jednej szansy. Szansa może mieć
kilka zapytań ofertowych i kilka zamówień.

Powiązane zapytanie ofertowe jest na liście z numerem, statusem i wartością —
kwotą, którą wylicza dla niego moduł Zapytania ofertowe, tą samą, którą pokazuje
jego własna lista. Dopóki uzgodnioną cenę ma tylko część jego pozycji, wartość
ma oznaczenie **Częściowo uzgodnione**; dopóki nie ma jej żadna — **Jeszcze
nieuzgodnione**. Zapytanie ofertowe bez żadnej ceny jest pokazywane jako `—` i
nic nie dodaje do wyliczanej wartości.
**Zapytanie ofertowe pokazuje moduł Zapytania ofertowe**: powiązanie zapytania
i lista zapytań do powiązania wymagają `rfqs:handle` — uprawnienia, z którym
ten moduł zmienia zapytanie — oprócz `crm:write`; bez niego odpowiedzią jest
`403`. Osoba, która czyta szansę bez `rfqs:read` i bez `rfqs:handle`, widzi, że
zapytanie ofertowe jest powiązane, i nic poza tym; jest ono na liście jako
niedostępne. Osoba z samym `rfqs:read` widzi powiązane zapytanie, ale nie może
powiązać nowego. Usunięcie powiązania wymaga tylko `crm:write`.
Przełącznik „podążaj za statusem szansy” nic dla niego nie znaczy: zapytanie
ofertowe zachowuje własny status.

**Zamówienie złożone z powiązanego zapytania ofertowego samo dołącza do
szansy.** Gdy klient zamawia zaakceptowane zapytanie ofertowe, zamówienie
zapisuje, z którego zapytania powstało, a jeśli to zapytanie jest powiązane z
szansą, zamówienie zostaje powiązane z tą samą szansą (`linkSource:
"quote_conversion"`) — jeden raz, niezależnie od tego, czy szansa jest jeszcze
otwarta, czy już zamknięta, i niezależnie od ustawienia
`crm.auto_create_from_orders`: takie zamówienie nigdy nie dostaje własnej
szansy. Od tej chwili jest powiązanym zamówieniem jak każde inne: obejmują je
mapowania statusów zamówień, a wartość szansy je uwzględnia. Dołączenie
wypełnia też **puste** pola niestandardowe szansy wartościami zamówienia, dla
każdego pola zamówienia, które przenosi wartość do szans sprzedażowych; wartość,
którą szansa już ma, zostaje (zob. *Pola niestandardowe*).

Zamówienie zapisuje swoje zapytanie ofertowe, gdy zostaje złożone z koszyka,
który klient wypełnił przyciskiem *Złóż zamówienie z tej oferty* na stronie
zaakceptowanego zapytania w storefroncie, o ile zapytanie jest nadal
zatwierdzone, a w koszyku wciąż jest co najmniej jedna pozycja w uzgodnionej
cenie. Dodanie
produktu albo zmiana ilości niczego tu nie zmienia. Z koszyka opróżnionego i
wypełnionego na nowo ręcznie albo takiego, w którym nie została żadna
uzgodniona pozycja, powstaje zwykłe zamówienie: nie wiąże się samo, a zapytanie
ofertowe pozostaje otwarte. Gdy moduł zapytań ofertowych jest wyłączony,
zamówienie jest składane jak zwykle i nie zapisuje żadnego zapytania.

### Wartość szansy

Wartość szansy jest albo **wpisana ręcznie**, albo **wyliczana** z powiązanych
dokumentów — do wyboru dla każdej szansy (`valueMode`: `manual` lub
`computed`). Wpisana kwota zostaje zachowana po przełączeniu na wyliczanie i
wraca po ponownym przełączeniu na tryb ręczny.

Wartość wyliczana to suma:

- każdego powiązanego **zamówienia**, którego status jest statusem liczonym, w
  kwocie **sumy zamówienia** — kwoty brutto, którą płaci klient: towary,
  podatek, dostawa i ewentualna dopłata za płatność, pomniejszone o rabaty;
- każdego powiązanego **zapytania ofertowego**, którego status jest statusem
  liczonym, w jego **kwocie**: sumie ilość × cena jednostkowa po jego pozycjach,
  gdzie cena jednostkowa każdej pozycji to jej cena uzgodniona, a dopóki jej nie
  ma — cena, o którą prosił klient. Pozycja bez żadnej z tych cen nic nie dodaje.
  Tę kwotę wylicza moduł Zapytania ofertowe, a jego własna lista pokazuje tę
  samą wartość. Ceny w zapytaniach ofertowych są **netto**.

Te dwie kwoty nie mają tej samej podstawy i żadna nie jest przeliczana: każdy
dokument liczy się w kwocie, którą pokazuje jego własny ekran.

**Liczone raz.** Zamówienie złożone z powiązanego zapytania ofertowego i to
zapytanie to jedna transakcja: dopóki liczy się zamówienie, zapytanie ofertowe
jest pomijane, więc wartością jest kwota zamówienia, a nie suma obu. Zamówienie
i zapytanie ofertowe, które są powiązane z szansą, ale nie mają ze sobą nic
wspólnego, są liczone oba.

**Jedna waluta.** Szansa ma jedną walutę i nic nie jest przeliczane. Dokument w
innej walucie, który w przeciwnym razie by się liczył, jest pomijany, a szansa
go wskazuje: `excludedDocuments` na szansie wymienia każdy taki dokument jako
`{ kind, id, reason: "currency_mismatch" }`. Zapytanie ofertowe liczy się w
walucie swojej kwoty, czyli pierwszej pozycji: w innej walucie jest pomijane i
wskazywane w całości.

Wartość podąża za dokumentami: jest przeliczana, gdy dokument zostaje powiązany
albo odwiązany, gdy powiązane zamówienie zmienia status, gdy powiązane
zapytanie ofertowe zostaje zmienione, zatwierdzone, anulowane albo wygasa, oraz
gdy tryb zmienia się na wyliczany. Wartość podąża za **statusem** zamówienia,
nie za jego kwotą: zamówienie, którego suma zmieniła się bez zmiany statusu,
oraz zapytanie ofertowe, które przechodzi w status `Completed`, zostaną
uwzględnione przy najbliższym przeliczeniu. Przeliczenie nie jest wpisem w
historii szansy.

**Ekran samej szansy zawsze pokazuje aktualną kwotę.** Otwarcie szansy wylicza
jej wartość z powiązanych dokumentów w ich bieżącym stanie i zleca
przeliczenie, gdy zapisana kwota jest inna. Lista, tablica i analityka czytają
kwotę zapisaną, więc mogą pozostawać w tyle za ekranem szansy, dopóki
przeliczenie w tle się nie wykona — zwykle chwilę, a dłużej, gdy kolejka jest
zajęta albo jej proces nie działa.

### Które statusy się liczą

To, które statusy sprawiają, że dokument się liczy, jest częścią konfiguracji
przepływu, i **nic się nie liczy, dopóki nie zostanie to ustawione**: przy
pustej konfiguracji wartość wyliczana wynosi 0.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `PUT /api/v1/admin/crm/value-counting-statuses` | `crm:configure` | Zastąpienie zbioru: `{ "order": ["paid", "completed"], "quoteRequest": ["Approved"] }`. |

`order` zawiera kody statusów zamówień; `quoteRequest` — dowolne z `Created
from admin`, `Pending`, `Canceled`, `Approved`, `Completed`, `Expired`,
`Superseded`. Oferta `Superseded` liczy się tylko wtedy, gdy ten status jest
wybrany; jego pojawienie się nie zmienia zapisanego zbioru. Bieżący zbiór to `valueCountingStatuses` w odpowiedzi
`GET /api/v1/admin/crm/workflow`.

Punkt końcowy odpowiada **202**: zbiór jest zapisany, a każda szansa z
wartością wyliczaną jest następnie przeliczana w tle (kolejka
`crm-value-recalculation`). Do tego czasu szanse pokazują kwoty poprzedniej
konfiguracji.

### Gdy moduł Zapytań ofertowych jest wyłączony

CRM nie wymaga modułu Zapytań ofertowych. Gdy jest on wyłączony:

- szanse, ich zamówienia i wszystko inne działają dalej;
- powiązane zapytanie ofertowe nadal jest na liście, jako **niedostępne** — bez
  numeru, statusu i wartości;
- nie dodaje niczego do wartości wyliczanej;
- próba powiązania zapytania ofertowego kończy się odpowiedzią
  `503 MODULE_DISABLED`; istniejące powiązanie nadal można usunąć;
- zapytanie ofertowe wspomniane w tekście jest pokazywane jako *Zapytanie
  ofertowe niedostępne*, a lista dokumentów pod `@@` nie proponuje zapytań
  ofertowych.

Nic nie ginie: po ponownym włączeniu powiązania znów pokazują swoje dokumenty.
Wartość wyliczana uwzględni zapytania ofertowe przy najbliższym przeliczeniu.

Moduł **Zadania** jest opcjonalny w ten sam sposób. Gdy jest wyłączony, zadanie
wspomniane w tekście jest pokazywane jako *Zadanie niedostępne*, lista
dokumentów pod `@@` nie proponuje zadań, a ekran szansy nie pokazuje karty
*Zadania*; po ponownym włączeniu wzmianki znów pokazują swoje zadania. Gdy moduł
jest włączony, karta *Zadania* ekranu szansy wymienia powiązane z nią
zadania, które możesz zobaczyć — opisuje ją strona modułu Zadania.

Tak samo moduł **Projekty**: gdy jest wyłączony, projekt wspomniany w tekście
jest pokazywany jako *Projekt niedostępny*, a lista dokumentów pod `@@` nie
proponuje projektów; po ponownym włączeniu wzmianki znów pokazują swoje
projekty.

### W Admin UI

Na ekranie szansy sprzedażowej:

- **Powiązane zapytania ofertowe**, na karcie **Powiązania** — lista z numerem,
  statusem i wartością netto każdego z nich, pod sekcją *Powiązane
  zamówienia*. Posiadacz
  uprawnienia `crm:write` wyszukuje zapytania ofertowe organizacji po numerze
  i wiąże je albo odłącza. Wyszukiwarka podpowiada zapytania otwarte; zamknięte
  znajdziesz, wpisując jego pełny numer. Powiązanie wymaga także
  `rfqs:handle` (`rfqs:read` nie wystarcza); bez niego sekcja informuje o tym,
  zamiast pokazywać wyszukiwarkę.
- **Wartość**, w panelu informacji po prawej — kwota oraz informacja, czy
  jest *wpisana ręcznie*, czy jest to *wartość wyliczana*; jeden przycisk przełącza między nimi. Przy wartości
  wyliczanej widać każdy dokument **pominięty** w sumie, wraz z powodem, oraz
  przypomnienie, że Twój własny szacunek jest zachowany.

Na karcie **Wartość** ekranu **CRM → Konfiguracja** sekcja *Statusy liczone do wartości
wyliczanej* to dwie listy pól wyboru — statusy zamówień i statusy zapytań
ofertowych — zapisywane razem. Przycisk *Ten i wszystkie kolejne* zaznacza
status zamówienia i wszystkie następne. Po zapisaniu ekran informuje, że
wartości są przeliczane w tle: dopóki przeliczanie się nie zakończy, listy
i tablica pokazują jeszcze kwoty według poprzednich ustawień.

Gdy moduł Zapytania ofertowe jest wyłączony, lista zapytań znika z szansy,
która żadnego nie ma; szansa, która je ma, pokazuje je jako niedostępne
i wyjaśnia dlaczego, a ekran przepływu proponuje wyłącznie statusy zamówień.

## Szanse tworzone automatycznie

Dwa ustawienia sprawiają, że CRM sam otwiera szansę sprzedażową. Oba są
domyślnie **wyłączone**, a włącza się je na ekranie **Ustawienia** platformy,
w grupie *CRM*. Ich nazwy, opisy i nagłówek grupy są wyświetlane w języku
administratora.

| Ustawienie | Gdy jest włączone |
| --- | --- |
| `crm.auto_create_from_orders` | Każde zamówienie złożone od tej chwili dostaje własną szansę. Ustawienie może być różne dla kanałów sprzedaży; decyduje kanał zamówienia. |
| `crm.auto_create_from_quote_requests` | Każde zapytanie ofertowe utworzone od tej chwili — przesłane przez klienta albo przygotowane przez administratora — dostaje własną szansę. Wymaga włączonego modułu Zapytań ofertowych. |

Szansa utworzona w ten sposób:

- należy do organizacji dokumentu, a w przypadku zamówienia — do kanału
  sprzedaży zamówienia;
- zaczyna w statusie początkowym przepływu;
- jest przypisywana zgodnie z regułą domyślną — do najdłużej przypisanego,
  aktywnego handlowca organizacji, który dostaje powiadomienie — albo do nikogo,
  gdy organizacja żadnego nie ma;
- ma w tytule numer dokumentu i nazwę organizacji;
- jest powiązana z dokumentem, a jej wartość jest z niego **wyliczana** (patrz
  *Zapytania ofertowe i wartość wyliczana*), w walucie dokumentu;
- zapisuje, skąd pochodzi: `source` ma wartość `order` albo `quote_request`;
- otrzymuje wartości pól niestandardowych dokumentu dla każdego pola zamówienia
  lub zapytania ofertowego z włączoną opcją **Przenoś wartość do: Szansa
  sprzedażowa** (zob. *Pola niestandardowe*).

Co **nie** jest tworzone:

- nic dla dokumentu, który jest już powiązany z szansą;
- nic dla zamówienia, które zapisuje zapytanie ofertowe powiązane z szansą —
  zamówienie dołącza do tej szansy, niezależnie od ustawień (zob. *Wiązanie
  zapytań ofertowych*);
- nic dla dokumentów, które istniały przed włączeniem ustawienia;
- nic, gdy moduł CRM jest wyłączony, i nic później dla dokumentów złożonych w
  tym czasie;
- nic dla zamówienia ani zapytania ofertowego utworzonego z poziomu szansy:
  taki dokument zostaje powiązany z tą szansą, niezależnie od ustawień (zob.
  *Tworzenie zamówienia albo zapytania ofertowego z poziomu szansy*).

Zamówienie albo zapytanie ofertowe, które administrator tworzy w imieniu
klienta na ekranie samego dokumentu, jest dokumentem jak każdy inny i dostaje
swoją szansę.

Każdy dokument dostaje co najwyżej jedną szansę, bez względu na to, ile razy
jego złożenie zostanie ogłoszone.

Szansa dla zapytania ofertowego nie ma kanału sprzedaży, a jej ustawienie jest
odczytywane dla całej platformy, nie dla kanału: moduł Zapytań ofertowych nie
publikuje kanału, w którym zapytanie zostało przesłane.

## Tryb prowadzony ofertą: jedna szansa sprzedażowa na ofertę {#quote-led-mode}

W trybie prowadzonym ofertą każda sprzedaż zaczyna się od oferty (zapytania ofertowego). Każda
nowa oferta dostaje własną szansę sprzedażową, tworzoną i przesuwaną przez system, a operator
prowadzi sprzedaż na stronie samej oferty. Tryb to ustawienie `crm.quote_led_mode` (*Jedna szansa
sprzedażowa na ofertę (tryb prowadzony ofertą)*) w grupie *CRM* na ekranie **Ustawienia**
platformy. Domyślnie jest **wyłączone**, obowiązuje dla całej platformy i wymaga modułu Zapytań
ofertowych.

Dopóki jest wyłączone, CRM działa dokładnie tak, jak opisuje to reszta tej strony. Nic z tej
sekcji nie zaczyna działać, zanim administrator go nie włączy.

### Co robi tryb

- **Każda oferta utworzona od tej chwili dostaje jedną szansę sprzedażową**: oferta przesłana
  przez klienta, oferta zapisana albo utworzona i udostępniona przez administratora, oferta
  utworzona przez inny moduł, *Klonuj do oferty* z zamówienia i *Prześlij ponownie* klienta.
  Szansa jest powiązana tylko z tą ofertą, a oferta nigdy nie dostaje drugiej.
- **Istniejące oferty nie dostają żadnej** — ani teraz, ani później. Włączenie trybu niczego dla
  nich nie tworzy.
- Szansa przejmuje z oferty organizację, kontakt (konto klienta oferty), płatnika, walutę, kanał
  sprzedaży, projekt oraz wartości pól niestandardowych, których pole istnieje dla szans pod tym
  samym kodem. Jej tytuł to numer oferty i nazwa organizacji, a wartość jest wyliczana z oferty i z
  zamówienia złożonego na jej podstawie, liczonych raz.
- **Właścicielem jest operator przypisany do oferty**, a gdy go nie ma — operator, który ofertę
  utworzył, a gdy i tego nie ma — domyślna reguła przypisania organizacji (zapytanie klienta,
  *Klonuj do oferty*). Właściciel podąża za każdym późniejszym przepisaniem oferty, a kontakt,
  nabywca, płatnik i powiązania z projektami podążają za ofertą w ciągu minuty. Każda zmiana
  trafia do historii szansy.
- Ustawienie `crm.auto_create_from_quote_requests` nie jest czytane, gdy tryb jest włączony: tryb
  je obejmuje, o czym mówi ekran ustawień. `crm.auto_create_from_orders` nadal działa dla zamówień
  złożonych nie z oferty.
- Oferta, dla której nie udało się utworzyć szansy (bez waluty albo po błędzie), i tak powstaje.
  Błąd jest zapisywany w logu w całości i ponawiany w tle, z rosnącą przerwą, przez najwyżej dobę;
  strona oferty pokazuje, że nie ma ona zapisu sprzedaży.

### Na stronie oferty

Operator, który może otworzyć ofertę i ma `crm:read`, widzi na niej zakładki szansy: *Wydarzenia*
(z przypomnieniami), *Notatki*, *Wiadomości*, *Załączniki*, historię zmian CRM i każdą inną
zakładkę, którą moduł dodaje do ekranu szansy. Działają jak na ekranie szansy: `crm:write` dodaje
i zmienia, wzmianki i przypomnienia działają tak samo. Panel boczny oferty pokazuje etap,
właściciela, wartość, tagi i pola niestandardowe szansy; tagi i pola niestandardowe edytuje się
tam. Panel podąża za ofertą bez przeładowania strony: kilka sekund po jej udostępnieniu, zmianie,
zatwierdzeniu albo anulowaniu na tej stronie pokazuje nowy etap, właściciela i wartość. Operator bez `crm:read` widzi stronę oferty tak, jak bez CRM.

**Załączniki szansy są prywatne.** Operator może dołączyć tam dowolny plik, także oryginalne
zapytanie klienta. Żadna notatka, wiadomość, załącznik ani nazwa załącznika nie trafia do klienta:
ani do sklepu, ani do e-maila do klienta, ani do PDF oferty, ani do webhooka.

### Czego operatorzy już nie robią

- Nie ma *Nowej szansy*: pozycja *Szanse sprzedażowe* w menu bocznym zmienia się w **Tablicę
  ofert**, paleta poleceń zamiast listy, tablicy i *Nowej szansy* proponuje *Tablicę ofert*, a
  lista szans otwiera tablicę. Odnośnik do szansy oferty — wzmianka, panele organizacji i
  zamówienia, paleta — otwiera jej ofertę. Operator, który nie może otwierać ofert, widzi numer
  oferty bez odnośnika. Tablica, oba panele, kalendarz i analityka nazywają ofertę
  *Oferta #2* i nie pokazują numeru szansy; szansa bez oferty zachowuje własny numer.
- Serwer odmawia, z `409` i kodem `CRM_QUOTE_LED_MANAGED` (`details.code` nazywa czynność):
  utworzenia szansy (`create`), powiązania z nią dokumentu (`link`), a w przypadku szansy oferty
  także zmiany właściciela (`owner`), wpisania wartości ręcznie (`value`), zmiany pola, którym
  zarządza oferta (`managed_field`), przeniesienia do etapu zamykającego lub z niego
  (`closing_stage`), przeniesienia do etapu, który ustawia wyzwalacz `shared` (`shared_stage`), i
  usunięcia (`delete`). Tablica nie proponuje tych przeniesień na karcie oferty. Oferta wysłana
  klientowi poza sklepem, na przykład jako PDF e-mailem, nie przesuwa karty: trzeba ją też udostępnić.
- Szansa, która istniała przed włączeniem trybu, jest **klasyczna** i nadal można z nią pracować:
  edytować, przepisywać, przesuwać i zamykać ręcznie. Odmawia się dla niej tylko `create` i `link`.
- Tablica, kalendarz i analityka zostają. Szansa w etapie rodzaju *zamknięta — bez wyniku* nie
  liczy się w analityce ani jako wygrana, ani jako przegrana.

### Etapy podążają za ofertą: wyzwalacze ofert

Postęp oferty przesuwa jej szansę według **mapowania wyzwalaczy**, na zakładce *Wyzwalacze ofert*
w **CRM → Konfiguracja** (`crm:configure`):

| Wyzwalacz | Kiedy działa | Etap zakładany przy włączeniu |
| --- | --- | --- |
| `shared` | operator udostępnia ofertę albo pierwszy raz odpowiada na zapytanie klienta | *Oferta udostępniona* (otwarty) |
| `accepted` | klient akceptuje albo operator zatwierdza | *Wygrana* |
| `converted` | z oferty zostaje złożone zamówienie | *Wygrana* |
| `rejected` | klient odrzuca ofertę | *Przegrana* |
| `canceled` | operator anuluje ofertę, którą klient widział | *Przegrana* |
| `draft_discarded` | operator anuluje nigdy nieudostępniony szkic | *Szkic odrzucony* (bez wyniku) |
| `superseded` | oferta zostaje zamknięta ze statusem *Zastąpione* przez udostępnienie nowszej oferty utworzonej na jej bazie | *Zastąpiona* (bez wyniku) |
| `expired` | oferta wygasa | *Oferta wygasła* (przegrana) |

Inny moduł może dodać własny wyzwalacz. Wyzwalacz bez etapu niczego nie przesuwa. Każde
przesunięcie nazywa swój wyzwalacz w historii szansy; przesunięcie, na które workflow nie pozwala,
jest zapisywane i pomijane. Wyzwalacz nigdy nie otwiera ponownie zamkniętej szansy, a pierwszy
osiągnięty etap zamykający — przez wyzwalacz albo przez mapowanie statusów zamówień — jest
ostateczny.

**Pierwsze włączenie zakłada to, czego brakuje**, jeden raz: etapy *Oferta udostępniona*,
*Wygrana*, *Przegrana*, *Oferta wygasła*, *Zastąpiona* i *Szkic odrzucony*, powyższe mapowanie oraz
przejścia z każdego otwartego etapu, których mapowanie potrzebuje. Etap, który już istnieje pod
tym samym kodem, jest używany i nie jest zmieniany. Wyłączenie i ponowne włączenie trybu niczego
nie zakłada, nawet jeśli założony etap usunięto. Etapu, na który wskazuje wyzwalacz, nie można
usunąć (`409 CRM_STATUS_IN_TRIGGER_MAPPING`).

**`superseded` w instalacji, która włączyła tryb, zanim ten wyzwalacz powstał: zmapuj go ręcznie.**
Tylko pierwsze włączenie mapuje `superseded` na etap *Zastąpiona*. Tam, gdzie tryb był już raz
włączony — zanim ten wyzwalacz doszedł — etap istnieje, ale wyzwalacz pozostaje niezmapowany, a
szansa zastąpionej oferty nie przesuwa się, dopóki administrator nie zmapuje go na zakładce
*Wyzwalacze ofert*. Tak samo jest, gdy istnieje etap o kodzie `superseded` innego rodzaju niż
*zamknięta — bez wyniku*: zakładanie zostawia wyzwalacz niezmapowany.

**Oferta utworzona na podstawie innej** (zob. stronę modułu Zapytania ofertowe) dostaje własną szansę,
jak każda nowa oferta, i nigdy nie dołącza do szansy swojej oferty bazowej. Gdy jej udostępnienie
zamyka ofertę bazową, wyzwalacz `superseded` przesuwa szansę oferty bazowej, jeden raz; pominięte
przesunięcie zostaje później zastosowane przez nadrabianie w tle, na podstawie statusu oferty.
Szansa już zamknięta — także wygrana, dla oferty zaakceptowanej przez klienta — nie jest
przesuwana.

**Zamknięta — bez wyniku** to czwarty rodzaj etapu, obok otwartego, wygranej i przegranej: zamyka
szansę ani jako wygraną, ani jako przegraną (*Zastąpiona*, *Szkic odrzucony*). Etap tego rodzaju
można utworzyć tylko przy włączonym trybie.

### Wyłączenie trybu i ponowne włączenie

- **Wyłączenie**: nic nie jest usuwane, zamykane, przepisywane ani odłączane. Każda oferta
  zachowuje swoją szansę, która staje się zwykłą szansą: jest na liście, przesuwa się ją, zamyka i
  przepisuje ręcznie, a wyzwalacze już jej nie przesuwają. Strona oferty pokazuje panel boczny
  opisany w *Szansa na ekranie zamówienia i zapytania ofertowego* i żadnych zakładek CRM. Oferty
  utworzone przy wyłączonym trybie nie dostają szansy — ani wtedy, ani później.
- **Ponowne włączenie**: wcześniejsze pary znów są szansami ofert, a to, co zrobiono z nimi przy
  wyłączonym trybie (inny dokument, wartość wpisana ręcznie, zamknięcie), zostaje. Nowe oferty
  dostają szanse.
- **Przy wyłączonym module CRM** tryb nie działa: żadna szansa nie powstaje, strona oferty nie
  pokazuje niczego z CRM, a dla ofert utworzonych w tym czasie nic nie powstaje także później.

### Dla integratorów

- Każda zmiana statusu wysyła `crm.opportunity.status_changed.v2` obok `.v1`, a zamykająca —
  `crm.opportunity.closed.v2` obok `.v1`, bez względu na tryb. Zobacz *Powiadamianie innych
  systemów: webhooki*.
- `GET /api/v1/admin/crm/quote-requests/:quoteRequestId/pairing` (`crm:read`) odpowiada szansą
  oferty: `state` `off` przy wyłączonym trybie, `none`, `created` z `opportunityId` albo stan
  parowania, które jeszcze czeka, nie powiodło się, zostało pominięte, porzucone albo odłączone.
  Klasyczna szansa powiązana z ofertą to `none` z `legacy: true`.
- `GET` i `PUT /api/v1/admin/crm/quote-trigger-mappings` (`crm:configure`) czytają i ustawiają
  mapowanie. Przy wyłączonym trybie albo bez Zapytań ofertowych obie odpowiadają
  `409 CRM_QUOTE_LED_OFF`.
- Odpowiedzi o szansie dostają `quoteRequest` i `quoteLed: true` dla szansy oferty w trybie oraz
  `payerOrganization`, gdy ma płatnika. Odpowiedzi o klasycznej szansie się nie zmieniają.
- Rodzaj etapu w API administracyjnym (`kind` statusu, filtr `state` listy, `closedKind`) może
  mieć wartość `closed`. Klient spotka ją dopiero, gdy operator utworzy taki etap w trybie.
- `opportunityCommandPort.applyQuoteTrigger(quoteRequestId, trigger)` stosuje wyzwalacz
  zarejestrowany przez inny moduł i zwraca wynik. Siedem wbudowanych wyzwalaczy działa tylko na
  podstawie zdarzeń samej oferty.

## Tworzenie zamówienia albo zapytania ofertowego z poziomu szansy

Na karcie **Powiązania** szansy sekcja *Powiązane zamówienia* ma przycisk
**Utwórz zamówienie**, a sekcja *Powiązane zapytania ofertowe* — przycisk
**Utwórz zapytanie ofertowe**. Każdy otwiera własny ekran tworzenia platformy —
ten z **Zamówień** albo z **Zapytań ofertowych** — od razu zawężony do
organizacji szansy: wyszukiwanie klienta podpowiada osoby z tej organizacji,
osoba kontaktowa szansy jest już wybrana, a w zamówieniu także jej kanał
sprzedaży.

Wypełnij ekran jak zwykle i zapisz. Wracasz do szansy, na jej kartę
**Powiązania**, która informuje, że nowy
dokument jest właśnie wiązany, a potem — że został powiązany; od tej chwili
jest na jej liście, a w historii zmian ma oznaczenie *Utworzono z tej szansy*.
Tak utworzone zamówienie podąża za statusem szansy jak każde powiązane
zamówienie, a oba rodzaje dokumentów liczą się do wartości wyliczanej.
Po powiązaniu dokument otrzymuje wartości pól niestandardowych szansy dla
każdego pola szansy z włączoną opcją **Przenoś wartość do: Zamówienie** albo
**Przenoś wartość do: Zapytanie ofertowe**, wyłącznie do swoich pustych pól
(zob. *Pola niestandardowe*).

Czego się spodziewać:

- **Bez drugiej szansy.** Przy włączonym tworzeniu automatycznym dokument
  utworzony z poziomu szansy zostaje powiązany z tą szansą i nie dostaje
  własnej.
- **Tylko ta sama organizacja.** Ekran tworzenia pozwala wybrać dowolnego
  klienta, którego widzisz. Jeśli zapiszesz dokument dla klienta innej
  organizacji, dokument powstanie, ale **nie** zostanie powiązany: po powrocie
  szansa o tym informuje i podaje odnośnik do dokumentu. W samej szansie nic
  się nie zmienia i żadna wartość pola niestandardowego nie jest przenoszona.
- **Kto widzi przyciski.** *Utwórz zamówienie* wymaga `crm:write` i
  `orders:write`; *Utwórz zapytanie ofertowe* wymaga `crm:write` i
  `rfqs:handle`. Ekrany tworzenia wyszukują też klientów, co wymaga
  `customers:read`.
- **Wersja zapytania ofertowego zmienia się jeszcze raz.** Wartości są
  przenoszone tuż po tym, jak żądanie utworzenia odpowiedziało, w osobnym
  zapisie zapytania ofertowego, a przeniesienie, które wypełnia pole, podnosi
  `version` zapytania. Klient, który edytuje nowe zapytanie z wersją zwróconą w
  odpowiedzi na utworzenie, dostaje wtedy `409 VERSION_CONFLICT`: odczytaj
  zapytanie ponownie i wyślij wersję, którą zwraca teraz. Przeniesienie, które
  niczego nie wypełnia, nie zmienia wersji.
- **Gdy moduł Zapytań ofertowych jest wyłączony**, przycisku *Utwórz zapytanie
  ofertowe* nie ma. *Utwórz zamówienie* działa bez zmian.
- **Gdy moduł CRM jest wyłączony**, ekrany tworzenia działają dokładnie tak
  jak zawsze i nic nie jest wiązane — ani wtedy, ani później.

Dla integratorów: powiązanie tworzą subskrybenci modułu nasłuchujący zdarzeń
`order.created.v1` i `rfq.created_by_admin.v1`, na podstawie pola `origin`,
które te zdarzenia niosą — `{ type: 'crm_opportunity', id: <id szansy> }`.
Moduły Zamówień i Zapytań ofertowych przekazują tę wartość dalej, nie czytając
jej. Moduł CRM wiąże tylko wtedy, gdy szansa istnieje i należy do tej samej
organizacji co dokument oraz — tam, gdzie zdarzenie wskazuje administratora,
który utworzył dokument, jak robi to zdarzenie zapytania ofertowego — gdy ten
administrator ma dostęp do organizacji szansy; w przeciwnym razie zapisuje
ostrzeżenie w logu i traktuje dokument jak utworzony bez pola `origin`.
Zdarzenie dostarczone dwukrotnie wiąże raz. Żaden punkt końcowy modułu CRM nie
bierze w tym udziału, a samodzielne wysłanie `origin` w żądaniu do
któregokolwiek z punktów końcowych tworzenia ma ten sam skutek.

## Historia zmian

Każda szansa sprzedażowa ma historię tego, co się z nią działo, od najnowszych
wpisów: jej utworzenie, każda edycja, każda zmiana statusu, każde powiązanie i
odwiązanie zamówienia lub zapytania ofertowego, każde przypisanie, zmiana
etykiet, notatka, wiadomość, załącznik i wydarzenie.

Każdy wpis mówi, **kiedy**, **co** (`action`), **kto** (`actor`) oraz jaki był
stan **przed** i **po**:

- `actor.kind` ma wartość `admin` z identyfikatorem i imieniem osoby, `customer`
  dla zmiany, którą klient zrobił w sklepie, bez podania kto, albo
  `system` — nikt nie zrobił tego ręcznie: szansę przesunęło zamówienie albo
  szansa została utworzona automatycznie;
- zmiana statusu zawiera `before.status` i `after.status`, przyczynę
  (`after.cause`: `manual`, `order_status` albo `system`), zamówienie, które ją
  spowodowało, jeśli było nim zamówienie (`after.causeOrderId`), oraz wpisany
  przez kogoś powód;
- edycja zawiera pola w brzmieniu sprzed zmiany i po niej;
- utworzenie szansy dla dokumentu albo dołączenie zamówienia z jego zapytania
  ofertowego, które przeniosło lub pominęło wartości pól niestandardowych,
  zawiera `after.customFieldCarry`: `source` (`entityType` `order` albo
  `quote_request`, `recordId`), `carried` (wypełnione klucze) i `skipped` (po
  jednym `{ key, reason, label }` na każde nieprzeniesione pole). Same
  przeniesione wartości są w `after.customFieldValues` — dla czytającego z
  uprawnieniem `custom_fields:read`.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/opportunities/:id/history` | `crm:read` | Historia zmian, od najnowszych. `limit` (domyślnie 50, najwyżej 200) i `cursor` służą do stronicowania. |

Historia zmian to ślad audytowy platformy dla tej szansy, więc nie może
rozminąć się z tym, co się wydarzyło — a **każdy, kto może czytać szansę, może
czytać jej historię**. Uprawnienie otwierające dziennik audytu całej platformy
nie jest potrzebne.

**Wartości pochodzą z samej szansy, nie z dziennika audytu.** Dziennik audytu
całej platformy czyta każdy, kto ma `audit_log:read`, bez względu na to, które
organizacje widzi, dlatego wpis szansy w nim mówi, co się zmieniło, i nie
zawiera żadnych wartości: tytułu, opisu, wartości, waluty, osoby kontaktowej,
organizacji, nazwy etykiety, wartości pola niestandardowego, powodu, nazwy
wydarzenia ani nazwy pliku. Są one przechowywane przy szansie, zapisywane w tym
samym kroku co wpis, a historia zmian wstawia je z powrotem do `before` i
`after` dla czytającego, który może czytać szansę. Wpisy zapisane przed tą
zmianą nadal mają wartości w dzienniku audytu i historia pokazuje je tak, jak
zostały zapisane.

Siedem rzeczy, o których warto wiedzieć:

- **Wartości pól niestandardowych wymagają `custom_fields:read`.** `before` i
  `after` wpisu zawierają wartości pól niestandardowych szansy
  (`customFieldValues`) tylko dla czytającego, który ma także
  `custom_fields:read`; dla każdego innego serwer pomija ten element w każdym
  wpisie, a reszta wpisu jest taka, jak została zapisana. `customFieldCarry`
  zostaje dla każdego czytającego: nazywa pola, powody i etykiety, nigdy
  wartości. Rola z samym `crm:read` nie odczytuje więc już wartości pól
  niestandardowych przez historię zmian.
- Notatka albo wiadomość jest w historii jako fakt, że została napisana,
  zmieniona albo usunięta — przez kogo i jak była długa. Jej treści tam nie
  ma: czyta się ją na kartach *Notatki* i *Wiadomości*.
- Wydarzenie jest w historii z nazwą i godzinami, ale nigdy z treścią opisu.
  Wysłanie przypomnienia nie jest wpisem.
- Przeliczenie wartości wyliczanej nie jest wpisem: wpisem jest zmiana, która
  je spowodowała — powiązanie, status zamówienia.
- Edycja, która niczego nie zmienia, nie jest wpisem. Zapisanie pola z
  wartością, którą już ma — ten sam tytuł otoczony spacjami, `120.5` zamiast
  `120.50`, te same tagi w innej kolejności, te same wartości pól
  niestandardowych — niczego nie zapisuje i zostawia wersję bez zmian,
  niezależnie od tego, czy przyszła z ekranu, czy z innego modułu.
- Wpis, który zawiera opis — utworzenie szansy, edycja opisu — zawiera także
  `references`, dokładnie tak jak sama szansa: jak nazywają się osoby,
  zamówienia i produkty wspomniane w tym tekście, dla czytającego. Tekst jest
  zwracany tak, jak został zapisany.
- Historia sięga 499 wpisów wstecz. Gdy szansa ma ich więcej, ostatnia strona
  zwraca `"truncated": true` obok `pagination`, a karta informuje, że istnieją
  wcześniejsze zmiany, które nie są pokazane; w przeciwnym razie wartość to
  `false`, a karta informuje, że to cała historia. `hasMore` oznacza wyłącznie
  to, że jest następna strona, o którą można zapytać.

Na ekranie **Dziennik audytu** całej platformy te same wpisy są pokazywane
wśród wszystkich pozostałych, jako te same zdania, z nazwami zmienionych pól
(`changedFields`, `changedCustomFields`) tam, gdzie historia zmian pokazuje
wartości. Szansa jest tam nazywana swoim numerem.

W Admin UI historia to karta **Historia zmian** szansy sprzedażowej. Każdy
wpis jest zdaniem — *Zmieniono status szansy sprzedażowej*, *Dodano notatkę* —
z informacją, kto i kiedy to zrobił. Zmiana statusu pokazuje oba statusy z
nazwy; jeśli spowodowało ją zamówienie, wpis wskazuje to zamówienie i prowadzi
do niego. Edycja wymienia zmienione pola: jak było i jak jest. Wartości pól
niestandardowych są wymienione po jednej w wierszu, pod własnymi etykietami pól,
osobie z uprawnieniem `custom_fields:read`; dla każdego innego historia nie
zawiera wartości pól niestandardowych, więc nie są wymieniane. Status zamówienia
jest pokazywany z nazwy, wyłącznie osobie z uprawnieniem `orders:read`.
Zmieniony opis jest pokazywany jako same słowa, bez znaczników formatowania:
wspomniana w nim osoba, zamówienie albo produkt są pokazywane z nazwy, nigdy
jako znacznik. Przycisk
*Pokaż wcześniejsze zmiany* wczytuje kolejną stronę.

**Wartości nieprzeniesione.** Wpis utworzenia albo dołączenia, w którym
pominięto wartości pól niestandardowych, brzmi *Nie przeniesiono z
zamówienia:* albo *Nie przeniesiono z zapytania ofertowego:*, a pod nim jest po
jednej linii na każde pominięte pole, z powodem — szansa sprzedażowa nie ma
pola o tym kluczu, jej pole ma inny typ, jej pole jest widoczne dla klientów, a
pole źródłowe jest wewnętrzne, albo wartość nie pasuje do jej pola. Pole jest
nazwane **etykietą pola zamówienia lub zapytania ofertowego z chwili
pominięcia**, w Twoim języku, a te linie widzi
**każdy, kto może czytać szansę** — nie potrzeba do nich `custom_fields:read` i
nie zawierają żadnej wartości. Same wartości pozostają, jak wyżej, dostępne
tylko z `custom_fields:read`. Wpis zapisany, zanim zaczęto przechowywać
etykiety, nazywa pole jego obecną etykietą, gdy to możliwe, a w przeciwnym
razie kluczem. Wartości przeniesione bez problemu widać jako linie pól
niestandardowych wpisu, jak każdą inną ich zmianę.

## Tekst sformatowany

Opis szansy sprzedażowej, notatkę, wiadomość i opis wydarzenia pisze się
w **edytorze formatowania**. Pasek narzędzi nad polem formatuje zaznaczenie,
a każdy jego przycisk pokazuje, czy tekst w miejscu kursora ma już dane
formatowanie:

| Przycisk | Klawiatura (**Cmd** na Macu) |
| --- | --- |
| **Pogrubienie** | **Ctrl+B** |
| **Kursywa** | **Ctrl+I** |
| **Przekreślenie** | **Ctrl+Shift+S** |
| **Lista punktowana** | **Ctrl+Shift+8** albo `- ` na początku wiersza |
| **Lista numerowana** | **Ctrl+Shift+7** albo `1. ` na początku wiersza |
| **Odnośnik** | — |

**Odnośnik** prosi o adres. Przyjmowany jest tylko adres zaczynający się od
`http://`, `https://` albo `mailto:`; każdy inny jest odrzucany z komunikatem
i nic nie zostaje podlinkowane.

W opisie, notatce i wiadomości skróty z `@` oraz przyciski **Wspomnij osobę**,
**Wstaw dokument** i **Wstaw produkt** działają jak dotąd (zob. niżej). Opis
wydarzenia też jest sformatowany, ale nie przyjmuje wzmianek.

Wszędzie, gdzie tekst się czyta — na karcie *Przegląd*, na kartach *Notatki*
i *Wiadomości*, na karcie *Wydarzenia* — widać jego formatowanie, a odnośnik
otwiera się w nowej karcie.

**Dla integratorów.** API nadal przyjmuje i zwraca **ciąg znaków**, a nie HTML
ani drzewo dokumentu. Formatowanie to mały podzbiór Markdown zapisany w tym
ciągu, obok znaczników odwołań z następnej sekcji:

| Zapis | Znaczenie |
| --- | --- |
| `**tekst**` | pogrubienie |
| `_tekst_` | kursywa — nigdy wewnątrz słowa, więc SKU takie jak `ABC_1_X` zostaje tak, jak je wpisano |
| `~~tekst~~` | przekreślenie |
| `- pozycja` | pozycja listy punktowanej |
| `3. pozycja` | pozycja listy numerowanej, zaczynającej się od tego numeru |
| `[etykieta](https://…)` | odnośnik — tylko `http`, `https` albo `mailto`; każdy inny adres jest czytany jako zwykłe znaki |
| `\*`, `\_`, `\~`, `\[`, `\]`, `\\` | sam znak |

Każdy wiersz jest blokiem. **HTML nigdy nie jest zapisywany**, a ekran rysuje
tekst własnymi elementami. Tekst napisany, zanim pojawiło się formatowanie, nie
ma tych znaczników i czyta się dokładnie tak jak wcześniej — jako zwykłe
akapity; niczego nie migrowano. Gramatyka należy do `@endora-commerce/contracts`:
`parseOpportunityRichText` czyta tekst jako bloki, `formatOpportunityRichText`
zapisuje bloki z powrotem, a `opportunityRichTextToPlain` zwraca same słowa bez
znaczników — to, co pokazuje e-mail, powiadomienie albo historia zmian.

Limity długości liczą zapisany ciąg razem ze znacznikami: opis do 20 000
znaków, notatka albo wiadomość do 10 000, opis wydarzenia do 5000.

## Odwołania do produktów, zamówień, zapytań ofertowych, zadań, szans sprzedażowych i projektów

Opis szansy sprzedażowej, notatka i wiadomość mogą wspominać **produkt**,
**zamówienie**, **zapytanie ofertowe**, **zadanie**, inną **szansę
sprzedażową** albo **projekt**. Wzmianka to znacznik w tekście:

```text
[[product:<identyfikator produktu>]]
[[order:<identyfikator zamówienia>]]
[[quote_request:<identyfikator zapytania ofertowego>]]
[[task:<identyfikator zadania>]]
[[opportunity:<identyfikator szansy sprzedażowej>]]
[[project:<identyfikator projektu>]]
```

To ten sam standard odwołań, którego używają moduły Projekty i Zadania, więc
tekst czyta się tak samo na każdym ekranie. Teksty napisane, zanim można było
wspominać zapytania ofertowe, zadania, szanse sprzedażowe i projekty, pozostają
bez zmian: ich znaczniki są podzbiorem powyższych.

Tekst jest zapisywany i zwracany dokładnie tak, jak został napisany — jako ciąg
znaków ze znacznikami odwołań i formatowania z sekcji *Tekst sformatowany*,
nigdy jako HTML. Obok każdego
takiego tekstu API zwraca `references`: jeden wpis na każdy wspomniany cel,
w kolejności występowania, każdy raz.

```json
{
  "type": "product",
  "id": "5d0c…",
  "available": true,
  "label": "Folia stretch 500 mm",
  "url": "/catalog/products/5d0c…"
}
```

- `label` to **aktualna** nazwa produktu w języku czytającego albo numer
  zamówienia, zapytania ofertowego, zadania, szansy sprzedażowej lub projektu —
  sprawdzane przy każdym odczycie tekstu, więc produkt po zmianie nazwy pokazuje
  nową nazwę.
- `url` to miejsce, do którego wzmianka prowadzi w Admin UI — `/catalog/products/…`,
  `/orders/…`, `/quote-requests/…`, `/tasks/…`, `/crm/opportunities/…` albo
  `/projects/…`.
- Dostępne **zamówienie** ma także obiekt `order`: to, co czytający widzi obok
  jego numeru.

  ```json
  {
    "type": "order",
    "id": "9b2e…",
    "available": true,
    "label": "ORD-2026-000184",
    "url": "/orders/9b2e…",
    "order": {
      "status": "processing",
      "total": "12480.00",
      "currency": "PLN",
      "placedAt": "2026-10-14T09:12:00.000Z",
      "customerName": "Hurtownia Nowak sp. z o.o."
    }
  }
  ```

  `status` to kod statusu zamówienia, `total` — jego kwota jako ciąg dziesiętny,
  `customerName` — firma z danych do faktury, a gdy jej nie ma, odbiorca
  z danych do faktury; `null`, gdy nie ma żadnego z nich. Produkt, zapytanie
  ofertowe, zadanie, szansa sprzedażowa, projekt i osoba nie mają takiego
  obiektu.
- Produkt, który już nie istnieje, zamówienie organizacji niedostępnej dla
  czytającego, zapytanie ofertowe albo zadanie, które zniknęło lub którego
  czytający nie może zobaczyć, a także zapytanie ofertowe albo zadanie, gdy moduł
  Zapytania ofertowe albo Zadania jest wyłączony, wracają z `"available": false`,
  **bez nazwy i bez odnośnika**. Tak samo szansa sprzedażowa, która zniknęła,
  oraz projekt, który zniknął, którego czytający nie może zobaczyć albo którego
  moduł jest wyłączony. Wzmianka zostaje w tekście; nic o jej celu nie jest
  pokazywane. Zadanie jest ukryte także wtedy, gdy rekord, do którego należy —
  na przykład projekt — jest niedostępny dla czytającego, a cudze zadanie
  prywatne i cudzy szkic — zawsze.

Znacznik, który nie jest poprawny — nieznany typ, coś, co nie jest
identyfikatorem — jest po prostu tekstem.

`references` znajduje się na szansie (dla jej `description`) oraz na każdej
notatce i wiadomości (dla jej `body`). Nie ma osobnego punktu końcowego.

W Admin UI pole opisu oraz pola notatki i wiadomości mają pod sobą przyciski,
wśród nich **Wstaw dokument** i **Wstaw produkt**. Każdy otwiera
wyszukiwarkę; wybranie
wyniku wstawia go do tekstu w miejscu kursora — **jako nazwę, nigdy jako
znacznik**: podczas pisania pole pokazuje numer dokumentu albo nazwę produktu
jako małą etykietę, a znacznik jest tylko tym, co zostaje zapisane. Po zapisaniu
tekst pokazuje w tym miejscu tę nazwę jako odnośnik, a dla celu, który zniknął
albo którego nie możesz zobaczyć — *Produkt niedostępny* /
*Zamówienie niedostępne* / *Zapytanie ofertowe niedostępne* /
*Zadanie niedostępne* / *Szansa sprzedażowa niedostępna* /
*Projekt niedostępny* — zarówno w zapisanym tekście, jak i w polu otwartym
do edycji; to, czego nie widzisz, jest zapisywane z powrotem bez zmian. Nazwę
widzi tylko osoba, która mogłaby otworzyć sam cel: numer zamówienia wymaga
`orders:read`, numer zapytania ofertowego — `rfqs:read` albo `rfqs:handle`, numer zadania —
`tasks:read`, numer szansy sprzedażowej — `crm:read`, numer projektu —
`projects:read` i widoczności samego projektu, a nazwa produktu —
`catalog:read`.

**Zamówienie mówi więcej przy odczycie.** W zapisanym tekście wspomniane
zamówienie jest pokazywane jako jego numer — odnośnik otwierający zamówienie
w tej samej karcie, którego **Wstecz** wraca do szansy — a za nim jego status,
kwota, data złożenia i klient (firma z danych do faktury, a gdy jej nie ma,
odbiorca). Obok jest mała, osobna ikona — nazwana *Otwórz zamówienie
ORD-2026-000184 w nowej karcie* po wskazaniu jej kursorem i dla czytnika
ekranu — która otwiera je w nowej karcie.

*Wstaw produkt* przeszukuje katalog i widzi go rola, która ma także
`catalog:read`. *Wstaw dokument* przeszukuje **jedną listę dokumentów**,
pogrupowaną **Zamówienia · Zapytania ofertowe · Zadania · Szanse sprzedażowe ·
Projekty** — tę samą, którą oferują moduły Projekty i Zadania:

- **Zamówienia** i **Zapytania ofertowe** wyłącznie organizacji tej szansy —
  na formularzu tworzenia organizacji tam wybranej; bez niej żadna z tych grup
  nie jest proponowana;
- **Zadania** — każde, które możesz zobaczyć;
- **Szanse sprzedażowe** — każda, po numerze albo tytule — to własne rekordy
  tego modułu;
- **Projekty** — każdy, który możesz zobaczyć, po numerze albo tytule;
- każda grupa poza *Szansami sprzedażowymi* tylko dla roli, która ma także
  uprawnienie, z jakim czyta ją jej moduł — `orders:read`, `rfqs:read` albo `rfqs:handle`,
  `tasks:read`, `projects:read` — i tylko wtedy, gdy ten moduł jest włączony.
  Rola bez żadnego z tych uprawnień nie widzi przycisku, a więc nie
  widzi też grupy *Szanse sprzedażowe*.

Znacznik wpisany albo wklejony ręcznie jest zapisywany bez żadnego z tych
uprawnień, a osobie bez uprawnienia pokazuje się jako niedostępny.

## Wspominanie osoby, dokumentu albo produktu przez @

Te same trzy pola — opis, notatka, wiadomość — przyjmują wzmiankę prosto z
klawiatury:

| Wpisz | Aby wspomnieć | Dostępne dla |
| --- | --- | --- |
| `@` | **osobę** — użytkownika Admin UI, który może czytać szanse sprzedażowe | każdego, kto pisze tekst |
| `@@` | **dokument** — zamówienie albo zapytanie ofertowe organizacji tej szansy, zadanie, szansę sprzedażową albo projekt — z pogrupowanej listy opisanej wyżej | każdemu, kto pisze tekst — grupa szans sprzedażowych jest oferowana zawsze; zamówienia, zapytania ofertowe, zadania i projekty tylko roli, która ma także odpowiednio `orders:read`, `rfqs:read` albo `rfqs:handle`, `tasks:read` albo `projects:read` |
| `@@@` | **produkt** | roli, która ma także `catalog:read` |

Wpisz `@` na początku tekstu albo po spacji, a lista otworzy się **tam, gdzie
piszesz** — pod tym wierszem albo nad nim, gdy poniżej nie ma miejsca; pisz
dalej, aby ją zawęzić — imię, nazwisko, numer zamówienia, zapytania ofertowego,
zadania, szansy sprzedażowej albo projektu, tytuł zadania, szansy albo
projektu, nazwa albo SKU produktu. **Strzałki** poruszają po liście, **Enter** albo **Tab** wybiera,
**Escape** zamyka ją i zostawia to, co wpisano. Wybór zastępuje `@` i litery
po nim wzmianką — pokazywaną jako **@Tomasz Nowak**, jako numer dokumentu albo
jako nazwa produktu — a zdanie pisze się dalej:

```text
@Tomasz Nowak - przejmij temat
```

**Pole pokazuje nazwy, nigdy znaczniki** — dla wzmianki właśnie wybranej i dla
każdej, która już jest w tekście otwartym do edycji. Wzmianka zachowuje się jak
jeden znak: strzałki ją przeskakują, a **Backspace** albo **Delete** usuwa ją w
całości. Pole jest edytorem formatowania z sekcji *Tekst sformatowany*:
wklejona treść zachowuje tylko to formatowanie, które pole potrafi przechować,
a **Ctrl+Z** / **Ctrl+Shift+Z**
cofają i ponawiają zmiany, przy czym wzmianka to jeden krok. Znacznik wklejony
w postaci tekstowej (`[[order:…]]`) staje się etykietą — z nazwą, gdy pole ją
zna, a w przeciwnym razie jako *niedostępny*, dopóki tekst nie zostanie
zapisany i rozpoznany; wpisany znak po znaku zostaje takimi znakami, jakie
wpisano.
Szybko wpisane `@@` albo `@@@` otwiera tylko tę listę, o którą chodzi;
pojedynczy `@` otwiera listę osób po krótkiej chwili.

Znak `@` w środku wyrazu — adres e-mail — niczego nie otwiera, podobnie jak
`@`, po którym następuje spacja. Skrót, którego Twoja rola nie ma, zostawia
znaki dokładnie tak, jak je wpisano. Wiersz pod polem wymienia skróty, które
masz, a przycisk **Wspomnij osobę** obok *Wstaw dokument* i *Wstaw produkt*
robi to samo.

`@@` zastępuje swoje wcześniejsze znaczenie: przed standardem odwołań wspólnym z
Projektami wyszukiwał wyłącznie zamówienia organizacji.

Wzmianka o osobie jest zapisywana tak jak pozostałe, jako znacznik, i
wraca w `references`:

```text
[[admin_user:<identyfikator administratora>]]
```

```json
{
  "type": "admin_user",
  "id": "8a1f…",
  "available": true,
  "label": "Tomasz Nowak",
  "url": null
}
```

- `label` to **aktualne** imię i nazwisko osoby. Każdy, kto czyta tekst, widzi
  je jako **@Tomasz Nowak**, wyróżnione w zdaniu.
- `url` ma zawsze wartość `null`: wzmianka o osobie nie jest odnośnikiem.
- Osoba, która została w międzyczasie usunięta albo dezaktywowana, wraca z
  `"available": false`, bez imienia i nazwiska, i jest pokazywana jako *Osoba
  niedostępna*.

**Kogo można wspomnieć.** Lista proponuje aktywnych administratorów, którzy
mają `crm:read` i widzą organizację tej szansy — wzmianka to wezwanie, żeby
przyjść i spojrzeć, więc dotyczy tylko kogoś, kto może to zrobić.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/lookups/mentionable?q=…&organizationId=…` | `crm:write` | Osoby, które można wspomnieć w tekście, według imienia i nazwiska: `id`, `name`. Z `organizationId` — tylko osoby, które widzą tę organizację, i nikt, gdy nie widzi jej pytający. |

**Kto dostaje powiadomienie.** Gdy opis, notatka albo wiadomość zostają
zapisane, każda wspomniana osoba, **o której nie wspominał tekst zastępowany**,
dostaje jeden wpis na dzwonku powiadomień, z odnośnikiem do szansy:

```text
Anna Kowalska mentioned you in opportunity OPP-000042
```

- Wpis nazywa szansę jej numerem, a autora — imieniem i nazwiskiem. Nie zawiera
  niczego z treści.
- Jeden wpis na osobę przy jednym zapisie, niezależnie od tego, ile razy tekst
  ją wymienia. Ponowne zapisanie tego samego tekstu albo przeredagowanie go
  wokół tej samej wzmianki nie powiadamia nikogo; usunięcie wzmianki i
  przywrócenie jej powiadamia tę osobę ponownie.
- **Nikt nie dostaje powiadomienia o wspomnieniu samego siebie**, a wpis nie
  powstaje dla osoby, która nie ma `crm:read`, została dezaktywowana albo nie
  widzi organizacji szansy. Znacznik jest tekstem i można go wpisać ręcznie,
  dlatego rozstrzyga się to przy zapisie tekstu, a nie na liście.
- W wiadomości wspomniana osoba dostaje ten wpis **zamiast** wpisu, który
  dostaje uczestnik rozmowy — nie oba.
- Wpis jest wyświetlany w języku czytającego — wiersz powyżej to jego postać
  angielska — i nie powstaje, gdy moduł **Powiadomienia administratora** jest
  wyłączony; tekst jest zapisywany tak samo.

Wzmianka nie zmienia niczego więcej: nie przypisuje szansy, nie daje nikomu
dostępu do niej i nie jest częścią żadnego zdarzenia ani webhooka.

## Powiadamianie innych systemów: webhooki

Trzy rzeczy, które dzieją się z szansą sprzedażową, mogą być wysyłane do innego
systemu przez **webhooki** platformy: jej utworzenie, zmiana statusu i
zamknięcie. Na ekranie *Webhooki* pojawiają się wśród typów zdarzeń, które
subskrypcja może wybrać, i są dostarczane jak każdy inny webhook — podpisane,
ponawiane, widoczne na liście wysyłek.

| Typ zdarzenia | Wysyłane, gdy |
| --- | --- |
| `crm.opportunity.created.v1` | szansa zostaje utworzona — ręcznie albo automatycznie |
| `crm.opportunity.status_changed.v1` | szansa przechodzi do innego statusu, bez względu na to, co ją przesunęło |
| `crm.opportunity.closed.v1` | szansa wchodzi w status, który ją zamyka — jako wygraną albo przegraną |
| `crm.opportunity.status_changed.v2` | obok każdego `status_changed.v1`, z rodzajem etapu `closed` i przyczyną `quote_trigger` takimi, jakie są |
| `crm.opportunity.closed.v2` | obok każdego `closed.v1`; `outcome` może mieć wartość `closed` (ani wygrana, ani przegrana) |

Zamknięcie jako wygrana i jako przegrana to **jedno** zdarzenie: o tym, które,
mówi `outcome`. Przejście do statusu zamykającego wysyła zarówno
`status_changed`, jak i `closed`.

**`.v1` i `.v2`.** Zdarzenia `.v2` niosą te same pola co `.v1`, czytane bez projekcji zgodności
wstecznej: `fromKind`/`toKind` może mieć wartość `closed`, `cause` — `quote_trigger` (wtedy
`causeTrigger` i `causeQuoteRequestId` nazywają wyzwalacz i ofertę), a `reasonKind` mówi, skąd
pochodzi `reason` wyzwalacza: `operator_cancellation`, `trigger` (zdanie samego wyzwalacza) albo
`customer_rejection`, którego tekst nigdy nie jest wysyłany (`reason` to `null`). `.v1` się nie
zmienia: etap `closed` czyta się tam jako `lost`, a `quote_trigger` jako `system`. Oba są wysyłane
bez względu na tryb prowadzony ofertą; jeśli tryb nigdy nie był włączony, `.v2` nie niesie
niczego, czego nie mogłoby nieść `.v1`.

**Wysyłane jest samo zdarzenie**, dokładnie z tymi polami i żadnym innym:

```json
{
  "eventId": "8f0c2c2e-3f0b-4d0a-9a55-0d5e6b7a1c11",
  "occurredAt": "2026-10-05T12:00:00.000Z",
  "opportunityId": "5d0c7c1e-6a0f-4f55-8a53-0f3f7cbe0a01",
  "number": "OPP-000123",
  "organizationId": "6a3b1e9d-0c1f-4a8e-9a2d-4b7f0c5d2e02",
  "source": "manual"
}
```

`crm.opportunity.created.v1` — `source` ma wartość `manual`, `order` albo
`quote_request`.

```json
{
  "eventId": "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
  "occurredAt": "2026-10-05T12:05:00.000Z",
  "opportunityId": "5d0c7c1e-6a0f-4f55-8a53-0f3f7cbe0a01",
  "number": "OPP-000123",
  "organizationId": "6a3b1e9d-0c1f-4a8e-9a2d-4b7f0c5d2e02",
  "salesChannelId": null,
  "from": "negotiation",
  "to": "won",
  "fromKind": "open",
  "toKind": "won",
  "actor": { "kind": "admin", "adminUserId": "0b8f5f0e-2a0e-4f55-8a53-0f3f7cbe0a01" },
  "cause": "manual",
  "reason": "Contract signed"
}
```

`crm.opportunity.status_changed.v1` — `actor.kind` ma wartość `admin` (z
`adminUserId`) albo `system`; `cause` to `manual`, `order_status` albo `system`,
a gdy zmianę spowodowało zamówienie, wskazuje je `causeOrderId`. `reason` to
krótki tekst wpisany przez kogoś przy tej zmianie albo `null`.

```json
{
  "eventId": "c3a1f0de-52c7-4d0c-8a44-2f7e7a9f3b10",
  "occurredAt": "2026-10-05T12:05:00.000Z",
  "opportunityId": "5d0c7c1e-6a0f-4f55-8a53-0f3f7cbe0a01",
  "organizationId": "6a3b1e9d-0c1f-4a8e-9a2d-4b7f0c5d2e02",
  "outcome": "won",
  "value": "1500.00",
  "currency": "PLN"
}
```

`crm.opportunity.closed.v1` — `outcome` ma wartość `won` albo `lost`; `value`
to wartość szansy w chwili zamknięcia albo `null`, gdy szansa jej nie ma.

Na czym można polegać:

- **Żaden wolny tekst szansy nie jest nigdy wysyłany**: ani tytuł, ani opis,
  ani notatka, ani wiadomość. Jedynym tekstem jest `reason`, czyli to, co
  wpisano przy jednej zmianie statusu.
- **`organizationId` jest zawsze obecne**, więc subskrypcja przypisana do
  jednej organizacji dostaje tylko szanse tej organizacji.
- **Wersja jest w nazwie.** Zdarzenie `.v1` zachowuje swoje pola. Pole może
  zostać do niego dodane; jeśli kiedyś trzeba będzie jakieś usunąć albo
  zmienić jego nazwę, będzie to nowe zdarzenie `.v2`, oferowane obok starego.

Gdy moduł Webhooków jest wyłączony, szanse działają jak zawsze i nic nie jest
wysyłane — a to, co wydarzyło się w tym czasie, nie jest wysyłane później. Gdy
wyłączony jest moduł CRM, jego trzy typy zdarzeń nie są oferowane; subskrypcja,
która wskazuje któryś z nich, zostaje zachowana i po prostu nic nie dostaje,
dopóki CRM nie wróci.

## Pola niestandardowe

Szansa sprzedażowa może mieć Twoje własne pola — „Źródło kontaktu”,
„Konkurent”, „Data decyzji” — definiowane bez wdrożenia.

**Definiowanie.** Otwórz **Pola niestandardowe** w Admin UI i
wybierz typ rekordu **Szansa sprzedażowa**. Pole ma klucz, etykietę w każdym
języku, typ (tekst, liczba, tak/nie, data, jedna pozycja z listy, kilka pozycji
z listy) i może być wymagane. To istniejący ekran pól niestandardowych
platformy; szanse sprzedażowe są na nim kolejnym typem rekordu, obok zamówień,
organizacji, klientów i zapytań ofertowych.

**Wypełnianie.** Pola pojawiają się w formularzu tworzenia szansy oraz w sekcji
**Pola niestandardowe** na karcie *Przegląd* szansy, z etykietami w Twoim
języku. Na ekranie szansy mają własny przycisk **Zapisz pola niestandardowe**;
w formularzu tworzenia zapisują się razem z szansą.

- Wartość niezgodna z definicją pola — puste pole wymagane, pozycja spoza
  listy, tekst zamiast liczby — jest odrzucana, a komunikat pojawia się przy tym
  polu. Nic nie zostaje zapisane.
- Pole wymagane trzeba wypełnić przy ręcznym tworzeniu szansy oraz przy każdym
  zapisie pól niestandardowych. Zmiana czegokolwiek innego — tytułu, wartości,
  statusu — nigdy go nie wymaga, więc pole oznaczone dziś jako wymagane nie
  blokuje pracy nad wczorajszymi szansami.
- Szansa utworzona automatycznie nie ma własnych wartości niestandardowych,
  dopóki ktoś ich nie uzupełni — poza tymi, które przeniesiono z jej dokumentu
  (niżej).
- Po usunięciu pola jego wartości przestają być pokazywane.

**Przenoszenie wartości między szansą a jej dokumentami.** Na ekranie **Pola
niestandardowe** pole zamówienia lub zapytania ofertowego może mieć włączoną
opcję **Przenoś wartość do: Szansa sprzedażowa**, a pole szansy — **Przenoś
wartość do: Zamówienie** i **Przenoś wartość do: Zapytanie ofertowe**; pole w
drugim rekordzie musi mieć ten sam klucz oraz zgodny typ i opcje, a pole
wewnętrzne nie może przenosić wartości do pola widocznego dla klientów. Całą
regułę opisuje strona modułu pól niestandardowych. Wypełniane jest tylko puste
pole, raz, w chwili połączenia rekordów:

| Kiedy | Co jest przenoszone | Komu przypisane |
| --- | --- | --- |
| szansa jest tworzona automatycznie dla zamówienia lub zapytania ofertowego | wartości dokumentu, do nowej szansy | systemowi, we wpisie utworzenia |
| zamówienie złożone z powiązanego zapytania ofertowego dołącza do jego szansy | wartości zamówienia, do pustych pól szansy | systemowi, we wpisie powiązania |
| zamówienie lub zapytanie ofertowe utworzone z poziomu szansy zostaje z nią powiązane | wartości szansy, do pustych pól dokumentu | systemowi, we własnym śladzie audytowym dokumentu; utworzenie dokumentu pozostaje przypisane administratorowi |

Nic nie jest przenoszone, gdy zamówienie lub zapytanie ofertowe jest wiązane
ręcznie — na karcie *Powiązania* albo z panelu *Powiązana szansa* dokumentu —
ani gdy rekordy należą do różnych organizacji. Wartość, której nie da się
przenieść, jest pomijana, szansa albo dokument i tak powstaje lub zostaje
powiązany, a pominięcie jest zapisywane **w rekordzie, który jej nie
otrzymał**: w *Historii zmian* szansy (zob. *Historia zmian*), jako notatka
systemowa w komentarzach zamówienia albo w historii zapytania ofertowego. Gdy
moduł CRM jest wyłączony, nic nie jest przenoszone i nic nie jest później
nadrabiane.

**Kto je widzi.** Wartości niestandardowe widzi każdy, kto widzi szansę, i nikt
inny: są częścią szansy. Do wyświetlenia pól potrzebne jest także uprawnienie
`custom_fields:read`, bo lista pól pochodzi z modułu Pola niestandardowe — rola
z uprawnieniem `crm:read` powinna je mieć. Osoba bez niego nie widzi sekcji pól
niestandardowych; jeśli pole wymagane odrzuci jej nową szansę, formularz wskaże
to pole w komunikacie o błędzie.

**Dla integratorów.** `POST` i `PATCH /api/v1/admin/crm/opportunities`
przyjmują opcjonalny obiekt `customFieldValues` z kluczami pól, a szansa zwraca
`customFieldValues`. W `PATCH` obiekt wymienia pola, które zmienia; pominięcie
go pozostawia wszystkie wartości bez zmian. Odrzucona wartość daje odpowiedź
`422 CUSTOM_FIELD_VALUE_INVALID` z jednym wpisem `{ path, issue }` na pole.
Zapis jest częścią wpisu audytowego samej szansy — osobnego wpisu nie ma.

**Gdy CRM jest wyłączony**, *Szansa sprzedażowa* nie jest oferowana na ekranie
pól niestandardowych, istniejące definicje jej pól są **ukryte** — nie ma ich
na liście, a odczyt definicji po identyfikatorze odpowiada `404` — i żadnej nie
można utworzyć, zmienić ani usunąć (`409`). Nic nie jest usuwane: ponowne
włączenie CRM przywraca definicje i wszystkie zapisane wartości.

## Szanse sprzedażowe na ekranie organizacji

Karta **Sprzedaż** organizacji zawiera, po handlowcach, sekcję **Otwarte szanse
sprzedażowe**: szanse
prowadzone z tą organizacją, które nie zostały jeszcze wygrane ani przegrane, od
najnowszej — każda z numerem i tytułem (odnośnik do szansy), statusem i
wartością. **Nowa szansa** otwiera formularz tworzenia z wybraną już
organizacją.

- Panel widzi każdy, kto ma uprawnienie `crm:read`; **Nowa szansa** wymaga
  `crm:write`.
- Panel pokazuje dziesięć najnowszych szans, a gdy jest ich więcej, prowadzi do
  listy szans.
- Osoba ograniczona do wybranych organizacji widzi panel tylko na ekranach tych
  organizacji — tak jak każdą inną listę szans.
- Karta Sprzedaż jest widoczna dla osoby, która może przypisywać handlowców
  albo widzi tę sekcję, więc do jej otwarcia wystarczy samo `crm:read`.
- Gdy CRM jest wyłączony, ekran organizacji nie pokazuje niczego z CRM — ani
  panelu, ani nagłówka, ani żadnego zapytania.

Ostatnia aktywność na pulpicie nazywa szansę jej tytułem i prowadzi do jej
ekranu. Gdy CRM jest wyłączony albo gdy ktoś nie może zobaczyć danej szansy,
wpis pozostaje, ale bez tytułu i bez odnośnika.

## Szansa na ekranie zamówienia i zapytania ofertowego

Ekran zamówienia ma w panelu bocznym, obok kart, sekcję **Powiązana szansa**,
widoczną niezależnie od otwartej karty.

- **Zamówienie powiązane z szansą** pokazuje numer i tytuł szansy (odnośnik do
  niej), jej status, przypisanego handlowca i wartość.
- **Zamówienie niepowiązane** informuje o tym i daje osobie z uprawnieniem
  `crm:write` dwie akcje:
  - **Powiąż z szansą** wyświetla otwarte szanse organizacji, do której należy
    zamówienie (sto najnowszych); wybierz jedną i potwierdź. Zamówienie należy
    najwyżej do jednej szansy i tylko do szansy własnej organizacji — odmowa
    jest pokazywana w panelu.
  - **Utwórz szansę** otwiera formularz tworzenia z wybraną organizacją
    zamówienia. Po zapisaniu szansy zamówienie zostaje z nią powiązane, a
    szansa się otwiera. Jeśli powiązanie zostanie odrzucone, szansa i tak jest
    już utworzona: formularz o tym informuje i prowadzi do niej, a zamówienie
    można powiązać z ekranu samej szansy.
- Panel widzi każdy, kto ma uprawnienie `crm:read`. Bez niego oraz przy
  wyłączonym CRM ekran zamówienia wygląda dokładnie tak jak bez modułu — bez
  panelu, nagłówka, pustego miejsca i bez żadnego zapytania. Gdy nic innego
  nie wypełnia panelu bocznego, ekran nie ma go wcale.

**Panel boczny ekranu zapytania ofertowego zawiera taki sam panel**, dla zapytania
ofertowego: pokazuje szansę, z którą jest ono powiązane, albo — osobie z
`crm:write` — *Powiąż z szansą* i *Utwórz szansę*, które niosą zapytanie
ofertowe zamiast zamówienia. Powiązanie zapytania ofertowego wymaga `rfqs:handle`:
osoba czytająca zapytanie z samym `rfqs:read` widzi powiązaną szansę i nie dostaje
żadnej z tych akcji. Gdy moduł Zapytań ofertowych jest
wyłączony, nie ma ani tego ekranu, ani panelu; panel zamówienia działa bez
zmian.

Dla integratorów: `GET /api/v1/admin/crm/documents/order/{orderId}/opportunity`
(`crm:read` i `orders:read`) zwraca `{ "data": <podsumowanie szansy> }` albo `{ "data": null }`
dla zamówienia bez powiązania. Zamówienie, które nie istnieje albo którego
wywołujący nie może zobaczyć, daje `404 CRM_DOCUMENT_NOT_FOUND` — tę samą
odpowiedź w obu przypadkach, niezależnie od tego, czy jest powiązane. Rodzaj
inny niż rodzaj dokumentu daje `422`.
`…/documents/quote_request/{quoteRequestId}/opportunity` odpowiada tak samo dla
zapytania ofertowego i wymaga `crm:read` oraz `rfqs:read` albo `rfqs:handle`; gdy moduł Zapytań
ofertowych jest wyłączony, odpowiada `503 MODULE_DISABLED` — każdemu. Formularz
tworzenia przyjmuje w adresie `linkDocumentKind=order` albo `quote_request` i
`linkDocumentId=<id dokumentu>` obok `organizationId`.

Dla autorów modułów: panel jest wkładem CRM do stref Admin UI
`order.detail.sidebar` i `quote_request.detail.sidebar`, a sekcja organizacji —
do strefy `organization.detail.sales`; osadzają je moduły Zamówienia, Zapytania
ofertowe i Organizacje i może do nich wnosić każdy moduł. Żaden z nich nie
importuje CRM ani nie deklaruje od niego zależności.

## Własna logika przy zmianie statusu

Inny moduł — zwykle moduł nakładkowy danego wdrożenia — może zareagować na
przejście szansy ze statusu X do statusu Y, a także je odrzucić. Oba punkty
zaczepienia są opublikowane w `@endora-commerce/contracts`; żaden nie wymaga
zmiany w CRM.

**Reakcja na przejście** polega na subskrypcji zdarzenia. Dla przejścia z `x`
do `y` CRM emituje, w tej kolejności:

| Zdarzenie | Kiedy |
| --- | --- |
| `crm.opportunity.status.from_<x>_to_<y>.before` | przed zapisaniem zmiany |
| `crm.opportunity.status.from_<x>.before` | przed zapisaniem zmiany |
| `crm.opportunity.status_changed.v1` | po zapisaniu i po tym, jak poproszono powiązane zamówienia |
| `crm.opportunity.status.from_<x>_to_<y>.after` | jak wyżej |
| `crm.opportunity.status.to_<y>.after` | jak wyżej |
| `crm.opportunity.closed.v1` | jak wyżej, gdy `y` zamyka szansę |

Nazwy buduje funkcja `opportunityStatusEventName`, więc subskrybent nie
zapisuje wzorca ręcznie. Subskrybent nie może zatrzymać przejścia, a jego błąd
go nie cofa.

```ts
import { opportunityStatusEventName } from '@endora-commerce/contracts';

ctx.subscribe(opportunityStatusEventName('toAfter', { to: 'won' }), async (event) => {
  await notifyFinance(event.opportunityId);
});
```

**Odrzucenie przejścia** polega na zarejestrowaniu strażnika. Strażnik
wskazuje przejścia, które obserwuje — ze statusu, do statusu albo oba — i
odmawia, rzucając `OpportunityTransitionVetoError`. Zdanie, które rzuca, czyta
handlowiec; gdy strażnik odmawia, nic nie jest zapisywane.

```ts
import {
  OpportunityTransitionVetoError,
  type OpportunityTransitionGuardRegistryPort,
} from '@endora-commerce/contracts';
import { lazyPort } from '@endora-commerce/platform/kernel';

ctx.onBoot(() => {
  lazyPort<OpportunityTransitionGuardRegistryPort>(ctx, 'opportunityTransitionGuardRegistry').register({
    ownerModuleId: 'acme_rules',
    match: { to: 'won' },
    guard: (event) => {
      if (event.reason === null) throw new OpportunityTransitionVetoError('Say why the deal was won.', event.from, event.to);
    },
  });
});
```

Moduł rejestrujący strażnika deklaruje to w swoim manifeście:
`nonBindingDependencies: [{ moduleId: 'crm', name: 'opportunityTransitionGuardRegistry', kind: 'contributes-to' }]`.
Strażnik należący do wyłączonego modułu jest pomijany — moduł, który jest
wyłączony, niczego nie odrzuca.

**Strażnik działa bez względu na to, co powoduje przejście** — osoba, inny
moduł przez port albo powiązane zamówienie przez mapowanie. Gdy przejście
spowodowało zamówienie, odmowy nie ma kto przeczytać: szansa zostaje tam, gdzie
była, a pominięta zmiana jest na niej zapisywana razem ze zdaniem strażnika
(zob. *Zamówienie, które przesuwa swoją szansę*).

Dla innych modułów publikowane są jeszcze dwa zdarzenia, niezwiązane ze
statusem: `crm.opportunity.assigned.v1` (nowa i poprzednia osoba przypisana)
oraz `crm.opportunity.document_linked.v1`, emitowane przy każdym powiązaniu
zamówienia albo zapytania ofertowego — ręcznym, automatycznym albo wynikającym
z utworzenia dokumentu z poziomu szansy — z polami `opportunityId`,
`organizationId`, `documentKind`, `documentId` i `linkSource`. Żadne z nich nie
jest oferowane jako webhook.

## Odczyt i zmiana statusu szansy z innego modułu

Dla programistów. Inny moduł albo nakładka wdrożenia pracuje z szansami przez
opublikowane porty — nigdy przez tabele ani klasy CRM: `opportunityReadPort`
do odczytu i `opportunityCommandPort` do zapisu (zobacz *Zapisy po stronie
serwera* niżej). Ich typy eksportuje `@endora-commerce/contracts`.

| Nazwa w kontenerze | Typ | Co robi |
| --- | --- | --- |
| `opportunityReadPort` | `OpportunityReadPort` | `findById(id)`, `findByIds(ids)`, `findByDocument(kind, documentId)`, `listOpenForOrganization(organizationId)` i `search({ q, limit })` (numer lub tytuł, najwyżej 20). Każda zwraca zwykłe wartości `OpportunityRecord` — id, numer, tytuł, organizację, kod i rodzaj statusu, osobę przypisaną, wartość, walutę, daty — albo `null` / pustą listę. `statusName(code, language)` nazywa status tak jak ekrany CRM: jego nazwą w tym języku, a w razie jej braku nazwą domyślną albo kodem. `listNotes({ organizationId?, authorAdminUserId?, createdFrom?, createdBefore?, cursor?, limit })` wypisuje notatki zapisane przy szansach, od najstarszej, stronami po najwyżej 100 — zobacz *Odczyt notatek* niżej. |

```ts
import type { OpportunityCommandPort } from '@endora-commerce/contracts';
import { lazyPort } from '@endora-commerce/platform/kernel';

const opportunities = lazyPort<OpportunityCommandPort>(ctx, 'opportunityCommandPort');

const outcome = await opportunities.transition(
  opportunityId,
  { to: 'won', reason: 'Contract signed in the ERP' },
  { source: 'erp' },
);
if (!outcome.applied && outcome.reason !== 'already_there') {
  // 'not_found' | 'unknown_status' | 'not_permitted' | 'vetoed', with `detail`
}
```

- **Odmowa jest wartością, nie wyjątkiem.** `applied: true` niesie `from` i
  `to`. `already_there` oznacza, że szansa jest już tam, gdzie miała być, i nic
  nie zapisano. `not_found` obejmuje także szansę spoza organizacji
  wywołującego. `not_permitted` oznacza, że przepływ nie ma takiego przejścia;
  `vetoed` — że odmówił strażnik, a `detail` to jego własne zdanie.
- **Wywołuj port po własnym zatwierdzeniu transakcji**, nigdy w jej trakcie:
  port otwiera własną.
- **Odczyty i zmiany działają w zakresie organizacji wywołującego.** Wywołujący
  ograniczony do wybranych organizacji nie odczyta ani nie przesunie szansy
  innej organizacji.
- **Odczyt notatek.** `listNotes` zwraca `{ items, nextCursor }`. Każdy element
  to `OpportunityNoteRecord`: `id` notatki, jej `opportunityId`,
  `organizationId` szansy, `author` (`id` i `name`), `body` w zapisanej postaci,
  `createdAt` i `editedAt`. Każdy filtr jest opcjonalny, a filtry się łączą:
  organizacja, autor i czas utworzenia od `createdFrom` (włącznie) do
  `createdBefore` (bez tej chwili). Następną stronę pobierasz, przekazując
  `nextCursor` strony jako `cursor`; na ostatniej stronie jest `null`. Port
  wypisuje wyłącznie notatki — nigdy wewnętrznych wiadomości ani usuniętych
  notatek — i tylko przy szansach, do których sięga zakres organizacji
  wywołującego, więc przedstawiciel handlowy czyta notatki organizacji ze
  swojego zakresu. Kursor, którego port nie wydał, albo niepoprawna data
  kończą się odmową `422 VALIDATION_FAILED`. Port nie sprawdza uprawnień:
  zapytaj o `crm:read` sam, zanim go wywołasz.
- **Zadeklaruj zależność w manifeście.** Moduł, który nie może działać bez CRM,
  wpisuje `crm` w `dependencies`. Moduł, który może, wpisuje go w
  `nonBindingDependencies` z `kind: 'degrades-without'`, nazwą portu i zdaniem
  `whenAbsent`, które operator przeczyta przed wyłączeniem CRM.
- **Gdy CRM jest wyłączony, każdy port odmawia**: pobranie któregokolwiek
  rzuca `ModuleDisabledError` (HTTP `503 MODULE_DISABLED`). Nie otaczaj
  wywołania gołym `catch` — moduł, który ma działać dalej, pyta najpierw
  `effectiveState.isPresent('crm')`.

Aby reagować na zmianę statusu, a nie ją wywoływać, subskrybuj zdarzenia albo
zarejestruj strażnika — opisuje to sekcja o własnej logice przy zmianie statusu.

## Zapisy po stronie serwera

Dla programistów. Inny moduł, moduł nakładki albo proces integracyjny
(konektor CRM lub ERP) zapisuje szansę przez **`opportunityCommandPort`**, port
zapisu szansy, zadeklarowany jako `OpportunityCommandPort` w
`@endora-commerce/contracts`. Pobieraj go przy każdym użyciu przez
`lazyPort<OpportunityCommandPort>(ctx, 'opportunityCommandPort')`, z `crm` w
`dependencies` manifestu modułu wywołującego (albo w `nonBindingDependencies` z
`kind: 'refuses-without'`).

| Metoda | Akcja audytu | Co w panelu robi to samo |
| --- | --- | --- |
| `create(input, options?)` | `crm.opportunity.create` | `POST /api/v1/admin/crm/opportunities` |
| `update(id, patch, options?)` | `crm.opportunity.update` | `PATCH /api/v1/admin/crm/opportunities/:id` |
| `setCustomFieldValues(id, merge, options?)` | `crm.opportunity.update` | `PATCH /api/v1/admin/crm/opportunities/:id` z samym `customFieldValues` |
| `assign(id, { adminUserId }, options?)` | `crm.opportunity.assign` | `POST /api/v1/admin/crm/opportunities/:id/assign` |
| `transition(id, { to, reason? }, options?)` | `crm.opportunity.transition` | `POST /api/v1/admin/crm/opportunities/:id/transition` |
| `setTags(id, { tagIds }, options?)` | `crm.opportunity.tag_set` | `PUT /api/v1/admin/crm/opportunities/:id/tags` |
| `link(id, { documentKind, documentId, syncStatus? }, options?)` | `crm.opportunity.link_add` | `POST /api/v1/admin/crm/opportunities/:id/links` |
| `unlink(id, linkId, options?)` | `crm.opportunity.link_remove` | `DELETE /api/v1/admin/crm/opportunities/:id/links/:linkId` |
| `addComment(id, { kind, body, customFieldValues? }, options?)` | `crm.opportunity.note_add`, `crm.opportunity.message_add` | `POST /api/v1/admin/crm/opportunities/:id/comments` |
| `delete(id, options?)` | `crm.opportunity.delete` | `DELETE /api/v1/admin/crm/opportunities/:id` |

**Jedna ścieżka zapisu.** Każda metoda uruchamia to samo polecenie (Command) co
endpoint panelu, tym samym kodem, więc oba zapisy nie mogą się różnić: jeden
wpis audytu z tym samym stanem, te same zdarzenia i te same dalsze kroki —
powiadomienie osoby przypisanej i osób wspomnianych, przeliczenie wartości po
zmianie powiązania albo po przejściu na wartość wyliczaną. Zmiana statusu
uruchamia strażników, prosi powiązane zamówienia o podążenie za szansą i
ogłasza zmianę, dokładnie tak jak z panelu. Dane wejściowe to ciała żądań
endpointów, walidowane w tych samych granicach; dane poza nimi kończą się
odmową `422 VALIDATION_FAILED`. Odmowy to błędy endpointów z ich kodami
(`404 CRM_OPPORTUNITY_NOT_FOUND`, `422 CRM_ASSIGNEE_INVALID`,
`422 CUSTOM_FIELD_VALUE_INVALID`, `409 CRM_DOCUMENT_ALREADY_LINKED` i własne
kody każdej operacji), z jednym wyjątkiem: **`transition` zwraca odmowę jako
wartość**, wynik pokazany wyżej, więc sprzeciw strażnika to `vetoed` z jego
zdaniem, a nie błąd. Metody zmieniające szansę zwracają jej `OpportunityRecord`
razem z wartościami pól własnych; `link` zwraca powiązanie, a `addComment`
notatkę albo wiadomość.

**Wartości pól własnych.** `setCustomFieldValues` przekazuje twojej funkcji
`merge` kopię bieżących wartości, gdy szansa jest zablokowana, i zapisuje to, co
funkcja zwróci. Waliduj wewnątrz niej przez `CustomFieldValuePort.validateAndMerge`;
CRM nie waliduje za ciebie, a odmowa, którą rzucisz, niczego nie zapisuje.

**Kto zapisał.** Autorem jest bieżący kontekst, nigdy parametr: administrator
w żądaniu panelu albo w `withSystemScopeActingFor`; aktor **systemowy** w
`withSystemScope` w procesie w tle. Zmiana statusu bez administratora jest
zapisywana z przyczyną *system*. **Notatka i wiadomość potrzebują autora**, więc
`addComment` bez administratora kończy się odmową `403 FORBIDDEN`; proces w tle
zapisuje ją w `withSystemScopeActingFor`. Port nie sprawdza uprawnień — to
wywołujący jest bramką — więc nigdy nie pobieraj go dla trasy dostępnej
klientowi. Wywołuj go po własnym zatwierdzeniu transakcji: każde wywołanie jest
osobną transakcją.

**Opcje** (ostatni parametr każdej metody):

- `source` — kod pisany małymi literami, nazywający integrację (`erp`,
  `crm.connector`, najwyżej 64 znaki), zapisywany w polu `callerSource` wpisu
  audytu obok aktora. Każda inna wartość kończy się odmową
  `422 VALIDATION_FAILED`, zanim cokolwiek zostanie odczytane lub zapisane.
  Historia zmian szansy go nie pokazuje; dziennik audytu tak.
- `expectedVersion` — `version` szansy, którą odczytałeś. `update` go
  przestrzega, tak jak `If-Match` w panelu, i odmawia zapisu szansy, która się
  zmieniła, kodem `409 VERSION_CONFLICT`. Pozostałe metody go pomijają.
- `extensions` — dane wejściowe dla hooków poleceń zapisu, z kluczem będącym
  identyfikatorem modułu hooka (zob. *Akcje dostępne dla hooków* niżej).
  `create`, `update` i `setCustomFieldValues` przekazują je dalej, a klucz,
  którego nie obsługuje żaden obecny moduł hooka, kończy się odmową
  `422 COMMAND_EXTENSION_UNCLAIMED`, zanim cokolwiek zostanie zapisane.
  Pozostałe metody wykonują zapisy niedostępne dla hooków, więc odmawiają
  każdego klucza, zanim cokolwiek zostanie odczytane lub zapisane.

**Czego port nie oferuje**: załączników, wydarzeń i ich przypomnień, ponawiania
ani odrzucania zmiany zamówienia, której odmówiono, przeliczania wartości ani
tego, czy powiązane zamówienie podąża za szansą. Przepływ, tagi i mapowania
statusów zamówień to konfiguracja, a nie część szansy.

### Akcje dostępne dla hooków

Utworzenie i edycja szansy są zadeklarowane jako dostępne dla hooków, więc inny
moduł — moduł nakładki wdrożenia albo zainstalowany pakiet — może w nich
uczestniczyć. Zarejestruj hook polecenia na referencji z
`OPPORTUNITY_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`) i dopisz `crm` do
`dependencies` w manifeście. Hook `beforeCommit` działa w transakcji zapisu i
może go odrzucić własnym kodem, co wycofuje zapis. Handler `afterCommit` jest
dostarczany przez outbox platformy po zatwierdzeniu, co najmniej raz. Sposób
działania hooków opisuje strona architektury *Command Bus*.

| Akcja | Referencja | Kto zapisuje |
| --- | --- | --- |
| `crm.opportunity.create` | `OPPORTUNITY_HOOKABLE_ACTIONS.create` | `POST /api/v1/admin/crm/opportunities`, `opportunityCommandPort.create` oraz szansa tworzona dla złożonego zamówienia lub zapytania ofertowego |
| `crm.opportunity.update` | `OPPORTUNITY_HOOKABLE_ACTIONS.update` | `PATCH /api/v1/admin/crm/opportunities/:id`, `opportunityCommandPort.update` i `opportunityCommandPort.setCustomFieldValues` |

Obie oferują obie fazy. Hook `beforeCommit` dostaje `opportunity` — szansę w
stanie po zapisie, jeszcze niezatwierdzoną, w kształcie zwracanym przez
`opportunityReadPort` — oraz `changedFields` i `changedCustomFields`,
posortowane nazwy tego, co zapis ustawił lub zmienił. Wiersz outboxu zawiera
wyłącznie `opportunityId`, `organizationId`, `changedFields` i
`changedCustomFields`, nigdy wartości, a jego handler działa w Organizacji
szansy.

- **Szansa tworzona dla zamówienia lub zapytania ofertowego** powstaje z
  wartością wyliczaną i jest przeliczana po zatwierdzeniu, więc jej hook
  utworzenia widzi wartość sprzed tego przeliczenia.
- **Edycja, która trafi na równoczesną zmianę pól dodatkowych**, jest ponownie
  walidowana i powtarzana. Hooki działają raz, dla próby, która zapisuje.
- **Edycja, która niczego nie zmienia**, nie tworzy wpisu i nie zmienia wersji,
  ale jej hooki `beforeCommit` nadal się uruchamiają, z pustymi `changedFields`
  i `changedCustomFields`. Handler `afterCommit` dostaje powiadomienie tylko
  wtedy, gdy taki hook zgłosił własny zapis.
- **Żaden inny zapis CRM nie jest dostępny dla hooków** — zmiana statusu,
  przypisanie, etykiety, powiązania, notatki i wiadomości, wydarzenia,
  załączniki i usunięcie. Hook zarejestrowany na którymś z nich jest odrzucany
  przy starcie.

## Włączanie i wyłączanie

CRM jest modułem opcjonalnym. Domyślnie jest włączony, a operator wyłącza go
i włącza ponownie na ekranie **Moduły** w Admin UI (`/platform/modules`).

Gdy jest wyłączony:

- każdy punkt końcowy `/api/v1/admin/crm/…` odpowiada kodem `503` z kodem
  błędu `MODULE_DISABLED`;
- jego ekrany, grupa w menu bocznym, pozycje palety poleceń i ustawienia
  znikają z Admin UI;
- jego uprawnień nie można już nadać roli;
- nic, co moduł robiłby w tle, się nie dzieje — w szczególności **nie jest
  wysyłane żadne przypomnienie o wydarzeniu**. Przypomnienie, którego termin
  przypadł, gdy moduł był wyłączony, zostanie wysłane po jego ponownym
  włączeniu, o ile mieści się to w 24 godzinach od terminu; później jest
  pokazywane jako takie, które przepadło.

Nic nie jest usuwane. Każda szansa, jej historia, jej wydarzenia i konfiguracja przepływu
pozostają w bazie danych, a po ponownym włączeniu modułu wszystko wraca
dokładnie do poprzedniego stanu.

## Uprawnienia

| Kod | Na co pozwala |
| --- | --- |
| `crm:read` | Przeglądanie szans sprzedażowych, tablicy, kalendarza, przepływu statusów i listy etykiet; czytanie historii zmian szansy, jej wydarzeń, notatek i wiadomości oraz pobieranie jej załączników. Warto nadawać je razem z `orders:read` i `custom_fields:read` (zob. niżej). |
| `crm:write` | Tworzenie i edycja szans, przenoszenie ich w przepływie, przypisywanie handlowca, nadawanie etykiet, wiązanie i odłączanie zamówień oraz zapytań ofertowych, wybór między wartością wpisaną a wyliczaną, ponawianie lub pomijanie odmowy zmiany zamówienia, pisanie notatek i wiadomości, przesyłanie, dodawanie i usuwanie załączników oraz dodawanie, edycja i usuwanie wydarzeń — czyichkolwiek, nie tylko własnych. |
| `crm:configure` | Zmiana przepływu — statusów, przejść i mapowań statusów zamówień w obu kierunkach oraz statusów liczonych do wartości wyliczanej — zarządzanie listą etykiet oraz usuwanie szansy. |
| `crm:analytics` | Otwieranie ekranu Analityka i odczyt jego pięciu wskaźników. |

Rola z uprawnieniem `crm:read` powinna mieć także `orders:read` i
`custom_fields:read`: szansa pokazuje powiązane z nią zamówienia, odczytywane z
modułu Zamówienia, oraz swoje pola niestandardowe, których definicje pochodzą z
modułu Pola niestandardowe. Ekran **Role** podpowiada oba.
Uprawnienia `crm:write`, `crm:configure` i `crm:analytics` opierają się na
`crm:read`: ekran Analityka nazywa statusy i podpowiada filtry kanału sprzedaży
oraz handlowca na podstawie tego, co odczytuje `crm:read`.

**To, co należy do innego modułu, widzi osoba, która może to tam odczytać.**
Szansa otwiera się z samym `crm:read` — wtedy powiązane zamówienie albo
zapytanie ofertowe jest na liście jako niedostępne, a zamówienia i produkty
wspomniane w tekstach nie są nazywane. `orders:read` pokazuje powiązane albo
wspomniane zamówienie i pozwala je powiązać; `rfqs:handle` robi to samo dla
zapytania ofertowego, a `rfqs:read` je pokazuje, nie pozwalając go powiązać; `catalog:read` nazywa wspomniany produkt. Dokument
pominięty w wartości wyliczanej jest nazywany na tej samej zasadzie. Sama
wartość jest własną liczbą szansy i widzi ją każdy, kto może czytać szansę.

**Do wypełnienia formularza nic więcej nie jest potrzebne.** Pola wyboru
organizacji, kanału sprzedaży, handlowca i osoby kontaktowej — w filtrach listy i tablicy oraz w formularzach
— korzystają z własnych list podpowiedzi modułu CRM, więc handlowiec nie
potrzebuje uprawnień do przeglądania klientów, kanałów sprzedaży ani
administratorów, żeby pracować z szansą. Lista podpowiedzi jest zawężona do
organizacji, które dana osoba może zobaczyć, i zawiera wyłącznie nazwę, po
której się wybiera.

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/crm/lookups/organizations?q=…` | `crm:read` | Organizacje widoczne dla pytającego, według nazwy: `id`, `name`. Parametr `id=…` zwraca jedną. |
| `GET /api/v1/admin/crm/lookups/sales-channels` | `crm:read` | Wszystkie kanały sprzedaży: `id`, `code`, `name` w każdym języku, `active`, `systemDefault` oraz waluty, w których kanał sprzedaje. |
| `GET /api/v1/admin/crm/lookups/assignees?q=…` | `crm:read` | Aktywni administratorzy, według imienia i nazwiska: `id`, `name`. |
| `GET /api/v1/admin/crm/lookups/mentionable?q=…&organizationId=…` | `crm:write` | Aktywni administratorzy z uprawnieniem `crm:read` — osoby, które można wspomnieć w tekście: `id`, `name`. |
| `GET /api/v1/admin/crm/lookups/contacts?organizationId=…&q=…` | `crm:write` | Członkowie jednej organizacji widocznej dla pytającego: `id`, `name`, `email`. |
| `GET /api/v1/admin/crm/lookups/quote-requests?organizationId=…&q=…` | `crm:write` i `rfqs:handle` | Zapytania ofertowe jednej organizacji widocznej dla pytającego, które można powiązać: otwarte oraz to, którego numer wpisano w całości. `id`, `number`, `status`. Gdy moduł Zapytania ofertowe jest wyłączony, odpowiedzią jest `503`. |
| `GET /api/v1/admin/crm/lookups/documents?opportunityId=…&q=…` | `crm:write` | Lista dokumentów pod `@@`: `{ "groups": [{ "kind": "order" \| "quote_request" \| "task" \| "opportunity" \| "project", "items": [{ "id", "label", "sublabel"? }] }] }`, najwyżej dziesięć w grupie, w tej kolejności. Zamówienia i zapytania ofertowe organizacji szansy (`organizationId=…` zamiast tego, zanim szansa powstanie); zadania, szanse sprzedażowe i projekty widoczne dla pytającego, z tytułem w `sublabel`. Grupa `opportunity` jest obecna zawsze; każda inna tylko dla pytającego z odpowiednio `orders:read`, `rfqs:read` albo `rfqs:handle`, `tasks:read` albo `projects:read` i tylko wtedy, gdy jej moduł jest włączony. Szansa niedostępna dla pytającego daje `404`. Ten sam kształt co `GET /api/v1/admin/projects/lookups/documents` modułu Projekty. |

Waluty proponowane przy tworzeniu szansy to te, w których sprzedają aktywne
kanały sprzedaży.

**Wydarzenia i kalendarz nie mają własnego uprawnienia.** Uprawnienie
`crm:read` jest też tym, które trzeba mieć, żeby **dostać** przypomnienie o
wydarzeniu. To, co pokazuje
czyjś kalendarz — wydarzenia wszystkich czy tylko własne — wynika z tego, czy
ta osoba może zobaczyć każdą organizację, czy tylko ich zbiór, a nie z kodu
uprawnienia (zobacz *Kalendarz*).

Żadna rola nie otrzymuje uprawnień CRM automatycznie. Nadaje się je na
ekranie **Role**.

## Ustawienia

Na ekranie **Ustawienia** platformy, w grupie *CRM*. Nazwy ustawień są tam
wyłącznie po angielsku.

| Ustawienie | Domyślnie | Znaczenie |
| --- | --- | --- |
| `crm.enabled` | włączone | Przełącznik opisany powyżej. |
| `crm.auto_create_from_orders` | wyłączone | Każde zamówienie złożone od tej chwili dostaje własną szansę. Ustawienie może być różne dla kanałów sprzedaży; decyduje kanał zamówienia. |
| `crm.auto_create_from_quote_requests` | wyłączone | Każde zapytanie ofertowe utworzone od tej chwili — przesłane przez klienta albo przygotowane przez administratora — dostaje własną szansę. Wymaga włączonego modułu Zapytań ofertowych. |
| `crm.quote_led_mode` | wyłączone | Tryb prowadzony ofertą: każda oferta utworzona od tej chwili dostaje jedną szansę sprzedażową, tworzoną i przesuwaną przez system (zobacz *Tryb prowadzony ofertą: jedna szansa sprzedażowa na ofertę*). Obowiązuje dla całej platformy. Wymaga modułu Zapytań ofertowych. |
| `crm.board_card_fields` | numer, organizacja, wartość, handlowiec, etykiety | Pola widoczne na karcie na tablicy, w kolejności, jako lista odwołań do pól. Zmieniaj je na karcie **Karta na tablicy** ekranu **CRM → Konfiguracja**, która proponuje istniejące pola, a nie tutaj. |

Wydarzenia, przypomnienia i kalendarz nie dodają żadnego ustawienia. E-mail z
przypomnieniem zmienia się i wyłącza na ekranie **Maile transakcyjne**, pod
nazwą *Event reminder*; to, jak często przypomnienia są sprawdzane, pięć
minut, które decydują o tym, że osoba jest online, i 24 godziny, po których
spóźnione przypomnienie jest pomijane, są stałe.

## Czego moduł nie robi

Rzeczy, których operator może szukać, a których w tym wydaniu nie ma:

- **Import i eksport** szans sprzedażowych — nie ma ani importu z pliku, ani
  eksportu.
- **E-mail, z jednym wyjątkiem.** Przypomnienie o wydarzeniu może być także
  e-mailem (zobacz *Wydarzenia i przypomnienia*). Każde inne powiadomienie
  trafia wyłącznie na dzwonek w Admin UI, a wiadomość jest wewnętrzna — dla
  osób pracujących nad szansą.
- **Wydarzenia wielodniowe i cykliczne.** Wydarzenie trwa jeden dzień; targi,
  które trwają trzy dni, to trzy wydarzenia, a cotygodniową rozmowę dodaje się
  tydzień po tygodniu.
- **Ręczne zmiany w kalendarzu.** Niczego się w nim nie przeciąga ani nie
  rozciąga i nie tworzy się w nim wydarzeń: Kalendarz jest widokiem, a
  wydarzenia dodaje się w ich szansie.
- **Rodzaje i kolory wydarzeń.** Jest jeden rodzaj wydarzenia, rysowany jednym
  kolorem; nie ma kategorii, pola na miejsce ani uczestników i nikogo się na
  nie nie zaprasza.
- **Wydarzenia bez szansy** — kalendarz osobisty.
- **Synchronizacja z innym kalendarzem.** Nie ma synchronizacji z Google
  Calendar ani z Outlookiem i nie ma eksportu iCalendar.
- **Ustawienie strefy czasowej.** Kalendarz podąża za przeglądarką każdej
  osoby.
- **Wydarzenia w innych miejscach modułu.** Wydarzenia nie są oferowane
  webhookom wychodzącym, nie pojawiają się w analityce i nie są polem karty na
  tablicy.
- **Zysk.** Każdy wskaźnik jest wartością; kosztów ani marży nie ma.

## Dane demonstracyjne

Dane demonstracyjne są opcjonalne: instancja, która sprzedaje naprawdę, nie
potrzebuje żadnych, a powstają dopiero po uruchomieniu `endora demo seed`.
Wtedy CRM dostaje lejek, na który można popatrzeć:

- **Trzy etykiety** — `Key account`, `Upsell` i `Tender`. To własne dane
  demonstracyjne modułu.
- **Dwanaście szans** dla demonstracyjnej organizacji, po dwie w każdym statusie
  domyślnego przepływu (nowa, zakwalifikowana, oferta, negocjacje, wygrana,
  przegrana). Sześć jest przypisanych do jednego demonstracyjnego handlowca,
  pięć do drugiego, a jedna do nikogo. Jedenaście ma wartość wpisaną ręcznie;
  jedna ma wartość wyliczaną z powiązanych dokumentów i jest warta zero, dopóki
  nic nie zostanie z nią powiązane.
- **Historię** każdej z nich, rozłożoną na trzy miesiące przed zasileniem,
  dzięki czemu ekran analityki ma zamknięte szanse, czas w statusie i więcej
  niż jeden miesiąc do pokazania.
- **Notatki** przy czterech z nich i wymianę **wiadomości wewnętrznych** przy
  jednej — jedna notatka wskazuje demonstracyjny produkt, jedna wiadomość
  wspomina osobę; demonstracyjnego kupującego jako osobę kontaktową przy
  czterech; etykiety przy dziewięciu.
- **Osiem wydarzeń** w sześciu z ośmiu otwartych szans — wizyty u klienta,
  rozmowy i dwa całodniowe terminy — dzięki czemu kalendarz i karta Wydarzenia
  nie są puste. Ich daty liczone są od dnia zasilenia: siedem przypada w
  ciągu dwóch tygodni po nim, a jedno pięć dni przed nim. **Żadne nie ma
  przypomnienia**, więc zasilone demo nie tworzy wpisu w dzwonku i nie wysyła
  e-maila. Cztery zamknięte szanse nie mają wydarzeń.

Szanse tworzy pakiet kompozycji demo (`@endora-commerce/demo-composition`),
ponieważ każda należy do organizacji i do administratora — a to rekordy innych
modułów. Instancja, która nie zainstalowała tego pakietu, dostaje tylko trzy
etykiety.

Czego demonstracyjny lejek nie ma:

- **Żadnego powiązanego zamówienia ani zapytania ofertowego.** Sklep
  demonstracyjny nie zawiera ani jednych, ani drugich, więc żadna szansa nie ma
  powiązanego dokumentu i żadna nie pokazuje synchronizacji ze statusem
  zamówienia. Żeby ją zobaczyć, utwórz zamówienie z demonstracyjnej szansy.
- **Żadnej historii zmian.** Zakładka Historia zasilonej szansy jest pusta: demo
  zapisuje rekordy bezpośrednio, z datami wstecz, a zakładka pokazuje tylko to,
  co zrobiono przez Admin UI albo API. Wszystko, co zrobisz z demonstracyjną
  szansą później, jest zapisywane jak zwykle.
- **Żadnych mapowań.** Konfiguracja przepływu zostaje dokładnie taka, jak po
  instalacji.

Ponowne zasilenie nie zmienia niczego, co już istnieje: szansa, którą
przesunięto albo edytowano, zostaje taka, jak ją zostawiono — a szansa
zasilona, zanim pojawiły się wydarzenia, nie dostaje żadnego; żeby je mieć,
wykonaj reset i zasil dane ponownie.
`endora demo reset` usuwa dwanaście szans i trzy etykiety wraz ze wszystkim,
co jest do tych szans dołączone. Usuwa też każdą inną szansę otwartą dla
organizacji demonstracyjnej, bo ta organizacja jest wycofywana razem ze
wszystkim, co w niej utworzono. Szanse wszystkich pozostałych organizacji
i etykiety utworzone samodzielnie pozostają nietknięte.

**Reset nie zależy od tego, czy CRM jest włączony.** Gdy moduł jest wyłączony,
szanse organizacji demonstracyjnej i tak są usuwane razem z nią — inaczej nie
dałoby się tej organizacji usunąć — ale trzy demonstracyjne etykiety zostają,
bo własne dane demonstracyjne modułu nie są ruszane, dopóki jest wyłączony.
Usuwa je reset uruchomiony przy włączonym CRM.

## Wyszukiwanie globalne

Wyszukiwanie globalne w panelu administracyjnym (paleta poleceń, ⌘K / Ctrl+K) znajduje szanse sprzedażowe. Ten moduł udostępnia poniższe pola; to, które z nich są używane, wybiera się na ekranie konfiguracji wyszukiwania globalnego.

| Pole | Przeszukiwane domyślnie |
| --- | --- |
| Numer szansy sprzedażowej | tak |
| Tytuł | tak |
| Nazwa organizacji | tak |
| Opis | nie |

Wynik pokazuje numer i tytuł, organizację oraz status, a jego wybranie otwiera szansę sprzedażową. Szanse sprzedażowe pojawiają się dla roli z uprawnieniem `crm:read`, w zakresie organizacji administratora. Gdy CRM jest wyłączony, nie są przeszukiwane ani widoczne na ekranie konfiguracji; ich konfiguracja zostaje zachowana.

## Gdy konto klienta zostaje zanonimizowane {#when-a-customer-is-anonymised}

Anonimizacja konta klienta usuwa też teksty z szans sprzedażowych. Szanse, ich statusy, wartości, daty
i powiązania zostają.

**W szansach organizacji osobistej**, gdy wszystkie jej konta są zanonimizowane, znikają teksty, które
administratorzy napisali o tej osobie:

- notatki i wiadomości wewnętrzne wraz z rekordami, do których się odwołują;
- opis szansy;
- nazwy i opisy wydarzeń; wydarzenie zostaje pod neutralną nazwą, a przypomnienia w powiadomieniach panelu
  wymieniają tylko szansę;
- powody wpisane przy zmianie statusu przez administratora albo przez klienta, który odrzucił ofertę;
- w tytule, który zaczyna się od numeru powiązanego zamówienia lub zapytania ofertowego i myślnika,
  wszystko po numerze, bo automatycznie utworzona szansa ma tam nazwę organizacji. Znika też to, co
  administrator zmienił w tej części.

**W szansach firmy** znika jeden tekst: powód, który zanonimizowany klient podał, odrzucając ofertę.
Reszta zostaje.

**Zostają, więc sprawdź je samodzielnie, gdy ktoś prosi o usunięcie swoich danych:**

- pliki załączone do szansy;
- tytuły wpisane ręcznie;
- tagi i [pola niestandardowe](#pola-niestandardowe);
- wykonane już dostarczenia webhooków, które zawierają tytuł i powód wpisany przez administratora. Są
  przechowywane domyślnie przez 365 dni; skraca to ustawienie `webhooks.delivery_retention_days`;
- powód skopiowany do zmiany statusu powiązanego zamówienia, bo należy do historii zamówienia;
- przypomnienia o wydarzeniach wysłane już e-mailem.

Teksty, które administratorzy dopiszą w tych szansach po anonimizacji, też zostają. Nie wpisuj tam danych
tej osoby.

Organizacja, której jedyne konto jest usunięte, ale niezanonimizowane, zachowuje teksty, bo konto można
jeszcze przywrócić.

Usunięty tekst wygląda tak, jakby go nie podano, także w historii zmian. Formularz edycji
szansy albo wydarzenia, który administrator miał otwarty, zostaje odrzucony z kodem `409`, więc tekstu nie da
się zapisać z powrotem.

Dzieje się to w chwili anonimizacji konta. Codzienne zadanie robi to samo dla kont zanonimizowanych, zanim ta
funkcja powstała, oraz dla tego, czego nie udało się usunąć. Zapytania ofertowe i Powiadomienia panelu
mogą być wtedy wyłączone. Dzieje się tak również przy wyłączonym module CRM: wtedy raz dziennie robi to
platforma; zob. *Dane osobowe w wyłączonym module* w dokumentacji cyklu życia modułów. Dziennik audytu zapisuje
`crm.opportunity.erase_personal_texts` na organizacji i `crm.opportunity.erase_decline_reasons` na koncie,
z samymi liczbami, bez tekstów.

## Po scaleniu organizacji {#when-organizations-are-merged}

Szanse sprzedaży duplikatu przechodzą do organizacji, która zostaje. Jeśli moduł CRM jest
wyłączony podczas scalania, jego krok zostaje odroczony i wykonuje się sam po ponownym włączeniu
modułu. Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
