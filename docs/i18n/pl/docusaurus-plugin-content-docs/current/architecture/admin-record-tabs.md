---
title: Zakładki rekordów w panelu
description: Jak moduł dodaje całą zakładkę do ekranu rekordu innego modułu w panelu administracyjnym, co ekran gwarantuje wtedy w kwestii położenia, obecności i adresu, oraz kiedy zakładka dołącza do jednego przycisku Zapisz ekranu albo deklaruje swoje zakresy.
sidebar_label: Zakładki rekordów w panelu
---

# Zakładki rekordów w panelu

Edytor produktu, zamówienie, organizacja, klient, szansa sprzedaży, zapytanie ofertowe, projekt i
zadanie mają w panelu administracyjnym po jednym ekranie z paskiem kart. Inny moduł może dodać
do takiego paska **całą kartę**: z własną etykietą, opcjonalnym licznikiem obok etykiety i
panelem, w którym pokazuje, co chce. Moduł logistyczny może dodać kartę *Logistyka* do edytora
produktu, a moduł gwarancyjny kartę *Reklamacje gwarancyjne* do zamówienia, bez edytowania
modułu katalogu czy zamówień. Tak rdzeń pozostaje nietknięty (zasada XV): właściciel ekranu
deklaruje, że pasek jest otwarty, a wkłady trafiają do niego jednym, typowanym mechanizmem.

Dla operatora karta dodana przez moduł zachowuje się jak własne karty ekranu. Ma adres, więc
można otworzyć ją linkiem. Jest widoczna tylko wtedy, gdy jej moduł jest włączony, a operator może
czytać to, co karta pokazuje. Jej licznik, jeśli go ma, jest odczytywany dopiero wtedy, gdy
karta jest widoczna.

Ta strona jest napisana dla dwóch czytelników: autora modułu, który dodaje zakładkę, i właściciela
ekranu rekordu z zakładkami, który je przyjmuje. Wiążące kontrakty są w repozytorium w
`specs/197-universal-record-tabs/contracts/`, a reguły, których musi przestrzegać ekran-gospodarz,
w `specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*. Jeśli ta strona wydaje się
przeczyć któremuś z nich, rację mają one.

## Dwie warstwy {#layers}

Zakładka dodana przez moduł to przede wszystkim panel z treścią. Większość paneli pokazuje własne
dane modułu i zapisuje je, jeśli w ogóle, przez API tego modułu. Tylko część musi brać udział w
zapisie ekranu. Dlatego mechanizm ma dwie warstwy:

| Warstwa | Co robi zakładka | Gdzie jest dostępna | Co zakładka deklaruje albo wywołuje |
| --- | --- | --- | --- |
| **1, podstawowa** | pokazuje panel; każdy jej zapis działa od razu, przez trasę i polecenie jej własnego modułu | na każdym ekranie z tej strony | `recordTabComponent(...)` i nic więcej |
| **2a, jeden Zapisz** | jej niezapisane zmiany liczą się w przycisku Zapisz ekranu, w jego zabezpieczeniu przed wyjściem i w znaczniku niezapisanych zmian | edytor produktu, organizacja i klient | panel wywołuje `useSaveParticipant` |
| **2b, zakresy** | mówi edytorowi produktu, w których zakresach działa jej panel | edytor produktu | `tab.scopes` |
| **2b, pola encji gospodarza** | zawiera pola slotu zadeklarowanego formularza gospodarza, zapisywane w żądaniu gospodarza | organizacja, klient i edytor produktu | pola slotu z punktem zaczepienia `{ tab, position }` |

Wejście w warstwę 2 to cecha **twojego wkładu**, nigdy ekranu. Zakładka, która nie robi żadnej z
rzeczy warstwy 2, jest zakładką warstwy 1 na każdym ekranie, także na takim, który oferuje
warstwę 2.

## Które ekrany przyjmują zakładki {#hosts}

Każdy ekran, który przyjmuje zakładki dodane przez moduły, jest **gospodarzem**, a jego pasek to
**strefa zakładek rekordu**: element `RECORD_TAB_ZONE_NAMES` w
`packages/contracts/src/admin-contributions.ts`. Nazwa strefy ma postać `<host>.<screen>.tabs`.

| Ekran (moduł) | Strefa | Właściwości, które dostaje twój panel | Gdzie trafiają dodane karty | Karta domyślna | 2a | 2b |
| --- | --- | --- | --- | --- | --- | --- |
| Edytor produktu (`catalog`) | `product.editor.tabs` | `productId`, `productType`, `scope`, `saveSession` | po `seo`, na końcu | `details` | tak | zakresy, pola |
| Zamówienie (`orders`) | `order.detail.tabs` | `orderId` | po `comments`, na końcu | `overview` | — | — |
| Organizacja (`organizations`) | `organization.detail.tabs` | `organizationId`, `saveSession` | po `history`, na końcu | `overview` | tak | pola |
| Klient (`customers`) | `customer.detail.tabs` | `customerId`, `saveSession` | między `profile` a `activity` | `profile` | tak | pola |
| Szansa sprzedaży (`crm`) | `opportunity.detail.tabs` | `opportunityId` | po `events`, przed `notes` | `overview` | — | — |
| Zapytanie ofertowe (`quote_requests`) | `quote_request.detail.tabs` | `quoteRequestId` | między `modify` a `history` (po `overview` przy zamkniętym zapytaniu) | `overview` | — | — |
| Projekt (`projects`) | `project.detail.tabs` | `projectId` | przed `history` | `overview` | — | — |
| Zadanie (`tasks`) | `task.detail.tabs` | `taskId` | między `attachments` a `history` | `comments` | — | — |

Właściwości to wpis każdej strefy w `AdminZonePropsMap` w tym samym pliku. Zawierają id rekordu i
niewiele więcej, celowo: twój panel czyta to, co pokazuje, przez trasy własnego modułu.
`productType` jest tekstem, żeby wkład mógł się do niego zawęzić przez `match`; jest pusty, dopóki
edytor nie odczyta produktu.

Każdy gospodarz publikuje obok swojej strefy **deklarację gospodarza** w `RECORD_TAB_HOSTS`.
Deklaracja edytora produktu brzmi:

<!-- verbatim-from: packages/contracts/src/admin-contributions.ts -->

```ts
'product.editor.tabs': {
  hostModule: 'catalog',
  reservedIds: [
    'details',
    'attributes',
    'pricing',
    'variants',
    'composite',
    'media',
    'inventory',
    'links',
    'channels',
    'seo',
    'attachments',
    'scopes',
  ],
  defaultTab: 'details',
  saveSession: true,
  // The editor's scope switcher: Global, a channel, a channel and a language (feature 174).
  scopeLevels: ['global', 'channel', 'channel_language'],
  slotForms: ['product.edit'],
},
```

- `reservedIds` to id własnych zakładek ekranu i każde wycofane id, które ekran nadal
  przekierowuje (tu `attachments` i `scopes`). Twoja zakładka nie może zająć żadnego z nich.
- `defaultTab` to karta, którą otwiera adres wskazujący nieznaną albo ukrytą kartę.
- `saveSession: true` oznacza, że właściwości strefy niosą sesję zapisu ekranu, więc warstwa 2a
  jest dostępna. Bez tego pola nie jest.
- `scopeLevels` oznacza, że ekran edytuje w kilku zakresach, więc zakładka może zadeklarować
  swoje zakresy. Bez tego pola nie może.
- `slotForms` wymienia zadeklarowane formularze, których pola slotu mogą mieć punkt zaczepienia na
  dodanej zakładce. Bez tego pola żadne nie mogą.

Zestaw narzędzi panelu (admin kit) czyta zarezerwowane id z deklaracji, tak samo jak kontrole.
Gospodarz, który dodaje własną zakładkę, dopisuje jej id do deklaracji w tym samym merge requeście.

**Nie każda zakładka to strefa zakładek rekordu.** Pięć kart gospodarzy ma treść, którą
wypełnia moduł, podczas gdy przycisk, jego etykieta i położenie należą do gospodarza:
`order.detail.payment`, `product.editor.channels`, `product.editor.seo`,
`organization.detail.sales` i `profile.security`. To strefy treści zakładki, inny kontrakt, i
zostają bez zmian. Cennik, feed produktowy i kreator formularzy mają karty, ale w tym wydaniu nie
przyjmują zakładek dodanych przez moduły.

## Dodawanie zakładki {#adding-a-tab}

### Deklaracja {#declaration}

Zakładka to jeden wpis we wkładach panelu twojego modułu (`src/admin/index.ts`, `zones`),
zadeklarowany przez `recordTabComponent` z `@endora-commerce/admin-kit/contributions`. Jedyna taka
zakładka w drzewie to dziś karta *Zadania* modułu `tasks` na szansie sprzedaży:

```ts
recordTabComponent('opportunity.detail.tabs', () => import('./zones/OpportunityTasksTab.js'), {
  tab: { id: 'tasks', labelKey: 'recordTab.label', countLabelKey: 'recordTab.countLabel' },
  count: () => import('./zones/opportunity-task-count.js'),
  weight: 100,
  requiredPermission: READ_PERMISSION,
}),
```

| Opcja | Co to jest |
| --- | --- |
| strefa | strefa zakładek rekordu, jako literał tekstowy; każda inna strefa to błąd typu |
| fabryka panelu | dynamiczny import, którego domyślny eksport to twój panel; `tsc` sprawdza go względem właściwości strefy (`AdminZoneComponent<Z>`) |
| `tab.id` | adres zakładki w `?tab=` (*Id zakładek* poniżej) |
| `tab.labelKey` | etykieta zakładki, klucz w pakiecie tłumaczeń **twojego** modułu |
| `tab.countLabelKey` | opcjonalny; nazwa dostępna z licznikiem, szablon z `{label}` i `{count}`, zaczynający się od `{label}`. Bez niego używany jest tekst zestawu narzędzi `{label}, liczba pozycji: {count}` |
| `count` | opcjonalny; dynamiczny import `RecordTabCounter<Z>`: wywołany z właściwościami strefy i `AbortSignal`, woła tylko API twojego modułu i zwraca nieujemną liczbę całkowitą. W trakcie ładowania, po błędzie albo bez niego zakładka nie ma licznika |
| `weight` | kolejność wśród zakładek dodanych przez moduły; przy remisie decyduje id modułu |
| `requiredPermission` | kod uprawnienia, którego operator potrzebuje, żeby zobaczyć zakładkę. Musi obejmować **każdy** odczyt panelu, żeby narysowana zakładka nigdy nie była pusta |
| `match` | opcjonalny; zawęża zakładkę do miejsc, których właściwości mają te wartości, na przykład `{ productType: 'configurable' }` |
| `tab.scopes` | tylko warstwa 2b (*Warstwa 2b: zakresy* poniżej) |

Oba klucze etykiet są w `i18n/en.json` **i** `i18n/pl.json` twojego modułu; test zarejestrowanych
pakietów tłumaczeń kończy się błędem, gdy któremuś językowi brakuje klucza. Etykieta jest
tłumaczona w języku panelu z twojego pakietu, nigdy z pakietu gospodarza.

Sam panel to zwykły komponent:

```tsx
export function OpportunityTasksTab({ opportunityId }: AdminZoneProps<'opportunity.detail.tabs'>): ReactNode {
  return <TasksPanel kind="opportunity" recordId={opportunityId} layout="tab" />;
}
```

Etykieta karty nazywa panel, więc panel nie powtarza nagłówka. Zakładka rekordu jest częścią
ekranu szczegółów, a nie osobnym celem, więc nie dodaje akcji do palety poleceń ani kodu uprawnienia
poza kodem odczytu, który twój moduł już ma.

### Id zakładek {#tab-ids}

Id zakładki jest częścią adresu, który operatorzy zapisują i udostępniają, więc traktuj je jako
stałe: zmiana nazwy psuje każdy zapisany link.

- **Nowe id zapisuj jako `<moduleId>.<localId>`**, na przykład `quote_notes.notes`: klucz twojego
  modułu w rejestrze, kropka i krótkie id małymi literami (`^[a-z][a-z0-9-]{0,31}$`). Przedrostek
  mówi czytelnikowi, skąd pochodzi zakładka.
- Zwykłe id bez przedrostka nadal jest przyjmowane. `check:admin-zones` ostrzega o nim i niczego
  nie blokuje. Id `tasks` karty *Zadania* jest starsze niż ta konwencja i zachowuje swoje id,
  bo zapisane linki i powiadomienia zawierają `?tab=tasks`; to jedyne znane ostrzeżenie.
- Id z kropką i przedrostkiem **innego** modułu przeinacza pochodzenie zakładki i jest odrzucane.
- `.`, `_` i `-` nie są w URL-ach znakami zarezerwowanymi, więc id trafia do `?tab=` bez
  kodowania. Nie używaj innego separatora.
- Id nie może być jednym z `reservedIds` gospodarza, a dwa wkłady do jednej strefy nie mogą mieć
  wspólnego id.

Niezależnie od id pochodzenie zakładki zawsze widać: zestaw narzędzi dodaje
`data-module="<moduleId>"` do przycisku karty i do jej panelu, a kontrola wypisuje każdą
dodaną zakładkę z jej modułem.

## Co gwarantuje gospodarz {#host-guarantees}

### Położenie {#placement}

Karty dodane przez moduły pojawiają się razem, w jednym ciągu, w miejscu wybranym przez
gospodarza (tabela w części *Które ekrany przyjmują zakładki*): domyślnie po kartach z treścią
gospodarza i przed jego kartą historii (*Historia*, *Aktywność*), która zostaje ostatnia (na stronie klienta obie: *Aktywność*, potem *Historia*). W
ciągu kolejność wyznacza `weight`, a potem id modułu. Pasek z wieloma kartami się przewija;
żaden gospodarz nie ogranicza ich liczby.

### Obecność {#presence}

Karta dodana przez moduł nie jest rysowana, gdy:

- twój moduł jest wyłączony na którejkolwiek osi, dostępności platformy albo aktywacji przez
  operatora ([Cykl życia modułu](../modules/lifecycle.md));
- operator nie ma jej `requiredPermission`;
- jej `match` nie zgadza się z właściwościami strefy;
- jej id jest jednym z zarezerwowanych id gospodarza albo zajął je wcześniejszy wkład. W trybie
  deweloperskim zestaw narzędzi ostrzega o tym raz, podając twój moduł.

Wszystko to rozstrzyga się, **zanim** cokolwiek się załaduje. Karta, której operator nie widzi,
nie kosztuje pobrania twojego fragmentu kodu ani żądania do twoich tras, łącznie z licznikiem. Gdy
aktywacja zostanie odczytana ponownie, a twój moduł jest już wyłączony, karta znika z paska.

### Adres {#address}

Każdy gospodarz wybiera kartę z `?tab=<id>`:

- id jednej z kart gospodarza albo narysowanej karty dodanej przez moduł jest wybierane już
  przy pierwszym renderowaniu, więc zapisany link otwiera twoją kartę od razu;
- każde inne id — nieznane albo twojej karty, gdy jest ukryta — otwiera kartę domyślną
  gospodarza, bez błędu i bez zmiany adresu;
- wybranie karty **zastępuje** wpis w historii zamiast dodawać nowy i zachowuje każdy inny
  parametr zapytania (`?scope=` edytora produktu i pozostałe) oraz stan nawigacji, na przykład
  miejsce, do którego prowadzi link *Wróć*;
- wybrana karta dodana przez moduł, która znika z paska, ustępuje karcie domyślnej.

To, czy wybranie karty domyślnej zapisuje `?tab=`, czy je pomija, jest wyborem każdego
gospodarza; tak czy inaczej adres bez `?tab=` otwiera kartę domyślną.

### Błędy {#errors}

Twój panel renderuje się wewnątrz granicy błędów strefy. Jeśli zgłosi wyjątek, stan błędu pokazuje
tylko jego treść; pasek i pozostałe karty działają dalej.

## Zapisy w warstwie 1 {#layer-1-writes}

Panel warstwy 1 niczego nie odkłada do zapisu. Każdy jego zapis działa **od razu**:

- przez trasę twojego własnego modułu, chronioną przez `requireAdmin('<twój kod>')`
  ([Uprawnienia](./permissions.md));
- wykonany przez `CommandBus.run`, więc trafia do dziennika audytu jak każdy inny zapis w panelu
  ([Command Bus](./command-bus.md));
- z odznaką `ImmediateBadge` zestawu narzędzi (`@endora-commerce/admin-kit/components`, „Działa od
  razu”) przy nagłówku każdej sekcji, która zapisuje.

Przycisk Zapisz gospodarza, jego licznik niezapisanych zmian i zabezpieczenie przed wyjściem
ignorują zakładkę warstwy 1 na każdym gospodarzu, także na takim, który ma przycisk Zapisz. Panel,
który trzyma edycje w stanie komponentu i oczekuje, że gospodarz je zapisze, traci je przy następnej
zmianie karty; to błąd panelu, a rozwiązaniem jest warstwa 2a.

## Kiedy wejść w warstwę 2 {#when-layer-2}

| Twoja zakładka… | Użyj |
| --- | --- |
| wyświetla własne rekordy twojego modułu (dokumenty, reklamacje, przesyłki, notatki) albo wykonuje na nich akcje, z których każda jest osobnym zapisem w dzienniku audytu | **warstwy 1** |
| edytuje wartości przechowywane przez twój moduł, które operator chce zapisać razem z resztą rekordu jednym przyciskiem Zapisz, w edytorze produktu, organizacji albo kliencie | **warstwy 2a** |
| w edytorze produktu zachowuje się inaczej w kanale albo w kanale i języku, albo ma sens tylko w zakresie Global | **zakresów warstwy 2b**, z warstwą 2a albo bez niej |
| przechowuje fakty o samym rekordzie gospodarza (wartość na organizację albo na produkt, którą powinien zapisać wpis audytu gospodarza i którą powinny rządzić reguły pól) | pól encji gospodarza (*Pola encji gospodarza na dodanej zakładce* poniżej) |

W razie wątpliwości zacznij od warstwy 1. Późniejsze wejście w warstwę 2 zmienia twój panel i twoją
deklarację, nigdy gospodarza.

## Warstwa 2a: jeden Zapisz {#one-save}

W edytorze produktu, organizacji i kliencie właściwości strefy niosą `saveSession`. Panel dołącza do
jednego przycisku Zapisz ekranu, przekazując ją do `useSaveParticipant` z
`@endora-commerce/admin-kit/lib`:

```tsx
const part = useSaveParticipant(saveSession, { key: 'claims', label, writable, loaded }, handlers);
```

- `key` jest lokalny dla twojego modułu; `label` jest tłumaczona z twojego pakietu i nazywa część w
  podsumowaniu zapisu.
- `writable` wynika z kodu zapisu twojego modułu. Wkład nie deklaruje własnego uprawnienia do
  zapisu; część, której nie można zapisywać, nigdy nie ma niezapisanych zmian.
- `loaded` to to, co panel odczytał, albo `null` w trakcie odczytu. Wypełnia wersję roboczą, dopóki
  część nie ma zmian.
- `handlers` to `changeCount`, `validate` i `save`. `save` to istniejący zapis twojego modułu, więc
  jego polecenie i audyt się nie zmieniają. Handlery nie mogą zależeć od stanu komponentu: mogą
  zostać wywołane po odmontowaniu panelu.

Każdą niezapisaną wartość trzymaj w wersji roboczej uczestnika (`part.draft`, `part.setDraft`),
nigdy tylko w stanie komponentu. Panel jest odmontowywany, gdy operator otwiera inną kartę; sesja
zachowuje wersję roboczą.

Co operator wtedy dostaje, bez żadnej zmiany w gospodarzu:

- zmiana karty zachowuje zmianę, a twoja karta pokazuje znacznik niezapisanych zmian, kropkę
  ze słowami „niezapisane zmiany” w nazwie dostępnej;
- przycisk Zapisz gospodarza liczy twoją zmianę, najpierw sprawdza każdą część i niczego nie
  zapisuje, jeśli któraś odmówi, a potem zapisuje najpierw własne zmiany gospodarza, a po nich twoją
  część;
- odmowa jest wymieniona w podsumowaniu zapisu z przyciskiem **Pokaż**, który wybiera twoją
  kartę i ustawia fokus na jej pierwszym niepoprawnym polu;
- jeśli twój zapis nie powiedzie się po udanym zapisie gospodarza, podsumowanie zgłasza zapis
  częściowy, twoja część zostaje odłożona, a następne Zapisz zapisuje tylko ją;
- opuszczenie rekordu albo zmiana zakresu w edytorze produktu pyta *Zapisz / Odrzuć / Zostań* przez
  jedno zabezpieczenie gospodarza;
- po konflikcie wersji *Wczytaj ponownie* odrzuca każdą odłożoną zmianę, także twoją, i montuje
  ponownie twój otwarty panel, żeby odczytał dane jeszcze raz;
- jeśli twój moduł zostanie wyłączony, gdy twoja część ma zmiany, sesja je porzuca z komunikatem
  zestawu narzędzi o wyłączeniu modułu.

Twój panel nie renderuje własnego przycisku Zapisz, komunikatu o zapisaniu, zapisu przy zmianie ani
własnego pytania o niezapisane zmiany. Karta, która nigdy nie została otwarta, nigdy nie
rejestruje części, więc nigdy nie ma zmian i nigdy nie jest zapisywana. Ogólne reguły uczestnika
zapisu są w `specs/conventions/module-admin-surfaces.md` § *Zone-panel editors save once*; strona
gospodarza to punkt 9 części § *Record-tab hosts*.

W zamówieniu, zapytaniu ofertowym, szansie sprzedaży, projekcie i zadaniu właściwości strefy nie
niosą sesji, więc panel, który wywołuje tam `useSaveParticipant`, nie przechodzi sprawdzenia typów.
Tam każda zakładka jest zakładką warstwy 1.

## Warstwa 2b: zakresy {#scopes}

Edytor produktu edytuje produkt na trzech poziomach zakresu: Global, kanał oraz kanał i język.
Zakładka dodana tam przez moduł może podać, które z nich obsługuje jej panel:

```ts
recordTabComponent('product.editor.tabs', () => import('./zones/LogisticsTab.js'), {
  tab: { id: 'logistics.shipping', labelKey: 'productTab.label', scopes: ['global'] },
  weight: 100,
  requiredPermission: 'logistics:read',
});
```

- `scopes` to podzbiór `scopeLevels` gospodarza i zawsze zawiera `global`, bo komunikat pokazywany
  gdzie indziej proponuje *Edytuj w zakresie Global*.
- Na poziomie spoza `scopes` karta zostaje w pasku, a jej treścią jest komunikat samego edytora,
  „Ta karta jest niedostępna w zakresie: `{scope}`.”, z przyciskiem **Edytuj w zakresie Global** dla
  operatora, który może zapisywać. Twój panel nie jest tam montowany, więc jego fragment kodu nie
  jest pobierany.
- Zakładka **bez** `scopes` renderuje się na każdym poziomie. Dostaje bieżący `scope` we
  właściwościach i sama decyduje, co tam pokazuje.
- Jeśli używa też warstwy 2a, twoja część należy do sesji zakresu, w którym została otwarta, a
  zabezpieczenie edytora pyta przed zmianą zakresu.

`scopes` ma typ wyprowadzony z deklaracji gospodarza: w każdej innej strefie to błąd typu, tak samo
jak poziom, którego gospodarz nie deklaruje. Schemat odrzuca listę bez `global` albo z powtórzonym
poziomem, a `check:admin-zones` odrzuca je wszystkie w drzewie. Strona gospodarza to punkt 10
`specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*.

## Pola encji gospodarza na dodanej zakładce {#host-entity-fields}

Niektóre wartości są faktami o samym rekordzie gospodarza: numer ubezpieczenia kredytu
organizacji, kod celny produktu. Ich miejsce jest we wpisie audytu gospodarza i pod regułami pól
formularza gospodarza, a nie w osobnym rekordzie, który twój panel zapisuje sam. Do takich wartości
twoja zakładka zawiera **pola slotu** zadeklarowanego formularza gospodarza
([Rozszerzenia formularzy panelu](./admin-form-extensions.md)), z punktem zaczepienia na zakładce
zamiast na polu albo sekcji formularza:

```ts
anchor: { tab: 'credit.insurance', position: 'start' }
```

`tab` to id zakładki, którą dodaje twój własny moduł, a `position` to `start` albo `end`. Gospodarz
musi wymieniać formularz slotu w `slotForms` swojego wpisu w `RECORD_TAB_HOSTS`:

| Gospodarz | `slotForms` |
| --- | --- |
| Organizacja | `organization.edit` |
| Klient | `customer_account.edit` |
| Edytor produktu | `product.edit` |

Szansa sprzedaży i projekt też mają zadeklarowany formularz, ale renderują go wewnątrz jednej
własnej karty, a nie wokół paska, więc panel dodany przez moduł by go nie znalazł. Nie wymieniają
żadnego formularza, dopóki to się nie zmieni. Zamówienie, zapytanie ofertowe i zadanie nie mają
zadeklarowanego formularza.

Co operator wtedy dostaje, bez żadnej zmiany w gospodarzu:

- Twój panel umieszcza pola komponentem `<ContributedTabFields />` z
  `@endora-commerce/admin-kit/components`, gdziekolwiek chce wśród własnej treści. Gospodarz
  renderuje twój panel wewnątrz swojego `DeclaredFormProvider` i dzięki temu komponent znajduje
  formularz.
- Wartości trafiają do własnego żądania gospodarza, w `extensions.<moduleId>`, i zapisuje je jeden
  przycisk Zapisz gospodarza. `fieldSlotHook` twojego modułu zapisuje je w poleceniu gospodarza,
  więc trafiają do wpisu audytu gospodarza i obowiązują je reguły pól formularza gospodarza. Nie są
  uczestnikiem sesji zapisu. Są wysyłane także wtedy, gdy ich karta jest zamknięta.
- Pole jest tylko do odczytu, gdy tak mówią udostępnione `slotPermissions`, i nie pojawia się, gdy
  odczyt gospodarza nie zwrócił klucza twojego modułu. W edytorze produktu poza zakresem Global są
  tylko do odczytu, jak każde pole slotu produktu.
- Odmowa (`422 FIELD_RULE_VIOLATION`, `FIELD_SLOT_INPUT_INVALID`, `403 FIELD_WRITE_FORBIDDEN`)
  wybiera twoją kartę i ustawia fokus na polu, niezależnie od karty, z której operator zapisywał.
  Gospodarz odczytuje ścieżkę odrzuconego pola funkcją `refusedFieldPath` zestawu narzędzi i
  przypisuje ją do zakładki przez `tabOfKey`.
- Na ekranie **Układ formularzy** taki slot jest wymieniony pod etykietą twojej karty. Operator może
  zmienić jego etykietę i pomoc albo go ukryć, ale nie przesunąć: jego miejscem jest karta.

`check:admin-forms` odrzuca punkt zaczepienia na zakładce, której twój moduł nie dodaje, albo na
formularzu, którego gospodarz zakładki nie wymienia, jako `unknown-anchor-tab`. Jak zadeklarować
slot, opisuje część
[Na zakładce, którą dodaje twój moduł](./admin-form-extensions.md#slots-on-a-contributed-tab);
stronę gospodarza opisuje punkt 11 `specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*.

## Jak ekran staje się gospodarzem {#adopting}

Ekran rekordu z zakładkami przechodzi na ten mechanizm jednym merge requestem we własnym module,
nie zmieniając żadnego pliku zestawu narzędzi i nie wymieniając żadnego modułu, który dodaje
zakładki: element strefy i jego właściwości, wpis `RECORD_TAB_HOSTS` zapisany literałami, jedno
wywołanie `useRecordTabZone('<zone>', props)` z zapamiętanymi właściwościami, jedno wstawienie
`contributed.tabs` do elementów jego `RecordTabs`, `contributed.renderPanel(activeTab)` w treści,
obsługa `?tab=` i test gospodarza z testowym modułem dodającym zakładkę. Listą kontrolną, ze
wszystkimi regułami, których musi przestrzegać, jest `specs/conventions/module-admin-surfaces.md`
§ *Record-tab hosts*: punkty 1–8 dla warstwy 1, punkt 9 dla gospodarza z jednym Zapisz, punkt 10
dla gospodarza z zakresami. Ekran rekordu z zakładkami dodany później przechodzi na mechanizm w
merge requeście, który dodaje jego pasek, chyba że ten merge request wyjaśnia, dlaczego nie.

Dwaj gospodarze, których warto przeczytać przed napisaniem trzeciego:

- organizacja, z warstwą 2a: strona `OrganizationDetail.tsx` modułu `organizations`, jej stałe
  zakładek i `organizationTabOf` w `organization-detail-tabs.ts` oraz test gospodarza
  `admin/test/modules/organizations/OrganizationDetail.record-tabs.test.tsx`;
- edytor produktu, z warstwami 2a i 2b: strona `ProductEditor.tsx` modułu `catalog`, jego stałe
  zakładek w `product-editor-tabs.ts` oraz test gospodarza
  `admin/test/modules/catalog/ProductEditor.record-tabs.test.tsx`.

## Kontrole {#checks}

`pnpm --filter backend run check:admin-zones` czyta każde miejsce renderowania i każdy wkład,
względem `RECORD_TAB_HOSTS` ze zbudowanych kontraktów (najpierw uruchom `pnpm run build:packages`):

| Wynik | Waga | Zgłasza |
| --- | --- | --- |
| `record-tab-zone-wrong-renderer` | odmowa | strefę zakładek rekordu użytą w `<AdminZone>` albo `useAdminZone`; renderuje ją tylko `useRecordTabZone` |
| `record-tab-id-reserved` | odmowa | id dodanej zakładki, które jest jednym z `reservedIds` gospodarza |
| `record-tab-id-duplicate` | odmowa | dwa wkłady do jednej strefy z jednym id |
| `computed-tab-id` | odmowa | `tab.id`, które nie jest literałem tekstowym |
| `record-tab-id-foreign-prefix` | odmowa | id z kropką, którego przedrostek to id innego modułu |
| `record-tab-scopes-unscoped` | odmowa | `scopes` w strefie, której gospodarz nie deklaruje `scopeLevels`, bez `global`, z poziomem, którego gospodarz nie deklaruje, albo niezapisane jako tablica literałów tekstowych |
| `record-tab-forward-unreadable` | odmowa | `recordTabForward`, którego `from` nie jest literałem tekstowym |
| `record-tab-forward-wrong-zone` | odmowa | `recordTabForward` łączący strefę, która nie jest strefą zakładek rekordu, albo strefę z nią samą |
| `whenSetting-undeclared` | odmowa | `whenSetting` (pozycja menu, akcja palety, wkład) wskazujące ustawienie, którego żaden moduł nie deklaruje jako logicznego z `surfaceFlag: true`, albo którego `code` nie jest literałem tekstowym |
| `record-tab-id-not-namespaced` | ostrzeżenie; kod wyjścia bez zmian | id dodanej zakładki bez przedrostka `<moduleId>.` |

`pnpm --filter backend run check:admin-forms` dodaje `unknown-anchor-tab`, odmowę: slot z punktem
zaczepienia na zakładce, której jego moduł nie dodaje, albo na formularzu, którego gospodarz
zakładki nie wymienia w `slotForms`.

Każde uruchomienie wypisuje każdą dodaną zakładkę jako strefę, id i moduł:

```text
[admin-zones] record-tab opportunity.detail.tabs tasks (module=tasks) <file>:<line>
```

Poza tym:

- `tsc` odrzuca element strefy bez deklaracji gospodarza i odwrotnie, panel albo funkcję licznika
  niepasujące do właściwości strefy, `useSaveParticipant` w strefie bez sesji oraz `scopes` u
  gospodarza bez poziomów zakresu;
- test zarejestrowanych pakietów tłumaczeń
  (`backend/test/unit/_i18n/registered-bundles-shape.test.ts`) odrzuca `labelKey` albo
  `countLabelKey`, którego brakuje w `en.json` albo `pl.json` twojego modułu;
- `check:release-intent` pilnuje nazw stref, ich właściwości oraz zarezerwowanych i domyślnych id
  każdego gospodarza jako powierzchni kontraktu (*Co należy do powierzchni kontraktu* poniżej).

## Co należy do powierzchni kontraktu {#contract-surface}

Nazwa strefy zakładek rekordu jest **stabilna**: zmienia się tylko przez wydanie nowej nazwy obok
starej, oznaczonej jako przestarzała przez jedno wydanie. Jej właściwości są **tylko rozszerzane**:
gospodarz może dodać właściwość, nigdy jej usunąć ani zawęzić. `reservedIds` i `defaultTab`
gospodarza są **stabilne**: id, którego twoja zakładka nie może zająć, nie pojawia się między
wydaniami bez zapowiedzi. [Powierzchnia kontraktu](./contract-surface.md) wyjaśnia, co każdy
poziom oznacza dla twojego modułu.

## Wcześniejsze rozwiązania {#prior-art}

Magento 2, Medusa.js v2 i Sylius 2 pozwalają modułowi dodawać elementy do ekranu rekordu w panelu.
Porównanie, przygotowane na potrzeby tego projektu i przechowywane razem ze źródłami w
`specs/197-universal-record-tabs/research.md` § *Prior art*:

| | Magento 2 | Medusa.js v2 | Sylius 2 | Endora |
| --- | --- | --- | --- | --- |
| Jednostka wkładu | fieldset, modyfikator formularza albo blok starszej zakładki | widżet w stałej strefie | dwa hookable Twig, jeden dla linku zakładki i jeden dla treści | jedna deklaracja: etykieta, licznik i panel razem |
| Własna zakładka | tak, w dwóch niezgodnych systemach | nie; widżety układają się jeden pod drugim | tak | tak |
| Udział w zapisie gospodarza | automatycznie dla atrybutów EAV, poza tym observer albo plugin | nigdy; drugi przycisk Zapisz | rozszerzenia formularzy tak | opcjonalny i typowany (warstwa 2a) |
| Zakres | gospodarz obsługuje tylko atrybuty EAV | brak | tylko własne modele gospodarza | deklarowany przez zakładkę (warstwa 2b) |
| Uprawnienie na zakładkę | sprawdzane ręcznie | sprawdzane ręcznie | brak w rdzeniu | zadeklarowane `requiredPermission`, stosowane przed załadowaniem czegokolwiek |
| Kolejność | `sortOrder` | układ operatora | `priority` | `weight`, potem id modułu, w miejscu wybranym przez gospodarza |

Co przejęliśmy: typowane miejsce z dowolnym panelem, który sam zapisuje swoje dane (widżet Medusy),
oraz etykietę i treść deklarowane razem (zamiast dwóch hooków Syliusa, które mogą się rozjechać).
Czego nie przejęliśmy: niejawnego albo spóźnionego udziału w zapisie gospodarza (observery Magento)
oraz ukrywania zakładki przez panel, który nic nie renderuje, co nadal kosztuje pobranie kodu i
zostawia pustą zakładkę.

## Zobacz też {#see-also}

- [Rozszerzenia formularzy panelu](./admin-form-extensions.md) — pola twojego modułu w formularzu
  z rdzenia.
- [Drabina dostosowań](./customisation-ladder.md) — gdzie rozszerzenia panelu mieszczą się wśród
  sposobów zmiany rdzenia.
- [Uprawnienia](./permissions.md) — kody uprawnień i `requireAdmin`.
