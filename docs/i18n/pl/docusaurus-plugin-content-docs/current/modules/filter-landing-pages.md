---
title: Strony docelowe filtrów
description: Wybrane kombinacje filtrów kategorii, każda podawana jako osobna strona dla kanału sprzedaży i języka
---

# Strony docelowe filtrów (`filter_landing_pages`)

Strona docelowa filtrów to wybrana kombinacja filtrów kategorii — na przykład *Wiertarki* zawężone
do marki *Bosch* — podawana pod własnym adresem, z własnym tytułem, opisem, nagłówkiem i treścią, w
jednym kanale sprzedaży i w każdym z jego języków.

Zapisu ani usunięcia strony docelowej nie można cofnąć. Każdy zapis i każde usunięcie trafia do
dziennika audytu, który zawiera rozmiar i skrót treści, a nie samą treść.

## Zmienione adresy i przekierowania URL

Adres strony docelowej składa się z klucza URL jej kategorii i własnego klucza URL strony, więc
zmienia się, gdy zmieni się którykolwiek z nich. Gdy moduł Przekierowania URL jest włączony, stary
adres przekierowuje wtedy na stałe (`308`) na nowy, jednym przekierowaniem, w tym samym języku —
także po kilku zmianach i dla każdej strony docelowej kategorii, której klucz się zmienił.
Przekierowanie działa tylko wtedy, gdy stary adres nie jest używany, więc strona, która później
przejmie ten adres, jest pod nim wyświetlana. Przekierowania URL uwzględniają zmianę w ciągu kilku
sekund, a najpóźniej w ciągu 15 minut.

Zmiana zapisana przy wyłączonym module Przekierowania URL nie tworzy przekierowania; nie powstaje ono
też z adresów usuniętej strony docelowej ani usuniętej wersji językowej: zwracają one błąd 404 (nie
znaleziono). Aby skierować ich odwiedzających gdzie indziej, dodaj regułę w module Przekierowania URL.

Strona docelowa, która nie jest wyświetlana — nieaktywna, z wartością filtra, która już nie istnieje,
albo w kategorii niedostępnej dla odwiedzających — nie jest zgłaszana do Przekierowań URL jako używana strona. Działa wtedy
reguła, którą operator utworzył dla jej adresu, np. kierująca odwiedzających do kategorii. Jej stare
adresy zachowują przekierowania, które znów prowadzą na stronę, gdy ta zacznie być wyświetlana.

Reguła przekierowania może też wskazywać stronę docelową: w pliku reguł `target_type`
`filter_landing_page` i `target` `<kod kanału sprzedaży>/<kod strony docelowej>`.

Gdy zapis nadałby stronie docelowej adres, pod którym zaczyna się reguła Przekierowań URL —
utworzona ręcznie albo automatycznie — edytor wymienia każdy taki adres i mówi, co robi tam reguła:
reguła, która przekierowuje zawsze, nie wpuści odwiedzających na stronę, a reguła, która
przekierowuje tylko, gdy strona nie zostanie znaleziona, ustąpi jej miejsca. Strona zostaje zapisana
dopiero po potwierdzeniu; po anulowaniu nic nie jest zapisywane. O adres, który strona już miała,
edytor nie pyta ponownie. Gdy moduł Przekierowania URL jest wyłączony, takie pytanie się nie pojawia.

Ta strona rośnie razem z funkcją; sekcje o sklepie, mapie witryny i pliku dojdą wraz z kolejnymi
częściami.
