---
title: "Odstąpienie konsumenta od umowy: przewodnik dla sklepu"
description: Co robi obsługa sklepu, gdy konsument odstępuje od umowy, co platforma robi sama i jak dodać pouczenie oraz wzór formularza do potwierdzenia zamówienia.
sidebar_label: Odstąpienie od umowy (przewodnik)
---

# Odstąpienie konsumenta od umowy: przewodnik dla sklepu

Konsument, który kupuje przez internet, może odstąpić od umowy w ciągu 14 dni od otrzymania towaru, bez podawania
przyczyny. Ta strona mówi, co platforma robi sama, a co należy do sklepu. Opis techniczny jest na stronie
[Zwroty](./returns.md#consumer-withdrawal).

## Co robi platforma {#what-the-platform-does}

- **Przyjmuje odstąpienie.** Osoba prywatna zalogowana na konto, z którego złożono zamówienie, może odstąpić od umowy
  dotyczącej całego zamówienia albo wybranych produktów, także przed dostawą. Przycisk *Odstąp od umowy tutaj* jest na
  stronie zamówienia i w e-mailu z potwierdzeniem zamówienia. Link w stopce sklepu prowadzi do wyboru zamówienia.
- **Od razu je potwierdza.** Klient dostaje e-mail ze swoim oświadczeniem oraz jego datą i godziną. Gdy e-maila nie da
  się wysłać, platforma próbuje ponownie co godzinę w pierwszej dobie, potem raz dziennie, aż zostanie wysłany.
- **Prosi o numer rachunku, gdy jest potrzebny.** Jeśli pieniądze nie mogą wrócić tą samą drogą, formularz prosi o
  numer rachunku bankowego i o zgodę na zwrot przelewem. Przy zamówieniu opłaconym przelewem prosi tylko o numer. Oba
  pola są nieobowiązkowe i nigdy nie wstrzymują odstąpienia.
- **Pilnuje terminu zwrotu pieniędzy.** Sprawa pokazuje, do kiedy trzeba zwrócić pieniądze. Administratorzy, którzy
  mogą przeglądać zwroty, dostają powiadomienie trzy dni przed tą datą i drugie, gdy minie. Nie dostają go, dopóki
  sklep może czekać na towar. **Zwroty pieniędzy dla konsumentów** w palecie poleceń (⌘K lub Ctrl+K) otwierają listę
  tego, co trzeba zwrócić.
- **Pozwala klientowi zmienić zdanie.** Strona sprawy oferuje **Anuluj odstąpienie**, dopóki sprawę można jeszcze
  anulować. Najpierw pyta o potwierdzenie i mówi, że odstąpienie przestaje się wtedy liczyć, a ponownie odstąpić można
  tylko w terminie na odstąpienie. Klient, który anuluje odstąpienie, dostaje e-mail, że umowa obowiązuje, i może
  odstąpić ponownie, dopóki trwa termin.

## Przycisk zamówienia {#order-button}

Prawo konsumenckie wymaga przycisku, który mówi o obowiązku zapłaty. Każdy przycisk, który składa zamówienie, ma więc
dla osoby prywatnej treść **Zamawiam z obowiązkiem zapłaty**: ten w kasie i ten do zakupu jednym kliknięciem na stronie
produktu. Firma nadal widzi *Złóż zamówienie* i *Kup jednym kliknięciem*. Gdy sklep nie wie, kto kupuje, pokazuje treść
dla osoby prywatnej.

Zakup jednym kliknięciem składa zamówienie od razu. Osoba prywatna czyta to pod przyciskiem: używane są zapisany
adres, dostawa i metoda płatności, a koszt dostawy jest doliczany.

Przycisk, który tylko prowadzi do kasy, na przykład *Złóż zamówienie z tej oferty*, zachowuje swoją treść.

Aby zmienić treść, edytuj `commerce.order.withDutyToPay` w **Ustawienia → Tłumaczenia**. Zostaw w niej obowiązek zapłaty.
Własne teksty ustawione dla *Złóż zamówienie* i *Kup jednym kliknięciem* dotyczą tylko firm.

## Co robi sklep {#what-the-shop-does}

### Oznacza produkty, które można zwrócić {#returnable-products}

**Produkt nie podlega zwrotowi, dopóki tego nie ustawisz, a konsument może odstąpić od umowy tylko w zakresie produktów,
które można zwrócić.** Gdy w zamówieniu nie ma żadnego, ani strona zamówienia, ani e-mail z potwierdzeniem nie proponują
odstąpienia. Zanim otworzysz sklep dla konsumentów:

1. Na liście produktów zaznacz produkty i wybierz **Edycja masowa → Podlega zwrotowi → Tak — podlega zwrotowi**.
2. Pomiń tylko produkty, przy których prawo nie daje odstąpienia, na przykład towar wykonany na zamówienie klienta.

Zamówienie zachowuje ustawienie, które produkty miały w chwili jego złożenia. Późniejsza zmiana go nie obejmie.

Gdy klienci prywatni mogą zamawiać, a żaden produkt nie jest oznaczony, ostrzega o tym pusta lista zwrotów.

### Sprawdza odstąpienie wysłane po 14 dniach {#late-withdrawal}

Platforma nie zna dnia dostawy. Liczy 14 dni od dnia, w którym oznaczono zamówienie jako zrealizowane, i przyjmuje
odstąpienia jeszcze przez 7 dni, bo paczka mogła dotrzeć później. Jeśli własny okres zwrotu Twojego sklepu jest
dłuższy niż 14 dni, te 7 dni następuje po nim.

Klient czyta, że data liczy się od dnia, w którym zamówienie zostało zrealizowane, i że może się skontaktować ze sklepem,
gdy towar dotarł później.

Gdy odstąpienie przyjdzie po 14 dniach, panel **Odstąpienie konsumenta od umowy** w otwartej sprawie mówi, kiedy się
skończyły:

- **Zanim odmówisz**, sprawdź w śledzeniu paczki, kiedy klient otrzymał towar. 14 dni biegnie od tego dnia.
- **Gdy ostatni dzień był świętem**, przyjmij odstąpienie wysłane następnego dnia roboczego. Platforma przenosi ostatni
  dzień z soboty lub niedzieli na poniedziałek, ale nie zna świąt.
- **Gdy trwał jeszcze własny okres zwrotu Twojego sklepu**, panel mówi o tym zamiast tego.

Panel mówi to tylko o odstąpieniu, które klient wysłał ze swojego konta. Przy zwrocie zgłoszonym inaczej porównaj daty
samodzielnie.

Aby daty były bliskie prawdy, oznaczaj zamówienie jako zrealizowane, gdy towar został doręczony, a nie gdy został
wysłany. Uważaj w dwóch przypadkach:

- **Metoda dostawy, która realizuje zamówienie przy wysyłce.** Gdy jej **Status zamówienia po udanej wysyłce** to
  *Zakończone*, data pokazana klientowi jest za wczesna o czas dostawy. Wybierz tam *Przesyłka wysłana* i oznacz
  zamówienie jako zrealizowane po dostawie.
- **Zamówienie dostarczane w częściach.** 14 dni biegnie od dnia, w którym klient otrzymał ostatnią część. Dopiero wtedy
  oznacz zamówienie jako zrealizowane.

Zwrot zgłoszony przez współpracownika klienta albo przez obsługę sklepu w sesji wsparcia jest traktowany jak odstąpienie,
gdy konsument mógł w tym dniu odstąpić od umowy. Ma ten sam termin zwrotu pieniędzy.

### Rozlicza odstąpienie po reklamacji {#complaints}

Reklamacja nie odbiera prawa do odstąpienia od umowy, dopóki biegnie 14 dni:

| Co stało się z reklamacją | Odstąpienie w sklepie | Zwrot za sztukę |
| --- | --- | --- |
| Odrzucona lub anulowana | Tak | Zapłacona cena |
| Rozliczona wymianą lub naprawą | Tak | Zapłacona cena |
| Rozliczona obniżką ceny, w pieniądzu lub jako środki w sklepie | Tak | Zapłacona cena pomniejszona o obniżkę |
| Rozliczona zwrotem całej ceny | Nie, pieniądze już zwrócono | Brak. Dostawa i dopłata nadal wracają, gdy klient odstąpi od reszty zamówienia |
| Jeszcze nierozliczona | Nie. Formularz wymienia produkt i prosi klienta o kontakt ze sklepem | Decydujesz razem z reklamacją |

- Wymiana ani naprawa nie rozpoczynają 14 dni od nowa.
- Strona sprawy u klienta mówi, dlaczego za taki produkt wraca mniej: podaje zapłaconą cenę, obniżkę i numer reklamacji.
- Obniżka za kilka sztuk dzieli się po równo. Spośród sztuk jednego produktu najpierw liczą się te bez obniżki.
- Formularz rozliczenia proponuje kwotę. Możesz ją zmienić, najwyżej do kwoty, którą tam widać.
- Gdy klient napisał do Ciebie w terminie, a reklamacja była jeszcze otwarta, liczy się data tego oświadczenia. Zgłoś
  zwrot, gdy reklamacja zostanie rozliczona, i [oznacz go jako odstąpienie konsumenta](#withdrawal-mark) z dniem, w którym
  sklep otrzymał oświadczenie.

**Zwrot całej ceny w reklamacji nie oddaje kosztu dostawy ani dopłaty.** Gdy klient odstąpił od reszty zamówienia, a
reklamacja dotyczy ostatnich produktów, mówi o tym formularz rozliczenia. Aby oddać także te kwoty, zanim rozliczysz
reklamację:

1. Wyjaśnij klientowi, co zrobisz. Na stronie reklamacji zobaczy status *Anulowane*, a e-mail dostanie tylko wtedy, gdy
   ten status ma włączone powiadamianie klienta.
2. Anuluj reklamację. Nie odrzucaj jej: odrzucenie mówi klientowi, że reklamacji nie uznano. Reklamację, która jest już
   *Odebrana*, można anulować tylko wtedy, gdy **Zwroty → Workflow** pozwala przejść z *Odebrane* do *Anulowane*, a
   standardowe ustawienia na to nie pozwalają. Najpierw dodaj tam to przejście. Workflow może
   zmienić każdy administrator, który może rozliczać zwroty.
3. Zgłoś te same sztuki jako zwrot, [oznacz go jako odstąpienie konsumenta](#withdrawal-mark) i rozlicz.

Po rozliczeniu reklamacji platforma nie odda już tych kwot. Wypłać je poza platformą i wystaw korektę ręcznie.

### Oznacza odstąpienie, które przyszło e-mailem lub listem {#withdrawal-mark}

Formularz nie jest dostępny dla kont firmowych, więc oświadczenie w sprawie zamówienia firmy przyjdzie e-mailem lub
listem. To, czy klient ma prawo konsumenta do odstąpienia od umowy, oceniasz samodzielnie. Gdy traktujesz oświadczenie
jako odstąpienie konsumenta:

1. Otwórz zwrot. Jeśli jeszcze go nie ma, trzeba go najpierw zgłosić.
2. Na karcie **Zgłoszenie** wybierz **Oznacz jako odstąpienie konsumenta**.
3. Podaj dzień, w którym sklep otrzymał oświadczenie, i powód: dlaczego i gdzie jest oświadczenie.

Sprawa ma od tej chwili termin zwrotu pieniędzy liczony od tego dnia i powiadomienia przed jego upływem. Rozwiązanie inne
niż zwrot pieniędzy wymaga zgody konsumenta. Klient nie dostaje e-maila o oznaczeniu.

Dzień i powód możesz zmienić, a oznaczenie cofnąć, dopóki sprawa nie jest rozliczona ani nie zwrócono pieniędzy.
Cofnięcie usuwa też zgody i numer rachunku zapisane do zwrotu.

### Gdy potwierdzenie nie zostało wysłane {#acknowledgement-not-sent}

Sprawa odstąpienia ma kartę *Potwierdzenie odstąpienia od umowy*. Mówi ona, kiedy e-mail został wysłany albo dlaczego
nie został. Po pięciu nieudanych próbach administratorzy, którzy mogą przeglądać zwroty, dostają powiadomienie, jeden
raz.

- **Wyślij potwierdzenie ponownie** na karcie próbuje od razu, na przykład po naprawieniu ustawień e-maili. Potrzebne
  jest uprawnienie do edycji zwrotów.
- **Pokaż treść do samodzielnego wysłania** podaje potwierdzenie po polsku klientowi, którego językiem jest polski,
  a każdemu innemu po angielsku. To brzmienie tego pisma dostarczane z platformą, więc nie zmienia go ani ekran
  Tłumaczenia, ani edycja e-maila. Gdy nie da się go wysłać — adres jest
  błędny albo został usunięty — skopiuj je lub wydrukuj i wyślij klientowi samodzielnie. Prawo wymaga, aby konsument je
  otrzymał.

### Zwraca pieniądze w terminie {#refund-in-time}

- Zwróć klientowi pieniądze w ciągu 14 dni od otrzymania odstąpienia. Możesz wstrzymać się, dopóki nie dostaniesz
  towaru albo dowodu jego odesłania.
- Oznacz towar jako otrzymany albo zapisz numer śledzenia odesłanej paczki: pyta o niego **Zarejestruj przesyłkę
  przychodzącą** w przesyłkach sprawy. Możesz zostawić to pole puste, a okno przypomni wtedy, że sprawa nadal czeka na
  towar. Do tego czasu sprawa czeka na towar i nikt nie dostaje powiadomienia.
- Pieniądze wracają tą drogą, którą opłacono zamówienie. Limit kredytowy jest oferowany jako metoda zwrotu tylko wtedy,
  gdy zamówienie zostało nim opłacone; w przeciwnym razie rozliczenie go odrzuca, także gdy klient zgodził się na inną
  metodę.
- Gdy zwracasz pieniądze samodzielnie, na przykład przelewem, wybierz potem w sprawie **Oznacz jako wypłacone**. Do
  tego czasu zwrot uchodzi za niewykonany.
- Gdy odstąpienie dotarło e-mailem, zanim je zgłoszono, wybierz w sprawie **Ustaw wcześniejszą datę otrzymania**.
  Termin liczy się wtedy od tego dnia.

- Dopóki za zamówienie nie zapisano wpłaty, nie ma czego zwracać: sprawa nie ma terminu i nikt nie dostaje powiadomień.
  Gdy pieniądze dotrą, termin wraca, nadal liczony od dnia odstąpienia.

### Rozlicza odstąpienie, gdy towar nie opuścił sklepu {#never-sent}

1. Autoryzuj sprawę.
2. Rozlicz zwrot pieniędzy. Rozliczenie jest dostępne od razu po autoryzacji: nie ma czego odebrać, więc sprawa nigdy
   nie ma statusu *Odebrane*.
3. Anuluj zamówienie. To zwalnia sztuki dla niego zarezerwowane i nie oddaje pieniędzy drugi raz.

Zwrot nigdy nie zmienia stanu magazynu. Sztuki, które nie opuściły sklepu, zwalnia anulowanie zamówienia, a towar, który
wrócił, dodajesz do stanu samodzielnie albo robi to system ERP.

Jeśli towar jednak dotrze, najpierw wybierz w sprawie **Towar wróci**. Potem dodaj paczkę w przesyłkach sprawy i oznacz ją
jako odebraną. Przed rozliczeniem sprawa czeka wtedy na towar i rozliczasz ją po jego odebraniu. Po rozliczeniu towar
zostaje zapisany, a sprawa pozostaje rozliczona.

### Informuje klientów {#inform-customers}

- Opisz funkcję odstąpienia w regulaminie sklepu. Podaj tylko termin ustawowy. Dodatkowe 7 dni wynika z tego, że
  platforma nie zna dnia dostawy, i nie jest obietnicą dla klienta.
- Nadal przekazuj klientom ustawowe pouczenie o prawie odstąpienia i wzór formularza odstąpienia, także w
  potwierdzeniu zamówienia. Funkcja w sklepie ich nie zastępuje.
- Podaj klientom adres, na który mają odesłać towar, i to, kto pokrywa koszt odesłania. Ustaw **Adres do zwrotów** i **Kto
  pokrywa koszt odesłania towaru** w **Ustawienia → Zwroty**, dla całego sklepu albo dla kanału sprzedaży. Potwierdzenie
  odstąpienia, e-mail o akceptacji zwrotu i strona sprawy podają wtedy jedno i drugie, a formularz odstąpienia podaje, kto
  pokrywa koszt. Przy odstąpieniu konsumenta decyduje to ustawienie, także w okresie bezpłatnego zwrotu. Sprawa zachowuje to,
  co podała w chwili złożenia. Dopóki nic nie jest ustawione, nic nie jest podawane: przekaż to klientom po swojemu. Zob.
  [Dokąd wraca towar i kto pokrywa koszt](./returns.md#return-shipping), wraz z tym, co zrobić po aktualizacji do 0.118.0.

## Pouczenie i wzór formularza w potwierdzeniu zamówienia {#order-confirmation}

Możesz dodać jedno i drugie do e-maila samodzielnie. Potrzebujesz uprawnienia do edycji maili transakcyjnych.

1. Otwórz **Wiadomości → Maile transakcyjne** i wybierz **Potwierdzenie zamówienia**.
2. Wybierz **Język**.
3. Dodaj nad stopką blok **Tekst sformatowany** i wklej treść pouczenia oraz wzoru formularza.
4. Wpisz `{{if order.withdrawalUrl}}` przed pierwszym słowem i `{{/if}}` po ostatnim. Tekst pojawi się wtedy tylko w
   potwierdzeniu zamówienia konsumenta. Bez tego dostaną go także firmy.
5. Zostaw przycisk *Odstąp od umowy tutaj*.
6. Wybierz **Podgląd e-maila**, sprawdź tekst i zapisz.
7. **Powtórz to dla każdego języka, którego używa sklep.** Jeśli kanał sprzedaży ma własną wersję tego e-maila, dodaj
   blok także w niej.

Warto wiedzieć:

- **Wklej treść, a nie sam link.** Strona, do której prowadzi link, może się zmienić po zamówieniu, a e-mail zostaje u
  klienta w tej samej postaci. Obok treści możesz dodać link.
- Do tego e-maila nie można dołączyć pliku.
- **Zapisana wersja zostaje taka, jak ją zapisano.** Nie obejmą jej późniejsze zmiany e-maila dostarczanego z
  platformą. Jeśli sklep miał własną wersję, zanim pojawiła się funkcja odstąpienia, nie ma w niej przycisku: dodaj
  blok przycisku z napisem *Odstąp od umowy tutaj* i adresem `{{var order.withdrawalUrl}}`. W e-mailu do firmy blok
  jest pomijany.

## Prawo w skrócie {#law}

Funkcji odstąpienia wymaga art. 11a dyrektywy 2011/83/UE, dodany dyrektywą (UE) 2023/2673. Obowiązuje w Unii
Europejskiej od 19 czerwca 2026 r. Polska dopiero przygotowuje swoją ustawę, więc wymagania mogą się zmienić.

Ta strona opisuje produkt i nie jest poradą prawną.
