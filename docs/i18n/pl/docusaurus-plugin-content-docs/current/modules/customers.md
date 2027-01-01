---
title: Klienci
description: Cykl życia klienta na bazie `customer_accounts` — organizacje firmowe i osobiste, przypisanie handlowca i obsługa klientów w panelu administracyjnym
---

# Klienci (`customers`)

Logika biznesowa cyklu życia klienta, zbudowana na module danych `customer_accounts`. **Każdy klient
należy do organizacji** — firmowej w przypadku B2B albo jednoosobowej *organizacji osobistej* w
przypadku osoby fizycznej — a `customer_accounts.organization_id` ma ograniczenie `NOT NULL`.
„Samodzielny” oznacza w tym dokumencie *poza organizacją firmową*, a nigdy *bez organizacji*: taki
klient jest osobnym tenantem, a funkcje związane z organizacją, które oferuje firma (zaproszenia,
limit kredytowy, przypisanie handlowca), po prostu w jego przypadku nie występują,
zamiast być wyłączane jako przypadek szczególny.

## Możliwości

**Storefront (samoobsługa)**

- Samodzielna rejestracja, dostępna zależnie od ustawienia
  `customers.allow_registration_without_organization` w danym kanale sprzedaży: obowiązuje wartość
  ustawiona dla kanału, do którego należy żądanie, a w jej braku wartość dla wszystkich kanałów. Po
  udanej rejestracji konto i jego organizacja osobista są zapisywane w jednej transakcji, a nowe
  konto jest automatycznie logowane. Gdy
  ustawienie jest wyłączone, strona `/register-customer` w sklepie zamiast formularza pokazuje
  komunikat z linkiem do rejestracji organizacji, więc odwiedzający nie wypełnia formularza, który
  zostałby odrzucony. Nowe konto jest proszone o zweryfikowanie adresu e-mail; do tego czasu może
  zamawiać i korzystać z konta (zob. *Weryfikacja adresu e-mail klienta* w module `organizations`).
- Pierwsze logowanie przez zewnętrznego dostawcę tożsamości (np. Google) zakłada konto według tego
  samego ustawienia, odczytanego dla kanału sprzedaży, w którym logowanie rozpoczęto. Gdy w tym
  kanale ustawienie jest wyłączone, konto nie powstaje, a odwiedzający wraca na stronę logowania z
  prośbą o wcześniejsze założenie konta.
- Jedna książka adresowa dla każdego klienta: książka jego organizacji. Klient indywidualny widzi ją
  jako *Moje adresy* (`/addresses`), członek firmy jako *Adresy organizacji*
  (`/organization/addresses`). Kasa proponuje adresy z tej samej książki i do niej zapisuje nowe.
  Obsługuje ją moduł `organizations` na bazie `addresses`, nie ten moduł, więc działa także wtedy,
  gdy ten moduł jest wyłączony.
- Domyślna metoda płatności i metoda dostawy. Adresy domyślne są odczytywane z książki organizacji,
  w której się je ustawia.
- Zmiana hasła; historia własnych zamówień i zapytań ofertowych tylko do odczytu.
- **Język wiadomości e-mail.** Strona konta (`/account`) pokazuje, pod
  *Weryfikacją dwuetapową*, język, w którym piszemy e-maile do klienta — jako
  listę języków sklepu nazwanych we własnym języku, z przyciskiem *Zapisz*.
  Konto samo zapisuje język przy utworzeniu oraz, jeśli jeszcze go nie ma, przy
  następnym logowaniu (zob. `customer_accounts`); tutaj klient go zmienia i tylko
  to go zastępuje. Język, którego sklep nie oferuje, jest odrzucany
  (`422 PREFERRED_LANGUAGE_NOT_OFFERED`). Jeśli zapisanego języka sklep już nie
  oferuje, strona o tym informuje i wstępnie wybiera język, w którym wysyłamy
  e-maile. W sklepie z jednym językiem, a także gdy ten moduł jest wyłączony,
  wiersz tylko podaje język i nie oferuje wyboru.

**Panel administracyjny (nadzór)**

- Lista klientów (wyszukiwanie oraz filtry statusu, organizacji i grupy) i widok szczegółów z datą
  utworzenia, grupą klientów, organizacją, stanem blokady, ostatnim logowaniem i **językiem
  wiadomości e-mail** klienta — tylko do odczytu, nazwanym w języku panelu z kodem obok (na przykład
  *Angielski (USA)* `en-US`), a gdy konto go nie ma: *Nie ustawiono — używany jest domyślny język
  sklepu*. Widzą go pracownicy z `customers:read`; zmienić go może tylko klient.
- Blokowanie i odblokowanie oraz usunięcie miękkie i przywrócenie, z uprawnieniami zależnymi od roli:
  administrator platformy może działać na każdym kliencie; poza nim uprawniony jest handlowiec
  przypisany do organizacji klienta. Organizacja osobista nigdy nie ma przypisanego handlowca, więc
  reguła dla nieprzypisanych organizacji sprawia, że samodzielnym klientem może zająć się dowolny
  handlowiec — na liście klientów, na ekranie klienta i przy każdym odczycie objętym izolacją, a nie
  tylko przy tych akcjach, bo reguła zasięgu jest jedna na wszystkich ekranach (zgłoszenie #305). Zabezpieczenie odmawia zablokowania, usunięcia lub odłączenia ostatniego aktywnego
  członka z rolą Administrator organizacji firmowej (`409 ORG_OWNER_DEPLETION`);
  zablokowani administratorzy się nie liczą. Nie dotyczy
  organizacji osobistej, której jedyny członek ma rolę Administrator: zablokowanie lub usunięcie
  takiego klienta jest dozwolone. Jeśli w czasie, gdy akcja czeka na swoją kolej, organizacja lub
  rola tego klienta zostanie zmieniona w inny sposób, akcja jest odrzucana z `409
  VERSION_CONFLICT`: odśwież dane klienta i spróbuj ponownie.
- Logowanie jako klient; audytowane jako `impersonation.start` / `impersonation.end`. Odpowiedź
  podaje `organizationRole` klienta, a logowanie jako klient działa dokładnie z jego uprawnieniami
  w organizacji. Na ekranie klienta *Zaloguj jako klient* najpierw pyta o opcjonalny powód (na
  przykład numer zgłoszenia), zapisywany przy sesji, a nie w dzienniku audytu. Po rozpoczęciu sesji
  wsparcia ekran podaje link do sklepu, w którym działasz jako klient w tej samej przeglądarce, oraz
  przycisk *Zakończ sesję wsparcia*; sesję kończy też pasek w sklepie. Link otwiera sklep kanału
  sprzedaży, w którym rozpocząłeś sesję, także gdy sklep działa na innym hoście niż API. Loguje
  sklep raz, w ciągu dwóch minut; otwarty ponownie, gdy sklep ma sesję wsparcia dla tego klienta,
  otwiera konto. Przeglądarka bez tej sesji, także z sesją wsparcia innego klienta, wymaga ponownego
  rozpoczęcia. Dopóki ta sesja trwa, ekran
  nie proponuje kolejnego rozpoczęcia. Odmowa rozpoczęcia jest pokazywana w oknie dialogowym.
  Gdy moduł `product_visibility_rules` jest włączony, administrator, którego rola ma ograniczoną
  widoczność produktów, nie może go rozpocząć: *Zaloguj jako klient* zostaje w menu jako nieaktywne,
  z krótkim powodem w drugim wierszu, a `POST /api/v1/admin/customers/:id/impersonate` odpowiada
  `403 FORBIDDEN` z `details.reason: "product_visibility_restricted"` po sprawdzeniu
  `customers:impersonate` i przed sprawdzeniem lub wyszukaniem identyfikatora klienta, więc
  odpowiedź jest taka sama niezależnie od tego, czy klient istnieje. Gdy moduł jest nieobecny lub
  wyłączony, akcja działa jak dotąd. Zasadę opisuje strona *Reguły widoczności produktów*.
- Reset hasła z poziomu panelu (e-mail z linkiem do ustawienia hasła). Wiadomość to e-mail
  transakcyjny `customer_password_reset_by_admin`, który sklep edytuje w ekranie **Maile
  transakcyjne** jak każdy inny; powstaje dla kanału sprzedaży, w którym zarejestrowała się
  organizacja klienta, jeśli nadal jest z nim połączona, w przeciwnym razie dla jedynego
  aktywnego kanału, z którym jest połączona, a gdy nie ma żadnego lub ma kilka, dla domyślnego. Jest
  wysyłana w języku wiadomości e-mail klienta, o ile ten kanał go oferuje, a w przeciwnym razie w
  domyślnym języku kanału, a link otwiera stronę resetu w tym samym języku w sklepie tego kanału (ustawienie **Adres sklepu**, a bez niego
  `STOREFRONT_BASE_URL`). Nie można jej wyłączyć, bo to dzięki niej klient
  odzyskuje dostęp do konta.
- Walidacja NIP/VAT (VIES, port Białej listy).
- Przypisanie do organizacji i odłączenie od organizacji, które przenosi klienta do jego własnej
  organizacji osobistej, zamiast zostawiać go bez organizacji. Bezpośrednie przypisanie grupy
  klientów (zastępuje grupę organizacji przy wyznaczaniu cen i promocji).
- Zamówienia, zapytania ofertowe, koszyki (bieżące i porzucone) i zgody na e-maile, tylko do odczytu,
  na karcie **Aktywność** ekranu klienta.
- Widok „klienci online” oparty na ostatniej aktywności sesji.

**Jeden przycisk Zapisz na ekranie klienta.** Ekran klienta (`/customers/:id`) ma jeden przycisk
Zapisz w nagłówku (na wąskim ekranie zostaje pod ręką u dołu). Obejmuje **pola niestandardowe**
klienta i panele dodawane przez inne moduły, każdy, gdy jego moduł jest włączony: **domyślne
ustawienia zamówień** (Szybkie zamówienia) i nadpisanie **negocjacji cen** (Zapytania ofertowe).
Żadne z nich nie zapisuje się już samo. Gdy jest coś do zapisania, przycisk pokazuje „Zapisz 2
zmiany”.

- Najpierw wszystko jest sprawdzane; jeśli którakolwiek część zostanie odrzucona, nic nie jest
  zapisywane.
- Najpierw zapisywane są pola niestandardowe. Jeśli zostaną odrzucone, żaden panel nie jest
  zapisywany, a powód widać przy polu.
- Jeśli pola niestandardowe zostaną zapisane, a panel nie, podsumowanie pod nagłówkiem mówi, co
  zapisano, a czego nie („Zapisano: Klient. Nie zapisano: Domyślne ustawienia zamówień — *powód*”);
  kolejne Zapisz zapisuje tylko panel.
- Gdy zmiana negocjacji cen czeka na zapis, panel ukrywa wiersz „Obowiązuje: …”, który opisuje
  zapisaną wartość; wraca on po zapisaniu zmiany.
- Opuszczenie strony — link w inne miejsce panelu albo zamknięcie lub odświeżenie karty przeglądarki
  — z niezapisanymi zmianami wymaga potwierdzenia.

Zapisz widzi operator z `customers:manage` albo taki, który może zmienić któryś z paneli.

**Trzy zakładki.** Ekran to jedna karta z trzema zakładkami. **Profil** zawiera informacje o koncie z
polami **Organizacja** i **Grupa klientów**, adresy (tutaj tylko do odczytu, z linkiem do
organizacji, w której się je edytuje), panele dodawane przez inne moduły i pola
niestandardowe; **Aktywność** zawiera zamówienia, zapytania ofertowe, koszyki i zgody
na e-maile; **Historia** pokazuje, co zmieniono na koncie (zob. *Historia zmian* niżej). Link może otworzyć
od razu wybraną zakładkę (`/customers/:id?tab=activity`, `?tab=history`). Gdy coś na Profilu czeka na zapis, zakładka to
pokazuje, a przejście do innej zakładki zachowuje zmianę.

**Zgody na e-maile**, w *Aktywności*, to lista wszystkich zgód klienta na e-maile, także wycofanych, bo są
dowodem: kiedy zgoda została udzielona, przy składaniu zamówienia czy na koncie, dla którego sklepu
i w jakim języku, nadawca, dokładna treść, kiedy i jak została wycofana oraz kiedy wyszedł ostatni e-mail na jej
podstawie. Lista jest tylko do odczytu. Aby wycofać zgodę za klienta, zaloguj się jako klient i otwórz
*Zgody na e-maile* na jego koncie; nikt nie może udzielić zgody za niego. Zgoda, o którą prosi wyłączony moduł,
ma w nagłówku swój kod. *Niewycofana* nie znaczy, że e-maile teraz wychodzą: ustają, gdy pełna nazwa nadawcy
jest inna niż pokazana. Zgody na newsletter są w module *Newsletter*.

Dla autorów modułów: inne moduły mogą dodawać karty do tego ekranu, między **Profilem** a
**Aktywnością**, przez strefę zakładek rekordu `customer.detail.tabs`, która przekazuje wkładowi
`{ customerId, saveSession }`: dodana karta albo od razu zapisuje własne dane, albo dołącza do
jednego przycisku Zapisz ekranu. Ten moduł nie wymienia żadnego wkładu. Jak to zrobić, wyjaśnia przewodnik *Zakładki rekordów w panelu* w części Architektura tej dokumentacji.

### Historia zmian {#change-history}

Zakładka **Historia** pokazuje, co zrobiono z kontem, od najnowszych: czynność, kto ją wykonał i
kiedy. Historia sięga 499 wpisów wstecz; gdy są wcześniejsze, zakładka o tym mówi.

Dla **imienia**, **nazwiska** i **pól niestandardowych** pokazuje wartość przed zmianą i po niej,
niezależnie od tego, kto zmienił: operator, integracja czy klient. Inne zmiany są tylko nazwane, bez
wartości:

- adres e-mail: historia mówi, że się zmienił, a poprzedni adres nie jest w niej zapisany;
- organizacja, rola i język e-maili; historia nie podaje nazwy drugiej organizacji;
- przy blokadzie widać, czy zablokował sklep, czy organizacja klienta, i czy podano powód, ale nie
  sam powód;
- zmiana hasła, weryfikacja dwuetapowa i sesja wsparcia (logowanie jako klient) bez szczegółów,
  a więc bez powodu podanego przy sesji;
- pole niestandardowe typu *kreator stron*;
- zmiana zapisana przed 0.118.0 podaje nazwy zmienionych pól.

Tekst dłuższy niż 500 znaków jest zapisywany w skrócie, lista do 50 pozycji, a zakładka dodaje
*(skrócone)*. Utworzenie konta nie pokazuje wartości: są na stronie, dopóki ktoś ich nie zmieni.

Zakładka wymaga tego samego co strona: `customers:read` i klienta w zasięgu czytającego. Pola
niestandardowe wymagają też `custom_fields:read`; bez niego historia nie pokazuje ani ich wartości,
ani nazw. Gdy klient przejdzie do innej organizacji, operator, który nie ma dostępu do wszystkich
organizacji (przedstawiciel handlowy), widzi zmiany sprzed ostatniego przejścia bez wartości: tylko
pole, datę i autora. Operator bez tego ograniczenia widzi wartości.

**Co jest zapisywane i jak długo.** Wartości to dane osobowe: imię, nazwisko i pola niestandardowe.
Są wierszami tabeli `customer_account_value_changes`, która należy do modułu *Konta klientów* i którą
czyta tylko ta historia; nigdy nie trafiają do dziennika audytu platformy, jego eksportu ani do webhooków. Nie
mają własnego terminu: są przechowywane tak długo jak konto i **usuwane przy jego anonimizacji**, w tej
samej transakcji. Dodaj to do swojego rejestru czynności przetwarzania.

Akcje konta — blokada, reset hasła, reset weryfikacji dwuetapowej, logowanie jako klient i
usunięcie — są w menu **Więcej** w nagłówku, a usunięcie jest ostatnie i oddzielone. Przy
zablokowanym kliencie obok menu jest **Odblokuj**, a przy usuniętym zamiast menu jest **Przywróć**.
Te akcje, Organizacja i Grupa klientów nie są częścią zapisu: działają w chwili użycia — sekcja
konta ma etykietę **Działa od razu** — a wynik akcji jest podawany obok przycisków nagłówka.
Blokada, reset weryfikacji dwuetapowej i usunięcie najpierw proszą o potwierdzenie, podając klienta
i skutek akcji; odmowa jest pokazywana w oknie potwierdzenia.

## Usuwanie i anonimizacja

Usunięcie to miękkie wyłączenie konta: logowanie jest odrzucane, konto ukryte, sesje unieważnione, a
zamówienia, zapytania ofertowe i historia audytu zachowane. W konfigurowalnym okresie
(`customers.deletion_retention_days`, domyślnie 365 dni) uprawniona osoba może przywrócić konto. Po
jego upływie zadanie anonimizacji modułu *Konta klientów* nieodwracalnie usuwa dane osobowe i
przywrócenie nie jest już możliwe: od chwili upływu okresu przywrócenie kończy się odpowiedzią
`409 CUSTOMER_RESTORE_WINDOW_ELAPSED`, nawet jeśli zadanie nie dotarło jeszcze do tego konta. Konto
traci adres e-mail, imię i nazwisko, hasło oraz wszystkie wartości pól niestandardowych. W
przypadku klienta indywidualnego zadanie anonimizuje też jego organizację osobistą: czyści jej
nazwę, adres rejestrowy, nazwę prawną, adresy e-mail do potwierdzeń zamówień i wszystkie wartości
pól niestandardowych, a wszystkie jej zapisane adresy, także te, które klient wcześniej usunął,
są czyszczone (`-`, bez telefonu, kraj zostaje) i miękko usuwane (usunięty adres zachowuje datę
usunięcia), każdy z wpisem audytu `address.anonymized`. Dzieje się tak również wtedy, gdy
operator usunął już tę organizację. Złożone zamówienia zachowują swoje kopie adresów. Wpisy audytu
anonimizacji odnotowują, że dane usunięto, ale nie przechowują samych danych.

Okno usuwania pyta też, co jeszcze ma się zakończyć razem z kontem. Gdy moduł Newsletter jest włączony, a konto
ma aktywny lub oczekujący zapis, okno proponuje **Wypisz też z newslettera**, od razu zaznaczone; zobacz
dokumentację modułu Newsletter. Jeśli konto zostanie usunięte, a wypisanie się nie uda, okno zostaje otwarte,
mówi o tym i pozwala spróbować ponownie. Jeśli nie uda się wczytać samego pytania, okno o tym mówi i usuwa konto
dopiero po ponownym potwierdzeniu.

Gdy moduł Zwroty jest włączony, a klientowi należy się jeszcze zwrot pieniędzy, okno prosi też, żeby powiedzieć
klientowi, że numer rachunku bankowego podany do tego zwrotu przechowujemy do 30 dni po jego wypłacie. Sprawa, w
której nic nie jest należne, bo do zamówienia nie zarejestrowano płatności, nie zachowuje numeru. Reszta jego
danych w zwrotach znika przy anonimizacji konta; zobacz *Rachunek do zwrotu pieniędzy* w dokumentacji modułu
Zwroty. Tę informację widzą tylko operatorzy, którzy mogą przeglądać zwroty. Jeśli nie da się tego sprawdzić, okno o
tym mówi i nadal usuwa konto; jeśli potwierdzisz, zanim sprawdzenie się skończy, okno na nie czeka i mówi, co
znalazło, zanim potwierdzisz ponownie, tak jak przy newsletterze.

Moduł dodaje takie pytanie przez strefę panelu `customer.delete.choices`, która przekazuje mu
`{ customerId, saveSession }`. `saveSession` należy do samego okna: wybór zgłoszony przez `useSaveParticipant`
jest zapisywany po usunięciu, przez własną trasę modułu, a gdy usunięcie zostanie odrzucone, nie jest zapisywany
wcale. `DELETE /api/v1/admin/customers/:id` nic o tych wyborach nie wie, więc integracja, która go wywołuje,
usuwa konto i nie zmienia żadnego zapisu na newsletter.

Zgody klienta na e-maile są po anonimizacji przechowywane jako dowód, przez okres ustawiony w sklepie
(*Okres przechowywania danych*, domyślnie 6 lat) od końca roku, w którym się
skończyły lub ostatnio z nich korzystano. Gdy skonfigurowano klucz szyfrowania, dowód zawiera zaszyfrowany adres
e-mail klienta, więc to nadal dane osobowe: zob. *Zgody na e-maile* w module `customer_accounts`. Okno usuwania
mówi o tym przy kliencie, który wyraził jakąkolwiek zgodę, podając okres i to, czy adres jest przechowywany,
tak jak podaje je `customer_accounts`.

Usuwane są też uzasadnienia, które operatorzy zapisali o kliencie: powód zablokowania konta, a w
przypadku klienta indywidualnego także powody zablokowania i odrzucenia jego organizacji
osobistej. Organizacja firmowa zachowuje swoje powody. Sama blokada lub odrzucenie zostaje, więc
ekrany klienta nadal pokazują status i jego datę, ale bez powodu. Wpisy audytu anonimizacji
odnotowują jedynie, że powód istniał.

Wcześniejsza historia audytu dotycząca klienta również jest usuwana w miejscu. Obejmuje to wpis
samej blokady wraz z powodem, zmiany profilu i zmiany adresów. Dotyczy to wpisów o koncie, a w
przypadku klienta indywidualnego także o jego organizacji osobistej i adresach tej organizacji (w
tym tych, które klient wcześniej usunął). Każdy wpis
zachowuje akcję, wykonawców, czas i obiekt, a każde zapisane pole zachowuje swoją nazwę. Imiona i
nazwiska, adresy e-mail, adresy, dowolny tekst i każda wartość pola niestandardowego zmieniają się
w `[erased]`, co przeglądarka audytu pokazuje jako *Usunięto*. We wpisach, które klient zapisał
sam, usuwane są też adres IP i identyfikator przeglądarki (user agent). Wpisy o innych rekordach,
na przykład o zamówieniach klienta, zachowują stan, akcję, obiekt i czas, ale adres IP i
przeglądarka klienta są usuwane niezależnie od tego, jakiego rekordu dotyczy wpis. Obejmuje to
wpisy zapisane przed wersją 0.110.0, które nie wskazują klienta jako wykonawcy. Wpis zapisany
przez operatora zachowuje adres operatora. Każdy zanonimizowany klient
otrzymuje jeden wpis `audit.redacted`, zapisany przez system, zawierający wyłącznie liczby i
identyfikatory. Usuwanie zmienia wyłącznie wpisy audytu: zgody i oświadczenia o ich wycofaniu
pozostają we własnych magazynach. Samą regułę opisuje
dokumentacja modułu dziennika audytu, w sekcji *Usuwanie danych przy anonimizacji*. Historia jest usuwana przed
samym kontem, więc konto uznaje się za zanonimizowane dopiero wtedy, gdy jego historia też została
usunięta.

Gdy reguły usuwania się zmieniają, zadanie ponownie usuwa dane z historii kont zanonimizowanych
wcześniej, według obecnych reguł, w ograniczonych codziennych partiach, aż nie zostanie żadne takie
konto. Konto zapisuje, która wersja reguł ostatnio usunęła dane z jego historii. Ponownie usuwana
jest tylko historia: nic innego w koncie się nie zmienia, a zdarzenie anonimizacji nie jest
wysyłane drugi raz.

Zadanie usuwa też uzasadnienia, które operatorzy i osoby akceptujące podali, odrzucając koszyki tego
konta; każdy koszyk zachowuje swój status. Co jest usuwane, a co zostaje, opisuje moduł koszyków
(*Przechowywanie historii zmian*).

Zadanie czyści też zapis, który platforma prowadzi o każdym e-mailu wysłanym na adres tego konta.
W każdym takim zapisie usuwane są adres, temat, kontekst wiadomości (który może zawierać powód
odrzucenia) oraz treść błędu serwera pocztowego. Zapis zachowuje informację, który to był e-mail,
kiedy próbowano go wysłać i czy został wysłany, więc operator nadal może sprawdzić, czy wiadomość
wyszła. Każdy zmieniony zapis otrzymuje jeden wpis audytu `email_delivery.anonymized`, zapisany
przez system, bez żadnych innych danych. Adres jest porównywany bez względu na wielkość liter.
Zapisy e-maili wysłanych do konta zanonimizowanego przed tym wydaniem nie są objęte, bo adres
takiego konta jest już usunięty.

Zadanie uruchamia się raz dziennie w procesie workera, więc konto zostaje zanonimizowane najpóźniej
dzień po upływie okresu. **Działa także przy wyłączonym tym module:** należy do `customer_accounts`,
którego nie można wyłączyć. Razem z tym modułem przestaje działać usuwanie i przywracanie kont. Przebieg najpierw sprawdza, czy jakieś konto czeka na anonimizację albo czy
jakaś wcześniejsza anonimizacja pozostała do dokończenia; jeśli nie, nic nie robi i nie zapisuje
wpisu audytu. Gdy tego nie da się sprawdzić, przebieg i tak się odbywa. Dwa nakładające się przebiegi anonimizują konto
tylko raz.

Zadanie najpierw anonimizuje organizację osobistą i jej adresy, a konto na końcu. Jeśli przebieg
zostanie przerwany, konto zostanie podjęte ponownie w następnym przebiegu, który dokończy brakujące
kroki bez powtarzania wpisów audytu kroków już wykonanych. Konto, którego nie da się
zanonimizować, nie wstrzymuje pozostałych: przebieg anonimizuje resztę, a następnie zgłasza
identyfikatory kont, których nie udało się przetworzyć.

Tak samo jest, gdy zakres usuwanych danych się poszerza. Wszystko, co przebieg z wcześniejszej
wersji pozostawił na zanonimizowanym koncie lub w jego organizacji osobistej, na przykład wartości
pól niestandardowych, nazwę prawną, adresy e-mail do potwierdzeń zamówień albo powód zablokowania
lub odrzucenia, usuwa następny przebieg, niezależnie od obecnego ustawienia okresu przechowywania.
Ten przebieg zapisuje po jednym dodatkowym wpisie audytu dla każdego zmienionego rekordu, zachowuje
pierwotną datę anonimizacji i nie ogłasza anonimizacji ponownie, więc to, co inne moduły robią przy
anonimizacji, na przykład usuwanie zgłoszeń klienta przez moduł Formularze, nie jest wykonywane
drugi raz.

## Usunięcie osobistej książki adresowej

Moduł prowadził kiedyś drugą, *osobistą* książkę adresową (`customer_addresses`), a na żaden jej
adres nie dało się złożyć zamówienia. Została usunięta w dwóch wydaniach. Wydanie 1 (0.110.0) ją
wycofało: jej punkty końcowe odpowiadały `410 Gone`, a jednorazowe zadanie w tle przeniosło wiersze
klienta indywidualnego do książki jego organizacji osobistej i wyczyściło każdy inny wiersz. Wydanie 2
(0.118.0) usunęło tabelę i resztę kodu:

- Dawne punkty końcowe `GET` i `POST /api/v1/me/customer/addresses`,
  `PATCH` i `DELETE /api/v1/me/customer/addresses/:addressId`,
  `PUT /api/v1/me/customer/addresses/:addressId/default` oraz
  `POST /api/v1/admin/customers/:id/addresses` odpowiadają `404`, jak każda nieznana ścieżka. Kod
  błędu `CUSTOMER_ADDRESS_BOOK_RETIRED` zniknął.
- `PUT /api/v1/me/customer/defaults` przyjmuje tylko metodę płatności i metodę dostawy. Treść
  podająca `billingAddressId`, `shippingAddressId` lub jakiekolwiek inne pole dostaje odpowiedź
  `400 VALIDATION_FAILED` i niczego nie zmienia.
- Sekcja *Adresy* klienta w panelu administracyjnym pokazuje tylko książkę organizacji, a
  `GET /api/v1/admin/customers/:id/addresses` odpowiada `{ organization }`.
- Aktualizacja do 0.118.0 odmawia, dopóki w tabeli zostaje jakikolwiek żywy wiersz, także wiersz,
  którego zadanie nie przeniosło, i niczego nie zmienia. Podaje obie liczby oraz uwagę do
  aktualizacji *Personal address book removed (release 2 of 2)*, która mówi, jak je wyzerować.
- Przy każdym starcie procesu, który uruchamia workery, kolejka zadania
  (`customers.address-book-retirement`) jest usuwana z Redis razem z tym, co zostawił w niej proces
  wydania 1.

Wpisy audytu o wierszach tabeli (`customer_address.*`) zostają, a dziennik audytu nadal je pokazuje.
Zapisane w nich wartości to identyfikatory, kody, daty i flagi, nigdy adres.

## API publiczne

Trasy administracyjne są chronione przez `customers:read` (odczyt), `customers:manage` (zmiany) i
`customers:impersonate` (logowanie jako klient).

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `POST /api/v1/customers/register` | anonimowy | Samodzielna rejestracja (zależna od ustawienia) |
| `GET /api/v1/storefront/settings/customer-registration` | anonimowy | Czy samodzielna rejestracja jest dostępna (`allowRegistrationWithoutOrganization`) |
| `GET /api/v1/me/customer` | klient | Własny profil z `organizationRole`, faktycznymi uprawnieniami `permissions` i `preferredLanguage` (`null`, dopóki nieznany) |
| `PATCH /api/v1/me/customer/preferred-language` | klient | Treść `{ preferredLanguage }`: język wiadomości e-mail klienta. Język oferowany przez kanał sprzedaży żądania, dopasowany bez względu na wielkość liter i zapisany tak, jak zapisuje go kanał; odpowiedź `{ data: { preferredLanguage } }`. W przeciwnym razie `422 PREFERRED_LANGUAGE_NOT_OFFERED`. Audytowane jako `customer_account.set_preferred_language`, bez języka |
| `POST /api/v1/me/customer/change-password` | klient | Zmiana hasła. Odrzucana w sesji otwartej przez administratora w imieniu klienta (`403 IMPERSONATION_NOT_PERMITTED`), zanim zostanie sprawdzone bieżące hasło. Udana zmiana wylogowuje konto ze wszystkich pozostałych sesji (sesja, z której wysłano żądanie, zostaje), unieważnia niewykorzystane tokeny resetu hasła i wycofuje każde rozpoczęte, a niedokończone logowanie. |
| `GET /api/v1/me/customer/defaults` | klient | Domyślna metoda płatności i dostawy oraz adresy domyślne z książki organizacji |
| `PUT /api/v1/me/customer/defaults` | klient | Ustawienie domyślnej metody płatności i dostawy. Treść podająca jakiekolwiek inne pole, w tym `billingAddressId` lub `shippingAddressId`, dostaje odpowiedź `400 VALIDATION_FAILED` |
| `GET /api/v1/me/customer/orders` | klient | Własna historia zamówień |
| `GET /api/v1/me/customer/quote-requests` | klient | Własna historia zapytań ofertowych |
| `GET /api/v1/admin/customers` | administrator | Lista (ograniczona uprawnieniami). `customFieldFilters` — pola niestandardowe klienta oznaczone jako filtry listy, jako JSON, w kształcie przyjmowanym przez listy zamówień i projektów; pole, którego lista nie oferuje, daje `400 CUSTOM_FIELD_FILTER_UNAVAILABLE` z jego nazwą. Filtr zawęża to, do czego wywołujący ma dostęp, nigdy tego nie poszerza |
| `GET /api/v1/admin/customers/custom-field-filters` | administrator (`customers:read`) | `{ data: CustomFieldListFilterField[] }` — pola niestandardowe klienta oznaczone jako filtry listy |
| `GET /api/v1/admin/customers/:id` | administrator | Szczegóły. `?extensions=<moduleId>[,…]` dołącza jako `extensions` wartości, które te moduły przechowują dla klienta (pola dodawane przez moduły na stronie klienta, `specs/193-admin-form-extensions/`); moduł, który nie obsługuje klienta, jest pomijany. Bez parametru odpowiedź się nie zmienia |
| `POST /api/v1/admin/customers/:id/block` · `/unblock` | administrator | Blokowanie / odblokowanie |
| `DELETE /api/v1/admin/customers/:id` · `POST .../restore` | administrator | Usunięcie miękkie / przywrócenie |
| `POST /api/v1/admin/customers/:id/impersonate` | administrator | Rozpoczęcie logowania jako klient |
| `POST /api/v1/admin/customers/:id/password-reset` | administrator | E-mail z linkiem do ustawienia hasła |
| `POST/DELETE /api/v1/admin/customers/:id/organization` | administrator | Przypisanie do organizacji / odłączenie. Przypisanie klienta do organizacji osobistej innego klienta zwraca `422 ORGANIZATION_PERSONAL` (token `assign_member`) i niczego nie zapisuje; właściciela można przypisać z powrotem do jego własnej |
| `PUT /api/v1/admin/customers/:id/customer-group` | administrator | Ustawienie / usunięcie grupy klientów |
| `PATCH /api/v1/admin/customers/:id/custom-fields` | administrator | Scalenie wartości pól niestandardowych klienta (`customers:manage`); odrzucona wartość daje `422 CUSTOM_FIELD_VALUE_INVALID` i nic nie zapisuje. Klucz treści `extensions` niesie wartości pól dodawanych przez moduły na stronie klienta, według identyfikatora modułu, przekazywane do `customer.custom_fields.update`; klucz, którego nie przejmuje żaden obecny moduł, daje `422 COMMAND_EXTENSION_UNCLAIMED`. Gdy żadne pole klienta nie ma klucza `extensions`, wartość, która nie jest takim obiektem, daje `422 VALIDATION_FAILED`. Gdy pole klienta ma klucz `extensions` (utworzone przed zarezerwowaniem klucza), klucz oznacza to pole, a wysłane pod nim wartości modułów dają `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`. Przy żadnej odmowie nic nie jest zapisywane |
| `GET /api/v1/admin/customers/:id/addresses` | administrator | Tylko do odczytu: `{ organization }` — książka organizacji klienta |
| `POST /api/v1/admin/customers/:id/vat-validate` | administrator | Walidacja numeru NIP/VAT |
| `GET /api/v1/admin/customers/:id/orders` · `/quote-requests` · `/carts` | administrator | Panele historii tylko do odczytu |
| `GET /api/v1/admin/customers/:id/communication-consents` | administrator | Tylko do odczytu: zgody klienta na e-maile, także wycofane, oraz `proofKeeping`: przez ile lat ich dowód jest przechowywany po usunięciu i czy z adresem (`customers:read`) |
| `GET /api/v1/admin/customers/:id/history` | administrator (`customers:read`) | Historia zmian klienta, od najnowszych (`?limit&cursor`), z wartościami (zob. *Historia zmian*). `404` poza zasięgiem przedstawiciela handlowego, tak samo jak dla klienta, który nie istnieje |
| `GET /api/v1/admin/customers/online` | administrator | Klienci obecnie online |

## Ustawienia

| Kod | Typ | Wartość domyślna | Przeznaczenie |
| --- | --- | --- | --- |
| `customers.allow_registration_without_organization` | boolean | `false` | Włącza samodzielną rejestrację w danym kanale sprzedaży |
| `customers.presence_freshness_minutes` | number | `10` | Próg uznania klienta za „online” |

Okres, w którym można przywrócić usunięte konto, `customers.deletion_retention_days`, jest
ustawieniem modułu `customer_accounts`, w grupie *Usunięte konta klientów*. Można je odczytać i zmienić
także przy wyłączonym tym module.

## Schemat

- `20260611T140403_customer_accounts_lifecycle.ts` (należy do `customer_accounts`) — dodaje do `customer_accounts` kolumny `customer_group_id`,
  stan blokady (`blocked_at`, `block_reason`, `block_source`, `blocked_by_*`) oraz stan usunięcia i
  anonimizacji (`deletion_requested_by_admin_user_id`, `anonymized_at`).
- `20260611T140404_customers_customer_addresses_init.ts` — tabela `customer_addresses` (jeden adres domyślny dla każdej pary
  `(customer, kind)`), czyli osobista książka adresowa.
- `20261105T180317_customers_address_book_retirement.ts` — kolumny pochodzenia, które zapisywało zadanie wycofania
  (`merged_into_address_id`, `merged_at`, `merge_refusal`), oraz indeks wierszy, które zadanie miało jeszcze przetworzyć.
- `20261227T163343_customers_drop_customer_addresses.ts` — usuwa `customer_addresses`. Odmawia, niczego nie zmieniając,
  dopóki zostaje jakikolwiek żywy wiersz, i podaje, ilu zadanie jeszcze nie przetworzyło, a ilu nie przeniosło. Jego
  `down()` odtwarza pustą tabelę.

Od tej migracji moduł nie ma żadnej własnej tabeli.

Domyślne preferencje płatności i dostawy korzystają z istniejącej tabeli
`quick_order_default_preferences`; nowa tabela nie jest tworzona.

## Wyszukiwanie globalne

Wyszukiwanie globalne w panelu administracyjnym (paleta poleceń, ⌘K / Ctrl+K) znajduje klientów. Ten moduł udostępnia poniższe pola; to, które z nich są używane, wybiera się na ekranie konfiguracji wyszukiwania globalnego.

| Pole | Przeszukiwane domyślnie |
| --- | --- |
| E-mail | tak |
| Imię i nazwisko | tak |

Wynik pokazuje imię i nazwisko, e-mail, organizację oraz informację, czy konto jest zablokowane, a jego wybranie otwiera klienta. Konta usunięte i zanonimizowane nie są znajdowane. Klienci pojawiają się dla roli z uprawnieniem `customers:read`, a przedstawiciel handlowy widzi tych klientów, których pokazuje mu lista klientów.
