---
title: Ogłoszenia dla pracowników
description: Ogłoszenia pisane w panelu administracyjnym do wszystkich pracowników lub do wybranych ról, dostarczane do dzwonka powiadomień, z opcjonalnym potwierdzeniem zapoznania się i raportem przeczytania
---

# Ogłoszenia dla pracowników (`staff_announcements`)

Moduł Ogłoszenia dla pracowników pozwala administratorowi napisać ogłoszenie w
panelu administracyjnym i wysłać je do wszystkich pracowników lub do wybranych
ról. Każdy odbiorca znajduje je w dzwonku powiadomień i w sekcji *Moje
ogłoszenia*; autor może poprosić odbiorców o potwierdzenie zapoznania się i
śledzić w raporcie przeczytania, kto to zrobił, a kto nie. Moduł jest
dostarczany jako wyłączony.

## Co robi {#what-it-does}

**Ogłoszenie** ma tytuł (do 200 znaków), treść (do 20 000 znaków), swoich
**odbiorców** i informację, czy **wymaga potwierdzenia zapoznania się**.
Najpierw jest **wersją roboczą**, którą można dowolnie zmieniać i usuwać i którą
widzą tylko osoby zarządzające ogłoszeniami. **Opublikowanie** dostarcza je
odbiorcom; od tej chwili nie można go już zmienić ani usunąć. Aby poprawić
opublikowane ogłoszenie, wycofaj je i opublikuj nowe.

**Treść to zwykły tekst z linkami.** Pusta linia zaczyna nowy akapit, a
pojedyncze przejście do nowej linii zostaje zachowane. Adres `http://` lub
`https://` staje się linkiem otwieranym w nowej karcie — z wyjątkiem adresu
zawierającego nazwę użytkownika lub hasło, który zostaje zwykłym tekstem. Nic
innego nie jest interpretowane: znaczniki i adresy innego rodzaju są pokazywane
dokładnie tak, jak je wpisano.

**Odbiorcy.** Ogłoszenie trafia albo do **wszystkich** — każdego aktywnego konta
pracownika — albo do jednej lub kilku **ról administracyjnych**, czyli do
każdego aktywnego członka którejkolwiek z nich. Edytor pokazuje, do ilu
aktywnych osób trafi dany wybór. Odbiorcy są ustalani raz, w chwili publikacji:
osoba, która dołączy do roli później, nie dostanie ogłoszenia opublikowanego
wcześniej, a osoba, która ją opuści, zachowa te, które już dostała. Odbiorca nie
potrzebuje żadnego uprawnienia, aby przeczytać skierowane do niego ogłoszenie i
potwierdzić zapoznanie się z nim.

**Dostarczenie i przeczytanie.** Po publikacji każdy odbiorca dostaje w dzwonku
powiadomień nieprzeczytany wpis *Ogłoszenie:* z tytułem. Ogłoszenie jest
**przeczytane**, gdy odbiorca je otworzy — z dzwonka albo z sekcji *Moje
ogłoszenia* — i zapisywana jest chwila pierwszego otwarcia; ponowne otwarcie
niczego nie zmienia. *Oznacz wszystkie jako przeczytane* w dzwonku **nie**
oznacza przeczytania ogłoszenia. *Moje ogłoszenia* wymieniają wszystkie
ogłoszenia skierowane do danej osoby, od najnowszego, z jej własnym stanem —
także wtedy, gdy dzwonek nie pokazuje już wpisu.

**Potwierdzenie zapoznania się.** Gdy ogłoszenie tego wymaga, pod treścią
odbiorca widzi przycisk **Potwierdzam zapoznanie się**. Jego użycie zapisuje
potwierdzenie, jeden raz; zapisuje też przeczytanie, jeśli nie zostało jeszcze
zapisane. Każde ogłoszenie ma własny przełącznik *Wymagaj potwierdzenia
zapoznania się*, który blokuje się w chwili publikacji. W nowym ogłoszeniu
przełącznik przyjmuje wartość ustawienia **Domyślnie wymagaj potwierdzenia
zapoznania się** (zob. *Ustawienia*); zmiana tego ustawienia dotyczy tylko
ogłoszeń utworzonych później.

**Raport przeczytania.** Każde opublikowane lub wycofane ogłoszenie ma raport
przeczytania, który wymienia każdego odbiorcę: imię i nazwisko, rolę w chwili
publikacji, datę przeczytania oraz — gdy wymagane jest potwierdzenie — datę
potwierdzenia zapoznania się. Nad listą są podsumowania:

| Podsumowanie | Co liczy |
| --- | --- |
| Odbiorcy | Wszystkie osoby, do których ogłoszenie dotarło. |
| Przeczytane | Odbiorców, którzy je otworzyli. |
| Potwierdzone zapoznanie się | Odbiorców, którzy potwierdzili zapoznanie się — tylko gdy jest wymagane. |
| Zaległe | Aktywnych odbiorców, którzy jeszcze go nie przeczytali albo — gdy wymagane jest potwierdzenie — jeszcze nie potwierdzili zapoznania się. |
| Konta nieaktywne | Odbiorców dezaktywowanych lub usuniętych, zanim przeczytali ogłoszenie (lub potwierdzili zapoznanie się), oraz każdy wiersz zanonimizowany przez usunięcie danych. |

Bez potwierdzenia: przeczytane + zaległe + konta nieaktywne = odbiorcy; z
potwierdzeniem: potwierdzone zapoznanie się + zaległe + konta nieaktywne =
odbiorcy. Osoba, która przeczytała ogłoszenie przed dezaktywacją, liczy się
jako przeczytane, a jej wiersz ma oznaczenie *Konto nieaktywne*. Filtr
*Zaległe* zawęża listę do osób, które wciąż mają coś do zrobienia.

**Wycofanie.** Opublikowane ogłoszenie można wycofać. Znika ono z dzwonków i list
odbiorców, bez powiadamiania ich o tym, nie można go już przeczytać ani
potwierdzić zapoznania się z nim, a próba otwarcia pokazuje, że jest
niedostępne. Raport pozostaje dostępny z oznaczeniem *Wycofane — raport
zamknięty*: podsumowania i stan każdego wiersza pozostają takie, jakie były w
chwili wycofania. Imiona i nazwiska są pokazywane w obecnym brzmieniu.

## W panelu administracyjnym {#in-the-admin-ui}

- **Ogłoszenia dla pracowników** (`/staff-announcements`) — wszystkie ogłoszenia
  z tytułem, autorem, statusem, datą publikacji, odbiorcami i postępem
  przeczytania, z filtrem według statusu. *Nowe ogłoszenie* otwiera edytor;
  wersja robocza otwiera się w edytorze, a opublikowane lub wycofane ogłoszenie —
  tylko do odczytu, z przyciskiem *Zobacz raport* i, dopóki jest opublikowane,
  *Wycofaj*.
- **Moje ogłoszenia** (`/my-announcements`) — ogłoszenia skierowane do
  zalogowanej osoby, z filtrem *Nieprzeczytane* i *Do potwierdzenia zapoznania
  się*. Widzi je każdy pracownik; nie wymagają żadnego uprawnienia.
- Paleta poleceń (⌘K / CTRL+K) oferuje *Ogłoszenia dla pracowników* i *Nowe
  ogłoszenie dla pracowników* osobom zarządzającym ogłoszeniami, a *Moje
  ogłoszenia* — wszystkim.

## Kto co widzi {#who-can-see-what}

| Kto | Co widzi |
| --- | --- |
| Odbiorca | Ogłoszenia skierowane do niego, w dzwonku i w sekcji *Moje ogłoszenia*, dopóki są opublikowane. |
| Posiadacz uprawnienia `staff_announcements:manage` | Wszystkie ogłoszenia, także wersje robocze, na ekranach zarządzania — nie stając się odbiorcą — i wszystkie raporty przeczytania. |
| Autor | Nic więcej niż inni: raport własnego ogłoszenia tylko dopóki ma uprawnienie `staff_announcements:manage`. |

Nikt inny nie może zobaczyć ani otworzyć ogłoszenia, ani potwierdzić zapoznania
się z nim. Czytanie ogłoszenia na ekranach zarządzania nigdy nie jest zapisywane
jako przeczytanie.

## Ustawienia {#settings}

| Kod | Domyślnie | Znaczenie |
| --- | --- | --- |
| `staff_announcements.enabled` | wyłączone | Czy moduł jest włączony — zmienia się to na ekranie **Moduły**. |
| `staff_announcements.acknowledgement_required_default` | wyłączone | Czy nowe ogłoszenie ma od początku włączone *Wymagaj potwierdzenia zapoznania się*. Zmienia się to w **Ustawienia → Ogłoszenia dla pracowników**; gdy moduł jest wyłączony, ustawienie jest tylko do odczytu. |

## Włączanie i wyłączanie {#switching-it-on-and-off}

Ogłoszenia dla pracowników to moduł opcjonalny, dostarczany jako **wyłączony** —
także w instancji aktualizowanej do wersji, która go zawiera. Operator włącza
go i wyłącza na ekranie **Moduły** panelu administracyjnego
(`/platform/modules`).

Moduł wymaga modułu **Powiadomienia panelu**, który zapewnia dzwonek:

- włączenie ogłoszeń jest odrzucane, gdy moduł Powiadomienia panelu jest
  wyłączony;
- gdy ogłoszenia są włączone, wyłączenie modułu Powiadomienia panelu jest
  odrzucane z komunikatem wskazującym ogłoszenia — najpierw wyłącz ogłoszenia;
- ponowne włączenie modułu Powiadomienia panelu nie włącza ogłoszeń
  automatycznie.

Gdy moduł jest wyłączony:

- z panelu administracyjnego znikają *Ogłoszenia dla pracowników*, *Moje
  ogłoszenia*, wszystkie ekrany ogłoszeń i polecenia w palecie;
- wpisy ogłoszeń znikają z każdego dzwonka;
- każdy punkt końcowy `/api/v1/admin/staff-announcements…` i
  `/api/v1/admin/my-announcements…` odpowiada `503` z kodem `MODULE_DISABLED`,
  a ustawień modułu nie można zmieniać;
- jego uprawnienia nie można już nadać roli.

Nic nie jest usuwane. Po ponownym włączeniu modułu ogłoszenia, wpisy w dzwonku
oraz każde zapisane przeczytanie i potwierdzenie zapoznania się wracają w
niezmienionym stanie.

## Uprawnienia {#permissions}

| Kod | Na co pozwala |
| --- | --- |
| `staff_announcements:manage` | Pisanie, publikowanie i wycofywanie ogłoszeń, usuwanie wersji roboczych, wgląd we wszystkie ogłoszenia i wszystkie raporty przeczytania. |

Czytanie własnych ogłoszeń i potwierdzanie zapoznania się z nimi nie wymaga
żadnego uprawnienia.

## Usuwanie danych osoby {#erasing-a-persons-records}

Nikt w panelu administracyjnym — ani odbiorca, ani autor, ani administrator —
nie może zmienić ani usunąć zapisanego przeczytania lub potwierdzenia
zapoznania się, a opublikowanego lub wycofanego ogłoszenia nie można usunąć.
Zapisy są przechowywane tak długo, jak istnieje ich ogłoszenie.

Jedynym sposobem ich usunięcia jest audytowane **usunięcie danych** jednej
osoby, które w każdym ogłoszeniu, jakie ta osoba otrzymała, usuwa:

- jej daty przeczytania i potwierdzenia zapoznania się;
- rolę zapisaną dla niej w chwili publikacji;
- jej powiązanie z ogłoszeniem — osoba nie widzi go już na swojej liście ani w
  dzwonku, a próba otwarcia pokazuje, że jest niedostępne.

Jej wiersz pozostaje w każdym raporcie, zanonimizowany jako *Były pracownik*,
bez dat, i liczy się w podsumowaniach *Odbiorcy* i *Konta nieaktywne*. Usunięcie
danych nie usuwa informacji o tym, kto napisał, opublikował lub wycofał
ogłoszenie, ani wpisów dziennika audytu platformy o przeczytaniach i
potwierdzeniach, które podlegają okresowi przechowywania tego dziennika.

**W tej wersji nie ma sposobu, aby rozpocząć usunięcie danych** — ani akcji w
panelu administracyjnym, ani polecenia. Mechanizm usuwania istnieje po to, aby
można go było później udostępnić bez przebudowy modułu.

## Audyt {#auditing}

Utworzenie ogłoszenia, zmiana wersji roboczej, publikacja, wycofanie i usunięcie
ogłoszenia, każde pierwsze przeczytanie i każde potwierdzenie zapoznania się
oraz usunięcie danych są zapisywane w dzienniku audytu.
