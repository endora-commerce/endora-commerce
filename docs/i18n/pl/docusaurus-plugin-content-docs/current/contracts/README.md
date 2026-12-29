---
sidebar_position: 1
title: Kontrakty API
---

# Kontrakty API

Platforma udostępnia jedno, udokumentowane API HTTP, projektowane zgodnie z podejściem API-first. API jest opisane w dwóch uzupełniających się miejscach:

1. **Dokument OpenAPI na żywo** pod `GET /api/v1/_openapi.json`
   (interaktywna dokumentacja pod `GET /api/v1/_docs`). To **źródło prawdy** o działającym
   API: wymienia każdą trasę działającego serwera, z parametrami i treścią żądania wziętymi ze
   schematów Zod, którymi trasa sprawdza żądanie.
2. **Opisy kontraktów dla poszczególnych domen**, wymienione w sekcji
   [Opisy kontraktów](#opisy-kontraktów) poniżej — opisują zwykłym językiem *zamierzone* działanie
   każdego obszaru API (kody statusu, struktura błędów, ograniczenia cyklu życia) i powstały przed
   implementacją. Pozostają wiążącym źródłem dla kwestii, których nie widać w działającym API:
   katalogu kodów błędów, kontraktów idempotencji, gwarancji dotyczących wpisów audytu i
   niezmienników cyklu życia.

## OpenAPI na żywo

Opis API jest dostępny dla administratorów, których rola administracyjna ma uprawnienie
`platform.api_description.read` (*Odczyt opisu API*), oraz dla kluczy API wydanych z zakresem
`platform.api_description.read`. Każdy inny dostaje `401 UNAUTHORIZED` (brak sesji
administratora i klucza API) albo `403 FORBIDDEN` (administrator lub klucz bez tego kodu).
Administrator platformy nadaje uprawnienie na ekranie **Role**; klucz z tym zakresem może wydać
tylko administrator, który sam je ma.

- **W panelu administracyjnym** — **Platforma → Opis API** (albo ⌘K / CTRL+K, *Opis API*) pokazuje
  tytuł, wersję i liczbę endpointów dokumentu, pozwala pobrać go jako JSON i otwiera w nowej karcie
  interaktywną dokumentację (`GET /api/v1/_docs`, Swagger UI). Dokumentację serwuje samo API i
  korzysta ona z Twojej sesji administratora.
- **Z integracji** — wyślij klucz jako token bearer:

```bash
# W katalogu głównym instancji:
pnpm run dev:services && pnpm run dev
# W klonie repozytorium Endora Commerce: pnpm run dev:infra && pnpm --filter backend run dev
# in another shell, with a key issued with the platform.api_description.read scope:
curl -H "Authorization: Bearer sk_live_…" http://localhost:3001/api/v1/_openapi.json | jq .info
```

Strona dokumentacji wczytuje Swagger UI z jsDelivr w dokładnie przypiętej wersji
`swagger-ui-dist`, z sumą kontrolną Subresource Integrity dla obu plików.

### Co dokument mówi o trasie

| Część | W dokumencie |
| --- | --- |
| Adres i metoda | Każda trasa działającego serwera |
| Parametry ścieżki | Każda trasa |
| Parametry zapytania i treść żądania | Tam, gdzie trasa sprawdza je schematem: z typami, ograniczeniami i informacją, które są wymagane |
| Wartości domyślne i przykłady | Nigdy, bo wartość domyślna może pochodzić ze środowiska serwera; pole, które ją ma, jest opcjonalne |
| Nagłówki i odpowiedzi | Nieopisane, poza odmową zamkniętego kanału sprzedaży; co API odpowiada, mówią [opisy kontraktów](#opisy-kontraktów) i strony integracji |

Trasa oznaczona `x-request-described: false` **może przyjmować więcej, niż wymienia dokument**, na
przykład parametr, który serwer czyta bez schematu. Brak parametru przy takiej trasie nie znaczy, że
on nie istnieje. Każda trasa [API partnerskiego](../integrations/api-access.md) jest opisana i nie ma
tego oznaczenia.

### Jak opisać trasę swojego modułu

Trasa pojawia się w dokumencie sama. To, co przyjmuje, jest brane ze `schema`, którym waliduje
Fastify. Gdy handler sam parsuje żądanie, podaj ten sam schemat w `config` trasy; dokument go
publikuje, a nic nie jest nim walidowane:

```ts
app.get('/api/v1/admin/tickets', { config: { request: { query: ticketListQuerySchema } } }, async (request) => {
  const query = ticketListQuerySchema.parse(request.query);
  // …
});
```

`config: { request: {} }` mówi, że trasa nie przyjmuje niczego poza ścieżką. W tym repozytorium
`check:route-requests` pilnuje, żeby podany schemat był tym, którym parsuje handler. Jeśli chcesz
podać własny pełny opis, wywołaj `openApiRegistry.registerPath({...})`.

## Opisy kontraktów

| Domena | Opis kontraktu |
| --- | --- |
| Catalog | [`catalog.contract.md`](https://github.com/) |
| Quote Requests | [`quote_requests.contract.md`](https://github.com/) |
| Orders | [`orders.contract.md`](https://github.com/) |
| Organizations | [`organizations.contract.md`](https://github.com/) |
| Credit Limits | [`credit_limits.contract.md`](https://github.com/) |

Opisy kontraktów wyjaśniają *dlaczego* — co oznacza błąd, jak wyglądają statusy i przejścia, co
uznaje się za zmianę niezgodną wstecz. Korzystaj z nich, gdy chcesz zrozumieć reguły danego obszaru
API; z OpenAPI na żywo — gdy potrzebujesz dokładnej postaci żądań, które przyjmuje obecny build.

## Struktura błędu

Każda odpowiedź spoza zakresu 2xx ma tę samą postać:

```json
{
  "error": {
    "code": "API_KEY_OUT_OF_SCOPE",
    "message": "Human-readable explanation.",
    "details": [{ "path": "scopes[0]", "issue": "must be a known scope" }],
    "requestId": "req_abc123…"
  }
}
```

Wartości `code` pochodzą z centralnego katalogu w `packages/contracts/src/errors.ts`. `requestId`
odpowiada nagłówkowi odpowiedzi `X-Request-Id` — podawaj go w zgłoszeniach do wsparcia, aby można było
odnaleźć wpisy w logach serwera.

## Paginacja

Wszystkie endpointy zwracające listy korzystają z paginacji kursorowej:

```http
GET /api/v1/orders?limit=50&cursor=eyJpZCI6IjAwMC...
```

Postać odpowiedzi:

```json
{
  "data": [...],
  "pagination": { "limit": 50, "nextCursor": "...", "hasMore": true }
}
```

Schematy znajdują się w `packages/contracts/src/pagination.ts`.
