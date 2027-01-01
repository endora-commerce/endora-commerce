---
title: Storefront process supervisor
sidebar_label: Storefront supervisor
description: How the storefront image restarts a server that is alive but no longer answering, and the variables that tune it.
---

# Storefront process supervisor

The storefront image does not run the Next.js server directly. Its command is a small supervising
process, `storefront/scripts/supervise.mjs`, which starts the server as its child and watches it.
This page explains why, what it does, and how to tune or switch it off.

## Why it exists

Docker's `restart: unless-stopped` restarts a container whose main process has **exited**. It
does nothing for a container that is only `unhealthy`. A storefront whose process is alive but no
longer answering — its event loop blocked, or every request stuck — is marked `unhealthy` and
stays down until somebody notices.

The server cannot watch itself: a timer in a blocked process never fires, and a process that is
PID 1 of its container cannot kill itself with `SIGKILL`. A separate parent process has its own
event loop and can always kill a child.

## What it does

1. Empties `.next/cache/fetch-cache` beside `server.js`, the backend's answers stored by an earlier start
   ([why](#what-a-restart-keeps)), then starts `storefront/server.js` as a child process. The
   server's output goes to the container log as before.
2. After the start grace, sends an HTTP `GET` to the probe address at a fixed interval, one probe
   at a time.
3. Treats **any HTTP response** as an answer, whatever its status. A `503` because the backend is
   down, or a `500` from a defect, means the process is alive, and a restart would fix neither.
   Only a refused connection, a reset, or no response within the timeout counts as a failure.
4. After the configured number of **consecutive** failures, sends `SIGTERM` to the server, then
   `SIGKILL` if it is still running after the kill grace, and exits with code `1`. The restart
   policy then starts the same container again, with the files it had.
5. Forwards `SIGTERM`, `SIGINT` and `SIGHUP` to the server and exits with the server's own exit
   code, so `docker stop` behaves as before. A server that does not stop within the kill grace is
   killed. No probe runs during a shutdown.

Every decision is logged as one line starting with `storefront-supervisor:`, for example:

```text
storefront-supervisor: probe failed (3/3): no answer within 5000 ms
storefront-supervisor: the server did not answer 3 consecutive probes of http://127.0.0.1:3000/robots.txt; sending SIGTERM
storefront-supervisor: the server was ended by SIGKILL after it stopped answering; exiting with 1
```

Successful probes are not logged, except for the first one and the first one after a failure.

## Configuration

Every variable is optional; the defaults need no configuration. Set them in the `environment`
block of the `storefront` service. A value the supervisor cannot read stops the container at
start with a message that names the variable — it is never guessed.

| Variable | Default | Meaning |
| --- | --- | --- |
| `STOREFRONT_SUPERVISOR_PROBE` | `on` | `off` (or `false`, `0`, `no`) switches the probe off. The supervisor still forwards signals and the exit code. |
| `STOREFRONT_SUPERVISOR_PROBE_URL` | `http://127.0.0.1:${PORT}/robots.txt` | The address probed. Must be an absolute `http` or `https` URL. |
| `STOREFRONT_SUPERVISOR_INTERVAL_SECONDS` | `10` | Pause between the end of one probe and the start of the next. |
| `STOREFRONT_SUPERVISOR_TIMEOUT_SECONDS` | `5` | How long one probe waits for a response. |
| `STOREFRONT_SUPERVISOR_FAILURES` | `3` | Consecutive failures that end the server. Any answer resets the count. |
| `STOREFRONT_SUPERVISOR_START_GRACE_SECONDS` | `30` | Failures in this window after start are not counted. The window also ends at the first answer. |
| `STOREFRONT_SUPERVISOR_KILL_GRACE_SECONDS` | `5` | How long after `SIGTERM` the server is killed with `SIGKILL`. Keep it below Docker's stop timeout (10 seconds by default). |

Fractional seconds are accepted. `PORT` is the same variable the server listens on.

### Why `/robots.txt`

It is a route every storefront serves and it is rendered per request, so it exercises the running
server. Its only backend read is bounded by a timeout and cached, so a slow backend does not look
like a hung storefront. The compose healthcheck still asks `/` and is what `docker ps` reports as
the health state; the supervisor does not read it.

If your storefront no longer serves `/robots.txt`, or binds a specific interface through
`HOSTNAME`, set `STOREFRONT_SUPERVISOR_PROBE_URL` to an address the server answers inside the
container.

### How long recovery takes

With the defaults, a server that stops answering is ended within about
`FAILURES × (INTERVAL + TIMEOUT) + KILL_GRACE` = 3 × (10 + 5) + 5 = **50 seconds**, plus the time
the container takes to start again.

## What a restart keeps {#what-a-restart-keeps}

The storefront keeps the backend's answers in `.next/cache/fetch-cache` beside its `server.js`. In the image that is
`storefront/.next/cache/fetch-cache`; `pnpm run start` runs the server from
`.next/standalone/<storefront directory>/`, so there the folder is
`.next/standalone/<storefront directory>/.next/cache/fetch-cache`. When you change a product, a
price or a page, the backend tells the storefront which answers are out of date, and the storefront
remembers that in memory only. A storefront that restarts over the same folder therefore forgets it,
and a page nobody has opened since the change may show the state from before it.

This lasts until the stored answer's own lifetime ends: at most 5 minutes for almost everything and
10 minutes for the list of languages. The first visit after that can still get the old state; the
next one gets the new. Prices and other content for a signed-in buyer are not kept, so they are not
affected.

**Under the supervisor there is nothing to do**, from release 0.117.0 on. A storefront of your own has the
supervisor it was created with, and an earlier one does not do this: take over `scripts/supervise.mjs` and build the
image again. The supervisor empties the folder each time it starts, before the
server runs. If it cannot, it logs `could not empty` with the folder and the reason, and starts the
server all the same.

**Without the supervisor**, with `pnpm run start` on a server without containers, stop the storefront
and empty the folder yourself before you start it, in the storefront's own directory.
`pnpm run build` replaces `.next/standalone`, this folder included, so a start right after a build needs it only
when the old storefront was still running.

```bash
rm -rf .next/standalone/*/.next/cache/fetch-cache
```

Each storefront process needs a folder of its own. Do not put the server's `.next/cache` on a volume that several
storefront containers share: one that starts would remove the answers of the others. The shipped
compose examples put it on no volume.

## When the backend is slow or fails

The supervisor watches the storefront's own process. What a visitor sees when the *backend* is the
problem is decided page by page:

| State of the backend | Answer |
| --- | --- |
| It cannot be reached | `503` with `Retry-After`, and an outage page |
| It does not answer the page's main read in time, or answers it with an error | `500` marked `noindex`, and a page that says so and offers a retry |
| It does not answer an optional part in time (stock, related products) | The page without that part |
| It answers that the page does not exist | `404` |

A page waits 10 seconds for one read and 20 seconds for all its reads together. Neither is
configurable. Writes, such as placing an order, have no limit: a write that was given up on might
still succeed. For a file attached to a return the limit covers the wait for the download to
begin, not the download. The PDF of a product comparison is made on request and may take 30
seconds to begin.

The page with the retry is drawn by JavaScript. Without JavaScript the `500` document is empty.

## Run it with an init

Without an init process the supervisor is PID 1 of the container. It handles the signals it
forwards, so `docker stop` works. What it does not do is reap processes the server leaves behind,
which an init does. The shipped compose examples therefore set `init: true` on the storefront
service. For a container started by hand, use `docker run --init`.

## Backend and admin

The backend image runs the same supervisor, with its own address, variables and a longer stop
timeout for the queue consumers to drain — see
[Backend process supervisor](./backend-supervisor.md). The admin image is static files served by
nginx, whose master process restarts its own workers; it needs no supervisor.
