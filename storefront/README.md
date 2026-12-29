# The storefront

The customer-facing shop of an Endora Commerce installation: a Next.js application that renders
catalogue, product, cart, checkout and account pages on the server, from an Endora Commerce API.
It holds no data of its own. It is its own repository, deployed on its own, and it talks to the
API over HTTP and nothing else.

## Its values

They are in `.env`, beside this file. `environment-inputs.mjs` declares each one and says what it
decides.

| | | |
| --- | --- | --- |
| `NEXT_PUBLIC_API_BASE_URL` | where a **browser** calls the API | build time |
| `NEXT_PUBLIC_SITE_URL` | this storefront's own public address, the fallback for canonical links, language alternates, `og:url`, structured data and the `llms.txt` page links. Those use the channel's storefront address (its **Storefront URL** setting, else the backend's `STOREFRONT_BASE_URL`), the origin its sitemap lists, and this value only when neither is set. The sitemap and the `robots.txt` sitemap line come from the backend | build time |
| `NEXT_PUBLIC_SALES_CHANNEL_CODE` | the Sales Channel it sells on | build time |
| `BACKEND_BASE_URL` | where this storefront's **own server** calls the API — the same API, reached from this machine | run time |
| `REVALIDATE_SECRET` | the value the API holds under the same name; it is how the API asks this storefront to refresh a cached page | run time |
| `STOREFRONT_COOKIE_SECRET` | this storefront's own key for its sealed second-factor enrolment cookies, shared with nothing; `endora new storefront` generates it. Required by `next start` before a buyer can enrol a second factor; `openssl rand -hex 32` | run time |
| `PORT` | the port it is served on. Absent, 3000 | run time |
| `STOREFRONT_GENERATOR_MARKER` | `off` stops every page naming the platform: the `<meta name="generator" content="Endora Commerce">` tag and the `X-Powered-By: Endora Commerce` header, neither with a version. Absent, both are sent | build time |

Next.js writes every `NEXT_PUBLIC_*` value into the bundle when it builds, so changing one means
`pnpm run build` again, not a restart; so does `STOREFRONT_GENERATOR_MARKER`, which `next.config.js`
reads at build. The other four are read when the server starts.

Two of them have to agree with the API's own `.env`: `REVALIDATE_SECRET` is the same value on
both sides, and the API's `CORS_ALLOWED_ORIGINS` and `STOREFRONT_BASE_URL` name the address in
`NEXT_PUBLIC_SITE_URL`.

## Running it

```
pnpm install
pnpm run dev                          # the development server, rebuilding as you edit
pnpm run build && pnpm run start      # the production build, then the server that build emits
```

`dev`, `build` and `start` read `.env` and `.env.local`. **A value in `.env.local` wins over the
same one in `.env`**, and a variable that is already set in the environment wins over both. So
remove an old `.env.local` that you no longer mean to use: the running server takes its values too,
not only the build.

Both servers listen on `PORT`. The API has to be running: every page is rendered from it, and a
page whose API does not answer is an error page.

`pnpm run start` serves what `pnpm run build` produced and nothing older, so build first. The
build is a standalone one — a self-contained server under `.next/standalone/` — which is also
what `Dockerfile` puts in the image.

## Changing how it looks

`THEMING.md` is the guide: a token theme per sales channel with no rebuild, and what a fork of
this directory keeps and gives up.

## Language in the URL path (feature 167)

Every page URL names its language as its first segment (`/pl/p/wiertarka`, `/en/p/drill`).
The route tree has no `[lang]` segment: `middleware.ts` parses the prefix against the channel's
URL languages (answered by `GET /api/v1/storefront/sales-channel`), answers the 307/308 language
redirects, and rewrites the request to the unprefixed route with the language on
`x-storefront-language` (`getServerContext().locale`).

- **Never write a root-relative internal path by hand.** Use `LocalizedLink` (instead of
  `next/link`), `LocalizedAnchor` / `LocalizedForm` (plain `<a>` / `<form action>`),
  `useLocalizedPath()` in client code, and `localizedPath()` / `localeRedirect()` /
  `localePermanentRedirect()` in server code (`lib/i18n/localized-link.tsx`,
  `lib/i18n/navigation.ts`). The lint rule in `eslint.config.js` refuses a literal `href="/…"`,
  `redirect('/…')`, `router.push('/…')` or `NextResponse.redirect(new URL('/…'))` with the
  message *"Internal storefront paths go through LocalizedLink / localizedPath / localeRedirect"*.
- `usePathname()` returns the prefixed browser path; compare routes on
  `stripLocalePrefix(pathname, state)`.
- Language-neutral paths are never prefixed: `/api`, `/pwa`, `/offline`, `/q`,
  `/service-unavailable` and files (`LANGUAGE_NEUTRAL_SEGMENTS` in `app/reserved-segments.ts`).
- Indexable pages declare their alternates with `localizedAlternates(logicalPath)`.
