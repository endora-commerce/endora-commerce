---
title: Projekty
description: Projekty dla zera lub wielu organizacji, prowadzone przez własne etapy przez członków pełniących role projektowe
---

# Projekty (`projects`)

Moduł Projekty przechowuje **projekty**: pracę dla jednej lub wielu organizacji
— albo dla żadnej, czyli projekt wewnętrzny — prowadzoną przez własne
**etapy** przez **członków** pełniących **role projektowe**, takie jak
*Handlowiec* czy *Kierownik Projektu*.

## Co robi

Każdy projekt ma numer, np. `PRJ-000042`, nadawany przy utworzeniu i nigdy
nieużywany ponownie, tytuł, opcjonalną wartość z walutą oraz datę rozpoczęcia.
Projekt jest **otwarty**, dopóki trwa, a kończy się jako **zrealizowany** lub
**utracony**; zamknięty projekt można ponownie otworzyć.

Projekt dotyczy **zera lub wielu organizacji**. Projekt bez żadnej organizacji
to projekt **wewnętrzny**.

Każdy projekt ma własne **etapy** — nazwę, kolor i planowany czas trwania w
dniach — oraz własny **przebieg**: dozwolone przejścia między etapami. Otwarty
projekt jest zawsze dokładnie w jednym etapie.

Role projektowe to lista prowadzona przez operatora. Dwie istnieją od początku,
*Handlowiec* i *Kierownik Projektu*; można zmienić ich nazwy lub je
zarchiwizować, ale nie można ich usunąć. Rola to etykieta członka jednego
projektu: nie nadaje żadnych uprawnień. Ta sama osoba może pełnić różne role w
różnych projektach. Powody utraty projektu — *Cena*, *Wybór konkurencji*,
*Anulowany przez klienta*, *Brak decyzji* i *Inny powód* — to lista prowadzona
przez operatora w ten sam sposób.

## W panelu administracyjnym

Projekty są w menu bocznym w sekcji **Projekty i zadania → Projekty**
(`/projects`), dla administratorów, którzy mogą przeglądać projekty. Ich
konfiguracja to jedna pozycja tej samej sekcji, **Konfiguracja projektów**, dla
administratorów, którzy mogą konfigurować projekty: cztery karty, **Szablony**
(`/projects/settings`), **Role w projekcie** (`/projects/settings/roles`), **Powody
utraty** (`/projects/settings/loss-reasons`) i **Role organizacji**
(`/projects/settings/organization-roles`). Dotychczasowe adresy,
`/projects/templates`, `/projects/roles` i `/projects/loss-reasons`, nadal
otwierają te same karty. Jest tam też
**Analityka** (`/projects/analytics`), dla administratorów, którzy mogą
przeglądać analitykę projektów (zob. *Analityka*).

**Lista** pokazuje każdy projekt, który możesz zobaczyć: numer, tytuł,
organizacje — albo *Wewnętrzny* — bieżący etap z terminem, oznaczonym *Po
terminie*, gdy minie, wartość oraz kierowników projektu. Można ją zawęzić
według stanu, organizacji, do projektów, w których jesteś członkiem, albo
projektów dowolnego członka, według roli projektowej, którą ktoś w nich pełni,
według szablonu, z którego je utworzono, i według nazwy bieżącego etapu;
przeszukać po numerze lub tytule i posortować według daty utworzenia, wartości
lub terminu bieżącego etapu; projekty bez wartości lub terminu są zawsze na
końcu. Filtry i sortowanie są zapisane w adresie strony, więc powrót do listy,
jej odświeżenie albo wysłanie odnośnika współpracownikowi je zachowuje.

**Zapisane widoki** przechowują zestaw filtrów listy i jej sortowanie pod
nazwą, tak jak na listach zamówień, zapytań ofertowych i zadań: lista wyboru
**Zapisane widoki** na pasku narzędzi, z przyciskami **Zapisz widok** i **Usuń
widok** obok. Widok jest tylko twój albo udostępniony każdemu administratorowi,
który może przeglądać projekty, a jego wybór zastępuje wszystkie filtry i
sortowanie. Przechowuje wartości filtrów, nigdy wyniki: lista jest potem
odczytywana z *twoim* zasięgiem i widocznością, a *Moje projekty* oznaczają
administratora, który stosuje widok. Cudzy udostępniony widok może usunąć tylko
osoba, która go zapisała, albo administrator mający dostęp do każdej
organizacji.

**Nowy projekt** (`/projects/new`) najpierw proponuje **szablony**: wybór
szablonu wypełnia opis, proponuje każdemu członkowi najpierw role szablonu i
wymienia etapy, które projekt z niego dostanie — z przebiegiem, blokadami,
alertami i zadaniami etapów — a te zmienia się w zakładce *Etapy* projektu, gdy
już istnieje. Bez szablonu formularz wymaga etapów, w kolejności — każdy z
nazwą, kolorem i planowanym czasem trwania w dniach, co najmniej jeden. W obu
przypadkach wymaga tytułu, a opcjonalnie organizacji, wartości z walutą, daty
rozpoczęcia, opisu oraz członków, każdego z rolami, które pełni; wszystko, co
wypełnił szablon, można nadal zmienić. Bez organizacji projekt jest wewnętrzny,
a formularz mówi, kto go zobaczy. Na końcu formularz pyta, **kto widzi
projekt** — zgodnie z ustawieniem modułu (domyślnie), wszyscy, którzy mogą
przeglądać projekty, albo jego członkowie i dopisane osoby, które wybiera się
wtedy w tym samym miejscu — i jednym zdaniem mówi, co ten wybór teraz oznacza
(zob. *Kto widzi projekt*). Formularz proponuje organizacje, do których masz
dostęp, i aktywnych administratorów: jego wypełnienie nie wymaga uprawnień
innych niż tworzenie projektów. Dalej są pola niestandardowe projektu, jeśli
operator jakieś zdefiniował (zob. *Pola niestandardowe*).

**Ekran projektu** pokazuje projekt, jego stan, wartość i organizacje. Pod
nimi jest **pasek etapów**: wszystkie etapy w kolejności, z zaznaczonym
bieżącym, jego termin i tylko to, co projekt może zrobić dalej — przycisk dla
każdego przejścia dozwolonego przez jego przebieg, *Zamknij jako zrealizowany*
tam, gdzie bieżący etap pozwala zakończyć projekt, oraz *Zamknij jako
utracony*, który pyta o powód utraty i opcjonalny komentarz. Zamknięty projekt
mówi, kiedy i w którym etapie się zakończył, i pozwala go *Otworzyć ponownie*.
Gdy w międzyczasie ktoś inny zmienił projekt albo inny moduł odrzuci zmianę,
ekran mówi dlaczego i pokazuje projekt w obecnym stanie; gdy zmianę odrzuci
blokada zakończenia, wymienia też otwarte zadania, które ją zatrzymały, każde
jako odnośnik do zadania.

*Usuń projekt* pyta przed usunięciem. Projekt z powiązanymi rekordami nie jest
usuwany: ekran to mówi, a rekordy trzeba najpierw odłączyć.

Jego zakładki:

- **Przegląd** — opis z odwołaniami wyświetlanymi jako łącza (zob. *Notatki,
  wiadomości i odwołania*), data rozpoczęcia, **kto widzi projekt** i członkowie
  według ról. Administrator, który może tworzyć i prowadzić projekty, zmienia
  opis, datę rozpoczęcia i to, kto widzi projekt, tam, gdzie są wyświetlane:
  ołówek obok każdego z nich otwiera to jedno pole z przyciskami **Zapisz**
  i **Anuluj**, a zapis wysyła tylko to pole. Widoczność oferuje te same trzy
  możliwości co w *Nowym projekcie*. Pozostali widzą, jakie jest każde z nich
  i kto jest dopisany. Gdy ktoś inny zmienił projekt, odkąd go otwarto, zapis
  jest odrzucany: karta pokazuje projekt w obecnym stanie, zachowuje to, co
  wpisano, i o tym informuje, a ponowne **Zapisz** zapisuje twoją wartość
  w miejsce cudzej — bez odświeżania strony. Pole dodane do *Przeglądu* przez
  inny moduł zmienia się tak samo.
  Sekcja **Organizacje** wymienia organizacje projektu, każdą z jej rolą — albo
  *Bez roli*, chyba że nie ma żadnej roli organizacji — i informuje, gdy ta rola
  jest zarchiwizowana. Administrator,
  który może tworzyć i prowadzić projekty, zmienia je na miejscu: ołówek
  otwiera cały zestaw, w którym dodaje się organizację przez wyszukiwarkę
  (podpowiada tylko organizacje z Twojego zasięgu), wybiera rolę albo jej brak
  przy każdej i usuwa organizację; **Zapisz** wysyła cały zestaw naraz. Gdy
  tylko dodasz organizację, sekcja informuje, że administratorzy bez dostępu do
  niej nie zobaczą projektu. Odmowa — organizacja, do której wciąż należy
  podpięty dokument — zachowuje Twoje zmiany i podaje powód; rola zarchiwizowana
  w międzyczasie nie jest już oferowana. Gdy ktoś inny zmienił projekt
  wcześniej, sekcja wczytuje go ponownie i nanosi na jego zestaw tylko Twoje
  zmiany — dodane i usunięte organizacje oraz zmienione role: to, co dodała ta
  osoba, zostaje, a to, co usunęła, nie wraca, chyba że to Twój dodatek; gdzie
  rolę tej samej organizacji zmieniła też ta osoba, widać Twoją, z nazwą
  organizacji, i decyzja należy do Ciebie. Sprawdź i **Zapisz** ponownie.
- **Etapy** — jeden wiersz na etap, z planowanym czasem trwania, rolami
  odpowiedzialnymi i terminem. *Edytuj* otwiera jeden etap naraz: nazwę, kolor,
  planowany czas trwania, role odpowiedzialne, dni alertów, blokadę zakończenia,
  informację, czy z danego etapu można zakończyć projekt, oraz termin ustawiony
  ręcznie — wszystko zapisywane jednym przyciskiem *Zapisz* tego etapu; otwarcie
  innego etapu przy niezapisanych zmianach wymaga potwierdzenia. Tutaj dodaje
  się etapy (na końcu), przesuwa je w górę lub w dół i usuwa — usunięcie
  wymaga potwierdzenia. Gdy moduł Zadania jest włączony, każdy etap ma też
  listę **zadań etapu** — tytuł, liczbę dni od rozpoczęcia etapu do terminu
  zadania i odpowiedzialną rolę — edytowaną i zapisywaną razem z etapem; etap, którego zadań nie udało się utworzyć przy
  wejściu projektu, mówi o tym i proponuje *Utwórz ponownie zadania etapu*.
  Pod etapami **przebieg** narysowany jako graf, w którym dodaje się i usuwa
  przejścia; etap, do którego nie prowadzi żadne przejście od pierwszego, jest
  wskazany w ostrzeżeniu.
- **Zadania** — gdy moduł Zadania jest włączony, dla administratorów, którzy
  mogą przeglądać zadania: wszystkie etapy w kolejności z ich zadaniami — numer
  (odnośnik do zadania), tytuł, status, osoba przypisana i termin, z
  oznaczeniem zadań po terminie — a dla administratorów, którzy mogą tworzyć
  zadania i edytować projekt, pole pod każdym etapem, które dodaje do niego
  zadanie po tytule. Dodanie zadania do projektu, wyjęcie go z projektu i
  usunięcie jednego z jego zadań — tutaj albo na ekranach zadań — wymaga
  uprawnienia do edycji projektów obok uprawnienia do zmieniania zadań.
- **Powiązane dokumenty** — zamówienia, zapytania ofertowe i szanse sprzedażowe
  podpięte do projektu (zob. *Podpinanie dokumentów*).
- **Historia etapów** — każde wejście do etapu, każde zamknięcie i każde
  ponowne otwarcie, od najnowszych, z tym, kto to zrobił i kiedy.
- **Notatki** i **Wiadomości** — zob. *Notatki, wiadomości i odwołania*.
  Karta *Wiadomości* pokazuje, ilu wiadomości jeszcze nie przeczytano.
- **Załączniki** — zob. *Załączniki*.
- **Historia zmian** — wszystko, co zrobiono z projektem, od najnowszych: kto,
  kiedy i jakie pola zmienił, wczytywane partiami przyciskiem *Pokaż wcześniejsze
  zmiany*. Notatka i wiadomość są odnotowywane przez długość, nigdy przez treść.
  Zmiana tytułu, wartości lub pola niestandardowego pokazuje je przed zmianą i
  po niej — projekt przechowuje je sam; dziennik zdarzeń platformy, który nie
  jest prowadzony osobno dla każdej organizacji, wymienia tylko, *które* pola
  się zmieniły. Przy zmianie, którą klient zrobił w sklepie, widać *Klient*, bez
  podania, kto to był. Nazwa etapu, tytuły zadań etapu i nazwa pliku załącznika są
  przechowywane tak samo: dziennik zdarzeń nazywa etap i plik identyfikatorem,
  a zadanie etapu jego miejscem, a historia zmian pokazuje ich nazwy. Wpisy
  zapisane, zanim były one przechowywane w ten sposób, nadal pokazują je tak,
  jak zostały zapisane. Organizacja spoza Twojego zasięgu, do której projekt kiedyś
  należał, nie jest w niej wymieniana. Osoby, organizacje, etapy i role są
  podawane z nazwy, nigdy jako identyfikatory: zmiana członków wymienia, kogo
  dodano, kogo usunięto i komu zmieniono role; zmiana roli organizacji podaje
  organizację oraz rolę przed zmianą i po niej, pod nazwami, jakie rola miała
  w tamtej chwili, więc późniejsza zmiana nazwy roli nie zmienia historii;
  zmiana przebiegu wymienia
  przejścia, które dopuściła i wycofała; zmiana zadań etapu wymienia zadania
  dodane, zmienione i usunięte. Osoba, której nie ma już w projekcie, albo etap,
  którego projekt już nie ma, są opisane właśnie tak.

**Na ekranach dokumentów należących do projektu** — zamówienia, zapytania
ofertowego, szansy sprzedażowej, zadania — sekcja **Projekt** w panelu bocznym
ekranu wskazuje projekt,
do którego dokument należy: jego numer jako odnośnik, tytuł, stan oraz bieżący
etap z terminem. Dokument spoza projektów albo z projektu, którego nie możesz
zobaczyć, nie pokazuje żadnego panelu.

**Na ekranie tworzenia zapytania ofertowego otwartym z projektu** (*Nowe zapytanie
ofertowe* na karcie **Powiązane dokumenty** projektu) wiersz nad formularzem podaje
numer i tytuł projektu oraz mówi, że zapytanie zostanie z nim powiązane, jeśli jego
oddział należy do organizacji projektu (*Kiedy powiązanie powstaje* niżej). Wiersza nie
ma, gdy projektu nie da się odczytać.

**Na ekranie organizacji** sekcja **Projekty** na karcie **Sprzedaż** wymienia projekty tej organizacji,
które możesz zobaczyć, od najnowszych — dziesięć najnowszych; gdy jest ich
więcej, panel podaje, ile ich jest, i prowadzi odnośnikiem *Wszystkie projekty*
do listy projektów zawężonej do tej organizacji — każdy z numerem jako odnośnikiem, tytułem, rolą
organizacji w tym projekcie (albo *Bez roli*), stanem i bieżącym etapem. Administratorzy, którzy mogą tworzyć projekty, mają tam
przycisk *Nowy projekt*, który otwiera formularz z wybraną już organizacją.

**Paleta poleceń** (⌘K / Ctrl+K) proponuje pozycje *Projekty*, *Nowy projekt*,
*Szablony projektów* i *Analityka projektów* — każdą administratorom z
uprawnieniem, którego wymaga jej ekran. **Wyszukiwanie globalne** panelu
administracyjnego znajduje projekt po numerze, tytule lub nazwie jednej z jego
organizacji — wyłącznie wśród projektów, które możesz zobaczyć.

Bez uprawnienia do tworzenia i prowadzenia projektów ekran jest tylko do
odczytu: etapy, przebieg i historia są widoczne, ale niczego nie można zmienić.

**Szablony** (`/projects/settings`) wymienia szablony według nazwy z liczbą
etapów; zarchiwizowane są pokazywane na życzenie, oznaczone jako
*Zarchiwizowany*. Ekran szablonu — albo *Nowy szablon* — pozwala edytować jego
nazwę, domyślny opis i role projektowe oraz etapy z tymi samymi polami,
zadaniami etapów i grafem przebiegu co zakładka *Etapy* projektu; wszystko
zapisuje się razem przyciskiem *Zapisz szablon*. *Duplikuj* tworzy niezależną
kopię i ją otwiera; *Archiwizuj* usuwa szablon z wyboru w *Nowym projekcie*, a
*Przywróć* go przywraca.

## Prowadzenie projektu

**Tworzenie projektu.** Projekt tworzy się z tytułem i etapami, w kolejności;
opcjonalnie z opisem, wartością z walutą, datą rozpoczęcia (dzisiejszą, jeśli
jej nie podano), organizacjami — każdą z rolą, wybieraną obok niej, o ile
jest dostępna choć jedna rola organizacji — członkami z ich rolami oraz
ustawieniem, kto go widzi. Gdy wybierzesz organizację, formularz informuje, że
administratorzy bez dostępu do niej nie zobaczą projektu. Projekt dostaje numer, jest **otwarty** i zaczyna od **pierwszego
etapu**. Każda wskazana organizacja musi być dostępna dla osoby tworzącej
projekt, a każdy członek i każda dopisana osoba musi być aktywnym
administratorem. Członek może pełnić dowolną liczbę ról, także żadnej.

**Etapy.** Każdy etap ma nazwę, kolor, planowany czas trwania w dniach, role
odpowiedzialne za niego oraz informację, czy z tego etapu można zakończyć
projekt. Zakończenie jest dozwolone z ostatniego etapu, chyba że etapy mówią
inaczej. Etap przechowuje też to, czy jest **blokadą zakończenia** dla swoich
zadań, oraz własne **zadania etapu** — jedno i drugie opisano niżej w sekcji
*Zadania etapów i blokada zakończenia* — a także liczby dni przed terminem, w
które jego członkowie dostają alert (zob. *Alerty o terminach*). Etapy można dodawać (na końcu), zmieniać
im nazwę i kolor, zmieniać ich kolejność i usuwać — z wyjątkiem etapu, w którym
projekt jest, jedynego etapu projektu i etapu, który zawiera zadania.

**Przebieg.** Przejścia, które projekt może wykonać między etapami, są jego
własne. Domyślnie każdy etap przechodzi do następnego, a do etapu dodanego na
końcu prowadzi przejście z etapu, który był wcześniej ostatni. Przebieg można
zastąpić dowolnym zestawem przejść — z powrotem z *Dostawy* do *Projektu* albo z
pominięciem *Pilotażu*. Etap, do którego nie prowadzi żadne przejście od
pierwszego, jest dozwolony; projekt wskazuje go jako **nieosiągalny**, żeby
można było poprawić przebieg.

**Przenoszenie.** Projekt przechodzi tylko dozwolonym przejściem; każde inne
jest odrzucane i nic się nie zmienia. Wejście do etapu zapisuje dzień jego
rozpoczęcia — dzisiejszy, w strefie czasowej z `projects.alerts_time_zone` —
oraz jego termin: ten dzień plus planowany czas trwania etapu, albo ten sam
dzień przy czasie trwania zero. Termin ustawiony ręcznie — w zakładce *Etapy*,
gdzie wyczyszczenie pola przywraca termin liczony od rozpoczęcia etapu plus
planowany czas trwania — zostaje bez zmian, a pasek etapów informuje, że
ustawiono go ręcznie. Ponowne wejście do etapu rozpoczyna go od nowa.

**Zamykanie.** Projekt zamyka się jako **zrealizowany** z etapu, z którego
zakończenie jest dozwolone, albo jako **utracony** z dowolnego etapu — z
powodem utraty z listy i opcjonalnym komentarzem; zapisywany jest etap, w
którym projekt utracono. Zamknięty projekt można **ponownie otworzyć**: wraca do
etapu, w którym go zamknięto, a jego wynik zostaje wyczyszczony.

**Dwie osoby naraz.** Każde przejście, zamknięcie, ponowne otwarcie i edycja
wskazuje wersję projektu, na której ją wykonano. Jeśli w międzyczasie ktoś inny
zmienił projekt, zmiana jest odrzucana i nic nie zostaje zastosowane dwa razy:
trzeba odświeżyć projekt i spróbować ponownie.

**Historia.** Każde wejście do etapu, każde zamknięcie i każde ponowne otwarcie
to wiersz historii etapów projektu, z nazwami etapów takimi, jakie wtedy były,
z tym, kto to zrobił i kiedy; każda zmiana trafia też do dziennika audytu.

**Logika innych modułów.** Inny moduł albo wdrożenie może zarejestrować
sprawdzenie, które uruchamia się przed przejściem, zamknięciem lub ponownym
otwarciem i odrzuca je z własnym uzasadnieniem; wyłączonego modułu nie pyta
się. To, co się stało, jest potem ogłaszane jako zdarzenie.

Do niczego z tego nie jest potrzebny moduł Zadania: projekt przechodzi przez
swoje etapy także przy wyłączonych zadaniach.

## Zadania etapów i blokada zakończenia

Gdy moduł Zadania jest włączony, etapy projektu zawierają **zadania** — zadanie
projektu zawsze należy do jednego z jego etapów. Zadanie w projekcie jest
zwykłym zadaniem modułu Zadania (jego numer, osobę przypisaną, termin i status
opisuje strona Zadań) i widzą je tylko osoby, które mogą zobaczyć projekt: dla
każdego innego nie istnieje nigdzie — ani na liście zadań, ani w *Moich
zadaniach*, ani pod swoim adresem, nawet gdy jest mu przypisane.

**Blokada zakończenia.** Etap może być blokadą zakończenia. Projekt nie opuści
takiego etapu — przejściem ani zamknięciem jako zrealizowany z tego etapu —
dopóki któreś z zadań etapu nie ma statusu *wykonane* ani *anulowane*:
przejście jest odrzucane, nic się nie zmienia, a odmowa wymienia otwarte
zadania. Anulowane zadanie liczy się jako zakończone. Zamknięcia projektu jako
**utracony** blokada nigdy nie zatrzymuje. Etap, który nie jest blokadą,
wypuszcza projekt mimo otwartych zadań; zostają one w tym etapie.

**Zadania etapu.** Każdy etap może mieć listę **zadań etapu** — tytuł, opis,
rolę odpowiedzialną i przesunięcie terminu w dniach. Stają się prawdziwymi
zadaniami, gdy projekt **wchodzi** do etapu: z terminem w dniu rozpoczęcia
etapu plus przesunięcie i przypisane członkowi, który pełni rolę
odpowiedzialną, jeśli pełni ją dokładnie jeden aktywny członek; w przeciwnym
razie zadanie pozostaje nieprzypisane, a jego notatka wskazuje rolę — w języku
osoby, która czyta zadanie, i z bieżącą nazwą roli. Tworzy się
je raz na etap: ponowne wejście do etapu niczego nie tworzy. Zadania są
tworzone w imieniu osoby, która przeniosła projekt, i zapisywane we własnej
historii modułu Zadania. Etap bez zadań etapu niczego nie tworzy; zadania etapu
dodane do niego później zostaną utworzone przy następnym wejściu projektu do
tego etapu.

Jeśli moduł Zadania zawiedzie przy ich tworzeniu, projekt i tak jest w nowym
etapie, historia etapów podaje *Tworzenie zadań etapu nie powiodło się.*, a
zadania można utworzyć ponownie przyciskiem *Utwórz ponownie zadania etapu*
przy etapie w zakładce *Etapy*. Każde zadanie etapu powstaje **dokładnie raz**,
niezależnie od tego, jak tworzenie się nie powiodło i ile razy je ponowiono:
ponowienie tworzy tylko te, których jeszcze brakuje.

**Gdy moduł Zadania jest wyłączony**, projekt działa dalej z samymi swoimi
etapami i nic nie ginie:

- blokada zakończenia nie jest stosowana — projekt przechodzi dalej, a historia
  etapów podaje *Blokada zakończenia nie została zastosowana: moduł Zadania
  jest wyłączony.*;
- etap, do którego projekt wszedł przy wyłączonych zadaniach, nie tworzy swoich
  zadań etapu ani wtedy, ani później — historia etapów podaje *Zadania etapu
  nie zostały utworzone.*;
- etap można usunąć bez liczenia jego zadań;
- karta *Zadania* i zadania etapów na karcie *Etapy* nie są pokazywane;
- zadania etapów i blokady zostają zachowane i znów działają dla tego, co
  dzieje się po ponownym włączeniu modułu Zadania.

Usunięcie projektu usuwa razem z nim jego zadania. Gdy moduł Zadania jest
wyłączony, na razie zostają, ukryte, bo nikt nie może zobaczyć projektu, do
którego należą; etap usunięty w tym czasie także zachowuje swoje zadania.
**W ciągu piętnastu minut od ponownego włączenia modułu Zadania** są
porządkowane: zadania usuniętego projektu są usuwane, a zadania usuniętego
etapu zostają w swoim projekcie bez etapu — każda zmiana trafia do dziennika
zmian. Gdy moduł Projekty jest wyłączony, nic nie jest porządkowane: projektu,
o który nie można zapytać, nie uznaje się za usunięty.

## Szablony

**Szablon** to struktura, od której może zacząć się nowy projekt — na przykład
*Aranżacja salonu* albo *Roczna umowa ramowa*: domyślny opis, role projektowe
oraz etapy ze wszystkim, co ma etap projektu — planowanym czasem trwania,
rolami odpowiedzialnymi, alertami o terminie, blokadą zakończenia, informacją,
czy z etapu można zakończyć projekt, i zadaniami etapu — a także przebieg
między nimi. Szablon nie ma organizacji, członków, wartości ani powiązanych
rekordów.

**Utworzenie projektu z szablonu** kopiuje to wszystko do nowego projektu:
etapy, przebieg, blokady, alerty, zadania etapów i domyślny opis. Kopia należy
do projektu. Zadania etapu **pierwszego etapu** stają się zadaniami w chwili
utworzenia projektu, a dalszego etapu — gdy projekt do niego wchodzi, jak w
każdym etapie. To, co wpisała osoba tworząca projekt, ma pierwszeństwo przed
szablonem — na przykład własny opis — a każdą część kopii można potem zmienić
w projekcie. Rolę szablonu można nadać członkowi nawet wtedy, gdy w
międzyczasie ją zarchiwizowano.

**Zmiana szablonu nie zmienia żadnego projektu.** Edycja, archiwizacja lub
usunięcie szablonu pozostawia każdy projekt z niego utworzony dokładnie takim,
jaki jest; projekt wskazuje szablon, z którego powstał, dopóki ten szablon
istnieje.

**Duplikowanie** szablonu tworzy niezależną kopię, nazwaną *… (kopia)*, którą
można zmieniać bez wpływu na oryginał. **Archiwizacja** szablonu usuwa go z
wyboru dla nowych projektów; szablon zostaje zachowany i można go przywrócić.

## Role w projekcie

**Rola projektowa** mówi, co członek robi w jednym projekcie — *Handlowiec*,
*Kierownik Projektu* albo własna rola, na przykład *Projektant*, *Instalator*
czy *Opiekun klienta*. Role służą do określenia, kto co robi w projekcie, do
wskazania roli odpowiedzialnej za etap lub zadanie etapu oraz do określenia, jakie
role obejmuje szablon. Jedna osoba może pełnić w projekcie kilka ról, a jedną
rolę może pełnić kilka osób.

**Role projektowe nie są uprawnieniami.** Pełnienie roli — nawet *Kierownika
Projektu* — niczego nie nadaje ani niczego nie odbiera: o tym, co dana osoba
może zobaczyć i zrobić, decydują wyłącznie jej rola administratora z jej
uprawnieniami oraz reguły z sekcji *Kto widzi projekt*. Bycie członkiem
projektu, w dowolnej roli, jest jednym ze sposobów, by projekt *widzieć*, ale
nigdy sposobem, by go zmieniać.

Karta **Role w projekcie** (`/projects/settings/roles`) wymienia wszystkie role z nazwą w
każdym języku włączonym na ekranie Języki. *Handlowiec* i *Kierownik Projektu*
są dostępne od początku i oznaczone jako **Wbudowana**.

- **Dodaj rolę** prosi o nazwę w każdym języku włączonym na ekranie Języki,
  z jednym polem na każdy język. Nazwa angielska jest wymagana: to ją widać w
  każdym języku, który nie ma własnej nazwy. Każdy czyta rolę w swoim języku,
  potem w nazwie zapisanej dla tego samego języka głównego (*de* dla *de-AT*),
  potem w nazwie angielskiej. Dwie role nie mogą
  mieć tej samej nazwy angielskiej, bez względu na wielkość liter — także jeśli
  jedna z nich jest zarchiwizowana; zamiast dodawać zarchiwizowaną rolę
  ponownie, przywróć ją.
- **Zmień nazwę** zmienia nazwy; rola pozostaje tą samą rolą wszędzie, gdzie
  jest używana. Nazwę roli wbudowanej też można zmienić. Nazwa zapisana w
  języku, który nie jest już włączony, jest nadal pokazana, a zapis ją
  zachowuje; wyczyszczenie pola usuwa nazwę w tym języku.
- **Archiwizuj** usuwa rolę z wyboru — dla członka, etapu czy szablonu — ale
  zostawia ją w każdym projekcie i szablonie, który jej używa, oznaczoną jako
  zarchiwizowana. **Przywróć** znów ją oferuje. Zaznacz *Pokaż zarchiwizowane
  role*, aby je zobaczyć.
- **Usuń** usuwa rolę na stałe, i to tylko taką, której nic nie używa — żaden
  członek projektu, żaden etap ani zadanie etapu i żaden szablon. Roli
  wbudowanej nie można usunąć, podobnie jak roli w użyciu: zarchiwizuj ją.

## Powody utraty

**Powody utraty** (`/projects/settings/loss-reasons`) to powody, z jakich projekt może
zostać zamknięty jako utracony; jeden z nich trzeba wybrać przy zamykaniu
projektu. *Cena*, *Wybór konkurencji*, *Anulowany przez klienta*, *Brak
decyzji* i *Inny powód* są dostępne od początku i oznaczone jako **Wbudowany**.
Ekran działa tak samo jak *Role w projekcie*: powód dodaje się z nazwą w każdym
języku, można zmienić jego nazwę, zarchiwizować go i przywrócić, a usunąć taki,
z którego nie utracono żadnego projektu. Zarchiwizowany powód nie jest już
oferowany przy zamykaniu projektu i zostaje w projektach utraconych z jego
powodu.

## Role organizacji

**Rola organizacji** mówi, co organizacja robi w jednym projekcie —
*Projektant*, *Wykonawca*, *Generalny wykonawca*. Każda organizacja projektu
ma najwyżej jedną rolę, a rola jest zawsze opcjonalna. Lista na początku jest
pusta: platforma nie dostarcza żadnej roli, a dopóki nie dodasz pierwszej,
*Nowy projekt* i sekcja *Organizacje* nie proponują żadnej roli.

**Role organizacji to wyłącznie etykiety.** Nie nadają ani nie odbierają
uprawnień, a każda organizacja projektu, z rolą czy bez, liczy się przy tym,
kto widzi projekt, dokładnie tak jak dotąd (zob. *Kto widzi projekt*).

Ekran **Role organizacji** (`/projects/settings/organization-roles`) działa
tak samo jak *Role w projekcie*: dodajesz rolę z nazwą w każdym języku,
zmieniasz jej nazwę, archiwizujesz ją i przywracasz oraz usuwasz rolę, której
nie używa żaden projekt. Zarchiwizowana rola nie jest już proponowana;
organizacja, która ją ma, zachowuje ją — oznaczoną jako zarchiwizowana — dopóki
ktoś nie wybierze innej. Każda zmiana roli organizacji trafia do *Historii
zmian* projektu z nazwą roli z tamtej chwili. Przy scalaniu dwóch projektów lub
dwóch organizacji role są przenoszone tak, jak opisują *Scalanie zduplikowanych
projektów* i *Po scaleniu organizacji*.

## Kto widzi projekt

Decydują o tym dwie reguły, zawsze w tej kolejności.

**1. Dostęp do organizacji.** Administrator, który ma dostęp do wszystkich
organizacji — każda rola poza rolą przedstawiciela handlowego — widzi każdy
projekt. Przedstawiciel handlowy widzi projekt tylko wtedy, gdy **każda**
organizacja projektu jest w zasięgu jego dostępu — jest do niego przypisana
albo nie jest przypisana do żadnego innego przedstawiciela; projekt dla dwóch
organizacji, z których ma dostęp do jednej, dla niego nie istnieje. Projekt wewnętrzny widzą
tylko administratorzy z dostępem do wszystkich organizacji. Nic, co opisano
niżej, nie poszerza tej reguły.

**2. Widoczność.** W granicach swojego dostępu administrator widzi projekt,
gdy:

- ma uprawnienie *Wgląd we wszystkie projekty*, lub
- jest członkiem projektu, lub
- jest jedną z osób dopisanych do projektu, lub
- projekt jest otwarty dla wszystkich.

To, czy projekt jest otwarty dla wszystkich, jest wyborem samego projektu,
dokonywanym przy jego tworzeniu i zmienianym w zakładce *Przegląd* przez
administratora, który może tworzyć i prowadzić projekty:

| Wybór projektu | Kto go widzi, poza posiadaczami *Wglądu we wszystkie projekty* |
| --- | --- |
| *Zgodnie z ustawieniem modułu* (domyślnie) | Przy ustawieniu modułu **Kto widzi projekt** (`projects.visibility`) równym *everyone*: każdy, kto może przeglądać projekty. Przy *members* — domyślnym — jego członkowie i dopisane osoby. |
| *Wszyscy, którzy mogą przeglądać projekty* | Każdy, kto może przeglądać projekty, niezależnie od ustawienia modułu. |
| *Członkowie i dopisane osoby* | Jego członkowie i dopisane osoby, niezależnie od ustawienia modułu. |

Dopisane osoby to administratorzy wskazani w projekcie, choć nie są jego
członkami — ktoś, kto ma śledzić projekt, nie pracując przy nim. Wybiera się je
przy możliwości *Członkowie i dopisane osoby*; wybór innej możliwości usuwa je z
projektu.

*Wgląd we wszystkie projekty* (`projects:see_all`) znosi tę drugą regułę,
nigdy pierwszą: jego posiadacz widzi każdy projekt **w granicach swojego
dostępu**, a przedstawiciel handlowy z tym uprawnieniem nadal nie widzi
projektu organizacji, do której nie ma dostępu, ani żadnego projektu
wewnętrznego.

Projekt, którego ktoś nie może zobaczyć, nie istnieje dla niego nigdzie: ani na
liście, ani w jej łącznej liczbie, ani pod swoim adresem, ani jako kontekst
zadania w module Zadania. Adres takiego projektu odpowiada dokładnie tak samo
jak adres projektu, którego nigdy nie utworzono. Nikt też nie dostaje o nim
powiadomienia: zadanie projektu przypisane takiej osobie nie trafia do jej
dzwonka powiadomień — dostałaby numer zadania, którego nie może otworzyć.

## Włączanie i wyłączanie

Projekty to moduł opcjonalny. Jest domyślnie włączony, a operator wyłącza go i
włącza ponownie na ekranie **Moduły** panelu administracyjnego
(`/platform/modules`).

Gdy moduł jest wyłączony:

- pozycje *Projekty*, *Analityka*, *Szablony*, *Role w projekcie*, *Powody
  utraty* i *Role organizacji* oraz wszystkie ich ekrany znikają z panelu administracyjnego, podobnie
  jak panel *Projekt* na ekranach zamówień, zapytań ofertowych, szans
  sprzedażowych i zadań, panel *Projekty* na ekranie organizacji, pozycje palety
  poleceń i projekty w wyszukiwaniu globalnym;
- każdy endpoint `/api/v1/admin/projects…` odpowiada `503` z kodem
  `MODULE_DISABLED`;
- jego uprawnień nie można już nadać żadnej roli, a jego ustawień nie można
  zmieniać — z wyjątkiem samego przełącznika;
- nie jest wysyłany żaden alert o terminie;
- żadne zamówienie nie jest samo podpinane do projektu, a zamówienie złożone w
  tym czasie nie zostaje podpięte po ponownym włączeniu modułu — podpina się je
  ręcznie;
- *Projekt* nie jest oferowany na ekranie pól niestandardowych, a jego pól nie
  można tam dodawać, zmieniać ani usuwać.

Nic nie jest usuwane. Każdy projekt, jego etapy i historia zostają w bazie
danych, a po ponownym włączeniu modułu wszystko wraca dokładnie do stanu
sprzed wyłączenia.

## Ustawienia

| Ustawienie | Domyślnie | O czym decyduje |
| --- | --- | --- |
| `projects.enabled` | włączone | Czy moduł jest włączony. |
| `projects.visibility` | `members` | Kto widzi projekt korzystający z ustawienia: `everyone` — wszyscy, którzy mogą przeglądać projekty, albo `members` — jego członkowie i dopisane osoby. |
| `projects.alerts_time_zone` | `Europe/Warsaw` | Strefa czasowa, w której liczony jest „dzisiejszy” dzień projektów — dzień rozpoczęcia etapu, to, czy jego termin minął, i dzień wysłania alertu o terminie, od 8:00 w tej strefie. Musi to być nazwa strefy czasowej IANA, np. `Europe/Warsaw`; każda inna wartość jest odrzucana przy zapisie. |

## Uprawnienia

| Kod | Na co pozwala |
| --- | --- |
| `projects:read` | Przeglądanie projektów — listy, pojedynczego projektu i jego historii etapów — z zastrzeżeniem obu reguł z sekcji *Kto widzi projekt*; także nazw, z których wybierają filtry listy i pola formularzy (organizacji w granicach swojego dostępu, administratorów). |
| `projects:write` | Tworzenie, edycja i usuwanie projektów; ustawianie ich organizacji, członków, etapów i przebiegu; przenoszenie, zamykanie i ponowne otwieranie; podpinanie i odpinanie dokumentów — dokument danego rodzaju wymaga też uprawnienia do przeglądania tego rodzaju (zob. *Podpinanie dokumentów*); razem z `tasks:write` dodawanie zadania do projektu, wyjmowanie go z projektu i usuwanie jego zadań. Wymaga `projects:read`. |
| `projects:see_all` | Wgląd we wszystkie projekty w granicach swojego dostępu, niezależnie od ustawienia modułu i wyboru samego projektu (zob. *Kto widzi projekt*). Wymaga `projects:read`; nigdy nie poszerza dostępu do organizacji. |
| `projects:configure` | Tworzenie, edycja, duplikowanie, archiwizacja i przywracanie szablonów; dodawanie, zmiana nazwy, archiwizacja, przywracanie i usuwanie ról projektowych, powodów utraty i ról organizacji. Wymaga `projects:read`; każdy, kto może przeglądać projekty, może odczytać szablony, role i powody utraty, aby użyć ich w projekcie. |
| `projects:analytics` | Przeglądanie analityki projektów (zob. *Analityka*) — każdy wskaźnik liczony spośród projektów, które możesz zobaczyć. Wymaga `projects:read`. |
| `projects:merge` | Scalanie zduplikowanego projektu z innym oraz wznawianie i anulowanie takiego scalania (zob. *Scalanie zduplikowanych projektów*). Musisz też widzieć oba projekty i mieć `projects:write`. Wymaga `projects:write`; nie ma go żadna predefiniowana rola. |

Rola projektowa nie jest jednym z tych uprawnień: jej pełnienie nie nadaje
żadnego uprawnienia (zob. *Role w projekcie*).

## Podpinanie dokumentów

Zakładka **Powiązane dokumenty** projektu wymienia podpięte do niego
zamówienia, zapytania ofertowe i szanse sprzedażowe, każdy rodzaj w osobnej
grupie: każdy dokument z numerem — odnośnikiem do niego — statusem, nazwanym
tak, jak nazywa go jego własny moduł w Twoim języku, i kwotą. Wybór dokumentu
nazywa każdy status tak samo. Kwota zapytania ofertowego to ta, którą wylicza moduł Zapytania ofertowe, ta
sama, którą pokazuje jego własna lista. Dopóki uzgodnioną cenę ma tylko część
jego pozycji, kwota ma oznaczenie **Częściowo uzgodnione**; dopóki nie ma jej
żadna — **Jeszcze nieuzgodnione**. Zapytanie ofertowe bez żadnej ceny jest
pokazywane jako `—`.

- **Podpiąć można tylko dokumenty organizacji projektu.** Wybór każdego rodzaju
  przeszukuje po numerze własną listę tego rodzaju dla wybranej organizacji —
  przy jednej organizacji dla niej. Projekt wewnętrzny nie ma organizacji, więc
  nie można do niego niczego podpiąć.
- **Dokument należy najwyżej do jednego projektu.** Podpięcie dokumentu, który
  jest już w innym projekcie, jest odrzucane z informacją, który projekt go ma —
  jeśli możesz ten projekt zobaczyć; w przeciwnym razie tylko z informacją, że
  należy do jakiegoś projektu.
- **To, co pokazuje podpięty dokument, należy do jego własnego modułu.** Numer,
  status i kwota są widoczne tylko dla osoby, która może przeglądać dokumenty
  danego rodzaju — zamówienia, zapytania ofertowe (obsługa zapytań ofertowych)
  albo szanse sprzedażowe (przeglądanie CRM); pozostali widzą dokument jako
  *Niedostępny*. To samo uprawnienie jest potrzebne, aby podpiąć dokument tego
  rodzaju.
- **Gdy CRM albo zapytania ofertowe są wyłączone**, ich powiązania zostają i są
  pokazywane jako niedostępne, nie można dodawać nowych, a po ponownym włączeniu
  modułu wracają w niezmienionej postaci. Reszta projektu działa dalej.
- **Dokument, który już nie istnieje** — szansa sprzedażowa usunięta w CRM;
  zamówień i zapytań ofertowych nigdy się nie usuwa — jest pokazywany jako
  niedostępny i można go odpiąć ręcznie.
- **Odpięcie** nie wymaga niczego poza prowadzeniem projektu i działa także dla
  niedostępnego dokumentu.
- **Organizacji z podpiętym dokumentem nie można usunąć z projektu**, dopóki jej
  dokumenty nie zostaną odpięte; projektu z podpiętymi dokumentami nie można
  usunąć, dopóki wszystkie nie zostaną odpięte.

Każde podpięcie i każde odpięcie jest zapisywane w historii projektu.

### Nowe zapytanie ofertowe z projektu {#a-new-quote-request-from-the-project}

Grupa **Zapytania ofertowe** oferuje obok wyboru dokumentu akcję **Nowe
zapytanie ofertowe** dokładnie tym, którym oferuje wybór: osobie, która może
prowadzić projekt i obsługiwać zapytania ofertowe, gdy moduł Zapytania ofertowe
jest włączony, w projekcie z co najmniej jedną organizacją — więc nigdy w
projekcie wewnętrznym, który żadnej nie ma. Akcja otwiera ekran tworzenia
modułu Zapytania ofertowe z:

- tym projektem jako **źródłem** zapytania ofertowego — typ źródła
  `projects_project`, identyfikator projektu;
- organizacją projektu jako oddziałem, gdy projekt ma dokładnie jedną; przy
  kilku oddział wybierasz w formularzu;
- drogą powrotu do zakładki **Powiązane dokumenty** tego projektu.

Nad formularzem ekran tworzenia podaje ten projekt. Po zapisaniu zapytania ofertowego wracasz
do projektu, a grupa informuje, że trwa podpinanie, a potem że zapytanie — z
jego numerem — zostało utworzone i podpięte do tego projektu; albo że zostało
utworzone, ale nie jest podpięte do tego projektu, być może dlatego, że trafiło
do organizacji spoza projektu, z odnośnikiem, który je otwiera. Ta informacja
pojawia się także wtedy, gdy w międzyczasie straciłeś prawo do podpinania albo
projekt został scalony z innym; odnośnik otwierający zapytanie widzi tylko
osoba, która może obsługiwać zapytania ofertowe.

**Kiedy powiązanie powstaje.** Źródło jest deklaracją, którą niesie żądanie
utworzenia, i ten moduł sprawdza ją — gdy zapytanie ofertowe już istnieje — jako
administrator, który je utworzył, nigdy jako system. Zapytanie ofertowe zostaje
podpięte do projektu wtedy i tylko wtedy, gdy w tej chwili:

- projekt istnieje i ten administrator może go zobaczyć, a każda organizacja
  projektu jest w jego zasięgu;
- może prowadzić projekty i obsługiwać zapytania ofertowe;
- organizacja zapytania ofertowego jest jedną z organizacji projektu (oddział
  podrzędny wobec organizacji projektu nią nie jest);
- projekt nie został scalony z innym, a zapytanie ofertowe nie należy do innego
  projektu.

W przeciwnym razie zapytanie ofertowe pozostaje utworzone dokładnie tak jak bez
źródła, nic nie zostaje podpięte, a odpowiedź na utworzenie nie mówi nic o
projekcie. Zapytanie ofertowe utworzone przez żadnego administratora —
integrację zapisującą w zakresie systemowym — nigdy nie jest podpinane ze
źródła. To samo zapytanie ofertowe zostaje podpięte najwyżej raz, niezależnie od
tego, ile razy ogłoszono jego utworzenie. Gdy moduł Projekty jest wyłączony,
źródło jest pomijane, a po ponownym włączeniu nic nie zostaje podpięte.

**Co jest zapisywane.** Powiązanie tworzy ta sama akcja co podpięcie ręczne:
jeden wpis `projects.project.link_add` w dzienniku audytu z administratorem,
który utworzył zapytanie, jako wykonawcą i `callerSource: "quote_request_origin"`,
zdarzenie podpięcia dokumentu oraz jeden wpis w historii projektu, *podpięte
przez* tego administratora. Od podpięcia ręcznego odróżnia je tylko
`callerSource` wpisu audytu.

**Gdy powiązanie nie powstaje**, dziennik operatora ma jedno ostrzeżenie,
`projects: a quote request named a project as its origin and was not linked to it`,
z identyfikatorami projektu, zapytania ofertowego, organizacji i administratora
oraz polem `reason`: `no-creating-administrator`, `project-not-visible`,
`missing-permission` (z brakującymi kodami), `held-by-another-project` albo
`link-refused` z kodem, statusem i szczegółami odmowy w całości. Nieoczekiwany
błąd jest zapisywany jako błąd, a zapytanie ofertowe i tak pozostaje.

**Zapytanie ofertowe utworzone na podstawie innego.** Zapytanie ofertowe utworzone
na podstawie innego (zob. stronę modułu Zapytania ofertowe), które nie wskazuje
własnego źródła, dołącza do projektu, w którym jest jego oferta bazowa. Reguła
jest ta sama co wyżej: sprawdzana, gdy zapytanie ofertowe już istnieje, jako
administrator, który je utworzył, podpinana tą samą akcją i zapisywana tak samo,
a ostrzeżenie o odmowie wymienia także `baseQuoteRequestId`. Źródło wskazane
przy tworzeniu ma pierwszeństwo przed projektem oferty bazowej, a oferta bazowa
spoza projektów niczego nie podpina. Gdy moduł Projekty jest wyłączony, nic nie
jest podpinane — ani wtedy, ani po jego ponownym włączeniu.

### Zamówienie złożone z podpiętego zapytania ofertowego {#an-order-placed-from-a-linked-quote}

Zamówienie złożone z zapytania ofertowego podpiętego do projektu **samo zostaje
podpięte do tego projektu** wkrótce po złożeniu — zwykle w ciągu około 20
sekund — niezależnie od stanu projektu, także zamkniętego. Niczego nie trzeba
włączać. Zostaje podpięte, gdy:

- platforma sama złożyła je z tego zapytania: klient przekształcił zapytanie
  ofertowe w zamówienie i je złożył, bezpośrednio albo po akceptacji zakupu.
  Platforma zapisuje to odwołanie w **jednym** zamówieniu na zapytanie i tylko
  wtedy, gdy zapytanie jest zatwierdzone, a co najmniej jedna pozycja pozostaje
  taka, jak uzgodniono;
- organizacja **zamówienia** jest jedną z organizacji projektu — nawet jeśli
  zapytanie ofertowe przeniesiono w międzyczasie do innej organizacji;
- zamówienie nie należy do żadnego innego projektu.

Klient nie może wybrać projektu: liczy się wyłącznie zapytanie ofertowe, które
platforma zapisała w zamówieniu.

**Tych zamówień nie podpina się samoczynnie** — podpina się je ręcznie: drugie
zamówienie z tego samego zapytania; zamówienie wprowadzone przez
administratora, przesłane przez API, ponowione albo złożone jednym kliknięciem;
zamówienie złożone przed podpięciem zapytania, przed wprowadzeniem tej
funkcji albo gdy moduł Projekty był wyłączony; zamówienie organizacji, której
projekt nie ma.

**Zamówienie jest podpinane raz.** Odpięte ręcznie, nie wraca. Podpięte lub
odpięte ręcznie, zanim zostało podpięte samo, pozostaje tak, jak je zostawiono.
Składanie zamówienia nigdy na to nie czeka i nigdy przez to nie kończy się
błędem: jeśli platforma nie zdoła odnotować zamówienia w chwili złożenia,
dziennik operatora zawiera błąd z identyfikatorem zamówienia, a zamówienie
podpina się ręcznie.

**Co jest zapisywane.** Powiązanie tworzy system tą samą akcją co podpięcie
ręczne: jeden wpis audytu `projects.project.link_add`, zdarzenie podpięcia
dokumentu i jeden wpis w historii projektu, który mówi, że powiązanie powstało
z zapytania ofertowego, z którego złożono zamówienie (`joinedFrom:
"quote_request"` we wpisie).

**Gdy powiązania nie da się jeszcze utworzyć** — projekt jest scalany albo
wystąpił dowolny błąd — próba jest ponawiana po 1, 5 i 15 minutach, a potem co
godzinę. Po 7 dniach zostaje zarzucona, dziennik operatora zawiera jeden błąd,
`projects: an order could not join the project of its quote for 7 days; link it by hand`,
a zamówienie podpina się ręcznie. Każdy wynik jest zapisywany w dzienniku z
identyfikatorem zamówienia.

## Notatki, wiadomości i odwołania

Projekt ma dwa wątki, oba **wewnętrzne** — żaden klient nigdy ich nie widzi, ani
w sklepie, ani nigdzie indziej:

- **Notatki** to to, co osoby prowadzące projekt chcą zapamiętać. Notatkę może
  edytować lub usunąć tylko osoba, która ją napisała — nawet posiadanie
  wszystkich uprawnień nie czyni cudzej notatki Twoją. Usunięta notatka znika z
  listy; historia zmian odnotowuje, że ją usunięto, ale nie jej treść.
- **Wiadomości** to rozmowa w projekcie. Wysłanej wiadomości nie może zmienić
  ani usunąć nikt. Wysłanie jej powiadamia **wszystkich członków projektu**
  oprócz autora — dzwonkiem, który wskazuje projekt numerem, nigdy treścią
  wiadomości. Karta *Wiadomości* pokazuje, ile wiadomości innych osób jeszcze
  nie przeczytano; otwarcie jej oznacza je jako przeczytane.

W opisie, notatkach i wiadomościach można podczas pisania **odwoływać się do
rzeczy**:

| Wpisz | Aby odwołać się do | Dostępne dla |
| --- | --- | --- |
| `@` | osoby | administratorów, którzy mogą tworzyć i prowadzić projekty; lista podaje tylko osoby, które mogą widzieć projekt |
| `@@` | dokumentu — jedna lista w grupach: zamówienia, zapytania ofertowe, zadania, szanse sprzedażowe, projekty | zamówienia z uprawnieniem do przeglądania zamówień, zapytania ofertowe z uprawnieniem do ich obsługi, zadania z uprawnieniem do przeglądania zadań, szanse sprzedażowe z uprawnieniem do przeglądania CRM; projekty — każdy inny projekt, który możesz zobaczyć — zawsze; zamówienia i zapytania ofertowe to te organizacji projektu — żadne w projekcie wewnętrznym; w formularzu **Nowy projekt** — te organizacji wybranych w formularzu |
| `@@@` | produktu | administratorów, którzy mogą przeglądać katalog |

To samo robią przyciski nad polem — *Wspomnij osobę*, *Wstaw dokument*,
*Wstaw produkt*. Odwołanie jest wyświetlane jako łącze z aktualnym numerem lub
nazwą tego, do czego się odnosi — temu, kto może to zobaczyć; pozostałym, a
także gdy moduł, do którego należy, jest wyłączony lub gdy rzecz już nie
istnieje, jako niedostępne, bez numeru. Grupa listy `@@`, której moduł jest
wyłączony, nie jest oferowana.

**Osoba nowo wspomniana** w opisie, notatce lub wiadomości dostaje jedno
powiadomienie — wskazujące projekt numerem i autora, nigdy treść — i tylko
wtedy, gdy może widzieć projekt (zob. *Kto widzi projekt*). Nikt nie dostaje
powiadomienia o wspomnieniu samego siebie, a członek wspomniany w wiadomości
dostaje to jedno powiadomienie, nie drugie za wiadomość. Przy wyłączonym module
powiadomień nikt nie jest powiadamiany, a wszystko i tak zostaje zapisane.

## Załączniki

Karta **Załączniki** wymienia pliki projektu — nazwę, rozmiar, kto i kiedy je
dołączył — każdy z przyciskiem *Pobierz*. *Dodaj plik* (albo upuszczenie pliku
na pole) przesyła plik i dołącza go w jednym kroku; może to zrobić każdy, kto
może tworzyć i prowadzić projekty. Plik trafia do biblioteki mediów jako
**prywatny**, a obowiązują go zasady biblioteki dotyczące typów i rozmiarów
plików. Plik, który przeglądarka by wykonała — strona HTML, obraz SVG, dokument
XML, skrypt — jest odrzucany. *Usuń* odłącza plik; sam plik zostaje w
bibliotece mediów.

**Biblioteka mediów nie usunie pliku, którego używa projekt**, i wskazuje ten
projekt numerem tym, którzy mogą go zobaczyć — także wtedy, gdy moduł Projekty
jest wyłączony. Najpierw odłącz plik od projektu. Plik używany tylko przez
projekty, których ktoś nie może zobaczyć, jest przed nim ukryty w bibliotece
mediów. Odnośnik do pobrania jest przygotowywany w chwili
kliknięcia *Pobierz* i ważny przez kilka minut.

## Alerty o terminach

Etap może mieć **alerty** — pełne dni przed terminem, od 1 do 365, każdy raz,
np. `7, 1` — ustawiane w zakładce *Etapy* projektu albo w szablonie, z którego
nowy projekt je kopiuje.

**W dniu, w którym do terminu zostaje tyle dni**, od 8:00 w strefie czasowej z
`projects.alerts_time_zone`, **każdy członek** projektu, który może go widzieć,
dostaje informację — w dzwonku powiadomień i e-mailem — że etap ma termin w
danym dniu i ile dni zostało. Powiadomienie w dzwonku otwiera projekt w
zakładce *Etapy*; e-mail podaje numer projektu, etap, termin i liczbę
pozostałych dni, w języku panelu administracyjnego członka, i nie zawiera
linku. Każdy alert jest wysyłany **raz** dla danego terminu:

- tylko dla **bieżącego etapu** **otwartego** projektu — nic dla etapu, z
  którego projekt już wyszedł, i nic dla zamkniętego projektu;
- **nigdy wstecz**: projekt, który wchodzi do etapu po dniu alertu, albo termin
  przesunięty tak, że dzień alertu minął, nie wysyła nic za ten dzień; wejście
  do etapu w dniu alertu nadal wysyła go tego dnia;
- termin **przesunięty** na nową datę wysyła swoje alerty ponownie, raz, dla
  nowej daty;
- **tylko członkom** — nie osobom dopisanym do projektu i nie posiadaczom roli,
  którzy nie są członkami; a spośród nich tylko tym, którzy w chwili wysłania
  alertu mogą widzieć projekt: aktywnym administratorom z uprawnieniem do
  przeglądania projektów, mającym w zasięgu każdą organizację projektu.
  Członek dezaktywowany albo spoza zasięgu jest pomijany.

Alerty są sprawdzane co piętnaście minut, więc alert przychodzi w ciągu
kwadransa od 8:00. Przy wyłączonym module powiadomień członkowie dostają tylko
e-mail; operator może wyłączyć lub zmienić ten e-mail na ekranie szablonów
e-maili (*Stage deadline alert*). Gdy moduł Projekty jest wyłączony, żaden
alert nie jest wysyłany ani zużywany: alert przypadający na ten dzień wyjdzie,
gdy moduł zostanie włączony ponownie tego samego dnia.

### Pola niestandardowe notatki

Operator dodaje do notatek własne pola — na przykład **Typ** z wyborem
*telefon*, *spotkanie* i *e-mail* — na ekranie **Pola niestandardowe**
(`/custom-fields`), gdzie *Notatka projektu* jest jednym z typów rekordów.
Każde pole ma typ (tekst, liczba, tak/nie, data, jeden wybór albo kilka) i może
być wymagane. Nie trzeba niczego programować.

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
- Historia zmian projektu podaje nazwy pól, które notatka otrzymała albo
  zmieniła, nigdy ich wartości — dziennik audytu platformy nie jest prowadzony
  osobno dla każdej organizacji.
- Gdy moduł Projekty jest wyłączony, *Notatka projektu* nie jest oferowana na
  ekranie pól niestandardowych; jej pola i wszystkie wartości są zachowane i
  wracają razem z modułem.

Dla programistów: typ encji to `project_note`. Wartości to `customFieldValues`
w `POST` i `PATCH /api/v1/admin/projects/:id/comments…` oraz w każdym
komentarzu zwracanym przez API administracyjne; `projectCommandPort.addComment`
przyjmuje je tak samo jak trasa, a `projectReadPort.listNotes` zwraca je przy
każdej notatce. Ponieważ notatka jest hostem pól niestandardowych,
zainstalowany moduł może też rozszerzyć `projects.ProjectComment` tabelą
poboczną.

## Pola niestandardowe

Operator dodaje do projektów własne pola — region budowy, numer umowy,
powierzchnię — na ekranie **Pola niestandardowe** (`/custom-fields`), gdzie
*Projekt* jest jednym z typów rekordów, tak jak *Zamówienie* i *Szansa
sprzedażowa*. Każde pole ma typ (tekst, liczba, tak/nie, data, jeden wybór lub
kilka wyborów) i może być wymagane.

Pola są na zakładce *Przegląd* projektu, pod członkami, oraz w formularzu
**Nowy projekt**, po sekcji *Kto widzi ten projekt*. Osoba z prawem edycji
zmienia je na zakładce i zapisuje przyciskiem *Zapisz pola niestandardowe*; w
formularzu są wysyłane razem z projektem. Każdy inny, kto może zobaczyć projekt,
je odczytuje. Wartość niezgodna z polem — puste pole wymagane, liczba, która nie
jest liczbą, wybór spoza listy — jest odrzucana, a pole zostaje wskazane; nic
nie jest zapisywane. Pole wymagane dodane po utworzeniu projektu jest wymagane
przy następnym zapisie pól tego projektu, a nie przy innej edycji.

- Wartości pól są pokazywane tylko temu, kto **może zobaczyć projekt** (*Kto
  widzi projekt*), i tylko administratorowi, który może też przeglądać pola
  niestandardowe (`custom_fields:read`); bez tego uprawnienia pola ani ich
  wartości w historii zmian nie są pokazywane.
- Każda zmiana pola jest w **historii zmian** projektu — *Zmieniono pola
  niestandardowe*, z wartością każdego zmienionego pola przed zmianą i po niej;
  wartości, z którymi projekt utworzono, są we wpisie *Utworzono projekt*.
  Projekt przechowuje te wartości sam: dziennik zdarzeń platformy, który nie
  jest prowadzony osobno dla każdej organizacji, wymienia tylko zmienione pola.
- Pole oznaczone na ekranie pól niestandardowych jako **filtr listy** jest
  oferowane jako filtr listy projektów, obok jej własnych filtrów — administratorowi,
  który może też przeglądać pola niestandardowe (`custom_fields:read`). Filtr,
  którego pole nie jest już oferowane, jest wskazany nad listą wraz z możliwością
  jego usunięcia.
- Pole usunięte na ekranie pól niestandardowych nie jest już pokazywane w żadnym
  projekcie.

Gdy moduł Projekty jest wyłączony, *Projekt* nie jest oferowany na ekranie pól
niestandardowych, a jego pól nie można tam zmieniać; one i wszystkie wartości
zostają i wracają razem z modułem.

## Analityka

**Analityka** (`/projects/analytics`) pokazuje, jak szły projekty w wybranym
okresie — w tym miesiącu, w poprzednim, w ostatnich 90 dniach, w tym roku albo
we własnym zakresie dni — i można ją zawęzić do projektów utworzonych z jednego
**szablonu**, projektów jednej **organizacji** i projektów prowadzonych przez
jednego **kierownika projektu**.

| Wskaźnik | Co liczy |
| --- | --- |
| **Projekty w okresie** | *Otwarte*: projekty utworzone w okresie. *Zakończone* i *utracone*: projekty zamknięte w nim w jeden lub drugi sposób. *Odsetek zakończonych* to zakończone spośród wszystkich zamkniętych — zakończonych i utraconych. |
| **Średni czas trwania** | Od utworzenia projektu do jego zamknięcia, w dniach, osobno dla zakończonych i dla utraconych — dla projektów zamkniętych w okresie. |
| **Średni czas na etapie** | Jak długo projekty pozostają na każdym etapie, w dniach. Pobyt trwa od wejścia na etap — przy utworzeniu projektu, przeniesieniu na ten etap albo ponownym otwarciu — do następnego przeniesienia albo zamknięcia. Liczone są pobyty rozpoczęte w okresie, które **już się zakończyły**: etap, na którym projekt nadal jest, nie jest jeszcze liczony. |
| **Na którym etapie projekty są tracone** | Projekty utracone w okresie, według etapu, na którym były w chwili utraty — od najczęstszego, każdy z udziałem we wszystkich utratach. |
| **Powody utraty** | Te same projekty według powodu wybranego przy zamknięciu, każdy z udziałem. |
| **Wartość utraconych projektów** | Ile były warte projekty utracone w okresie, w każdej walucie osobno. |
| **Średnia wartość projektu** | Średnia wartość projektów utworzonych w okresie, w każdej walucie osobno, i z ilu projektów jest liczona. |
| **Kierownicy projektów z największą liczbą zakończonych projektów** | Członkowie z rolą *Kierownik Projektu* w projektach zakończonych w okresie, według liczby zakończonych — najwyżej dziesięciu. |
| **Najcenniejsze otwarte projekty** | Projekty utworzone w okresie, które są nadal otwarte, pięć najcenniejszych w każdej walucie, każdy z odnośnikiem do projektu. |

Każdy wskaźnik:

- **liczy tylko projekty, które możesz zobaczyć** — obowiązują obie reguły z
  sekcji *Kto widzi projekt*, więc dwie osoby mogą zobaczyć dla tego samego
  okresu różne liczby;
- podaje **okres i liczbę projektów, z których został policzony**, a wskaźnik
  kwot podaje też, ile projektów **pominął, bo nie miały wartości**;
- pokazuje **kwoty w każdej walucie osobno**: kwoty w dwóch walutach nigdy nie
  są sumowane i nie ma wskaźnika dla wszystkich walut naraz;
- grupuje **etapy według nazwy**, bez względu na wielkość liter i otaczające
  spacje, bo każdy projekt ma własne etapy — *Montaż* w jednym projekcie i
  *montaż* w innym to jeden wiersz. Etap jest nazwany tak, jak nazywał się,
  gdy projekt na niego wszedł albo został na nim utracony, więc późniejsza
  zmiana nazwy etapu nie przesuwa dawnych pobytów ani utrat.

Pod każdym wykresem jest tabela z tymi samymi liczbami. Dni są liczone w
**strefie czasowej raportów** — ustawieniu *Strefa czasowa raportów* w sekcji
*Analityka* ekranu ustawień, domyślnie `UTC`: zakres zaczyna się o północy jego
pierwszego dnia i kończy o północy po ostatnim, obie w tej strefie. Gdy moduł
Analityka jest wyłączony, dni są liczone w `UTC`. Ekran podaje tę strefę pod
filtrami, a gotowe zakresy (*Ten miesiąc*, …) biorą dzisiejszą datę w tej
strefie, a nie z Twojego komputera — dzięki temu około północy gotowy zakres
oznacza te same dni, za które liczone są wskaźniki.

Gdy moduł Projekty jest wyłączony, ekranu i jego pozycji w menu bocznym nie
ma, a wskaźniki nie są udostępniane.

## Scalanie zduplikowanych projektów

Gdy dwóch handlowców otworzyło ten sam przetarg jako dwa projekty, scal
duplikat z projektem, który zostaje. Otwórz projekt, który zostaje, i wybierz
**Scal duplikat…** albo użyj akcji **Scal projekty** w palecie poleceń
(⌘K / CTRL+K) i najpierw wybierz projekt do zachowania. Potrzebujesz
uprawnienia **Scalanie zduplikowanych projektów** (`projects:merge`) i musisz
widzieć oba projekty oraz móc je edytować.

Scalanie ma trzy kroki:

1. **Wybierz duplikat.** Lista pokazuje projekty, które widzisz, poza tym
   projektem; projekt już scalony nigdy nie jest proponowany.
2. **Przejrzyj i wybierz wartości.** Podgląd pokazuje, co przejdzie do
   projektu, który zostaje, z podziałem na obszary — komentarze, załączniki,
   powiązania, zadania, odwołania — oraz każdą różniącą się wartość: tytuł,
   opis, wartość, datę rozpoczęcia i to, kto widzi projekt. Domyślnie wybrana
   jest wartość projektu, który zostaje; pusta przyjmuje wartość duplikatu. Pola
   niestandardowe są proponowane w ten sam sposób. Etapy, stan i przebieg
   projektu, który zostaje, nigdy nie są proponowane: scalanie nie łączy dwóch
   przebiegów.
3. **Potwierdź.** Zaznacz, że scalenia nie można cofnąć, i rozpocznij je. Gdy
   duplikat jest przypisany do organizacji, do których projekt, który zostaje,
   nie jest, uzyskają one do niego dostęp — ich użytkownicy będą go widzieć.
   Podgląd je wymienia, a ty potwierdzasz to osobno.

Co dzieje się z rekordami duplikatu:

| Rekordy | Co się dzieje |
| --- | --- |
| Komentarze (notatki i wiadomości) i ich odwołania | Przechodzą do projektu, który zostaje, i pojawiają się w jego wątku w kolejności napisania. Przeczytane wiadomości pozostają przeczytane. |
| Załączniki | Przechodzą; plik, który projekt, który zostaje, już ma, nie jest dołączany drugi raz. |
| Podpięte zamówienia, zapytania ofertowe i szanse sprzedaży | Przechodzą — dokument należy do jednego projektu. |
| Organizacje, członkowie i osoby z dostępem | Dodawane do projektu, który zostaje, tam gdzie ich brakuje, organizacja z rolą, którą miała; osoba będąca członkiem obu zachowuje rolę z projektu, który zostaje. Organizacja obu projektów zachowuje rolę z projektu, który zostaje, albo przejmuje rolę z duplikatu, gdy nie ma żadnej. |
| Zadania | Przechodzą do projektu, który zostaje, do jego etapu o tej samej nazwie; zadanie z etapu, którego tam nie ma, trafia do bieżącego etapu. |
| Odwołania do duplikatu w tekstach innych projektów, zadań i szans sprzedaży | Prowadzą do projektu, który zostaje. Same teksty nie są zmieniane: wzmianka o duplikacie jest wyświetlana jako projekt, który zostaje. |
| Etapy, historia etapów, przejścia, zmiany wartości i alerty o terminach | Zostają przy duplikacie. |

W trakcie scalania duplikatu nie można zmieniać ani niczego z niego przenosić do
innego projektu: scalanie samo przenosi jego rekordy. Po zakończeniu duplikat jest
**zarchiwizowany**: nie pojawia się na liście, w polach wyboru, w wyszukiwaniu
ani w analityce, a jego strona — nadal dostępna do odczytu, z własną historią
etapów — informuje *Scalono z …* i prowadzi do projektu, który zostaje. Każda
zmiana zarchiwizowanego projektu jest odrzucana. Każde scalanie ma własną
stronę (**Scalenia projektów** w palecie, `/projects/merges`) z postępem;
scalanie, które **wymaga uwagi**, jest tam na początku listy, z przyciskiem
**Wznów**. Scalanie można anulować tylko, zanim jakikolwiek rekord zostanie
przeniesiony.

Gdy moduł Projekty jest wyłączony, scalanie projektów nie istnieje: nie ma
akcji, ekranu ani API.

## Dla programistów

### API

**Współbieżność.** Konfiguracja projektu ma dwa własne znaczniki współbieżności
optymistycznej; żaden z nich nie jest `version` projektu, którego używają
przejścia, zamknięcia, ponowne otwarcia i edycje. Edycje samego etapu —
`PATCH …/stages/:stageId` i `PUT …/stages/:stageId/tasks` — przyjmują `version`
etapu (`ProjectStage.version`); zestawy projektu — `POST …/stages`,
`PUT …/stages/order`, `PUT …/moves`, `PUT …/organizations` i `PUT …/members` —
jego `configurationVersion` (`ProjectDetail.configurationVersion`). Oba pola są
opcjonalne, więc klient, który ich nie wysyła, jest obsługiwany jak dotąd;
wysłane i nieaktualne daje `409` `PROJECT_CHANGED` i nic nie zostaje zapisane.
Każdy zapis podnosi własny znacznik, wysłany czy nie — usunięcie etapu podnosi
`configurationVersion` — a żaden nie zmienia `version` projektu. Po `409`
odczytaj projekt ponownie.

| Metoda i ścieżka | Uprawnienie | Odpowiedź |
| --- | --- | --- |
| `GET /api/v1/admin/projects` | `projects:read` | Strona projektów oraz liczba projektów widocznych dla wywołującego: `{ items, nextCursor, total }`. Filtry: `state` (powtarzalny), `organizationId`, `memberId` (identyfikator administratora lub `me`), `roleId`, `templateId`, `stageName` (nazwa bieżącego etapu), `q` (numer lub tytuł), `sort` (`createdAt` — domyślnie, `value` albo `deadline` — termin bieżącego etapu; projekty bez wartości lub terminu są zawsze na końcu), `order` (`asc` lub `desc`, domyślnie `desc`), `cursor`, `limit` (najwyżej 100) oraz `customFieldFilters` — pola niestandardowe oznaczone jako filtry listy, jako JSON, w kształcie przyjmowanym przez listy zamówień, zapytań ofertowych i szans sprzedażowych; pole, którego lista nie oferuje, to `400` `CUSTOM_FIELD_FILTER_UNAVAILABLE` z jego nazwą. |
| `GET /api/v1/admin/projects/custom-field-filters` | `projects:read` | `{ data: CustomFieldListFilterField[] }` — pola niestandardowe projektów oznaczone jako filtry listy. |
| `GET`, `POST /api/v1/admin/projects/list-views`; `PATCH`, `DELETE …/list-views/:id` | `projects:read` | Zapisane widoki listy: twoje własne i każdy udostępniony. Widok to `{ name, shared, filters, sort }`; `filters` zawiera parametry adresu listy. `409` `PROJECT_SAVED_VIEW_NAME_TAKEN` dla nazwy, której już używasz. |
| `POST /api/v1/admin/projects` | `projects:write` | `201` `{ data: ProjectDetail }`. Bez `templateId` pole `stages` jest wymagane; z nim struktura szablonu jest kopiowana, a `stages` jest odrzucane (`422`), zaś nieznany lub zarchiwizowany szablon to `422` `PROJECT_TEMPLATE_NOT_FOUND`. `customFieldValues` jest sprawdzane względem pól niestandardowych projektu także wtedy, gdy go brak — brak pola wymaganego to `422` `CUSTOM_FIELD_VALUE_INVALID`, po jednym problemie na pole, z kluczem pola w `path`. `extensions` niesie wartości pól, które inne moduły dodają do formularza (*Pola na formularzach projektu* niżej). |
| `GET /api/v1/admin/projects/:id` | `projects:read` | `{ data: ProjectDetail }` albo `404` `PROJECT_NOT_FOUND` — tak samo dla projektu, który nie istnieje, jak dla takiego, którego wywołujący nie może zobaczyć. `?extensions=<moduleId>[,…]` dodaje `extensions`: dla każdego wskazanego modułu, który udostępnia projekt w odczytach administracyjnych, jego wartości albo `null`; moduł wyłączony lub nieudostępniający tu niczego jest pomijany. |
| `PATCH /api/v1/admin/projects/:id` | `projects:write` | Tytuł, opis, wartość, data rozpoczęcia, `visibility` (`inherit`, `everyone` albo `members_and_listed`) i `viewerIds` (cała lista dopisanych osób — widzą one projekt bez względu na `visibility`; panel administracyjny dopisuje osoby tylko przy `members_and_listed`), razem z `version`; `409` `PROJECT_CHANGED`, gdy projekt zmienił się od odczytu, `422` `PROJECT_MEMBER_INVALID` dla nowo dopisanej osoby, która nie jest aktywnym administratorem. Zmiana tego, kto widzi projekt, trafia do dziennika zdarzeń osobno od zmiany treści (`projects.project.visibility_set`, `projects.project.viewers_set`). `customFieldValues` wymienia pola, które zmienia — pozostałe zachowują wartości, `null` czyści pole — i jest odrzucane tak jak przy tworzeniu; trafia do dziennika zdarzeń osobno (`projects.project.custom_fields_update`). `projects.project.update` porównuje wartości podstawowe po normalizacji: gdy się nie zmieniły i `extensions` nie zawiera kluczy, nie zapisuje ich w audycie, nie tworzy wiersza zmiany wartości ani nie zwiększa `version`. Niepuste `extensions` uruchamia tę aktualizację także wtedy, gdy wartości podstawowe są równe; pod blokadą sprawdza i zwiększa `version`. Gdy Command działa bez zmian podstawowych, hooki dostają `changedFields: []` i mogą wykonać własne zapisy. Puste `extensions: {}` nie zawiera wartości slotów. `extensions` trafia wyłącznie do `projects.project.update`; `?extensions=` działa jak przy `GET`. |
| `DELETE /api/v1/admin/projects/:id` | `projects:write` | `204`; `409` `PROJECT_HAS_LINKS`, dopóki są podpięte dokumenty. |
| `GET /api/v1/admin/projects/lookups/organizations` | `projects:read` | `{ data: { id, name }[] }` — organizacje, do których wywołujący ma dostęp, według nazwy (`q`) albo jedna według `id`; najwyżej `limit` (50). |
| `GET /api/v1/admin/projects/lookups/admin-users` | `projects:read` | `{ data: { id, name, email }[] }` — aktywni administratorzy według imienia i nazwiska lub adresu e-mail (`q`) albo jeden według `id`; najwyżej `limit` (50). |
| `GET /api/v1/admin/projects/visibility-setting` | `projects:read` | `{ data: { setting } }` — bieżąca wartość ustawienia modułu `projects.visibility`. |
| `PUT /api/v1/admin/projects/:id/organizations` | `projects:write` | Cały zestaw, z opcjonalnym `configurationVersion`, w jednej transakcji → szczegóły projektu albo `{ data: { id, outOfReach: true } }`, gdy wywołujący ograniczony do części organizacji usunął je wszystkie — projekt jest wewnętrzny i poza jego zasięgiem; `422` `PROJECT_ORGANIZATION_OUT_OF_SCOPE`; `409` `PROJECT_ORGANIZATION_IN_USE` przy usuwaniu organizacji, do której należy podpięty dokument. `roles` (`{ organizationId, roleId }[]`, każda organizacja spośród `organizationIds`) ustawia rolę każdej z nich, a `roleId: null` ją odbiera; organizacja, której `roles` nie wymienia, albo żądanie bez `roles` zachowuje rolę, którą ma. Podana rola musi być dostępna — zarchiwizowana tylko tam, gdzie już jest przypisana — w przeciwnym razie `422` `PROJECT_ORGANIZATION_ROLE_INVALID`; sama zmiana ról podlega `configurationVersion` i go zwiększa. Dziennik zdarzeń nadal wymienia każdą dodaną i usuniętą organizację (`projects.project.organization_add`, `projects.project.organization_remove`) oraz każdą zmianę roli (`projects.project.organization_role_set`); błąd w połowie zostawia zestaw bez zmian. `POST /api/v1/admin/projects` przyjmuje te same `roles`. |
| `PUT /api/v1/admin/projects/:id/members` | `projects:write` | Cały zestaw członków i ich ról, z opcjonalnym `configurationVersion`; `422` `PROJECT_MEMBER_INVALID`. |
| `POST /api/v1/admin/projects/:id/stages` | `projects:write` | Z opcjonalnym `configurationVersion` → `201` `{ data: ProjectStage }`, dodany na końcu. Projekt, który ma już 50 etapów, dostaje `422` `PROJECT_STAGE_LIMIT` (`details`: `projectId`, `maximum`); do zgłoszenia #634 była to odpowiedź `422` `VALIDATION_FAILED`. |
| `PATCH /api/v1/admin/projects/:id/stages/:stageId` | `projects:write` | Dowolny atrybut, z opcjonalnym `version` etapu; `deadlineOn` ustawia termin ręcznie, `null` przywraca termin liczony jako początek + czas trwania. |
| `DELETE /api/v1/admin/projects/:id/stages/:stageId` | `projects:write` | `204`; `409` `PROJECT_STAGE_CURRENT`, `PROJECT_STAGE_LAST` lub `PROJECT_STAGE_HAS_TASKS`. |
| `PUT /api/v1/admin/projects/:id/stages/order` | `projects:write` | Identyfikatory wszystkich etapów w nowej kolejności, z opcjonalnym `configurationVersion`. |
| `PUT /api/v1/admin/projects/:id/moves` | `projects:write` | Cały przebieg, z opcjonalnym `configurationVersion` → `{ data: { moves, unreachableStageIds, configurationVersion } }` — `configurationVersion`, w którym zapis zostawił projekt. |
| `POST /api/v1/admin/projects/:id/move` | `projects:write` | `{ toStageId, version }` → `{ data: { project, entry, createdTaskIds, notes } }` — `createdTaskIds` to zadania etapu utworzone przez przejście, `notes` to, co zapisał wpis (`gate_not_applied_tasks_off`, `stage_tasks_skipped`, `tasks_materialize_failed`); `409` `PROJECT_MOVE_NOT_PERMITTED`, `PROJECT_STAGE_GATE_OPEN_TASKS` (`details.openTaskCount`; `details.openTasks`: `{ id, number, title }[]` tylko dla wywołującego z `tasks:read`), `PROJECT_CHANGED` lub `PROJECT_GUARD_REFUSED`. |
| `POST /api/v1/admin/projects/:id/close` | `projects:write` | `{ outcome: 'completed', version }` albo `{ outcome: 'lost', lossReasonId, comment?, version }`; `409` `PROJECT_COMPLETION_NOT_PERMITTED` albo, przy zakończeniu, `PROJECT_STAGE_GATE_OPEN_TASKS`; `422` `PROJECT_LOSS_REASON_INVALID`. |
| `POST /api/v1/admin/projects/:id/reopen` | `projects:write` | `{ version }` → powrót do etapu, w którym projekt zamknięto. |
| `GET /api/v1/admin/projects/:id/stage-history` | `projects:read` | Każde wejście do etapu, zamknięcie i ponowne otwarcie, od najstarszych. |
| `PUT /api/v1/admin/projects/:id/stages/:stageId/tasks` | `projects:write` | `{ tasks: StageTaskDefinition[], version? }` (najwyżej 100; `version` to wersja etapu), zastępuje zadania etapu → `{ data: ProjectStage }`; `422` dla nieznanej roli odpowiedzialnej. |
| `POST /api/v1/admin/projects/:id/stages/:stageId/materialize-tasks` | `projects:write` | Ponownie tworzy zadania etapu po zapisanym błędzie — `tasksMaterializeFailed` etapu — → `{ data: { created } }`; w innym przypadku `409` `PROJECT_STAGE_TASKS_NOT_RETRYABLE`, a przy wyłączonym module Zadania `503` `MODULE_DISABLED`. |
| `GET /api/v1/admin/projects/:id/tasks` | `projects:read` | `{ data: { tasksAvailable, stages: [{ stageId, tasks: TaskSummary[] }] } }`, w kolejności etapów; `tasksAvailable: false` i brak etapów, gdy moduł Zadania jest wyłączony albo czytający nie ma `tasks:read`. |
| `GET /api/v1/admin/projects/:id/links` | `projects:read` | `{ data: ProjectLink[] }`, od najstarszych: `{ id, kind, recordId, available, number?, status?, statusName?, amount?, currency?, href?, linkedBy, linkedAt }`; `status` to kod właściciela, a `statusName` jego nazwa w języku odpowiedzi. Pola dokumentu są obecne tylko przy `available` — czytający ma kod odczytu właściciela (`orders:read`, `rfqs:read` albo `rfqs:handle`, `crm:read`), jego moduł jest włączony, a dokument nadal istnieje. |
| `POST /api/v1/admin/projects/:id/links` | `projects:write` | `{ kind: 'order' \| 'quote_request' \| 'opportunity', recordId }` → `201` `{ data: ProjectLink }`. `503` `MODULE_DISABLED`, gdy moduł danego rodzaju jest wyłączony; `403` bez kodu odczytu właściciela (dla zapytania ofertowego `rfqs:handle`: `rfqs:read` je odczytuje, ale nie pozwala go powiązać); `404` `PROJECT_RECORD_NOT_FOUND` dla dokumentu, który nie istnieje lub jest poza zasięgiem wywołującego; `422` `PROJECT_LINK_ORGANIZATION_MISMATCH` dla dokumentu organizacji, której projekt nie ma; `409` `PROJECT_RECORD_ALREADY_LINKED`, którego `details.project` (`{ id, number, title }`) wskazuje projekt zawierający dokument tylko wywołującemu, który może ten projekt zobaczyć. |
| `DELETE /api/v1/admin/projects/:id/links/:linkId` | `projects:write` | `204`; `404` dla powiązania innego projektu albo nieistniejącego. |
| `GET /api/v1/admin/projects/records/:kind/:recordId/project` | `projects:read` | `{ data: ProjectSummary \| null }` — projekt, do którego należy `order`, `quote_request`, `opportunity` lub `task` (przez swój kontekst); `null` jednakowo dla dokumentu spoza projektów i dla dokumentu z projektu, którego wywołujący nie może zobaczyć. Wymaga też kodu odczytu danego rodzaju (`403`) i włączonego modułu (`503`). |
| `GET /api/v1/admin/projects/:id/comments?kind=note\|message` | `projects:read` | `{ data: ProjectComment[] }`, od najstarszych, bez usuniętych notatek; każdy z `references` — tym, co jego tokeny oznaczają dla czytającego — i z `customFieldValues` (`{}` dla wiadomości). |
| `POST /api/v1/admin/projects/:id/comments` | `projects:write` | `{ kind, body, customFieldValues? }` → `201` `{ data: ProjectComment }`; wartości tylko dla notatki. Wiadomość powiadamia każdego członka, który może widzieć projekt, oprócz autora; nowo wspomniana osoba, która może go widzieć, dostaje jedno powiadomienie. |
| `PATCH /api/v1/admin/projects/:id/comments/:commentId`, `DELETE …` | `projects:write` | `PATCH` przyjmuje `{ body, customFieldValues? }`, wartości scalane klucz po kluczu. Notatka — tylko przez autora; dla kogokolwiek innego `403` `PROJECT_NOTE_NOT_AUTHOR`; wiadomość — nigdy, `409` `PROJECT_MESSAGE_IMMUTABLE`. `DELETE` zachowuje wiersz, oznaczony. |
| `POST /api/v1/admin/projects/:id/messages/read` | `projects:read` | `{ throughMessageId }` → `{ data: { unreadMessageCount } }`; znacznik przeczytania wywołującego, który przesuwa się tylko do przodu. Nie trafia do dziennika zmian. |
| `GET /api/v1/admin/projects/:id/attachments` | `projects:read` | `{ data: ProjectAttachment[] }`, każdy z odnośnikiem do pobrania ważnym przez kilka minut. |
| `POST /api/v1/admin/projects/:id/attachments/upload` | `projects:write` | `multipart/form-data` z jedną częścią `file` → `201`; zapisany jako prywatny, potem dołączony — plik, którego nie udało się dołączyć, jest wycofywany. `415` dla treści aktywnej lub typu odrzucanego przez bibliotekę, `413` `PROJECT_ATTACHMENT_TOO_LARGE` powyżej 25 MB oraz własny limit rozmiaru biblioteki. |
| `POST /api/v1/admin/projects/:id/attachments` | `projects:write` **i** `assets.read` | `{ assetId }` prywatnego, istniejącego pliku, który nie jest treścią aktywną → `201` (`200` dla pliku już dołączonego); `422` `PROJECT_ATTACHMENT_NOT_PRIVATE` dla pliku publicznego (`details`: `assetId`, `visibility`; do zgłoszenia #634 `VALIDATION_FAILED`) oraz `422` `VALIDATION_FAILED` dla pliku, którego nie ma — także dołączonego do projektu, którego wywołujący nie może widzieć. |
| `DELETE /api/v1/admin/projects/:id/attachments/:attachmentId` | `projects:write` | `204`; plik zostaje w bibliotece. |
| `GET /api/v1/admin/projects/:id/history` | `projects:read` | `RecordHistoryPage` — dziennik zmian projektu, od najnowszych, `limit` i nieprzezroczysty `cursor`, sięgający 499 wpisów wstecz (`truncated` na ostatniej stronie, gdy jest ich więcej). Zapis, który zmienił tytuł, wartość lub pola niestandardowe, jest zwracany z nimi przed zmianą i po niej — `title`, `valueAmount` (dwa miejsca po przecinku, tak jak przechowuje ją projekt) / `valueCurrency` i `customFieldValues` zmienionych pól, z własnej tabeli projektu `project_value_changes` — a jego wpis w dzienniku zdarzeń tylko je wymienia (`changedFields` / `changedCustomFields` oraz `valueChangeId`, którego odpowiedź nie zawiera). Ta sama tabela przechowuje to, co wpisy dotyczące elementów projektu nazywają tylko identyfikatorem lub miejscem: `name` etapu (zwracane we wpisach `projects.project.stage_create`, `stage_update` — gdy się zmieniła — i `stage_delete`), tytuły zadań etapu (zwracane jako `title` każdego z `tasks`, według miejsca, gdy się zmieniły) oraz `fileName` załącznika (`projects.project.attachment_add`). Pola niestandardowe, przez wartość lub nazwę, tylko dla posiadacza `custom_fields:read`; żadnej organizacji spoza zasięgu czytelnika ani dokumentu podpięcia, które ją wskazywało. |
| `GET /api/v1/admin/projects/lookups/mentionable` | `projects:write` | `?projectId=&q=` → `{ data: { id, name, email }[] }` — aktywni administratorzy z `projects:read`, którzy mogą widzieć projekt (bez `projectId` — każdy posiadacz `projects:read`); najwyżej 20. |
| `GET /api/v1/admin/projects/lookups/documents` | `projects:write` | `?projectId=&q=` → `RecordDocumentLookupResponse` (`{ groups: { kind, items }[] }`, bez opakowania w `data`) — lista `@@`, w schemacie, który odpowiada też `GET /crm/lookups/documents` w CRM; grupa tylko z jej uprawnieniem do odczytu i włączonym modułem, najwyżej 10 w grupie. Zanim projekt powstanie, `organizationIds` (powtarzalny) wskazuje organizacje, których zamówienia i zapytania ofertowe są oferowane — liczą się tylko te w zasięgu wywołującego, a organizacja poza zasięgiem jest pomijana bez słowa; obok `projectId` jest ignorowany. |
| `GET /api/v1/admin/projects/roles`, `…/loss-reasons`, `…/organization-roles` | `projects:read` | Słowniki z polem `label` w języku czytającego; `active=true` pomija zarchiwizowane wiersze. |
| `POST /api/v1/admin/projects/roles`, `…/loss-reasons`, `…/organization-roles` | `projects:configure` | `{ defaultName, name }` (`name`: nazwa dla każdego języka) → `201` `{ data }`. `code` powstaje z `defaultName` — rozdzielany `_`, z `_2`, `_3`…, gdy inny wiersz już go ma — i nigdy się nie zmienia. `409` `PROJECT_DICTIONARY_NAME_TAKEN` dla nazwy domyślnej, którą ma inny wiersz tego samego słownika, bez względu na wielkość liter — także gdy dwa takie żądania przychodzą w tej samej chwili: jedno dodaje wiersz, drugie dostaje `409`, nigdy drugiego wiersza. |
| `PATCH /api/v1/admin/projects/roles/:id`, `…/loss-reasons/:id`, `…/organization-roles/:id` | `projects:configure` | `defaultName` i/lub `name`, które zastępuje nazwy we wszystkich językach → `{ data }`; `404` `PROJECT_DICTIONARY_ENTRY_NOT_FOUND`, `409` `PROJECT_DICTIONARY_NAME_TAKEN`. |
| `POST …/roles/:id/archive`, `…/restore` (i to samo pod `loss-reasons` i `organization-roles`) | `projects:configure` | `{ data }`. |
| `DELETE /api/v1/admin/projects/roles/:id`, `…/loss-reasons/:id`, `…/organization-roles/:id` | `projects:configure` | `204`; `409` `PROJECT_DICTIONARY_ENTRY_SYSTEM` dla wiersza wbudowanego, `409` `PROJECT_DICTIONARY_ENTRY_IN_USE` dla wiersza, którego używa projekt lub szablon. Usunięcie roli i zapis, który ją wskazuje (etap, zadania etapu, szablon, nowy projekt lub członkowie projektu), nigdy nie przechodzą oba: drugi z nich czeka na pierwszy, więc albo zapis się udaje, a usunięcie odpowiada `409` `PROJECT_DICTIONARY_ENTRY_IN_USE`, albo usunięcie się udaje, a zapis odpowiada `422` — `PROJECT_MEMBER_INVALID` dla roli członka, w pozostałych przypadkach `VALIDATION_FAILED`. |
| `GET /api/v1/admin/projects/templates` | `projects:read` | `{ data: ProjectTemplateSummary[] }` według nazwy; `active=true` pomija zarchiwizowane szablony. |
| `GET /api/v1/admin/projects/templates/:id` | `projects:read` | `{ data: ProjectTemplateDetail }` albo `404` `PROJECT_TEMPLATE_NOT_FOUND`. |
| `POST /api/v1/admin/projects/templates`, `PUT …/templates/:id` | `projects:configure` | Cały szablon w jednym body (`ProjectTemplateBody`: nazwa, opis, `roleIds`, `stages` — każdy z `key` i swoimi `tasks`, `moves` wskazujące etapy po kluczu — pominięte oznacza przejście każdego etapu do następnego) → `201` / `200` `{ data: ProjectTemplateDetail }`. Klucz, który jest identyfikatorem jednego z etapów szablonu, zachowuje identyfikator tego etapu. Zarchiwizowana rola, której szablon jeszcze nie ma, daje `422` `PROJECT_TEMPLATE_ROLE_ARCHIVED` (`details`: `roleId`; do zgłoszenia #634 `VALIDATION_FAILED`). |
| `POST /api/v1/admin/projects/templates/:id/duplicate` | `projects:configure` | `201` `{ data: ProjectTemplateDetail }` — niezależna kopia. |
| `POST /api/v1/admin/projects/templates/:id/archive`, `…/restore` | `projects:configure` | `{ data: ProjectTemplateDetail }`. |
| `GET /api/v1/admin/projects/analytics/summary` | `projects:analytics` | `{ opened, completed, lost, completionRate }` — `completionRate` to `null`, gdy nic nie zostało zamknięte. |
| `GET /api/v1/admin/projects/analytics/durations` | `projects:analytics` | `{ completedAverageDays, completedCount, lostAverageDays, lostCount }` — od utworzenia do zamknięcia, dla projektów zamkniętych w okresie. |
| `GET /api/v1/admin/projects/analytics/time-in-stage` | `projects:analytics` | `{ stageName, averageDays, sampleCount }[]` dla każdej nazwy etapu, z pobytów rozpoczętych w okresie i zakończonych, w kolejności, w jakiej etapy są zwykle przechodzone. |
| `GET /api/v1/admin/projects/analytics/losses` | `projects:analytics` | `{ byStage: { stageName, count, share }[], byReason: { lossReasonId, code, name, count, share }[], lostValue: { currency, amount }[] }` dla projektów utraconych w okresie; `name` w języku czytelnika. |
| `GET /api/v1/admin/projects/analytics/value` | `projects:analytics` | `{ average: { currency, amount, count }[] }` dla projektów utworzonych w okresie. |
| `GET /api/v1/admin/projects/analytics/top-open` | `projects:analytics` | `ProjectSummary[]` — otwarte projekty utworzone w okresie, po pięć w każdej walucie, według waluty, od najcenniejszego. |
| `GET /api/v1/admin/projects/analytics/managers` | `projects:analytics` | `{ adminUser: { id, name }, completedCount }[]` — osoby z rolą `project_manager` w projektach zakończonych w okresie, najwyżej dziesięć. |

Każda ścieżka analityki przyjmuje `from` i `to` (`YYYY-MM-DD`, oba włącznie,
dni w strefie czasowej raportów, `analytics.reporting_time_zone`, którą moduł
`analytics` posiada i udostępnia przez bramkowany `reportingTimeZonePort` —
domyślnie `UTC`, a gdy `analytics` jest wyłączony, też `UTC`: krawędź
`degrades-without`, sprawdzana przed portem w `services/reporting-time-zone.ts`) oraz opcjonalnie `templateId`, `organizationId` i `projectManagerId`;
okres kończący się przed początkiem to `400`. Każda odpowiada
`{ from, to, projectCount, excluded: { noValue }, timeZone, data }`: `timeZone`
to nazwa IANA strefy, w której liczono dni, `projectCount` to
liczba projektów, które okres i filtry wybierają dla danego wskaźnika spośród
tych, które wywołujący może zobaczyć, a `excluded.noValue` — ile z nich
wskaźnik kwot pominął, bo nie miały wartości.

Kształty żądań i odpowiedzi to schematy Zod z `@endora-commerce/contracts`
(`projects.ts`).

### Strażnicy etapów i zdarzenia

Moduł lub wdrożenie odrzuca przejście, zamknięcie albo ponowne otwarcie,
rejestrując strażnika w `projectStageGuardRegistry`
(`ProjectStageGuardRegistryPort` z `@endora-commerce/contracts`) z haka
startowego służącego wyłącznie do kontrybucji i deklarując krawędź jako
`contributes-to`. Strażnik jest pytany — z projektem, etapami i rodzajem
(`move`, `close_completed`, `close_lost`, `reopen`) — zanim cokolwiek zostanie
zapisane, i odpowiada `{ allow: true }` albo `{ allow: false, reason }`;
odmowa to `409` `PROJECT_GUARD_REFUSED` z uzasadnieniem jako komunikatem.
Strażnik wyłączonego modułu jest pomijany.

Po każdym zatwierdzonym zapisie moduł emituje, jeden raz:
`projects.project.created.v1`, `projects.stage.moved.v1` (z nazwami etapów
takimi, jakie wtedy były), `projects.project.closed.v1` (z wynikiem, etapem i —
przy utracie — kodem powodu utraty), `projects.project.reopened.v1` oraz
`projects.record.linked.v1` / `projects.record.unlinked.v1` (z projektem,
rodzajem dokumentu i jego identyfikatorem). Podpięcie i odpięcie to audytowane
polecenia `projects.project.link_add` i `.link_remove`.

Każda zmiana roli projektowej lub powodu utraty to jedno audytowane polecenie —
`projects.role.create`, `.update`, `.archive`, `.restore`, `.delete` z
`objectType: 'project_role'` oraz to samo w `projects.loss_reason.*` z
`objectType: 'project_loss_reason'`.

### Akcje dostępne dla hooków

Osiem zapisów projektu jest zadeklarowanych jako dostępne dla hooków, więc inny
moduł — moduł nakładki wdrożenia albo zainstalowany pakiet — może brać w nich
udział. Hook rejestruje się wobec referencji z `PROJECT_HOOKABLE_ACTIONS`
(`@endora-commerce/contracts`), a moduł musi wymienić `projects` w
`dependencies` swojego manifestu. Hook `beforeCommit` działa wewnątrz transakcji
zapisu: może zapisywać własne tabele albo uruchomić polecenie przez `ctx.run` i
może odrzucić zapis własnym kodem błędu, co wycofuje zapis. Odbiorca
`afterCommit` jest obsługiwany przez kolejkę dostarczeń platformy po
zatwierdzeniu zapisu, co najmniej raz. Jak hooki są uruchamiane, porządkowane i
odrzucane, opisuje strona architektury *Command Bus*. Ekran *Hooki modułów* w
panelu administracyjnym pokazuje każdą akcję, zarejestrowane na niej hooki oraz
oczekujące i nieudane dostarczenia.

| Akcja | Referencja | Zapisywana przez | Dane hooka |
| --- | --- | --- | --- |
| `projects.project.create` | `PROJECT_HOOKABLE_ACTIONS.create` | `POST /api/v1/admin/projects`, `projectCommandPort.create` | `projectId`, `stageId`, `templateId`, `organizationIds`, `changedCustomFields` |
| `projects.project.update` | `PROJECT_HOOKABLE_ACTIONS.update` | `PATCH /api/v1/admin/projects/:id` (tytuł, opis, wartość, data rozpoczęcia), `projectCommandPort.update` | `projectId`, `changedFields` |
| `projects.project.custom_fields_update` | `PROJECT_HOOKABLE_ACTIONS.customFieldsUpdate` | `PATCH /api/v1/admin/projects/:id` (pola własne), `projectCommandPort.setCustomFieldValues` | `projectId`, `changedCustomFields` |
| `projects.project.organization_add` | `PROJECT_HOOKABLE_ACTIONS.organizationAdd` | `PUT /api/v1/admin/projects/:id/organizations`, `projectCommandPort.setOrganizations` | `projectId`, `targetOrganizationId`, `changed` |
| `projects.project.organization_remove` | `PROJECT_HOOKABLE_ACTIONS.organizationRemove` | `PUT /api/v1/admin/projects/:id/organizations`, `projectCommandPort.setOrganizations` | `projectId`, `targetOrganizationId`, `changed` |
| `projects.project.stage_move` | `PROJECT_HOOKABLE_ACTIONS.stageMove` | `POST /api/v1/admin/projects/:id/move`, `projectCommandPort.moveToStage` | `projectId`, `fromStageId`, `toStageId` |
| `projects.project.close` | `PROJECT_HOOKABLE_ACTIONS.close` | `POST /api/v1/admin/projects/:id/close`, `projectCommandPort.close` | `projectId`, `state` (`completed` albo `lost`), `stageId`, `lossReasonCode` |
| `projects.project.reopen` | `PROJECT_HOOKABLE_ACTIONS.reopen` | `POST /api/v1/admin/projects/:id/reopen`, `projectCommandPort.reopen` | `projectId`, `stageId`, `previousState` |

Wszystkie osiem oferuje obie fazy, a wiersz kolejki dostarczeń zawiera te same
dane co hook. Jedno i drugie to **wyłącznie identyfikatory, kody i nazwy pól**:
nigdy tytuł, opis, wartość, wartość pola własnego, nazwa etapu ani komentarz do
utraty. `changedFields` wymienia, co się zmieniło spośród `description`,
`startOn`, `title` i `value`; `changedCustomFields` wymienia pola własne po
kluczu. Hook, który potrzebuje wartości, odczytuje projekt przez
`projectReadPort` — po zatwierdzeniu, bo ten port nie widzi otwartej transakcji.
Zmiany zgłoszone przez hook trafiają do wpisu audytu projektu jako nazwy, w
`extensions.<moduleId>.changedFields`.

Trzy rzeczy, o których warto wiedzieć, podpinając się pod te zapisy:

- **Jeden `PATCH` może być dwoma poleceniami.** Gdy zmienia i pola, i pola
  własne, `projects.project.update` zostaje zatwierdzone, zanim uruchomi się
  `projects.project.custom_fields_update`. Weto przy drugim odrzuca tylko drugie.
- **Zestaw organizacji to jedna transakcja.** `PUT …/organizations` uruchamia
  jedno `organization_add` albo `organization_remove` na każdą dodawaną lub
  usuwaną organizację, wewnątrz jednego polecenia, więc weto przy którymkolwiek
  z nich zostawia cały zestaw bez zmian. Organizację wskazuje
  `targetOrganizationId`. `changed` ma wartość `false`, gdy cudzy zapis już
  wprowadził tę zmianę i nic nie zostało zapisane;
  odbiorca `afterCommit` dostaje o tym powiadomienie tylko wtedy, gdy hook `beforeCommit` zgłosił własny
  zapis.
- **Wiersze kolejki dostarczeń nie są przypięte do organizacji.** Projekt nie
  ma jednej organizacji-właściciela, a żeby go zobaczyć, trzeba mieć dostęp do
  wszystkich jego organizacji, więc odbiorca przypięty do jednej z nich nie
  mógłby odczytać projektu. Każdy odbiorca `afterCommit` projektu działa w
  zakresie systemowym.
- **Dane rozszerzeń.** `extensions` zawiera wartości pól dodanych przez inne
  moduły. `POST` przekazuje je do `projects.project.create`, a `PATCH` do
  `projects.project.update` wyłącznie. PATCH z kluczami w `extensions` uruchamia
  tę aktualizację nawet bez zmian wartości podstawowych: pod blokadą sprawdza
  `version`, zwiększa ją i przekazuje hookom `changedFields: []`. Jawne
  `extensions: {}` również wywołuje Command, ale nie zawiera wartości slotów.
  Gdy zapisane wartości podstawowe się nie zmieniły i `extensions` nie ma
  kluczy, Command nie zapisuje w audycie niezmienionych pól projektu, nie tworzy
  historii zmiany wartości ani nie zwiększa wersji. Faza hooków nadal działa i
  może zapisać własne zmiany; zmiany zgłoszone przez hooki są audytowane jak
  zwykle. `setOrganizations` przekazuje je do każdego
  `organization_add` i `organization_remove`.

### Pola na formularzach projektu

*Nowy projekt* i *Przegląd* na stronie projektu są zadeklarowanymi
formularzami administracyjnymi, `project.create` i `project.edit`, nad zestawem
pól `project` (`PROJECT_FIELD_SET` i `PROJECT_FORMS` w
`@endora-commerce/contracts`). Inny moduł może dodać do każdego z nich własne
pole, a wdrożenie lub operator może zmienić etykietę, objaśnienie lub położenie
pola projektu, bez edycji tego modułu.

- **Klucze**: `templateId`, `title`, `organizationIds`, `value`, `startOn`,
  `description` i `visibility`. `project.create` ma dwie sekcje: `details`
  (wszystkie poza ostatnim) i `visibility`. `project.edit` ma jedną,
  `overview`: `description`, `startOn` i `visibility`. `viewerIds` jest
  kluczem, którego nie ma na żadnym formularzu. Etapy, członkowie i pola
  niestandardowe nie są kluczami.
- **Tylko prezentacja.** Każde pole przyjmuje etykietę, tekst pomocy i
  położenie; `templateId` i `title` także tekst zastępczy. Żadne nie przyjmuje
  reguły walidacji, warunku ani uprawnienia do zapisu: dane hooków projektu nie
  niosą wartości, względem których serwer mógłby je sprawdzić.
- **Zapis**: pole dodane do formularza zapisuje się przez
  `projects.project.create` i `projects.project.update`; podepnij hook pod jedno
  z nich.
- **Na stronie projektu** każde pole zapisuje się osobno, także pole dodane:
  jego **Zapisz** wysyła `PATCH /api/v1/admin/projects/:id?extensions=<modules>`
  z `{ extensions: { <moduleId>: { <key>: value } }, version }`. Strona odczytuje
  projekt z `?extensions=` dokładnie dla modułów, których pola pokazuje. Po
  `409` `PROJECT_CHANGED` odczytuje projekt ponownie z tymi samymi modułami
  i zachowuje wersję roboczą operatora.

Każdy inny zapis modułu też jest poleceniem i **nie** jest zadeklarowany jako
dostępny dla hooków — hook zarejestrowany na jednej z tych akcji jest odrzucany
przy starcie:

- sam projekt: `projects.project.delete`, `.visibility_set`, `.viewers_set`,
  `.member_set` oraz `.organizations_set` (polecenie nadrzędne dla dodań i usunięć
  pojedynczych organizacji, które nie zapisuje własnego wpisu);
- etapy i przejścia: `projects.project.stage_create`, `.stage_update`,
  `.stage_delete`, `.stage_reorder`, `.moves_set`,
  `.stage_tasks_set`, `.stage_tasks_retry`, `.stage_tasks_failed`;
- współpraca: `projects.project.link_add`, `.link_remove`, `.note_add`,
  `.note_update`, `.note_delete`, `.message_add`, `.attachment_add`,
  `.attachment_remove`;
- konfiguracja: `projects.template.*`, `projects.role.*`,
  `projects.loss_reason.*`;
- obsługa alertów o terminach: `projects.stage_alert.*`.

### Kontekst zadań `project`

Moduł jest właścicielem typu kontekstu zadań `project`, rejestrowanego w
`taskContextRegistry` modułu Zadania z haka startowego służącego wyłącznie do
kontrybucji (zob. stronę Zadań, *Konteksty zadań*). Zadanie projektu ma
`contextType: 'project'`, identyfikator projektu jako `contextId` i
identyfikator jednego z jego etapów jako `contextGroupId`; jego etykieta to
`<numer> <tytuł>`, odnośnik prowadzi do `/projects/:id`, a etykietą grupy jest
nazwa etapu. Każda odpowiedź przechodzi przez `ProjectAccess`, więc moduł
Zadania pokazuje zadania projektu dokładnie tym osobom, które mogą zobaczyć
projekt. Aby umieścić zadanie w etapie, utwórz je przez
`POST /api/v1/admin/tasks` z tym kontekstem. `canChangeTasks` deskryptora
odpowiada „tak” tylko posiadaczowi `projects:write`, który widzi projekt, więc
umieszczenie zadania w projekcie, wyjęcie go z projektu i usunięcie jednego z
jego zadań wymagają tego uprawnienia obok `tasks:write`; przeniesienie zadania
między etapami projektu — nie.

Moduł odczytuje i zapisuje zadania wyłącznie przez `taskReadPort` i
`taskCommandPort`, po ustaleniu, że moduł Zadania jest obecny (krawędzie
`degrades-without`). Zadania etapu są tworzone po zatwierdzeniu własnej
transakcji przejścia, każde przez osobne audytowane polecenie
`tasks.task.create`, każde z identyfikatorem definicji zadania etapu jako
`sourceKey`: `createMany` tworzy klucz, którego projekt jeszcze nie ma, a dla
klucza, który już ma, zwraca identyfikator istniejącego zadania, więc
ponowienie jest idempotentne. Dlatego `created` w odpowiedzi
`materialize-tasks` liczy zadania etapu po ponowieniu, łącznie z tymi
z wcześniejszych prób.

Deskryptor implementuje też `existingContexts(ids)`, na które odpowiada
`ProjectAccess.existingWithStages` — jedno zapytanie po `projects`
i `project_stages`, udzielające odpowiedzi tylko aktorowi systemowemu. Przebieg
porządkujący modułu Zadania wywołuje je, aby znaleźć zadania projektów i etapów
usuniętych przy wyłączonym module Zadania (zob. stronę modułu Zadania, *Konteksty
zadań*).

Notatka nieprzypisanego zadania etapu jest zapisywana jako
rola odpowiedzialna (`role:<id>`), a nie jako zdanie; `renderNote` deskryptora
formułuje ją w języku każdego czytającego.

### Notatki, wiadomości, odwołania i załączniki

Notatka lub wiadomość to wiersz `project_comments`, a jej odwołania — indeks w
`project_references` (`source_kind` `description` lub `comment`) odbudowywany
przez polecenie zapisujące tekst — `projects.project.note_add`, `.note_update`,
`.note_delete`, `.message_add` oraz `.create` i `.update` samego projektu. Wpisy
dziennika zawierają identyfikator, rodzaj i długość komentarza, nigdy jego
treść: dziennik zmian nie jest ograniczony do dzierżawcy. Odwołania są
rozwiązywane przy każdym odczycie, jednym wywołaniem na rodzaj, przez porty i
uprawnienia do odczytu ich właścicieli — `orderReadPort`,
`quoteRequestReadPort` i `opportunityReadPort` (oba przez `linked-records.ts`),
`taskReadPort` (przez `project-tasks.ts`, po `present()`),
`catalogProductReadPort` i `adminUserReadPort`; przywołany projekt jest czytany
przez `ProjectAccess`, więc widzi go tylko ktoś, kto może go zobaczyć.

Powiadomienia przechodzą przez `adminNotificationRecordPort` (krawędź
`degrades-without`: obecność modułu jest rozstrzygana najpierw i nic nie jest
przechwytywane) z rodzajami `projects.project.message` i
`projects.project.mention`, przedmiotem `project`, i są zapisywane dopiero po
zatwierdzeniu zapisu; każdy odbiorca jest najpierw sprawdzany przez
`ProjectAccess.canSeeAs`. Tytuł wpisu dzwonka wskazuje projekt numerem, a autora
imieniem i nazwiskiem, i jest tłumaczony przez `notifications.<key>.title` z
pakietu tego modułu.

Załącznik to identyfikator zasobu w `project_attachments`, odczytywany przez
`assetReadPort` i pobierany przez odnośnik podpisany przez `assetsLibraryPort`.
Moduł rejestruje w `assetReferenceRegistry` skaner z haka rozruchowego służącego
wyłącznie do wkładu, bez sprawdzania obecności — dzięki temu biblioteka nie
usunie pliku, którego używa projekt (`kind` `project_attachment`, etykieta
`Project PRJ-…`), także przy wyłączonym module Projekty — oraz w
`auditReferenceRegistry` resolver dla `project`, dzięki któremu dziennik zmian
nazywa numerem i tytułem projekt, który czytający może widzieć.

### Alerty o terminach

Jeden harmonogram zadań BullMQ, `projects-stage-alerts`, co piętnaście minut, z
zadaniem bez danych i jednym konsumentem naraz w procesie, podłączany przez
`ctx.worker` tylko w procesie uruchamiającym workery
(`workers/stage-alert-worker.ts`). Każde wywołanie najpierw rozstrzyga obecność
modułu, potem zadaje jednobitowe pytanie poza jakimkolwiek zakresem tenanta
(`anyRowExists`, przez kopię `scheduled-work-probe.ts` w module) i wchodzi w
zakres systemowy tylko wtedy, gdy coś przypada — wywołanie bez pracy nie
zapisuje wpisu audytu `tenant.escape_hatch`.

Przebieg (`services/stage-alert-service.ts`) rezerwuje każdy alert
przypadający dziś w strefie alertów, od 8:00: jeden wiersz
`project_stage_alert_deliveries` na (etap, liczba dni, termin), wstawiany z
`on conflict do nothing` wobec tego unikalnego klucza i zatwierdzany, zanim
cokolwiek zostanie dostarczone — dwa przebiegi naraz rezerwują więc każdy alert
raz, a przesunięty termin to nowy klucz. Dostarczanie odbywa się poza
transakcją: każdy członek jest sprawdzany przez `ProjectAccess.canSeeAs`,
powiadamiany przez `adminNotificationRecordPort` (rodzaj
`projects.project.stage_deadline`, przedmiot `project`, zdanie
`notifications.stageDeadline.title`) oraz e-mailem transakcyjnym
`projects_stage_deadline_alert` (zmienne `project.number`, `stage.name`,
`stage.deadline`, `alert.daysLeft`; domyślna treść po angielsku i po polsku
przekazywana do `emailDefaultsPort` z haka startowego służącego wyłącznie do
wkładu). Następnie wiersz otrzymuje wynik — `bell_email`, `bell`, `email`,
`no_recipient` albo `undeliverable` — i liczbę powiadomionych członków.
Rezerwacja, której dostarczenie nie powiodło się, zanim cokolwiek wyszło, wraca
do następnego wywołania; proces, który zginie między rezerwacją a zapisem
wyniku, zostawia alert, który nigdy nie zostanie wysłany dwa razy. Pierwszy
przebieg trzydzieści minut po takiej rezerwacji oznacza ją jako `interrupted`
(`STAGE_ALERT_CLAIM_STALE_MS`, tak jak przypomnienia CRM oznaczają własne) i
zapisuje w logu ostrzeżenie z identyfikatorami wierszy, więc alert, który mógł
do nikogo nie dotrzeć, jest widoczny, a nie pozostaje bez wyniku; częściowy
indeks na `claimed_at` dla `outcome is null` sprawia, że to pytanie jest
wyszukaniem w indeksie. Przebieg, który przekroczy ten limit, nadal zapisuje
to, co dostarczył, zastępując domniemanie. Instrukcje rezerwacji, oznaczenia
przerwanych i zapisu wyniku przechodzą przez Command Bus bez wpisu audytu: to
ewidencja, a nie zmiana projektu.

### Zamówienia dołączane do projektu

Subskrybent `order.created.v1` wykonuje jedno polecenie `insert` do
`project_order_joins` (wyłącznie identyfikator zamówienia,
`on conflict do nothing`) i tylko wtedy, gdy organizacja ze zdarzenia należy do
projektu z podpiętym zapytaniem ofertowym. Niczego nie odczytuje, nie otwiera
zakresu, nie korzysta z Redisa, a własny błąd zapisuje w dzienniku i pochłania,
więc nie może wstrzymać kolejnych subskrybentów ani zamówienia. Jeden harmonogram
zadań BullMQ, `projects-order-join`, co 20 sekund, podłączony przez
`ctx.worker` (`workers/order-join-worker.ts`), rozstrzyga obecność modułu,
zadaje swoje jednobitowe pytanie poza jakimkolwiek zakresem i dopiero wtedy
wchodzi w zakres systemowy: odczytuje zamówienia należnych wierszy przez
`orderReadPort.findByIds`, pyta
`LinkService.holderOf('quote_request', order.sourceQuoteRequestId)` i podpina
przez `LinkService.link`, którego sprawdzenia się nie zmieniają. Wyniki to
`outcome` tabeli: `linked`, `no_source`, `no_project`,
`organization_mismatch`, `already_linked`, `by_hand` i `given_up`.

Wiersz jest rozstrzygany raz. Podpięcie rozstrzyga swój wiersz w transakcji
samego podpięcia i wycofuje podpięcie, jeśli wiersz rozstrzygnięto wcześniej;
`link_add` i `link_remove` zamówienia wykonane przez kogokolwiek innego
rozstrzygają go jako `by_hand` w swojej transakcji. Każde inne rozstrzygnięcie
i każde odłożenie ma warunek `where "settled_at" is null`, a odłożenie także
liczbę prób, którą odczytało, więc dwa przebiegi na jednym wierszu dają jedno
podpięcie i jeden wynik. Wiersze są zachowywane; tabela nie przechowuje
organizacji, numeru ani kwoty.

### Podpięte dokumenty i ich właściciele

Powiązanie przechowuje dokument przez wartość i zapamiętuje jego organizację,
odczytaną od właściciela raz, w chwili podpięcia; klucz obcy z `project_links`
do organizacji projektu nie pozwala usunąć tej organizacji, dopóki dokument jest
podpięty. Dokumenty są odczytywane przez opublikowane porty ich właścicieli —
`orderReadPort` (zależność wiążąca), `quoteRequestReadPort` i
`opportunityReadPort` (oba `degrades-without`) — zawsze w zasięgu wywołującego,
a obecność wyłączalnego właściciela jest ustalana, zanim zapyta się jego port.

### Pola niestandardowe

*Projekt* to typ rekordu `project` modułu `custom_fields`
(`SUPPORTED_ENTITIES.project`: właściciel `projects`, należy do organizacji,
filtr listy, bez celów przenoszenia); jego wartości to kolumna
`custom_field_values` tabeli `projects`. Moduł sprawdza i scala zestaw wartości
przez `customFieldValueService.validateAndMerge` przed poleceniem, które go
zapisuje, a wartości projektu zwraca przez `project()`, który pomija wartość
pola usuniętego; filtr listy to warunek na identyfikatorach z
`customFieldListFilterPort`, przecięty ze zbiorem widocznych projektów.
`custom_fields` to zależność wiążąca i nie można go wyłączyć. Wpis dziennika
zdarzeń wymienia pola niestandardowe zmienione przez zapis
(`changedCustomFields`), nigdy ich wartości; wartości przed zmianą i po niej to
wiersz `project_value_changes`, na który wpis wskazuje (`valueChangeId`),
zapisany w tym samym poleceniu. `GET /projects/:id/history` zwraca wartości w
miejsce nazw, jedne i drugie tylko czytelnikowi z uprawnieniem
`custom_fields:read`.

### Analityka

Każdy wskaźnik to jedno zapytanie SQL z grupowaniem na `projects` — a dla czasu
na etapie i etapu utraty także na `project_stage_entries`, których wiersze
zachowują nazwy etapów takie, jakie były — z predykatem `ProjectAccess` dla
czytelnika; czytelnik bez dostępu do żadnej organizacji dostaje puste wskaźniki
i żadne zapytanie nie jest wykonywane. Nic nie jest czytane projekt po
projekcie: nazwisko kierownika projektu i karta najcenniejszego projektu są
czytane potem, dla kilku wierszy, które zwróciło zapytanie. Usługa to
`services/analytics-service.ts`, zakres i proporcje — `domain/analytics-range.ts`.

### Panele na ekranie projektu

Strefa panelu administracyjnego `project.detail.after` jest osadzona raz, na
końcu ekranu projektu, pod jego zakładkami, i przekazuje wkładowi
`{ projectId }`. Moduł dodaje panel, deklarując
`zoneComponent('project.detail.after', …)` we własnych wkładach do panelu
administracyjnego; każdy wkład jest osobną kartą.

Strefa panelu administracyjnego `project.detail.sidebar` jest osadzona raz, w
karcie panelu bocznego obok zakładek, i przekazuje wkładowi ten sam
`{ projectId }`. Każdy wkład jest sekcją tej jednej karty. Panel boczny jest
rysowany tylko wtedy, gdy coś go wypełnia.

Ten moduł nie wymienia żadnego wkładu i żadnego nie importuje. Gdy nikt nic nie
wnosi — nie ma takiego modułu, moduł jest wyłączony albo osoba nie ma
uprawnienia wymaganego przez panel — obie strefy nie renderują niczego, a ekran
jest dokładnie taki jak bez nich.

Inne moduły mogą dodawać karty do projektu, przed kartą **Historia zmian**, przez
strefę zakładek rekordu `project.detail.tabs`, która przekazuje wkładowi ten sam
`{ projectId }`. Każdy zapis dodanej karty działa od razu, a otwarta karta
jest częścią adresu (`?tab=`). Jak to zrobić, wyjaśnia przewodnik *Zakładki rekordów w panelu* w części Architektura tej dokumentacji.

### Odczyt projektów z innego modułu

`projectReadPort` (`ProjectReadPort` z `@endora-commerce/contracts`) to jedyne
wejście, przez które inny moduł, moduł nakładkowy lub wdrożenie odczytuje
projekty. Jest bramkowany: rozwiązanie go przy wyłączonym module Projekty
zgłasza błąd, a wywołanie odpowiada `503` `MODULE_DISABLED` — rozwiązuj go
przez `lazyPort` i deklaruj krawędź jako `degrades-without` ze zdaniem
`whenAbsent`.

| Metoda | Co zwraca |
| --- | --- |
| `findById(id)` | Projekt jako `ProjectRecord` — `id`, `number`, `title`, `state`, `currentStageId`, `currentStageName`, `organizationIds`, `valueAmount`, `valueCurrency`, `templateId`, `closedAt`, `createdAt`, `customFieldValues`, `version`, `configurationVersion` — albo `null`. |
| `findByRecord(kind, id)` | Projekt, do którego podpięto `order`, `quote_request` lub `opportunity`, jako `ProjectRecord`, albo `null`. |
| `findByIds(ids)` | Projekty o podanych `ids`, w dowolnej kolejności; identyfikator projektu, którego wywołujący nie może zobaczyć albo który nie istnieje, jest pomijany. |
| `search({ q, limit })` | Projekty, których numer lub tytuł zawiera `q`, od najnowszych, najwyżej `limit` (nie więcej niż 20). |
| `listNotes({ organizationId?, authorAdminUserId?, createdFrom?, createdBefore?, cursor?, limit })` | Notatki zapisane przy projektach, od najstarszej, jako `{ items, nextCursor }`, najwyżej `limit` (nie więcej niż 100) na stronę. Każdy element to `ProjectNoteRecord` — `id`, `projectId`, `organizationIds`, `author` (`id`, `name`), `body`, `createdAt`, `editedAt`. |
| `previewMerge(survivorId, { loserId })` | Co zrobiłoby scalenie `loserId` z `survivorId`: każda odmowa, co przeniósłby każdy moduł i różniące się wartości. Niczego nie zapisuje. Wywołujący musi widzieć oba projekty, inaczej odpowiedź to `404` `PROJECT_NOT_FOUND`. |
| `resolveMerged(id)` | Identyfikator projektu, z którym scalono `id`, albo samo `id` — o to pyta kod wyświetlający `[[project:<id>]]`, zanim odczyta projekt. |
| `getMerge(mergeId)` | Jedno scalanie projektów z jego krokami albo `null` — także gdy wywołujący nie widzi obu projektów. |

Scalony (zarchiwizowany) projekt zwraca tylko `findById`, z ustawionymi
`mergedIntoProjectId`, `mergedAt` i `mergeId`; pozostałe metody go pomijają.

Wszystkie metody odpowiadają w imieniu wywołującego, przez `ProjectAccess` w jego
własnym kontekście dzierżawy: projekt, który nie istnieje, projekt poza
zasięgiem wywołującego i projekt, którego nie może on zobaczyć, to ten sam
`null` — albo zostają pominięte. Odpowiedź jest zwykłym obiektem, nigdy encją.

`customFieldValues` to wartości pól własnych projektu w postaci zapisanej,
wszystkie pola — także te, które panel administracyjny ukrywa albo pokazuje
tylko do odczytu, bo odbiorcą jest kod. `version` i `configurationVersion` to
dwa tokeny, które zapis przez `projectCommandPort` może odesłać jako
`expectedVersion`.

`listNotes` wypisuje wyłącznie notatki — nigdy wewnętrznych wiadomości ani
usuniętych notatek — i tylko przy projektach, które wywołujący może zobaczyć.
Każdy filtr jest opcjonalny, a filtry się łączą: organizacja, autor i czas
utworzenia od `createdFrom` (włącznie) do `createdBefore` (bez tej chwili).
**Notatki organizacji to notatki każdego projektu do niej podpiętego**,
niezależnie od tego, do jakich innych organizacji projekt jest podpięty;
projekt wewnętrzny, niepodpięty do żadnej, nigdy nie zostanie wybrany przez
organizację. Następną stronę pobierasz, przekazując `nextCursor` strony jako
`cursor`; na ostatniej stronie jest `null`. Kursor, którego port nie wydał,
albo niepoprawna data kończą się odmową `422 VALIDATION_FAILED`.

`./backend` eksportuje też **`nextProjectNumber(em)`** — wejście modułu do jego
sekwencji numerów: kolejny numer `PRJ-…` dla kodu, który zapisuje projekty bez
polecenia (Command), na przykład dla kompozycji demo; jeden format i jedna
sekwencja, niezależnie od tego, kto tworzy projekt.

### Scalanie projektów

`projects` jest **gospodarzem** typu rekordu `project` w platformowym
mechanizmie scalania (`specs/192-organization-merge/`, ten sam mechanizm co
przy scalaniu organizacji). Manifest deklaruje `merge.hosts: [{ type: 'project' }]`;
platforma wykonuje fazy `structure` → `records` → `finalize`.

| Trasa | Uprawnienie | Co robi |
| --- | --- | --- |
| `POST /api/v1/admin/projects/:id/merge-preview` `{ loserId }` | `projects:merge` | Podgląd; `:id` to projekt, który zostaje. |
| `POST /api/v1/admin/projects/:id/merges` `{ loserId, fieldChoices?, customFieldChoices?, acknowledgeIrreversible: true, acknowledgedOrganizationIds? }` | `projects:merge` | Rozpoczyna scalanie; `202` ze scalaniem. Bez potwierdzenia `422` `RECORD_MERGE_ACKNOWLEDGEMENT_REQUIRED`. Każda organizacja z `organizationsGainingAccess` w podglądzie musi być w `acknowledgedOrganizationIds`, w stanie z chwili startu, inaczej `422` `PROJECT_MERGE_ORGANIZATION_ACCESS_UNCONFIRMED` z `details.organizationIds`. |
| `GET /api/v1/admin/project-merges[?state=&projectId=]` | `projects:merge` | Scalenia, których oba projekty wywołujący widzi. |
| `GET /api/v1/admin/project-merges/:mergeId` | `projects:read` | Jedno scalanie z krokami. |
| `POST /api/v1/admin/project-merges/:mergeId/resume` / `cancel` `{ expectedVersion }` | `projects:merge` | Wznawia scalanie wymagające uwagi; anuluje scalanie, zanim jakikolwiek rekord został przeniesiony. |

Każda trasa wymaga też, aby wywołujący widział oba projekty i miał
`projects:write`; projekt, którego nie widzi, daje `404` `PROJECT_NOT_FOUND`.
Zapis dotyczący zarchiwizowanego projektu daje `409` `PROJECT_MERGED` z
`details.survivorId`; zapis dotyczący projektu w trakcie scalania albo
przenoszący z niego rekord, na przykład zadanie, daje `409`
`RECORD_MERGE_IN_PROGRESS`. Projekt scalony wcześniej z duplikatem po
zakończeniu scalania wskazuje na projekt, który zostaje, więc wskaźnik nigdy nie
ma więcej niż jednego kroku.

Audytowane polecenia (Command), każde zapisywane przy projekcie, który
zostaje, z identyfikatorem scalania i nigdy z wartością:
`projects.project.merge.start` (z hookami — wdrożenie może zawetować
scalanie), `projects.project.merge.cancel`, `projects.project.merge.resume`,
`projects.project.merge.structure` (suma organizacji, członków i osób z
dostępem), `projects.project.merge_reassign` (powiązania, komentarze,
załączniki, odwołania, znaczniki przeczytania) i
`projects.project.merge.finalize` (wybrane wartości, wskaźnik archiwum i
zdarzenie). Dwa inne moduły przenoszą własne wiersze w fazie `records`, własnymi
poleceniami: `tasks` (`task.merge_move_context` — kontekst zadania, bez etapu,
oraz odwołania w zadaniach) i `crm` (`crm.opportunity_reference.merge_reassign`
— odwołania w tekstach szans sprzedaży).

`project.merged.v1` — `{ projectId, mergedProjectId, mergeId, mergedAt, source }`,
same identyfikatory — jest publikowane raz dla każdego zakończonego scalania i
dostępne jako typ zdarzenia webhooka. Projekt nie należy do jednej organizacji,
więc trafia do subskrypcji webhooków obejmujących całą platformę.

### Zapis projektów z innego modułu

Inny moduł, moduł nakładkowy albo proces integracji zapisuje projekt przez
**`projectCommandPort`** — port zapisu agregatu projektu, zadeklarowany jako
`ProjectCommandPort` w `@endora-commerce/contracts`. Nigdy nie zapisuje
samodzielnie tabel tego modułu. Rozwiązuj go przy każdym użyciu przez
`lazyPort<ProjectCommandPort>(ctx, 'projectCommandPort')` i zadeklaruj krawędź w
swoim manifeście: moduł `projects` można wyłączyć, więc albo wymień go w
`dependencies`, albo zadeklaruj wpis `nonBindingDependencies` rodzaju
`refuses-without`. Jest bramkowany jak port odczytu: przy wyłączonym module
Projekty rozwiązanie go zgłasza błąd, wywołanie odpowiada `503`
`MODULE_DISABLED` i nic nie zostaje zapisane. Nie przechwytuj tej odmowy, żeby
działać dalej.

Każda metoda uruchamia to samo polecenie, które uruchamia ścieżka panelu
administracyjnego dla tej samej operacji, przez tę samą usługę, więc ślad
audytu, hooki poleceń i wszystko, co następuje po zapisie, jest takie samo:

| Metoda | Akcja audytu | Co administrator robi tak samo |
| --- | --- | --- |
| `create(input, options?)` | `projects.project.create` | `POST /api/v1/admin/projects` |
| `update(id, { title?, description?, value?, startOn? }, options?)` | `projects.project.update` | `PATCH /api/v1/admin/projects/:id` (te cztery pola) |
| `setCustomFieldValues(id, merge, options?)` | `projects.project.custom_fields_update` | `PATCH /api/v1/admin/projects/:id` (`customFieldValues`) |
| `setOrganizations(id, { organizationIds }, options?)` | `projects.project.organization_add`, `.organization_remove` | `PUT /api/v1/admin/projects/:id/organizations` |
| `setMembers(id, { members }, options?)` | `projects.project.member_set` | `PUT /api/v1/admin/projects/:id/members` |
| `moveToStage(id, { toStageId }, options?)` | `projects.project.stage_move` | `POST /api/v1/admin/projects/:id/move` |
| `close(id, { outcome, lossReasonId?, comment? }, options?)` | `projects.project.close` | `POST /api/v1/admin/projects/:id/close` |
| `reopen(id, options?)` | `projects.project.reopen` | `POST /api/v1/admin/projects/:id/reopen` |
| `link(id, { kind, recordId }, options?)` | `projects.project.link_add` | `POST /api/v1/admin/projects/:id/links` |
| `unlink(id, linkId, options?)` | `projects.project.link_remove` | `DELETE /api/v1/admin/projects/:id/links/:linkId` |
| `addComment(id, { kind, body, customFieldValues? }, options?)` | `projects.project.note_add`, `.message_add` | `POST /api/v1/admin/projects/:id/comments` |
| `delete(id, options?)` | `projects.project.delete` | `DELETE /api/v1/admin/projects/:id` |

Większość metod zwraca projekt jako `ProjectRecord`, odczytany po zapisie.
`setOrganizations` zwraca `null`, gdy zmiana wyprowadziła projekt poza zasięg
samego wywołującego; `link` zwraca `{ linkId }`, a `addComment`
`{ commentId }`. Archiwizacja i przywracanie projektu nie są dostępne, bo moduł
nie ma takiej operacji. Widoczność projektu i wskazane osoby, jego etapy,
przebieg i zadania etapów, szablony, role, powody utraty i załączniki to
konfiguracja i też nie są dostępne.

**Żadne uprawnienie nie jest sprawdzane**: to wywołujący decyduje o dostępie, a
portu nigdy nie rozwiązuje się dla ścieżki dostępnej dla klienta. **Aktorem jest
aktor z bieżącego kontekstu**, nigdy argument. Proces wywołuje port w
`withSystemScope(reason)`: widzi wtedy każdy projekt, a każdy wpis zapisuje
aktora `system`. W `withSystemScopeActingFor(adminUserId, reason)` działa jako
ten administrator i widzi tylko to, co on może zobaczyć. `create` i
`addComment` zapisują w wierszu administratora (kto utworzył projekt, kto
napisał komentarz), więc gdy za wywołaniem nie stoi żaden administrator, kończą
się odmową `403` `FORBIDDEN`, zanim cokolwiek zostanie odczytane. Uruchamiaj je
w `withSystemScopeActingFor`.

**To, co następuje po zapisie, następuje też po wywołaniu portu**: zadania
etapu, do którego projekt wchodzi przez `create` albo `moveToStage` (gdy moduł
Zadania jest włączony), osoby nowo wspomniane w opisie albo komentarzu,
członkowie powiadamiani o wiadomości, zadania usuniętego projektu i zdarzenia
modułu. Zarejestrowani strażnicy etapów działają przy `moveToStage`, `close` i
`reopen`, a ich odmowa to `409` `PROJECT_GUARD_REFUSED`. Pozostałe odmowy mają
kody ścieżki panelu administracyjnego, a dane spoza jej ograniczeń kończą się
odmową `422` `VALIDATION_FAILED`.

**`setCustomFieldValues`** przyjmuje funkcję zwrotną operującą na zapisanych
wartościach. Moduł uruchamia ją pod blokadą projektu, między własnym odczytem a
własnym zapisem, i niczego nie waliduje: wywołaj w niej
`CustomFieldValuePort.validateAndMerge('project', current, patch)`. Funkcja,
która niczego nie zmienia, niczego nie zapisuje ani nie rejestruje. Edycja w
panelu administracyjnym uruchamia tę samą akcję audytu, więc hook polecenia,
który musi widzieć każdą zmianę wartości, rejestruje się raz.

**Opcje**, ostatni argument każdej metody:

- `source` — kod nazywający twoją integrację (`^[a-z][a-z0-9_.-]{0,63}$`),
  zapisywany w polu `callerSource` każdego wpisu audytu, obok aktora. Każda inna wartość kończy się
  odmową `422` `VALIDATION_FAILED`, zanim cokolwiek zostanie odczytane.
- `expectedVersion` — odczytany token: `version` rekordu w `update`,
  `setCustomFieldValues`, `moveToStage`, `close` i `reopen`, a
  `configurationVersion` w `setOrganizations` i `setMembers`. Nieaktualny kończy
  się odmową `409` `PROJECT_CHANGED`, tym samym kodem, który zwracają ścieżki
  panelu administracyjnego. Bez niego zapis jest trzymany wersji, którą metoda
  sama odczytuje. `link`, `unlink`, `addComment` i `delete` go ignorują.
- `extensions` — dane wejściowe dla hooków poleceń na danej akcji, według
  identyfikatora modułu hooka. Klucz, do którego nie zgłasza się żaden obecny
  moduł hooka, kończy się odmową `422` `COMMAND_EXTENSION_UNCLAIMED`, zanim
  cokolwiek zostanie zapisane, więc każdy klucz jest odrzucany w `setMembers`,
  `link`, `unlink`, `addComment` i `delete`, których akcje nie są dostępne dla
  hooków.

Wywołanie to osobna transakcja. Wywołuj port po zatwierdzeniu własnej
transakcji, nigdy wewnątrz niej; żeby zapisać coś atomowo z zapisem projektu,
użyj zamiast tego hooka polecenia `beforeCommit`.

**Przykład: inwestor projektu.** Wdrożenie przechowuje inwestora każdego
projektu we własnej tabeli, z kluczem projektu, i musi uczynić inwestora
powiązanym płatnikiem organizacji projektu. Nie potrzebuje do tego żadnej
zmiany w tym module. O zmianach dowiaduje się z akcji dostępnych dla hooków
opisanych wyżej: `organization_add` i `organization_remove` wskazują każdą
organizację. Odczytuje `organizationIds` projektu przez `projectReadPort` i
dla każdej wywołuje `relatedPayerWritePort.addPayer`. Jeśli inwestor jest
zamiast tego polem własnym, wdrożenie odczytuje go z `customFieldValues`
rekordu i zapisuje przez `projectCommandPort.setCustomFieldValues`.

### Jedna ścieżka odczytu

Każda tabela należąca do projektu jest sklasyfikowana jako **rule-scoped**:
żaden filtr ORM jej nie zawęża, a moduł sam egzekwuje obie reguły z sekcji *Kto
widzi projekt*, w jednym miejscu — w usłudze `ProjectAccess`. Każda lista,
liczba i odczyt po identyfikatorze w module albo zawiera jej predykat SQL, albo
zaczyna od projektu, który ona zwróciła, a własny test modułu odrzuca odczyt
tabeli projektu w każdym innym miejscu. Kod dodawany do tego modułu odczytuje
projekty przez nią.

## Po scaleniu organizacji {#when-organizations-are-merged}

Projekty, w których uczestniczy duplikat, wymieniają w zamian organizację, która zostaje, bez
powtórzeń, a powiązania z zamówieniami, zapytaniami ofertowymi i szansami sprzedaży duplikatu
przechodzą razem z nią. Gdy organizacja, która zostaje, nie ma w takim projekcie roli, przejmuje
rolę duplikatu; rolę, którą ma, zachowuje. Rola uzyskana w ten sposób trafia do historii zmian
projektu. Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu
Organizacje.
