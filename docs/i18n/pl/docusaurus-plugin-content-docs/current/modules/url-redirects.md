---
title: Przekierowania URL
description: Reguły przekierowań ze starych adresów sklepu na ich nowe strony, dla kanału sprzedaży i języka.
---

# Przekierowania URL (`url_redirects`)

Reguły przekierowań ze starych adresów sklepu na ich nowe strony: migracja z innej platformy
sklepowej, sekcja o zmienionej nazwie, wycofana strona kampanii. Reguła należy do jednego kanału
sprzedaży albo do wszystkich, a opcjonalnie do jednego języka.

## Reguły {#rules}

Reguła ma **źródło** (stary adres), **cel** (dokąd trafia odwiedzający) i **status**.

| Pole | Wartości |
| --- | --- |
| Kanał sprzedaży | jeden kanał albo wszystkie kanały |
| Język | brak (adres dokładnie taki, jaki wysyła przeglądarka) albo jeden z języków kanału (adres w obrębie tego języka, bez jego prefiksu) |
| Typ dopasowania | `exact`, `prefix` albo `pattern` |
| Obsługa parametrów zapytania | `ignore` (domyślnie), `pass` albo `match` |
| Kiedy działa | `always` albo `if_not_found` (tylko gdy stary adres nie jest działającą stroną) |
| Status | `301` (domyślnie), `302`, `307`, `308` albo `410` |
| Cel | ścieżka w sklepie, adres `https://` na dozwolonym hoście, encja katalogu lub treści, albo brak celu dla `410` |

`301` i `308` to przekierowania stałe, `302` i `307` — tymczasowe; `307` i `308` zachowują metodę
żądania. `410` odpowiada, że strona już nie istnieje, i nie ma celu.

### Typy dopasowania {#match-types}

- **Exact** — tylko ten adres. Przy obsłudze parametrów `match` źródło może zawierać parametry
  zapytania (`/list?category=7`), a reguła działa tylko wtedy, gdy żądanie ma każdy z nich; inne
  parametry są pomijane.
- **Prefix** — adres i wszystko pod nim (`/old-blog` pasuje do `/old-blog/2019/post`). Przy
  włączonej opcji *zachowaj resztę* część po prefiksie jest dołączana do ścieżki celu.
- **Pattern** — dosłowne segmenty, `*` dla dokładnie jednego segmentu albo jednej części segmentu
  (`/shop/*.html`, `/p-*`) oraz końcowe `**` dla jednego lub więcej segmentów. Wzorzec ma najwyżej
  osiem symboli wieloznacznych i zaczyna się od dosłownego segmentu, więc `/*` i `/**` są
  odrzucane. Cel może użyć tego, co dopasowały symbole wieloznaczne, jako `$1` do `$9`, po kolei.

**Wyrażenia regularne nie są obsługiwane.** Źródło, które wygląda jak wyrażenie regularne —
początkowe `^`, końcowe `$`, `.*`, `\d`, grupa w rodzaju `(a|b)`, klasa w rodzaju `[a-z]`,
kwantyfikator w rodzaju `{2}` — jest odrzucane z kodem `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED`,
który wskazuje ten fragment. Zamiast tego zapisz wzorzec za pomocą `*` i `**`. Dosłowny znak z tego
zestawu w prawdziwym adresie zapisuje się w kodowaniu procentowym: `/price%24` dla adresu
kończącego się na `$`, `/a%28b%29` dla `/a(b)`.

### Która reguła odpowiada {#which-rule-answers}

Na adres odpowiada najwyżej jedna reguła. Spośród pasujących wygrywa pierwsza w tej kolejności:

1. reguła kanału sprzedaży, z którego przyszło żądanie, przed regułą dla wszystkich kanałów;
2. według typu dopasowania: reguła `exact` z warunkami na parametry zapytania, potem `exact`, potem
   `pattern`, potem `prefix`;
3. reguła bardziej szczegółowa: dla `exact` z warunkami — więcej wymaganych parametrów; dla
   `pattern` — więcej dosłownych segmentów, potem mniej symboli wieloznacznych, potem `*` przed
   końcowym `**`, potem dłuższe źródło; dla `prefix` — dłuższy prefiks;
4. reguła bez języka przed regułą językową;
5. reguła starsza;
6. reguła o niższym identyfikatorze, co jedynie domyka kolejność.

Reguła, za którą mogą pójść tylko niektórzy zalogowani kupujący, jest po wszystkich innych: backend
pyta o nią dopiero wtedy, gdy żadna inna reguła nie odpowiada, a strona nie zostałaby znaleziona
(zob. *Reguły, za którymi mogą pójść tylko niektórzy kupujący*).

### Jak porównywane są adresy {#how-addresses-are-compared}

Źródła i żądania są porównywane w jednej, znormalizowanej postaci, więc każdy zapis starego adresu
dociera do celu jednym przekierowaniem:

- kodowanie procentowe jest kanoniczne (`/żółw` i `/%C5%BC%C3%B3%C5%82w` to jeden adres);
- litera ze znakiem diakrytycznym zapisana jako jeden znak i ta sama litera zapisana jako litera
  podstawowa i następujący po niej znak diakrytyczny (Unicode NFC i NFD) to jedna litera;
- powtórzone ukośniki są scalane, a jeden końcowy ukośnik jest usuwany;
- litery są porównywane bez rozróżniania wielkości, chyba że włączone jest
  `url_redirects.case_sensitive`;
- segmenty `.` i `..` w źródle są odrzucane.

Cel jest adresem do wysłania, więc zostaje dokładnie taki, jak go wpisano.

Źródło jest zapisywane z wielkością liter, w jakiej je wpisano, więc `/Old-Page` i `/old-page` to
dwie reguły. W kanale, który porównuje litery bez rozróżniania wielkości, obie odpowiadałyby na to
samo żądanie, dlatego druga jest odrzucana z kodem `URL_REDIRECT_SOURCE_CASE_VARIANT` — przy
zapisie lub włączeniu. Z tego samego powodu `url_redirects.case_sensitive` nie można wyłączyć w
kanale, w którym obowiązują takie pary: ustawienie jest odrzucane z kodem
`URL_REDIRECT_CASE_VARIANTS_EXIST`, który je wymienia; najpierw usuń lub scal jedną regułę z każdej
pary.

Przy obsłudze parametrów `ignore` zapytanie z żądania jest pomijane, z wyjątkiem parametrów
śledzących (`utm_*`, `gclid`, `fbclid`, `msclkid`), które trafiają do celu; przy `pass`
przenoszony jest każdy parametr, a parametr nazwany w samym celu ma pierwszeństwo.

### Adresy, których reguła nie może użyć {#addresses-a-rule-may-not-use}

Źródło nie może być technicznym adresem sklepu ani niczym pod nim: `/api`, `/_next`,
`/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/manifest.webmanifest`, `/auth/federated`,
`/service-unavailable`, `/gone` i `/seo-sitemaps`, a także plik mapy witryny w katalogu głównym, na
przykład `/sitemap-products-3.xml` albo `/sitemap-pages.xml`. Nie może też leżeć w obszarze
sklepu, bez którego kupujący się nie obejdzie, rozpoznawanym po pierwszym segmencie: `account`,
`api`, `auth`, `cart`, `checkout`, `consent`, `invitations`, `login`, `newsletter`, `organization`,
`paid-orders`, `password-reset`, `q`, `quote-request`, `quote-requests`, `register`, `register-customer`,
`session-expired`, `verify` i `withdraw`.

Ustawienie *Zarezerwowane segmenty adresów stron* (`cms.reserved_slug_segments`), puste w świeżej
instalacji, dodaje do tej listy własne obszary wdrożenia, z wyjątkiem segmentów produktów i
kategorii `p` i `c` oraz prefiksów adresów bloga, bo ich stare adresy to właśnie to, co migracja
przekierowuje. Obszary takie jak `catalog`, `search` czy `orders` nie są chronione, dopóki ich tam
nie wpiszesz: sklep na innej platformie mógł mieć takie adresy.

Wielkość liter, ukośnik na końcu i prefiks języka kanału (`/pl/checkout`) nie mają znaczenia. Reguła
prefiksowa albo wzorzec, które obejmują więcej, na przykład `/pl/**`, są przyjmowane i nie działają
dla wbudowanych obszarów, które leżą pod nimi. Dla adresu we wbudowanym obszarze nigdy nie powstaje
przekierowanie automatyczne.

### Cele {#targets}

- **Ścieżka** zaczyna się od `/`, po którym następuje znak inny niż `/` lub `\`, i nie ma segmentu
  `.` ani `..`, zapisanego wprost ani zakodowanego procentowo (`%2e`, `%2E`): `/a/../b` jest
  odrzucana, `/a/..b` nie. Przeglądarka rozwiązuje taki segment względem adresu, o który prosił
  odwiedzający, więc `/..//example.com` prowadziłoby do innej witryny.
- **Adres bezwzględny** musi używać `https://`, portu 443, nie może zawierać danych użytkownika ani
  adresu IP, jego ścieżka nie może mieć segmentu `.` ani `..` ani zaczynać się od `//`, a jego host
  musi być hostem sklepu jednego z kanałów sprzedaży
  (`sales_channels.storefront_url`) albo być wymieniony w `url_redirects.allowed_external_hosts`.
  Nazwy hostów są porównywane w zapisie ASCII (IDNA), więc łudząco podobny zapis nigdy nie pasuje
  do dozwolonego hosta.
- Cel będący **encją** wskazuje stronę przez typ i identyfikator encji, a przekierowanie podąża za
  encją pod jej bieżący adres. Moduł, do którego należy encja, rejestruje, jak znaleźć jej adresy;
  typ encji, którego nie rejestruje żaden obecny moduł, jest odrzucany.

### Łańcuchy, pętle i działające strony {#chains-loops-and-live-pages}

Zapis jest odrzucany, gdy nowa reguła przeprowadziłaby odwiedzającego przez drugie przekierowanie
(`URL_REDIRECT_CHAIN`) albo w kółko (`URL_REDIRECT_LOOP`). Wyślij łańcuch ponownie z
`flattenChains`, a reguła wcześniejsza w łańcuchu zostanie w tym samym zapisie skierowana na
ostateczny cel; status zostaje, gdy każdy krok jest trwały, a w przeciwnym razie zmienia się na
`302`. Cel, który jest starym adresem produktu lub wpisu na blogu, to łańcuch przez własne
przekierowanie tej encji, którego nie da się spłaszczyć: odmowa mówi o tym (`details.formerKey:
true`), a regułę trzeba skierować na encję.

Sprawdzenie śledzi każdy krok w języku, w którym sklep by go pokazał: `/en/old` jest dopasowywany
zarówno jako ten adres, jak i, po angielsku, jako `/old`. Reguła, której cel zaczyna się od
prefiksu języka albo go nie ma, może prowadzić do różnych reguł w różnych językach; gdy języki się
różnią, łańcucha nie da się spłaszczyć do jednego celu i jest odrzucany nawet z `flattenChains`.
Reguła ze wzorcem, której cel prowadzi z powrotem do niej samej — `/shop/*` → `/shop/$1` — to pętla;
każda inna reguła, do której może prowadzić jej cel, daje ostrzeżenie `PATTERN_TARGET_MAY_CHAIN`,
bo rzeczywiste adresy są znane dopiero przy odwiedzinach.

Usunięcie reguły, jej wyłączenie albo przeniesienie na inny adres może pozostawić przekierowanie w
dwóch krokach: regułę prefiksową zachowującą resztę adresu, za której własny stary adres odpowiadała
usunięta reguła. Nic tego nie blokuje. Formularz, pytanie o potwierdzenie na liście reguł i raport
importu ostrzegają kodem `KEEP_REMAINDER_CHAIN_LEFT` i podają ten stary adres. Dodaj dokładną regułę z
tego adresu na stronę docelową albo ustaw w następnym przekierowaniu zachowanie reszty adresu. Lista
reguł pyta przed wyłączeniem tylko wtedy, gdy jest takie ostrzeżenie. Gdy sprawdzenie się nie uda,
pytanie o usunięcie mówi o tym, a usunięcie nadal można potwierdzić.

Pętla może też powstać bez zapisu, na przykład gdy produkt przejdzie pod inny adres. Następna
kompilacja pomija wtedy jedną regułę pętli, a pozostałe działają dalej. Wybiera ją w tej kolejności:
reguła pod adresem działającej strony, żeby strona pokazała się każdemu, kto może ją zobaczyć; reguła
dotycząca tylko zalogowanych kupujących; reguła automatyczna przed regułą zapisaną przez operatora; pojedynczy adres przed wzorcem, a
wzorzec przed prefiksem; reguła zmieniona najpóźniej. Lista reguł oznacza ją jako *Pominięte: pętla* i
wymienia do pięciu przekierowań, z którymi tworzy pętlę; tak samo zakładka **Stan w kanałach**. Zmień
lub usuń jedno z nich. Gdy w pętli nie ma działającej strony, pozostałe przekierowania kończą się
stroną „nie znaleziono”.

Reguła `always`, której źródłem jest działająca strona, ukryłaby tę stronę, więc jest odrzucana z
kodem `URL_REDIRECT_SHADOWS_LIVE_PAGE`, dopóki zapis nie potwierdzi jej przez `confirmShadowing`.
Reguła `if_not_found` nad działającą stroną zostaje zapisana z ostrzeżeniem
`SHADOWED_BY_LIVE_PAGE`: zacznie działać dopiero, gdy strony zabraknie.

Reguła jest nad działającą stroną, gdy odpowiedziałaby na żądanie tej strony. Reguła bez języka pod
`/en/lamps` jest nad stroną angielską; pod `/lamps` jest nad stroną w języku domyślnym, gdy adresy
tego języka nie mają prefiksu. Tam, gdzie sklep sam tylko odsyła z adresu na jego stronę — z
`/lamps`, gdy język domyślny ma prefiks, albo z adresu z prefiksem tego języka, gdy go nie ma —
reguła `always` odpowiada wcześniej niż sklep i nie ukrywa żadnej strony. Reguła `if_not_found` pod
takim adresem czeka i zostaje zapisana z ostrzeżeniem `BEHIND_REDIRECT_TO_LIVE_PAGE`.

Cel będący ścieżką w regule z językiem zapisuje się bez prefiksu języka, tak jak jej stary adres:
prefiks dodaje sklep, więc `/en/c/tools` w regule dla angielskiego prowadziłoby do `/en/en/c/tools`.
Zapis i import przyjmują taki cel z ostrzeżeniem `TARGET_REPEATS_LANGUAGE_PREFIX`, które podaje
ścieżkę do wpisania (`/c/tools`). Ostrzeżenia nie ma tam, gdzie język reguły nie ma prefiksu.

Formularz reguły ostrzega też, gdy cel będący ścieżką nie prowadzi do żadnej strony
(`TARGET_NOT_A_PAGE`): żaden produkt, kategoria, strona CMS ani strona bloga kanału nie ma tego
adresu w żadnym języku, w którym odwiedzający może go zobaczyć, i nie jest to jedna z własnych stron
sklepu. Regułę można zapisać, jeśli strona dopiero powstanie. Import tego nie sprawdza. Cel z `$1`,
cel zachowujący resztę adresu oraz plik, na przykład `/robots.txt`, nie są sprawdzane.

### Limity {#limits}

Kanał sprzedaży mieści najwyżej 100 000 reguł, z czego najwyżej 1 000 to reguły typu prefix lub
pattern. Reguła dla wszystkich kanałów liczy się do limitu każdego kanału. Do
doboru serwera: każdy proces sklepu potrzebuje na jeden kanał sprzedaży około 25 MB pamięci przy
50 000 przekierowań i około 50 MB przy 100 000.

## Przekierowania automatyczne {#automatic-redirects}

Gdy strona CMS dostaje nowy adres — zmienia się jej slug albo zostaje przeniesiona pod innego
rodzica — moduł zostawia regułę z poprzedniego adresu, w każdym kanale sprzedaży i języku, w którym
strona była serwowana. Strona podrzędna, której adres zawiera adres rodzica, przenosi się razem z
nim i dostaje własną regułę.

Gdy kategoria dostaje nowy adres — zmienia się jej klucz globalny, klucz kanału sprzedaży albo klucz
języka — moduł zostawia regułę z poprzedniego adresu, w każdym kanale sprzedaży i języku, w którym
ten adres należał do kategorii. Kategoria ma adres w każdym kanale sprzedaży, który ją pokazuje: w
kanale bez przypisanych kategorii — każda kategoria; w kanale z przypisanymi kategoriami — kategoria
przypisana do niego razem ze wszystkimi kategoriami nadrzędnymi. Tam, gdzie poprzedni klucz nadal
jest jednym z kluczy kategorii w tym kanale i języku, reguła nie działa: tym adresem zajmuje się sam
moduł `catalog`, wyświetlając kategorię albo przekierowując. Kategoria, którą kanał przestaje
pokazywać albo znowu pokazuje, nie zmienia adresu: nie zostawia w nim reguły, a reguła dodana ręcznie
dla jej adresu w tym kanale działa, dopóki kanał jej nie pokazuje.

Reguła automatyczna to reguła dokładna `308` stosowana `if_not_found`, a jej celem jest sama strona
CMS lub kategoria. Lista pokazuje ją z pochodzeniem *Automatyczne (strona przeniesiona)*, także
regułę kategorii. Ponieważ celem jest strona CMS lub kategoria, reguła podąża za nią przy kolejnych
przeniesieniach; jeśli poprzedni adres zajmie później druga strona CMS lub kategoria i również się
przeniesie, reguła zostaje skierowana na nią.

- **Kiedy** — zmiana zostaje przechwycona kilka sekund po zapisie, a przebieg co 15 minut porównuje
  każdy śledzony adres z zapamiętanym, więc przeniesienie wykonane, gdy moduł był wyłączony albo
  worker zatrzymany, i tak zostaje zapisane. Gdy moduł albo moduł będący właścicielem stron zostaje
  ponownie włączony, następny przebieg najpierw zapamiętuje bieżące adresy i nie zostawia reguł dla
  przeniesień wykonanych w czasie wyłączenia.
- **Brak reguły** — gdy poprzedni adres zajmuje już reguła ręczna w tym kanale lub dla wszystkich
  kanałów, albo gdy `url_redirects.automatic_enabled` jest wyłączone dla kanału. Reguła ręczna bez
  języka blokuje przekierowanie automatyczne, gdy leży pod tym samym adresem w przeglądarce, czyli
  pod starą ścieżką poprzedzoną prefiksem języka, jeśli język go ma. Nowy adres i tak zostaje
  zapamiętany, więc ponowne włączenie ustawienia nie tworzy reguł dla starszych przeniesień.
- **Gdy strona wraca na poprzedni adres** — albo zajmuje go inna strona — reguła automatyczna z tego
  adresu przestaje działać w ciągu kilku sekund. Zanim sklep zastosuje regułę automatyczną odczytaną
  ponad 2 sekundy wcześniej, pyta backend, a przekierowania automatycznego nie przechowuje żadna
  przeglądarka ani pamięć podręczna. W ciągu tych kilku sekund odwiedzający może jeszcze trafić pod
  drugi adres.
- **Limit reguł** — przeniesienie, które przekroczyłoby limit reguł kanału, nie zostaje zapisane, a
  stan kanału pokazuje ostrzeżenie `automatic_overflow`; przeniesienie jest ponawiane w każdym
  przebiegu, a ostrzeżenie znika, gdy przebieg zapisze reguły bez osiągnięcia limitu.
- **Trwający import pliku** — przebieg czeka na niego do 5 sekund, a w przeciwnym razie ponawia te
  same strony 30 sekund później; żadne przeniesienie nie ginie.
- **Usunięta strona** — raz dziennie moduł usuwa reguły automatyczne wskazujące na stronę, która już
  nie istnieje, razem z jej zapamiętanymi adresami. Reguły ręczne pozostają nietknięte. Gdy moduł
  będący właścicielem stron jest wyłączony, żadna z jego stron nie jest uznawana za usuniętą i nic
  nie jest usuwane.
- **Gdy Przekierowania URL są wyłączone** — nic nie jest zapamiętywane i nie powstaje żadna reguła
  automatyczna, także dla przeniesień wykonanych w tym czasie (zob. *Kiedy*).

## Dziennik nieznalezionych adresów {#the-not-found-log}

Sklep zgłasza adresy, o które pytali odwiedzający i na które odpowiedziała strona „nie znaleziono”,
osobno dla każdego kanału sprzedaży, dopóki `url_redirects.not_found_log_enabled` jest włączone dla
kanału. Zachowywana jest tylko ścieżka, bez parametrów zapytania, z liczbą zapytań oraz czasem
pierwszego i ostatniego: adres odwiedzającego, przeglądarka ani strona odsyłająca nie są wysyłane
ani przechowywane. Sklep wysyła to, co policzył, najwyżej raz na minutę, a backend zapisuje to co
pięć minut, więc adres pojawia się w dzienniku w ciągu około sześciu minut. Wyłączenie ustawienia
sprawia, że nic nowego nie jest zapisywane; to, co już zapisano, zostaje do wygaśnięcia.

- **Nigdy nie trafiają do dziennika** — numer strony, której lista nie ma (`/c/lamps?page=999`), bo
  sama lista istnieje; adres w obszarze sklepu, który nie jest stroną katalogu, CMS
  ani bloga ([chronione obszary](#addresses-a-rule-may-not-use), takie jak konto czy logowanie;
  adresy produktów `p/…`, kategorii `c/…` i bloga trafiają do dziennika), adres z `@` oraz
  adres z częścią wyglądającą na token albo klucz: długi ciąg cyfr szesnastkowych, identyfikator
  w rodzaju `0b7c6f1e-…` albo długa mieszanka liter i cyfr. Prefiks języka jest usuwany przed tymi
  sprawdzeniami. Backend sprawdza każdy adres ponownie, zanim go zachowa.
- **Ograniczenia** — ścieżka jest zachowywana do 512 znaków; dłuższa zostaje w tym miejscu ucięta i
  oznaczona jako *Skrócony*. Każde pięciominutowe okno zachowuje najwyżej 2 000 nowych ścieżek na
  kanał. Kanał przechowuje najwyżej 20 000 ścieżek: ponad tę liczbę najpierw znikają ścieżki, o które
  zapytano raz, potem te widziane najdawniej. Ścieżki niezachowane z powodu ograniczeń są liczone, a
  ekran pokazuje, ile ich było w ciągu ostatniej doby.
- **Wygaśnięcie** — ścieżka, o którą nikt nie zapytał ponownie w ciągu
  `url_redirects.not_found_retention_days` (domyślnie 90 dni), jest usuwana przez codzienne
  porządkowanie.
- **Naprawa wpisu** — *Utwórz przekierowanie* otwiera formularz reguły z wypełnioną ścieżką i
  kanałem; zapisanie reguły zdejmuje wpis z listy otwartych. *Odrzuć* zdejmuje wpis z listy bez
  reguły. Oba rodzaje są widoczne ponownie po zaznaczeniu *Pokaż też odrzucone i przekierowane*;
  odrzucona ścieżka, o którą ktoś zapyta ponownie, pozostaje odrzucona.

Liczba trafień i ostatnie trafienie każdej reguły pochodzą z tych samych zgłoszeń: sklep liczy
udzielone przekierowania i odpowiedzi `410`, a backend sumuje je co pięć minut. Regułę, za którą
mogą pójść tylko niektórzy kupujący, liczy sam backend, za każdym razem, gdy odpowiada nią
kupującemu. Liczby są
przybliżone — zatrzymany proces sklepu traci to, czego nie zdążył wysłać — a ich aktualizacja nie
zmienia wersji reguły, więc reguła otwarta do edycji przed aktualizacją nadal się zapisze.

Liczby trafień i liczby zapytań o nieistniejące adresy pochodzą z otwartego endpointu, więc służą
do sortowania i przeglądu, a nie są pomiarem; nic w module nie reaguje na nie automatycznie. Każde
zgłoszenie jest ograniczone do 1 000 000 na regułę, na ścieżkę i dla liczby pominiętych ścieżek, a
zapisana liczba przestaje rosnąć przy 9 007 199 254 740 991.

## Mapy witryny {#sitemaps}

Mapa witryny (`seo`) nie zawiera adresu, który reguła obowiązująca w kanale by przekierowała albo
dla którego odpowiedziałaby `410` — tylko w tym języku: reguła na `/en/old` pomija adres angielski,
nie polski. Tak samo sprawdzane są stałe strony sklepu. Mapa pyta ten sam mechanizm dopasowania co
sklep, na publicznych regułach kanału. Reguła, której cel widzą tylko niektórzy zalogowani
kupujący, do nich nie należy: nigdy nie działa na działającej stronie, więc działająca strona
będąca źródłem takiej reguły zostaje w mapie, a zapis tej reguły zwraca ostrzeżenie
`LAZY_RULE_OVER_LIVE_PAGE`. Zmiana reguły oraz włączenie lub wyłączenie Przekierowań URL trafia do
mapy witryny najpóźniej po 2 minutach i jednym odświeżeniu kanału. Gdy reguł nie da się odczytać,
mapa nie jest budowana od nowa: nadal serwowana jest poprzednia, a budowanie powtarza się samo. Gdy
Przekierowania URL są wyłączone, mapa zawiera wszystkie adresy.

Linki stron do wersji językowych (`hreflang`) podlegają tej samej zasadzie: strona nie wskazuje
języka, którego adres obejmuje publiczna reguła, więc strona i mapa witryny wymieniają te same
języki. Gdy reguła obejmuje adres języka domyślnego, znika też link `x-default`, a strona, której
został tylko własny język, nie wskazuje żadnego innego. Linki uwzględniają zapisaną regułę po około
15 sekundach, tak jak przekierowania. Strona nigdy nie czeka na reguły: gdy nie da się ich od razu
odczytać, wymienia swoje języki tak jak dotąd.

## W sklepie {#on-the-storefront}

Sklep pobiera publiczne reguły każdego kanału raz i pyta backend ponownie najwyżej co 15 sekund,
więc zapisana, zmieniona albo usunięta reguła zaczyna albo przestaje działać około 15 sekund po
skompilowaniu mapy przekierowań kanału. Reguła odpowiada, zanim sklep zrobi z adresem cokolwiek
innego — przekierowanie językowe, stronę logowania zamkniętego sklepu, własne przekierowania bloga
— więc stary adres prowadzi do celu jednym przekierowaniem.

Tak samo kompilowana jest zmiana celu, jeśli może przenieść jego adres albo zmienić to, kto go
widzi: zmiana klucza URL, statusu, kanałów sprzedaży lub grupy odbiorców. Zmiana tekstów, zdjęć,
stanu magazynowego ani cen produktu niczego nie kompiluje. Początek lub koniec okresu publikacji
produktu, który nadchodzi sam, jest zauważany w ciągu około pięciu minut.

- **Przekierowania.** Reguła `301`, `302`, `307` albo `308` odpowiada tym statusem i celem jako
  `Location`. Odpowiedź stałą pamięć podręczna może przechowywać przez godzinę, osobno dla każdego
  kanału (`Vary: X-Sales-Channel`); tymczasowej nie przechowuje, podobnie jak przekierowania
  automatycznego (zob. *Gdy strona wraca na poprzedni adres*). Nie przechowuje też żadnej
  odpowiedzi dla adresu, który sklep najpierw skierowałby na język wybrany przez `Accept-Language`
  albo ciasteczko języka odwiedzającego, gdy kanał ma regułę językową: język innego odwiedzającego
  może trafić na inną regułę, więc taka odpowiedź ma `Vary: Accept-Language, Cookie` i
  `Cache-Control: private, no-store`, tak jak samo przekierowanie językowe.
- **Cel prowadzący poza witrynę.** Jeśli cel, rozwiązany względem adresu, o który prosił
  odwiedzający, byłby ścieżką zaczynającą się od `//`, żadna reguła nie odpowiada, a sklep obsługuje
  adres tak, jakby żadna reguła nie pasowała. Zapisanie takiego celu jest odrzucane (zob. *Cele*);
  to zachowanie obejmuje reguły zapisane przed wprowadzeniem tej odmowy.
- **`410`.** Reguła `410` odpowiada stroną *Ta strona już nie istnieje* z odnośnikami do strony
  głównej i wyszukiwania, w języku strony — z prefiksu językowego adresu, a bez niego w domyślnym
  języku kanału, tym samym co `lang` dokumentu, niezależnie od języka przeglądarki — ze statusem `410` i `X-Robots-Tag: noindex`.
  Strona mieści się pod `/gone`, do którego prowadzi tylko reguła `410`: zapytanie o samo `/gone`
  zwraca zwykłą stronę „nie znaleziono”, a strona CMS o slugu `gone` nie jest osiągalna ani pod
  `/gone`, ani z prefiksem języka (`/en/gone`).
- **Ukośnik na końcu.** Adres kończący się na `/` jest dopasowywany bez niego: reguła na `/x`
  odpowiada dla `/x/` jednym przekierowaniem, a reguła językowa na `/c/x` dla `/en/c/x/`. Gdy żadna
  reguła nie odpowiada, sklep kieruje `/x/` na `/x` statusem `308`, jak dotąd.
- **Powtórzone ukośniki i ukośniki wsteczne.** `//old-page` i `\old-page` wymagają dwóch
  przekierowań: framework sklepu najpierw odpowiada `308` na adres z jednym ukośnikiem, a dopiero
  potem odpowiada reguła. Oba są stałe. Wielkość liter, końcowy ukośnik, kodowanie procentowe i
  parametry zapytania wymagają jednego. Pierwszy krok można usunąć na serwerze pośredniczącym — zob.
  *Jedno przekierowanie przy powtórzonych ukośnikach* poniżej.
- **Pliki.** Obraz, plik do pobrania albo inny plik dopasowuje tylko reguła bez języka.
- **Reguły, za którymi mogą pójść tylko niektórzy kupujący.** Reguła, której cel widzą tylko
  niektórzy zalogowani kupujący, nigdy nie należy do reguł publicznych. Gdy zalogowany kupujący
  otworzy adres produktu, kategorii, bloga albo CMS, który nie istnieje, sklep raz pyta backend,
  czy taka reguła go dotyczy: reguła `301` albo `308` odpowiada wtedy `308`, reguła `302` albo
  `307` odpowiada `307`, a reguła `410` zwykłą stroną „nie znaleziono”. Wszyscy inni dostają stronę
  „nie znaleziono”. W kanale, którego domyślny język ma prefiks, adres bez prefiksu jest kierowany
  na adres z prefiksem, zanim odpowie jakakolwiek strona, więc taka reguła podaje adres z prefiksem
  (`/pl/old`) albo jest regułą językową. Formularz reguły ostrzega, gdy reguła bez języka z tego
  powodu nigdy by nie zadziałała, i podaje oba wyjścia.

### Reguły publiczne {#the-public-rules}

Publiczne reguły kanału to odpowiedź `GET /api/v1/storefront/url-redirects/map` dla każdego, bez
logowania. Nigdy nie zawierają niczego z reguły, za którą mogą pójść tylko niektórzy kupujący — ani
jej starego adresu, ani identyfikatora, ani celu, ani liczby takich reguł — ani adresu strony,
której anonimowi odwiedzający nie mogą widzieć. Kanał zamknięty dla anonimowych odwiedzających
odpowiada pustą mapą, taką samą jak kanał bez reguł. Na takie reguły odpowiada backend, po jednym
adresie, tylko wtedy, gdy sklep ma pokazać zalogowanemu kupującemu stronę „nie znaleziono”, i tylko
kupującemu, który może widzieć cel.

### Kanały zamknięte dla anonimowych odwiedzających {#channels-closed-to-anonymous-visitors}

Każda reguła kanału zamkniętego dla anonimowych odwiedzających działa jak reguła, za którą mogą
pójść tylko niektórzy kupujący. W takim kanale:

- reguła `always` na działającej stronie nie działa: strona jest wyświetlana;
- reguła `410` odpowiada zwykłą stroną „nie znaleziono”;
- reguła `301` odpowiada `308`, a reguła `302` odpowiada `307`;
- reguła na ścieżce pliku (obrazu, pliku do pobrania) nie działa.

### Sklep za serwerem pośredniczącym {#running-the-storefront-behind-a-proxy}

Pytając o adres zalogowanego kupującego, sklep przekazuje adres odwiedzającego
(`X-Forwarded-For`) w postaci, w jakiej go otrzymał. Wpisz serwer sklepu do
`TRUSTED_PROXY_ADDRESSES` albo `TRUSTED_PROXY_HOPS` backendu, aby limit 60 zapytań na minutę był
liczony na odwiedzającego, a nie tylko na sesję. Serwer pośredniczący przed sklepem musi nadpisać
`X-Forwarded-For` adresem, z którego otrzymał żądanie, albo dopisać ten adres na końcu: backend
liczy adres wskazany przez zaufane przeskoki, a wartość wysłana przez odwiedzającego, która dotrze
do niego bez zmian, zostałaby policzona zamiast niego.

Ten sam wpis sprawia, że zgłoszenia sklepu do dziennika nieznalezionych adresów liczą się jako
zgłoszenia sklepu: do 2 000 nowych ścieżek na kanał co pięć minut. Zgłoszenie z każdego innego
adresu, albo takie, które dociera do backendu z adresu sklepu, ale z własnym przekazanym adresem,
zachowuje najwyżej 200 nowych ścieżek na adres nadawcy i 500 dla wszystkich takich nadawców razem,
na kanał co pięć minut. Bez serwera sklepu w `TRUSTED_PROXY_ADDRESSES` albo `TRUSTED_PROXY_HOPS`
te same limity obejmują również zgłoszenia samego sklepu.

Serwer pośredniczący, który obsługuje kilka kanałów z jednego sklepu, podaje kanał w
`X-Sales-Channel`. Stałe odpowiedzi reguł zależą od tego nagłówka (`Vary`), więc pamięć podręczna
przed sklepem przechowuje jedną odpowiedź na kanał.

`Location` przekierowania jest rozwiązywany względem źródła (origin) żądania, które otrzymał sklep, a cel w tym samym źródle jest wysyłany jako sama ścieżka. Uruchamiaj sklep z `HOSTNAME=0.0.0.0`, tak jak robi to obraz referencyjny: przy `HOSTNAME` wskazującym pętlę zwrotną, np. `127.0.0.1`, Next.js podaje sklepowi `localhost` jako to źródło i przekierowania kierują wtedy odwiedzających pod `http://localhost:<port>/…`. Przekierowania językowe zachowywały się tak również przed tym modułem.

### Jedno przekierowanie przy powtórzonych ukośnikach {#one-redirect-for-repeated-slashes}

To krok opcjonalny. Wdrożenie, które ma nginx przed sklepem, może tam scalać powtórzone ukośniki,
tak aby `//old-page` docierał do sklepu jako `/old-page`, a reguła odpowiadała jednym
przekierowaniem:

```nginx
location / {
    # A request whose path holds "//" is forwarded with nginx's normalised URI, in which
    # merge_slashes (on by default) has collapsed the repeated slashes. Every other request
    # is forwarded exactly as the visitor sent it.
    if ($request_uri ~ "^[^?]*//") {
        rewrite ^ $uri break;
    }
    proxy_pass http://storefront_upstream;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Sklep wyświetla wtedy stronę pod scalonym adresem zamiast na niego przekierowywać; jej link
kanoniczny nadal wskazuje adres z jednym ukośnikiem. Ten przykład nie zmienia ukośników wstecznych:
do nich potrzebna jest reguła normalizacji w CDN. Zanim na tym polegasz, sprawdź wynik trybem
na żywo testera.

### Kiedy adres nadal wymaga dwóch przekierowań {#when-an-address-still-takes-two-redirects}

Poza powtórzonymi ukośnikami dwa przypadki wymagają dwóch przekierowań i oba są akceptowane:

- **Zaraz po zmianie klucza URL.** Reguła, której celem jest produkt, zachowuje adres celu
  znaleziony przy ostatniej kompilacji kanału. Przez kilka sekund, do skompilowania zmiany, reguła
  kieruje odwiedzających pod poprzedni adres, który produkt przekierowuje jeszcze raz pod nowy.
- **Końcowy ukośnik na adresie, który katalog przekierowuje sam**, na przykład na dawnym kluczu
  produktu: sklep najpierw usuwa ukośnik, a potem odpowiada własne przekierowanie produktu. Te
  adresy nie są regułami, więc sklep nie zna ich, zanim odpowie strona.

## Przekierowania produktów i bloga są osobne {#product-and-blog-redirects-are-separate}

Przekierowania, które produkt lub wpis na blogu zachowuje ze swoich dawnych adresów, należą do
modułów `catalog` i `blog` i podlegają przełącznikowi modułu `seo`. Wyłączenie `seo` nie
zatrzymuje reguł tego modułu, a wyłączenie tego modułu nie zatrzymuje przekierowań produktów i
bloga: oba przełączniki są niezależne.

## Import i eksport pliku {#importing-and-exporting-a-file}

Przekierowania przenosi się jako plik CSV przez **centrum importu i eksportu**, jako encję
*Przekierowania URL*: `url_redirects:read` pozwala eksportować, `url_redirects:write` importować.
Jeden wiersz to jedna reguła.

| Kolumna | Wartości | Domyślnie |
| --- | --- | --- |
| `action` | `upsert` albo `delete` | `upsert` |
| `channel` | **kod** kanału sprzedaży; pusta dla wszystkich kanałów | pusta |
| `language` | język kanału; pusta dla adresu w postaci wysłanej przez przeglądarkę | pusta |
| `match` | `exact`, `prefix` albo `pattern` | `exact` |
| `source` | stary adres (wymagany) | — |
| `query` | `ignore`, `pass` albo `match` | `ignore` |
| `applies` | `always` albo `if_not_found` | `always` |
| `status` | `301`, `302`, `307`, `308` albo `410` | `301` |
| `target_type` | `path`, `url` albo typ encji, np. `product`, `category`, `cms_page`, `blog_post` | `path` albo `url`, odczytane z `target` |
| `target` | ścieżka, adres `https://` albo identyfikator lub klucz biznesowy encji | — |
| `keep_remainder` | `true` albo `false` (reguły prefiksowe) | `false` |
| `enabled` | `true` albo `false` | `true` |
| `note` | do 500 znaków | pusta |
| `origin`, `id` | zapisywane przez eksport, pomijane przez import | — |

`target` jest wymagany, chyba że status to `410`. `target_type` można pominąć, także całą kolumnę:
cel zaczynający się od `/` jest wtedy ścieżką, a zaczynający się od `http://` lub `https://` pełnym
adresem, więc dwukolumnowa lista starych i nowych adresów z innego sklepu importuje się bez zmian.
Stary adres z parametrami, na przykład `/old.php?id=7`, wymaga `match` w kolumnie `query`.
Każdy inny cel wymaga `target_type`, a wiersz bez niego jest odrzucany. Podany `target_type` zawsze
ma pierwszeństwo. Cel będący encją można podać jej
identyfikatorem albo kluczem biznesowym: SKU produktu, ścieżką slugów kategorii, np. `tools/drills`,
samym kluczem kategorii, np. `drills`, slugiem strony CMS albo wpisu na blogu. Klucz jest szukany
tylko wśród encji, które importujący administrator może zobaczyć, więc encja dla niego niewidoczna
zostaje odrzucona tak samo jak nieistniejąca. Administrator widzi produkt z uprawnieniem
`catalog:read`, w granicach reguł widoczności produktów, kategorię z `catalog:read`, stronę CMS z
`cms.read`, a wpis lub kategorię bloga z `blog.read` — przy identyfikatorze tak samo jak przy kluczu, i w eksporcie.
Kolumna, której format nie zna, odrzuca cały plik;
plik ma najwyżej 100 000 wierszy.

Wiersz jest dopasowywany do zapisanej reguły po kanale, języku, typie dopasowania i starym adresie:
dopasowanie zmienia tę regułę, brak dopasowania tworzy nową, a `action=delete` ją usuwa. Każdy
wiersz jest sprawdzany tak jak zapis, a pętle i łańcuchy — dla całego pliku razem z zapisanymi
regułami. Odrzucony wiersz jest zgłaszany z powodem, a pozostałe wiersze są stosowane; odrzucony
jest też wiersz, którego stary adres wystąpił wcześniej w pliku. Wiersz `always` nad działającą
stroną jest importowany z ostrzeżeniem. Wiersze oznaczone przez eksport jako `product` albo `blog`
to własne dawne adresy produktów i bloga: są pomijane. Opcja *Kieruj łańcuchy na stronę docelową*
kieruje wiersz, który łączyłby się w łańcuch z innym przekierowaniem, na stronę docelową zamiast go
odrzucać.

**Najpierw sprawdzenie.** Centrum zawsze najpierw sprawdza plik i niczego nie zapisuje: pokazuje,
ile reguł zostałoby utworzonych, zmienionych, pozostawionych bez zmian, usuniętych, pominiętych i
odrzuconych, oraz wymienia po numerze wiersza każdy wiersz, który nie jest zwykłym utworzeniem, z
powodem i ostrzeżeniami w języku, w którym pracuje administrator, oraz ich kodami obok.
*Zastosuj* importuje następnie ten sam plik. Eksport zapisuje każdą regułę z celem-encją jako
identyfikatorem, pomija regułę, której celu eksportujący administrator nie może zobaczyć, i podaje,
ile ich pominął, a notatkę zaczynającą się od `=`, `+`, `-` lub `@` zapisuje tak, by arkusz
kalkulacyjny pokazał ją jako tekst; wyeksportowany plik importuje się z powrotem bez zmian.

**W trakcie stosowania pliku.** Inne zmiany przekierowań czekają, aż import się zakończy. Zmiana,
która czekałaby dłużej niż kilka sekund, jest odrzucana z kodem
`URL_REDIRECT_BULK_CHANGE_IN_PROGRESS` i można ją powtórzyć po zakończeniu importu. Jeśli między
sprawdzeniem a zastosowaniem zapisano przekierowanie, z którym plik jest w konflikcie — ten sam
stary adres zapisany innymi wielkimi literami w kanale, który nie rozróżnia wielkości liter, albo
o jedną regułę za dużo dla kanału — zastosowanie odrzuca cały plik i niczego nie zapisuje.

**Cofanie.** Każdy zastosowany plik to jedna zmiana w dzienniku audytu i jest widoczny w zakładce
**Importy**, gdzie można go cofnąć: reguły przez niego utworzone są usuwane, a zmienione lub
usunięte — przywracane. Reguła zmieniona od czasu importu pozostaje bez zmian i jest wymieniona ze
swoim starym adresem. Reguła, którą zmienił późniejszy import albo usunęło zbiorcze usunięcie, liczy
się jako niezmieniona, gdy ten import lub to usunięcie zostanie cofnięte, więc kilka importów można
cofnąć jeden po drugim, od najnowszego. Bez zmian pozostaje też reguła, której stary adres zajmuje
teraz inne przekierowanie zapisane innymi wielkimi literami w kanale, który nie rozróżnia wielkości
liter. Import można cofnąć raz. Cofanie nie
sprawdza ani pętli, ani limitów kanału: przywrócona reguła może zamknąć pętlę z przekierowaniem
zapisanym po imporcie — import zmienił `/a` → `/b` na `/a` → `/c`, późniejszy zapis dodał
`/b` → `/a`, a cofnięcie przywraca `/a` → `/b` — i wtedy następna kompilacja pomija jedną regułę
tej pętli (zobacz *Łańcuchy, pętle i działające strony*). Przywrócone reguły mogą też
przekroczyć limit kanału, jeśli w międzyczasie go zapełniono; wszystkie reguły nadal działają, a
nowe przekierowanie w tym kanale jest odrzucane, dopóki odpowiednio wielu się nie usunie.

## Cofanie zbiorczego usunięcia {#undoing-a-bulk-delete}

Przekierowania usunięte razem z listy reguł można przywrócić przez **180 dni**. Mówi o tym
potwierdzenie, a po usunięciu lista oferuje **Cofnij** obok swojego komunikatu, dopóki nie
wykonasz kolejnej akcji zbiorczej albo nie opuścisz listy. Każde zbiorcze usunięcie jest też
wymienione w zakładce **Usunięcia zbiorcze**, od najnowszego, z czasem, autorem, liczbą
przekierowań, terminem, do którego można je cofnąć, i stanem; użytkownik z `url_redirects:write`
może je tam cofnąć.

Kolumna **Usunięte przez** podaje administratora: imię i nazwisko albo adres e-mail, gdy konto nie ma
nazwiska, a przy Twoich usunięciach *Ty*. Administrator, którego konto usunięto później, nadal jest
podany z nazwiska. Gdy nazwiska nie da się odczytać, kolumna pokazuje identyfikator administratora;
usunięcie bez administratora ma opis *Nieznany*.

**Co wraca.** Każde przekierowanie wraca ze swoim identyfikatorem, wartościami, liczbą trafień,
ostatnim trafieniem i czasem utworzenia, więc zachowuje swoje miejsce wśród nakładających się
reguł: z dwóch równie szczegółowych reguł pasujących do jednego adresu nadal odpowiada starsza.
Przekierowanie pochodzące z importu zachowuje to powiązanie tylko wtedy, gdy import jest nadal na
liście. Cofnięcie to jedna zmiana w dzienniku audytu, pod tym samym identyfikatorem co usunięcie.

**Co pozostaje usunięte.** Cofnięcie nigdy nie nadpisuje przekierowania i nie zmienia żadnego
innego. Przekierowanie, którego nie da się przywrócić, jest wymienione ze swoim starym adresem i
powodem, a wszystkie pozostałe zostają przywrócone:

| Powód | Co oznacza | Jak go usunąć |
| --- | --- | --- |
| Inne przekierowanie ma teraz ten stary adres | Przekierowanie utworzone w międzyczasie używa tego samego starego adresu albo tego samego zapisanego innymi wielkimi literami w kanale, który nie rozróżnia wielkości liter | Usuń lub zmień nowsze przekierowanie i cofnij ponownie — albo je zachowaj |
| Przywrócone i od tego czasu zmienione | Przekierowanie wróciło w inny sposób i zostało potem zmienione | Nic nie trzeba robić: zmienione przekierowanie pozostaje bez zmian |
| Pętla | Odsyłałoby odwiedzających w kółko razem z przekierowaniami zapisanymi w międzyczasie | Zmień jedno przekierowanie pętli i cofnij ponownie |
| Łańcuch | Jego nowy adres jest starym adresem innego przekierowania albo na odwrót | Zmień drugie przekierowanie i cofnij ponownie |
| Nie zostałoby dziś zapisane | Zapis odrzuciłby je teraz — zastrzeżony obszar sklepu, host już niedozwolony, strona, która już nie istnieje, język, którego kanał już nie oferuje, albo limit kanału — powód jest podany obok | Usuń przyczynę i cofnij ponownie |

Gdy limit kanału zostawia miejsce tylko dla części przekierowań, najpierw wracają najstarsze.
Cofnięcie, które przywróciło tylko część usunięcia, można uruchomić ponownie: próbuje tylko
przekierowań jeszcze nieprzywróconych, więc przekierowanie przywrócone i ponownie usunięte
pozostaje usunięte. Całkowicie cofniętego usunięcia nie można cofnąć ponownie.

**Czego nie można cofnąć.** Zbiorczego włączenia lub wyłączenia przekierowań — odwraca je
przeciwna akcja zbiorcza — oraz zapisu lub usunięcia jednego przekierowania. Import ma własne
cofanie, w zakładce **Importy**. Po 180 dniach codzienna konserwacja usuwa zbiorcze usunięcie;
cofnięcie importu również kończy się 180 dni po imporcie.

## Tester przekierowań {#redirect-tester}

Ekran **Tester** sprawdza listę starych adresów, zanim migracja zostanie uruchomiona. Listę można
wkleić albo wczytać z pliku: jeden adres w wierszu albo CSV z kolumną `url` i opcjonalną kolumną
`expected` z adresem, na którym każdy z nich powinien się skończyć. Lista ma najwyżej 10 000
adresów. Każdy wiersz raportu pokazuje pierwszy status, liczbę wykonanych przekierowań, adres i
status końcowy oraz wynik; adresy są porównywane po tej samej normalizacji, której używają reguły.
Raport można pobrać jako CSV.

| Wynik | Znaczenie |
| --- | --- |
| *Zgodny*, *Niezgodny z oczekiwanym* | Wiersz podaje oczekiwany adres, a adres końcowy jest nim albo nie. Strona końcowa z odpowiedzią `400` lub wyższą, np. `404`, nigdy nie jest tą oczekiwaną |
| *Przekierowany* | Bez oczekiwanego adresu; wykonano co najmniej jedno przekierowanie |
| *Usunięty (410)* | Bez oczekiwanego adresu: droga kończy się kodem `410` |
| *Bez przekierowania* | Bez oczekiwanego adresu: symulacja nie znalazła dla adresu przekierowania; na żywo sklep odpowiedział bez niego, zob. status końcowy |
| *To nie jest adres* | Wiersz nie zaczyna się od `/` ani od `http://` lub `https://`; test na żywo nie wysyła dla niego żądania |

Jako zgodne i niezgodne liczone są tylko wiersze z oczekiwanym adresem.

- **Symulacja** (`url_redirects:read`) sprawdza listę względem reguł kanału w postaci z ostatniej
  kompilacji, od reguły do reguły, bez żadnego żądania do sklepu i bez zapisu. Adres, z którego
  przekierowani są tylko zalogowani kupujący widzący cel, jest oznaczony jako *Tylko dla części
  kupujących*. Adres, który produkt albo wpis bloga przechowuje jako swój dawny klucz, jest tak
  opisany, a symulacja podąża za nim tak jak sklep: kodem `308` pod bieżący adres. Gdy moduł `seo`
  jest wyłączony albo produkt lub wpis nie ma strony w tym języku, adres jest opisany, ale symulacja
  za nim nie podąża.
- **Na żywo** (`url_redirects:write`) wysyła żądanie o każdy adres do sklepu i podąża za jego
  przekierowaniami, najwyżej 10. Test działa w tle, po cztery adresy naraz, i jest przechowywany
  przez 14 dni. Ekran pokazuje jego postęp i pozwala go zatrzymać; sprawdzone już wiersze
  zostają. Test, który 6 godzin po starcie nadal czeka w kolejce albo trwa — bo jego praca w tle
  się zatrzymała — codzienna konserwacja oznacza jako nieudany, a sprawdzone wiersze zostają.

**Dokąd test na żywo może wysyłać żądania.** Przyjmowane są dwa rodzaje adresu sklepu, a każde
przekierowanie jest względem nich sprawdzane ponownie, zanim tester za nim podąży:

- **własny sklep** kanału: origin z `sales_channels.storefront_url` albo z `STOREFRONT_BASE_URL`,
  gdy kanał go nie ma. Nie wymaga konfiguracji, więc instancja testowa sprawdza własny sklep
  testowy;
- host z listy **`url_redirects.tester_allowed_hosts`**. Taki host jest odrzucany, gdy wskazuje na
  adres prywatny, pętli zwrotnej albo lokalny dla łącza, chyba że wdrożenie wymienia tę sieć w
  `OUTBOUND_ALLOWED_CIDRS`.

Zmiana którejkolwiek z tych list wymaga `settings:write`. Przekierowanie na inny host kończy wiersz
jako *Poza dozwolonymi hostami*, bez żądania do niego. Adres widoczny tylko dla części kupujących
nie jest odpytywany: test na żywo widzi sklep tak jak anonimowy odwiedzający i oznacza taki adres
jako *Tylko dla części kupujących*.

**Co zawiera żądanie i jak daleko sięga.** Każde żądanie to `GET` z agentem użytkownika
`EndoraRedirectTester/1` i bez ciasteczek. Dane logowania z `url_redirects.tester_basic_auth`, jeśli
są ustawione, trafiają wyłącznie na adres początkowy testu i nie pojawiają się w żadnej odpowiedzi
ani raporcie. Żądanie ma 10 sekund. Z własnego sklepu kanału odczytywane jest najwyżej 64 KiB
strony: tester potrzebuje statusu i przekierowania, a nie strony. Odpowiedź dozwolonego hosta jest
odczytywana w całości, do 1 MiB; większa kończy wiersz błędem (`response_too_large`).

**Limity.** Jeden test na żywo naraz na administratora i dwa w instancji; najwyżej 50 000 żądań na
test, a dalsze wiersze kończą się błędem; najwyżej pięć żądań na sekundę do jednego hosta, łącznie
dla wszystkich testów.

| Metoda i ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `POST /test-runs/simulate` | `url_redirects:read` | Sprawdzenie listy względem reguł: `{ channelId, rows: [{ url, expected? }] }` albo `{ channelId, csv }`; odpowiada od razu wynikiem każdego wiersza |
| `POST /test-runs/live` | `url_redirects:write` | Uruchomienie testu na żywo: ta sama lista i `baseUrl`; odpowiada `202` z testem |
| `GET /test-runs` | `url_redirects:read` | Ostatnie testy na żywo |
| `GET /test-runs/:id` | `url_redirects:read` | Test i strona jego wierszy (`offset`, `limit` do 1 000) |
| `GET /test-runs/:id/results.csv` | `url_redirects:read` | Raport testu jako CSV |
| `POST /test-runs/:id/cancel` | `url_redirects:write` | Zatrzymanie testu |

Uruchomienie i zatrzymanie testu na żywo to po jednej zmianie w dzienniku audytu; symulacja nią nie
jest.

Każdy test na żywo ma w odpowiedzi `createdByAdminUserId`, administratora, który go uruchomił, oraz
`createdByName`, jego nazwę w tej samej postaci co w kolumnie **Usunięte przez** (zob. *Cofanie zbiorczego
usunięcia*), albo `null`, gdy nie da się jej odczytać. Dziennik audytu zapisuje tylko identyfikator.

| Kod | Status | Kiedy |
| --- | --- | --- |
| `URL_REDIRECT_TEST_HOST_NOT_ALLOWED` | 422 | Adres do testowania nie jest ani własnym sklepem kanału, ani dozwolonym hostem, albo dozwolony host wskazuje na adres prywatny, którego wdrożenie nie wymienia (`details.host`) |
| `URL_REDIRECT_TEST_LIMIT_REACHED` | 429 | Ten administrator ma już uruchomiony test na żywo, w instancji działają już dwa, albo lista ma więcej niż 10 000 adresów (`details.limit`: `per_administrator`, `per_instance` albo `addresses`) |

## API administracyjne {#admin-api}

Ścieżka bazowa `/api/v1/admin/url-redirects`. Każdy zapis to jedna audytowana zmiana z pełnymi
wartościami reguły przed i po.

| Metoda i ścieżka | Uprawnienie | Przeznaczenie |
| --- | --- | --- |
| `GET /rules` | `url_redirects:read` | Lista reguł. Filtry: `channelId` (identyfikator kanału zwraca reguły tego kanału i reguły dla wszystkich kanałów; `all` zwraca tylko reguły dla wszystkich kanałów), `languageCode`, `matchType`, `origin`, `statusCode`, `enabled`, `health`, `q`, `targetEntityType`, `targetEntityId`; sortowanie według `source`, `hits`, `lastHitAt` albo `createdAt`; 50 na stronę, najwyżej 200, z `cursor` |
| `GET /rules/:id` | `url_redirects:read` | Jedna reguła wraz z adresem, do którego prowadzi jej cel w każdym języku |
| `POST /rules` | `url_redirects:write` | Utworzenie reguły; `statusCode` domyślnie `301`; opcjonalnie `confirmShadowing` i `flattenChains`; opcjonalny `notFoundEntryId` zdejmuje ten wpis dziennika nieznalezionych adresów z listy otwartych; wpis, który nie istnieje albo należy do kanału, którego reguła nie obejmuje, jest odrzucany z `400` |
| `PATCH /rules/:id` | `url_redirects:write` | Zmiana reguły; `expectedVersion` jest wymagane |
| `DELETE /rules/:id` | `url_redirects:write` | Usunięcie reguły |
| `POST /rules/bulk` | `url_redirects:write` | Włączenie, wyłączenie albo usunięcie do 1 000 reguł według identyfikatorów: `{ affected, operationId }`, gdzie `operationId` to zbiorcze usunięcie zapisane przez usuwanie na potrzeby cofnięcia, a w pozostałych przypadkach `null` |
| `POST /rules/bulk/validate` | `url_redirects:read` | Co pozostawiłoby po sobie wyłączenie albo usunięcie do 1 000 reguł według identyfikatorów: `{ warnings }`; niczego nie zapisuje |
| `POST /rules/validate` | `url_redirects:read` | Każda odmowa i każde ostrzeżenie, które napotkałby zapis, oraz znormalizowane źródło; niczego nie zapisuje |
| `POST /rules/check-url` | `url_redirects:read` | Która reguła odpowiada na adres w kanale, co robi i czy adres jest działającą stroną |
| `GET /target-entity-types` | `url_redirects:read` | Typy encji, które może wskazywać cel reguły: zarejestrowane przez włączone moduły |
| `GET /channels` | `url_redirects:read` | Ostatnia kompilacja każdego kanału: rewizja, czas, liczby, wykorzystanie limitów, od kiedy kompilacja się nie udaje (`failedSince`, `null`, gdy kolejna się powiedzie) i ostrzeżenia, z których każde wskazuje regułę jej źródłem i językiem |
| `GET /imports` | `url_redirects:read` | Zastosowane importy, od najnowszego: nazwa pliku, czas, liczby i to, czy każdy można jeszcze cofnąć |
| `POST /imports/:id/revert` | `url_redirects:write` | Cofnięcie importu: `{ reverted, conflicts: [{ ruleId, sourceDisplay, reason }] }` |
| `GET /operations` | `url_redirects:read` | Zbiorcze usunięcia, które można jeszcze cofnąć, od najnowszego: czas, administrator (`requestedByAdminUserId` i `requestedByName`), liczba, `undoStatus`, konflikty ostatniego cofnięcia i `expiresAt`; 50 na stronę, najwyżej 200, z `cursor` |
| `POST /operations/:id/undo` | `url_redirects:write` | Cofnięcie zbiorczego usunięcia: `{ operationId, undoStatus, restored, conflicts: [{ ruleId, sourceDisplay, reason, details }] }` |
| `GET /not-found` | `url_redirects:read` | Dziennik nieznalezionych adresów jednego kanału: `channelId` jest wymagany; `q`, `includeDismissed`; sortowanie według `hits` albo `lastSeenAt`; 50 na stronę, najwyżej 200, z `cursor`; `droppedLastDay` podaje liczbę ścieżek niezachowanych w ciągu ostatniej doby |
| `POST /not-found/:id/dismiss` | `url_redirects:write` | Odrzucenie wpisu; ponowne odrzucenie niczego nie zmienia |

Nazwy administratorów są odczytywane z modułu **Administratorzy** (`admin_users`), raz na odpowiedź. Bez
niego `requestedByName` i `createdByName` mają wartość `null`, a identyfikatory zostają; nic więcej
się nie zmienia. Tego modułu nie można wyłączyć na ekranie modułów, więc dzieje się tak tylko
w instancji, która go nie instaluje.

Sklep wysyła zgłoszenia do `POST /api/v1/storefront/url-redirects/telemetry`, dla kanału żądania:
`{ hits: [{ ruleId, count, lastAt }], notFound: [{ path, count, firstAt, lastAt }], dropped }`,
najwyżej 2 000 trafień i 1 000 ścieżek, najwyżej 64 KB, z odpowiedzią `202` bez treści. Każde
`count` oraz `dropped` wynosi najwyżej 1 000 000; reguła lub ścieżka powtórzona w jednym zgłoszeniu
jest sumowana i również ograniczana do tej wartości. Trafienie reguły, której nie ma wśród publicznych reguł kanału, jest pomijane. Trasa przyjmuje 120 żądań na
minutę z jednego adresu.

Sam plik jest importowany i eksportowany przez centrum importu i eksportu:
`GET /api/v1/admin/export/url-redirects.csv` (z filtrami listy reguł `channelId`, `languageCode`,
`origin` i `enabled`; nagłówek `X-Export-Omitted-Not-Visible` podaje liczbę pominiętych reguł) oraz
`POST /api/v1/admin/import/url-redirects` (z `dryRun`, `flattenChains` i `fileName`; do 20 MiB).

Każda reguła ma `tier` i `health` takie, jakie zostawiła ostatnia kompilacja kanału: `tier` to
`public` (obsługiwana dla wszystkich), `lazy` (odpowiada tylko na stronie, która byłaby „nie
znaleziono”, zalogowanemu odwiedzającemu, który może widzieć cel) albo `none`; reguła zapisana lub
zmieniona po ostatniej kompilacji ma `not_compiled` do następnej. Reguła, której źródło wydanie
objęło ochroną po jej zapisaniu (zob. *Adresy, których reguła nie może użyć*), ma od razu
`source_protected`, bez kompilacji. Reguła dla wszystkich kanałów jest odczytywana w kanale, którym
filtrowana jest lista, a w przeciwnym razie w kanale domyślnym.

`origin=product` i `origin=blog` wyświetlają dawne klucze, które produkty i blog przechowują same, tylko
do odczytu: odpowiadają stałym przekierowaniem, gdy klucz nie jest już aktualny, nie można ich tu
edytować i mają stan `kept_by_owner`. Gdy moduł `seo` jest wyłączony, nie przekierowują: nadal są
wyświetlane i eksportowane, jako wyłączone (`enabled: false`), ze stanem `kept_by_owner_inactive`. Po wyłączeniu lub włączeniu `seo`
storefront może jeszcze przez nieco ponad minutę zwracać poprzednią odpowiedź dla dawnego klucza
produktu, bo tyle ją przechowuje.

Filtr `health` oraz `origin=product` i `origin=blog` są stosowane po odczytaniu wierszy, więc jedno
żądanie odczytuje ograniczoną ich część: najwyżej 5000 reguł albo 10 stron po 200 dawnych kluczy.
Strona może wtedy zawierać mniej wierszy niż `limit` albo żadnego, a `nextCursor` jest ustawiony;
podążaj za kursorem, aż będzie `null`. Ekran reguł robi to sam, najwyżej 20 kolejnych żądań naraz,
a potem proponuje *Szukaj dalej* zamiast informować, że nic nie pasuje.

Reguła, której celem jest encja, pokazuje adres encji w każdym języku (`resolvedTarget`), także gdy
administrator nie może widzieć tej encji. `targetLabel` to nazwa encji, obecna tylko wtedy, gdy
administrator może ją widzieć: nazwy dostarczają produkty, kategorie, strony CMS, wpisy i kategorie
bloga. Nie
ma jej, gdy moduł będący właścicielem encji jest wyłączony, ani dla encji, której administrator nie
może widzieć.

### Błędy {#errors}

| Kod | Status | Kiedy |
| --- | --- | --- |
| `URL_REDIRECT_RULE_NOT_FOUND` | 404 | Żadna reguła nie ma tego identyfikatora |
| `URL_REDIRECT_SOURCE_INVALID` | 422 | Puste, `/`, nie jest ścieżką, za długie, segmenty `.` lub `..`, nieprawidłowe kodowanie albo parametry zapytania niepasujące do ich ustawienia (`details.reason`: `query_without_match`, `match_without_query`) |
| `URL_REDIRECT_SOURCE_PROTECTED` | 422 | Adres techniczny albo zastrzeżony obszar sklepu (`details.segment`) |
| `URL_REDIRECT_SOURCE_TAKEN` | 409 | Inna reguła ma ten sam kanał, język, typ dopasowania i źródło (`details.ruleId`) |
| `URL_REDIRECT_SOURCE_CASE_VARIANT` | 422 | Źródło innej reguły różni się tylko wielkością liter, w kanale, który jej nie rozróżnia |
| `URL_REDIRECT_CASE_VARIANTS_EXIST` | 422 | Nie można wyłączyć `url_redirects.case_sensitive`: obowiązują tam reguły różniące się tylko wielkością liter |
| `URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` | 422 | Źródło wygląda jak wyrażenie regularne (`details.token`) |
| `URL_REDIRECT_PATTERN_INVALID` | 422 | Symbol wieloznaczny w niedozwolonym miejscu, więcej niż osiem albo brak początkowego dosłownego segmentu |
| `URL_REDIRECT_TARGET_INVALID` | 422 | Błędna ścieżka lub adres, segment `.` albo `..` w ścieżce (`details.reason`: `dot_segment`), `$n`, którego wzorzec nie dostarcza, albo cel przy `410` |
| `URL_REDIRECT_TARGET_OFFSITE` | 422 | Adres względny względem protokołu, ukośnik wsteczny, inny protokół niż `https`, adres, którego ścieżka zaczyna się od `//`, albo niedozwolony host (`details.host`) |
| `URL_REDIRECT_TARGET_ENTITY_NOT_FOUND` | 422 | Żaden moduł nie rejestruje tego typu encji albo encja nie istnieje |
| `URL_REDIRECT_LOOP` | 409 | Reguła zamknęłaby pętlę (`details.ruleIds`) |
| `URL_REDIRECT_CHAIN` | 409 | Reguła utworzyłaby łańcuch (`details.chain`); wyślij ponownie z `flattenChains`, chyba że cel jest dawnym adresem, który jego właściciel sam przekierowuje (`details.formerKey: true`) |
| `URL_REDIRECT_SHADOWS_LIVE_PAGE` | 409 | Reguła `always` nad działającą stroną; wyślij ponownie z `confirmShadowing` |
| `URL_REDIRECT_LIMIT_REACHED` | 422 | Osiągnięto limit kanału (`details.limit`: `rules` albo `patterns`) |
| `URL_REDIRECT_LANGUAGE_NOT_SERVED` | 422 | Kanał nie oferuje tego języka |
| `URL_REDIRECT_VERSION_CONFLICT` | 409 | Ktoś zmienił regułę, odkąd została odczytana |
| `URL_REDIRECT_IMPORT_NOT_REVERTIBLE` | 409 | Import został już cofnięty albo nie można go już cofnąć |
| `URL_REDIRECT_BULK_CHANGE_IN_PROGRESS` | 409 | Przekierowania są właśnie zmieniane hurtowo — trwa import albo jego cofanie; spróbuj ponownie za chwilę |
| `URL_REDIRECT_OPERATION_NOT_FOUND` | 404 | Nie ma zbiorczego usunięcia o tym identyfikatorze albo ma ono więcej niż 180 dni |
| `URL_REDIRECT_OPERATION_ALREADY_UNDONE` | 409 | Wszystkie przekierowania zbiorczego usunięcia zostały już przywrócone |

## Uprawnienia i ekrany administracyjne {#permissions-and-admin-screens}

| Uprawnienie | Pozwala |
| --- | --- |
| `url_redirects:read` | Przeglądać przekierowania, dziennik nieznalezionych adresów i uruchomienia testera |
| `url_redirects:write` | Tworzyć, importować i usuwać przekierowania; uruchamiać tester na sklepie |

Pozycja **Przekierowania URL** znajduje się na pasku bocznym obok SEO. Paleta poleceń (⌘K / CTRL+K)
oferuje *Przekierowania URL*, *Nowe przekierowanie URL*, *Nieznalezione adresy* i *Tester
przekierowań*.

- **Reguły** wyświetla przekierowania z filtrami kanału, pochodzenia, języka, typu dopasowania,
  typu przekierowania, włączenia i stanu, z wyszukiwaniem w starych i nowych adresach oraz
  sortowaniem według trafień lub ostatnich trafień. Filtry, wyszukiwanie i sortowanie zostają w
  adresie strony, więc odnośnik lub powrót z reguły je zachowuje. Każdy wiersz pokazuje stan
  reguły; reguła, którą ostatnia kompilacja podaje tylko zalogowanym kupującym, którzy widzą cel,
  tam gdzie strony by nie znaleziono, jest oznaczona *Tylko zalogowani kupujący*. Reguła zapisana, zanim wydanie objęło ochroną jej stary
  adres, jest oznaczona *Nigdy nie przekierowuje*: pozostaje bez zmian, dopóki nie podasz innego
  starego adresu albo jej nie usuniesz. Zaznaczone
  reguły można razem włączyć, wyłączyć lub usunąć, a zbiorcze usunięcie można cofnąć zaraz po
  nim — zob. *Cofanie zbiorczego usunięcia*. Cel będący encją pokazuje swoją nazwę, gdy
  użytkownik może widzieć encję, oraz swój adres w każdym języku, także gdy użytkownik nie może
  widzieć encji. Wiersze *Utrzymywane przez produkty i blog*
  są tylko do odczytu i nie można ich otworzyć ani zaznaczyć: te moduły same utrzymują swoje dawne
  adresy.
- **Formularz reguły** sprawdza regułę w trakcie wpisywania i mówi, kiedy sprawdza, kiedy nie
  znalazł problemów i kiedy sprawdzenie się nie udało. Odmowa dotycząca jednego pola, na przykład
  starego adresu, który ma już inna reguła, pojawia się przy tym polu; pozostałe są wymienione pod
  formularzem, każda oznaczona jako blokująca zapis lub jako ostrzeżenie. Reguła, która zasłoniłaby
  działającą stronę albo utworzyłaby łańcuch z innym przekierowaniem, prosi o potwierdzenie
  zasłonięcia lub o skierowanie łańcuchów na stronę docelową; zmiana reguły wycofuje potwierdzenie.
  Pętla jest opisana raz, starymi adresami jej reguł wraz z ich językami. Dostępne typy encji to te, które
  rejestrują włączone moduły. Cel będący produktem, kategorią lub stroną CMS wybiera się z listy;
  każdy inny typ przez identyfikator, a zapisany cel pokazuje adres, do którego prowadzi, a zapisany
  wpis lub kategoria bloga — swoją nazwę, gdy użytkownik może widzieć encję. Parametry zapytania
  i *Działa* są w sekcji *Zaawansowane dopasowanie*. Po zapisie lub usunięciu lista mówi, co
  zrobiono.
- **Stan w kanałach** pokazuje ostatnią kompilację każdego kanału: jej wersję i czas, liczbę reguł
  względem limitów kanału, oznaczoną *Blisko limitu* od 90 %, oraz ostrzeżenia, każde z
  odnośnikiem do swojej reguły, opisanym jej starym adresem i językiem. Ostrzeżenie dotyczące całego
  kanału albo reguły usuniętej od tamtej pory nie ma odnośnika. Ostrzeżenia ponad wymienione
  prowadzą do listy reguł tego kanału. Kanał, którego kompilacja się nie udaje, podaje, od
  kiedy. Przekierowania zastosowane wcześniej działają dalej, a próba jest powtarzana co
  15 minut i po każdej zmianie. Komunikat, który nie znika przez godzinę, przekaż osobie, która
  zajmuje się platformą; przyczyna jest w logu backendu.
- **Tester** sprawdza listę starych adresów względem reguł albo względem sklepu i pokazuje, gdzie
  kończy się każdy z nich — zob. *Tester przekierowań*.
- **Importy** wymieniają zastosowane pliki, od najnowszego, z ich liczbami, i cofają wybrany po
  potwierdzeniu. Reguły zmienione od czasu importu są wymienione, każda z odnośnikiem do swojej
  reguły. Plik sprawdza się i stosuje w centrum importu i eksportu, do którego ekran prowadzi.
- **Usunięcia zbiorcze** wymieniają usunięcia kilku przekierowań naraz, które można jeszcze
  cofnąć, z ich stanem i przekierowaniami pominiętymi przez ostatnie cofnięcie, i cofają wybrane —
  zob. *Cofanie zbiorczego usunięcia*.
- **Nieznalezione** wymieniają dziennik nieznalezionych adresów jednego kanału, od najczęściej
  odwiedzanych albo od ostatnio odwiedzanych, z czasem pierwszego i ostatniego wystąpienia oraz
  akcjami *Utwórz przekierowanie* i *Odrzuć* — zob. *Dziennik nieznalezionych adresów*. Kanał,
  sortowanie i filtr zostają w adresie strony, a reguła zapisana z wpisu wraca do tego samego
  widoku.

Użytkownik z samym `url_redirects:read` widzi każdy ekran; zapisana reguła otwiera się tylko do
odczytu, z informacją o tym.

## Ustawienia {#settings}

| Ustawienie | Domyślnie | Znaczenie |
| --- | --- | --- |
| `url_redirects.enabled` | włączone | Przełącznik modułu |
| `url_redirects.case_sensitive` | wyłączone | Porównywanie liter z rozróżnieniem wielkości |
| `url_redirects.automatic_enabled` | włączone | Pozostawianie przekierowania, gdy śledzona strona dostaje nowy adres — zob. *Przekierowania automatyczne* |
| `url_redirects.allowed_external_hosts` | puste | Hosty spoza platformy, które może wskazywać cel, po jednym w wierszu; tylko dokładne nazwy hostów, bez symboli wieloznacznych i adresów IP |
| `url_redirects.not_found_log_enabled` | włączone | Zapisywanie adresów, których nie znaleziono |
| `url_redirects.not_found_retention_days` | 90 | Jak długo przechowywany jest nieznaleziony adres, od 7 do 365 dni |
| `url_redirects.tester_allowed_hosts` | puste | Hosty inne niż własny sklep kanału, które może wywoływać tester; tylko dokładne nazwy hostów |
| `url_redirects.tester_basic_auth` | puste | `user:password`, które tester wysyła do chronionego sklepu |

## Wyłączenie modułu {#switching-the-module-off}

Gdy Przekierowania URL są wyłączone, ich API odpowiada `503 MODULE_DISABLED`, pozycja na pasku
bocznym, akcje palety i ustawienia znikają z panelu administracyjnego, a żadna reguła
przekierowania nie działa: w ciągu 15 sekund sklep odpowiada na każdy adres tak, jak bez modułu.
Sklep przestaje wysyłać zgłoszenia do dziennika nieznalezionych adresów, a zgłoszenie, które mimo
to dotrze, jest odrzucane. Nic nie jest usuwane: po ponownym włączeniu modułu reguły znów działają,
a dziennik i liczby trafień są prowadzone dalej.

Reguła może też wskazywać element **innego** modułu, na przykład stronę CMS albo wpis na blogu. Gdy
ten moduł jest wyłączony, reguła nie działa, bo jej cel nie ma adresu. Po ponownym włączeniu modułu
działa znowu sama, niczego nie trzeba zapisywać. Jedno i drugie dociera do sklepu w ciągu około
15 sekund. Dotyczy to także modułu przełączonego z wiersza poleceń, gdy nie działa żaden proces
backendu, na przykład podczas aktualizacji: uruchamiany proces porównuje moduły, z którymi
przekierowania kanału przygotowano ostatnio, z modułami włączonymi i tam, gdzie się różnią,
przygotowuje je od nowa.
