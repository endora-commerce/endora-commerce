---
title: PWA (Progressive Web App)
description: Funkcje Progressive Web App dla storefrontu i panelu administracyjnego — instalacja na ekranie głównym, opcjonalna pamięć podręczna zasobów, kontrolowane aktualizacje i opcjonalne powiadomienia push
---

# PWA (Progressive Web App)

Moduł `pwa` dodaje do storefrontu i panelu administracyjnego funkcje Progressive Web App: instalację
na ekranie głównym, tożsamość aplikacji konfigurowaną w ustawieniach osobno dla każdego kanału
sprzedaży, opcjonalną pamięć podręczną zasobów statycznych, kontrolowaną aktualizację service
workera oraz opcjonalne powiadomienia push za warstwą niezależną od dostawcy.

## Dla właściciela produktu

- **Instalacja na ekranie głównym** — kupujący mogą dodać storefront do ekranu głównego telefonu;
  uruchamia się jak natywna aplikacja, ze skonfigurowaną nazwą i ikoną. Pracownicy mogą w ten sam
  sposób zainstalować panel administracyjny jako osobną aplikację.
- **Konfiguracja w ustawieniach** — nazwę aplikacji, nazwę skróconą, kolory motywu i tła, ikonę oraz
  włączenie pamięci podręcznej i powiadomień push ustawia się w **Settings → PWA**. Każda wartość
  może być globalna albo nadpisana dla kanału sprzedaży. Zmiany zaczynają obowiązywać po około
  minucie, bez wdrożenia. W zakresie *Globalnie (wszystkie kanały)* ekran pokazuje i zapisuje tylko
  wartości globalne oraz wymienia kanały, które zachowują własne ustawienia; liczba subskrybujących
  urządzeń dotyczy tam wszystkich kanałów.
  Nazwę aplikacji, kolory i ikony można odczytać bez logowania, także w kanale zamkniętym dla
  niezalogowanych: przeglądarka potrzebuje ich do zainstalowania aplikacji.
- **Szybszy storefront, odporniejszy na brak sieci** — przy włączonej pamięci podręcznej kolejne
  wizyty wczytują pliki skryptów i stylów sklepu z urządzenia. Strony zawsze pochodzą ze sklepu,
  dopóki jest połączenie, więc ceny, stany magazynowe i koszyk są aktualne. Po utracie połączenia
  strona główna, listy produktów, strony produktów i wyniki wyszukiwania oglądane wcześniej bez
  logowania pokazują się tak, jak wyglądały wtedy, razem z cenami publicznymi; każdą inną stronę
  zastępuje strona z informacją, że nie można jej wyświetlić bez połączenia. Działa to w każdym języku
  kanału. Sama ta strona jest zapisywana raz, w języku, który klient miał wtedy wybrany, i pozostaje w nim po
  zmianie języka. Strona oglądana przez zalogowanego klienta nigdy nie zostaje na
  urządzeniu, podobnie jak żadna strona kanału zamkniętego dla niezalogowanych.
- **Powiadomienia push** — po włączeniu kupujący mogą sami zgodzić się na powiadomienia. W panelu
  administracyjnym można wysłać wiadomość do wszystkich albo do wybranych odbiorców; panel najpierw
  prosi o potwierdzenie, a przy wysyłce do wszystkich podaje liczbę subskrybowanych urządzeń, bo
  wysłanego powiadomienia nie da się wycofać. Dodatkowo
  klienci są automatycznie powiadamiani o swoich zamówieniach i zapytaniach ofertowych:
  - **Zmiany statusu zamówienia** — za każdym razem, gdy zamówienie klienta przechodzi do nowego
    statusu. Powiadomienie podaje numer zamówienia i status w brzmieniu nadanym przez sklep, a po
    kliknięciu otwiera to zamówienie.
  - **Zmiany w zapytaniach ofertowych** — moduł zapytań ofertowych wysyła push o tych samych
    zmianach, o których informuje kupujących e-mailem i w centrum powiadomień sklepu: złożenie lub
    ponowne złożenie zapytania, przyjęcie lub odrzucenie oferty, przygotowanie, aktualizacja,
    zatwierdzenie lub anulowanie zapytania przez pracownika oraz wygaśnięcie zapytania.
    Powiadomienie podaje numer zapytania i po kliknięciu otwiera to zapytanie. Nikt nie dostaje
    powiadomienia o zmianie, którą sam wprowadził.

  Powiadomienie o zamówieniu trafia do klienta, który złożył zamówienie. Powiadomienie o zapytaniu
  ofertowym trafia do osoby, która je złożyła, i do członków jej organizacji, którzy mogą to
  zapytanie otworzyć — tych samych osób, do których moduł zapytań ofertowych wysyła e-maile. Każde
  jest wysyłane na urządzenia zasubskrybowane w danym kanale sprzedaży. Powiadomienie o
  zamówieniu jest pisane w języku, w którym złożono zamówienie, a powiadomienie o zapytaniu
  ofertowym w języku odbiorcy, o ile kanał sprzedaży go oferuje, a w przeciwnym razie w domyślnym
  języku kanału; jeśli ten język nie jest włączony na ekranie Języki,
  oba są po angielsku.
- **Wybór zmian statusu, o których wysyłamy powiadomienia** — w **Settings → PWA**, pod
  przełącznikiem powiadomień push, opcje *Powiadamiaj o zmianach statusu zamówienia* i
  *Powiadamiaj o zmianach statusu zapytań ofertowych* włączają lub wyłączają każdą kategorię,
  globalnie albo dla kanału sprzedaży. Obie są domyślnie włączone. Gdy powiadomienia push są
  wyłączone, obie opcje są nieaktywne; opcja dla zapytań ofertowych nie jest dostępna, gdy moduł
  zapytań ofertowych jest wyłączony; żadna z nich nie wpływa na wiadomości wysyłane ręcznie. Ekran
  jest też dostępny z palety poleceń (⌘K / CTRL+K → *Ustawienia PWA*).
- **Wybór po stronie klienta** — na stronie profilu konta, w sekcji *Powiadomienia push*,
  zalogowany klient może odznaczyć *Zmiany statusu zamówień* lub *Aktualizacje zapytań
  ofertowych*. Wybór dotyczy wszystkich urządzeń, na których klient włączył powiadomienia, a do
  czasu zmiany obie opcje są włączone. *Powiadomienia na tym urządzeniu* to nadal miejsce, w
  którym włącza się lub wyłącza powiadomienia w jednej przeglądarce; wylogowanie wyłącza je w tej
  przeglądarce, więc współdzielone lub przekazane dalej urządzenie nie otrzymuje dalej wiadomości
  kierowanych do konta.
- Panel administracyjny w tej wersji nie odbiera powiadomień push.

## Dla programisty

### Konfiguracja

Cała tożsamość aplikacji i przełączniki są w module ustawień, w grupie `pwa`, i są wyznaczane dla
każdego kanału sprzedaży przez standardowy łańcuch: wartość globalna, potem nadpisanie:

| Ustawienie | Typ | Uwagi |
|---------|------|-------|
| `pwa.app_name`, `pwa.short_name` | string | tożsamość w manifeście |
| `pwa.theme_color`, `pwa.background_color` | string | kod hex |
| `pwa.display_mode` | string | `standalone` / `fullscreen` / `minimal-ui` |
| `pwa.icon_asset_id` | string | identyfikator pliku źródłowego z biblioteki mediów |
| `pwa.caching_enabled`, `pwa.push_enabled` | boolean | domyślnie wyłączone |
| `pwa.push_order_status_enabled`, `pwa.push_quote_status_enabled` | boolean | domyślnie włączone; automatyczne powiadomienia o zmianie statusu dla każdej kategorii, działają tylko przy włączonym `pwa.push_enabled` |
| `pwa.vapid_public_key` | string | przekazywany do procesu subskrypcji |
| `pwa.vapid_private_key` | secret | podpis Web Push (szyfrowany AES-256-GCM w bazie) |
| `pwa.fcm_service_account` | secret | zarezerwowane dla dostawcy FCM opartego na tokenach |

### Automatyczne powiadomienia o zmianie statusu zamówienia

Wewnętrzny moduł składający (`status-push-composer.ts`) obsługuje `order.status_changed.v1`
(`orders`) i sprawdza warunki w stałej kolejności: zamówienie (złożone przez konto klienta) → jego
kanał (domyślny kanał systemu dla zamówienia bez kanału) → `pwa.push_enabled` i
`pwa.push_order_status_enabled` dla tego kanału → konto (konta nieistniejące, usunięte lub
zanonimizowane są pomijane) → wybór klienta. Treść `notification.orderStatus.*` z pakietu
tłumaczeń modułu jest renderowana przez `_i18n` w języku zamówienia
(`orderEmailLanguagePort` modułu `orders`) — numer zamówienia i
nazwa statusu z `orderReadPort.findStatusDefinition(to)` (nazwa w języku → nazwa w tym samym
języku głównym → nazwa domyślna → nazwa angielska → kod),
z otwarciem `/orders/<id>` — a dla każdego zdarzenia trafia do kolejki jedna wiadomość z
`audience.customers = [konto]` i `sourceEventId = eventId`, więc ponownie dostarczone zdarzenie
nie tworzy drugiej wiadomości. Cała sekwencja działa w zakresie systemowym. Błąd podczas tworzenia
powiadomienia jest zapisywany w logu (`pwa.push_enqueue_failed`), odmowa wyłączonego
modułu-właściciela — osobnym wpisem (`pwa.push_skipped_module_disabled`); żadne z nich nie wpływa
na zmianę statusu, która je wywołała.

### `customerPushPort` — powiadomienia push zlecane przez inne moduły

Powiadomienia o zapytaniach ofertowych nie są tu wyzwalane zdarzeniami: moduł nie subskrybuje
żadnego zdarzenia `rfq.*`. `quote_requests` decyduje, kogo i kiedy powiadomić, sam renderuje zdanie
i wywołuje publikowany port `customerPushPort`
(`push({ organizationId, customerAccountId, salesChannelId, category: 'quote', title, body, url, sourceKey })`),
deklarując `degrades-without pwa`. Port sprawdza warunki modułu składającego — kanał (domyślny
kanał systemu dla `null`) → `pwa.push_enabled` i `pwa.push_quote_status_enabled` → konto
(nieistniejące, usunięte, zanonimizowane lub spoza wskazanej organizacji) → wybór klienta dla
zapytań — oraz jeden dodatkowy: aktywną subskrypcję urządzenia w kanale, a potem zapisuje jedną
wiadomość z wyzwalaczem `quote_request` i `sourceEventId = sourceKey`. Odpowiada `enqueued` albo
warunkiem, który ją zatrzymał (`skipped:switched_off`, `skipped:no_account`,
`skipped:customer_preference`, `skipped:no_subscription`), a wywołujący zapisuje tę odpowiedź w
swoim rekordzie dostarczenia; powtórzony `sourceKey` niczego nie zapisuje i odpowiada `enqueued`.
Jak każdy publikowany port odmawia z `MODULE_DISABLED`, gdy moduł jest wyłączony. Przy wyłączonych
zapytaniach ofertowych nie powstaje żadne powiadomienie o zapytaniu, więc przełącznik i wybór dla
zapytań nie są oferowane.

### Wybór klienta

`push_notification_preferences` przechowuje jeden wiersz na konto klienta
(`order_status_enabled`, `quote_status_enabled` oraz `organization_id` konta, zapisywany przy
każdej zmianie). **Brak wiersza oznacza obie kategorie włączone.**

- `GET /api/v1/storefront/pwa/preferences` → `{ data: { orderStatus, quoteStatus } }`
- `PUT /api/v1/storefront/pwa/preferences` z `{ orderStatus?, quoteStatus? }` (co najmniej jedno
  pole; nieznane klucze są odrzucane) → pełny wynikowy wybór.

Oba wymagają zalogowanego klienta (w przeciwnym razie 401) i zawsze odczytują lub zapisują tylko
jego własny wiersz. Zapis jest wykonywany jako polecenie `pwa.push_preference.update`, więc każda
zmiana trafia do dziennika audytu z klientem jako wykonawcą. `GET /api/v1/storefront/pwa/config`
zawiera `orderStatusPushEnabled` i `quoteStatusPushEnabled` — czy dana kategoria jest obecnie
oferowana w kanale — i na tej podstawie storefront pokazuje obie opcje.

### Warstwa powiadomień push

`PushProvider` (w `@endora-commerce/contracts`) to wymienny punkt rozszerzenia odpowiedzialny za
dostarczanie. Domyślny `WebPushProvider` wysyła standardowe powiadomienia Web Push podpisane VAPID
przez bibliotekę `web-push` (w Chrome endpointy przechodzą przez bezpłatny FCM Google). Oparty na
tokenach `FcmProvider` (`firebase-admin`) i `OneSignalProvider` to gotowe do podłączenia punkty
rozszerzenia — zarejestruj je w composition root i ustaw jako domyślne w rejestrze; proces
subskrypcji w storefroncie się nie zmienia.

Rozsyłanie obsługuje konsument kolejki BullMQ (`pwa.push.deliver`) z idempotentnym dostarczaniem
według `(message_id, subscription_id)`; martwe endpointy (`404`/`410`) są automatycznie usuwane.

### Aktualizacje service workera

Nazwy pamięci podręcznej zawierają identyfikator buildu. Storefront rejestruje swój worker pod
`NEXT_PUBLIC_BUILD_ID`, jeśli wdrożenie je ustawia, a w przeciwnym razie pod identyfikatorem, który Next
zapisał przy `next build`, więc każde wdrożenie instaluje nowy worker, a ten pobiera nową stronę offline.
Przy każdym wdrożeniu ustaw `VITE_BUILD_ID` (panel).

Nowy worker storefrontu zachowuje pamięć zasobów poprzedniego buildu, więc karta wciąż otwarta na tym
buildzie dalej ładuje swoje skrypty, a wszystkie starsze pamięci usuwa. Przejmuje strony bez ich
przeładowania: strona nowego buildu niczego nie potrzebuje, a karta poprzedniego buildu pokazuje
komunikat „dostępna nowa wersja” i przeładowuje się dopiero po kliknięciu odwiedzającego, więc
aktualizacja nigdy nie przerywa trwającej pracy. Za workerem zarejestrowanym przed 0.119.0, którego
strony przeładowują się przy przejęciu, nowy worker czeka, aż odwiedzający przyjmie komunikat albo
zamknie karty sklepu.

### Strony zachowywane na czas braku sieci

`storefront/public/service-worker.js` odpowiada na wejście na stronę z sieci, a zachowanej kopii używa
tylko wtedy, gdy żądanie się nie powiedzie. Zachowuje stronę tylko wtedy, gdy odpowiedź ma nagłówek
`x-storefront-anonymous-page`, który `storefront/middleware.ts` dodaje do strony pobranej bez
ciasteczka sesji w kanale otwartym dla niezalogowanych. Gdy adres ma prefiks języka, podaje go nagłówek
`x-storefront-anonymous-page-prefix`, a worker porównuje adres bez niego. Te dwa pliki należą do siebie: storefront, który
przejmie worker bez middleware, nie zachowa żadnej strony na czas braku sieci.

## Lista kontrolna przed publikacją w sklepach z aplikacjami

PWA storefrontu jest przygotowana do opakowania dla Google Play (Trusted Web Activity) i App Store
(aplikacja z WKWebView). Budowanie i publikacja natywnych aplikacji są poza zakresem; gotowość
techniczna:

- [x] Pełny manifest: `name`, `short_name`, `start_url`, `scope`, `display: standalone`,
  `theme_color`, `background_color` oraz ikony, w tym 512×512 `maskable` (udostępniane osobno dla
  każdego kanału pod `/manifest.webmanifest`).
- [x] Zarejestrowany service worker z obsługą `fetch` i stroną offline.
- [x] Na produkcji wyłącznie HTTPS (bezpieczny kontekst).
- [x] Brak wzorców blokujących instalację; łagodna degradacja w nieobsługiwanych przeglądarkach.
- [ ] **Android TWA**: udostępnij `/.well-known/assetlinks.json` (Digital Asset Links) z odciskiem
  klucza podpisującego aplikację opakowującą. *(Krok operatora przy pakowaniu).*
- [ ] **iOS**: powiadomienia web push działają dopiero po zainstalowaniu PWA na ekranie głównym —
  zgoda na powiadomienia już uwzględnia tę kolejność.

## Instrukcja dla operatora

1. Ustaw `SETTINGS_SECRET_ENCRYPTION_KEY` (dla sekretów VAPID i FCM) i uruchom
   `pnpm run migrate` w katalogu głównym instancji (wykonuje migracje tego modułu, w tym
   `push_notification_preferences`). W klonie repozytorium Endora Commerce ten sam krok to
   `pnpm --filter backend run migration:up`.
2. W **Settings → PWA** ustaw tożsamość aplikacji, prześlij ikonę, włącz pamięć podręczną i
   powiadomienia push oraz wybierz, czy zmiany statusu zamówień i zapytań ofertowych mają
   powiadamiać klientów.
3. Kliknij **Generate VAPID keys** (albo wywołaj `POST /api/v1/admin/pwa/vapid/generate`).
4. Ustaw `VITE_BUILD_ID` w procesie wdrożenia (oraz `NEXT_PUBLIC_BUILD_ID`, jeśli worker storefrontu
   ma nosić własną etykietę wydania zamiast identyfikatora buildu Next).
5. Przetestuj instalację i powiadomienia push przez HTTPS na urządzeniu.

## Po anonimizacji klienta {#anonymised-customers}

Po anonimizacji konta klienta usuwane są jego subskrypcje push wraz z doręczeniami oraz jego
preferencje powiadomień. Codzienny przebieg (kolejka `pwa.customer-erasure`) robi to samo dla kont
zanonimizowanych wcześniej i dla kont, które już nie istnieją. Historia audytu dostaje jeden wpis na
konto, z samymi liczbami wierszy. Subskrypcja urządzenia, na którym nikt się nie zalogował, zostaje,
podobnie jak wysłane wiadomości, które wskazują konto tylko przez jego identyfikator.

Konto tylko usunięte można jeszcze przywrócić, więc jego wiersze zostają do anonimizacji. Gdy ten
moduł jest wyłączony, nic nie jest usuwane: zobacz *Dane osobowe w wyłączonym module* w przewodniku
*Cykl życia modułu*.

## Po scaleniu organizacji {#when-organizations-are-merged}

Subskrypcje i preferencje powiadomień push członków duplikatu przechodzą do organizacji, która
zostaje. Zobacz *Scalanie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
