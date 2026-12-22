---
title: Opinie o produktach
description: Oceny i teksty, które zalogowani klienci piszą o produktach — jak są przechowywane, liczone i anonimizowane.
---

# Opinie o produktach

Moduł **Opinie o produktach** (`product_reviews`) przechowuje oceny i teksty, które klienci piszą
o produktach. Opinia dotyczy produktu, nigdy jego wariantu, i ma zapisany kanał sprzedaży oraz
język, w którym powstała.

:::note

Ta wersja modułu przechowuje dane i o nie dba. Nie ma jeszcze żadnego ekranu, publicznego API ani
niczego do pokazania w sklepie, więc nie ma powodu, żeby ją włączać.

:::

## Włączanie i wyłączanie modułu {#switching-the-module}

W nowej instalacji moduł jest **wyłączony**. Przełącznik jest na ekranie **Moduły** panelu
administracyjnego (`/platform/modules`), a stoi za nim ustawienie `product_reviews.enabled`.

Wyłączenie modułu niczego nie usuwa: opinie, zgłoszenia i ustawienia zostają w bazie danych i są na
miejscu po ponownym włączeniu. Trwałe odinstalowanie modułu usuwa jego tabele z całą zawartością.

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
