// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'motion/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BootstrapDto, CheckDto, ReadinessDto, VerdictDto } from './api.js';

// App.tsx decides when it loads whether the page has a service, and under test it has none. This file loads it in
// development mode, where the page asks its service for the workspace and refreshes it every 15 seconds, and answers
// those requests itself.
let App: typeof import('./App.js').App;

beforeAll(async () => {
  vi.stubEnv('MODE', 'development');
  ({ App } = await import('./App.js'));
});

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  // The 15-second refresh waits for the test. Timeouts stay real, so user-event and the time limit of Testing
  // Library's waits work, but those waits poll on an interval too: here they check again only when the page changes.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const fingerprint = 'f'.repeat(64);
const claimHash = '3'.repeat(64);
const recordedAt = '2026-11-08T08:00:00.000Z';

const readiness: ReadinessDto = {
  ready: true,
  repositoryIssue: null,
  bound: true,
  bindingFresh: true,
  degraded: false,
  checkCount: 1,
  passingCount: 1,
  evidenceIds: [],
  scopeDeclared: false,
  scopeDriftPaths: [],
  checks: [],
};

const items = {
  'work-c': { title: 'Revision item C', claimHash },
  'work-d': { title: 'Revision item D', claimHash: '4'.repeat(64) },
};
type ItemId = keyof typeof items;

const unitTests: CheckDto = {
  id: 'check-unit',
  repositoryId: 'repository-c',
  label: 'Unit tests',
  kind: 'test',
  executable: 'node',
  args: ['--test'],
  versionArgs: ['--version'],
  scopePaths: [],
  cwdRelative: '.',
  timeoutMs: 120_000,
  maxOutputBytes: 1_000_000,
  resolvedExecutable: null,
  executableSha256: null,
  definitionHash: 'b'.repeat(64),
  approvedAt: recordedAt,
  setupArgs: [],
  setupTimeoutMs: 600_000,
  retiredAt: null,
  retiredReason: null,
};

/** Work items ready for a decision on a repository that does not change; a removed one leaves the inbox. */
function workspace(
  verdicts: VerdictDto[],
  ids: ItemId[],
  removed: Set<string>,
  checks: CheckDto[] = [],
): BootstrapDto {
  const workItems = ids.map((id) => ({
    id,
    repositoryId: 'repository-c',
    sourceType: 'receipt',
    sourceRef: `receipt:${id}`,
    title: items[id].title,
    claim: `${items[id].title} is complete.`,
    sourceLabel: 'Codex run',
    updatedAt: recordedAt,
    snapshotFingerprint: fingerprint,
    humanVerdict: verdicts.filter((verdict) => verdict.workItemId === id).at(-1)?.decision ?? null,
    claimHash: items[id].claimHash,
    removedAt: removed.has(id) ? recordedAt : null,
    removedReason: removed.has(id) ? 'Added by mistake.' : null,
  }));
  return {
    mode: 'local',
    csrfToken: 'token',
    sourceIssues: [],
    roots: [],
    repositories: [
      {
        id: 'repository-c',
        path: '/work/revision-c',
        name: 'revision-c',
        removedAt: null,
        removedReason: null,
        snapshot: {
          repositoryId: 'repository-c',
          head: 'c'.repeat(40),
          branch: 'main',
          statusEntries: [],
          worktreeHash: 'd'.repeat(64),
          diffStats: {
            changedFiles: 0,
            additions: 0,
            deletions: 0,
            binaryFiles: 0,
            untrackedFiles: 0,
          },
          fingerprint,
          contractVersion: 'default-v1',
          checkDefinitionVersion: 'e'.repeat(64),
          capturedAt: recordedAt,
        },
        updatedAt: recordedAt,
      },
    ],
    receipts: [],
    workItems: workItems.filter((item) => !removed.has(item.id)),
    removed: {
      roots: [],
      repositories: [],
      workItems: workItems.filter((item) => removed.has(item.id)),
    },
    contracts: [],
    checks,
    evidence: [],
    // Newest first, as the service lists them.
    verdicts: [...verdicts].reverse(),
    signingKey: { keyId: 'e'.repeat(64) },
    readiness: Object.fromEntries(
      ids.filter((id) => !removed.has(id)).map((id) => [id, readiness]),
    ),
  };
}

/** Answers the page's requests as its service would, and holds an answer back when a test asks. */
function fakeService(
  ids: ItemId[] = ['work-c'],
  checks: CheckDto[] = [],
  { failFirstBootstrap = false } = {},
) {
  let verdicts: VerdictDto[] = [];
  let bootstrapAnswers = 0;
  const removed = new Set<string>();
  const held = new Map<'bootstrap' | 'verdict', { arrived: () => void; answer: Promise<void> }>();

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const hold = (kind: 'bootstrap' | 'verdict') => {
    let arrived = () => {};
    let answer = () => {};
    const request = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    held.set(kind, {
      arrived,
      answer: new Promise<void>((resolve) => {
        answer = resolve;
      }),
    });
    return { request, answer };
  };

  const waitIfHeld = async (kind: 'bootstrap' | 'verdict') => {
    const wait = held.get(kind);
    held.delete(kind);
    if (wait) {
      wait.arrived();
      await wait.answer;
    }
  };

  // The runs still going, each with the way its check ends, and every cancel the page sent.
  const runs = new Map<string, () => void>();
  const cancels: string[] = [];

  let loseNextVerdictAnswer = false;
  let dropNextVerdict = false;
  const record = (
    workItemId: ItemId,
    decision: VerdictDto['decision'],
    note: string,
    id = `verdict-${verdicts.length + 1}`,
  ) => {
    const chain = verdicts.filter((verdict) => verdict.workItemId === workItemId);
    const verdict: VerdictDto = {
      id,
      workItemId,
      decision,
      note,
      decidedAt: recordedAt,
      snapshotFingerprint: fingerprint,
      overrideReason: null,
      sequence: chain.length + 1,
      previousVerdictId: chain.at(-1)?.id ?? null,
      claimHash: items[workItemId].claimHash,
    };
    verdicts = [...verdicts, verdict];
    return verdict;
  };

  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/v1/bootstrap') {
      bootstrapAnswers += 1;
      // What Vite's proxy answers for a service that has not started yet.
      if (failFirstBootstrap && bootstrapAnswers === 1) return new Response('', { status: 502 });
      await waitIfHeld('bootstrap');
      return json(workspace(verdicts, ids, removed, checks));
    }
    const action = /^\/api\/v1\/work-items\/(work-[cd])\/(remove|verdicts)$/u.exec(url);
    const workItemId = action?.[1] as ItemId | undefined;
    if (workItemId && ids.includes(workItemId) && init?.method === 'POST') {
      if (action?.[2] === 'remove') {
        removed.add(workItemId);
        return json({ workItem: { id: workItemId } });
      }
      if (dropNextVerdict) {
        dropNextVerdict = false;
        // What Vite's proxy answers while the service is down: the verdict never reaches it.
        return new Response('', { status: 502 });
      }
      const { id, decision, note } = JSON.parse(String(init.body)) as Pick<
        VerdictDto,
        'id' | 'decision' | 'note'
      >;
      // A removed work item refuses every verdict, before the look for its id, as the service does.
      if (removed.has(workItemId)) {
        return json(
          {
            error: 'record_removed',
            message: `The work item "${items[workItemId].title}" was removed. Put it back under Removed first.`,
          },
          409,
        );
      }
      // The same id sent again is the verdict already recorded, as the service answers it, and another verdict
      // when its work item, decision or note changed.
      const before = verdicts.find((verdict) => verdict.id === id);
      if (before) {
        return before.workItemId === workItemId &&
          before.decision === decision &&
          before.note === note
          ? json({ verdict: before, readiness }, 200)
          : json(
              { error: 'verdict_conflict', reason: 'sent-changed', message: 'Sent changed.' },
              409,
            );
      }
      const verdict = record(workItemId, decision, note, id);
      await waitIfHeld('verdict');
      if (loseNextVerdictAnswer) {
        loseNextVerdictAnswer = false;
        // What Vite's proxy answers when the service stops before its answer goes out.
        return new Response('', { status: 502 });
      }
      return json({ verdict, readiness }, 201);
    }
    // A run lasts until its check ends or the page cancels it, and the service answers the run request then.
    const run = /^\/api\/v1\/checks\/[^/]+\/run$/u.exec(url);
    if (run && init?.method === 'POST') {
      const { runId } = JSON.parse(String(init.body)) as { runId: string };
      await new Promise<void>((resolve) => runs.set(runId, resolve));
      runs.delete(runId);
      return json({ runId, evidence: { id: `evidence-${runId}` } });
    }
    const cancel = /^\/api\/v1\/check-runs\/([^/]+)\/cancel$/u.exec(url);
    if (cancel?.[1] && init?.method === 'POST') {
      const end = runs.get(cancel[1]);
      cancels.push(cancel[1]);
      if (!end) {
        return json(
          { error: 'check_run_not_active', message: 'The check is no longer running.' },
          404,
        );
      }
      end();
      return json({ cancelled: true }, 202);
    }
    return json({ error: 'not_found' }, 404);
  });

  return {
    fetch,
    /** A work item removed from another tab or window. */
    removeElsewhere: (workItemId: ItemId) => removed.add(workItemId),
    /** A work item put back from another tab or window. */
    putBackElsewhere: (workItemId: ItemId) => removed.delete(workItemId),
    /** A verdict recorded from another tab or window. */
    recordElsewhere: (decision: VerdictDto['decision']) =>
      record('work-c', decision, 'Recorded from another window.'),
    /** Holds the next bootstrap request: `request` settles when it arrives, and `answer` lets it return. */
    holdNextBootstrap: () => hold('bootstrap'),
    /** Records the next verdict, then holds the answer to it in the same way. */
    holdNextVerdictAnswer: () => hold('verdict'),
    /** Records the next verdict, and its answer never reaches the page. */
    loseNextVerdictAnswer: () => {
      loseNextVerdictAnswer = true;
    },
    /** The next verdict never reaches the service, and nothing is recorded. */
    dropNextVerdict: () => {
      dropNextVerdict = true;
    },
    /** The verdicts recorded so far. */
    recorded: () => verdicts,
    /** How many runs are still going. */
    running: () => runs.size,
    /** Ends the runs still going, as their checks finish. */
    finishRuns: () => {
      for (const end of runs.values()) end();
    },
    /** The run ids the page asked to cancel. */
    cancels: () => cancels,
  };
}

describe('a verdict dialog on a page with its service', () => {
  it('does not take the verdict it recorded for another one while its own refresh is slow', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(
      within(dialog).getByLabelText('Decision note'),
      'Regression test added and the check passes.',
    );
    // Once the verdict is recorded, the dialog asks for the workspace again, and that answer is slow.
    const reload = service.holdNextBootstrap();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    await act(() => reload.request);

    // The page's 15-second refresh answers first, with the verdict this dialog recorded.
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(await screen.findByText('accepted')).toBeTruthy();
    expect(within(dialog).queryByText(/Another verdict/u)).toBeNull();

    await act(async () => reload.answer());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not take the verdict it recorded for another one while the answer is on its way', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(within(dialog).getByLabelText('Decision note'), 'Reviewed the change.');
    // The service records the verdict, and its answer is slow to reach the page.
    const answer = service.holdNextVerdictAnswer();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    await act(() => answer.request);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(await screen.findByText('accepted')).toBeTruthy();
    expect(within(dialog).queryByText(/Another verdict/u)).toBeNull();

    await act(async () => answer.answer());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('still stops the decision when another verdict is recorded while it is open', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    service.recordElsewhere('rejected');
    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(
      await within(dialog).findByText(/Another verdict was recorded after this dialog opened/u),
    ).toBeTruthy();
    expect(
      (within(dialog).getByRole('button', { name: 'Record acceptance' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});

/** Lets the steps an answer sets off run, among them any that would close a dialog. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

/**
 * Selects D once the closed dialog has handed focus back, and waits until D's review has replaced C's and taken
 * focus, as it does 240 ms after a selection.
 */
async function goToItemD(user: ReturnType<typeof userEvent.setup>) {
  await settle();
  await user.click(screen.getByRole('button', { name: /Revision item D/u }));
  await screen.findByRole('heading', { name: 'Revision item D' });
  // A focus change is no change to the page, which is what these waits watch, so this one waits out the timer.
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(document.activeElement?.id).toBe('review-detail');
}

describe('a verdict whose answer never reached the page', () => {
  it('says it is recorded once the next refresh shows it', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(within(dialog).getByLabelText('Decision note'), 'Reviewed the change.');
    service.loseNextVerdictAnswer();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(await within(dialog).findByText('The local service did not answer.')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(await within(dialog).findByText(/The verdict is recorded/u)).toBeTruthy();
    expect(within(dialog).queryByText(/Another verdict/u)).toBeNull();
    expect(service.recorded()).toHaveLength(1);
  });

  it('records it once when it is sent again before the page knows', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(within(dialog).getByLabelText('Decision note'), 'Reviewed the change.');
    service.loseNextVerdictAnswer();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(await within(dialog).findByText('The local service did not answer.')).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(service.recorded()).toHaveLength(1);
    expect(await screen.findByText('accepted')).toBeTruthy();
  });

  it('refuses an edited verdict sent again under its id, and says the first one is recorded', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    const note = within(dialog).getByLabelText('Decision note');
    await user.type(note, 'Reviewed the change.');
    service.loseNextVerdictAnswer();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(await within(dialog).findByText('The local service did not answer.')).toBeTruthy();

    // The reviewer edits the note before sending again; the service holds the first one under that id.
    await user.type(note, ' And the tests.');
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));

    expect(await within(dialog).findByText('Sent changed.')).toBeTruthy();
    expect(service.recorded().map((verdict) => verdict.note)).toEqual(['Reviewed the change.']);

    // The next refresh shows the verdict on record, which holds the note as it was first sent.
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(
      await within(dialog).findByText(/recorded as it was sent, before your later edits/u),
    ).toBeTruthy();
  });

  it('gives each opening of the dialog an id of its own', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Request changes' }));
    const first = screen.getByRole('dialog', { name: 'Request changes' });
    await user.type(within(first).getByLabelText('Decision note'), 'Tighten the tests.');
    await user.click(within(first).getByRole('button', { name: 'Record request' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    const second = screen.getByRole('dialog', { name: 'Reject this work' });
    await user.type(within(second).getByLabelText('Decision note'), 'Not this way.');
    await user.click(within(second).getByRole('button', { name: 'Record rejection' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Both ids come from the page; the stand-in service numbers a verdict sent without one.
    const recorded = service.recorded();
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
    expect(recorded.map((verdict) => verdict.decision)).toEqual(['changes-requested', 'rejected']);
    expect(recorded[0]?.id).toMatch(uuid);
    expect(recorded[1]?.id).toMatch(uuid);
    expect(recorded[1]?.id).not.toBe(recorded[0]?.id);
  });

  it('still says it is recorded after a verdict from another window follows it', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(within(dialog).getByLabelText('Decision note'), 'Reviewed the change.');
    service.loseNextVerdictAnswer();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(await within(dialog).findByText('The local service did not answer.')).toBeTruthy();
    service.recordElsewhere('rejected');

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(
      await within(dialog).findByText(
        'The verdict is recorded. Close this dialog to see it in the review.',
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText('The local service did not answer.')).toBeNull();
  });

  it('says where a recorded verdict went when its work item is removed meanwhile', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(within(dialog).getByLabelText('Decision note'), 'Reviewed the change.');
    service.loseNextVerdictAnswer();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(await within(dialog).findByText('The local service did not answer.')).toBeTruthy();
    service.removeElsewhere('work-c');

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(
      await within(dialog).findByText(
        'The verdict is recorded. This work item was removed after this dialog opened; you can find it under Removed.',
      ),
    ).toBeTruthy();
  });

  it('reads a verdict sent again after its work item was removed as recorded at the next refresh', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(within(dialog).getByLabelText('Decision note'), 'Reviewed the change.');
    service.loseNextVerdictAnswer();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(await within(dialog).findByText('The local service did not answer.')).toBeTruthy();
    // Another window removes the work item before the page's refresh, and the verdict is sent again.
    service.removeElsewhere('work-c');
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(
      await within(dialog).findByText(
        'The work item "Revision item C" was removed. Put it back under Removed first.',
      ),
    ).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(
      await within(dialog).findByText(
        'The verdict is recorded. This work item was removed after this dialog opened; you can find it under Removed.',
      ),
    ).toBeTruthy();
    expect(service.recorded()).toHaveLength(1);
  });

  it('says what changed when a verdict that never reached the service meets one from another window', async () => {
    const service = fakeService();
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const dialog = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(within(dialog).getByLabelText('Decision note'), 'Reviewed the change.');
    service.dropNextVerdict();
    await user.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(await within(dialog).findByText('The local service did not answer.')).toBeTruthy();
    service.recordElsewhere('rejected');

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(
      await within(dialog).findByText(
        'Another verdict was recorded after this dialog opened. Close this dialog and review the current state before deciding.',
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText('The local service did not answer.')).toBeNull();
    expect(service.recorded().map((verdict) => verdict.note)).toEqual([
      'Recorded from another window.',
    ]);
  });
});

describe('a dialog closed before its answer lands', () => {
  // A review leaves through an exit animation before the next one enters; these tests switch reviews with animations
  // skipped, as main.tsx does on a device set to reduce motion.
  beforeEach(() => {
    MotionGlobalConfig.skipAnimations = true;
    // jsdom lays nothing out; here the review counts as on screen, as it is on a desktop or a phone showing it.
    Object.defineProperty(HTMLElement.prototype, 'checkVisibility', {
      configurable: true,
      value: () => true,
    });
  });
  afterEach(() => {
    MotionGlobalConfig.skipAnimations = false;
    Reflect.deleteProperty(HTMLElement.prototype, 'checkVisibility');
  });

  it('leaves a verdict dialog for another work item as it is, with what was typed in it', async () => {
    const service = fakeService(['work-c', 'work-d']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Accept work' }));
    const first = screen.getByRole('dialog', { name: 'Accept this work' });
    await user.type(within(first).getByLabelText('Decision note'), 'Reviewed the change.');
    // The verdict on C is recorded and the refresh after it is slow, so the reviewer closes the dialog and goes on to D.
    const reload = service.holdNextBootstrap();
    await user.click(within(first).getByRole('button', { name: 'Record acceptance' }));
    await act(() => reload.request);
    await user.click(within(first).getByRole('button', { name: 'Cancel' }));
    await goToItemD(user);
    await user.click(screen.getByRole('button', { name: 'Request changes' }));
    const second = screen.getByRole('dialog', { name: 'Request changes' });
    await user.type(within(second).getByLabelText('Decision note'), 'Cover the empty case.');

    await act(async () => reload.answer());
    const rowC = screen.getByRole('button', { name: /Revision item C/u });
    expect(await within(rowC).findByText('Decided')).toBeTruthy();
    await settle();

    const open = screen.getByRole('dialog', { name: 'Request changes' });
    expect(within(open).getByLabelText<HTMLTextAreaElement>('Decision note').value).toBe(
      'Cover the empty case.',
    );
    expect(within(open).queryByText(/after this dialog opened/u)).toBeNull();
    expect(
      within(open).getByRole<HTMLButtonElement>('button', { name: 'Record request' }).disabled,
    ).toBe(false);
  });

  it('leaves a removal dialog for another work item as it is when the first removal lands', async () => {
    const service = fakeService(['work-c', 'work-d']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Remove work item' }));
    const first = screen.getByRole('dialog', { name: 'Remove this work item' });
    await user.type(within(first).getByLabelText('Why it is removed'), 'Added by mistake.');
    const reload = service.holdNextBootstrap();
    await user.click(within(first).getByRole('button', { name: 'Remove work item' }));
    await act(() => reload.request);
    await user.click(within(first).getByRole('button', { name: 'Keep it' }));
    await goToItemD(user);
    await user.click(screen.getByRole('button', { name: 'Remove work item' }));
    const second = screen.getByRole('dialog', { name: 'Remove this work item' });
    await user.type(within(second).getByLabelText('Why it is removed'), 'A duplicate.');

    await act(async () => reload.answer());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Revision item C/u })).toBeNull(),
    );
    await settle();

    const open = screen.getByRole('dialog', { name: 'Remove this work item' });
    expect(within(open).getByText('Revision item D')).toBeTruthy();
    expect(within(open).getByLabelText<HTMLTextAreaElement>('Why it is removed').value).toBe(
      'A duplicate.',
    );
    expect(
      within(open).getByRole<HTMLButtonElement>('button', { name: 'Remove work item' }).disabled,
    ).toBe(false);
  });

  it('says so in a removal dialog opened again for a work item the first removal took', async () => {
    const service = fakeService(['work-c', 'work-d']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Remove work item' }));
    const first = screen.getByRole('dialog', { name: 'Remove this work item' });
    await user.type(within(first).getByLabelText('Why it is removed'), 'Added by mistake.');
    const reload = service.holdNextBootstrap();
    await user.click(within(first).getByRole('button', { name: 'Remove work item' }));
    await act(() => reload.request);
    await user.click(within(first).getByRole('button', { name: 'Keep it' }));
    await settle();
    await user.click(screen.getByRole('button', { name: 'Remove work item' }));
    const second = screen.getByRole('dialog', { name: 'Remove this work item' });
    await user.type(within(second).getByLabelText('Why it is removed'), 'A duplicate.');

    await act(async () => reload.answer());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Revision item C/u })).toBeNull(),
    );
    await settle();

    const open = screen.getByRole('dialog', { name: 'Remove this work item' });
    expect(within(open).getByText(/removed after this dialog opened/u)).toBeTruthy();
    expect(
      within(open).getByRole<HTMLButtonElement>('button', { name: 'Remove work item' }).disabled,
    ).toBe(true);
  });
  it('keeps focus in a dialog opened right after a work item is selected', async () => {
    const service = fakeService(['work-c', 'work-d']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('button', { name: 'Accept work' });

    // The review takes focus 240 ms after a selection. That move is held here and runs once the reviewer has opened a
    // dialog and typed, so a slow run cannot let it land before the dialog opens.
    const held: Array<() => void> = [];
    const realSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      callback: TimerHandler,
      delay?: number,
      ...rest: unknown[]
    ) => {
      if (delay === 240 && typeof callback === 'function') {
        held.push(callback as () => void);
        return 0;
      }
      return realSetTimeout(callback, delay, ...rest);
    }) as typeof window.setTimeout);
    await user.click(screen.getByRole('button', { name: /Revision item D/u }));
    await screen.findByRole('heading', { name: 'Revision item D' });
    await user.click(screen.getByRole('button', { name: 'Request changes' }));
    const dialog = screen.getByRole('dialog', { name: 'Request changes' });
    const note = within(dialog).getByLabelText<HTMLTextAreaElement>('Decision note');
    await user.type(note, 'Cover the empty case.');
    expect(held.length).toBeGreaterThan(0);
    act(() => held.splice(0).forEach((run) => run()));

    expect(note.value).toBe('Cover the empty case.');
    expect(document.activeElement).toBe(note);
  });
  it('keeps a replacement form and its text when the last work item leaves meanwhile', async () => {
    const service = fakeService(['work-c'], [unitTests]);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: /Manage checks/u }));
    await user.click(screen.getByRole('button', { name: 'Replace Unit tests' }));
    const form = screen.getByRole('dialog', { name: 'Replace Unit tests' });
    await user.type(within(form).getByLabelText('Why it changes'), 'It needs a setup step.');

    // Another window removes the only work item, and the page's next refresh shows the empty workspace.
    service.removeElsewhere('work-c');
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(await screen.findByRole('heading', { name: 'Nothing to review' })).toBeTruthy();

    const open = screen.getByRole('dialog', { name: 'Replace Unit tests' });
    expect(within(open).getByLabelText<HTMLTextAreaElement>('Why it changes').value).toBe(
      'It needs a setup step.',
    );
  });

  it('keeps the view on another work item when a removal lands after its dialog closed', async () => {
    const service = fakeService(['work-c', 'work-d']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    const { container } = render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Remove work item' }));
    const removal = screen.getByRole('dialog', { name: 'Remove this work item' });
    await user.type(within(removal).getByLabelText('Why it is removed'), 'Added by mistake.');
    const reload = service.holdNextBootstrap();
    await user.click(within(removal).getByRole('button', { name: 'Remove work item' }));
    await act(() => reload.request);
    await user.click(within(removal).getByRole('button', { name: 'Keep it' }));
    await goToItemD(user);
    // A phone shows one pane at a time; selecting D showed its review.
    const shell = container.querySelector('.app-shell');
    expect(shell?.classList.contains('mobile-detail')).toBe(true);

    await act(async () => reload.answer());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Revision item C/u })).toBeNull(),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));

    expect(shell?.classList.contains('mobile-detail')).toBe(true);
    expect(document.activeElement?.id).toBe('review-detail');
  });

  it('closes a new check form whose work item leaves, so it does not open again by itself', async () => {
    const service = fakeService(['work-c']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Approve a check' }));
    expect(screen.getByRole('dialog', { name: /check/iu })).toBeTruthy();

    // Another window removes the only work item, then puts it back.
    service.removeElsewhere('work-c');
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(await screen.findByRole('heading', { name: 'Nothing to review' })).toBeTruthy();
    service.putBackElsewhere('work-c');
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(await screen.findByRole('heading', { name: 'Revision item C' })).toBeTruthy();
    await settle();

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('moves the view on when the operator stayed on the work item a late removal took', async () => {
    const service = fakeService(['work-c', 'work-d']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    const { container } = render(<App />);

    // On a phone the operator opens C's review from the inbox.
    await user.click(await screen.findByRole('button', { name: /Revision item C/u }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await user.click(screen.getByRole('button', { name: 'Remove work item' }));
    const removal = screen.getByRole('dialog', { name: 'Remove this work item' });
    await user.type(within(removal).getByLabelText('Why it is removed'), 'Added by mistake.');
    const reload = service.holdNextBootstrap();
    await user.click(within(removal).getByRole('button', { name: 'Remove work item' }));
    await act(() => reload.request);
    await user.click(within(removal).getByRole('button', { name: 'Keep it' }));
    // Closing the dialog hands focus back to the review's Remove button, where the operator stays.
    await settle();
    const shell = container.querySelector('.app-shell');
    expect(shell?.classList.contains('mobile-detail')).toBe(true);

    await act(async () => reload.answer());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Revision item C/u })).toBeNull(),
    );

    // As when the dialog is still open: a phone shows the inbox, where the next item waits.
    expect(shell?.classList.contains('mobile-inbox')).toBe(true);
  });

  it('moves the view on when the 15-second refresh takes the review the operator stayed on', async () => {
    const service = fakeService(['work-c', 'work-d']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    const { container } = render(<App />);

    await user.click(await screen.findByRole('button', { name: /Revision item C/u }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await user.click(screen.getByRole('button', { name: 'Remove work item' }));
    const removal = screen.getByRole('dialog', { name: 'Remove this work item' });
    await user.type(within(removal).getByLabelText('Why it is removed'), 'Added by mistake.');
    const reload = service.holdNextBootstrap();
    await user.click(within(removal).getByRole('button', { name: 'Remove work item' }));
    await act(() => reload.request);
    await user.click(within(removal).getByRole('button', { name: 'Keep it' }));
    await settle();
    const shell = container.querySelector('.app-shell');
    expect(shell?.classList.contains('mobile-detail')).toBe(true);

    // The page's own refresh arrives before the removal's, with the removal in it.
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Revision item C/u })).toBeNull(),
    );
    expect(shell?.classList.contains('mobile-inbox')).toBe(true);
    await act(async () => reload.answer());
    await settle();
    expect(shell?.classList.contains('mobile-inbox')).toBe(true);
  });

  it('keeps the view when the operator went to the search before the removal landed', async () => {
    const service = fakeService(['work-c', 'work-d']);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    const { container } = render(<App />);

    await user.click(await screen.findByRole('button', { name: /Revision item C/u }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await user.click(screen.getByRole('button', { name: 'Remove work item' }));
    const removal = screen.getByRole('dialog', { name: 'Remove this work item' });
    await user.type(within(removal).getByLabelText('Why it is removed'), 'Added by mistake.');
    const reload = service.holdNextBootstrap();
    await user.click(within(removal).getByRole('button', { name: 'Remove work item' }));
    await act(() => reload.request);
    await user.click(within(removal).getByRole('button', { name: 'Keep it' }));
    await settle();
    const search = screen.getByRole('searchbox', { name: 'Search reviews' });
    await user.type(search, 'Revision');
    const shell = container.querySelector('.app-shell');

    await act(async () => reload.answer());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Revision item C/u })).toBeNull(),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));

    expect(shell?.classList.contains('mobile-detail')).toBe(true);
    expect(document.activeElement).toBe(search);
  });

  it('leaves the view alone when live data replaces the demo shown before the service answered', async () => {
    const service = fakeService(['work-c'], [], { failFirstBootstrap: true });
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    const { container } = render(<App />);

    // The first request gets no answer, so the page shows the labeled demo, and the operator opens one of its reviews.
    await user.click(
      await screen.findByRole('button', { name: /Harden workspace export bundles/u }),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    const shell = container.querySelector('.app-shell');
    expect(shell?.classList.contains('mobile-detail')).toBe(true);

    // The service answers at the next refresh; the demo review is no work item that left.
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(await screen.findByRole('heading', { name: 'Revision item C' })).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));

    expect(shell?.classList.contains('mobile-detail')).toBe(true);
  });
});

describe('a check that is running', () => {
  /** The banner above the page while the service is not answering; undefined while it answers. */
  const banner = () =>
    screen
      .queryAllByRole('status')
      .find((node) => node.textContent?.startsWith('Local service unavailable'));
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

  it('can be cancelled until it ends, and the reload after it offers no cancel', async () => {
    const service = fakeService(['work-c'], [unitTests]);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Re-run approved checks' }));
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Cancel check' })).disabled,
    ).toBe(false);
    expect(service.running()).toBe(1);

    // The check ends, and the page asks for the workspace again; that answer is slow, and nothing runs meanwhile.
    const reload = service.holdNextBootstrap();
    await act(async () => service.finishRuns());
    await act(() => reload.request);
    expect(screen.queryByRole('button', { name: 'Cancel check' })).toBeNull();
    expect(button('Working…').disabled).toBe(true);

    await act(async () => reload.answer());
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Re-run approved checks' }))
        .disabled,
    ).toBe(false);
    expect(service.cancels()).toEqual([]);
  });

  it('can still be cancelled while the service is not answering, and the banner says so until it ends', async () => {
    const service = fakeService(['work-c'], [unitTests]);
    vi.stubGlobal('fetch', service.fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Re-run approved checks' }));
    await screen.findByRole('button', { name: 'Cancel check' });

    // The refresh gets no answer for two rounds, as from a service that hangs.
    const silent = service.holdNextBootstrap();
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    await act(() => silent.request);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    await waitFor(() => expect(banner()).toBeTruthy());
    expect(banner()?.textContent).toContain(
      'Actions that need the service return when it answers, but Cancel check stays on for the check in progress. Check that VeriDone is still running.',
    );
    expect(button('Cancel check').disabled).toBe(false);

    // The cancel reaches the service, which ends the run, and the reload after it gets no answer either.
    const reload = service.holdNextBootstrap();
    await user.click(button('Cancel check'));
    await act(() => reload.request);
    expect(service.cancels()).toHaveLength(1);
    expect(service.running()).toBe(0);
    expect(banner()?.textContent).toContain(
      'Actions that need the service return when it answers. Check that VeriDone is still running.',
    );
    expect(banner()?.textContent).not.toContain('Cancel check');
    expect(button('Working…').disabled).toBe(true);

    await act(async () => {
      reload.answer();
      silent.answer();
    });
    await waitFor(() => expect(banner()).toBeUndefined());
    expect(button('Re-run approved checks').disabled).toBe(false);
  });
});
