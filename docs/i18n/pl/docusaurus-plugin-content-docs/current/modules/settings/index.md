---
title: Ustawienia
sidebar_position: 1
description: Konfiguracja platformy deklarowana w manifestach, z wartościami dla poszczególnych kanałów sprzedaży i API odczytu z pamięcią podręczną
---

# Ustawienia

Moduł ustawień (Settings) jest właścicielem konfiguracji całej platformy. Inne moduły dodają własne
grupy ustawień i pojedyncze ustawienia przez typowany manifest; administratorzy platformy dostosowują
wartości dla poszczególnych kanałów sprzedaży w panelu administracyjnym; każdy moduł backendu
odczytuje wartości przez jedną, dobrze znaną usługę.

## Pojęcia

- **Ustawienie (Setting)** — pojedynczy parametr do regulacji. Ma nazwę, unikalny w całej platformie
  kod maszynowy, typ wartości (`string` / `number` / `boolean` / `json` / `string_list` / `secret` /
  `credential_ref`), wartość domyślną z manifestu oraz zakres kanałów sprzedaży (pusty zakres
  oznacza „dotyczy każdego kanału”).
- **Wartość ustawienia (Setting Value)** — wartość wybrana przez administratora dla pary
  `(setting, sales_channel)`. Zastępuje w tym kanale wartość domyślną z manifestu. Kolejność
  ustalania wartości jest zawsze taka sama: wartość dla kanału → wartość domyślna z manifestu.
- **Grupa ustawień (Setting Group)** — logiczna sekcja, w której powiązane ustawienia pojawiają się
  w panelu administracyjnym. Wbudowana grupa `general` jest chroniona przez system. Usunięcie
  dowolnej innej grupy przenosi jej ustawienia do `general` i zachowuje ich wartości.

## Dla autorów modułów — deklarowanie ustawień

Każdy moduł, który chce zarejestrować ustawienia lub grupy, buduje manifest ustawień funkcją
pomocniczą z `@endora-commerce/contracts` i przekazuje go jako pole `settings` manifestu modułu:

```ts
// packages/modules/<your_module>/src/manifest.ts
import {
  defineModuleManifest,
  defineModuleSettingsManifest,
} from '@endora-commerce/contracts';

const settings = defineModuleSettingsManifest({
  moduleCode: 'your_module',
  groups: [{ code: 'your_section', name: 'Your section' }],
  settings: [
    {
      code: 'your_module.base_url',
      name: 'Base URL',
      groupCode: 'your_section',          // optional — defaults to 'general'
      valueType: 'string',
      defaultValue: 'https://default.example',
      // salesChannelCodes: ['main', 'wholesale']  // optional — empty = all
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'your_module',
  // ...name, version, dependencies (include 'settings')...
  settings,
});
```

Nie ma listy, do której trzeba coś dopisać: manifesty ustawień są zbierane z rejestru modułów
(`src/backend/services/registered-settings-manifests.ts` w tym module), więc zadeklarowanie
`settings` w manifeście to cała rejestracja. Wiersze zapisuje mechanizm uzgadniający manifest, który
idempotentnie wstawia brakujące grupy i ustawienia — przy każdym starcie dla modułów rdzenia i
modułów nakładkowych wdrożenia, a przez `module:install` dla modułu zainstalowanego jako pakiet.
Ponowne uruchomienie jest zawsze bezpieczne; wartości wybrane przez administratora nigdy nie są
nadpisywane.

### Gwarancje mechanizmu uzgadniającego

| Sytuacja | Wynik |
|----------|---------|
| Pierwsze zastosowanie | Wstawiane są nowe grupy i ustawienia; `owner_module` otrzymuje kod Twojego modułu. |
| Ponowne zastosowanie (bez zmian) | Nic się nie dzieje. |
| Ponowne zastosowanie (dodany wpis) | Wstawiane są tylko nowe wpisy. |
| Ponowne zastosowanie (zmienione `name`/`description`) | Aktualizacja w miejscu. |
| Ponowne zastosowanie (dodane lub usunięte `multiline`) | Aktualizacja w miejscu; zapisane wartości pozostają nietknięte. |
| Ponowne zastosowanie (zmienione `valueType` lub `defaultValue`) | Odrzucane (`BreakingChangeRejected`), żeby istniejące wartości dla kanałów pozostały poprawne. Żadna flaga CLI tego nie omija. Przyjmowane są dwie zmiany: `string` → `secret` oraz nowa `defaultValue`, gdy wpis wymienia zapisaną wartość w `previousDefaultValues`. |
| Ponowne zastosowanie (wpis usunięty z manifestu) | Synchronizacja przy starcie pomija usunięcie — osierocone wiersze są odnotowywane w logu, ale nie są usuwane. Ustawienia modułu usuwa tylko `module:uninstall`. |
| Kod ustawienia koliduje z innym modułem | Uzgadnianie zostaje przerwane z czytelnym błędem. |

### Tłumaczenie nazw i opisów

`name` i `description` w manifeście są po angielsku i to je pokazuje ekran ustawień, chyba że
własna paczka tłumaczeń modułu mówi inaczej. Aby pokazać ustawienie w języku administratora, dodaj
poniższe klucze do plików `i18n/en.json` i `i18n/pl.json`, które moduł już dostarcza — płaskie
klucze, jak każdy inny klucz w paczce:

| Klucz | Zastępuje |
|-----|----------|
| `settingLabels.<setting code>.name` | `name` ustawienia |
| `settingLabels.<setting code>.description` | `description` ustawienia |
| `settingGroups.<group code>.name` | `name` grupy |

Kod zapisuje się w całości, razem z kropkami. Dla manifestu powyżej:

```json
{
  "settingGroups.your_section.name": "Twoja sekcja",
  "settingLabels.your_module.base_url.name": "Bazowy adres URL",
  "settingLabels.your_module.base_url.description": "Adres, pod którym usługa jest dostępna."
}
```

Rozstrzyganie odbywa się osobno dla każdego klucza. **Nazwa** jest szukana w języku
administratora, potem po angielsku, potem brany jest tekst zadeklarowany w manifeście. **Opis**
nigdy nie jest pokazywany w innym języku: po polsku jest to polski klucz albo nic, a angielskie
zdanie z manifestu widzi tylko czytelnik angielski. Opis mieści się w jednym wierszu ekranu —
najwyżej 120 znaków po angielsku, czego pilnuje `pnpm --filter backend run check:text-budget` —
a pełne wyjaśnienie trafia na stronę dokumentacji modułu. Ze sposobu wyszukiwania wynikają trzy
rzeczy:

- **Czytana jest wyłącznie paczka modułu będącego właścicielem** — tego, którego manifest ustawień
  zadeklarował wiersz (`moduleCode`, który musi być równy `id` modułu, żeby jego paczka została
  znaleziona). Klucz dla ustawienia innego modułu jest ignorowany.
- **Teksty w manifeście pozostają wymagane i pozostają angielskie.** To je zwraca API, to je widzi
  administrator, gdy paczka jest niedostępna, i to je — obok przetłumaczonego tekstu — dopasowuje
  filtr na ekranie ustawień.
- **Tekst jest pokazywany tak, jak go zapisano.** Nie ma podstawiania parametrów, więc nawiasy
  klamrowe w etykiecie są dosłowne.

Opcje ustawienia zadeklarowanego z `enumOptions` są przechowywanymi wartościami i są pokazywane bez
tłumaczenia. Grupa utworzona przez operatora w widoku `Setting groups` nie ma modułu-właściciela i
zachowuje nadaną jej nazwę.

### Tekst wielowierszowy

Ustawienie typu `string` jest edytowane w polu jednowierszowym. Zadeklaruj `multiline: true`, gdy
wartością jest tekst, w którym podziały wierszy mają znaczenie — blok instrukcji, fragment kodu,
notka w stopce:

```ts
{
  code: 'your_module.footer_note',
  name: 'Footer note',
  groupCode: 'your_section',
  valueType: 'string',
  defaultValue: '',
  multiline: true,
},
```

Ekran ustawień edytuje wtedy wartość w polu wielowierszowym, a tekst jest zapisywany dokładnie tak,
jak został wpisany: zachowane są podziały wierszy, puste wiersze, wcięcia i końcowy znak nowego
wiersza. Nic poza tym się nie zmienia — wartość nadal jest typu `string`, odczytuje się ją przez
`settingsService.get(code, channelId, z.string())` i jest rozstrzygana dla kanału sprzedaży tak jak
każde inne ustawienie.

`multiline` jest przyjmowane tylko przy `valueType: 'string'` i nie razem z `enumOptions`; każde
inne połączenie jest odrzucane podczas parsowania manifestu. To cecha prezentacji, uzgadniana z
manifestem przy każdym uzgadnianiu, więc późniejsze dodanie lub usunięcie flagi nie jest zmianą
niezgodną wstecz i nie narusza zapisanych wartości. API panelu administracyjnego zwraca ją jako
`multiline` przy każdym ustawieniu — na potrzeby modułu, który renderuje własny edytor.

Dwa ograniczenia. Edytory, które ekran ustawień dobiera według konwencji, mają pierwszeństwo przed
`multiline`: ustawienie z `enumOptions` zachowuje listę rozwijaną, a `string`, którego kod kończy
się na `_asset_id` albo wskazuje obraz i kończy się na `_url`, zachowuje edytor zasobu lub obrazu.
Usunięcie flagi niczego też nie przepisuje: zapisana wartość zachowuje podziały wierszy do chwili,
gdy operator następnym razem zmieni ją w polu jednowierszowym, które ich nie pomieści.

### Ustawienia wskazujące rekordy

Ustawienie, którego wartość wskazuje rekordy należące do innego modułu — na
przykład atrybuty — deklaruje, skąd te rekordy pochodzą, zamiast kazać
operatorowi wpisywać ich klucze:

```ts
{
  code: 'your_module.columns',
  name: 'Columns',
  groupCode: 'your_section',
  valueType: 'string_list',            // wybór uporządkowany; 'string' dla jednego
  defaultValue: [],
  referenceSource: 'catalog.attribute', // <moduł>.<rodzaj>
},
```

`referenceSource` jest przyjmowane tylko przy `string` (jeden klucz) i
`string_list` (uporządkowana lista kluczy). `referenceFilter` zawęża to, co
można wybrać, i jest przyjmowane tylko razem z `referenceSource`; jego
znaczenie określa moduł źródłowy (`catalog.attribute` rozumie
`single_select`; `orders.status`, jeden z ustawionych statusów zamówień dla typu
`string`, nie ma żadnego). Każde inne połączenie jest odrzucane przy parsowaniu
manifestu. Nie powstaje nowy typ wartości: ustawienie wskazujące rekordy
odczytuje się jak każde `string` lub `string_list`.

Lista wskazująca rekordy jest bardziej rygorystyczna niż zwykła. Zapis jest
odrzucany z `400 SETTING_VALUE_SHAPE_MISMATCH`, ze wskazaniem pozycji, gdy
lista powtarza klucz, zawiera więcej niż 50 kluczy albo klucz pusty,
dłuższy niż 200 znaków lub otoczony białymi znakami; pojedynczy klucz otoczony
białymi znakami też jest odrzucany, a `''` nadal oznacza „brak”. Zwykłe
`string_list` nadal przyjmuje powtórzenia.

Czy klucz wskazuje istniejący rekord, rozstrzyga nie `settings`, lecz moduł
właściciel, walidatorem zapisu (zob. niżej). Moduł źródłowy dostarcza edytor
do strefy panelu `settings.setting.input`, dopasowanej po `referenceSource`;
edytor zgłasza wartość, a ekran ustawień zapisuje ją jedynym przyciskiem
*Zapisz* strony. Administrator, który nie może otworzyć rekordów źródła, widzi,
ile kluczy jest zapisanych i dlaczego lista jest niedostępna — nigdy same
klucze. Takie ustawienie edytuje się w widoku wszystkich kanałów; w widoku
kanału sprzedaży jest tylko do odczytu.

### Formularz ustawienia strukturalnego

Ustawienie `json` edytuje się na ekranie ustawień jako tekst JSON, chyba że moduł, który je
zadeklarował, dostarcza formularz do strefy panelu `settings.setting.editor`, dopasowanej po
`settingCode` (`match: { settingCode: '<twoje.ustawienie>' }`). Pierwszym jest formularz modułu
`returns` dla `returns.return_address`. Nie ma tu żadnego pola manifestu: ekran oferuje strefę dla
każdego ustawienia `json`, a sekret, który jest osobnym typem, nigdy do niej nie trafia.

Formularz dostaje `settingCode`, `ownerModule`, `channelCode` (oglądany kanał sprzedaży albo `null`
dla całego sklepu; formularz jest edytowalny w obu widokach), `value` (szkic po sparsowaniu: obiekt
JSON albo `null`, gdy nic nie zapisano), `readOnly`, `describedById` i `errors` — to, co powiedział
ostatni odrzucony zapis wiersza: każdą ścieżkę `details[].path` odpowiedzi `422 VALIDATION_FAILED`
twojego walidatora zapisu wraz z jej `issue`, zachowaną, dopóki ustawienie się nie zapisze, jego
zmiany nie zostaną odrzucone albo nie zmieni się *Edycja dla*. Formularz zgłasza następną wartość
przez `onChange(next)` i nigdy nie zapisuje: szkic wiersza i jedyny przycisk *Zapisz* strony
zapisują ją zwykłą ścieżką, z twoim walidatorem zapisu i audytem. Komunikat błędu przy każdym polu
sformułuj we własnym pakiecie tłumaczeń; `issue` to tekst serwera.

**Pole JSON zostaje** tam, gdzie żaden formularz nie pokaże zapisanej wartości w całości, by nic nie
zostało nadpisane niepostrzeżenie: gdy nic nie dostarczono (twój moduł jest wyłączony albo brakuje
uprawnienia wkładu), gdy zapisany tekst nie jest JSON-em albo nie jest obiektem, i gdy formularz
wywoła `onUnsupportedValue()` dla wartości, której nie może pokazać — klucza, którego nie zna, pola
złego typu. Wywołuje je, nie renderując niczego, a wiersz pokazuje pole JSON, dopóki zapisana
wartość się nie zmieni.

### Kto może odczytać i zmienić ustawienie przez ogólne trasy

Ogólne trasy ustawień — `GET /api/v1/admin/settings`, `GET …/:code`, `PUT …/:code/value` i
`DELETE …/:code/values`, z których korzysta ekran ustawień — wymagają `settings:read` do odczytu i
`settings:write` do zmiany. Dwa pola manifestu pozwalają modułowi, do którego należy ustawienie,
wymagać więcej.

**`hidden: true`** — ustawieniem zarządza się wyłącznie na własnym ekranie Twojego modułu. Ogólna
lista je pomija, a trzy trasy pojedynczego ustawienia odpowiadają na nie `404
SETTING_NOT_REGISTERED`, zarówno przy odczycie, jak i przy zapisie. Twój własny ekran odczytuje je
i zapisuje przez `settingsReadPort` i `settingsAdminService`, które tej flagi nie sprawdzają.

**`readPermission` / `writePermission`** — kod uprawnienia wymagany **dodatkowo** do
`settings:read` / `settings:write`:

```ts
{
  code: 'your_module.board_fields',
  name: 'Board fields',
  groupCode: 'your_section',
  valueType: 'json',
  defaultValue: [],
  readPermission: 'your_module:read',
  writePermission: 'your_module:configure',
},
```

| Trasa | Bez zadeklarowanego kodu |
|-------|--------------------------|
| `GET /api/v1/admin/settings` | Bez `readPermission`: ustawienie jest pomijane. Bez `writePermission`: jest zwracane z `editable: false` i `missingWritePermission` wskazującym kod, a ekran pokazuje je tylko do odczytu, z wierszem mówiącym, o jakie uprawnienie poprosić. |
| `GET …/:code` | `403` bez `readPermission`. Bez `writePermission`: `200`, `editable: false`, `missingWritePermission`. |
| `PUT …/:code/value`, `DELETE …/:code/values` | `403` bez `writePermission`. |

Każde z pól działa samodzielnie: ustawienie, które deklaruje tylko `writePermission`, nadal można
odczytać z samym `settings:read`. Nic nie jest wywnioskowywane z innych kodów Twojego modułu, więc
ustawienie bez tych pól zachowuje się dokładnie jak dotąd. Wskaż kody, które Twój moduł już
egzekwuje na własnym ekranie dla tego samego ustawienia, żeby rola, która może je tam zmienić, nie
dostała tu odmowy. Kod, którego nie deklaruje ani główny katalog uprawnień, ani żaden manifest
modułu, zatrzymuje backend przy starcie, ze wskazaniem ustawienia i kodu.

Ustawienie `hidden` nie potrzebuje żadnego z tych pól: ogólne trasy go nie obsługują.

### Walidacja zapisów i informacja, że wartość nie obowiązuje

Dwa rejestry wkładów pozwalają modułowi, który zadeklarował ustawienie,
odpowiadać za nie z haka startowego, podczas gdy `settings` nadal odpowiada za
przechowywanie i rozstrzyganie wartości. Oba pomijają wkład modułu, który jest
wyłączony.

- `settingWriteValidatorRegistry` (`SettingWriteValidatorRegistryPort`):
  walidator odrzuca wartość przed jej zapisaniem, zgłaszając `HttpError`.
- `settingNoticeRegistry` (`SettingNoticeRegistryPort`): dostawca informuje,
  że zapisana wartość dla całej platformy nie jest tą, która obowiązuje,
  odpowiadając `{ code, message, params? }`, albo `null`, gdy nie ma nic do
  powiedzenia; dostaje `language` czytającego, na nazwę podawaną w `params`. Każda odpowiedź API ustawień w panelu zawiera wtedy pole
  `notice`; w przeciwnym razie tego klucza nie ma. Ekran Ustawienia pokazuje
  komunikat pod opisem, przetłumaczony z Twojego pakietu tłumaczeń pod kluczem
  `settingLabels.<kod ustawienia>.notice.<code>`, a w jego braku `message`.
  Dostawca, który zgłosi błąd, jest zapisywany w logu i pomijany: ustawienie
  jest wtedy pokazywane bez komunikatu. Moduł `mfa` korzysta z tego dla
  `mfa.admin.totp_enforced`, gdy nie skonfigurowano klucza szyfrowania.

  Dostawca może też implementować `confirmation`, czyli pytanie zadawane przed
  zapisem: `{ whenValue, code, message, params? }` albo `null`. Odpowiedź
  zawiera je wtedy jako `confirmation`. Gdy operator zapisuje dokładnie
  `whenValue`, ekran Ustawienia tuż przed zapisem ponownie odczytuje ustawienie
  i pyta na podstawie `confirmation` z tego odczytu, więc liczba w `params` jest
  aktualna w chwili zapisu; jeśli ponowny odczyt go nie zawiera, zapis odbywa
  się bez pytania. Pytanie to tekst z Twojego pakietu tłumaczeń pod kluczem
  `settingLabels.<kod ustawienia>.confirmation.<code>` uzupełniony wartościami
  z `params`, a w jego braku `message`; odmowa niczego nie zapisuje. Po
  zaakceptowanym zapisie ekran pokazuje, zamiast wiersza z liczbą zapisanych
  zmian, tekst `settingLabels.<kod ustawienia>.confirmed.<code>` z Twojego
  pakietu, jeśli go dostarczasz. Dostawca, którego `confirmation` zgłosi błąd,
  jest zapisywany w logu i pomijany, a zapis odbywa się bez pytania.

  Moduł `mfa` korzysta z tego dla `mfa.admin.totp_enforced`. Samo wylogowanie
  nie zależy od pytania: `mfa` kończy sesje administratorów bez drugiego
  składnika po każdym zapisie, który pozostawia `mfa.admin.totp_enforced`
  włączone, przez `settings.value_changed`. Pytanie pada tylko wtedy, gdy zapis
  je włącza, i podaje, ilu administratorów to dotyczy.

```ts
ctx.onBoot(() => {
  lazyPort<SettingNoticeRegistryPort>(ctx, 'settingNoticeRegistry').register({
    contributorModuleId: 'your_module',
    codes: ['your_module.enabled'],
    notice: async ({ value }) =>
      value === true && !configured()
        ? { code: 'not_configured', message: 'Not in force: the connection is not configured.' }
        : null,
  });
});
```

Odmowa walidatora z kodem `VALIDATION_FAILED` jest pokazywana w języku panelu, gdy wskazuje zdanie z
Twojego pakietu tłumaczeń: opakuj `HttpError` w `localizableError` z `@endora-commerce/platform/http`.
Bez tego oznaczenia, albo gdy w pakiecie nie ma zdania, komunikat jest pokazywany tak, jak go
napisano. Wartości z `params` uzupełniają zdanie i trafiają do klienta, więc nigdy nie umieszczaj tam
wartości ustawienia typu `secret`. Na każdy inny kod odpowiada zdanie zarejestrowane dla tego kodu.

```ts
throw localizableError(
  new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `Enter at most ${max} characters.`),
  { moduleId: 'your_module', key: 'settingRefusals.tooLong', params: { max } },
);
```

## Dla administratorów platformy — edycja wartości

Otwórz `Admin → Operations → Settings`. Ustawienia są pogrupowane według sekcji, do której należą.
Wybranie ustawienia otwiera edytor po prawej stronie; możesz w nim:

- Zastosować wartość do **każdego kanału sprzedaży w zakresie** jednym kliknięciem.
- Zastosować wartość do **wybranych kanałów** (edytor wymaga wskazania co najmniej jednego kanału).
- **Przywrócić** w kanałach wartość domyślną z manifestu.

Równoczesne zmiany są wykrywane przez `expectedVersion` (znacznik czasu ISO). Jeśli ktoś inny zmienił
ustawienie, odkąd je otworzyłeś, zapis zwraca `409 VERSION_CONFLICT`, a komunikat prosi o odświeżenie
i ponowienie próby — nic nie jest po cichu nadpisywane.

Ekran ustawień ma trzy karty pod jedną pozycją *Ustawienia* w sekcji *Platforma* paska bocznego:
**Ustawienia**, **Grupy** oraz **Cache i indeks wyszukiwania** (ta ostatnia tylko dla
administratorów z uprawnieniem `settings:write`). Każdą kartę otworzysz też bezpośrednio z palety
poleceń (⌘K / CTRL+K): *Otwórz ustawienia platformy*, *Grupy ustawień* i *Wyczyść cache*.

Grupami ustawień zarządzasz na karcie **Grupy**. Lista pokazuje każdą grupę pod nazwą, której
używa strona Ustawienia. Nowa nazwa nadana grupie modułu jest widoczna na obu stronach, we
wszystkich językach, i zostaje po aktualizacji. Aby przywrócić nazwy modułu, wyczyść nazwę
i zapisz. Grupa `general` jest chroniona
przez system i platforma odmawia jej usunięcia. Usunięcie dowolnej innej grupy przenosi jej
ustawienia do `general` i zachowuje wartości ustawione dla kanałów.

### Bez `settings:write`

Rola z `settings:read`, ale bez `settings:write`, może przeglądać ustawienia i nie może zmienić
żadnego z nich, nawet jeśli ma `writePermission` modułu, do którego ustawienie należy. Karta
**Ustawienia** mówi o tym raz, u góry, a każdy wiersz jest zablokowany: pole tekstowe nadal można
zaznaczyć, przeczytać i skopiować z niego tekst, listy wyboru ani przełącznika nie da się zmienić,
ustawienie obrazu lub zasobu nie oferuje wgrywania, wyboru ani usuwania, a *Resetuj* nie jest
dostępne. Nic nie trafia do zmian do zapisania, więc nie pojawia się pasek zapisu, a wyjście z ekranu
o nic nie pyta. Karta **Grupy** pokazuje listę grup bez *Nowa grupa*, zmiany nazwy i usuwania.

Każda zmiana wartości i każda zmiana grupy trafia do wiersza `audit_log_entries` z wykonawcą,
akcją, obiektem i nową wartością. Zapis lub przywrócenie wartości zapisuje też przechowywaną
wartość, którą zastąpiono lub usunięto, więc przeglądarka dziennika audytu pokazuje stan przed i po
obok siebie. Jest to wartość przechowywana na poziomie, którego dotyczy zapis — wartość dla
wszystkich kanałów albo własna wartość danego kanału — a nie wartość, którą kanał faktycznie
otrzymywał: pierwszy zapis odnotowuje `stored: false`, a nie wartość domyślną z manifestu.
Ustawienie typu `secret` jest zapisywane jako `[redacted]` po obu stronach.

## Informacje o sklepie

Grupa **Shop information** (`shop`) zawiera dane o sklepie, które publikuje
storefront: `shop.name`, `shop.address`, `shop.contact_email`,
`shop.support_email`, `shop.phone`, `shop.contact_form_recipient_emails` oraz
dwa ustawienia dla wyszukiwarek:

| Ustawienie | Typ | Co to jest |
| --- | --- | --- |
| `shop.logo_asset_id` | `string` | **Shop logo** — publiczny obraz z biblioteki zasobów, wybierany w oknie wyboru zasobu. Puste oznacza brak logo. |
| `shop.social_profiles` | `string_list` | **Social profiles** — pełne adresy `https://` profili organizacji w serwisach społecznościowych i innych witrynach, po jednym na wpis. Zapis zawierający inną wartość jest odrzucany z `422 VALIDATION_FAILED` i nic nie zostaje zapisane. |

Storefront odczytuje je przez `GET /api/v1/storefront/shop-info`, które zwraca
`logoUrl` (publiczny adres zasobu logo albo `null`, gdy ustawienie jest puste
albo zasób zniknął lub nie jest publiczny) i `socialProfiles` (tylko wpisy
`https:`). Publikuje oba w danych strukturalnych `Organization`, jako `logo` i
`sameAs`, na stronie głównej i na każdej stronie CMS. Odczyt logo jest powodem,
dla którego ten moduł zależy od `assets_library`.

## Dla modułów korzystających z ustawień — odczyt wartości

Inne moduły wstrzykują `SettingsService` z kompozycji i odczytują wartości przez jedno API. Wynikiem
jest zawsze albo wartość wybrana przez administratora dla żądanego kanału, albo wartość domyślna z
manifestu.

```ts
import { z } from 'zod';

// In your module's plugin:
const baseUrl = await settingsService.get(
  'your_module.base_url',
  request.salesChannelId,
  z.string().url(),
);
```

### Błędy

| Zgłaszany błąd | Kiedy |
|--------|------|
| `SettingNotRegistered` | Kod nie ma wiersza w `settings`. Wywołujący popełnił literówkę albo moduł, który powinien deklarować to ustawienie, nie jest zainstalowany. |
| `SettingOutOfScopeForChannel` | Ustawienie zarejestrowano z jawnym zakresem kanałów, a żądany kanał do niego nie należy. Oznacza to błąd programisty: moduł korzystający z ustawienia nie powinien go odczytywać w tym kontekście. |
| `SettingValueShapeMismatch` | Zapisana wartość przeszła walidację Zod przy zapisie, ale nie spełnia schematu wywołującego (np. administrator ustawił wartość przez manifest z szerszym typem). Zgłaszane natychmiast jako błąd konfiguracji. |

### Wydajność

Ogólna metoda odczytu jest na tyle tania, że można ją swobodnie wywoływać przy obsłudze żądań.
Kolejność ustalania wartości:

1. Pamięć podręczna LRU w procesie (1024 wpisy, wpisy starsze niż 30 s są pomijane).
2. Redis (`settings:v1:<code>:<channelId>`, TTL 1 h).
3. Postgres (jedno wyszukanie po kluczu `(setting_id, sales_channel_id)`).

Unieważnianie pamięci podręcznej opiera się na zdarzeniach EventBus, które usługa administracyjna
emituje przy każdej zmianie wartości lub grupy. EventBus działa w obrębie procesu, więc proces, który
zapisał zmianę, widzi ją od razu, a każdy inny proces — przy pierwszym odczycie po upływie 30 s:
unieważnienie usunęło wspólny wpis w Redisie, a lokalne okno jest liczone od chwili wczytania
wartości, a nie od ostatniego odczytu, więc nawet ustawienie odczytywane przy każdym żądaniu w końcu
się przedawnia.

To okno wyznacza górną granicę czasu, przez jaki pominięte unieważnienie może być widoczne. Dlatego
też akcja *Wyczyść cache* dla operatora (na karcie **Cache i indeks wyszukiwania**, obok
*Przebuduj indeks wyszukiwarki* i *Przeładuj tłumaczenia*) jest narzędziem diagnostycznym, a nie naprawczym: czyści obie
warstwy w procesie, który ją obsługuje, oraz wspólne wpisy dla wszystkich, a każdy inny proces
uzgadnia się w tym samym oknie 30 s.

## Wiersz poleceń

Wiersze ustawień instalują i usuwają polecenia cyklu życia modułu, a nie osobne polecenia.
Uruchamiaj je w katalogu głównym instancji:

```bash
# Install a module: runs its migrations and reconciles its settings manifest.
pnpm run module:install <module-id> [--dry-run] [--json]

# Soft uninstall (default): unregisters the module's settings and marks the
# module uninstalled; its tables and data stay. --hard also reverts the
# module's migrations and must be combined with --force.
pnpm run module:uninstall <module-id> [--hard --force] [--json]
```

W klonie repozytorium Endora Commerce te same dwa polecenia mają postać
`pnpm --filter backend run module:install` i
`pnpm --filter backend run module:uninstall`, z tymi samymi argumentami.

`module:uninstall` nadal przyjmuje `--remove-settings` i `--preserve-settings` ze względu na zgodność
wsteczną: pierwsza flaga oznacza `--hard --force`, druga nic nie robi. Gramatyka argumentów i kody
wyjścia należą do poleceń cyklu życia `@endora-commerce/platform`; kody wyjścia wymienia strona Module
Lifecycle. Oba polecenia zapisują wiersze w `audit_log_entries`.

## Baza danych

Pięć tabel wprowadzonych migracją platformy
`packages/platform/src/migrations/20260430T101450_core_settings_init.ts`:

- `setting_groups` (z `is_system_protected` dla wbudowanej grupy `general`)
- `settings` (klucz obcy → `setting_groups`, typ wyliczeniowy dla typu wartości, wartość domyślna w
  `jsonb`)
- `setting_values` (wartość ustawiona przez administratora dla pary `(setting, sales_channel)`;
  UNIQUE)
- `setting_group_sales_channels` (zakres wiele-do-wielu)
- `setting_sales_channels` (zakres wiele-do-wielu; pusty = wszystkie kanały)

Wiersze `setting_values` są usuwane kaskadowo po usunięciu kanału wskazanego w `sales_channel_id`;
pozostałe powiązania tego samego ustawienia są zachowywane.
