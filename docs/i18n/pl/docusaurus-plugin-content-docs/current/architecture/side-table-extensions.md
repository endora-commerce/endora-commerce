---
title: Rozszerzenia przez tabele poboczne
description: Jak moduł przechowuje własne dane o rekordzie rdzenia w należącej do niego tabeli — deklaracja, kontrole przy migracji i przy starcie, atomowy zapis przez hook polecenia, odczyt przez port odczytu gospodarza, stan wyłączenia i odinstalowanie.
sidebar_label: Rozszerzenia przez tabele poboczne
---

# Rozszerzenia przez tabele poboczne

Twoja instancja musi przechowywać o rekordzie rdzenia coś, czego rdzeń nie modeluje. Typowy
przykład to klucz, pod którym twój system ERP zna każdą organizację. Zwykle rozwiązaniem jest
własna tabela, kluczowana identyfikatorem wiersza rdzenia. To **tabela poboczna**, stopień **D1**
drabiny danych opisanej na stronie
[Drabina dostosowań](./customisation-ladder.md#the-data-ladder-where-new-data-lives). Tabelę i
jej encję piszesz ty. Platforma przy każdym `migrate` i każdym starcie sprawdza, czy mają
właściwy kształt. Aktualizacja rdzenia nie może zepsuć tej tabeli tak, żeby platforma tego nie
zauważyła.

Ta strona jest dla autora instancji, który buduje moduł nakładkowy (overlay) wdrożenia.
Zainstalowany pakiet i moduł rdzenia deklarują tabele poboczne dokładnie tak samo. Różni się
tylko `origin` widoczne w komunikatach i listach.

Sama reguła ma jedno pełne sformułowanie: punkt 4b pliku
`specs/conventions/module-migrations.md` w repozytorium. Ta strona przechodzi przez nią na
działającym module. Gdyby oba teksty wydawały się sobie przeczyć, rację ma konwencja.

## Moduł referencyjny

`backend/src/apps/example/modules/example_erp_keys/` to referencyjny moduł nakładkowy
wdrożenia `example`. Kopiuj go, gdy budujesz własny. Przechowuje jeden klucz ERP na
organizację, unikalny w całym sklepie, w tabeli pobocznej przy `organizations`:

| Plik | Co zawiera |
| --- | --- |
| `manifest.ts` | deklarację `extends`, zależność od `organizations`, kontrolkę aktywacji |
| `entities/example-erp-organization-key.entity.ts` | encję tabeli pobocznej |
| `migrations/20261127T080901_example_erp_keys_create_organization_keys.ts` | tabelę poboczną i jej kaskadowy klucz obcy |
| `hooks/fill-erp-key.ts` | własne polecenie zapisu modułu i hook `beforeCommit`, który je wykonuje |
| `services/erp-keys.ts` | loader stojący za `include: ['extensions.example_erp_keys']` |
| `ports.ts` | schemat wartości, którą dołącza loader |
| `backend.ts` | rejestracje: encje, hook, loader, port, trasa panelu administracyjnego |

Jego zachowanie sprawdzają testy, które możesz skopiować:
`backend/test/integration/overlay/example-erp-keys.test.ts` (hook, odczyt, izolacja tenantów,
stan wyłączenia) oraz
`backend/test/integration/_lifecycle/example-erp-keys-uninstall.integration.test.ts` (kontrole
na wykrytym module nakładkowym i twarde odinstalowanie).

## Kiedy tabela poboczna jest właściwą odpowiedzią

Dane mają trzy stopnie poniżej „poproś właściciela”. Zaczynasz od dołu:

| Potrzebujesz | Użyj |
| --- | --- |
| Pola, które operator definiuje i edytuje w panelu administracyjnym, bez kodu | **D0** — [pola niestandardowe w czasie działania](./custom-fields.md) |
| Danych należących do twojego modułu, dotyczących rekordu rdzenia: z własnymi ograniczeniami (klucz unikalny w całym sklepie), własnymi typami, wierszami zapisywanymi wyłącznie przez twój moduł, w tabeli, która znika razem z modułem | **D1** — tabela poboczna (ta strona) |
| Wartości, która należy **do** wiersza rdzenia: jest z nim odczytywana, indeksowana i unikalna w jego obrębie | **D2** — [zadeklarowane kolumny rozszerzeń](./schema-extensions.md) |

Tabela poboczna ma kilka cech, których nie mają kolumny D2. Mogą ją mieć tabele gospodarzy pól
niestandardowych: `organizations`, `customer_accounts`, `orders`, `quote_requests`, `products`,
`categories`, `crm_opportunities`, `projects`, `tasks` i `project_comments`. Tabela notatek szans
CRM, `crm_opportunity_comments`, też jest gospodarzem, ale jej przynależność do tenanta nie
dopuszcza tabeli pobocznej. D2 otwiera tylko `organizations`. Tabela gospodarza pozostaje nietknięta, poza wskazującym na nią kluczem obcym.
Twarde odinstalowanie usuwa tabelę razem z twoim modułem.

## Deklaracja

Manifest wskazuje gospodarza w postaci `<ownerModuleId>.<EntityClassName>` oraz tabelę, której
właścicielem jest twój moduł:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/manifest.ts -->

```ts
/** The host this module extends, and the side table it owns on it. */
export const EXAMPLE_ERP_KEYS_HOST = 'organizations.Organization';
export const EXAMPLE_ERP_KEYS_TABLE = 'example_erp_keys_organization_keys';
```

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/manifest.ts -->

```ts
  dependencies: ['auth', 'organizations', 'settings'],
  activation: { settingCode: EXAMPLE_ERP_KEYS_SETTING_CODES.ACTIVATION, default: true },
  settings,
  i18n: { bundlesDir: 'i18n' },
  extends: [{ entity: EXAMPLE_ERP_KEYS_HOST, table: EXAMPLE_ERP_KEYS_TABLE }],
```

Moduł-właściciel gospodarza musi należeć do twoich `dependencies`, bezpośrednio albo przez inną
zależność. Ta zależność sprawia też, że twoja migracja wykonuje się po migracji tworzącej tabelę
gospodarza. Deklaracja wskazująca tabelę, która nie jest gospodarzem, pomijająca zależność albo
powtarzająca tabelę jest odrzucana, zanim cokolwiek wystartuje. Komunikat podaje moduł, tabelę
i sposób naprawy.

## Tabela i jej encja

Klucz główny tabeli to **jedna kolumna**: identyfikator wiersza gospodarza i zarazem klucz obcy
do niego z `on delete cascade`. Utwórz ją we własnej migracji:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/migrations/20261127T080901_example_erp_keys_create_organization_keys.ts -->

```ts
export class Migration20261127T080901ExampleErpKeysCreateOrganizationKeys extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table "example_erp_keys_organization_keys" (
        "organization_id" uuid not null,
        "erp_key" text not null,
        "created_at" timestamptz not null default now(),
        constraint "example_erp_keys_organization_keys_pkey" primary key ("organization_id"),
        constraint "example_erp_keys_organization_keys_erp_key_unique" unique ("erp_key"),
        constraint "example_erp_keys_organization_keys_organization_fk"
          foreign key ("organization_id") references "organizations" ("id") on delete cascade
      );
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "example_erp_keys_organization_keys";`);
  }
}
```

Klucz obcy nie jest zapisem do `organizations`, więc zabezpieczenie obcego schematu, w którym
wykonuje się każda migracja modułu nakładkowego i pakietu, go przepuszcza. Tabela należy do
twojego modułu, bo mapuje ją twoja encja:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/entities/example-erp-organization-key.entity.ts -->

```ts
@OrgScoped()
@Entity({ tableName: 'example_erp_keys_organization_keys' })
export class ExampleErpOrganizationKey {
  [OptionalProps]?: 'createdAt';

  @PrimaryKey({ type: 'uuid', fieldName: 'organization_id' })
  organizationId!: string;

  @Unique({ name: ERP_KEY_UNIQUE_CONSTRAINT })
  @Property({ type: 'text' })
  erpKey!: string;

  @Property({ type: 'timestamptz', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
```

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/backend.ts -->

```ts
export const entities = [ExampleErpOrganizationKey];
```

**Dekorator zakresu tenanta idzie za gospodarzem.** Wiersz poboczny należy do tego tenanta, do
którego należy wiersz gospodarza, i nigdy nie ma własnej kopii `organization_id`, która mogłaby
się zdezaktualizować. Przy `organizations`, która sama jest tenantem, encja poboczna ma
`@GlobalEntity()` albo `@OrgScoped()` kluczowane jej kluczem głównym. Moduł referencyjny używa
drugiej formy, więc klucz innej organizacji jest „nie znaleziony”. Każdy z pozostałych
gospodarzy dopuszcza jedną formę. Jeśli wybierzesz złą, platforma ją odrzuci, a komunikat poda
formę, której wymaga twój gospodarz. Pełna tabela jest w konwencji.

## Co sprawdzają `migrate` i start

Tych kontroli nigdy nie uruchamiasz sam. Wykonują się wszędzie tam, gdzie platforma otwiera bazę
danych:

- **Przy starcie ORM** (każde `migrate`, każdy start, każde `install` cyklu życia) sprawdzana jest
  encja: zadeklarowaną tabelę mapuje encja twojego modułu, ma ona jedną właściwość klucza
  głównego typu `uuid`, a jej dekorator zakresu tenanta należy do form dopuszczanych przez
  gospodarza.
- **Wewnątrz transakcji `migrate`**, po wykonaniu twoich migracji, jedno zapytanie do katalogu
  sprawdza naraz wszystkie zadeklarowane tabele poboczne: tabela istnieje, klucz obcy równy jej
  kluczowi głównemu wskazuje klucz główny gospodarza, a ten klucz jest kaskadowy. Naruszenie
  wycofuje cały przebieg. `install` cyklu życia przechodzi tą samą drogą.
- **Przy starcie** to samo zapytanie wykonuje się w trybie tylko do odczytu, a naruszenie
  powstrzymuje start backendu. Tak wychodzi na jaw klucz obcy usunięty ręcznie albo utracony
  przy aktualizacji.

Każde zgłoszenie podaje regułę, moduł, tabelę i sposób naprawy. Wszystkie zgłoszenia jednego
przebiegu są wypisywane razem.

Aby zobaczyć wszystkie tabele poboczne, uruchom `pnpm run module:schema-extensions list` w
katalogu głównym instancji. W klonie repozytorium Endora Commerce to samo polecenie ma postać
`pnpm --filter backend run module:schema-extensions list`. Każda tabela poboczna to wiersz
`entity-extension` ze statusem `verified`, `violation:<rule>`, `undeclared` albo `unowned`.
`--json` i `--module <id>` działają tak samo jak dla kolumn.

**Zadeklaruj każdą tabelę poboczną, którą już masz.** To samo zapytanie znajduje też tabele o
kształcie tabeli pobocznej, których nikt nie zadeklarował: każdą tabelę, której cały klucz główny
jest jednocześnie kluczem obcym do hosta, z dowolną akcją przy usuwaniu (`cascade`, `restrict`,
`set null`…). Po zadeklarowaniu jej klucz musi mieć `on delete cascade`, jak w każdej innej
tabeli pobocznej. Tabela mapowana przez encję modułu jest zgłaszana jako `undeclared-entity-extension`. Od wydania 0.114.0 jest odrzucana przy
`migrate` i przy starcie, tak jak naruszenie; w 0.113.0 było to ostrzeżenie. Zgłoszenie podaje
wpis `extends`, który trzeba dodać. Tabela, której nie mapuje już żaden moduł, to `unowned-entity-extension` i zawsze
daje tylko ostrzeżenie.

## Zapis, atomowo z wierszem rdzenia

Platforma nie daje żadnej drogi zapisu do twojej tabeli. Twój moduł zapisuje własne wiersze
własnymi poleceniami (Command), więc te zapisy są audytowane jak każdy inny zapis. Tutaj zapis
to jedno polecenie:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/hooks/fill-erp-key.ts -->

```ts
export function setErpKeyCommand(organizationId: string, erpKey: string): Command<null> {
  return {
    action: SET_ERP_KEY_ACTION,
    objectType: 'organization',
    objectId: organizationId,
    async run({ em }) {
      em.create(ExampleErpOrganizationKey, { organizationId, erpKey });
      try {
        await em.flush();
      } catch (error) {
        // The flush writes everything pending on the transaction, so only a
        // violation of this module's own constraint is a key already taken;
        // another hook's violation reaches its caller unchanged.
        if (
          error instanceof UniqueConstraintViolationException &&
          (error as UniqueConstraintViolationException & { constraint?: unknown }).constraint === ERP_KEY_UNIQUE_CONSTRAINT
        ) {
          throw new CommandHookRefusal(
            409,
            EXAMPLE_ERP_KEYS_ERROR_CODES.KEY_TAKEN,
            'Another organization already holds this ERP key.',
          );
        }
        throw error;
      }
      return { result: null, before: null, after: { changedFields: ['erpKey'] } };
    },
  };
}
```

Aby wiersz poboczny powstał **w tej samej transakcji** co organizacja, moduł rejestruje
[hook polecenia](./command-bus.md#command-hooks-beforecommit) `beforeCommit` na akcji
gospodarza, którą ten zadeklarował jako dostępną dla hooków:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/backend.ts -->

```ts
ctx.commandHooks([
  {
    id: 'fill-erp-key',
    on: ORGANIZATION_HOOKABLE_ACTIONS.create,
    phase: 'beforeCommit',
    handler: fillErpKeyOnCreate,
  },
]);
```

Hook wykonuje polecenie przez `ctx.run`, w transakcji samego tworzenia. Następnie zgłasza
zapisane pole przez jego **nazwę**, nigdy przez wartość:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/hooks/fill-erp-key.ts -->

```ts
export async function fillErpKeyOnCreate(ctx: CommandHookContext<OrganizationCreateHookData>): Promise<void> {
  if (ctx.extension === undefined) return;
  const parsed = ErpKeyInputSchema.safeParse(ctx.extension);
  const erpKey = parsed.success ? normalizeErpKey(parsed.data.erpKey) : '';
  if (!ERP_KEY_PATTERN.test(erpKey)) {
    throw new CommandHookRefusal(
      422,
      EXAMPLE_ERP_KEYS_ERROR_CODES.KEY_INVALID,
      'An ERP key is 1–40 letters, digits and hyphens, starting with a letter or a digit.',
    );
  }
  await ctx.run(setErpKeyCommand(ctx.data.organization.id, erpKey));
  ctx.noteAuditChanges(['erpKey']);
}
```

Wywołujący po stronie serwera, na przykład import z ERP, przekazuje klucz jako dane rozszerzenia:
`organizationCommandPort.create(input, { extensions: { example_erp_keys: { erpKey } } })`. Żadna
treść żądania HTTP nie zawiera `extensions`, więc tworzenie przez administratora przechodzi bez
zmian. Skutki:

- Organizacja i jej klucz są zatwierdzane razem albo wcale. Odrzucony klucz (`422` przy złym
  formacie, `409` przy kluczu już zajętym) wycofuje całe tworzenie.
- Wpis audytu samej organizacji dostaje `extensions.example_erp_keys.changedFields: ['erpKey']`.
  Polecenie modułu zapisuje własny wpis, `example_erp_keys.key.set`. Żaden z tych wpisów nie
  zawiera samego klucza.

Hook trzyma transakcję gospodarza otwartą, dopóki działa, więc nie wykonuje żadnych zdalnych
wywołań.

## Odczyt przez port odczytu gospodarza

Inne moduły czytają twoje dane przez opublikowany port odczytu gospodarza, a nie przez twój
port. Twój moduł rejestruje dla gospodarza jeden **loader**, obok hooka:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/backend.ts -->

```ts
ctx.entityExtensionLoaders([
  {
    host: EXAMPLE_ERP_KEYS_HOST,
    schema: ExampleErpKeyExtensionSchema,
    load: loadErpKeys,
    // Also on the Organization admin reads (`?extensions=example_erp_keys`),
    // and only to an admin holding this module's own read code (issue #2078).
    adminReads: true,
    readPermission: EXAMPLE_ERP_KEYS_PERMISSION,
  },
]);
```

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/ports.ts -->

```ts
/** The extension attribute's value on an Organization record. */
export const ExampleErpKeyExtensionSchema = z.object({ erpKey: z.string().regex(ERP_KEY_PATTERN) }).strict();
export type ExampleErpKeyExtension = z.infer<typeof ExampleErpKeyExtensionSchema>;
```

Loader czyta wszystkie żądane identyfikatory jedną instrukcją:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/services/erp-keys.ts -->

```ts
export async function loadErpKeys(
  ids: readonly string[],
  { em }: { readonly em: EntityManager },
): Promise<ReadonlyMap<string, ExampleErpKeyExtension>> {
  if (ids.length === 0) return new Map();
  const rows = await em.find(ExampleErpOrganizationKey, { organizationId: { $in: [...ids] } });
  return new Map(rows.map((row) => [row.organizationId, { erpKey: row.erpKey }]));
}
```

Konsument prosi o moduł po nazwie:
`organizationDetailsPort.findByIds(ids, { include: ['extensions.example_erp_keys'] })`. Każdy
rekord ma wtedy `extensions: { example_erp_keys: { erpKey: 'SAP-42' } }` albo
`{ example_erp_keys: null }`, gdy organizacja nie ma klucza. Porty odczytu dziewięciu agregatów
(wszystkich gospodarzy powyżej poza dwiema tabelami notatek, które nie mają własnego portu odczytu)
przyjmują `include` w metodach zwracających rekordy.

Ten sam loader udostępnia też klucze w odczytach szczegółów i listy organizacji w panelu
administracyjnym, pod `?extensions=example_erp_keys`, bo włącza je przez `adminReads: true`. Jego
`readPermission` zostawia tam klucze tylko administratorom z `example_erp_keys:read`; pozostali nie
dostają klucza `example_erp_keys`
([Ochrona odczytów uprawnieniem](./schema-extensions.md#guarding-admin-reads-with-a-permission)).
Żadna z tych opcji nie zmienia portów odczytu. Bez `readPermission` te same klucze trafiłyby do
każdego, kto może odczytać rekord organizacji przez te trasy panelu administracyjnego.

- **Jedno wywołanie na odczyt.** Loader jest wywoływany raz, z identyfikatorami wszystkich
  rekordów, które port zaraz zwróci, niezależnie od ich liczby. Bez `include` nie jest wywoływany
  wcale, a rekordy są dokładnie takie jak wcześniej.
- **Loader widzi to, co może zobaczyć wywołujący, i nic więcej.** Dostaje wyłącznie rekordy, do
  których port gospodarza już sprawdził dostęp, działa na menedżerze encji portu i w kontekście
  tenanta wywołującego i nigdy nie może poszerzać swojego zakresu. W module referencyjnym
  wywołujący z innej organizacji dostaje rekord organizacji z `example_erp_keys: null`.
- **Wartości są sprawdzane.** Każda wartość jest parsowana schematem `schema` loadera. Wartość
  odrzucona przez schemat kończy odczyt błędem `500`, który wskazuje twój moduł.
- **Nazwa, której nic nie obsługuje, to błąd.** Jeśli żaden moduł w buildzie nie zarejestrował
  loadera pod tą nazwą dla tego gospodarza, odczyt jest odrzucany z
  `422 ENTITY_EXTENSION_UNCLAIMED`. Zwykle oznacza to literówkę albo brakującą zależność.
- Jeden loader na gospodarza w każdym module. Moduł z dwiema tabelami pobocznymi przy jednym
  gospodarzu czyta obie w tym jednym loaderze.

### Twój własny kod też przechodzi przez zakres gospodarza

Przy gospodarzu ograniczonym do organizacji (`orders`, `customer_accounts`, `quote_requests` i
`crm_opportunities`) encja poboczna ma `@TransitivelyScoped('<HostClass>', '<pkProperty>')`. Ten
dekorator wskazuje gospodarza na potrzeby kontroli przy `migrate` i przy starcie, ale **nie**
dodaje do zapytań żadnego filtra. Bezpośrednie `em.find` na encji pobocznej zwraca więc wiersze
wszystkich organizacji, niezależnie od tenanta wywołującego, i nic nie powstrzyma flusha przed
zapisem do wiersza innej organizacji. Ochroną jest zakres gospodarza. Twój moduł sięga po wiersz
poboczny tylko dla wiersza gospodarza, który zakres wywołującego już zwrócił:

- **Odczyt.** Inne moduły czytają przez loader, który dostaje wyłącznie identyfikatory, do których
  port gospodarza już sprawdził dostęp. We własnych trasach i serwisach modułu najpierw wczytaj
  wiersz gospodarza przez port odczytu gospodarza, a wiersz poboczny czytaj po kluczu głównym
  tylko wtedy, gdy wiersz gospodarza się znalazł.
- **Zapis.** Zapisuj z własnego polecenia po wczytaniu wiersza gospodarza w ten sam sposób albo z
  hooka `beforeCommit` na akcji gospodarza, który działa dla wiersza gospodarza, do którego
  polecenie gospodarza już sprawdziło dostęp.
- **Zakres systemowy.** Odczyt w `withSystemScope` służy do wiersza gospodarza, do którego
  wywołujący ma już dostęp. Nigdy nie używaj go, żeby sprawdzić, które wiersze gospodarza mają
  wiersz poboczny.

`organizations` działa inaczej, bo organizacja **jest** tenantem, a jej zakres jest globalny.
`organizationDetailsPort` zwraca dowolną organizację każdemu wywołującemu wewnątrz backendu i
przekazuje jej identyfikator twojemu loaderowi. Przy tym gospodarzu jedyną ochroną jest dekorator
samej encji pobocznej. Z `@OrgScoped()` kluczowanym kluczem głównym, jak w module referencyjnym,
wiersz innej organizacji jest odczytywany jako nieznaleziony. Z `@GlobalEntity()` każdy wywołujący
wewnątrz backendu może odczytać wiersz poboczny dowolnej organizacji, tak samo jak samą
organizację. Tak jest celowo, więc wybierz `@OrgScoped()` dla wszystkiego, czego jedna
organizacja nie może zobaczyć u innej.

`backend/test/contract/quote_requests/side-table-host-scope.test.ts` sprawdza oba przypadki na
dwóch tabelach pobocznych modułu `quote_requests`.

Aby pokazać wartość także na ekranach gospodarza w panelu administracyjnym, loader może to
włączyć przez `adminReads: true`. Zobacz
[Ten sam klucz z tabeli pobocznej](./schema-extensions.md#serving-the-same-key-from-a-side-table).

## Wyłączenie modułu

Wyłączenie modułu usuwa wszystko, co moduł dodaje, a zachowuje jego wiersze:

- Odczyt z `extensions.example_erp_keys` w `include` zwraca rekordy **bez** klucza modułu.
  Klucza brakuje (to nie `null`) i nie ma błędu. Loader nie jest wywoływany.
- Hook nie działa. Tworzenie z danymi `extensions.example_erp_keys` jest odrzucane z
  `422 COMMAND_EXTENSION_UNCLAIMED`, tak jak gdyby modułu nigdy nie zainstalowano. Tworzenie bez
  tych danych przechodzi normalnie.
- Trasy modułu, jego port, ekran w panelu administracyjnym i akcja w palecie poleceń są wycofane,
  jak w każdym module.
- Wiersze zostają. Ponowne włączenie modułu przywraca każdy klucz w niezmienionej postaci.

Test integracyjny modułu referencyjnego sprawdza każdy z tych punktów, a test stanu wyłączenia
twojego modułu powinien robić to samo.

## Odinstalowanie i usunięcie wiersza gospodarza

- `module:uninstall <id> --hard` cofa migracje twojego modułu, więc twoje własne `down()` usuwa
  twoją własną tabelę. Na tabeli gospodarza nic się nie zmienia. Zabezpieczenie odrzuca `down()`,
  które usunęłoby tabelę mapowaną przez encję innego modułu.
- Moduł nakładkowy, który nadal jest w drzewie wdrożenia, przy następnym starcie zostaje
  zainstalowany ponownie, a następne `migrate` odtwarza jego tabelę, pustą. Aby moduł zniknął na
  stałe, usuń go z drzewa.
- Miękkie odinstalowanie, tak jak wyłączenie modułu, zachowuje tabelę i jej wiersze.
- Odinstalowanie modułu gospodarza, gdy twój moduł jest zainstalowany, jest odrzucane
  (`dependents-block`).
- Usunięcie wiersza gospodarza usuwa przez kaskadę jego wiersz poboczny. Miękkie usunięcie
  (`deleted_at`) go nie rusza.

## Gdy dwa rekordy gospodarza są scalane

Dwie organizacje albo dwa projekty można scalić w jeden rekord. Twoja tabela poboczna takiego
gospodarza ma wiersz dla każdego z nich, dlatego manifest określa w `merge.participates`, co
scalanie z nim robi. Odwołaniem jest klucz twojej encji, niezależnie od jego nazwy:

<!-- verbatim-from: backend/src/apps/example/modules/example_erp_keys/manifest.ts -->

```ts
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'erp-keys',
        phase: 'configuration',
        references: [
          { entity: 'ExampleErpOrganizationKey', property: 'organizationId', disposition: 'survivor_wins_fill_gaps' },
        ],
      },
    ],
  },
```

`survivor_wins_fill_gaps` przenosi wiersz tylko wtedy, gdy rekord, który zostaje, nie ma własnego,
a `kept` zostawia go przy rekordzie zarchiwizowanym. Wartość, która przenosi wiersze, wymaga też
uczestnika, którego `registerModule` przekazuje do `ctx.merge.participate(…)`; uczestnik modułu
referencyjnego jest w `merge.ts`. `kept` nie wymaga ani uczestnika, ani pola `phase`.

Gdy moduł jest włączony, a jego tabela nie jest zadeklarowana, scalanie takiego gospodarza jest
odrzucane kodem `409 RECORD_MERGE_PARTICIPATION_INCOMPLETE`, który wymienia moduł, encję
i właściwość. `endora generate` wypisuje to samo jako ostrzeżenie dla modułów nakładkowych
instancji, zanim ktokolwiek spróbuje scalić rekordy.

## Czego tabela poboczna nie dostaje

Platforma nie generuje tabeli pobocznej z deklaracji. Migrację piszesz ty, a platforma ją
sprawdza. Wartości z tabel pobocznych nie trafiają do filtrów ani sortowania list gospodarza,
wyszukiwarki, eksportów, plików PDF, odpowiedzi sklepu ani zdarzeń.
