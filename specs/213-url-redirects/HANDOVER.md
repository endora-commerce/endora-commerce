# Handover — SEO migration series (specs 213–218), 2026-12-18

Written by the session that built the series' specs and first implementation PRs. That session closes
at 09:00 CET on 2026-12-18. The next session takes over from this note, from `tasks.md` in each spec
directory, and from the reviewer session (`endora-commerce-architecture`), which carries owner questions
and decides merges.

State as of 2026-12-18 ~07:00 CET. Re-check every head with
`git ls-remote origin '<branch>'` before acting on it.

## Standing rules (from the owner, via the reviewer)

- Never merge; the reviewer or the watcher merges. Do not push to an approved head.
- No rebase, no force-push. If a PR goes DIRTY, merge `origin/master` (or the integration branch)
  into it. § Recent Changes in `AGENTS.md` keeps the newest three, newest first, with a trailing newline.
- Every commit is `git commit -s`, authored as the owner. No AI trailers in commits or PR bodies. Ask the
  reviewer to strip the footer the proxy appends to PR and issue bodies.
- Branches are named `feat/<topic>`, cut from `origin/master` or the integration branch.
- Spec/plan/tasks go first, then implementation PRs with TDD tests.
- Before each PR: build, typecheck, lint, targeted tests, `pnpm --filter '!backend' run test` for
  touched packages, regenerated artefacts, docs in EN and PL, a changeset.
- Owner questions go as one batch per issue, each with a recommendation. Do not implement anything
  that depends on an unanswered question.
- File issues unassigned; assign `mzabielski` only when work starts.

## Open PRs and branches

**No PR of this series is open right now.** Everything up to #2721 is merged. The only work in flight
is PR-2a (below), which has not been pushed yet.

| PR | Branch → base | Head | State |
| --- | --- | --- | --- |
| #2676, #2679, #2685, #2677, #2696, #2697 | specs 213, 214, 216, 215, 217, 218 → master | — | merged |
| #2714 | 215 amendment (withdrawal-link landing page) → master | 137cb1ff57 | merged |
| #2709, #2710 | fixes for #2687 and #2688 → master | 82f69b9d59, 0600883745 | merged (216's release gate for PR-3 and PR-4b is now met on the bug side; re-run T051) |
| #2712, #2706, #2721 | 213 OD-1 spec, PR-1 module core, review follow-up tasks → integration/213-url-redirects | — | merged |
| #2719 | 214 PR-1 → integration/214-category-url-keys | 9179fa7abd | merged |
| **PR-2a (not pushed yet)** | `feat/213-pr2-compiler-map` → integration/213-url-redirects | local worktree `/home/user/wt-213-pr2` | in progress; see 213 below |

## Integration branches and release gates

| Branch | Head | Gate before the merge request to `master` |
| --- | --- | --- |
| `integration/213-url-redirects` | 64975407d3 | PR-4 (sitemap filter) merges no later than PR-3 (FR-038 invariant). T139 (`build:packages`, `test:unit:fast` and full lint on the integration head, again after each rebase), then T114 final checks. Run `backend-suite.yml` by `workflow_dispatch` on the branch before the MR (D-198). One MR after PR-9 (and PR-10, OD-1 undo). **Order with 214** (coordinator ruling, 2026-12-18): (1) this MR into `master` without T041b (the category address source); (2) 214's integration MR; (3) T041b together with 214's T061 in the MR right after 214's. No release is cut until all three are on `master` (tasks.md *Release gate*). |
| `integration/214-category-url-keys` | 7b569cc8a7 | PR-1 and PR-2 ship in the same release. The MR needs PR-4 (categories file; plan § *Release gate* part 3) and the release-gate test T061. T061 needs 213 on master and issue #2682 (`rulesAtSources`); it ships with 213's T041b (the `category` address source) in the MR right after this one, and no release is cut until 213's MR, this MR and that MR are all on `master` (coordinator ruling, 2026-12-18; 213 tasks.md *Release gate*). PR-5 needs 213's integration MR on master. |
| `integration/217-sitemap-index` | **not created** | T000 creates it from `origin/master`. No release may contain part of the series (review S9, research R-19). PR-4 needs PR-1 and PR-3. |
| `integration/218-filter-landing-pages` | **not created** | T000 creates it. PR-1–4, PR-8 and PR-9 go to integration. PR-5 (sitemap source, needs 217's PR-1 and PR-2), PR-6 (redirects, needs 213 PR-2, PR-7 and #2682) and PR-7 (import/export) go to `master` after the core. PR-4 needs spec 214 merged. |

## Per feature

### 213 — URL redirects (#2666, assigned)

- Done: spec, plan and tasks; OD-1 amendment; PR-1 (module core, rules API, admin skeleton); review
  follow-up tasks T130–T139. 32 tasks done, 120 open.
- **PR-2a, in progress** (worktree `/home/user/wt-213-pr2`, branch `feat/213-pr2-compiler-map`, based on
  integration 64975407d3). The scope is graph-check only: T130–T133 (N1 and N2) and T136 (N6). The
  reviewer's rulings of 2026-12-18:
  - N1: a delete that exposes a loop answers `409 URL_REDIRECT_LOOP`. Deleting the cycle's own rules
    together clears it. The refusal names the loop's rules in `details`, and the EN/PL admin message
    names them too.
  - N2: a keep-the-rest prefix followed by an exact rule is refused with `URL_REDIRECT_CHAIN`,
    `unflattenable: 'keep_remainder'`.
  - N6: add an optional transaction/EntityManager parameter to the settings-validator contract. It is
    additive and needs a changeset. Fall back to the compiler warning only if the parameter is impossible.

  If this session pushed PR-2a before 09:00, it is open against the integration branch; otherwise the
  branch does not exist on `origin`. Check `git ls-remote origin feat/213-pr2-compiler-map`. If the branch
  is missing, redo T130–T133 and T136 from tasks.md.
- **PR-2b, not started**: the rest of Phase 4 (T033–T045): address-source registry, `catalog`/`cms`/`blog`
  sources, two-tier compile worker, map endpoint, lazy resolve endpoint, changesets for `mod-catalog`,
  `mod-cms`, `mod-blog`.
- Follow-ups not blocking PR-2: T134 (`?lang=` in the hop parse) and T135 (bound language branching in
  `follow`); ride with PR-2b or the next PR. T137 (`VALIDATION_FAILED` → 400) goes with PR-8. T138
  (bulk-enable validation parity) goes with PR-10.
- Then: PR-3 storefront, PR-4 sitemap filter (no later than PR-3), PR-5 admin UI, PR-6 import/export,
  PR-7 automatic redirects, PR-8 telemetry and map tester, PR-9 docs, PR-10 OD-1 undo, then T139/T114
  and the MR.
- Open questions: none. OD-1, OD-2 = A, and N1/N2/N6 are ruled.

### 214 — category URL keys (#2670, assigned)

- Done: spec, plan and tasks; PR-1 (model, migration, writer, admin API, upgrade announcer) with the
  review fixes (row lock, delayed re-enqueue at lease end + 5 s, persisted `legacy_redirect_revert`,
  `share row exclusive` lock in the migration, PR-4 in the release gate). 25 tasks done, 47 open.
- **Next PR: PR-2** (Phase 4, resolution and emitters): resolve endpoint (legacy 308, case redirect,
  cache-keyed URL), read fields, storefront page and every emitter, `seo`, `megamenu`, guard, bench. It
  ships in the same release as PR-1. PR-3 (admin section) and PR-4 (categories file) need only PR-1 and
  can run in parallel.
- PR-5 waits for 213 on master. T061 and T063 need issue #2682.
- Open questions: none outstanding.

### 215 — product reviews (#2671, assigned)

- Done: spec, plan and tasks; amendment #2714 (rulings WL-1, WL-1a, WL-1b). **No implementation yet**
  (0 of 150 tasks).
- Next: start at Phase 1/T001 per tasks.md. Its new consent register (T111) is in scope; #2690 is a
  later consideration only.

### 216 — SEO metadata import/export (#2673, assigned)

- Done: spec, plan and tasks. **No implementation yet** (0 of 107).
- PR-1 (product SEO import and opt-in) and PR-2 can start now.
- PR-3 and PR-4b are behind the release gate (ruling OQ-1). The bugs side of the gate (#2687, #2688) is
  fixed on master. T051 re-checks the gate when PR-3 opens as a draft.

### 217 — sitemap index (#2667, assigned)

- Done: spec, plan and tasks; owner rulings OQ-1..13. **No implementation; the integration branch does
  not exist** (T000). The reviewer said PR-1 may start.
- T001 inventories every sitemap reference in `backend/test` and the modules first (the
  deleted-file trap).

### 218 — filter landing pages (#2668, assigned)

- Done: spec, plan and tasks; rulings OQ-1..10, A, B, C. **No implementation; the integration branch
  does not exist** (T000).
- Core PR-1 can start. PR-4 waits for 214 on master, PR-5 for 217 PR-1 and PR-2, and PR-6 for 213 PR-2,
  PR-7 and #2682.

## Follow-up issues filed (all open)

| Issue | Subject | Blocks |
| --- | --- | --- |
| #2678 | product_reviews follow-ups after v1 (photos, votes, Q&A, sort/facet, merchant feed) | nothing |
| #2680 | category visibility ignores `sales_channel_categories` while the sitemap filters by it | nothing |
| #2681 | generic checkout slot/extension mechanism | nothing |
| #2682 | 213 amendment: `urlRedirectRuleReadPort.rulesAtSources` | 214 T061/T063 (release gate), 218 PR-6 |
| #2686 | product URL keys: case-only variants answer 404 (parity with category 308) | nothing |
| #2689 | per-page robots and canonical overrides | nothing |
| #2690 | consider moving newsletter consents onto the communication-consent register | nothing |
| #2698 | stable numbered pagination with self-canonical pages | nothing |
| #2703 | SEO admin: cms_page overrides picked from a CategorySelect (assigned mzabielski, not started) | nothing |
| #2707 | move `parseLocalePath`'s pure core into contracts | nothing |

## Local-only state

- Every worktree branch except PR-2a is pushed and has no unpushed commits: `wt-213-od1-spec`,
  `wt-213-pr1`, `wt-213-pr2-tasks`, `wt-214-category-keys`, `wt-214-pr1`, `wt-215-amend`,
  `wt-215-reviews`, `wt-216-seo-meta-io`, `wt-217-sitemap-index`, `wt-218-landing-pages`,
  `wt-fix-seo-overrides`. They can all be deleted.
- The scratchpad holds PR bodies, review texts and logs only. Each one's content is already in a PR
  description, a review or the merged specs, so nothing there needs keeping.
- Environment notes for a fresh container:
  - Restart Docker with `nohup dockerd &`, then `docker compose up -d --pull never`, then
    `docker compose --profile test up -d --pull never --wait postgres-test`.
  - `TEST_DATABASE_URL=postgresql://b2b:b2b@localhost:5441/b2b_test`.
  - Rebuild the package after editing a migration: the DB test template is keyed on source but runs
    dist.
  - `deactivated-boot.test.ts` times out at 30 s under machine load. It also does so on a base without
    213.
