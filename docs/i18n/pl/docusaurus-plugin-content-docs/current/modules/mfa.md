---
title: Weryfikacja dwuetapowa i logowanie federacyjne
description: Weryfikacja dwuetapowa TOTP z kodami odzyskiwania, logowanie przez Google i Microsoft oraz ich zasady dla poszczególnych zakresów.
---

# Weryfikacja dwuetapowa i logowanie federacyjne (`mfa`)

`mfa` dodaje do logowania klientów i administratorów dwie rzeczy: drugi składnik
(aplikacje uwierzytelniające TOTP z jednorazowymi kodami odzyskiwania) oraz
logowanie federacyjne przez konto Google lub Microsoft. Oba włącza się osobno dla
każdej powierzchni — sklepu i Admin UI — a w sklepie także osobno dla każdego
kanału sprzedaży. Organizacja może wymagać drugiego składnika od swoich członków,
a administrator platformy może zresetować drugi składnik wybranej osoby.
Administrator, którego zasięg obejmuje tylko niektóre organizacje, resetuje drugi
składnik wyłącznie ich kupującym; dla kupującego spoza nich odpowiedź to 404, jak
dla konta, które nie istnieje.

Administrator konfiguruje własny drugi składnik na karcie **Bezpieczeństwo**
w **Moim profilu** — otworzysz ją z awatara albo przez ⌘K / CTRL+K,
*Bezpieczeństwo konta*.

Ustawienia, uprawnienia i akcje palety poleceń, które moduł deklaruje, wymienia
jego wygenerowana strona referencyjna.

## Logowanie federacyjne

Kupujący albo administrator może zalogować się kontem Google lub Microsoft.
Potem zapada ta sama decyzja o drugim składniku co przy logowaniu hasłem: konto
z aktywnym drugim składnikiem jest proszone o kod, a konto, które musi go
najpierw skonfigurować, wraca do logowania hasłem.

W **sklepie** o tym, do którego konta loguje konto dostawcy, decyduje jego
własna tożsamość, nigdy adres e-mail, który dostawca podaje:

- Konto dostawcy **powiązane** z kontem kupującego loguje do tego konta. Adres
  e-mail podany przez dostawcę nie ma znaczenia, podobnie jak to, czy dostawca
  oznacza go jako zweryfikowany. Logowanie Microsoft często w ogóle nie podaje
  weryfikacji, a powiązane konto Microsoft i tak loguje.
- Konto dostawcy, **którego nikt nie powiązał**, a którego adres e-mail należy
  do istniejącego konta, jest odrzucane komunikatem strony logowania
  *Konto z tym adresem e-mail już istnieje* i nic nie jest zapisywane.
  Właściciel konta loguje się hasłem i wiąże dostawcę w ustawieniach konta;
  zobacz [Wiązanie dostawcy](#linking-a-provider).
- Konto dostawcy, którego nikt nie powiązał, a którego adres nie należy do
  żadnego konta, tworzy nowe konto w organizacji prywatnej, jeśli kanał
  sprzedaży pozwala na rejestrację bez organizacji, i zostaje z nim powiązane.
  Konto może utworzyć tylko adres, który dostawca zweryfikował.

W **Admin UI** administrator jest dopasowywany po adresie e-mail zweryfikowanym
przez dostawcę; nowy administrator nigdy nie powstaje.

Dostawca jest proponowany tylko wtedy, gdy jest **skonfigurowany** (jego dane
klienta są w środowisku backendu) **i** **włączony** w ustawieniach danej
powierzchni — `mfa.storefront.google_enabled`, `mfa.storefront.microsoft_enabled`
dla każdego kanału sprzedaży, `mfa.admin.google_enabled`,
`mfa.admin.microsoft_enabled` dla Admin UI.

### Wiązanie dostawcy {#linking-a-provider}

Zalogowany kupujący wiąże Google lub Microsoft na stronie ustawień konta, na
której zarządza weryfikacją dwuetapową. Strona proponuje każdego dostawcę
włączonego w sklepie, którego konto jeszcze nie powiązało:

1. Kupujący potwierdza, że to on, obecnym hasłem albo kodem z aplikacji
   uwierzytelniającej, jeśli używa weryfikacji dwuetapowej. Ta próba liczy się
   do tego samego limitu prób co formularz logowania.
2. Sklep wysyła przeglądarkę do dostawcy z jednorazowym biletem
   (`POST /api/v1/account/mfa/social-links/:provider/link`), ważnym pięć minut i
   tylko dla tego konta.
3. Po logowaniu u dostawcy powiązanie jest zapisywane dla konta, którego własna
   sesja je kończy, z wpisem w historii wskazującym kupującego. Strona
   potwierdza wtedy powiązanie.

Konto dostawcy powiązane już z innym kontem jest odrzucane, tak samo jak drugie
konto dostawcy, którego kupujący już powiązał (`409
MFA_SOCIAL_PROVIDER_ALREADY_LINKED`): najpierw usuń istniejące powiązanie. Sesja
otwarta przez administratora w imieniu kupującego nie może powiązać dostawcy
(`403 IMPERSONATION_NOT_PERMITTED`).

Usunięcie powiązania kasuje je. Ostatniego powiązania konta bez zapisanego hasła
nie można usunąć, dopóki hasło nie zostanie ustawione, więc konto zawsze ma
sposób logowania.

### Konfiguracja dostawcy

Zarejestruj klienta OAuth u każdego dostawcy i przekaż backendowi jego dane:

| Zmienna | Znaczenie |
| --- | --- |
| `MFA_OAUTH_GOOGLE_CLIENT_ID`, `MFA_OAUTH_GOOGLE_CLIENT_SECRET` | Klient OAuth w Google. |
| `MFA_OAUTH_MICROSOFT_CLIENT_ID`, `MFA_OAUTH_MICROSOFT_CLIENT_SECRET` | Aplikacja w Microsoft Entra ID. |
| `MFA_OAUTH_MICROSOFT_TENANT` | Dzierżawa Entra ID; `common` (domyślnie) przyjmuje konta służbowe, szkolne i prywatne. |

Dostawca zawsze wraca do **backendu**, nigdy do sklepu ani do Admin UI.
Zarejestruj u dostawcy te adresy przekierowania, gdzie `BACKEND_PUBLIC_URL` to
publiczny adres backendu:

```text
${BACKEND_PUBLIC_URL}/api/v1/auth/customer/oauth/google/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/customer/oauth/microsoft/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/admin/oauth/google/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/admin/oauth/microsoft/callback
```

Rejestruj tylko te powierzchnie i tych dostawców, których włączasz. Adres musi
dokładnie odpowiadać `BACKEND_PUBLIC_URL` — schemat, host i port — inaczej
dostawca odrzuci logowanie.

### Adres sklepu każdego kanału sprzedaży

Logowanie w sklepie odsyła kupującego do sklepu tego kanału sprzedaży, na którym
logowanie się zaczęło: do ustawienia kanału **Storefront URL**
(`sales_channels.storefront_url`) albo do `STOREFRONT_BASE_URL`, jeśli kanał
nie podaje własnego. Ten adres musi być hostem, na którym kupujący tego kanału
faktycznie się logują. Kanał obsługiwany pod własną domeną z pustym ustawieniem
odeśle swoich kupujących do sklepu spod `STOREFRONT_BASE_URL`, gdzie logowania
nie da się dokończyć, bo ciasteczko wiążące przeglądarkę należy do innego hosta.

### Jak kończy się logowanie w sklepie

Sklep i backend mogą działać na różnych hostach (na przykład `shop.example.com`
i `api.example.com`). Ciasteczko ustawione przez backend należałoby do hosta
backendu i sklep nigdy by go nie zobaczył. Dlatego backend nie ustawia w imieniu
sklepu żadnego ciasteczka logowania:

1. Przycisk logowania prowadzi do własnej trasy sklepu `/auth/federated/start`.
   Sklep zapisuje losowy sekret w krótko żyjącym ciasteczku na swoim hoście i
   odsyła przeglądarkę do `start` w backendzie ze skrótem tego sekretu.
2. Dostawca wraca do `callback` w backendzie. Backend sprawdza transakcję,
   konto, regułę dostępu kanału sprzedaży i drugi składnik, po czym zapisuje
   jednorazowy kod na sześćdziesiąt sekund i odsyła przeglądarkę do
   `/auth/federated/complete?code=…` w sklepie danego kanału.
3. Sklep wymienia kod bezpośrednio z serwera przez
   `POST /api/v1/auth/customer/oauth/exchange`, przedstawiając sekret ze swojego
   ciasteczka. Dostaje sesję (albo oczekujący drugi krok) i ustawia własne
   ciasteczka, a koszyk z czasu przed zalogowaniem zostaje przeniesiony tak jak
   po logowaniu hasłem.

Kod można wymienić raz, tylko z sekretem przeglądarki, która zaczęła logowanie, i
tylko na kanale sprzedaży, na którym się zaczęło. Każda inna próba dostaje
odpowiedź `400 MFA_FEDERATED_HANDOFF_INVALID`, a sklep pokazuje komunikat o
wygaśnięciu logowania.

Admin UI nie jest tym objęty: rozmawia z backendem bezpośrednio, więc jego sesja
należy do hosta backendu i `callback` ustawia ją właśnie tam.

## Wymaganie drugiego składnika

Drugiego składnika wymaga od administratora ustawienie `mfa.admin.totp_enforced` albo rola, która
wymaga weryfikacji dwuetapowej, a od klienta ustawienie `mfa.storefront.totp_enforced` na kanale
sprzedaży żądania albo zasada jego organizacji. Logowanie i poniższe reguły odczytują wymaganie
w ten sam sposób.

- **Ostatni składnik zostaje.** Dopóki obowiązuje wymaganie, wyłączenie własnego ostatniego
  drugiego składnika (`POST /api/v1/admin/account/mfa/disable`, `POST /api/v1/account/mfa/disable`)
  jest odrzucane z `409 MFA_LAST_FACTOR_REQUIRED`, zanim zostanie sprawdzony kod lub hasło. Trasa
  stanu (`GET …/mfa/status`) zwraca `canDisable` i `disableBlockedReason` (`factor_required`),
  a karta **Mój profil → Bezpieczeństwo** w panelu oraz strona bezpieczeństwa konta w sklepie ukrywają
  formularz wyłączania i wyjaśniają dlaczego. Reset cudzego składnika przez administratora nie jest
  tym objęty.
- **Bez klucza szyfrowania nie ma wymagania.** Bez `MFA_SECRET_ENCRYPTION_KEY` nie da się
  skonfigurować drugiego składnika, więc żadne wymaganie nie obowiązuje i nic z powyższego nie jest
  odrzucane. Włączenie wymagania w takiej instalacji — któregokolwiek ustawienia albo zasady
  organizacji — jest odrzucane z `409 MFA_ENFORCEMENT_UNAVAILABLE`; wyłączenie jest zawsze
  przyjmowane. Ustawienie włączone przy braku klucza pokazuje *Nie obowiązuje: brak klucza
  szyfrowania*, a każde uruchomienie zapisuje to w logu na poziomie błędu.
- **Zmiana klucza.** Każdy zapisany sekret zapisuje identyfikator klucza, którym został
  zaszyfrowany, a moduł odczytuje też kluczami wymienionymi w `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`.
  Aby zmienić `MFA_SECRET_ENCRYPTION_KEY`, przenieś tam stary klucz, uruchom ponownie, wykonaj
  `mfa reencrypt-secrets` i opróżnij listę, gdy polecenie nie zgłasza nic nieczytelnego — sekcja
  *Rotacja kluczy szyfrowania* w uwagach do aktualizacji 0.115.0. Sekretu zapisanego kluczem, którego
  nie ma w żadnej ze zmiennych, nie da się sprawdzić, a błąd podaje jego identyfikator klucza.
- **Każdy sekret jest związany ze swoją rejestracją.** Sekret zapisany od 0.115.0 daje się
  odszyfrować tylko dla rejestracji, dla której został zapisany: skopiowany do innej rejestracji
  zawodzi tak samo jak uszkodzony. Sekret zapisany przez wcześniejsze wydanie nadal jest
  odczytywany, a `mfa reencrypt-secrets` przenosi go na bieżący format.

## Po anonimizacji klienta {#anonymised-customers}

Po anonimizacji konta klienta usuwane są jego powiązania z Google i Microsoft wraz z adresem e-mail
podanym przez dostawcę, a także rejestracje aplikacji uwierzytelniającej i kody odzyskiwania.
Codzienny przebieg (kolejka `mfa.customer-erasure`) robi to samo dla kont zanonimizowanych wcześniej
i dla kont, które już nie istnieją. Historia audytu dostaje jeden wpis na konto, z samymi liczbami
wierszy. Powiązania i rejestracje administratorów pozostają bez zmian.

Konto tylko usunięte można jeszcze przywrócić, więc jego wiersze zostają do anonimizacji. Gdy ten
moduł jest wyłączony, nic nie jest usuwane: zobacz *Dane osobowe w wyłączonym module* w przewodniku
*Cykl życia modułu*.

## Po scaleniu organizacji {#when-organizations-are-merged}

Wygrywa surowsza zasada: jeśli duplikat wymagał drugiego składnika, a organizacja, która
zostaje, nie, organizacja, która zostaje, wymaga go od tej chwili. Zobacz *Scalanie
zduplikowanych organizacji* w dokumentacji modułu Organizacje.
