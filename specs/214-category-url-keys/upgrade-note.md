# Upgrade note for feature 214 (T058) — ready to paste

This file holds the upgrade note of `specs/214-category-url-keys/` in English and Polish. When 214
merges, paste the English section at the end of the release page that is open then
(`docs/docs/upgrading-an-instance/<version>.md`) and the Polish section at the end of its Polish copy
(`docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/<version>.md`), then re-pin
the Polish page and run `pnpm --filter backend run check:docs-translations`.

Before pasting:

- **The anchors assume `0.117.0`** (`{#after-0-117-0-…}`). On another release page, replace
  `0-117-0` in every anchor and in-page link of both sections.
- **The redirect-shadow confirmation (T063–T067) is written in.** If the release ships without it,
  delete its two bullets in each language (*A new key at a redirect rule's address asks first* and
  *`409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`*).
- Placeholders such as `<parent slug>` stay inside backticks: outside them MDX reads them as tags.

---

**English.** Paste everything from the next heading to the next horizontal rule, this line excluded.

## Categories get URL keys per sales channel and language {#after-0-117-0-category-url-keys}

**Breaking.** The packages are in `0.x`, so this ships as a minor release. A category's `slug` is
now its **Global URL key**, unique among all live categories rather than under one parent, and a
category can have its own key per sales channel and per channel language, as products already can.
The upgrade renames the live slugs that break the new rules, and records every rename. Read
[Before you upgrade](#after-0-117-0-category-url-keys-before) first: the queries there show which
categories it will rename, and the ties should be removed before you run it.

The *Catalog* module page, under *URL keys and redirects*, describes the key model, the editor, the
storefront resolve and the former spellings in full.

### Before you upgrade {#after-0-117-0-category-url-keys-before}

Run these read-only queries against the database you are about to upgrade.

Live slugs outside the key grammar — lower-case letters and digits joined by single hyphens, at most
160 characters. The upgrade respells each of them:

```sql
select id, parent_category_id, slug from categories
where deleted_at is null and slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
order by slug;
```

Live slugs shared by more than one category, exactly or in another case, and **ties**:

```sql
with recursive t as (
  select id, slug, is_active as reachable, array[sort_order] as sort_path, array[id] as id_path
  from categories where parent_category_id is null and deleted_at is null
  union all
  select c.id, c.slug, c.is_active and t.reachable, t.sort_path || c.sort_order, t.id_path || c.id
  from categories c join t on c.parent_category_id = t.id where c.deleted_at is null
)
select lower(a.slug) as key, a.id, b.id as other_id,
       (a.reachable and b.reachable
        and a.sort_path[d.i] = b.sort_path[d.i]) as tie
from t a
join t b on lower(a.slug) = lower(b.slug) and a.id < b.id
cross join lateral (
  select min(i) as i from generate_series(1, least(cardinality(a.id_path), cardinality(b.id_path))) i
  where a.id_path[i] is distinct from b.id_path[i]
) d
order by key;
```

The upgrade also groups spellings that become one key once respelled, such as `akcesoria_ogrod` and
`akcesoria-ogrod`; the query does not list those.

**Remove the ties.** A row with `tie = true` is a pair of categories whose order on the storefront
was undefined: their siblings at the level where the two branches part share a `sort_order`, so
either could have been shown at that address. The upgrade then picks one by creation time, which may
not be the one your customers saw. Give those siblings distinct `sort_order` values before you
upgrade, and the upgrade keeps the slug for the category the storefront shows.

You may also rename any listed slug yourself before upgrading; the upgrade then has nothing to
change for it.

### What the upgrade changes in the data {#after-0-117-0-category-url-keys-data}

`catalog`'s migration `Migration20261217T205641CatalogCategoryUrlKeys`:

- creates `category_url_keys`, which holds the Channel and Channel × language keys, and
  `category_upgrade_slug_renames`, the record of what it renames;
- **renames duplicate live slugs.** In each group of categories sharing one slug, the category the
  storefront showed at that address keeps it; every other one becomes `<parent slug>-<slug>`, or
  `<parent slug>-<slug>-2`, `-3` and so on when that is taken too (a root category gets `<slug>-2`).
  A renamed duplicate was **unreachable before**: `/c/<slug>` showed the other category. So no
  address that worked before changes what it shows;
- **respells every live slug outside the key grammar** — upper case, `_`, `.`, diacritics — with the
  platform's slug builder: `Akcesoria` becomes `akcesoria`, `wiertarki.html` becomes
  `wiertarki-html`. The old spelling keeps answering a **308** to the category, on every sales
  channel and in every language, whether URL redirects is installed or not;
- replaces the unique index on (parent, slug), `categories_parent_slug_unique`, with one on the
  slug of every live category, `categories_slug_live_unique`.

Each change is one row of `category_upgrade_slug_renames` and one `NOTICE` line in the migration's
output: `catalog: category <id> slug changed from "<old>" to "<new>" (<reason>)`, the reason being
`grammar`, `duplicate` or `grammar_and_duplicate`. After the upgrade, list them with:

```sql
select category_id, old_slug, new_slug, reason, tie, legacy_redirect, renamed_at, announced_at
from category_upgrade_slug_renames order by renamed_at, old_slug;
```

The editor of each changed category shows the change too: its old and new key, why it changed, and a
warning where it was a tie. Old spellings that redirect are listed under **Former spellings
(upgrade)**, where an operator with `catalog:write` can switch one off.

**Search, menus and sitemaps catch up by themselves.** At the first boot after the upgrade, `catalog`
queues one job that announces every renamed category, in chunks; search re-indexes their products,
cached menus are dropped and sitemaps are marked stale. The job runs in a process of the worker role,
so keep one running. Run `pnpm --filter backend run search:reindex` only if the `search` module was
off during the upgrade.

Rolling the migration back drops `category_url_keys` and restores the per-parent index; the renamed
slugs stay renamed and `category_upgrade_slug_renames` is kept.

### For operators {#after-0-117-0-category-url-keys-operators}

- **The slug is called URL key.** In *Catalog → Categories*, the category editor's **URL key** is the
  Global key. Below it, the section **Different address per sales channel or language** gives the
  category its own key on a sales channel, or in one language of a channel; every other place uses
  the key above it. Key edits are saved by the editor's one Save. A key another category already
  uses is refused under its field, naming that category.
- **A Global key is unique across the whole tree.** A slug another category uses under a different
  parent, accepted before, is now refused.
- **A changed key leaves a redirect only while the URL redirects module is on.** It then adds an
  automatic rule from the old address to the category. While URL redirects is off, an old key answers
  not found, and switching it on later does not add rules for the changes made meanwhile. The
  former spellings of the upgrade are the exception: catalog answers them itself.
- **A new key at a redirect rule's address asks first.** While URL redirects is on, a category save
  whose new key gives the category an address where an enabled redirect rule starts shows a
  confirmation listing each address and what happens to its rule: a rule that redirects only when no
  page is found stops applying there, a rule that always redirects keeps visitors from the category
  there. *Cancel* saves nothing; *Save anyway* saves. A categories file and `setUrlKeys` write such a
  key and report a warning.
- **The categories file carries the keys.** Its export starts with an `id` column and adds one
  `urlKey@<channel code>` column per sales channel and one `urlKey@<channel code>/<language>` column
  per language the channel offers. On import, a row with an `id` is matched by it, so its `slug`
  renames the Global key. A key another category holds is reported for its cell and not written; the
  rest of the file applies.
- **A categories file is held to the key grammar.** A `slug` that is not lower-case words joined by
  hyphens after lower-casing — `akcesoria_ogrod`, `wiertarki.html` — is a row error, and the file
  imports nothing: fix the slug in the file. A slug in another case now names the existing category
  instead of creating a second one, and a row no longer matches a deleted category.
- **Key changes wait while a large categories file imports.** A categories file that writes more
  than 64 keys holds every category key until it finishes. Meanwhile a save that changes the URL key
  or a per-channel key, creating or deleting a category, and an integration's new key wait up to 30
  seconds, and are then refused with "A categories file is being imported. Saving URL keys waits for
  it to finish; try again in a moment." Nothing is written; save again once the import has finished.
  A save that changes no key, such as a new name, does not wait.
- **A categories file that cannot start is refused as a whole.** A large file waits up to 30 seconds
  for another large file or for key changes being saved; a smaller file waits up to 30 seconds for a
  large one. Either is then refused with `409 CATEGORIES_IMPORT_IN_PROGRESS`, and nothing is
  imported. Import large files one at a time.
- **Two saves of the same keys wait for each other.** A save that changes a category's keys, or
  deletes it, waits up to 5 seconds while another save of that category or of the same key is in
  progress, and is then refused with "Another save of this category's URL keys is in progress; try
  again in a moment." Nothing is written. A categories file that meets such a wait is refused as a
  whole with `409 CATEGORY_URL_KEY_WRITE_CONTENDED`, and nothing is imported.

### For API clients and integrators {#after-0-117-0-category-url-keys-api}

- **`409 CATEGORY_SLUG_TAKEN` where a duplicate under another parent used to be accepted**, on
  `POST /api/v1/admin/catalog/categories`, `PATCH …/categories/:id` and the command port. A slug is
  refused when it is another live category's slug or one of its Channel or Channel × language keys.
  **`details.parentCategoryId` is removed**; read `details.conflicts[]`, one entry per holder
  (`channelId`, `languageCode`, `key`, `heldByCategoryId`, `heldByCategoryName`). `details.slug` is
  kept.
- **New field `urlKey`**, required, on the nodes of `GET /api/v1/catalog/categories` and on the
  product detail's `categories[]`: the effective key at the request's sales channel and language.
  Build a category's link with `categoryLogicalPath(urlKey)` from `@endora-commerce/contracts`; no
  path travels on the wire. `slug` is unchanged and stays the Global key, which `filter[category]`
  still narrows by. Code that builds these values by hand — fixtures, mocks, a proxy assembling a
  tree — must add `urlKey`, or they no longer parse.
- **New endpoints:** `GET /api/v1/admin/catalog/categories/:id/url-keys` (`catalog:read`),
  `channelUrlKeys` on the category `POST` and `PATCH` (`catalog:write`),
  `POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable` (`catalog:write`)
  and, for storefronts, `GET /api/v1/catalog/categories/resolve/<key>`.
- **New error codes:** `409 CATEGORY_URL_KEY_TAKEN` (a Channel or Channel × language key another
  category holds), `404 CATEGORY_NOT_FOUND` (the resolve, and an unknown category on the
  former-spelling route), `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` (a write that changes a key
  waited 30 seconds for a categories file of more than 64 keys; nothing was written, retry it once
  the import has finished), `409 CATEGORIES_IMPORT_IN_PROGRESS` (the import route: a categories file
  waited 30 seconds — a file of more than 64 keys for another one or for key changes, a smaller file
  for a larger one; the whole file was refused) and `409 CATEGORY_URL_KEY_WRITE_CONTENDED` (a key
  write waited 5 seconds for another save of the same category or key; nothing was written, retry it
  in a moment; on the import route the whole file was refused). Each carries a sentence in English
  and Polish.
- **`409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`** answers an admin `POST` or `PATCH` whose new key's
  address is where an enabled URL redirects rule starts, while that module is on; nothing is written,
  and `details.shadows[]` lists `{ channelId, languageCode, key, path, ruleId, applies }`. Send the
  same request with the keys in `confirmRedirectShadows` to save it. `setUrlKeys` outcomes carry
  `warnings: [{ kind: "shadows_redirect", ruleId, applies }]`, and a categories import's report
  carries `warnings` entries `{ kind: "url_key_shadows_redirect", index, column, key, ruleIds }`.
- **A tool that reads the categories export by position** must read it by header: `id` comes first,
  and key columns follow the existing ones.

### For storefronts {#after-0-117-0-category-url-keys-storefronts}

The reference storefront serves and links every category on its effective key. A storefront of your
own adopts the same steps:

1. Resolve the `/c/<key>` segment with `GET /api/v1/catalog/categories/resolve/<key>`, passing
   `?channel=<channel code>&language=<language>` so a cached answer is per channel and language, and
   the segment exactly as received: do not lower-case it, or the former spellings are lost.
2. On `kind: "category"`, find the category **by `categoryId`** in the tree, list its products with
   `globalKey`, and take the canonical, the language alternates and `x-default` from `paths`. On
   `kind: "redirect"`, answer 308 when `permanent` is true and 307 when it is false, to `path`,
   keeping the query string. On `404 CATEGORY_NOT_FOUND`, answer not found.
3. Link categories with `categoryLogicalPath(urlKey)` and your language prefix: menus, tiles,
   breadcrumbs and the sitemap.

A storefront that does none of this keeps working on Global keys: `slug` is unchanged, and
`/c/<slug>` is still an address the resolve answers, with one 308 where a narrower key overrides it.
But a storefront that looks categories up by `slug` itself serves no Channel or Channel × language
key and does not answer the old spellings the upgrade respelled; those categories are found under
their new slug only.

### For module and overlay authors {#after-0-117-0-category-url-keys-authors}

- **New read:** `catalogCategoryReadPort.effectiveUrlKeys(categoryIds, channelId)` answers each live
  category's effective key in every language of the channel. Use it wherever you build category
  links on the backend.
- **New write:** `catalogCategoryCommandPort.setUrlKeys(id, writes, options?)` writes keys as an
  integration: a key another category holds is reported in the outcome
  (`{ written: false, issue: { kind: "current", heldByCategoryId } }`) and not written, and at most
  1 000 new keys are reserved per call (`limit_reached`). It is recorded as `category.url_keys.set`.
- **New event:** `category.url_keys.updated.v1` (`{ eventId, occurredAt, categoryId }`) after any
  key change of a category; a change of the Global key emits `category.updated.v1` too. A module that
  caches category addresses drops them on both.
- **`CatalogBulkImportPort` gains `exportCategoryUrlKeys()`.** An implementation outside this
  repository must add it. `CategoryImportRow` gains the optional `id` and `urlKeys`.
- **Import report warnings are one flat type with an extensible kind** (ruling D-307). The report
  that `importCategories`, `importProducts` and `InventoryStockImportPort.importStockLevels` return
  carries `warnings` as `BulkImportWarning[]`: a `kind` and the optional fields `index`, `column`,
  `locale`, `sourceChannel`, `products`, `key` and `ruleIds`. Code that read a field after narrowing
  on `kind` must now handle `undefined`, and a consumer switching over the kinds keeps a default
  branch, because `BulkImportWarningKind` may gain kinds without a break.
- `CategoryNode` and `productDetailSchema.categories[]` require `urlKey`, as under
  [For API clients and integrators](#after-0-117-0-category-url-keys-api).

---

**Polski.** Paste everything from the next heading to the end of the file, this line excluded.

## Kategorie mają klucze URL dla kanału sprzedaży i języka {#after-0-117-0-category-url-keys}

**Zmiana niekompatybilna.** Pakiety są w serii `0.x`, więc trafia ona do wydania minor. `slug`
kategorii jest teraz jej **globalnym kluczem URL**, unikalnym wśród wszystkich nieusuniętych
kategorii, a nie tylko pod jedną kategorią nadrzędną, a kategoria może mieć własny klucz w kanale
sprzedaży i w języku kanału, tak jak produkty. Aktualizacja zmienia slugi nieusuniętych kategorii,
które łamią nowe reguły, i zapisuje każdą zmianę. Najpierw przeczytaj
[Przed aktualizacją](#after-0-117-0-category-url-keys-before): zapytania z tej części pokazują, które
kategorie aktualizacja zmieni, a remisy warto usunąć, zanim ją uruchomisz.

Strona modułu *Catalog*, w części *Klucze URL i przekierowania*, opisuje w pełni model kluczy,
edytor, rozpoznawanie adresów w sklepie i dawne zapisy.

### Przed aktualizacją {#after-0-117-0-category-url-keys-before}

Uruchom te zapytania tylko do odczytu na bazie, którą zamierzasz zaktualizować.

Slugi nieusuniętych kategorii spoza gramatyki klucza — małe litery i cyfry połączone pojedynczymi
łącznikami, najwyżej 160 znaków. Aktualizacja zapisze każdy z nich na nowo:

```sql
select id, parent_category_id, slug from categories
where deleted_at is null and slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
order by slug;
```

Slugi używane przez więcej niż jedną nieusuniętą kategorię, dokładnie lub w innej wielkości liter,
oraz **remisy**:

```sql
with recursive t as (
  select id, slug, is_active as reachable, array[sort_order] as sort_path, array[id] as id_path
  from categories where parent_category_id is null and deleted_at is null
  union all
  select c.id, c.slug, c.is_active and t.reachable, t.sort_path || c.sort_order, t.id_path || c.id
  from categories c join t on c.parent_category_id = t.id where c.deleted_at is null
)
select lower(a.slug) as key, a.id, b.id as other_id,
       (a.reachable and b.reachable
        and a.sort_path[d.i] = b.sort_path[d.i]) as tie
from t a
join t b on lower(a.slug) = lower(b.slug) and a.id < b.id
cross join lateral (
  select min(i) as i from generate_series(1, least(cardinality(a.id_path), cardinality(b.id_path))) i
  where a.id_path[i] is distinct from b.id_path[i]
) d
order by key;
```

Aktualizacja grupuje też zapisy, które po poprawieniu dają ten sam klucz, na przykład
`akcesoria_ogrod` i `akcesoria-ogrod`; zapytanie ich nie wymienia.

**Usuń remisy.** Wiersz z `tie = true` to para kategorii, których kolejność w sklepie była
nieokreślona: kategorie na poziomie, na którym rozchodzą się obie gałęzie, mają ten sam `sort_order`,
więc pod tym adresem mogła się wyświetlać każda z nich. Aktualizacja wybiera wtedy jedną według czasu
utworzenia, a to nie musi być ta, którą widzieli Twoi klienci. Przed aktualizacją nadaj tym
kategoriom różne wartości `sort_order`, a aktualizacja zostawi slug kategorii, którą pokazuje sklep.

Możesz też przed aktualizacją sam zmienić każdy wymieniony slug; aktualizacja nie będzie już miała
czego w nim zmieniać.

### Co aktualizacja zmienia w danych {#after-0-117-0-category-url-keys-data}

Migracja modułu `catalog` `Migration20261217T205641CatalogCategoryUrlKeys`:

- tworzy tabelę `category_url_keys`, która przechowuje klucze kanału i kanału × języka, oraz
  `category_upgrade_slug_renames`, zapis wprowadzonych zmian;
- **zmienia zduplikowane slugi nieusuniętych kategorii.** W każdej grupie kategorii o tym samym slugu
  kategoria, którą sklep pokazywał pod tym adresem, go zachowuje; każda inna otrzymuje
  `<slug nadrzędnej>-<slug>` albo `<slug nadrzędnej>-<slug>-2`, `-3` i tak dalej, gdy i ten jest zajęty
  (kategoria główna otrzymuje `<slug>-2`). Zmieniony duplikat był **wcześniej nieosiągalny**: pod
  `/c/<slug>` sklep pokazywał drugą kategorię. Żaden adres, który wcześniej działał, nie zmienia więc
  tego, co pokazuje;
- **zapisuje na nowo każdy slug spoza gramatyki klucza** — wielkie litery, `_`, `.`, znaki
  diakrytyczne — jednym narzędziem platformy do tworzenia slugów: `Akcesoria` staje się `akcesoria`,
  a `wiertarki.html` staje się `wiertarki-html`. Stary zapis nadal odpowiada **308** do kategorii, w
  każdym kanale sprzedaży i każdym języku, niezależnie od tego, czy moduł Przekierowania URL jest
  zainstalowany;
- zastępuje indeks unikalny na (kategoria nadrzędna, slug), `categories_parent_slug_unique`, indeksem
  na slugu każdej nieusuniętej kategorii, `categories_slug_live_unique`.

Każda zmiana to jeden wiersz `category_upgrade_slug_renames` i jeden wiersz `NOTICE` w wyniku
migracji: `catalog: category <id> slug changed from "<old>" to "<new>" (<reason>)`, gdzie powód to
`grammar`, `duplicate` albo `grammar_and_duplicate`. Po aktualizacji wypiszesz je zapytaniem:

```sql
select category_id, old_slug, new_slug, reason, tie, legacy_redirect, renamed_at, announced_at
from category_upgrade_slug_renames order by renamed_at, old_slug;
```

Zmianę pokazuje też edytor każdej zmienionej kategorii: jej stary i nowy klucz, powód zmiany oraz
ostrzeżenie, jeśli był to remis. Stare zapisy, które przekierowują, są wymienione w sekcji **Dawne
zapisy adresu (aktualizacja)**, gdzie operator z uprawnieniem `catalog:write` może wyłączyć każdy z
nich.

**Wyszukiwarka, menu i mapy witryny nadrabiają zmiany same.** Przy pierwszym uruchomieniu po
aktualizacji moduł `catalog` kolejkuje jedno zadanie, które partiami ogłasza każdą zmienioną
kategorię; wyszukiwarka indeksuje ponownie jej produkty, zapisane menu są usuwane, a mapy witryny
oznaczane jako nieaktualne. Zadanie działa w procesie w roli workera, więc utrzymuj taki proces
uruchomiony. `pnpm --filter backend run search:reindex` uruchom tylko wtedy, gdy moduł `search` był
wyłączony w czasie aktualizacji.

Wycofanie migracji usuwa `category_url_keys` i przywraca indeks na kategorię nadrzędną; zmienione
slugi pozostają zmienione, a `category_upgrade_slug_renames` zostaje zachowana.

### Dla operatorów {#after-0-117-0-category-url-keys-operators}

- **Slug nazywa się teraz klucz URL.** W *Katalog → Kategorie* pole **Klucz URL** edytora kategorii to
  klucz globalny. Pod nim sekcja **Inny adres dla kanału sprzedaży lub języka** nadaje kategorii
  własny klucz w kanale sprzedaży albo w jednym języku kanału; wszędzie indziej obowiązuje klucz
  powyżej. Zmiany kluczy zapisuje jeden przycisk Zapisz edytora. Klucz, którego używa już inna
  kategoria, jest odrzucany pod swoim polem, z nazwą tej kategorii.
- **Klucz globalny jest unikalny w całym drzewie.** Slug, którego inna kategoria używa pod inną
  kategorią nadrzędną, wcześniej akceptowany, jest teraz odrzucany.
- **Zmieniony klucz zostawia przekierowanie tylko wtedy, gdy moduł Przekierowania URL jest włączony.**
  Dodaje on wtedy automatyczną regułę ze starego adresu do kategorii. Gdy Przekierowania URL są
  wyłączone, stary klucz odpowiada „nie znaleziono”, a ich późniejsze włączenie nie dodaje reguł dla
  zmian wprowadzonych w tym czasie. Wyjątkiem są dawne zapisy z aktualizacji: na nie odpowiada sam
  moduł `catalog`.
- **Nowy klucz pod adresem reguły przekierowania najpierw pyta.** Gdy Przekierowania URL są
  włączone, zapis kategorii, którego nowy klucz nadaje jej adres, pod którym zaczyna się włączona
  reguła przekierowania, pokazuje potwierdzenie z każdym adresem i tym, co stanie się z jego regułą:
  reguła przekierowująca tylko, gdy strona nie zostanie znaleziona, przestaje tam działać, a reguła
  przekierowująca zawsze nie pozwala tam trafić do kategorii. *Anuluj* niczego nie zapisuje; *Zapisz
  mimo to* zapisuje. Plik kategorii i `setUrlKeys` zapisują taki klucz i zgłaszają ostrzeżenie.
- **Plik kategorii zawiera klucze.** Eksport zaczyna się od kolumny `id` i dodaje jedną kolumnę
  `urlKey@<kod kanału>` na każdy kanał sprzedaży oraz jedną kolumnę `urlKey@<kod kanału>/<język>` na
  każdy język oferowany przez kanał. Przy imporcie wiersz z `id` jest dopasowywany po nim, więc jego
  `slug` zmienia klucz globalny. Klucz należący do innej kategorii jest zgłaszany dla swojej komórki i
  nie zostaje zapisany; reszta pliku zostaje zastosowana.
- **Plik kategorii musi spełniać gramatykę klucza.** `slug`, który po zamianie na małe litery nie
  składa się ze słów połączonych łącznikami — `akcesoria_ogrod`, `wiertarki.html` — jest błędem
  wiersza, a plik niczego nie importuje: popraw slug w pliku. Slug w innej wielkości liter wskazuje
  teraz istniejącą kategorię, zamiast tworzyć drugą, a wiersz nie jest już dopasowywany do usuniętej
  kategorii.
- **Zmiany kluczy czekają w czasie importu dużego pliku kategorii.** Plik kategorii, który zapisuje
  więcej niż 64 klucze, zajmuje wszystkie klucze kategorii do końca importu. W tym czasie zapis
  zmieniający klucz URL albo klucz kanału, utworzenie lub usunięcie kategorii oraz nowy klucz
  zapisywany przez integrację czekają do 30 sekund, a potem są odrzucane komunikatem „Trwa import
  pliku kategorii. Zapis kluczy URL czeka na jego zakończenie; spróbuj ponownie za chwilę.” Nic nie
  zostaje zapisane; zapisz ponownie po zakończeniu importu. Zapis, który nie zmienia żadnego klucza,
  na przykład nowa nazwa, nie czeka.
- **Plik kategorii, który nie może się rozpocząć, jest odrzucany w całości.** Duży plik czeka do 30
  sekund na inny duży plik albo na zapis zmian kluczy; mniejszy plik czeka do 30 sekund na duży.
  Potem każdy z nich jest odrzucany z `409 CATEGORIES_IMPORT_IN_PROGRESS` i nic nie zostaje
  zaimportowane. Duże pliki importuj po jednym.
- **Dwa zapisy tych samych kluczy czekają na siebie.** Zapis, który zmienia klucze kategorii albo ją
  usuwa, czeka do 5 sekund, gdy trwa inny zapis tej kategorii albo tego samego klucza, a potem jest
  odrzucany komunikatem „Trwa inny zapis kluczy URL tej kategorii; spróbuj ponownie za chwilę.” Nic
  nie zostaje zapisane. Plik kategorii, który trafi na takie oczekiwanie, jest odrzucany w całości z
  `409 CATEGORY_URL_KEY_WRITE_CONTENDED` i nic nie zostaje zaimportowane.

### Dla klientów API i integratorów {#after-0-117-0-category-url-keys-api}

- **`409 CATEGORY_SLUG_TAKEN` tam, gdzie wcześniej akceptowano duplikat pod inną kategorią
  nadrzędną**, w `POST /api/v1/admin/catalog/categories`, `PATCH …/categories/:id` i porcie poleceń.
  Slug jest odrzucany, gdy jest slugiem innej nieusuniętej kategorii albo jednym z jej kluczy kanału
  lub kanału × języka. **Pole `details.parentCategoryId` zostało usunięte**; czytaj
  `details.conflicts[]`, po jednym wpisie na kategorię, która ma klucz (`channelId`, `languageCode`,
  `key`, `heldByCategoryId`, `heldByCategoryName`). `details.slug` pozostaje.
- **Nowe pole `urlKey`**, wymagane, w węzłach `GET /api/v1/catalog/categories` i w `categories[]`
  szczegółów produktu: klucz obowiązujący w kanale sprzedaży i języku żądania. Link do kategorii
  buduj przez `categoryLogicalPath(urlKey)` z `@endora-commerce/contracts`; API nie przesyła ścieżek.
  `slug` się nie zmienia i pozostaje kluczem globalnym, po którym nadal zawęża `filter[category]`.
  Kod, który buduje te wartości ręcznie — dane testowe, atrapy, proxy składające drzewo — musi dodać
  `urlKey`, bo inaczej wartości nie przejdą walidacji.
- **Nowe punkty końcowe:** `GET /api/v1/admin/catalog/categories/:id/url-keys` (`catalog:read`),
  `channelUrlKeys` w `POST` i `PATCH` kategorii (`catalog:write`),
  `POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable` (`catalog:write`)
  oraz, dla sklepów, `GET /api/v1/catalog/categories/resolve/<key>`.
- **Nowe kody błędów:** `409 CATEGORY_URL_KEY_TAKEN` (klucz kanału lub kanału × języka należący do
  innej kategorii), `404 CATEGORY_NOT_FOUND` (rozpoznawanie adresu i nieznana kategoria w punkcie
  końcowym dawnych zapisów), `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` (zapis zmieniający klucz
  czekał 30 sekund na plik kategorii z więcej niż 64 kluczami; nic nie zostało zapisane, ponów go po
  zakończeniu importu), `409 CATEGORIES_IMPORT_IN_PROGRESS` (punkt końcowy importu: plik kategorii
  czekał 30 sekund — plik z więcej niż 64 kluczami na inny taki plik albo na zapis zmian kluczy,
  mniejszy plik na większy; cały plik został odrzucony) oraz `409 CATEGORY_URL_KEY_WRITE_CONTENDED`
  (zapis klucza czekał 5 sekund na inny zapis tej samej kategorii albo klucza; nic nie zostało
  zapisane, ponów go za chwilę; w punkcie końcowym importu odrzucony został cały plik). Każdy ma
  komunikat po angielsku i po polsku.
- **`409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`** odpowiada na `POST` lub `PATCH` panelu, którego nowy
  klucz ma adres, pod którym zaczyna się włączona reguła Przekierowań URL, gdy ten moduł jest
  włączony; nic nie zostaje zapisane, a `details.shadows[]` wymienia
  `{ channelId, languageCode, key, path, ruleId, applies }`. Aby zapisać, wyślij to samo żądanie z
  kluczami w `confirmRedirectShadows`. Wyniki `setUrlKeys` zawierają
  `warnings: [{ kind: "shadows_redirect", ruleId, applies }]`, a raport importu kategorii — wpisy
  `warnings` `{ kind: "url_key_shadows_redirect", index, column, key, ruleIds }`.
- **Narzędzie, które czyta eksport kategorii według pozycji kolumn**, musi czytać go według nagłówków:
  `id` jest pierwsze, a kolumny kluczy następują po dotychczasowych.

### Dla storefrontów {#after-0-117-0-category-url-keys-storefronts}

Storefront referencyjny wyświetla i linkuje każdą kategorię pod jej kluczem obowiązującym. Własny
storefront wprowadza te same kroki:

1. Rozpoznawaj segment `/c/<key>` przez `GET /api/v1/catalog/categories/resolve/<key>`, przekazując
   `?channel=<kod kanału>&language=<język>`, aby odpowiedź w pamięci podręcznej była osobna dla kanału
   i języka, a segment dokładnie w otrzymanej postaci: nie zamieniaj go na małe litery, bo stracisz
   dawne zapisy.
2. Przy `kind: "category"` znajdź kategorię w drzewie **po `categoryId`**, wyświetl jej produkty
   według `globalKey`, a adres kanoniczny, wersje językowe i `x-default` weź z `paths`. Przy
   `kind: "redirect"` odpowiedz 308, gdy `permanent` ma wartość true, albo 307, gdy false, na `path`,
   z zachowaniem parametrów zapytania. Przy `404 CATEGORY_NOT_FOUND` odpowiedz „nie znaleziono”.
3. Linkuj kategorie przez `categoryLogicalPath(urlKey)` z prefiksem języka: w menu, kafelkach,
   okruszkach i mapie witryny.

Storefront, który nie wprowadzi żadnej z tych zmian, nadal działa na kluczach globalnych: `slug` się
nie zmienia, a `/c/<slug>` pozostaje adresem, na który odpowiada rozpoznawanie, z jednym 308 tam,
gdzie węższy klucz zastępuje klucz globalny. Storefront, który sam wyszukuje kategorie po `slug`, nie
obsługuje jednak kluczy kanału ani kanału × języka i nie odpowiada na stare zapisy zmienione przez
aktualizację; te kategorie są dostępne tylko pod nowym slugiem.

### Dla autorów modułów i nakładek {#after-0-117-0-category-url-keys-authors}

- **Nowy odczyt:** `catalogCategoryReadPort.effectiveUrlKeys(categoryIds, channelId)` zwraca klucz
  obowiązujący każdej nieusuniętej kategorii w każdym języku kanału. Używaj go wszędzie tam, gdzie
  backend buduje linki do kategorii.
- **Nowy zapis:** `catalogCategoryCommandPort.setUrlKeys(id, writes, options?)` zapisuje klucze jako
  integracja: klucz należący do innej kategorii jest zgłaszany w wyniku
  (`{ written: false, issue: { kind: "current", heldByCategoryId } }`) i nie zostaje zapisany, a jedno
  wywołanie rezerwuje najwyżej 1 000 nowych kluczy (`limit_reached`). Zapis jest rejestrowany jako
  `category.url_keys.set`.
- **Nowe zdarzenie:** `category.url_keys.updated.v1` (`{ eventId, occurredAt, categoryId }`) po każdej
  zmianie kluczy kategorii; zmiana klucza globalnego emituje także `category.updated.v1`. Moduł, który
  przechowuje adresy kategorii w pamięci podręcznej, usuwa je po obu zdarzeniach.
- **`CatalogBulkImportPort` zyskuje `exportCategoryUrlKeys()`.** Implementacja spoza tego repozytorium
  musi ją dodać. `CategoryImportRow` zyskuje opcjonalne `id` i `urlKeys`.
- **Ostrzeżenia raportu importu to jeden płaski typ z rozszerzalnym rodzajem** (decyzja D-307).
  Raport zwracany przez `importCategories`, `importProducts` i
  `InventoryStockImportPort.importStockLevels` zawiera `warnings` jako `BulkImportWarning[]`: `kind`
  i opcjonalne pola `index`, `column`, `locale`, `sourceChannel`, `products`, `key` i `ruleIds`. Kod,
  który czytał pole po zawężeniu po `kind`, musi teraz obsłużyć `undefined`, a konsument przełączający
  się po rodzajach zachowuje gałąź domyślną, bo `BulkImportWarningKind` może zyskać nowe rodzaje bez
  zmiany niekompatybilnej.
- `CategoryNode` i `productDetailSchema.categories[]` wymagają `urlKey`, jak opisano w części
  [Dla klientów API i integratorów](#after-0-117-0-category-url-keys-api).
