---
title: Import i eksport opinii
description: Plik opinii o produktach w centrum importu i eksportu — jego kolumny, sprawdzenie przed importem, ponowne wysłanie pliku oraz przygotowanie go z Magento 2, Shopware, WooCommerce i Trustpilot.
---

# Import i eksport opinii

Opinie zebrane przez poprzedni sklep lub serwis opinii można zaimportować z pliku CSV, a opinie tego
sklepu można do takiego pliku wyeksportować. Obie operacje są na ekranie **Import / eksport** panelu
administracyjnego, w części **Opinie o produktach**, gdy moduł [Opinie o produktach](./index.md) jest
włączony.

## Kto może importować i eksportować {#who-can-import}

- **Eksport** wymaga uprawnienia **Przeglądanie opinii o produktach**, a **import** uprawnienia
  **Import opinii o produktach**.
- Administrator, którego rola widzi tylko część produktów, nie może robić ani jednego, ani drugiego.
- Administrator ograniczony do wybranych organizacji eksportuje tylko opinie napisane przez klientów
  tych organizacji i nie może importować: zaimportowana opinia nie należy do żadnej organizacji.

## Kolumny {#columns}

Jeden wiersz to jedna opinia. Plik ma najwyżej 20 000 wierszy i 10 MiB; większy trzeba podzielić.
Pierwszy wiersz zawiera nazwy kolumn, w dowolnej kolejności. Kolumna spoza tej tabeli jest odrzucana,
podobnie jak plik bez kolumny wymaganej.

| Kolumna | Wymagana | Co zawiera |
| --- | --- | --- |
| `sku` | tak | SKU produktu albo wariantu; opinia należy wtedy do produktu, którego jest to wariant. Wielkość liter ma znaczenie. |
| `rating` | tak | Od 1 do 5. Ułamek jest zaokrąglany, połowa w górę: 3,5 staje się 4. |
| `title` | nie | Do 120 znaków. |
| `body` | nie | Do 5000 znaków zwykłego tekstu. |
| `author_name` | nie | Publiczna nazwa, do 60 znaków i bez `@`. Pusta: opinia jest pokazywana jako *Anonimowy klient*. |
| `created_at` | tak | Kiedy opinia powstała, jako `2024-05-31` albo `2024-05-31T14:30:00Z`. Godzina bez strefy jest czytana jako UTC. Nie może być z przyszłości; sama data może być dzisiejsza w dowolnej strefie czasowej. |
| `language` | tak | Język kanału sprzedaży, na przykład `pl-PL`. Wystarczy `pl`. |
| `channel` | tak | **Kod** kanału sprzedaży. |
| `status` | nie | `approved` (także gdy puste), `pending` albo `rejected`. |
| `verified_at_source` | nie | `true` albo `false` (także gdy puste). Najpierw przeczytaj [ostrzeżenie](#verified-at-source). |
| `source` | tak | Skąd pochodzi opinia, na przykład `magento2`: do 64 małych liter, cyfr, łączników i podkreśleń. |
| `external_id` | tak | Identyfikator opinii w tamtym systemie, do 128 znaków. |
| `reply` | nie | Odpowiedź sklepu, do 2000 znaków. |
| `reply_at` | nie | Kiedy sklep odpowiedział. Puste: data opinii. |

Zaimportowana opinia zachowuje swoją datę i nie ma konta klienta. Jest pokazywana z oznaczeniem
*Zweryfikowany zakup (poprzedni sklep)* albo *Zaimportowana, niezweryfikowana* i nigdy nie jest
porównywana z zamówieniami tego sklepu. Opinia oczekująca czeka na decyzję jak każda inna, ale bez
powiadomienia. Odrzucona dostaje powód *Inny powód* i notatkę wewnętrzną, że odrzucono ją w systemie
źródłowym.

Opinia o statusie `approved` jest widoczna w sklepie od razu po zastosowaniu pliku. **Nie** przechodzi
kontroli linków i *Słów wstrzymujących opinię*, której podlegają opinie klientów. Jeśli nikt nie przejrzał opinii
z pliku, ustaw ich `status` na `pending` i zdecyduj o nich na ekranie **Opinie**.

### Weryfikacja w poprzednim sklepie {#verified-at-source}

:::warning

`true` w kolumnie `verified_at_source` to **Twoje oświadczenie**, że poprzedni sklep sprawdził, że ten
klient kupił ten produkt. Kupujący widzą je jako *Zweryfikowany zakup (poprzedni sklep)*. Wpisz je
tylko wtedy, gdy masz dowód takiego sprawdzenia, na przykład oznaczenie w systemie źródłowym albo
zamówienie, z którym powiązano opinię, i zachowaj ten dowód. Jeśli go nie masz, zostaw kolumnę pustą.
Nazywanie opinii zweryfikowanymi bez ich sprawdzenia jest praktyką wprowadzającą w błąd.

:::

## Sprawdzenie i zastosowanie pliku {#checking-and-applying}

1. Wybierz plik. Jest tylko sprawdzany; nic nie zostaje zapisane.
2. Przeczytaj raport. Mówi, ile opinii jest nowych, ile zaimportowano wcześniej i ile wierszy
   odrzucono, oraz wymienia odrzucone wiersze z numerami i powodami. Nagłówek to wiersz 1. Opinia z
   podziałem wierszy w tekście nadal jest jednym wierszem, więc w edytorze tekstu numery mogą być inne.
3. Wybierz **Zastosuj**. Nowe opinie zostają zapisane, a średnie ich produktów policzone od nowa.
   Odrzucone wiersze są pomijane i nie zatrzymują pozostałych.

Popraw odrzucone wiersze i wyślij cały plik ponownie. Opinia z tym samym `source` i `external_id`
**nigdy nie jest importowana dwa razy**, więc zostaną dodane tylko poprawione. Oznacza to też, że import
nie zmienia opinii, która już tu jest. Aby zaimportować ją od nowa, najpierw usuń ją na ekranie
**Opinie**.

Duży plik jest zapisywany partiami po 500 wierszy. Jeśli import się przerwie, zapisane już partie
zostają; wyślij ten sam plik ponownie, aby dodać resztę. Importu nie można cofnąć w całości, więc
najpierw sprawdź próbkę pliku.

Dziennik audytu zapisuje każdą partię z liczbą opinii zaimportowanych, powtórzonych, zweryfikowanych i
niezweryfikowanych, nigdy treści opinii.

## Eksport {#exporting}

Eksport ma te same kolumny i zawiera każdą opinię, którą administrator może przeczytać, w każdym
statusie. Opinia napisana w tym sklepie ma `source` równe `endora`, a jej identyfikator to
`external_id`. Zaimportowana do innej instancji staje się tam opinią zaimportowaną; wysłana z powrotem
do tej niczego nie zmienia. `verified_at_source` ma wartość `true` dla każdej opinii ze zweryfikowanym
zakupem, tutaj albo w poprzednim sklepie. Wyeksportowany plik zawiera publiczne nazwy i teksty opinii
klientów, więc traktuj go jak dane osobowe.

## Z Magento 2 {#magento-2}

| Magento 2 | Kolumna | Uwagi |
| --- | --- | --- |
| `review.review_id` | `external_id` | Z `magento2` jako `source` |
| `review.created_at` | `created_at` | Zapisana w UTC |
| `review.entity_pk_value` → `catalog_product_entity.sku` | `sku` | Tylko opinie, których `review_entity.entity_code` to `product` |
| `review.status_id` | `status` | 1 to `approved`, 2 to `pending`, 3 to `rejected` |
| `review_detail.title` | `title` | |
| `review_detail.detail` | `body` | |
| `review_detail.nickname` | `author_name` | Klienci czasem wpisują tu adres e-mail; taki wiersz jest odrzucany |
| `review_detail.store_id` | `channel`, `language` | Sam decydujesz, który kanał sprzedaży odpowiada widokowi sklepu; jego język to `general/locale/code` w `core_config_data` |
| `rating_option_vote.value` | `rating` | Opinia może oceniać kilka rzeczy; brana jest średnia jej głosów |
| `review_store` | — | Opinia widoczna w kilku widokach sklepu jest importowana raz. Aby pokazać ją w kilku kanałach, użyj ustawienia *Pokazywane opinie z* |
| — | `verified_at_source` | Magento nie ma takiego oznaczenia; zostaw `false` |

To zapytanie (MySQL 8) zwraca kolumny dla jednego widoku sklepu. Uruchom je raz dla każdego widoku, za
każdym razem z jego identyfikatorem, językiem i kodem kanału, a wynik zapisz jako CSV:

```sql
SELECT p.sku,
       ROUND(AVG(v.value)) AS rating,
       d.title, d.detail AS body, d.nickname AS author_name,
       DATE_FORMAT(r.created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at,
       'pl-PL' AS language, 'your-channel-code' AS channel,
       CASE r.status_id WHEN 1 THEN 'approved' WHEN 2 THEN 'pending' ELSE 'rejected' END AS status,
       'false' AS verified_at_source, 'magento2' AS source, r.review_id AS external_id,
       '' AS reply, '' AS reply_at
FROM review r
JOIN review_entity e ON e.entity_id = r.entity_id AND e.entity_code = 'product'
JOIN review_detail d ON d.review_id = r.review_id
JOIN catalog_product_entity p ON p.entity_id = r.entity_pk_value
LEFT JOIN rating_option_vote v ON v.review_id = r.review_id
WHERE d.store_id = 1
GROUP BY r.review_id, p.sku, d.title, d.detail, d.nickname, r.created_at, r.status_id;
```

Opinia Magento bez oceny nie ma wiersza w `rating_option_vote`, więc jej `rating` jest pusty, a wiersz
zostaje odrzucony.

## Z innych systemów {#other-systems}

Wypełnij te same kolumny danymi z eksportu danego systemu. Poniższe nazwy mogą się różnić między
wersjami, więc porównaj je ze swoimi danymi.

| Kolumna | Shopware 6 (`product_review`) | WooCommerce (komentarze typu `review`) | Trustpilot (opinie o produktach) |
| --- | --- | --- | --- |
| `external_id` | `id`, jako tekst szesnastkowy | `comment_ID` | Identyfikator opinii |
| `sku` | `product_number` produktu | `_sku` produktu | SKU wysłane z zaproszeniem |
| `rating` | `points` | `rating` w metadanych komentarza | Liczba gwiazdek |
| `title` | `title` | brak | brak |
| `body` | `content` | `comment_content` | Tekst opinii |
| `author_name` | `external_user` | `comment_author` | Wyświetlana nazwa konsumenta |
| `created_at` | `created_at` | `comment_date_gmt` | Data opinii |
| `status` | `status`: 1 to `approved`, 0 to `pending` | `comment_approved`: 1 to `approved`, 0 to `pending`; pomiń spam i kosz | `approved` dla opublikowanych opinii |
| `reply` | `comment` | Odpowiedź sklepu jest osobnym komentarzem | Odpowiedź firmy |

Zanim zaimportujesz opinie z serwisu opinii, sprawdź, czy umowa z nim pozwala pokazywać je we własnym
sklepie.
