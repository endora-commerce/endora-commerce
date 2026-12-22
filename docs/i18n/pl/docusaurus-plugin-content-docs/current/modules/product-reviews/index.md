---
title: Opinie o produktach
description: Oceny i teksty, które zalogowani klienci piszą o produktach — jak powstają, są weryfikowane, publikowane, liczone i anonimizowane.
---

# Opinie o produktach

Moduł **Opinie o produktach** (`product_reviews`) przechowuje oceny i teksty, które klienci piszą
o produktach. Opinia dotyczy produktu, nigdy jego wariantu, i ma zapisany kanał sprzedaży oraz
język, w którym powstała.

:::note

Ta wersja modułu ma API sklepu: zalogowani klienci mogą pisać, zmieniać i usuwać opinie, a każdy może
czytać opublikowane. Nie ma jeszcze ekranu w panelu administracyjnym ani strony w sklepie, a operator
nie może jeszcze zatwierdzić ani odrzucić opinii. Przy domyślnym ustawieniu publikacji każda opinia
czeka na sklep, więc dopóki nie pojawią się ekrany moderacji, opinia zostaje opublikowana tylko
w kanale ustawionym na publikowanie od razu.

:::

## Włączanie i wyłączanie modułu {#switching-the-module}

W nowej instalacji moduł jest **wyłączony**. Przełącznik jest na ekranie **Moduły** panelu
administracyjnego (`/platform/modules`), a stoi za nim ustawienie `product_reviews.enabled`.

Wyłączenie modułu niczego nie usuwa: opinie, zgłoszenia i ustawienia zostają w bazie danych i są na
miejscu po ponownym włączeniu. Trwałe odinstalowanie modułu usuwa jego tabele z całą zawartością.

## Pisanie opinii {#writing-reviews}

Opinię może napisać tylko zalogowany klient; nie ma opinii anonimowych. Klient, organizacja, kanał
sprzedaży i język pochodzą z sesji i z żądania, nigdy z tego, co wysyła klient.

- Klient pisze **jedną opinię o produkcie**, niezależnie od kanału. Druga zostaje odrzucona ze
  wskazaniem pierwszej, którą może zmienić.
- Opinia ma ocenę od 1 do 5 i opcjonalnie tytuł (do 120 znaków) oraz tekst (do 5000 znaków). Oba są
  przechowywane i pokazywane jako zwykły tekst.
- Opinia jest pokazywana pod publiczną nazwą, domyślnie imieniem klienta i pierwszą literą nazwiska
  („Anna K.”). Klient może wybrać inną, do 60 znaków i bez `@`.
- Klient może wykonać **30 zapisów w ciągu 24 godzin**: pisanie, zmiana i usunięcie liczą się
  razem. Ponad ten limit żądanie zostaje odrzucone z informacją, kiedy spróbować ponownie.
- Zmiana opinii ponownie sprawdza zakup i ponownie przechodzi przez publikację, więc zatwierdzona
  opinia może wrócić do oczekujących. Usuwa też oznaczenie *zmieniona przez sklep*. Klient może
  w każdej chwili usunąć swoją opinię.

Klient może zmienić lub usunąć opinię także w kanale, który nie zbiera już opinii.

Może to zrobić tylko sam klient. Administrator zalogowany w imieniu klienta może czytać jego opinie,
ale nie może ich pisać, zmieniać ani usuwać: opinia jest własnym zdaniem klienta.

## Zweryfikowany zakup {#verified-purchase}

Opinia ma oznaczenie **Zweryfikowany zakup**, gdy klient ma zamówienie produktu (lub jednego z jego
wariantów), które:

- może czytać — własne albo dowolne zamówienie swojej organizacji z uprawnieniem *przeglądanie
  zamówień organizacji*;
- zostało złożone przed napisaniem lub ostatnią zmianą opinii;
- jest opłacone albo objęte odroczonym terminem płatności;
- nie zostało anulowane, zwrócone w całości ani w całości zrefundowane.

Zamówienie oczekujące na płatność albo z nieudaną płatnością się nie liczy. Częściowy zwrot zachowuje
oznaczenie, podobnie jak reklamacja rozliczona pieniędzmi, w części albo w całości: ten klient kupił
produkt i go używał. Nie ma znaczenia, czy pieniądze wróciły przelewem, czy przez bramkę płatniczą.
Zamówienie zrefundowane w całości bez reklamacji się nie liczy.

Zakup jest sprawdzany ponownie przy każdej zmianie, w obu kierunkach: opinia może zyskać oznaczenie
albo je stracić. Gdy moduł **Zwroty** nie jest obecny, nic nie liczy się jako zwrócone, więc
oznaczenie zależy tylko od zamówień, a opinia zostaje oznaczona jako sprawdzona bez zwrotów.

## Publikacja {#publishing}

Nowa lub zmieniona opinia jest publikowana od razu albo czeka na sklep (status *oczekująca*). Decyduje
o tym ustawienie **Publikacja nowych opinii**, osobno dla każdego kanału sprzedaży:

| Wartość | Opinia jest publikowana od razu, gdy |
| --- | --- |
| Każda opinia czeka na sklep (domyślnie) | nigdy |
| Publikuj od razu zweryfikowane zakupy | ma oznaczenie *Zweryfikowany zakup* |
| Publikuj od razu każdą opinię | zawsze |

Niezależnie od ustawienia opinia czeka, gdy jej tytuł, tekst lub publiczna nazwa zawiera link
(`http://`, `https://` lub `www.`) albo jedno ze **Słów wstrzymujących opinię**. Słowa są dopasowywane
jako całe wyrazy, bez względu na wielkość liter i polskie znaki; wyrażenie pasuje, gdy jego wyrazy
występują po kolei. Nic nie jest odrzucane automatycznie, a **ocena nie ma wpływu** na żadną z tych
decyzji.

## Co widzą kupujący {#what-shoppers-see}

Sklep pokazuje **zatwierdzone** opinie o produkcie, od najnowszych, z liczbą opinii, średnią oceną
i liczbą opinii dla każdej oceny. Liczby obejmują dokładnie te opinie, które można wyświetlić. Produkt,
którego kupujący nie może zobaczyć, nie ma też dla niego opinii.

Żadna odpowiedź nie zawiera konta, organizacji ani niczego innego, co wskazuje autora, poza publiczną
nazwą.

## Ustawienia {#settings}

Wszystkie ustawia się osobno dla każdego kanału sprzedaży, poza słowami wstrzymującymi opinię, które
obowiązują wszędzie.

| Ustawienie | Domyślnie | Działanie |
| --- | --- | --- |
| Zbieraj opinie w tym kanale | włączone | Wyłączone: kanał nie pokazuje opinii i ich nie przyjmuje. |
| Kto może napisać opinię | każdy zalogowany klient | *Tylko zweryfikowani kupujący* odrzuca opinię bez kwalifikującego się zamówienia. |
| Publikacja nowych opinii | każda opinia czeka na sklep | Zobacz [Publikacja](#publishing). |
| Pokazywane opinie z | tylko z tego kanału | *Z każdego udostępniającego kanału* pokazuje opinie wszystkich kanałów ustawionych na udostępnianie. Kanał, który zatrzymuje swoje opinie, nigdy nie pokazuje cudzych. |
| Pokazywane języki opinii | wszystkie języki, najpierw język strony | *Tylko język strony* pokazuje i liczy tylko opinie w języku strony. |
| Opinii na stronę | 10 | Od 1 do 50. |
| Średnia na listach produktów | włączone | Wyłączone: listy produktów nie pokazują średniej. |
| Słowa wstrzymujące opinię | brak | Zobacz [Publikacja](#publishing). |

## API sklepu {#storefront-api}

| Żądanie | Kto | Odpowiedź |
| --- | --- | --- |
| `GET /api/v1/product-reviews/products/:productId?page=` | każdy | Zatwierdzone opinie i ich liczby |
| `GET /api/v1/product-reviews/summaries?productIds=` | każdy | Liczba opinii i średnia dla maksymalnie 60 produktów, na listy produktów |
| `GET /api/v1/product-reviews/products/:productId/eligibility` | zalogowany klient | Czy klient może ocenić produkt, a jeśli nie, to dlaczego |
| `POST /api/v1/product-reviews` | zalogowany klient | Zapisuje opinię |
| `GET /api/v1/me/product-reviews?page=` | zalogowany klient | Własne opinie klienta ze wszystkich kanałów, ze statusem |
| `PATCH /api/v1/me/product-reviews/:id` | zalogowany klient | Zmienia opinię klienta; wymaga odczytanej wersji |
| `DELETE /api/v1/me/product-reviews/:id` | zalogowany klient | Usuwa opinię klienta |

Każda odpowiedź dotyczy kanału sprzedaży żądania. Gdy moduł jest wyłączony, każde z nich odpowiada
`503 MODULE_DISABLED`.

## Co jest przechowywane {#what-is-stored}

| Dane | Tabela |
| --- | --- |
| Opinia: ocena, tytuł, tekst, publiczna nazwa autora, status, odpowiedź sklepu, informacja, czy zakup jest potwierdzony | `product_reviews` |
| Zgłoszenia nadużyć, które kupujący wysyłają w sprawie opinii | `product_review_reports` |
| Liczby dla produktu, kanału sprzedaży i języka: zatwierdzone opinie, suma ich ocen i ile opinii dało każdą ocenę | `product_review_rating_summaries` |
| Kiedy klient dodał, zmienił albo usunął opinię, na potrzeby limitu zapisów w ciągu 24 godzin | `product_review_author_writes` |

Klient ma najwyżej jedną opinię o danym produkcie. Liczb nigdy nie zmienia się o jeden: każda zmiana
liczy zatwierdzone opinie produktu od nowa, a codzienna konserwacja poprawia liczbę, która przestała
zgadzać się z opiniami.

Administrator ograniczony do wybranych organizacji czyta opinie napisane przez klientów tych
organizacji. Opinię bez autora, zaimportowaną albo zanonimizowaną, widzą tylko administratorzy bez
tego ograniczenia.

Dziennik audytu zapisuje, która opinia się zmieniła i które jej pola, ale nigdy oceny, tekstu, nazwy
ani autora.

## Zanonimizowani klienci {#anonymised-customers}

Gdy konto klienta zostaje zanonimizowane, jego opinie zachowują ocenę, tekst i oznaczenie
*potwierdzony zakup*, a tracą nazwę autora, powiązanie z kontem i organizacją oraz powiązanie
z zamówieniem. Zgłoszenia nadużyć wysłane przez klienta są usuwane.

Wyłączony moduł nie dowiaduje się o anonimizacji, więc nazwy pozostają zapisane, choć nic ich nie
pokazuje. Pierwsza codzienna konserwacja po ponownym włączeniu modułu anonimizuje opinie wszystkich
pominiętych kont.

## Jak długo dane są przechowywane {#retention}

Codzienna konserwacja usuwa dane, których okres minął. Okresy są stałe.

| Dane | Okres |
| --- | --- |
| Zgłoszenie nadużycia odrzucone albo zamknięte | 180 dni od tej chwili |
| Notatka wewnętrzna przy odrzuconej opinii | 365 dni od odrzucenia; opinia i powód odrzucenia zostają |
| Zapis o dodaniu, zmianie lub usunięciu opinii przez klienta | 24 godziny |

Konserwacja wymaga procesu, który wykonuje zadania w tle. Jej kolejka to
`product-reviews-maintenance`.

## Gdy łączone są organizacje {#when-organizations-are-merged}

Opinie i zgłoszenia klientów duplikatu przechodzą do organizacji, która zostaje. Kupujący nie widzi
żadnej zmiany. Zobacz *Łączenie zduplikowanych organizacji* w dokumentacji modułu Organizacje.
