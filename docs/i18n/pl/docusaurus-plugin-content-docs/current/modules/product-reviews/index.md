---
title: Opinie o produktach
description: Oceny i teksty, które zalogowani klienci piszą o produktach — jak powstają, są weryfikowane, moderowane, publikowane, liczone i anonimizowane.
---

# Opinie o produktach

Moduł **Opinie o produktach** (`product_reviews`) przechowuje oceny i teksty, które klienci piszą
o produktach. Opinia dotyczy produktu, nigdy jego wariantu, i ma zapisany kanał sprzedaży oraz
język, w którym powstała. Opinie z poprzedniego sklepu można wczytać z pliku: zobacz
[Import i eksport opinii](./import.md).

## Włączanie i wyłączanie modułu {#switching-the-module}

W nowej instalacji moduł jest **wyłączony**. Przełącznik jest na ekranie **Moduły** panelu
administracyjnego (`/platform/modules`), a stoi za nim ustawienie `product_reviews.enabled`.

Wyłączenie modułu niczego nie usuwa: opinie, zgłoszenia i ustawienia zostają w bazie danych i są na
miejscu po ponownym włączeniu. Trwałe odinstalowanie modułu usuwa jego tabele z całą zawartością.

## Pisanie opinii {#writing-reviews}

Opinię może napisać tylko zalogowany klient; nie ma opinii anonimowych. Klient, organizacja, kanał
sprzedaży i język pochodzą z sesji i z żądania, nigdy z tego, co wysyła klient.

- Klient pisze **jedną opinię o produkcie**, niezależnie od kanału. Druga zostaje odrzucona ze
  wskazaniem pierwszej, którą może zmienić.
- Opinia ma ocenę od 1 do 5 i opcjonalnie tytuł (do 120 znaków) oraz tekst (do 5000 znaków). Oba są
  przechowywane i pokazywane jako zwykły tekst.
- Opinia jest pokazywana pod publiczną nazwą, domyślnie imieniem klienta i pierwszą literą nazwiska
  („Anna K.”). Klient może wybrać inną, do 60 znaków i bez `@`. Konto bez imienia i nazwiska nie
  dostaje żadnej propozycji. Klient, który usunie nazwę, nie ma żadnej, a jego opinia jest
  pokazywana jako *Anonimowy klient*.
- Klient może wykonać **30 zapisów w ciągu 24 godzin**: pisanie, zmiana i usunięcie liczą się
  razem. Ponad ten limit żądanie zostaje odrzucone z informacją, kiedy spróbować ponownie.
- Niezależnie od tego konto może wysłać najwyżej **60 żądań zapisu na godzinę**, licząc także
  odrzucone. Ponad ten limit żądanie dostaje odpowiedź `429 RATE_LIMITED`.
  Każdy proces API liczy osobno, więc faktyczny limit to 60 razy liczba procesów API.
- Zmiana opinii ponownie sprawdza zakup i ponownie przechodzi przez publikację, więc zatwierdzona
  opinia może wrócić do oczekujących. Usuwa też oznaczenie *zmieniona przez sklep*. Klient może
  w każdej chwili usunąć swoją opinię.

Klient może zmienić lub usunąć opinię także w kanale, który nie zbiera już opinii.

Może to zrobić tylko sam klient. Administrator zalogowany w imieniu klienta może czytać jego opinie,
ale nie może ich pisać, zmieniać, usuwać ani [zgłaszać](#abuse-reports): opinia, tak jak zgłoszenie,
jest własnym zdaniem klienta.

### Moje opinie {#my-reviews}

Gdy moduł jest włączony, menu konta w sklepie ma pozycję **Moje opinie** (`/account/reviews`). Jest tam
lista opinii klienta ze wszystkich kanałów sprzedaży, od najnowszej. Przy każdej są:

- status: *Czeka na sklep*, *Opublikowana* albo *Nieopublikowana* z powodem wybranym przez
  administratora. Wewnętrzna notatka administratora nie jest pokazywana;
- odpowiedź sklepu i informacja, czy sklep zmienił opinię;
- **Edytuj** i **Usuń**. Usunięcie wymaga potwierdzenia i nie można go cofnąć.

Jeśli opinia zmieniła się w trakcie edycji, zapis zostaje odrzucony, a wpisany tekst zostaje
w formularzu. W sesji otwartej przez administratora w imieniu klienta lista nie ma przycisków
**Edytuj** i **Usuń**.

### Na stronie produktu {#writing-on-the-product-page}

W sekcji opinii na stronie produktu jest formularz nowej opinii. Zamiast niego niezalogowana osoba widzi
link do logowania, po którym wraca do produktu; klient, który napisał już opinię o tym produkcie, widzi
link do **Moich opinii**; a w kanale tylko dla zweryfikowanych kupujących klient bez kwalifikującego się
zamówienia widzi, dlaczego formularza nie ma. W sesji otwartej przez administratora w imieniu klienta
formularza nie ma.

## Zweryfikowany zakup {#verified-purchase}

Opinia ma oznaczenie **Zweryfikowany zakup**, gdy klient ma zamówienie produktu (lub jednego z jego
wariantów), które:

- może czytać — własne albo dowolne zamówienie swojej organizacji z uprawnieniem *przeglądanie
  zamówień organizacji*;
- zostało złożone przed napisaniem lub ostatnią zmianą opinii;
- jest opłacone albo objęte odroczonym terminem płatności;
- nie zostało anulowane, zwrócone w całości ani w całości zrefundowane.

Zamówienie oczekujące na płatność albo z nieudaną płatnością się nie liczy. Częściowy zwrot zachowuje
oznaczenie, podobnie jak reklamacja rozliczona pieniędzmi, w części albo w całości: ten klient kupił
produkt i go używał. Nie ma znaczenia, czy pieniądze wróciły przelewem, czy przez bramkę płatniczą.
Zamówienie zrefundowane w całości bez reklamacji się nie liczy.

:::note

**Płatność przy odbiorze:** takie zamówienie pozostaje nieopłacone, dopóki nie oznaczysz go jako opłacone
(*Status płatności* na stronie zamówienia). Do tego czasu opinia nie ma oznaczenia zweryfikowanego zakupu, a kupujący
nie dostanie [prośby o opinię](#when-requests-are-sent). Opinia napisana wcześniej dostaje oznaczenie po opłaceniu
zamówienia. Jeśli w terminie prośby zamówienie nadal jest nieopłacone, prośba zostaje zamknięta na stałe, nawet
jeśli później oznaczysz je jako opłacone.

Termin mija 7 dni po tym, jak zamówienie osiągnie wybrany status. Jeśli kurier rozlicza się z Tobą później, ustaw
**Dni do wysłania prośby** w **Ustawieniach** na dłuższy czas, do 90 dni. Dotyczy to wszystkich kanałów sprzedaży.

:::

Sklep sprawdza 20 najnowszych zamówień produktu, więc starsze, które by się kwalifikowało, nie zostanie
znalezione, jeśli 20 nowszych się nie kwalifikuje.

Zakup jest sprawdzany ponownie, a opinia może zyskać oznaczenie albo je stracić:

- **Gdy klient zmienia opinię.**
- **Gdy coś dzieje się z zamówieniem**, zwykle w ciągu minuty. Anulowanie zamówienia, nieudana
  płatność, refundacja lub rozliczony zwrot mogą odebrać oznaczenie, chyba że kwalifikuje się inne
  zamówienie klienta. Płatność daje oznaczenie opiniom napisanym po złożeniu tego zamówienia.
  Rozliczona reklamacja przywraca je, gdy odebrała je refundacja.
- **Raz dziennie**, na wypadek pominiętego zdarzenia: do 5000 opinii z oznaczeniem niesprawdzanych od
  30 dni i do 5000 opinii bez oznaczenia napisanych w ostatnich 90 dniach.

Klient, którego konto zostało usunięte lub zablokowane, traci oznaczenie przy najbliższym sprawdzeniu.
Sama opinia zostaje, z tym samym statusem, i nie jest ponownie moderowana.

**Klient, który przechodzi do innej organizacji**, zachowuje oznaczenie, dopóki zamówienie, na którym
się ono opiera, się kwalifikuje, choć może już nie móc otworzyć tego zamówienia. Gdy przestanie się
kwalifikować, sklep nie szuka innego w poprzedniej organizacji. Tak samo traktowane jest zamówienie
spółki zależnej, które klient widzi dzięki wspólnemu widokowi spółek zależnych: może dać oznaczenie, gdy klient pisze
lub zmienia opinię, ale nie później, gdy wpłynie płatność.

**Bez modułu Zwroty** nic nie liczy się jako zwrócone, gdy klient pisze lub zmienia opinię. Późniejsze
sprawdzenie nie daje wtedy nowego oznaczenia, a odbiera je tylko wtedy, gdy zamówienie jest anulowane
lub nieopłacone albo konto jest usunięte lub zablokowane. Gdy moduł wróci, opinie są sprawdzane
w pełni.

## Publikacja {#publishing}

Nowa lub zmieniona opinia jest publikowana od razu albo czeka na sklep (status *oczekująca*). Decyduje
o tym ustawienie **Publikacja nowych opinii**, osobno dla każdego kanału sprzedaży:

| Wartość | Opinia jest publikowana od razu, gdy |
| --- | --- |
| Każda opinia czeka na sklep (domyślnie) | nigdy |
| Publikuj od razu zweryfikowane zakupy | ma oznaczenie *Zweryfikowany zakup* |
| Publikuj od razu każdą opinię | zawsze |

Niezależnie od ustawienia opinia czeka, gdy jej tytuł, tekst lub publiczna nazwa zawiera link
(`http://`, `https://` lub `www.`) albo jedno ze **Słów wstrzymujących opinię**. Słowa są dopasowywane
jako całe wyrazy, bez względu na wielkość liter i polskie znaki; wyrażenie pasuje, gdy jego wyrazy
występują po kolei. Nic nie jest odrzucane automatycznie, a **ocena nie ma wpływu** na żadną z tych
decyzji.

Czekająca opinia zostaje opublikowana, gdy administrator ją zatwierdzi ([Moderacja](#moderation)).

Żeby zmienić ustawienie, otwórz **Ustawienia**, wybierz kanał sprzedaży w polu **Edycja dla** i ustaw
**Publikacja nowych opinii** w grupie **Opinie o produktach**.

## Moderacja {#moderation}

:::warning

Odrzucanie, ukrywanie lub redagowanie opinii **dlatego, że są negatywne**, jest nieuczciwą praktyką
rynkową wprowadzającą w błąd w rozumieniu unijnych przepisów o ochronie konsumentów wdrożonych do
polskiego prawa, a Urząd Ochrony Konkurencji i Konsumentów (UOKiK) może się nią zająć. Moderuj opinię
ze względu na to, co zawiera — spam, obraźliwe słowa, dane osobowe, tekst o czymś innym niż produkt —
nigdy ze względu na jej ocenę ani na krytykę produktu czy sklepu.

:::

Administrator z uprawnieniem **Moderowanie opinii o produktach** może:

- **zatwierdzić** opinię, co ją publikuje. Zatwierdzenie zatwierdzonej opinii niczego nie zmienia;
- **odrzucić** opinię, z jednym z powodów poniżej i opcjonalną notatką wewnętrzną do 1000 znaków,
  wymaganą przy powodzie *Inny*. Odrzucenie zamyka otwarte zgłoszenia nadużyć dotyczące opinii.
  Odrzuconą opinię można znów zatwierdzić, a zatwierdzoną odrzucić;
- **zatwierdzić lub odrzucić naraz do 200 wybranych opinii**. Każda opinia jest rozstrzygana i zapisywana
  w dzienniku audytu osobno, a odpowiedź wymienia opinie, których nie udało się rozstrzygnąć, i powód.
  Nie ma działania, które rozstrzyga wszystkie opinie pasujące do filtra;
- **odpowiedzieć** publicznie na opinię w imieniu sklepu (do 2000 znaków, jedna odpowiedź na opinię),
  zmienić odpowiedź lub ją usunąć;
- **zamknąć zgłoszenia nadużyć** dotyczące opinii, zostawiając opinię bez zmian;
- **zredagować** opinię ([Redagowanie](#redaction));
- **usunąć** opinię. Usuniętej opinii nie można przywrócić.

| Powód odrzucenia | Kiedy go użyć |
| --- | --- |
| Spam | Reklama, powtarzane lub automatyczne teksty |
| Obraźliwa | Obelgi, mowa nienawiści, wulgaryzmy |
| Nie na temat | Tekst o czymś innym niż produkt |
| Dane osobowe | Tekst, który podaje lub pozwala rozpoznać czyjąś tożsamość |
| To nie jest opinia o produkcie | Pytanie, skarga na dostawę lub obsługę, wiadomość do sklepu |
| Inny | Cokolwiek innego; notatka wewnętrzna jest wymagana |

Żaden powód nie dotyczy oceny, a kolejki opinii czekających na moderację nie da się filtrować ani
sortować według oceny; pokazuje najpierw najstarsze. [Podsumowania administracyjne](#admin-api) liczą
oceny odrzuconych opinii obok ocen zatwierdzonych, więc odrzucanie niskich ocen staje się widoczne.

Każda zmiana sprawdza wersję opinii, którą administrator odczytał: gdy klient albo inny administrator
w międzyczasie zmienił opinię, zmiana zostaje odrzucona z `409 VERSION_CONFLICT` i trzeba ją wykonać
ponownie na opinii w obecnym stanie.

Notatka wewnętrzna nigdy nie jest pokazywana klientowi ani kupującym.

## Moderacja w panelu administracyjnym {#moderating-in-the-admin}

Moduł dodaje dwie pozycje w sekcji **Katalog** menu bocznego; obie można też znaleźć, wpisując
*opinie* w palecie poleceń (⌘K / Ctrl+K):

- **Opinie** (`/product-reviews`) — wszystkie opinie, w zakładkach *Oczekujące*, *Zatwierdzone*,
  *Odrzucone* i *Wszystkie*. Ekran otwiera się na zakładce *Oczekujące*, od najstarszej opinii, i podaje,
  jak dawno powstała najstarsza czekająca opinia. Powiadomienie w dzwonku o opiniach do moderacji
  otwiera ten ekran.
- **Zgłoszone opinie** (`/product-reviews/reported`) — opinie w każdym statusie z otwartym
  zgłoszeniem nadużycia, od najczęściej zgłaszanych.

Listy można przeszukiwać po tytule, tekście i nazwie publicznej oraz filtrować według kanału
sprzedaży, języka, weryfikacji, źródła i otwartych zgłoszeń. W części *Więcej filtrów* jest też filtr
według produktu, dla administratora z uprawnieniem **Wyświetlanie katalogu**. Na każdej zakładce poza *Oczekujące* można
też filtrować i sortować według oceny; *Oczekujące* nie oferuje ani jednego, ani drugiego, więc kolejki
nie da się przeglądać według oceny.

Kliknięcie opinii otwiera ją w panelu bocznym: ocena, tekst, produkt, kanał sprzedaży i język, nazwa
publiczna, konto klienta (gdy administrator ma uprawnienie **Wyświetlanie klientów**), weryfikacja
zakupu, zmiana wprowadzona przez sklep, zgłoszenia nadużyć
policzone według powodu (nigdy kto je wysłał), notatka wewnętrzna i odpowiedź sklepu. Administrator z
uprawnieniem **Moderowanie opinii o produktach** zatwierdza, odrzuca, odpowiada, redaguje, zamyka
zgłoszenia i usuwa właśnie tam. Każda z tych zmian zapisuje się od razu.

Zakup jest pokazany jako:

- **Zweryfikowany zakup**, z odnośnikiem do zamówienia, gdy administrator może je otworzyć;
- **Zakup zweryfikowany przez poprzedni sklep** — przy zaimportowanej opinii, którą poprzedni sklep
  zweryfikował;
- **Niepotwierdzony**, z datą ostatniego sprawdzenia — przy opinii napisanej w sklepie bez
  kwalifikującego się zamówienia;
- **Już niepotwierdzony**, z datą ostatniego sprawdzenia — gdy opinia miała oznaczenie i je straciła.
  Powód ani zamówienie nie są pokazywane. Jeśli autor później zmieni opinię, jest ona sprawdzana jak
  nowy tekst, więc pokazuje **Zweryfikowany zakup** albo **Niepotwierdzony**;
- **Bez weryfikacji** — przy zaimportowanej opinii.

**Decyzja o wielu opiniach naraz.** Zaznacz opinie na stronie i wybierz **Zatwierdź zaznaczone** albo
**Odrzuć zaznaczone**; odrzucenie wymaga jednego powodu dla wszystkich. Decyzja dotyczy tylko
zaznaczonych wierszy — nie ma polecenia, które rozstrzyga każdą opinię pasującą do filtrów. Oba
polecenia są niedostępne, gdy lista jest filtrowana lub sortowana według oceny, bo decydowanie o grupie
wybranej według oceny to praktyka, przed którą ostrzega [uwaga](#moderation). Po decyzji lista podaje,
ile opinii rozstrzygnięto, i przy każdej nierozstrzygniętej pokazuje powód.

**Gdy opinia zmieniła się w międzyczasie.** Każda decyzja wskazuje wersję opinii wczytaną przez listę
albo panel. Jeśli klient lub inny administrator zmienił opinię później, nie zostaje ona rozstrzygnięta:
ekran informuje, że opinia zmieniła się od wczytania, i wczytuje ją ponownie, żeby administrator ją
przeczytał przed decyzją.

**Zakładka Opinie.** Edytor produktu i karta klienta mają zakładkę **Opinie** dla administratorów z
uprawnieniem **Przeglądanie opinii o produktach**. Przy produkcie pokazuje ona dla każdego kanału
sprzedaży liczbę zatwierdzonych opinii, ich średnią, ile dało każdą ocenę, ile dało każdą ocenę wśród
odrzuconych, zweryfikowane i oczekujące — a pod spodem opinie o produkcie w każdym statusie. Przy
kliencie pokazuje opinie napisane z jego konta. Obie zakładki oferują te same działania co lista, a
każde zapisuje się od razu, niezależnie od przycisku **Zapisz** karty. Produkt bez opinii mówi to
wprost. Gdy moduł jest wyłączony, nie ma ani ekranów, ani zakładek, ani pozycji w palecie.

## Redagowanie {#redaction}

Administrator z uprawnieniem **Moderowanie opinii o produktach** może zastąpić tytuł, tekst lub
publiczną nazwę opinii, żeby usunąć dane osobowe (nazwisko, numer telefonu) albo obraźliwe słowa.
Redagowanie wymaga powodu — *Dane osobowe*, *Obraźliwa* albo *Inny* z notatką wewnętrzną — i działa
na każdej opinii, także bez autora. Sklep nigdy nie może zmienić oceny. Wyczyszczenie publicznej nazwy
zostawia opinię bez niej.

Redagowanie **usuwa dane i nie może zmieniać tego, co opinia mówi**. Nie skracaj krytyki, nie łagodź
skargi i nie usuwaj negatywnego zdania: to praktyka wprowadzająca w błąd, przed którą ostrzega sekcja
[Moderacja](#moderation).

Zastąpiony tekst **nie jest nigdzie przechowywany**: ani w opinii, ani w historii, ani w dzienniku
audytu, który zapisuje, kto redagował, kiedy, powód i które pola się zmieniły. Zredagowana opinia ma
oznaczenie *zmieniona przez sklep*. Gdy autor później zmieni opinię, oznaczenie znika.

## Zgłoszenia nadużyć {#abuse-reports}

Zalogowany klient może zgłosić opublikowaną opinię jako *Spam*, *Obraźliwa*, *Nie na temat*, *Dane
osobowe* lub *Inny powód*. Zgłoszenie:

- jest przyjmowane tylko dla opinii, którą klient widzi w kanale sprzedaży żądania: zatwierdzonej
  i dotyczącej produktu, który jest dla niego dostępny. Każda inna opinia jest traktowana jak
  nieistniejąca;
- jest zapisywane raz na klienta i opinię. Ponowne zgłoszenie tej samej opinii dostaje taką samą
  odpowiedź i niczego nie zmienia, także po zamknięciu pierwszego zgłoszenia przez sklep, dopóki to
  zgłoszenie jest [przechowywane](#retention);
- nie jest przyjmowane od autora opinii;
- **nie ukrywa opinii**. Opinia pozostaje opublikowana, dopóki administrator jej nie odrzuci. Odrzucenie
  zamyka jej otwarte zgłoszenia; samo zamknięcie zgłoszeń zostawia opinię bez zmian ([Moderacja](#moderation)).

Konto może wysłać najwyżej **60 zgłoszeń na godzinę**, wliczając odrzucone. Powyżej tej liczby żądanie
dostaje odpowiedź `429 RATE_LIMITED`. Każdy proces API liczy osobno.

Ekrany opinii pokazują, ile otwartych zgłoszeń ma opinia i z jakich powodów, ale nigdy, kto je wysłał.
Dziennik audytu zapisuje klienta, który to zrobił, tak jak przy wszystkim, co zapisują klienci.

## Powiadomienie o opiniach do moderacji {#pending-notification}

Gdy opinia zaczyna czekać na moderację, każdy administrator dostaje powiadomienie w dzwonku panelu
administracyjnego. Podaje ono produkt i kanał sprzedaży oraz kiedy powstała najstarsza czekająca
opinia; nigdy nie zawiera tekstu opinii. Jedna opinia daje najwyżej jedno powiadomienie dziennie,
niezależnie od tego, jak często autor ją zmienia. Powiadomienie otwiera ekran **Opinie**.

Powiadomienie wymaga modułu **Powiadomienia panelu**. Bez niego opinia jest zapisywana i czeka
jak zwykle, a nikt nie dostaje powiadomienia. Ustawienie **Powiadomienia o opiniach do moderacji**
wyłącza powiadomienie dla całej platformy.

## Uprawnienia {#permissions}

| Uprawnienie | Pozwala na |
| --- | --- |
| Przeglądanie opinii o produktach (`product_reviews:read`) | Otwieranie ekranów **Opinie** i **Zgłoszone opinie** oraz zakładek **Opinie**, a także czytanie opinii, zgłoszeń i podsumowań przez API administracyjne |
| Moderowanie opinii o produktach (`product_reviews:moderate`) | Wszystko powyżej oraz zatwierdzanie, odrzucanie, odpowiadanie, redagowanie, zamykanie zgłoszeń i usuwanie, na tych ekranach albo przez API. Obejmuje *Przeglądanie opinii o produktach*. Bez niego ekrany pokazują opinie i nie oferują żadnych działań |
| Import opinii o produktach (`product_reviews:import`) | Import opinii z pliku oraz wszystko, na co pozwala *Przeglądanie opinii o produktach*. Administrator ograniczony do wybranych organizacji nie może importować |

Administrator ograniczony do wybranych organizacji widzi i moderuje tylko opinie napisane przez
klientów tych organizacji. Opinii o produkcie, którego administrator nie może zobaczyć, także nie
widzi. Zamówienie, które potwierdziło zakup, jest pokazywane tylko administratorowi, który może otworzyć
to zamówienie, a imię i nazwisko z konta klienta tylko temu, który ma też uprawnienie **Wyświetlanie
klientów**.

## Co widzą kupujący {#what-shoppers-see}

Gdy moduł jest włączony, strona produktu ma sekcję **Opinie klientów**, a gwiazdki i liczba opinii obok
kodu produktu prowadzą do niej. Sekcja pokazuje średnią, liczbę opinii dla każdej oceny, sposób
sprawdzania opinii ([Informacja o weryfikacji opinii](#verification-statement)) i stronę opinii
z linkami do pozostałych. Produkt bez opinii też ma tę sekcję, z informacją o weryfikacji. Listy
produktów — katalog, wyniki wyszukiwania, strony kategorii i strony filtrów — pokazują średnią i liczbę
opinii przy każdym produkcie, który je ma, chyba że ustawienie **Średnia na listach produktów** jest
wyłączone; one również prowadzą do opinii o produkcie. Tak samo jest na kafelkach produktów wbudowanej
strony głównej i przy powiązanych produktach artykułu na blogu.

Przy opinii w innym języku niż język strony jest podany jej język. Zalogowany klient może użyć przycisku
**Zgłoś** przy opinii, która nie jest jego ([Zgłoszenia nadużyć](#abuse-reports)).

Opinie nigdy nie opóźniają strony produktu. Strona jest wysyłana od razu, a opinie dochodzą w tej samej
odpowiedzi; jeśli nie uda się ich odczytać w trzy sekundy, strona jest pokazywana bez nich. Lista
produktów czeka na średnie najwyżej pół sekundy. Strona główna i artykuł na blogu nie czekają: są wysyłane od razu,
a średnie dochodzą później albo po pół sekundy są pomijane. Gdy ustawienie **Średnia na listach produktów** jest
wyłączone albo kanał nie oferuje opinii, sklep w ogóle nie pyta o średnie, a zmiana któregokolwiek
z tych ustawień dociera do niego od razu. W przeglądarce bez JavaScriptu opinie są w źródle
strony, ale się nie wyświetlają.

Sklep pokazuje **zatwierdzone** opinie o produkcie, od najnowszych, z liczbą opinii, średnią oceną
i liczbą opinii dla każdej oceny. Liczby obejmują dokładnie te opinie, które można wyświetlić. Produkt,
którego kupujący nie może zobaczyć, nie ma też dla niego opinii.

Żadna odpowiedź nie zawiera konta, organizacji ani niczego innego, co wskazuje autora, poza publiczną
nazwą.

Każda opinia ma dokładnie jedno oznaczenie weryfikacji, które sklep internetowy może pokazać obok niej:

| Oznaczenie | Kiedy |
| --- | --- |
| Zweryfikowany zakup | Zakup potwierdziło zamówienie klienta ([Zweryfikowany zakup](#verified-purchase)) |
| Zweryfikowany zakup (poprzedni sklep) | Zaimportowana opinia, którą poprzedni sklep oznaczył jako zweryfikowaną |
| Zaimportowana, niezweryfikowana | Każda inna zaimportowana opinia |
| Niezweryfikowana | Opinia napisana w tym sklepie bez kwalifikującego się zamówienia |

Opinia zredagowana przez administratora jest dodatkowo oznaczona jako *edytowana przez sklep*.

### Informacja o weryfikacji opinii {#verification-statement}

Unijne prawo konsumenckie, wdrożone w prawie polskim, wymaga, by sklep pokazujący opinie informował,
czy i jak sprawdza, że pochodzą one od klientów, którzy kupili produkt lub z niego korzystali.
Odpowiedź z opiniami o produkcie zawiera tę informację w języku strony:

- tekst, który administrator wpisał dla tego języka w ustawieniu **Informacja o weryfikacji opinii**,
  jeśli istnieje. Ustawienie jest obiektem JSON kod języka → tekst do 1000 znaków, osobno dla każdego
  kanału sprzedaży, na przykład `{"pl-PL": "…", "en-US": "…"}`. Język jest dopasowywany najpierw
  dokładnie, potem po języku głównym (`pl` pasuje do `pl-PL`);
- w przeciwnym razie nic, a sklep internetowy pokazuje swoją wbudowaną informację. Którą, też wynika
  z odpowiedzi: informację dla *tylko zweryfikowanych kupujących*, gdy każdy kanał sprzedaży, którego
  opinie pokazuje produkt, przyjmuje opinie tylko od zweryfikowanych kupujących **i** żadna z
  pokazanych opinii napisanych w tym sklepie nie jest niezweryfikowana; w przeciwnym razie informację
  dla *każdego zalogowanego klienta*. Kanał przełączony na zweryfikowanych kupujących zachowuje więc
  informację dla *każdego zalogowanego klienta*, dopóki pokazuje starsze niezweryfikowane opinie.

Za treść własnej informacji odpowiada sklep. Wpisz tylko to, co sklep naprawdę robi.
Jeśli kanał pokazuje także opinie z innych kanałów (*Z każdego udostępniającego kanału*), ten tekst stoi również przy
nich i musi być dla nich prawdziwy, na przykład gdy inny kanał przyjmuje opinie od każdego zalogowanego klienta.

Wbudowana informacja składa się z reguł, według których działa moduł: które zamówienia potwierdzają
zakup, jak są publikowane opinie w kanale i z jakich powodów można odrzucić opinię. Zmiana sposobu
publikowania nowych opinii zmienia więc także tę informację.

### Dane strukturalne {#structured-data}

Wyszukiwarki odczytują ocenę ze strony produktu z jej danych strukturalnych (JSON-LD). Gdy strona
pokazuje opinie, jej obiekt `Product` zawiera `aggregateRating` z pokazaną średnią i liczbami oraz
`review` z opiniami z tej strony listy. Opinia bez publicznej nazwy jest liczona, ale nie jest tam
wymieniona, bo wymieniona opinia musi mieć autora.

Zasady Google dopuszczają oceny tylko na podstawie opinii, które odwiedzający widzi na stronie, a nie
opinii o samym sklepie. Dlatego produkt bez opinii nie ma oceny, podobnie jak obiekt
`Organization` sklepu. Moduł nie obiecuje gwiazdek w wynikach
wyszukiwania: o tym, czy się pojawią, decyduje Google.

### Sortowanie po ocenie {#sorting-by-rating}

Te same listy można sortować według **Najwyżej oceniane**, gdy kanał oferuje opinie, a ustawienie
**Średnia na listach produktów** jest włączone. Porządek liczy te opinie, z których są gwiazdki: opinie
kanału albo kanałów, z którymi dzieli opinie, we wszystkich językach albo w języku strony, zależnie
od ustawień.

O kolejności nie decyduje sama średnia. Inaczej jedna opinia z pięcioma gwiazdkami stawiałaby produkt nad
innym, który ma pięćdziesiąt opinii ze średnią 4,8. Każdy produkt jest liczony tak, jakby miał jeszcze
pięć opinii po 3,5 gwiazdki, więc kilka opinii waży mało, a wiele rozstrzyga:

| Opinie | Pokazana średnia | Liczone jako |
| --- | --- | --- |
| 50 | 4,8 | 4,68 |
| 4 | 5,0 | 4,17 |
| 1 | 5,0 | 3,75 |
| 9 | 1,0 | 1,89 |

Lista może więc pokazać produkt z 4,8 gwiazdki nad produktem z 5. Tej liczby używa tylko kolejność:
gwiazdki pokazują zwykłą średnią. Produkty bez opinii są na końcu, od najnowszych. Pięć opinii i 3,5
gwiazdki to wartości stałe, a nie ustawienie.

Nowo opublikowana opinia i zmiana ustawień liczą się w kolejności od razu; sklep przechowuje listę
najwyżej minutę. Gdy ktoś otworzy zapisany adres posortowanej listy w kanale, który nie daje już tego
porządku, zobaczy porządek domyślny. Adres sortowany po ocenie wyszukiwarki traktują według tych samych
zasad co adres sortowany po cenie: jego adresem kanonicznym jest sama lista.

### Własny sklep internetowy {#custom-storefront}

Własny sklep internetowy odczytuje te same odpowiedzi z [API sklepu](#storefront-api). Musi:

- pokazywać informację o weryfikacji obok opinii i prowadzić do niej z każdej oceny pokazanej gdzie
  indziej;
- pokazywać oznaczenie każdej opinii;
- dodawać ocenę do danych strukturalnych `Product` zwracanych przez katalog tylko na stronie, która
  pokazuje opinie;
- pokazywać teksty jako zwykły tekst.

## Prośby o opinię {#review-requests}

Sklep może prosić klientów e-mailem o opinię o tym, co zamówili. Jest to **wyłączone**, dopóki nie
włączysz ustawienia **Prośby o opinię e-mailem** w kanale sprzedaży, i zawsze dotyczy tylko klienta,
który **wcześniej się na to zgodził**. E-mail z prośbą o opinię jest uznawany za marketing: w Polsce Prawo
komunikacji elektronicznej (art. 398) pozwala go wysłać tylko za uprzednią zgodą odbiorcy. Żadne
ustawienie nie wysyła go bez zgody.

Zanim włączysz to w kanale, podaj, kto wysyła e-maile: **pełną nazwę nadawcy** i **adres polityki prywatności** w
**Ustawieniach → Zgody na e-maile**. Klient widzi tę firmę jako nadawcę i jako administratora swoich danych
osobowych. Dopóki czegoś brakuje, sklep nie pyta klientów kanału o zgodę i nic nie
wysyła, a ekran ustawień mówi o tym przy przełączniku. Oba pola i skutki zmiany nazwy opisuje dokumentacja modułu
Konta klientów, *Zgody na e-maile*.

### Jak klient wyraża i wycofuje zgodę {#request-consent}

- **Przy składaniu zamówienia** zalogowany klient, który jeszcze się nie zgodził, widzi pole *E-maile
  z prośbą o opinię (opcjonalnie)*. Nigdy nie jest ono zaznaczone z góry, a zamówienie od niego nie
  zależy. Jeśli zgody nie uda się zapisać, zamówienie i tak zostaje złożone, a prośba nie zostanie
  wysłana.
- **W Moich opiniach** (`/account/reviews`) klient w każdej chwili wyraża albo wycofuje zgodę.
- **Każdy e-mail ma link**, który wycofuje zgodę bez logowania, a strona **Zgody na e-maile** na koncie
  klienta ją pokazuje. Jedno i drugie działa także przy wyłączonym module.
- **Działa też przycisk wypisania w programie pocztowym.** Każdy e-mail ma nagłówki
  `List-Unsubscribe` oraz, gdy adres sklepu zaczyna się od `https`, `List-Unsubscribe-Post`
  (RFC 8058). Przycisk wycofuje tę samą zgodę co link, od razu i bez logowania; adres sklepu
  `/consent/withdraw/one-click` robi to tylko na żądanie POST programu pocztowego.
  Samo otwarcie tego adresu niczego nie wycofuje: prowadzi na stronę linku z jej przyciskiem.

Treść przy polu wymienia nadawcę i sklep. Zmienisz ją w **Ustawieniach → Tłumaczenia** (`requestConsent.text`);
zostaw w niej `{company}`, bo bez nazwy nadawcy sklep nie pyta o zgodę w danym
języku, a ekran ustawień mówi o tym przy przełączniku. Zgody udzielone wcześniej pozostają ważne. `{shop}`, czyli nazwa kanału sprzedaży,
nie jest konieczne. Pod polem jest informacja, jak wycofać zgodę i kto jest administratorem danych, oraz link do
polityki prywatności.

**Zgoda dotyczy jednego kanału sprzedaży.** Klient, który zgodził się w jednym sklepie, nie dostaje e-maili z
innego, a link w e-mailu wycofuje zgodę dla sklepu, z którego ten e-mail przyszedł.

Zgoda jest przechowywana jako dowód (kiedy, gdzie, w którym kanale, w jakim języku i w jakim dokładnie brzmieniu)
w rejestrze opisanym w dokumentacji modułu Konta klientów, *Zgody na e-maile*. Wyłączenie tego modułu nie
kończy zgody: działa ona znowu, gdy moduł wróci. Administrator zalogowany w imieniu klienta może wycofać
zgodę, ale nie może jej wyrazić.

Pole jest częścią strony składania zamówienia w sklepie i pokazuje się tylko przy włączonym module. Ogólny
sposób dodawania elementów do tej strony przez moduły jest planowany
([zgłoszenie 2681](https://github.com/endora-commerce/endora-commerce/issues/2681)).

### Kiedy e-mail jest wysyłany {#when-requests-are-sent}

Gdy zamówienie osiąga wybrany status (domyślnie *completed*), planowana jest dla niego jedna prośba, o ile
klient, który je złożył, wyraził zgodę. Jest wysyłana po wybranej liczbie dni (domyślnie 7).
Sprawdzenie odbywa się co 15 minut i tuż przed wysłaniem ocenia wszystko jeszcze raz. Nic nie jest wysyłane, gdy:

- w kanale wyłączono prośby albo opinie, lub klient wycofał w nim zgodę;
- w kanale brakuje pełnej nazwy nadawcy albo adresu polityki prywatności, lub nazwa jest inna niż ta, na którą
  klient się zgodził;
- zamówienie zostało anulowane;
- każdy produkt z zamówienia klient już ocenił, zwrócił albo nie widzi go już w kanale;
- konto klienta jest zablokowane lub usunięte;
- zamówienie nie jest opłacone albo zwrócono za nie całą kwotę bez reklamacji; gdy moduł Zwroty jest wyłączony, każde
  zamówienie, za które zwrócono całą kwotę;
- prośba jest spóźniona o ponad 14 dni, na przykład dlatego, że moduł był wyłączony.

Zamówienie dostaje jeden e-mail. Tylko gdy proces serwera zatrzyma się dokładnie między wysłaniem go
a zapisaniem tego, klient dostanie go ponownie. E-mail wymienia do 20 produktów z zamówienia, które klient
zatrzymał i których jeszcze nie ocenił, każdy z linkiem do jego opinii, w preferowanym języku klienta, jeśli kanał go ma. Temat i treść
zmienisz na ekranie **Maile transakcyjne** (*Prośba o opinię*). Zostaw w niej link do wycofania zgody. Dopóki
szablon jest dezaktywowany albo nie skonfigurowano serwera poczty, prośby czekają, a dziennik serwera o tym
informuje. Potem zostaną wysłane te, które są spóźnione o nie więcej niż 14 dni.

:::note

Linki wymagają adresu sklepu: ustawienia `sales_channels.storefront_url` kanału albo zmiennej
środowiskowej `STOREFRONT_BASE_URL`. Dopóki żadne z nich nie jest ustawione, prośby czekają, a dziennik
serwera o tym informuje.

:::

## Ustawienia {#settings}

Wszystkie ustawia się osobno dla każdego kanału sprzedaży na ekranie **Ustawienia**, w grupie
**Opinie o produktach**, poza słowami wstrzymującymi opinię, powiadomieniem oraz statusem
zamówienia i liczbą dni dla próśb o opinię, które obowiązują wszędzie.

| Ustawienie | Domyślnie | Działanie |
| --- | --- | --- |
| Zbieraj opinie w tym kanale | włączone | Wyłączone: kanał nie pokazuje opinii i ich nie przyjmuje. |
| Kto może napisać opinię | każdy zalogowany klient | *Tylko zweryfikowani kupujący* odrzuca opinię bez kwalifikującego się zamówienia. |
| Publikacja nowych opinii | każda opinia czeka na sklep | Zobacz [Publikacja](#publishing). |
| Pokazywane opinie z | tylko z tego kanału | *Z każdego udostępniającego kanału* pokazuje opinie wszystkich kanałów ustawionych na udostępnianie. Kanał, który zatrzymuje swoje opinie, nigdy nie pokazuje cudzych. |
| Pokazywane języki opinii | wszystkie języki, najpierw język strony | *Tylko język strony* pokazuje i liczy tylko opinie w języku strony. |
| Opinii na stronę | 10 | Od 1 do 50. |
| Średnia na listach produktów | włączone | Wyłączone: listy produktów, strona główna i artykuły na blogu nie pokazują średniej. |
| Informacja o weryfikacji opinii | brak | Własna [informacja o weryfikacji](#verification-statement) sklepu dla każdego języka. Język bez niej pokazuje informację wbudowaną. |
| Słowa wstrzymujące opinię | brak | Zobacz [Publikacja](#publishing). |
| Powiadomienia o opiniach do moderacji | włączone | Dotyczy całej platformy. Wyłączone: brak powiadomień o opiniach do moderacji. |
| Prośby o opinię e-mailem | wyłączone | Zobacz [Prośby o opinię](#review-requests). |
| Status zamówienia uruchamiający prośbę | `completed` | Status, po którym planowana jest prośba, wybierany z listy statusów zamówień sklepu. Zapisany status, którego już nie ma, jest pokazany jako *Nieznany status* i do czasu wybrania innego żadna prośba nie jest planowana. Dotyczy całej platformy; wybór wymaga `orders:read`. |
| Dni do wysłania prośby | 7 | Od 0 do 90. Dotyczy całej platformy i zamówień, które osiągną ten status od tej chwili. |

## API sklepu {#storefront-api}

| Żądanie | Kto | Odpowiedź |
| --- | --- | --- |
| `GET /api/v1/product-reviews/products/:productId?page=` | każdy | Zatwierdzone opinie i ich liczby |
| `GET /api/v1/product-reviews/summaries?productIds=` | każdy | Liczba opinii i średnia dla maksymalnie 60 produktów, na listy produktów |
| `GET /api/v1/product-reviews/listing` | każdy | Czy listy produktów w kanale pokazują średnie: `{ "listingStars": true }` tylko wtedy, gdy kanał oferuje opinie, a ustawienie **Średnia na listach produktów** jest włączone |
| `GET /api/v1/product-reviews/products/:productId/eligibility` | zalogowany klient | Czy klient może ocenić produkt, a jeśli nie, to dlaczego |
| `POST /api/v1/product-reviews` | zalogowany klient | Zapisuje opinię |
| `GET /api/v1/me/product-reviews?page=` | zalogowany klient | Własne opinie klienta ze wszystkich kanałów, ze statusem |
| `PATCH /api/v1/me/product-reviews/:id` | zalogowany klient | Zmienia opinię klienta; wymaga odczytanej wersji |
| `DELETE /api/v1/me/product-reviews/:id` | zalogowany klient | Usuwa opinię klienta |
| `POST /api/v1/product-reviews/:id/reports` | zalogowany klient | Zgłasza opinię z podaniem powodu ([Zgłoszenia nadużyć](#abuse-reports)) |
| `GET /api/v1/me/product-reviews/request-consent` | zalogowany klient | Czy kanał wysyła prośby o opinię, czy klient się w nim zgodził, oraz `wording`: treść zgody, tekst i link pod nią i ich skrót |
| `POST /api/v1/me/product-reviews/request-consent` | zalogowany klient | Wyraża zgodę, ze skrótem pokazanej treści, a przy składaniu zamówienia także z zamówieniem. Treść zmieniona w międzyczasie jest odrzucana z `409` |
| `DELETE /api/v1/me/product-reviews/request-consent` | zalogowany klient | Wycofuje zgodę |

Każda odpowiedź dotyczy kanału sprzedaży żądania. Gdy moduł jest wyłączony, każde z nich odpowiada
`503 MODULE_DISABLED`.

Publiczne odczyty mogą być przechowywane w pamięci podręcznej najwyżej przez minutę, gdy nikt nie jest
zalogowany, osobno dla każdego kanału sprzedaży, adresu i języka; odpowiedź dla zalogowanego klienta
nigdy nie jest przechowywana. Zmiana opinii lub ustawienia każe sklepowi odczytać opinie ponownie.

## API administracyjne {#admin-api}

| Żądanie | Uprawnienie | Działanie |
| --- | --- | --- |
| `GET /api/v1/admin/product-reviews` | Przeglądanie | Lista opinii według statusu, kanału sprzedaży, języka, produktu, klienta, weryfikacji, zgłoszeń, źródła, redagowania i tekstu — oraz oceny, poza opiniami czekającymi — z datą najstarszej czekającej opinii |
| `GET /api/v1/admin/product-reviews/:id` | Przeglądanie | Jedna opinia z jej zgłoszeniami nadużyć |
| `GET /api/v1/admin/product-reviews/summaries?productId=` | Przeglądanie | Dla każdego kanału sprzedaży oceny opinii zatwierdzonych i odrzuconych |
| `POST /api/v1/admin/product-reviews/:id/approve` | Moderowanie | Zatwierdza opinię |
| `POST /api/v1/admin/product-reviews/:id/reject` | Moderowanie | Odrzuca opinię z powodem |
| `POST /api/v1/admin/product-reviews/bulk-moderate` | Moderowanie | Zatwierdza lub odrzuca do 200 wybranych opinii |
| `PUT /api/v1/admin/product-reviews/:id/content` | Moderowanie | Redaguje opinię |
| `PUT /api/v1/admin/product-reviews/:id/reply` | Moderowanie | Ustawia odpowiedź sklepu |
| `DELETE /api/v1/admin/product-reviews/:id/reply` | Moderowanie | Usuwa odpowiedź sklepu |
| `POST /api/v1/admin/product-reviews/:id/reports/dismiss` | Moderowanie | Zamyka otwarte zgłoszenia nadużyć |
| `DELETE /api/v1/admin/product-reviews/:id` | Moderowanie | Usuwa opinię |

Każda zmiana podaje wersję opinii, na której została wykonana. Gdy moduł jest wyłączony, każde żądanie
odpowiada `503 MODULE_DISABLED`.

## Co jest przechowywane {#what-is-stored}

| Dane | Tabela |
| --- | --- |
| Opinia: ocena, tytuł, tekst, publiczna nazwa autora, status, odpowiedź sklepu, informacja, czy zakup jest potwierdzony | `product_reviews` |
| Zgłoszenia nadużyć, które kupujący wysyłają w sprawie opinii | `product_review_reports` |
| Liczby dla produktu, kanału sprzedaży i języka: zatwierdzone opinie, suma ich ocen i ile opinii dało każdą ocenę | `product_review_rating_summaries` |
| Kiedy klient dodał, zmienił albo usunął opinię, na potrzeby limitu zapisów w ciągu 24 godzin | `product_review_author_writes` |
| Jedna prośba o opinię na zamówienie: kiedy ma zostać wysłana, czy została, a jeśli nie, to dlaczego | `product_review_requests` |

Klient ma najwyżej jedną opinię o danym produkcie. Liczb nigdy nie zmienia się o jeden: każda zmiana
liczy zatwierdzone opinie produktu od nowa, a codzienna konserwacja poprawia liczbę, która przestała
zgadzać się z opiniami.

Administrator ograniczony do wybranych organizacji czyta opinie napisane przez klientów tych
organizacji. Opinię bez autora, zaimportowaną albo zanonimizowaną, widzą tylko administratorzy bez
tego ograniczenia.

Dziennik audytu zapisuje, która opinia się zmieniła, które jej pola, kto ją zmienił i kod powodu, ale
nigdy oceny, tekstu, nazwy, odpowiedzi, notatki wewnętrznej ani autora.

## Zanonimizowani klienci {#anonymised-customers}

Gdy konto klienta zostaje zanonimizowane, jego opinie zachowują ocenę, tekst i oznaczenie
*potwierdzony zakup*, a tracą nazwę autora, powiązanie z kontem i organizacją oraz powiązanie
z zamówieniem. Zgłoszenia nadużyć wysłane przez klienta i prośby
o opinię do niego są usuwane.

Anonimizacja przy wyłączonym module podlega sekcji *Dane osobowe w wyłączonym module* przewodnika
*Cykl życia modułu*: nazwy pozostają zapisane, choć nic ich nie pokazuje, do pierwszej codziennej
konserwacji po ponownym włączeniu modułu.

## Jak długo dane są przechowywane {#retention}

Codzienna konserwacja usuwa dane, których okres minął. Okresy są stałe.

| Dane | Okres |
| --- | --- |
| Zgłoszenie nadużycia zamknięte | 180 dni od tej chwili |
| Notatka wewnętrzna przy odrzuconej opinii | 365 dni od odrzucenia; opinia i powód odrzucenia zostają |
| Zapis o dodaniu, zmianie lub usunięciu opinii przez klienta | 24 godziny |
| Prośba o opinię | 180 dni od wysłania lub zamknięcia. Zgoda jest przechowywana osobno, w rejestrze zgód |

Konserwacja, sprawdzanie zakupów i prośby o opinię wymagają procesu, który wykonuje zadania w tle. Ich
kolejki to `product-reviews-maintenance` i `product-reviews-requests`.

## Gdy łączone są organizacje {#when-organizations-are-merged}

Opinie, zgłoszenia i prośby o opinię klientów duplikatu przechodzą do organizacji, która zostaje. Kupujący nie widzi
żadnej zmiany. Zobacz *Łączenie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
