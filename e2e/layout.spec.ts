import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, test, type Locator, type Page, type PlaywrightWorkerArgs } from '@playwright/test';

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

// Values a person, an agent or a folder name supplies, some with no break opportunity and as long as the service takes
// them, others one word.
const unbroken = (seed: string, length: number) =>
  seed.repeat(Math.ceil(length / seed.length)).slice(0, length);
const oneWord = 'repository_name_part_rep';
const longRootLabel = unbroken('ProjectsFolder', 120);
const longRepositoryName = unbroken('RepositoryFolder', 120);
const longBranch = unbroken('FeatureBranch', 120);
const longCheckLabel = unbroken('UnitTestsOfTheServer', 200);
const oneWordSource = unbroken('agent_name_part_', 56);
const removedTitle = unbroken('RemovedWorkItemTitle', 300);
const secondRepositoryIssue = `VeriDone cannot read the repository ${longRepositoryName}. ${unbroken('GitCouldNotStart', 120)} Until it can, you can still reject its work items, request changes, or accept with an override reason.`;
const removedAt = '2026-11-02T00:00:00.000Z';

// A repository's state as the service names it: 64 hex digits, which a card shows as 12 and an ellipsis, one word with
// no break opportunity.
const fingerprintOf = (id: string) => createHash('sha256').update(id).digest('hex');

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
    fingerprint: fingerprintOf(id),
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
  snapshotFingerprint: fingerprintOf(repositoryId),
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
  snapshotFingerprint: fingerprintOf('first-repository'),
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
  snapshotFingerprint: fingerprintOf('an-earlier-state'),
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
    {
      ...repository('first-repository', 'feature/a-branch-name-long-enough-to-be-cut-short', [
        ' M apps/server/src/packet.ts',
        ' M apps/server/src/workspace.ts',
      ]),
      name: oneWord,
    },
    { ...repository('second-repository', longBranch, []), name: longRepositoryName },
  ],
  receipts: [],
  workItems: [
    { ...workItem('first', 'First work item', 'first-repository'), sourceLabel: oneWordSource },
    {
      ...workItem('second', secondTitle, 'second-repository'),
      sourceLabel: unbroken('AgentNameWithoutSpaces', 120),
    },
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
    check('second-unit', 'second-repository', longCheckLabel, 'test'),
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
      repositoryIssue: secondRepositoryIssue,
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
      ...repository('second-repository', longBranch, []),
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
  // Words cut across two lines although their line has room for them; a line of parts may break after a hyphen, and a
  // part that does not fit beside the others goes on a line of its own.
  const cutIn = (lines: string) => {
    const found = [...document.querySelectorAll(lines)].filter(
      (line) => line.getBoundingClientRect().width > 0,
    );
    if (found.length === 0) return [`no ${lines} on the page`];
    return found.flatMap((line) => {
      const style = getComputedStyle(line);
      const box = line.getBoundingClientRect();
      if (box.width === 0) return [];
      const room = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const cut: string[] = [];
      const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        for (const match of (text.nodeValue ?? '').matchAll(/[^\s-]+-*/gu)) {
          const range = document.createRange();
          range.setStart(text, match.index);
          range.setEnd(text, match.index + match[0].length);
          const rects = [...range.getClientRects()].filter((rect) => rect.width > 0.5);
          const width = rects.reduce((sum, rect) => sum + rect.width, 0);
          if (new Set(rects.map((rect) => Math.round(rect.top))).size > 1 && width < room - 0.5)
            cut.push(match[0].slice(0, 24));
        }
      }
      return cut;
    });
  };
  return {
    paneSideways: pane.scrollWidth - pane.clientWidth,
    pageSideways: scroller.scrollWidth - scroller.clientWidth,
    // The shell clips what passes the window; focus moving to the review can scroll the shell and take the navigation
    // out of view.
    shellSideways: shell.scrollWidth - shell.clientWidth,
    pastColumn: past(inFlow, edge),
    barPastWindow: past([...bar.querySelectorAll('*')], windowEdge),
    cutWords: cutIn('.review-detail .detail-kicker').slice(0, 5),
  };
}

const fits = {
  paneSideways: 0,
  pageSideways: 0,
  shellSideways: 0,
  pastColumn: [],
  barPastWindow: [],
  cutWords: [],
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
  // Words cut across two lines although their line has room for them; a line of parts may break after a hyphen, and a
  // part that does not fit beside the others goes on a line of its own.
  const cutIn = (line: Element) => {
    const style = getComputedStyle(line);
    const box = line.getBoundingClientRect();
    const room = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const cut: string[] = [];
    const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      for (const match of (text.nodeValue ?? '').matchAll(/[^\s-]+-*/gu)) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        const rects = [...range.getClientRects()].filter((rect) => rect.width > 0.5);
        const width = rects.reduce((sum, rect) => sum + rect.width, 0);
        if (new Set(rects.map((rect) => Math.round(rect.top))).size > 1 && width < room - 0.5)
          cut.push(match[0].slice(0, 24));
      }
    }
    return cut;
  };
  // Every row shows its repository line and its footer.
  const rows = [...panel.querySelectorAll('.review-row')].filter(
    (row) => row.getBoundingClientRect().width > 0,
  );
  const lines =
    rows.length === 0
      ? ['no inbox row on the page']
      : rows.flatMap((row, index) =>
          ['.repo-line', '.row-footer'].flatMap((part) => {
            const line = row.querySelector(part);
            return line && line.getBoundingClientRect().width > 0
              ? cutIn(line)
              : [`row ${index + 1} has no ${part}`];
          }),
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
    cutWords: lines.slice(0, 5),
  };
}

const inboxFits = { inboxSideways: 0, pageSideways: 0, pastColumn: [], cutWords: [] };

// Receipt preview rows, a title and a source each. At 360 and 1280 px a preview row is 252 and 484 px wide, 6em of a
// title 54 px, a source letter about 4.2 px and " · completed" 42 px, so each source lands in one place at each width.
const receiptRows: [string, string][] = [
  // Wider than any row: under its title, which fills its line alone.
  [secondTitle, unbroken('AgentNameWithoutSpaces', 120)],
  // 449 px: beside a short title at 1280 px, under it at 360 px.
  ['Fix', unbroken('Agent', 97)],
  // 444 px: under a title longer than 6em at 1280 px, where beside it would leave the title 28 px.
  ['Update the test runner', unbroken('Agent', 96)],
  // 214 px: beside such a title at 1280 px; under it at 360 px, where beside it would leave the title 26 px.
  ['Add tests for the parser', unbroken('Agent', 41)],
  // A short source beside a long title, which takes the rest of the row.
  [
    'Fix the login redirect when the session expires during checkout, keep the cart and the coupon, and tell the person why',
    'codex',
  ],
];

/**
 * The receipt preview, row by row. A source stays beside its title when the title keeps 6em there, or its whole width
 * when shorter, and goes under the title otherwise; the title shows as much of itself as the room left allows, and the
 * source shows whole, breaking only inside a word wider than the row. Each row's expected place is worked out from how
 * wide its title and source are on one line, measured on copies that keep the row's fonts and drop its width, flex,
 * overflow and wrapping rules.
 */
function measureReceiptPreview() {
  const preview = document.querySelector<HTMLElement>('.receipt-preview');
  if (!preview) return 'no receipt preview on the page';
  const edge = preview.getBoundingClientRect().right;
  const natural = (node: Element) => {
    const copy = document.createElement(node.tagName.toLowerCase());
    copy.textContent = node.textContent;
    Object.assign(copy.style, {
      position: 'absolute',
      visibility: 'hidden',
      whiteSpace: 'nowrap',
      width: 'auto',
      maxWidth: 'none',
      overflow: 'visible',
      flex: 'none',
    });
    node.parentElement?.append(copy);
    const width = copy.getBoundingClientRect().width;
    copy.remove();
    return width;
  };
  const placements: string[] = [];
  const misplaced: string[] = [];
  const sourceCutShort: string[] = [];
  const cutWords: string[] = [];
  const titlesCut: string[] = [];
  for (const [index, row] of [...preview.querySelectorAll('li')].entries()) {
    const name = `row ${index + 1}`;
    const title = row.querySelector('span');
    const source = row.querySelector('small');
    if (!title || !source) {
      misplaced.push(`${name} has no title or no source`);
      continue;
    }
    const width = row.clientWidth;
    const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
    const titleWidth = natural(title);
    const sourceWidth = natural(source);
    const keep = Math.min(6 * parseFloat(getComputedStyle(title).fontSize), titleWidth);
    const beside = keep + gap + Math.min(sourceWidth, width) <= width + 0.5;
    const titleBox = title.getBoundingClientRect();
    const sourceBox = source.getBoundingClientRect();
    const sameLine = Math.abs(sourceBox.top - titleBox.top) < 1;
    placements.push(
      sameLine ? 'beside' : sourceBox.top >= titleBox.bottom - 0.5 ? 'under' : 'overlapping',
    );
    if (beside !== sameLine)
      misplaced.push(`${name}: source ${sameLine ? 'beside' : 'off'} its title`);
    const room = Math.min(titleWidth, beside ? width - gap - sourceWidth : width);
    if (titleBox.width < room - 1)
      misplaced.push(
        `${name}: title shows ${Math.round(titleBox.width)} of ${Math.round(room)} px`,
      );
    if (sourceBox.width < Math.min(sourceWidth, width) - 0.5)
      misplaced.push(
        `${name}: source takes ${Math.round(sourceBox.width)} px of ${Math.round(sourceWidth)}`,
      );
    if (titleBox.width < titleWidth - 0.5) titlesCut.push(name);
    // The source's text stays inside the source's box, which a clip in either direction would cut.
    const whole = document.createRange();
    whole.selectNodeContents(source);
    const outside = [...whole.getClientRects()].some(
      (rect) =>
        rect.width > 0.5 &&
        (rect.top < sourceBox.top - 0.5 ||
          rect.bottom > sourceBox.bottom + 0.5 ||
          rect.right > sourceBox.right + 0.5),
    );
    if (outside || source.scrollWidth - source.clientWidth > 0.5) sourceCutShort.push(name);
    const texts = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      for (const match of (text.nodeValue ?? '').matchAll(/[^\s-]+-*/gu)) {
        const range = document.createRange();
        range.setStart(text, match.index);
        range.setEnd(text, match.index + match[0].length);
        const rects = [...range.getClientRects()].filter((rect) => rect.width > 0.5);
        const wordWidth = rects.reduce((sum, rect) => sum + rect.width, 0);
        if (new Set(rects.map((rect) => Math.round(rect.top))).size > 1 && wordWidth < width - 0.5)
          cutWords.push(`${name}: ${match[0].slice(0, 24)}`);
      }
    }
  }
  return {
    pastPreview: [...preview.querySelectorAll('li *')]
      .filter((node) => node.getBoundingClientRect().right > edge + 0.5)
      .map((node) => node.tagName.toLowerCase()),
    placements,
    misplaced,
    sourceCutShort,
    cutWords,
    titlesCut,
  };
}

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

  // A card's fields share a line in order while their narrowest widths and the gaps between them fit, a wide field
  // takes a line of its own, and the fields on a line share it equally, none narrower than its narrowest width. The
  // narrowest widths come from copies of each field laid out without the row's layout rules. Each field starts the gap
  // after the one before it on its line, and each line starts the gap below the line above.
  for (const row of panel.querySelectorAll('dl')) {
    const room = inside(row);
    const width = room.right - room.left;
    const gap = parseFloat(getComputedStyle(row).columnGap);
    const rowGap = parseFloat(getComputedStyle(row).rowGap);
    const fields = [...row.children].map((field) => {
      const copy = field.cloneNode(true) as HTMLElement;
      Object.assign(copy.style, {
        position: 'absolute',
        visibility: 'hidden',
        width: 'min-content',
        minWidth: '0',
        maxWidth: 'none',
        flex: 'none',
      });
      row.append(copy);
      const narrowest = copy.getBoundingClientRect().width;
      copy.remove();
      const box = field.getBoundingClientRect();
      return {
        name: field.querySelector('dt')?.textContent ?? '',
        wide: field.classList.contains('wide'),
        narrowest,
        top: Math.round(box.top),
        left: box.left - room.left,
        width: box.width,
        rawTop: box.top,
        bottom: box.bottom,
      };
    });
    const pack = (capacity: number) => {
      const packed: number[][] = [];
      let open: number[] | null = null;
      let used = 0;
      for (const [index, field] of fields.entries()) {
        if (field.wide) {
          packed.push([index]);
          open = null;
        } else if (open && used + gap + field.narrowest <= capacity) {
          open.push(index);
          used += gap + field.narrowest;
        } else {
          open = [index];
          packed.push(open);
          used = field.narrowest;
        }
      }
      return packed;
    };
    const lines = pack(width);
    // Within half a pixel of the row's width either placement is right: the sizes read here may differ from the
    // browser's own by a fraction of a pixel.
    if (JSON.stringify(pack(width - 0.5)) !== JSON.stringify(pack(width + 0.5))) continue;
    const shares = new Map<number, number>();
    for (const members of lines) {
      let free = width - gap * (members.length - 1);
      let sharing = members;
      while (sharing.length > 0) {
        const share = free / sharing.length;
        const held = sharing.filter((index) => (fields[index]?.narrowest ?? 0) > share);
        if (held.length === 0) {
          for (const index of sharing) shares.set(index, share);
          break;
        }
        for (const index of held) {
          const narrowest = fields[index]?.narrowest ?? 0;
          shares.set(index, narrowest);
          free -= narrowest;
        }
        sharing = sharing.filter((index) => !held.includes(index));
      }
    }
    const drawn = new Map<number, number[]>();
    for (const [index, field] of fields.entries())
      drawn.set(field.top, [...(drawn.get(field.top) ?? []), index]);
    const drawnLines = [...drawn.entries()].sort(([a], [b]) => a - b).map(([, members]) => members);
    const card = (row.closest('article')?.querySelector('strong')?.textContent ?? '').slice(0, 24);
    if (JSON.stringify(drawnLines) !== JSON.stringify(lines))
      misplaced.push(`${card} fields on lines ${JSON.stringify(drawnLines)}`);
    for (const [index, field] of fields.entries()) {
      const share = shares.get(index) ?? 0;
      if (Math.abs(field.width - share) > 1)
        misplaced.push(
          `${card} ${field.name} ${Math.round(field.width)} px wide in a share of ${Math.round(share)}`,
        );
    }
    // The first line starts at the row's top and the last ends at its bottom.
    const frame = row.getBoundingClientRect();
    const frameStyle = getComputedStyle(row);
    const contentTop =
      frame.top + parseFloat(frameStyle.borderTopWidth) + parseFloat(frameStyle.paddingTop);
    const contentBottom =
      frame.bottom -
      parseFloat(frameStyle.borderBottomWidth) -
      parseFloat(frameStyle.paddingBottom);
    let above: number | null = null;
    for (const members of drawnLines) {
      let start = 0;
      for (const index of members) {
        const field = fields[index];
        if (!field) continue;
        if (Math.abs(field.left - start) > 1)
          misplaced.push(
            `${card} ${field.name} starts at ${Math.round(field.left)} px where the rule puts ${Math.round(start)}`,
          );
        start = field.left + field.width + gap;
      }
      const top = Math.min(...members.map((index) => fields[index]?.rawTop ?? 0));
      if (above === null && Math.abs(top - contentTop) > 1)
        misplaced.push(
          `${card} its first line of fields ${Math.round(top - contentTop)} px off the top`,
        );
      if (above !== null && Math.abs(top - above - rowGap) > 1)
        misplaced.push(`${card} a line of fields ${Math.round(top - above)} px below the last`);
      above = Math.max(...members.map((index) => fields[index]?.bottom ?? 0));
    }
    if (above !== null && Math.abs(contentBottom - above) > 1)
      misplaced.push(
        `${card} its last line of fields ${Math.round(contentBottom - above)} px off the bottom`,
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

/** In the page: how wide an 8 px line is drawn against the same line at `size` px; 1 under that minimum font size. */
function eightAgainst(size: number) {
  const drawn = (pixels: number) => {
    const line = document.createElement('span');
    Object.assign(line.style, {
      position: 'absolute',
      visibility: 'hidden',
      font: `${pixels}px sans-serif`,
    });
    line.textContent = 'MMMMMMMMMM';
    document.body.append(line);
    const width = line.getBoundingClientRect().width;
    line.remove();
    return width;
  };
  return drawn(8) / drawn(size);
}

/**
 * A page in a browser of the project's kind that draws no text smaller than `size` px, as a person can set in
 * Firefox's and Chrome's font settings. Firefox takes the setting at launch. Chromium reads it from a profile, and only
 * its full build does, which Playwright runs as channel "chromium".
 */
async function pageAtMinimumFont(
  playwright: PlaywrightWorkerArgs['playwright'],
  browserName: string,
  baseURL: string | undefined,
  profile: string,
  size: number,
) {
  const site = baseURL === undefined ? {} : { baseURL };
  if (browserName === 'firefox') {
    const browser = await playwright.firefox.launch({
      firefoxUserPrefs: { 'font.minimum-size.x-western': size },
    });
    try {
      return { page: await browser.newPage(site), close: () => browser.close() };
    } catch (error) {
      await browser.close();
      throw error;
    }
  }
  await mkdir(path.join(profile, 'Default'), { recursive: true });
  await writeFile(
    path.join(profile, 'Default', 'Preferences'),
    JSON.stringify({ webkit: { webprefs: { minimum_font_size: size } } }),
  );
  const context = await playwright.chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    ...site,
  });
  try {
    return { page: context.pages()[0] ?? (await context.newPage()), close: () => context.close() };
  } catch (error) {
    await context.close();
    throw error;
  }
}

// With a minimum font size no text is drawn smaller: the explorer's 8 px and 9 px field labels and values take two or
// three times their room. WebKit has no such setting here.
for (const [size, widths] of [
  [16, [320, 360, 390, 414, 440, 480, 600, 1280]],
  [24, [320, 414, 600]],
] as const) {
  test.describe(`at a ${size} px minimum font size`, () => {
    test.skip(({ browserName }) => browserName === 'webkit', 'WebKit takes no minimum font size.');

    for (const width of widths) {
      test(`the workspace explorer fits ${width} px`, async ({
        playwright,
        browserName,
        baseURL,
      }, testInfo) => {
        const { page, close } = await pageAtMinimumFont(
          playwright,
          browserName,
          baseURL,
          testInfo.outputPath('profile'),
          size,
        );
        try {
          await openWorkspace(page, width, 740, explorerWorkspace);
          expect(await page.evaluate(eightAgainst, size)).toBeCloseTo(1, 2);
          await everyExplorerTab(page);
        } finally {
          await close();
        }
      });
    }
  });
}

/** How far a dialog scrolls sideways. */
const dialogSideways = (dialog: Locator) =>
  dialog.evaluate((node) => node.scrollWidth - node.clientWidth);

for (const width of [360, 1280]) {
  test(`the repository and check dialogs fit ${width} px around a long name`, async ({ page }) => {
    await openWorkspace(page, width, 800);
    if (width <= onePaneUpTo) await page.getByRole('button', { name: 'Review inbox' }).click();
    await page.getByRole('button', { name: secondTitle }).click();
    await expect(page.getByRole('heading', { name: secondTitle })).toBeVisible();
    await expect(page.locator('#review-detail')).toBeFocused();

    // Its text names the work item, whose title has no break opportunity.
    await page.getByRole('button', { name: 'Change repository' }).click();
    const link = page.getByRole('dialog', { name: 'Link to a repository' });
    await expect(link).toBeVisible();
    expect(await dialogSideways(link)).toBe(0);
    await link.getByRole('combobox').selectOption('second-repository');
    await expect(link.getByLabel('Selected repository snapshot')).toBeVisible();
    expect(await dialogSideways(link)).toBe(0);
    await page.keyboard.press('Escape');
    await expect(link).toHaveCount(0);

    // Its title names the check it replaces.
    await page.getByRole('button', { name: 'View contract' }).click();
    const explorer = page.getByRole('dialog', { name: 'Inspect local review policy' });
    await explorer.getByRole('tab', { name: 'Checks', exact: true }).click();
    await explorer.getByRole('button', { name: `Replace ${longCheckLabel}` }).click();
    const replace = page.getByRole('dialog', { name: `Replace ${longCheckLabel}` });
    await expect(replace).toBeVisible();
    expect(await dialogSideways(replace)).toBe(0);

    // A refusal names the check too.
    await page.route('**/api/v1/checks/*/replace', (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: 'check_changed',
          message: `The check "${longCheckLabel}" changed after you opened it. Review it and try again.`,
        },
      }),
    );
    await replace.getByLabel('Why it changes').fill('It needs a setup step.');
    await replace.getByRole('button', { name: 'Approve and retire the old' }).click();
    await expect(replace.getByText(/changed after you opened it/u)).toBeVisible();
    expect(await dialogSideways(replace)).toBe(0);
  });

  test(`a receipt preview fits ${width} px, each source beside or under its title`, async ({
    page,
  }) => {
    await page.route('**/api/v1/receipts/preview', (route) =>
      route.fulfill({
        json: {
          previews: receiptRows.map(([title, sourceLabel], index) => ({
            runId: `run-${index}`,
            taskType: 'task',
            status: 'completed',
            startedAt: stamp,
            completedAt: stamp,
            stageCount: 1,
            degraded: false,
            sourcePath: `D:/runs/run-${index}.json`,
            sourceType: 'harness',
            sourceLabel,
            title,
            claim: 'The task is complete.',
            removedAt: null,
          })),
        },
      }),
    );
    await openWorkspace(page, width, 800);
    if (width <= onePaneUpTo) await page.getByRole('button', { name: 'Review inbox' }).click();
    await page.getByRole('button', { name: 'Add source' }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect evidence' });
    // The radio sits under its label, so the label takes the click, as in the local flow.
    await dialog.getByText('Agent receipt', { exact: true }).click();
    await expect(dialog.getByRole('radio', { name: /Agent receipt/u })).toBeChecked();
    await dialog.getByLabel('Absolute local path').fill('D:/runs');
    await dialog.getByRole('button', { name: 'Preview import' }).click();
    const rows = dialog.getByLabel('Validated receipt preview').getByRole('listitem');
    await expect(rows).toHaveCount(receiptRows.length);
    for (const [index, [title, sourceLabel]] of receiptRows.entries()) {
      await expect(rows.nth(index).locator('span')).toHaveText(title);
      await expect(rows.nth(index).locator('small')).toHaveText(`${sourceLabel} · completed`);
    }
    expect(await dialogSideways(dialog)).toBe(0);
    expect(await page.evaluate(measureReceiptPreview)).toEqual({
      pastPreview: [],
      placements:
        width > onePaneUpTo
          ? ['under', 'beside', 'under', 'beside', 'beside']
          : ['under', 'under', 'under', 'under', 'beside'],
      misplaced: [],
      sourceCutShort: [],
      cutWords: [],
      titlesCut: ['row 1', 'row 5'],
    });
    // A title cut short ends in an ellipsis: its pixels change when the ellipsis gives way to a plain cut.
    for (const index of [0, 4]) {
      const title = rows.nth(index).locator('span');
      const withEllipsis = await title.screenshot({ animations: 'disabled' });
      await title.evaluate((node: HTMLElement) => {
        node.style.textOverflow = 'clip';
      });
      const plainCut = await title.screenshot({ animations: 'disabled' });
      await title.evaluate((node: HTMLElement) => {
        node.style.textOverflow = '';
      });
      expect(withEllipsis.equals(plainCut), `row ${index + 1}'s title ends in an ellipsis`).toBe(
        false,
      );
    }
  });
}

for (const width of [360, 1280]) {
  test(`a refused check run fits the review's toast at ${width} px`, async ({ page }) => {
    await page.route('**/api/v1/checks/*/run', (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: 'tool_not_pinned',
          message: `The check "${longCheckLabel}" cannot run until its tool is pinned again.`,
        },
      }),
    );
    await openWorkspace(page, width, 800);
    await page.getByRole('button', { name: 'Run approved checks' }).click();
    const toast = page
      .getByRole('alert')
      .filter({ hasText: 'cannot run until its tool is pinned' });
    await expect(toast).toBeVisible();
    expect(
      await toast.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return {
          sideways: node.scrollWidth - node.clientWidth,
          pastToast: [...node.querySelectorAll('*')]
            .filter((child) => child.getBoundingClientRect().right > box.right + 0.5)
            .map((child) => child.tagName.toLowerCase()),
          pastWindow: box.right > document.documentElement.clientWidth + 0.5,
        };
      }),
    ).toEqual({ sideways: 0, pastToast: [], pastWindow: false });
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

// A check whose run request stays open while the refresh gets no answer keeps Cancel check on, and the banner says so in
// a longer line until no check is left to wait for. The first run waits for the test, and the runs after it end at once.
for (const width of [360, 1002]) {
  test(`the banner fits ${width} px while a check runs and the service is not answering`, async ({
    page,
  }) => {
    let endFirstRun = () => {};
    let runsEnd = false;
    await page.route('**/api/v1/checks/*/run', async (route) => {
      if (!runsEnd) {
        await new Promise<void>((resolve) => {
          endFirstRun = resolve;
        });
      }
      await route.fulfill({ json: {} });
    });
    await page.clock.install();
    await openWorkspace(page, width, 800);
    await settled(page);
    await page.getByRole('button', { name: 'Run approved checks' }).click();
    const cancel = page.getByRole('button', { name: 'Cancel check' });
    await expect(cancel).toBeEnabled();

    await stopService(page);
    const namesCancel = page.getByText(/but Cancel check stays on for the check in progress\./u);
    await expect(namesCancel).toBeVisible();
    expect(await page.evaluate(measureBanner)).toEqual({ bannerSideways: 0, bannerPastWindow: [] });
    await expect(cancel).toBeEnabled();

    runsEnd = true;
    endFirstRun();
    await expect(cancel).toHaveCount(0);
    await expect(namesCancel).toHaveCount(0);
    await expect(
      page.getByRole('status').filter({ hasText: 'Local service unavailable' }),
    ).toBeVisible();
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
