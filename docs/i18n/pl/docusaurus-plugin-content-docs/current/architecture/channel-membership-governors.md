---
title: Strażnicy przynależności do kanałów sprzedaży
description: Jak moduł przejmuje przynależność encji danego typu do kanału sprzedaży przez usługę przynależności jądra — strażnik, jego token zapisu, pomijanie i odmowa oraz wyjątek od zasady co najmniej jednego kanału.
sidebar_label: Strażnicy przynależności
---

# Strażnicy przynależności do kanałów sprzedaży

To, które produkty, metody płatności czy Organizacje należą do kanału sprzedaży, jest zapisane
w tabelach powiązań kanału, a każdy zapis do nich przechodzi przez jedną usługę jądra,
`SalesChannelMembershipService`, dostępną dla modułów jako `salesChannelMembershipPort`. Zwykle
przynależność może zapisać każdy, kto ma powód: administrator na ekranie kanału, tworzenie produktu
przypisujące nowy produkt do kanału domyślnego, import, konektor.

**Strażnik przynależności** pozwala jednemu modułowi przejąć tę decyzję dla wybranych kanałów.
Pierwszym jest *reguła witryny* modułu Reguły widoczności produktów: gdy reguła zostanie dołączona do
kanału witryny, aktywny produkt jest w tym kanale dokładnie wtedy, gdy spełnia regułę, i żaden inny
zapis nie może zmienić przynależności produktów do tego kanału.

Sprawdzenie jest w usłudze przynależności, a nie w każdym wywołującym, ponieważ usługa to jedyne
miejsce, przez które przechodzi każdy zapis — także pakiety konektorów spoza tego repozytorium, które
wywołują port przynależności bezpośrednio i nie wiedziałyby o regule.

## Decyzja dla jednej pary {#the-decision}

Zanim mutacja doda lub usunie parę `(kanał, encja)`, usługa pyta strażników zarejestrowanych dla
danego typu encji, czy kanał podlega regule. Strażnik odpowiada na `EntityManager` samej mutacji,
wewnątrz jej transakcji, etykietą reguły, która obejmuje kanał, albo `null`.

| Kanał… | Wywołujący przekazał… | Para jest… |
| --- | --- | --- |
| nie podlega regule (albo moduł strażnika jest wyłączony) | cokolwiek | zapisywana jak dotąd |
| podlega regule | `governorToken` modułu strażnika | zapisywana, a `source` wywołującego trafia do wpisu dziennika przynależności |
| podlega regule | `onGoverned: 'refuse'` | odrzucana: `409 CHANNEL_MEMBERSHIP_GOVERNED` z nazwą reguły, nic z mutacji nie jest zapisane |
| podlega regule | żadne z nich (domyślnie `onGoverned: 'skip'`) | pomijana; reszta mutacji jest wykonywana, a wynik wymienia kanał w `skippedGovernedChannelIds` |

Domyślne jest **pomijanie**, aby zapisy automatyczne — tworzenie produktu, duplikowanie, import,
konektory — działały bez zmian: nadal zapisują każdy kanał bez reguły. Wywołujący, który działa na
jawne żądanie administratora, przekazuje `onGoverned: 'refuse'`, aby administrator dowiedział się,
dlaczego nic się nie stało; dziś są to ścieżki przynależności po stronie kanału w `sales_channels`
oraz aktualizacja zbiorcza katalogu.

Strażnik, który **rzuca błąd**, odrzuca mutację. Nigdy nie jest to odczytywane jako „nie podlega
regule”.

## Dla każdej metody {#per-method}

`MembershipMutationOptions` zyskuje trzy pola opcjonalne — `onGoverned`, `governorToken` i `source`
— a `MembershipMutationResult` zyskuje `skippedGovernedChannelIds`, nieobecne, gdy nic nie
pominięto. Wywołujący, który nie przekazuje żadnego z nich, nie widzi różnicy w kanale bez reguły.

- `addToChannel`, `removeFromChannel` — jedna para, rozstrzygana jak w tabeli.
- `addManyToChannel`, `removeManyFromChannel` — wiele encji jednego typu w jednym kanale, zapisanych
  zbiorczo (`specs/202-product-visibility-rules/` R-11: podpięcie reguły przenosi dziesiątki tysięcy). Kanał jest rozstrzygany
  raz, jak w tabeli; dla każdej encji wynik, wpis audytu i zdarzenie są takie jak przy pojedynczym
  wywołaniu. `removeManyFromChannel` sprawdza regułę co najmniej jednego kanału dla każdej encji,
  zanim cokolwiek usunie, więc odrzucona partia niczego nie zapisuje. Partia zapisuje się w całości
  albo wcale: z `em` w otwartej transakcji dołącza do niej, bez niej otwiera własną, a jej zdarzenia
  następują po jej zatwierdzeniu. Identyfikatory są porównywane bez względu na wielkość liter
  (zamieniane na małe, każdy liczony raz). Wynikiem jest `MembershipBatchResult`: `changedIds`,
  `fallbackAppliedToDefaultIds` i `skippedGovernedChannelIds`.
- `replaceChannelsForEntity` — najpierw rozstrzygana jest każda para, która by się zmieniła. Pary
  w kanałach z regułą, których wywołujący nie może zapisać, **zostają bez zmian** (pominięte) albo
  odrzucają całe wywołanie; reszta żądanego zbioru jest stosowana.
- `copyAllChannels` — każda para jest rozstrzygana, zanim którakolwiek zostanie zapisana, więc
  odmowa zostawia cel nietknięty; pominięte kanały są zgłaszane.
- `bindToDefaultIfEmpty` — kanał domyślny z regułą niczego nie przypisuje.
- `removeFromChannel` z `fallbackToDefault` — przejście do kanału domyślnego z regułą **nie jest
  przejściem**: usunięcie ostatniego kanału jest odrzucane kodem `ENTITY_WOULD_HAVE_ZERO_CHANNELS`.
- `isGoverned(entityType, channelId, { em? })` — pyta bez zapisu: etykieta reguły albo `null`. Użyj
  go przed zapisem, który nie przechodzi przez mutatory; `sales_channels` pyta o to, zanim usunięcie
  kanału przepnie osierocone produkty do kanału domyślnego, i odmawia, gdy kanał domyślny podlega
  regule.

### Zasada co najmniej jednego kanału {#channel-floor}

Usługa zwykle odmawia zostawienia encji bez kanału. Dla typu encji objętego strażnikiem ta zasada nie
obowiązuje dokładnie w dwóch przypadkach, a oba kończą się encją bez kanału, dopóki reguła jej nie
dopuści:

1. zapis z tokenem strażnika — reguła usuwa produkt z jego jedynego kanału;
2. żądanie, które wskazało kanał z regułą, a ten został pominięty — `bindToDefaultIfEmpty` do kanału
   domyślnego z regułą albo `replaceChannelsForEntity`, którego żądany zbiór zawiera tylko kanały
   z regułą (konektor tworzący produkt w swoim kanale z regułą).

Każda inna ścieżka zachowuje zasadę. Encja nigdy nie jest przenoszona do innego kanału w miejsce
kanału z regułą.

## Rejestrowanie strażnika {#contributing}

Moduł pobiera `salesChannelMembershipGovernors` w **haku startowym** i rejestruje się raz:

```ts
import type {
  ChannelMembershipGovernorRegistryPort,
  GovernorWriteToken,
} from '@endora-commerce/platform/kernel';

let token: GovernorWriteToken | undefined; // kept in the module's closure

ctx.onBoot(() => {
  const registry = ctx.cradle<{
    salesChannelMembershipGovernors: ChannelMembershipGovernorRegistryPort;
  }>().salesChannelMembershipGovernors;
  token = registry.register({
    moduleId: 'my_module',
    entityTypes: ['product'],
    async governs(em, channelId) {
      // One read of your own table, on `em`, inside the caller's transaction. No cache.
      const rule = await findRuleForChannel(em, channelId);
      return rule ? { ruleLabel: rule.name } : null;
    },
  });
});
```

Własne zapisy modułu przekazują wtedy token:

```ts
await salesChannelMembershipPort.addToChannel(channelId, 'product', productId, {
  em,
  governorToken: token,
  source: `my_rule:${ruleId}`,
});
```

Zasady tego punktu rozszerzeń:

- **Tylko przy starcie, raz na identyfikator modułu.** Oba korzenie kompozycji zamykają rejestr po
  wykonaniu haków startowych; późniejsze `register` rzuca błąd, podobnie jak drugi strażnik tego
  samego modułu.
- **Obecność jest sprawdzana przy każdej mutacji.** Strażnik wyłączonego modułu niczego nie
  pilnuje, a moduł włączony później pilnuje od następnego zapisu — bez restartu. Rejestruj bez
  sprawdzania obecności.
- **`governs` tylko czyta, na podanym `em`, i niczego nie zapamiętuje**, więc dołączenie lub
  odłączenie reguły działa od następnego zapisu w każdym procesie. Nie może opróżniać ani rejestrować
  encji w menedżerze wywołującego.
- **`ruleLabel` to tekst wpisany przez użytkownika.** Pojawia się w komunikacie odmowy i w jej
  szczególe `rule`; wyświetlaj go wyłącznie jako tekst.

## Sprawdzanie przyjęcia do kanału {#admission-checks}

Strażnik decyduje o **kanale**. Właściciel typu encji może też wiedzieć, dlaczego jedna **encja** nie
może dołączyć do kanału obok tych, które już w nim są: `catalog` odmawia produktowi, którego klucz URL
ma inny produkt tego kanału. Rejestruje sprawdzenie w haku startowym, w
`salesChannelMembershipAdmissionChecks`:

```ts
registry.register({
  moduleId: 'my_module',
  entityTypes: ['product'],
  async refusals(em, { channelId, entityIds, actorAdminUserId }) {
    // Zwraca encje, które nie mogą dołączyć: `{ entityId, entityName?, code, message, details? }`.
    return [];
  },
});
```

- Pyta o nie każda metoda dodająca parę, na `EntityManager` mutacji i zawsze w transakcji, tylko o
  encje, które naprawdę by dołączyły. Dostaje od razu całą partię: odczytaj ją jednym zapytaniem. Nikt
  go nie omija, także posiadacz tokenu reguły.
- Encja z odmową zostaje pominięta i wymieniona w `admissionRefusals`. Z `onAdmissionRefused: 'refuse'`
  całe wywołanie jest odrzucane z `409`, kodem sprawdzenia i jego szczegółami. Przejście do kanału
  domyślnego i `replaceChannelsForEntity` są zawsze odrzucane, nigdy pomijane.
- `admissionRefusals(entityType, channelId, ids, { em, actorAdminUserId })` pyta bez zapisu, dla
  wywołującego, który sam zapisuje pary; tak robi usuwanie kanału.
- `movedToDefault` jest ustawione, gdy encje straciłyby ostatni kanał i przeszły do domyślnego; komunikat
  może wtedy powiedzieć, co zrobić zamiast „dodaj ponownie”.
- Samo `changed: false` znaczy, że encja już była w kanale. Gdy obok jest `admissionRefusals`, encja
  dostała odmowę.
- Jedno wywołanie może dodać encję do kilku kanałów w jednej transakcji (`replaceChannelsForEntity`,
  `copyMemberships`). Sprawdzenie, które zakłada blokady, ma wtedy metodę
  `prepare(em, { channelIds, entityIds })`: jądro woła ją raz przed pytaniem o odmowy, a sprawdzenie
  zakłada w niej blokady wszystkich kanałów w swojej zwykłej kolejności. Ta metoda tylko zakłada
  blokady, a odmowy nadal pochodzą z `refusals`. Zakładane kanał po kanale
  mogłyby sprawić, że dwa takie wywołania czekają na siebie nawzajem.
- Sprawdzenie działa w transakcji wywołującego. Trzymaj blokady jak najkrócej i czytaj na przekazanym
  `em`: gdy inni czekają na Twoją blokadę, drugie połączenie może nie być wolne.
- Pomiń `entityName` i nie podawaj w `details` niczego, czego `actorAdminUserId` nie może widzieć.
- Tak jak przy strażnikach: jedno sprawdzenie na moduł, tylko przy starcie; sprawdzenie wyłączonego
  modułu niczego nie odrzuca; sprawdzenie, które rzuca błąd, odrzuca mutację.

## Token zapisu {#write-token}

Każdy moduł może pobrać wszystko z kontenera DI, więc token nie może tam trafić. `register` zwraca go
raz, a rejestr rozpoznaje go **po tożsamości** w prywatnej mapie: obiekt o identycznej strukturze nie
jest tokenem, a nic publicznego go nie tworzy. Trzymaj go w domknięciu modułu. Kontener zawiera tylko
zamrożony obiekt z `register`; zamykanie rejestru, wyszukiwanie tokenu i sprawdzanie reguły zostają
przy kompozycji i usłudze przynależności.

`source` jest uwzględniane tylko dla pary, którą obejmuje token. Przy każdym innym zapisie jest
ignorowane, więc moduł nie może podszyć się pod regułę w dzienniku.

## Błędy {#errors}

`409 CHANNEL_MEMBERSHIP_GOVERNED` deklaruje `sales_channels` i tłumaczy w swoim pakiecie; jego
`details` zawierają `channelId` i `rule`, a przetłumaczone zdanie podaje nazwę reguły. Kanał
domyślny z regułą przy usuwaniu kanału lub przy przejściu do kanału domyślnego daje
`422 ENTITY_WOULD_HAVE_ZERO_CHANNELS`.

## Gdzie to jest {#where-it-is}

- `packages/platform/src/kernel/sales-channels/membership-governors.ts` — rejestr, typy strażnika
  i tokenu.
- `packages/platform/src/kernel/sales-channels/sales-channel-membership.service.ts` — decyzja w każdym
  mutatorze i wyjątek od zasady co najmniej jednego kanału.
- Typy `ChannelMembershipGovernor`, `ChannelMembershipGovernance`,
  `ChannelMembershipGovernorRegistryPort` i `GovernorWriteToken` są eksportowane z
  `@endora-commerce/platform/kernel`; klasa rejestru nie jest.
