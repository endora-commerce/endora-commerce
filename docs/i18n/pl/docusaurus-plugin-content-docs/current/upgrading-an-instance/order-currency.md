---
title: Sprawdź waluty metod dostawy przed aktualizacją
description: Przed aktualizacją sprawdź aktywne metody dostawy dla waluty zamówienia w każdym kanale sprzedaży.
---

# Sprawdź waluty metod dostawy przed aktualizacją

Waluta zamówienia pochodzi teraz z pozycji koszyka, a nie z wybranej metody
dostawy. Koszyk z pozycjami w różnych walutach i metoda w innej walucie są
odrzucane odpowiedzią `409 ORDER_CURRENCY_MISMATCH` przed obliczeniem sum
i rezerwacją zapasów. **Kanał bez aktywnej metody dostawy w walucie domyślnej
nie będzie przyjmować zamówień w tej walucie po aktualizacji.** Przed wdrożeniem
znajdź takie aktywne kanały poniższym zapytaniem tylko do odczytu:

```sql
SELECT sc.code, sc.default_currency
FROM sales_channels AS sc
WHERE sc.active = true
  AND NOT EXISTS (
    SELECT 1 FROM delivery_methods AS dm
    WHERE dm.status = 'active'
      AND dm.currency = sc.default_currency
      AND (
        NOT EXISTS (
          SELECT 1 FROM sales_channel_delivery_methods AS assignments
          WHERE assignments.delivery_method_id = dm.id
        )
        OR EXISTS (
          SELECT 1 FROM sales_channel_delivery_methods AS assignment
          WHERE assignment.delivery_method_id = dm.id
            AND assignment.sales_channel_id = sc.id
        )
      )
  );
```

Dla każdego zwróconego kanału skonfiguruj aktywną metodę w jego walucie
domyślnej i udostępnij ją w tym kanale. Metoda bez przypisania do kanałów jest
dostępna we wszystkich kanałach. Sprawdź oddzielnie inne waluty używane przez
historyczne uzgodnione ceny i koszyki utworzone z ofert; zapytanie sprawdza
tylko walutę **domyślną**. Zgodność waluty, aktywny status i przypisanie do
kanału nie gwarantują dostępności: moduł metod dostawy musi być włączony,
a lista dozwolonych metod organizacji i kwalifikacja adaptera dostawy
mogą ją dodatkowo ograniczyć.
