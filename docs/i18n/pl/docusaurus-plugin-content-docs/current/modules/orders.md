---
title: Zamówienia
description: Składanie zamówień, statusy i ich przejścia, powiązanie z płatnością i dostawą
---

# Zamówienia (`orders`)

Składanie zamówień, ich cykl życia i kontrola dostępu. Łączy wyznaczanie cen w koszyku, rezerwację
stanów magazynowych, uruchomienie sterownika płatności, generowanie faktur i zapis do dziennika
audytu.

## API publiczne

Trasy administracyjne są chronione przez `orders:read` (odczyt) i `orders:write` (zmiany).

| Metoda i ścieżka | Kto | Przeznaczenie |
| --- | --- | --- |
| `POST /api/v1/orders` | klient | Złożenie zamówienia z aktywnego koszyka |
| `GET /api/v1/orders` | klient | Lista zamówień: własne albo całej organizacji z uprawnieniem `orders.view_organization` (zob. niżej) |
| `GET /api/v1/orders/:id` | klient | Szczegóły zamówienia. Każda pozycja ma `productSlug`, czyli obecny klucz URL produktu w kanale sprzedaży i języku żądania: `/p/<klucz>` otwiera produkt. Wartość `null` oznacza, że produktu nie da się tam otworzyć (usunięty, wyłączony, spoza kanału albo niedostępny dla tego klienta): pokaż nazwę bez odnośnika |
| `GET /api/v1/orders/:id/invoice` | klient | Pobieranie faktury: najnowsza gotowa faktura zamówienia (rodzaj `invoice`, nigdy proforma ani korekta), renderowana z szablonu faktury przez moduł `invoices` (`404 INVOICE_NOT_READY`, dopóki żadna nie jest gotowa). Wszystkie dokumenty zamówienia są wymienione pod `…/invoices` |
| `GET /api/v1/checkout/draft` | klient | To, co sesja kupującego zachowała w kasie po odrzuconym zamówieniu, albo `null` (zob. *Co kasa zachowuje po odrzuconym zamówieniu*) |
| `PUT /api/v1/checkout/draft` | klient | Zachowanie wyborów (najwyżej 32 KiB, uwaga najwyżej 4000 znaków, nazwa firmy do faktury najwyżej 255, NIP najwyżej 32); rozpoczyna ich godzinę |
| `DELETE /api/v1/checkout/draft` | klient | Usunięcie zachowanych wyborów |
| `GET /api/v1/admin/orders` | administrator | Lista wszystkich zamówień (we wszystkich organizacjach) |
| `GET /api/v1/admin/orders/:id` | administrator | Szczegóły zamówienia (bez ograniczenia do klienta) |
| `POST /api/v1/admin/orders/:id/status` | administrator | Zmiana statusu (audytowana) |
| `POST /api/v1/admin/orders/:id/payment-status` | administrator | Zmiana statusu płatności (audytowana) |
| `GET /api/v1/admin/orders/:id/refund-mark` | administrator | Kwoty stojące za oznaczeniem zwrotu: otrzymane, zwrócone, zatrzymane i to, co doda oznaczenie (`orders:write`) |
| `DELETE /api/v1/admin/orders/:id/refund-mark` | administrator | Wycofuje oznaczenie zwrotu ustawione ręcznie: zamówienie jest znów opłacone (`orders:write`, w dzienniku audytu) |
| `POST /api/v1/admin/orders/:id/overpayment-returns` | administrator | Zapisuje, że oddano różnicę, którą klient zapłacił ponad obniżoną kwotę albo drugą płatnością: `amount`, `returnedOn` (`orders:write`, w dzienniku audytu) |
| `DELETE /api/v1/admin/orders/:id/overpayment-returns/:returnId` | administrator | Wycofuje taki wpis (`orders:write`, w dzienniku audytu) |

Kod po stronie serwera zmienia zamówienie przez `orderCommandPort` (zob. *Zapisy po stronie
serwera* niżej).

## Kto widzi zamówienie współpracownika

Kupujący widzi zamówienia, które sam złożył. Każde inne zamówienie jego organizacji — na liście,
na stronie szczegółów i w każdej akcji, która czyta zamówienie jako źródło (ponowienie zamówienia,
utworzenie z niego zapytania ofertowego, zgłoszenie do niego zwrotu lub reklamacji, jego faktury) —
wymaga uprawnienia organizacji
**Wyświetlanie zamówień organizacji** (`orders.view_organization`), które deklaruje ten moduł:

| Rola | Czy je ma |
| --- | --- |
| *Administrator* | zawsze (domyślnie ma każde uprawnienie) |
| *Członek* | nie, chyba że administrator organizacji nada je tej roli |
| rola własna | gdy rola je nadaje |

Bez tego uprawnienia zamówienie współpracownika odpowiada `404`, dokładnie tak jak zamówienie innej
organizacji, nigdy `403`. Z nim zasięgiem jest organizacja; logowanie centrali z włączonym
roll-upem obejmuje także jej poddrzewo — roll-up poszerza zasięg, ale nigdy nie nadaje uprawnienia.

Zgłoszenie zwrotu lub reklamacji do zamówienia współpracownika wymaga ponadto uprawnienia modułu
`returns` **Zgłaszanie zwrotów i reklamacji** (`returns.create`); sprawa zostaje zgłoszona w imieniu
członka, który ją rozpoczyna (zob. stronę `returns`).

W storefroncie lista zamówień i strona zamówienia pokazują członkowi z tym uprawnieniem zamówienie
współpracownika tak samo jak jego własne. Strona zamówienia proponuje **Zgłoś zwrot / reklamację** (lub
**Złóż reklamację**) tylko członkowi, którego rola ma `returns.create`.

Ponowne zamówienie i kopia jako zapytanie ofertowe są oceniane także według tego, co tworzą:
`POST /api/v1/orders/:id/reorder` zastępuje aktywny koszyk i wymaga `carts.create`, a
`POST /api/v1/orders/:id/clone-to-quote` tworzy zapytanie ofertowe i wymaga `quote_requests.create`.
Uprawnienie jest sprawdzane przed odczytaniem zamówienia, więc członek, który go nie ma, otrzymuje
`403 ORGANIZATION_PERMISSION_REQUIRED` bez względu na to, jakie zamówienie wskazuje identyfikator,
a członek, który je ma, podlega następnie opisanemu wyżej zasięgowi zamówień. Gdy moduł
`quote_requests` jest wyłączony, jego kod niczego nie nadaje, więc kopia kupującego zostaje odrzucona
tym samym `403`. Strona zamówienia proponuje **Zamów ponownie → koszyk** i **Zamów ponownie →
zapytanie ofertowe** tylko członkowi z odpowiednim kodem.

## Który kanał sprzedaży zapisuje zamówienie

Zamówienie zapisuje jeden kanał sprzedaży. Skąd on pochodzi, zależy od tego, kto
składa zamówienie:

| Miejsce | Kanał zamówienia |
| --- | --- |
| Sklep — `POST /api/v1/orders`, zakup jednym kliknięciem | Kanał **rozpoznany dla żądania**: `X-Sales-Channel`, `?salesChannel=`, mapa hostów, a w ostatniej kolejności kanał domyślny |
| Tworzenie zamówienia w panelu — `POST /api/v1/admin/orders` | Kanał wybrany przez operatora dla zamówienia (`salesChannelId` w treści żądania) |
| Klucz API — zewnętrzne przyjmowanie zamówień | Kanał, z którym powiązany jest klucz |

W sklepie opcjonalne pole `salesChannelId` w treści żądania nie wybiera kanału.
Żądanie bez tego pola jest składane w rozpoznanym kanale; żądanie z identyfikatorem
rozpoznanego kanału jest przyjmowane; żądanie wskazujące **inny** kanał — inny
istniejący, nieistniejący albo wyłączony — jest odrzucane odpowiedzią
`422 VALIDATION_FAILED` z `details.code = "order_sales_channel_mismatch"`
(szczegóły zawierają `requestedSalesChannelId` i `resolvedSalesChannelId`), zanim
cokolwiek zostanie zapisane — koszyk pozostaje bez zmian.

Przy tworzeniu zamówienia w panelu pole `salesChannelId` w treści żądania jest
wymagane i musi wskazywać jeden z **aktywnych kanałów sprzedaży organizacji
klienta** — kanałów, do których organizacja jest przypisana i które są włączone.
Każdy inny kanał — przypisany tylko do innych organizacji, wyłączony albo
nieistniejący — jest odrzucany odpowiedzią `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`,
zanim cokolwiek zostanie zapisane, także koszyk klienta i nowy adres.
`POST /api/v1/admin/orders/preview` odpowiada tak samo, więc ekran nigdy nie
pokazuje podsumowania zamówienia, którego nie da się utworzyć. Nie ma kanału
zastępczego: żądanie bez `salesChannelId` jest odrzucane odpowiedzią
`400 VALIDATION_FAILED`, a nie składane w kanale domyślnym. Tę samą zasadę
stosuje zapytanie ofertowe tworzone w imieniu klienta. Zamawiane produkty są sprawdzane względem asortymentu **tego**
kanału, a nie kanału rozpoznanego dla samego żądania panelu — produkt, którego
wybrany kanał nie sprzedaje, jest odrzucany odpowiedzią `404 PRODUCT_NOT_FOUND`,
a produkt, który sprzedaje, jest przyjmowany, nawet jeśli kanał domyślny go nie
sprzedaje. Produkt spoza asortymentu wybranego kanału jest
odrzucany, zanim koszyk klienta zostanie naruszony, więc koszyk pozostaje bez zmian.

Zewnętrzne API zamówień (`POST /api/v1/external/orders`) stosuje tę samą zasadę
do kanału, z którym powiązany jest klucz API: musi on być jednym z aktywnych
kanałów sprzedaży powiązanej organizacji **w chwili składania zamówienia**, a nie
tylko w chwili wydania klucza. Klucz, którego organizacja nigdy nie została
przypisana do kanału albo została od niego później odłączona, jest odrzucany
odpowiedzią `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`, zanim cokolwiek zostanie
zapisane, także koszyk konta serwisowego. Wyłączony kanał powiązany z kluczem
jest odrzucany wcześniej, odpowiedzią `400 INACTIVE_SALES_CHANNEL`.

Z kanału zamówienia odczytywane są:

- przy składaniu zamówienia — minimalna wartość zamówienia
  (`orders.min_order_value`), magazyny brane pod uwagę przy rezerwacji i ustawienia
  realizacji kanału, prefiks i sufiks numeru zamówienia, dodatkowi odbiorcy
  potwierdzenia oraz identyfikator kanału przekazywany walidatorom adapterów
  płatności i dostawy;
- później — dane sprzedawcy i sekwencja numerów jego faktur, język i kanał
  wiadomości e-mail o zamówieniu, płatności i przesyłce oraz to, czy zamówienie
  można ponowić (`orders.reorder_enabled`).

**Sklep musi wskazać kanał w samym żądaniu złożenia zamówienia.** Referencyjny
sklep przekazuje `X-Sales-Channel` przy składaniu zamówienia, podglądzie sumy
zamówienia, zakupie jednym kliknięciem i funkcji „zamów ponownie jako zapytanie
ofertowe”. Sklep utworzony we wcześniejszym wydaniu tego
nie robił; kroki opisuje strona *Aktualizacja instancji*.

### Co nie jest powiązane z kanałem zamówienia

- **Koszyk.** Koszyk powstaje w kanale domyślnym, niezależnie od kanału, w którym
  kupuje klient, i trzy rzeczy są ustalane dla kanału koszyka, a nie zamówienia:
  czy produkt można dodać (asortyment kanału rozpoznanego dla żądania
  *dodającego* — wyjątkiem jest opisane wyżej tworzenie zamówienia w panelu),
  ceny pozycji oraz promocje — przy składaniu zamówienia dokładnie
  tak jak w koszyku. W instancji z wieloma kanałami zamówienie może więc zostać
  zapisane w kanale, który nie sprzedaje jednego z jego produktów, w cenach kanału
  domyślnego, a promocja ograniczona do kanału innego niż domyślny nie obejmuje
  jeszcze zamówienia złożonego w tym kanale.
- **Kupujący.** Zapisanie kanału żądania nie wiąże kupującego z kanałem.
  `X-Sales-Channel` i `?salesChannel=` wysyła klient, a nic nie ogranicza kanałów,
  w których klient lub organizacja może składać zamówienia.

### Aktualizacja

**Instancja z więcej niż jednym kanałem sprzedaży.** Do tej pory zamówienie ze
sklepu, które nie przekazywało `salesChannelId` w treści żądania — czyli każde
zamówienie złożone przez referencyjny sklep — było zapisywane w kanale domyślnym,
niezależnie od tego, w którym kanale był kupujący. Nowe zamówienia składane w
sklepie kanału innego niż domyślny są teraz zapisywane w tym kanale, więc wszystko,
co wymieniono powyżej, jest odczytywane dla niego, a na liście zamówień i w
raportach pojawiają się pod tym kanałem. Istniejące zamówienia nie są zmieniane.

**Instancja z jednym kanałem sprzedaży.** Zamówienie ze sklepu docierało do
sprawdzenia minimalnej wartości zamówienia bez żadnego kanału, a ustawienie
odczytywane bez kanału zwraca wartość ogólną dla platformy. Teraz dociera z
identyfikatorem kanału domyślnego, więc minimalna wartość zamówienia ustawiona
**dla kanału domyślnego**, a nie dla wszystkich kanałów, jest egzekwowana przy
składaniu zamówienia, choć wcześniej nie była. Walidatory adapterów płatności i
dostawy również otrzymują identyfikator tego kanału, którego wcześniej nie
dostawały. Instancja, która ustawiła minimalną wartość ogólnie dla platformy albo
wcale, nie zauważy zmiany.

## Akceptacja koszyka przy składaniu zamówienia

Członek, którego rola nie ma uprawnienia *Składanie zamówień bez akceptacji*
(`carts.order_without_approval`, deklarowanego przez moduł koszyków), może zamówić koszyk dopiero
wtedy, gdy zaakceptuje go współpracownik uprawniony do akceptowania koszyków. Zanim cokolwiek
zostanie zarezerwowane lub zapisane, składanie zamówienia pyta moduł koszyków, odczytując rolę
właściciela koszyka w tej chwili, i odrzuca taki koszyk, który nie jest `approved`, z kodem
`409 ORDER_CART_APPROVAL_REQUIRED`; `details` zawiera `cartId`, `approvalStatus`
oraz `code` nazywający stan:

| `details.code` | Koszyk | Komunikat (po polsku) |
| --- | --- | --- |
| `cart_approval_not_submitted` | nigdy nieprzekazany do akceptacji albo zmieniony przez właściciela po akceptacji | *„Twoja rola wymaga akceptacji tego koszyka przed zamówieniem. Najpierw wyślij go do akceptacji; koszyk zmieniony po akceptacji trzeba wysłać ponownie.”* |
| `cart_approval_pending` | czeka na osobę akceptującą | *„Ten koszyk czeka na akceptację osoby zatwierdzającej w Twojej organizacji. Zamówienie złożysz, gdy koszyk zostanie zaakceptowany.”* |
| `cart_approval_coupon_dropped` | zaakceptowany, ale jego kupon już nie obowiązuje; odmowa usunęła kupon i odesłała koszyk do akceptującego | *„Kupon w tym koszyku już nie obowiązuje, więc kwota do zapłaty nie uwzględnia już jego rabatu. Koszyk wrócił do osoby zatwierdzającej w Twojej organizacji; zamówienie złożysz, gdy zostanie ponownie zaakceptowany.”* |
| `cart_approval_rejected` | odrzucony | *„Ten koszyk został odrzucony przez osobę zatwierdzającą w Twojej organizacji, więc nie można go zamówić.”* |

Koszyk pozostaje bez zmian, poza kuponem, który już nie obowiązuje. Reguła nie dotyczy koszyka żadnego członka, którego rola ma
uprawnienie *Składanie zamówień bez akceptacji* (*Administrator* ma je zawsze), ani zamówień
składanych z koszyka roboczego — tworzenia zamówienia w panelu administracyjnym, zakupu jednym
kliknięciem i zewnętrznego API zamówień — które nie składają koszyka członka.

## Kupon, który już nie obowiązuje {#a-coupon-that-no-longer-counts}

Zamówienie z własnego koszyka klienta, którego kupon już nie obowiązuje, jest odrzucane z
`409 ORDER_COUPON_REMOVED`, zanim cokolwiek zostanie zarezerwowane lub zapisane. Kupon wygasł, został
wycofany, został już wykorzystany, zniknął z kanału sprzedaży, jest przeznaczony dla
innej organizacji lub grupy klientów albo koszyk nie osiąga już jego
minimalnej wartości. Odmowa usuwa kupon z koszyka, a `details` mówi, co się stało:

| Pole | Wartość |
| --- | --- |
| `couponCode` | usunięty kupon |
| `reason` | powód, nazwany tak jak w koszyku (`CouponDropReason`): `expired`, `invalid_code`, `below_min_spend`, `wrong_channel`, `wrong_organization`, `wrong_customer_group`, `usage_limit_reached` |
| `total`, `currency` | ile zamówienie kosztuje teraz; `total` to liczba dziesiętna zapisana jako tekst |
| `cartId` | koszyk |

To samo zamówienie złożone ponownie przechodzi w tej kwocie. Odpowiedź jest taka sama, gdy ostatnie
użycie kuponu zabierze w tej samej chwili inne zamówienie, oraz na każdej drodze, która zamawia własny
koszyk klienta: w kasie, przez `POST /api/v1/orders` i przez `orderCommandPort.place`. Wywołujący
odczytuje nową kwotę, a potem składa zamówienie ponownie. Koszyk zaakceptowany dostaje zamiast tego
`409 ORDER_CART_APPROVAL_REQUIRED` i wraca do osoby akceptującej. Kupon, który obowiązuje, ale nic tu
nie daje, bo inna promocja jest dla kupującego korzystniejsza, nie zatrzymuje zamówienia i zostaje w
koszyku.

## Kwota, która wzrosła {#a-total-that-went-up}

Żądanie złożenia zamówienia może podać, jaką kwotę widział kupujący: `expectedTotal`, czyli `amount`
(liczba dziesiętna zapisana jako tekst) i `currency`. To kwota do zapłaty z VAT, dostawą i dopłatą za
płatność, taka, jaką zwraca `POST /api/v1/orders/preview-total`. Jeśli w chwili składania zamówienie
kosztuje więcej albo jest w innej walucie, zostaje odrzucone z `409 ORDER_TOTAL_INCREASED`, zanim
cokolwiek zostanie zarezerwowane lub zapisane. Skończyła się na przykład promocja albo wzrosła cena
dostawy. `details` zawiera `expectedTotal`, `expectedCurrency`, `total`, `currency` i `cartId`. To samo
żądanie z nową kwotą przechodzi. Zamówienie, które kosztuje mniej, także przechodzi.

Kasa sklepu zawsze wysyła kwotę widoczną w podsumowaniu. Po odmowie kupujący wraca do kasy i tam
widzi nową kwotę, a zamówienie idzie ponownie dopiero wtedy, gdy sam je złoży. Żądanie bez tego pola
nie jest porównywane, więc integracja, która go nie wysyła, działa jak dotąd. Pole przyjmuje też
`orderCommandPort.place`.

## Koszyk zmieniony w trakcie składania zamówienia

Przed otwarciem płatności składanie zamówienia blokuje koszyk i porównuje go z tym, na podstawie
którego zamówienie dopuszczono i wyceniono: pozycje, kupon, płatnika, akceptację i ofertę. Zmieniony
koszyk jest odrzucany z `409 VERSION_CONFLICT` (`details.code: 'cart_changed'`). Nic nie zostaje
zapisane, płatność się nie rozpoczyna, a koszyk pozostaje taki, jak po zmianie. Sklep o tym informuje,
pokazuje aktualny koszyk, a kupujący może złożyć zamówienie ponownie.

- **Produkt dodany w tym czasie** nie zatrzymuje zamówienia. Trafia do następnego koszyka kupującego,
  z ceną z chwili dodania; tamten koszyk jest sprawdzany i wyceniany osobno.
- **Dwa zamówienia z jednego koszyka** złożone jednocześnie dają jedno zamówienie i jedną płatność.
  Drugie jest odrzucane z `409 VERSION_CONFLICT` (`details.code: 'cart_ordered'`). Sklep informuje,
  że zamówienie jest już złożone, i prowadzi do listy zamówień kupującego.
- **Zmiana wykonana przez kupującego lub operatora w chwili rozpoczynania płatności** czeka na
  zamówienie, najwyżej 10 sekund. Dodany produkt trafia wtedy do następnego koszyka. Po 10 sekundach zmiana jest odrzucana
  z `409 VERSION_CONFLICT` (`details.code: 'cart_busy'`) i nic nie zostaje zapisane. Odczyt koszyka
  nigdy nie czeka.
- **Wiele zamówień jednocześnie** jest składanych po kolei. Zamówienie, które czekało 10 sekund, jest
  odrzucane z `409 VERSION_CONFLICT` (`details.code: 'checkout_busy'`): nic nie zostało zamówione
  ani pobrane, koszyk się nie zmienił, a kupujący może spróbować ponownie.

## Co kasa zachowuje po odrzuconym zamówieniu

Gdy złożenie zamówienia zostaje odrzucone, z jakiegokolwiek powodu, sklep zachowuje to, co kupujący
wybrał w kasie: uwagę, metodę dostawy i płatności, punkt odbioru i dane dostawy przewoźnika, adres
dostawy i adres rozliczeniowy, wybór „taki sam jak adres dostawy”, nazwę firmy i NIP wpisane do
faktury za to zamówienie (a na koncie prywatnym także wybór faktury na firmę) oraz płatnika z jego
adresem rozliczeniowym. Kasa otwiera się z nimi zawsze, gdy zostaje otwarta w czasie ich
przechowywania, z *Spróbuj ponownie* albo bezpośrednio. Adres wpisany przez kupującego jest już wtedy w książce adresowej, więc zostaje ponownie
zaznaczony, a nie utworzony drugi raz. Punkt odbioru przewoźnika jest wysyłany ponownie tylko z jego
metodą dostawy, a nowy wybór w module wyboru przewoźnika go zastępuje.

Metoda, adres albo płatnik, których już nie ma w ofercie, nie są przywracane: kasa zaznacza inne,
podaje, czego już nie ma, i prosi kupującego o sprawdzenie wyboru. Płatnik ustalony przez koszyk
albo wskazany w ofercie pozostaje: zachowana dla niego metoda płatności i adres rozliczeniowy wracają,
a nic, co zachowano dla innego płatnika, nie wraca. To, co zachowano dla jednego koszyka, nie jest używane dla innego.

Wybory przechowuje ten moduł, wyłącznie dla sesji i organizacji kupującego, przez godzinę od
odrzucenia. Ponowne otwarcie kasy nie wydłuża tej godziny i nie zużywa wyborów; złożenie zamówienia
je usuwa. Nigdy nie trafiają do adresu strony. Nic nie usuwa ich wcześniej, gdy dane kupującego są
anonimizowane: wygasają w ciągu godziny.

## Listy dozwolonych metod przy składaniu zamówienia

Organizację można ograniczyć do wybranych metod dostawy i płatności (zob. moduł `organizations`,
*Ograniczenia handlowe organizacji*). Złożenie zamówienia i oba podglądy odrzucają metodę spoza niepustej
listy odpowiedzią `400 ORDER_DELIVERY_METHOD_UNAVAILABLE` (metoda dostawy) albo
`400 ORDER_PAYMENT_METHOD_UNAVAILABLE` (metoda płatności), a `error.details.code` podaje powód:

| `error.details.code` | Zawiera też | Znaczenie |
| --- | --- | --- |
| `delivery_method_not_allowed_for_organization` | `deliveryMethodId` | Lista dozwolonych metod dostawy organizacji nie zawiera wybranej metody |
| `payment_method_not_allowed_for_organization` | `paymentMethodId` | Lista dozwolonych metod płatności organizacji nie zawiera wybranej metody |

- **Gdzie** — `POST /api/v1/orders`, `POST /api/v1/orders/preview-total`,
  `POST /api/v1/admin/orders`, `POST /api/v1/admin/orders/preview`,
  `POST /api/v1/external/orders` oraz każde inne wywołanie `orderPlacementPort.placeOrder`. Zakup
  jednym kliknięciem nie dochodzi do tej odmowy: gdy lista wyklucza metodę domyślną, kupujący nie
  może z niego skorzystać (`one_click_unavailable`, powód `missing_defaults`).
- **Która organizacja** — ta, dla której składane jest zamówienie: organizacja zalogowanego
  kupującego, organizacja powiązana z kluczem API albo organizacja klienta, gdy zamówienie tworzy
  administrator. Żądanie nie może wskazać innej.
- **Pusta lista nie ogranicza** — pusta lista albo jej brak dopuszcza każdą aktywną metodę, a obie
  listy są niezależne.
- **Nic nie jest zapisywane** — nie powstaje zamówienie, rezerwacja stanu ani płatność, a koszyk
  klienta pozostaje bez zmian. Tworzenie zamówienia przez administratora i przyjęcie zamówienia
  kluczem API sprawdzają listy, zanim zapiszą pozycje zamówienia.
- **Administratorów też to obowiązuje** — tak zostało postanowione: zamówienie utworzone w imieniu
  klienta podlega listom dozwolonych metod organizacji tego klienta i żadne ustawienie tego nie
  wyłącza. Formularz tworzenia pokazuje wszystkie metody; dla metody, na którą organizacja nie
  pozwala, podgląd i utworzenie zamówienia zwracają powyższą odmowę.
- **Gdy obie metody są spoza list**, odmowa dotyczy metody dostawy.
- **Gdy list nie da się odczytać**, żądanie kończy się odpowiedzią `500 INTERNAL` i zamówienie nie
  powstaje — tak samo odpowiadają obie listy metod.

## Metody a kanał sprzedaży zamówienia

Metodę dostawy lub płatności można także ograniczyć do kanałów sprzedaży (zobacz moduły
`delivery_methods` i `payment_methods`, *Kanały sprzedaży*). Składanie zamówienia i oba podglądy
odrzucają metodę, która nie jest dostępna w kanale **zamówienia**, odpowiedzią
`400 ORDER_DELIVERY_METHOD_UNAVAILABLE` albo `400 ORDER_PAYMENT_METHOD_UNAVAILABLE`, jak wyżej:

| `error.details.code` | Zawiera też | Znaczenie |
| --- | --- | --- |
| `delivery_method_not_in_sales_channel` | `deliveryMethodId`, `salesChannelId` | Metoda dostawy jest ograniczona do kanałów sprzedaży, a kanału zamówienia wśród nich nie ma |
| `payment_method_not_in_sales_channel` | `paymentMethodId`, `salesChannelId` | Metoda płatności jest ograniczona do kanałów sprzedaży, a kanału zamówienia wśród nich nie ma |

- **Gdzie** — te same trasy co dla list dozwolonych metod powyżej. Zakup jednym kliknięciem
  również tutaj nie dociera do odmowy: domyślna metoda, której kanał żądania nie udostępnia,
  sprawia, że kupujący nie kwalifikuje się do zakupu (`one_click_unavailable`, powód
  `missing_defaults`).
- **Który kanał** — ten, który zapisuje zamówienie; zobacz *Który kanał sprzedaży zapisuje
  zamówienie* powyżej.
- **Brak przypisania oznacza każdy kanał** — metoda nieprzypisana do żadnego kanału sprzedaży
  jest dostępna we wszystkich.
- **Nic nie jest zapisywane** — tak jak przy listach dozwolonych metod, a tworzenie zamówienia w
  panelu i przyjmowanie zamówień kluczem API sprawdzają to, zanim zapiszą pozycje zamówienia.

### Metoda, która nie przechodzi obu sprawdzeń

Obie odmowy są niezależne, a na każdej trasie listy dozwolonych metod organizacji są sprawdzane
**przed** kanałem zamówienia. Dlatego metoda, która jest jednocześnie poza listą dozwolonych metod
organizacji **i** niedostępna w kanale zamówienia, jest odrzucana z kodem listy
(`…_not_allowed_for_organization`); kod kanału (`…_not_in_sales_channel`) zwraca metoda, której
organizacja może używać — albo która nie ma listy — a kanał jej nie udostępnia.

To, gdzie między tymi dwoma sprawdzeniami wypada „metoda jest aktywna” i walidator adaptera,
zależy od trasy:

- **Składanie zamówienia w sklepie i zakup jednym kliknięciem** (`placeOrder`) — listy, potem
  aktywność metody, potem walidator jej adaptera, potem kanał.
- **Podgląd w sklepie** — listy, potem aktywność metody, potem kanał; walidator adaptera nie jest
  uruchamiany dla podglądu.
- **Tworzenie zamówienia w panelu i przyjmowanie zamówień kluczem API** — listy i kanał są
  sprawdzane najpierw, zanim koszyk klienta zostanie zmieniony; zamówienie przechodzi następnie
  przez `placeOrder`, które powtarza je wokół sprawdzenia aktywności i adaptera. Nieaktywna
  metoda, która jest też niedostępna w kanale, zwraca więc na tych dwóch trasach kod kanału, a w
  sklepie — „metoda nieaktywna”.
- **Podgląd w panelu** — listy, potem kanał; podgląd nie odrzuca nieaktywnej metody.

## Statusy i przejścia (konfigurowalne)

Cykl życia zamówienia **konfiguruje się w panelu administracyjnym**: statusy i dozwolone przejścia
są zapisane w tabelach `order_statuses` i `order_status_transitions`, wypełnianych przy instalacji
dziewięcioma domyślnymi statusami — `new` (początkowy, nie da się go usunąć), `pending`, `paid`,
`processing`, `shipment_ready`, `shipment_sent`, `completed` (końcowy), `on_hold`, `cancelled`
(końcowy) — wraz z predefiniowanymi przejściami oraz przejściami dostępnymi z każdego statusu
`→ on_hold` / `→ cancelled` (i `on_hold → any`). Administratorzy zarządzają nimi przez endpointy
`/api/v1/admin/orders/statuses` i `/transitions`; graf jest przechowywany w pamięci procesu i
sprawdzany ponownie przy każdej zmianie.

Moduł, którego ustawienie wskazuje jeden z tych statusów, deklaruje ustawienie typu `string` z
`referenceSource: 'orders.status'`: ekran ustawień pokazuje wtedy listę statusów według nazw,
administratorom z uprawnieniem `orders:read`, zamiast pytać o kod. Zapisany kod, którego nie ma
żaden status, pozostaje i jest pokazany jako *Nieznany status*, dopóki nie zostanie wybrany inny.

Zmiana, której nie pozwala stan grafu, ma własny kod i zdanie po angielsku i po polsku, czytane w
języku operatora. Do zgłoszenia #627 były to odpowiedzi `VALIDATION_FAILED`; status się nie zmienił.
Kod statusu trafia do `details.statusCode`, bo `details.code` jest miejscem na token odmowy.

| Kod | Status | Kiedy | `details` |
| --- | --- | --- | --- |
| `ORDER_STATUS_CODE_TAKEN` | `409` | `POST …/statuses` — inny status ma już ten kod | `statusCode` |
| `ORDER_STATUS_TERMINAL_HAS_TRANSITIONS` | `409` / `422` | `PATCH …/statuses/:code` oznaczający status z przejściami wychodzącymi jako końcowy (`code` `mark_terminal`) albo `PUT …/transitions` dodający przejście ze statusu końcowego (`code` `add_transition`) | `statusCode` oraz `outgoingCount` albo `toStatusCode` |
| `ORDER_STATUS_NOT_DELETABLE` | `409` | `DELETE …/statuses/:code` statusu początkowego (`code` `initial`) albo systemowego (`code` `system`) | `statusCode` |
| `ORDER_STATUS_IN_USE` | `409` | `DELETE …/statuses/:code`, gdy są w nim zamówienia albo gdy metody płatności lub dostawy przenoszą do niego zamówienia (`code` `methods`) | `statusCode` oraz `orderCount` albo `methodCount`, `methodCodes` i `references` |

Przejście wskazujące nieistniejący status nadal daje `VALIDATION_FAILED`.

### Status wskazany przez metodę

Statusu, do którego zamówienia przenosi metoda płatności (płatność oczekująca, udana albo
nieudana) lub metoda dostawy (wysyłka udana albo nieudana), nie można usunąć (zgłoszenie #3976).
`details.references` zawiera po jednej pozycji na każde pole, które go wskazuje — `moduleId`,
`recordType`, `id`, `code` i `name` metody oraz `field` — a ekran statusów zamówień wymienia je pod
komunikatem. Najpierw wybierz w tych metodach inny status. Liczą się też metody nieaktywne.
`orders` nie importuje żadnego z tych modułów: każdy dodaje czytnik do należącego do `orders`
rejestru `orderStatusReferenceRegistry`, a wyłączony moduł nie dodaje niczego, więc jego metody
nie blokują żadnego statusu.

Status, w którym zaczyna się nowe zamówienie, jest odczytywany ponownie przy zapisie zamówienia,
więc status usunięty w międzyczasie, także w innym procesie serwera, nie zostanie użyty: zamówienie
zaczyna się w `new`. Usunięcie i złożenie zamówienia w tej samej chwili nie mogą obu się udać —
jedno czeka na drugie, a potem albo zamówienie zaczyna się w `new`, albo usunięcie jest odrzucane,
bo w statusie jest zamówienie.

Metoda płatności, której status płatności oczekującej jest statusem końcowym — zapisana, zanim
zapis zaczął takie odrzucać — składa zamówienia w `new`, a nie w tym statusie, więc nie pomijają
one kroków, które przesuwają stan magazynowy i kredyt kupiecki. Lista metod nadal o tym ostrzega.

`OrderTransitionService.apply()` to jedyne miejsce, które rozstrzyga o przejściach: odrzuca
przejście, dla którego nie skonfigurowano krawędzi, albo przejście ze statusu końcowego, uruchamia
**zabezpieczenia wstępne** z możliwością zablokowania (`onOrderTransitionGuard`), a następnie
emituje zdarzenia według szablonu (niżej). Zdarzenia płatności i wysyłki wywołują automatyczne
przejścia do statusu wskazanego w kolumnie `statusOn*` metody — jednego ze skonfigurowanych
statusów, które `OrderReadPort.listStatusDefinitions()` podaje formularzom metod w kolejności cyklu
życia; `payment_status` pozostaje polem pochodnym, drugorzędnym.

Gdy takiego przejścia nie da się wykonać — bo status już nie istnieje albo żadna skonfigurowana
ścieżka nie prowadzi do niego z bieżącego statusu zamówienia — zamówienie pozostaje w swoim
statusie, a do jego historii trafia wewnętrzna notatka wskazująca status, metodę i status, w którym
zamówienie pozostaje. Powstaje raz dla danego zamówienia, źródła, statusu docelowego i statusu
wyjściowego, nigdy gdy zamówienie jest już dalej niż status docelowy albo w statusie końcowym, i
nigdy nie jest pokazywana kupującemu ani wysyłana e-mailem.

Zamówienie z sumą 0 jest składane od razu ze statusem sukcesu swojej metody płatności, więc o ten
pierwszy krok żadne zabezpieczenie wstępne nie jest pytane (zgłoszenie #3575).

## Przejścia statusu płatności

Status płatności to finansowa oś zamówienia, odrębna od konfigurowalnego cyklu życia opisanego
wyżej. Jego wartości są stałe — `awaiting_payment`, `deferred`, `paid`, `failed`, `refunded` — i
stałe jest też to, co może nastąpić po czym. Graf to `PAYMENT_STATUS_TRANSITIONS` w
`@endora-commerce/contracts`, a `paymentStatusTargets(from, actor)` odpowiada, dokąd zamówienie może
przejść. Nie da się go konfigurować.

Status zmieniają dwie strony: **operator** przez `POST /api/v1/admin/orders/:id/payment-status`
oraz **rozliczenie** — moduł `payments`, który zapisuje to, co zgłosiła bramka płatności.

| Z \ do | `paid` | `refunded` | `failed` |
| --- | --- | --- | --- |
| `awaiting_payment` | operator, rozliczenie | odmowa | rozliczenie |
| `failed` | operator, rozliczenie | odmowa | bez zmiany |
| `deferred` | operator, rozliczenie | odmowa | odmowa |
| `paid` | bez zmiany | operator, rozliczenie | odmowa |
| `refunded` | odmowa | bez zmiany | odmowa |

- `awaiting_payment` i `deferred` są ustawiane przy składaniu zamówienia (`deferred` dla zamówienia
  złożonego w ramach limitu kredytowego) i później nie da się do nich wrócić.
- `refunded` jest ostateczny: żadna zmiana z tego grafu z niego nie wyprowadza. Oznaczenie ustawione
  ręcznie przez operatora można natomiast wycofać (*Oznaczenie zwrotu*, niżej).
- Zwrócić można tylko opłacone zamówienie.
- `failed` ustawia wyłącznie rozliczenie, gdy bramka odrzuci płatność. Endpoint operatora przyjmuje
  tylko `paid` i `refunded`; każda inna wartość daje `400`
  `VALIDATION_FAILED`.
- Ustawienie statusu płatności, który zamówienie już ma, daje `200`, niczego nie zmienia, nie
  zapisuje wpisu audytu i nie wymaga działań następczych — dlatego dwukrotne oznaczenie zamówienia
  z limitem kredytowym jako opłaconego zwalnia kredyt raz.

Zmiana spoza grafu kończy się odmową `409` `ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED` w języku
operatora i niczego nie zapisuje. Zamówienie spoza zakresu wywołującego daje najpierw `404`, więc
odmowa nigdy nie potwierdza, że takie zamówienie istnieje.

| `details.code` | Kiedy | Pozostałe `details` |
| --- | --- | --- |
| `payment_refunded` | Zamówienie jest zwrócone, więc jego statusu płatności nie można już zmienić | `from`, `to` |
| `payment_not_paid` | Zażądano `refunded` dla zamówienia, które nigdy nie zostało opłacone | `from`, `to` |
| `payment_not_refunded` | Oznaczenie miało zostać wycofane, ale zamówienie nie jest zwrócone | `from`, `to` |
| `payment_refund_recorded` | Oznaczenie miało zostać wycofane, ale płatność za zamówienie została w całości zwrócona | `from`, `to` |

Rozliczenie stosuje ten sam graf przez `orderPaymentStatusApplyPort`, którego odpowiedź zawiera
`outcome` — `applied`, `unchanged` albo `refused`. Odmowa jest odpowiedzią, a nie błędem: płatność
zostaje zapisana, a zamówienie zachowuje swój status płatności. Okno „Zmień…” na stronie zamówienia
w panelu administracyjnym proponuje dokładnie te statusy, które może ustawić operator; dla
zwróconego zamówienia nie proponuje żadnego.

### Kwota do zapłaty po zwrocie {#the-amount-to-pay-after-a-return}

Zwrot nieopłaconego zamówienia można rozliczyć bez wypłaty; obniża wtedy kwotę, którą klient ma
zapłacić (zob. *Zamówienie bez zapisanej wpłaty* na stronie `returns`). Suma zamówienia się nie zmienia.
Dopóki zamówienie nie jest opłacone, jego strona pokazuje pod sumą *Obniżone przez zwroty* i *Kwota do zapłaty*,
a okno oznaczania jako opłacone mówi, ile ma wpłynąć. Obniżoną kwotę widzi też organizacja, która płaci za
zamówienie. Inne moduły odczytują ją przez port `orderAmountDueReadPort`. Gdy moduł `returns` jest wyłączony,
zamówienie pokazuje tylko pełną sumę.

Płatność otwarta przed zwrotem może jeszcze objąć pełną sumę. Strona zamówienia mówi wtedy, ile klient zapłacił i
ile **mu się należy**. Oddaj tę kwotę poza platformą i zapisz to na stronie zamówienia:

- formularz podpowiada całą należną kwotę. Po wpisaniu niższej reszta nadal się należy; wyższa albo dzień, który
  jeszcze nie nadszedł, są odrzucane (`409 ORDER_OVERPAYMENT_RETURN_REFUSED`, `details.code` `more_than_owed`,
  `future_date` albo `nothing_owed`, gdy nic się nie należy);
- wpis liczy się jako zwrócone pieniądze na fakturze wystawionej później i w kwotach przy oznaczeniu zwrotu. Gdy
  operator płatności zgłosi zwrot tej samej różnicy, liczy się ten zwrot, a wpis tylko co do reszty, więc pieniądze
  są policzone raz;
- omyłkowy wpis można wycofać, a kwota znów się należy. Jedno i drugie widać w historii zamówienia
  (`order.overpayment_return.record`, `order.overpayment_return.withdraw`).

Zamówienie, które operator oznaczył jako opłacone, nie pokazuje należnej kwoty: nikt nie zapisał, ile wpłynęło.

Zanim nieopłacone zamówienie zostanie oznaczone jako opłacone, okno pokazuje też pieniądze, które operator płatności
zgłosił, ale których nie zaksięgowano, bo ich kwota różni się od należnej.

### Oznaczenie zwrotu {#the-refunded-mark}

Operator, który oznacza zamówienie jako **zwrócone**, stwierdza, że oddano całą otrzymaną kwotę.
Żadne pieniądze nie są przesyłane. Na tej podstawie wystawienie faktury VAT, której jeszcze nie ma,
może się skończyć odmową (zob. stronę `invoices`), dlatego przed potwierdzeniem okno pokazuje:

- ile otrzymano: pobrane płatności albo, gdy opłacenie zapisała osoba, wartość zamówienia
  pomniejszona o to, co zwroty odjęły od kwoty do zapłaty albo od długu w limicie kredytowym;
- ile dotychczas zwrócono: przez bramkę płatniczą oraz w rozliczonych zwrotach towaru, których
  przelew potwierdzono; każdy zwrot liczy się raz;
- ile zatrzymano przy zwrocie towaru: jako odszkodowanie i jako opłatę;
- ile ponad to oznaczenie uzna za zwrócone.

Okno ostrzega, gdy przy zwrocie towaru zatrzymano część pieniędzy oraz gdy towar wysłano (status
zamówienia to *Przesyłka wysłana* albo *Zakończone* lub rozliczono zwrot towaru) i nie wrócił
w całości. Sklep, który ma własny status dla wysłanego towaru, zobaczy kwoty i tylko pierwsze
ostrzeżenie. Ostrzeżenia nie blokują oznaczenia. Te same kwoty zwraca
`GET /api/v1/admin/orders/:id/refund-mark`. Gdy `payments` albo `returns` jest wyłączone, kwoty nie
obejmują tego, co zapisał ten moduł.

Oznaczenie ustawione przez pomyłkę **wycofuje się** na stronie zamówienia; może to zrobić każdy, kto
może je ustawić (`orders:write`). Zamówienie jest znów opłacone, historia zapisuje, kto je wycofał
(`order.refund_mark_withdraw`), a `order.payment_status_changed.v1` jest ogłaszane z `from: refunded`
i `to: paid`. Kredyt nie jest ani zwalniany, ani zajmowany. Oznaczenie można potem ustawić ponownie.

Zamówienie, którego płatność została **w całości zwrócona przez bramkę**, nie ma oznaczenia
operatora, więc nie ma czego wycofać: odpowiedź to `409` `payment_refund_recorded`, a strona nie
pokazuje przycisku. Gdy `payments` jest wyłączone, nie można tego sprawdzić i wycofanie jest dozwolone.

## Co wynika z przejścia: działania następcze

Anulowanie zamówienia zwalnia to, co zamówienie trzymało: jego **rezerwacje stanów magazynowych**
oraz — w przypadku zamówienia złożonego w ramach limitu kredytowego — jego **rezerwację limitu**.
Oznaczenie takiego zamówienia jako opłaconego zwalnia rezerwację limitu. Gdy zamówienie wejdzie
w status wysłania ze statusu, który nim nie jest, jego sztuki są **zdejmowane ze stanu**
(`stock.consume`). To są *działania następcze* przejścia.

**Wysłane zamówienie nie oddaje stanu.** Anulowanie zamówienia, którego sztuki zdjęto ze stanu —
także takiego, które najpierw cofnięto z wysłanego — niczego nie oddaje, a okno anulowania
wymienia, co dodać ręcznie, gdy przesyłka wróci. Zamówienie w statusie wysłania, którego sztuk
nigdy nie zdjęto — wysłane przed aktualizacją, utworzone od razu w statusie wysłania albo wysłane
przy wyłączonym przełączniku — przy anulowaniu zwalnia rezerwację, jak dotąd, a jego okno mówi
jednym zdaniem, by potem sprawdzić stan. To, który status liczy się jako
wysłany, przypadek ERP i przełącznik, który to wyłącza, opisuje strona modułu Magazyn, w części
*Kiedy stan maleje*. Oba ustawienia, **Status zamówienia, w którym towar jest wysłany** i **Zdejmuj
wysłane sztuki ze stanu**, należą do tego modułu. Odpowiedź panelu administracyjnego dla takiego
zamówienia zawiera `stockOnCancel`, czyli pozycje zamówienia i ich sztuki.

Działanie następcze jest zapisywane **w tej samej transakcji co status**, jako wiersz w tabeli
`order_transition_effects`, i wykonywane zaraz potem, w tym samym żądaniu. W zwykłym przypadku
stan magazynowy i limit są więc zwolnione, zanim wywołujący dostanie odpowiedź. Zmieniło się to,
co dzieje się, gdy zwolnienia nie da się dokończyć:

- **Przejście i tak jest wykonane, a wywołujący dostaje taką odpowiedź.** Każda odmowa — nieznany
  status, brak skonfigurowanej krawędzi, status końcowy, blokada zabezpieczenia wstępnego — zapada,
  zanim cokolwiek zostanie zapisane. Po zatwierdzeniu statusu nic nie zamieni odpowiedzi w błąd.
- **Zwolnienie jest ponawiane aż do skutku.** Zadanie w tle uruchamia się co minutę i próbuje
  wykonać każde zaległe działanie, na które przyszła pora, wydłużając odstęp między próbami od
  jednej minuty do jednej godziny. Nie ma stanu „porzucone”; od piątego niepowodzenia każde
  kolejne jest zapisywane w logu na poziomie `warn` wraz z identyfikatorem zamówienia, rodzajem
  zwolnienia i ostatnim błędem.
- **Nawet odpowiedź nie zamieni tego w błąd.** Jeśli po zatwierdzeniu nie uda się odczytać
  zamówienia na potrzeby treści odpowiedzi, `POST /api/v1/admin/orders/:id/status`,
  `POST /api/v1/admin/orders/:id/payment-status` i `POST /api/v1/orders/:id/cancel` odpowiadają `200`
  z `{ data: { id, businessId, status, paymentStatus }, meta: { partial: true } }`
  (`orderCommittedWritePartialResponseSchema` w `@endora-commerce/contracts`). Sprawdź
  `meta.partial`, zanim potraktujesz `data` jako całe zamówienie, i odczytaj zamówienie ponownie,
  jeśli potrzebna jest reszta.
- **Działania następcze są od siebie niezależne.** Nieudane zwolnienie limitu nie wstrzymuje
  zwolnienia stanu magazynowego — i odwrotnie.
- **Zdarzenia zmiany statusu są emitowane zawsze** po zatwierdzeniu, bez względu na to, co stało
  się ze zwolnieniami.

Powtórzenie przejścia do statusu, który zamówienie już ma, niczego nie zmienia — i jest to
bezpieczne: to, co wynika ze statusu, jest zapisane obok niego i zostanie wykonane.

### Gdy moduł `inventory` lub `credit_limits` jest wyłączony

Działanie następcze, którego moduł-właściciel jest wyłączony, **czeka**. Dopóki moduł jest
wyłączony, nic w jego danych nie jest zapisywane, oczekiwanie nie liczy się jako nieudana próba, a
zwolnienie następuje w ciągu jednego przebiegu zadania w tle (minuty) od ponownego włączenia
modułu.

- Przy wyłączonym `inventory` anulowane zamówienie zachowuje swoje rezerwacje do czasu powrotu
  modułu, a sztuki wysłanego zamówienia są wtedy zdejmowane ze stanu. Anulowanie, które czeka za
  zdjęciem sztuk tego samego zamówienia, nigdy ich nie oddaje.
- Przy wyłączonym `credit_limits` zamówienie złożone w ramach limitu nadal można anulować albo
  oznaczyć jako opłacone; jego rezerwacja zostanie zwolniona po powrocie modułu. Złożenie nowego
  zamówienia w ramach limitu kredytowego jest przy wyłączonym module nadal odrzucane.

### Na stronie zamówienia

Strona zamówienia w panelu administracyjnym pokazuje komunikat, dopóki zamówienie ma zaległe
działania następcze: które zwolnienie, czy czeka na moduł i ile prób się nie powiodło. Odpowiedź
administracyjna z zamówieniem zawiera te same informacje w polu `pendingEffects` — obecnym tylko
wtedy, gdy coś jest zaległe, i nigdy w odpowiedziach przeznaczonych dla kupującego. Gdy moduł
Magazyn jest wyłączony, zdjęcie sztuk wysłanego zamówienia ze stanu czeka na moduł i nie jest
pokazywane: nie jest zaległą pracą, dopóki moduł nie wróci, a okno anulowania nie wymienia wtedy
też żadnego stanu.

### Naprawa zamówień pozostawionych przez wcześniejszą wersję

Zanim działania następcze zaczęły być zapisywane, zwolnienie, które się nie powiodło albo zostało
odrzucone, mogło zostawić zamówienie anulowane (albo opłacone), a mimo to nadal trzymające stan
magazynowy lub limit — i nic nie mogło go już potem zwolnić. Takie zamówienia nie mają wiersza
działania następczego. Znajduje je i naprawia polecenie dla operatora. Uruchom je w katalogu
głównym instancji:

```bash
# Wypisuje, co zostałoby zwolnione. Niczego nie zapisuje.
pnpm run cli orders transition-effects-repair

# Zwalnia.
pnpm run cli orders transition-effects-repair --apply
```

W klonie repozytorium Endora Commerce to samo polecenie ma postać
`pnpm --filter backend run cli orders transition-effects-repair`, z tymi samymi opcjami.
W instancji ta postać nie robi nic: członek backendu nazywa się tam inaczej, więc pnpm wypisuje
`No projects matched the filters` i kończy się kodem `0`, nie uruchamiając polecenia.

Przebieg próbny wypisuje każde zamówienie, które nadal trzyma rezerwacje stanów magazynowych lub
aktywną rezerwację limitu, choć powinno było je zwolnić — wraz z tym, co trzyma. `--apply` zapisuje
zwolnienia tym samym mechanizmem działań następczych, od razu próbuje je wykonać i tworzy jeden
wpis audytu na stronę zamówień; to, czego nie uda się dokończyć, ponawia zadanie w tle. Ponowne
uruchomienie niczego już nie znajduje.

Polecenie naprawcze znajduje również opłacone zamówienia korzystające z limitu kredytowego,
które mają aktywne rezerwacje limitu, ale nie mają wiersza działania następczego `credit.release`.
Najpierw uruchom przebieg próbny, aby przejrzeć te zamówienia, a następnie użyj `--apply`,
aby zapisać brakujące zwolnienia i podjąć próbę ich wykonania.

**Po aktualizacji uruchom raz przebieg próbny** i przeczytaj listę, zanim ją zastosujesz:
zwolnienie zmienia liczniki zarezerwowanego stanu i dostępny limit. Naprawa nigdy nie uruchamia się
sama.

**Czego przebieg próbny nie pokaże.** Wypisuje to, co według własnych wierszy zamówienia zamówienie
trzyma. Jeśli ktoś już ręcznie poprawił licznik stanu dla któregoś z tych zamówień, zamówienie
nadal jest na liście — jego rezerwacja nie jest oznaczona jako zwolniona — a zastosowanie naprawy
obniży licznik po raz drugi, więc zarezerwowane będzie mniej, niż faktycznie trzymają aktywne
zamówienia (licznik nigdy nie spada poniżej zera, co ukrywa błąd, zamiast mu zapobiec). Takie
zamówienie pomiń albo napraw tylko wskazane zamówienia; obie opcje przyjmują identyfikator
zamówienia wypisany na liście w nawiasie i można je powtarzać:

```bash
pnpm run cli orders transition-effects-repair --apply --except=<identyfikator zamówienia>
pnpm run cli orders transition-effects-repair --apply --order=<identyfikator zamówienia>
```

Jeśli `inventory` lub `credit_limits` jest wyłączony, polecenie nie może zapytać tego modułu, co
trzymają zamówienia. Informuje o tym, naprawia resztę i należy je uruchomić ponownie po włączeniu
modułu.

## Encje

`Order`, `OrderItem`, `Payment`, `OrderStatus`, `OrderStatusTransition`, `OrderTransitionEffect`,
`OrderComment`, `OrderListSavedView`, `OrderItemGroup` (grupy pozycji zamówienia — zob. *Grupy
pozycji*), `OrderExternalReference` (zob. *Numery z systemów zewnętrznych*) oraz kolumna `organizations.order_confirmation_emails` (właściciel:
`organizations`, odczyt przez port). `OrderItem` zapisuje kopię produktu, wariantu, ceny
jednostkowej i stawki podatku z chwili złożenia zamówienia, aby historyczne zamówienia nie zmieniały
się po zmianach cen i katalogu. Tak samo zamówienie zachowuje nazwy metody dostawy i płatności: w
języku, w którym je złożono, a gdy metoda nie ma nazwy w tym języku — nazwę `default`, potem
angielską, potem dowolną inną, jak w kasie. `OrderItem` kopiuje też `price_source` pozycji koszyka — `agreed`, `base`,
`catalogue`, `buyer` albo `sale`, czyli krok wyceny w cennikach (albo uzgodnienie z oferty), który
ustalił cenę — do `order_items.price_source`; kolumna jest przechowywana na potrzeby raportowania i
przyszłej reguły promocji i nie wchodzi do odpowiedzi API zamówień.

### Wariant pozycji {#line-variant}

Pozycja produktu sprzedawanego w wariantach mówi, który wariant zamówiono:

| Pole | Co zawiera |
| --- | --- |
| `productSnapshot.sku`, `productSnapshot.name` | Dane produktu, jak dotychczas |
| `variantId` | Zamówiony wariant |
| `variantSnapshot` | `{ sku, label }`, które wariant miał przy złożeniu zamówienia, na przykład `Kolor: Czerwony · Rozmiar: M`; `null` dla produktu bez wariantów i w zamówieniu złożonym, zanim wariant był zapisywany |
| `variantCurrent` | Tylko w odpowiedzi ze szczegółami jednego zamówienia i tylko w pozycji, która wskazuje wariant, ale go nie zapisała: `{ sku, label }`, które wariant ma **dzisiaj**, albo `null`, gdy go usunięto. W zamówieniu nic się nie zapisuje |

Etykieta wymienia atrybuty wariantu w kolejności z zestawu atrybutów produktu, z nazwami ich opcji.
Jest zachowana w każdym języku kanału zamówienia, a `variantSnapshot.label` jest w języku
zamówienia. Późniejsza zmiana nazwy albo usunięcie wariantu jej nie zmienia.

Ekrany zamówienia w sklepie i w panelu pokazują etykietę i SKU wariantu; w starszym zamówieniu
pokazują obecne i mówią o tym. W e-mailu z potwierdzeniem zamówienia nazwa każdej pozycji kończy się
etykietą, a jej SKU jest SKU wariantu; własny szablon może podać je osobno jako `productName`,
`productSku` i `variantLabel` każdego elementu `order.items`. Faktura i zwrot nazywają pozycję tak
samo. Zdarzenia
i webhooki `order.*` nie zawierają pozycji, przesyłka także nie.

## Emitowane zdarzenia

`order.created.v1`, `order.status_changed.v1`, `order.cancelled.v1`. Anulowanie jest ogłaszane jako
`order.status_changed.v1` z nowym statusem, a po nim jako `order.cancelled.v1` — z `orderId`,
`organizationId`, `salesChannelId`, statusem, z którego zamówienie anulowano (`from`), `actor`,
`reason` i `businessId` — gdy zapis anulujący zostanie zatwierdzony, niezależnie od ścieżki, która
anulowała zamówienie. `order.cancelled.v1` pozostaje wewnątrz szyny zdarzeń: webhooki wychodzące
dostarczają anulowanie jako `order.status_changed.v1`. Każde przejście X→Y emituje
dodatkowo cztery zdarzenia **według szablonu** (budowane przez `events/order-status-events.ts`):
`order.status.from_<x>_to_<y>.before`, `order.status.from_<x>.before` (synchroniczne, z możliwością
zablokowania) oraz `order.status.from_<x>_to_<y>.after`, `order.status.to_<y>.after` (po
zatwierdzeniu, odizolowane).

`order.payment_status_changed.v1` ogłasza zmianę statusu płatności dokonaną przez operatora — oknem
„Zmień…” na stronie zamówienia, przez `POST /api/v1/admin/orders/:id/payment-status` albo
`orderCommandPort.applyPaymentStatus` — gdy zmiana zostanie zatwierdzona. Niesie `orderId`,
`organizationId`, `salesChannelId`, status płatności `from` i `to` oraz `actor`: `admin` albo
`system` dla każdej innej: wykonanej kluczem API albo przez zadanie w tle. Żądanie statusu, który zamówienie już ma, ani
odrzucona zmiana nie ogłaszają niczego. Płatność zarejestrowana przez bramkę płatności nie jest tu
ogłaszana: mówią o niej własne zdarzenia modułu płatności. Tak jak `order.cancelled.v1`, pozostaje
wewnątrz szyny zdarzeń.

`order.created.v1` niesie `orderId` i `organizationId`. Dla zamówienia, które administrator utworzył
z polem `origin` (zob. *Tworzenie w imieniu klienta* niżej), niesie także to `origin`, bez zmian;
dla każdego innego zamówienia tego klucza nie ma. Wartość trafia wszędzie tam, dokąd zdarzenie —
webhook wychodzący subskrybujący `order.created.v1` dostaje ją w treści.

`order.created.v1` jest emitowane po zatwierdzeniu transakcji składającej zamówienie, na każdej
ścieżce składania: subskrybent może odczytać zamówienie, które zdarzenie wskazuje, a nieudane
złożenie zamówienia niczego nie ogłasza.

## Operacje w panelu administracyjnym

- **Tworzenie w imieniu klienta** — `POST /api/v1/admin/orders` buduje koszyk klienta z pozycji
  wprowadzonych przez administratora i uruchamia `placeOrder` w imieniu klienta; klient dostaje
  e-mail z prośbą o opłacenie. Żądanie może nieść opcjonalne `origin: { type, id }`, mówiące, skąd
  zamówienie jest tworzone — `type` to identyfikator nadawcy pisany małymi literami (litery, cyfry,
  podkreślenia), `id` to UUID. Moduł sprawdza tylko kształt i przekazuje wartość dalej, nie czytając
  jej, w zdarzeniu `order.created.v1`: nie jest zapisywana, nie jest zwracana i niczego w zamówieniu
  nie zmienia. Moduł, który rozpoznaje `type`, może na nią zareagować — moduł CRM wiąże takie
  zamówienie z szansą, z której je utworzono. Przyjmuje je tylko to żądanie; zamówienie składane w
  sklepie nie może go ustawić. Ekran tworzenia (`/orders/new`) czyta to samo z adresu, gdy otwiera
  go inny ekran — `originType`, `originId`, do tego `organizationId`, `customerAccountId` i
  `salesChannelId` do wstępnego wyboru oraz `returnTo`, czyli ścieżkę w Admin UI, do której wraca
  się po utworzeniu zamówienia.
- **Lista** — `GET /api/v1/admin/orders` filtruje, sortuje i wyszukuje po stronie serwera, z
  licznikami dla każdego statusu. Wyszukiwanie (`q`) dopasowuje numer zamówienia, nazwę
  Organizacji, klienta oraz numer nadany zamówieniu przez system zewnętrzny (zob. *Numery z
  systemów zewnętrznych*); `GET …/export` zwraca CSV strumieniowo; zapisane widoki przez
  `…/list-views` — zob. *Zapisane widoki* niżej.
- **Operacje masowe** — `POST …/bulk/status` (zamówienia, które się kwalifikują, zmieniają status;
  pominięte są zgłaszane z powodem — pominięte zamówienie nie zmieniło statusu) oraz
  `…/bulk/print-invoices`.
- **Komentarze** — `…/:id/comments` dla administratora i klienta, z flagą widoczności dla klienta i
  powiadomieniem; zablokowane w zamówieniach o statusie końcowym (`409 ORDER_COMMENTS_CLOSED`).
  Od wersji 0.113.0 każdy komentarz, także kupującego, trafia do dziennika audytu jako
  `order.comment.add` — identyfikator komentarza i jego dwie flagi, nigdy jego treść.
  Platforma zapisuje tu też wewnętrzne **notatki systemowe** o wartościach pól niestandardowych,
  których nie przeniesiono do zamówienia — zob. *Notatka systemowa* niżej.
- **Ponowne zamówienie** — `…/:id/reorder` odtwarza koszyk (zależnie od ustawienia
  `orders.reorder_enabled`); **kopia jako zapytanie ofertowe** — `…/:id/clone-to-quote`
  (zamówienie bez pozycji daje `409 ORDER_CLONE_NO_LINES`; bez modułu `quote_requests` kopia
  kupującego jest odrzucana z `403 ORGANIZATION_PERMISSION_REQUIRED`, a kopia operatora z
  `503 MODULE_DISABLED`).
  Pozycja produktu sprzedawanego w wariantach musi mieć wariant, który ten produkt nadal ma. Ponowne zamówienie i kopia kupującego pomijają pozycję bez niego i
  wymieniają ją w `unavailableItems` (`variant_required`, `variant_unavailable`); strona zamówienia
  podaje, które produkty pominięto i dlaczego, zanim poprowadzi dalej. Kopia kupującego, w której nie
  zostaje żadna pozycja, jest odrzucana z tymi samymi kodami co nowe zapytanie. Kopia operatora
  zachowuje taką pozycję, a oferty nie można udostępnić, dopóki wariant nie zostanie ustalony.
  Ponowne zamówienie zwraca też `addedCount`, czyli liczbę pozycji, które są teraz w koszyku.

### Ekran tworzenia zamówienia

**Kanał sprzedaży wybiera się spośród aktywnych kanałów sprzedaży organizacji klienta.** Pole
**Kanał sprzedaży** niczego nie proponuje, dopóki nie wybrano klienta; potem proponuje dokładnie te
kanały, które przyjmuje serwer — nigdy innego aktywnego kanału ani wyłączonego kanału, do którego
organizacja jest przypisana. Jedyny kanał jest wybierany od razu; przy kilku wybiera operator.
`salesChannelId` w adresie jest wybierany tylko wtedy, gdy należy do tych kanałów, a w przeciwnym
razie jest pomijany. Wybranie klienta innej organizacji czyści wybór. Gdy organizacja nie ma
aktywnego kanału sprzedaży, ekran to mówi, a przycisk **Utwórz zamówienie** pozostaje nieaktywny,
dopóki nie zostanie ona przypisana do takiego kanału; gdy nie da się wczytać jej kanałów, ekran to
mówi i pokazuje przycisk **Ponów**, a niczego nie można wysłać.

**Sekcje Pozycje i podsumowanie zamówienia pojawiają się dopiero po wybraniu klienta i kanału
sprzedaży.** To dwie dane, których potrzebuje wycena; metoda płatności, metoda dostawy i adresy
niczego nie blokują. Dopóki obie nie są ustawione, jedna podpowiedź mówi, czego jeszcze brakuje.
Wyczyszczenie któregoś z tych pól znowu ukrywa obie sekcje, ale nie usuwa pozycji — wracają, gdy
pole zostanie ponownie ustawione. Ekran otwarty z `customerAccountId` i `salesChannelId` w adresie
pokazuje sekcję **Pozycje**, gdy tylko kanały organizacji zostaną wczytane, a wskazany kanał
jest wśród nich.

**Produkty dodaje się na dwa sposoby.**

- **Przeglądaj produkty** otwiera wspólną przeglądarkę produktów panelu administracyjnego na
  zakładce **Aktywne**: katalog podzielony na strony, z zakładkami statusów i ich licznikami,
  filtrem typu i wyszukiwaniem po SKU, slugu lub nazwie. Zaznaczenie przetrwa zmianę strony,
  rozmiaru strony i filtrów, a **Dodaj N** dodaje każdy zaznaczony produkt jako pozycję o ilości 1
  — najwyżej 200 naraz. Produkty nadrzędne typu grouped i bundle oraz produkty robocze i nieaktywne
  są widoczne z powodem i nie da się ich zaznaczyć. Produkt, który już jest w zamówieniu, można
  dodać ponownie: staje się osobną pozycją (na przykład w innej grupie).
- **Szybkie dodawanie po nazwie lub SKU**, obok, dopisuje jeden produkt według tych samych zasad.

Bez uprawnienia `catalog:read` obie te opcje są nieaktywne i każda pokazuje podpowiedź.

Pozycja produktu sprzedawanego w wariantach pyta o **wariant** i żaden nie jest wybrany z góry:
**Utwórz zamówienie** pozostaje nieaktywne, dopóki każda taka pozycja go nie ma. Zamówienie wysłane
bez wariantu — tutaj albo przez API — jest odrzucane z kodem `422 PRODUCT_VARIANT_REQUIRED`,
a z wariantem, którego produkt nie ma, z kodem `422 PRODUCT_VARIANT_NOT_FOUND`, zanim cokolwiek
zostanie zapisane.

Każda pozycja pokazuje nazwę i SKU produktu, edytowalną ilość, cenę jednostkową, wartość pozycji
i akcję usunięcia. Zmiana ilości, klienta, kanału sprzedaży, metody dostawy albo metody płatności
ponownie wycenia pozycje przez `POST /api/v1/admin/orders/preview` (`orders:write`). Ilość, która
nie jest liczbą całkowitą równą 1 lub większą, oznacza pozycję, wyłącza ją z wyceny i blokuje
**Utwórz zamówienie**.

**Pozycja, której nie da się wycenić, pokazuje przyczynę i blokuje Utwórz zamówienie, dopóki
jej nie usuniesz albo nie usuniesz przyczyny.** Każda niedostępna pozycja ma dokładnie
jeden kod — pierwszy pasujący, w tej kolejności — i pokazuje jeden powód:

| Kod wyceny | Powód przy pozycji | Co zmienić |
| --- | --- | --- |
| `PRODUCT_NOT_FOUND` | *Brak ceny* | Produktu nie ma już w katalogu: usuń pozycję. |
| `PRODUCT_ARCHIVED` | *Produkt zarchiwizowany* | Produkt jest zarchiwizowany: przywróć go w katalogu albo usuń pozycję. |
| `PRODUCT_NOT_VISIBLE_TO_CUSTOMER` | *Klient nie widzi tego produktu* | Widoczność produktu albo jego lista dozwolonych organizacji wyklucza organizację klienta: zmień je przy produkcie w katalogu, wybierz innego klienta albo usuń pozycję. |
| `PRODUCT_NOT_IN_SALES_CHANNEL` | *Poza asortymentem tego kanału sprzedaży* | Wybierz kanał sprzedaży, którego asortyment zawiera produkt, dodaj produkt do asortymentu tego kanału albo usuń pozycję. |
| `QUOTE_ONLY` | *Brak ceny* | Cena produktu dla tego klienta jest dostępna tylko w ofercie: usuń pozycję albo utwórz zapytanie ofertowe. |
| `UNPRICED` | *Brak ceny* | Żaden cennik nie wycenia produktu dla tego klienta, kanału i waluty — nie ma nawet ceny bazowej: ustaw cenę bazową, usuń pozycję albo utwórz zapytanie ofertowe. |
| `BELOW_MINIMUM_QUANTITY` | *Poniżej minimum N szt.* | Łączna ilość produktu w zamówieniu jest poniżej jego minimalnej ilości zamówienia: zwiększ ilość albo usuń pozycję. |

`BELOW_MINIMUM_QUANTITY` niesie `minimum` i jest oceniany tylko na pozycjach, które przeszły
sprawdzenia powyżej, z sumowaniem pozycji każdego produktu. Pozycje są wyceniane z cenników dokładnie
tak, jak wyceniłby je koszyk klienta — jednym zbiorczym wywołaniem dla wszystkich pozycji, przy
ilości i wariancie każdej z nich — więc utworzone zamówienie ma ceny pokazane w podglądzie. Kod, którego ekran nie zna, też jest pokazywany jako *Brak ceny*. Pozostałe pozycje zachowują
ceny, a podsumowanie liczy tylko wycenione. Wycena sprawdza asortyment dokładnie tego kanału
sprzedaży, który wskazuje żądanie; `salesChannelId`, który nie wskazuje żadnego kanału, jest
odrzucany z `404 NOT_FOUND`, a ekran pokazuje *Nie udało się przeliczyć cen*, nie oznaczając żadnej
pozycji. Produkt usunięty miękko ma kod `PRODUCT_NOT_FOUND`, tak jak odpowiada utworzenie zamówienia
(`404 PRODUCT_NOT_FOUND`). Produkt zarchiwizowany ma kod `PRODUCT_ARCHIVED` niezależnie od tego, kto
może go widzieć i jaki kanał wybrano, a utworzenie zamówienia odrzuca go z `409 PRODUCT_ARCHIVED`
(*Produkt jest zarchiwizowany.*), wskazując zarchiwizowane produkty w `details.productIds` i niczego
nie zapisując — z tym samym powodem, który podaje zapytanie ofertowe operatora. Utworzone zamówienie zawiera dokładnie
pozycje i ilości widoczne na ekranie, w treści żądania `POST /api/v1/admin/orders`.

**Produkt spoza kategorii widoczności operatora.** Gdy moduł reguł widoczności
produktów jest włączony, podgląd i utworzenie zamówienia odrzucają pozycję
ograniczonego administratora, której produktu on nie widzi, kodem
`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`: ekran oznacza pozycję *Poza Twoją
kategorią widoczności. Usuń pozycję, aby kontynuować.*, pokazuje komunikat raz
i utrzymuje przycisk **Utwórz zamówienie** nieaktywny, dopóki pozycja nie
zostanie usunięta, z powodem *Usuń oznaczone pozycje, aby kontynuować.* pod
nim; zamówienie nie powstaje. Kto jest ograniczony, opisuje strona tego modułu.

**Najwyżej 200 pozycji.** `POST /api/v1/admin/orders` i `POST /api/v1/admin/orders/preview` w
pierwszym kroku odrzucają więcej niż 200 pozycji, z kodem `422 VALIDATION_FAILED` i `details: {
code: 'too_many_items', maximum: 200 }`, zanim oceniona zostanie którakolwiek pozycja. Tworzenie
zamówienia odrzuca też żądanie, w którym łączna ilość produktu jest poniżej jego minimum, z błędem
minimum i `details.lines[]` kluczowanym `index` pozycji.

**Grupy pozycji.** Pozycje na ekranie można podzielić na nazwane grupy — *Dodaj grupę*, zmiana
nazwy, usunięcie, przeciąganie, klawiatura i menu *Przenieś do grupy* przy każdej pozycji, dokładnie
tak jak w zakładce *Modyfikacja* zapytania ofertowego; *Dodaj produkt* danej grupy dodaje do tej
grupy, każde inne dodanie — do sekcji *Bez grupy*. Każda grupa pokazuje liczbę pozycji oraz wartość
netto, VAT i brutto obok bieżącego podsumowania cen; w tym celu wycena zwraca dla każdej wycenionej
pozycji `taxRate` (ułamek, `0.23`, z tego samego źródła co suma podatku w podsumowaniu; brak go przy
pozycji, której nie da się wycenić), a VAT grupy to suma netto × stawka po jej pozycjach.
Przeniesienie pozycji między grupami nie wycenia zamówienia ponownie. Każda grupa musi mieć nazwę,
zanim przycisk **Utwórz zamówienie** stanie się aktywny. Co zamówienie zachowuje, opisuje sekcja
*Grupy pozycji* niżej.

**Podziel pozycję.** Pozycja o ilości 2 lub większej ma obok *Przenieś do grupy* przycisk *Podziel
pozycję*. Pyta on o ilość do przeniesienia na nową pozycję (od 1 do ilości pozycji minus 1) i o grupę
nowej pozycji — domyślnie tę samą — po czym dodaje pozycję tego samego produktu z tą ilością,
zmniejszając pierwotną. Tak jeden produkt trafia do dwóch grup: na przykład 5 sztuk do *Hali A* i 3
do *Hali B*. Każda pozycja jest wyceniana według własnej ilości.

**Pola niestandardowe.** Przy uprawnieniu `custom_fields:read` ekran pokazuje pola niestandardowe
zamówienia, a ich wartości są wysyłane jako `customFieldValues`. `POST /api/v1/admin/orders`
sprawdza je według reguł administratora, zanim zapisze koszyk roboczy lub jakikolwiek adres, i
wymaga każdego pola zamówienia oznaczonego jako `required`, także gdy żądanie nie wysyła żadnych
wartości; odmowa to `422 CUSTOM_FIELD_VALUE_INVALID` (wpisy `details` `{ path, issue }`), pokazywana
przy wskazanym polu, a zamówienie nie powstaje. Wartości są zapisywane razem z zamówieniem, ponad
wartościami przeniesionymi z zapytania ofertowego, a wpis audytu `order.place_on_behalf` podaje ich
klucze (`changedCustomFields`), nigdy wartości.

## Wartości pól niestandardowych przeniesione do zamówienia

Zamówienie może otrzymać wartości pól niestandardowych z rekordu, z którego powstało — dla każdego
pola z włączoną opcją **Przenoś wartość do: Zamówienie** (ustawianą na ekranie **Pola
niestandardowe**; reguły — ten sam klucz, zgodny typ i opcje, zasada widoczności — opisuje strona
tamtego modułu). Wypełniane jest tylko puste pole zamówienia i tylko raz.

- **Z zapytania ofertowego, przy składaniu zamówienia.** Gdy klient składa zamówienie z koszyka
  wypełnionego zamówieniem zaakceptowanego zapytania ofertowego, a zamówienie zapisuje to zapytanie
  (decydują te same reguły co dotąd: zapytanie nadal zatwierdzone, niewykorzystane przez inne
  zamówienie, z organizacji klienta, co najmniej jedna uzgodniona pozycja nadal w koszyku), wartości
  zapytania — w stanie z tej chwili — są zapisywane razem z samym zamówieniem. Są częścią jego
  utworzenia, a nie późniejszą edycją. Nic nie jest przenoszone, gdy zamówienie nie zapisuje
  zapytania ofertowego albo gdy moduł zapytań ofertowych jest wyłączony.
- **Z szansy sprzedażowej.** Zamówienie, które administrator tworzy z szansy sprzedażowej (**Utwórz
  zamówienie** na jej karcie *Powiązania*), otrzymuje wartości szansy, gdy moduł CRM powiąże je z tą
  szansą — w osobnej zmianie przypisanej **systemowi**; utworzenie zamówienia pozostaje przypisane
  administratorowi. Zamówienie powiązane z szansą ręcznie nie otrzymuje niczego.
- **Nie w drugą stronę.** **Kopia jako zapytanie ofertowe** nie przenosi żadnej wartości.
- **Nic nie kończy się błędem.** Wartość, której nie da się przenieść, jest pomijana, a zamówienie i
  tak zostaje złożone lub powiązane.

Przy zamówieniu złożonym w imieniu klienta wpis audytu `order.place_on_behalf` wymienia przeniesione
klucze jako `carriedCustomFieldKeys`; tak samo wpis `order.place` zamówienia złożonego przez samego
klienta. Przeniesione wartości są w zamówieniu od początku, więc odczytują je subskrybenci
`order.created.v1`.

**Co zawiera dziennik audytu.** Dziennik audytu platformy czyta każdy, kto ma `audit_log:read`, bez
względu na to, które organizacje widzi, dlatego wpisy zamówienia zawierają nazwy i strukturę, nigdy
jego wartości. Zmiana pól niestandardowych (`order.custom_fields.update`) i przeniesienie z szansy
sprzedażowej (`order.custom_fields.carry`) wymieniają zmienione klucze jako `changedCustomFields`,
bez ich wartości. Żaden z wpisów `order.place`, `order.place_on_behalf` i `order.place_via_api_key`
nie zapisuje sumy zamówienia, waluty, organizacji ani klienta. Wartości przechowuje samo zamówienie.

### Notatka systemowa

Gdy wartość zostanie pominięta, karta **Komentarze** zamówienia zawiera jedną notatkę autorstwa
**System** dla danego złożenia lub powiązania, oznaczoną jako *Wewnętrzny*: *Nie przeniesiono z
zapytania ofertowego …:* lub *Nie przeniesiono z szansy sprzedażowej …:*, a pod spodem po jednej
linii na każde pominięte pole — nazwa pola, z którego pochodzi, z chwili pominięcia, i powód (zamówienie nie ma pola o tym
kluczu, pole ma inny typ, pole widoczne dla klientów miałoby dostać wartość pola wewnętrznego,
wartość nie pasuje do pola). Może ją przeczytać każdy, kto może otworzyć zamówienie; nie pokazuje
żadnej wartości.

Notatka nigdy nie jest pokazywana klientowi — ani w sklepie, ani w endpoincie komentarzy klienta — i
nie wysyła powiadomień. Nie ma autora: `systemNote` w odpowiedzi z komentarzami dla administratora
(`GET /api/v1/admin/orders/:id/comments`) zawiera jej strukturę — `kind`
(`custom_field_carry_skipped`), `source` (`entityType`, `recordId`, `reference`) i `skipped`
(`key`, `reason`, `label`) — a `body` zawiera angielskie zdanie dla odbiorcy, który go nie tłumaczy.
Każdy inny komentarz zwraca `systemNote: null`.

## Filtry pól niestandardowych

Pole niestandardowe zamówienia z włączoną opcją **Używaj jako filtra listy** (ustawianą na ekranie
**Pola niestandardowe**) jest dostępne jako filtr pod przyciskiem **Więcej filtrów** listy zamówień,
opisany w twoim języku: tekst, który zawiera, zakres liczb lub dat, tak lub nie albo jedna lub
więcej opcji. Zamówienie bez wartości tego pola nigdy nie pasuje. Każdy filtr pola
niestandardowego jest pokazany jako usuwalna etykieta obok pozostałych aktywnych filtrów, zawęża
sumę i każdą stronę, a jego zmiana wraca do pierwszej strony listy. Filtry są w adresie strony,
więc przefiltrowaną listę można dodać do zakładek lub udostępnić, a **eksport CSV** eksportuje te
same zamówienia.

Jeśli adres zawiera filtr, który nie jest już dostępny — jego opcję wyłączono albo pole usunięto —
lista mówi o tym, podając nazwę pola, i oferuje **Usuń ten filtr**; eksport CSV nie jest dostępny,
dopóki filtr nie zostanie usunięty. Wywołujący API przesyłają filtry jako `customFieldFilters` w
`GET /api/v1/admin/orders` i `GET /api/v1/admin/orders/export`, a dostępne pola odczytują z
`GET /api/v1/admin/orders/custom-field-filters` (`orders:read`). Odwrócony zakres (`min` większe niż `max`, `from` późniejsze niż `to`) lub operator niepasujący do typu pola daje `400` `VALIDATION_FAILED`.

## Zapisane widoki

Zapisany widok to nazwany zestaw filtrów listy zamówień, który administrator może ponownie
zastosować jednym wyborem.

### Korzystanie z zapisanych widoków

Na pasku narzędzi listy zamówień jest lista wyboru **Zapisane widoki**, której pierwsza pozycja to
**— Wybierz widok —**, a obok niej dwa przyciski: **Zapisz widok** i **Usuń widok**.

- **Co zapamiętuje widok.** Wszystkie filtry listy zamówień — status, status płatności, kanał
  sprzedaży, metodę płatności, metodę dostawy, zakres dat, wyszukiwany tekst, nazwy organizacji i
  klienta, zakres kwoty oraz filtry pól niestandardowych — a także sortowanie i widoczne kolumny.
  Filtr pola niestandardowego, który przy wczytaniu widoku nie jest już dostępny, zostaje pominięty
  z komunikatem, który go nazywa, a reszta widoku się wczytuje. Wybranie widoku zastępuje je
  wszystkie wartościami z widoku: filtr, którego widok nie zawiera, zostaje wyczyszczony, to, co
  zmieniono i nie zapisano, przepada, a lista wraca na pierwszą stronę.
- **Zapisywanie.** **Zapisz widok** otwiera jedno okno z polem **Nazwa** i polem wyboru
  **Udostępnij wszystkim administratorom, którzy mają dostęp do tej listy**. Pole wyboru jest na
  początku odznaczone, więc nowy widok jest prywatny, dopóki go nie zaznaczysz. Nazwa jest
  wymagana, spacje na początku i na końcu są usuwane, a jej długość to najwyżej 160 znaków.
  Problemy są pokazywane przy polu i nic nie zostaje wysłane, dopóki ich nie poprawisz; odmowa
  serwera jest pokazywana w oknie, które pozostaje otwarte z wpisanymi danymi.
- **Prywatny czy udostępniony.** Widok prywatny widzisz tylko ty. Widok udostępniony widzi każdy
  administrator, który ma dostęp do listy zamówień, z dopiskiem **(udostępniony)** po nazwie. Lista
  wyboru nie pokazuje, kto zapisał udostępniony widok.
- **Jedna nazwa na administratora.** Nie możesz mieć na tej liście dwóch widoków, których nazwy
  różnią się tylko wielkością liter albo spacjami na początku lub końcu. Okno odpowiada
  **Masz już widok o tej nazwie.**, zanim cokolwiek wyśle, a serwer także odrzuca taką nazwę.
  Litery ze znakami diakrytycznymi są innymi literami: *Zamówienia* i *Zamowienia* to dwie różne
  nazwy. Nazwy używane przez innych administratorów i nazwy z listy produktów lub zapytań
  ofertowych się nie liczą. Widoki, których nazwy powtarzały się już przed wprowadzeniem tej
  zasady, pozostały bez zmian.
- **Usuwanie.** **Usuń widok** jest aktywny tylko wtedy, gdy wybrany widok jest jednym z tych,
  które możesz usunąć. Prosi o potwierdzenie i podaje nazwę widoku — **Usunąć widok „…”?** — a dla
  widoku udostępnionego dodaje, że zniknie on dla wszystkich administratorów, którzy mają dostęp do
  tej listy. Nic nie zostaje usunięte, dopóki nie naciśniesz **Usuń**.
- **Kto może usunąć lub zmienić udostępniony widok.** Jego właściciel albo **każdy administrator,
  którego rola nie jest `sales_representative`** — nie tylko rola `platform_admin`: liczy się
  także rola niestandardowa. **Takie usunięcie lub zmiana nie zostawia śladu audytu**: zapisane
  widoki nie trafiają do dziennika audytu. Weź to pod uwagę, przydzielając role, zanim zespół
  zacznie polegać na udostępnionych widokach. Opiekun handlowy może usuwać tylko własne widoki, a
  prywatnego widoku innego administratora nikt nie widzi i nikt nie może go usunąć.
- **Tylko zapis, wczytanie i usunięcie.** Panel administracyjny nie zmienia nazwy widoku, nie
  zmienia tego, czy jest udostępniony, i nie nadpisuje go bieżącymi filtrami; zamiast tego zapisz
  nowy widok i usuń stary. Liczba widoków nie jest ograniczona.

### API zapisanych widoków

| Metoda i ścieżka | Odpowiedź |
| --- | --- |
| `GET /api/v1/admin/orders/list-views` | `200` — własne widoki wywołującego oraz wszystkie widoki udostępnione, posortowane po nazwie |
| `POST /api/v1/admin/orders/list-views` | `201` — utworzony widok |
| `PATCH /api/v1/admin/orders/list-views/:id` | `200` — zmieniony widok; dowolne z `name`, `shared`, `filters`, `sort`, `visibleColumns`. Panel administracyjny go nie wywołuje. Treść, która niczego nie zmienia — pusta albo z wartościami takimi jak zapisane — niczego nie zapisuje ani nie loguje i zwraca bieżący widok |
| `DELETE /api/v1/admin/orders/list-views/:id` | `200` — `{ data: { deleted: <id> } }` |

- **Uprawnienie.** Wszystkie cztery trasy wymagają `orders:read`; nie ma osobnego kodu
  uprawnienia. Żądanie bez aktora-administratora jest odrzucane z `401 UNAUTHORIZED`.
- **Treść żądania.** `name` (po przycięciu 1–160 znaków, bez znaków sterujących ani formatujących
  Unicode), `shared` (wartość logiczna), `filters` (obiekt, najwyżej 8192 bajty jako JSON w
  UTF-8), `sort` (`{ field, dir }`, `field` najwyżej 64 znaki, `dir` to `asc` albo `desc`;
  wymagane przy tworzeniu) oraz opcjonalne `visibleColumns` (najwyżej 64 identyfikatory po
  najwyżej 64 znaki albo `null` dla kolumn domyślnych). Wszystko poza tymi granicami to
  `400 VALIDATION_FAILED`. Kształty to `createOrderSavedViewRequestSchema` i
  `updateOrderSavedViewRequestSchema` w `@endora-commerce/contracts`.
- **Dwie flagi zależne od wywołującego.** Każdy widok w odpowiedzi ma `ownedByCaller` i
  `canModify` — `true`, gdy wywołujący jest właścicielem widoku albo widok jest udostępniony, a
  wywołujący jest administratorem platformy w rozumieniu poniżej. Panel administracyjny włącza
  **Usuń widok** na podstawie `canModify`, a przed zapisem wstępnie, w miarę możliwości, sprawdza
  powtórzenie nazwy wśród wyświetlonych widoków z `ownedByCaller`. Rozstrzyga porównanie
  `lower(btrim(name))` po stronie serwera: nazwa przepuszczona przez to wstępne sprawdzenie nadal
  może zostać odrzucona z `409`.
- **Administrator platformy, na potrzeby zapisanych widoków,** to administrator, którego kontekst
  dzierżawy (tenant context) żądania ma `mode === 'all'` — każda rola poza `sales_representative`.
  Listy zamówień, produktów i zapytań ofertowych wyznaczają go tak samo, a w razie wątpliwości
  odmawiają: administrator, którego zasięgu nie da się ustalić, nie jest administratorem platformy.
- **Odmowy.** Nieistniejący widok i prywatny widok innego administratora to `404 NOT_FOUND` —
  nie da się ich odróżnić. Udostępniony widok, którego wywołujący nie jest właścicielem i którego
  nie może zmienić jako administrator platformy, to `403 FORBIDDEN`. Nazwa, której klucza
  właściciel widoku już używa na tej liście, to `409 ORDER_SAVED_VIEW_NAME_TAKEN`, *„Masz już
  zapisany widok o tej nazwie na liście zamówień. Wybierz inną nazwę.”*, w języku żądania.
- **Klucz nazwy** to nazwa przycięta i zapisana małymi literami, porównywana w PostgreSQL jako
  `lower(btrim(name))` — bez usuwania znaków diakrytycznych. Zasada wiąże **właściciela** widoku:
  administrator platformy zmieniający nazwę udostępnionego widoku kolegi dostaje odmowę, gdy kolega
  już używa tego klucza. Utworzenie widoku i zmiana klucza nazwy biorą blokadę doradczą
  (advisory lock) w zakresie transakcji, kluczowaną właścicielem, więc dwa równoczesne zapisy pod
  jedną nazwą zostawiają dokładnie jeden widok. Wiersze w `order_list_saved_views`, które już
  dzieliły klucz, pozostawiono bez zmian; zasada dotyczy tylko zapisów, a zapisana nazwa może być
  dłuższa, niż pozwala reguła zapisu.
- **Brak audytu.** Zapisane widoki to osobista konfiguracja interfejsu i nie przechodzą przez
  Command Bus. Gdy administrator zmienia lub usuwa widok, którego nie jest właścicielem, usługa
  zapisuje jeden wpis dziennika na poziomie `info`:
  `{ event: 'saved_view.updated' | 'saved_view.deleted', list: 'order_list_saved_views', viewId, ownerAdminUserId, actorAdminUserId }`.
  Ten wpis jest jedynym śladem.
- **Przechowywanie.** `order_list_saved_views` (`OrderListSavedView`) jest globalna dla platformy,
  a nie przypisana do organizacji: przechowuje wartości filtrów, nigdy wyniki listy, a każdy odczyt
  listy po zastosowaniu widoku odbywa się w zakresie osoby, która go wczytała.

## Zamówienie złożone z zaakceptowanego zapytania ofertowego

Zamówienie złożone z koszyka wypełnionego zaakceptowanym zapytaniem ofertowym zapisuje to zapytanie
w polu `sourceQuoteRequestId` (`orders.source_quote_request_id`). Moduł zapytań ofertowych kończy
zapytanie, gdy zobaczy takie zamówienie, a inne moduły odczytują to pole, aby ustalić, którym
zamówieniem stało się zapytanie. Kolumna ma indeks częściowy obejmujący zamówienia, które wskazują
zapytanie ofertowe (`orders_source_quote_request_id_index`); czytają go składanie zamówienia i
udostępnienie w module zapytań ofertowych, pod swoją blokadą.

Koszyk niesie jedynie deklarację, a przy składaniu zamówienia jest ona sprawdzana z zapytaniem
ofertowym w jego bieżącym stanie. Zamówienie zapisuje zapytanie, gdy spełnione są wszystkie cztery
warunki:

- zapytanie należy do **tej samej organizacji** co zamówienie;
- zapytanie jest nadal w statusie `Approved` — nie zostało anulowane, nie wygasło i nie jest już
  zakończone;
- **żadne inne zamówienie nie zapisało już tego zapytania** — gdy dwie osoby z jednej organizacji
  zamieniły to samo zapytanie w koszyk, zapytanie przypada pierwszemu złożonemu zamówieniu,
  a drugie jest zwykłym zamówieniem;
- w koszyku wciąż jest co najmniej jedna jego pozycja — ten sam produkt i wariant w uzgodnionej
  cenie jednostkowej.

W przeciwnym razie zamówienie i tak zostaje złożone, lecz niczego nie zapisuje; odmowa trafia do
logu i nie jest pokazywana kupującemu. Żadne żądanie nie przyjmuje tego pola: ani storefront, ani
ekran tworzenia zamówienia w panelu administracyjnym, ani zewnętrzne API zamówień nie mogą wskazać
zapytania ofertowego.

**Uzgodnione ceny to osobne pytanie i ono może zablokować zamówienie.** Zanim cokolwiek zostanie
zarezerwowane lub zapisane, składanie zamówienia sprawdza każdą pozycję koszyka wciąż wycenioną
według uzgodnienia z oferty (wciąż w uzgodnionej ilości) względem tej oferty w jej obecnym stanie
i odmawia z kodem `410 QUOTE_VALIDITY_ENDED`, gdy termin ważności oferty upłynął (`details.code`
`lapsed`), gdy oferta już nie obowiązuje — otwarta ponownie, anulowana, wygasła lub usunięta
(`withdrawn`) — gdy została zastąpiona nowszą ofertą (`superseded`) albo gdy moduł zapytań
ofertowych jest wyłączony i nic nie może potwierdzić cen (`unavailable`). Koszyk pozostaje bez
zmian. Oferta zakończona już przez inne zamówienie nadal
wiąże swoje ceny do terminu ważności. Strona modułu zapytań ofertowych, w części *Termin
ważności*, opisuje tę regułę od strony kupującego.

**Składanie zamówienia i zastąpienie oferty następują po kolei.** Udostępnienie oferty utworzonej
na podstawie innej może zamknąć ofertę bazową ze statusem *Zastąpione* (zob. stronę modułu zapytań
ofertowych). To udostępnienie i złożenie zamówienia opartego na cenach oferty bazowej biorą tę samą
blokadę na ofercie, więc jedno czeka na drugie. Gdy pierwsze jest udostępnienie, składanie
zamówienia zostaje odrzucone jako `superseded`. Gdy pierwsze jest zamówienie, to, które zapisuje
ofertę w `sourceQuoteRequestId`, sprawia, że liczy się ona jako zakończona, i udostępnienie jej nie
zastępuje; zamówienie, które opierało się na ofercie tylko w części pozycji, pod zapisem innej
oferty, tego nie sprawia. Koszyk oparty na kilku ofertach bierze ich blokady w jednej kolejności,
więc dwa składane zamówienia nie mogą się na nich zakleszczyć.

Gdy moduł zapytań ofertowych jest wyłączony, koszyk bez cen z oferty jest składany dokładnie tak
jak dotąd i nie zapisuje żadnego zapytania.

## Grupy pozycji

Zamówienie może pokazywać pozycje w **nazwanych grupach** — *Hala A*, *Hala B* — z pozycjami bez
grupy pod nagłówkiem **Pozostałe pozycje**. Grupy służą wyłącznie prezentacji: nie zmieniają żadnej
ceny, ilości ani sumy. Zamówienie otrzymuje je na jeden z dwóch sposobów i **nigdy ich później nie
zmienia**: żaden ekran ani API nie edytuje grupowania złożonego zamówienia.

**Z zaakceptowanego zapytania ofertowego.** Gdy przy składaniu zamówienia zostaje zapisane zapytanie
ofertowe, z którego pochodzi koszyk (zob. poprzednią sekcję), zamówienie kopiuje grupy oferty w tej
samej transakcji. Każda pozycja zamówienia jest dopasowywana do pozycji oferty: najpierw wszystkie
pozycje z **tym samym produktem, wariantem, uzgodnioną ilością i uzgodnioną ceną jednostkową**, potem
według produktu, wariantu i ceny, potem według produktu, wariantu i ilości, a na końcu wyłącznie
według **produktu i wariantu**, przy czym każda pozycja oferty jest użyta raz. Dzięki temu produkt
rozdzielony w ofercie na dwie grupy — 5 sztuk w jednej, 3 w drugiej, po tej samej cenie — zachowuje
każdą pozycję w jej grupie. Dopasowana
pozycja przejmuje grupę i miejsce pozycji oferty; pozycja, która do niczego nie pasuje — dodana do
koszyka po zamianie albo zmieniona tak, że już nie pasuje — trafia do sekcji *Pozostałe pozycje*, za
dopasowanymi. Grupa oferty, do której nie trafiła żadna pozycja, nie jest kopiowana. Gdy przy
składaniu zamówienia zapytanie nie zostaje zapisane albo moduł zapytań ofertowych jest wyłączony,
zamówienie jest składane bez grup, a poza tym dokładnie tak jak wcześniej. Późniejsza zmiana oferty
nie rusza grup zamówienia.

**Z ekranu tworzenia zamówienia.** Operator układa pozycje w grupy przed utworzeniem zamówienia (zob.
*Ekran tworzenia zamówienia*); zamówienie powstaje z nimi w tej samej transakcji, a odrzucone
utworzenie nie zapisuje żadnej grupy. Grupy bez pozycji nie są tworzone. **Jeden produkt może być w
kilku pozycjach** — w dwóch różnych grupach albo dwa razy w jednej: każda pozycja żądania staje się
osobną pozycją zamówienia, we własnej grupie, wycenioną według własnej ilości (minimalna ilość
zamówienia produktu jest nadal oceniana na sumie jego pozycji). `POST /api/v1/admin/orders` przyjmuje opcjonalną listę `groups` (`{ key, name }`, w
kolejności wyświetlania, najwyżej 50, nazwy od 1 do 120 znaków) i dla każdej pozycji opcjonalny
`groupKey`. Grupowanie jest utrwalane we wpisie audytu `order.place_on_behalf` (liczba pozycji
każdej grupy, w kolejności; bez nazwy, która jest wartością i nie trafia do dziennika audytu); własne złożenie zamówienia przez kupującego, jak dotąd, nie trafia do audytu.

**Gdzie są pokazywane.** Ekran zamówienia w panelu administracyjnym i strona zamówienia kupującego
pokazują każdą grupę jako sekcję z nagłówkiem, pozycjami i podsumowaniem — liczba pozycji, netto,
VAT i brutto, sumujące wiersze nad nim — a następnie *Pozostałe pozycje*. Zamówienie bez grup i
każde zamówienie złożone, zanim powstały grupy, wygląda dokładnie tak jak wcześniej. Każda odpowiedź
z zamówieniem — dla administratora, klienta i zewnętrznego API zamówień — zawiera `itemGroups`
(`{ id, name, position }`) oraz dla każdej pozycji `groupId` i `position`, z pozycjami w kolejności
wyświetlania; integracja, która je pomija, działa dalej.

**Netto i brutto na zamówieniu.** Cena jednostkowa pozycji jest netto, a wartość pozycji brutto,
i każda z tych kwot jest tak podpisana. Podsumowanie pod pozycjami zależy od tego, w jakich cenach
sklep pokazuje kupującemu ofertę:

- kupujący, który widzi ceny netto, dostaje produkty, rabat, dostawę i dopłatę za płatność netto,
  VAT według stawek i sumę brutto;
- kupujący, który widzi tylko ceny brutto, dostaje te same wiersze brutto, a pod sumą brutto
  zawarty w niej VAT według stawek.

W obu układach wiersze sumują się do kwoty końcowej. Tak samo działa checkout, zamówienie
kupującego, zamówienie, za które płaci inna organizacja, i e-mail z potwierdzeniem. Panel
administracyjny pokazuje wiersze netto. Przy wyborze dostawy i płatności w checkoucie cena jest
taka, jak ją wpisano, czyli brutto, a kupujący, który widzi ceny netto, ma przy niej słowo
„brutto”.

**VAT od dostawy i dopłaty za płatność.** Obie mają stawkę VAT towarów z zamówienia, a ich cena
zostaje taka, jaką widział kupujący: jest to kwota brutto, w której VAT już jest. Gdy towary mają
różne stawki, cena dzieli się między nie proporcjonalnie do wartości netto towarów w każdej stawce.
Przykład: przy towarach za 100,00 netto z 23 % i 50,00 netto z 5 % dostawa za 15,99 to 10,66
z 23 % (8,67 netto) i 5,33 z 5 % (5,08 netto). Kupujący, którego towary są bez VAT, na przykład
firma z innego kraju UE, nie płaci go też od dostawy. Promocja, która daje darmową albo tańszą
dostawę, obniża samą dostawę, więc od tego, czego nie naliczono, nie ma VAT. Rabat zamówienia to
wtedy tylko to, co odjęto od towarów.

VAT zaokrągla się raz na stawkę, od całości. Czasem żadna kwota netto nie daje dokładnie kwoty
brutto stawki. Suma różni się wtedy od sumy pokazanych cen o grosz na każdą taką stawkę, w górę albo
w dół: przy dwóch stawkach najwyżej o 0,02. Różnica jest w wierszu produktów, a nie w dostawie ani
w dopłacie. Koszyk i checkout przed wyborem dostawy pokazują same produkty, więc ich kwota może się
tam o tyle samo różnić od wiersza produktów w podsumowaniu; wiersze podsumowania zawsze dają jego
sumę.
Gdy co najmniej trzy pozycje z jedną stawką są gratis z osobnych promocji, a obok stoją inne
towary, różnica przy tej stawce może wynieść 0,02 lub więcej, bo każdy z tych rabatów jest
zaokrąglany osobno.

Wiersz produktów nigdy nie spada poniżej 0,00. Gdy produkty są darmowe albo za tanie, żeby przyjąć
różnicę, obniżana jest dopłata za płatność, a gdy jej nie ma, dostawa. Przykład: przy darmowych
produktach dopłata 5,27 z 23 % wynosi 5,26, bo żadna kwota netto nie daje 5,27. Checkout pokazuje
obniżoną kwotę przed złożeniem zamówienia i taką zapisuje zamówienie. Opłata nigdy nie rośnie.

Zamówienie złożone przed tą zmianą ma dostawę i dopłatę bez VAT. Nigdy nie jest przeliczane:
jego strony, faktury, korekty i zwroty pokazują je tak dalej.

**Rabat na zamówieniu.** Kupon albo promocja to kwota brutto, razem z VAT, i obniża VAT towarów,
których dotyczy. Każda pozycja dostaje swoją część rabatu (jaką, mówi dokumentacja promocji), a VAT
liczy się od tego, co zostaje. Przykład: 10 % rabatu na towary za 100,00 netto z 23 % i 50,00 netto
z 5 % (175,50 brutto) to 17,55. Towary kosztują wtedy 90,00 i 45,00 netto, VAT wynosi 20,70 i 2,25,
a suma 157,95, czyli o 10 % mniej. Kupon na całą wartość towarów daje 0,00. Kupujący, który widzi
ceny netto, widzi rabat netto, a przy kodzie kuponu jego kwotę brutto: kupon na 10,00 przy towarach
z 23 % to wiersz 8,13 netto. Dostawa i dopłata nigdy nie są tak rabatowane, a na stawki dzieli się je
według wartości netto towarów po rabacie.

Zamówienie zapisuje rabat przy pozycjach (`discountAmount` brutto, `discountNet` netto) i tam
pokazuje go faktura. Zamówienie złożone przed tą zmianą miało rabat odjęty od sumy brutto, bez VAT.
Nigdy nie jest przeliczane, a jego dokumenty pokazują rabat tak dalej.

**W API** każda odpowiedź z zamówieniem i oba podglądy sumy podają obie strony każdego wiersza,
więc klient niczego nie liczy: `subtotal` i `subtotalGross`, `discountNet` i `discountTotal`, `deliveryNet` i `deliveryTotal`,
`paymentSurchargeNet` i `paymentSurcharge` oraz `vatRows`, czyli VAT według stawek. `taxTotal` to
cały VAT zamówienia po rabacie, razem z VAT od dostawy i dopłaty. Wiersze netto minus `discountNet`
plus `taxTotal` dają `total`, tak samo wiersze brutto minus `discountTotal`. `chargeLines` to podział
obu opłat na stawki, a `null` na zamówieniu, które naliczyło je bez VAT. `vatMethod` w bazie danych
mówi, według której reguły złożono zamówienie: `per_rate_discount` to ta reguła, a `per_rate_charges` oznacza
zamówienie, w którym VAT mają tylko dostawa i dopłata, a rabat nie. `vatRows` ma wartość
`null` na zamówieniu sprzed 0.108.0, bo z jego pozycji nie da się odtworzyć VAT.

**Dopłata za płatność.** Gdy metoda płatności miała *Dodatkową opłatę*, zamówienie kupującego,
zamówienie opłacane przez inną organizację, zamówienie w panelu i e-mail z potwierdzeniem pokazują
dopłatę w osobnym wierszu, więc wiersze sumują się do kwoty końcowej. Bez dopłaty wiersza nie ma.
Każda odpowiedź API z zamówieniem podaje ją w polu `paymentSurcharge` (`0`, gdy jej nie ma).

**Co nie przenosi grup.** Faktury, zwroty, ponowne zamówienie (wypełnia koszyk), *zamów ponownie
jako zapytanie ofertowe*, koszyk i checkout, e-maile, webhooki i przyjmowanie zamówień przez
zewnętrzne API. Nie ma PDF zamówienia.

## Minimalne ilości zamówienia przy składaniu zamówienia

Składanie zamówienia stosuje minimalne ilości zamówienia z katalogu do każdej pozycji koszyka —
minimum produktu w sztukach i minimum każdej jednostki opakowania w jednostkach, liczone ze
wszystkich pozycji produktu (oba definiuje strona modułu Catalog). To ostatnie słowo na każdej
ścieżce, która kończy się zamówieniem: checkout, zakup jednym kliknięciem, ponowne zamówienie,
koszyk wypełniony z zapytania ofertowego, tworzenie zamówienia w panelu administracyjnym i
zewnętrzne API zamówień.

- **Przed jakimkolwiek skutkiem ubocznym.** Sprawdzenie działa w transakcji składania zamówienia
  zaraz po odczytaniu koszyka — przed sprawdzeniem wartości zamówienia i limitu kredytowego,
  numerem zamówienia oraz jakąkolwiek rezerwacją stanu lub kredytu. Odmowa niczego nie zapisuje.
- **Co odpowiada.** Pozycja, której rekord produktu zniknął → `404 PRODUCT_NOT_FOUND` z
  `details.cartItemIds`. Pozycja poniżej minimum → `422 PRODUCT_BELOW_MINIMUM_QUANTITY` albo
  `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` z `details.lines[]`, po jednym wpisie na każdą
  odrzuconą pozycję (`cartItemId`, `productId`, `productName`, `kind`, `minimum`,
  `packagingUnitName`). Zdanie i nazwy produktów są w języku, w którym udzielana jest odpowiedź:
  zapisanym języku administratora, w przeciwnym razie w języku z nagłówka `Accept-Language` żądania
  (z uwzględnieniem wag q), a w ostateczności w domyślnym języku kanału.
- **Podgląd checkoutu mówi to samo wcześniej.** `POST /api/v1/orders/preview-total` zwraca
  `belowMinimumLines[]` — pozycje, które składanie zamówienia by odrzuciło, z tymi samymi
  zwolnieniami; pozycja, której produkt zniknął, ma `kind: 'product_unavailable'` i nie ma nazwy
  ani minimum. Storefront je wymienia i wyłącza **Place order**. Podgląd nie zakłada blokady, więc
  przy wyścigu rozstrzyga składanie zamówienia.
- **Koszyk wypełniony z zaakceptowanego zapytania ofertowego.** Moduł Carts zwalnia każdą pozycję
  wypełnioną z zapytania, dopóki jej ilość równa się ilości z zapytania. Składanie zamówienia i
  podgląd honorują to zwolnienie **tylko wtedy, gdy zapytanie ofertowe jest w tej chwili nadal
  ważne**: istnieje, należy do organizacji kupującego, ma nadal status `Approved` — nie jest
  anulowane ani wygasłe, a jego ważność się nie skończyła — żadne zamówienie go jeszcze nie
  zapisuje, a koszyk wciąż zawiera co najmniej jedną jego pozycję w uzgodnionej cenie. W przeciwnym
  razie każda pozycja jest oceniana jak każda inna. Sprawdzenie i jego blokada działają na początku
  składania zamówienia, więc o zwolnieniu decyduje się, zanim cokolwiek zostanie zapisane. Gdy moduł
  Quote Requests jest wyłączony, nic nie może potwierdzić zapytania i żadna pozycja nie jest
  zwolniona.
  Sprawdzenie podglądu jest też udostępnione jako `orderQuoteSourcePort`, o które pyta moduł Carts
  przy przekazaniu koszyka do akceptacji, więc przekazanie ocenia pozycję wypełnioną z zapytania
  tak jak podgląd; składanie zamówienia potwierdza zapytanie ponownie.
- **Zewnętrzne API zamówień** (`POST /api/v1/external/orders`) i tworzenie zamówienia w panelu
  budują z żądania koszyk roboczy (*Koszyki robocze* modułu koszyków) i oceniają łączną ilość
  każdego produktu ze wszystkich pozycji żądania; żądanie poniżej minimum jest odrzucane w całości,
  z `details.lines[]` kluczowanym `index`. Żądanie jest oceniane samodzielnie — koszyk klienta nie
  liczy się do niczego — i odrzucane, **zanim** cokolwiek zostanie zapisane. Koszyk klienta nigdy
  nie jest naruszany, niezależnie od tego, czy zamówienie zostanie złożone, czy odrzucone. To samo
  dotyczy pozycji bez ceny albo sprzedawanej wyłącznie na zapytanie: jest wyceniana, zanim koszyk
  roboczy powstanie. Żadne
  z nich nie przenosi jednostki opakowania, więc działa tam tylko minimum w sztukach. **Oba
  odrzucają więcej niż 200 pozycji** z kodem `422 VALIDATION_FAILED`,
  `details.code = 'too_many_items'` — w zewnętrznym API jest to sprawdzane jako pierwsze, zanim
  wymagany będzie nagłówek `Idempotency-Key`, i nie zostawia żadnego rekordu idempotencji.

## Podleganie zwrotowi w chwili zakupu

Każda pozycja zamówienia zapisuje, czy jej produkt podlegał zwrotowi w chwili złożenia zamówienia
(`order_items.returnable_at_purchase`), na każdej ścieżce składania zamówienia. Późniejsze zmiany
flagi **Podlega zwrotowi** produktu jej nie zmieniają. Pozycja, której rekordu produktu albo flagi
nie dało się odczytać przy składaniu zamówienia, jest zapisywana jako **niepodlegająca zwrotowi**,
nigdy pusta. Pozycje zamówień złożonych przed powstaniem tej kolumny mają `null`, co moduł Returns
traktuje jako podleganie zwrotowi. Wartość trafia do modułu Returns przez `OrderReturnContextPort`
(`returnableAtPurchase` na każdej pozycji); Returns nie odczytuje żadnej tabeli modułu Orders.
Składanie zamówienia zapisuje ją niezależnie od tego, czy moduł Returns jest włączony.

Migracja `20261016T082022_orders_order_item_returnable_at_purchase.ts` dodaje tę kolumnę
(dopuszcza `null`).

## Kiedy zamówienie zostało zrealizowane

Zamówienie zapisuje chwilę, w której po raz pierwszy weszło w status `completed`
(`orders.completed_at`). `OrderTransitionService` zapisuje ją w tej samej transakcji co zmianę
statusu, a zamówienie utworzone od razu w statusie `completed` dostaje ją przy zapisie. Nigdy nie
jest nadpisywana: późniejsza edycja zrealizowanego zamówienia jej nie przesuwa.

Od tej chwili liczy moduł Returns. `OrderReturnContextPort` podaje ją jako
`completingStatusEnteredAt`, i od niej biegną okno bezpłatnego zwrotu oraz termin konsumenta na
odstąpienie od umowy. Zamówienie, które nigdy nie zostało zrealizowane, podaje `null`: jego termin
jeszcze się nie rozpoczął. Nic tutaj nie odczytuje modułu Shipments, więc jego wyłączenie niczego w
tym nie zmienia.

**Realizuj zamówienie, gdy towar został doręczony.** Platforma nie zna daty doręczenia: sukces
przesyłki oznacza, że przewoźnik przyjął paczkę. Termin konsumenta na odstąpienie od umowy liczy się
od dnia, w którym otrzymał towar, a zrealizowanie zamówienia jest sposobem, w jaki sklep stwierdza,
że ten dzień nadszedł. Zrealizowanie go przy wysyłce rozpoczyna termin za wcześnie; z tego powodu
moduł Returns zachowuje okres karencji po terminie (zob. stronę Returns).

Zanim powstała ta kolumna, tę chwilę odczytywano z `updated_at` zamówienia, które każda późniejsza
edycja przesuwała do przodu. Migracja `20261108T000543_orders_completed_at.ts` dodaje kolumnę
(dopuszcza `null`) i wypełnia ją wartością `updated_at` w każdym zamówieniu, które już jest w
statusie `completed`. To dokładnie ta chwila, według której te zamówienia były oceniane wcześniej,
więc aktualizacja nie zmienia żadnego istniejącego zamówienia; dla zamówienia edytowanego po
realizacji jest to ostatnia edycja zamiast realizacji — przybliżenie, którego nic zapisanego nie
pozwala poprawić.

## Ustawienia

`orders.min_order_value` (liczba; dotyczy checkoutu i tworzenia zamówień w panelu; to kwota, więc
ma najwyżej dwa miejsca po przecinku — więcej jest odrzucane z `400 AMOUNT_PRECISION_EXCEEDED`;
zamówienie poniżej tej wartości jest odrzucane z `422 ORDER_BELOW_MINIMUM_VALUE`, a jego `details`
zawierają `minimum`, `subtotal` i `currency`, kwoty jako stringi z dwoma miejscami po przecinku),
`orders.reorder_enabled` (wartość logiczna), `orders.confirmation_recipients` (lista stringów) —
wszystkie globalnie albo dla kanału sprzedaży. Do tego `order_confirmation_emails` dla każdej
organizacji. E-mail z potwierdzeniem trafia do klienta, a w kopii do listy organizacji i listy z
ustawień (bez gwarancji doręczenia, nigdy nie blokuje składania zamówienia).

## E-mail z potwierdzeniem zamówienia

Po udanym checkoucie `OrderService.placeOrder` wysyła e-mail z potwierdzeniem (po zatwierdzeniu
transakcji, bez gwarancji doręczenia — błąd poczty nigdy nie wycofuje złożonego zamówienia).
Wiadomość budowana przez `email-templates/order-confirmation.ts` zawiera zamówione produkty z
kwotami, metodę dostawy i jej koszt, metodę płatności z ewentualną dopłatą (np. `+5.00 PLN` przy
pobraniu), zastosowane rabaty, podsumowanie wartości zamówienia oraz adresy dostawy i do faktury.
Wiersz płatności jest generowany przez rejestr szablonów e-mail płatności
(`payments/services/payment-email-renderer.ts`) — klucz `renderers.email` adaptera zastępuje domyślny
szablon platformy.

Zamówienie, które czeka na przelew, ma pod metodą płatności informację, jak zapłacić: numer gotowej
proformy (wystawionej tuż przed e-mailem, jeśli sklep robi to sam, zob. *Faktury*), a bez niej konto sprzedawcy z ustawień faktur kanału sprzedaży zamówienia i numer
zamówienia jako tytuł przelewu, a gdy konta nie ma — że dane do przelewu prześle sklep. Odpowiada na
to moduł `invoices` przez `orderTransferDetailsPort`; gdy jest wyłączony, e-mail mówi, że dane
prześle sklep. Informacja jest częścią `order.paymentLine`, więc pokazuje ją także zmieniony szablon,
który ma blok metody płatności albo tę zmienną. Jest w każdej kopii e-maila.

Zamówienie konsumenta ma przycisk, który po zalogowaniu otwiera formularz odstąpienia od umowy
dotyczącej tego zamówienia. Jego adres to zmienna `order.withdrawalUrl`; dla zamówienia firmy jest
pusta i wtedy przycisku nie ma. Podaje go moduł `returns` przez `withdrawalFunctionReadPort`; gdy jest
wyłączony, zmienna jest pusta. Przycisk jest jeden: na końcu e-maila, a w zamówieniu, które ma więcej
niż 100 pozycji, nad produktami. E-mail do konsumenta wymienia wszystkie pozycje, więc przy takim
zamówieniu program pocztowy może przestać pokazywać wiadomość przed końcem i przycisku by zabrakło.

**Długie zamówienie.** Niektóre programy pocztowe przestają pokazywać wiadomość przy około 102 KB i
wtedy brakuje sum i adresów, które są pod pozycjami. Dlatego e-mail o zamówieniu złożonym na koncie
firmowym pokazuje pierwsze 100 pozycji, potem ile jest ich jeszcze i odnośnik do strony zamówienia w
sklepie (otwiera się po zalogowaniu), a potem sumy i adresy jak zwykle. Ta liczba jest stała.
Zamówienie do 100 pozycji i każde zamówienie złożone na koncie osobistym pokazuje wszystkie pozycje.
Wszystkie pokazuje też zamówienie złożone, zanim sklep zaczął zapisywać rodzaj konta. Gdy pozycji jest
więcej niż około 200, Gmail może uciąć taki e-mail przed sumami i adresami; kupujący otwiera tam wtedy
całą wiadomość.

Robi to sam blok *Order summary*, także w zmienionej treści. Treść z własną pętlą po `order.items`
nadal dostaje wszystkie pozycje. Żeby skrócić ją tak samo, użyj pętli po `order.firstItems`, gdy ta
lista nie jest pusta:

```text
{{if order.firstItems}}{{for item in order.firstItems}}…{{/for}}{{else}}{{for item in order.items}}…{{/for}}{{/if}}
{{if order.moreItemsText}}{{var order.moreItemsText}} {{var order.moreItemsLinkText}}: {{var order.moreItemsUrl}}{{/if}}
```

| Zmienna | W długim zamówieniu firmy | W każdym innym |
| --- | --- | --- |
| `order.items` | wszystkie pozycje | wszystkie pozycje |
| `order.firstItems` | pierwsze 100 pozycji | pusta |
| `order.moreItemsCount` | liczba pozycji, których nie pokazano | `0` |
| `order.moreItemsText` | zdanie, np. *Jest jeszcze 200 pozycji.* | pusta |
| `order.moreItemsLinkText` | napis odnośnika | pusta |
| `order.moreItemsUrl` | adres strony zamówienia; pusty, gdy nie jest znany | pusta |

**Jeśli zmieniono treść tego e-maila,** przycisku w nim nie ma. Prawo wymaga, żeby funkcję odstąpienia
łatwo było znaleźć przez cały czas trwania terminu, więc dodaj go: blok *Przycisk* z napisem *Odstąp od
umowy tutaj* i adresem

```text
{{var order.withdrawalUrl}}
```

Ten adres jest wypełniony w każdym zamówieniu konsumenta, więc przycisk stoi tam, gdzie go wstawisz.
Wstaw go nad produktami albo użyj dwóch przycisków, żeby stał tam, gdzie w treści wbudowanej: jeden nad
produktami z adresem `{{var order.withdrawalUrlAboveItems}}`, drugi na końcu z adresem
`{{var order.withdrawalUrlBelowItems}}`. Wypełniony jest tylko jeden z nich, pierwszy w zamówieniu, które
ma więcej niż 100 pozycji, a przycisk z pustym adresem jest pomijany.

## Język zamówienia {#order-language}

Zamówienie zapisuje język, w którym je złożono (`orders.language`, `OrderRecord.language`): język
stron sklepu przy składaniu zamówienia. W tym języku są zapisane nazwy produktów oraz metody
dostawy i płatności, i w nim jest pisana każda wiadomość o zamówieniu — potwierdzenie, e-maile o
komentarzach, płatnościach, przesyłkach i fakturach, e-maile do płatnika oraz powiadomienia push.

- **Zamówienie, którego nie składa strona sklepu** — złożone przez operatora, integrację albo
  zadanie w tle — dostaje język konta kupującego (`preferredLanguage`, zob. `customer_accounts`),
  jeśli kanał sprzedaży zamówienia go oferuje, a w przeciwnym razie domyślny język kanału.
- **Zamówienie z zewnętrznego API** dostaje język, o który żądanie prosi w `Accept-Language`, jeśli
  oferuje go kanał klucza. Bez tego nagłówka, z `*` albo z językami, których kanał nie oferuje,
  działa powyższa zasada dla konta przypisanego do klucza. Język nie zmienia żadnej odmowy: pozycje
  są nadal sprawdzane w domyślnym języku kanału.
- **Zamówienie złożone, zanim język był zapisywany,** ma `null`. Powyższa zasada działa wtedy przy
  każdej wysyłce, według stanu konta i kanału w tej chwili. Zapisane na nim nazwy się nie zmieniają.

Oprócz jednej nazwy, którą pokazuje pozycja zamówienia, zapisuje ona nazwę produktu w każdym języku
kanału sprzedaży zamówienia (`order_items.product_names`, `OrderItemRecord.productNames`), taką jak
przy składaniu zamówienia. Późniejsza zmiana nazwy albo usunięcie produktu jej nie zmienia. Język bez
tłumaczenia ma nazwę, którą sklep pokazywał zamiast niego, a pozycja złożona wcześniej ma `null`.
Tak samo zapisywana jest nazwa jednostki opakowania (`packagingUnitSnapshot.names`), której
`product_names` nie zawiera, i nazwa metody płatności (`paymentMethodSnapshot.names`). Metoda dostawy
ma nazwę tylko w języku zamówienia. Dla języka, którego kanał nie oferuje, nazwy tu nie ma:
zamówienie z wyłącznie angielskiego sklepu polskiego sprzedawcy nie ma polskich nazw.

Moduł, który pisze do kupującego o zamówieniu, pyta `orderEmailLanguagePort.languageOf(order)`,
które stosuje te zasady. Dla wiadomości, która nie dotyczy zamówienia, użyj
`accountMessageLanguage(channel, preferredLanguage)` z `@endora-commerce/contracts`.

## Dane firmy do rozliczenia

Migawka danych rozliczeniowych zamówienia zawiera nazwę firmy i NIP tylko
wtedy, gdy jest firma, której można wystawić fakturę. Dla Organizacji firmowej
`placeOrder` przyjmuje domyślnie jej nazwę prawną (lub nazwę) i NIP, a kupujący
może nadpisać każde z nich przy finalizacji tego jednego zamówienia. Organizacja
osobista (B2C) nie jest firmą, więc nie dostarcza wartości domyślnych: jej NIP
to wewnętrzny symbol zastępczy, a jej nazwa to imię i nazwisko osoby. Jej
zamówienie jest rozliczane na osobę — bez nazwy firmy i bez NIP — chyba że
kupujący zaznaczy przy finalizacji *Chcę fakturę na firmę* i wpisze nazwę firmy
oraz NIP, które są wtedy sprawdzane tak jak przy rejestracji firmy. Faktura, jej
PDF, e-mail z potwierdzeniem i ekran zamówienia pokazują wiersz z NIP tylko
wtedy, gdy zamówienie go zawiera. Zamówienie zachowuje migawkę, z którą zostało
złożone. Przy składaniu zapisuje też, czy Organizacja była osobista i czy dane do
faktury zawierały NIP (`orders.placed_by_personal_account`, `placed_with_tax_id`;
puste dla zamówień złożonych, zanim powstały). Według nich `returns` rozstrzyga, czy
konsument może odstąpić od umowy, więc późniejsza zmiana konta niczego nie zmienia.
Panel *Organizacja* na ekranie zamówienia w panelu administracyjnym
również nie pokazuje NIP Organizacji osobistej, tylko etykietę *Klient
indywidualny*: odpowiedź administracyjna zamówienia zawiera dla niej
`organization.taxId: null` i `organization.isPersonal: true`.

## Zamówienia opłacane przez płatnika powiązanego {#orders-paid-by-a-related-payer}

Gdy moduł *Related payers* jest włączony, kupujący może wskazać inną organizację sklepu jako płatnika
zamówienia (`payerOrganizationId` w żądaniach złożenia i podglądu zamówienia). Składanie zamówienia
pyta wtedy port zasad tego modułu, wewnątrz transakcji, czy powiązania można użyć, i:

- bierze adres rozliczeniowy spośród adresów płatnika dozwolonych przez powiązanie, a nazwę firmy i
  NIP do rozliczenia od płatnika — ręcznego nadpisania danych firmy nie można wysłać razem z
  płatnikiem (`400 VALIDATION_FAILED`, problem `payer_billing_override_conflict`);
- liczy podatek według statusu VAT płatnika i kraju jego adresu rozliczeniowego, tak samo w podglądzie
  jak przy składaniu;
- sprawdza metodę płatności według listy dozwolonych **płatnika** i rezerwuje kredyt **płatnika**
  (albo właściciela jego kredytu);
- zostawia zamówienie przy organizacji kupującej, łącznie z dostawą, i zapisuje
  `payer_organization_id`, powiązanie, jego warunki (`buyer` albo `payer`) i migawkę danych
  płatnika. Odpowiedź z zamówieniem zawiera je jako `payer`, a lista w panelu przyjmuje
  `?payerOrganizationId=`.

W koszyku kupowanym dla płatnika na jego warunkach płatnik musi być płatnikiem koszyka, a ceny,
promocje i minimalna wartość zamówienia pochodzą z kontekstu płatnika w koszyku. Każda odmowa
odrzuca całe zamówienie; nic nie zostaje zapisane, zarezerwowane ani wyemitowane. Bez modułu
*Related payers* zamówienie wskazujące płatnika jest odrzucane, a pozostałe zamówienia działają bez
zmian.

Zamówienie złożone z oferty, która wskazuje płatnika, opłaca ten płatnik: złożenie z innym jest
odrzucane (`422 QUOTE_PAYER_NOT_USABLE`), a podgląd podaje płatnika i powód, dla którego nie może teraz
zapłacić, jako `quotePayer`. Przypadki wymienia strona modułu Oferty, część *Strony oferty*.

`orders` publikuje też `paidOrderReadPort` — widok płatnika na opłacane przez niego zamówienia, tylko
do odczytu: zawężony do płatnika, bez adresu dostawy, uwagi klienta i komentarzy.

## Numery z systemów zewnętrznych

Moduł, który przekazuje zamówienia do innego systemu — ERP, systemu magazynowego, integracji
fulfilmentu — zapisuje na zamówieniu, co ten system odpowiedział: jego własny numer zamówienia, stan
przekazania oraz własne słowa tego systemu, gdy zamówienie odrzucił. Operator widzi to na stronie
zamówienia, tam gdzie odbiera telefon od kupującego, a nie na ekranach samej integracji.

Zamówienie ma **jeden wpis na system**. Wpis zawiera:

| Pole | Znaczenie |
| --- | --- |
| System | Stały klucz piszącego, zwykle identyfikator jego modułu — małe litery, cyfry, `_`, `-` lub `.`, zaczyna się literą, najwyżej 64 znaki. |
| Numer | Numer zamówienia w drugim systemie, gdy już go nadał (najwyżej 255 znaków). |
| Stan | `pending` (przekazane, bez odpowiedzi), `synced` (przyjęte) albo `error` (odrzucone). |
| Komunikat | Własne słowa drugiego systemu, zwykle przy `error` — zwykły tekst, najwyżej 1000 znaków. |
| Zaktualizowano | Kiedy wpis ostatnio się zmienił. |

**Na stronie zamówienia** sekcja *Systemy zewnętrzne* pokazuje każdy wpis ze stanem w postaci
plakietki, a gdy żaden system jeszcze nic nie przekazał — mówi o tym. Komunikat jest wyświetlany
jako tekst, nigdy jako znaczniki. Widzi go każdy, kto może otworzyć zamówienie: odczyt wynika z
`orders:read`, a przedstawiciel handlowy widzi wpisy zamówień, które sam widzi. Kupujący nigdy ich
nie widzą.

**Na liście zamówień** wyszukiwanie znajduje zamówienie po numerze z systemu zewnętrznego tak, jak
po numerze zamówienia: po fragmencie, bez rozróżniania wielkości liter, niezależnie od tego, który
system go zapisał. Komunikat nie jest przeszukiwany.

**Dla autora modułu** wpis zapisuje
`orderCommandPort.setExternalReference(orderId, system, { state, reference?, message? }, options?)`
(zob. *Zapisy po stronie serwera* niżej), a odczytuje port `orderExternalReferencePort`
(`OrderExternalReferencePort` w `@endora-commerce/contracts`; nazwa w kontenerze jest też
eksportowana jako `ORDER_EXTERNAL_REFERENCE_PORT`). Oba rozwiązuj przy każdym użyciu przez
`lazyPort`; żaden nie ma trasy HTTP w panelu administracyjnym.

- `setExternalReference` tworzy lub aktualizuje wpis systemu. Pominięty `reference` zachowuje
  zapisany numer, a `null` go czyści; pominięty `message` oznacza brak komunikatu, więc zgłoszenie
  `synced` po `error` nie zostawia starego odrzucenia.
- `get(orderId, system)` i `listForOrder(orderId)` odczytują wpisy, a
  `findOrderIds(system, reference)` znajduje zamówienia o dokładnie tym numerze — zwykle jedno.

Każda zmiana to jedna komenda, `order.external_reference.set`, zapisywana w dzienniku audytu z
wywołującym aktorem, więc wywołuj ją w kontekście dzierżawcy — worker w `enterSystemScope`. Zapis,
który niczego nie zmienia, niczego nie rejestruje i nie przesuwa pola *Zaktualizowano*, bo pętla
synchronizacji wysyła dane ponownie. Zamówienie, którego wywołujący nie widzi, jest odrzucane z
`404 ORDER_NOT_FOUND`, a błędny klucz systemu, stan, numer lub komunikat z `400 VALIDATION_FAILED`,
zanim cokolwiek zostanie zapisane.

Wpis w dzienniku audytu nazywa zmianę, a nie ją cytuje: klucz systemu i stan przed zmianą i po niej
oraz `changedFields`, posortowane nazwy tego, co się zmieniło spośród `system`, `reference`, `state`
i `message`. Numer i komunikat zostają na zamówieniu, gdzie pokazuje je sekcja *Systemy
zewnętrzne*; odczytuj je przez port, nie z dziennika audytu. Wpisy zapisane przed 0.116.0 zachowują
wartości, z którymi zostały zapisane.

Wpis przeżywa swojego autora: odinstalowanie modułu, który go zapisał, zostawia wpis na zamówieniu
jako historię. Migracja `20261110T143322_orders_order_external_references.ts` tworzy pustą tabelę
(`order_external_references`, unikalną dla pary zamówienie i system).

## Zapisy po stronie serwera {#server-side-writes}

Inny moduł, moduł nakładkowy lub worker integracji (ERP, system magazynowy, łącznik płatności lub
przewoźnika) zmienia zamówienie przez **`orderCommandPort`**, port zapisu agregatu zamówienia,
zadeklarowany jako `OrderCommandPort` w `@endora-commerce/contracts`. Nigdy nie zapisuje sam tabel
tego modułu. Rozwiązuj go przy każdym użyciu przez
`lazyPort<OrderCommandPort>(ctx, 'orderCommandPort')`, z `orders` w `dependencies` manifestu
modułu wywołującego.

| Metoda | Akcja audytu | Co w panelu administracyjnym robi to samo |
| --- | --- | --- |
| `applyStatus(id, { to, reason? }, options?)` | `order.status_transition` | `POST /api/v1/admin/orders/:id/status` |
| `applyPaymentStatus(id, { to }, options?)` | `order.payment_status_transition` | `POST /api/v1/admin/orders/:id/payment-status` |
| `setCustomFieldValues(id, merge, options?)` | `order.custom_fields.update` | `PATCH /api/v1/admin/orders/:id/custom-fields` |
| `addComment(id, { body, isCustomerVisible, notifyCustomer }, options?)` | `order.comment.add` | `POST /api/v1/admin/orders/:id/comments` |
| `setExternalReference(id, system, value, options?)` | `order.external_reference.set` | — (zob. *Numery z systemów zewnętrznych*) |
| `place(customer, request, options?)` | `order.place` (`order.place_on_behalf` dla administratora, niżej) | `POST /api/v1/orders`, kasa kupującego |

`previewTotal(customer, basket, request, options?)` niczego nie zapisuje: podaje kwotę brutto, jaką
`place` naliczyłoby za zamówienie z koszyka `basket`, który nie musi być zapisany
(`CartWritePort.previewItem`).

**Jedna ścieżka zapisu.** Każda metoda uruchamia tę samą komendę co punkt końcowy panelu, więc oba
nie mogą zapisać inaczej: jeden wpis audytu o tym samym stanie, te same działania następcze i te
same ogłoszenia. Zmiana statusu jest sprawdzana względem skonfigurowanego grafu, uruchamia
strażników przed przejściem, w tej samej transakcji zapisuje zwolnienie stanów magazynowych
i limitu kredytowego, które należą się po anulowaniu, próbuje je wykonać po zatwierdzeniu,
a następnie emituje zdarzenia `order.status.*`. Komentarz widoczny dla klienta, który ma go
powiadomić, wysyła klientowi e-mail po zatwierdzeniu, tak jak z panelu; komentarz ma autora tylko
wtedy, gdy aktorem jest administrator. Dane wejściowe to treści żądań punktów końcowych,
sprawdzane z tymi samymi limitami, a odmowy to błędy punktów końcowych z ich kodami
(`422 VALIDATION_FAILED` dla danych spoza limitów, `404 ORDER_NOT_FOUND`,
`409 ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED`, `409 ORDER_COMMENTS_CLOSED`).
`setExternalReference` zachowuje `400 VALIDATION_FAILED`, którym zawsze odpowiadał na błędną
wartość.

**Składanie zamówienia za klienta.** `place({ customerAccountId, organizationId }, request, options?)`
składa zamówienie z koszyka tego klienta — jego aktywnego koszyka w kanale zamówienia albo koszyka
roboczego wskazanego w `options.workingBasketId` — dokładnie tak jak kasa kupującego: jedna
transakcja z tą samą alokacją stanów, rezerwacją kredytu, wykorzystaniem promocji i wierszem
płatności, te same zaczepy komendy `order.place`, a potem `order.created.v1`
i e-mail z potwierdzeniem. `request` to treść żądania kasy. `request.salesChannelId` to kanał, który
już ustaliłeś dla klienta; bez niego zamówienie trafia do domyślnego kanału systemu. Zwracany rekord
zawiera `nextAction` (dokąd skierować kupującego, by zapłacił) i `payer`.

- **Płatnik.** Wskaż go w `request.payerOrganizationId`, a jako `billingAddressId` podaj jeden
  z adresów rozliczeniowych płatnika. Sprawdzają go reguły modułu `related_payers` w trakcie
  składania zamówienia, dokładnie jak w kasie, i nigdy nie są pomijane: płatnik, z którego kupujący
  nie może skorzystać, jest odrzucany z `422 RELATED_PAYER_NOT_USABLE` (adres, który nie należy do
  płatnika, z `403 ADDRESS_NOT_OWNED`), a przy wyłączonym `related_payers` żądanie wskazujące
  płatnika jest odrzucane z `503 MODULE_DISABLED`. Płatnik razem z nadpisaniem nazwy firmy lub NIP
  do faktury jest odrzucany z `422 VALIDATION_FAILED`. W żadnym z tych przypadków nic nie zostaje
  zapisane.
- **Wpis audytu i `origin`** zależą od tego, kto działa, nigdy od tej metody ani Twojego `source`.
  Wpis zawiera aktora z otoczenia, a Twój `source` w polu `callerSource`. Gdy kontekst klienta wskazuje administratora
  w `impersonatorAdminUserId`, zamówienie jest nim oznaczone, a wpis to `order.place_on_behalf`
  (`origin` równe `on_behalf`). W przeciwnym razie wpis to `order.place`: `origin` równe
  `storefront`, gdy wywołujesz w imieniu własnego aktora `customer` kupującego, i `integration` przy
  każdym innym, na przykład aktorze `system` workera (`withSystemScope`).
- **Administrator działający we własnym imieniu dostaje odmowę** `403 FORBIDDEN`, tak samo jak
  zadanie działające w jego imieniu (`withSystemScopeActingFor`). Metoda składa zamówienie ze
  wszystkiego, co jest w koszyku, i nie sprawdza pozycji względem
  widoczności produktów (`product_visibility_rules`) administratora. Administrator zamawia więc
  za klienta przez `POST /api/v1/admin/orders`, które to sprawdza, albo wciela się w klienta. Reguła
  obowiązuje także przy wyłączonym `product_visibility_rules`, a `impersonatorAdminUserId`
  w kontekście klienta jej nie znosi.
- **Odmowa nie zostawia koszyka roboczego.** Cokolwiek odrzuci wywołanie — to, kto woła, błędny `source` albo
  żądanie spoza schematu kasy (`422 VALIDATION_FAILED`) albo samo składanie zamówienia — koszyk
  roboczy wskazany w `options.workingBasketId` zostaje usunięty.
- **Uprawnienia nie są sprawdzane**, a kontekst klienta jest przyjmowany tak, jak go podajesz: Twój
  kod ręczy, że konto klienta należy do tej organizacji i może w jej imieniu zamawiać.
- **Kupon, który już nie obowiązuje**, sprawia, że zamówienie z własnego koszyka klienta jest odrzucane
  z `409 ORDER_COUPON_REMOVED` (zobacz [Kupon, który już nie obowiązuje](#a-coupon-that-no-longer-counts)).
  Odczytaj `details.total` i wywołaj `place` ponownie, aby zamówić w tej kwocie.
- `options` przyjmuje `language` (język, w którym odmowa nazywa produkt), `languageTag` (język
  żądania ze sklepu, zapisywany jako [język zamówienia](#order-language)) i `workingBasketId` obok
  opcji opisanych niżej.

`orderPlacementPort.placeOrder` jest przestarzałe od 0.114.0 i wywołuje `place`; przejdź na
`orderCommandPort.place(ctx, request, options)` (zob. uwagi o aktualizacji do 0.114.0).

**Zmiana statusu zwraca wynik zamiast zgłaszać błąd.** `applyStatus` zwraca
`{ applied: true, from, to }` albo `{ applied: false, reason, from, detail }`, gdzie `reason` to
`not_found`, `unknown_status`, `not_permitted` (brak krawędzi albo status końcowy) lub `vetoed`
(odmówił strażnik przed przejściem), albo `{ applied: false, reason: 'already_there', from }`.
Polegają na tym wywołujący, którzy odpowiadają dostawcy płatności lub przewoźnikowi: zgłoszona
odmowa stałaby się odpowiedzią z błędem, którą dostawca ponawia bez końca. Z tego samego powodu
`to` może być dowolnym niepustym kodem, nie tylko takim, który dopuszcza wzorzec punktu końcowego
panelu: skonfigurowany status metody płatności lub dostawy może być zapisany inaczej, a kod, którego
nie ma żaden status, daje `unknown_status`. Odmowa niczego nie zapisuje ani nie rejestruje, tak
samo `already_there`. Przekazany `reason` trafia do zdarzeń
i nigdy do wpisu audytu.

**Kto to zapisał.** Aktor jest aktorem z otoczenia, nigdy parametrem: administrator w żądaniu
panelu albo w `withSystemScopeActingFor`; aktor **systemowy** w `withSystemScope` w workerze. Bez
żadnego kontekstu dzierżawcy zapis jest odrzucany, zanim cokolwiek zostanie zapisane. Port nie
sprawdza uprawnień — to wywołujący pilnuje dostępu — więc nigdy nie rozwiązuj go dla trasy
dostępnej dla klienta: własne anulowanie i komentarze kupującego nie należą do tego portu.

**Wywołuj go po zatwierdzeniu własnej transakcji**, nigdy w jej trakcie: każde wywołanie otwiera
własną transakcję, a otwarta wewnątrz Twojej zatwierdziłaby się niezależnie.

**Opcje** (ostatni parametr każdej metody):

- `source` — kod złożony z małych liter, nazywający integrację (`payment`, `erp`, `erp.orders`,
  najwyżej 64 znaki), zapisywany w polu `callerSource` wpisu audytu obok aktora. To on odróżnia dwie
  integracje, gdy obie zapisują jako system. Każda inna wartość jest odrzucana z
  `422 VALIDATION_FAILED`, zanim cokolwiek zostanie odczytane lub zapisane. `payment` i
  `shipment` nazywają też aktora w zdarzeniach zmiany statusu.
- `expectedVersion` — ignorowane: zamówienie nie ma wersji.
- `extensions` — dane dla zaczepów komend. Zaczepy obsługuje tylko składanie zamówienia (zob.
  *Akcja z zaczepami `order.place`*): w `place` klucz, który przejmuje obecny moduł zaczepu, trafia
  do jego zaczepów, a każdy inny klucz — i każdy klucz w pozostałych metodach — jest odrzucany
  z `422 COMMAND_EXTENSION_UNCLAIMED`, zanim cokolwiek zostanie zapisane.

**Celowo niedostępne:** ponowne zamówienie (buduje koszyk), skopiowanie do zapytania ofertowego
(`quoteRequestCommandPort`), zbiorcza zmiana statusu (wywołaj `applyStatus` dla każdego
zamówienia), konfiguracja statusów i przejść oraz własne anulowanie przez kupującego.

**Bez zamiennika: zapis rozliczenia.** Wywołanie zwrotne bramki płatności zmienia status płatności
w transakcji modułu `payments`, razem z wierszem płatności, przez `orderPaymentStatusApplyPort`
(`@endora-commerce/mod-orders/ports`). Ten port zostaje: `applyPaymentStatus` to zmiana operatora,
oceniana według ruchów dozwolonych operatorowi i audytowana, i otwiera własną transakcję.

`orderPaymentStatusLockPort`, obok niego, odpowiada, czy zamówienie ma zapisaną wpłatę, i blokuje
wiersz zamówienia do końca transakcji wywołującego. Pyta go `returns`, gdy kończy zwrot, który niczego
nie wypłaca.

Modułu `orders` nie można wyłączyć, więc port jest zawsze dostępny.

## Akcja z zaczepami `order.place` {#order-place-hookable-action}

Złożenie zamówienia jest jedną komendą bez względu na to, którędy przychodzi, a inny moduł — moduł
nakładki, konektor ERP — może wziąć w nim udział przez zaczep komendy zarejestrowany na
**`ORDER_HOOKABLE_ACTIONS.place`** z `@endora-commerce/contracts`, z `orders` wśród `dependencies`
modułu zaczepu:

```ts
import { ORDER_HOOKABLE_ACTIONS } from '@endora-commerce/contracts';

ctx.commandHooks([
  {
    id: 'credit-check',
    on: ORDER_HOOKABLE_ACTIONS.place,
    phase: 'beforeCommit',
    handler: async (hook) => {
      // hook.data: { origin, orderId, organizationId, salesChannelId, currency, appliedPromotions }
    },
  },
]);
```

**Jedna akcja z zaczepami, trzy akcje audytu.** Złożenie zamówienia zapisuje wpis ścieżki, którą
przyszło, a każda ścieżka działa jako akcja z zaczepami `order.place`; pole `origin` w danych zaczepu
mówi, która to była ścieżka. O wartości `origin` decyduje **to, kto działa**, nigdy punkt wejścia ani
`source` podany przez wywołującego — najpierw klucz API, którym złożono zamówienie, potem
administrator wcielony w kupującego, potem aktor żądania lub zadania:

| Kto działa | `origin` | Akcja audytu |
| --- | --- | --- |
| Integracja z kluczem API — `POST /api/v1/external/orders` | `api_key` | `order.place_via_api_key` |
| Administrator w imieniu klienta — tworzenie w panelu albo sesja kupującego, w którą administrator się wcielił | `on_behalf` | `order.place_on_behalf` |
| Kupujący we własnym imieniu — kasa, zakup jednym kliknięciem, ponowne zamówienie | `storefront` | `order.place` |
| Każdy inny — aktor `system`: worker, wywołanie innego modułu przez `orderCommandPort` | `integration` | `order.place` |

Wpis `integration` odróżnia się od wpisu kupującego aktorem: jest nim system, nigdy klient.

Zamówienie złożone przez `orderCommandPort.place` (zob. *Zapisy po stronie serwera*) przychodzi
jako `on_behalf` / `order.place_on_behalf`, gdy jego kontekst klienta wskazuje administratora; w
przeciwnym razie jako `storefront` / `order.place` w imieniu własnego aktora kupującego, a jako
`integration` / `order.place` z workera albo od każdego innego wywołującego, gdy nie działa żaden
kupujący.

Mogą dojść kolejne wartości `origin`. Zaczep nie może zakładać, że ta lista jest pełna: wartość,
której nie zna, traktuje jak `integration` — zamówienie złożone przez kod platformy. Typ ma znacznik
`@extensible unknown values: treat it as integration.`, więc nowa wartość jest dodaniem, a nie
zmianą łamiącą kontrakt (`specs/conventions/contract-surface.md`, orzeczenie D-302).

**`beforeCommit` działa w transakcji składania zamówienia, na końcu.** Do tej chwili zapisane są już
zamówienie i jego pozycje, alokacja stanów, rezerwacja kredytu, wiersze wykorzystania promocji,
wiersz płatności i zamknięcie koszyka. Zaczep, który rzuci `CommandHookRefusal`
(dowolny `HttpError`), odrzuca złożenie zamówienia: wszystko zostaje wycofane, łącznie z wierszami
wykorzystania promocji, kupujący dostaje status, kod i szczegóły zaczepu, a koszyk zostaje taki, jaki
był (koszyk roboczy tworzenia w panelu albo przyjęcia przez API jest usuwany, jak przy każdym
odrzuconym zamówieniu). Dane, trzymane w pamięci i nigdy nie zapisywane:

| Pole | |
| --- | --- |
| `origin` | `storefront`, `on_behalf`, `api_key` albo `integration` |
| `orderId` | Identyfikator nowego zamówienia |
| `organizationId` | Organizacja, dla której złożono zamówienie |
| `salesChannelId` | Kanał, w którym złożono zamówienie |
| `currency` | Kod ISO-4217 waluty zamówienia |
| `appliedPromotions` | `{ promotionId, couponId }[]` w kolejności zastosowania; `couponId` to `null` dla promocji automatycznej |

**`afterCommit` jest dostarczany przez transakcyjną skrzynkę nadawczą (outbox)**, po zatwierdzeniu
zamówienia, w kontekście przypiętym do organizacji zamówienia. Wiersz zawiera tylko identyfikatory i
kody — bez kwot i bez niczego o kupującym: `origin`, `orderId`, `organizationId`, `salesChannelId`,
`promotionIds` i `couponIds`. Obie tablice są wyrównane indeksami: mają równą długość, są w
kolejności zastosowania, a `couponIds[i]` to kupon, który zastosował `promotionIds[i]` (`null` dla
promocji automatycznej). Obsługa, która potrzebuje więcej, odczytuje zamówienie przez
`orderReadPort`.

To, co następuje po zatwierdzeniu, się nie zmienia i działa bez względu na to, czy zarejestrowano
zaczep: `order.created.v1` i po jednym `promotion.used.v1` na każdą zastosowaną promocję są emitowane
po zatwierdzeniu transakcji, a e-mail z potwierdzeniem jest wysyłany (w miarę możliwości).

## Punkty rozszerzenia

- **Adaptery płatności** — zobacz moduł `payment_methods`. `placeOrder` rozpoczyna płatność przez
  `PaymentAdapterRegistry`; nowe metody rejestrują adapter zamiast zmieniać usługę zamówień.
- **Zakres dostępu** — `order-access-service.ts` to jedyne miejsce egzekwujące zakres zamówień
  kupującego (własne albo całej organizacji z `orders.view_organization`, o które pyta
  `organizationPermissionPort`); przechodzą przez nie lista, szczegóły, ponowienie zamówienia,
  utworzenie zapytania ofertowego, `OrderReadPort.findByIdForCustomer` i
  `OrderReadPort.listPurchasesOfProductForCustomer`. Moduły `invoices` i `returns` korzystają z niego
  przez ten port. `listPurchasesOfProductForCustomer` zwraca zamówienia jednego produktu, które
  klient może odczytać — nieanulowane, ze statusem płatności `paid` lub `deferred`, złożone nie później
  niż w podanym momencie, od najnowszych, najwyżej 20 — każde z jego pozycjami tego produktu, łącznie
  z pozycjami wariantów. Z opcją `includeRefunded` zwraca też zamówienia zrefundowane w całości,
  oznaczone jako `refunded`.
- **Panele na ekranie zamówienia** — strefa panelu administracyjnego `order.detail.after` jest
  osadzona raz, na końcu ekranu zamówienia, pod jego zakładkami, i przekazuje wkładowi
  `{ orderId }`. Moduł dodaje panel, deklarując `zoneComponent('order.detail.after', …)` we
  własnych wkładach do panelu administracyjnego; ten moduł nie wymienia żadnego z nich. Gdy nikt
  nic nie wnosi — nie ma takiego modułu, moduł jest wyłączony albo osoba nie ma uprawnienia
  wymaganego przez panel — strefa nie renderuje niczego, a ekran jest dokładnie taki jak bez niej.
- **Panel boczny ekranu zamówienia** — strefa panelu administracyjnego `order.detail.sidebar` jest
  osadzona raz, w karcie panelu bocznego obok zakładek, i przekazuje wkładowi ten sam
  `{ orderId }`. Każdy wkład jest sekcją tej jednej karty. Panel boczny jest rysowany tylko wtedy,
  gdy coś go wypełnia, więc gdy nikt nic nie wnosi, ekran ma jedną kolumnę — dokładnie taki jak bez
  strefy. Moduły Zwroty, CRM, Projekty i Zadania wnoszą tu zwroty zamówienia, powiązaną szansę,
  projekt i zadania; wkłady do
  `order.detail.after` działają bez zmian.
- **Karty ekranu zamówienia** — inne moduły mogą dodawać karty do ekranu zamówienia przez
  strefę zakładek rekordu `order.detail.tabs`, która przekazuje wkładowi ten sam `{ orderId }`.
  Dodane karty pojawiają się po **Komentarzach**, otwarta karta jest częścią adresu
  (`?tab=`), a każdy zapis dodanej karty działa od razu: ekran zamówienia nie ma przycisku
  Zapisz. Ten moduł nie wymienia żadnego wkładu. Jak to zrobić, wyjaśnia przewodnik *Zakładki rekordów w panelu* w części Architektura tej dokumentacji.

## Wyszukiwanie globalne

Wyszukiwanie globalne w panelu administracyjnym (paleta poleceń, ⌘K / Ctrl+K) znajduje zamówienia. Ten moduł udostępnia poniższe pola; to, które z nich są używane, wybiera się na ekranie konfiguracji wyszukiwania globalnego.

| Pole | Przeszukiwane domyślnie |
| --- | --- |
| Numer zamówienia | tak |
| Nazwa organizacji | tak |
| Imię i nazwisko lub e-mail klienta | tak |
| Nazwa firmy do faktury | nie |
| NIP do faktury | nie |

Wynik pokazuje numer zamówienia, organizację, datę złożenia, wartość i status, a jego wybranie otwiera zamówienie. Dokładnie pasujący numer zamówienia jest pokazywany jako pierwszy. Zamówienia pojawiają się dla roli z uprawnieniem `orders:read`, a przedstawiciel handlowy widzi tylko zamówienia przypisanych mu organizacji — te same, które pokazuje mu lista zamówień.

## Po scaleniu organizacji {#when-organizations-are-merged}

Zamówienia złożone lub opłacone przez duplikat, wraz z odwołaniami zewnętrznymi, przechodzą do
organizacji, która zostaje. Scalania nie można rozpocząć, dopóki trwa składanie zamówienia albo
płatność bramką duplikatu: jest odrzucane jako chwilowo niedostępne i można je ponowić. Zobacz
*Scalanie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
