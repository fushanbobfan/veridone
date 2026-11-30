import { expect, test, type Page } from '@playwright/test';

import type {
  ApprovedRootDto,
  BootstrapDto,
  CheckDto,
  EvidenceDto,
  ReadinessDto,
  RepositoryDto,
  VerdictDto,
  WorkItemDto,
} from '../apps/web/src/api.js';

declare global {
  interface Window {
    layoutFrames: Array<{ ms: number; title: string; sideways: number; barOffset: number }>;
    layoutFramesDone: boolean;
  }
}

// UX-01: the review, the inbox and the workspace explorer fit their boxes on phones, tablets and desktops. The review
// pane's width does not follow the window's: the navigation and the inbox take a share of the window that changes at
// each layout step, so the desktop widths below sit on both sides of each step. The workspace holds long values on
// purpose.

const stamp = '2026-11-01T00:00:00.000Z';

// Up to this window width the inbox and the review take turns, as on a phone.
const onePaneUpTo = 1001;

// A title with no break opportunity, longer than any pane is wide.
const secondTitle = 'SecondWorkItem'.repeat(15).slice(0, 200);

const repository = (id: string, branch: string, statusEntries: string[]): RepositoryDto => ({
  id,
  path: `D:/projects/a-rather-long-folder-name/${id}`,
  name: `${id}-with-a-long-name`,
  snapshot: {
    repositoryId: id,
    head: 'c0ffee1234567890c0ffee1234567890c0ffee12',
    branch,
    statusEntries,
    worktreeHash: 'b'.repeat(64),
    diffStats: {
      changedFiles: 14,
      additions: 1482,
      deletions: 367,
      binaryFiles: 0,
      untrackedFiles: 0,
    },
    fingerprint: `${id}-state`,
    contractVersion: 'default-v1',
    checkDefinitionVersion: 'stand-in',
    capturedAt: stamp,
  },
  updatedAt: stamp,
  removedAt: null,
  removedReason: null,
});

const workItem = (id: string, title: string, repositoryId: string): WorkItemDto => ({
  id,
  repositoryId,
  sourceType: 'manual',
  sourceRef: `manual:${id}`,
  title,
  claim: 'The task is complete, and every test that goes with it passes on a clean checkout.',
  sourceLabel: 'Example agent',
  updatedAt: stamp,
  snapshotFingerprint: `${repositoryId}-state`,
  humanVerdict: null,
  claimHash: 'stand-in',
  removedAt: null,
  removedReason: null,
});

const check = (id: string, repositoryId: string, label: string, kind: string): CheckDto => ({
  id,
  repositoryId,
  label,
  kind,
  executable: 'pnpm',
  args: ['exec', 'vitest', 'run', '--reporter=verbose', 'apps/server/src/a-long-test-file.test.ts'],
  versionArgs: ['--version'],
  scopePaths: [],
  cwdRelative: 'packages/some-package-with-a-long-name/tests/integration',
  timeoutMs: 60_000,
  maxOutputBytes: 1_000_000,
  resolvedExecutable:
    'C:/Users/somebody/AppData/Local/Programs/a-tool-with-a-long-name/bin/tool.exe',
  executableSha256: 'a'.repeat(64),
  definitionHash: 'stand-in',
  approvedAt: stamp,
  setupArgs: [],
  setupTimeoutMs: 60_000,
  retiredAt: null,
  retiredReason: null,
});

const evidence = (id: string, checkId: string, result: string): EvidenceDto => ({
  id,
  workItemId: 'first',
  checkId,
  kind: 'test',
  label: checkId,
  result,
  repositoryId: 'first-repository',
  snapshotFingerprint: 'first-repository-state',
  head: 'c0ffee1234567890c0ffee1234567890c0ffee12',
  contractVersion: 'default-v1',
  checkDefinitionVersion: 'stand-in',
  completedAt: stamp,
  durationMs: 12_345,
  toolVersion: '1.2.3',
  exitCode: result === 'passed' ? 0 : 1,
  invalidReason: null,
  isolation: 'clean-checkout',
  toolPath: 'C:/tools/tool.exe',
  toolSha256: 'd'.repeat(64),
  origin: 'local',
});

const readiness = (fields: Partial<ReadinessDto>): ReadinessDto => ({
  ready: false,
  repositoryIssue: null,
  bound: true,
  bindingFresh: true,
  degraded: false,
  checkCount: 0,
  passingCount: 0,
  evidenceIds: [],
  scopeDeclared: false,
  scopeDriftPaths: [],
  checks: [],
  ...fields,
});

const projectsRoot: ApprovedRootDto = {
  id: 'root',
  path: 'D:/projects/a-rather-long-folder-name/with/several/levels/of/nesting/inside/it',
  label: 'Projects',
  createdAt: stamp,
  status: 'pending',
  missing: true,
  removedAt: null,
  removedReason: null,
};

const acceptedVerdict: VerdictDto = {
  id: 'verdict',
  workItemId: 'second',
  decision: 'accepted',
  note: 'Looks right.',
  decidedAt: stamp,
  snapshotFingerprint: 'an-earlier-state',
  overrideReason: null,
  sequence: 1,
  previousVerdictId: null,
  claimHash: null,
};

const workspace: BootstrapDto = {
  mode: 'local',
  csrfToken: 'stand-in',
  sourceIssues: [],
  roots: [projectsRoot],
  repositories: [
    repository('first-repository', 'feature/a-branch-name-long-enough-to-be-cut-short', [
      ' M apps/server/src/packet.ts',
      ' M apps/server/src/workspace.ts',
    ]),
    repository('second-repository', 'main', []),
  ],
  receipts: [],
  workItems: [
    workItem('first', 'First work item', 'first-repository'),
    workItem('second', secondTitle, 'second-repository'),
  ],
  removed: { roots: [], repositories: [], workItems: [] },
  contracts: [
    {
      id: 'default-v1',
      version: 'default-v1',
      title: 'Default acceptance contract',
      criteria: [
        { id: 'provenance', title: 'Source parses with preserved provenance', required: true },
        { id: 'scope', title: 'Changed files remain inside declared scope', required: false },
      ],
      createdAt: stamp,
    },
  ],
  checks: [
    check('unit', 'first-repository', 'Unit tests of the server, every one of them', 'test'),
    check('secrets', 'first-repository', 'Secret scan', 'security'),
    check('types', 'first-repository', 'Type check', 'static-analysis'),
    check('second-unit', 'second-repository', 'Unit tests', 'test'),
  ],
  evidence: [evidence('unit-run', 'unit', 'failed'), evidence('secrets-run', 'secrets', 'passed')],
  verdicts: [acceptedVerdict],
  signingKey: { keyId: 'stand-in' },
  readiness: {
    first: readiness({
      checkCount: 3,
      passingCount: 1,
      evidenceIds: ['unit-run', 'secrets-run'],
      scopeDeclared: true,
      scopeDriftPaths: ['apps/server/src/packet.ts', 'apps/server/src/workspace.ts'],
      checks: [
        { checkId: 'unit', state: 'failed', evidenceId: 'unit-run' },
        { checkId: 'secrets', state: 'passed', evidenceId: 'secrets-run' },
        { checkId: 'types', state: 'missing', evidenceId: null },
      ],
    }),
    second: readiness({
      ready: true,
      checkCount: 1,
      passingCount: 1,
      checks: [{ checkId: 'second-unit', state: 'passed', evidenceId: null }],
    }),
  },
};

// The explorer shows what a person or a folder name supplies: a root's label, a repository's folder name and branch, a
// check's label, a contract restored from a backup, a work item's title, and the reasons for removals and retirements.
// Some below have no break opportunity and are as long as the service takes them; others are one word, narrower than a
// card's first line but wider than a name's share of it beside a long note.
const unbroken = (seed: string, length: number) =>
  seed.repeat(Math.ceil(length / seed.length)).slice(0, length);
const oneWord = 'repository_name_part_rep';
const longRootLabel = unbroken('ProjectsFolder', 120);
const longRepositoryName = unbroken('RepositoryFolder', 120);
const removedTitle = unbroken('RemovedWorkItemTitle', 300);
const removedAt = '2026-11-02T00:00:00.000Z';

const explorerWorkspace: BootstrapDto = {
  ...workspace,
  sourceIssues: [
    {
      repositoryId: 'second-repository',
      message: `VeriDone cannot read the repository ${longRepositoryName}. Its root ${longRootLabel} was removed. Put it back under Removed.`,
    },
  ],
  roots: [
    { ...projectsRoot, label: longRootLabel, onlyCovers: ['second-repository'] },
    { ...projectsRoot, id: 'one-word-root', label: oneWord },
  ],
  repositories: [
    {
      ...repository('first-repository', 'feature/a-branch-name-long-enough-to-be-cut-short', []),
      name: oneWord,
    },
    {
      ...repository('second-repository', unbroken('FeatureBranch', 120), []),
      name: longRepositoryName,
    },
  ],
  removed: {
    roots: [
      {
        ...projectsRoot,
        id: 'removed-root',
        label: unbroken('RemovedRootLabel', 120),
        status: 'approved',
        missing: false,
        removedAt,
        removedReason: unbroken('RootRemovalReason', 2000),
      },
    ],
    repositories: [
      {
        ...repository('removed-repository', 'main', []),
        name: unbroken('RemovedRepositoryFolder', 120),
        removedAt,
        removedReason: unbroken('RepositoryRemovalReason', 2000),
      },
    ],
    workItems: [
      {
        ...workItem('removed', removedTitle, 'first-repository'),
        removedAt,
        removedReason: unbroken('WorkItemRemovalReason', 2000),
      },
      {
        ...workItem('removed-word', oneWord, 'first-repository'),
        removedAt,
        removedReason: 'A duplicate of another run.',
      },
    ],
  },
  contracts: [
    ...workspace.contracts,
    {
      id: 'restored',
      version: unbroken('RestoredVersion', 60),
      title: unbroken('RestoredContractTitle', 200),
      criteria: [
        { id: 'long', title: unbroken('CriterionTitleWithoutSpaces', 300), required: true },
        { id: 'word', title: oneWord, required: false },
        { id: 'wide-word', title: unbroken('criterion_name_part_', 40), required: true },
      ],
      createdAt: stamp,
    },
  ],
  checks: [
    ...workspace.checks,
    check('long-label', 'first-repository', unbroken('UnitTestsOfTheServer', 200), 'test'),
    check('one-word', 'first-repository', oneWord, 'static-analysis'),
    {
      ...check('retired', 'second-repository', 'Old secret scan', 'security'),
      retiredAt: removedAt,
      retiredReason: unbroken('RetirementReason', 2000),
    },
  ],
  verdicts: [
    ...workspace.verdicts,
    ...['removed', 'removed-word'].map((workItemId, index) => ({
      ...acceptedVerdict,
      id: `verdict-${workItemId}`,
      workItemId,
      decision: 'rejected' as const,
      sequence: index + 2,
    })),
  ],
};

async function openWorkspace(page: Page, width: number, height: number, body = workspace) {
  await page.setViewportSize({ width, height });
  await page.route('**/api/v1/bootstrap', (route) => route.fulfill({ json: body }));
  await page.goto('/');
  await page.getByRole('button', { name: /First work item/u }).click();
  await expect(page.getByRole('heading', { name: 'First work item' })).toBeVisible();
  // The review takes focus 240 ms after it opens, and on a phone Chromium and WebKit scroll the page with it, so a press
  // before then can land where a button was.
  await expect(page.locator('#review-detail')).toBeFocused();
  // Text is measured in the page's own fonts.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** What runs past the review's column, which ends where the review's padding begins, or past the window for the bar. */
function measureReview() {
  const shell = document.querySelector<HTMLElement>('.app-shell');
  const pane = document.querySelector<HTMLElement>('.review-detail');
  const inner = document.querySelector<HTMLElement>('.detail-inner');
  const bar = document.querySelector<HTMLElement>('.decision-dock');
  const scroller = document.scrollingElement;
  if (!shell || !pane || !inner || !bar || !scroller) return 'no review on the page';
  // The window less a classic scrollbar, which `innerWidth` counts.
  const windowEdge = document.documentElement.clientWidth;
  const edge = Math.min(
    pane.getBoundingClientRect().left + pane.clientWidth,
    windowEdge,
    inner.getBoundingClientRect().right - parseFloat(getComputedStyle(inner).paddingRight),
  );
  const name = (node: Element) =>
    `${node.tagName.toLowerCase()}.${String(node.getAttribute('class') ?? '').replace(/ +/gu, '.')}`;
  const past = (nodes: Element[], limit: number) =>
    nodes
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.right > limit + 0.5;
      })
      .map(name)
      .slice(0, 5);
  const inFlow = [...inner.querySelectorAll('*')].filter((node) => !bar.contains(node));
  return {
    paneSideways: pane.scrollWidth - pane.clientWidth,
    pageSideways: scroller.scrollWidth - scroller.clientWidth,
    // The shell clips what passes the window; focus moving to the review can scroll the shell and take the navigation
    // out of view.
    shellSideways: shell.scrollWidth - shell.clientWidth,
    pastColumn: past(inFlow, edge),
    barPastWindow: past([...bar.querySelectorAll('*')], windowEdge),
  };
}

const fits = {
  paneSideways: 0,
  pageSideways: 0,
  shellSideways: 0,
  pastColumn: [],
  barPastWindow: [],
};

/** What runs past the inbox's column or the window, and how far the inbox or the page scrolls sideways. */
function measureInbox() {
  const panel = document.querySelector<HTMLElement>('.inbox-panel');
  const scroller = document.scrollingElement;
  if (!panel || !scroller || panel.getBoundingClientRect().width === 0)
    return 'no inbox on the page';
  const edge = Math.min(
    panel.getBoundingClientRect().left + panel.clientWidth,
    document.documentElement.clientWidth,
  );
  return {
    inboxSideways: panel.scrollWidth - panel.clientWidth,
    pageSideways: scroller.scrollWidth - scroller.clientWidth,
    pastColumn: [...panel.querySelectorAll('*')]
      .filter((node) => {
        const box = node.getBoundingClientRect();
        // The filters scroll sideways on a phone, so the ones they hold may sit past the edge.
        return (
          box.width > 0 && box.right > edge + 0.5 && !node.parentElement?.closest('.filter-strip')
        );
      })
      .map(
        (node) =>
          `${node.tagName.toLowerCase()}.${String(node.getAttribute('class') ?? '').replace(/ +/gu, '.')}`,
      )
      .slice(0, 5),
  };
}

const inboxFits = { inboxSideways: 0, pageSideways: 0, pastColumn: [] };

/** Records, every frame, how far the pane or the page scrolls sideways and how far the decision bar is off its place. */
function recordFrames() {
  window.layoutFrames = [];
  window.layoutFramesDone = false;
  const start = performance.now();
  const frame = () => {
    const shell = document.querySelector<HTMLElement>('.app-shell');
    const pane = document.querySelector<HTMLElement>('.review-detail');
    const bar = document.querySelector<HTMLElement>('.decision-dock');
    const scroller = document.scrollingElement;
    // While the inbox covers a phone's screen the review has no box, and between two reviews there is a frame with none.
    if (shell && pane && bar && scroller && bar.getBoundingClientRect().height > 0) {
      window.layoutFrames.push({
        ms: performance.now() - start,
        title: pane.querySelector('h2')?.textContent ?? '',
        sideways: Math.max(
          shell.scrollWidth - shell.clientWidth,
          pane.scrollWidth - pane.clientWidth,
          scroller.scrollWidth - scroller.clientWidth,
        ),
        barOffset: Math.round(Math.abs(window.innerHeight - bar.getBoundingClientRect().bottom)),
      });
    }
    if (!window.layoutFramesDone && performance.now() - start < 30_000)
      requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const settled = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const inner = document.querySelector('.detail-inner');
        return inner ? getComputedStyle(inner).opacity : 'none';
      }),
    )
    .toBe('1');

for (const width of [
  360, 768, 861, 900, 960, 1001, 1002, 1024, 1100, 1240, 1280, 1366, 1440, 1450, 1536, 1920,
]) {
  test(`the review and the inbox fit ${width} px, at rest and while the review changes`, async ({
    page,
  }) => {
    await openWorkspace(page, width, 800);
    await settled(page);
    expect(await page.evaluate(measureReview)).toEqual(fits);

    // A change of work item animates the review; nothing may leave its place meanwhile, the decision bar included.
    await page.evaluate(recordFrames);
    if (width <= onePaneUpTo) {
      await page.getByRole('button', { name: 'Review inbox' }).click();
      expect(await page.evaluate(measureInbox)).toEqual(inboxFits);
    }
    await page.getByRole('button', { name: secondTitle }).click();
    await expect(page.getByRole('heading', { name: secondTitle })).toBeVisible();
    // The recording spans the change: it starts on the first review and runs until the second has been on screen for
    // longer than its 220 ms fade.
    await expect
      .poll(() =>
        page.evaluate((title) => {
          const shown = window.layoutFrames.filter((frame) => frame.title === title);
          return (shown.at(-1)?.ms ?? 0) - (shown[0]?.ms ?? 0);
        }, secondTitle),
      )
      .toBeGreaterThan(400);
    const frames = await page.evaluate(() => {
      window.layoutFramesDone = true;
      return window.layoutFrames;
    });
    expect(frames[0]?.title).toBe('First work item');
    expect({
      widest: Math.max(...frames.map((frame) => frame.sideways)),
      barMoved: Math.max(...frames.map((frame) => frame.barOffset)),
    }).toEqual({ widest: 0, barMoved: 0 });
    expect(await page.evaluate(measureReview)).toEqual(fits);
    if (width > onePaneUpTo) expect(await page.evaluate(measureInbox)).toEqual(inboxFits);
  });
}

/**
 * In the explorer: how far the dialog, its panel and the page scroll sideways, the words and boxes that run past their
 * card (or past the panel, outside the cards), the words cut across two lines although the row they sit in has room for
 * them, and the notes and tags placed against the rule. A row is a card's first line (a name and the note beside it), a
 * criterion, a row of fields, a row of actions, the room beside a checkbox, or else the block that holds the word. A
 * line may break after a hyphen, and a path may break anywhere.
 */
function measureExplorer() {
  const dialog = document.querySelector('.explorer-dialog');
  const panel = document.querySelector('.explorer-panel');
  const scroller = document.scrollingElement;
  if (!dialog || !panel || !scroller) return 'no explorer on the page';
  const inside = (node: Element) => {
    const box = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return {
      left: box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      right: box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
    };
  };
  const roomFor = (host: Element) => {
    const choice = host.closest('.removal-repositories label');
    const box = choice?.querySelector('input');
    if (choice && box) {
      const style = getComputedStyle(box);
      const taken =
        box.getBoundingClientRect().width +
        parseFloat(style.marginLeft) +
        parseFloat(style.marginRight) +
        parseFloat(getComputedStyle(choice).columnGap);
      const label = inside(choice);
      return label.right - label.left - taken;
    }
    let row: Element =
      host.closest('article > div:first-child, li, dl, .pin-actions, .export-links') ?? host;
    while (getComputedStyle(row).display === 'inline' && row.parentElement) row = row.parentElement;
    const room = inside(row);
    return room.right - room.left;
  };
  const pastCard: string[] = [];
  const cutWords: string[] = [];
  const texts = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    const host = text.parentElement;
    if (!host || host.closest('.sr-only')) continue;
    const edge = inside(host.closest('article') ?? panel);
    const room = roomFor(host);
    for (const match of (text.nodeValue ?? '').matchAll(/[^\s-]+-*/gu)) {
      const range = document.createRange();
      range.setStart(text, match.index);
      range.setEnd(text, match.index + match[0].length);
      const lines = [...range.getClientRects()].filter((line) => line.width > 0.5);
      if (lines.length === 0) continue;
      const word = match[0].length > 24 ? `${match[0].slice(0, 24)}…` : match[0];
      if (lines.some((line) => line.right > edge.right + 0.5 || line.left < edge.left - 0.5))
        pastCard.push(word);
      const width = lines.reduce((sum, line) => sum + line.width, 0);
      const drawnOn = new Set(lines.map((line) => Math.round(line.top))).size;
      if (drawnOn > 1 && width < room - 0.5 && !host.closest('.tool-path')) cutWords.push(word);
    }
  }
  for (const card of panel.querySelectorAll('article')) {
    const edge = inside(card);
    for (const node of card.querySelectorAll('button, input, textarea, a')) {
      const box = node.getBoundingClientRect();
      if (box.width > 0 && (box.right > edge.right + 0.5 || box.left < edge.left - 0.5))
        pastCard.push(node.tagName.toLowerCase());
    }
  }

  // A card's note sits beside its name when both fit whole on the line and under it when they do not; a criterion's tag
  // sits beside it unless the criterion's longest word and the tag do not fit side by side. The sizes come from copies
  // of the two parts laid out on their own, with the browser's own line breaking, so a rule that lets a word break
  // anywhere does not shrink the size it is checked against.
  const misplaced: string[] = [];
  const natural = (node: Element, width: 'max-content' | 'min-content') => {
    const copy = node.cloneNode(true) as HTMLElement;
    Object.assign(copy.style, {
      position: 'absolute',
      visibility: 'hidden',
      width,
      maxWidth: 'none',
      flex: 'none',
      overflowWrap: 'normal',
      wordBreak: 'normal',
    });
    node.parentElement?.append(copy);
    const size = copy.getBoundingClientRect().width;
    copy.remove();
    return size;
  };
  const linesOf = (node: Element) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].filter((line) => line.width > 0.5);
  };
  const check = (row: Element, first: Element, second: Element, needed: number) => {
    const room = inside(row);
    const width = room.right - room.left;
    if (Math.abs(needed - width) < 1) return;
    const firstLines = linesOf(first);
    const [start] = firstLines;
    const end = firstLines.at(-1);
    const [other] = linesOf(second);
    if (!start || !end || !other) return;
    const beside = other.top < start.bottom - 1 && other.bottom > start.top + 1;
    const under = other.top >= end.bottom - 1;
    if (needed < width ? !beside : !under)
      misplaced.push(
        `${(first.textContent ?? '').slice(0, 24)} ${needed < width ? 'beside' : 'under'}`,
      );
  };
  for (const head of panel.querySelectorAll('article > div:first-child')) {
    const name = head.querySelector(':scope > strong');
    const note = head.querySelector(':scope > span');
    if (!name || !note) continue;
    const gap = parseFloat(getComputedStyle(head).columnGap);
    check(head, name, note, natural(name, 'max-content') + gap + natural(note, 'max-content'));
  }
  for (const row of panel.querySelectorAll('li')) {
    const criterion = row.querySelector(':scope > span');
    const tag = row.querySelector(':scope > small');
    if (!criterion || !tag) continue;
    const gap = parseFloat(getComputedStyle(row).columnGap);
    check(
      row,
      criterion,
      tag,
      natural(criterion, 'min-content') + gap + natural(tag, 'max-content'),
    );
  }
  return {
    dialogSideways: dialog.scrollWidth - dialog.clientWidth,
    panelSideways: panel.scrollWidth - panel.clientWidth,
    pageSideways: scroller.scrollWidth - scroller.clientWidth,
    pastCard: [...new Set(pastCard)].slice(0, 5),
    cutWords: [...new Set(cutWords)].slice(0, 5),
    misplaced: misplaced.slice(0, 5),
  };
}

const explorerFits = {
  dialogSideways: 0,
  panelSideways: 0,
  pageSideways: 0,
  pastCard: [],
  cutWords: [],
  misplaced: [],
};

/** Opens the workspace explorer and visits each of its tabs: each is drawn where it can be clicked, and fits. */
async function everyExplorerTab(page: Page) {
  await page.getByRole('button', { name: 'View contract' }).click();
  const dialog = page.getByRole('dialog', { name: 'Inspect local review policy' });
  await expect(dialog).toBeVisible();

  const names = (await dialog.getByRole('tab').allTextContents()).map((text) => text.trim());
  expect(names).toEqual(
    expect.arrayContaining(['Roots', 'Repositories', 'Checks', 'Contracts', 'Exports', 'Removed']),
  );
  for (const name of names) {
    const tab = dialog.getByRole('tab', { name, exact: true });
    // A click scrolls its target into view first, so whether the tab shows where it is drawn is read before.
    expect(
      await tab.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const bar = node.parentElement?.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          insideBar: Boolean(bar && box.left >= bar.left - 0.5 && box.right <= bar.right + 0.5),
          insideWindow: box.left >= 0 && box.right <= document.documentElement.clientWidth,
          onTop: Boolean(top && node.contains(top)),
        };
      }),
      name,
    ).toEqual({ insideBar: true, insideWindow: true, onTop: true });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(await page.evaluate(measureExplorer), name).toEqual(explorerFits);
  }
  return dialog;
}

for (const width of [320, 360, 440, 480, 520, 560, 600, 768, 1024, 1920]) {
  test(`the workspace explorer fits ${width} px, every tab reachable where it is drawn`, async ({
    page,
  }) => {
    await openWorkspace(page, width, 740, explorerWorkspace);
    await everyExplorerTab(page);
  });
}

for (const width of [360, 600, 1280]) {
  test(`a removal and a put back in the workspace explorer fit ${width} px`, async ({ page }) => {
    await page.route('**/api/v1/work-items/*/put-back', (route) => route.fulfill({ json: {} }));
    await openWorkspace(page, width, 740, explorerWorkspace);
    const dialog = await everyExplorerTab(page);

    // The root's removal form lists the repository only it covers, by its folder name.
    await dialog.getByRole('tab', { name: 'Roots', exact: true }).click();
    await dialog.getByRole('button', { name: `Remove ${longRootLabel}` }).click();
    await expect(dialog.getByRole('checkbox', { name: longRepositoryName })).toBeVisible();
    expect(await page.evaluate(measureExplorer)).toEqual(explorerFits);
    await dialog.getByRole('button', { name: 'Keep it' }).click();

    await dialog.getByRole('tab', { name: 'Removed', exact: true }).click();
    await dialog.getByRole('button', { name: `Put back ${removedTitle}` }).click();
    await expect(dialog.getByText(`${removedTitle} is back.`)).toBeVisible();
    expect(await page.evaluate(measureExplorer)).toEqual(explorerFits);
  });
}

// A page whose service stops answering keeps its last data under a banner above the shell, and the review, its decision
// bar and the explorer say how old that data is in longer lines. The first refresh after the service stops shows it.
async function stopService(page: Page) {
  await page.route('**/api/v1/bootstrap', (route) => route.abort('connectionrefused'));
  await page.clock.fastForward(15_000);
  await expect(
    page.getByRole('status').filter({ hasText: 'Local service unavailable' }),
  ).toBeVisible();
}

/** How far the banner scrolls sideways, and what of it ends past the window less a classic scrollbar. */
function measureBanner() {
  const banner = document.querySelector<HTMLElement>('.service-banner');
  if (!banner) return 'no banner on the page';
  const windowEdge = document.documentElement.clientWidth;
  return {
    bannerSideways: banner.scrollWidth - banner.clientWidth,
    bannerPastWindow: [banner, ...banner.querySelectorAll('*')]
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.right > windowEdge + 0.5;
      })
      .map((node) => node.tagName.toLowerCase()),
  };
}

for (const width of [360, 768, 861, 900, 960, 1001, 1002, 1024, 1100, 1240, 1450, 1920]) {
  test(`the review, the inbox and the banner fit ${width} px while the service is not answering`, async ({
    page,
  }) => {
    await page.clock.install();
    await openWorkspace(page, width, 800);
    await settled(page);
    await stopService(page);
    await expect(page.getByText('Decisions wait for the local service')).toBeVisible();
    expect(await page.evaluate(measureReview)).toEqual(fits);
    expect(await page.evaluate(measureBanner)).toEqual({ bannerSideways: 0, bannerPastWindow: [] });
    if (width <= onePaneUpTo) await page.getByRole('button', { name: 'Review inbox' }).click();
    await expect(page.getByRole('button', { name: secondTitle })).toBeVisible();
    expect(await page.evaluate(measureInbox)).toEqual(inboxFits);
  });
}

// The fake clock runs 15 s ahead of the browser's own animation clock once it has jumped, and a review that changes
// after that waits as long to fade, so the second work item opens before the service stops.
for (const width of [360, 960, 1002, 1440]) {
  test(`a title with no break opportunity fits ${width} px while the service is not answering`, async ({
    page,
  }) => {
    await page.clock.install();
    await openWorkspace(page, width, 800);
    await settled(page);
    if (width <= onePaneUpTo) await page.getByRole('button', { name: 'Review inbox' }).click();
    await page.getByRole('button', { name: secondTitle }).click();
    await expect(page.getByRole('heading', { name: secondTitle })).toBeVisible();
    await settled(page);
    await stopService(page);
    await expect(page.getByText('Decisions wait for the local service')).toBeVisible();
    expect(await page.evaluate(measureReview)).toEqual(fits);
    expect(await page.evaluate(measureBanner)).toEqual({ bannerSideways: 0, bannerPastWindow: [] });
  });
}

for (const width of [320, 360]) {
  test(`the workspace explorer fits ${width} px while the service is not answering`, async ({
    page,
  }) => {
    await page.clock.install();
    await openWorkspace(page, width, 740, explorerWorkspace);
    await stopService(page);
    await everyExplorerTab(page);
    await expect(page.getByText('Changes wait until the service answers.')).toBeVisible();
  });
}
