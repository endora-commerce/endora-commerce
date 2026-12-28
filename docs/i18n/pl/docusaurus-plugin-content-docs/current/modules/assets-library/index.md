---
title: Biblioteka zasobów
description: Centralna biblioteka plików z wymiennymi adapterami przechowywania, stałymi adresami plików i stałymi linkami, podmianą pliku w miejscu, usuwaniem miękkim z okresowym czyszczeniem i ochroną przed usunięciem używanych plików
---

# Biblioteka zasobów

Biblioteka zasobów (Assets Library) to warstwa plików cyfrowych platformy. Zapewnia:

- Centralny katalog plików (obrazów, wideo, PDF, dokumentów) wielokrotnie używanych w mediach
  produktów, załącznikach produktów, głównych obrazach kategorii i stronach CMS.
- Drzewo folderów do porządkowania plików.
- Wymienne mechanizmy przechowywania — lokalny system plików, Amazon S3, GCP Cloud Storage —
  konfigurowane w ustawieniach; aktywny jest zawsze dokładnie jeden.
- Widoczność publiczną albo prywatną ustawianą dla każdego pliku.
- Stałe adresy plików i stałe linki wybierane przez operatora, które działają dalej po podmianie
  pliku.
- Podmianę pliku w miejscu, z zachowaniem poprzedniej wersji, którą można przywrócić.
- Ochronę odwołań: plików używanych przez katalog lub CMS nie można usunąć, dopóki wszystkie
  odwołania nie zostaną usunięte.
- Widoczność zależną od czytającego: plik używany tylko przez rekordy, których ktoś nie może
  zobaczyć — prywatne zadanie, projekt, którego nie jest członkiem, szansę sprzedażową spoza jego
  zasięgu — jest przed nim ukryty. Zobacz [Kto widzi które pliki](#who-sees-which-files).
- Kod QR pliku i liczbę jego otwarć. Zobacz [Kod QR i otwarcia](#qr-code).
- Okresowe czyszczenie, które trwale usuwa pliki usunięte miękko i podmienione wersje po upływie
  okresu przechowywania.

## Szybki start

1. **Aktywny adapter** — otwórz Settings → Storage i wybierz `local`, `s3` albo `gcs`. Domyślnie
   `local`.
2. **Lokalny system plików** — ustaw `assets.local.base_dir` (domyślnie `var/assets`). Serwer
   tworzy strukturę katalogów przy przesyłaniu pliku. Ustaw `assets.local.public_url_base`, gdy
   backend działa za innym publicznym hostem (np. CDN lub odwrotnym serwerem pośredniczącym); jeśli
   zostawisz to pole puste, każdy adres jest budowany na podstawie publicznego adresu API tego
   wdrożenia.
3. **Amazon S3** — ustaw `assets.s3.bucket`, `assets.s3.region`, `assets.s3.access_key_id` i
   `assets.s3.secret_access_key`. Opcjonalnie: `assets.s3.endpoint` (dla usług zgodnych z S3, jak
   MinIO), `assets.s3.prefix`, `assets.s3.public_base_url` (bazowy adres CDN).
4. **GCP Cloud Storage** — ustaw `assets.gcs.bucket` oraz `assets.gcs.service_account_json` (wklej
   cały JSON) albo skorzystaj z danych uwierzytelniających dostępnych w środowisku. Opcjonalnie:
   `assets.gcs.prefix`, `assets.gcs.public_base_url`.
5. **Test połączenia** — `POST /api/v1/admin/assets/storage/self-check`. Zwraca `{ ok: true }` po
   powodzeniu albo `{ ok: false, reason: ... }` przy błędnej konfiguracji. Stan przechowywania
   pokazuje `GET /api/v1/admin/assets/storage/state`.

Panel otwiera bibliotekę z menu bocznego albo z palety poleceń (⌘K / CTRL+K → „Biblioteka
zasobów”, dla każdego z uprawnieniem `assets.read`). Panel szczegółów pliku zawiera link do
udostępnienia, stały link, kod QR, **Podmień plik**, poprzednią wersję z przyciskiem **Przywróć poprzednią
wersję** oraz usuwanie. Każda kontrolka zapisu wymaga uprawnienia `assets.write`.

## Ograniczenia przesyłania

Przesyłanie plików kontrolują dwa ustawienia — oba są sprawdzane, zanim jakikolwiek bajt trafi do
aktywnego adaptera:

- `assets.allowed_file_types` — lista rozszerzeń plików albo typów MIME (np.
  `["jpg", "png", "image/jpeg", "application/pdf"]`). Specjalna wartość `["*"]` (domyślna) wyłącza
  to ograniczenie. Wzorce w rodzaju `image/*` pasują do każdego typu MIME z tym przedrostkiem.
  Sprawdzany jest zarówno zadeklarowany typ MIME, jak i typ wykryty na podstawie zawartości pliku
  (file-type); plik jest odrzucany, gdy którykolwiek z nich nie pasuje.
- `assets.max_file_size_mb` — limit rozmiaru w MB (liczba całkowita). `0` (domyślnie) wyłącza limit.
  Limit jest odczytywany przy każdym żądaniu i dotyczy faktycznie odebranych bajtów, więc
  zaostrzony, podniesiony lub zniesiony limit działa bez restartu. Plik większy niż limit jest
  odrzucany z `413 ASSET_UPLOAD_TOO_LARGE` i nic z niego nie zostaje zapisane: nie powstaje żaden
  zasób, a podmiana pozostawia plik zasobu bez zmian.

Niezależnie od `assets.allowed_file_types` dokumenty, które przeglądarka wykonałaby — HTML, XHTML,
XML (w tym arkusze XSL) i JavaScript — są odrzucane odpowiedzią `415 ASSET_UPLOAD_TYPE_NOT_ALLOWED`;
decyduje o tym zarówno zadeklarowany typ MIME, jak i rozszerzenie pliku. SVG jest akceptowany (logo,
ikony) i zawsze zapisywany jako `image/svg+xml`. Każdy inny plik jest zapisywany z typem wykrytym na
podstawie zawartości, jeśli zawartość została rozpoznana, a w przeciwnym razie z typem zadeklarowanym.
Przesyłanie przyjmuje jedną część `file`; druga jest pomijana.
Żądanie urwane w części z plikiem — przez zerwane połączenie albo ucięcie treści — jest odrzucane
kodem `400 ASSET_UPLOAD_INCOMPLETE` i nic nie zostaje zapisane; podmiana zachowuje bieżący plik.

## Które adresy są stałe

| Adres | Stały? |
| --- | --- |
| Adres pliku (`fileUrl` oraz `GET /api/v1/admin/assets/:id/url` dla pliku publicznego): `/assets/file/<id pliku>` w lokalnym systemie plików; w S3 i GCS stały adres obiektu w zasobniku (na `public_base_url`, jeśli jest ustawiony) | Tak — po każdej podmianie, dopóki plik istnieje. `/assets/file/<id pliku>` odpowiada też w każdym mechanizmie przechowywania, przekierowując plik z chmury na jego adres w zasobniku. |
| Stały link `/assets/file/<stały link>` (`permalinkUrl`) | Tak — po każdej podmianie, dopóki stały link nie zostanie zmieniony ani usunięty. |
| Adres osadzenia `…?v=<contentVersion>` (osadzany przez katalog, CMS, feedy i e-maile) | Wskazuje jedną wersję pliku. Po podmianie przekierowuje do bieżącej wersji, więc nadal działa, ale nie jest to adres do udostępniania. |
| Podpisany adres prywatny (`token`, `exp`) | Nie — ważny przez `assets.private_url_ttl_sec` (domyślnie 300 s) i wydawany na nowo przy każdym odczycie. |

Link do udostępnienia w panelu szczegółów to adres stałego linku, jeśli plik go ma, a w przeciwnym
razie stały adres pliku — nigdy wersjonowany adres osadzenia. `contentVersion` to krótki znacznik
pliku, który zmienia się przy każdej zmianie jego zawartości; `AssetsLibraryService.resolveEmbedUrl(id)`
zwraca adres osadzenia dla kodu, który wyświetla plik.

## Jak pliki są serwowane

`GET /assets/file/:assetId` i `GET /assets/file/<stały link>` wysyłają w każdej odpowiedzi
`X-Content-Type-Options: nosniff`. Serwowany plik dostaje `Content-Security-Policy` o wartości
`default-src 'none'; style-src 'unsafe-inline'; sandbox` (pliki PDF dostają tę samą politykę bez
`sandbox`, w którym wbudowane przeglądarki PDF nie działają). Tylko media, które przeglądarka jedynie
wyświetla — obrazy rastrowe, SVG, wideo, audio, PDF i zwykły tekst — są serwowane z
`Content-Disposition: inline`; każdy inny zapisany typ jest serwowany jako `attachment`, niezależnie
od parametrów żądania; `?download=1` prosi o `attachment`. SVG otwarty bezpośrednio nie uruchamia
więc żadnego skryptu, a osadzanie go przez `<img>` działa bez zmian.

Przekierowania i odpowiedzi z błędem (`302`, `404`, `410`) mają `no-store` i stałą politykę
`sandbox` opisaną wyżej, niezależnie od zapisanego typu.

Trasa rozstrzyga w tej kolejności:

1. Nieznany identyfikator lub nazwa — `404 ASSET_NOT_FOUND`.
2. Plik **prywatny** jest najpierw sprawdzany pod kątem ważnego podpisu. Bez niego — albo z podpisem
   wygasłym lub podrobionym — odpowiada `404 ASSET_NOT_FOUND`, przez identyfikator i przez stały
   link, także gdy jest usunięty miękko: bajt w bajt tak samo jak nieznany identyfikator albo
   nieużywana nazwa, więc bez podpisu nie da się stwierdzić, że plik prywatny istnieje.
3. Plik usunięty miękko — `410 ASSET_GONE`.
4. Plik prywatny z ważnym podpisem jest przesyłany strumieniowo (lokalnie) albo przekierowywany na
   adres zasobnika ważny przez ograniczony czas (S3, GCS), zawsze z `no-store`. Taki adres jest
   podpisany z zapisanym typem pliku i opisanym wyżej `Content-Disposition` (`attachment` przy
   `?download=1`), więc zasobnik odpowiada z tymi nagłówkami niezależnie od metadanych obiektu.
5. Publiczny plik w chmurze jest przekierowywany (`302`, `no-store`) na stały adres w zasobniku — z
   `?v=<bieżąca>`, gdy żądanie zawierało `v`.
6. Publiczny plik lokalny jest przesyłany strumieniowo; zobacz [Pamięć podręczna](#caching).

`ETag` ma postać `"<id pliku>-<contentVersion>"`: zmienia się, gdy zmienia się plik, a nie gdy
zmienia się tylko etykieta lub folder. `If-None-Match` jest porównywany w trybie słabym i przyjmuje
listę albo `*`.

## Widoczność i adresy prywatne

Każdy plik ma `visibility ∈ {public, private}`. Adresy prywatne są ważne krótko
(TTL = `assets.private_url_ttl_sec`, domyślnie 300 s) i są wydawane na nowo przez panel lub
storefront przy każdym odczycie.

Przełączenie pliku na prywatny sprawia, że od następnego żądania platforma nie serwuje go bez
podpisu, ale nie usuwa kopii, które przechowują już przeglądarki, CDN lub inne zewnętrzne pamięci
podręczne.

W adapterze **lokalnego systemu plików** adresy prywatne podpisuje backend kodem HMAC. Klucz
podpisujący pochodzi ze zmiennej środowiskowej `ASSETS_LIBRARY_HMAC_KEY` (wygeneruj go poleceniem
`openssl rand -hex 32`); zmiana klucza unieważnia wszystkie jeszcze ważne adresy prywatne.

W **S3** i **GCS** adresy prywatne podpisuje (V4) SDK dostawcy; backend nie potrzebuje niczego poza
danymi uwierzytelniającymi. `GET /assets/file/:assetId` przekierowuje plik z chmury na jego
rozwiązany adres, ale dla pliku `private` dopiero po tym samym sprawdzeniu tokenu HMAC, któremu
podlega plik lokalny; bez ważnego tokenu odpowiada `404 ASSET_NOT_FOUND`, tak jak dla pliku, którego
nie ma. Ekrany panelu pobierają
adresy prywatne z `GET /api/v1/admin/assets/:id/url` i działają bez zmian.

## Kto widzi które pliki {#who-sees-which-files}

Nie wszystkie rekordy, które używają plików z biblioteki, są widoczne dla każdego: prywatne zadanie
albo szkic zadania, zadanie rekordu, którego nie możesz zobaczyć, projekt, którego nie jesteś
członkiem, szansa sprzedażowa organizacji spoza twojego zasięgu. Biblioteka idzie za tymi rekordami,
więc ich pliki nie trafiają do tych, którzy nie mogą ich zobaczyć.

**Widzisz plik, gdy** nie używa go nic, co ukrywa pliki — to plik przesłany, którego nikt jeszcze
nie używa, albo plik używany tylko przez produkty, kategorie, strony CMS, wpisy bloga lub menu —
**albo gdy możesz zobaczyć choć jeden z rekordów, które go używają.** Plik używany przez prywatne
zadanie *i* produkt widzi każdy, kto może otworzyć bibliotekę; tak samo plik używany przez dwa
zadania, z których jedno możesz zobaczyć. O tym, które rekordy możesz zobaczyć, decyduje moduł, do
którego należą, według tej samej reguły co na jego ekranach: Zadania — prywatne zadania, szkice i
rekord, do którego zadanie należy; Projekty — członkostwo; CRM — `crm:read` i zasięg organizacji.

**Pliku, którego nie możesz zobaczyć, dla ciebie nie ma.**

- Nie ma go na liście biblioteki, w jej wyszukiwaniu, w folderach ani w oknie wyboru pliku, które
  otwierają inne ekrany.
- Otwarcie go po identyfikatorze — szczegóły, odnośnik do pobrania, podgląd — i każda czynność na
  nim — zmiana nazwy, przeniesienie, podmiana, przywrócenie poprzedniej wersji, zmiana widoczności,
  ustawienie lub usunięcie stałego linku, usunięcie i przywrócenie — dają dokładnie tę samą
  odpowiedź co plik, który nie istnieje. Przenoszenie wielu plików naraz pomija go, tak jak pomija
  brakujący.
- Dołączenie go do zadania, projektu lub szansy sprzedażowej jest odrzucane jak dla brakującego
  pliku.
- Użycie go w innym miejscu też jest odrzucane jak dla brakującego pliku, a brakujący plik jest tam
  odrzucany również. Dotyczy to osadzenia go na stronie, w bloku lub szablonie CMS, na stronie
  kategorii, w treści produktu, we wpisie na blogu lub w opisie kategorii bloga, na stronie docelowej filtrów, w szablonie
  dokumentu i jego podglądzie oraz w e-mailu, bloku e-maila lub szablonie e-maila. Dotyczy też
  wybrania go jako obrazu udostępniania strony, domyślnego obrazu udostępniania, logo sklepu, logo
  e-maili, ikony aplikacji lub logo kanału sprzedaży. Plik, który jest już
  tam użyty, zostaje: ponowne zapisanie tej treści lub ustawienia działa.
- Odmowa ustawienia stałego linku (`409 ASSET_PERMALINK_TAKEN`) nie wskazuje pliku, który ma już tę
  nazwę, jeśli nie możesz go zobaczyć.

**_Używany przez_ pokazuje tylko rekordy, które możesz zobaczyć.** Pozostałe nie są ani
wymieniane, ani liczone, więc dwie osoby mogą zobaczyć dla tego samego pliku różne listy.

**Usunięcie jest nadal odrzucane, dopóki czegokolwiek używa plik**, także rekordów, których nie
możesz zobaczyć: biblioteka liczy każde użycie, bez względu na to, kto pyta. Odmowa wskazuje tylko
rekordy, które możesz zobaczyć, a jej komunikat jest dla wszystkich ten sam.

**Foldery.**

- Liczba plików ze stałym linkiem, którą podaje potwierdzenie usunięcia folderu, obejmuje tylko
  pliki, które widzisz.
- Folder, w którym są tylko pliki, których nie możesz zobaczyć, jest dla ciebie pusty. Jego
  usunięcie przenosi te pliki do folderu nadrzędnego — do *Nieposortowane (root)*, gdy go nie ma —
  i usuwa folder. Nigdy nie trafiają w twoim imieniu do kosza.
- Dotyczy to każdego sposobu usuwania folderu. Przeniesienie zawartości do folderu nadrzędnego
  działa jak dotąd. Usunięcie wszystkiego (`deleteRecursively`) przenosi pliki, które widzisz, do
  kosza, a pozostałe do folderu nadrzędnego, i jest **odrzucane, gdy którykolwiek widoczny dla
  ciebie plik w folderze, na dowolnej głębokości, jest nadal używany** — odmowa podaje identyfikatory
  tych plików, a nic nie zostaje usunięte ani przeniesione.
- Wpis audytu folderu wymienia pliki przeniesione w ten sposób do folderu nadrzędnego
  (`rehomedAssetIds`).

**Administrator platformy** — rola z uprawnieniem `*` — widzi każdy plik, bez względu na to, kto go
używa. Także jemu usunięcie jest odrzucane, dopóki plik jest używany.

**Gdy moduł jest wyłączony.** Jego rekordy zostają, a z nimi użycia plików z biblioteki. Pliki
używane tylko przez rekordy wyłączonego modułu są ukryte przed każdym czytającym bibliotekę poza
administratorem platformy i nikt nie może ich usunąć — także administrator platformy. Po ponownym
włączeniu modułu wracają do wszystkich, którzy widzieli je wcześniej; gdy moduł jest wyłączony, nic
nie jest przenoszone ani zapisywane.

**Trwałe usunięcie takich plików.** Są dwie drogi:

- włącz moduł z powrotem i usuń rekordy lub załączniki, które używają plików; stają się wtedy
  zwykłymi nieużywanymi plikami;
- usuń moduł z wdrożenia — odinstaluj go i usuń jego pakiet albo zbuduj instancję bez niego. Moduł,
  który nie jest częścią wdrożenia, nie zgłasza żadnych użyć, więc jego dawne pliki są traktowane
  jak nieużywane: widoczne i możliwe do usunięcia. Moduł tylko niedostępny na platformie albo
  odinstalowany miękko nadal jest częścią wdrożenia, a jego pliki pozostają ukryte i chronione tak
  jak przy wyłączonym module.

**Co się nie zmienia.**

- Własny adres pliku (`/assets/file/…`) i jego stały link serwują plik dokładnie jak dotąd: o
  dostarczaniu publicznym i prywatnym decyduje widoczność pliku, a nie to, kto może go zobaczyć w
  bibliotece.
- Prace w tle — okresowe czyszczenie, sprawdzanie magazynu — widzą każdy plik.
- Liczby plików usuniętych i oczekujących na sprzątanie na stronie magazynu pozostają sumami dla
  całej biblioteki.

## Podmiana pliku {#replacing-a-file}

`POST /api/v1/admin/assets/:id/replace` (multipart: opcjonalne pole `expectedContentVersion`, a po nim
jedna część `file`; druga część z plikiem jest pomijana) podmienia plik i zachowuje całą resztę —
identyfikator, folder, etykietę, tekst alternatywny, widoczność, wszystkie odwołania do pliku, jego
klucz w magazynie, a więc każdy wydany już adres. Odpowiedzią są zaktualizowane szczegóły pliku z
nowym `contentVersion`. W panelu służy do tego **Podmień plik** w panelu szczegółów, który przed
podmianą pokazuje nazwy obu plików i czas, przez jaki bieżący plik będzie można przywrócić.

- **Tylko ten sam rodzaj.** Nowy plik musi być zapisanego rodzaju — obraz, wideo, PDF albo inny —
  ocenianego po rozpoznanej zawartości, a nie po zadeklarowanym typie: obraz lub PDF liczy się tylko
  wtedy, gdy jego bajty zostały rozpoznane jako obraz lub PDF, a SVG liczy się jako obraz. Niezgodność
  daje `415 ASSET_REPLACE_KIND_MISMATCH` z `details.currentKind` i `details.newKind`. Wideo lub PDF w
  formacie, którego mechanizm rozpoznawania zawartości nie rozpoznaje, daje `newKind: other`, więc nie
  może podmienić pliku `video` ani `pdf`; prześlij go jako nowy plik. Certyfikat pozostaje
  certyfikatem.
- **Nazwa podąża za plikiem.** Plik przyjmuje nazwę, typ i rozmiar nowego pliku; typ MIME nadpisany
  przez administratora jest czyszczony.
- **Obowiązują te same zasady co przy przesyłaniu** — dozwolone typy, odrzucanie dokumentów
  wykonywanych przez przeglądarkę i limit rozmiaru.
- **Starsze wiersze** (zobacz [Wyjątek dla starszych plików](#legacy-escape-hatch)) są odrzucane z
  `409 ASSET_LEGACY_CANNOT_REPLACE`; prześlij je ponownie. Plik usunięty miękko odpowiada `410`.
- **Równoczesne podmiany.** Z dwóch podmian tej samej wersji wygrywa jedna; druga dostaje
  `409 ASSET_REPLACE_CONFLICT`. Wysłanie `expectedContentVersion` sprawia, że podmiana kończy się tak
  samo, gdy plik zmienił się od chwili odczytu. Pole musi poprzedzać część z plikiem; wysłane po niej
  daje odpowiedź `400 VALIDATION_FAILED` i nic nie zostaje podmienione.
- **Limit 5 GiB w S3.** Podmiana pliku w S3 na plik większy niż 5 GiB jest odrzucana kodem `413` z
  limitem 5120 MB — największym obiektem, jaki S3 kopiuje w jednym kroku.
- Używany jest mechanizm przechowywania pliku, niezależnie od tego, który jest teraz aktywny.

Każda podmiana to audytowana komenda `asset.replace`.

### Dla programistów: podmiana z modułu {#for-developers-replacing-from-a-module}

Moduł podmienia plik przez opublikowany port `assetsLibraryPort.replace` (`AssetReplaceInput` w
`@endora-commerce/contracts`): `assetId`, `filename`, `declaredMime`, `stream` (dowolny asynchroniczny
iterator bajtów, w tym `Readable` z Node), `declaredSize` (`0`, gdy rozmiar nie jest znany) oraz
opcjonalne `expectedContentVersion`. Zwraca zaktualizowane szczegóły pliku. Sama podmiana jest taka
jak w opisanej wyżej ścieżce — ta sama polityka przesyłania i kontrola rodzaju pliku, te same odmowy
jako `HttpError` (`ASSET_NOT_FOUND`, `ASSET_GONE`, `ASSET_LEGACY_CANNOT_REPLACE`,
`ASSET_REPLACE_KIND_MISMATCH`, `ASSET_REPLACE_CONFLICT`), ta sama komenda `asset.replace` — ale
kontrole, które ścieżka wykonuje *przed* nią, nie należą do portu (pierwszy punkt poniżej). Używaj go
zamiast przesyłania nowego pliku i miękkiego usuwania starego, gdy moduł utrzymuje plik w zgodzie z
zewnętrznym źródłem, na przykład systemem PIM: nowy plik ma nowy adres, stary odpowiada `410`, a
poprzednia wersja przepada.

- **Wywołujący jest zaufany; nie ma kontroli widoczności.** Port nie sprawdza uprawnień i **nie**
  stosuje kontroli widoczności dla administratora — strażnik `requireVisibleAsset` działa tylko w
  ścieżce panelu administracyjnego, zanim wywoła ona usługę — więc moduł może podmienić plik, którego
  żaden administrator nie widzi. Tak samo jest z `patchAsset` i `softDelete`. Port nie zastępuje więc
  ścieżki: moduł, który udostępnia podmianę własnym użytkownikom, sam sprawdza ich uprawnienia.
- **Przekaż wersję, którą ostatnio odczytałeś.** Bez `expectedContentVersion` przyjmowana jest wersja
  odczytana na początku wywołania, więc chroni ono tylko przed podmianą, która nastąpi w jego trakcie.
  Aby uniknąć utraconej aktualizacji — podmiany wykonanej, odkąd wywołujący ostatnio sprawdzał plik —
  przekaż `contentVersion`, które wywołujący ostatnio odczytał; nieaktualna wersja jest odrzucana z
  `409 ASSET_REPLACE_CONFLICT`.
- **Audyt zapisuje bieżącego aktora, nie moduł.** Wpis audytu `asset.replace` zapisuje tego, w czyim
  imieniu działa wywołanie: z procesu w tle lub zaplanowanej synchronizacji w `enterSystemScope` jest to
  aktor systemowy, bez działającego administratora, i nic nie zapisuje, który moduł wywołał port —
  `replacedBy` poprzedniej wersji też jest `null`. W żądaniu administratora jest to ten administrator.
- **Obowiązuje limit rozmiaru przesyłania.** `assets.max_file_size_mb` ogranicza nowy plik tak jak
  przesyłany; przy `0` limitu nie ma, tak samo jak przy przesyłaniu — choć plik przechowywany w S3
  nadal podlega opisanemu wyżej limitowi 5 GiB pojedynczego żądania S3.
- **Zachowywana jest jedna poprzednia wersja.** Druga podmiana odrzuca plik zachowany przy pierwszej,
  więc synchronizacja, która podmienia plik dwa razy, zachowuje tylko ostatnią kopię.
- **Wymaga kontekstu.** Wywołuj go w żądaniu wywołującego albo w `enterSystemScope` z procesu w tle
  lub zaplanowanej synchronizacji, tak jak każdą komendę.

## Stałe linki {#permalinks}

Stały link to wybrana przez operatora ścieżka, pod którą plik jest serwowany jako
`/assets/file/<stały link>`, np. `/assets/file/brand/logo.svg` albo
`/assets/file/datasheets/pump-2000.pdf`. Ustawia się go przez
`PUT /api/v1/admin/assets/:id/permalink` (`{ permalink, confirmReuse? }`) i usuwa przez
`DELETE /api/v1/admin/assets/:id/permalink` albo w panelu szczegółów, który sprawdza go podczas
wpisywania i prosi o potwierdzenie przed zmianą lub usunięciem ustawionego stałego linku.

- **Zasady.** Najwyżej 200 znaków spośród `A–Z`, `a–z`, `0–9`, `.`, `_`, `-` i `/`; bez pustej części
  ani części `.` lub `..`; nie może wyglądać jak identyfikator pliku. Odrzucenie to
  `400 ASSET_PERMALINK_INVALID` z `details.code` wskazującym naruszoną zasadę.
- **Unikalny bez względu na wielkość liter** i bez względu na nią dopasowywany przy serwowaniu.
  Nazwa zajęta przez inny plik daje `409 ASSET_PERMALINK_TAKEN`.
- **Pliki prywatne.** Stały link i adres z identyfikatorem pliku prywatnego bez ważnego podpisu
  odpowiadają `404`, tak samo jak nieużywana nazwa albo nieznany identyfikator — zarówno dla pliku
  aktywnego, jak i usuniętego miękko. Plik prywatny usunięty miękko odpowiada `410` tylko na ważny podpis.
- **Zmiana lub usunięcie** działa od razu: stara nazwa odpowiada `404` od następnego żądania.
- **Ponowne użycie nazwy.** Nazwę, która została zmieniona, usunięta albo zwolniona przez trwałe
  usunięcie, można zająć od razu. Jeśli ostatnio należała do **innego** pliku, żądanie odpowiada
  `409 ASSET_PERMALINK_PREVIOUSLY_USED`, dopóki nie zostanie powtórzone z `confirmReuse: true` —
  wydrukowane już linki z tą nazwą otworzą nowy plik — a wpis audytu zapisuje, który plik miał ją
  wcześniej. Plik, który odzyskuje własny dawny stały link, nie potrzebuje potwierdzenia.
- **Usunięcie i trwałe usunięcie.** Plik usunięty miękko zachowuje stały link, który odpowiada `410`;
  panel ostrzega przed usunięciem pliku ze stałym linkiem. Trwałe usunięcie zwalnia link. Ustawienie
  lub usunięcie stałego linku pliku usuniętego miękko daje odpowiedź `410`; najpierw przywróć plik.
- **Usuwanie folderu.** Usunięcie folderu w bibliotece przenosi jego pliki do folderu nadrzędnego,
  więc ich stałe linki nadal działają; potwierdzenie podaje, ile plików w folderze, na dowolnej
  głębokości, ma stały link (`GET /api/v1/admin/assets/folders/:folderId/permalink-count`). Opcja
  API `deleteRecursively` żądania `DELETE /api/v1/admin/assets/folders/:folderId` przenosi natomiast
  pliki folderu do kosza bez potwierdzenia, więc ich stałe linki odpowiadają `410`, dopóki pliki nie
  zostaną przywrócone. Jest odrzucana, dopóki którykolwiek z tych plików jest używany, a pliki,
  których czytający nie może zobaczyć, trafiają zamiast tego do folderu nadrzędnego (zobacz
  [Kto widzi które pliki](#who-sees-which-files)).

Ustawienie i usunięcie stałego linku to audytowane komendy `asset.permalink_set` i
`asset.permalink_remove`. Wyszukiwanie na liście dopasowuje także stałe linki.

## Kod QR i otwarcia {#qr-code}

Plik publiczny może mieć **kod QR** do druku na opakowaniu, ulotce lub maszynie. Kod zawiera adres
sklepu, `https://<sklep>/q/<kod>`, a nigdy adres pliku. Ścieżka w skonfigurowanym adresie sklepu, na przykład
`/pl`, jest pomijana. Platforma szuka pliku przy każdym skanie, więc
wydrukowany kod otwiera aktualny plik także po jego podmianie, zmianie nazwy, zmianie stałego linku
i przeniesieniu do innego magazynu.

1. Otwórz plik w bibliotece i wybierz **Utwórz kod QR**. Potrzebne jest uprawnienie `assets.write`
   i plik publiczny. Plik ma jeden kod, który nigdy się nie zmienia.
2. Jeśli masz więcej niż jeden kanał sprzedaży, wybierz **Domenę w kodzie**. Ten sam kod działa
   w domenie każdego kanału. Kanału bez adresu sklepu (`sales_channels.storefront_url` albo
   `STOREFRONT_BASE_URL` wdrożenia) nie ma na liście.
3. Pobierz kod jako **SVG**, który skaluje się bez strat, albo **PNG** o szerokości około 2000 pikseli.
   Oba mają margines wymagany przez normę, a kod daje się odczytać nawet po uszkodzeniu jednej czwartej.

Utworzony kod widzi i pobiera każdy, kto ma `assets.read`.

Przed pierwszym pobraniem z daną domeną serwer raz otwiera adres kodu i informuje obok przycisków, gdy
sklep nie odpowiada tak, jak powinien: własny storefront albo storefront przed aktualizacją nie ma
trasy `/q`. Pobieranie nie jest blokowane; zeskanuj kod przed wydrukiem. Wynik jest pamiętany przez
minutę, więc po zmianie w sklepie sprawdź ponownie po minucie.

:::caution Wydrukowany kod zależy od domeny
Kod działa, dopóki jego domena prowadzi do Twojego sklepu. Po zmianie domeny przekieruj całą starą
domenę na nową razem ze ścieżkami: `/q/<kod>` pozostaje bez zmian.
:::

### Co odpowiada skan {#what-a-scan-answers}

| Kod | Odpowiedź |
| --- | --- |
| prowadzi do pliku publicznego | `302` na aktualny adres pliku, `Cache-Control: no-store` |
| prowadzi do pliku prywatnego, usuniętego lub trwale usuniętego albo nigdy nie został wydany | `404` i strona sklepu z informacją, że dokument jest niedostępny; nie podaje ani pliku, ani powodu |
| nie dał się sprawdzić, bo API nie odpowiada | `503` i strona z prośbą, by spróbować za chwilę |

Kod działa także w sklepie otwartym tylko dla zalogowanych klientów: jego plik jest publiczny. Nie ma
daty ważności. Zmiana pliku na prywatny zatrzymuje kod, a ponowna zmiana na publiczny lub przywrócenie
pliku uruchamia go znowu. Panel uprzedza o tym i podaje liczbę otwarć, zanim plik z kodem zostanie
zmieniony na prywatny lub usunięty. Trwale usunięty plik zabiera swój kod ze sobą. Kod od razu
przestaje otwierać plik zmieniony na prywatny, ale przeglądarka lub CDN, które już mają ten plik, mogą go
nadal pokazywać, jak każdy plik publiczny.

### Otwarcia {#openings}

Panel pliku pokazuje, ile razy go otwarto: razem i w ostatnich 30 dniach, dzień po dniu:

- **Kod QR**: skany, które doprowadziły do pliku.
- **Link bezpośredni**: otwarcia linku do udostępnienia lub stałego linku, które dotarły do platformy.

To otwarcia, nie osoby: dwa skany tej samej osoby to dwa otwarcia, a podgląd utworzony przez
komunikator też jest otwarciem. Zapisywana jest tylko liczba dla pliku, dnia i rodzaju. Adres IP,
przeglądarka, ciasteczka i godzina nie są zapisywane. Dni liczone są w strefie
`analytics.reporting_time_zone`, a bez modułu analityki w UTC; panel podaje nazwę strefy.

Nie są liczone: plik pokazany na stronie sklepu lub w panelu (jego adres ma `?v=`), po raz drugi plik,
do którego prowadzi skan, żądanie `HEAD`, dalsza część pliku pobierana przez odtwarzacz i plik prywatny
otwarty podpisanym linkiem.

Linku bezpośredniego nie zawsze da się policzyć i panel to mówi, zamiast pokazywać zero:

| Gdzie jest plik | Link bezpośredni |
| --- | --- |
| na tym serwerze | liczony |
| na tym serwerze, gdy `assets.local.public_url_base` wskazuje inny adres | liczony, gdy żądanie tu dotrze; CDN pod tym adresem może odpowiadać sam |
| w S3 lub GCS, ze stałym linkiem | liczony tylko stały link |
| w S3 lub GCS, bez stałego linku | nie jest liczony: link prowadzi prosto do magazynu |

Otwarcia są sumowane w pamięci i zapisywane co kilka sekund oraz przy zatrzymaniu serwera, więc
liczenie nie spowalnia odpowiedzi. Serwer, który ulegnie awarii, traci te kilka sekund.

### Dla programistów: własny storefront {#for-developers-a-storefront-of-your-own}

Obsłuż `GET /q/<kod>` w domenie sklepu, poza prefiksem języka, i zapytaj API
`GET /api/v1/storefront/asset-codes/<kod>`:

- `200` z `{ "data": { "url": "…" } }`: odpowiedz `302` na ten adres z `Cache-Control: no-store`.
- `404` z kodem `ASSET_NOT_FOUND`: pokaż, że dokument jest niedostępny, ze statusem `404`.
- cokolwiek innego: kod może być dobry, więc poproś, by spróbować ponownie (`503`).

Każda odpowiedź z adresem liczy jedno otwarcie. Gdy Twój sklep został zapytany metodą `HEAD`, dodaj
`?count=0`. Do każdej odpowiedzi dodaj nagłówek `x-endora-asset-code`: z kodem, gdy prowadzi on do
pliku, a w pozostałych przypadkach z wartością `none`. Po nim sprawdzenie przed pobraniem poznaje sklep, który
obsługuje kody. Serwer pośredniczący przed sklepem musi przekazywać `/q/` do storefrontu.

## Poprzednia wersja i przywracanie {#previous-version-and-restore}

Podmiana zachowuje zastąpiony plik jako **poprzednią wersję**; przechowywana jest jedna, a kolejna
podmiana odrzuca wcześniejszą. Szczegóły pliku podają ją jako `previousVersion` — nazwa, typ,
rozmiar, wersja zawartości, kiedy i przez kogo plik został podmieniony oraz `restorableUntil` (chwila
podmiany plus okres przechowywania) — albo `null`. Szczegóły podają też `retentionDays`, czyli
obowiązujący okres przechowywania w pełnych dniach, który wymienia potwierdzenie podmiany.

`POST /api/v1/admin/assets/:id/previous-version/restore` (**Przywróć poprzednią wersję** w panelu
szczegółów) zamienia je miejscami: poprzedni plik staje się bieżącym, a bieżący — poprzednią wersją z
nowym okresem przechowywania. Treść żądania wskazuje obie wersje — `expectedContentVersion` i
`expectedPreviousContentVersion` — więc przywrócony zostaje dokładnie plik, który widział
administrator; nieaktualność którejkolwiek daje `409 ASSET_REPLACE_CONFLICT`. Bez poprzedniej wersji
albo po `restorableUntil` odpowiedzią jest `409 ASSET_NO_PREVIOUS_VERSION` (w drugim przypadku z
`details.restorableUntil`). Przywrócony plik zachowuje własną wersję zawartości, więc jego wcześniejszy
ETag i kopie w pamięci podręcznej znów są aktualne. Przywrócenie to audytowana komenda
`asset.restore_previous_version`.

## Pamięć podręczna {#caching}

Co trasa pliku odpowiada w zależności od żądania:

| Żądanie | Odpowiedź | `Cache-Control` |
| --- | --- | --- |
| Publiczny lokalny, bez `v` (adres pliku lub stały link) | `200` / `304` | `public, no-cache` |
| Publiczny lokalny, `v` = bieżąca wersja | `200` / `304` | `public, max-age=31536000, immutable` |
| Publiczny lokalny, `v` ≠ bieżąca wersja | `302` na ten sam adres z bieżącym `v` | `no-store` |
| Publiczny S3 / GCS | `302` na stały adres w zasobniku | `no-store` |
| Prywatny, ważny podpis, lokalny | `200` / `304` | `private, no-store, max-age=0` |
| Prywatny, ważny podpis, S3 / GCS | `302` na adres ważny przez ograniczony czas | `no-store` |
| Odmowy (`404`, `410`) | — | `no-store` |

- **Aktualność.** Podmiana jest widoczna przy następnym żądaniu adresu pliku lub stałego linku: oba
  są za każdym razem weryfikowane ponownie, a adresy osadzenia wydawane przez platformę zawierają
  nowe `v`.
- Niepodpisane żądanie warunkowe do pliku prywatnego nigdy nie dostaje `304`.
- Odpowiedzi `200` i `304` pliku publicznego zawierają
  `Cross-Origin-Resource-Policy: cross-origin`, więc storefront albo panel na innym adresie
  źródłowym niż API może go osadzić, także po ponownej walidacji. Odpowiedź dla pliku prywatnego
  tego nagłówka nie zawiera.
- Roczna odpowiedź `immutable` na `?v=<bieżąca>` jest gwarantowana tylko w miarę możliwości, gdy
  trwa podmiana: żądanie, które trafi w krótkie okno przed zatwierdzeniem podmiany, może zostać
  zapisane w pamięci podręcznej z nowymi bajtami pod starym znacznikiem.
- **Aktualizacja.** Przed tą wersją sam adres pliku był serwowany jako `immutable` na rok. Klient,
  który go wtedy zapisał w pamięci podręcznej, może trzymać swoją kopię do końca tego roku; adresy
  osadzenia są wersjonowane od tej wersji.

### Strony CMS po podmianie {#cms-pages-after-a-replace}

Pamięć podręczna stron CMS przechowuje rozwiązaną stronę, razem z adresami osadzenia, przez maksymalnie
pięć minut i nie jest czyszczona przy zmianie pliku. Strona CMS zapisana w pamięci podręcznej przed
podmianą serwuje więc poprzednie `?v=` przez maksymalnie pięć minut; ten adres przy żądaniu
przekierowuje do bieżącego pliku. Przeglądarka, która ma już w pamięci podręcznej stary adres `?v=` —
był serwowany jako `immutable` — może pokazywać poprzedni obraz, dopóki pamięć podręczna stron CMS się
nie odświeży, a strona nie zostanie przeładowana. Czyszczenie pamięci podręcznej stron CMS przy
zmianie pliku jest śledzone w [zgłoszeniu #363](https://github.com/endora-commerce/endora-commerce/issues/363).

## Magazyn w chmurze {#cloud-storage}

- **Stały klucz.** Klucz obiektu pliku nigdy się nie zmienia; podmiana kopiuje nowy plik na jego
  miejsce po stronie serwera, więc adres w zasobniku też jest stały.
- **Nagłówki obiektów.** Obiekty zapisane przez tę wersję mają `Cache-Control: no-cache` i
  `Content-Disposition` wybrany przez politykę serwowania — SVG i każdy typ, którego przeglądarka nie
  tylko wyświetla, jako `attachment`. Obiekty zapisane wcześniej zachowują swoje nagłówki do pierwszej
  podmiany. Aby ustawić je zbiorczo, zaktualizuj metadane każdego obiektu narzędziami dostawcy (w S3
  kopią obiektu na samego siebie z dyrektywą metadanych ustawioną na zastąpienie; w GCS aktualizacją
  metadanych), podając ponownie jego typ zawartości — a w S3 także ACL, który kopia na samego siebie
  w przeciwnym razie resetuje.
- **Nieaktualne `v`** w adresie zasobnika serwuje bieżący plik; zasobnik nie wersjonuje po parametrze
  zapytania.
- **Pliki prywatne** są serwowane przez API tylko z ważnym podpisem platformy, który przekierowuje na
  adres zasobnika ważny przez ograniczony czas. Ten adres zawiera zapisany typ pliku i
  `Content-Disposition` z polityki serwowania jako podpisane nadpisania odpowiedzi (w S3
  `response-content-type` / `response-content-disposition`, w GCS to samo przez parametry
  podpisanego adresu), więc obiekt prywatny odpowiada z nimi nawet wtedy, gdy jego metadane zapisała
  wcześniejsza wersja.
- **`X-Content-Type-Options: nosniff`** nie może być nagłówkiem obiektu w zasobniku ani częścią
  podpisanego adresu; własne odpowiedzi API wysyłają go zawsze. Dodaj go do odpowiedzi zasobnika w
  CDN lub load balancerze przed zasobnikiem — w S3 przez politykę nagłówków odpowiedzi CloudFront, w
  GCS przez niestandardowy nagłówek odpowiedzi w zasobniku zaplecza load balancera — zobacz
  [Obsługa CDN](#operating-a-cdn). Adres ważny przez ograniczony czas jest wydawany na własnym
  punkcie końcowym zasobnika, więc trafia do zasobnika bez tego nagłówka.
- **Osobny adres źródłowy.** Serwuj zasobnik, i każdy CDN przed nim, z hosta, który nie dzieli
  plików cookie z API ani z panelem — nie z subdomeny domeny, dla której ustawiane jest cookie sesji
  panelu — aby plik otwarty z zasobnika nigdy nie działał w ramach sesji.
- **Obiekty poprzednich wersji i obiekty tymczasowe** mają losowe nazwy i prywatne ACL. **Polityka
  zasobnika nie może dawać publicznego odczytu poza obiektami, które moduł udostępnia publicznie.**
- **Rozmiar.** Plik w S3 może mieć najwyżej 5 GiB; większa podmiana jest odrzucana z komunikatem o
  rozmiarze.

## Obsługa CDN {#operating-a-cdn}

**Przed API** (`assets.local.public_url_base` albo adres API): przekazuj `/assets/file/` razem z
zagnieżdżonymi ścieżkami i parametrami zapytania oraz respektuj `Cache-Control` z serwera źródłowego.
CDN, który nadpisuje aktualność ustaloną przez serwer źródłowy, musi po podmianie wyczyścić sam adres
pliku i stały link.

**Przed zasobnikiem** (`assets.s3.public_base_url`, `assets.gcs.public_base_url`): umieść w kluczu
pamięci podręcznej `v` (i `download`) i nic więcej; przechowuj długo, gdy `v` jest obecne, a w
przeciwnym razie weryfikuj ponownie; nigdy nie usuwaj `v`. Dodaj do odpowiedzi zasobnika
`X-Content-Type-Options: nosniff` i restrykcyjną `Content-Security-Policy`, których zasobnik sam nie
wysyła. CDN, który nadpisuje aktualność, musi po podmianie wyczyścić sam adres.

## Usuwanie miękkie i trwałe

Usuwanie przebiega w dwóch etapach:

1. `DELETE /api/v1/admin/assets/:id` → usunięcie miękkie. Ustawia `deletedAt`; plik znika z list i
   list wyboru, ale można go przywrócić przez `POST /api/v1/admin/assets/:id/restore`, co wyłącza go
   też z czyszczenia. Rekurencyjne usuwanie folderu działa tak samo i jest odrzucane w całości,
   dopóki którykolwiek plik w folderze jest używany. Podawane `purgeAfterAt` to
   `deletedAt` plus bieżący okres przechowywania.
2. [Okresowe czyszczenie](#retention-and-purge) trwale usuwa plik po upływie okresu: usuwa wiersz i
   prosi adapter o usunięcie pliku źródłowego.

## Przechowywanie i trwałe usuwanie {#retention-and-purge}

`assets.soft_delete_retention_days` (domyślnie 30) to okres przechowywania zarówno plików usuniętych
miękko, jak i podmienionych wersji. Ustawienia przyjmują liczbę całkowitą dni od 1 do 3650, a każdą
inną wartość odrzucają z błędem `422 VALIDATION_FAILED`. Wartość zapisana przed wprowadzeniem tej
reguły jest odczytywana tak: `0` albo dowolna wartość od zera do jednego oznacza jeden dzień; wartość
powyżej 3650 oznacza 3650 dni; wartość pusta, nieliczbowa lub ujemna oznacza domyślne 30 dni.

- **Czyszczenie co godzinę.** Zaplanowane zadanie działa co godzinę i w jednym przebiegu obsługuje
  najwyżej 500 plików, zaczynając od najdawniej usuniętych. Każdy przebieg zapisuje jedną linię
  dziennika `assets_library.retention.sweep` z tym, co zrobił — także gdy nic nie było do zrobienia.
- **Co jest usuwane.** Pliki usunięte miękko, gdy od ich usunięcia minął okres przechowywania, oraz
  poprzednie wersje, gdy minął on od ich podmiany.
- **Odczyt w chwili czyszczenia.** Okres jest odczytywany przy każdym przebiegu, więc zmienione
  ustawienie dotyczy też plików już usuniętych, a podawana przez API data trwałego usunięcia podąża
  za nim.
- **Pliki, do których istnieją odwołania, są pomijane** i pozostają usunięte miękko.
- **Nieudane usunięcia są ponawiane.** Gdy backend nie może usunąć pliku (zasób tylko do odczytu,
  unieważnione dane uwierzytelniające, problem z siecią), wiersz zostaje z ustawionym
  `pendingCleanup`, a następny przebieg ponawia próbę; plik, którego już nie ma, liczy się jako
  usunięty. Obiekty w magazynie, których moduł przestał potrzebować — pozostałości nieudanej lub
  przerwanej podmiany — są usuwane po 24 godzinach.
- **Przywrócenie** wyłącza plik z czyszczenia.
- **Aktualizacja.** Przed tą wersją pliki usunięte miękko nie były trwale usuwane. **Pierwsze
  przebiegi po aktualizacji usuwają każdy plik usunięty miękko wcześniej niż okres przechowywania**;
  aby je zachować, wydłuż ustawienie przed aktualizacją.

**Wycofanie** migracji tej wersji zostawia w magazynie obiekty poprzednich wersji i obiekty
tymczasowe, do których nic się nie odwołuje; jeśli mają znaczenie, usuń je ręcznie z zasobnika lub
katalogu. Każdy plik jest dalej serwowany, bo zapisany klucz pliku się nie zmienia.

## Ochrona odwołań {#asset-reference-registry}

Usunięcie miękkie jest odrzucane z `409 ASSET_REFERENCED`, gdy do pliku odwołuje się którekolwiek z
poniższych:

- `gallery_items.asset_id` (galeria produktu)
- `product_attachments.asset_id` (załączniki produktu)
- `products.download_asset_id` (produkty do pobrania)
- `categories.main_image_asset_id` (główny obraz kategorii)
- dokument Page Buildera — strona, blok lub szablon CMS, treść kategorii lub produktu, wpis bloga,
  opis kategorii bloga, wprowadzenie lub stopka strony filtrów — zawierający identyfikator pod kluczem kończącym się na `assetId`
  (`assetId`, `iconAssetId`, `mainImageAssetId`, …). Identyfikator pod innym kluczem nigdy nie jest
  wyświetlany, więc nie jest odwołaniem: nie blokuje usunięcia i nie odsłania ukrytego pliku

Każdy moduł, który używa plików z biblioteki, zgłasza w ten sam sposób własne rodzaje odwołań —
między innymi Zadania, Projekty, CRM, wpisy bloga i menu. Sprawdzenie liczy **każde** odwołanie, bez
względu na to, kto pyta i jakie ma uprawnienia, także gdy moduł, do którego należy odwołanie, jest
wyłączony. Lista odwołań w tablicy `details` odpowiedzi z błędem — to, co panel pokazuje jako
miejsca użycia — wskazuje tylko rekordy, które pytający może zobaczyć; administratorowi platformy
wymienia wszystkie. Rekurencyjne usuwanie folderu zadaje to samo pytanie naraz o każdy plik w
folderze i odmawia, gdy którykolwiek jest używany.

### Dla programistów: odwołania zależne od czytającego

Moduł zgłasza `AssetReferenceDescriptor` (z `@endora-commerce/contracts`) do rejestru odwołań
biblioteki z haka startowego, który służy tylko do zgłaszania wkładów. O widoczności decydują w nim
dwie rzeczy.

**Przypisanie.** `findReferences(assetIds)` zwraca `AssetReferenceHit[]`: każde odwołanie niesie
`assetId`, na który wskazuje, a deskryptor odpowiada na całą partię identyfikatorów **jednym**
zapytaniem. Deskryptor, który nadal zwraca zwykłe `AssetReference`, kompiluje się i dostaje
poprawną odpowiedź — rejestr pyta go ponownie o każdy plik osobno wszędzie tam, gdzie musi przypisać
partię — ale kosztuje to jedno zapytanie na plik. Biblioteka usuwa `assetId`, zanim odwołanie trafi
do odpowiedzi.

**Język czytającego.** `label` to zdanie po angielsku. Obok niego odwołanie może nieść `message`:
klucz (`key`) z własnego pakietu tłumaczeń modułu i parametry (`params`) dla jego symboli
zastępczych. Biblioteka zapisuje wtedy zdanie w języku administratora: w odmowie usunięcia i na
liście użyć pliku. Parametr może być rekordem z wartością dla każdego języka (nazwa produktu) i jest
czytany w tym samym języku. Bez `message`, albo gdy żaden pakiet nie ma klucza, pokazywany jest
`label` bez zmian.

```ts
{
  kind: 'cms_body_embed', entityId: row.id, assetId: row.asset_id,
  label: `CMS page "${row.name}"`,
  message: { key: 'assetReferences.page', params: { name: row.name } },
}
```

**`readerRestriction`.** Opcjonalna właściwość danych, tylko do odczytu. Gdy jej nie ma, odwołania
deskryptora nigdy nie ukrywają pliku (katalog, CMS, blog, menu). Gdy jest, odwołania zależą od
czytającego, a moduł odpowiada w imieniu **bieżącego wywołującego**:

```ts
interface AssetReferenceReaderRestriction {
  /** Of these record ids, the ones the caller may see. */
  visibleEntityIds(entityIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** Every asset id a record the caller may NOT see points at — the exact complement. */
  assetIdsWithHiddenReferences(): Promise<readonly string[]>;
  /** Every asset id any record of this kind points at; asked while the owner is off. */
  allReferencedAssetIds(): Promise<readonly string[]>;
}
```

- Stosuj regułę, której używają ekrany modułu, a zbiór ukrytych zapisuj odpornie na NULL
  (`(<visible>) is not true`), tak by wiersz, o którym warunek nie rozstrzyga, był ukryty.
- Usługi, których potrzebuje, pobieraj przez funkcje wywoływane przy każdym użyciu, nigdy przy
  starcie, i nie sprawdzaj obecności własnego modułu: o obecności decyduje biblioteka. Gdy moduł
  jest wyłączony, wywoływana jest tylko `allReferencedAssetIds`, więc musi to być zwykłe SQL na
  własnych tabelach modułu, które nie rozwiązuje żadnego portu.
- Biblioteka najpierw klasyfikuje wywołującego. Aktor systemowy i posiadacz `*` widzą każdy plik i
  żaden moduł nie jest pytany; klient, klucz API albo żądanie bez administratora nie widzą żadnego
  rekordu zależnego od czytającego i również nikt nie jest pytany.
- Koszt na żądanie, nie na plik: strona listy pyta każdy deskryptor zależny od czytającego o
  `assetIdsWithHiddenReferences` raz; biblioteka zostawia tych kandydatów, których pokazałyby jej
  własne filtry (folder, wyszukiwanie), a potem pyta `findReferences` każdego deskryptora i
  `visibleEntityIds` każdego modułu raz o nich wszystkich naraz, bo inne odwołanie może jeszcze
  uczynić kandydata widocznym.

**`assetReadPort.visibleToCaller(assetIds)`** odpowiada, które z identyfikatorów bieżący wywołujący
może zobaczyć w bibliotece — brakujący identyfikator, ukryty i niebędący uuid są tak samo nieobecne.
Moduł, który pozwala dołączyć istniejący plik z biblioteki, pyta o to **przed** każdą inną odmową
opisującą plik (jego widoczność, typ), aby ukryty i brakujący plik dostały jedną odpowiedź. Pozostałe
metody portu nie filtrują: służą modułom, które decydują według reguł własnego rekordu.
`assetsLibraryPort.getAsset` zwraca szczegóły z odwołaniami, które wywołujący może zobaczyć.

Moduł, który zapisuje identyfikatory zasobów w treści lub w ustawieniu, zadaje to samo pytanie o
identyfikatory, które zapis **dodaje**. `unlinkableAssetIds(assets, proposed, current)` z
`@endora-commerce/contracts` zwraca identyfikatory do odrzucenia. O identyfikatory, które rekord już
przechowuje (`current`), nie pyta. `contentAssetIds(tree)` zbiera identyfikatory z drzewa Page
Buildera. `assetIdSettingValidator` buduje walidator zapisu dla ustawienia, którego wartością jest
jeden identyfikator zasobu.

## Gdy do katalogu lokalnego nie da się pisać {#local-directory-not-writable}

Przy adapterze lokalnym API i worker sprawdzają przy starcie, czy da się zapisać plik w katalogu
bazowym (`assets.local.base_dir`, domyślnie `var/assets`). Brakujący katalog jest tworzony. Gdy
zapis się nie uda, proces zapisuje w logu jedną linię błędu i mimo to startuje:

```text
Assets cannot be stored: /app/backend/var/assets is not writable by this process (uid 1000, gid 1000): EACCES: permission denied, …
```

Linia podaje też sposób naprawy. Dopóki nie zostanie zastosowany, każde przesłanie pliku kończy się
błędem. Zwykle przyczyną jest wolumen `backend-assets` utworzony przez obraz starszy niż 0.115.0,
który należy do `root`, podczas gdy backend działa teraz jako `node`. Przekaż go jednorazowo,
w działającym kontenerze backendu:

```bash
docker compose -p <project> ps backend        # nazwa kontenera
docker exec -u root <backend container> chown -R node:node /app/backend/var
```

Opisuje to nota aktualizacji 0.115.0 w części „Wolumen zasobów”.
Można też wskazać w `assets.local.base_dir` katalog, do którego proces może pisać. Ten sam test
na żądanie wykonuje `GET /api/v1/admin/assets/storage/self-check`.

## Wymienne adaptery przechowywania

Każdy mechanizm przechowywania implementuje interfejs `StorageAdapter` w
`packages/modules/assets_library/src/backend/services/storage/`. Dodanie czwartego mechanizmu (Azure
Blob, Backblaze B2, …) polega na dodaniu nowej klasy implementującej:

```ts
selfCheck(): Promise<{ ok: boolean; reason?: string }>;
newLocator({ assetId, originalFilename }): string;
put({ locator, mimeType, visibility, stream, sizeBytes, cacheControl?, contentDisposition? }): Promise<void>;
resolveUrl({ locator, visibility, ttlSec? }): Promise<{ url; expiresAt }>;
open({ locator }): Promise<NodeJS.ReadableStream>;
delete({ locator }): Promise<void>;
copy({ from, to, visibility, mimeType, cacheControl?, contentDisposition? }): Promise<void>;
setVisibility?({ locator, visibility }): Promise<void>;
```

`copy` to kopia po stronie serwera, którą czytelnik `to` widzi w całości albo wcale; ustawia ona
jawnie ACL obiektu docelowego. Zarejestruj klasę w `AdapterRegistry.build`. Jako wzór posłużą
istniejące `LocalFsStorageAdapter`, `S3StorageAdapter` i `GcsStorageAdapter`.

## Wyjątek dla starszych plików {#legacy-escape-hatch}

Istniejące wcześniej wiersze `assets`, których `storage_url` był adresem niewydanym przez tę
platformę, są przy migracji oznaczane jako `storage_backend = 'legacy'`. Mechanizm odczytu dla
starszych plików zwraca dla plików `public` adres dosłownie — przenosząc go na publiczny adres API,
gdy zapisana wartość jest względna wobec hosta — i odmawia przełączenia ich na `private` (nie możemy
podpisywać adresów, których nie wydaliśmy), co w panelu pojawia się jako
`409 ASSET_LEGACY_LOCATOR_CANNOT_HARDEN`. Trasa pliku przekierowuje starszy plik na zapisany adres, gdy
jest to adres `http(s)`, a w przeciwnym razie odpowiada `404 ASSET_FILE_MISSING`; starszego pliku nie
można podmienić (`409 ASSET_LEGACY_CANNOT_REPLACE`). Aby przenieść taki plik do nowego mechanizmu,
prześlij go ponownie przez aktywny adapter.

Wiersz bez klucza w magazynie — plik wstawiony bezpośrednio do bazy danych, jak osadzone obrazy
`data:` z danych demonstracyjnych — jest traktowany tak samo: podmiana i przywracanie odpowiadają
`409 ASSET_LEGACY_CANNOT_REPLACE`, a szczegóły pliku podają `replaceable: false`, więc panel
szczegółów nie oferuje przycisku **Podmień plik**. Starsze pliki opisane wyżej również podają
`replaceable: false`.
