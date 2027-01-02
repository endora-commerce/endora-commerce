---
sidebar_position: 20
title: Checkout
---

# Checkout (składanie zamówienia)

Checkout to proces w sklepie, który zamienia niepusty **koszyk** w **zamówienie**. Zalogowany klient
potwierdza adres dostawy i adres do faktury, wybiera metodę dostawy i płatności, opcjonalnie stosuje
kupon i dodaje komentarz, a potem składa zamówienie. Po powodzeniu koszyk otrzymuje stan
`completed`, powstaje zamówienie w statusie oczekiwania na wybraną metodę płatności (kupujący widzi
go jako *New*), a kupujący trafia na **stronę sukcesu**; po błędzie koszyk pozostaje bez zmian, a
kupujący trafia na **stronę błędu** z przyciskiem ponowienia.

Jako adres do faktury pracownik firmy, który może zarządzać jej adresami, może też wybrać **adres
siedziby** firmy, o ile jest on kompletny, sklep obsługuje jego kraj i nie ma go jeszcze w książce
adresowej. Nigdy nie jest wybrany z góry. Złożenie zamówienia zapisuje go w książce adresowej firmy,
tak jak nowy adres.

Ta strona opisuje dwie rzeczy, które operator najczęściej musi skonfigurować: **numer zamówienia
widoczny dla klienta** oraz **listy dostępnych metod**. Autorom sklepów opisuje też **sekcje kasy**,
które moduł dodaje do strony.

## Numer zamówienia widoczny dla klienta

Każde zamówienie ma dwa identyfikatory:

- `id` — wewnętrzny UUID w bazie danych. Używany w kluczach obcych, narzędziach panelu
  administracyjnego i logach. **Nigdy nie jest pokazywany klientowi.**
- `businessId` — **numer zamówienia widoczny dla klienta**, pokazywany na stronie sukcesu, w e-mailu
  z potwierdzeniem zamówienia oraz na liście i w szczegółach zamówienia w sklepie.

Numer zamówienia jest tworzony przy składaniu zamówienia według wzoru:

```
<prefix><sequence><suffix>
```

- `<sequence>` pochodzi z osobnej, stale rosnącej sekwencji Postgresa (`orders_business_id_seq`).
  Nigdy nie jest zerowana, więc numer jest unikalny globalnie, niezależnie od późniejszych zmian
  przedrostka i przyrostka.
- `<prefix>` i `<suffix>` **konfiguruje się w panelu administracyjnym**, osobno dla każdego kanału
  sprzedaży.

### Ustawienie przedrostka i przyrostka

W ustawieniach w panelu administracyjnym otwórz grupę **Orders** i zmień:

| Ustawienie | Wartość domyślna | Przykład |
|---------|---------|---------|
| `orders.business_id.prefix` | `` (pusta) | `ORD-` |
| `orders.business_id.suffix` | `` (pusta) | `-2026` |

Przy wartościach domyślnych numer zamówienia to sama liczba (np. `1042`). Przy przykładowych
wartościach to `ORD-1042-2026`. Oba ustawienia można określić osobno dla kanału sprzedaży, więc
różne kanały mogą mieć różne formaty.

Zmiana wartości dotyczy **wyłącznie zamówień złożonych później** — numery istniejących zamówień się
nie zmieniają.

## Dostępne metody dostawy i płatności

W checkoucie w sekcjach metod dostawy i płatności wyświetlane są dokładnie te metody, które:

1. są **aktywne** (status `Active` w panelu administracyjnym),
2. są przypisane do bieżącego **kanału sprzedaży** kupującego,
3. są dozwolone dla **organizacji** kupującego oraz
4. zostały zaakceptowane przez walidator `validateUseOnStorefront` adaptera.

Za te reguły odpowiadają moduły metod płatności i metod dostawy; checkout tylko wyświetla metody i
przesyła wybór kupującego. Dopłata do metody (`additionalPrice` dla płatności, `cost` dla dostawy)
jest wliczana do wartości zamówienia i pokazywana w e-mailu z potwierdzeniem.

## Kupony

Kupon wpisany w checkoucie jest stosowany do **koszyka**, który jest źródłem danych dla transakcji
składania zamówienia. Rabat widać w podsumowaniu checkoutu przed złożeniem zamówienia, a potem jest
zapisywany w zamówieniu (`promotionCode` i `discountTotal`) i pokazywany w e-mailu z potwierdzeniem.
Aktywny może być najwyżej jeden kupon naraz; nowy kod zastępuje poprzedni.

## Obsługa błędów

Składanie zamówienia odbywa się w jednej transakcji bazy danych. Jeśli się nie powiedzie — pusty
koszyk, brak towaru w którejś pozycji, niedozwolona lub nieaktywna metoda, adres, którego kupujący
już nie ma, organizacja, która nie może składać zamówień, albo błąd przy rozpoczęciu płatności w
bramce — transakcja jest wycofywana, **koszyk pozostaje bez zmian**, a zamówienie nie powstaje.
Kupujący trafia na stronę błędu z komunikatem dopasowanym do przyczyny i przyciskiem *Try again*.
Płatność odrzucona **po** utworzeniu zamówienia (np. nieudane powiadomienie zwrotne z bramki) jest
obsługiwana w zamówieniu, w ramach cyklu życia płatności, a nie przez ponowne uruchomienie checkoutu.

## Sekcje kasy

**Sekcja kasy** to część strony checkoutu, którą zarządza moduł: pole, wybór albo oświadczenie, które
kupujący akceptuje. Od wersji 0.118.0 sklep ma na nie jedno miejsce, między komentarzem do zamówienia
a podsumowaniem zamówienia. Jedną z nich jest pole zgody na e-maile z prośbą o opinię
(`product_reviews.requestConsent`). Ta część jest dla autorów sklepów: sekcje to kod w Twojej kopii
sklepu, a nie ustawienie.

Kontrakt jest w `storefront/lib/checkout/sections/contract.ts`. Sekcja ma:

- `id` — `<moduleId>.<localName>`, niepowtarzalny. Moduł decyduje, czy sekcja w ogóle jest na
  stronie, a jego hook na `order.place` dostaje wartość sekcji.
- `order` — jej miejsce: najpierw niższa wartość, potem według `id`.
- `fields` — nazwy pól formularza, które wyświetla i odczytuje. Żadna nie może być polem
  podstawowego checkoutu ani innej sekcji.
- `load` — to, czego potrzebuje do wyświetlenia, albo `null`, gdy nie ma czego pokazać.
- `render` — jej kod HTML, renderowany na serwerze.
- `extension` *(opcjonalnie)* — wartość przekazywana modułowi albo nic.
- `afterPlaced` *(opcjonalnie)* — praca wykonywana, gdy zamówienie już istnieje.
- `refusals` *(opcjonalnie)* — teksty kodów odmowy modułu jako klucze komunikatów sklepu.
- `buyerOnly` *(opcjonalnie)* — pokazywana tylko klientowi działającemu we własnym imieniu, nigdy
  administratorowi działającemu w jego imieniu.

### Dodawanie sekcji

Dodaj wpis do `storefront/lib/checkout/local-sections.tsx`. Ten plik należy do Ciebie: szablon
tworzy go pustego i nic go nie nadpisuje. Wartość zwrócona przez `extension` trafia do hooka modułu
jako `extensions[<moduleId>][<localName>]` w `POST /api/v1/orders`, więc moduł rejestruje hook na
`order.place` — w module nakładki
`ctx.commandHooks([{ on: ORDER_HOOKABLE_ACTIONS.place, phase: 'beforeCommit', … }])` w swoim
`backend.ts`. To zarejestrowany hook pozwala złożeniu zamówienia nieść klucz modułu; klucz, którego
nie obsługuje żaden obecny moduł, jest odrzucany kodem `422 COMMAND_EXTENSION_UNCLAIMED`, zanim
cokolwiek zostanie zapisane.

### Usuwanie sekcji

Wpisz jej id do `hiddenSections`, eksportowanego z tego samego pliku. Ani dodanie, ani usunięcie
sekcji nie zmienia strony checkoutu ani listy sekcji szablonu.

### Kolejność

Wszystkie sekcje, szablonu i Twoje, są sortowane razem: według `order`, potem według `id`. Zgoda na
e-maile z prośbą o opinię ma `100`, więc sekcja z `50` jest nad nią, a sekcja ze `150` pod nią.

### Gdy moduł jest wyłączony i gdy sekcja zawiedzie

- Sekcji wyłączonego modułu w ogóle nie ma: nic nie jest odczytywane ani wyświetlane, żadna wartość
  nie jest wysyłana, a jej `afterPlaced` się nie wykonuje. Po ponownym włączeniu modułu sekcja
  wraca. Jeśli sklep nie może odczytać, które moduły są włączone, próbuje każdej sekcji, a decyduje
  jej własny odczyt.
- Każde `load` wykonuje się razem z resztą strony. Takie, które się nie powiedzie albo trwa dłużej
  niż pół sekundy, nic nie wyświetla i nigdy nie wstrzymuje strony.
- `render`, który się nie powiedzie, usuwa tylko tę sekcję; checkout wyświetla się bez niej.
- Na `afterPlaced` wszystkich sekcji razem sklep czeka najwyżej trzy sekundy — nie po trzy sekundy
  na każdą — i zawsze, zanim kupujący przejdzie do bramki płatności. Nie może odrzucić zamówienia:
  błąd jest zapisywany w logu tylko jako kod, a zamówienie pozostaje.
- Gdy backend odpowie, że żaden obecny moduł nie obsługuje klucza (sklep uznał moduł za włączony),
  zamówienie jest składane jeszcze raz bez dokładnie tych kluczy, a kod trafia do logu. Sekcja
  opcjonalna nigdy nie blokuje zamówienia.

### Co trafia do modułu, a co nie

- Wartości wszystkich sekcji razem mają najwyżej **16 KiB**, licząc tekst JSON. Większe żądanie jest
  odrzucane przed złożeniem zamówienia.
- To, co było w polach sekcji, **nie jest zachowywane po odrzuconym zamówieniu**. Checkout zachowuje
  adresy i metody kupującego dla *Try again*, ale dane sekcji kupujący wpisuje ponownie.
- Zamówienie może odrzucić tylko hook modułu, własnym kodem. Kupujący widzi stronę błędu z tekstem z
  `refusals` sekcji; kod, którego nie nazywa żadna obecna sekcja, wyświetla się jako ogólny błąd.
  Sam sklep niczego nie rozstrzyga.
- Sekcja, której sklep nie może stracić — na przykład oświadczenie, które kupujący musi przyjąć —
  egzekwuje się przez własny hook, który odrzuca zamówienie bez niego. **Moduł, którego nie ma,
  niczego nie egzekwuje**: gdy jest wyłączony, znika zarówno jego sekcja, jak i hook.

### Dla autorów hooków

Wartość, którą dostaje Twój hook, wpisuje kupujący. Hook dostaje tylko część swojego modułu, bez
sprawdzania:

- Sparsuj ją własnym schematem i **niczemu w niej nie ufaj** — ani cenie, ani uprawnieniu, ani id
  innej organizacji. Takie dane odczytuj z zamówienia albo z własnych tabel.
- Brak części nigdy nie jest powodem odmowy: zakup jednym kliknięciem, ponowne zamówienie,
  tworzenie zamówienia przez administratora i klucz API składają zamówienia przez ten sam hook i
  żadnej nie wysyłają.
- Kto złożył zamówienie, mówi `data.origin`, ustalane na podstawie zalogowanej osoby, nigdy z treści
  żądania. Nieznane pochodzenie traktuj jako `integration`.
- Odmawiaj przez `CommandHookRefusal` z kodem, który Twój moduł deklaruje i tłumaczy; zamówienie, jego
  stany magazynowe, kredyt i koszyk są wtedy wycofywane.
- Nigdy nie zapisuj tej części w logu ani we wpisie dziennika zdarzeń: platforma nie robi ani jednego,
  ani drugiego, a wartość wpisana przez kupującego należy do niego.
