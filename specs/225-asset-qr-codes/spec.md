# Feature Specification: A QR code for an asset's link, with access counts

**Feature Branch**: `feat/1237-asset-qr-codes`
**Created**: 2026-12-28
**Status**: Implemented; Q1 to Q6 ruled on 2026-12-28 (*Rulings* below)
**Issue**: #1237. The Digital Product Passport (#1238) is out of scope.
**Ground**: `specs/156-asset-stable-url/` (one address across file replacements), `specs/166-asset-reference-visibility/` (which files an administrator sees).

## Background

A manufacturer prints a QR code on packaging or a leaflet and expects it to open a file for years. The library has a stable link for a file since spec 156, but no code, no count of who opened it, and the link itself is not equally durable everywhere:

| The file is kept | The link the library offers to copy | What a printed copy survives |
| --- | --- | --- |
| on this server | `<API>/assets/file/<id>` | a replaced file. Not a move to other storage under another address, nor another API host |
| in S3 or GCS | the bucket's or CDN's own address | a replaced file. Not a change of bucket, prefix or CDN |
| either, with a permalink | `<API>/assets/file/<permalink>` | a replaced file. Not a changed permalink: the old one answers "not found" |

So a printed code needs an address of its own that the platform resolves at each scan.

### What can be counted today

`GET /assets/file/…` (`packages/modules/assets_library/src/backend/routes.public.ts`) sees some requests and not others:

- **The bucket and CDN addresses never reach the platform.** Nothing there can be counted.
- **The addresses with `?v=<version>`** are what our own pages embed. They are kept by browsers for a year, and they are page views, not somebody following a link.
- **The link without `?v=`** reaches the platform each time a browser revalidates it, unless a CDN stands before the API (`assets.local.public_url_base`) and answers by itself.

A code that has its own address is always counted, because its answer is never cached.

## User Scenarios & Testing

### User Story 1 — Print a code that keeps working (Priority: P1)

An administrator opens a public file in the assets library, chooses **Make QR code**, and downloads it as SVG or PNG for a leaflet. A year later the file has been replaced twice and moved to other storage. The printed code opens the current file.

**Independent Test**: make a code, scan its address, replace the file, change the permalink and the storage, scan again.

1. **Given** a public file, **When** an administrator with *Upload and manage assets* makes a code, **Then** the panel shows the code, its address in text, and downloads for SVG and PNG.
2. **Given** a file with a code, **When** the file is replaced, renamed, moved to another folder, given or stripped of a permalink, or moved to other storage, **Then** the same address opens the current file.
3. **Given** a file with a code, **When** the image is made again, today or in five years, **Then** it holds the same address.
4. **Given** an administrator with only *Browse assets library*, **When** they open the file, **Then** they see and download an existing code and cannot make one.
5. **Given** a private file, **When** an administrator opens it, **Then** no code can be made and the panel says why.
6. **Given** a file this administrator may not see (spec 166), **When** they ask for its code or its counts by its id, **Then** the answer is the "not found" of a file that does not exist.

### User Story 2 — A code whose file is not available (Priority: P1)

A customer scans a leaflet whose file was made private or deleted.

1. **Given** a code whose file is private or deleted, **When** it is scanned, **Then** the visitor sees a plain page in the shop's language saying that the document is not available. The page names neither the file nor the reason.
2. **Given** a code that was never issued, **When** its address is opened, **Then** the answer is the same page with the same status.
3. **Given** the file is public again, or restored, **When** the code is scanned, **Then** it opens the file.
4. **Given** a file with a code, **When** an administrator makes it private or deletes it, **Then** the confirmation says that a QR code leads to it, how many times it was opened, and that the code works again if the file becomes public again.
5. **Given** the shop cannot reach the API, **When** a code is scanned, **Then** the visitor is asked to try again in a moment (`503`), and is never told that the document is not available.

### User Story 3 — See how often it was opened (Priority: P2)

1. **Given** a file with a code, **When** an administrator opens it, **Then** the panel shows the total and the last 30 days, day by day, separately for the QR code and for the direct link.
2. **Given** a file whose direct link leads to a bucket or a CDN, **When** the panel is opened, **Then** the direct link shows *not counted* with the reason, never a zero.
3. **Given** the count cannot be written, **When** a code is scanned, **Then** the file opens all the same, no slower.

### Edge Cases

- **The shop is open to signed-in customers only.** The code works: the file is public, and its library link opens without signing in too.
- **The same person scans twice.** Two openings. The panel says *openings*, not *people*. A preview made by a phone or a messenger counts as one; without looking at who asks it cannot be told apart.
- **The shop moves to another domain.** A printed code names the old one. The operator has to keep it leading to the new one. The path stays the same, so an ordinary redirect of the whole domain is enough. The panel and the documentation say so before anything is printed.
- **The channel has no storefront address.** No code can be made, because there is nothing to print; the panel says which setting is missing.
- **The channel is switched off** — its address answers whatever the shop answers there. The code itself belongs to the file, so it works on any other channel's address.
- **The file is purged after its retention.** The code is dead for good and answers as in User Story 2. It is never given to another file.
- **A file the platform only links to** (`legacy` storage, public, with a web address): a code is allowed and leads there.

## Requirements

### The address

- **FR-001**: A file MUST have at most one code: 12 random characters from an alphabet without look-alikes (about 60 bits), unique, never changed, never reused. It is made on request, not for every file.
- **FR-002**: The address MUST hold the code and nothing about the file: no id, name, permalink, storage or language.
- **FR-003**: Opening it MUST find the file by its code at that moment and answer `302`, `Cache-Control: no-store`, to the file's current public address **with its version**, which the direct count does not count (FR-012).
- **FR-004**: A code MUST have no expiry. Making the file private is how it is stopped; there is no separate switch for a code.
- **FR-005**: Private, deleted, purged and never issued MUST give one answer: `404`, `no-store`, `noindex`, the page of User Story 2. No answer tells them apart.
- **FR-005a**: Every answer of the address MUST carry the header `x-endora-asset-code`: the code when it leads to a file, `none` otherwise. Before the first download with a channel's domain the server asks that address once with `HEAD`, for at most 5 seconds and following no redirect, and tells by the header whether the shop serves codes. It MUST ask only the channel's configured address, and MUST warn without blocking the download.
- **FR-006**: The address MUST be kept out of the sitemap and of search engines, and MUST NOT be given a language prefix or a sign-in.

### The image

- **FR-007**: SVG and PNG, black on white, with the quiet zone of four modules the standard asks for and error correction **Q** (a quarter of the code may be damaged). SVG scales without loss. The PNG is about 2,000 px wide with whole pixels per module, which is 17 cm at 300 dpi.
- **FR-008**: The image MUST be drawn from the address when asked for, not stored: there is nothing to keep in step, and the same address gives the same image.
- **FR-009**: `uqr` draws it. It is already in the tree for two-factor sign-in (`packages/modules/mfa`), so nothing new is installed; `assets_library` declares it. The PNG is written from the same matrix with `node:zlib`. `sharp`, which the PWA module has, is not needed for black and white squares.

### Counting

- **FR-010**: Only a number per file, day and kind (`qr`, `direct`) is kept. No IP address, browser, cookie, referrer, language or time of day is read for it or kept.
- **FR-011**: A code is counted when it leads to a file, on `GET` only. The page of User Story 2 is not counted.
- **FR-012**: A direct opening is a `GET` of a public file's link **without** `v`, answered with the file, a redirect to it or `304`. A request for a later part of a file (`Range` not starting at 0) is not a new opening.
- **FR-013**: Counting MUST NOT delay or fail an answer. The process adds up openings in memory, bounded in number, and writes them every few seconds and when it stops, with one atomic addition so that several processes do not overwrite each other. A crash can lose those few seconds; the documentation says so.
- **FR-014**: Where the direct link does not pass through the platform, or a CDN stands before it, the panel MUST say so instead of showing a figure that looks complete.
- **FR-014a**: A day is a day of `analytics.reporting_time_zone`, as in the other daily figures of the admin panel, and of UTC without the analytics module. The panel names the time zone.
- **FR-015**: The counts stay as long as the file and go with it when it is purged.

### Access and audit

- **FR-016**: Making a code needs `assets.write`; seeing it, downloading it and its counts need `assets.read`. No new permission. Spec 166 applies to all of them.
- **FR-017**: Making a code MUST be a Command with an audit entry. An opening is not audited.

### Data

- `asset_qr_codes`: `asset_id` (key, removed with the asset), `code` (unique), `created_at`. Who made it is in the audit entry (FR-017).
- `asset_access_days`: `asset_id`, `day`, `kind`, `count`; one row per file, day and kind, removed with the asset.
- A purged file's code is not remembered: 60 random bits do not repeat.

## Out of scope

The product passport (#1238); a code for a product or a page; colours and a logo in the code; pointing a code at another file (replacing the file does that); counts per country, device or channel.

## Success Criteria

- **SC-001**: A code made today opens the current file after a replacement, a rename, a changed permalink and a change of storage.
- **SC-002**: A printed 2 cm code is read by the camera apps of an iPhone and an Android phone. *Confirmed on 2026-12-29 with a printed test sheet: every code was read by both, on Android (Samsung Galaxy S25) the 1.5 cm ones too.*
- **SC-003**: With counting on, the 95th percentile of `GET /assets/file/…` moves by less than 1 ms, and with the table locked no request waits.
- **SC-004**: The database holds nothing from which a person could be found among the openings.

## Rulings (2026-12-28)

**Q1. Whose address is in the code? The shop's own domain**, `https://<channel's shop>/q/<code>`, a route of the storefront that asks the API. It survives a move of the API, is short enough for a small print, and the "not available" page is the shop's, in its language. The operator picks the channel whose domain is printed; the code works on every channel's domain. `/q` stands outside the language prefix and is reserved against CMS pages, categories and redirect rules. Its cost: a shop with a storefront of its own, or one not yet upgraded, has no such route, hence the check of FR-005a. Rejected: an address of the API, whose host is a technical name that may change and is no channel's.

**Q2. Can it be switched off? No.** Nothing is public until somebody makes a code, and a switch would kill every code already printed. `assets_library` itself cannot be switched off.

**Q3. Is the direct count shown? Yes**, with *not counted* where the platform does not see the openings. One scan counts once: opening the file through a code is not a direct opening. `HEAD` is not counted.

**Q4. When does a day end?** By the rule the other daily figures already follow (FR-014a).

**Q5. What happens when a file with a code is made private or deleted? A warning** with the number of openings, not a refusal. It also says that the code works again if the file becomes public again.

**Q6. How long are the counts kept? As long as the file.**
