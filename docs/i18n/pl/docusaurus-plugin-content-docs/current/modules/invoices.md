---
title: Faktury
description: Faktury VAT, faktury proforma i faktury korygujące wystawiane do zamówień, z plikami PDF renderowanymi z szablonów dokumentów
---

# Faktury (`invoices`)

Wystawia faktury VAT, faktury proforma i faktury korygujące do zamówienia oraz renderuje ich pliki
PDF na żądanie z szablonu dokumentu faktury. Obok nich wyświetlane są dokumenty sprzedaży
zaimportowane z ERP (`origin: erp_import`, w tym dokumenty WZ).

## API publiczne

Trasy administracyjne są chronione własnymi kodami modułu: `invoices:read` do odczytu i pobierania,
`invoices:write` do wystawiania, ponownego generowania i wysyłki e-mailem.

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `GET /api/v1/admin/invoices` | administrator (`invoices:read`) | Lista z `filter[status]`, `filter[kind]`, `filter[orderId]`, `filter[orderNumber]`, `filter[salesChannelId]`, `filter[issuedFrom]` / `filter[issuedTo]`, `filter[totalMin]` / `filter[totalMax]`; domyślnie 50, najwyżej 200; od najnowszych, stronicowana nieprzezroczystym `pagination.cursor` przekazywanym z powrotem jako `?cursor=` |
| `GET /api/v1/admin/invoices/:id` | administrator (`invoices:read`) | Szczegóły faktury |
| `GET /api/v1/admin/invoices/:id/pdf` | administrator (`invoices:read`) | Pobranie pliku PDF renderowanego na żądanie |
| `GET /api/v1/admin/orders/:orderId/invoices/email-on-issue` | administrator (`invoices:write`) | Czy wystawienie dokumentu do zamówienia wysyła go klientowi e-mailem (`invoices.email.send_on_issue` kanału sprzedaży zamówienia): `{ data: { enabled } }` |
| `POST /api/v1/admin/orders/:orderId/invoices` | administrator (`invoices:write`) | Wystawienie faktury VAT albo proformy (`kind`, opcjonalnie `saleDate`, `paymentDueDate`); `201` z fakturą i wynikiem wysyłki e-maila |
| `GET /api/v1/admin/orders/:orderId/proforma-on-order` | administrator (`invoices:read`) | Czego brakuje w danych sprzedawcy (`missing`: `tax_id`, `company_data`, `bank_account`), gdy sklep sam wystawia proformy, a do tego zamówienia jej nie wystawił, albo `null` |
| `GET /api/v1/admin/orders/:orderId/deferred-invoice` | administrator (`invoices:read`) | Automatyczna faktura VAT zamówienia, która czeka na zwrot (`returnCaseId`, `returnReference`, `since`), z powodem odmowy, gdy żaden zwrot już nie przeszkadza (`refusalCode`), albo `null` |
| `POST /api/v1/admin/invoices/:id/regenerate-pdf` | administrator (`invoices:write`) | Ponowne renderowanie, które ujawnia błąd szablonu; niczego nie zapisuje |
| `POST /api/v1/admin/invoices/:id/send-email` | administrator (`invoices:write`) | (Ponowna) wysyłka e-maila z fakturą, opcjonalnie z wyborem `mode` (`attachment` / `link`) |
| `GET /api/v1/admin/debit-notes` | administrator (`invoices:read`) | Lista not księgowych z `filter[orderId]` i `filter[returnCaseId]`; domyślny limit 50, maksymalnie 200; od najnowszych, stronicowana przez `pagination.cursor` (zob. *Noty księgowe*) |
| `GET /api/v1/admin/debit-notes/:id` | administrator (`invoices:read`) | Szczegóły noty księgowej |
| `GET /api/v1/admin/debit-notes/:id/pdf` | administrator (`invoices:read`) | Pobranie PDF noty księgowej, renderowanego na żądanie |
| `GET /api/v1/orders/:id/invoices` | klient | Gotowe faktury zamówienia, które klient może zobaczyć |
| `GET /api/v1/orders/:id/invoices/:invoiceId/pdf` | klient | Pobranie jednej z nich; `404 NOT_FOUND`, dopóki nie jest `ready` |
| `GET /api/v1/orders/:id/debit-notes/:noteId/pdf` | klient | Pobranie noty księgowej, z którą rozliczono zwrot z zamówienia; obowiązuje dostęp do samego zamówienia, tak jak przy jego fakturach |
| `GET /api/v1/orders/:id/transfer-details` | klient | Jak kupujący płaci za złożone przez siebie zamówienie opłacane przelewem (zob. *Dane do przelewu dla kupującego*); `null`, gdy zamówienie nie czeka na jego przelew |
| `GET /api/v1/account/organization/invoices` | klient | Dokumenty sprzedaży organizacji zaimportowane z ERP, wraz z załącznikami |
| `GET /api/v1/orders/:id/invoice` | klient | Pobieranie pojedynczej faktury, rejestrowane przez moduł `orders`: najnowszy dokument zamówienia rodzaju `invoice` w stanie `ready`, renderowany z szablonu faktury. Proforma ani korekta nie są tu nigdy zwracane, więc `404 INVOICE_NOT_READY`, dopóki żadna faktura nie jest `ready`. Pozostałe dokumenty są pod `…/invoices/:invoiceId/pdf` |

## Generowanie

Fakturę wystawia operator albo system: gdy zamówienie osiągnie status wskazany w
`invoices.auto_issue.trigger_status` (domyślnie pusty, czyli tylko wystawianie ręczne), subskrybent
`order.status_changed.v1` (`services/auto-issue-reactor.ts`) wystawia jedną fakturę VAT na
zamówienie. Działa idempotentnie i bez gwarancji: nieudana próba automatyczna jest zapisywana w logu
i pozostawia możliwość wystawienia ręcznego. Wystawienie zapisuje kopię pozycji zamówienia w
`invoice_lines`, pobiera numer i emituje `invoice.issued.v1` (korekta emituje
`invoice.corrected.v1`). Przy włączonym `invoices.email.send_on_issue` (domyślnie wyłączone) wysyłany
jest e-mail z dokumentem (`invoice_issued` dla faktury, `proforma_issued` dla faktury proforma; to osobno edytowane szablony), z plikiem PDF w załączniku albo z linkiem do panelu klienta
(`invoices.email.delivery_mode`, domyślnie `attachment`). To samo ustawienie obejmuje dokumenty zwrotu (zgłoszenie #3284):
korekta, gdy ma już numer, wychodzi jako *Wystawienie faktury korygującej*
(`invoice_correction_issued`), a nota księgowa jako *Wystawienie noty księgowej*
(`debit_note_issued`). Każdy jest wysyłany raz: korekta przy wystawieniu, nota po rozliczeniu
zwrotu. Dla dokumentów wystawionych przed aktualizacją nic nie jest wysyłane. Faktura i korekta,
której numer nadaje system księgowy, też podlega temu ustawieniu i wychodzi, gdy numer nadejdzie.
E-mail o nocie ma odnośnik do zwrotu tylko dla kupującego, który może go otworzyć: przy zamówieniu
gościa albo zwrocie zgłoszonym przez współpracownika, którego kupujący nie może zobaczyć, odnośnika
nie ma, a plik PDF jest zawsze dołączony. E-mail jest pisany w języku zamówienia
(`orderEmailLanguagePort` modułu `orders`). Przy zamówieniu opłacanym przez powiązanego płatnika
e-mail o fakturze i o fakturze korygującej dostają też członkowie płatnika z *Podglądem zamówień,
za które płacimy*, gdy moduł `related_payers` jest włączony; nota księgowa trafia tylko do
kupującego. E-maile wysyłane według tego ustawienia wychodzą z kolejki (zgłoszenie #3513): faktura i
korekta z `invoices.issued.email`, nota księgowa z `returns-notifications` modułu `returns`. Gdy serwer
poczty nie odpowiada, wysyłka jest ponawiana, pięć razy w ciągu około dwóch i pół minuty, a restart nie gubi
żadnej wiadomości z kolejki. Proces zatrzymany między zapisaniem dokumentu a dodaniem e-maila do kolejki
nie wysyła go wcale; przy numerze z systemu księgowego nadrabia to ponowne zgłoszenie numeru przez ten
system, do siedmiu dni od utworzenia dokumentu. Ponowna próba pomija osoby już powiadomione; tylko
proces zatrzymany tuż po przyjęciu wiadomości przez serwer poczty wysyła ją dwa razy. Ustawienie jest czytane za
każdym razem od nowa. Od razu, bez kolejki, wychodzą dwa: e-mail o fakturze wystawionej ręcznie i
wysłany ponownie, bo ekran mówi, co się z nim stało. Plik PDF nie jest przechowywany: każde
pobranie jest renderowane z szablonu dokumentu (zobacz *Szablony PDF*).

### Data wystawienia {#the-issue-date}

Faktura, faktura proforma, korekta i nota księgowa mają datę dnia, który w chwili wystawienia trwa
w **strefie czasowej kanału sprzedaży zamówienia** (`sales_channels.time_zone`), niezależnie od
strefy serwera. Drukowana data wystawienia, data sprzedaży, jeśli jej nie podano, rok i miesiąc
w numerze oraz rok, z którego licznika pochodzi numer, to jeden i ten sam dzień. Jest zapisywany
z dokumentem (`issued_on`), więc późniejsza zmiana strefy go nie zmienia.

**Zmieniaj strefę tylko wtedy, gdy danego dnia nie wystawiono żadnego dokumentu, i nie na przełomie
miesiąca ani roku.** W nowej strefie może trwać jeszcze poprzedni dzień: następny dokument ma wtedy
datę o dzień wcześniejszą niż już wystawiony, a na przełomie roku bierze numer z roku, który właśnie
się zamknął. Nic tego nie blokuje.

- Każdy kanał sprzedaży ma własny licznik. Około północy 31 grudnia dwa kanały w różnych strefach są
  przez kilka godzin w różnych latach i każdy dokument bierze rok swojego kanału.
- API podaje ten dzień jako `issuedOn` (`RRRR-MM-DD`) obok chwili `issuedAt`, tak samo
  `invoiceReadPort`. Czytaj `issuedOn` albo użyj `documentDayOf(document)`
  z `@endora-commerce/contracts`: sama data z `issuedAt` to dzień w UTC, który może być inny.
- Dokument wystawiony przed wersją 0.118.0 zachowuje datę, którą ma na wydruku, czyli dzień w UTC.
  Tak samo dokument zaimportowany.
- Numer, który nadaje system księgowy, zależy od zegara tego systemu, więc może wskazywać inny dzień
  albo miesiąc niż data dokumentu tutaj.
- Dokument nie powstaje, gdy nie da się odczytać strefy: błędna data i numer zostałyby na nim na
  stałe. Nieustawiona strefa to `Europe/Warsaw`.
- `filter[issuedFrom]` i `filter[issuedTo]` listy faktur porównują ten dzień, gdy są podane jako
  `RRRR-MM-DD`, z oboma dniami włącznie, a chwilę wystawienia, gdy są podane jako chwila. Każda inna
  wartość daje odpowiedź `400`.

### Języki faktury {#the-languages-of-an-invoice}

Faktura, faktura proforma i korekta to jeden dokument w najwyżej dwóch językach:

- **Język główny** to język księgowości sprzedawcy, czyli ustawienie *Główny język faktur*
  (`invoices.primary_language`, domyślnie `pl-PL`), które kanał sprzedaży może nadpisać. Do wyboru są
  polski i angielski, bo w tych dwóch językach dostarczamy własne teksty faktury.
- **Drugi język** to język wiadomości o zamówieniu (`orderEmailLanguagePort`): ten, w którym złożono
  zamówienie, a gdy zamówienie go nie zapisało, język konta, o ile kanał go oferuje, a w przeciwnym razie
  domyślny język kanału. Drugi język taki sam jak główny, także w wersji dla innego regionu (`en-GB` obok
  `en-US`), jest pomijany, a dokument jest w jednym języku.

Oba są ustalane przy wystawieniu i zapisywane w dokumencie (`primaryLanguage`, `secondaryLanguage`),
więc późniejsze pobranie drukuje te same języki, niezależnie od tego, co mówi wtedy zamówienie albo
ustawienie. **Korekta ma nazwy i języki faktury, którą koryguje**, nigdy zamówienia. Dokument wystawiony
przed wprowadzeniem dwóch języków oraz dokument zaimportowany nie mają zapisanych języków i są drukowane
tylko po polsku, jak dotąd.

`name` i `unit` pozycji są w języku głównym, a `secondaryName` i `secondaryUnit` w drugim. Produkt,
jednostka opakowania i metoda płatności mają nazwy, które zamówienie zachowało przy złożeniu dla języków
swojego kanału, nigdy dzisiejsze. Pozycja produktu sprzedawanego w wariantach kończy się etykietą
wariantu, `Koszulka — Kolor: Czerwony · Rozmiar: M`, w tym samym języku. Zamówienie bez nazwy w języku głównym (złożone, zanim nazwy były
zachowywane, albo w kanale, który tego języka nie oferuje) ma na fakturze swoją jedyną nazwę, w `name`,
i nie ma drugiej. Dostawa, dopłata za płatność, rabat, domyślne jednostki i sformułowania korekty
pochodzą z tłumaczeń tego modułu.

**E-faktura i eksport do księgowości czytają `name` i `unit`**, więc zawierają jedną nazwę, w języku
głównym.

### Ceny jednostkowe i wartości pozycji

Pozycja faktury niesie **cenę jednostkową netto pozycji zamówienia z maksymalnie czterema miejscami
po przecinku** (`invoice_lines.unit_net_price`, `numeric(14,4)`), a jej wartość netto to cena
jednostkowa × ilość zaokrąglona raz, połówkowo w górę, do dwóch miejsc — własna wartość netto
pozycji zamówienia. Kolumna *Cena netto* w PDF pokazuje cenę jednostkową z jej znaczącymi miejscami,
do czterech (0,0125), a z dwoma, gdy trzecie i czwarte są zerami; kolumny wartości i sumy mają dwa
miejsca. Polska faktura może podawać cenę jednostkową z taką dokładnością: ustawa o VAT wymienia
cenę jednostkową netto, nie określając liczby miejsc po przecinku.

### Dane do przelewu dla kupującego

Po złożeniu zamówienia opłacanego przelewem oraz na stronie zamówienia, dopóki nie jest opłacone,
sklep mówi, jak zapłacić. Gdy gotowa jest proforma zamówienia, podaje jej numer. Bez niej pokazuje
konto sprzedawcy z ustawienia `invoices.seller.company_data` kanału sprzedaży zamówienia
(`bankAccount` oraz `bankName` i `swift`, jeśli są wypełnione), a jako tytuł przelewu podaje numer
zamówienia. Gdy konto nie jest wypełnione, mówi, że dane do przelewu prześle sklep. Dane dostaje
tylko osoba, która złożyła zamówienie, i tylko dopóki czeka ono na płatność i nie jest anulowane,
a w odpowiedzi nie ma żadnych innych danych sprzedawcy. Gdy ten moduł jest wyłączony, sklep mówi, że
dane do przelewu prześle sam.

### Co faktura VAT zapisuje jako zapłacone i kiedy nie jest wystawiana

Faktura VAT zapisuje jako zapłacone to, co za zamówienie otrzymano i zatrzymano: każdą pobraną
próbę płatności pomniejszoną o wszystkie zwroty. Zamówienie oznaczone jako zapłacone bez pobranej
płatności (potwierdzony przelew) albo przy braku modułu `payments` otrzymano w zapisanej kwocie
całkowitej. Zamówienie z odroczonym terminem płatności (kredyt kupiecki) w chwili fakturowania jest
z założenia niezapłacone i nic z niego nie liczy się jako zapłacone.

Tego, o co rozliczony zwrot obniżył kwotę do zapłaty albo dług zamówienia w limicie kredytowym,
nigdy nie otrzymano, więc jest odejmowane od tej kwoty i nie jest zwrotem pieniędzy. Na przykład
zamówienie na 1000,00 kupiono na limit kredytowy, zwrot na 300,00 obniżył dług, a klient zapłacił
pozostałe 700,00: faktura podaje 700,00 jako zapłacone. Zwrot rozliczony przed 0.118.0 też jest tak
liczony, jeśli zapisał, ile odjął od długu; to, czego starszy zwrot nie zapisał, nadal liczy się
jako otrzymane.

Każdy zwrot liczy się raz, niezależnie od tego, jak go wykonano:

- zwrot przez bramkę płatności — tak, jak zapisał go moduł `payments`;
- zwrot rozliczony **uznaniem limitu kredytowego** — tak, jak zapisał go zwrot;
- zwrot, który **wysyła człowiek** (przelew albo zwrot, który bramka zostawiła sklepowi), od chwili,
  gdy operator oznaczy go na stronie sprawy jako wypłacony. Do tego czasu jest należny i się nie liczy.
  Gdy operator płatności też zgłosi te pieniądze, liczą się raz. Przelew rozliczony, zanim platforma
  zaczęła to zapisywać, liczy się od rozliczenia;
- różnica, którą operator zapisał na zamówieniu jako oddaną klientowi, który zapłacił więcej niż kwota obniżona
  przez zwroty, bez tego, co z niej zgłosiła już bramka;
- zamówienie, które operator oznaczył jako **zwrócone**, zwrócono w całości tego, co za nie
  otrzymano: w całej kwocie, gdy nie pobrano płatności, a w przeciwnym razie w pobranej kwocie —
  to zwrot rozliczony ręcznie, na przykład po tym, jak bramka zgłosiła kwotę, której płatność nie
  mogła zapisać. Oznaczenie nigdy nie jest dodawane do zapisanych już zwrotów: zwrot przez bramkę
  zapisany na płatności liczy się raz.

Gdy moduł `returns` jest wyłączony, odejmowane są tylko zwroty zapisane przez `payments`.

Zamówienie **zwrócone w całości przed wystawieniem faktury** — zwroty są równe temu, co otrzymano,
i pokrywają całą kwotę zamówienia — nie jest fakturowane: nie ma już sprzedaży do udokumentowania.
Wystawienie zwraca `422 INVOICE_ORDER_REFUNDED` i nie pobiera numeru; automatyczne wystawianie
pomija zamówienie i zapisuje powód w logu. Zamówienie zwrócone tylko częściowo jest fakturowane,
z zatrzymaną kwotą jako zapłaconą. Zwroty pieniędzy za zwroty towaru i reklamacje rozliczone przed
fakturą się tu nie liczą: dokumentują je ich korekty, wystawiane zaraz po fakturze (poniżej).

**Pierwsza faktura VAT zamówienia dokumentuje sprzedaż tak, jak została dostarczona** (decyzja
księgowej z 2026-12-20, zgłoszenie #2787): każda pozycja zamówienia w zamówionej ilości, cały rabat
zamówienia, dostawa i dopłata za płatność, niezależnie od tego, co wróciło przed fakturą. Momentem
powstania obowiązku podatkowego była dostawa, więc **zwrot rozliczony przed fakturą** — rodzaju
*zwrot*, rozliczony zwrotem pieniędzy albo środkami na koncie, niezależnie od tego, czy pieniądze
zostały już wypłacone — dokumentuje faktura korygująca wystawiana zaraz po niej, jedna na sprawę
zwrotu, tak jak dla zwrotu rozliczonego po fakturze (*Faktury korygujące*, poniżej). Zamówienie
zwrócone w całości przed wystawieniem faktury jest fakturowane w całości i korygowane do zera albo
do tego, co zatrzymano jako opłatę. Faktura nie odejmuje zwrotu pieniędzy za taki zwrot od tego, co zapłacono:
rozlicza go korekta, a oznaczenie operatora *zwrócone* też go nie liczy. Wymiana i naprawa niczego
nie zmieniają. Gdy moduł `returns` jest wyłączony, korekta nie jest wystawiana. Faktury wystawione
przed 0.117.0 obejmowały tylko pozycje, które kupujący zatrzymał, i nie są zmieniane.

Wyjątkiem jest **przesyłka, której przyjęcia odmówiono i która nie została doręczona** (zgłoszenie
#2787). Operator oznacza taką sprawę zwrotu jako *Odmowa przyjęcia przesyłki — towar niedoręczony*
przed jej rozliczeniem (zob. *Zwroty*). Towar, który nie dotarł do kupującego, nie został sprzedany,
więc pierwsza faktura VAT pomija ilości, których przyjęcia odmówiono, razem z przypadającym na nie
rabatem oraz dostawą i dopłatą zwróconymi przy odmowie, a korekta za nie nie jest wystawiana: korekta
sprawy jest *niewymagana*, a jej zwrot pieniędzy liczy się na fakturze jako zwrócony, jak każdy inny.
Bez dostawy nie ma opłaty do naliczenia, więc przy odmowie przyjęcia przesyłki można
potrącić tylko odszkodowanie, dokumentowane notą księgową (zob. *Noty księgowe*), a faktura VAT
niczego za nią nie nalicza. Tak składane są tylko sprawy z odmową przyjęcia;
każdy inny zwrot jest nadal korygowany po fakturze. Zamówienie, którego przyjęcia odmówiono w całości,
nie ma sprzedaży do zafakturowania: wystawienie odpowiada `422 INVOICE_ORDER_REFUNDED` z
`details.reason` `returned_in_full`. Gdy zamówienie ma już fakturę VAT, odmowa jest korygowana jak
każdy zwrot, z nazwą wskazującą odmowę (*Faktury korygujące*, poniżej).

**Faktura proforma** jest wezwaniem do zapłaty, a nie dokumentem VAT, i nadal obejmuje tylko to, co
kupujący zatrzymał: każdą pozycję zamówienia w zamówionej ilości pomniejszonej o to, co zabrały
rozliczone zwroty zamówienia, bez pozycji zwróconej w całości, dostawę i dopłatę pomniejszone o to,
co z nich zwróciło odstąpienie konsumenta, oraz część rabatu przypadającą na zatrzymane towary. Nie
jest odrzucana dla zamówienia zwróconego w całości.

Operator wystawia ją przyciskiem *Wystaw proformę* w menu *Więcej* zamówienia albo przez API z
`kind: "proforma"`. Panel pokazuje przycisk, dopóki zamówienie nie ma faktury VAT ani proformy i nie
jest anulowane, a przed wystawieniem mówi, czy klient dostanie e-mail
(`GET …/invoices/email-on-issue`). Zamówienie ma jedną proformę: kolejne żądanie kończy się
odpowiedzią `409 PROFORMA_ALREADY_ISSUED` z numerem wystawionej w `details.number`, a dla zamówienia
anulowanego `409 PROFORMA_ORDER_CANCELLED`. Proforma zawsze dostaje własny numer sklepu i od razu
jest `ready`, także tam, gdzie faktury numeruje dostawca.

Gdy ustawienie *Proforma do zamówień płatnych przelewem* jest włączone
(`invoices.proforma.issue_on_order`, osobno dla kanału sprzedaży, domyślnie wyłączone), sklep sam
wystawia ją do każdego zamówienia złożonego z płatnością przelewem, niezależnie od tego, kto je
składa: kupujący, operator czy integracja. Inna metoda płatności nigdy jej nie wystawia, także gdy
zamówienie jest nieopłacone. Proforma powstaje po zapisaniu zamówienia, a przed napisaniem e-maila
z potwierdzeniem, więc podają ją i ten e-mail, i strona po złożeniu zamówienia. Jeśli nie da się jej
wtedy wystawić, zamówienie zostaje, kupujący dostaje konto sprzedawcy, a handler `afterCommit` akcji
`order.place` próbuje ponownie (`services/proforma-on-order.ts`). Zamówienie nigdy nie dostaje
dwóch. Przy włączonym `invoices.email.send_on_issue` ten sam handler wysyła ją e-mailem, raz: `invoices.emailed_at` przechowuje, kiedy dokument wysłano,
więc powtórzone zdarzenie ani proforma wysłana już przez operatora nie powodują drugiego. Zamówienie opłacone lub anulowane do tego czasu nie
dostaje proformy, a już wystawiona nie jest wysyłana. Zamówienie na kwotę 0 też jej nie dostaje.
Każde takie zamówienie zużywa numer proformy, także takie, które nie zostanie opłacone.

W kanale sprzedaży zamówienia muszą być uzupełnione: NIP, dane firmy i konto bankowe sprzedawcy.
Dopóki czegoś brakuje, sklep nie wystawia takiej proformy i nie próbuje ponownie: kupujący czyta, jak
zapłacić, tak samo jak przy wyłączonym ustawieniu, a strona zamówienia mówi, czego brakuje
(`GET …/proforma-on-order`), podobnie jak uwaga przy ustawieniu, która
nazywa pierwszy aktywny kanał, którego to dotyczy. Po uzupełnieniu danych wystaw
proformę do wcześniejszego zamówienia ręcznie.

Przy wyłączonym ustawieniu złożenie zamówienia nie zapisuje żadnego dokumentu. Do wersji 0.118.0 z każdym zamówieniem
zapisywana była pusta proforma w stanie `pending`. Te wiersze zostają, żadna lista faktur ich nie
pokazuje, a wystawienie proformy do zamówienia uzupełnia jego wiersz.

Menu *Więcej* zamówienia nazywa każdy plik PDF tym, czym jest: *PDF faktury* to faktura VAT,
*PDF proformy* to proforma.

**Dostawa i dopłata za płatność mają VAT towarów**, z którymi idą (zgłoszenie #904). Zamówienie
zapisuje, jak każda z nich dzieli się między stawki VAT towarów (zob. *VAT od dostawy i dopłaty za
płatność* w dokumentacji zamówień), a faktura, faktura proforma i ich PDF-y mają po jednej pozycji na
stawkę, dokładnie tak, jak je zapisano: wartość netto, stawka i część kwoty brutto. Zamówienie
złożone przed tą zmianą naliczyło je bez VAT i każdy dokument do niego, także wystawiony później,
ma je w pozycji ze stawką 0 %.

Gdy po zwrocie przy danej stawce VAT zostaje tylko dostawa lub dopłata, VAT tej stawki jest liczony
od kwoty brutto: 5,27 przy 23 % to 4,28 netto i 0,99 VAT. Netto × 23 % dałoby 0,98 i sumę różną
o 0,01 od zapłaconej. Pozostałe stawki na dokumencie są liczone od netto, i ta też, gdy tylko stoi
przy niej płatny produkt albo kwota potrącona przy zwrocie. **Integracja bierze VAT z `vatSummary`**
(`vatAmount` danej stawki) i nie wylicza go z wartości netto pozycji.

**Rabat jest w pozycjach towarów** (zgłoszenie #926). Pozycja pokazuje cenę jednostkową netto przed
rabatem, rabat netto (`discountNet`, kolumna *Rabat netto* w PDF-ie i na fakturze w panelu, widoczna
tylko wtedy, gdy któraś pozycja ma rabat) i wartość netto po rabacie, od której liczy się VAT.
Wartości netto i VAT według stawek dają sumę faktury bez pozycji wyrównującej. Korekta uznaje
przypadającą na zwróconą sztukę część wartości netto po rabacie. Zamówienie złożone przed tą zmianą
miało rabat odjęty od kwoty brutto: każdy dokument do niego ma dalej jedną pozycję rabatu ze stawką
0 % i tylko takie zamówienia ją mają.

**Pierwsza faktura VAT zamówienia czeka na rozliczany zwrot** (zgłoszenie #2903). Gdy rozliczenie
zwrotu do zamówienia rozpoczęto i nie dokończono, nie jest pewne, ile zwrócono, więc
`409 INVOICE_RETURN_UNFINISHED` odrzuca fakturę i wskazuje zwrot, który trzeba najpierw dokończyć
(`details.reference`, `details.returnCaseId`). Faktura proforma nie jest odrzucana. Faktura
automatyczna nie przepada: zamówienie jest zapisywane jako czekające (`invoice_deferred_issues`),
strona zamówienia mówi, na który zwrot czeka, a po jego zakończeniu faktura wystawia się i wysyła
e-mailem sama, niezależnie od tego, co wtedy mówi `invoices.auto_issue.trigger_status`. Sprawdzenie co
piętnaście minut (`invoices.deferred.sweep`), od najdłużej czekającej, obejmuje usuniętą decyzję i
nieudaną próbę. Faktura odrzucona z innego powodu czeka dalej: strona zamówienia pokazuje powód, a
dziennik zdarzeń podaje go raz. Kiedykolwiek zostanie wystawiona, sama czy przez operatora, jej **datą
sprzedaży jest dzień, w którym miała powstać**, w tej samej strefie czasowej
co każdy dzień na fakturze, więc czekanie przez koniec miesiąca nie przenosi sprzedaży na następny; datą
wystawienia jest dzień wystawienia. Operator,
który wystawi fakturę wcześniej, kończy czekanie; kończy je też zamówienie, za które zwrócono całość.
Gdy moduł `returns` jest wyłączony, nic nie czeka.

**Kwota zatrzymana przy zwrocie** — operator zatwierdził mniej niż domyślny zwrot — jest opłatą
albo odszkodowaniem, zależnie od tego, jak operator określi ją na pozycji zwrotu (zob. *Zwroty*).
**Opłata** jest częścią ceny towarów według ich stawki VAT (decyzja właściciela
z 2026-11-07): opłatą wliczoną w sprzedaż. Na fakturze VAT po prostu zostaje naliczona, bo korekta
zwrotu uznaje tylko to, co zwrócono, a pozycja korekty ją podaje, brutto: *Zwrot towaru (zwrot RMA-…
z dnia 2026-12-11; potrącono 2,30 PLN brutto: otwarte opakowanie): produkt*, gdzie podstawą jest
powód wpisany przez operatora (*opłata związana ze zwrotem towaru* na pozycji rozliczonej przed
0.117.0). To, o ile
obniżono zwrot pieniędzy za zwrot, bo reklamacja zwróciła już część wartości pozycji (limit pozycji),
to pieniądze z reklamacji, a nie opłata, i nie jest podawane. Faktura proforma nalicza zatrzymaną
kwotę w osobnej pozycji *Kwota zatrzymana przy zwrocie: produkt* (`line_kind: retained`) według
stawki VAT tej pozycji; jej wartość netto to ta, przy której wiersz VAT stawki równa się kwocie
brutto zatrzymanych towarów powiększonej o tę kwotę, według tej samej metody liczenia VAT dla każdej
stawki. Zatrzymana kwota nie niesie części rabatu zamówienia: zwrócone towary oddają całą swoją
część. **Odszkodowanie** jest poza VAT: korekta uznaje zwrócone towary w całości, jakby niczego nie
zatrzymano, a kwotę dokumentuje nota księgowa (poniżej).

### Noty księgowe

Nota księgowa dokumentuje odszkodowanie albo karę umowną potrąconą na pozycji zwrotu, od 0.117.0
(issue #2787). Nie jest dokumentem VAT: nie ma stawki VAT, wartości netto ani zestawienia VAT i
nigdy nie jest fakturą. Moduł `returns` prosi o nią, gdy rozliczenie zatrzymuje odszkodowanie,
przez `debitNotePort`, a ten moduł sprawdza ją przed jakimkolwiek ruchem pieniędzy i wystawia po
zwrocie pieniędzy i po korekcie. Jedna nota na sprawę zwrotu, jedna pozycja na pozycję zamówienia,
każda z numerem RMA sprawy, produktem i powodem podanym przez operatora; przy odmowie przyjęcia
przesyłki *Odszkodowanie za nieodebranie przesyłki — zwrot RMA-…: produkt*. Nota wystawiona po
usunięciu danych klienta nie ma już powodu, więc jej pozycja podaje zamiast niego *związane ze
zwrotem towaru* (`debitNote.reasonGeneric`). Nota zapisuje
sprzedawcę i nabywcę tak jak w zamówieniu, numer zamówienia, sprawę, dzień jej rozliczenia oraz
fakturę VAT i fakturę korygującą zamówienia, jeśli istnieją; nota wystawiona przed pierwszą fakturą
VAT nie wskazuje żadnej z nich. Podaje, że została rozliczona potrąceniem ze zwrotem.

- **Zapłacone.** Kupujący zapłacił odszkodowanie i nie dostał go z powrotem, a mimo to nie jest ono
  zapłatą na poczet dokumentów VAT zamówienia: faktura VAT wykazuje jako zapłacone to, co otrzymano,
  pomniejszone o zwroty i o odszkodowania ze zwrotów zamówienia (decyzja księgowej z 2026-12-21).
  Faktura pomniejszona o korekty to więc to, co kupujący zapłacił, pomniejszone o zwroty i o
  odszkodowania.
- **Odmowy.** Nota bez pozycji albo z pozycją bez kwoty jest odrzucana z `422 DEBIT_NOTE_EMPTY`
  (`details.returnCaseId`); sprzedawca bez danych firmy — tą samą odmową co faktura. Przed
  rozliczeniem każda z tych odmów zatrzymuje rozliczenie i nic nie jest wystawiane.
- **Ponowne żądanie.** Zapytany ponownie o notę dla sprawy, moduł odpowiada notą już wystawioną,
  jeśli jej kwoty są tymi, o które proszono: ta sama kwota na każdej pozycji zamówienia i ta sama
  suma. Inne kwoty są odrzucane z `422 DEBIT_NOTE_AMOUNT_CHANGED` (zgłoszenie #2903), zarówno przed
  rozliczeniem, jak i przy wystawieniu, i nic nie jest wystawiane. Komunikat podaje numer, sumę i
  kwotę każdej pozycji wystawionej noty; `details` zawierają je jako `debitNoteId`, `number`,
  `currency`, `total`, `lines` i `lineAmounts`, obok `requestedTotal` i `requestedLines`. Wystawiona
  nota nigdy się nie zmienia. Rozliczenie, które nie zatrzymuje odszkodowania, pyta zamiast tego
  `validateNoNoteForReturn`: sprawa bez noty nie dostaje żadnej odpowiedzi, a sprawa z wystawioną
  notą jest odrzucana z tym samym kodem, `requestedTotal` `0.00` i bez `requestedLines`. Pierwsza
  nota bez pozycji nadal daje `DEBIT_NOTE_EMPTY`.
- **Odczyt.** **Faktury → Noty księgowe** wyświetla noty od najnowszych, ze sprawą, zamówieniem i
  kwotą, i pobiera PDF każdej z nich; paleta poleceń otwiera tę listę (*Noty księgowe*). Posiadacz
  `invoices:read` widzi noty zamówień w swoim zasięgu, tak jak faktury. Sprawa zwrotu wskazuje swoją
  notę, także na stronie kupującego, skąd pobiera ją każdy, kto może zobaczyć zamówienie
  (`GET /api/v1/orders/:id/debit-notes/:noteId/pdf`). Nota nigdy nie trafia na listę faktur ani
  między faktury zamówienia, a żaden czytelnik faktur, taki jak `invoiceReadPort`, jej nie wymienia.
- **Bez zdarzenia.** Wystawienie noty niczego nie emituje: nic poza modułem faktur — księga ani
  e-fakturowanie — nie może jej wziąć za fakturę.
- **Języki.** Nota jest w językach faktury VAT, której dotyczy, a jej pozycje nazywają produkty tak jak
  ta faktura. Nota wystawiona przed pierwszą fakturą VAT ma języki, które miałaby ta faktura, i nazwy
  zachowane w zamówieniu (zob. *Języki faktury*). Języki są zapisane na nocie (`primaryLanguage`,
  `secondaryLanguage` oraz `secondaryName` na pozycji). Powód wpisany przez operatora jest drukowany w
  obu językach tak, jak go wpisano. Nota wystawiona przed tą zmianą albo do faktury sprzed dwóch
  języków jest tylko po polsku.
- **PDF.** Stały układ, rysowany na żądanie; żaden szablon dokumentu nie ma zastosowania. W dwóch
  językach etykiety stoją obok siebie, a w tabeli i pod każdym zdaniem drugi język stoi w osobnym
  wierszu, mniejszym drukiem. Teksty noty w kolejnym języku to klucze zaczynające się od `debitNote.` i
  `pdf.` na ekranie *Tłumaczenia*; do czasu ich uzupełnienia są po angielsku. Nota zachowuje etykiety,
  z którymi ją wystawiono, tak jak faktura.

**Reklamacja, za którą zwrócono pieniądze przed wystawieniem faktury**, jest obniżką ceny udzieloną
po dostawie. Faktura VAT nalicza towary w pełnej wartości, a faktura korygująca reklamacji jest
wystawiana zaraz po niej, tak jak dla reklamacji rozliczonej po wystawieniu faktury (*Faktury
korygujące*, poniżej): wskazuje fakturę, ma jej datę sprzedaży i obniża towary według ich stawki VAT.
Liczy się każda reklamacja rozliczona zwrotem pieniędzy albo środkami na koncie, niezależnie od tego,
czy pieniądze zostały już wypłacone; reklamacja jeszcze nierozliczona, odrzucona, anulowana albo
rozwiązana wymianą lub naprawą niczego nie zmienia. Faktura nie odejmuje zwrotu za taką reklamację od
tego, co zapłacono: rozlicza go korekta. Przy zamówieniu opłaconym przez bramkę płatności dotyczy to
zwrotu w każdym stanie, i tylko do kwoty, którą bramka zapisała ponad inne zwroty zamówienia: zwrot,
którego bramka jeszcze nie zgłosiła, albo wypłacony przez nią później ręcznie, nigdy nie jest
odejmowany dwa razy ani pokazywany jako nadpłata. Tak samo liczy się reklamacja rozliczona przed
0.116.0, której sprawa podaje, że faktura korygująca nie była wymagana. Na przykład z 3 × 10,00 i 1 × 20,00 netto przy 23 % (zapłacono
61,50) reklamacja zwraca 12,30 w pierwszej pozycji: faktura wynosi 61,50, zapłacono 61,50, a korekta
wystawiona zaraz po niej uznaje 10,00 netto i 2,30 VAT.

Wystawienie faktury odpowiada, co stało się z tymi korektami: `corrections` w odpowiedzi wymienia
każdą wystawioną (`issued`: jej sprawę, identyfikator i numer faktury) i każdą nieudaną (`failed`: jej
sprawę i kod błędu odmowy). Korekta, której nie da się wystawić, nie cofa faktury, tak jak żaden
inny błąd po zapisaniu faktury: wystawienie nadal odpowiada `201` i nadal wysyła e-mail z fakturą, z
jednym wpisem `failed`, którego sprawa to `null`, gdy błąd nie dotyczy jednej sprawy —
`MODULE_DISABLED`, gdy w międzyczasie wyłączono `returns`. Zwrot za reklamację
zapisuje wtedy fakturę korygującą jako nieudaną, a operator z uprawnieniem `returns:write` wystawia ją
ze sprawy po usunięciu przyczyny (*Wystaw fakturę korygującą*). Dopóki faktury nie ma, sprawa
informuje, że korekta na nią czeka.

**Faktura proforma** wystawiona po takiej reklamacji pokazuje ją jako obniżkę ceny w osobnej pozycji
*Obniżka ceny (reklamacja): produkt* (`line_kind: price_reduction`). Pozycja ma ilość 0, stawkę VAT i
jednostkę produktu oraz ujemną wartość: pieniądze z reklamacji, z wartością netto wyliczoną tak, by
wiersz VAT stawki był kwotą brutto zatrzymanych towarów pomniejszoną o te pieniądze, według tej samej
metody liczenia VAT dla każdej stawki. Jej cena jednostkowa to ta wartość netto rozłożona na zatrzymane
sztuki, wyłącznie informacyjnie. Nie niesie części rabatu zamówienia. W każdej pozycji zamówienia to,
co zatrzymano przy zwrocie, i to, co zwróciła reklamacja, są rozliczane w jedną pozycję: *Kwota
zatrzymana przy zwrocie*, gdy zatrzymano więcej, obniżka ceny, gdy więcej zwrócono, i żadna pozycja,
gdy się znoszą. Zwrot, który nadal czeka na osobę, jest zdejmowany z faktury proforma, zanim zostanie
odjęty od tego, co zapłacono, więc do czasu wypłaty faktura proforma pokazuje go jako nadpłatę.

### Faktury korygujące

Zwrot albo reklamacja rozliczone zwrotem pieniędzy lub środkami na koncie **po** wystawieniu faktury
dostają fakturę korygującą (`kind: correction`), jedną na sprawę. Korekta uznaje kwoty brutto
według stawki VAT pozycji faktury, którą koryguje, i nigdy więcej niż to, co z faktury pozostało.
Wymiana albo naprawa nie przenosi pieniędzy i nie powoduje korekty.

Od wydania 0.117.0 (zgłoszenie #2819) ta korekta jest **obowiązkowa** po fakturze VAT wystawionej
przez ten moduł (`origin: platform`): rozliczenie w module *Zwroty* nie może jej wyłączyć i odrzuca
`createCorrectiveInvoice: false` z `422 VALIDATION_FAILED`, `details.code`
`corrective_invoice_required` (art. 106j ust. 1 ustawy o VAT: wystawioną fakturę, której podstawa
opodatkowania maleje, się koryguje). Fakturę zaimportowaną z ERP (`origin: erp_import`) koryguje
się tam, gdzie ją wystawiono, więc tam pozostaje wybór operatora. Faktura VAT wystawiona przez ten
moduł nigdy nie jest edytowana ani anulowana w miejscu: żadna trasa ani komenda nie zmienia jej
pozycji, kwot ani numeru, gdy ma stan `ready`, a korekta jest jedynym sposobem zmiany jej wartości.
Rekordy `invoiceReadPort` zawierają `origin`, więc moduł, który je czyta, odróżnia oba przypadki.

**Zwrot** uznaje towary, które wróciły. Jego pozycja podaje zwrot i dzień jego rozliczenia w strefie
czasowej kanału sprzedaży albo w `returns.time_zone`, jeśli podano ją tam, nigdy dzień przyjęcia towaru: *Zwrot towaru (zwrot RMA-… z dnia
2026-12-11): produkt*, a gdy coś zatrzymano — opłatę i jej podstawę, brutto (zob. wyżej). Gdy pozycja
wróciła w całości przed pierwszą fakturą po reklamacji na nią, sprawa zwrotu, która ją dopełnia,
wystawia jedną korektę, uznającą razem jej zwrot pieniędzy i pieniądze z reklamacji, o nazwie *Zwrot
towaru po reklamacji (reklamacja RMA-… uzgodniona 2026-12-03; zwrot RMA-… z dnia 2026-12-11):
produkt*; ta reklamacja nie dostaje własnej korekty dla tej pozycji. **Przesyłka, której przyjęcia
odmówiono i która nie została doręczona**, rozliczona po fakturze, zeruje swój towar tak samo, a jej
pozycja wskazuje odmowę, nigdy przyjęcie towaru: *Odmowa przyjęcia przesyłki (zwrot RMA-… z dnia
2026-12-12): produkt*, a na fakturze po angielsku *Delivery refused (return RMA-… of 2026-12-12):
product*; datą jest znów dzień rozliczenia sprawy w tej strefie. Na fakturze wystawionej przy metodzie VAT liczonego dla każdej
stawki korekta wynika z tego, co faktura zatrzymuje:

- Gdy sprawa zwraca kwotę domyślną, faktura zatrzymuje w każdej stawce dokładnie VAT od sumy wartości
  netto zatrzymanych ilości: te same kwoty, które pokazałaby faktura wystawiona po zwrocie. Na
  przykład zwrot jednej sztuki z 3 × 10,01 netto przy 23 % (36,94 brutto) zwraca 12,32, a korekta
  uznaje 10,01 netto i 2,31 VAT, więc zostaje 20,02 netto i 4,60 VAT.
- Gdy operator zatwierdził niższą kwotę, faktura zatrzymuje resztę kwoty brutto w tej stawce,
  podzieloną na netto i VAT według tej samej reguły. Dla niektórych kwot żadna wartość netto nie daje
  dokładnie tej kwoty brutto (na przykład 6,00 z 12,32 przy 23 %). Wtedy sama korekta stosuje
  regułę, a to, co zatrzymuje faktura, może różnić się od niej o 0,01 w tej stawce aż do następnej
  korekty. Pieniądze zawsze zgadzają się co do grosza.
- Na zamówieniu, którego rabat nie ma VAT, cała część rabatu, która przypadała na zwrócone towary, jest uznawana z powrotem w
  pozycji 0 %, niezależnie od zatwierdzonej kwoty, a towary są uznawane w wysokości zatwierdzonej
  kwoty powiększonej o tę część. To, co zatrzymano, zostaje na fakturze według stawki VAT towarów,
  tak jak pokazuje to faktura wystawiona po zwrocie. Na przykład przy 3 × 10,01 przy 23 % z rabatem
  6,94 zatwierdzenie 5,00 za jedną sztukę uznaje 5,94 netto i 1,37 VAT przy 23 % oraz −2,31 przy
  0 %, razem 5,00, i zostawia 24,09 netto i 5,54 VAT przy 23 % oraz −4,63 przy 0 %. Korekty
  wystawione przed 0.116.0 uznawały część proporcjonalną do zatwierdzonej kwoty i się nie zmieniają.
- Dostawa i dopłata za płatność są uznawane tylko przy odstąpieniu konsumenta: zwrocie, który
  zamyka odstąpienie od zamówienia B2C. Każda jest uznawana w osobnej pozycji (`lineKind`
  `delivery` albo `payment_surcharge`), nazwanej jak pozycja faktury i z jej stawką VAT,
  na kwotę zwróconą w rozliczeniu. Opłata, którą faktura wykazuje w kilku stawkach, jest uznawana
  w każdej z nich, proporcjonalnie do tego, co faktura jeszcze w niej nalicza. Po odstąpieniu od całego zamówienia faktura po korekcie wynosi
  zero. Korekta, która uznałaby więcej z opłaty, niż faktura jeszcze za nią nalicza, jest odrzucana
  z `422 INVOICE_CORRECTION_EXCEEDS_CHARGE_REMAINING` (`details.code` to opłata, `delivery` albo
  `payment_surcharge`, wraz z `remaining` i `currency`), zanim zostaną przekazane
  jakiekolwiek pieniądze. Zwroty klientów firmowych nigdy ich nie uznają.

**Reklamacja** rozliczona pieniędzmi jest **obniżką ceny**: kupujący zatrzymuje towary, więc obniża się
ich cena, a żadna ilość nie wraca. Pozycja korekty nazywa się *Uznana reklamacja (RMA-… uzgodniona
2026-12-10) – obniżka ceny: produkt* na fakturze polskiej i *Accepted complaint (RMA-… agreed
2026-12-10) – price reduction: produkt* na angielskiej, z dniem rozliczenia reklamacji, i ma ilość 0. Korekta jest ujmowana
w okresie rozliczeniowym VAT, w którym została wystawiona; data uznania reklamacji jest podana w jej
przyczynie. Jej wartość netto to obniżka, a cena jednostkowa to obniżka rozłożona na sztuki, które
nadal są na fakturze. Nie uznaje rabatu, bo rabat zostaje przy zatrzymanych towarach, i nie zmniejsza
ilości, od której liczony jest późniejszy zwrot tej samej pozycji. Dla integracji, która czyta pozycje
faktur: na korekcie i fakturze proforma pozycja z ilością 0 i niezerową wartością netto to obniżka
ceny, a jej wartością są jej wartości netto i brutto. Faktura VAT nigdy jej nie zawiera.

**Przyczyna i powód korekty.** Korekta wystawiona od wersji 0.117.0 podaje raz, dla całego dokumentu,
dlaczego koryguje i co ją spowodowało:

- `correctionReason` — przyczyna jej pozycji bez produktu, z tych samych sformułowań i w języku
  głównym faktury (w drugim: `secondaryCorrectionReason`): *Zwrot towaru (zwrot RMA-… z dnia 2026-12-11)* dla zwrotu, *Uznana reklamacja (RMA-…
  uzgodniona 2026-12-10) – obniżka ceny* dla reklamacji. Pozycje podające różne przyczyny (na
  przykład potrącenie na jednej z nich) dają każdą przyczynę raz, połączone znakami `; `. Tekst ma
  najwyżej 256 znaków, tyle, ile ustrukturyzowana e-faktura mieści w przyczynie korekty. Dłuższy
  najpierw wymienia mniej reklamacji, które obejmuje zwrócona pozycja, kończąc ich listę na `…`, i
  zawsze zachowuje zwrot i jego dzień. Jeśli nadal jest za długi, zachowuje tyle całych przyczyn, ile
  się zmieści, i kończy się na `; …`, więc żadna przyczyna nie jest ucinana w środku. Korekta, która
  uznaje tylko dostawę albo dopłatę, podaje swój zwrot. Wywołujący, który nie przekazuje dnia zwrotu,
  dostaje to samo sformułowanie bez dnia, na przykład *Zwrot towaru (zwrot RMA-…)*, więc każda
  korekta wystawiona od wersji 0.117.0 ma przyczynę. Opłata jest podawana ogólnym sformułowaniem,
  *…; potrącono 2,00 PLN brutto: opłata związana ze zwrotem towaru)*, nawet gdy pozycja nazywa ją
  powodem wpisanym przez operatora: ten swobodny tekst zostaje na pozycji, nigdy w przyczynie ani w
  zdarzeniu. Odszkodowanie potrącone przy zwrocie nie jest tu nazywane, bo korekta uznaje towar w
  całości: przyczyną jest zwrot albo odmowa przyjęcia, a powodem `return` albo `refused_parcel`.
- `correctionCause` — `return`, `complaint`, `refused_parcel` albo `mixed`, gdy dotyczy więcej niż
  jedno, na przykład pozycja zwrócona w całości po reklamacjach, które obejmuje. Później mogą dojść
  kolejne wartości. Odbiorca, który trafi na nieznaną wartość, traktuje korektę jak `mixed` i czyta
  jej przyczynę.

PDF drukuje przyczynę zaraz pod tytułem, jako *Przyczyna korekty: …* na fakturze polskiej
(`pdf.label.correctionReason`). Oba pola są w szczegółach faktury w panelu, w rekordzie
`invoiceReadPort` i w ładunku `invoice.corrected.v1`, do odczytu przez producenta e-faktur. Korekta
wystawiona przed wersją 0.117.0 i każdy inny rodzaj faktury mają w obu `null`, a nic nie jest
uzupełniane później.

Korekta, która uznałaby w jednej stawce VAT więcej towarów, niż faktura nadal w niej nalicza, jest
odrzucana z `422 INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING` (`details`: `taxRate`, `vatRatePercent`,
`remaining`, `currency`), zanim zostaną przeniesione jakiekolwiek pieniądze.

Pozostałe odmowy wystawienia faktury i korekty (zgłoszenie #633; każda była wcześniej
`VALIDATION_FAILED`):

| Odmowa | Kod | `details` |
| --- | --- | --- |
| NIP sprzedawcy i dane firmy nie są skonfigurowane | `422 INVOICE_SELLER_DATA_MISSING` | `setting` |
| Korekta w innej walucie niż korygowana faktura | `422 INVOICE_CORRECTION_CURRENCY_MISMATCH` | `requestedCurrency`, `invoiceCurrency`, `originalInvoiceId` |
| Suma korekty wyższa niż to, co uznają jej pozycje i opłaty, albo (`details.code: below_charges`) niższa niż same opłaty | `400 INVOICE_CORRECTION_TOTAL_EXCEEDS_LINES` | `total`, `linesTotal`, `currency` |
| Korekta bez pozycji i bez opłaty, która niczego by nie korygowała (zgłoszenie #2787); numer nie jest pobierany, niezależnie od tego, kto o nią prosi | `422 INVOICE_CORRECTION_EMPTY` | `originalInvoiceId` |

**Kwota do zapłaty** to kwota brutto pomniejszona o to, co zapłacono, i nigdy nie jest ujemna. Gdy
zapłacono więcej niż kwota brutto, do zapłaty jest 0, a faktura podaje różnicę jako **nadpłatę**
(`overpayment` w API, wiersz *Nadpłata* na ekranie panelu i na PDF — etykieta jest ustawieniem
bloku podsumowania i tam można ten wiersz ukryć).

Korekta, która zmniejsza kwotę, nie wzywa do zapłaty (zgłoszenie #3282): jej kwota do zapłaty wynosi
0, a `reductionAmount` podaje, o ile zmniejsza ona kwotę brutto. Taka jest każda korekta wystawiona
przez platformę; korekta zaimportowana jest taka, gdy jej suma jest ujemna, a przy sumie dodatniej
zwiększa kwotę i zachowuje kwotę do zapłaty. `correctedInvoice` wskazuje korygowaną fakturę: jej
numer, datę wystawienia i, gdy jest zapisany, numer KSeF. Ekran panelu podaje odnośnik do niej
i pokazuje zmniejszenie zamiast wierszy *Zapłacono* i *Do zapłaty*. Zapisane kwoty zachowują wartości
i znaki.

Gdy system księgowy zgłosi, że dokument jest zapłacony, platforma zapisuje jego kwotę brutto jako
zapłaconą (`paidTotal`). Korekta, która zmniejsza kwotę, nie jest zapisywana jako zapłacona
(zgłoszenie #3306): to pieniądze do oddania, a ich zwrot zapisuje się przy płatności i przy zwrocie
towaru. Komunikat pozostaje widoczny jako wpis o dokumencie w dzienniku audytu,
`invoice.vendor_paid_not_applied`. Zaimportowana korekta, która zwiększa kwotę, jest zapisywana jako
zapłacona, tak jak faktura.

PDF takiej korekty drukuje, w języku dokumentu, *Dotyczy faktury: … z dnia …* pod tytułem, *Numer KSeF
faktury korygowanej*, gdy ten numer jest zapisany, oraz *Kwota zmniejszenia (na korzyść nabywcy)*
zamiast wierszy zapłacono, do zapłaty, nadpłata i razem. Przełączniki i etykiety tych wierszy w bloku
podsumowania jej nie dotyczą. Treść nie mówi, czy pieniądze już zwrócono, więc dokument brzmi tak samo
każdego dnia. Korekta wystawiona przed wprowadzeniem tej treści zachowuje wydruk, z którym została
wystawiona (`correctionWording: null`).

## Zamówienia opłacane przez płatnika powiązanego {#orders-paid-by-a-related-payer}

Zamówienie złożone z płatnikiem powiązanym (moduł *Related payers*) ma migawkę danych rozliczeniowych
płatnika, więc faktura jest wystawiana na płatnika. Rejestr faktur zapisuje ją przy płatniku —
`payerOrganizationId ?? organizationId` — a zasięg listy faktur w panelu i jej filtr
*Organizacja na fakturze* używają tego samego wyrażenia, więc taka faktura widnieje przy płatniku, a
nie przy kupującym. Płatnik pobiera ją przez swój widok zamówienia tylko do odczytu.

## Encje

`Invoice` (numer, `kind ∈ {invoice, proforma, correction, wz}`, `status ∈ {pending, ready, cancelled}`,
`origin ∈ {platform, erp_import}`, daty wystawienia, sprzedaży i płatności, waluta i sumy; niezmienna
od statusu `ready`, zmieniana wyłącznie korektą).

`Invoice` zapisuje też języki, w których ją wystawiono (`primaryLanguage`, `secondaryLanguage`), oraz
metodę płatności i przyczynę korekty w drugim z nich; `InvoiceLine` zapisuje w nim nazwę i jednostkę.
Migracja `20261226T120551_invoices_two_languages.ts` dodaje te kolumny, z `null` w każdym istniejącym
wierszu; jej wycofanie je usuwa.

`DebitNote` i `DebitNoteLine` (nota księgowa i jej pozycje, niezmienne od wystawienia; zob. *Noty
księgowe*).

`InvoiceDeferredIssue` (`invoice_deferred_issues`: zamówienie, którego automatyczna faktura VAT czeka
na zwrot; usuwane razem z wystawieniem faktury).

`InvoiceLine` (niezmienny zapis jednej pozycji z chwili wystawienia). Jej `lineKind`
mówi, czym jest pozycja: `goods`, `delivery`, `payment_surcharge`, `discount`,
`retained` (kwota zatrzymana przy zwrocie) na fakturze i fakturze proforma lub `price_reduction`
(reklamacja zwrócona przed wystawieniem faktury proforma) na fakturze proforma.
Zapisuje go każda pozycja dokumentu, także korekty; nie zmienia żadnej kwoty. Pozycja wystawiona,
zanim zapisywano rodzaje, ma `null` i jest rozróżniana jak dotąd: po tym, czy wskazuje pozycję
zamówienia, po ilości i po znaku kwoty. Dostawa i dopłata za płatność mają po jednej pozycji na
stawkę VAT, w której je naliczono, więc dokument może mieć kilka pozycji tego samego rodzaju.

Szczegóły faktury (`InvoiceDetail` w `@endora-commerce/contracts`, zwracane przez
`GET /api/v1/admin/invoices/:id` i przekazywane do renderowania PDF) publikują oba zapisane pola
w każdej pozycji faktury, faktury proforma i korekty: `orderItemId` (pozycja zamówienia, z której
wystawiono pozycję faktury, albo `null`) i `lineKind` (rodzaj opisany wyżej albo `null`). Obniżka
ceny wskazuje przez `orderItemId` pozycję towaru, którą obniża: pozycję towaru z tym samym
`orderItemId` na tej samej fakturze proforma albo, w przypadku korekty, na dokumencie korygowanym.
Odbiorca szczegółów faktury, np. serializer e-faktury lub eksport do ERP, łączy je po
`orderItemId`, a nie po nazwie pozycji, którą może zmienić nadpisanie tłumaczenia. Oba pola są
w schemacie opcjonalne, więc producent spoza tego modułu może je pominąć.

## Numeracja

Dwie cechy numeru faktury pozornie sobie przeczą — obie są zamierzone:

- **kolejny numer** jest pobierany osobno dla każdej trójki `(kanał sprzedaży, rodzaj, rok)`, bez
  luk, z blokadą wiersza — `invoice_number_counters`;
- **numer faktury** jest unikalny w całej platformie — `invoices_number_unique`.

Pierwsze w drugie zamienia wzorzec zapisany w ustawieniu dla każdego rodzaju dokumentu, które może
mieć wartość osobną dla kanału sprzedaży:

| Rodzaj | Ustawienie | Wartość domyślna |
| --- | --- | --- |
| Faktura VAT | `invoices.numbering.invoice.pattern` | `FV {seq}/{channel}/{YYYY}` |
| Faktura proforma | `invoices.numbering.proforma.pattern` | `PRO {seq}/{channel}/{YYYY}` |
| Korekta | `invoices.numbering.correction.pattern` | `KOR {seq}/{channel}/{YYYY}` |
| Nota księgowa | `invoices.numbering.debit_note.pattern` | `NK {seq}/{channel}/{YYYY}` |

Noty księgowe domyślnego kanału systemowego zaczynają od `NK {seq}/{YYYY}`, tak jak jego faktury
zachowują swój dotychczasowy kształt.

### Znaczniki

| Znacznik | Zamieniany na |
| --- | --- |
| `{seq}` | pobrany kolejny numer |
| `{seq:N}` | to samo, uzupełnione zerami do szerokości `N` |
| `{channel}` | `code` kanału sprzedaży, wielkimi literami |
| `{YYYY}` / `{YY}` | rok daty wystawienia, 4 lub 2 cyfry |
| `{MM}` | miesiąc daty wystawienia |

Reszta to stały tekst. `code` kanału jest niezmienny i unikalny, więc numeru już wygenerowanego z
`{channel}` nie unieważni zmiana nazwy kanału; po obu stronach znacznika zostaw separator, bo
`FV {channel}{seq}` zaciera granicę między dwoma polami o zmiennej długości i daje `FV A12` zarówno
dla (`a1`, 2), jak i (`a`, 12).

### Trzy odmowy i która z nich jest gwarancją

Ponieważ numeracja kolejna jest osobna dla każdego kanału, a numer faktury nie, dwa kanały, których
wzorce mogą dać ten sam ciąg znaków, to kolizja, która tylko czeka, by się wydarzyć. Między nią a
dokumentem trafiającym do klienta stoją trzy warstwy:

1. **Domyślny wzorzec zawiera `{channel}`**, więc utworzenie kanału sprzedaży nie przygotowuje
   kolizji. Domyślny kanał systemowy jest raz, przy starcie, przypisywany do historycznego wzorca
   `FV {seq}/{YYYY}` — seria numerów istniejącego wdrożenia nie zmienia postaci — i tylko dopóki
   nikt nie skonfigurował tego ustawienia.
2. **`400 INVOICE_NUMBER_PATTERN_COLLIDES`** przy zapisie ustawień, ze wskazaniem kanału, z którym
   wzorzec koliduje. Odrzuca *możliwą* kolizję: przy zapisie konfiguracji nic jeszcze nie jest
   zagrożone, więc ostrożna odmowa kosztuje tylko jedną poprawkę.
3. **`409 INVOICE_NUMBER_ALREADY_ISSUED`** przy wystawianiu, ze wskazaniem kanału, który już ma
   ten numer. To jest gwarancja — jedyny punkt kontroli, przez który przechodzi każdy numer — i
   odrzuca tylko *rzeczywisty* duplikat. Transakcja jest wycofywana, więc pobrany numer kolejny
   wraca i nie powstaje luka.

Wdrożenie, które już ma kolidującą konfigurację, jest zgłaszane przy starcie, raz dla każdej
kolidującej pary, i **nie jest blokowane**: dającą się naprawić pomyłkę w konfiguracji faktur nie
można zamieniać w awarię storefrontu.

## Zanim go odinstalujesz {#before-you-uninstall}

Najpierw dokończ każde rozpoczęte rozliczenie zwrotu (zob. *Rozliczenie
rozpoczęte i niedokończone* w *Zwrotach*). Zwykłe
`module:uninstall` zachowuje zapis o tym, która faktura korygująca należy do którego zwrotu: zainstaluj wtedy moduł ponownie i dokończ
rozliczenie. Nigdy nie odinstalowuj go z `--hard`, gdy jakieś rozliczenie jest
rozpoczęte: zapis o tym, co wystawiono dla zwrotu, zostaje usunięty i nie da się go przywrócić.

## W dzienniku audytu

Wystawienie faktury i wystawienie korekty to każde jeden wpis w dzienniku audytu całej
platformy (`invoice.issued`, `invoice.corrected`). Ten dziennik czyta każdy, kto ma
`audit_log:read`, bez względu na to, które organizacje widzi, dlatego wpis nazywa dokument i nie
zawiera żadnej kwoty: jego numer, rodzaj, zamówienie, kanał sprzedaży, a przy korekcie — fakturę
pierwotną, liczbę pozycji obniżających cenę i rodzaje skorygowanych opłat (`chargeKinds`). Kwoty
są na samej fakturze. Wpisy zapisane przed tą zmianą zachowują kwoty, z którymi zostały zapisane.

Każdy dokument jest wystawiany jako polecenie (Command), dlatego jego wpis zapisuje się w tej samej
transakcji co dokument, jego pozycje i numer: wystawiony dokument zawsze ma swój wpis, a odrzucone
wystawienie nie zostawia ani dokumentu, ani wpisu. Wpis wskazuje operatora, w którego imieniu
wykonano operację: tego, kto wystawił fakturę, tego, kto rozliczył zwrot, do którego należy
korekta, albo tego, czyja zmiana statusu zamówienia uruchomiła automatyczne wystawienie.
Wystawienie bez operatora, na przykład po zmianie statusu wykonanej przez zadanie w tle, zapisuje
wpis bez operatora.

Automatyczna faktura, która zaczyna czekać na zwrot, to `invoice.auto_issue_deferred` z
identyfikatorami zamówienia i zwrotu albo z kodem tego, co ją odrzuca, gdy żaden zwrot już nie
przeszkadza; czekanie zakończone bez faktury to
`invoice.auto_issue_withdrawn` z kodem przyczyny.

Komunikat z systemu księgowego, że korekta zmniejszająca kwotę jest zapłacona, to jeden wpis,
`invoice.vendor_paid_not_applied`, z numerem korekty, rodzajem, zamówieniem i fakturą pierwotną. Nie
ma operatora i niczego nie zmienia w dokumencie.

Wystawienie noty księgowej to jeden wpis, `debit_note.issued`, z numerem noty, zamówieniem, sprawą
zwrotu, kanałem sprzedaży i liczbą pozycji, nigdy z kwotą ani powodem.

## Punkty rozszerzenia

- **Schemat numeracji** — `services/invoice-number-generator.ts` zamienia wzorzec na numer
  (`formatInvoiceNumber`) i pobiera numer kolejny; `services/invoice-number-collisions.ts`
  rozstrzyga, czy dwa kanały mogą dać ten sam ciąg znaków. Dodaj znacznik w pierwszym pliku, a
  zestaw przykładów sprawdzanych w drugim go uwzględni.
- **E-fakturowanie** — dla KSeF, Peppol i podobnych systemów podłącz adapter wysyłki, który obsługuje
  zdarzenia `invoice.issued.v1`.

## Szablony PDF

Układy PDF faktur projektuje się w **Szablonach dokumentów → Faktura** (otwiera je zakładka
**Szablony** w **Fakturach**; dawne adresy `/invoices/templates` przekierowują tam). Paletę szablonu
faktury tworzą bloki faktury — nagłówek, strony, pozycje, podsumowanie VAT, sumy, uwagi, odstęp,
separator, logo, stopka — oraz bloki, które dla faktur udostępniają inne zainstalowane moduły (sekcja
KSeF). Każdy PDF faktury — pobierany przez administratora i przez klienta, generowany ponownie oraz
dołączany do e-maila z fakturą — powstaje z domyślnego szablonu faktury kanału sprzedaży faktury,
a w jego braku z domyślnego szablonu dla wszystkich kanałów, a w jego braku z wbudowanego układu
faktury. PDF faktury jest drukowany w językach faktury (zobacz *Języki faktury*).

Na fakturze w dwóch językach każda etykieta jest drukowana w obu, `Data wystawienia / Issue date`,
a w tabelach drugi język stoi w osobnym wierszu pod pierwszym, mniejszym drukiem: w nagłówkach kolumn,
nazwach pozycji i jednostkach. Tekst taki sam w obu językach jest drukowany raz. Kwota słownie i format liczb są w języku głównym. Kwota słownie jest zapisywana po polsku, gdy
językiem głównym jest polski, a dla każdego innego po angielsku, i nie zmienia jej ekran Tłumaczenia:
liczbę zapisuje się słowami według gramatyki języka, a nie gotowym zwrotem, więc każdy język wymaga
własnych reguł na platformie. Etykieta wpisana
w szablonie jest drukowana tak, jak ją wpisano. Bloki uwag i stopki mają pole *Tekst w drugim języku*,
drukowany pod ich tekstem tylko na fakturze w dwóch językach; wpisana stopka bez niego jest drukowana
sama. Domyślna stopka podaje swoje zdanie w obu językach, a wiersz z danymi sprzedawcy raz.

Etykiety drugiego języka to tłumaczenia tego modułu. Dostarczamy polskie i angielskie; dla innego języka
sklep dodaje je w **Ustawienia → Tłumaczenia** (`/settings/translations`), w module `invoices`, w kluczach
zaczynających się od `pdf.` i `lines.`. **Do tego czasu jego etykiety są drukowane po angielsku**: sklep
sprzedający po niemiecku wystawia faktury z etykietami polskimi i angielskimi obok niemieckich nazw
pozycji.

**Wystawiony dokument zachowuje swoje etykiety.** Są zapisywane razem z nim w obu językach,
w brzmieniu ustawionym przez sklep, w chwili wystawienia. Etykieta przetłumaczona lub zmieniona
później albo wyłączenie języka zmienia dokumenty wystawiane od tej pory, ale nie ponowny wydruk
wcześniejszego. Dokument wystawiony, zanim etykiety były zapisywane, drukuje dzisiejsze.

Blok logo drukuje obraz wybrany z biblioteki zasobów. PDF nie wczytuje niczego z adresu
internetowego: szablon, który wskazuje logo adresem URL, jest odrzucany przy zapisie, a szablon
zapisany wcześniej drukuje się bez logo, dopóki obraz nie zostanie wybrany z biblioteki.

Blok uwag albo stopki może wydrukować wartości korekty przez `{{var invoice.correctedNumber}}`,
`{{var invoice.correctedIssuedAt}}`, `{{var invoice.correctedKsefNumber}}` i
`{{var invoice.reduction}}`. Na każdym innym dokumencie i na korekcie z wcześniejszym wydrukiem są
puste.

Własny numer KSeF dokumentu jest drukowany dokładnie raz: przez umieszczony blok, który go drukuje, a w przeciwnym razie
przez nagłówek.

Dawne API administracji szablonami faktur (`/api/v1/admin/invoice-templates*`) zostało wycofane;
szablonami faktur zarządza się przez `/api/v1/admin/document-templates`. Fakturowania nie można
włączyć bez Szablonów dokumentów, a Szablonów dokumentów nie można wyłączyć, dopóki fakturowanie jest
włączone.

## Po scaleniu organizacji {#when-organizations-are-merged}

Faktury duplikatu przechodzą do organizacji, która zostaje. Wystawiony dokument, z nazwą
nabywcy, NIP-em i adresem w wydrukowanej postaci, nie zmienia się. Zobacz *Scalanie
zduplikowanych organizacji* w dokumentacji modułu Organizacje.
