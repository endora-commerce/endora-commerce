---
title: Rozszerzenia formularzy panelu
description: Jak moduł dodaje własne pole do formularza panelu administracyjnego z rdzenia, jak wdrożenie dostosowuje pole rdzenia w granicach tego, na co pole pozwala, jakie reguły serwer potem egzekwuje przy każdym zapisie, kto może co zrobić i jak operator zmienia wygląd formularza w czasie działania.
sidebar_label: Rozszerzenia formularzy panelu
---

# Rozszerzenia formularzy panelu

Formularz panelu administracyjnego z rdzenia — *Nowa organizacja*, strona organizacji, strona szansy
sprzedaży — był dotąd pisany ręcznie: nic spoza modułu, do którego należał, nie mogło dodać pola
między jego polami, wziąć udziału w jego walidacji ani zmienić żadnego z jego pól. **Zadeklarowany
formularz** to zmienia. Moduł, do którego formularz należy, raz wymienia jego pola, jako dane, razem
ze sposobami, w jakie każde pole wolno zmienić. Na tej liście opierają się cztery rodzaje
rozszerzeń:

| Rodzaj | Co robi | Kto go pisze |
| --- | --- | --- |
| **Pole slotu** | dodaje własne pole twojego modułu w zadeklarowanym miejscu formularza; wartość przechowuje twój moduł | każdy moduł zależny od właściciela formularza |
| **Nadpisanie pola** | zmienia etykietę, położenie, ukrywa, ustawia tylko do odczytu albo zaostrza walidację pola rdzenia, w granicach tego, na co pole pozwala | moduł nakładkowy (overlay) twojego wdrożenia albo zainstalowany pakiet, któremu wdrożenie na to pozwoli |
| **Kontrolka wejściowa** | podmienia kontrolkę pola na taką, której wynik pasuje do typu wartości pola | każdy moduł może ją udostępnić; wybiera ją nadpisanie |
| **Zachowanie** | maska wprowadzania albo wartość wyprowadzana z innego pola — tylko w formularzu | warstwa panelu modułu |

Ponadto operator biznesowy może zmieniać wygląd formularza w czasie działania, bez wdrożenia, na
ekranie **Układ formularzy** ([Warstwa operatora](#operator-layer)).

Sedno tego projektu to jedno zdanie zasady XV konstytucji: *reguła zawężająca walidację jest
egzekwowana przy każdym zapisie, który Command Bus wykonuje dla tej encji, nigdy tylko w
formularzu.* Zaostrzona reguła odrzuca tę samą wartość w formularzu, w API panelu, w imporcie i w
wywołaniu portu, z tym samym błędem. Ukrycie pola albo ustawienie go tylko do odczytu to natomiast
prezentacja, nigdy kontrola dostępu ([Uprawnienia](#permissions)).

Ta strona jest dla dwóch czytelników: autora instancji, który buduje moduł nakładkowy, i autora
modułu rdzenia, którego formularz przechodzi na ten mechanizm. Wiążące kontrakty są w repozytorium
w `specs/193-admin-form-extensions/contracts/`; gdyby ta strona i kontrakt wydawały się sobie
przeczyć, rację ma kontrakt.

## Co już przeszło na ten mechanizm, a co jest w toku {#status}

Zadeklarowanych jest pięć zestawów pól. Każdy wskazuje moduł, do którego należy rekord (właściciela
zestawu pól), i formularze nad nim. Rodzaj egzekwowany przez serwer jest dopuszczony tylko na
polach z ostatniej kolumny; każde inne pole dopuszcza wyłącznie rodzaje prezentacyjne.

| Zestaw pól (właściciel) | Formularze | Pola dopuszczające rodzaj egzekwowany przez serwer |
| --- | --- | --- |
| `organization` (`organizations`) | `organization.create` (*Nowa organizacja*), `organization.edit` (strona organizacji) | `name` (walidacja); `vatStatus`, `fulfilmentStrategy` (walidacja, uprawnienie zapisu); `orderConfirmationEmails` (walidacja, warunkowa wymagalność, uprawnienie zapisu) |
| `project` (`projects`) | `project.create` (*Nowy projekt*), `project.edit` (*Przegląd* na stronie projektu) | brak — tylko prezentacja |
| `customer_account` (`customer_accounts`) | `customer_account.edit` (strona klienta, deklarowany przez `customers`) | na razie brak; jego jedyna sekcja, `details`, istnieje dla pól slotów |
| `opportunity` (`crm`) | `opportunity.create` (*Nowa szansa*), `opportunity.edit` (strona szansy) | `title`, `valueMode` (walidacja, uprawnienie zapisu); `customerAccountId`, `salesChannelId`, `manualValue`, `expectedCloseDate`, `description` (uprawnienie zapisu) |
| `product` (`catalog`) | `product.edit` (edytor produktu) | `name`, `urlKey`, `description`, `status` (walidacja, uprawnienie zapisu); każdy atrybut, `attributeValues.<kod>` (walidacja) |

Deklaracje są w `packages/contracts/src/`, po jednym pliku na gospodarza: `organization-form.ts`,
`project-form.ts`, `customer-account-form.ts`, `opportunity-form.ts` i `product-form.ts`. Pełną listę
tego, co przyjmuje każde pole, podaje tam `accepts`.

Wciąż w toku, więc na tej stronie nie jako działające zachowanie:

- **Kilka formatów i wzorców na jednym polu.** Gdy dwa moduły zaostrzają jedno pole, serwer egzekwuje
  każdy wzorzec i każdy format, ale wstępna kontrola formularza panelu czyta jeden połączony wzorzec
  i tylko pierwszy format. Podawanie ich jako list oraz pole manifestu `ruleCheckActions` są w
  pull requeście, który jest wciąż otwarty (#2086).
- **Usunięcia danych (erasure).** Zadeklarowanie anonimizacji klienta jako usunięcia danych, tak by
  pola profilu mogły dopuścić walidację, jest otwarte (#2088); zob.
  [Zapisy, których kontrola nie obejmuje](#writes-not-held).

## Jak części do siebie pasują {#how-it-fits-together}

1. Właściciel deklaruje **zestaw pól** — typowane pola jednego rekordu — i jeden lub więcej
   **formularzy panelu** nad nim, w swoim pliku kontraktów, i wymienia oba w swoim manifeście
   (`fieldSets`, `adminForms`).
2. Podczas kompozycji, zanim zarejestruje się pierwszy moduł, rejestr formularzy platformy sprawdza
   każde nadpisanie, kontrolkę i zgodę względem tych deklaracji i przy pierwszym problemie odmawia
   startu, podając moduł, pole i sposób naprawy.
3. `GET /api/v1/admin/effective-forms` zwraca wynik — każdy zadeklarowany formularz z jego
   nadpisaniami, przefiltrowany według tego, które moduły są włączone, z warstwą operatora na wierzchu.
   Obok formularzy zwraca `fieldSets`: dla każdego zestawu pól, którego właściciel jest włączony,
   walidację, `requiredWhen` i `writePermission` obowiązujące na każdym kluczu rdzenia, z tymi samymi
   wartościami, które formularz niesie dla tego klucza. Panel pobiera go raz, obok obecności modułów,
   i nigdy nie dołącza własnej kopii.
4. Ekran gospodarza renderuje się przez admin-kit (`useDeclaredForm`, `DeclaredFormProvider`,
   `DeclaredFormSection`), który nakłada nadpisania, umieszcza pola slotów, oblicza warunki i przed
   wysłaniem sprawdza zaostrzone reguły.
5. Jedno żądanie niesie pola rdzenia oraz, dla każdego modułu slotu, `extensions.<moduleId>`.
6. Wykonuje się polecenie gospodarza. Gdy moduł slotu rzutuje na pole rdzenia, platforma najpierw
   wyprowadza to pole z wartości slotu do danych wejściowych polecenia. W jego fazie `beforeCommit`
   najpierw działa **kontrola reguł pól**, na wartościach, które polecenie zapisuje, a potem hook
   każdego modułu slotu zapisuje jego wartość. Jeden wpis audytu rejestruje zapis i wymienia
   zmienione pola slotów.

Ekran może edytować niektóre klucze rdzenia zestawu pól, nie będąc zadeklarowanym formularzem.
Takim ekranem jest okno członka organizacji: edytuje `email`, `firstName` i `lastName` zestawu
`customer_account`. Taki ekran odczytuje reguły zestawu przez `useEffectiveFieldRules(fieldSetId)`
z admin-kitu, który zwraca `{ rules, status }` z tego samego dostawcy co `useEffectiveForm`. Pole
staje się tylko do odczytu, gdy jego `writePermission` to uprawnienie, którego zalogowanemu
operatorowi brakuje, a przed wysłaniem ekran uruchamia `clientFieldViolations` na kluczach, które
obsługuje. `requiredWhen` każdego modułu jest obliczany osobno i tylko wtedy, gdy każde pole
czytane przez ten warunek jest jednym z tych kluczy; każdy inny warunek zostaje dla serwera. Do takiego ekranu docierają tylko
rodzaje egzekwowane przez serwer. Etykiety, pomoc, pozycje, ukrywanie i nadpisania tylko do odczytu
należą do formularzy. Dopóki `rules` ma wartość `undefined` (właściciel jest wyłączony albo nie
ustawiono żadnej reguły), ekran działa tak jak wcześniej, a serwer nadal egzekwuje każdą regułę
(`specs/193-admin-form-extensions/` D-300.90).

## Przykład roboczy {#the-worked-example}

`backend/src/apps/example/modules/form_extension_fixture/` to moduł nakładkowy wdrożenia `example`,
który używa każdego punktu rozszerzenia na formularzach organizacji, bez żadnej zmiany w module
`organizations`, i nakłada jedną regułę na zestaw pól produktu, bez żadnej zmiany w `catalog`:

| Plik | Co zawiera |
| --- | --- |
| `manifest.ts` | sześć nadpisań (identyfikator podatkowy przemianowany na *NIP*, z maską, `name` ograniczone do 80 znaków, e-maile potwierdzeń zamówień wymagane dla organizacji zwolnionej z VAT, `fulfilmentStrategy` ukryte na stronie organizacji, `vatStatus` zmienialne tylko z uprawnieniem `organizations:change-tax-id`, `name` produktu ograniczone do 120 znaków w każdym zakresie), tabelę poboczną modułu, przełącznik aktywacji |
| `backend.ts` | hook zapisu pól slotów z rzutowaniem wzorca zastąpienia, loader, który podaje wartości slotów formularzowi |
| `hooks/profile.ts` | schemat slotu, zapis i odczyt zapisanej polityki, którego używa kontrola zgodności rzutowania |
| `admin/index.tsx` | dwa pola slotów i jedno zachowanie |
| `admin/behaviours/tax-id-mask.ts` | maskę wprowadzania identyfikatora podatkowego |
| `i18n/en.json`, `i18n/pl.json` | etykiety i pomoc, które wskazują jego nadpisania i sloty |

**Jest dostarczany wyłączony** (ustawienie `form_extension_fixture.enabled`): reguła wiąże każdy
zapis swojego pola, więc włączony moduł odrzucałby długą nazwę organizacji lub produktu w każdej
instancji `example`. Jego testy, które możesz skopiować, są w `backend/test/integration/overlay/`:
`form-extension-fixture-parity.test.ts` (każda reguła organizacji odrzuca tak samo w formularzu, w
API panelu, w imporcie i w wywołaniu portu), `-product-parity.test.ts` (nazwa produktu odrzucana
tak samo przez `product.update` w zakresie globalnym i przez zapis zakresowy w zakresie kanał ×
język: w zapisie edytora produktu, w API panelu, w wierszu importu produktów i w porcie poleceń
katalogu), `-off-state.test.ts` (po wyłączeniu odpowiedzi i wiersze audytu są
bajt w bajt takie jak w rdzeniu), `-replacement.test.ts` i `-merge.test.ts`.

Nie pokazuje podmiany kontrolki wejściowej: żadne pole organizacji dopuszczające `control` nie ma
typu wartości, który wytwarza kontrolka platformy.

## Dodanie pola do formularza rdzenia: pola slotów {#slot-fields}

Pole slotu to własne pole twojego modułu, umieszczone w formularzu właściciela, przechowywane przez
twój moduł i zapisywane jednym żądaniem formularza.

**Część panelu** to wkład w warstwie panelu twojego modułu. Wskazuje zestaw pól i, opcjonalnie,
formularze; klucz lokalny dla twojego modułu; typ wartości; **punkt zaczepienia** — klucz pola
(`before` albo `after`), klucz sekcji (`start` albo `end`) albo zakładkę rekordu, którą dodaje twój
moduł (`start` albo `end`, [niżej](#slots-on-a-contributed-tab)); oraz całkowitą wagę:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/admin/index.tsx -->

```tsx
    {
      fieldSet: 'organization',
      forms: ['organization.create'],
      key: 'customerNumber',
      type: 'string',
      anchor: { field: 'taxId', position: 'after' },
      weight: 0,
      labelKey: 'forms.customerNumber.label',
      helpKey: 'forms.customerNumber.help',
      component: () => import('./fields/CustomerNumberField.js'),
    },
```

W żądaniu pole nazywa się `<moduleId>.<key>` — tutaj `form_extension_fixture.customerNumber`.
Kolejność jest deterministyczna: pola rdzenia w zadeklarowanej kolejności po nadpisaniach, potem
sloty przy każdym punkcie zaczepienia według wagi, identyfikatora modułu i klucza. Dwa moduły przy
tym samym punkcie zaczepienia, pozycji i wadze są porządkowane tą regułą rozstrzygania i zgłaszane
jako ostrzeżenie `ambiguous-slot-order`. Slot może zaczepić się o klucz rdzenia, sekcję albo slot
własnego modułu, nigdy o slot innego modułu. `requiredPermission` ukrywa slot przed
administratorem, który tego uprawnienia nie ma; `visibleWhen` pokazuje go tylko, gdy warunek jest
spełniony. W formularzu edycji slot jest renderowany tylko wtedy, gdy odczyt gospodarza zwrócił
klucz `extensions` twojego modułu, więc moduł, którego odczyt nie zwraca — bo nie włączył odczytów
panelu albo chroni je uprawnienie odczytu, którego administrator nie ma — nie pokazuje slotu. Wkład
nie zawiera własnego kodu uprawnienia: gdzie trafia każdy z nich, mówi sekcja
[Uprawnienia](#permissions).

**Część serwerowa** to hook `beforeCommit` na zapisujących gospodarza, który platforma buduje za
ciebie funkcją `fieldSlotHook` (`@endora-commerce/platform/kernel`):

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/backend.ts -->

```ts
    fieldSlotHook({
      id: 'organization-profile',
      on: [ORGANIZATION_HOOKABLE_ACTIONS.create, ORGANIZATION_HOOKABLE_ACTIONS.adminPatch],
      schema: ProfileSliceSchema,
      writePermissions: { customerNumber: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION },
      write: writeProfile,
```

Wywołanie ciągnie się dalej `projects`, rzutowaniem wzorca zastąpienia, pokazanym [niżej](#replacement-pattern).

Parsuje fragment, który dostał twój moduł, względem `schema` i odrzuca błędny kodem
`422 FIELD_SLOT_INPUT_INVALID`, z każdą ścieżką w postaci `extensions.<moduleId>.<key>`. Potem
wywołuje `write` w transakcji samego polecenia gospodarza, sprawdza `writePermissions` dla kluczy,
które się zmieniły, i dopisuje nazwy zmian do wpisu audytu gospodarza. Schemat musi przyjmować `{}`
i każdy fragment z jednym kluczem — wartość slotu nigdy nie jest wymagana, bo operator może slot
ukryć, a ukryte pole nigdy nie jest wysyłane:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/hooks/profile.ts -->

```ts
export const ProfileSliceSchema = z.strictObject({
  customerNumber: z
    .string()
    .regex(CUSTOMER_NUMBER_PATTERN, 'A customer number is 1–20 capital letters, digits and hyphens, starting with a letter.')
    .nullable()
    .optional(),
  dispatchPolicy: z.enum(DISPATCH_POLICIES).nullable().optional(),
});
```

Schemat, który odrzuca `{}`, rzuca błąd już podczas rejestracji modułu. Kontrola obejmująca dwa
klucze należy do `write`, które odrzuca zapis przez
`fieldSlotInputInvalid(moduleId, [{ key, message }])` z `@endora-commerce/platform/kernel`.

**Przechowywanie i odczyt.** Przechowuj wartość w tabeli pobocznej należącej do twojego modułu albo
w zadeklarowanych kolumnach rozszerzeń ([Rozszerzenia przez tabele poboczne](./side-table-extensions.md),
[Zadeklarowane kolumny rozszerzeń](./schema-extensions.md)). Formularz odczytuje ją ze szczegółów
gospodarza w panelu z `?extensions=<moduleId>`, które obsługuje loader tabeli pobocznej, gdy włączy
to przez `adminReads: true`:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/backend.ts -->

```ts
  ctx.entityExtensionLoaders([
    {
      host: FORM_EXTENSION_FIXTURE_HOST,
      schema: ProfileReadSchema,
      adminReads: true,
      load: async (ids, { em }) => {
        const rows = await em.find(FormExtensionFixtureProfile, { organizationId: { $in: [...ids] } });
        // A null column can hydrate as an absent property; the wire says `null`.
        return new Map(
          rows.map((row) => [row.organizationId, { customerNumber: row.customerNumber ?? null, dispatchPolicy: row.dispatchPolicy ?? null }]),
        );
      },
    },
  ]);
```

Obsługiwany moduł bez wartości dla rekordu zwraca pod swoim kluczem `null`; brak klucza oznacza, że
moduł nie jest tam obsługiwany. Moduł nie może obsługiwać jednego gospodarza jednocześnie przez loader
i przez zadeklarowane kolumny, które włączają odczyty panelu (`loader-and-columns-on-one-host`).

**Jedno żądanie, jeden zapis.** Pole slotu nie jest uczestnikiem sesji zapisu: jego wartość jedzie
we własnym żądaniu gospodarza, `extensions: { "<moduleId>": { "<key>": value } }`, a polecenie
gospodarza zapisuje rekord i wartość slotu w jednej transakcji albo wcale. Klucz, którego nie
zgłasza żaden włączony moduł, jest odrzucany kodem `422 COMMAND_EXTENSION_UNCLAIMED`. Na stronie,
której fakty zapisują się każdy osobno — na stronie szansy i w *Przeglądzie* strony projektu — każde
pole slotu edytuje się w miejscu, z własnym przyciskiem *Zapisz*, który wysyła ten jeden klucz pod tokenem
współbieżności gospodarza (`If-Match` dla szansy, `version` w treści dla projektu), więc równoczesny
zapis innego klucza dostaje `409`. W edytorze produktu wartość slotu należy do produktu i jest
zapisywana tylko w zakresie globalnym, przez `product.update`, jednym zapisem edytora; w zakresie
kanału albo kanału i języka pole slotu pokazuje wartość produktu tylko do odczytu. Na stronie
klienta pola slotów są tylko do odczytu, z komunikatem wyjaśniającym powód, dopóki zapisane pole
niestandardowe klienta ma klucz `extensions`, bo trasa odrzuca wtedy każdą wartość slotu kodem
`422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`.

**Po wyłączeniu** pól slotów twojego modułu nie ma w formularzu, żadne żądanie nie niesie jego
klucza, a odpowiedzi i wiersze audytu gospodarza są takie, jakie byłyby bez niego. Zapisane wartości
zostają i wracają po włączeniu.

### Na zakładce, którą dodaje twój moduł {#slots-on-a-contributed-tab}

Slot może być zaczepiony nie o klucz ani sekcję, lecz o jedną z zakładek rekordu, które dodaje twój
moduł: `anchor: { tab, position }`, gdzie `tab` to identyfikator zakładki, a `position` to `start`
albo `end`. Pole renderuje się wtedy na tej zakładce, nie w formularzu, a mimo to jego wartość nadal
jedzie w jednym żądaniu gospodarza i zapisuje ją jeden przycisk *Zapisz* gospodarza. Oferuje to
tylko gospodarz, który wymienia formularz w `slotForms` swojego wpisu w `RECORD_TAB_HOSTS`: dziś
strona organizacji (`organization.edit`), strona klienta (`customer_account.edit`) i edytor produktu
(`product.edit`). Zawęź `forms` slotu do tych formularzy. Panel twojej zakładki umieszcza pola przez
`<ContributedTabFields />` z `@endora-commerce/admin-kit/components`, który renderuje dokładnie te
sloty twojego modułu, które są zaczepione o tę zakładkę, w kolejności wynikającej z punktu
zaczepienia: `start` przed `end`, potem waga, potem klucz, a po każdym sloty twojego modułu
zaczepione o niego. Pola są tylko do odczytu, nieobecne i edytowane w miejscu na tych samych
zasadach co gdziekolwiek indziej w formularzu. Gdy serwer odrzuci któreś z nich, gospodarz otwiera
jego zakładkę i ustawia fokus na polu, niezależnie od zakładki, z której operator zapisał. W
*Układzie formularzy* taki slot jest wymieniony pod nazwą swojej zakładki i oferuje etykietę, pomoc
i ukrycie, ale nie pozycję: jego miejscem jest zakładka. `check:admin-forms` odrzuca zaczepienie o
zakładkę, której twój moduł nie dodaje, albo na formularzu, którego gospodarz zakładki nie wymienia,
jako `unknown-anchor-tab`.

Samą zakładkę — jej deklarację przez `recordTabComponent`, ekrany, które ją przyjmują, jej
położenie, adres i to, kiedy jej własna treść zapisuje się sama, a kiedy dołącza do przycisku Zapisz
gospodarza — opisuje strona [Zakładki rekordów w panelu](./admin-record-tabs.md). Jej część
[Pola encji gospodarza na dodanej zakładce](./admin-record-tabs.md#host-entity-fields) mówi, którzy
gospodarze wymieniają formularz w `slotForms` i dlaczego szansa sprzedaży i projekt tego nie robią.

## Dostosowanie pola rdzenia: nadpisania {#field-overrides}

Nadpisanie pola to dane w manifeście twojego modułu. Wskazuje `<fieldSet>.<fieldKey>`, opcjonalnie
zawężone do wybranych formularzy, i niesie wymagane `reason` dla raportu rozbieżności:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/manifest.ts -->

```ts
  formOverrides: [
    {
      target: 'organization.taxId',
      labelKey: 'forms.taxId.label',
      helpKey: 'forms.taxId.help',
      // The admin layer masks the input; the tax ID invites no `validation`, so
      // the mask binds the form only (FR-044).
      maskEnforced: false,
      reason: 'Polish operators know the tax ID as NIP; the form says so and masks the input.',
    },
    {
      target: 'organization.name',
      validation: { maxLength: FORM_EXTENSION_FIXTURE_NAME_MAX },
      reason: 'The ERP holds 80 characters of a name; a longer one would be cut on export.',
    },
    {
      target: 'organization.orderConfirmationEmails',
      requiredWhen: { field: 'vatStatus', op: 'equals', value: 'vat_exempt' },
      reason: 'A VAT-exempt customer’s order confirmations go to its own accounts office, so one address is required.',
    },
    {
      // Issue #2103 — a `writePermission`: the field-set half of the guard an
      // administrator must hold, asked of `admin_roles` on every write that
      // changes the field.
      target: 'organization.vatStatus',
      writePermission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION,
      reason: 'The VAT status is part of the tax identity, so only an administrator who may change the tax ID changes it.',
    },
    {
      // The replacement pattern (US5): the dispatch policy slot takes this
      // field's place on the Organization page.
      target: 'organization.fulfilmentStrategy',
      forms: ['organization.edit'],
      hidden: true,
      reason: 'Replaced on the Organization page by the dispatch policy, which projects onto it.',
    },
    {
      // A rule on a product field (T072): `product.update`, the scoped save and
      // every other writer of a product name, at every scope.
      target: 'product.name',
      validation: { maxLength: FORM_EXTENSION_FIXTURE_PRODUCT_NAME_MAX },
      reason: 'The ERP holds 120 characters of a product name, in every channel and language; a longer one would be cut on export.',
    },
  ],
```

Każda właściwość to jeden **rodzaj nadpisania** i każda musi być w `accepts` pola:

| Rodzaj | Skutek | Gdzie egzekwowany |
| --- | --- | --- |
| `labelKey`, `helpKey`, `placeholderKey` | tekst z własnego pakietu tłumaczeń twojego modułu, w `en` i `pl` | formularz |
| `position` | `section` albo `before` / `after` innego pola | formularz |
| `default`, `readOnly`, `hidden`, `visibleWhen` | prezentacja | formularz |
| `control` | inna [kontrolka wejściowa](#input-controls) | formularz oraz serwer dla formatu, który z niej wynika |
| `maskEnforced` | mówi, czy maskę uzupełnia serwerowy `pattern` (rodzaj `behaviour`) | raport rozbieżności |
| `validation` | `required`, `minLength`, `maxLength`, `min`, `max`, `pattern`, `options`, `format` — wyłącznie zawężające regułę rdzenia | **każdy zapis** |
| `requiredWhen` | wymagane, dopóki spełniony jest warunek | **każdy zapis** |
| `writePermission` | kod uprawnienia potrzebny administratorowi do zmiany pola | **każdy zapis** |

Kompozycja, zanim zarejestruje się pierwszy moduł, odrzuca nadpisanie rodzaju, którego pole nie
dopuszcza (`override-not-accepted`), `hidden` na polu wymaganym przez rdzeń
(`hidden-required-field`), regułę luzującą rdzeń (`override-loosens-rule`), dwa moduły ustawiające
ten sam rodzaj prezentacyjny na jednym polu (`override-conflict`), zaostrzenia, których razem nie
spełnia żadna wartość (`override-contradiction`), `hidden` na polu wymaganym w formularzu tworzenia
(`required-not-fillable`) oraz zaostrzenie odrzucające wartość, którą zapisuje sam system
właściciela (`rule-excludes-system-value`, zob. [Wartości systemowe](#system-values)). Każda odmowa
podaje moduł, zestaw pól, pole i sposób naprawy. Zaostrzenia dwóch modułów na jednym polu łączą się
koniunkcją. `check:admin-forms` dodaje jedyną odmowę, której kompozycja nie widzi: pole `readOnly`
wymagane w formularzu tworzenia, którego nie wyprowadza żadne zachowanie tego samego modułu.

Zaostrzona reguła **nie działa wstecz**. Utworzenie obejmuje każde pole, które zapisuje; zmiana
obejmuje pole tylko wtedy, gdy je zmienia albo czyści — a pole z `requiredWhen` także wtedy, gdy
zmiana dotyczy pola, które czyta warunek. Rekord zapisany przed regułą pozostaje edytowalny w
pozostałych polach. Gdy kilka modułów ustawia `requiredWhen` na jednym polu, warunek każdego modułu
jest obejmowany osobno: zmiana pola, które czyta tylko twój warunek, obejmuje twój warunek, a nie
warunki pozostałych. Pole jest wymagane, gdy którykolwiek objęty warunek jest spełniony. Efektywne
formularze zwracają warunki po jednym na moduł jako `requiredWhenConditions`, a zestaw panelu
sprawdza je przed wysłaniem w ten sam sposób.

**Po wyłączeniu** nadpisań twojego modułu nie ma: formularz renderuje pole rdzenia, a serwer
egzekwuje tylko regułę rdzenia.

### Elementy rodziny {#family-members}

Rodzina to jeden klucz, który oznacza wartości nieznane właścicielowi z góry: atrybuty produktu to
`product.attributeValues.*`, a jeden atrybut jest **elementem** rodziny,
`product.attributeValues.color`. Element to dane — atrybut istnieje, bo ktoś go zdefiniował — więc
nadpisanie elementu ocenia się według `accepts` jego rodziny, nigdy według listy elementów. Kompozycja
nie sprawdza, czy element istnieje.

- **Gdzie działa.** Bez `forms` nadpisanie elementu działa w każdym formularzu, który pokazuje jego
  rodzinę, tak jak nadpisanie zadeklarowanego klucza działa w każdym formularzu, który pokazuje ten
  klucz.
- **Etykieta i pomoc** zastępują własne teksty elementu (w edytorze produktu: nazwę atrybutu).
  Etykieta i pomoc samej rodziny to nagłówek i opis całej grupy. Nie są przenoszone na jej elementy.
- **Pozycja** przenosi element przed inny element tej samej rodziny albo za niego, i nigdzie
  indziej. Kompozycja odrzuca pozycję elementu, która wskazuje sekcję (`unknown-section`),
  zadeklarowany klucz, element innej rodziny albo sam element (`unknown-field`), i nadal odrzuca
  zadeklarowany klucz umieszczony obok elementu.
- **Co dostaje formularz.** `GET /api/v1/admin/effective-forms` podaje element na liście `members`
  formularza, obok `fields`, z warstwą obowiązującą dla jego etykiety, pomocy i pozycji. Formularz
  bez nadpisania elementu nie ma listy `members`, więc jego odpowiedź i jej `ETag` się nie zmieniają.
  Panel administracyjny ustawia pokazywane elementy tą samą funkcją układu co każdy formularz
  (`declaredFamilyMembers` w `@endora-commerce/admin-kit/lib`) i pomija pozycję, której kotwicy nie
  pokazuje.
- **Walidacja** dotyczy jednego elementu: `product.attributeValues.tagline` z `maxLength` albo
  `pattern`, albo `options`. Kompozycja odrzuca `validation` na kluczu samej rodziny,
  `product.attributeValues.*` (`override-not-accepted`, ze wskazaniem elementu jako rozwiązania):
  typ atrybutu to dane — tekst, liczba, tak/nie, lista — więc jednej reguły dla wszystkich atrybutów
  nie dałoby się egzekwować. `validation` elementu jest podawana w jego wpisie na liście `members`.
  Reguła obejmuje każdy zapis atrybutu: utworzenie, aktualizację i edycję zbiorczą, zapis edytora i
  import wartości w zakresie globalnym, kanału oraz kanału × języka, duplikowanie i kopiowanie do
  innych kanałów. Atrybut z wartością dla każdego języka jest sprawdzany język po języku, a atrybut
  pusty we wszystkich językach nie ma wartości. Aktualizacja jest sprawdzana tylko dla atrybutów,
  które zmienia (`changedAttributeKeys`, które porównuje wartości kanonicznie, więc mapa języków
  wysłana ponownie z kluczami w innej kolejności nie jest zmianą), a zmieniony element jest
  sprawdzany we wszystkich swoich językach: element to jeden klucz. Ograniczenie długości albo
  `pattern` dotyczy tylko wartości tekstowych, więc element liczbowy, logiczny albo z datą nigdy nie
  jest nim sprawdzany; typy atrybutów to dane, więc kompozycja o tym nie ostrzega.
- **Bez `required` na elemencie** (w każdej rodzinie). Kompozycja odrzuca nadpisanie elementu,
  którego `validation` ustawia `required` (`override-not-accepted`). To, czy element dotyczy
  rekordu, to dane: produkt, którego zestaw atrybutów nie zawiera atrybutu, nie ma dla niego
  wartości, a utworzenie sprawdza każdą obowiązującą regułę, więc `required` na elemencie
  odrzucałoby każde utworzenie, upsert przez klucz API i duplikowanie takiego produktu. Rozwiązaniem
  jest reguła obecności samego właściciela — dla atrybutu jego ustawienie **Wymagany** w zestawie
  atrybutów. `minLength`, `maxLength`, `pattern` i `format` na elemencie są przyjmowane. Edytor produktu pokazuje
  odmowę przy polu atrybutu. Przeniesienie zapisanych wartości pod nowy klucz przez konektor
  `catalog` (`catalogAttributeValueKeyPort.renameValueKey`) działa poza Command Bus i nie jest
  sprawdzane ([Zapisy, których kontrola nie obejmuje](#writes-not-held)).
- **Element, który już nie istnieje.** Edytor produktu nic nie pokazuje dla elementu, którego produkt
  nie ma. Gdy atrybut w ogóle już nie istnieje, powiadomienie zakładki *Atrybuty* go wymienia, a
  także wymienia element, który zostaje na swoim miejscu, bo atrybut, obok którego go umieszczono,
  już nie istnieje.

## Podmiana kontrolki wejściowej {#input-controls}

Kontrolki platformy to `platform.text`, `textarea`, `email`, `tel`, `url`, `number`, `integer`,
`decimal`, `switch`, `select`, `multiselect`, `date`, `country` i `color` (`PLATFORM_INPUT_CONTROLS` w
`@endora-commerce/contracts`). `control` w nadpisaniu wybiera jedną z nich dla pola, które dopuszcza
`control`, jeśli typ wyniku kontrolki pasuje do typu wartości pola — `platform.tel` na polu
tekstowym pasuje, `platform.number` na polu tekstowym jest odrzucane kodem `control-type-mismatch`.
Kontrolka z formatem (`email`, `tel`, `url`, `country`, `color`) sprawia, że serwer egzekwuje ten
format przy każdym zapisie.

Moduł może udostępnić własną kontrolkę: deklaruje ją w `inputControls` swojego manifestu,
eksportuje komponent w `controls` swojej warstwy panelu i rejestruje serwerowy walidator swojego
formatu przez `ctx.fieldFormats([{ id: '<moduleId>.<name>', validate }])`. Zadeklarowany format, którego
nikt nie waliduje, kończy kompozycję odmową (`format-without-validator`). Dopóki ten moduł jest
wyłączony, pole wraca do własnej kontrolki, a format przestaje być egzekwowany.

## Maski i wartości wyprowadzane {#behaviours}

Zachowanie to kod warstwy panelu w `fieldBehaviours`: `mask`, która przepisuje dane w trakcie
wpisywania, albo `derive`, które wypełnia jedno pole na podstawie innych. Ogranicza tylko formularz
— serwer nigdy go nie wykonuje:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/admin/behaviours/tax-id-mask.ts -->

```ts
export default {
  mask: (raw: string): string => raw.replace(/[\s.-]+/gu, '').toUpperCase(),
};
```

Maska, która ma obowiązywać także import, potrzebuje obok siebie `pattern` w nadpisaniu z
`validation`, a nadpisanie mówi, który to przypadek, przez `maskEnforced`. Wyprowadzenie wypełnia
pole docelowe tylko, dopóki operator go nie edytował. W formularzu edycji zapisuje tylko, dopóki
któreś z pól źródłowych różni się od wczytanej wartości, więc otwarcie rekordu nigdy nie przepisuje
zapisanej wartości. Pole tylko do odczytu, które wyprowadza zachowanie tego samego modułu, jest
wysyłane z wartością wyprowadzoną.

Zachowanie musi też trzymać się wiersza zachowań w tabeli ([Kto może co zrobić](#trust)), a jego
pole docelowe musi akceptować `behaviour`. Własne pole slotu modułu zawsze je akceptuje.
`check:admin-forms` i `endora generate` odrzucają zachowanie, które łamie którąś z tych reguł:
`foreign-behaviour`, `behaviour-not-granted` albo `behaviour-not-accepted`. Admin-kit pomija takie
zachowanie w czasie działania i nigdy go nie wczytuje. W trybie deweloperskim zapisuje też
ostrzeżenie.

## Co egzekwuje serwer {#server-enforcement}

### Każdy zapis przez Command Bus jest objęty kontrolą {#every-bus-write-is-held}

**Kontrola reguł pól** działa jako pierwsza w fazie `beforeCommit` każdego **zapisującego** zestaw
pól, przed jakimkolwiek hookiem modułu i poza kolejnością hooków. Zapisujący to polecenie, które
właściciel rejestruje przez `ctx.fieldSets(…)`, z czystym rzutowaniem danych hooka polecenia na
wartości pól, które zapisuje. Zadeklarowana akcja z hookami jest zapisującym razem ze swoimi
hookami; polecenie, które nie może mieć hooków — każdy zapis produktu w edycji masowej,
finalizacja scalania, utworzenie organizacji osobistej — jest rejestrowane jako zapisujący
**objęty tylko kontrolą reguł**: kontrola go wiąże, a żaden hook modułu nie może się do niego
podpiąć. Reguła wiąże więc tak samo formularz panelu, API panelu, import, opublikowany port i
workera.

Każdy właściciel utrzymuje **wyprowadzany test zapisujących**, który zbiera każdą akcję, jaką jego
kod przekazuje do Command Bus, i każdą metodę opublikowanego portu, która zapisuje w transakcji
wywołującego, i kończy się błędem, jeśli któraś nie jest zarejestrowanym zapisującym, wpisem rejestru
wyjątków z uzasadnieniem albo pozycją oznaczoną jako niezapisująca zestawu pól:
`organization-writer-completeness.test.ts`, `project-writer-completeness.test.ts`,
`opportunity-writer-completeness.test.ts`, `customer-account-field-set.writers.test.ts` i
`product-writers.test.ts`, każdy w `src/backend/forms/` swojego modułu.

Co kontrola robi z zapisem:

| Aktor zapisu | Walidacja i warunkowa wymagalność | Uprawnienie zapisu |
| --- | --- | --- |
| administrator | egzekwowane | sprawdzane względem uprawnień administratora, dla pól zmienianych przez zapis |
| powiązany klucz API | egzekwowane | odrzucane (`reason: api-key-scopes-unresolved`): zakresy klucza nie docierają jeszcze do polecenia |
| system (worker, import, wywołanie zwrotne integracji) | egzekwowane | niesprawdzane |
| kupujący działający we własnym imieniu albo polecenie storefrontu deklarujące `buyerSelfService` swoim uprawnieniem | **pomijane** | **pomijane** |

Od 0.114.0 deklaracja nie jest flagą. Jest uprawnieniem, które jądro wydaje dla akcji wymienionej w
`buyerSelfServiceActions` manifestu modułu, a moduł pobiera je przez `ctx.buyerSelfServiceGrant(action)`.
Szyna poleceń odrzuca każdą inną deklarację, w tym samo `true`, z
`500 COMMAND_BUYER_SELF_SERVICE_UNBOUND` ([Szyna poleceń](./command-bus.md#command-middleware)).

Naruszenie odrzuca polecenie kodem `422 FIELD_RULE_VIOLATION` — albo `403 FIELD_WRITE_FORBIDDEN`,
który ma pierwszeństwo, gdy zachodzą oba — z `details: [{ path, code, params, message }]`, po
jednym wpisie na pole, w języku żądania. `code` to jedna z wartości `FIELD_RULE_CODES`: `required`,
`too_short`, `too_long`, `below_min`, `above_max`, `not_an_option`, `pattern` albo `format`.
Odrzucone polecenie nic nie zapisuje, nie tworzy wpisu audytu i niczego nie kolejkuje.

Wiersz importu produktów jest odrzucany tak samo i również wskazuje pole: `catalogBulkImportPort`
zgłasza go jako błąd wiersza z `code: 'FIELD_RULE_VIOLATION'` i tymi samymi `details` (`path`,
`code`, `params`), każdy z kolumną CSV (`column`), gdy ścieżce odpowiada jedna komórka wiersza. Nie
jest to odrzucona komórka w `fieldErrors`: reguła odrzuca cały wiersz, więc nic z niego nie zostaje
zapisane.

Dla wartości edytora produktu przypisanych do zakresów reguły obowiązują w każdym zakresie, w którym
wartość jest zapisywana, a zaostrzone `required` wiąże tylko wartość globalną, bo brak wartości
kanału albo języka oznacza wartość dziedziczoną.

### Scalanie organizacji jest odrzucane już na starcie {#merge}

Scalanie dwóch organizacji ustala wartości organizacji, która zostaje, w chwili startu, więc to
start jest zapisującym tego wyniku. `organization.merge.start` rzutuje wartości organizacji, która
zostaje, po wyborach operatora oraz sumę obu list e-maili potwierdzeń zamówień i podlega regułom tej
organizacji:

- wybrana wartość łamiąca zaostrzoną regułę jest odrzucana kodem `422 FIELD_RULE_VIOLATION`, a
  zmienione pole, do którego administrator nie ma uprawnienia zapisu — kodem
  `403 FIELD_WRITE_FORBIDDEN`. Nic nie jest zapisywane, blokowane, zamrażane ani kolejkowane. Ekran
  scalania pokazuje odmowę przy wyborze dla tego pola i proponuje wartość organizacji, która zostaje;
- suma e-maili nie jest wyborem, ale też podlega regułom: jej odmowa pojawia się w wierszu tylko do
  odczytu *E-maile potwierdzeń zamówień (połączone)*, który podaje sposób naprawy — popraw listę
  odbiorców albo niech scalanie rozpocznie administrator mający to uprawnienie;
- `organization.merge.finalize` jest zapisującym objętym tylko kontrolą reguł, związanym walidacją,
  jako ostatnie zabezpieczenie. Reguła, która zaczęła obowiązywać między startem a finalizacją,
  zostawia scalanie w stanie *Wymaga uwagi*, a *Wznów* kończy je, gdy reguła dopuści wartość albo
  jej moduł zostanie wyłączony;
- `organizationCommandPort.startMerge` działa z aktorem wywołującego: administrator podlega temu
  samemu co na ekranie, wywołanie systemowe — tylko walidacji.

Ekran scalania nie blokuje jeszcze z góry wyboru, którego administrator nie może dokonać; kontrolą
jest odmowa na starcie.

### Organizacje osobiste nazywają się jak osoba {#personal-organisations}

Kupujący bez firmy dostaje organizację osobistą, a każda ścieżka, która ją tworzy, wykonuje jedno
polecenie, `organization.personal.provision` — zapisującego zestawu pól organizacji objętego tylko
kontrolą reguł. Zapisuje wyłącznie `name`, `status`, `vatStatus`, `registeredAddress` i `taxId`,
więc żadna reguła na innym polu nie może go odrzucić. Jego `name` jest wyprowadzane z osoby: imię i
nazwisko, a bez nich — część adresu e-mail przed `@`.

**Wdrożenie, które zaostrza `name`, musi dopuszczać tak wyprowadzone nazwy.** Rejestracja w
storefroncie i logowanie federacyjne to działania kupującego we własnym imieniu i pomijają kontrolę.
Wywołanie systemowe `customerAccountCommandPort.createStandalone` bez uprawnienia `buyerSelfService`,
opublikowany port naprawczy `ensureForCustomerAccount` oraz wykonane przez operatora odłączenie do
organizacji osobistej podlegają regułom: wyprowadzona nazwa łamiąca regułę odrzuca je kodem
`422 FIELD_RULE_VIOLATION` dla `name`. Stałe wartości zapisywane przy tworzeniu nigdy nie są
sprawdzane względem uprawnienia zapisu — za wybór aktora uchodzi tylko wyprowadzona nazwa — więc
odłączenie nigdy nie jest odrzucane dlatego, że operator nie może ustawić `vatStatus`.

### Wartości zapisywane przez system: `systemValues` {#system-values}

Deklaracja pola może wymieniać `systemValues`, stałe wartości zapisywane przez ścieżki samego
właściciela: `vat_payer` w `vatStatus` organizacji (organizacja osobista) i `computed` w `valueMode`
szansy (szansa tworzona automatycznie). Kompozycja odrzuca zaostrzenie, które by jedną z nich
odrzucało, kodem `rule-excludes-system-value`, podając moduł, pole i wartość — wdrożenie nie może na
przykład zawęzić `vatStatus` do opcji bez `vat_payer`. Usuń tę wartość z zaostrzenia, zamiast
oczekiwać, że ścieżka systemowa skończy się błędem.

### Szanse sprzedaży tworzone automatycznie {#automatic-opportunities}

Gdy CRM sam tworzy szansę dla złożonego zamówienia albo zapytania ofertowego, wykonuje
`crm.opportunity.create` jak każdy inny zapis, a zaostrzona przez wdrożenie reguła go wiąże. Tytuł
jest wyprowadzany: *`<numer dokumentu>` — `<nazwa organizacji>`*, przycięty do 200 znaków, albo sam
numer dokumentu, gdy organizacja nie ma nazwy. **Reguła `title` wdrożenia musi dopuszczać obie
postacie.** Wyprowadzony tytuł podlega walidacji, nigdy uprawnieniu zapisu.

Gdy reguła go odrzuci, dokument zostaje bez szansy i nic nie ponawia próby:

- API zapisuje w logu na poziomie `warn` wynik `refused-by-field-rule`, z rodzajem i identyfikatorem
  dokumentu oraz `details` odmowy;
- domyślny opiekun handlowy organizacji dostaje powiadomienie `opportunity_auto_create_refused` z
  numerem dokumentu i odnośnikiem do zamówienia albo zapytania ofertowego — ale **tylko** wtedy, gdy
  domyślny opiekun handlowy istnieje, ma dostęp do organizacji, a moduł `admin_notifications` jest
  włączony. W przeciwnym razie jedynym śladem jest log z poziomem `warn`.

Operator tworzy szansę ręcznie, gdy reguła albo dane na to pozwolą.

### Zastąpione pole rdzenia {#replaced-core-field}

Gdy moduł slotu rzutuje na pole rdzenia ([wzorzec zastąpienia](#replacement-pattern)), platforma
wyprowadza wartość rdzenia z wartości slotu we własnym poleceniu gospodarza, przed `run`. Opisana
wyżej kontrola reguł pól widzi wyprowadzoną wartość jak wysłaną i sprawdza ją wobec aktora. Odmowa
dotycząca tej wartości jest zgłaszana pod ścieżką slotu, z `projectedOnto` wskazującym klucz rdzenia.
Wartość rdzenia niezgodna z wartością slotu jest odrzucana własnym kodem modułu slotu.

### Zapisy, których kontrola nie obejmuje {#writes-not-held}

Kilka zapisów nie podlega kontroli i żadnego z nich reguła wdrożenia nie może odrzucić — celowo:

- **Anonimizacja organizacji osobistej** zapisuje poza Command Bus; to utrzymywane odstępstwo,
  śledzone w #2039. Przeniesienie jej do Command Bus, jako usunięcia danych, czeka na tę sprawę.
- **Zmiana klucza zapisanych wartości atrybutu w katalogu** to zapis przez port poza Command Bus,
  który przenosi wartości pod nowy klucz bez ich zmiany.
- **Anonimizacja klienta** (`customer_account.anonymized`) działa w Command Bus i nie jest
  zarejestrowanym zapisującym. Jest to bezpieczne tylko dlatego, że pola profilu klienta dopuszczają
  wyłącznie rodzaje prezentacyjne, więc nie ma reguły, którą mogłaby złamać. Zadeklarowanie jej jako
  **usunięcia danych**, tak by te pola mogły dopuścić walidację, jest w toku (#2088).

Od konstytucji 4.7.0 zasada XV wprost podaje obie granice: **usunięcie danych** (erasure), które
deklaruje moduł będący właścicielem encji — usunięcie albo nadpisanie danych osobowych w celu
spełnienia obowiązku prawnego albo retencyjnego — nigdy nie jest odrzucane przez zawężoną regułę,
warunkową wymagalność ani uprawnienie zapisu, a nadal przechodzi przez Command Bus i jest
audytowane; a polecenie, które przywraca stan dopuszczony przez regułę (cofnięcie) albo przenosi
zapisane wartości pod nowy klucz bez zmian (zmiana klucza), jest **odwróceniem**, a nie zapisem
nowych wartości.

Od 0.114.0 zadeklarowanego usunięcia danych nie odrzuca też middleware poleceń `admit` obejmujące
wszystko ani prefiksowe; wstrzymać je może tylko `admit`, które wymienia jego akcję dokładnie
([Middleware poleceń](./command-bus.md#command-middleware)). Dotyczy to tylko polecenia usunięcia
danych uruchamianego przez moduł, który je zadeklarował: deklaracja `erasures` daje też modułowi po
jednym **uprawnieniu do usunięcia danych** na akcję, które pobiera przez `ctx.erasureGrant(action)` i
ustawia jako `Command.erasure`. Szyna poleceń odrzuca zadeklarowane usunięcie danych bez uprawnienia,
a także uprawnienie na każdym innym poleceniu, z kodem `COMMAND_ERASURE_UNBOUND`. Polecenia, które
usunięcie danych uruchamia jako podrzędne, nie potrzebują własnego uprawnienia.

## Wzorzec zastąpienia {#replacement-pattern}

Wdrożenie czasem potrzebuje, by pole rdzenia przechowywało wartość innego **typu** — wybór z
własnej listy tam, gdzie rdzeń ma wolny tekst, wartość ustrukturyzowaną tam, gdzie rdzeń ma jeden
napis. Typ w rdzeniu to kontrakt, na którym polegają migracje, porty, wyszukiwanie, eksporty i inne
moduły, więc żaden moduł nie może go zmienić. Wzorzec zachowuje pole rdzenia i dodaje obok własne
pole wdrożenia, korzystając tylko z opisanych wyżej mechanizmów.

1. **Nowe pole we własnym magazynie.** Pole slotu potrzebnego typu, przechowywane w twojej tabeli
   pobocznej albo kolumnach rozszerzeń. (Jeśli opcje ma utrzymywać operator, lepszą odpowiedzią jest
   pole niestandardowe definiowane w czasie działania.)
2. **Ścieżka zapisu:** `fieldSlotHook` na zapisujących zestaw pól.
3. **Miejsce pola rdzenia:**
   - *opcjonalne* pole rdzenia: nadpisz je `hidden: true` i zaczep slot `after` niego — slot renderuje
     się tam, gdzie było pole rdzenia;
   - *wymagane* pole rdzenia: `hidden` jest odrzucane. Nadpisz je `readOnly: true`, dodaj zachowanie
     `derive`, które wypełnia je z nowego pola, i zaczep slot `before` niego.
4. **Rzutowanie** na pole rdzenia, żeby funkcje rdzenia, które je czytają, nadal działały. Zadeklaruj
   je na hooku z kroku 2 jako `projects: { fieldSet, mismatchCode, entries: [{ key, from, project, current }] }`:
   `key` to klucz rdzenia, `from` twój klucz slotu, `project` przekłada twoją wartość na wartość
   rdzenia (albo zwraca `undefined`, gdy rzutu nie ma), a `current` odczytuje twoją zapisaną wartość.
   Platforma zapisuje wtedy pole rdzenia we własnym poleceniu gospodarza. `mismatchCode` to kod
   twojego modułu, zadeklarowany w jego `errorCodes` i przetłumaczony.
5. **Odczyty** nowej wartości idą przez port odczytu gospodarza z `include: ['extensions.<moduleId>']`
   albo przez `?extensions=` w panelu.

W przykładzie roboczym *dispatch policy* wdrożenia zastępuje `fulfilmentStrategy` na stronie
organizacji. Jego slot jest zaczepiony za ukrytym polem rdzenia:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/admin/index.tsx -->

```tsx
    {
      fieldSet: 'organization',
      forms: ['organization.edit'],
      key: 'dispatchPolicy',
      type: 'enum',
      anchor: { field: 'fulfilmentStrategy', position: 'after' },
      weight: 0,
      labelKey: 'forms.dispatchPolicy.label',
      helpKey: 'forms.dispatchPolicy.help',
      component: () => import('./fields/DispatchPolicyField.js'),
    },
```

a jego hook deklaruje rzut polityki na ukryte pole rdzenia:

<!-- verbatim-from: backend/src/apps/example/modules/form_extension_fixture/backend.ts -->

```ts
      projects: {
        fieldSet: ORGANIZATION_FIELD_SET,
        mismatchCode: FORM_EXTENSION_FIXTURE_ERROR_CODES.PROJECTION_MISMATCH,
        entries: [
          {
            key: 'fulfilmentStrategy',
            from: 'dispatchPolicy',
            project: (policy) => (policy === null ? undefined : DISPATCH_POLICY_PROJECTION[policy]),
            current: storedDispatchPolicy,
          },
        ],
        // The writers of `fulfilmentStrategy` outside `on` (owner ruling
        // D-300.80): the projection does not hold them, and the seal refuses it
        // unless each is listed with its reason. The divergence report shows them.
        unprojected: [
          {
            action: 'organization.merge.start',
            reason:
              'A merge fixes the survivor’s fulfilment strategy from the operator’s field choices, while this ' +
              'fixture’s merge participant keeps the survivor’s profile, or takes the loser’s when the survivor ' +
              'has none, so after a merge the two may disagree until the next edit of either.',
          },
          {
            action: 'organization.merge.finalize',
            reason:
              'The merge’s finalisation writes the strategy fixed at its start, in the runner’s system scope, ' +
              'with no slice: the same gap as the merge start, held by the next edit of either.',
          },
        ],
      },
```

**Co platforma z tym robi.** Formularz panelu nigdy nie wysyła ukrytego pola, więc wysyła samą
wartość slotu. Dlatego Command Bus wykonuje krok rzutowania w poleceniu gospodarza, po sprawdzeniu
`extensions` i przed `capture` i `run`:

- **Wyprowadza wartość.** Zapis, który niesie wartość slotu, dostaje pole rdzenia ustawione na
  `project(value)`, tak jakby wysłał je wywołujący. Zapisuje je własny zapis właściciela, więc
  funkcje rdzenia nigdy nie czytają nieaktualnej wartości, dopóki twój moduł jest włączony.
- **Poddaje wyprowadzoną wartość regułom pola rdzenia**, wobec aktora, jak każdą zapisywaną
  wartość: walidacji, warunkowej wymagalności i `writePermission`. Odmowa jest zgłaszana pod ścieżką
  slotu, `extensions.<moduleId>.<key>`, z `projectedOnto` wskazującym klucz rdzenia, bo operator
  widzi slot, a nie ukryte pole.
- **Odrzuca niezgodną wartość rdzenia** twoim `mismatchCode`, pod ścieżką klucza rdzenia. Chodzi o
  zapis, który wysyła pole rdzenia z wartością inną niż rzut wysłanej razem z nim wartości slotu,
  albo wysyła samo pole rdzenia i nie zgadza się z twoją zapisaną wartością, odczytaną przez
  `current`. Zgodna wartość jest przyjmowana. Zapisana wartość, której rzutem jest `undefined`,
  dopuszcza każdą wartość rdzenia.
- **Jeden wpis audytu.** Wpis gospodarza wymienia klucz rdzenia w `changedFields`, gdy jego wartość
  się zmieniła, a twój klucz slotu w `extensions.<moduleId>.changedFields`, jak dotąd.
- **Tylko zapisujący z `on` twojego hooka.** Na zapisującym z `on`, który nie zapisuje klucza
  rdzenia, wartość slotu z rzutem jest odrzucana kodem `422 FIELD_SLOT_INPUT_INVALID` pod ścieżką
  slotu, więc nigdy nie jest zapisana bez swojego rzutu. W przykładzie polityka wysłana przy
  `organization.create` jest odrzucana, bo tworzenie nie zapisuje `fulfilmentStrategy`.
- **Po wyłączeniu.** Gdy twój moduł jest wyłączony, nic nie jest wyprowadzane ani sprawdzane: jego
  `extensions` są odrzucane jako nieprzypisane, a pole rdzenia jest zapisywane jak w samym rdzeniu.
  Ponowne włączenie niczego nie przepisuje. Następny zapis samego pola rdzenia znów podlega twojej
  zapisanej wartości.

Zapisujący, na którego rzutujesz, musi zarejestrować `derivedInput: true` i zaimplementować
`fieldInput` w swoim poleceniu. `organization.admin_patch` to robi; o każdego innego zapisującego
poproś jego właściciela. Kompozycja odrzuca rzut na klucz, którego zestaw pól nie deklaruje, z
klucza, którego twój schemat nie deklaruje, na zapisującego, który tego nie dopuścił albo zapisuje
per zakres, z niezadeklarowanym `mismatchCode`, a także dwa rzuty na jeden klucz rdzenia,
niezależnie od tego, które moduły są włączone. Ręcznie pisana kontrola rzutowania w `beforeCommit`
nie jest już potrzebna.

**Zapisujący spoza twojego `on`.** Każdy inny zapisujący klucz rdzenia, z hookami albo tylko do
kontroli reguł, musi być wymieniony w `unprojected`, z powodem, który mówi, dlaczego może rozminąć
pole rdzenia z twoją wartością slotu. Kompozycja odrzuca rzut, który któregoś pomija
(`projection-unlisted-writer`), oraz wpis, który nie jest takim zapisującym, jest w twoim `on` albo
występuje dwa razy (`projection-unprojected-unknown`). Powód nie może być pusty. W czasie działania
nic nie jest odrzucane: ci zapisujący zapisują pole rdzenia jak w samym rdzeniu. Raport rozbieżności
pokazuje każdego z nich z powodem przy wpisach twojego hooka, więc luka jest zadeklarowana, a nie
przemilczana. W przykładzie obie połowy scalania organizacji zapisują `fulfilmentStrategy` i są
wymienione.

**Uprawnienia.** Zapis slotu, którego rzut zmienia wartość rdzenia, wymaga kodu twojego klucza slotu
z `writePermissions` **oraz** efektywnego `writePermission` pola rdzenia. Chroń slot kodem pola
rdzenia albo kodem, który mają te same role, żeby stan tylko do odczytu slotu i serwer się zgadzały.

**Z czego rezygnujesz.** Funkcje rdzenia widzą tylko rzut. Import albo integracja, która zapisuje
pole rdzenia przez zapisującego z twojego `on`, podlega twojej zapisanej wartości, a taka, która
wysyła twoją wartość slotu, dostaje wyprowadzone pole rdzenia. Zapisujący pole rdzenia **spoza**
twojego `on`, na przykład scalanie organizacji, nie podlega rzutowaniu: wymieniasz go w
`unprojected` ze swoim powodem, a po jego zapisie pole rdzenia może nie zgadzać się z twoją
wartością slotu aż do następnego zapisu jednego z nich. Migracje, eksport i wyszukiwanie nowego pola
są twoje.

**Po wyłączeniu** pole rdzenia wraca, slotu i rzutowania nie ma, a zapisane wartości zostają. **Gdy szerszego typu potrzebuje więcej niż jedno wdrożenie** albo rzut gubi informacje
potrzebne rdzeniowi, odpowiedzią jest zmiana rdzenia według zasad powierzchni kontraktu, a nie ten
wzorzec.

## Kto może co zrobić {#trust}

To, co moduł może wnieść do formularza innego modułu, zależy od jego **pochodzenia** — od tego, gdzie
platforma go znalazła — nigdy od tego, co sam o sobie deklaruje:

| Możliwość | moduł rdzenia | moduł nakładkowy twojego wdrożenia | zainstalowany pakiet |
| --- | --- | --- | --- |
| pola slotów w zestawie pól innego modułu | tak, na zaproszenie zestawu pól | tak | tak |
| nadpisania w zestawie pól innego modułu | **nie** (`foreign-override`) | tak, w granicach `accepts` | tylko na podstawie zgody (w przeciwnym razie `PackageFormOverrideNotGrantedError`) |
| kontrolki wejściowe i formaty pól | tak | tak | tak |
| zachowania na polu innego modułu | nie | tak, w granicach `accepts` | na podstawie tej samej zgody co nadpisania |

Każdy wnoszący musi zależeć od właściciela zestawu pól (`slot-owner-not-a-dependency`,
`override-owner-not-a-dependency`). Moduł rdzenia zmienia formularz innego modułu rdzenia, edytując
właściciela, bo rdzeń to jeden produkt.

Wdrożenie pozwala zainstalowanemu pakietowi nadpisywać jeden zestaw pól w zatwierdzonym pliku
`divergence.ts`:

```ts
formOverrideGrants: {
  organization: [{ moduleId: 'acme_erp', packageName: '@acme/endora-erp', reason: 'Our ERP connector labels the tax ID as its import does.' }],
},
```

Zgoda jest uprawnieniem tylko dla tego zestawu pól, dopasowanym po identyfikatorze modułu **i**
nazwie zainstalowanego pakietu. Ta sama zgoda dopuszcza zachowania pakietu na tym zestawie pól.
Nigdy nie zmienia pochodzenia pakietu. Start odrzuca zgodę, która wskazuje zestaw pól albo moduł,
którego nie ma, moduł, który nie jest pakietem, albo inną nazwę pakietu
(`InvalidFormOverrideGrantError`). `check:admin-forms` i `endora generate` odrzucają zgodę, z której
nie korzysta żadne nadpisanie ani żadne zachowanie pakietu (`unused-grant`). Start nie widzi
zachowań, więc nie odrzuca już nieużywanej zgody.

## Uprawnienia {#permissions}

**Ukrycie pola, ustawienie go tylko do odczytu i pokazywanie go warunkowo to prezentacja, nigdy
kontrola dostępu.** Żaden endpoint API nie czyta `hidden`, `readOnly` ani `visibleWhen`, by coś
przyjąć, odrzucić, przefiltrować albo zwrócić: ukryte pole lub pole tylko do odczytu jest nadal
zapisywane przez każde API, import i port dokładnie tak, jak przyjmuje je rdzeń — czy ukryło je
nadpisanie wdrożenia, czy operator. Żeby komuś uniemożliwić zmianę wartości, użyj **uprawnienia
zapisu**.

- **Na polu rdzenia** właściciel może zadeklarować `writePermission`, a nadpisanie wdrożenia może je
  dodać, jeśli pole dopuszcza `writePermission`. Żadne z nich nie może go usunąć. Serwer sprawdza je
  dla każdego pola, które zapis zmienia — niezmieniona wartość w tym samym żądaniu nie jest odmową —
  i odrzuca kodem `403 FIELD_WRITE_FORBIDDEN`, podając pole. Formularz renderuje pole tylko do odczytu
  dla administratora, który nie ma tego kodu.
- **Na polu slotu** jedynym uprawnieniem zapisu jest mapa `writePermissions` w `fieldSlotHook`.
  Serwer egzekwuje ją dla `extensions.<moduleId>.<key>` i przekazuje panelowi jako `slotPermissions`
  w efektywnych formularzach, na tej podstawie formularz renderuje pole tylko do odczytu dla
  administratora, który nie ma kodu. Deklaruj kod tylko tam. `writePermission` we wkładzie slotu
  jest przestarzałe od 0.114.0 i ignorowane: kod znany tylko formularzowi wyszarzałby pole, które
  każde API nadal przyjmuje. `check:admin-forms` i `endora generate` ostrzegają
  `deprecated-slot-permission` o wkładzie, który nadal je ustawia.
- **`requiredPermission`** na polu slotu decyduje tylko o tym, czy jest renderowane.
- **Klucze API i system.** Powiązany klucz API, który zmienia pole z uprawnieniem zapisu, jest
  odrzucany, bo jego zakresy nie docierają jeszcze do polecenia. System — worker, import, wywołanie
  zwrotne integracji — nie podlega uprawnieniom zapisu; zaostrzona walidacja nadal go wiąże.
- **Odczyt wartości modułu slotu.** Pole rdzenia nie ma własnego uprawnienia odczytu; to, co
  administrator może odczytać z rekordu, rozstrzygają trasy samego gospodarza. Wartości modułu slotu
  można chronić: moduł, którego loader albo kolumny z `adminReads` wskazują `readPermission`, jest
  udostępniany pod `extensions.<moduleId>` tylko administratorowi z tym uprawnieniem, a dla
  pozostałych klucza nie ma
  ([Ochrona odczytów uprawnieniem](./schema-extensions.md#guarding-admin-reads-with-a-permission)).
  W formularzu edycji slot jest renderowany tylko wtedy, gdy odczyt zwrócił klucz modułu, więc
  formularz pomija slot u takiego administratora, zamiast pokazać pustą wartość, którą zapis mógłby
  nadpisać. Nic nie trafia do wkładu slotu: jego `readPermission` jest przestarzałe od 0.114.0 i
  ignorowane.
- **Łącz uprawnienie odczytu z uprawnieniem zapisu.** `readPermission` ogranicza tylko odczyt:
  administrator bez niego nadal może zapisać slot przez API. Jeśli nikt bez kodu odczytu nie powinien
  zmieniać wartości, wskaż ten sam kod (albo mocniejszy) w mapie `writePermissions` w
  `fieldSlotHook`.

Kody uprawnień, których używa ten mechanizm:

| Kod | Na co pozwala |
| --- | --- |
| każdy zalogowany administrator, bez kodu | `GET /api/v1/admin/effective-forms` |
| `custom_fields:read` | odczyt ekranu **Układ formularzy** i jego tras |
| `custom_fields:forms` (*Zarządzanie układem formularzy*) | zmienianie, resetowanie i cofanie układu formularza |
| `platform.modules.read` | odczyt ekranu **Rozszerzenia formularzy** i `GET /api/v1/admin/form-extensions` |
| `writePermission` pola albo kod slotu w mapie `writePermissions` w `fieldSlotHook` | zmienianie tego pola, każdą ścieżką zapisu |

Przypisz je roli na ekranie **Role** (`/admin-roles`).

## Warstwa operatora: Układ formularzy {#operator-layer}

**Układ formularzy** (`/custom-fields/forms`, w sekcji *Platforma* paska bocznego albo *Układ
formularzy* w palecie poleceń) pozwala administratorowi z uprawnieniem `custom_fields:forms`
dostosować zadeklarowany formularz w czasie działania, bez wdrożenia: zmienić etykietę pola, jego
pomoc albo placeholder, przenieść je, ukryć albo ustawić tylko do odczytu. Obejmuje wyłącznie rodzaje
prezentacyjne, w granicach `accepts` każdego pola; wszystko, co zmienia to, co przyjmuje API, pozostaje
kodem wdrożenia. Jak operator korzysta z ekranu, opisuje strona
[Pola niestandardowe](../modules/custom_fields.md#form-layout).

- **Tekst jest podawany dla każdego języka.** Etykieta, pomoc albo placeholder niesie tekst w dowolnym
  języku tłumaczeń, każdy najwyżej 200 znaków (pomoc: 280). `en` jest wymagany — zapis bez niego jest
  odrzucany z kodem `language-missing` — a pozostałe są nieobowiązkowe; wszystkie puste zachowują
  tekst wdrożenia. API przyjmuje każdy dwu- lub trzyliterowy kod języka, włączonego albo nie, więc
  tekst w języku wyłączonym później zostaje. Czytelnik widzi swój język, a gdy go brak — angielski.
- **Warstwy, dla każdego pola i rodzaju:** rdzeń, potem kod wdrożenia (i pakiety ze zgodą), potem
  operator. Etykieta, pomoc, placeholder i pozycja operatora wygrywają; `hidden` i `readOnly` tylko
  dodają — operator nie może odkryć ani udostępnić do zapisu tego, co kod ukrył albo ustawił tylko do
  odczytu. Przywrócenie (*Przywróć wartość wdrożenia* albo *Przywróć wartość rdzenia*) usuwa tylko
  warstwę operatora.
- **Blokady.** Brak przełącznika ukrycia dla pola wymaganego przez rdzeń; ani ukrycia, ani trybu
  tylko do odczytu dla pola, które trzeba wypełnić w formularzu tworzenia. Wiersz, który później
  staje się niemożliwy do wypełnienia — włączono moduł, który czyni pole wymaganym — nie jest
  stosowany i figuruje jako *Już nieakceptowane*.
- **Pola slotów** przyjmują od operatora etykietę, pomoc, pozycję i ukrycie; tekst według tej
  samej zasady.
- **Elementy rodziny** (`attributeValues.color`) przyjmują to, co przyjmuje ich rodzina, a pozycję
  tylko przed innym elementem tej samej rodziny albo za nim ([Elementy rodziny](#family-members)).
  Pole slotu można umieścić obok elementu. Gdy właściciel zestawu pól odczytuje, które elementy
  istnieją, ekran pokazuje wiersz elementu, który już nie istnieje, jako *Osierocone*, a wiersz
  umieszczony obok takiego elementu z powiadomieniem, że jego pozycja nie jest stosowana.
- **Każdy zapis, przywrócenie i cofnięcie to jedno audytowane polecenie** — `custom_fields.form_layout.set`,
  `.reset` i `.undo` — rejestrujące wartości każdego zmienionego wiersza przed zmianą i po niej. `set`
  i `reset` zapisują swój stan do cofnięcia w wierszu operacji należącym do `custom_fields`,
  `custom_field_form_layout_operations`, tak jak masowa edycja produktów trzyma swój w
  `catalog_bulk_operations`. Cofnięcie porównuje każdy wiersz po identyfikatorze, wersji i treści,
  zostawia wiersz zmieniony w międzyczasie i zgłasza go jako konflikt, a to, co zostało, można cofnąć
  ponownie.
- **Aktualność.** Po każdej zatwierdzonej zmianie platforma ogłasza `b2b:form-layout:changed`, a
  każdy proces porzuca zapamiętane efektywne formularze; jeśli proces przegapi komunikat, 60-sekundowa
  pamięć podręczna warstwy operatora ogranicza, jak bardzo może być nieaktualny.
- **Wiersze, które już nie obowiązują**, są zachowywane i wymieniane z powodem: właściciel zestawu
  pól formularza jest wyłączony (zachowane do jego powrotu), pole zostało usunięte (*Osierocone*) albo
  pole nie dopuszcza już danego rodzaju (*Już nieakceptowane*). Klucz, który właściciel przemianował,
  jest przepisywany na nowy klucz raz, przy starcie, przez systemowe polecenie
  `custom_fields.form_layout.rekey`, w wydaniu, które utrzymuje stary klucz jako alias.

Wiersze są w `custom_field_form_layout_overrides`, po jednym na formularz i pole, wspólne dla całej
platformy: układ formularza jest taki sam dla każdej organizacji. Trasy:

| Metoda + ścieżka | Uprawnienie | Cel |
| --- | --- | --- |
| `GET /api/v1/admin/custom-fields/forms` | `custom_fields:read` | zadeklarowane formularze |
| `GET /api/v1/admin/custom-fields/forms/:formId` | `custom_fields:read` | warstwy, blokady i wiersze operatora jednego formularza |
| `PUT /api/v1/admin/custom-fields/forms/:formId` | `custom_fields:forms` | ustawienie układu wybranych pól (`422 FORM_LAYOUT_OVERRIDE_INVALID`, `409 FORM_LAYOUT_VERSION_CONFLICT`) |
| `POST /api/v1/admin/custom-fields/forms/:formId/reset` | `custom_fields:forms` | usunięcie układu operatora wybranych pól albo całego formularza |
| `POST /api/v1/admin/custom-fields/forms/operations/:operationId/undo` | `custom_fields:forms` | cofnięcie ustawienia albo resetu (`409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED`) |

## Co jest zadeklarowane: ekran Rozszerzenia formularzy {#form-extensions-screen}

**Rozszerzenia formularzy** (`/platform/form-extensions`, *Platforma → Rozszerzenia formularzy* w
pasku bocznym albo *Rozszerzenia formularzy* w palecie poleceń) to raport tylko do odczytu dla
administratora z uprawnieniem `platform.modules.read`. Wymienia każdy zadeklarowany formularz z jego
polami, nadpisaniami deklarowanymi przez moduły i wdrożenie, nadpisaniami każdego elementu rodziny pod
jego rodziną oraz polami slotów. Wyłączone moduły
pozostają na liście, oznaczone jako wyłączone, więc widać, co moduł zmieni, zanim się go włączy.
Ekran niczego nie zmienia: układ operatora pozostaje na ekranie [Układ formularzy](#operator-layer),
a nadpisanie pola, którego nie pokazuje żaden formularz, nie jest tu wymienione —
[raport rozbieżności](#divergence) wymienia każde nadpisanie zadeklarowane przez wdrożenie. Pole
slotu, którego moduł chroni swoje wartości uprawnieniem `readPermission`, jest tu wymienione tylko
jako metadane — klucz, etykieta, typ i punkt zaczepienia, nigdy wartość — każdemu posiadaczowi
`platform.modules.read`, podczas gdy sam formularz pomija je dla administratora bez tego uprawnienia
([Uprawnienia](#permissions)).

Ekran czyta `GET /api/v1/admin/form-extensions` (`platform.modules.read`, kształt odpowiedzi
`FormExtensionsResponseSchema` w `packages/contracts/src/admin-forms.ts`), rejestrowane przez moduł
[`_lifecycle`](../module-reference/lifecycle.md). To raport, z którego nie renderuje się żaden
formularz — jedynym źródłem renderowania pozostają efektywne formularze — i który nigdy nie czyta
warstwy operatora (`specs/193-admin-form-extensions/` D-300.68).

## Twój raport rozbieżności {#divergence}

Każde nadpisanie zadeklarowane przez twoje wdrożenie to wpis `form-override` w raporcie rozbieżności,
na stopniu 2 [drabiny dostosowań](./customisation-ladder.md#declared-form-extensions), a każda zgoda —
wpis `form-override-grant`; oba potrzebują swojego zdania w `divergence.ts`. Pola slotów to własna
powierzchnia twojego modułu i nie są rejestrowane; hooki za nimi to wpisy `command-hook`,
a zapisujący z `unprojected` rzutu są przy nich pokazani, każdy ze swoim powodem.
`check:admin-forms` (w tym repozytorium) i `pnpm run generate` (w instancji) sprawdzają część panelu:
punkt zaczepienia na kluczu albo sekcji, których nie ma, slot w formularzu, którego jego zestaw pól nie
ma, moduł niezależny od właściciela zestawu pól, kontrolkę bez komponentu oraz formularz, który
gospodarz renderuje bez deklaracji albo deklaruje bez renderowania.

## Dla właściciela formularza rdzenia {#adopting-a-form}

Przejście na zadeklarowany formularz — deklaracja zestawu pól, rejestracja każdego zapisującego,
przyjmowanie `extensions` na każdej trasie panelu, która go wykonuje, i zmiana ścieżki renderowania —
ma własną listę kontrolną: *Form extensions* w `specs/conventions/module-admin-surfaces.md` w
repozytorium. Pomocnicze funkcje, które wymienia, są w `@endora-commerce/test-kit/forms`:
`expectFieldSetMatchesSchemas` (zestaw pól zgadza się ze schematami tworzenia i zmiany gospodarza),
`expectFieldSetWriters` (rzutowanie każdego zapisującego obejmuje to, co zapisuje) i
`sealedFormRegistry`.

## Co należy do powierzchni kontraktu {#contract-surface}

Identyfikatory zestawów pól i formularzy panelu są **zamrożone**. Klucze pól i sekcji, typ wartości
każdego pola i jego granice w rdzeniu, jego `accepts` oraz kontrolki platformy są **stabilne**: klucz
przemianowany przez właściciela jest nadal przyjmowany jako wycofywany alias przez jedno wydanie, a
punkty zaczepienia i nadpisania, które go wskazują, dostają w tym wydaniu ostrzeżenie. `accepts` może
się rozszerzyć w każdej chwili. Formaty pól i kody naruszeń reguł pól są **tylko-addytywne**.
`projects` w `fieldSlotHook`, `fieldInput` polecenia i `derivedInput` zapisującego są **stabilne**:
uzgadniają je moduł slotu, właściciel i platforma.
[Powierzchnia kontraktu](./contract-surface.md) mówi, co każdy poziom oznacza dla twojego modułu.
