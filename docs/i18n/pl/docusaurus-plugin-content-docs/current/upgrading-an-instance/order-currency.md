---
title: Sprawdź waluty metod dostawy przed aktualizacją
description: Przed aktualizacją sprawdź aktywne metody dostawy dla waluty domyślnej każdego kanału sprzedaży.
---

# Sprawdź waluty metod dostawy przed aktualizacją

Walutą zamówienia jest `defaultCurrency` kanału sprzedaży, niezależnie od walut
zapisanych pozycji koszyka, ofert i metod dostawy. **Kanał bez aktywnej metody
dostawy w tej walucie nie będzie przyjmować zamówień po aktualizacji.** Przed
wdrożeniem znajdź takie aktywne kanały poniższym zapytaniem tylko do odczytu:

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

Dla każdego zwróconego kanału skonfiguruj aktywną metodę w jego `defaultCurrency`
i udostępnij ją w tym kanale. Metoda bez przypisania do kanałów jest oferowana
we wszystkich kanałach. Zapytanie sprawdza wyłącznie walutę, aktywny status i
przypisania do kanałów: moduł metod dostawy i adapter muszą być dostępne, a
ograniczenia organizacji i warunki adaptera mogą nadal ukryć metodę przed
kupującym.

Kasa wyświetla metody w walucie kanału. Podgląd odrzuca niezgodną metodę
dostawy lub pozycje koszyka o niezgodnej walucie potwierdzonej przez mechanizm
wyceny, zwracając `409 ORDER_CURRENCY_MISMATCH`. Złożenie zamówienia sprawdza
też bezpośrednio przesłane identyfikatory metod i pozycje przed zapisami
finansowymi i rezerwacją zapasów. Nieaktualna cena pozycji nie powoduje zapisu
ponownej wyceny ani odmowy z powodu zmiany ceny w podglądzie: przy składaniu
zamówienia system zwraca `CART_PRICE_CHANGED`, po wycofaniu transakcji odświeża
ceny i kupujący może ponowić próbę. Waluty nie są przeliczane automatycznie.
Zmiana waluty kanału pozostawia istniejące otwarte oferty w ich pierwotnej
walucie; ofert niezgodnych z bieżącą walutą kanału nie można zamówić. Przejrzyj
otwarte oferty przed zmianą waluty i w razie potrzeby uzgodnij nowe w bieżącej
walucie.
