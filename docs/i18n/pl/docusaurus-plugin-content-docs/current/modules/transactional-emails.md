---
title: Maile transakcyjne
description: E-maile transakcyjne edytowane w panelu administracyjnym — temat, treść i wygląd, globalnie i dla poszczególnych kanałów sprzedaży
---

# Maile transakcyjne (`transactional_emails`)

E-maile transakcyjne edytowane w panelu administracyjnym. Moduł pozwala operatorom zmieniać
**temat**, **treść** i **wygląd** każdego e-maila transakcyjnego wysyłanego przez platformę —
globalnie i osobno dla każdego **kanału sprzedaży** — w panelu administracyjnym, w edytorze WYSIWYG
bezpiecznym dla programów pocztowych i spójnym z Page Builderem modułu CMS. Każdy e-mail jest
opisany **definicją** rejestrowaną przez moduł, do którego należy (orders, returns, organizations,
inventory…), a ta definicja dostarcza domyślny temat, domyślną treść oraz zestaw zmiennych, które
logika biznesowa podstawia w chwili wysyłki.

## Pojęcia

- **Definicja (Definition)** — zarejestrowany e-mail identyfikowany unikalnym `code` (np.
  `order_confirmation`). Zawiera moduł, do którego należy, zadeklarowane zmienne (z przykładowymi
  wartościami do podglądu), obsługiwane języki oraz domyślny temat i treść dostarczone przez moduł.
  Przy starcie jest uzgadniana z tabelą `transactional_emails`; osierocone definicje (gdy moduł, do
  którego należały, odinstalowano) są usuwane.
- **Treść (Content)** — dostosowanie wprowadzone przez administratora dla danego zakresu i języka,
  przechowywane w `transactional_email_contents`. Brak wiersza oznacza „użyj kolejnego poziomu”;
  **Reset** usuwa wiersz. W chwili wysyłki **język ma pierwszeństwo przed zakresem**:
  1. język odbiorcy w treści **kanału → ustawienia globalnego → wartości domyślnej modułu** —
     najpierw dokładny znacznik (`de-AT`) we wszystkich trzech, potem dowolny znacznik tego samego
     języka głównego (`de-DE`) we wszystkich trzech, więc globalny tekst `de-AT` ma pierwszeństwo
     przed tekstem `de-DE` kanału. Ten krok jest pomijany, gdy ten język główny nie jest włączony
     na ekranie Języki;
  2. angielski w tych samych trzech w ten sam sposób, najpierw `en-US`;
  3. pierwszy język e-maila, w ostateczności.

  Teksty, które moduł dostarcza z e-mailem, są po angielsku i po polsku. To początkowa treść
  edytora, a nie zwroty z ekranu Tłumaczenia: w innym języku pisze się w edytorze cały e-mail, a do
  tego czasu odbiorcy dostają angielski.

  E-mail jest renderowany w języku treści, która została znaleziona, a nie w języku, o który
  pytano. Odbiorca polski dostaje więc dostarczoną polską wartość domyślną przed globalnym
  nadpisaniem angielskim; aby zmienić to, co czytają odbiorcy polscy, edytuj treść polską.
- **Bloki i szablony (Blocks & Templates)** — fragmenty bezpieczne dla e-maili, do wielokrotnego
  użytku. Bloki są osadzane po `code` przez `EmailInsertBlock`, a całe szablony przez
  `EmailInsertTemplate`; w obu przypadkach edytor daje listę do wyboru. Osadzony szablon wnosi
  własne bloki nagłówka i stopki. Newsletter nie osadza szablonów, więc jego edytor nie oferuje tego
  bloku. Szablon można też zastosować w e-mailu albo zapisać z e-maila, poza obszarem roboczym. Systemowe
  bloki tworzone przy instalacji — `default_email_header` (pokazuje oznakowanie marki przez
  `EmailLogo` / `{{var branding.logoUrl}}`) i `default_email_footer` — są automatycznie dołączane do
  domyślnej treści. Domyślna stopka jest w języku wiadomości, z tekstów `core`
  `emailComponents.defaultFooter.*`, a stopka zapisana innymi słowami zostaje bez zmian. W wersji
  tekstowej logo domyślnego nagłówka zastępuje nazwa sklepu (`shop.name`), a dopóki nie jest ona
  ustawiona, nie ma tam nic. Systemowego bloku ani szablonu nie można usunąć:
  `DELETE /api/v1/admin/transactional-emails/blocks/:id` odpowiada
  `409 TRANSACTIONAL_EMAIL_SYSTEM_BLOCK` (`details`: `blockId`, `blockCode`), a
  `DELETE /api/v1/admin/transactional-emails/templates/:id` odpowiada
  `409 TRANSACTIONAL_EMAIL_SYSTEM_TEMPLATE` (`details`: `templateId`, `templateCode`), z komunikatem
  w języku operatora. Do zgłoszenia #638 obie były odpowiedzią `409 VALIDATION_FAILED`.

  **Języki bloku lub szablonu.** Blok lub szablon pisze się w językach treści kanałów sprzedaży,
  w których można go użyć, według tej samej zasady co e-mail: kanałów, z którymi jest powiązany,
  albo wszystkich kanałów, gdy nie jest powiązany z żadnym; każdy język zostaje na liście, dopóki
  jest włączony na ekranie Języki. Sam ekran Języki nie dodaje do listy żadnego języka. Nowy blok
  lub szablon zaczyna w tych językach, najpierw w językach domyślnego kanału sklepu, a gdy kanały
  nie oferują żadnego — w domyślnym języku platformy (domyślnym języku domyślnego kanału, a w jego
  braku `en-US`). Integrator nadal może podać języki w `POST …/blocks` lub `POST …/templates`.
  Odpowiedź ze szczegółami podaje języki, w których można go pisać, jako `editableLanguages`. Zapis
  treści w nowym języku dodaje ten język, a języki, które blok lub szablon już ma, zostają; zapis
  w języku, którego nie ma i w którym nie można go pisać, jest odrzucany z `422 VALIDATION_FAILED`,
  tak jak w przypadku e-maila.

  **Osadzony blok lub szablon w języku e-maila.** Osadzenie jest wyszukiwane w tej samej kolejności
  co treść e-maila powyżej: język odbiorcy, potem angielski, potem pierwszy język e-maila. Gdy
  w żadnym z nich nie ma treści, osadzenie jest pokazywane w swoim pierwszym języku, który ma treść,
  więc blok napisany tylko po polsku nadal pojawia się w e-mailu niemieckim, po polsku. Moduł
  zapisuje wtedy w logu jedno ostrzeżenie na wiadomość z kodami bloków i szablonów pokazanych we
  własnym języku oraz osadzeń, których nie da się pokazać wcale, i z żądanym językiem; nie ma w nim
  danych odbiorcy. Podgląd pokazuje osadzenia tak, jak renderuje je wysyłka: podgląd na serwerze
  szuka ich w tym samym języku co wysyłka, a podgląd w edytorze e-maila rysuje to, co wybiera
  `GET /api/v1/admin/transactional-emails/embeds` (parametr `language`, opcjonalnie
  `salesChannelId` i `fallbackLanguage`). Nad obszarem roboczym edytor e-maila wymienia każdy blok
  lub szablon pokazany w innym języku niż wybrany. Dostarczone domyślne nagłówek i stopka
  przyjmują nowy język jak każdy inny blok; nie zawierają tekstu niemieckiego.
- **Oznakowanie marki (Branding)** — logo w nagłówku, kolor wyróżniający oraz kody domyślnych bloków
  nagłówka i stopki, ustalane dla każdego zakresu przez moduł ustawień (`transactional_emails.*`).
  Ustalone logo jest dostępne w każdym e-mailu jako `{{var branding.logoUrl}}`.
- **Zmienne (Variables)** — dyrektywy w stylu Magento 2 w treści i temacie: `{{var path}}`,
  `{{if path}}…{{/if}}` (może mieć `{{else}}`), `{{for alias in list}}…{{/for}}`. Wartości są escapowane w treści HTML i
  wstawiane bez zmian w wersji tekstowej. Brakująca wartość daje pusty tekst — e-mail nigdy nie jest
  wysyłany z nierozwiązanym `{{…}}`, a brakująca zmienna nigdy nie powoduje niepowodzenia wysyłki.
  Edytor w panelu administracyjnym udostępnia listę **Insert variable** (w temacie, polach tekstowych
  i pasku narzędzi edytora tekstu sformatowanego), zasilaną zmiennymi zadeklarowanymi dla e-maila i
  kluczami oznakowania marki.

## Edytor e-maili

Edytor e-maili transakcyjnych (i newslettera) korzysta ze wspólnego `EmailEditorPane`:

- **Układ ekranu.** Edytor e-maila transakcyjnego korzysta z układu wspólnego dla wszystkich
  edytorów z Page Builderem (`PageBuilderEditorLayout` z `@endora-commerce/page-builder-admin`):
  obszar roboczy zajmuje pełną szerokość edytora, a w jednym wierszu nad nim znajdują się **Zakres**
  (wszystkie kanały albo nadpisanie dla jednego kanału sprzedaży), **Język** i **Temat**. Lista
  **Język** oferuje własne języki e-maila i każdy język treści kanału sprzedaży, którego język jest
  włączony na ekranie Języki, nazwane w języku administratora; zapis w innym języku jest odrzucany
  z `422 VALIDATION_FAILED`, a odpowiedź ze szczegółami podaje oferowane języki jako
  `editableLanguages`. Język bez własnego tekstu otwiera się pusty, z pustym tematem i obszarem
  roboczym oraz z informacją, że zapis go doda. Nigdy nie otwiera się z tekstem, który do tego czasu
  dostają jego odbiorcy: angielskim albo, dla wariantu regionalnego takiego jak `de-AT`, tekstem jego
  języka głównego `de-DE`. **Kopiuj z języka: …** (na przykład **Kopiuj z języka: angielski (Stany
  Zjednoczone)**) wstawia do obszaru roboczego temat i tekst
  innego języka: przycisk kopiuje z języka, na który przechodzi wysyłka, a menu obok niego z każdego
  innego języka, który ma tekst. Nic nie jest zapisywane przed **Zapisz**, a kopiowanie na
  niezapisane zmiany najpierw pyta. Odpowiedź ze szczegółami podaje język swojego tekstu jako
  `effective.language`; jeśli nie jest to język, o który pytano, ten język nie ma własnego tekstu.
  Języki, które mają tekst w danym zakresie, podaje jako `contentLanguages`. Wysyłka i podgląd nadal
  przechodzą na inne języki tak, jak opisano wyżej. Edytor otwiera się
  w języku administratora, jeśli e-mail ma w nim treść, a w przeciwnym razie w domyślnym języku treści
  kanału sprzedaży (dla wszystkich kanałów: domyślnego kanału sklepu) albo w pierwszym języku e-maila.
  To tylko wybór tego, co widać na początku; język zapisu i wysyłki się nie zmienia. Edytory bloku
  e-maila i szablonu e-maila tak samo otwierają się w języku administratora. Inaczej niż
  w edytorach CMS i bloga nie ma tu zwijanego panelu ustawień — te trzy pola mówią, która wiadomość
  jest w obszarze roboczym, albo są jej częścią, więc nigdy nie są ukrywane. Edytory bloku e-maila
  i szablonu e-maila korzystają z tego samego układu z samym polem **Język**. Ich lista **Język**
  oferuje języki, w których można pisać blok lub szablon (zob. *Języki bloku lub szablonu* wyżej),
  i każdy inny język, który już ma, nazwane w języku administratora. Język bez tekstu otwiera się
  z pustym obszarem roboczym i informacją, że zapis go doda; tekst innego języka nigdy nie jest do
  niego kopiowany. Zmiana języka przy niezapisanych zmianach najpierw pyta, tak jak opuszczenie
  strony. W edytorze e-maila tekst wybranego kanału i języka jest wczytywany po każdym wyborze.
  Dopóki go nie ma, obszar roboczy pokazuje wczytywanie i niczego nie można edytować, zapisać,
  przywrócić ani podejrzeć. Zapis trafia do kanału i języka, dla których tekst wczytano.
- Paleta Puck bezpieczna dla e-maili z `@endora-commerce/email-components` (bez punktów przełamania
  CMS i bez responsywnego układania elementów jeden pod drugim). **Row** otwiera wybór układu kolumn
  (1–6 kolumn), tak jak w CMS; kolumny w chwili wysyłki tworzą stałą tabelę, a w obszarze roboczym —
  12-kolumnową siatkę CMS. **Column** nie ma na liście palety (występuje tylko wewnątrz Row).
  **Table** to siatka danych (nagłówki i wiersze, jak SimpleTable w CMS).
- Obszar roboczy ma stałą szerokość wiadomości (**600px**) i panel Outline, tak jak w CMS. **Preview
  email** otwiera okno z wyrenderowanym HTML i przykładowymi wartościami zmiennych oraz opcjami
  **Desktop mail (600px)** / **Narrow (320px)** (płynny kontener `max-width:600px`, więc wąski
  podgląd nie wychodzi poza okno). **Save as template** / **Apply template** są, tak jak w CMS,
  w menu **Więcej** na pasku narzędzi, razem z **Wyczyść canvas**, ale działają na szablonach
  e-maili transakcyjnych (`email_templates`).
- `EmailLogo` pokazuje logo z oznakowania marki (bez pola na adres URL). `EmailImage` przyjmuje adres
  URL albo zasób z biblioteki mediów, tak jak w CMS. Pola kolorów korzystają ze wspólnej palety
  kolorów CMS. Samo logo ustawia się na ekranie **Branding maili** (poniżej).
- `EmailRichText` korzysta z edytora tekstu sformatowanego TipTap z CMS (z dodatkiem zmiennych).
- `EmailProductCard` wybiera produkt z katalogu; `EmailOrderSummary` to przełączniki kolumn i sum i
  pojawia się w palecie tylko wtedy, gdy e-mail deklaruje `order.items` (obecnie tylko **Order
  confirmation**). Potwierdzenie zamówienia udostępnia też opisane bloki szczegółów: Order ID,
  Billing/Shipping address, Summary, Applied discounts, Delivery method, Payment method (każdy
  dostępny tylko wtedy, gdy istnieje jego zmienna szablonu).
- **Linki do produktów i kategorii.** `EmailProductCard`, `EmailProductGrid` i
  `EmailCategoryGrid` zapisują produkt albo kategorię. Link powstaje przy wysyłce e-maila, dla
  jego kanału sprzedaży i języka: z adresu *Storefront URL* kanału, prefiksu języka i klucza URL
  w tym kanale. E-mail lub kampania bez kanału sprzedaży prowadzi do sklepu kanału domyślnego.
  Produkt lub kategoria bez strony w tym sklepie jest pokazywana bez linku. Aby karta produktu
  prowadziła gdzie indziej, wpisz pełny adres w polu **Link (override)**; puste pole oznacza
  stronę tego produktu.
- Bloki treści obejmują układ (`EmailSection`, `EmailRow`/`EmailColumn`, tabelę, odstęp, separator),
  tekst (`EmailText`, `EmailRichText`, nagłówki, wyróżnienie, stopkę i informacje prawne), media
  (`EmailImage`, `EmailLogo`), handel (`EmailProductCard`, `EmailOrderSummary` i opisane wyżej bloki
  szczegółów zamówienia), `EmailSocial` (ikony, etykiety i włączanie każdego linku osobno) oraz
  `EmailInsertBlock`.

## Branding maili {#email-branding}

**Wiadomości → Branding maili** (`/transactional-emails/branding`, dostępny też pod ⌘K / CTRL+K)
ustawia dwie wartości, z którymi renderuje się każdy e-mail:

- **Logo nagłówka** — obraz z Biblioteki mediów. Pokazuje go wspólny blok `default_email_header`
  i każdy blok `EmailLogo`; bez logo nagłówek go nie zawiera.
- **Kolor akcentu** — używany przez przyciski i wyróżnienia, które nie mają własnego koloru.

Lista **Zakres** wybiera *Wszystkie kanały (domyślnie)* albo jeden kanał sprzedaży. Kanał
dziedziczy wartość wszystkich kanałów dla wszystkiego, czego nie nadpisuje: zapis wysyła tylko
pola zmienione przy wybranym zakresie, więc zmiana koloru akcentu dla jednego kanału zostawia mu
logo wszystkich kanałów. Pole, które wybrany kanał ustawia inaczej niż wszystkie kanały, ma opis
**Ustawione dla tego kanału** i przycisk **Użyj wartości wszystkich kanałów**: pokazuje on wartość
wszystkich kanałów, a najbliższy zapis usuwa własną wartość kanału, więc kanał znów podąża za
późniejszymi zmianami dla wszystkich kanałów (`DELETE /api/v1/admin/transactional-emails/branding?salesChannelId=…&fields=…`).
Zmiana zakresu albo przejście linkiem w inne miejsce panelu przy
niezapisanych zmianach pyta, czy je zapisać, odrzucić, czy zostać. Podgląd wymaga `transactional_emails:read`, zapis — `transactional_emails:write`.
Wartości to ustawienia `transactional_emails.logo_asset_id` i `transactional_emails.accent_color`,
więc widać je także na ekranie Ustawień.

## Renderowanie

Renderowanie odbywa się **po stronie serwera** w pakiecie `@endora-commerce/email-components`,
utrzymywanym w tym repozytorium (bez Reacta): drzewo treści Puck jest przechodzone i zamieniane na
HTML oparty na tabelach, ze stylami wpisanymi w elementy, bezpieczny dla programów pocztowych, oraz
na wersję tekstową. Edytor w panelu administracyjnym korzysta z tej samej palety komponentów
bezpiecznych dla e-maili. HTML z `EmailRichText` przed wysyłką jest oczyszczany według listy
dozwolonych znaczników (`p/strong/em/u/a/ul/ol/li/br`); znaczniki dyrektyw w tekście są zachowywane.

## Rejestrowanie e-maila w module

```ts
// manifest.ts
transactionalEmails: [
  { code: 'order_confirmation', name: 'Order confirmation', group: 'orders',
    variables: [{ key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' }] },
],

// plugin.ts (default subject + content)
emailDefaultsRegistry.register('order_confirmation', { defaultSubject, defaultContent });
```

`sampleValue` zmiennej jest po angielsku. Gdy przykład w innym języku brzmi inaczej — adres,
status — dodaj `sampleValueKey`: klucz we własnych pakietach tłumaczeń modułu, który deklaruje
zmienną (względny wobec jego przestrzeni nazw, jak `labelKey` akcji palety), z przykładem w każdym
dostarczanym języku; wpis angielski jest równy `sampleValue`. Lista zmiennych i podgląd na żywo
w edytorze oraz podgląd po stronie serwera pokazują przykład w edytowanym języku; gdy klucz się
nie rozwiązuje, obowiązuje `sampleValue` z manifestu.

`offAfterUpgrade: true` we wpisie jest opcjonalne. Służy do e-maila, którego instalacja dotąd nie
wysyłała: w nowej instalacji jest od początku włączony, a po aktualizacji wyłączony, dopóki
operator go nie włączy.

Moduł, do którego należy e-mail, wysyła go przez port `TransactionalEmailSender` (wstrzykiwany przez
kompozycję), zachowując dotychczasową idempotentność opartą na `messageId`:

```ts
await sender.send({
  code: 'order_confirmation',
  salesChannelId, language, to,
  messageId: `order_confirmation:${order.id}`,
  variables: { order: { businessId, items: [...] }, customer: { firstName } },
});
```

Gdy nadawca nie jest podłączony, moduły wracają do starszych mechanizmów budowania wiadomości w
kodzie, więc w środowiskach bez tego modułu zachowanie się nie zmienia.

Moduł, który zachowuje też mechanizm zastępczy w kodzie, korzysta zamiast tego z portu
`templateEmailPort`, którego `trySend` odpowiada `false` tylko wtedy, gdy dla danego kodu nie ma
definicji. Przyjmuje te same `code`, `to`, `messageId` i `variables`, a opcjonalnie także kanał
sprzedaży odbiorcy (`salesChannelId`) i jego język (`language`): wiadomość jest renderowana dla
tego kanału w tym języku, w kolejności opisanej wyżej przy **Treści**. Brakujący albo usunięty kanał oznacza domyślny kanał systemu, a brakujący
język — domyślny język kanału, więc wywołanie bez żadnego z nich dostaje domyślny kanał systemu w jego
domyślnym języku. E-mail o ponownej dostępności przekazuje kanał i język zapisane w subskrypcji.

## Podgląd

`POST /api/v1/admin/transactional-emails/{code}/preview` renderuje e-mail z zadeklarowanymi
przykładowymi wartościami wszystkich zmiennych (i z ewentualną niezapisaną treścią roboczą), zwracając
`{ subject, html, text }`. Panel administracyjny otwiera HTML w nowej karcie.

Etykiety zamówienia — nagłówki kolumn podsumowania zamówienia, wiersze sum i NIP w adresie —
pochodzą z komunikatów `core` na ekranie **Tłumaczenia**, w języku wiadomości, więc wiadomość po
niemiecku pokazuje niemieckie etykiety, gdy niemiecki jest włączony i przetłumaczony. Wysłana
wiadomość używa brzmienia ustawionego dla swojego kanału sprzedaży. **Podgląd e-maila** w edytorze
i podpowiedź, którą blok zamówienia pokazuje na kanwie, używają edytowanego języka i wyłącznie
brzmienia ustawionego dla wszystkich kanałów: brzmienie zmienione dla jednego kanału sprzedaży
widać w wiadomościach wysłanych w tym kanale, a nie w podglądzie edytora. Dopóki te komunikaty się
wczytują albo gdy nie da się ich odczytać, podgląd pokazuje wbudowane etykiety angielskie lub
polskie.

## Wyłączanie e-maila

Samego modułu **nie da się wyłączyć**: każde wdrożenie wysyła przez niego weryfikację konta,
zaproszenia i wiadomości dotyczące zamówień, więc `/platform/modules` pokazuje go jako zablokowany,
z tym powodem, zamiast przełącznika. Wyłączać *można* natomiast pojedyncze e-maile — lista na
`/transactional-emails` ma przełącznik w każdym wierszu, obsługiwany przez
`POST /api/v1/admin/transactional-emails/{code}/activation` z `{ active }`. Przełączenie przechodzi
przez Command Bus, więc jest audytowane jako `transactional_email.activation.set` i odwracalne; nie
usuwa treści, nadpisań ani dostosowań dla kanałów. Wyłączony e-mail w chwili wysyłki odpowiada
`{ status: 'deactivated' }` i **nie jest wysyłana żadna wiadomość zastępcza**.

E-maili potrzebnych do założenia konta lub odzyskania do niego dostępu w ogóle nie można wyłączyć:
obecnie są to `email_verification`, `customer_email_verification`, `organization_invitation`,
`customer_password_reset` i `customer_password_reset_by_admin`. Nie można też wyłączyć `newsletter_confirmation`, bez którego nie
da się dokończyć zapisu do newslettera z podwójnym potwierdzeniem.
Deklaracja znajduje się we wpisie
rejestru modułu, do którego należy e-mail (`EmailDefaults.nonDeactivatable`), a nie na liście
utrzymywanej przez ten moduł czy panel administracyjny, a odrzucone przełączenie zwraca
`409 TRANSACTIONAL_EMAIL_NOT_DEACTIVATABLE` z powodem podanym przez ten moduł — w tej samej postaci,
jakiej używa odmowa na poziomie modułu.

E-mail, który pojawia się w nowej wersji, może po aktualizacji być na początku wyłączony, żeby klienci nie
dostawali nowej wiadomości, zanim zdecyduje o tym operator. Jego wpis w manifeście ma wtedy
`offAfterUpgrade: true`. W nowej instalacji jest od początku włączony. Ustawienie jest czytane raz, gdy
e-mail pojawia się po raz pierwszy; później o przełączniku decyduje operator.

## Zapis dostarczenia

Każda wysyłka pozostawia jeden wiersz w `email_deliveries` — tabeli należącej do modułu `email`:
o losie wiadomości decyduje transport, więc tam znajduje się zapis tego losu. Wiersz zawiera
odbiorcę, kod e-maila, kanał sprzedaży, identyfikator wiadomości, dokument biznesowy, który
wiadomość dostarczała (zwykle fakturę), wynik i czas próby.

Wynik jest jednym z czterech, a ten podział jest istotą tabeli:

| Status | Znaczenie | Typowy powód |
| --- | --- | --- |
| `sent` | serwer pocztowy przyjął wiadomość | — |
| `logged` | nie skonfigurowano serwera pocztowego (`SMTP_URL` nie jest ustawione), więc wiadomość została jedynie zapisana w logu serwera i do nikogo nie dotarła | — |
| `suppressed` | platforma celowo jej nie wysłała | `deactivated` (operator wyłączył ten e-mail), `duplicate_message_id` |
| `failed` | wiadomość miała zostać wysłana i nie została | `transport_error`, `no_transport`, `no_definition` |

Operator, który pyta, „czy klient dostał fakturę”, dostaje więc odpowiedź, która przetrwa rotację
logów i nie myli konfiguracji, którą sam wybrał, z awarią. Wiadomość ze statusem `logged` nigdy nie
jest zgłaszana jako wysłana: nadawca odpowiada `logged` modułowi, który o nią poprosił, więc faktura
wystawiona na instancji bez serwera pocztowego informuje, że e-mail nie został wysłany, a
przypomnienie, które trafiłoby do dzwonka i na e-mail, jest zapisywane jako dostarczone wyłącznie do
dzwonka. To **dostarczanie bez gwarancji, ale z
trwałym zapisem**, a nie dostarczanie gwarantowane: nie ma kolejki ponowień ani skrzynki nadawczej
(outbox), ponowna wysyłka pozostaje działaniem operatora, a wiadomość utracona między zapisem
biznesowym a wywołaniem transportu przepada. Tabela nie ma jeszcze ekranu w panelu administracyjnym
— odczytuje się ją bezpośrednio z bazy danych.

Gdy konto klienta jest anonimizowane, moduł `customers` prosi moduł `email`
(`emailDeliveryAnonymizationPort`) o wyczyszczenie każdego zapisu zaadresowanego na adres tego
konta, porównywany bez rozróżniania wielkości liter: odbiorca zostaje zastąpiony znacznikiem
anonimizacji, a temat, koperta i treść błędu serwera pocztowego są usuwane; identyfikator
wiadomości, kod e-maila, status, powód, kanał sprzedaży, odwołanie do dokumentu i czas próby
zostają. Każdy wyczyszczony zapis dostaje jeden wpis audytu `email_delivery.anonymized`.

Zapis nie przechowuje ani wiadomości, ani jej linków i tokenów: nadawca wpisuje do koperty
identyfikatory, a tam, gdzie jeden link to jedna wiadomość, nazywa ją skrótem. Inaczej działa
sterownik konsolowy: zapisuje w logu serwera całe wiadomości, razem z linkami, więc nadaje się tylko
do sklepu lokalnego albo demo bez prawdziwych danych klientów.

## Uprawnienia

- `transactional_emails:read` — przeglądanie e-maili, bloków, szablonów, oznakowania marki i podglądu.
- `transactional_emails:write` — edycja treści i oznakowania marki oraz zarządzanie blokami i
  szablonami.

## Zarejestrowane e-maile

Przez ten mechanizm przechodzą wszystkie wcześniejsze e-maile transakcyjne: zamówienia (potwierdzenie,
komentarz, ponowne zamówienie, zamówienie utworzone przez administratora), zwroty (zaakceptowany,
odrzucony), organizacje (weryfikacja, zaproszenie, nowa rejestracja, zatwierdzenie, odrzucenie) oraz magazyn (niski stan,
ponowna dostępność). Zarejestrowano też dwa nowe e-maile wysyłane przez subskrybentów zdarzeń:
płatności (`payment_status_changed`, przy otrzymaniu lub niepowodzeniu płatności) i przesyłki
(`shipment_created`, przy utworzeniu przesyłki).

Inne moduły rejestrują własne: koszyki (`cart_approval_requested`, `cart_approved`,
`cart_rejected`), faktury (`invoice_issued`,
`invoice_correction_issued`, `debit_note_issued`, `proforma_issued`), zapytania ofertowe (`quote_request_pdf` oraz
jedenaście e-maili powiadomień `quote_request_customer_*` / `quote_request_operator_*`), CRM
(`crm_event_reminder`), projekty (`projects_stage_deadline_alert`) i zadania
(`tasks_task_reminder`, `tasks_daily_digest`). To, które z nich widać w danej instancji, zależy od
zainstalowanych modułów.
