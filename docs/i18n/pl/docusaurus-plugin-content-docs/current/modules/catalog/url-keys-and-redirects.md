---
title: Klucze URL i przekierowania
---

# Klucze URL i przekierowania

Klucze URL mają zarówno produkty, jak i kategorie: to ostatni segment ich adresu w sklepie, ustawiany
raz dla wszystkich miejsc, a w razie potrzeby inaczej dla kanału sprzedaży i języka. Ta strona
opisuje najpierw produkty, a potem kategorie, które korzystają z tego samego modelu kluczy, ale mają
własne reguły unikalności i przekierowań.

Adres produktu w sklepie to `/p/<klucz>`. Klucz podlega zakresom produktu — globalnemu, kanału i
kanału × języka:

- **klucz globalny** — `slug` produktu; obowiązuje wszędzie tam, gdzie produkt nie ma własnego
  klucza;
- **klucz kanału** — jeden na kanał sprzedaży, we wszystkich językach, które kanał oferuje;
- **klucz kanału × języka** — jeden na kanał i język, zastępuje tam klucz kanału.

Nie ma klucza samego języka. **Klucz obowiązujący** w danym kanale sprzedaży i języku to klucz
kanału × języka, w przeciwnym razie klucz kanału, a w ostatniej kolejności klucz globalny. Każdy
adres produktu generowany przez platformę — kanoniczny adres i linki do wersji językowych w sklepie,
mapa witryny, cel przekierowania, adres podglądu w panelu administracyjnym — używa klucza
obowiązującego, z prefiksem ścieżki danego języka.

Tekst klucza należy do **najwyżej jednego produktu w kanale sprzedaży**, we wszystkich językach
kanału; ten sam produkt może go używać w kilku językach. Klucz globalny nie pokrywa się z żadnym
kluczem globalnym, kluczem kanału, kluczem kanału × języka ani przekierowaniem innego produktu.
Zmiana klucza zachowuje poprzedni jako stałe przekierowanie w tym kanale i języku, prosto do
produktu; przekierowania są przechowywane, dopóki operator ich nie usunie. Przekierowania działają,
gdy moduł `seo` jest włączony; przy wyłączonym `seo` stary klucz odpowiada „nie znaleziono”, a po
ponownym włączeniu `seo` przekierowania wracają.

Klucz globalny, który zastąpił klucz kanału, jest w tym kanale dawnym adresem, więc także prowadzi do
produktu tylko przy włączonym `seo`. Inaczej jest z kluczem zastąpionym tylko w jednym języku: dopóki
używa go inny język kanału, prowadzi on tymczasowym przekierowaniem do adresu produktu w języku
żądania, niezależnie od tego, czy `seo` jest włączony.

Gdy każdy język kanału ma już własny klucz, pod kluczem kanału nie otwiera się żadna strona. Tak jak
zastąpiony klucz globalny staje się on wtedy dawnym adresem i przy włączonym `seo` prowadzi do
produktu w każdym języku kanału, bez względu na to, czy języki zmieniono razem, czy po kolei. Sam
klucz kanału nadal należy do produktu, więc nie może go użyć inny produkt w tym kanale.

Reguła *Przekierowań URL* (`url_redirects`) na starym adresie produktu
odpowiada przed własnym przekierowaniem produktu, bo sklep stosuje te reguły przed jakąkolwiek
stroną. Lista reguł pokazuje przekierowania produktów tylko do odczytu, jako *Utrzymywane przez
produkty i blog*. Oba mechanizmy włącza się osobno: wyłączenie `seo` nie zatrzymuje reguł
Przekierowań URL, a wyłączenie Przekierowań URL nie zatrzymuje przekierowań produktów.

## Zarządzanie kluczami

W edytorze produktu klucz URL jest jednym polem w zakresie edytora, tak jak nazwa: w zakresie
globalnym to klucz globalny, w kanale albo w kanale i języku pole pokazuje „Użyj wartości z
*zakresu nadrzędnego*” albo zawiera własny klucz. Zapisuje się go razem z resztą zakresu przez
`PUT …/products/:id/scoped-values` (`urlKey`). Gdy moduł `seo` jest włączony, edytor wymienia też
przekierowania zachowane przez stare klucze — w kanale i języku edytora, we wszystkich językach
kanału albo wszystkie w zakresie globalnym.

Dla klientów API `GET /api/v1/admin/catalog/products/:id/url-keys` (`catalog:read`) zwraca wszystkie
klucze, klucz obowiązujący i adres w każdym kanale i języku oraz przekierowania; `PUT` na tej samej
ścieżce (`catalog:write`) zapisuje klucze:

```json
{
  "globalKey": "cordless-drill",
  "channelKeys": [
    { "channelId": "<retail-uuid>", "key": "wiertarka" },
    { "channelId": "<retail-uuid>", "languageCode": "en-US", "key": { "inherit": true } }
  ]
}
```

Wpis bez `languageCode` (albo z `null`) to klucz kanału; wpis z językiem to klucz kanału × języka.
Pominięta lista lub klucz pozostają bez zmian; `{ "inherit": true }` usuwa klucz w danym zakresie,
więc znowu obowiązuje tam klucz dziedziczony. `null` jest odrzucane: klucz URL jest wymagany. Klucz
składa się z małych liter, cyfr i łączników i ma najwyżej 160 znaków. Klucz dla języka, którego kanał
nie oferuje, albo dla kanału, który nie istnieje, jest odrzucany z kodem `422 SCOPE_INVALID`. Klucz
można ustawić w kanale, w którym produktu nie ma: zanim zostanie tam dodany albo po usunięciu go
stamtąd. Edytor oznacza taki klucz jako **Nie obowiązuje już**, klucz pozostaje tam zarezerwowany dla
produktu i można go usunąć.

- **Klucz, który ma inny produkt** w tym kanale, w dowolnym z jego języków, jest odrzucany z kodem
  `409 URL_KEY_TAKEN`; każdy wpis `details.conflicts` wskazuje klucz, jego kanał i język, a produkt,
  który go ma (`heldByProductId`, `heldByProductName`), tylko wtedy, gdy wywołujący może go widzieć.
  Oba pola posiadacza są opcjonalne: administrator z ograniczoną widocznością produktów nie dostaje
  posiadacza, który jest przed nim ukryty. Klucz globalny usuniętego produktu pozostaje zajęty; jego
  klucze kanałów i kanałów × języków są zwalniane.
- **Klucz, który jest przekierowaniem innego produktu**, daje odpowiedź
  `409 URL_KEY_REDIRECT_TAKEOVER_REQUIRED` wskazującą produkt, który straciłby to przekierowanie
  (`details.takeovers`; `losingProductId` i `losingProductName` także są opcjonalne). Ponowne
  wysłanie tego samego żądania z kluczem w `confirmTakeover` przejmuje go. Może to zrobić tylko
  operator; integracja nigdy nie przejmuje przekierowania. Dla administratora, który nie może widzieć
  produktu mającego to przekierowanie, klucz jest po prostu zajęty: `409 URL_KEY_TAKEN` bez
  posiadacza, bez propozycji przejęcia.
- **Zmieniony klucz zostaje przekierowaniem** w każdym kanale i języku, w którym obowiązywał,
  wskazującym produkt, a nie klucz, więc przekierowania nigdy nie tworzą łańcuchów. Na produkt i
  kanał przechowywanych jest najwyżej 50; najstarsze jest usuwane i wymienione we wpisie dziennika
  zdarzeń. Przekierowanie istnieje, dopóki operator go nie usunie:
  `DELETE /api/v1/admin/catalog/products/:id/url-redirects/:redirectId` (`catalog:write`).
  Klucz ustawiony w kanale, w którym produktu nie ma, też zostawia przekierowanie po zmianie lub
  usunięciu, więc może ono istnieć dla adresu, którego nikt nie opublikował; usuń je, aby zwolnić klucz.
  Usunięcie produktu usuwa jego przekierowania. Gdy `seo` jest wyłączony, odpowiedź pomija
  `redirects`, ale wiersze pozostają i nadal rezerwują swoje klucze.

`PUT` to jedno polecenie zapisywane w dzienniku zdarzeń, `product.url_keys.update`; wysłanie
zapisanego stanu sprzed zmiany tą samą ścieżką przywraca klucze. Usunięcie przekierowania to
`product.url_redirect.delete`. Oba ogłaszają `product.updated.v1` z `changedFields: ["urlKeys"]`.
`PUT`, który niczego nie zmienia, nie tworzy wpisu w dzienniku i nie zmienia wersji produktu. Klucz
globalny nowego lub zduplikowanego produktu jest wybierany tak, aby nie pokrywał się z żadnym
kluczem ani przekierowaniem istniejących produktów.

## W sklepie

`GET /api/v1/catalog/products/resolve/:key` rozpoznaje klucz w kanale sprzedaży i języku żądania:

- klucz obowiązujący produktu w tym miejscu daje odpowiedź `{ kind: "product", productId, key }`;
- przy włączonym `seo` dawny klucz produktu w tym miejscu, na przykład klucz globalny zastąpiony
  kluczem kanału, daje odpowiedź `{ kind: "redirect", key, languageCode, path, permanent: true }`,
  gdzie `path` to adres produktu, pod który należy przekierować;
- klucz produktu w innym języku kanału daje tę samą odpowiedź, niezależnie od tego, czy `seo` jest
  włączony, z `permanent: false`: klucz
  używany dziś w innym języku jutro może należeć do innego produktu;
- klucz żadnego produktu w tym miejscu i produkt, który nie jest tam dostępny dla wywołującego, dają
  tę samą odpowiedź `404 PRODUCT_NOT_FOUND`; produkt zarchiwizowany daje `410 PRODUCT_ARCHIVED`.

Niektóre adresy produktów są najpierw przekierowywane do języka. W kanale sprzedaży, którego język
domyślny ma prefiks ścieżki, adres bez prefiksu — taki jak adres `x-default` `/p/<klucz>` — prowadzi
do języka wybranego na podstawie ciasteczka języka odwiedzającego albo nagłówka `Accept-Language`. W
kanale, którego język domyślny prefiksu nie ma, `/pl/p/<klucz>` z prefiksem tego języka prowadzi do
`/p/<klucz>`. Tak samo przekierowywane są adres z `?lang=`, prefiks wielkimi literami i prefiks
wspólny dla kilku języków kanału. Przed każdym takim przekierowaniem sklep referencyjny pyta o klucz
w języku, do którego ono prowadzi: gdy odpowiedzią jest przekierowanie z `permanent: true`,
odwiedzający trafia od razu na adres produktu w tym języku jednym przekierowaniem **308**, a nie
najpierw do języka, a potem do produktu. Ta odpowiedź nigdy nie jest przechowywana we współdzielonej
pamięci podręcznej. Każda inna odpowiedź, albo brak odpowiedzi w ciągu pół sekundy, pozostawia
przekierowanie do języka bez zmian. O adres, który nie wymaga przekierowania do języka, sklep w ten
sposób nie pyta.

Sklep pamięta przez minutę, że klucz nie ma takiego przekierowania dla anonimowych odwiedzających,
więc klucz zmieniony w tym czasie prowadzi do jej końca przez dwa przekierowania. Po trzech błędach z
rzędu nie pyta przez pięć sekund. Gdy `seo` jest wyłączony, dawny klucz jest więc przekierowywany do języka, gdzie nie zostaje znaleziony.

Kategorie, wyniki wyszukiwania i strona główna prowadzą pod nowy adres produktu zaraz po zmianie
klucza. Podczas importu, który zmienia wiele kluczy, sklep odczytuje te listy ponownie najwyżej raz
na 30 sekund i jeszcze raz po zakończeniu importu. Wymaga to ustawień `STOREFRONT_BASE_URL` i
`REVALIDATE_SECRET` w każdym procesie backendu, który zapisuje produkty. Bez nich lista zachowuje
dawny adres przez minutę, a pierwszy odwiedzający po tym czasie nadal może go dostać.

`GET /api/v1/catalog/products/:idOrSlug` przyjmuje identyfikator, bieżący klucz w kanale i języku
żądania albo klucz globalny produktu — nigdy przekierowanie. Szczegóły produktu zawierają
`paths: { canonical, alternates, xDefault }`: adres strony w kanale i języku żądania, po jednym
adresie dla każdego języka kanału, w którym produkt jest dostępny dla anonimowych odwiedzających,
oraz adres bez prefiksu języka dla `hreflang="x-default"`. `xDefault` ma wartość `null`, gdy produkt
nie jest dostępny dla anonimowych odwiedzających w domyślnym języku kanału, bo pod tym adresem
odpowiedź brzmi „nie znaleziono”; nie wpisuj wtedy linku `x-default`. Mapa witryny pomija go w tym
samym przypadku. `slug` na
liście produktów, w szczegółach produktu, w produktach składowych zestawu grupowego i pakietu oraz w
kafelkach powiązanych produktów to klucz obowiązujący w kanale i języku żądania.

### Bloki zachowują produkt {#blocks-keep-the-product}

Strony Page Buildera i szablony e-maili zapisują produkt jego kluczem globalnym. Gdy ten klucz się
zmienia — w edytorze, przez API, w imporcie albo przez integrację — katalog zapisuje poprzedni w tej
samej transakcji, niezależnie od tego, czy `seo` jest włączone. Bloki produktów i pola wyboru
produktu w edytorach nadal znajdują po nim produkt.

- Wcześniejszy klucz sam w sobie **nie jest adresem**: to, co odpowiada `/p/<wcześniejszy klucz>`,
  opisano wyżej i się nie zmienia.
- Klucz, który produkt ma obecnie, zawsze ma pierwszeństwo. Gdy wcześniejszy klucz przejmie inny
  produkt albo produkt wróci do własnego, zapis znika, a klucz oznacza produkt, który go ma.
- Usunięcie produktu usuwa jego wcześniejsze klucze; blok, który wskazuje jeden z nich, pokazuje wtedy
  to samo, co przy brakującym produkcie.
- Zapisywany jest tylko klucz globalny. Bloki nigdy nie przechowują klucza kanału ani klucza kanału
  i języka.
- Zmiany sprzed aktualizacji do wersji 0.118.0 są objęte tam, gdzie zapisał je dziennik audytu; zob.
  [Klucze zmienione przed aktualizacją](#keys-changed-before-the-upgrade).

Dla klucza zapisanego w dokumencie `GET /api/v1/catalog/products/:idOrSlug?formerSlug=accept` znajduje
produkt także po wcześniejszym kluczu, jeśli żaden produkt nie ma go teraz. Odpowiedzią jest produkt w
obecnym stanie albo ta sama odmowa, co po obecnym kluczu: `404` dla produktu, którego wywołujący nie może
zobaczyć, `410` dla zarchiwizowanego.
Jedyną wartością jest `accept`; bez parametru odczyt odpowiada jak dotąd.
`GET /api/v1/admin/catalog/products?slugs=a,b` zwraca dokładnie produkty wskazane przez najwyżej 50
zapisanych kluczy, po kluczu obecnym lub wcześniejszym; wiersz produktu, który ma wcześniejsze klucze,
podaje je wtedy w `formerSlugs`.

### Klucze zmienione przed aktualizacją {#keys-changed-before-the-upgrade}

Aktualizacja do wersji 0.118.0 jednorazowo uzupełnia zapisy produktów i kategorii z dziennika audytu,
który przechowuje klucz globalny sprzed i po zmianie wykonanej w edytorze, przez API lub przez
integrację, a dla produktów także w imporcie. Jeśli jeden klucz miało kolejno kilka produktów albo
kilka kategorii, liczy się ostatni z nich. Aktualizacja wypisuje, ile kluczy przejęła dla każdego z
tych dwóch rodzajów. Nie może poznać:

- kluczy kategorii zmienionych **plikiem kategorii**: dziennik audytu ma tylko liczbę jego wierszy;
- zmian, których wpisy usunięto z dziennika audytu.

W Page Builderze pole takiego bloku pokazuje sam stary klucz zamiast nazwy. Wybierz tam produkt lub
kategorię ponownie. Jeśli ten sam stary klucz wskazuje wiele bloków i nic innego go nie ma, ustaw go z
powrotem jako klucz globalny, zapisz, a potem ustaw znowu nowy klucz. Druga zmiana zapisuje stary klucz
i wszystkie te bloki znajdują produkt lub kategorię.

## Dodawanie produktu do kanału sprzedaży {#adding-a-product-to-a-channel}

W kanale sprzedaży jeden klucz URL ma jeden produkt. Produkt, którego klucz ma tam inny produkt albo
jest tam dawnym adresem innego produktu, nie zostaje dodany. Klucz zapisany dla języka, którego kanał
już nie oferuje, nie liczy się, bo żadna strona pod nim nie odpowiada. Klucz dla całego kanału liczy
się także wtedy, gdy każdy język ma własny klucz.

- **Na karcie Kanały w edytorze produktu** odmowa wskazuje kanał, klucz, jego języki i drugi produkt
  oraz pokazuje pole: wpisz klucz tego produktu w tym kanale i wybierz **Ustaw klucz i dodaj**. Dawny
  adres można zamiast tego przejąć. API odpowiada `409 URL_KEY_TAKEN` z `details.code` równym
  `joins_channel`, `joins_channel_former` albo `joins_channel_hidden`, gdy wywołujący nie może widzieć
  drugiego produktu.
- **Edycja masowa** dodaje pozostałe produkty i wymienia każdy pominięty (`url_key_taken`) razem z
  kanałem, kluczem i drugim produktem. Jego własne pola i kanały, do których trafił, są zapisane. Nic
  więcej się dla niego nie zmienia: nie znika z żadnego kanału, a jego status w kanale zostaje.
- **Reguła witryny** dodaje pozostałe produkty i zapisuje w dzienniku serwera ostrzeżenie z liczbą
  pominiętych i kilkoma pierwszymi.
- **Usunięcie kanału albo zabranie produktu z jego ostatniego kanału** przenosi produkty do kanału
  domyślnego. Gdy ten kanał nie może przyjąć części z nich, nic nie zostaje przeniesione: odpowiedź je
  wymienia, a ekran ma dla każdego takie samo pole. `details.code` ma wtedy wartość
  `moves_to_default`, `moves_to_default_former` albo `moves_to_default_hidden`.

Dodawanie produktów do kanału i zapis kluczy URL czekają na siebie, gdy dotyczą tego samego produktu
albo tego samego klucza, oraz gdy do kanału trafia właśnie duża partia (ponad 64 produkty). Zapis,
który czekał 5 sekund, dostaje odmowę `409 PRODUCT_URL_KEYS_BUSY` i niczego nie zmienia; wyślij go
ponownie. To samo dotyczy tworzenia produktu: po odmowie nie zostaje żaden produkt.

Żaden klucz nie jest wybierany automatycznie.

## Gdy kanał zmienia języki {#when-a-channel-changes-its-languages}

- **Nowy język** jest odrzucany z kodem `409 CHANNEL_LANGUAGE_URL_KEY_CONFLICTS`, gdy produkt używałby w
  nim klucza globalnego, który w tym kanale ma inny produkt, albo gdy klucz zapisany dla tego języka
  jest tam kluczem globalnym innego produktu. `details.conflicts` wymienia pierwszych 50 takich
  produktów, komunikat pięć, a liczbę wszystkich podają oba. W pozostałych przypadkach usuwane jest
  przekierowanie, którego klucza używa nowy język: klucz otwiera w nim produkt, a w pozostałych
  prowadzi do niego przekierowaniem tymczasowym (307).
- **Przekierowanie innego produktu** nie blokuje nowego języka. Klucz, którego produkt używa w kanale,
  ma pierwszeństwo: przekierowania innych produktów pod tym kluczem są usuwane, także te zachowane z
  czasu, gdy kanał wcześniej oferował ten język.
- **Usunięty język** mógł być jedynym, który używał klucza kanału albo klucza globalnego produktu. Taki
  klucz zachowuje wtedy trwałe przekierowanie (308) w każdym z pozostałych języków.

Wpis kanału w dzienniku zdarzeń, `sales_channel.product_url_redirects.follow_languages`, zawiera liczbę
dodanych i usuniętych przekierowań, informację, ile usuniętych prowadziło do innego produktu, oraz
listę pierwszych 100 dodanych i usuniętych. Sklep uwzględnia zmianę w
ciągu około minuty.

## Dwa produkty pod jednym adresem {#two-products-at-one-address}

Kanał sprzedaży ma pod każdym adresem jedną stronę, ale mogą się w nim znaleźć dwa produkty z tym
samym kluczem: jeden ma go jako klucz kanału albo klucz kanału × języka, a drugi jako klucz globalny
i został przypisany do kanału później. Produkt jest teraz sprawdzany przy dodawaniu do
kanału, więc większość takich przypadków jest starsza niż to sprawdzenie. Strona otwiera wtedy produkt, którego klucz ustawiono dla
kanału. Drugi produkt jest nadal na listach, ale jego link otwiera niewłaściwy produkt.

To zapytanie tylko odczytuje dane i wypisuje takie przypadki:

```sql
select c.code as channel,
       k.key,
       a.sku as opens_sku,
       b.sku as hidden_sku,
       k.language_code as language_of_the_key
  from product_url_keys k
  join products a on a.id = k.product_id and a.deleted_at is null
  join sales_channels c on c.id = k.sales_channel_id
  join sales_channel_products ma on ma.product_id = a.id and ma.sales_channel_id = c.id
  join products b on b.slug = k.key and b.id <> a.id and b.deleted_at is null
  join sales_channel_products mb on mb.product_id = b.id and mb.sales_channel_id = c.id
 where exists (
         select 1
           from (select c.default_language as code
                 union
                 select * from json_array_elements_text(c.languages::json)) l
          where not exists (select 1 from product_url_keys bk
                             where bk.product_id = b.id and bk.sales_channel_id = c.id
                               and (bk.language_code is null or lower(bk.language_code) = lower(l.code)))
            and (lower(k.language_code) = lower(l.code)
                 or (k.language_code is null
                     and not exists (select 1 from product_url_keys ak
                                      where ak.product_id = a.id and ak.sales_channel_id = c.id
                                        and lower(ak.language_code) = lower(l.code)))))
 order by c.code, k.key;
```

- `opens_sku` to produkt, którego klucz ustawiono dla kanału, a `hidden_sku` to produkt, który nie ma
  tam własnej strony.
- `language_of_the_key` jest puste dla klucza kanału.

Aby naprawić taki przypadek, nadaj ukrytemu produktowi własny klucz URL w tym kanale. Żaden klucz nie
zmienia się sam.

## Błędy

| Kod | Status | Kiedy |
| --- | --- | --- |
| `URL_KEY_TAKEN` | 409 | Klucz jest kluczem innego produktu w tym kanale (w dowolnym języku), a dla klucza globalnego — gdziekolwiek; także produkt, którego z powodu klucza nie można dodać do kanału |
| `CHANNEL_LANGUAGE_URL_KEY_CONFLICTS` | 409 | Kanał sprzedaży nie może oferować nowego języka: jego produkty używałyby klucza, który ma inny produkt |
| `URL_KEY_REDIRECT_TAKEOVER_REQUIRED` | 409 | Klucz jest przekierowaniem innego produktu, a zapis nie potwierdził przejęcia |
| `PRODUCT_URL_KEYS_BUSY` | 409 | Zapis czekał 5 sekund na inny zapis tego samego produktu lub klucza albo na dodanie wielu produktów do kanału; nic nie zapisano, więc wyślij go ponownie za chwilę |
| `URL_REDIRECT_NOT_FOUND` | 404 | `:redirectId` nie jest przekierowaniem tego produktu |
| `SCOPE_INVALID` | 422 | Klucz dla kanału, który nie istnieje, albo dla języka, którego kanał nie oferuje |
| `PRODUCT_NOT_FOUND` | 404 | Rozpoznanie klucza w sklepie nie znalazło produktu dostępnego dla wywołującego |
| `PRODUCT_ARCHIVED` | 410 | Rozpoznanie klucza w sklepie znalazło produkt zarchiwizowany |

## Integracje

Co zapisuje konektor, synchronizacja z PIM albo arkusz kalkulacyjny i w jakim zakresie. Integracja
zapisuje tylko zakresy, które wskazuje: zapis wartości globalnej nigdy nie usuwa nadpisania operatora
w kanale sprzedaży ani w kanale i języku (FR-091).

Konektory zapisują przez `catalogProductCommandPort.applyScopedValues` (od 0.113.0; zastąpił on
`catalogProductScopeWritePort.applyScopes` w wersji 2, usunięty w 0.114.0): listę komórek, z
których każda ma zakres (`{}`, `{ channelId }` albo `{ channelId, languageCode }`), ścieżkę pola i
wartość w kodowaniu zapisu — brak wartości oznacza brak zmiany, `null` celowo pustą wartość, a
`{ "inherit": true }` usunięcie własnej wartości. Konektor może zapisać nazwę, opis, wartości
atrybutów, tekst alternatywny obrazu w galerii, nazwy i opisy załączników, nazwy jednostek
opakowania, status, okres publikacji i klucz URL. Każde inne pole — grupa odbiorców, pola produktu
wyłącznie globalne, SEO, role obrazów w galerii, flagi ukrycia, minimalna ilość zamówienia i
możliwość zwrotu — jest odrzucane w danej komórce z kodem `not_supported`; reszta wywołania jest
mimo to stosowana. Jak języki z PIM stają się zakresami, określa mapowanie w profilu importu,
opisane na stronach modułów `import_export` i `pim_connector`.

**Klucze URL z integracji nigdy nie są wymuszane.** Klucz, który jest kluczem innego produktu w tym
kanale albo przekierowaniem innego produktu, nie zostaje zapisany: produkt zachowuje dotychczasowy
klucz w tym zakresie, a wywołanie zwraca dla każdego klucza `{ written: false, issue: { languageCode,
channelId, key, heldByProductId, kind } }` — `kind` to `current` albo `redirect`. Integracja nigdy nie
przejmuje przekierowania innego produktu i nigdy nie jest proszona o potwierdzenie; może to zrobić
tylko operator, w edytorze produktu (FR-093). Integracja rezerwuje najwyżej 1 000 nowych kluczy na
przebieg; pozostałe są zgłaszane jako `limit_reached`.

**Klucz dla kanału, na którym produktu jeszcze nie ma.** Kanał sprzedaży odrzuca produkt, którego klucz
ma tam inny produkt. Dlatego najpierw zapisz wolny `urlKey` dla tego kanału albo dla jego języków przez
`applyScopedValues`, a potem dodaj produkt do kanału przez `salesChannelMembershipPort`. Każdy zapis ma
własny wpis w dzienniku audytu. Każde inne pole kanału, na którym produktu nie ma, jest nadal odrzucane
z `SCOPE_INVALID`, podobnie jak klucz dla kanału, który nie istnieje, albo języka, którego kanał nie
oferuje. Import CSV produktów przyjmuje klucze tylko dla kanałów, na których produkt jest.
Klucz zapisany dla produktu, który nigdy nie trafi do kanału, pozostaje tam zajęty, dopóki obsługa go nie usunie.

**Nie jest wykonywane sprawdzenie kompletności** przy zapisie z integracji; ostrzeżenia operatora o
brakujących nazwach i kluczach w zakresie to funkcja edytora.

**CSV produktów** zapisuje te same zakresy przez nagłówki kolumn `<pole>`, `<pole>@<kod kanału>` i
`<pole>@<kod kanału>/<język>`, ze znacznikami komórek `NULL` i `INHERIT`; gramatykę opisuje strona
modułu `import_export`. Każdy zapis trafia do dziennika zdarzeń i jest ogłaszany zdarzeniem
`product.updated.v1`, którego `changedFields` wskazuje, co się zmieniło.

## Kategorie

Adres kategorii w sklepie to `/c/<klucz>`, a jej klucz podlega tym samym trzem zakresom co klucz
produktu:

- **klucz globalny** — `slug` kategorii; obowiązuje wszędzie tam, gdzie kategoria nie ma własnego
  klucza;
- **klucz kanału** — jeden na kanał sprzedaży, we wszystkich językach, które kanał oferuje;
- **klucz kanału × języka** — jeden na kanał i język, zastępuje tam klucz kanału.

**Klucz obowiązujący** w danym kanale sprzedaży i języku to klucz kanału × języka, w przeciwnym
razie klucz kanału, a w ostatniej kolejności klucz globalny. Klucze kategorii są sprawdzane tylko
względem innych kategorii: produkty, strony CMS i wpisy bloga mają inne pierwsze segmenty ścieżki.

**Unikalność.** Klucz globalny należy do **jednej aktywnej (nieusuniętej) kategorii** w całym
drzewie — a nie, jak wcześniej, do jednej pod każdą kategorią nadrzędną — i nie pokrywa się z
kluczem kanału ani kluczem kanału × języka innej kategorii. Klucz kanału lub kanału × języka należy
do najwyżej jednej kategorii w kanale sprzedaży, we wszystkich językach kanału, i nigdy nie pokrywa
się z kluczem globalnym innej kategorii. Klucz składa się z małych liter i cyfr połączonych
łącznikami, ma najwyżej 160 znaków i przed sprawdzeniem jest normalizowany (Unicode NFC, potem małe
litery). Usunięta kategoria zwalnia wszystkie swoje klucze, także wcześniejsze klucze globalne.

**Aktualizacja.** Aktualizacja, która wprowadziła te reguły, zmieniła nazwę każdej nieusuniętej
kategorii, której slug je łamał: duplikat, do którego sklep nie mógł dotrzeć, otrzymał
`<slug nadrzędnej>-<slug>` (albo `-2`, `-3`, gdy i ten był zajęty), a slug spoza gramatyki klucza
został zapisany na nowo. Każda zmiana jest zapisana i widnieje jako **dawna pisownia** kategorii;
indeks wyszukiwarki, menu i mapy witryny nadrabiają te zmiany przy pierwszym uruchomieniu po aktualizacji.

### W edytorze kategorii {#in-the-category-editor}

W *Katalog → Kategorie* edytor kategorii nazywa pole slug **Klucz URL**: to klucz globalny. Pod nim
sekcja **Inny adres dla kanału sprzedaży lub języka**, zwinięta, dopóki jej nie otworzysz, wymienia
każdy kanał sprzedaży z jego **kluczem kanału**, a pod nim każdy język oferowany przez kanał z jego
własnym kluczem. Każde pole pokazuje adres obowiązujący tam w sklepie i skąd pochodzi jego klucz:
**Używa klucza URL**, **Używa klucza kanału** albo **Własny klucz**. Pole albo używa klucza powyżej,
albo ma własny klucz; wyczyszczenie własnego klucza sprawia, że po zapisaniu pole znów używa klucza
powyżej.

- Zmiany kluczy liczą się do niezapisanych zmian edytora i zapisuje je jego jeden przycisk **Zapisz**,
  razem z resztą kategorii. Jeśli klucz zostanie odrzucony, nic nie jest zapisywane: klucz, którego
  używa już inna kategoria, jest pokazywany pod jego polem wraz z nazwą tej kategorii.
- Gdy Przekierowania URL są włączone, a nowy klucz nadaje kategorii adres, pod którym zaczyna się
  reguła przekierowania, **Zapisz** najpierw prosi o potwierdzenie; zobacz
  [Nowy klucz pod adresem reguły przekierowania](#a-new-key-at-a-redirect-rules-address).
- Klucz zachowany dla języka, którego kanał już nie oferuje, jest oznaczony **Już nie obowiązuje**.
  Nadal rezerwuje swój klucz, dopóki go nie **usuniesz**.
- Bez `catalog:write` klucz URL i sekcja są tylko do odczytu.
- Formularz nowej kategorii ma tylko klucz URL; klucze kanałów ustawisz, gdy kategoria już istnieje.
- Kategoria, której nazwę zmieniła aktualizacja, pokazuje komunikat z jej starym i nowym kluczem oraz
  powodem zmiany, a także ostrzeżenie tam, gdzie kolejność dwóch kategorii w sklepie była przed
  aktualizacją nieokreślona. Jej dawne zapisy są wymienione w sekcji **Dawne zapisy adresu
  (aktualizacja)**; zobacz [Dawne zapisy z aktualizacji](#former-spellings-from-the-upgrade).

### Zarządzanie kluczami kategorii

`POST /api/v1/admin/catalog/categories` i `PATCH /api/v1/admin/catalog/categories/:id`
(`catalog:write`) przyjmują klucz globalny jako `slug`, a pozostałe klucze jako `channelUrlKeys`:

```json
{
  "slug": "power-tools",
  "channelUrlKeys": [
    { "channelId": "<retail-uuid>", "key": "elektronarzedzia" },
    { "channelId": "<retail-uuid>", "languageCode": "en-US", "key": { "inherit": true } }
  ]
}
```

Wpis bez `languageCode` (albo z `null`) to klucz kanału; wpis z językiem to klucz kanału × języka.
Klucz pominięty pozostaje bez zmian; `{ "inherit": true }` usuwa klucz w tym zakresie, więc znów
obowiązuje tam klucz dziedziczony; `null` jest odrzucany. Jedno żądanie zawiera najwyżej 2 000 wpisów.
`confirmRedirectShadows`, lista kluczy, potwierdza klucze, których nowy adres jest początkiem reguły
Przekierowań URL; zobacz
[Nowy klucz pod adresem reguły przekierowania](#a-new-key-at-a-redirect-rules-address).

`GET /api/v1/admin/catalog/categories/:id/url-keys` (`catalog:read`) zwraca klucz globalny, własne
klucze kanału i kanału × języka kategorii (`applies: false` oznacza klucz dla języka, którego kanał
już nie oferuje — nadal rezerwuje on swój klucz), klucz obowiązujący, jego źródło i ścieżkę w każdym
kanale i języku oraz `upgradeRenames`: co aktualizacja zmieniła w tej kategorii.
`POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable` (`catalog:write`)
sprawia, że dawna pisownia przestaje prowadzić do kategorii, jako polecenie
`category.former_spelling.disable` zapisywane w dzienniku audytu, i zwraca 204.
`POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable/undo` (`catalog:write`)
cofa to: dawna pisownia znów prowadzi do kategorii, jako polecenie
`category.former_spelling.disable.undo` zapisywane w dzienniku audytu. Zwraca 200 z
`{ "data": { "undoStatus": "reverted", "reverted": 1, "conflicts": [] } }`, w kształcie pozostałych
tras cofania w panelu administracyjnym; `404 NOT_FOUND`, gdy nie ma czego cofać (dawnej pisowni nie
wyłączono, wyłączenie już cofnięto albo zapis należy do innej kategorii); oraz `409 VERSION_CONFLICT`,
gdy zapis zmienił się po wyłączeniu — wtedy nic nie jest zapisywane. W odczycie
`legacyRedirectUndoable` oznacza wyłączoną dawną pisownię, której wyłączenie można cofnąć, a
`legacyRedirectDisabledAt` mówi, kiedy ją wyłączono.

Każdy zapis kluczy to jedno polecenie zapisywane w dzienniku audytu — `category.create`,
`category.update` albo `category.url_keys.set` dla integracji — a zmiana dowolnego klucza ogłasza
`category.url_keys.updated.v1`; zmiana klucza globalnego ogłasza też `category.updated.v1`.
Aktualizacja, która niesie wyłącznie klucze i żadnego nie zmienia, nie tworzy wpisu w dzienniku
audytu.

**Z kodu serwera** `catalogCategoryCommandPort.setUrlKeys(id, writes, options?)` zapisuje klucze jako
integracja: każdy zapis to `{ channelId, languageCode, key }`, gdzie `channelId` `null` oznacza klucz
globalny, a `key` `null` usuwa własny klucz. Klucz integracji nigdy nie jest wymuszany — klucz
należący do innej kategorii nie zostaje zapisany, a wynik zgłasza
`{ written: false, issue: { kind: "current", heldByCategoryId } }`; jedno wywołanie rezerwuje
najwyżej 1 000 nowych kluczy, pozostałe są zgłaszane jako `limit_reached`. Klucz, którego nowy adres
jest początkiem reguły Przekierowań URL, i tak zostaje zapisany, a jego wynik zawiera w `warnings`
po jednym wpisie `{ kind: "shadows_redirect", ruleId, applies }` na każdą regułę.
`catalogCategoryReadPort.effectiveUrlKeys(categoryIds, channelId)` odczytuje klucz obowiązujący
każdej kategorii w każdym języku kanału.

**Podczas importu dużego pliku kategorii** zmiany kluczy czekają. Plik kategorii, który zapisuje
więcej niż 64 klucze, przez cały import zajmuje wszystkie klucze kategorii. W tym czasie każdy zapis,
który zmienia klucz kategorii, czeka na niego do 30 sekund: utworzenie kategorii, zapis zmieniający
klucz URL albo klucz kanału, usunięcie kategorii, `setUrlKeys` z nowym kluczem i mniejszy plik
kategorii. Zapis, który nie zmienia żadnego klucza, nie czeka: zapis samej nazwy przechodzi od razu,
choć edytor zawsze wysyła klucz URL. Zapis, który po 30 sekundach nadal czeka, jest odrzucany z
`409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` i niczego nie zapisuje; edytor pokazuje komunikat i
zachowuje Twoje zmiany, więc zapisz ponownie po zakończeniu importu. Mniejszy plik kategorii, który
po 30 sekundach nadal czeka, jest odrzucany w całości z `409 CATEGORIES_IMPORT_IN_PROGRESS` i
niczego nie importuje.

Duży plik kategorii też czeka, do 30 sekund, gdy trwa import innego dużego pliku albo zapis zmian
kluczy. Plik, który w tym czasie nie może się rozpocząć, jest odrzucany w całości z
`409 CATEGORIES_IMPORT_IN_PROGRESS` i niczego nie importuje; zaimportuj go ponownie za chwilę.

**Dwa zapisy tych samych kluczy** czekają na siebie. Zapis, który zmienia klucze kategorii albo ją
usuwa, czeka do 5 sekund, gdy trwa inny zapis tej kategorii albo klucza, który zapisuje. Zapis, który
po 5 sekundach nadal czeka, jest odrzucany z `409 CATEGORY_URL_KEY_WRITE_CONTENDED` i niczego nie
zapisuje; edytor pokazuje komunikat i zachowuje Twoje zmiany, więc zapisz ponownie za chwilę. Plik
kategorii, który trafi na takie oczekiwanie, jest odrzucany w całości z tym samym kodem i niczego nie
importuje.

### Pliki kategorii {#categories-files}

Plik kategorii modułu `import_export` zawiera te same klucze: `slug` (albo jego alias `urlKey`) to
klucz globalny, jedna kolumna `urlKey@<kod kanału>` na każdy kanał sprzedaży zawiera klucz kanału, a
jedna kolumna `urlKey@<kod kanału>/<język>` na każdy język oferowany przez kanał zawiera klucz
kanału × języka. Komórka zawiera własny klucz kategorii, `INHERIT` go usuwa, a pusta komórka niczego
nie zmienia. Wiersz z `id` jest dopasowywany po nim, więc inny `slug` zmienia klucz globalny. Plik
zapisuje klucze tak jak integracja: klucz należący do innej kategorii jest zgłaszany dla swojej
komórki i nie zostaje zapisany, a reszta pliku zostaje zastosowana. Klucz zapisany tam, gdzie
zaczyna się reguła Przekierowań URL, jest zgłaszany w `warnings` wyniku jako
`{ kind: "url_key_shadows_redirect", index, column, key, ruleIds }`, a plik i tak zostaje
zastosowany. Kolumny, komórki i odrzucenia opisuje strona modułu `import_export`.

### W sklepie {#categories-on-the-storefront}

`GET /api/v1/catalog/categories/resolve/:key` rozpoznaje klucz w kanale sprzedaży i języku żądania;
sklep referencyjny wywołuje go dla każdej strony `/c/<klucz>`. Dla klucza złożonego z małych liter i
cyfr połączonych łącznikami:

- klucz obowiązujący kategorii w tym miejscu zwraca
  `{ kind: "category", categoryId, key, globalKey, paths }` i strona jest wyświetlana; `paths`
  zawiera adres kanoniczny, po jednym adresie alternatywnym na każdy język kanału oraz `x-default`;
- inny bieżący klucz kategorii w tym kanale i języku — jej klucz globalny albo klucz kanału, gdy
  zastępuje go węższy klucz — zwraca `{ kind: "redirect", path, permanent: true }`, a sklep
  odpowiada **308** na adres obowiązujący;
- klucz obowiązujący kategorii w innym języku oferowanym przez kanał zwraca to samo z
  `permanent: false`, a sklep odpowiada **307** na adres kategorii w żądanym języku: klucz używany
  dziś w innym języku jutro może należeć do innej kategorii;
- wszystko inne zwraca `404 CATEGORY_NOT_FOUND`, tak samo jak kategoria nieaktywna lub leżąca pod
  nieaktywną kategorią nadrzędną.

Dla każdego innego klucza rozpoznawanie najpierw szuka [dawnego zapisu](#former-spellings-from-the-upgrade)
utrwalonego przez aktualizację, a potem tego samego klucza małymi literami: `/c/Drills` odpowiada 308
na `/c/drills` i nigdy nie jest wyświetlany. Każde przekierowanie prowadzi wprost na adres
obowiązujący kategorii, więc jest jeden skok. Nic z tego nie zależy od modułów `seo` ani
`url_redirects`.

Adres bez prefiksu języka, który najpierw jest przekierowywany do języka, jak opisano
[dla produktów](#w-sklepie), też wymaga jednego przekierowania: sklep pyta o klucz w języku
docelowym i kieruje odwiedzającego wprost na adres kategorii w tym języku, z filtrami, sortowaniem i
stroną z żądania. Odpowiada **308** albo **307**, tak jak wyżej, a żadna współdzielona pamięć
podręczna nie przechowuje tej odpowiedzi. Dwa rodzaje adresów bez prefiksu języka nadal wymagają
dwóch przekierowań: strona filtrów pod innym kluczem jej kategorii oraz produkt pod kluczem z innego
języka.

Odczyty kategorii w sklepie zawierają `urlKey`, klucz obowiązujący w kanale i języku żądania, obok
pola `slug`, które pozostaje kluczem globalnym; link do kategorii buduj przez
`categoryLogicalPath(urlKey)`. Sklep, który nadal linkuje `/c/<slug>`, działa dalej, z jednym 308
tam, gdzie węższy klucz zastępuje klucz globalny.

### Dawne zapisy z aktualizacji {#former-spellings-from-the-upgrade}

Jedynym przekierowaniem kategorii, które należy do modułu `catalog`, jest **dawny zapis**. Gdy
aktualizacja zapisała na nowo slug spoza gramatyki klucza — `Akcesoria`, `akcesoria_ogrod`,
`wiertarki.html` — utrwaliła stary zapis, a ten nadal odpowiada **308** w każdym kanale sprzedaży i
każdym języku, bo wcześniej slug działał wszędzie.

- Prowadzi na **bieżący** adres obowiązujący kategorii w kanale i języku żądania, wyznaczany przy
  każdym żądaniu. Gdy później zmienisz klucze kategorii, stary zapis podąża za nimi, nadal w jednym
  skoku.
- Działa przy włączonych i wyłączonych modułach `url_redirects` i `seo`.
- Zapisany ciąg jest dopasowywany **dokładnie**, z wielkością liter i znakami interpunkcyjnymi:
  `/c/AKCESORIA_OGROD` nie jest dawnym zapisem `akcesoria_ogrod`.
- Gdy moduł Przekierowania URL jest włączony, jego reguły przekierowań są sprawdzane najpierw, przed
  stroną, a rozpoznawanie kategorii działa jako drugie. Reguła, którą Przekierowania URL utworzyły z
  tego samego starego adresu, prowadzi do tej samej kategorii.
- Dawny zapis nigdy nie pojawia się w mapie witryny, linku kanonicznym ani w wersjach językowych.
- **Bloki Page Buildera zachowują kategorię.** Strony i e-maile zapisane przed aktualizacją wskazują
  kategorię jej starym zapisem i nie są przepisywane. Drzewo kategorii podaje dawne zapisy kategorii w
  polu `formerSlugs`, a bloki kategorii, `filter[category]` i pola wyboru kategorii w edytorach
  przyjmują je, pisane dokładnie tak samo. Przycisk **Wyłącz** opisany niżej tego nie zmienia:
  wyłącza stary adres, a nie wybór redaktora. Klucz globalny, który zmienisz samodzielnie, jest
  zachowywany tak samo; zob. [Gdy zmienia się klucz kategorii](#when-a-category-key-changes).

Edytor wymienia je w sekcji **Dawne zapisy adresu (aktualizacja)**, każdy z adresem, na który
prowadzi w każdym kanale. Z uprawnieniem `catalog:write` przycisk **Wyłącz** wyłącza go od razu, bez
zapisywania, po potwierdzeniu: stary zapis odpowiada wtedy „nie znaleziono” (albo regułą
Przekierowań URL, jeśli taka istnieje). Zmiana jest zapisywana jako `category.former_spelling.disable`.

Wyłączony dawny zapis zostaje na liście, oznaczony jako **Przekierowanie wyłączone** z datą
wyłączenia, a przycisk **Cofnij** sprawia, że znów odpowiada 308 — od razu, bez zapisywania; fokus
przechodzi wtedy na przycisk **Wyłącz** tego wiersza. Cofnięcie jest zapisywane jako
`category.former_spelling.disable.undo`. Jeśli nie ma już czego cofać — na przykład cofnięto je już w
innej karcie — edytor o tym informuje; jeśli zapis zmienił się po wyłączeniu, edytor mówi, że nie
można go tu przywrócić. W obu przypadkach pokazuje listę w obecnym stanie. Dawny zapis, któremu
przekierowania nie dała już sama aktualizacja, nie ma czego cofać i nie jest wymieniany.

### Gdy zmienia się klucz kategorii {#when-a-category-key-changes}

W przeciwieństwie do kluczy produktów klucze kategorii nie przechowują własnych przekierowań. Zmiana
klucza zostawia przekierowanie tylko wtedy, gdy moduł **Przekierowania URL** jest włączony: zauważa on
zmianę i dodaje automatyczną regułę ze starego adresu do kategorii, która działa tylko tam, gdzie pod
starym adresem nic innego nie odpowiada. Reguła powstaje osobno dla każdego kanału sprzedaży i języka:
w każdym kanale i w każdym języku, w którym stary adres należał do kategorii, i tylko w kanałach z
włączonymi automatycznymi przekierowaniami modułu Przekierowania URL. Zwykle pojawia się w ciągu
minuty od zapisu, a najpóźniej przy następnym przebiegu, który odbywa się co 15 minut. Gdy
Przekierowania URL są wyłączone, nic nie jest zapisywane: stary adres odpowiada „nie znaleziono”,
chyba że nadal jest tam bieżącym kluczem kategorii — wtedy przekierowuje, jak opisano wyżej. Ponowne
włączenie Przekierowań URL nie dodaje reguł dla zmian wprowadzonych w czasie, gdy były wyłączone;
reguły utworzone wcześniej działają dalej. Kanał sprzedaży, który przestaje pokazywać kategorię albo
znowu ją pokazuje (zob. *Kategorie w kanale sprzedaży* na stronie modułu Katalog), nie zmienia żadnego
klucza i nie dodaje reguły.

Taka reguła jest regułą pod starym adresem jak każda inna: nadanie tego adresu innej kategorii
wymaga najpierw potwierdzenia, jak opisuje następna sekcja, a nowa kategoria jest potem tam
wyświetlana.

**Bloki zachowują kategorię.** Strony i e-maile z Page Buildera przechowują kategorię jako jej klucz
globalny. Gdy ten klucz się zmienia — w edytorze, przez API, przez import albo integrację — katalog
zapisuje poprzedni w tej samej transakcji, niezależnie od tego, czy Przekierowania URL są włączone.
Drzewo kategorii podaje go w polu `formerSlugs`, a bloki kategorii, `filter[category]` i pola wyboru
kategorii w edytorach nadal znajdują po nim kategorię.

- Wcześniejszy klucz **nie jest adresem**: to, co odpowiada `/c/<wcześniejszy klucz>`, opisano wyżej i
  nic się w tym nie zmienia.
- Klucz, który kategoria ma obecnie, zawsze ma pierwszeństwo. Gdy wcześniejszy klucz przejmie inna
  kategoria albo kategoria wróci do własnego, zapis znika, a klucz oznacza kategorię, która go ma.
- Usunięcie kategorii usuwa jej wcześniejsze klucze; blok, który wskazuje jeden z nich, pokazuje wtedy
  to samo, co przy brakującej kategorii.
- Zapisywany jest tylko klucz globalny. Bloki nigdy nie przechowują klucza kanału ani klucza
  kanału × języka.
- Zmiany sprzed aktualizacji do wersji 0.118.0 są objęte tam, gdzie zapisał je dziennik audytu, a więc
  bez pliku kategorii; zob. [Klucze zmienione przed aktualizacją](#keys-changed-before-the-upgrade).

### Nowy klucz pod adresem reguły przekierowania {#a-new-key-at-a-redirect-rules-address}

Reguła Przekierowań URL może już zaczynać się pod adresem, który zmiana klucza nadaje kategorii — na
przykład `/en/c/cordless`, gdy nadajesz kategorii angielski klucz `cordless`. Gdy moduł
**Przekierowania URL** jest włączony, każdy zapis klucza kategorii sprawdza to przed zapisaniem.
Bierze pod uwagę adresy, które zapis dodaje kategorii, w każdym kanale i języku: nowy klucz w jego
zakresie i nowy klucz globalny w każdym kanale, w którym obowiązuje. Klucz, który się nie zmienia,
nie jest sprawdzany. Liczą się włączone reguły dokładnego adresu w tym kanale lub we wszystkich
kanałach, w tym języku lub bez języka. Reguła jest porównywana tak, jak dopasowuje ją sklep: reguła
w tym języku z adresem bez prefiksu języka (`/c/cordless`), a reguła bez języka tylko z adresem
widocznym w przeglądarce — z prefiksem (`/en/c/cordless`), gdy język jest serwowany pod prefiksem,
więc reguła bez języka pod `/c/cordless` się tam nie liczy. Nie liczą się reguła, która już prowadzi
do tej kategorii,
reguła związana z parametrami zapytania ani reguły prefiksu i wzorca. Wyjątkiem dla reguły, która
prowadzi do kategorii, jest plik kategorii: sprawdza cały plik naraz, więc zgłasza też taką regułę,
choć klucz jedynie czyni ją nieosiągalną. To, co kategoria robi z regułą, zależy od reguły:

- reguła, która przekierowuje **tylko, gdy strona nie zostanie znaleziona**, przestaje tam działać,
  bo pod tym adresem jest strona kategorii;
- reguła, która przekierowuje **zawsze**, nadal przekierowuje, więc odwiedzający nie trafią pod tym
  adresem do kategorii — z wyjątkiem kanału sprzedaży wymagającego logowania albo reguły, której cel
  nie jest publiczny: tam reguła ustępuje stronie kategorii, jak reguła przekierowująca tylko, gdy
  strona nie zostanie znaleziona.

Sposób powiadomienia zależy od tego, skąd pochodzi klucz:

- **W edytorze kategorii** **Zapisz** najpierw pyta. Potwierdzenie wymienia każdy adres wraz z
  kanałem sprzedaży i to, co stanie się z jego regułą. **Anuluj** niczego nie zapisuje i zachowuje zmiany; **Zapisz mimo to**
  zapisuje. W API żądanie jest odrzucane kodem `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` i niczego nie
  zapisuje; `details.shadows` wymienia `{ channelId, channelCode, languageCode, key, path, ruleId, applies }` dla
  każdego adresu i reguły. Aby zapisać, wyślij to samo żądanie z tymi kluczami w
  `confirmRedirectShadows`. Wpis w dzienniku audytu zapisuje potwierdzone klucze i reguły w
  `confirmedRedirectShadows`.
- **Z `setUrlKeys` i z pliku kategorii** klucz zostaje zapisany, a ostrzeżenie zgłoszone, jak
  opisano wyżej. Nic nie jest z tego powodu odrzucane.

To sprawdzenie nigdy nie zmienia ani nie wyłącza reguły: edytuj ją w Przekierowaniach URL. Gdy
Przekierowania URL są wyłączone, nic nie jest sprawdzane, nic nie pyta i nic nie ostrzega. Reguła
utworzona w trakcie zapisu może zostać niezauważona.

### Błędy kluczy kategorii

| Kod | Status | Kiedy |
| --- | --- | --- |
| `CATEGORY_SLUG_TAKEN` | 409 | Klucz globalny jest kluczem globalnym, kluczem kanału lub kluczem kanału × języka innej nieusuniętej kategorii; `details.conflicts` wskazuje każdą z nich |
| `CATEGORY_URL_KEY_TAKEN` | 409 | Klucz kanału lub kanału × języka jest kluczem innej kategorii w tym kanale (w dowolnym języku) albo jej kluczem globalnym |
| `CATEGORY_URL_KEY_SHADOWS_REDIRECT` | 409 | Przekierowania URL są włączone, a nowy adres kategorii jest początkiem włączonej reguły przekierowania; `details.shadows` wymienia każdy adres i regułę. Nic nie zostało zapisane; wyślij żądanie ponownie z kluczami w `confirmRedirectShadows` |
| `SCOPE_INVALID` | 422 | Klucz dla kanału, który nie istnieje, albo dla języka, którego kanał nie oferuje |
| `NOT_FOUND` | 404 | Kategoria zapisu kluczy nie istnieje albo dawna pisownia nie jest jedną z włączonych dawnych pisowni kategorii; przy cofaniu — dawna pisownia nie ma już wyłączenia do cofnięcia |
| `CATEGORY_NOT_FOUND` | 404 | Kategoria wyłączanej dawnej pisowni nie istnieje |
| `VERSION_CONFLICT` | 409 | Dawna pisownia zmieniła się po wyłączeniu, więc jej cofnięcie odrzucono; nic nie zapisano |
| `VALIDATION_FAILED` | 400 | Klucz spoza gramatyki albo więcej wpisów, niż może zawierać żądanie |
| `CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` | 409 | Trwał import pliku kategorii z więcej niż 64 kluczami, a zapis, który zmieniał klucz, czekał na niego 30 sekund; nic nie zostało zapisane, więc wyślij go ponownie po zakończeniu importu |
| `CATEGORIES_IMPORT_IN_PROGRESS` | 409 | Plik kategorii czekał 30 sekund: plik z najwyżej 64 kluczami na większy plik, plik z więcej niż 64 kluczami na inny taki plik albo na zapis zmian kluczy, albo plik ustawiający kategorie nadrzędne na inny taki plik lub na przeniesienie kategorii; cały plik został odrzucony i nic nie zostało zaimportowane |
| `CATEGORY_URL_KEY_WRITE_CONTENDED` | 409 | Zapis czekał 5 sekund na inny zapis tej samej kategorii albo klucza, który zapisuje; nic nie zostało zapisane, więc wyślij go ponownie za chwilę. Plik kategorii odrzucony w ten sposób niczego nie importuje |

Każdy wpis `details.conflicts` zawiera klucz, jego kanał i język (`null` dla klucza globalnego) oraz
kategorię, do której należy (`heldByCategoryId`, `heldByCategoryName`).
