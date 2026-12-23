import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { readWorkflowJobs } from '../../helpers/actions-workflows.js';
import {
  BLOCKING_LABELS,
  MAX_OPEN_ASSIGNMENTS,
  PR_NOTICE_MARKER,
  RELEASE_AFTER_DAYS,
  REMINDER_AFTER_DAYS,
  closingIssueNumbers,
  decideDrop,
  decideInactivity,
  decidePrNotice,
  decideTake,
  dropReply,
  hasPrNotice,
  isBot,
  isMaintainerAssociation,
  isMaintainerPermission,
  main,
  parseCommand,
  prNoticeMessage,
  releaseMessage,
  reminderMarker,
  reminderMessage,
  summariseActivity,
  takeReply,
  type TimelineEvent,
} from '../../../scripts/issue-self-assign.js';

/**
 * Contributor self-assignment on the public repository: `/take`, `/drop`, the
 * seven-day inactivity release and the informational pull-request notice.
 *
 * Outside contributors cannot assign themselves on GitHub, so two of them once
 * opened pull requests for the same issue. The workflow
 * (`.github/workflows/issue-self-assign.yml`) only carries events to
 * `backend/scripts/issue-self-assign.ts`; every decision is a pure function of
 * that script, held here. The second half of this file holds the workflow to
 * the safety properties a job that runs on anybody's comment must keep.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const WORKFLOW_PATH = join(REPO_ROOT, '.github', 'workflows', 'issue-self-assign.yml');
const REPO = 'endora-commerce/endora-commerce';
const CONTRIBUTING_URL = `https://github.com/${REPO}/blob/master/CONTRIBUTING.md#claiming-an-issue`;

const ada = { login: 'ada', type: 'User' };

describe('parsing a command', () => {
  it('reads `/take` and `/drop`, trimmed and case-insensitive', () => {
    expect(parseCommand('/take')).toBe('take');
    expect(parseCommand('  /TAKE \n')).toBe('take');
    expect(parseCommand('/Drop')).toBe('drop');
  });

  it('reads nothing else, including a command inside prose', () => {
    expect(parseCommand('I would like to /take this')).toBeNull();
    expect(parseCommand('/take please')).toBeNull();
    expect(parseCommand('/takes')).toBeNull();
    expect(parseCommand('')).toBeNull();
    expect(parseCommand(null)).toBeNull();
    expect(parseCommand(undefined)).toBeNull();
  });
});

describe('who is who', () => {
  it('knows a bot by its type or its login', () => {
    expect(isBot({ login: 'renovate', type: 'Bot' })).toBe(true);
    expect(isBot({ login: 'dependabot[bot]' })).toBe(true);
    expect(isBot(ada)).toBe(false);
  });

  it('treats owners, members and collaborators as maintainers', () => {
    for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
      expect(isMaintainerAssociation(association)).toBe(true);
    }
    for (const association of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'NONE', undefined]) {
      expect(isMaintainerAssociation(association)).toBe(false);
    }
  });

  it('treats triage and above as a maintainer permission', () => {
    for (const permission of ['admin', 'maintain', 'write', 'triage']) {
      expect(isMaintainerPermission(permission)).toBe(true);
    }
    for (const permission of ['read', 'none', undefined]) {
      expect(isMaintainerPermission(permission)).toBe(false);
    }
  });
});

describe('the blocking labels', () => {
  it('include the owner-decision label and are compared case-insensitively', () => {
    expect(BLOCKING_LABELS).toContain('needs owner decision');
    expect(
      decideTake({
        isPullRequest: false,
        state: 'open',
        assignees: [],
        labels: ['bug', 'Needs Owner Decision'],
        commenter: ada,
        openAssignedIssues: [],
      }),
    ).toEqual({ kind: 'refuse-label', labels: ['Needs Owner Decision'] });
  });
});

describe('deciding `/take`', () => {
  const base = {
    isPullRequest: false,
    state: 'open',
    assignees: [] as string[],
    labels: [] as string[],
    commenter: ada,
    openAssignedIssues: [] as number[],
  };

  it('assigns an eligible commenter', () => {
    expect(decideTake(base)).toEqual({ kind: 'assign' });
    expect(decideTake({ ...base, openAssignedIssues: [12] })).toEqual({ kind: 'assign' });
  });

  it('ignores a pull request, a closed issue and a bot', () => {
    expect(decideTake({ ...base, isPullRequest: true })).toEqual({ kind: 'ignore' });
    expect(decideTake({ ...base, state: 'closed' })).toEqual({ kind: 'ignore' });
    expect(decideTake({ ...base, commenter: { login: 'x[bot]', type: 'Bot' } })).toEqual({
      kind: 'ignore',
    });
  });

  it('says so when the issue is already the commenter’s', () => {
    expect(decideTake({ ...base, assignees: ['Ada'] })).toEqual({ kind: 'already-yours' });
  });

  it('refuses an issue somebody else holds, naming them', () => {
    expect(decideTake({ ...base, assignees: ['grace'] })).toEqual({
      kind: 'refuse-assigned',
      assignees: ['grace'],
    });
  });

  it(`refuses a commenter who already holds ${MAX_OPEN_ASSIGNMENTS} open issues, listing them`, () => {
    expect(MAX_OPEN_ASSIGNMENTS).toBe(2);
    expect(decideTake({ ...base, openAssignedIssues: [12, 34] })).toEqual({
      kind: 'refuse-limit',
      open: [12, 34],
    });
  });

  it('renders one reply per decision, and nothing for `assign`’s silence or `ignore`', () => {
    expect(takeReply({ kind: 'ignore' }, 'ada', CONTRIBUTING_URL)).toBeNull();

    const welcome = takeReply({ kind: 'assign' }, 'ada', CONTRIBUTING_URL)!;
    expect(welcome).toContain('@ada');
    expect(welcome).toContain(CONTRIBUTING_URL);
    expect(welcome).toContain(`${RELEASE_AFTER_DAYS} days`);
    expect(welcome).toContain('/drop');

    const taken = takeReply({ kind: 'refuse-assigned', assignees: ['grace'] }, 'ada', CONTRIBUTING_URL)!;
    expect(taken).toContain('@grace');
    expect(taken).toMatch(/ask/i);

    const limit = takeReply({ kind: 'refuse-limit', open: [12, 34] }, 'ada', CONTRIBUTING_URL)!;
    expect(limit).toContain('#12');
    expect(limit).toContain('#34');
    expect(limit).toContain('/drop');

    const label = takeReply(
      { kind: 'refuse-label', labels: ['needs owner decision'] },
      'ada',
      CONTRIBUTING_URL,
    )!;
    expect(label).toContain('`needs owner decision`');

    expect(takeReply({ kind: 'already-yours' }, 'ada', CONTRIBUTING_URL)).toContain('already');
  });
});

describe('deciding `/drop`', () => {
  it('unassigns the assignee, and only the assignee', () => {
    expect(decideDrop({ isPullRequest: false, assignees: ['Ada', 'grace'], commenter: ada })).toEqual({
      kind: 'unassign',
    });
    expect(decideDrop({ isPullRequest: false, assignees: ['grace'], commenter: ada })).toEqual({
      kind: 'not-assigned',
    });
  });

  it('ignores a pull request and a bot', () => {
    expect(decideDrop({ isPullRequest: true, assignees: ['ada'], commenter: ada })).toEqual({
      kind: 'ignore',
    });
    expect(
      decideDrop({ isPullRequest: false, assignees: ['x[bot]'], commenter: { login: 'x[bot]' } }),
    ).toEqual({ kind: 'ignore' });
  });

  it('confirms an unassignment and explains a refusal', () => {
    expect(dropReply({ kind: 'unassign' }, 'ada')).toContain('@ada');
    expect(dropReply({ kind: 'not-assigned' }, 'ada')).toMatch(/not assigned/i);
    expect(dropReply({ kind: 'ignore' }, 'ada')).toBeNull();
  });
});

describe('summarising an assignee’s activity from the issue timeline', () => {
  const timeline: TimelineEvent[] = [
    { event: 'assigned', created_at: '2026-12-01T10:00:00Z', assignee: { login: 'ada' } },
    {
      event: 'commented',
      created_at: '2026-12-01T09:59:00Z',
      user: { login: 'ada', type: 'User' },
      author_association: 'NONE',
      body: '/take',
    },
    {
      event: 'commented',
      created_at: '2026-12-03T10:00:00Z',
      user: { login: 'grace', type: 'User' },
      author_association: 'MEMBER',
      body: 'Any progress?',
    },
    {
      event: 'commented',
      created_at: '2026-12-02T08:00:00Z',
      user: { login: 'ADA', type: 'User' },
      author_association: 'NONE',
      body: 'Working on it.',
    },
  ];

  it('reads the latest assignment and the assignee’s own latest comment', () => {
    expect(summariseActivity(timeline, 'ada', REPO)).toEqual({
      assignedAt: '2026-12-01T10:00:00Z',
      lastCommentAt: '2026-12-02T08:00:00Z',
      openLinkedPr: null,
      reminderAt: null,
      maintainerAssociation: false,
    });
  });

  it('counts an open pull request by the assignee that references the issue', () => {
    const linked: TimelineEvent = {
      event: 'cross-referenced',
      created_at: '2026-12-02T09:00:00Z',
      source: {
        type: 'issue',
        issue: {
          number: 2450,
          state: 'open',
          user: { login: 'ada' },
          pull_request: {},
          repository: { full_name: REPO },
        },
      },
    };
    expect(summariseActivity([...timeline, linked], 'ada', REPO).openLinkedPr).toBe(2450);
  });

  it('does not count a closed pull request, somebody else’s, an issue or another repository’s', () => {
    const reference = (issue: Record<string, unknown>): TimelineEvent => ({
      event: 'cross-referenced',
      created_at: '2026-12-02T09:00:00Z',
      source: {
        type: 'issue',
        issue: {
          number: 1,
          state: 'open',
          user: { login: 'ada' },
          pull_request: {},
          repository: { full_name: REPO },
          ...issue,
        },
      },
    });
    const events = [
      reference({ state: 'closed' }),
      reference({ user: { login: 'grace' } }),
      reference({ pull_request: undefined }),
      reference({ repository: { full_name: 'someone/else' } }),
    ];
    expect(summariseActivity([...timeline, ...events], 'ada', REPO).openLinkedPr).toBeNull();
  });

  it('records a reminder only when a bot posted it, carrying the assignee’s marker', () => {
    const reminder = (login: string, type: string, marker: string): TimelineEvent => ({
      event: 'commented',
      created_at: '2026-12-06T10:00:00Z',
      user: { login, type },
      body: `Hello\n${marker}`,
    });
    expect(
      summariseActivity([...timeline, reminder('github-actions[bot]', 'Bot', reminderMarker('ada'))], 'ada', REPO)
        .reminderAt,
    ).toBe('2026-12-06T10:00:00Z');
    expect(
      summariseActivity([...timeline, reminder('mallory', 'User', reminderMarker('ada'))], 'ada', REPO)
        .reminderAt,
    ).toBeNull();
    expect(
      summariseActivity(
        [...timeline, reminder('github-actions[bot]', 'Bot', reminderMarker('grace'))],
        'ada',
        REPO,
      ).reminderAt,
    ).toBeNull();
  });

  it('notices a maintainer association on the assignee’s own comments', () => {
    const events: TimelineEvent[] = [
      { event: 'assigned', created_at: '2026-12-01T10:00:00Z', assignee: { login: 'grace' } },
      {
        event: 'commented',
        created_at: '2026-12-01T11:00:00Z',
        user: { login: 'grace', type: 'User' },
        author_association: 'MEMBER',
      },
    ];
    expect(summariseActivity(events, 'grace', REPO).maintainerAssociation).toBe(true);
  });
});

describe('deciding inactivity', () => {
  const day = 24 * 60 * 60 * 1000;
  const start = Date.parse('2026-12-01T00:00:00Z');
  const at = (days: number): Date => new Date(start + days * day);
  const activity = {
    assignedAt: '2026-12-01T00:00:00Z',
    lastCommentAt: null,
    openLinkedPr: null,
    reminderAt: null,
    maintainerAssociation: false,
  };

  it('keeps an assignment younger than the reminder threshold', () => {
    expect(REMINDER_AFTER_DAYS).toBe(5);
    expect(decideInactivity(activity, at(4.9))).toEqual({ kind: 'keep' });
  });

  it('reminds once between the reminder and the release thresholds', () => {
    expect(decideInactivity(activity, at(5))).toEqual({ kind: 'remind', idleDays: 5 });
    expect(
      decideInactivity({ ...activity, reminderAt: '2026-12-06T01:00:00Z' }, at(6)),
    ).toEqual({ kind: 'keep' });
  });

  it(`releases after ${RELEASE_AFTER_DAYS} idle days`, () => {
    expect(RELEASE_AFTER_DAYS).toBe(7);
    expect(decideInactivity(activity, at(7))).toEqual({ kind: 'release', idleDays: 7 });
    expect(
      decideInactivity({ ...activity, reminderAt: '2026-12-06T01:00:00Z' }, at(8.5)),
    ).toEqual({ kind: 'release', idleDays: 8 });
  });

  it('measures from the later of the assignment and the assignee’s last comment', () => {
    expect(
      decideInactivity({ ...activity, lastCommentAt: '2026-12-04T00:00:00Z' }, at(7)),
    ).toEqual({ kind: 'keep' });
    // A reminder older than the latest activity is spent; a new one is due.
    expect(
      decideInactivity(
        { ...activity, lastCommentAt: '2026-12-04T00:00:00Z', reminderAt: '2026-12-03T00:00:00Z' },
        at(8),
      ),
    ).toEqual({ kind: 'remind', idleDays: 5 });
  });

  it('keeps an assignment with an open linked pull request, however old', () => {
    expect(decideInactivity({ ...activity, openLinkedPr: 2450 }, at(30))).toEqual({ kind: 'keep' });
  });

  it('keeps an assignment it cannot date rather than guessing', () => {
    expect(decideInactivity({ ...activity, assignedAt: null }, at(30))).toEqual({ kind: 'keep' });
  });

  it('never touches a maintainer', () => {
    expect(decideInactivity({ ...activity, maintainerAssociation: true }, at(30))).toEqual({
      kind: 'keep',
    });
  });

  it('writes a reminder carrying its marker, and a polite release', () => {
    const reminder = reminderMessage('ada', 5);
    expect(reminder).toContain('@ada');
    expect(reminder).toContain(reminderMarker('ada'));
    const release = releaseMessage('ada', 7);
    expect(release).toContain('@ada');
    expect(release).toContain('/take');
  });
});

describe('the pull-request notice', () => {
  it('reads closing keywords for this repository’s issues only', () => {
    const body = [
      'Fixes #12 and closes #34.',
      'Resolves https://github.com/endora-commerce/endora-commerce/issues/56',
      'resolved: #78',
      'Mentions #90 without a keyword.',
      'Fixes someone/else#11',
      'Fixes https://github.com/someone/else/issues/13',
    ].join('\n');
    expect(closingIssueNumbers(body, REPO)).toEqual([12, 34, 56, 78]);
    expect(closingIssueNumbers(null, REPO)).toEqual([]);
  });

  it('names the issues somebody else holds', () => {
    expect(
      decidePrNotice({
        author: ada,
        authorAssociation: 'CONTRIBUTOR',
        issues: [
          { number: 12, assignees: ['grace'] },
          { number: 34, assignees: ['ada'] },
          { number: 56, assignees: [] },
        ],
      }),
    ).toEqual([{ number: 12, assignees: ['grace'] }]);
  });

  it('says nothing for a maintainer or a bot', () => {
    const issues = [{ number: 12, assignees: ['grace'] }];
    expect(decidePrNotice({ author: ada, authorAssociation: 'MEMBER', issues })).toEqual([]);
    expect(
      decidePrNotice({ author: { login: 'dependabot[bot]' }, authorAssociation: 'NONE', issues }),
    ).toEqual([]);
  });

  it('is informational: names the holder and blocks nothing', () => {
    const message = prNoticeMessage('ada', [{ number: 12, assignees: ['grace'] }]);
    expect(message).toContain('#12');
    expect(message).toContain('@grace');
    expect(message).toMatch(/does not block/i);
    expect(message).toContain(PR_NOTICE_MARKER);
  });

  it('counts as posted only when a bot posted it', () => {
    const body = `Hello\n${PR_NOTICE_MARKER}`;
    expect(hasPrNotice([{ user: { login: 'github-actions[bot]', type: 'Bot' }, body }])).toBe(true);
    expect(hasPrNotice([{ user: { login: 'mallory', type: 'User' }, body }])).toBe(false);
    expect(hasPrNotice([{ user: { login: 'github-actions[bot]', type: 'Bot' }, body: 'Hello' }])).toBe(false);
    expect(hasPrNotice([{ user: null, body }, { user: ada, body: null }])).toBe(false);
    expect(hasPrNotice([])).toBe(false);
  });
});

describe('the pull-request sweep, against a recorded API', () => {
  interface Pull {
    number: number;
    body: string | null;
    user: { login: string; type: string };
    author_association: string;
  }
  const pull = (number: number, over: Partial<Pull> = {}): Pull => ({
    number,
    body: null,
    user: ada,
    author_association: 'CONTRIBUTOR',
    ...over,
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** #12 is held by grace, #34 by ada, and `linked` is what GitHub's sidebar links. */
  function github(pulls: readonly Pull[], linked: Record<number, number[]> = {}) {
    const comments = new Map<number, { user: { login: string; type: string }; body: string }[]>();
    const holders: Record<string, string> = { '12': 'grace', '34': 'ada' };
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    vi.stubEnv('GITHUB_TOKEN', 'token');
    vi.stubEnv('GITHUB_REPOSITORY', REPO);
    vi.stubEnv('GITHUB_API_URL', 'https://api.test');
    // The sweep has no event about a pull request, and must not need one.
    vi.stubEnv('GITHUB_EVENT_PATH', '');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const { pathname, searchParams } = new URL(url);
      const path = pathname.replace(`/repos/${REPO}`, '');
      if (path === '/graphql') {
        const { variables } = JSON.parse(String(init.body)) as { variables: { number: number } };
        const nodes = (linked[variables.number] ?? []).map((number) => ({
          number,
          repository: { nameWithOwner: REPO },
        }));
        return reply({ data: { repository: { pullRequest: { closingIssuesReferences: { nodes } } } } });
      }
      if (path === '/pulls') {
        expect(searchParams.get('state')).toBe('open');
        return reply(pulls);
      }
      const thread = /^\/issues\/(\d+)\/comments$/.exec(path);
      if (thread) {
        const number = Number(thread[1]);
        const posted = comments.get(number) ?? [];
        if (init.method !== 'POST') return reply(posted);
        const { body } = JSON.parse(String(init.body)) as { body: string };
        comments.set(number, [...posted, { user: { login: 'github-actions[bot]', type: 'Bot' }, body }]);
        return reply({}, 201);
      }
      const issue = /^\/issues\/(\d+)$/.exec(path);
      if (issue && holders[issue[1]!]) {
        return reply({ number: Number(issue[1]), state: 'open', assignees: [{ login: holders[issue[1]!] }] });
      }
      throw new Error(`unexpected request: ${init.method} ${url}`);
    });
    return comments;
  }

  it('tells each pull request that closes an issue somebody else holds, once however often it runs', async () => {
    const comments = github(
      [
        pull(1, { body: 'Fixes #12' }),
        pull(2, { body: 'No keyword, linked by hand.' }),
        pull(3, { body: 'Fixes #34' }),
        pull(4),
      ],
      { 2: [12] },
    );

    expect(await main(['pr-notice'])).toBe(0);
    expect([...comments.keys()]).toEqual([1, 2]);
    expect(comments.get(1)![0]!.body).toContain('#12 is assigned to @grace');

    expect(await main(['pr-notice'])).toBe(0);
    expect(comments.get(1)).toHaveLength(1);
    expect(comments.get(2)).toHaveLength(1);
  });

  it('says nothing on a maintainer’s or a bot’s pull request', async () => {
    const comments = github([
      pull(5, { body: 'Fixes #12', author_association: 'MEMBER' }),
      pull(6, { body: 'Fixes #12', user: { login: 'dependabot[bot]', type: 'Bot' } }),
    ]);

    expect(await main(['pr-notice'])).toBe(0);
    expect(comments.size).toBe(0);
  });
});

describe('the workflow', () => {
  const source = readFileSync(WORKFLOW_PATH, 'utf8');
  const jobs = readWorkflowJobs(source);
  const job = (id: string) => {
    const found = jobs.find((candidate) => candidate.id === id);
    expect(found, `job \`${id}\` is missing`).toBeDefined();
    return found!;
  };

  it('runs on comments, on a daily schedule and by hand', () => {
    expect(source).toMatch(/^ {2}issue_comment:\s*$/m);
    expect(source).toMatch(/^ {2}schedule:\s*$/m);
    expect(source).toMatch(/^ {2}workflow_dispatch:\s*$/m);
    expect(jobs.map((candidate) => candidate.id).sort()).toEqual(['command', 'pr-notice', 'sweep']);
  });

  it('looks at the pull requests from the schedule, since GitHub blocks `pull_request_target` here', () => {
    const scheduled = /^\s{4}if: github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'\s*$/m;
    expect(job('pr-notice').body).toMatch(scheduled);
    expect(job('sweep').body).toMatch(scheduled);
    // Every run of that event ends in `startup_failure` (issue #2837), so a
    // workflow that relies on it never runs and says so nowhere else.
    const directory = join(REPO_ROOT, '.github', 'workflows');
    const files = readdirSync(directory).filter((name) => /\.ya?ml$/.test(name));
    expect(files).toContain('issue-self-assign.yml');
    for (const name of files) {
      const code = readFileSync(join(directory, name), 'utf8').replace(/^\s*#.*$/gm, '');
      expect(code, `${name} is triggered by pull_request_target`).not.toMatch(/\bpull_request_target\b/);
    }
  });

  it('never puts event text into an expression, where it could reach a shell', () => {
    // `if:` conditions read the comment without `${{ }}`; nothing else may.
    const expressions = [...source.matchAll(/\$\{\{([^}]*)\}\}/g)].map((match) => match[1]!.trim());
    expect(expressions.length).toBeGreaterThan(0);
    const tainted = expressions.filter((expression) =>
      /\b(body|title|head_ref|head\.ref|head\.label|label\.name|\.name\b|\.email\b)/.test(expression),
    );
    expect(tainted).toEqual([]);
  });

  it('never checks out or runs pull-request code', () => {
    expect(source).not.toMatch(/github\.event\.pull_request\.head/);
    expect(source).not.toMatch(/refs\/pull\//);
    for (const candidate of jobs) {
      expect(candidate.body, `\`${candidate.id}\` checks out with credentials left behind`).not.toMatch(
        /persist-credentials:\s*true/,
      );
      if (candidate.uses.some((use) => use.startsWith('actions/checkout@'))) {
        expect(candidate.body).toMatch(/persist-credentials:\s*false/);
        expect(candidate.body).toMatch(/^\s+backend\/scripts\/issue-self-assign\.ts\s*$/m);
      }
    }
  });

  it('declares least privilege on every job', () => {
    expect(source).toMatch(/^permissions:\s*\{\}\s*$/m);
    for (const candidate of jobs) {
      expect(candidate.body, `\`${candidate.id}\` has no permissions block`).toMatch(
        /^\s{4}permissions:\s*$/m,
      );
      expect(candidate.body).toMatch(/^\s{6}contents: read\s*$/m);
      expect(candidate.body).not.toMatch(/contents: write|id-token|actions: write/);
    }
    expect(job('command').body).toMatch(/^\s{6}issues: write\s*$/m);
    expect(job('command').body).not.toMatch(/pull-requests: write/);
    expect(job('sweep').body).toMatch(/^\s{6}issues: write\s*$/m);
    expect(job('sweep').body).not.toMatch(/pull-requests: write/);
    expect(job('pr-notice').body).toMatch(/^\s{6}pull-requests: write\s*$/m);
    expect(job('pr-notice').body).not.toMatch(/issues: write/);
  });

  it('serialises commands per issue and sweeps per kind, without cancelling one in flight', () => {
    const command = job('command').body;
    expect(command).toMatch(/group: issue-self-assign-\$\{\{ github\.event\.issue\.number \}\}/);
    expect(command).toMatch(/cancel-in-progress: false/);
    // Two sweeps at once would each find no notice yet and post it twice.
    expect(job('pr-notice').body).toMatch(/group: issue-self-assign-pr-notice\s*\n\s+cancel-in-progress: false/);
  });

  it('pins every action to a full commit SHA with its version beside it', () => {
    const uses = jobs.flatMap((candidate) => candidate.uses);
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    for (const match of source.matchAll(/^\s*- uses: \S+@[0-9a-f]{40}(.*)$/gm)) {
      expect(match[1]).toMatch(/^ # v\d/);
    }
  });

  it('hands each event to the script, in its own mode', () => {
    expect(job('command').runLines).toEqual(['node backend/scripts/issue-self-assign.ts comment']);
    expect(job('sweep').runLines).toEqual(['node backend/scripts/issue-self-assign.ts sweep']);
    expect(job('pr-notice').runLines).toEqual(['node backend/scripts/issue-self-assign.ts pr-notice']);
  });
});

describe('the contributor guide', () => {
  it('documents claiming an issue with the numbers the script enforces', () => {
    const guide = readFileSync(join(REPO_ROOT, 'CONTRIBUTING.md'), 'utf8');
    const section = /^## Claiming an issue\n([\s\S]*?)(?=^## )/m.exec(guide);
    expect(section, 'CONTRIBUTING.md has no `## Claiming an issue` section').not.toBeNull();
    const text = section![1]!;
    expect(text).toContain('/take');
    expect(text).toContain('/drop');
    expect(text).toMatch(new RegExp(`\\b(${MAX_OPEN_ASSIGNMENTS}|two)\\b`));
    expect(text).toMatch(new RegExp(`\\b(${RELEASE_AFTER_DAYS}|seven) days\\b`));
    for (const label of BLOCKING_LABELS) expect(text).toContain(`\`${label}\``);
  });
});
