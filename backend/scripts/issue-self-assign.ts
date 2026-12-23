/**
 * Contributor self-assignment on the public repository: `/take`, `/drop`, the
 * seven-day inactivity release, and an informational notice on a pull request
 * that closes an issue somebody else holds. `CONTRIBUTING.md` § *Claiming an
 * issue* is the rule a contributor reads; this is the instrument, and
 * `.github/workflows/issue-self-assign.yml` only carries events to it.
 *
 * ## Why it exists
 *
 * GitHub lets nobody without triage access assign an issue, so an outside
 * contributor cannot say "I am on this" in any way the tracker records. Two of
 * them once opened pull requests for the same issue. GitHub does allow
 * assigning anybody who has commented on a public repository's issue, so a bot
 * holding the repository token can do it on their behalf.
 *
 * ## Shape
 *
 * Every decision is a pure function over plain data, exported and held by
 * `backend/test/unit/ci/issue-self-assign.test.ts`. `main` is the thin I/O
 * half: it reads the event payload from `GITHUB_EVENT_PATH` — so a comment
 * body never passes through a shell — calls the REST API with `fetch`, and
 * hands what it read to the decisions. No dependency and only erasable
 * TypeScript, so the workflow runs it with `node` straight after a sparse
 * checkout.
 *
 * ## The rules, and the choices in them
 *
 *   * A command is the **whole** comment, trimmed and case-insensitive.
 *     Prose that mentions `/take` is not a claim.
 *   * `/take` refuses an issue that has an assignee, a commenter who already
 *     holds {@link MAX_OPEN_ASSIGNMENTS} open issues here, and an issue
 *     carrying one of {@link BLOCKING_LABELS}. The assignees are read
 *     fresh right before assigning, and the workflow serialises the runs per
 *     issue, so two simultaneous claims cannot both succeed.
 *   * The daily sweep releases a contributor's claim after
 *     {@link RELEASE_AFTER_DAYS} days without activity, with one reminder at
 *     {@link REMINDER_AFTER_DAYS}. Activity is the later of the assignment and
 *     the assignee's own last comment on the issue; an **open** pull request
 *     by the assignee that references the issue keeps the claim however old it
 *     is. An assignment the timeline cannot date is kept rather than guessed.
 *   * A maintainer's assignment and a bot's are never touched: a maintainer is
 *     an `OWNER`/`MEMBER`/`COLLABORATOR` association or a triage-or-higher
 *     permission, and either one suffices.
 *   * The pull-request notice is informational and blocks nothing; a
 *     maintainer's or a bot's pull request gets none. A daily sweep over the
 *     open pull requests posts it, since GitHub blocks `pull_request_target`
 *     on this repository and a `pull_request` run from a fork cannot comment.
 *     Each pull request gets it once: {@link PR_NOTICE_MARKER} in the bot's
 *     own comment says it was posted.
 *
 * ## Exit codes
 *
 * `0` handled (including "nothing to do"); `1` an API call failed; `2` bad
 * usage or a missing environment variable.
 */
/* eslint-disable no-console -- CLI: stdout/stderr is the interface. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAX_OPEN_ASSIGNMENTS = 2;
export const RELEASE_AFTER_DAYS = 7;
export const REMINDER_AFTER_DAYS = 5;

/**
 * Labels meaning "not open for contributors (yet)". Compared
 * case-insensitively. `needs owner decision` and `blocking instance` are
 * maintainer-held by definition; the other three mean there is no work.
 */
export const BLOCKING_LABELS: readonly string[] = [
  'needs owner decision',
  'blocking instance',
  'wontfix',
  'duplicate',
  'invalid',
];

const MAINTAINER_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const MAINTAINER_PERMISSIONS = new Set(['admin', 'maintain', 'write', 'triage']);
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Actor {
  readonly login: string;
  readonly type?: string;
}

export type Command = 'take' | 'drop';

export function parseCommand(body: string | null | undefined): Command | null {
  const text = (body ?? '').trim().toLowerCase();
  if (text === '/take') return 'take';
  if (text === '/drop') return 'drop';
  return null;
}

export function isBot(actor: Actor): boolean {
  return actor.type === 'Bot' || actor.login.endsWith('[bot]');
}

export function isMaintainerAssociation(association: string | null | undefined): boolean {
  return association !== null && association !== undefined && MAINTAINER_ASSOCIATIONS.has(association);
}

export function isMaintainerPermission(permission: string | null | undefined): boolean {
  return permission !== null && permission !== undefined && MAINTAINER_PERMISSIONS.has(permission);
}

function sameLogin(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

// ---------------------------------------------------------------------------
// `/take` and `/drop`

export interface TakeInput {
  readonly isPullRequest: boolean;
  readonly state: string;
  readonly assignees: readonly string[];
  readonly labels: readonly string[];
  readonly commenter: Actor;
  /** Open issues already assigned to the commenter, this one excluded. */
  readonly openAssignedIssues: readonly number[];
}

export type TakeDecision =
  | { readonly kind: 'assign' }
  | { readonly kind: 'ignore' }
  | { readonly kind: 'already-yours' }
  | { readonly kind: 'refuse-label'; readonly labels: readonly string[] }
  | { readonly kind: 'refuse-assigned'; readonly assignees: readonly string[] }
  | { readonly kind: 'refuse-limit'; readonly open: readonly number[] };

export function decideTake(input: TakeInput): TakeDecision {
  if (input.isPullRequest || input.state !== 'open' || isBot(input.commenter)) {
    return { kind: 'ignore' };
  }
  if (input.assignees.some((login) => sameLogin(login, input.commenter.login))) {
    return { kind: 'already-yours' };
  }
  const blocking = new Set(BLOCKING_LABELS.map((label) => label.toLowerCase()));
  const labels = input.labels.filter((label) => blocking.has(label.toLowerCase()));
  if (labels.length > 0) return { kind: 'refuse-label', labels };
  if (input.assignees.length > 0) return { kind: 'refuse-assigned', assignees: [...input.assignees] };
  if (input.openAssignedIssues.length >= MAX_OPEN_ASSIGNMENTS) {
    return { kind: 'refuse-limit', open: [...input.openAssignedIssues] };
  }
  return { kind: 'assign' };
}

export function takeReply(decision: TakeDecision, login: string, contributingUrl: string): string | null {
  switch (decision.kind) {
    case 'ignore':
      return null;
    case 'assign':
      return (
        `Thanks, @${login} — this issue is now assigned to you. Welcome aboard!\n\n` +
        `Before you start, please read [Claiming an issue](${contributingUrl}) and the rest of ` +
        'CONTRIBUTING.md. One thing to know up front: a claim with no activity from you for ' +
        `${RELEASE_AFTER_DAYS} days (a comment here, or an open pull request that references ` +
        'this issue) is released so somebody else can pick it up. If you change your mind, ' +
        'comment `/drop`.'
      );
    case 'already-yours':
      return `@${login}, this issue is already assigned to you — nothing to do. Happy hacking!`;
    case 'refuse-label':
      return (
        `Sorry, @${login} — this issue is not open for contributors yet: it carries ` +
        `${decision.labels.map((label) => `\`${label}\``).join(', ')}. ` +
        'Feel free to comment with questions or ideas, though.'
      );
    case 'refuse-assigned':
      return (
        `Sorry, @${login} — this issue is already assigned to ` +
        `${decision.assignees.map((assignee) => `@${assignee}`).join(', ')}. ` +
        'If you would like to help, ask in this thread; they may be glad to hand it over or ' +
        'split the work.'
      );
    case 'refuse-limit':
      return (
        `Sorry, @${login} — you already have ${decision.open.length} open issues assigned here ` +
        `(${decision.open.map((number) => `#${number}`).join(', ')}), and the limit is ` +
        `${MAX_OPEN_ASSIGNMENTS}. Please finish one of them, or comment \`/drop\` on one you ` +
        'no longer plan to work on, and then try again.'
      );
  }
}

export interface DropInput {
  readonly isPullRequest: boolean;
  readonly assignees: readonly string[];
  readonly commenter: Actor;
}

export type DropDecision =
  | { readonly kind: 'unassign' }
  | { readonly kind: 'not-assigned' }
  | { readonly kind: 'ignore' };

export function decideDrop(input: DropInput): DropDecision {
  if (input.isPullRequest || isBot(input.commenter)) return { kind: 'ignore' };
  return input.assignees.some((login) => sameLogin(login, input.commenter.login))
    ? { kind: 'unassign' }
    : { kind: 'not-assigned' };
}

export function dropReply(decision: DropDecision, login: string): string | null {
  switch (decision.kind) {
    case 'ignore':
      return null;
    case 'unassign':
      return `Done, @${login} — you are no longer assigned to this issue. Thanks for letting us know!`;
    case 'not-assigned':
      return `@${login}, you are not assigned to this issue, so there was nothing to drop.`;
  }
}

// ---------------------------------------------------------------------------
// Inactivity

/** The subset of a REST issue-timeline event this script reads. */
export interface TimelineEvent {
  readonly event: string;
  readonly created_at?: string;
  readonly assignee?: { readonly login: string } | null;
  readonly user?: Actor | null;
  readonly actor?: Actor | null;
  readonly body?: string | null;
  readonly author_association?: string;
  readonly source?: {
    readonly type?: string;
    readonly issue?: {
      readonly number?: number;
      readonly state?: string;
      readonly user?: { readonly login: string } | null;
      readonly pull_request?: unknown;
      readonly repository?: { readonly full_name?: string } | null;
    } | null;
  } | null;
}

export interface AssigneeActivity {
  readonly assignedAt: string | null;
  readonly lastCommentAt: string | null;
  readonly openLinkedPr: number | null;
  readonly reminderAt: string | null;
  readonly maintainerAssociation: boolean;
}

export function reminderMarker(login: string): string {
  return `<!-- issue-self-assign:reminder:${login.toLowerCase()} -->`;
}

function later(a: string | null, b: string | undefined): string | null {
  if (b === undefined) return a;
  if (a === null) return b;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

export function summariseActivity(
  events: readonly TimelineEvent[],
  login: string,
  repository: string,
): AssigneeActivity {
  let assignedAt: string | null = null;
  let lastCommentAt: string | null = null;
  let openLinkedPr: number | null = null;
  let reminderAt: string | null = null;
  let maintainerAssociation = false;
  const marker = reminderMarker(login);

  for (const event of events) {
    if (event.event === 'assigned' && event.assignee && sameLogin(event.assignee.login, login)) {
      assignedAt = later(assignedAt, event.created_at);
    } else if (event.event === 'commented' && event.user) {
      if (sameLogin(event.user.login, login)) {
        lastCommentAt = later(lastCommentAt, event.created_at);
        if (isMaintainerAssociation(event.author_association)) maintainerAssociation = true;
      } else if (isBot(event.user) && (event.body ?? '').includes(marker)) {
        reminderAt = later(reminderAt, event.created_at);
      }
    } else if (event.event === 'cross-referenced') {
      const issue = event.source?.issue;
      if (
        issue &&
        issue.pull_request !== undefined &&
        issue.pull_request !== null &&
        issue.state === 'open' &&
        issue.user &&
        sameLogin(issue.user.login, login) &&
        (issue.repository?.full_name === undefined ||
          sameLogin(issue.repository.full_name, repository)) &&
        typeof issue.number === 'number'
      ) {
        openLinkedPr = issue.number;
      }
    }
  }
  return { assignedAt, lastCommentAt, openLinkedPr, reminderAt, maintainerAssociation };
}

export type InactivityDecision =
  | { readonly kind: 'keep' }
  | { readonly kind: 'remind'; readonly idleDays: number }
  | { readonly kind: 'release'; readonly idleDays: number };

export function decideInactivity(activity: AssigneeActivity, now: Date): InactivityDecision {
  if (activity.maintainerAssociation || activity.openLinkedPr !== null) return { kind: 'keep' };
  if (activity.assignedAt === null) return { kind: 'keep' };
  const baseline = later(activity.assignedAt, activity.lastCommentAt ?? undefined)!;
  const idleDays = Math.floor((now.getTime() - Date.parse(baseline)) / DAY_MS);
  if (idleDays >= RELEASE_AFTER_DAYS) return { kind: 'release', idleDays };
  if (idleDays >= REMINDER_AFTER_DAYS) {
    const reminded =
      activity.reminderAt !== null && Date.parse(activity.reminderAt) >= Date.parse(baseline);
    return reminded ? { kind: 'keep' } : { kind: 'remind', idleDays };
  }
  return { kind: 'keep' };
}

export function reminderMessage(login: string, idleDays: number): string {
  return (
    `Hi @${login} — just a friendly check-in: there has been no activity from you on this issue ` +
    `for ${idleDays} days. Are you still working on it? A quick comment here (or an open pull ` +
    'request that references this issue) keeps it yours. If your plans changed, comment ' +
    `\`/drop\` — no problem at all. Otherwise the claim is released after ${RELEASE_AFTER_DAYS} ` +
    `days without activity.\n\n${reminderMarker(login)}`
  );
}

export function releaseMessage(login: string, idleDays: number): string {
  return (
    `Hi @${login} — this issue has had no activity from you for ${idleDays} days, so we have ` +
    'released the claim to let somebody else pick it up. Thank you for your interest! If you ' +
    'are still working on it, just comment `/take` again.'
  );
}

// ---------------------------------------------------------------------------
// The pull-request notice

const CLOSING_KEYWORD = '(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Issue numbers of this repository that `body` closes with a keyword. */
export function closingIssueNumbers(body: string | null | undefined, repository: string): number[] {
  if (!body) return [];
  const repo = escapeRegExp(repository);
  const target =
    `(?:#|${repo}#|https://github\\.com/${repo}/issues/)(\\d+)`;
  const pattern = new RegExp(`\\b${CLOSING_KEYWORD}:?\\s+${target}\\b`, 'gi');
  const numbers: number[] = [];
  for (const match of body.matchAll(pattern)) {
    const number = Number(match[1]);
    if (!numbers.includes(number)) numbers.push(number);
  }
  return numbers;
}

export interface LinkedIssue {
  readonly number: number;
  readonly assignees: readonly string[];
}

export interface PrNoticeInput {
  readonly author: Actor;
  readonly authorAssociation: string | null | undefined;
  readonly issues: readonly LinkedIssue[];
}

/** The closed issues held by somebody other than the author; empty = say nothing. */
export function decidePrNotice(input: PrNoticeInput): LinkedIssue[] {
  if (isBot(input.author) || isMaintainerAssociation(input.authorAssociation)) return [];
  return input.issues
    .filter(
      (issue) =>
        issue.assignees.length > 0 &&
        !issue.assignees.some((login) => sameLogin(login, input.author.login)),
    )
    .map((issue) => ({ number: issue.number, assignees: [...issue.assignees] }));
}

export const PR_NOTICE_MARKER = '<!-- issue-self-assign:pr-notice -->';

/** The subset of a REST issue comment this script reads. */
export interface PostedComment {
  readonly user?: Actor | null;
  readonly body?: string | null;
}

/** Whether the notice is already there. Anybody can write the marker; only a bot's counts. */
export function hasPrNotice(comments: readonly PostedComment[]): boolean {
  return comments.some(
    ({ user, body }) => user != null && isBot(user) && (body ?? '').includes(PR_NOTICE_MARKER),
  );
}

export function prNoticeMessage(author: string, issues: readonly LinkedIssue[]): string {
  const lines = issues.map(
    (issue) =>
      `- #${issue.number} is assigned to ${issue.assignees.map((login) => `@${login}`).join(', ')}`,
  );
  return (
    `Thanks for the pull request, @${author}! A heads-up, for information only:\n\n` +
    `${lines.join('\n')}\n\n` +
    'This does not block anything. It may be worth a word in the issue thread so nobody ' +
    'duplicates effort — and next time, comment `/take` on an issue before starting so it is ' +
    'recorded as yours (see CONTRIBUTING.md § Claiming an issue).\n\n' +
    PR_NOTICE_MARKER
  );
}

// ---------------------------------------------------------------------------
// I/O

interface Context {
  readonly api: string;
  readonly token: string;
  readonly repository: string;
}

class ApiError extends Error {}

async function request(
  context: Context,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: unknown; link: string | null }> {
  const url = path.startsWith('https://') ? path : `${context.api}${path}`;
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${context.token}`,
    'x-github-api-version': '2022-11-28',
  };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(url, init);
  const text = await response.text();
  const data: unknown = text === '' ? null : JSON.parse(text);
  if (response.status >= 400 && response.status !== 404) {
    throw new ApiError(`${method} ${path} -> ${response.status}: ${text.slice(0, 300)}`);
  }
  return { status: response.status, data, link: response.headers.get('link') };
}

async function paginate<T>(context: Context, path: string): Promise<T[]> {
  const items: T[] = [];
  let next: string | null = `${path}${path.includes('?') ? '&' : '?'}per_page=100`;
  while (next !== null) {
    const page = await request(context, 'GET', next);
    if (page.status === 404) break;
    items.push(...(page.data as T[]));
    const match = /<([^>]+)>;\s*rel="next"/.exec(page.link ?? '');
    next = match === null ? null : match[1]!;
  }
  return items;
}

interface RestIssue {
  readonly number: number;
  readonly state: string;
  readonly pull_request?: unknown;
  readonly assignees?: readonly Actor[] | null;
  readonly labels?: readonly ({ readonly name?: string } | string)[];
  readonly user?: Actor | null;
}

function assigneesOf(issue: RestIssue): string[] {
  return (issue.assignees ?? []).map((assignee) => assignee.login);
}

function labelsOf(issue: RestIssue): string[] {
  return (issue.labels ?? [])
    .map((label) => (typeof label === 'string' ? label : (label.name ?? '')))
    .filter((name) => name !== '');
}

async function getIssue(context: Context, number: number): Promise<RestIssue | null> {
  const response = await request(context, 'GET', `/repos/${context.repository}/issues/${number}`);
  return response.status === 404 ? null : (response.data as RestIssue);
}

async function comment(context: Context, number: number, body: string): Promise<void> {
  await request(context, 'POST', `/repos/${context.repository}/issues/${number}/comments`, { body });
}

async function permissionOf(context: Context, login: string): Promise<string | null> {
  const response = await request(
    context,
    'GET',
    `/repos/${context.repository}/collaborators/${encodeURIComponent(login)}/permission`,
  );
  if (response.status === 404) return null;
  return (response.data as { permission?: string }).permission ?? null;
}

/** The subset of an event payload this script reads. */
interface EventPayload {
  readonly repository?: { readonly default_branch?: string };
  readonly issue?: { readonly number?: number };
  readonly comment?: { readonly body?: string | null; readonly user?: Actor };
}

interface RestPullRequest {
  readonly number: number;
  readonly body?: string | null;
  readonly user: Actor | null;
  readonly author_association?: string;
}

interface ClosingReferencesResponse {
  readonly data?: {
    readonly repository?: {
      readonly pullRequest?: {
        readonly closingIssuesReferences?: {
          readonly nodes?: readonly {
            readonly number: number;
            readonly repository?: { readonly nameWithOwner?: string };
          }[];
        };
      };
    };
  };
}

function readEvent(): EventPayload {
  const path = process.env['GITHUB_EVENT_PATH'];
  if (!path) throw new ApiError('GITHUB_EVENT_PATH is not set');
  return JSON.parse(readFileSync(path, 'utf8')) as EventPayload;
}

function contributingUrl(event: EventPayload, repository: string): string {
  const branch = event.repository?.default_branch ?? 'master';
  return `https://github.com/${repository}/blob/${branch}/CONTRIBUTING.md#claiming-an-issue`;
}

async function runComment(context: Context): Promise<void> {
  const event = readEvent();
  const command = parseCommand(event.comment?.body);
  const number = event.issue?.number;
  const commenter = event.comment?.user;
  if (command === null || number === undefined || commenter === undefined) {
    console.log('issue-self-assign: not a command, nothing to do');
    return;
  }
  // Re-read right before deciding: the payload's assignees are as old as the
  // comment, and a concurrent `/take` may have run since.
  const issue = await getIssue(context, number);
  if (issue === null) return;
  const isPullRequest = issue.pull_request !== undefined && issue.pull_request !== null;

  if (command === 'drop') {
    const decision = decideDrop({ isPullRequest, assignees: assigneesOf(issue), commenter });
    console.log(`issue-self-assign: /drop on #${number} by ${commenter.login}: ${decision.kind}`);
    if (decision.kind === 'unassign') {
      await request(context, 'DELETE', `/repos/${context.repository}/issues/${number}/assignees`, {
        assignees: [commenter.login],
      });
    }
    const reply = dropReply(decision, commenter.login);
    if (reply !== null) await comment(context, number, reply);
    return;
  }

  const held = await paginate<RestIssue>(
    context,
    `/repos/${context.repository}/issues?state=open&assignee=${encodeURIComponent(commenter.login)}`,
  );
  const openAssignedIssues = held
    .filter((candidate) => candidate.pull_request === undefined && candidate.number !== number)
    .map((candidate) => candidate.number);
  const decision = decideTake({
    isPullRequest,
    state: issue.state,
    assignees: assigneesOf(issue),
    labels: labelsOf(issue),
    commenter,
    openAssignedIssues,
  });
  console.log(`issue-self-assign: /take on #${number} by ${commenter.login}: ${decision.kind}`);

  if (decision.kind === 'assign') {
    const response = await request(
      context,
      'POST',
      `/repos/${context.repository}/issues/${number}/assignees`,
      { assignees: [commenter.login] },
    );
    // The API answers 201 and silently drops a login it cannot assign, so
    // the result is read rather than assumed.
    const assigned = assigneesOf(response.data as RestIssue);
    if (!assigned.some((login) => sameLogin(login, commenter.login))) {
      await comment(
        context,
        number,
        `Sorry, @${commenter.login} — GitHub did not accept the assignment. A maintainer will ` +
          'take a look.',
      );
      throw new ApiError(`assigning ${commenter.login} to #${number} did not take effect`);
    }
  }
  const reply = takeReply(decision, commenter.login, contributingUrl(event, context.repository));
  if (reply !== null) await comment(context, number, reply);
}

async function runSweep(context: Context, now: Date): Promise<void> {
  const issues = await paginate<RestIssue>(
    context,
    `/repos/${context.repository}/issues?state=open&assignee=*`,
  );
  const permissions = new Map<string, string | null>();
  let released = 0;
  let reminded = 0;
  for (const issue of issues) {
    if (issue.pull_request !== undefined) continue;
    const contributors = (issue.assignees ?? []).filter((assignee) => !isBot(assignee));
    if (contributors.length === 0) continue;
    let timeline: TimelineEvent[] | null = null;
    for (const assignee of contributors) {
      const key = assignee.login.toLowerCase();
      if (!permissions.has(key)) permissions.set(key, await permissionOf(context, assignee.login));
      if (isMaintainerPermission(permissions.get(key))) continue;
      timeline ??= await paginate<TimelineEvent>(
        context,
        `/repos/${context.repository}/issues/${issue.number}/timeline`,
      );
      const decision = decideInactivity(
        summariseActivity(timeline, assignee.login, context.repository),
        now,
      );
      if (decision.kind === 'remind') {
        await comment(context, issue.number, reminderMessage(assignee.login, decision.idleDays));
        reminded += 1;
      } else if (decision.kind === 'release') {
        await request(
          context,
          'DELETE',
          `/repos/${context.repository}/issues/${issue.number}/assignees`,
          { assignees: [assignee.login] },
        );
        await comment(context, issue.number, releaseMessage(assignee.login, decision.idleDays));
        released += 1;
      }
      if (decision.kind !== 'keep') {
        console.log(`issue-self-assign: #${issue.number} ${assignee.login}: ${decision.kind}`);
      }
    }
  }
  console.log(
    `issue-self-assign: sweep read=${issues.length} reminded=${reminded} released=${released}`,
  );
}

async function closingReferences(context: Context, number: number): Promise<number[]> {
  const [owner, name] = context.repository.split('/');
  const response = await request(context, 'POST', `${context.api}/graphql`, {
    query:
      'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){' +
      'pullRequest(number:$number){closingIssuesReferences(first:20){nodes{number ' +
      'repository{nameWithOwner}}}}}}',
    variables: { owner, name, number },
  });
  const nodes =
    (response.data as ClosingReferencesResponse | null)?.data?.repository?.pullRequest
      ?.closingIssuesReferences?.nodes ?? [];
  return nodes
    .filter((node) => sameLogin(node.repository?.nameWithOwner ?? '', context.repository))
    .map((node) => node.number);
}

async function runPrNotice(context: Context): Promise<void> {
  const pulls = await paginate<RestPullRequest>(
    context,
    `/repos/${context.repository}/pulls?state=open`,
  );
  let posted = 0;
  for (const pr of pulls) {
    if (await noticePullRequest(context, pr)) posted += 1;
  }
  console.log(`issue-self-assign: pr-notice read=${pulls.length} posted=${posted}`);
}

/** Posts the notice on one open pull request when it is due; answers whether it did. */
async function noticePullRequest(context: Context, pr: RestPullRequest): Promise<boolean> {
  const author = pr.user;
  // A deleted account's pull request has no author left to tell.
  if (author === null || isBot(author) || isMaintainerAssociation(pr.author_association)) return false;
  const numbers = new Set<number>(closingIssueNumbers(pr.body, context.repository));
  for (const number of await closingReferences(context, pr.number)) numbers.add(number);
  const issues: LinkedIssue[] = [];
  for (const number of numbers) {
    const issue = await getIssue(context, number);
    if (issue === null || issue.pull_request !== undefined) continue;
    issues.push({ number, assignees: assigneesOf(issue) });
  }
  const conflicts = decidePrNotice({
    author,
    authorAssociation: pr.author_association,
    issues,
  });
  console.log(
    `issue-self-assign: PR #${pr.number} closes ${[...numbers].join(',') || 'nothing'}; ` +
      `held by others: ${conflicts.map((issue) => issue.number).join(',') || 'none'}`,
  );
  if (conflicts.length === 0) return false;
  const comments = await paginate<PostedComment>(
    context,
    `/repos/${context.repository}/issues/${pr.number}/comments`,
  );
  if (hasPrNotice(comments)) return false;
  await comment(context, pr.number, prNoticeMessage(author.login, conflicts));
  return true;
}

export async function main(argv: readonly string[]): Promise<number> {
  const [mode] = argv;
  const token = process.env['GITHUB_TOKEN'];
  const repository = process.env['GITHUB_REPOSITORY'];
  const api = process.env['GITHUB_API_URL'] ?? 'https://api.github.com';
  if (argv.length !== 1 || !['comment', 'sweep', 'pr-notice'].includes(mode ?? '')) {
    console.error('issue-self-assign: usage: issue-self-assign.ts comment|sweep|pr-notice');
    return 2;
  }
  if (!token || !repository) {
    console.error('issue-self-assign: GITHUB_TOKEN and GITHUB_REPOSITORY must be set');
    return 2;
  }
  const context: Context = { api, token, repository };
  try {
    if (mode === 'comment') await runComment(context);
    else if (mode === 'sweep') await runSweep(context, new Date());
    else await runPrNotice(context);
    return 0;
  } catch (error) {
    console.error(`issue-self-assign: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
