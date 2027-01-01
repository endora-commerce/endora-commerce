---
title: Pola niestandardowe
description: Typowane pola, które operator dodaje do zamówień, zapytań ofertowych, szans sprzedażowych i innych rekordów bez zmiany kodu, edytowane na jednym ekranie, dostępne jako filtry list w panelu i przenoszone z jednego rekordu do rekordu z niego utworzonego.
---

# Pola niestandardowe (`custom_fields`)

Pola niestandardowe pozwalają operatorowi dodać własne, typowane pola do rekordów platformy —
numer zamówienia zakupu klienta przy zamówieniu, region przy zapytaniu ofertowym, źródło leada
przy szansie sprzedażowej — jako dane, bez zmiany kodu i bez migracji. Pole definiuje się raz, na
ekranie **Pola niestandardowe** (`/custom-fields`), a od tej chwili jest wypełniane, pokazywane i —
tam, gdzie lista na to pozwala — używane do filtrowania wszędzie, gdzie obsługuje się rekordy tego
rodzaju.

## Rekordy, które przyjmują pola niestandardowe

| Rekordy | Dostępne | Może być filtrem listy |
| --- | --- | --- |
| Zamówienia | zawsze | tak — lista zamówień |
| Zapytania ofertowe | gdy moduł `quote_requests` jest włączony | tak — lista zapytań ofertowych |
| Szanse sprzedażowe | gdy moduł `crm` jest włączony | tak — lista szans sprzedażowych |
| Projekty | gdy moduł `projects` jest włączony | tak — lista projektów |
| Zadania | gdy moduł `tasks` jest włączony | tak — lista zadań |
| Notatki szans sprzedażowych | gdy moduł `crm` jest włączony | nie |
| Notatki projektów | gdy moduł `projects` jest włączony | nie |
| Organizacje | zawsze | tak — lista organizacji |
| Klienci | zawsze | tak — lista klientów |
| Kategorie | zawsze | nie |
| Produkty | zarządzane w **Katalog → Atrybuty**, tutaj tylko do odczytu | nie |

**Typ, który podąża za modułem, znika razem z nim.** Gdy moduł `quote_requests` jest wyłączony,
pola zapytań ofertowych nie są wyświetlane, nie można ich tworzyć ani edytować i nie zwraca ich API
definicji — dokładnie tak, jak pola szans sprzedażowych przy wyłączonym `crm`, pola projektów przy
wyłączonym `projects` i pola zadań przy wyłączonym `tasks`; pola notatek szans sprzedażowych i notatek
projektów również podążają za `crm` i `projects`. Nic nie jest usuwane: pola, ich opcje i wszystkie zapisane wartości wracają bez zmian po ponownym włączeniu
modułu.

## Tworzenie pola

Wybierz typ rekordu na ekranie **Pola niestandardowe** i naciśnij **Nowe pole** nad tabelą (albo
**Dodaj pole**, gdy typ nie ma jeszcze żadnego pola). Pole definiuje się w całości na osobnej
stronie — w tym samym formularzu, w którym później się je edytuje, z tymi samymi sekcjami w tej samej
kolejności. Strona ma własny adres (`/custom-fields/new`), więc można ją dodać do zakładek albo
otworzyć z palety poleceń (⌘K / CTRL+K, **Nowe pole niestandardowe**):

1. **Definicja**
   - **Typ rekordu** — wstępnie ustawiony na typ widoczny na stronie; można wybrać każdy typ
     zarządzany na tym ekranie.
   - **Typ** — *Tekst*, *Liczba*, *Tak / Nie*, *Data*, *Pojedynczy wybór* lub *Wielokrotny wybór*.
   - **Klucz** — identyfikator pola: małe litery, cyfry i podkreślenia, zaczyna się od litery,
     najwyżej 64 znaki (`po_number`). Po utworzeniu pola nigdy się nie zmienia. Nowe pole typu
     **Klient** nie może mieć klucza `extensions`: strona klienta wysyła pod tym kluczem pola
     dodane przez moduły, obok pól niestandardowych. Pole klienta z kluczem `extensions` utworzone
     przed zarezerwowaniem klucza nadal działa, ale dopóki istnieje, strona nie może zapisać pól
     modułów. Nowe pole typu **Zamówienie** również nie może mieć klucza `extensions`, aby
     zamówienie zachowało ten klucz dla pól, które moduły do niego dodadzą; pole zamówienia z
     kluczem `extensions` utworzone wcześniej nadal działa.
2. **Etykiety** — **etykieta domyślna** (wymagana) i po jednej, nieobowiązkowej, etykiecie na
   każdy język włączony na ekranie Języki. Rekord pokazuje etykietę w języku czytającego, a gdy jej
   brak — etykietę domyślną. Etykieta w języku, który nie jest już włączony, zostaje w formularzu i
   zapis jej nie usuwa.
3. **Opcje**, dla *Pojedynczego wyboru* i *Wielokrotnego wyboru* — **Dodaj opcję** dodaje wiersz z:
   - **zapisaną wartością**, którą przechowują rekordy — niepowtarzalną w obrębie pola;
   - **etykietą domyślną** (wymaganą) i etykietą w każdym włączonym języku. Gdy języków jest więcej
     niż dwa, są zwinięte pod przyciskiem **Tłumaczenia**, który podaje, ile z nich wypełniono;
     **Pokaż wszystkie tłumaczenia** nad opcjami rozwija je we wszystkich opcjach naraz;
   - **Domyślna** — opcją, od której zaczyna nowy rekord. Pole *Pojedynczego wyboru* może mieć
     najwyżej jedną opcję domyślną, pole *Wielokrotnego wyboru* — kilka. Żadne nie musi jej mieć;
   - **Przesuń w górę** / **Przesuń w dół** — kolejnością, w jakiej opcje są oferowane, oraz
     **Usuń**.
   Opcje zapisują się razem z polem, więc nic nie zostaje zapisane przed naciśnięciem **Dodaj pole**.
4. **Reguły**
   - **Adres internetowy** — dostępne dla pola typu *Tekst*. Jego wartości są pokazywane jako linki.
     Zobacz [Pola z adresem internetowym](#web-address-fields).
   - **Wymagane** — rekordu nie da się zapisać bez wartości.
   - **Kto widzi wartość** — *Wewnętrzne* (tylko administratorzy, domyślnie) albo *Klient* (wartość
     trafia też do klienta w sklepie oraz do integracji korzystających z zewnętrznego API).
   - **Dostęp w panelu** — *Edytowalne* (domyślnie), *Tylko do odczytu* albo *Ukryte*: jak pole
     wygląda w panelach administracyjnych, w których edytuje się rekordy. Zob. sekcję *Dostęp w
     panelu* poniżej.
   - **Zbieraj od kupującego podczas rejestracji** — dostępne tylko dla pól organizacji i klientów.
     Zob. sekcję *Zbieranie pola od kupującego* poniżej.
   - **Kupujący może edytować na swoim koncie** — dostępne tylko dla pól organizacji. Zob. sekcję
     *Zbieranie pola od kupującego* poniżej.
5. **Zachowanie**
   - **Używaj jako filtra listy** — dostępne dla typów rekordów, które tabela powyżej oznacza jako
     *tak*. Zob. [Filtry list](#filtry-list).
   - **Przenoś wartość do: …** — jedno pole wyboru na każdy typ rekordu, do którego wartość może
     trafić, każde z własną linią pomocy, dostępne tylko dla zapytań ofertowych, zamówień i szans
     sprzedażowych. Zob. sekcję *Przenoszenie wartości między zapytaniami ofertowymi, zamówieniami
     i szansami sprzedażowymi* poniżej.

Przycisk **Dodaj pole** na pasku u dołu strony tworzy pole ze wszystkim powyżej w jednym kroku.
Zanim cokolwiek zostanie wysłane, strona sprawdza format klucza, etykietę domyślną, to, czy każda
opcja ma zapisaną wartość nieużywaną przez inną opcję i etykietę domyślną, oraz liczbę opcji
domyślnych; każdy problem jest opisany przy polu, którego dotyczy, a fokus przechodzi do pierwszego
z nich. Odmowa serwera jest pokazywana tak samo — na przykład klucz użyty już w danym typie rekordu
przy kluczu — a strona zachowuje wszystko, co wpisano. Po utworzeniu pola wracasz do listy jego typu
rekordu, z zaznaczonym nowym polem i potwierdzeniem obok **Nowe pole**.

**Wyjście z niezapisanymi zmianami.** Jeśli po zmianie czegokolwiek opuścisz stronę linkiem **Pola
niestandardowe** nad tytułem, przez menu boczne albo przyciskiem Wstecz przeglądarki, strona zapyta,
czy odrzucić zmiany, czy zostać. **Anuluj** wychodzi bez pytania: jego naciśnięcie jest decyzją.

**Usuń** w menu akcji wiersza prosi o potwierdzenie, zanim pole zostanie usunięte. Tworzenie, edycja
i usuwanie pól wymaga uprawnienia `custom_fields:write`. Administrator z samym `custom_fields:read`
widzi tylko tabelę, bez żadnych kontrolek, które ją zmieniają, i może otworzyć pole, żeby odczytać
jego definicję.

## Edycja pola

Kliknij etykietę pola w tabeli albo wybierz **Edytuj** w menu akcji wiersza. Pole otwiera się na
osobnej stronie (`/custom-fields/<id>`), w tym samym formularzu co **Nowe pole**. Typ rekordu, klucz
i typ są pokazane jako stały tekst; resztę można zmienić:

- **Etykiety** — domyślną (wymaganą) i etykietę w każdym włączonym języku.
- **Opcje** pola wyboru — sekcja jest oznaczona **Działa od razu**: każdą opcję zmienia się
  osobno, od razu, bez naciskania **Zapisz**:
  - jej etykietę domyślną i etykiety w poszczególnych językach, zapisywane po opuszczeniu pola lub
    naciśnięciu Enter;
  - **Domyślna** — opcja wstępnie wybrana dla nowego rekordu; w polu *Pojedynczego wyboru* najpierw
    odznacz bieżącą opcję domyślną, a potem zaznacz inną;
  - **Przesuń w górę** / **Przesuń w dół** — zmienia kolejność, w jakiej opcja jest oferowana;
  - **Usuń** — po potwierdzeniu w wierszu opcji. Opcji, którą ma jeszcze którykolwiek rekord, nie
    można usunąć: strona mówi o tym przy opcji, podając jej etykietę, i prosi, by najpierw zmienić
    wartość tych rekordów;
  - **Dodaj opcję** — z zapisaną wartością, której nie używa inna opcja, i etykietami.
  **Zapisana wartość** opcji nigdy się nie zmienia — to ją przechowują rekordy — więc zmiana
  etykiety opcji nie psuje żadnego rekordu ani filtra.
- **Adres internetowy**, dla pola typu *Tekst*. Zobacz [Pola z adresem internetowym](#web-address-fields).
- **Wymagane** — po włączeniu formularz wyjaśnia skutki: istniejące rekordy zachowują swoje wartości,
  a rekord bez wartości tego pola będzie jej wymagał przy następnej edycji jego pól
  niestandardowych. Nic nie jest uzupełniane automatycznie.
- **Kto widzi wartość** — ten sam wybór, który daje kolumna *Widoczne dla* w tabeli. Zmiana, po
  której przenoszenie wartości przestałoby działać, najpierw pyta o potwierdzenie, tak jak w tabeli.
- **Dostęp w panelu**, **Zbieraj od kupującego podczas rejestracji** i **Kupujący może edytować na
  swoim koncie**, z tymi samymi regułami co przy tworzeniu pola.
- **Używaj jako filtra listy**, tam gdzie typ rekordu na to pozwala.
- **Przenoś wartość do: …**, tam gdzie typ rekordu na to pozwala — jedno pole wyboru na każdy typ
  docelowy, każde z własną linią pomocy.

Zmiany opcji zapisują się od razu, więc po pierwszej z nich przycisk **Anuluj** zmienia się
w **Zamknij**, a wyjście ze strony nigdy o nie nie pyta. **Zapisz** wysyła tylko to, co zmieniono,
a gdy nic się nie zmieniło — nic; w obu przypadkach wracasz do listy z zaznaczonym polem. Jeśli
zmiana zostanie odrzucona, strona pozostaje otwarta z podanym powodem obok **Zapisz**. Każda zmiana
trafia do dziennika audytu jako zmiana pola.

Pole typu rekordu, którym zarządza inny moduł (na przykład atrybuty produktów), otwiera się tylko do
odczytu, z linkiem do ekranu, na którym się nim zarządza.

**Czego nie da się zmienić.** Klucz, typ rekordu i typ są stałe po utworzeniu pola; żeby je zmienić,
utwórz nowe pole. Opcji w użyciu nie można usunąć. Żadna edycja nie zmienia wartości, którą rekord
już ma.

## Pola z adresem internetowym {#web-address-fields}

Niektóre rekordy mają swoją stronę w innym systemie — ten sam klient w CRM, projekt w repozytorium
dokumentów. Oznacz pole typu *Tekst* jako **Adres internetowy**, wklej do niego adres tej strony, a
otworzysz ją jednym kliknięciem.

- **Gdzie jest linkiem.** W panelu pól niestandardowych każdego rekordu, który go pokazuje —
  projektów, zamówień, zapytań ofertowych, klientów, organizacji, szans sprzedażowych i zadań — oraz
  na liście pól projektu dla osoby, która może projekt tylko przeglądać. Link otwiera się w nowej
  karcie i nie daje drugiej stronie dostępu do strony panelu. Gdy pole można edytować, pole do
  zmiany wartości zostaje, a zapisany adres jest pokazany obok jako link. W innych miejscach —
  notatkach, historii, kartach, dokumentach, na liście pól szansy sprzedażowej dla osoby, która może
  szansę tylko przeglądać, w sklepie i API — wartość jest pokazywana jako zwykły tekst.
- **Co można zapisać.** Pełny adres zaczynający się od `http://` lub `https://`, najwyżej 2 048
  znaków: bez nazwy użytkownika i hasła, bez spacji i ukośników wstecznych oraz bez niewidocznych
  znaków, na przykład takiego, który odwraca kierunek tekstu. Wszystko inne jest odrzucane przy
  zapisie, przy polu, na każdym typie rekordu — także wartość wpisana przez kupującego w sklepie,
  który dostaje tę samą regułę.
  Pusta wartość jest dozwolona, chyba że pole jest wymagane.
- **Adres z literami spoza alfabetu łacińskiego** w domenie (`bücher.example`) jest przyjmowany.
  Taka domena może wyglądać jak inna, dlatego za linkiem pokazana jest domena w postaci, w jakiej
  odwiedzi ją przeglądarka (`xn--bcher-kva.example`), tak samo jak dla domeny zapisanej kodami `%`.
- **Oznaczenie pola, które jest już w użyciu,** zachowuje wszystkie zapisane wartości. Wartość, która
  nie jest adresem, jest pokazywana jako zwykły tekst i nie blokuje zapisu pozostałych pól rekordu;
  jest odrzucana dopiero wtedy, gdy ktoś ją zmieni. Wartość przenoszona z zapytania ofertowego,
  zamówienia lub szansy sprzedażowej, która nie jest adresem, nie jest przenoszona — jak każda
  wartość, której pole docelowe nie może przyjąć.
- **Zdjęcie oznaczenia** zachowuje wartości; znów są pokazywane jako zwykły tekst. Zmiana typu pola
  na inny niż *Tekst* zdejmuje oznaczenie.

## Dostęp w panelu

Niektóre pola utrzymuje integracja albo własny kod instancji — sumę kontrolną synchronizacji,
zewnętrzny numer klienta — i administrator nie powinien zmienić ich przypadkiem. **Dostęp w panelu**
określa, jak takie pole wygląda w panelach administracyjnych, w których edytuje się rekordy
(zamówienie, organizacja, klient, kategoria, zapytanie ofertowe):

| Dostęp w panelu | W panelu administracyjnym |
| --- | --- |
| *Edytowalne* (domyślnie) | pole do wpisania wartości, jak każde inne |
| *Tylko do odczytu* | etykieta i zapisana wartość (myślnik, gdy jej brak), bez pola do wpisania |
| *Ukryte* | niewidoczne |

Zapis panelu wysyła tylko pola edytowalne, więc wartość tylko do odczytu albo ukryta nigdy nie
zostanie z panelu nadpisana — także taka, którą integracja zapisała już po otwarciu strony. Jeśli
zapis zostanie odrzucony z powodu pola tylko do odczytu albo ukrytego (na przykład jego zapisana
wartość przestała pasować do pola), panel podaje, o które pole chodzi, i że zmienia się je na
ekranie **Pola niestandardowe**.

**Dostęp w panelu to wygoda panelu administracyjnego, a nie kontrola dostępu.** Pola tylko do
odczytu i ukryte można nadal odczytywać i zapisywać przez API, mogą być filtrami list, a eksport i
dziennik audytu obejmują je dokładnie tak jak pola edytowalne. Kto może edytować rekord przez API,
ten może zmienić te wartości; żeby odciąć kogoś od wartości, użyj uprawnień, a nie dostępu w panelu.

**Pole wymagane musi pozostać edytowalne.** Pole nie może być jednocześnie wymagane i tylko do
odczytu albo ukryte: każdy zapis rekordu sprawdza wszystkie pola wymagane, więc pole wymagane,
którego nikt nie może wypełnić w panelu, uniemożliwiłoby tam zapis każdego rekordu bez wartości.
Formularz wyłącza *Tylko do odczytu* i *Ukryte*, dopóki zaznaczone jest **Wymagane**, a
**Wymagane** — dopóki pole nie jest edytowalne, w obu przypadkach z podaniem powodu. Tabela
definicji pokazuje każde pole niezależnie od dostępu w panelu, z oznaczeniem *Tylko do odczytu*
albo *Ukryte*.

Atrybuty produktów mają to samo ustawienie, na ekranie **Katalog → Atrybuty**.

## Zbieranie pola od kupującego

Pole może wypełnić kupujący w formularzu rejestracji w sklepie — wtedy informacje potrzebne o nowym
kliencie biznesowym (skąd o was wie, branża, numer telefonu) przychodzą razem z rejestracją, a nie w
późniejszym e-mailu. Zaznacz w polu **Zbieraj od kupującego podczas rejestracji**:

- Pola **organizacji** pojawiają się w sekcji firmy formularza rejestracji B2B i są zapisywane w
  nowej organizacji; pola **klienta** pojawiają się w sekcji danych osobowych i są zapisywane na
  koncie osoby, która się rejestruje.
- Sklep pokazuje zaznaczone pola, każde z etykietą w języku sklepu, z oznaczeniem pól wymaganych,
  bez zmiany kodu; zmiana na ekranie **Pola niestandardowe** dociera do formularza w ciągu kilku
  minut.
- **Zbierać można tylko pola widoczne dla klientów.** Opcja jest niedostępna, z podaniem powodu,
  dopóki *Kto widzi wartość* ma wartość *Wewnętrzne* — kupujący nigdy nie jest proszony o wartość,
  której nie mógłby potem odczytać — oraz dla pola Page Builder. Zmiana zbieranego pola na
  *Wewnętrzne* jest odrzucana, dopóki opcja jest zaznaczona.
- Zbierane pole może być w panelu tylko do odczytu albo ukryte, chyba że jest wymagane.
- Tabela definicji oznacza zbierane pola etykietą *Rejestracja*, a pola, które kupujący może
  edytować na swoim koncie, etykietą *Konto kupującego*.

**Co kupujący może wysłać, a co jest odrzucane.** Rejestracja przyjmuje wartości tylko dla pól
zaznaczonych do rejestracji — każdy inny klucz, pole wewnętrzne, pole drugiego typu rekordu albo
nieistniejące jest **odrzucane, nigdy pomijane**, a rejestracja nie dochodzi do skutku. Wymagane
zbierane pole musi zostać wypełnione; wymagane pole, które nie jest zbierane, nie jest wymagane przy
rejestracji. Każda wartość jest sprawdzana tak jak wartość wpisana przez administratora (typ, opcje,
daty, liczby), a do tego obowiązują trzy limity dla anonimowego autora: tekst ma najwyżej 1 000
znaków po usunięciu spacji z początku i końca, tekst złożony z samych spacji liczy się jako pusty, a
jednorazowo można wysłać najwyżej 50 pól jednego typu rekordu. Każda odmowa jest podana przy swoim
polu, w języku kupującego; odrzucona rejestracja niczego nie tworzy.

Zebrana wartość jest daną osobową jak reszta konta: anonimizacja klienta czyści jego wartości pól
niestandardowych, a wpis rejestracji w dzienniku audytu zapisuje, które pola wypełniono, nigdy ich
wartości.

**Edycja na koncie kupującego.** Pole organizacji można też otworzyć na stronie firmy na koncie
kupującego: zaznacz **Kupujący może edytować na swoim koncie**, z tymi samymi regułami (pole
widoczne dla klientów, nie Page Builder). Każdy członek organizacji widzi tam pola widoczne dla
klientów; członkowie, których rola pozwala edytować dodatkowe pola organizacji — jej
administratorzy — zmieniają pola zaznaczone. Sprawdzane są tylko wysłane pola, więc wymagane pole,
którego kupujący nie zmieniał, ani pole wewnętrzne nigdy nie blokują zapisu. Pole może być otwarte
przy rejestracji, na koncie albo w obu miejscach.

Zbieranie od kupującego jest dostępne w tych dwóch formularzach, oba dla organizacji; pola klientów
zbiera się tylko przy rejestracji. Storefront utworzony przed wprowadzeniem danej opcji wymaga
niewielkiej zmiany, żeby pokazać pola; oba przypadki opisuje dokumentacja modułu `organizations`.

## Filtry list

**Używaj jako filtra listy** udostępnia pole jako filtr na liście jego rekordów w panelu: na liście
zamówień dla pola zamówienia, na liście zapytań ofertowych dla pola zapytania ofertowego, na liście
szans sprzedażowych dla pola szansy, i analogicznie na listach projektów, zadań, organizacji
i klientów. Kolumna *Filtr listy* w tabeli na ekranie **Pola niestandardowe** pokazuje, które pola
są filtrami list. Włączenie lub wyłączenie tej opcji nie zmienia żadnej zapisanej wartości. Na
każdej liście filtry są ukryte pod **Więcej filtrów**; na listach projektów, zadań, organizacji
i klientów widzi je tylko administrator, który może przeglądać pola niestandardowe.

Filtr jest opisany etykietą pola w języku administratora (w razie braku — etykietą domyślną) i
działa zależnie od typu:

| Typ | Filtr | Rekord pasuje, gdy |
| --- | --- | --- |
| Tekst | tekst, który zawiera | jego wartość zawiera ten tekst, bez względu na wielkość liter |
| Liczba | najmniejsza i największa wartość, obie opcjonalne | jego wartość mieści się w zakresie, z oboma końcami |
| Data | od dnia, do dnia, oba opcjonalne | jego data mieści się w zakresie, z oboma dniami |
| Tak / Nie | *Dowolnie*, *Tak* lub *Nie* | *Tak* pasuje do tak, *Nie* do nie |
| Pojedynczy wybór | jedna lub więcej opcji | ma którąkolwiek z nich |
| Wielokrotny wybór | jedna lub więcej opcji | ma którąkolwiek z nich |

**Rekord bez wartości nigdy nie pasuje** do filtra pola niestandardowego — nawet do *Nie* w polu
tak/nie. Kilka wartości jednego pola pasuje do którejkolwiek z nich; filtry różnych pól oraz
własne filtry listy muszą pasować wszystkie. Filtr zawęża całą listę — jej sumę i każdą stronę —
a nie tylko wiersze na ekranie, i nie wychodzi poza to, co administrator może zobaczyć.

Zmiana filtra wraca do pierwszej strony listy. Na listach zamówień, zapytań ofertowych, szans
sprzedażowych, projektów i zadań filtry są w adresie strony, więc przefiltrowaną listę można dodać
do zakładek albo wysłać współpracownikowi; na listach organizacji i klientów — tak jak pozostałe
filtry tych list — nie są. Na listach zamówień i zapytań ofertowych filtry są też pokazane jako usuwalne etykiety obok pozostałych aktywnych filtrów
i są zapamiętywane w zapisanych widokach.

**Filtr, który nie jest już dostępny.** Jeśli od ustawienia filtra lub zapisania adresu, który go
zawiera, wyłączono opcję pola albo
usunięto pole, lista odrzuca żądanie, mówi o tym, podając nazwę pola, i oferuje **Usuń ten filtr**.
Zapisany widok jest za to sprawdzany przy wczytaniu: niedostępny już filtr zostaje z niego usunięty,
z komunikatem, który go nazywa, zanim lista zostanie pobrana, a reszta widoku się wczytuje. Opcja
usunięta od tego czasu z pola znika z filtra bez komunikatu — żaden rekord nie może jej mieć.

**Szanse sprzedażowe: lista i tablica są niezależne.** Filtry tablicy wynikają z tego, co pokazują
jej karty; filtry pól niestandardowych listy szans sprzedażowych wynikają z tej opcji. Pole może być
jednym, nie będąc drugim. Pole karty tablicy, które nie jest filtrem listy, nie filtruje listy szans
— link, który filtrował nim listę, jest odrzucany do czasu włączenia opcji — a tablica, łącznie z
*Pokaż więcej*, działa bez zmian.

W sklepie ani w żadnym punkcie końcowym dla kluczy API nie ma filtrów pól niestandardowych.
Filtrowanie po polu *wewnętrznym* jest narzędziem administratora i nie ujawnia niczego, czego lista
i tak nie pokazywała.

## Przenoszenie wartości między zapytaniami ofertowymi, zamówieniami i szansami sprzedażowymi

Gdy jeden rekord powstaje z drugiego — zamówienie złożone z zapytania ofertowego, szansa sprzedażowa
otwarta dla zamówienia — pole może przekazać swoją wartość polu **o tym samym kluczu** w nowym
rekordzie. Pole zapytania ofertowego `order_source` z wartością *Targi* daje wtedy zamówieniu
złożonemu z tego zapytania `order_source` o wartości *Targi*, bez ponownego wpisywania.

### Pary

Opcja jest ustawiana w polu, **z którego** wartość pochodzi. Dostępnych jest pięć par:

| Pole w | może przenosić wartość do | kiedy |
| --- | --- | --- |
| Zapytaniach ofertowych | Zamówień | klient składa zamówienie z zaakceptowanego zapytania ofertowego (zob. *Zamówienia*) |
| Zapytaniach ofertowych | Szans sprzedażowych | CRM otwiera szansę sprzedażową dla zapytania |
| Zamówieniach | Szans sprzedażowych | CRM otwiera szansę sprzedażową dla zamówienia albo zamówienie dołącza do szansy zapytania ofertowego, z którego zostało złożone |
| Szansach sprzedażowych | Zapytań ofertowych | administrator tworzy zapytanie ofertowe z szansy sprzedażowej |
| Szansach sprzedażowych | Zamówień | administrator tworzy zamówienie z szansy sprzedażowej |

Żaden inny typ rekordu nie oferuje tej opcji: pole kategorii, produktu, klienta ani organizacji nie
ma pola wyboru **Przenoś wartość do: …**. Pole zamówienia nie oferuje *Zapytania ofertowego* —
zapytanie ofertowe, które klient sklonował z zamówienia, nie otrzymuje żadnej przeniesionej
wartości. Pola, które podążają za modułem, podążają za nim także tutaj: gdy moduł `crm` jest
wyłączony, żadne pole wyboru nie wskazuje szans sprzedażowych, a pola szans nie są wyświetlane; gdy
wyłączony jest `quote_requests`, to samo dotyczy zapytań ofertowych — i nic nie jest przenoszone do
tych rekordów ani z nich. Opcje są zachowywane i znów działają po powrocie modułu; rekordy
utworzone w międzyczasie nie są później uzupełniane.

### Co jest przenoszone i kiedy

- **Raz, w chwili połączenia rekordów.** Wartość jest przenoszona, gdy nowy rekord powstaje albo
  zostaje połączony ze źródłem — i tylko wtedy. Późniejsza edycja któregokolwiek z rekordów nie
  zmienia drugiego. Włączenie lub wyłączenie opcji nie zmienia żadnej zapisanej wartości i nie
  uzupełnia rekordów utworzonych wcześniej.
- **Tylko do pustego pola.** Jeśli nowy rekord ma już wartość dla tego klucza — wpisaną ręcznie albo
  przeniesioną z wcześniejszego dokumentu — ta wartość zostaje. Gdy dwa zamówienia z różnymi
  wartościami dołączają do jednej szansy sprzedażowej, pierwsze wypełnia jej pole, a drugie go nie
  zmienia.
- **Tylko wartość.** Puste pole źródłowe niczego nie przenosi i nigdy nie czyści pola docelowego.
  Wartość pozostawiona na rekordzie przez pole, które później usunięto, nie jest przenoszona.
- **Tylko w obrębie jednej organizacji.** Oba rekordy zawsze należą do tej samej organizacji; z pary
  rekordów różnych organizacji nic nie jest przenoszone.
- **Nigdy nie przeszkadza.** Przenoszenie nigdy nie sprawia, że składanie zamówienia przez klienta,
  zamówienie lub zapytanie ofertowe tworzone przez administratora albo szansa sprzedażowa kończą
  się błędem. Inne wymagane pole pozostawione puste w nowym rekordzie nie blokuje przeniesienia
  wartości, a przenoszenie nie dodaje żadnego nowego powodu odrzucenia rekordu.
- **Ręczne powiązanie niczego nie przenosi.** Powiązanie istniejącego zamówienia lub zapytania
  ofertowego z szansą sprzedażową na karcie *Powiązania* szansy albo z panelu *Powiązana szansa*
  dokumentu nie przenosi żadnej wartości w żadną stronę i niczego nie zapisuje.

### Kiedy można włączyć opcję

**Przenoś wartość do: …** zostaje przyjęte tylko wtedy, gdy docelowy typ rekordu ma pole o tym samym
kluczu, które może przyjąć wartość. W przeciwnym razie zapis jest odrzucany, strona pozostaje
otwarta, a komunikat podaje powód:

| Odmowa | Znaczenie |
| --- | --- |
| Brak pola o tym kluczu w typie docelowym | Najpierw utwórz pole w docelowym typie rekordu. |
| Inny typ | Oba pola muszą mieć ten sam typ. Nic nie jest rozszerzane: *Pojedynczy wybór* nie przenosi się do *Wielokrotnego wyboru*, a żaden typ — do *Tekstu*. Komunikat podaje oba typy. |
| Brakujące opcje | W polu wyboru każda zapisana wartość opcji tego pola musi istnieć w polu docelowym. Etykiety mogą się różnić, a pole docelowe może mieć więcej opcji. Komunikat wymienia brakujące wartości. |
| Widoczne dla klientów | To pole jest *Wewnętrzne*, a pole docelowe — *Klient*. Wartość wewnętrzna stałaby się widoczna dla klientów, więc zapis jest odrzucany — najpierw zmień, kto widzi wartość, w jednym z dwóch pól. Przenoszenie z *Klienta* do *Wewnętrznego* oraz między polami o tej samej widoczności jest dozwolone. |
| Wyłączony moduł | Moduł docelowego typu rekordu jest wyłączony. |

Przenoszenie nie zmienia widoczności żadnego pola: wartość przeniesioną do pola **docelowego** widzi
ten, kto może czytać to pole. Włączenie lub wyłączenie opcji jest zmianą pola jak każda inna i trafia
do dziennika audytu.

**Widoczność pola szansy sprzedażowej dotyczy dokumentu, do którego trafia wartość.** Szanse
sprzedażowe widzą tylko administratorzy, więc *kto widzi wartość* nie zmienia niczego w samej szansie.
Rozstrzyga natomiast, dokąd wartość może trafić: pole szansy ustawione na *Klient* może przenosić
wartość do pola zamówienia lub zapytania ofertowego widocznego dla klientów, a wtedy klient widzi tę
wartość w tym zamówieniu lub zapytaniu. Zostaw pole szansy jako *Wewnętrzne* — to ustawienie
domyślne — chyba że jego wartość jest przeznaczona dla klienta.

### Zmiana pola, które przenosi lub przyjmuje wartość

Pole, które bierze udział w przenoszeniu, nadal można zmienić lub usunąć. Przed zmianą, po której
wartości przestałyby być przenoszone, ekran ostrzega i wymienia każde pole po drugiej stronie, w
postaci *typ rekordu · klucz*:

| Zamierzasz | Ostrzeżenie pojawia się, gdy | Przycisk, który kontynuuje |
| --- | --- | --- |
| usunąć opcję (**Usuń** na stronie pola) | pole przenoszące wartość do tego pola ma tę opcję | **Usuń opcję mimo to** |
| dodać opcję (**Dodaj opcję**) | to pole przenosi wartość do pola, które tej opcji nie ma | **Dodaj opcję mimo to** |
| zmienić w tabeli, *kto widzi wartość* | to pole stałoby się widoczne dla *Klienta*, a przenosi do niego pole *Wewnętrzne*, albo stałoby się *Wewnętrzne*, a przenosi do pola widocznego dla *Klienta* | **Zmień widoczność mimo to** |
| usunąć pole (kosz) | pole przenosi wartość do jakiegokolwiek pola lub ją od niego przyjmuje | **Usuń pole mimo to** |

Przyciski usunięcia opcji i pola są czerwone, jak każda nieodwracalna akcja. **Anuluj** niczego nie
zmienia. Zmiana, która nie przerywa żadnego przenoszenia, pyta o tyle samo co wcześniej — a tam,
gdzie pojawia się ostrzeżenie, zastępuje ono zwykłe potwierdzenie usunięcia, zamiast dodawać drugie.
Typu pola nie można zmienić na tym ekranie, więc nie ma dla niego ostrzeżenia.

Kontynuowanie zostawia opcję **Przenoś wartość do: …** bez zmian. Kolumna **Przenosi do** w tabeli
wymienia typy rekordów, do których pole przenosi wartość; przenoszenie, które przestało działać, jest
oznaczone jako **Niezgodne**, z powodem — brakującym polem, dwoma typami, brakującymi opcjami albo
widocznością — wypisanym pod oznaczeniem. Oznaczenie znika, gdy tylko pola znów do siebie pasują
albo opcja zostanie wyłączona.

### Wartość, która nie została przeniesiona

Oznaczenie jest ostrzeżeniem, a nie wyłącznikiem: przenoszenie oznaczone jako *Niezgodne* nadal
działa, a każda wartość jest oceniana względem pola docelowego **w takim stanie, w jakim jest w
chwili tworzenia rekordu**. Wartość wyboru, której opcję pole docelowe w międzyczasie zyskało, jest
przenoszona; przenoszenie, które tabela pokazywała jako poprawne, zostaje pominięte, jeśli pole
docelowe do tego czasu przestało pasować.

Wartość, której nie da się przenieść, jest pomijana, rekord i tak powstaje, a nowy rekord mówi, czego
w nim zabrakło — **jeden** wpis na jedno przeniesienie, z każdym pominiętym polem wymienionym raz,
razem z powodem:

| Rekord docelowy | Gdzie jest wpis |
| --- | --- |
| Zamówienie | wewnętrzna notatka *Systemu* w komentarzach zamówienia — nigdy niepokazywana klientowi i niewysyłająca powiadomień |
| Zapytanie ofertowe | wpis *Systemu* w historii zapytania — tylko w panelu administracyjnym, nigdy w widoku zapytania u klienta |
| Szansa sprzedażowa | wpis jej utworzenia albo dołączenia zamówienia w jej *Historii zmian* |

Powody to: pole docelowe o tym kluczu nie istnieje, pole docelowe ma inny typ, pole docelowe jest
widoczne dla klientów, a pole źródłowe — wewnętrzne, albo wartość nie pasuje do pola docelowego — na
przykład opcja wyboru, której pole docelowe nie ma. Przeniesienie, w którym nic nie pominięto,
niczego nie zapisuje.

Każdy wpis nazywa pole **etykietą pola, z którego pochodzi wartość, z chwili, w której wartość
została pominięta**, w języku czytającego, więc każdy, kto może zobaczyć rekord, wie, o które pole chodzi — nie potrzeba do tego
`custom_fields:read`, a późniejsza zmiana nazwy lub usunięcie pola nie zmienia wpisu. Wpis zawiera
tylko nazwę pola i powód, nigdy wartość; same wartości pól niestandardowych są jak dotąd widoczne
tylko z `custom_fields:read`. Wpis zapisany, zanim nazwy pól zaczęto w nim przechowywać, nazywa pole
jego kluczem — bieżąca definicja pola nie jest odczytywana.

## Układ formularzy {#form-layout}

**Układ formularzy** (`/custom-fields/forms`, w sekcji *Platforma* obok *Pól niestandardowych*, albo
*Układ formularzy* w palecie poleceń) zmienia wygląd formularzy samego panelu — formularzy
organizacji, szansy sprzedaży, projektu, klienta i produktu, które deklarują moduły — bez
wdrożenia. Nie dodaje pól: do tego służą pola niestandardowe. Zmienia pola, które formularz już ma,
oraz pola dodawane do niego przez inne moduły:

- **Etykieta, pomoc i tekst zastępczy.** Każdy z nich można wpisać w każdym języku
  włączonym na ekranie Języki. Gdy wypełnisz którykolwiek język, angielski jest wymagany, bo widzi go
  czytający, w którego języku nie ma tekstu; pozostałe są nieobowiązkowe. Zostaw wszystkie języki
  puste, aby zachować tekst wdrożenia albo rdzenia. Tekst w języku, który nie jest już włączony,
  zostaje w formularzu i zapis go nie usuwa. Gdy języków jest więcej niż dwa, angielski pozostaje
  widoczny, a pozostałe są zwinięte pod przyciskiem **Tłumaczenia**; zbyt długi tekst sam je rozwija.
- **Pozycja.** Przesuń pole w górę lub w dół w obrębie sekcji strzałkami albo wybierz pozycję:
  koniec sekcji albo miejsce przed innym polem lub za nim.
- **Ukrycie** i **tylko do odczytu.** Zmieniają wyłącznie wygląd formularza. **Nie** ograniczają
  API: ukryte pole lub pole tylko do odczytu jest nadal przyjmowane bez zmian przez każde API i
  import. Do ochrony danych używaj uprawnień.

Ekran pokazuje formularze, liczbę ich pól ze zmianą i to, czy moduł, do którego należy formularz,
jest włączony. Po otwarciu formularza każde pole widać z jego warstwami: deklaracją rdzenia (sekcja
i to, czy pole jest wymagane), każdym modułem wdrożenia lub pakietem, który je zmienia, wraz z tym,
co zmienia, oraz Twoimi zmianami. **Dostosuj** otwiera pole. Wartość wdrożenia jest pokazana jako
bieżąca wartość domyślna, razem z modułem, który ją ustawił. Twoja zmiana ją zastępuje, a
*Przywróć wartość wdrożenia* (albo *Przywróć wartość rdzenia*, gdy żaden moduł jej nie ustawia)
usuwa Twoją zmianę. Podgląd obok pól pokazuje, jak formularz będzie wyglądał po zapisaniu.

Niektóre zmiany są zablokowane, a ekran podaje powód:

- pole, które rdzeń deklaruje jako wymagane, nie ma przełącznika *Ukryte*;
- pola, które trzeba wypełnić przy tworzeniu rekordu, nie można ukryć ani ustawić tylko do odczytu
  w formularzu tworzenia;
- pole ukryte lub ustawione tylko do odczytu przez wdrożenie takie pozostaje — tutaj nie można
  cofnąć decyzji wdrożenia;
- zmiana, której właściciel pola na nim nie przewiduje, jest wymieniona jako *nie można tu
  dostosować*.

Wszystkie zmiany formularza są przygotowywane i zapisywane jednym przyciskiem **Zapisz**, jako
jedna zmiana. Po zapisaniu i po przywróceniu **Cofnij** odwraca tę zmianę. Jeśli pole zostało w
międzyczasie zmienione ponownie, cofnięcie pomija to pole i wymienia je wraz z powodem, a
*Spróbuj cofnąć ponownie* ponawia tylko to, co zostało. *Przywróć formularz* usuwa od razu wszystkie
zmiany formularza.

Zmiana, której formularz już nie stosuje, jest wymieniona w sekcji *Zmiany, których formularz już
nie stosuje*, wraz z powodem: pole zostało usunięte (*Osierocone*), nie przyjmuje już tej zmiany
(*Już nieakceptowane*) albo moduł dodający pole jest wyłączony (*Moduł wyłączony*; zmiana jest
zachowana do powrotu modułu). **Usuń** kasuje ją od razu i można to cofnąć. Zmiana pola dodanego
przez inny moduł jest również *Osierocona*, gdy żaden widoczny dla Ciebie moduł nie dodaje już tego
pola do formularza.

Do przeglądania ekranu potrzebne jest `custom_fields:read`, a do zmiany układu `custom_fields:forms`
(*Zarządzanie układem formularzy*). Bez niego ekran jest tylko do odczytu. Każde zapisanie,
przywrócenie i cofnięcie jest audytowaną zmianą z wartościami przed i po.

## Dla integratorów

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/custom-fields/entity-types` | `custom_fields:read` | Obecnie dostępne typy encji, każdy z `listFilter`: czy jego pola mogą być filtrami list, `carryTargets`: typy, do których jego pola mogą przenosić wartości, bez typu, którego moduł jest wyłączony, oraz `customerInputSurfaces`: powierzchnie danych od kupującego, na których można otworzyć jego pola (`organization.register` i `organization.account` dla `organization`, `organization.register` dla `customer`, w pozostałych przypadkach `[]`). |
| `GET /api/v1/admin/custom-fields/definitions?entityType=…` | `custom_fields:read` | Pola danego typu, każde z `listFilter` i `carryTo` — typami, do których przenosi wartość (bez typu, którego moduł jest wyłączony). |
| `POST /api/v1/admin/custom-fields/definitions` | `custom_fields:write` | Tworzy pole; `listFilter` jest opcjonalne, a dla typu, który go nie obsługuje, odrzucane z `422`; `carryTo` jest opcjonalne (domyślnie `[]`); `customerInput` (powierzchnie, na których pole jest otwarte, domyślnie `[]`) i `adminAccess` (`edit`, `read` lub `hidden`, domyślnie `edit`) są opcjonalne; `webAddress` jest opcjonalne (domyślnie `false`) i odrzucane dla pola innego niż `text`. |
| `PATCH /api/v1/admin/custom-fields/definitions/:id` | `custom_fields:write` | Zmienia `labelDefault`, `label`, `required`, `audience`, `listFilter`, `webAddress`, `carryTo` (całą nową listę), `customerInput` (całą nową listę) lub `adminAccess`; nieobecne pola zostają bez zmian, a zmiana `valueType` na inny niż `text` ustawia `webAddress` na `false`. Oceniany jest tylko **nowo dodany** element `carryTo`, więc ponowne wysłanie przenoszenia, które w międzyczasie stało się niezgodne, jest przyjmowane, a element wskazujący wyłączony moduł zostaje zachowany niezależnie od wysłanej listy. |
| `POST`, `PATCH`, `DELETE …/definitions/:id/options[/:optionId]` | `custom_fields:write` | Dodaje, zmienia (etykiety, `isDefault`, `sortOrder` — nigdy `value`) lub usuwa opcję. `409` dla opcji w użyciu. |
| `GET /api/v1/admin/custom-fields/forms`, `GET …/forms/:formId` | `custom_fields:read` | Zadeklarowane formularze oraz warstwy, blokady i wiersze operatora jednego formularza (*Układ formularzy*); `404` dla formularza, którego nie deklaruje żaden moduł. |
| `PUT /api/v1/admin/custom-fields/forms/:formId` | `custom_fields:forms` | Ustawia układ operatora dla wybranych pól formularza; każdy wpis to cały stan operatora pola z odczytaną `version` (`0`, gdy brak wiersza); odpowiada wierszami formularza i `operationId` do cofnięcia. `422` `FORM_LAYOUT_OVERRIDE_INVALID` z `details[].path` i `code`, `409` `FORM_LAYOUT_VERSION_CONFLICT`. |
| `POST …/forms/:formId/reset` | `custom_fields:forms` | Usuwa układ operatora wybranych pól (`keys`) albo całego formularza; odpowiada `operationId` do cofnięcia. |
| `POST …/forms/operations/:operationId/undo` | `custom_fields:forms` | Cofa ustawienie albo przywrócenie, pole po polu; odpowiada `undoStatus` i pominiętymi `conflicts`. `409` `FORM_LAYOUT_OPERATION_ALREADY_REVERTED`. |
| `GET /api/v1/custom-fields/input-surfaces/:surface` | brak — anonimowo, także w sklepie zamkniętym dla anonimowych odwiedzających | Pola otwarte na powierzchni danych od kupującego, dla każdego typu encji w ich kolejności: `key`, `valueType`, `required`, `label` i `label` opcji w języku żądania (z etykietą domyślną, gdy brak tłumaczenia), `options` i `sortOrder`. Nigdy zapisana wartość, widoczność, dostęp w panelu ani pole wewnętrzne. Nieznana powierzchnia daje `200` z `entities: {}`. |

Każda definicja zwraca `customerInput`, `adminAccess` i `webAddress`. Zapis rekordu, który zmienia
wartość pola z `webAddress` na cokolwiek innego niż pełny adres `http` lub `https`, jest odrzucany
odpowiedzią modułu rekordu `422` `CUSTOM_FIELD_VALUE_INVALID`, której wpis wskazuje pole z kodem
`wrong_type`; zapisana wartość pominięta w zapisie albo wysłana bez zmian jest przyjmowana.
Odpowiedzi zawierają zapisany tekst bez zmian: `webAddress` nie zmienia żadnej wartości, którą
dostaje klient API lub kupujący. `adminAccess` odczytują wyłącznie panele
administracyjne: żaden endpoint nie przyjmuje, nie zwraca, nie filtruje, nie eksportuje ani nie
audytuje wartości inaczej z jego powodu.

Ścieżki definicji i opcji odmawiają z tymi kodami:

| Status | Kod | Kiedy | `details` |
| --- | --- | --- | --- |
| `404` | `CUSTOM_FIELD_NOT_FOUND` | pole nie istnieje | — |
| `400` | `VALIDATION_FAILED` | `webAddress: true` dla pola innego niż `text`, także gdy to samo żądanie zmienia typ | jeden wpis z `path` `webAddress` |
| `409` | `CUSTOM_FIELD_KEY_CONFLICT` | utworzenie pola z kluczem, którego typ rekordu już używa | — |
| `409` | `CUSTOM_FIELD_HOST_MANAGED` | utworzenie, zmiana lub usunięcie pola typu rekordu, którym zarządza inny moduł (produkty, w **Katalog → Atrybuty**), albo typu, którego moduł jest wyłączony | — |
| `409` | `CUSTOM_FIELD_OPTION_IN_USE` | usunięcie opcji, którą ma jeszcze któryś rekord | `value`, `label` — zapisana wartość i domyślna etykieta opcji |
| `409` | `CUSTOM_FIELD_VALUE_TYPE_LOCKED` | zmiana typu wartości pola, gdy rekordy mają wartości | `key` |
| `409` | `CUSTOM_FIELD_STORED_VALUES_EXIST` | utworzenie pola widocznego dla *Klienta* pod kluczem, którego wartości zostawiło na rekordach usunięte pole — najpierw utwórz je jako wewnętrzne | `key` |
| `422` | `CUSTOM_FIELD_KEY_RESERVED` | utworzenie pola typu **Klient** lub **Zamówienie** z kluczem `extensions`, zachowanym dla pól, które moduły dodają do tych rekordów | `key`, `entityType` |
| `422` | `CUSTOM_FIELD_DEFINITION_INVALID` | niepoprawna definicja, w tym `listFilter` dla typu rekordu, który go nie obsługuje (`list_filter_unsupported`), oraz cztery odmowy dotyczące danych od kupującego i dostępu w panelu: `customer_input_unsupported` (powierzchnia, której typ rekordu nie oferuje), `customer_input_audience` (pole otwarte na powierzchni, a *Wewnętrzne*), `customer_input_value_type` (pole Page Builder otwarte na powierzchni) i `admin_access_required` (pole wymagane, a tylko do odczytu albo ukryte) | `code` i `reason` dla tych czterech oraz `key` |
| `422` | `CUSTOM_FIELD_CARRY_INCOMPATIBLE` | włączenie elementu `carryTo`, którego typ docelowy nie może przyjąć | `code` — `target_missing`, `value_type_mismatch`, `options_missing`, `audience_mismatch`, `pair_unsupported` (para, która nie jest oferowana, w tym własny typ pola) lub `target_unavailable` (moduł typu docelowego jest wyłączony); `targetEntityType`, `key`; `sourceValueType` i `targetValueType` przy niezgodności typów; `missingOptionValues` (tekst rozdzielony przecinkami) i `missingOptionValueList` (tablica) przy brakujących opcjach |

`CUSTOM_FIELD_KEY_RESERVED` to odmowa wyłącznie trasy tworzenia. Moduł, który zapisuje definicje
przez transakcyjny interfejs `apply*` udostępniany innym modułom (port
`customFieldDefinitionService`), **nie** dostaje odmowy dla zarezerwowanego klucza:
`applyCreateDefinition` tworzy pole typu **Klient** lub **Zamówienie** z kluczem `extensions`, a
`applyRenameDefinitionKey` zmienia klucz pola klienta lub zamówienia na `extensions` bez sprzeciwu.
Moduł korzystający z tego interfejsu dla pól klienta lub zamówienia sam omija ten klucz.

Listy przyjmują filtry jako parametr żądania:

- `GET /api/v1/admin/orders`, `GET /api/v1/admin/orders/export`,
  `GET /api/v1/admin/quote-requests`, `GET /api/v1/admin/projects`, `GET /api/v1/admin/tasks`,
  `GET /api/v1/admin/organizations` i `GET /api/v1/admin/customers` przyjmują `customFieldFilters`
  — zakodowany w URL obiekt JSON z kluczami pól: `{"region":{"in":["north"]},"weight":{"min":"1.5"}}`.
- `GET /api/v1/admin/crm/opportunities` przyjmuje te same filtry jako odwołania `custom:<key>` w
  `fieldFilters`.
- Każda lista zwraca swoje dostępne pola pod `…/custom-field-filters` — `GET
  /api/v1/admin/orders/custom-field-filters`, `…/quote-requests/custom-field-filters`,
  `…/crm/opportunities/custom-field-filters`, `…/projects/custom-field-filters`,
  `…/tasks/custom-field-filters`, `…/organizations/custom-field-filters` i
  `…/customers/custom-field-filters`.

Operatory to `contains`, `in`, `is`, `min` / `max` (liczby dziesiętne jako tekst) oraz `from` / `to`
(`YYYY-MM-DD`). Najwyżej 10 pól i łącznie 100 wartości `in` na żądanie. Pole, które nie jest filtrem
danej listy, daje `400` `CUSTOM_FIELD_FILTER_UNAVAILABLE` z odrzuconym kluczem w `details.key`.
Odwrócony zakres — `min` większe niż `max`, `from` późniejsze niż `to` — oraz operator, który nie
pasuje do typu pola (na przykład `contains` dla liczby), dają `400` `VALIDATION_FAILED` z nazwą pola
i operatora: żadne z nich nie jest pomijane.

Wartość wysłana przez kupującego na powierzchni danych od kupującego jest odrzucana standardową
odmową pól niestandardowych platformy, `422` `CUSTOM_FIELD_VALUE_INVALID`, z jednym wpisem
`details` na pole, z jego `code` i z `message` sformułowanym dla kupującego w języku żądania —
który nigdy nie podaje klucza ani nie powtarza wartości. Dwa kody występują tylko tam:
`not_open_for_input` (pole nie jest otwarte na powierzchni albo nie istnieje) i `too_many_keys`
(więcej niż 50 pól jednego typu rekordu). Pozostałe — `missing_required`, `wrong_type`,
`out_of_range`, `unknown_option`, `duplicate_option` — to te same kody, z którymi odrzucane są
wartości administratora. Która ścieżka przenosi wartości i jak nazywa każde pole w `details`,
decyduje moduł gospodarza: dla rejestracji i konta kupującego opisuje to dokumentacja modułu
`organizations`. Na koncie (`organization.account`) oceniane są tylko wysłane pola, łącznie z
`required`, a każda niewysłana wartość zostaje bez zmian.
