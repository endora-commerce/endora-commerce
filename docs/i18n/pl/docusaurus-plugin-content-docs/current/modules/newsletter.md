---
title: Newsletter
description: Newsletter na własnej infrastrukturze — lista subskrybentów, tagi, segmenty, jednorazowe kampanie i wieloetapowe automatyzacje ze zgodą zbieraną osobno w każdym kanale
---

# Newsletter (`newsletter`)

Wysyłka newslettera na własnej infrastrukturze. Pozwala operatorom budować listę subskrybentów,
dzielić ją na segmenty według **tagów** i **pól niestandardowych** oraz docierać do odbiorców przez
jednorazowe **kampanie** i wieloetapowe **automatyzacje** (liniowe sekwencje kroków „wyślij” i
„czekaj”). Odwiedzający storefront i zalogowani klienci zapisują się na newsletter po wyrażeniu
**zgody (opt-in)**, osobno w każdym kanale sprzedaży; każdy e-mail zawiera działający link do
wypisania się. Treść korzysta z mechanizmu generowania bezpiecznego dla programów pocztowych i z
dyrektyw `{{var}}/{{if}}/{{for}}` znanych z `transactional_emails`
(`@endora-commerce/email-components`). Wysyłka masowa przechodzi przez własnego, konfigurowalnego
**dostawcę wysyłki** modułu (adapter SMTP, który obsługuje Amazon SES SMTP, Mailgun lub dowolny
serwer pośredniczący), niezależnie od wysyłki e-maili transakcyjnych. Cały moduł można **włączać i
wyłączać**, aby nie kolidował z zewnętrzną usługą e-mail marketingu (MailerLite, GetResponse…).

## Pojęcia

- **Subskrybent** — identyfikowany adresem e-mail (tożsamość globalna). Status: `pending` →
  `active` → `unsubscribed` / `deactivated`. Ponowne zapisanie tego samego adresu łączy tagi i pola
  niestandardowe zamiast tworzyć duplikat. Osobna **lista wykluczeń** (wypisanie, odbicie, skarga),
  identyfikowana adresem e-mail, przetrwa usunięcie subskrybenta i ma pierwszeństwo przed każdym
  wyborem odbiorców.
- **Zgoda (opt-in)** — ustawiana dla każdego kanału sprzedaży w `newsletter.opt_in_mode`
  (`single` | `double`). Podwójna zgoda wysyła podpisany link potwierdzający o ograniczonej
  ważności, który wygasa po `newsletter.confirm_ttl_hours`; po wygaśnięciu linku subskrybent
  pozostaje oczekujący (`pending`).
- **Tagi i pola niestandardowe** — definiuje je operator; tagi decydują o odbiorcach kampanii i
  uruchamiają automatyzacje, a pola niestandardowe uzupełniają dane subskrybentów (ustawiane przez
  API, panel administracyjny lub formularz zapisu) i służą jako kryteria automatyzacji. Wartość
  pola niestandardowego jest zapisywana tylko wtedy, gdy jej klucz jest zdefiniowanym polem **i**
  wartość pasuje do typu pola (tak/nie → `true`/`false`, liczba → skończona liczba, data →
  istniejąca data `YYYY-MM-DD`, tekst → najwyżej 500 znaków; `null` czyści wartość); każda inna
  wartość jest pomijana, a żądanie nie jest odrzucane.
- **Kampania** — jednorazowa wysyłka do odbiorców `all` / ręcznie wybranej grupy `group` / `tag` /
  `tag_list`. Tworzona we wspólnym edytorze e-maili Page Builder (ta sama paleta bloków co e-maile
  transakcyjne): temat, drzewo treści Puck i zmienne; podgląd na przykładowych danych w oknie
  **Podgląd e-maila** edytora; wysyłka od razu albo w zaplanowanym terminie. Edytor najpierw pyta
  o ustawienia — nazwę, język, temat i odbiorców — a treść jest pod nimi; ręczną grupę wybiera się,
  wyszukując aktywnych subskrybentów po adresie e-mail, i widać w niej, kto już do niej należy.
  **Wyślij** zapisuje kampanię, a potem prosi o potwierdzenie,
  podając temat i liczbę subskrybentów, do których trafi wysyłka (aktywnych i niewykluczonych —
  według tej samej reguły co sama wysyłka); odbiorców, do których nic by nie trafiło, panel
  odrzuca, zanim o cokolwiek zapyta. Dopóki nie wybrano działającej usługi wysyłki, edytor
  kampanii roboczej lub zaplanowanej mówi o tym przed kliknięciem **Wyślij** i podaje link do
  ustawień newslettera. Wysłana kampania ma status **W trakcie wysyłki**, dopóki nie spróbowano
  wysłać e-maila do ostatniego odbiorcy, a potem kończy się statusem **Wysłana**, gdy każdy e-mail
  przekazano usłudze wysyłki, **Częściowo nieudana**, gdy części się nie udało, i **Nieudana**, gdy
  nie udało się żadnego; statystyki kampanii liczą nieudane wysyłki. Tuż przed każdym e-mailem worker
  jeszcze raz sprawdza odbiorcę: kto w międzyczasie opuścił newsletter albo czyj adres trafił na listę
  wykluczeń, nic nie dostaje i jest liczony jako **Pominięte**, co nie jest błędem.
- **Zgoda a kanał sprzedaży** — zgodę marketingową daje się w jednym kanale sprzedaży, więc kampania
  nigdy nie trafia do subskrybenta, który dał ją tylko w innych, niezależnie od wybranych odbiorców
  i filtrów. Liczy się kanał sprzedaży kampanii, a gdy go nie ma — kanał domyślny. Subskrybent bez
  zapisanej zgody marketingowej albo ze zgodą, której kanał nie jest znany, dostaje kampanię, chyba że
  filtr kanału jest włączony. W kampanii ograniczonej do zgód z jej kanału usunięty kanał sprzedaży
  liczy się jak inny: kto dał zgodę tylko w nim, nie dostanie jej, dopóki nie zapisze się ponownie.
- **Filtry odbiorców** — dwa przełączniki w edytorze kampanii zawężają każdą grupę odbiorców, także
  wybraną ręcznie. Oba są wyłączone, dopóki ich nie włączysz.
  - **Według kanału sprzedaży** — tylko subskrybenci z aktywną zgodą marketingową daną w kanale
    sprzedaży tej kampanii. Liczy się to, co zapisano przy zgodzie: późniejsze odpięcie lub wyłączenie
    zgody niczego nie zmienia, a subskrybent wpisany przez operatora liczy się tylko wtedy, gdy
    operator podał kanał i zgodę marketingową.
  - **Według języka** — tylko subskrybenci, których język jest językiem kampanii.

  Subskrybent bez takiego zapisu jest pomijany. Kanał zgody i język są zapisywane od wersji 0.118.0, a starsi
  subskrybenci ich nie mają; zaimportowany albo zapisany, zanim zaczęto przechowywać zgody, może nie mieć
  żadnej zgody marketingowej. Edytor na bieżąco pokazuje, do ilu subskrybentów trafi kampania i ilu
  pominie, licząc każdego raz: ze zgodą tylko w innym kanale sprzedaży (także przy wyłączonych filtrach),
  ze zgodą, której kanał nie jest znany, bez zapisanej zgody marketingowej i bez znanego języka.
  Kampanii, której filtrów nikt nie spełnia, nie można wysłać ani zaplanować, a zaplanowanej nie można
  zmienić tak, żeby nikt ich nie spełniał. Tak samo kampanii z filtrem
  kanału, który usunięto lub wyłączono; jeśli stanie się to po zaplanowaniu, nic nie zostanie wysłane,
  kampania skończy ze statusem **Nieudana**, a jej strona poda powód. Gdy o swojej godzinie nikt już nie spełnia
  filtrów, kampania kończy jako **Wysłana** bez żadnego e-maila, a jej strona o tym mówi. Tuż przed każdym e-mailem zgoda i filtry
  są sprawdzane jeszcze raz.
- **Automatyzacja** — liniowa sekwencja kroków `send` / `wait N days`, uruchamiana dla odbiorców
  all / tag / tag-list. Kroki wysyłki korzystają z tego samego edytora e-maili. Model kroków
  zaprojektowano tak, by później można było dodać rozgałęzienia warunkowe bez przebudowy.
  Aktywna automatyzacja zapisuje subskrybenta, gdy ten **nowo** spełni jej warunek
  uruchomienia — zaraz po zapisaniu subskrypcji albo potwierdzenia:
  - `all` — gdy subskrybent staje się aktywny: zapis z pojedynczą zgodą, potwierdzenie przy
    podwójnej zgodzie albo ponowny zapis po wypisaniu się. Subskrybent, który jeszcze nie
    potwierdził zapisu, nie jest zapisywany.
  - `tag` / `tag_list` — gdy aktywny subskrybent ma jeden z tagów warunku (dowolny z nich): przy
    aktywacji z już nadanym tagiem albo gdy kolejny zapis dodaje ten tag.

  **Kanał sprzedaży** na karcie *Wyzwalacz* to kanał, w którego imieniu pisze automatyzacja: jej
  e-maile mają jego branding, a subskrybent, którego wszystkie aktywne zgody marketingowe dano w innych
  kanałach sprzedaży, nie wchodzi do niej ani nie dostaje z niej kolejnego e-maila. Nowa automatyzacja
  zaczyna od kanału domyślnego; sklep z jednym kanałem nie ma tu czego wybierać. Zgoda jest sprawdzana jeszcze raz tuż
  przed każdym e-mailem, a gdy już na niego nie pozwala, przebieg subskrybenta się kończy. Do subskrybenta
  bez zapisanej zgody marketingowej albo ze zgodą, której kanał nie jest znany, automatyzacja pisze.
  Filtrów kampanii tu nie ma: język subskrybenta nie jest sprawdzany.

  Automatyzacja utworzona przed wersją 0.118.0 albo przez API może nie mieć kanału sprzedaży. W sklepie
  z więcej niż jednym aktywnym kanałem lista i edytor proszą wtedy o jego wybranie. Do tego czasu
  automatyzacja pisze tylko do subskrybentów kanału domyślnego, a następny e-mail do tych, którzy dali
  zgodę w innych, wstrzymuje. Aby wybrać kanał, wstrzymaj automatyzację, zapisz ją z kanałem sprzedaży
  i aktywuj: subskrybenci, których zgoda pasuje, idą dalej, a przebieg pozostałych się kończy. E-mail
  wstrzymany przez siedem dni nie jest już wysyłany, jak każdy inny tak spóźniony, a przebieg
  liczy się jako *Zakończeni, krok zbyt późno*.

  Aktywny subskrybent, który dotąd dał zgodę tylko w innych kanałach, a później zapisze się w kanale
  sprzedaży automatyzacji, wtedy nowo spełnia jej warunek: `all` go zapisuje, a `tag` / `tag_list` wtedy,
  gdy ma jeden z tagów. Sklep z osobną automatyzacją powitalną w każdym kanale wita go więc w każdym
  z nich. Kto był już w automatyzacji, nie wejdzie w ten sposób do niej ponownie, bez względu na ustawienie
  ponownego uruchomienia, a zgoda wpisana przez operatora sama niczego nie uruchamia.

  Aktywacja automatyzacji **nie** zapisuje subskrybentów, którzy już spełniają jej warunek —
  zapisywani są tylko ci, którzy spełnią go od tej chwili. Ponowne wysłanie formularza bez żadnej
  zmiany nikogo nie zapisuje, adres na liście blokad nigdy nie jest zapisywany, a to, jak często
  subskrybent przechodzi przez tę samą automatyzację, określa pole **Ponowne uruchomienie**,
  ostatnie na karcie **Wyzwalacz** w edytorze automatyzacji (`reentryPolicy` w API):
  - **Raz na subskrybenta** (`once`, domyślnie) — jeden raz. Trwający lub zakończony przebieg
    nie dopuszcza subskrybenta ponownie; dopiero po anulowanym przebiegu (wypisaniu się w trakcie
    sekwencji) kolejne dopasowanie może go znów zapisać.
  - **Przy każdym dopasowaniu wyzwalacza** (`every_trigger`) — przy każdym nowym dopasowaniu po
    zakończeniu poprzedniego przebiegu zaczyna się nowy przebieg, a sekwencja jest wysyłana
    ponownie.

  Przy obu ustawieniach subskrybent ma w automatyzacji najwyżej jeden trwający przebieg, więc dwa
  jednoczesne wyzwolenia rozpoczynają jeden przebieg. Gdy moduł jest wyłączony, nikt nie jest
  zapisywany.

  Do wyboru ustawienia potrzebne jest `newsletter:write`, a tak jak resztę automatyzacji zmienia
  się je w wersji roboczej albo we wstrzymanej automatyzacji (zmiana aktywnej jest odrzucana kodem
  `NEWSLETTER_AUTOMATION_ACTIVE`). Zmiana obowiązuje od następnego zapisania subskrybenta; trwające
  przebiegi toczą się dalej. Po przełączeniu na **Raz na subskrybenta** subskrybent, który ukończył
  już przebieg, nie jest ponownie dopuszczany; po przełączeniu na **Przy każdym dopasowaniu
  wyzwalacza** taki subskrybent może wejść ponownie przy najbliższym dopasowaniu.

  **Wstrzymanie** automatyzacji zatrzymuje wszystkich, którzy w niej są. Nikt nowy nie wchodzi, żaden
  krok nie jest wysyłany, a każdy subskrybent zostaje na kroku, na który czeka. Po kliknięciu
  **Aktywuj** rusza dalej od tego kroku: od razu, jeśli opóźnienie minęło w czasie wstrzymania,
  a w przeciwnym razie wtedy, gdy minie. Spóźniony może być tylko ten jeden e-mail; następne
  opóźnienie liczy się od chwili jego wysłania, więc nikt nie dostaje kilku zaległych e-maili naraz.
  Żaden krok nie jest wysyłany dwa razy, bez względu na to, ile razy automatyzacja była wstrzymywana
  i aktywowana. Gdy zaległych kroków jest dużo, wychodzą w tempie
  `newsletter.rate_limit_per_second`. Subskrybent, który wypisze się w czasie wstrzymania, nic już
  nie dostaje.

  Krok, którego zadanie przepadło, na przykład po utracie danych przez Redis, worker dodaje do kolejki
  ponownie: co dziesięć minut szuka kroków, których termin minął co najmniej piętnaście minut temu.
  Nikt nie musi w tym celu wstrzymywać i aktywować automatyzacji. Krok spóźniony o więcej niż siedem
  dni nie jest już wysyłany: przebieg tego subskrybenta się kończy, a przy ustawieniu **raz na
  subskrybenta** nie wchodzi on ponownie. Czas wstrzymania się nie liczy. Sekcja **Subskrybenci w tej
  automatyzacji** na stronie automatyzacji pokazuje, ile przebiegów czeka, zostało ukończonych,
  skończyło się, bo do subskrybenta nie wolno już pisać, albo skończyło się w ten sposób. Obok **Aktywuj**
  przy wstrzymanej automatyzacji widać, ilu subskrybentów od razu dostanie kolejną wiadomość.

  Każdy krok ma `id`, więc kroki wstrzymanej automatyzacji można zmieniać i nikt nie traci swojego
  miejsca:

  | Zmiana w czasie wstrzymania | Subskrybent czekający na krok |
  | --- | --- |
  | Ten krok został zmieniony | dostaje jego nową treść |
  | Kroki przed nim zostały dodane, usunięte lub przeniesione | rusza od kroku, na który czekał; dodany krok nie jest do niego wysyłany |
  | Ten krok został usunięty | rusza od kroku, który zajął jego miejsce |
  | Za jego miejscem nie ma już żadnego kroku | przebieg kończy się po najbliższej aktywacji |

  Skrócone lub usunięte opóźnienie dotyczy tych, którzy dojdą do niego później. Nie skraca czekania
  subskrybentowi, który już w nim jest.

  W API krok bez `id` jest nowy. Zapis, w którym żaden krok nie ma `id`, jest porównywany z zapisaną
  listą: niezmienione kroki na początku i na końcu zachowują swoje `id`, krok przeniesiony między nimi
  zachowuje swoje dzięki tej samej treści, a przy tej samej liczbie
  kroków zachowują je także kroki zmienione. Dwa kroki o tym samym `id` są odrzucane z
  `400 VALIDATION_FAILED`.
- **Bloki e-mail** — wielokrotnego użytku fragmenty bezpieczne dla programów pocztowych, edytowane
  tym samym edytorem Puck. Blok **Wstaw blok** wstawia taki fragment do kampanii lub kroku
  automatyzacji: ma na liście aktywne, czyli te, które wysyłany e-mail osadza, a gdy żadnego nie ma,
  nie jest proponowany. Moduł ma od razu
  `newsletter_default_header` i `newsletter_default_footer`.
- **Link do wypisania** — e-mail, którego treść nie zawiera linku do wypisania, dostaje na końcu wiersz
  z takim linkiem, w języku kampanii lub automatyzacji. Jego słowa i słowa domyślnej stopki to teksty
  `core`: `emailComponents.newsletterFooter.reason` i `emailComponents.defaultFooter.unsubscribe`.
  Zmienisz je na ekranie Tłumaczenia, w razie potrzeby dla jednego kanału sprzedaży. Kampania bez kanału
  sprzedaży używa brzmienia dla wszystkich kanałów, a każdy e-mail jednej kampanii ma z reguły te same słowa,
  także gdy zmienisz je w trakcie wysyłki. Język
  nieprzetłumaczony lub niewłączony uzupełnia angielski. Widać je w podglądzie, w brzmieniu ustawionym
  dla wszystkich kanałów. Strona, którą otwiera link, jest w języku e-maila, jeśli ma go
  kanał subskrybenta.
- **Przycisk wypisania w programie pocztowym** — każdy e-mail kampanii i automatyzacji ma nagłówki
  `List-Unsubscribe` i `List-Unsubscribe-Post`, więc program pocztowy może pokazać własny przycisk, który
  wypisuje jednym kliknięciem (RFC 8058). Zobacz [Wypisanie jednym kliknięciem](#one-click-unsubscribe).
- **Zmienne** — katalog zmiennych newslettera obejmuje `subscriber.email`, `customFields.*`,
  `unsubscribeUrl`, `channel.id` oraz klucze identyfikacji wizualnej; **Insert
  variable** w panelu działa w temacie i w treści. Podwójne klamry bez `var`, na przykład
  `{{subscriber.email}}`, są wysyłane bez zmian; edytor kampanii i automatyzacji wymienia je przed
  wysyłką lub aktywacją.
- **Identyfikacja wizualna** — logo i kolor akcentu pochodzą z kanału sprzedaży kampanii lub
  automatyzacji. Kampania albo automatyzacja utworzona bez kanału sprzedaży jest podglądana
  i wysyłana z identyfikacją wizualną **domyślnego** kanału sprzedaży.
- **Dostawca wysyłki** — połączenie SMTP (host, port, TLS, nazwa użytkownika, hasło) to
  wielokrotnego użytku konfiguracja **Email adapter** w wariancie SMTP, tworzona na ekranie
  **Poświadczenia** (*Credentials*) i wybierana w ustawieniu *Email credentials*
  (`newsletter.email_credentials`); hasło jest przechowywane w postaci zaszyfrowanej i nigdy nie jest
  zwracane. Ekran **Usługa wysyłki** newslettera ustawia adres i nazwę nadawcy oraz tempo wysyłki
  i testuje połączenie (`GET`/`PUT /api/v1/admin/newsletter/provider`, `POST …/provider/test`);
  odczytywana konfiguracja zawiera pole `configured`, czyli informację, czy kampanię można teraz
  wysłać. Działająca konfiguracja to taka, którą da się odczytać i która jest w wariancie SMTP; konfiguracja
  Amazon SES nie jest jeszcze obsługiwana. Bez niej instancja produkcyjna (`NODE_ENV=production`)
  odrzuca wysyłkę kampanii kodem `NEWSLETTER_PROVIDER_NOT_CONFIGURED`, a kampania już zaplanowana
  oznacza każdego odbiorcę jako nieudanego z podaniem przyczyny. Instancja deweloperska lub testowa
  zapisuje wtedy e-maile w logu serwera (konsolowe ujście). Na każdej z nich test połączenia mówi, że
  nie wybrano danych dostępowych.

## Zgody

Ekran **Zgody** (*Newsletter → Zgody*, dostępny też w palecie poleceń) pokazuje, o co każdy formularz
zapisu do newslettera prosi osobę zapisującą się — w kolejności, w jakiej formularze to pokazują.
Do otwarcia ekranu potrzebne jest `newsletter:read`; do dodawania, zmieniania, zmiany kolejności i
usuwania — `newsletter:write`. Zgoda ma:

- **Kod** — unikalny; małe litery, cyfry i podkreślenia, zaczyna się od litery. Po utworzeniu zgody
  nie można go zmienić, bo odwołują się do niego bloki zapisu i zapisane zgody.
- **Rodzaj** — *Marketingowa*, *Prywatność* lub *Regulamin*, te same rodzaje co zgody modułu
  formularzy.
- **Treść** — jeden akapit na każdy język sklepu, z pogrubieniem, kursywą i linkami. Treść w
  domyślnym języku platformy jest wymagana; inny język bez treści pokazuje w sklepie treść w języku
  domyślnym. Przy zapisie treść jest porządkowana: ikony i style wyróżnienia są usuwane, a link do
  czegokolwiek innego niż `https://…`, `http://…`, `mailto:…` lub strona sklepu (np.
  `/privacy-policy`) zachowuje swoje słowa i traci link.
- **Wymagana** lub opcjonalna — czy osoba musi ją zaznaczyć, aby się zapisać.
- **Aktywna** — nieaktywna zgoda nie jest nigdzie pokazywana.
- **Kanały sprzedaży** — brak wyboru oznacza wszystkie kanały; w przeciwnym razie zgoda jest
  pokazywana tylko w wybranych kanałach.

Dwie plakietki na liście mówią, co wymaga uwagi:

- **Jeszcze nie sprawdzona** — przy instalacji i aktualizacji platforma tworzy jedną zgodę:
  `newsletter_marketing`, wymaganą, marketingową, dla wszystkich kanałów, z brzmieniem platformy po
  angielsku i po polsku oraz linkiem do `/privacy-policy`. Plakietka znika, gdy operator ją zapisze,
  ze zmianami lub bez. Istniejąca zgoda o tym kodzie nigdy nie jest nadpisywana. Dopóki zgoda ma tę
  plakietkę, sklep pokazuje ten link z adresem ustawionym dla kanału w
  `customer_accounts.consent_privacy_policy_url`, a gdy kanał go nie ma, pokazuje te słowa bez linku.
  Po zapisaniu zgoda jest pokazywana tak, jak ją napisano.
- **Bez tłumaczenia: `<języki>`** — aktywne języki sklepu, w których zgoda nie ma treści.

Strzałki przy każdym wierszu zmieniają kolejność. Zgodę, której nikt jeszcze nie wyraził, można
usunąć. Gdy ktoś ją wyraził, nie można jej usunąć, a jej kod nie zostanie użyty ponownie: wiersz
oferuje zamiast tego **Dezaktywuj**, co ukrywa ją we wszystkich formularzach i zachowuje jako dowód.

Sklep odczytuje zgody dla swojego kanału sprzedaży i języka strony z
`GET /api/v1/newsletter/consents?language=<kod>`: kod każdej aktywnej zgody, jej rodzaj, to, czy jest
wymagana, jej pozycję, treść w żądanym języku (albo w języku domyślnym, gdy jej brak) i język, w
którym jest ta treść. Zmiana na ekranie Zgody prosi sklep o usunięcie kopii z pamięci podręcznej,
więc pojawia się na każdej stronie bez ponownego publikowania czegokolwiek.

### Co zapisuje zapis do newslettera {#what-a-signup-records}

O tym, jakich zgód wymaga zapis, decyduje sam newsletter, nigdy formularz.
`POST /api/v1/newsletter/subscribe` i `POST /api/v1/me/newsletter/subscribe` klienta przyjmują kody
zaznaczonych zgód jako `consents` i język strony jako `language`, a następnie ustalają zgody, które
dotyczą kanału sprzedaży żądania (wskazanego kanału, a w jego braku domyślnego kanału sklepu). Zapis
bez zgody **wymaganej** jest odrzucany odpowiedzią `422 NEWSLETTER_CONSENT_REQUIRED`, która wymienia
w `details.missingConsentCodes` każdy brakujący kod w kolejności z ekranu *Zgody*, i nic nie jest
zapisywane: ani subskrybent, ani zgoda, ani e-mail, ani wpis audytu. Kod nieznany, nieaktywny lub
nieoferowany w danym kanale jest pomijany, podobnie jak każda treść zgody przesłana przez klienta —
zapisywana jest zawsze treść samej zgody.

Przyjęty zapis zapisuje po jednym **rekordzie zgody** na każdą zaznaczoną zgodę, która dotyczy
kanału: kod i rodzaj, treść dokładnie taką, jaką pokazano (w języku strony albo w języku domyślnym,
gdy zgoda nie ma w nim treści, wraz z tym językiem), czas zapisu i jego źródło — *Blok zapisu na
stronie*, *Sklep*, *Rejestracja*, *Konto klienta*, *Panel administracyjny* lub *API*. Ponowny zapis dodaje
nowe rekordy i zachowuje wcześniejsze. *Ostatnia zgoda* subskrybenta (`consentAt`) to czas
ostatniego zapisu, który zapisał zgodę; zapis bez zgody pozostawia ją bez zmian, a u subskrybenta,
który nigdy nie wyraził zgody, jest pusta.

Przy podwójnym potwierdzeniu zapis z formularza niczego nie utrwala, dopóki nie zostanie otwarty jego
link: zgody, tagi i pola niestandardowe czekają razem z zapisem. Dopiero potwierdzenie je zapisuje:
rekordy z czasem, treścią i źródłem zapisu, a *Ostatnią zgodę* z tym samym czasem. Zapis, którego linku
nikt nie otworzy, nie pozostawia rekordu zgody.

### Kanał sprzedaży i język {#consent-channel-and-language}

Każdy rekord zgody podaje **kanał sprzedaży**, w którym ją wyrażono: ten, o którego zgody pytano przy
zapisie. Zgodę wyraża się osobno w każdym kanale, więc ta sama treść przyjęta w innym kanale jest
osobnym rekordem i nie zastępuje pierwszego.

Subskrybent ma **język**: język strony, na której się zapisał, jeśli kanał sprzedaży go ma.
Publiczny formularz ustawia go, gdy nie jest jeszcze znany. Znany zmienia dopiero po otwarciu linku z
e-maila z potwierdzeniem, więc przy pojedynczej zgodzie, bez takiego linku, nie zmienia go nigdy. Zapis zalogowanego klienta we własnym koncie zmienia go, a przy podwójnym
potwierdzeniu — od chwili potwierdzenia. To nie to
samo, co język rekordu zgody: tam jest język pokazanej treści, który może być językiem domyślnym.

Żadna z tych wartości nie jest zgadywana. *Nie zapisano* i *Nieznany* na stronie subskrybenta oznaczają,
że:

- zgoda albo subskrypcja jest starsza niż wersja, która zaczęła je zapisywać;
- operator dodał subskrybenta bez podania kanału (`salesChannelId`) albo języka (`language`);
- języka strony nie ma w kanale sprzedaży.

Uzupełni je kolejny zapis. Kanał, w którym subskrybent zapisał się po raz pierwszy, nie jest brany za
kanał zgody.

### Podwójne potwierdzenie dla znanego adresu {#double-opt-in-known-address}

Przy podwójnym potwierdzeniu publiczny formularz (w sklepie, w bloku Page Buildera, na stronie
rejestracji) zawsze odpowiada, że wysłano potwierdzenie, a e-mail wychodzi po odpowiedzi. To, co
zrobi link, zależy od adresu:

| Adres | Do otwarcia linku | Po otwarciu linku |
| --- | --- | --- |
| jest nowy albo jeszcze niepotwierdzony | ma status `pending`, bez tagów i zgód z zapisu, i nie dostaje kampanii | staje się `active`, z tagami, polami niestandardowymi i zgodami z zapisu |
| wcześniej się wypisał | ma status `pending` i nie dostaje kampanii | tak samo, a ponadto znika z listy wykluczeń |
| subskrybuje | nic się nie zmienia: zachowuje status, tagi i zgody | dochodzą tagi i pola niestandardowe z zapisu oraz rekord każdej zgody, której treść różni się od ostatnio wyrażonej w tym kanale sprzedaży |

Wypisanie kończy wcześniejsze potwierdzenie, dlatego adres jest pytany ponownie. Rekordy zgód
poprzedniej subskrypcji zostają, oznaczone jako wycofane, a nowy zapis tworzy własne po potwierdzeniu. Pole
*Potwierdzono* na stronie subskrybenta zachowuje wcześniejszy czas, dopóki nowy link nie zostanie
otwarty; każde potwierdzenie jest też wpisem w dzienniku audytu. Link należy do jednego zapisu.
Ten sam zapis wysłany ponownie nie unieważnia wysłanych już linków; zapis z innymi zgodami, tagami albo
polami zajmuje miejsce oczekującego, a wypisanie go kończy. Ich wcześniejsze linki odpowiadają, że nie są
już ważne.

Na jeden adres wychodzi najwyżej pięć e-maili z potwierdzeniem w ciągu 24 godzin. Zapis ponad ten
limit dostaje tę samą odpowiedź i niczego nie wysyła; link wysłany jako ostatni nadal działa. Adres
dodany przez operatora nie jest liczony ani ograniczany. Na adres, z którego wiadomość wróciła albo
który zgłosił skargę, potwierdzenie nie wychodzi, także gdy doda go operator, a zapis nie zmienia jego
statusu; formularz odpowiada tak samo.

Przy pojedynczym potwierdzeniu zapis od razu uaktywnia adres, także po wypisaniu i po dezaktywacji
przez operatora, chyba że wiadomość z niego wróciła albo zgłosił skargę.

Gdy serwer poczty nie przyjmie e-maila, worker ponawia próby przez około pół godziny, za każdym razem
z tym samym linkiem; wszystkie próby liczą się do limitu jako jeden e-mail. Nie ponawia e-maila, który
serwer odrzucił na stałe (status SMTP 5xx). Nie wysyła nic, jeśli zapis
w tym czasie potwierdzono, zakończono albo zastąpiono nowym. Kupujący, do którego e-mail mimo to nie
dotarł, zapisuje się ponownie. Bez Redisa e-mail próbuje wysłać API, jeden raz.

Codzienne zadanie porządkowe usuwa znaczniki czasu wysłania potwierdzenia, które mają co najmniej
24 godziny. Dokładny termin ważności linku zapisuje się już przy dodaniu potwierdzenia do kolejki,
nawet jeśli e-mail nigdy nie dotrze. Zadanie czyści propozycję dopiero po tym terminie.
Oczekujący subskrybent pozostaje w stanie `pending` i zachowuje identyfikator zapisu oznaczony
jako wygasły, więc stary link go nie aktywuje; nowy zapis otrzymuje nowy identyfikator.
Propozycje bez zapisanego terminu ważności pozostają bez zmian.

Adres dodany przez operatora przez `POST /api/v1/admin/newsletter/subscribers` nie wymaga
drugiego potwierdzenia, jeśli raz go potwierdzono.

### Konto klienta {#customer-account}

Subskrybent należy do konta klienta, które **zweryfikowało** jego adres, niezależnie od drogi zapisu:
w stopce, przy rejestracji, na stronie konta albo przez operatora. Powiązanie powstaje

- przy zapisie, gdy jakieś konto zweryfikowało już ten adres;
- gdy klient zweryfikuje adres;
- podczas codziennego sprawdzenia newslettera, które wyszukuje pozostałych, na przykład tych, którzy
  zweryfikowali adres przy wyłączonym newsletterze. Przetwarza ich partiami. Subskrybent, którego
  powiązanie zostało odrzucone, bo organizacja konta jest właśnie scalana albo zabrania tego reguła
  wdrożenia, trafia do logu, a następnego dnia próba jest ponawiana. Do tego czasu klient, który
  zweryfikował adres, może już zarządzać subskrypcją, a strona subskrybenta w panelu administracyjnym
  mówi o tym i prowadzi do tego konta.

Gdy klient zmieni adres, subskrybent zostaje przy koncie, a newsletter nadal przychodzi na wcześniejszy
adres, dopóki nie zweryfikuje go inne konto. Subskrybent przechodzi wtedy do tego konta, w tych samych
trzech przypadkach co wyżej, z niezmienionym statusem, tagami i rekordami zgód oraz z wpisem w dzienniku
audytu. Od chwili weryfikacji dotychczasowe konto nie pokazuje tej subskrypcji ani jej nie kończy, a jego
usunięcie lub anonimizacja jej nie narusza.

Klient, który zweryfikował adres, widzi na stronie **Newsletter** swojego konta stan faktyczny: jeśli się
wypisał i zapisuje się tam ponownie, widzi prośbę o potwierdzenie e-mailem, a jeśli subskrybuje, zmienia
swoje tagi od razu. Gdy newsletter nadal przychodzi na adres, którego używano wcześniej na tym koncie,
strona o tym mówi, nie pokazując adresu, i pozwala klientowi to zakończyć.

Klient, który nie zweryfikował adresu, jest najpierw o to proszony i może użyć przycisku **Wyślij
ponownie**, aby dostać e-mail weryfikacyjny. Może się zapisać tak jak w publicznym formularzu, a strona nie
mówi, czy adres subskrybuje. Tylko gdy subskrypcja tego adresu już należy do konta, na przykład po
powrocie do poprzedniego adresu, strona o tym mówi i pozwala klientowi ją zakończyć. Link do wypisania w każdym e-mailu
z newsletterem działa bez konta.

Subskrybent dodany przez operatora (na ekranie administracyjnym albo przez
`POST /api/v1/admin/newsletter/subscribers`) nie musi mieć wymaganych zgód: operator poświadcza zgodę
uzyskaną w inny sposób. Kody przesłane w `consents` są zapisywane ze źródłem *Panel administracyjny* (gdy
`source` to `admin`) albo *API*, w domyślnym języku platformy i dla kanału z `salesChannelId`. `language`
ustawia język subskrybenta, także już istniejącego. Kanał sprzedaży albo język, którego platforma nie
ma, jest odrzucany odpowiedzią `422`.

Oznaczenie zgody jako wymaganej dotyczy tylko nowych zapisów: subskrybenci, którzy jej nie wyrazili,
pozostają zapisani i nadal dostają kampanie. Aby ich znaleźć, przefiltruj listę subskrybentów po
**Brak zgody**.

### E-mail z potwierdzeniem {#confirmation-email}

E-mail jest w języku strony, na której odwiedzający się zapisał, jeśli kanał sprzedaży tej strony ma
ten język, a w przeciwnym razie w domyślnym języku kanału. Strona otwierana z linku jest w tym samym
języku. To e-mail transakcyjny *Potwierdzenie zapisu do newslettera* (`newsletter_confirmation`):
jego treść zmienisz dla kanału sprzedaży i języka w *Maile transakcyjne*. Nie można go wyłączyć,
bo bez niego nie dałoby się dokończyć zapisu z podwójnym potwierdzeniem.

### Dowód: szczegóły subskrybenta i eksport {#consent-evidence}

Każdy subskrybent w *Newsletter → Subskrybenci* otwiera stronę szczegółów ze wszystkimi swoimi
rekordami zgód, od najnowszego: kod i rodzaj, treść taką, jaką pokazano (z odnośnikami), język, kiedy
i przez którą powierzchnię zgodę wyrażono oraz kiedy ją wycofano. Subskrybent zapisany, zanim zgody
zaczęto zapisywać osobno, pokazuje datę tamtej zgody i informację, że zapisano ją bez treści
poszczególnych zgód; nic nie jest za niego dopisywane. Strona podaje też konto klienta, do którego
należy subskrybent.

Filtr **Brak zgody** pokazuje subskrybentów bez obowiązującego rekordu wybranej zgody (nigdy
niewyrażonej albo wycofanej). Eksport CSV stosuje ten sam filtr i po dotychczasowych ośmiu kolumnach
dodaje kolumnę `consents`: listę JSON rekordów subskrybenta, od najnowszego, każdy z `code`, `type`,
`language`, `salesChannelId`, `grantedAt` i `withdrawnAt` — bez treści, która jest na stronie
szczegółów. Ostatnia kolumna, `language`, to język subskrybenta.

Przedstawiciel handlowy widzi rekordy subskrybenta tylko przez subskrybenta organizacji, którą
obsługuje, tak jak samego subskrybenta.

### Wycofanie i usunięcie {#withdrawal-and-erasure}

Wypisanie — przez odnośnik w e-mailu, na koncie klienta albo przez operatora — oznacza każdy
obowiązujący rekord subskrybenta jako wycofany, z czasem wypisania. Rekordy zostają jako historia
tego, co wyrażono i kiedy cofnięto. Ponowne wypisanie niczego nie zmienia. Odbicie, skarga i
dezaktywacja nie są wypisaniem i niczego nie wycofują.

Jeden adres ma jedną subskrypcję, niezależnie od liczby kanałów sprzedaży. **Wypisanie kończy ją więc w
całości:** zgody wyrażone we wszystkich kanałach są wycofane i żaden e-mail newslettera już nie wychodzi,
także gdy link pochodził z e-maila jednego kanału. Zgody z jednego tylko kanału nie da się wycofać.

Usunięcie subskrybenta usuwa razem z nim jego rekordy zgód; adres zostaje na liście blokad, więc nie
dostanie już e-maili. Gdy konto klienta zostaje zanonimizowane, należący do niego subskrybenci są
usuwani w ten sam sposób, z rekordami, a ich adresy zostają zablokowane. Subskrybent, który nie
należy do żadnego konta, nie jest ruszany, nawet z tym samym adresem. Zanim rekordy znikną, każdy z nich
zostaje zachowany jako dowód: zobacz [Dowód zgody po usunięciu](#consent-proof-after-deletion).

Subskrybent należy do konta dopiero wtedy, gdy klient zweryfikował adres (zobacz
[Konto klienta](#customer-account)). **Zanim zanonimizujesz klienta, który tego nie zrobił, wyszukaj jego
adres w newsletterze** (*Subskrybenci*, wyszukiwanie po e-mailu). Usuń subskrybenta tylko wtedy, gdy
klient potwierdził, że adres należy do niego.

Samo usunięcie konta klienta nie kończy jego zapisu: do anonimizacji konta, domyślnie po 365 dniach,
newsletter przychodzi dalej. Dlatego okno usuwania klienta o to pyta. Gdy konto ma aktywny lub
oczekujący zapis, pokazuje **Wypisz też z newslettera**, od razu zaznaczone. Pozostaw zaznaczenie, aby
wypisać klienta w zwykły sposób, opisany wyżej: rekordy zostają jako dowód, a żaden e-mail nie jest
wysyłany. Odznacz, jeśli klient chce zamknąć tylko konto. Późniejsze przywrócenie konta nie zapisze
klienta ponownie. Operator bez uprawnienia `newsletter:read` lub `newsletter:write` nie zobaczy
pytania, a zapis pozostanie aktywny.

O to samo pyta okno usuwania członka na stronie organizacji. Członek usunięty przez administratora swojej
firmy dowiaduje się z e-maila, że zapis obowiązuje dalej, i dostaje link, który go kończy, jeśli sklep ma
ten e-mail włączony (zobacz *Usuwanie członka* w module Organizacje).

Zapis z adresem klienta, który nie należy do żadnego konta, to osobne pytanie, **niezaznaczone**:
**Zakończ zapis na newsletter z tym samym adresem e-mail**. Zaznacz je tylko wtedy, gdy wiesz, że adres należy do klienta.

Dla integracji `GET /api/v1/admin/newsletter/subscribers` przyjmuje `customerAccountId` i zwraca zapisy
należące do tego konta. `GET /api/v1/admin/newsletter/accounts/:customerAccountId/subscriptions` zwraca to,
o co pyta okno: aktywne i oczekujące zapisy należące do konta (`owned`), oraz zapis z jego adresem, który
nie należy do nikogo (`sameAddress`). Zapis, którego adres zweryfikowało od tego czasu inne konto, jest w `owned`
tego konta.

Newsletter dowiaduje się o anonimizacji, gdy ona następuje. Codzienne sprawdzenie usuwa subskrybentów
kont, których anonimizację pominął, i kont, które już nie istnieją. Gdy newsletter jest wyłączony,
raz dziennie robi to platforma; wygasłe zapisy i przekazanie subskrybenta innemu kontu czekają, aż zostanie ponownie włączony. **Pierwsze codzienne sprawdzenie po aktualizacji do tej wersji usuwa także
subskrybentów kont zanonimizowanych wcześniej** — do tej pory zachowywali swoje adresy. Tego nie
można cofnąć i tego wymaga RODO.

Reguła wdrożenia, która na pewien czas odrzuca każdy zapis — przełącznik prac serwisowych, tryb tylko
do odczytu na weekend — zapisana jako middleware poleceń `admit` z `'*'` albo prefiksem, nie
zatrzymuje tego usunięcia. Wstrzymać je może tylko reguła, która wymienia
`newsletter_subscriber.erase_for_account` dokładnie, np. z powodu blokady prawnej; subskrybenci
zostają wtedy, dopóki reguła ich nie przepuści.

Po scaleniu organizacji przeniesiony subskrybent zachowuje swoje rekordy zgód bez zmian: rekord
należy do subskrybenta, nie do organizacji.

### Dowód zgody po usunięciu {#consent-proof-after-deletion}

Za każdym razem, gdy subskrybent zostaje usunięty — przez operatora albo dlatego, że zanonimizowano
konto klienta, do którego należał — każdy jego rekord zgody zostaje zachowany jako dowód w archiwum zgód
e-mailowych, tym samym, które przechowuje zgody zanonimizowanych kont klientów (zobacz *Dowody zgód
e-mailowych* w module Konta klientów).

- **Co jest zachowywane:** kod i typ zgody, treść w brzmieniu, w jakim była pokazana, kiedy jej
  udzielono, gdzie (źródło i kanał sprzedaży), w jakim języku, kiedy potwierdzono podwójny opt-in, jeśli
  był, kiedy i jak się skończyła (wypisanie, usunięcie subskrybenta albo anonimizacja konta), kiedy
  wysłano ostatni e-mail newslettera, oraz adres, zaszyfrowany. Nic więcej o subskrybencie nie zostaje:
  ani tagi, ani pola niestandardowe.
- **Jak długo:** sześć lat od końca roku kalendarzowego, w którym zgoda się skończyła albo, jeśli
  później, wysłano ostatni e-mail. Potem dowód usuwa się sam.
- **Kto go widzi:** tylko pracownicy z uprawnieniem `communication_consent_proofs:read`, przez
  wyszukiwanie z podaniem powodu na ekranie *Dowody zgód e-mailowych*, a każde wyszukiwanie trafia do
  dziennika audytu. Z dowodu nigdy nic nie jest wysyłane.
- **Bez klucza:** adres jest szyfrowany kluczem `SETTINGS_SECRET_ENCRYPTION_KEY`. Gdy klucz nie jest
  ustawiony albo nie da się go użyć, żaden dowód subskrybenta nie zostaje zachowany: subskrybent i tak
  jest usuwany, a wpis w dzienniku audytu podaje, ilu zgód nie zachowano i dlaczego.
- **Okno usuwania mówi to wcześniej**, dla usuwanego subskrybenta: że dowód zostanie zachowany, a na
  adres trafi jeden e-mail; że dowód zostanie zachowany, a e-mail nie zostanie wysłany (zapis, którego
  nikt nie potwierdził, albo adres, z którego e-maile trwale wracają); że dowodu nie zachowano z braku
  klucza i e-mail nie zostanie wysłany; albo że subskrybent nie ma żadnych zapisów zgód, więc nic nie
  zostanie zachowane i e-mail nie zostanie wysłany.
- **Adres dostaje jedną wiadomość.** Po usunięciu na adres trafia jeden e-mail, *Usunięcie subskrybenta
  newslettera*: adresu nie ma już na liście, kolejne e-maile marketingowe nie przyjdą, a zapis zgody
  jest przechowywany w osobnym archiwum do daty zapisanej w archiwum, z wglądem tylko dla upoważnionych
  pracowników. Wychodzi z kanału sprzedaży subskrybenta, w jego języku. Jest wysyłany, choć adres jest na
  liście blokad newslettera, ale nie na adres, z którego e-maile trwale wracają, nie dla zapisu, którego
  nikt nie potwierdził, i nie wtedy, gdy nie zachowano dowodu. Adres, którego subskrybent zostaje usunięty
  dwa razy naraz — przez operatora w trakcie codziennego sprawdzenia — dostaje go raz, i nigdy nie jest
  wysyłany dwukrotnie: wiadomość, której wysyłkę przerwano, nie zostaje wysłana ponownie. Gdy na adres
  czeka już wiadomość, nowa nie jest dodawana; ta, która czeka, podaje późniejszą datę. Treść zmienisz w
  *E-mailach transakcyjnych*; wyłączyć go nie można.
- **Wiadomość nie zostawia adresu.** Czeka w kolejce wiadomości newslettera tylko do wysłania albo do
  rezygnacji z wysyłki; potem znika stamtąd, a jej wpisy w dzienniku dostarczeń e-maili nie zachowują
  adresu, tematu ani treści błędu. Gdy newsletter jest wyłączony, nic nie jest wysyłane: subskrybent usunięty
  w tym czasie nie dostaje wiadomości, a wiadomości, które jeszcze czekają, usuwa codzienne zadanie.

Usunięcie przez operatora subskrybenta, którego konto klienta nadal istnieje, zachowuje dowód tylko zgód
subskrybenta; własne zgody konta zostają na koncie.

**Wymień archiwum w polityce prywatności.** Napisz, że zapis zgody na newsletter jest przechowywany po
wypisaniu lub usunięciu, jak długo i w jakim celu — miejscem na to jest polityka, nie ten przewodnik.

**Aktualizacja:** subskrybenci usunięci przed tą wersją nie mają dowodu. Ich rekordy zgód zostały usunięte
razem z nimi i nie da się ich odtworzyć.

## Wysyłka

Wysyłka działa na kolejkach Redis/BullMQ:

- `newsletter.campaign.plan` — wyznacza odbiorców i **atomowo rezerwuje** wiersz
  `newsletter_send_records` dla każdego z nich (`INSERT … ON CONFLICT DO NOTHING`), a potem dodaje
  do kolejki zadanie wysyłki dla każdego odbiorcy, który nadal czeka. Przerwane planowanie,
  uruchomione ponownie, dodaje też zadania dla odbiorców zarezerwowanych wcześniej; rekord ma
  najwyżej jedno takie zadanie (`send-<id rekordu>`).
  Kampania przechowuje identyfikator swojego zadania (`dispatch_job_id`) i tylko to zadanie ją wysyła,
  dopóki kampania jest zaplanowana albo w trakcie wysyłki. Anulowana kampania nie zostanie więc wysłana, a
  zaplanowana ponownie wychodzi raz, w nowym czasie. Co dziesięć minut zadanie cykliczne dodaje do kolejki
  kampanie, których zadanie przepadło albo nie udało się po raz ostatni, zanim w kolejce znaleźli się
  wszyscy odbiorcy, oraz te, których odbiorcy nadal czekają, a nie ma dla nich zadania wysyłki. Nikt nie
  dostaje drugiego e-maila. Kampania spóźniona wtedy o ponad 24 godziny nie jest już wysyłana: odbiorcy, którzy
  nadal czekają, dostają stan *failed*, kampania kończy jako *failed* albo *partially_failed*, a log ją
  podaje.
- `newsletter.send` — generuje i wysyła wiadomość do jednego odbiorcy, z ograniczeniem
  przepustowości workera wysyłki (`newsletter.rate_limit_per_second`). Rekord wysyłki ma w danej
  chwili tylko jedno wykonanie (`claim_token`, `claimed_until`: 15 minut), tylko ono zapisuje
  wynik, a zakończony rekord nie jest ponownie wysyłany ani zapisywany. Wykonanie, które zastanie
  rekord zajęty, dodaje zadanie na chwilę, gdy ten czas minie, więc odbiorca, którego worker się
  zatrzymał, i tak dostanie wiadomość. Gdy zadanie nie uda się po raz ostatni, rekord dostaje stan
  *failed* z przyczyną, więc kampania może się zakończyć, a log podaje ten rekord. Jeśli worker zatrzymał się po przyjęciu wiadomości przez
  serwer pocztowy, a przed zapisaniem wyniku, wiadomość zostanie wysłana drugi raz, z tym samym
  `messageId` (identyfikatorem rekordu wysyłki).
- `newsletter.automation.step` — wykonuje krok; kroki `wait` planują następny krok jako **zadanie
  opóźnione** BullMQ. Przebieg sam się anuluje, gdy subskrybent wypisze się w trakcie sekwencji,
  a gdy jego automatyzacja jest wstrzymana — czeka. Wiadomość jest wysyłana, ponawiana i uznawana
  za nieudaną tak jak w `newsletter.send`; subskrybent przechodzi dalej, gdy została wysłana albo
  nie udała się po raz ostatni. Tempo ma ten sam limit co worker wysyłki.
- `newsletter.automation.resume` — **Aktywuj** dodaje tu zadanie, a worker umieszcza w kolejce kroki
  wszystkich, którzy czekają w tej automatyzacji. Zadanie cykliczne co dziesięć minut umieszcza w kolejce
  kroki aktywnych automatyzacji, których zadania przepadły.
- `newsletter.confirmation` — wysyła e-mail z potwierdzeniem zapisu, w najwyżej ośmiu próbach. Zadanie
  zawiera identyfikatory, nigdy adres ani link, a nieudane zachowuje tylko kod błędu i status SMTP. Pełna
  odpowiedź serwera poczty jest w dzienniku wysyłki.

Workery działają w osobnym punkcie wejścia `worker.ts` i wstrzymują się, gdy moduł jest wyłączony.
Producenci tylko dodają zadania do kolejki — nigdy nie wykonują ich od razu — więc przy dwóch lub
więcej workerach żadna wiadomość nie zostanie wysłana dwa razy.

## Zaangażowanie odbiorców

E-maile kampanii mogą zawierać śledzenie otwarć i kliknięć, dodawane w chwili wysyłki wiadomości
do każdego odbiorcy. Oba rodzaje śledzenia są **wyłączone**, dopóki operator ich nie włączy
(zobacz ustawienia poniżej); instancja bez zmienionych ustawień wysyła kampanie bez śledzenia.

- **Otwarcia** — przed końcem treści wiadomości dodawany jest niewidoczny obrazek 1×1,
  `GET /api/v1/newsletter/open.gif?token=…`. Jego wczytanie zapisuje otwarcie w rekordzie wysyłki
  odbiorcy.
- **Kliknięcia** — każdy bezwzględny link `http(s)` jest zamieniany na
  `GET /api/v1/newsletter/click?token=…&u=<destination>`. Token jest podpisany i powiązany z
  rekordem wysyłki, z identyfikatorem linku numerowanym w kolejności występowania w dokumencie
  (`link-1`, `link-2`, …) oraz z adresem docelowym, więc przekierowanie prowadzi wyłącznie do
  linku, z którym e-mail został wysłany. Token, którego nie da się zweryfikować, daje odpowiedź
  `410`; adres docelowy niezgodny z tokenem prowadzi na stronę główną storefrontu. Linki
  `mailto:` i `tel:`, kotwice w obrębie strony, linki względne oraz własne linki modułu
  (wypisanie, potwierdzenie) pozostają bez zmian. Część tekstowa wiadomości jest wysyłana bez
  zmian.

Oba adresy są budowane na publicznym bazowym adresie API, z którego korzysta link do wypisania,
a oba tokeny są ważne przez rok. Kliknięcie śledzonego linku liczy się także jako otwarcie, więc
odbiorca, którego program pocztowy blokuje obrazki, zostaje policzony, gdy kliknie link.

Dwa ustawienia w grupie **Newsletter** włączają i wyłączają oba rodzaje śledzenia niezależnie od
siebie. Oba są domyślnie **wyłączone**, więc kampania jest śledzona dopiero wtedy, gdy operator
włączy je na ekranie ustawień. Każde można ustawić osobno dla każdego kanału sprzedaży (kampania
bez kanału sprzedaży korzysta z wartości domyślnego kanału sprzedaży):

| Ustawienie | Gdy wyłączone (domyślnie) |
| --- | --- |
| `newsletter.tracking.opens_enabled` | obrazek nie jest dodawany, a otwarcia nie są liczone |
| `newsletter.tracking.clicks_enabled` | linki prowadzą prosto do celu, a kliknięcia nie są liczone |

Kampania utworzona przez API z `trackingEnabled: false` jest wysyłana bez obu rodzajów śledzenia.
E-maile automatyzacji nie są śledzone.

Liczniki wysłanych / dostarczonych / nieudanych / pominiętych / otwartych / klikniętych dla każdej kampanii
(oraz kliknięcia poszczególnych linków) są sumowane z `newsletter_send_records` i
`newsletter_engagement_events`. E-mail liczy się jako otwarty, gdy został wysłany, a potem otwarto go lub
kliknięto w nim link, zawsze raz, niezależnie od liczby otwarć; wskaźniki dzielą przez liczbę wysłanych
e-maili. Liczba otwarć jest przybliżona: program pocztowy blokujący obrazki
nie zgłasza żadnego otwarcia, a program, który wczytuje obrazki za czytelnika, zgłasza otwarcie,
które mogło nie nastąpić.

## Uprawnienia

- `newsletter:read` — podgląd subskrybentów, kampanii, automatyzacji, statystyk i zgód.
- `newsletter:write` — zarządzanie subskrybentami, kampaniami, automatyzacjami, blokami, zgodami i
  dostawcą wysyłki.

Rola z `newsletter:read`, ale bez `newsletter:write`, otwiera kampanie, automatyzacje i bloki e-mail
tylko do odczytu. Ekran o tym mówi, kanwa e-maila otwiera się tylko do odczytu (podgląd nadal działa),
a pól nie da się zmienić. Zapis, wysyłka, aktywacja, wstrzymanie, wiadomość testowa dostawcy, dodawanie
i usuwanie nie są dostępne, a wyjście nie pyta o niezapisane zmiany. Zapisana kampania nadal prowadzi
do swoich statystyk. Lista bloków e-mail zamiast *Edytuj* i *Usuń* oferuje *Wyświetl*, które otwiera
blok tylko do odczytu, z przyciskiem *Wstecz* do listy.

## Odmowy

API administracyjne odrzuca zapis, na który nie pozwala bieżący stan, z własnym kodem błędu i
zdaniem w języku operatora. Wartości, które to zdanie wymienia, są przekazywane w `details`:

| Kod | Status | Kiedy | `details` |
| --- | --- | --- | --- |
| `NEWSLETTER_CAMPAIGN_NOT_EDITABLE` | 422 | Edycja kampanii, która nie jest wersją roboczą ani zaplanowaną | `campaignId`, `status` |
| `NEWSLETTER_CAMPAIGN_NOT_CANCELLABLE` | 422 | Anulowanie kampanii, która nie jest wersją roboczą ani zaplanowaną | `campaignId`, `status` |
| `NEWSLETTER_CAMPAIGN_NOT_SENDABLE` | 422 | Wysłanie albo zaplanowanie kampanii, która nie jest wersją roboczą ani zaplanowaną | `campaignId`, `status` |
| `NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE` | 422 | Wysłanie albo zaplanowanie kampanii z filtrem kanału sprzedaży, który usunięto lub wyłączono | `campaignId`, `salesChannelId` |
| `NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY` | 422 | Wysłanie albo zaplanowanie kampanii, której filtrów nie spełnia żaden aktywny subskrybent | `campaignId` |
| `NEWSLETTER_PROVIDER_NOT_CONFIGURED` | 422 | Wysyłka kampanii na instancji produkcyjnej, gdy nie wybrano działających poświadczeń e-mail (zob. *Dostawca wysyłki*) | — |
| `NEWSLETTER_AUTOMATION_ACTIVE` | 422 | Edycja aktywnej automatyzacji; najpierw ją wstrzymaj | `automationId`, `status` |
| `NEWSLETTER_CUSTOM_FIELD_KEY_TAKEN` | 409 | Utworzenie pola niestandardowego o istniejącym kluczu | `key` |
| `NEWSLETTER_EMAIL_BLOCK_CODE_TAKEN` | 409 | Utworzenie bloku e-mail o istniejącym kodzie | `blockCode` |
| `NEWSLETTER_EMAIL_BLOCK_SYSTEM` | 422 | Usunięcie systemowego bloku e-mail | `blockId`, `blockCode` |
| `NEWSLETTER_TAG_CODE_TAKEN` | 409 | Utworzenie tagu o istniejącym kodzie | `tagCode` |
| `NEWSLETTER_TAG_IN_USE` | 409 | Usunięcie tagu, na który kieruje kampania lub który wyzwala automatyzację | `tagId`, `tagCode` |
| `NEWSLETTER_CONSENT_CODE_TAKEN` | 409 | Utworzenie zgody o istniejącym kodzie | `consentCode` |
| `NEWSLETTER_CONSENT_GRANTED` | 409 | Usunięcie zgody, którą ktoś wyraził; zamiast tego ją dezaktywuj | `consentCode` |
| `NEWSLETTER_CONSENT_TEXT_MISSING` | 422 | Zapis zgody bez treści w domyślnym języku platformy | `language` |

Publiczny zapis i zapis klienta odrzucają w ten sam sposób, w języku odwiedzającego, zapis bez
wymaganej zgody:

| Kod | Status | Kiedy | `details` |
| --- | --- | --- | --- |
| `NEWSLETTER_CONSENT_REQUIRED` | 422 | `POST /api/v1/newsletter/subscribe` lub `POST /api/v1/me/newsletter/subscribe` bez kodu wymaganej zgody (zob. *Co zapisuje zapis do newslettera*) | `missingConsentCodes` |

Do zgłoszenia #626 każda z tych odmów była odpowiedzią `VALIDATION_FAILED` z angielskim zdaniem,
a odmowy dotyczące dostawcy wysyłki i używanego tagu niosły tokeny `details.code`
`provider_not_configured` i `tag_in_use`, których już nie ma. Automatyzacja z nieprawidłowymi
krokami jest nadal odrzucana przy aktywacji odpowiedzią `422 VALIDATION_FAILED` (`details.code`
`automation_invalid` i lista `issues`), a zapis wskazujący nieznany kanał sprzedaży — odpowiedzią
`400 VALIDATION_FAILED`: obie dotyczą samego żądania.

## Storefront

Komponent formularza zapisu wielokrotnego użytku (server action, z możliwością przypisania tagu),
strona potwierdzenia podwójnej zgody, strona wypisania (z opcjonalnym powodem) oraz panel na koncie
klienta pokazujący stan subskrypcji i tagi, z przyciskami zapisu i wypisania.

Linki potwierdzenia i wypisania w e-mailach prowadzą do API, które przekierowuje na stronę w sklepie
kanału sprzedaży subskrybenta: pod jego **Adres sklepu**, a bez niego pod `STOREFRONT_BASE_URL`. Link do wypisania kończy subskrypcję, dla której go wysłano.
Gdy tego subskrybenta usunięto, `POST /api/v1/newsletter/unsubscribe` odpowiada `ok: false`, a strona
mówi, że link nie jest już ważny, i kieruje do linku z najnowszego e-maila. Odpowiedź jest taka sama
niezależnie od tego, czy adres zapisał się ponownie.

**Link do wypisania nie wygasa**, bez względu na wiek e-maila. Kończy też subskrypcję, którą ten sam
adres wznowił już po wysłaniu e-maila. Linki są podpisane kluczem
`NEWSLETTER_TOKEN_SECRET`: po jego zmianie linki w e-mailach wysłanych wcześniej niczego nie kończą.

### Wypisanie jednym kliknięciem {#one-click-unsubscribe}

Przycisk programu pocztowego wysyła `POST` pod adres linku do wypisania, z tokenem w adresie
(`/api/v1/newsletter/unsubscribe?token=…`) i treścią formularza z RFC 8058. Nie wymaga sesji, działa też w
kanale zamkniętym dla niezalogowanych i kończy tę samą subskrypcję co strona, do której prowadzi link.
Odpowiedzią jest puste `200`, także po powtórnym kliknięciu i dla każdego linku, który niczego nie
kończy: nieznanego albo usuniętego subskrybenta. Otwarcie adresu metodą `GET` niczego nie zmienia: prowadzi na stronę.

- **E-mail musi być podpisany.** Programy pocztowe pokazują przycisk tylko przy wiadomości z podpisem DKIM,
  który obejmuje oba nagłówki. Podpisuje ją usługa pocztowa, przez którą wysyłasz; sprawdź w niej, czy
  `List-Unsubscribe` i `List-Unsubscribe-Post` są wśród podpisywanych nagłówków.
- **Adres API musi zaczynać się od `https`** (`PUBLIC_API_BASE_URL`). W przeciwnym razie e-mail ma sam
  nagłówek `List-Unsubscribe`, czego wymaga RFC.
- **Wiele kliknięć naraz.** Dostawca poczty wysyła kliknięcia wszystkich swoich użytkowników z kilku adresów,
  dlatego ta trasa ma własny limit 6000 żądań na minutę z jednego adresu.
- **Gdy moduł jest wyłączony**, adres odpowiada `503 MODULE_DISABLED` z nagłówkiem `Retry-After`, więc
  program pocztowy nie ogłasza wypisania, którego nie było. W tym czasie nie wychodzi żaden newsletter, a po
  włączeniu modułu link znów działa.

**Zgody przy każdym zapisie.** Każdy własny formularz zapisu pokazuje zgody z
ekranu *Zgody*, które dotyczą kanału sprzedaży strony, z treścią w języku strony
(w domyślnym języku platformy, gdy zgoda nie ma treści w tym języku), po jednym
polu wyboru na zgodę, i wysyła kody zaznaczonych zgód razem z językiem strony:

- **Rejestracja** pokazuje je pod formularzem. Rejestracja nigdy nie czeka na
  newsletter: bez zaznaczonego pola newslettera konto powstaje bez subskrypcji.
  Gdy część pól jest zaznaczona, przeglądarka prosi też o każdą wymaganą zgodę;
  jeśli formularz zostanie mimo to wysłany, a newsletter odrzuci zapis, konto i
  tak powstaje, a jego strona główna informuje, że zapisu nie dokonano.
- **Strona Newsletter na koncie** pokazuje je nad przyciskiem *Zapisz się*,
  wymagane jako wymagane. Odmowa wraca na stronę z błędem przy każdej
  brakującej zgodzie.
  Menu konta w sklepie prowadzi do tej strony, gdy moduł jest włączony, a klient, który
  zalogował się z niej, wraca na nią.
- **Komponent formularza zapisu** pokazuje je pod polem e-mail, wymagane jako
  wymagane.
- **Zgoda na newsletter w formularzu kontaktowym** (`cms.ContactForm`) pokazuje
  je zamiast własnej etykiety zgody marketingowej, dopóki newsletter jest
  włączony — żadna nie jest wymagana, bo wiadomość i tak zostaje wysłana — i
  zapisuje z kodami zaznaczonych zgód. Gdy newsletter jest wyłączony, formularz
  zachowuje własną etykietę i nikogo nie zapisuje.

Zgoda przy rejestracji nie jest już blokiem CMS `newsletter_consent`, a moduł
nie zależy już od CMS: po wyłączeniu CMS newsletter pozostaje włączony, a
rejestracja i strona konta nadal pokazują jego zgody. Blok `newsletter_consent`
utworzony przez wcześniejszą wersję zostaje w CMS, nieużywany.

### Blok zapisu w Page Builderze

Moduł deklaruje blok Page Buildera `newsletter.Signup` (sekcja palety
*Formularze*, etykieta **Zapis do newslettera**), dzięki któremu redaktor może
umieścić formularz zapisu na dowolnej stronie CMS:

| Opcja | Znaczenie |
| --- | --- |
| Nagłówek, tekst | Opcjonalny nagłówek (z poziomem) i tekst sformatowany nad formularzem. |
| Etykieta pola e-mail, tekst zastępczy, etykieta przycisku | Własne teksty formularza. |
| Tematy | Do 12 pól wyboru, każde z etykietą i **tagiem** newslettera; zaznaczone trafiają do subskrybenta jako tagi. W panelu administracyjnym tag wybiera się po nazwie z listy istniejących tagów newslettera, a blok zapisuje jego kod. Zapisany kod, którego nie ma na liście, pozostaje wybrany; bez listy (brak uprawnienia `newsletter:read`, wyłączony moduł) kod wpisuje się jako tekst. **Topics required** wymaga zaznaczenia co najmniej jednego, a nagłówek tematów ma wtedy tę samą czerwoną gwiazdkę co wymagana zgoda; czytnik ekranu odczytuje „wymagane” w języku strony. Temat z nieprawidłowym kodem tagu nie jest pokazywany. |
| Atrybuty subskrybenta | Do 10 **pól niestandardowych** newslettera, pokazywanych po polu e-mail, a przed tematami. W panelu administracyjnym każde wybiera się spośród istniejących pól niestandardowych, co zapisuje też jego typ i etykietę. Pole tak/nie jest polem wyboru; pole tekstowe, liczbowe lub daty — odpowiednim polem do wpisania (tekst ma najwyżej 500 znaków). Każde ma opcjonalną **etykietę** (inaczej etykietę samego pola), **podpowiedź w polu** (nie dla pola tak/nie) i przełącznik **Wymagane**: wymagane pole wyboru trzeba zaznaczyć, każde inne wymagane pole — wypełnić. |
| Zgody | Zgody pokazywane przez blok, wybrane z ekranu *Zgody* (z typem; nieaktywne są oznaczone), w podanej kolejności. Każda **wymagana** zgoda, która dotyczy strony, a nie została wybrana, też jest pokazywana — po wybranych, w kolejności z ekranu *Zgody*; ustawienia bloku mówią które. Blok bez wybranych zgód pokazuje wymagane. Wybrana zgoda, która jest nieaktywna albo nie dotyczy kanału strony, nie jest pokazywana. Bez `newsletter:read` kod wpisuje się jako tekst. |
| Przypis | Opcjonalny tekst sformatowany pod zgodami, na przykład klauzula informacyjna administratora danych. |
| Układ | W linii (pole i przycisk obok siebie) albo w ramce. |
| Położenie przycisku, kształt pola | **Obok pola** (domyślnie) albo **Wewnątrz pola**: pole e-mail i przycisk mają wspólną ramkę, **Zaokrągloną** (domyślnie) albo w kształcie **Pigułki**. |
| Przycisk | **Styl**, **Wypełnienie** i **Rozmiar**, jak w bloku formularza. Bez ustawienia przycisk zachowuje swój wygląd. Z wybranym wyglądem zachowuje się jak przyciski marki, łącznie z efektem po najechaniu, w obu położeniach. |
| Kolumny tematów | Tematy w siatce 1–4 kolumn; pozostawione puste, układają się w jednym zawijanym rzędzie. |
| Ukryj etykietę pola e-mail | Ukrywa wizualnie etykietę pola e-mail; pozostaje ona etykietą pola, więc czytniki ekranu nadal ją odczytują. Użyj tekstu zastępczego, aby widzący odwiedzający wiedzieli, co wpisać. |
| Rozmiar etykiet, grubość etykiet | Rozmiar etykiety pola e-mail, etykiet atrybutów i nagłówka tematów — **Domyślny**, rozmiar ze skali typografii albo **Własny (px)**, dla każdego progu — oraz ich grubość. Bez ustawienia, jak dotąd: 14 px, półgrube. |
| Rozmiar tematów, grubość tematów | To samo dla etykiet pól wyboru tematów; widoczne, gdy blok ma tematy. |
| Rozmiar zgód i stopki, zgody i stopka kursywą | Rozmiar tekstu zgód i stopki, dla każdego progu, oraz kursywa dla obu — ustawiane w bloku, więc teksty zgód i ich tłumaczenia pozostają bez zmian. Linki zachowują podkreślenie i kolor tekstu. |
| Styl pola e-mail | **Wypełnione** (domyślnie, białe pole) albo **Obrys**: bez wypełnienia, ramka 1 px, tekst i tekst zastępczy w kolorze tekstu sekcji, dzięki czemu formularz jest czytelny na ciemnym tle, na przykład w stopce. Dotyczy także ramki z przyciskiem w środku oraz pól atrybutów. |
| Komunikaty | Teksty pokazywane po zapisie: oczekiwanie na potwierdzenie, zapisano oraz odmowy (brak zgody — przy każdej zgodzie, której dotyczy —, nieprawidłowy e-mail, nie wybrano tematu, usługa niedostępna, *zgody się zmieniły* — prośba o odświeżenie, gdy newsletter wskaże zgodę, której strona nie pokazuje — oraz, przy atrybutach subskrybenta, brak wymaganego pola). Każdy komunikat pozostawiony pusty albo z angielskim tekstem, z którym startuje nowy blok, jest pokazywany w języku strony z tłumaczeń sklepu; własny tekst jest pokazywany tak, jak go wpisano. |

**Zgody bloku zapisanego wcześniej.** Blok zapisany, zanim pojawiły się zgody,
nie ma wybranych zgód, więc pokazuje wymagane — po instalacji lub aktualizacji
zgodę platformy `newsletter_marketing` (zob. *Jeszcze nie sprawdzona* wyżej).
Jego dawna **etykieta zgody** zostaje zachowana, ale nie jest już pokazywana;
ustawienia bloku pokazują ją tylko do odczytu z przyciskiem **Utwórz zgodę z tej
treści**, który otwiera nową zgodę na ekranie *Zgody* z tą treścią, do
sprawdzenia i zapisania przez operatora.

Każdy tekst można przetłumaczyć akcją **Przetłumacz** w Page Builderze. Na
najwyższym poziomie strony blok ma też ustawienia sekcji (kotwicę, schemat
kolorów, tło, odstępy, szerokość).

**Droga zapisu.** Blok to zwykły formularz HTML wysyłany do własnego handlera
storefrontu, `POST /newsletter/subscribe`
(`storefront/app/newsletter/subscribe/route.ts`), więc działa bez JavaScriptu.
Handler:

- odpowiada `404`, dopóki moduł newslettera nie jest obecny;
- sprawdza adres e-mail tą samą regułą co backend, zachowuje najwyżej 12 kodów
  tematów zgodnych z `^[a-z0-9_-]{1,64}$` i pomija pozostałe, zachowuje
  najwyżej 32 kody zgód zgodne z `^[a-z][a-z0-9_]{0,63}$`, a jako `returnTo`
  przyjmuje tylko ścieżkę w tym samym źródle (wszystko inne wraca na `/`). Sam
  nie sprawdza zgód: o tym, które zgody obowiązują i które są wymagane,
  decyduje newsletter;
- odczytuje atrybuty subskrybenta opisane przez blok (najwyżej 10), zamienia
  każdą wartość na jej typ — zaznaczone pole wyboru to `true`, niezaznaczone
  `false`, liczba, gdy jest liczbą, data, gdy ma postać `YYYY-MM-DD`, tekst
  przycięty, najwyżej 500 znaków — i odrzuca zapis z `reason=fields`, gdy brakuje
  wymaganego;
- zapisuje przez istniejący `POST /api/v1/newsletter/subscribe` w kanale
  sprzedaży żądania, z zaznaczonymi tematami jako `tags`, atrybutami jako
  `customFields`, zaznaczonymi zgodami jako `consents`, językiem strony jako
  `language` i `source: 'cms-block'`;
- bez JavaScriptu przekierowuje (`303`) z powrotem na stronę z
  `?newsletter=pending|active|error&reason=consent|email|topics|fields|unavailable`
  i kotwicą sekcji jako fragmentem, a blok pokazuje odpowiedni komunikat.
  Odmowa z powodu brakujących zgód niesie też `missing=<kody>` i
  `nlBlock=<identyfikator bloku>`, więc tylko ten blok oznacza pola tych zgód
  (inny blok zapisu na stronie niczego nie pokazuje);
- z JavaScriptem blok przed wysłaniem sprawdza adres e-mail i to, czy każda
  wymagana zgoda jest zaznaczona — przy niezaznaczonej pojawia się komunikat
  *brak zgody* i trafia do niej fokus, a wpisane wartości zostają. Wysyła
  formularz z `Accept: application/json` i dostaje `{status: 'pending' | 'active'}`
  (200), `{error: 'consent', missingConsents: […]}` (422) albo `{error: …}` (400);
  komunikat pojawia się na miejscu, a wpisany adres zostaje.

To, czy odpowiedzią jest `pending` czy `active`, zależy od trybu potwierdzania
zapisu w kanale. Subskrypcja jest zapisywana jak każda inna — zaznaczone zgody ze
źródłem *Blok zapisu na stronie* (zob. *Co zapisuje zapis do newslettera*) — a wpis audytu
`newsletter_subscriber.subscribe` zawiera `source: 'cms-block'`,
więc te zapisy można odróżnić od pozostałych, a kod tematu, który nie pasuje do
żadnego istniejącego tagu, jest pomijany — storefront nie tworzy tagów. Moduł
ponownie sprawdza każdą wartość atrybutu względem własnych definicji pól
niestandardowych i zachowuje tylko wartości o pasującym typie (zob. *Tagi i pola
niestandardowe*).

**Rząd pól wyboru z tematami.** Aby pokazać tematy jako rząd pól wyboru — na
przykład w stopce strony — najpierw utwórz tagi (**Newsletter → Tagi i pola**), a potem
w bloku dodaj po jednym temacie na tag, nadaj mu etykietę widoczną dla
odwiedzających i wybierz jego tag. Pozostaw **Kolumny tematów** puste, aby
tematy układały się w jednym zawijanym rzędzie, albo ustaw 2–4, aby utworzyć
siatkę; włącz **Topics required**, jeśli zapis bez tematu ma być odrzucany.

Gdy moduł jest wyłączony, blok nie jest oferowany w palecie, zapisany blok nic
nie wyświetla, a handler odpowiada `404`.

`newsletter.Signup` to własny newsletter platformy. Moduł CMS zachowuje osobny
formularz **Zapis do newslettera**, `cms.NewsletterSignup`, który wysyła dane do
dowolnego zewnętrznego endpointu, dla usługi newslettera spoza platformy.

## W dzienniku audytu

Zapis, ponowny zapis, potwierdzenie, wypisanie, zablokowanie po odbiciu lub skardze, dezaktywacja i
usunięcie subskrybenta to osobne wpisy w dzienniku audytu całej platformy. Ten dziennik czyta każdy, kto ma
`audit_log:read`, bez względu na to, co widzi, dlatego wpis nazywa subskrybenta identyfikatorem i
nie zawiera adresu e-mail ani wolnego tekstu: status, źródło, kod powodu blokady i to, czy przy
wypisaniu podano powód (`hasReason`). O zgodach zawiera tylko kody i liczby: zapis i ponowny zapis
dodają źródło zgody i kody wyrażonych zgód (`consentSource`, `consentCodes`), kanał sprzedaży, dla którego je zapisano
(`consentSalesChannelId`), a gdy zmienił się język subskrybenta — nowy i poprzedni kod języka
(`language`, `previousLanguage`), wypisanie — liczbę
wycofanych rekordów (`withdrawnConsentCount`), usunięcie — liczbę rekordów usuniętych z subskrybentem
(`consentRecordCount`); nigdy treść ani język zgody. Zapis z formularza przy
podwójnym potwierdzeniu ma znacznik `awaitingConfirmation`: jego kody mówią, o co proszono, a kody
utrwalone podaje potwierdzenie. Powiązanie subskrybenta z kontem klienta to
`newsletter_subscriber.link_account`; wpis mówi, że zmienił się właściciel, ale nie na kogo. Zapis
albo wypisanie, którego klient dokonuje na subskrybencie jeszcze niepowiązanym z jego kontem, ma
znacznik `byAddressHolder`. Usunięcie subskrybentów zanonimizowanego konta
klienta to jeden wpis, `newsletter_subscriber.erase_for_account`, zapisany przy koncie, z liczbą
usuniętych subskrybentów i rekordów. Ten wpis i wpis `newsletter_subscriber.delete` podają, co
odpowiedziało archiwum zgód e-mailowych: ile zgód zachowano (`archived`), ile było już zachowanych
(`alreadyArchived`), ilu nie zachowano (`notArchived`), dlaczego (`reason`: `no_encryption_key` albo
`encryption_key_unusable`) i ile wiadomości ustawiono w kolejce (`notices`). Adres jest przy subskrybencie, powód przy subskrybencie i
jego blokadzie. Wpisy zapisane przed tą zmianą zachowują to, z czym zostały zapisane.

Wpisy są zapisywane pod poniższymi akcjami. Wpisy zapisane przed zgłoszeniem
#1843 zachowują wcześniejsze nazwy, więc wyszukiwanie, raport lub filtr
obejmujący oba okresy musi uwzględnić obie nazwy.

| Akcja | Przed zgłoszeniem #1843 |
| --- | --- |
| `newsletter_subscriber.subscribe` | `newsletter_subscribe` |
| `newsletter_subscriber.resubscribe` | `newsletter_resubscribe` |
| `newsletter_subscriber.confirm` | `newsletter_confirm` |
| `newsletter_subscriber.unsubscribe` | `newsletter_unsubscribe` |
| `newsletter_subscriber.deactivate` | `newsletter_deactivate` |
| `newsletter_subscriber.delete` | `newsletter_delete` |
| `newsletter_suppression.bounce` | `newsletter_bounce` |
| `newsletter_suppression.complaint` | `newsletter_complaint` |

Odbicie lub skarga jest zapisywana jako `newsletter_suppression.*` bez względu
na to, czy wpis wskazuje subskrybenta adresu, czy — dla adresu bez subskrybenta —
jego wiersz blokady.

Dodanie, zmiana, przesunięcie i usunięcie zgody są zapisywane jako
`newsletter_consent_definition.create`, `.update`, `.move` i `.delete`. Wpis zawiera kod, rodzaj,
flagi „wymagana” i „aktywna”, identyfikatory kanałów sprzedaży, pozycję, języki, w których zgoda ma
treść, a przy zmianie — nazwy zmienionych pól (`texts.pl-PL`, gdy zmieniła się treść polska). Nigdy
nie zawiera samej treści.

Każda zmiana tagu, pola własnego, bloku e-mail, kampanii lub automatyzacji wprowadzona przez operatora
to jeden wpis, który wskazuje tego operatora. Odrzucona zmiana nie zapisuje nic. Zmiana podaje też
nazwy zmienionych pól (`changedFields`). Żaden wpis nie zawiera nazwy, etykiety, opisu, tematu ani
treści wiadomości.

| Rekord | Akcje | Wpis zawiera |
| --- | --- | --- |
| Tag | `newsletter_tag.create`, `.update`, `.delete` | kod |
| Pole własne | `newsletter_custom_field.create`, `.update`, `.delete` | klucz i typ |
| Blok e-mail | `newsletter_email_block.create`, `.update`, `.delete` | kod, flagi „aktywny” i „systemowy”, wersję |
| Kampania | `newsletter_campaign.create`, `.update`, `.send`, `.cancel` | status, rodzaj odbiorców i identyfikatory tagów, identyfikator kanału sprzedaży, język, to, czy każdy z filtrów odbiorców jest włączony, to, czy śledzenie jest włączone, zaplanowany termin, wersję |
| Grupa kampanii | `newsletter_campaign.set_group` | liczbę członków przed zmianą i po niej |
| Automatyzacja | `newsletter_automation.create`, `.update`, `.activate`, `.pause` | status, rodzaj wyzwalacza i identyfikatory tagów, identyfikator kanału sprzedaży, język, ustawienie ponownego uruchomienia, liczbę kroków, wersję |

`newsletter_campaign.send` jest zapisywany, gdy kampania trafia do kolejki wysyłki — do wysłania od
razu albo w zaplanowanym terminie. Wpisy zapisane przed tą zmianą zachowują to, z czym zostały
zapisane, więc mogą zawierać nazwę lub etykietę.

## Akcje dostępne dla hooków {#hookable-actions}

Inny moduł, na przykład moduł nakładkowy wdrożenia albo zainstalowany pakiet,
może brać udział w zapisie do newslettera przez hook polecenia (command hook).
Typowe zastosowanie to przyznanie kodu rabatowego nowemu subskrybentowi.
Zarejestruj hook na referencji z `NEWSLETTER_HOOKABLE_ACTIONS`
(`@endora-commerce/contracts`) i dodaj `newsletter` do `dependencies` w swoim
manifeście. Hook `beforeCommit` działa wewnątrz transakcji zapisu. Widzi
niezatwierdzonego subskrybenta, może zapisywać do własnych tabel albo uruchomić
polecenie przez `ctx.run` i może odrzucić zapis własnym kodem. Odrzucenie
wycofuje cały zapis: nie powstaje subskrybent, tagi, wpis audytu ani e-mail z
potwierdzeniem. Handler `afterCommit` jest dostarczany przez outbox platformy po
zatwierdzeniu zapisu, co najmniej raz. Gdy subskrybent należy do klienta, handler
działa w kontekście przypiętym do Organizacji tego klienta. W przeciwnym razie
działa w zakresie systemowym procesu opróżniającego outbox. To, jak hooki są
uruchamiane, porządkowane i odrzucane, opisuje strona architektury *Command Bus*.

| Akcja | Referencja | Kiedy działa |
| --- | --- | --- |
| `newsletter_subscriber.subscribe` | `NEWSLETTER_HOOKABLE_ACTIONS.subscribe` | Zapisuje się adres, który nie ma subskrybenta: `POST /api/v1/newsletter/subscribe` (także blok Page Buildera), strona newslettera na koncie klienta albo operator dodający subskrybenta |
| `newsletter_subscriber.resubscribe` | `NEWSLETTER_HOOKABLE_ACTIONS.resubscribe` | Ponownie zapisuje się adres, który ma już subskrybenta, tymi samymi drogami |
| `newsletter_subscriber.confirm` | `NEWSLETTER_HOOKABLE_ACTIONS.confirm` | Otwarto link potwierdzający (double opt-in): subskrybent `pending` staje się `active` albo stosowany jest nowszy zapis subskrybenta `active` |

Wszystkie trzy oferują obie fazy. Hook i wiersz outboxu dostają te same dane, a
zawierają one wyłącznie identyfikatory i kody: `subscriberId`, `status` (po
zapisie), `previousStatus` (`null` dla nowego subskrybenta), `salesChannelId`,
`customerAccountId`, `organizationId` i `tagIds` subskrybenta. Nigdy nie dostają
adresu e-mail, tokenu potwierdzenia ani wypisania, źródła ani wartości pola
niestandardowego. Hook, który potrzebuje więcej, odczytuje subskrybenta przez
`ctx.em`. W praktyce:

- przy double opt-in `subscribe` kończy się stanem `pending`, a `confirm`
  następuje po otwarciu linku. Zapis z formularza dodaje swoje tagi dopiero przy potwierdzeniu,
  więc jego `tagIds` są w danych `confirm`. Przy single opt-in `subscribe` kończy się stanem
  `active` i potwierdzenie nie następuje. Aby zadziałać raz dla każdego nowo
  aktywnego subskrybenta, działaj, gdy `status` jest `active`, a
  `previousStatus` nie;
- ponowne wysłanie formularza przez subskrybenta, który jest już aktywny,
  uruchamia `resubscribe` z `previousStatus` równym `status`. Przy podwójnym potwierdzeniu publiczny
  zapis niczego jeszcze nie zmienia, więc `tagIds` są takie jak przed nim; po otwarciu linku
  uruchamia się `confirm` z oboma statusami `active`;
- ponowne otwarcie linku potwierdzającego albo link zapisu, który już nie czeka, nie uruchamia
  żadnego hooka.

Żaden wywołujący nie przekazuje jeszcze do tych zapisów danych rozszerzeń
(`extensions`). Wypisanie, blokada po odbiciu lub skardze, dezaktywacja i
usunięcie nie są dostępne dla hooków.

## Zdarzenia {#events}

Po zatwierdzeniu zapisu moduł emituje zdarzenie na szynie zdarzeń platformy. Nazwy
są w `NEWSLETTER_EVENTS` z `@endora-commerce/contracts`:

| Zdarzenie | Kiedy | Dane |
| --- | --- | --- |
| `newsletter.subscribed.v1` | Adres zapisuje się, po raz pierwszy albo ponownie. Przy double opt-in nowy adres jest tu zgłaszany ze statusem `pending`, a zapis adresu, który już subskrybuje, dopiero po otwarciu linku | `subscriberId`, `email`, `status` |
| `newsletter.subscriber_confirmed.v1` | Subskrybent `pending` otwiera link potwierdzający (double opt-in) i staje się `active`. Ponowne otwarcie linku albo link zapisu, który już nie czeka, nie emituje niczego | `subscriberId`, `email`, `salesChannelId` (`null`, gdy subskrybent go nie ma) |
| `newsletter.unsubscribed.v1` | Subskrybent się wypisuje | `subscriberId`, `email`, `reason` (albo `null`) |

Aby reagować na każdego, kto właśnie subskrybuje, nasłuchuj `subscribed` ze
statusem `active` **oraz** `subscriber_confirmed`. Aktywny subskrybent, który
zapisuje się ponownie, jest znów zgłaszany przez `subscribed`, więc odbiorca musi
przyjąć tego samego subskrybenta więcej niż raz.

Zdarzenia są dostarczane w obrębie procesu i nie są przechowywane: zdarzenie
przepada, gdy proces zatrzyma się w tej chwili. Do pracy, która nie może przepaść,
użyj fazy `afterCommit` [akcji dostępnej dla hooków](#hookable-actions).

## Schemat

Migracja `20260629T200954_newsletter_init.ts` tworzy `newsletter_subscribers`, `newsletter_tags`,
`newsletter_subscriber_tags`, `newsletter_custom_fields`, `newsletter_suppressions`,
`newsletter_email_blocks` (z tabelą łączącą z kanałami), `newsletter_campaigns` (z tabelą łączącą z
grupami), `newsletter_send_records`, `newsletter_engagement_events`, `newsletter_automations` i
`newsletter_automation_runs`. Nadawca, tempo wysyłki i tryb zgody są przechowywane w module
**ustawień**, a połączenie SMTP w module **poświadczeń** (bez osobnej tabeli danych
uwierzytelniających).

Migracja `20261202T143450_newsletter_consents.ts` tworzy `newsletter_consent_definitions`, tabelę
łączącą z kanałami sprzedaży `sales_channel_newsletter_consent_definitions` oraz
`newsletter_subscriber_consents` i dodaje zgodę `newsletter_marketing`.

## Po scaleniu organizacji {#when-organizations-are-merged}

Subskrybenci powiązani z duplikatem zostają powiązani z organizacją, która zostaje; status ich
subskrypcji się nie zmienia. Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu
Organizacje.
