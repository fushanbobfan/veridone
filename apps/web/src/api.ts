/** A record the operator took out of the workspace, and why; both null while it is in. */
export interface Removable {
  removedAt: string | null;
  removedReason: string | null;
}

export interface ApprovedRootDto extends Removable {
  id: string;
  path: string;
  label: string;
  createdAt: string;
  /** `pending` for a root restored from a backup until the operator approves it. */
  status: 'approved' | 'pending';
  /** The folder is not on this machine right now. */
  missing?: boolean;
  /** The repositories in the workspace that only this root lets VeriDone read. */
  onlyCovers?: string[];
}

export interface RepositoryDto extends Removable {
  id: string;
  path: string;
  name: string;
  snapshot: {
    repositoryId: string;
    head: string;
    branch: string | null;
    statusEntries: string[];
    worktreeHash: string;
    diffStats: {
      changedFiles: number;
      additions: number;
      deletions: number;
      binaryFiles: number;
      untrackedFiles: number;
    };
    fingerprint: string;
    contractVersion: string;
    checkDefinitionVersion: string;
    capturedAt: string;
  };
  updatedAt: string;
}

export interface ReceiptDto {
  id: string;
  runId: string;
  sourcePath: string;
  taskType: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  stageCount: number;
  degraded: boolean;
  importedAt: string;
}

export interface ReceiptPreviewDto {
  runId: string;
  taskType: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  stageCount: number;
  degraded: boolean;
  sourcePath: string;
  sourceType: string;
  sourceLabel: string;
  title: string;
  claim: string;
  /** The run's work item was removed, and an import leaves it as it is. */
  removedAt: string | null;
}

export interface WorkItemDto extends Removable {
  id: string;
  repositoryId: string | null;
  sourceType: string;
  sourceRef: string;
  title: string;
  claim: string;
  sourceLabel: string;
  updatedAt: string;
  snapshotFingerprint: string | null;
  humanVerdict: 'accepted' | 'changes-requested' | 'rejected' | null;
  claimHash: string;
}

export interface ContractDto {
  id: string;
  version: string;
  title: string;
  criteria: Array<{ id?: string; title?: string; required?: boolean }>;
  createdAt: string;
}

export interface CheckDto {
  id: string;
  repositoryId: string;
  label: string;
  kind: string;
  executable: string;
  args: string[];
  versionArgs: string[];
  scopePaths: string[];
  cwdRelative: string;
  timeoutMs: number;
  maxOutputBytes: number;
  resolvedExecutable: string | null;
  executableSha256: string | null;
  definitionHash: string;
  approvedAt: string;
  setupArgs: string[];
  setupTimeoutMs: number;
  /** When the operator took this check out of the gate, and why; null while it counts. */
  retiredAt: string | null;
  retiredReason: string | null;
}

export interface EvidenceDto {
  id: string;
  workItemId: string;
  checkId: string;
  kind: string;
  label: string;
  result: string;
  repositoryId: string;
  snapshotFingerprint: string;
  head: string;
  contractVersion: string;
  checkDefinitionVersion: string;
  completedAt: string;
  durationMs: number;
  toolVersion: string | null;
  exitCode: number | null;
  invalidReason: string | null;
  isolation: 'clean-checkout' | null;
  toolPath: string | null;
  toolSha256: string | null;
  origin: 'local' | 'imported';
}

export interface VerdictDto {
  id: string;
  workItemId: string;
  decision: 'accepted' | 'changes-requested' | 'rejected';
  note: string;
  decidedAt: string;
  snapshotFingerprint: string;
  overrideReason: string | null;
  sequence: number;
  previousVerdictId: string | null;
  claimHash: string | null;
}

/** The state a reviewer saw when a verdict opened; the server records the verdict only while it holds. */
export interface VerdictExpectation {
  fingerprint: string | null;
  verdictId: string | null;
  claimHash: string;
}

export interface BootstrapDto {
  mode: 'local' | 'demo';
  csrfToken: string;
  sourceIssues: Array<{ repositoryId: string; message: string }>;
  /** The roots in the workspace. */
  roots: ApprovedRootDto[];
  /** The repositories in the workspace; a work item may be bound to a removed one, which `repositoryOf` finds. */
  repositories: RepositoryDto[];
  receipts: ReceiptDto[];
  /** The work items in the workspace. */
  workItems: WorkItemDto[];
  /** Out of the workspace and still on record. */
  removed: {
    roots: ApprovedRootDto[];
    repositories: RepositoryDto[];
    workItems: WorkItemDto[];
  };
  contracts: ContractDto[];
  checks: CheckDto[];
  evidence: EvidenceDto[];
  verdicts: VerdictDto[];
  /** The key this workspace signs packets with; its public half downloads from the signing-key route. */
  signingKey: { keyId: string };
  /** Each work item's readiness as the service's verdict gate computes it, keyed by work item id. */
  readiness: Record<string, ReadinessDto>;
}

export interface ReadinessDto {
  ready: boolean;
  /** Why the bound repository cannot be read right now; null when it can. */
  repositoryIssue: string | null;
  bound: boolean;
  bindingFresh: boolean;
  degraded: boolean;
  checkCount: number;
  passingCount: number;
  evidenceIds: string[];
  scopeDeclared: boolean;
  scopeDriftPaths: string[];
  checks: Array<{
    checkId: string;
    state: 'passed' | 'failed' | 'stale' | 'missing';
    evidenceId: string | null;
  }>;
}

export const serviceDidNotAnswer = 'The local service did not answer.';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  let body: T & { error?: string; message?: string };
  try {
    response = await fetch(url, init);
    body = (await response.json()) as typeof body;
  } catch {
    // No connection, or an answer the service never gives: Vite's proxy answers for a stopped one with an empty 502.
    throw new Error(serviceDidNotAnswer);
  }
  if (!response.ok)
    throw new Error(body.message ?? body.error ?? `Request failed (${response.status}).`);
  return body;
}

export function fetchBootstrap(signal?: AbortSignal): Promise<BootstrapDto> {
  return request<BootstrapDto>('/api/v1/bootstrap', signal ? { signal } : undefined);
}

export type SourceKind = 'root' | 'repository' | 'receipt';

/** Connects a source. An import leaves a removed run's work item as it is; the answer counts those runs. */
export async function addLocalSource(
  kind: SourceKind,
  path: string,
  csrfToken: string,
  label?: string,
): Promise<{ stillRemoved: number }> {
  const endpoint =
    kind === 'root'
      ? '/api/v1/roots'
      : kind === 'repository'
        ? '/api/v1/repositories'
        : '/api/v1/receipts/import';
  const answer = await request<{ imported?: Array<{ workItem: Pick<WorkItemDto, 'removedAt'> }> }>(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VeriDone-CSRF': csrfToken,
      },
      body: JSON.stringify(kind === 'root' ? { path, label: label || undefined } : { path }),
    },
  );
  return { stillRemoved: (answer.imported ?? []).filter((item) => item.workItem.removedAt).length };
}

export async function discoverRepositories(rootId: string, csrfToken: string): Promise<string[]> {
  const result = await mutate<{ repositories: string[] }>(
    '/api/v1/repositories/discover',
    csrfToken,
    { rootId },
  );
  return result.repositories;
}

export async function previewReceipts(
  path: string,
  csrfToken: string,
): Promise<ReceiptPreviewDto[]> {
  const result = await mutate<{ previews: ReceiptPreviewDto[] }>(
    '/api/v1/receipts/preview',
    csrfToken,
    { path },
  );
  return result.previews;
}

async function mutate<T>(url: string, csrfToken: string, body: unknown): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-VeriDone-CSRF': csrfToken,
    },
    body: JSON.stringify(body),
  });
}

export async function linkWorkItem(
  workItemId: string,
  repositoryId: string,
  csrfToken: string,
): Promise<void> {
  await mutate(`/api/v1/work-items/${workItemId}/link`, csrfToken, { repositoryId });
}

export interface NewCheckInput {
  repositoryId: string;
  label: string;
  kind: string;
  executable: string;
  args: string[];
  /** Arguments the same tool runs in the checkout before the check; empty for no setup. */
  setupArgs: string[];
  setupTimeoutMs?: number;
  versionArgs: string[];
  scopePaths: string[];
  cwdRelative: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

export async function createCheck(input: NewCheckInput, csrfToken: string): Promise<void> {
  await mutate('/api/v1/checks', csrfToken, input);
}

/** Takes a check out of the gate, if it is still the definition the operator saw. */
export async function retireCheck(
  check: Pick<CheckDto, 'id' | 'definitionHash'>,
  reason: string,
  csrfToken: string,
): Promise<void> {
  await mutate(`/api/v1/checks/${check.id}/retire`, csrfToken, {
    reason,
    expected: { definitionHash: check.definitionHash },
  });
}

/** Approves a new definition in place of a check, in one step; a refusal leaves the old check counting. */
export async function replaceCheck(
  check: Pick<CheckDto, 'id' | 'definitionHash'>,
  input: NewCheckInput,
  reason: string,
  csrfToken: string,
): Promise<void> {
  await mutate(`/api/v1/checks/${check.id}/replace`, csrfToken, {
    check: input,
    reason,
    expected: { definitionHash: check.definitionHash },
  });
}

export interface EvidenceOutput {
  stdout: string;
  stderr: string;
  /** True when only the end of the output came back. */
  truncated: boolean;
}

/** What a run printed, after redaction. */
export function fetchEvidenceOutput(evidenceId: string): Promise<EvidenceOutput> {
  return request<EvidenceOutput>(`/api/v1/evidence/${evidenceId}/output`);
}

export interface ToolCandidate {
  path: string;
  sha256: string;
}

/** The tool file that pinning the check would record now. */
export async function fetchToolCandidate(checkId: string): Promise<ToolCandidate> {
  return (await request<{ tool: ToolCandidate }>(`/api/v1/checks/${checkId}/tool`)).tool;
}

/** Pins the reviewed tool file; the server refuses when another file resolves by then. */
export async function pinCheckTool(
  checkId: string,
  expected: ToolCandidate,
  csrfToken: string,
): Promise<void> {
  await mutate(`/api/v1/checks/${checkId}/pin`, csrfToken, { expected });
}

/** Approves a root restored from a backup, or puts a removed one back; the service checks the directory again first. */
export async function approveRoot(rootId: string, csrfToken: string): Promise<void> {
  await mutate(`/api/v1/roots/${rootId}/approve`, csrfToken, {});
}

/** Takes a root out of what VeriDone reads, with the repositories the operator left ticked. */
export async function removeRoot(
  rootId: string,
  reason: string,
  repositoryIds: string[],
  csrfToken: string,
): Promise<void> {
  await mutate(`/api/v1/roots/${rootId}/remove`, csrfToken, { reason, repositoryIds });
}

/** Stops reading a repository; its checks and work items stay on record. */
export async function removeRepository(
  repositoryId: string,
  reason: string,
  csrfToken: string,
): Promise<void> {
  await mutate(`/api/v1/repositories/${repositoryId}/remove`, csrfToken, { reason });
}

/** Puts a repository back and reads it; the answer says why when it cannot be read. */
export async function putBackRepository(
  repositoryId: string,
  csrfToken: string,
): Promise<string | null> {
  const { issue } = await mutate<{ issue: string | null }>(
    `/api/v1/repositories/${repositoryId}/put-back`,
    csrfToken,
    {},
  );
  return issue;
}

/** Takes a work item out of the inbox, if its claim is still the one the operator saw. */
export async function removeWorkItem(
  workItem: Pick<WorkItemDto, 'id' | 'claimHash'>,
  reason: string,
  csrfToken: string,
): Promise<void> {
  await mutate(`/api/v1/work-items/${workItem.id}/remove`, csrfToken, {
    reason,
    expected: { claimHash: workItem.claimHash },
  });
}

export async function putBackWorkItem(workItemId: string, csrfToken: string): Promise<void> {
  await mutate(`/api/v1/work-items/${workItemId}/put-back`, csrfToken, {});
}

export async function runCheck(
  checkId: string,
  workItemId: string,
  csrfToken: string,
  runId: string,
): Promise<void> {
  await mutate(`/api/v1/checks/${checkId}/run`, csrfToken, { workItemId, runId });
}

export async function cancelCheck(runId: string, csrfToken: string): Promise<void> {
  await mutate(`/api/v1/check-runs/${runId}/cancel`, csrfToken, {});
}

/**
 * Records a verdict under the id its dialog chose. The same id sent again is answered with the verdict already recorded,
 * so a verdict whose first answer never arrived is recorded once.
 */
export async function createVerdict(
  workItemId: string,
  decision: 'accepted' | 'changes-requested' | 'rejected',
  note: string,
  csrfToken: string,
  expected: VerdictExpectation,
  overrideReason: string | null,
  id: string,
): Promise<void> {
  await mutate(`/api/v1/work-items/${workItemId}/verdicts`, csrfToken, {
    id,
    decision,
    note,
    overrideReason,
    expected,
  });
}

/** What a restore adds or found already present, and the added records the operator reviews by name. */
export interface RestoreResultDto {
  imported: Record<string, number>;
  unchanged: Record<string, number>;
  added: {
    roots: Array<{ path: string; label: string }>;
    repositories: Array<{ name: string; path: string }>;
    checks: Array<{ label: string; executable: string }>;
    workItems: Array<{ title: string }>;
    /** Records the backup holds as removed, which join the workspace removed. */
    removed: Array<{ kind: string; name: string }>;
  };
}

/** The largest backup the service reads, in bytes; export writes nothing larger. */
export const maxWorkspaceBackupBytes = 500_000_000;

// The file goes up as it is, so a backup near the limit never has to fit in one string in the browser.
function sendWorkspaceFile(url: string, file: Blob, csrfToken: string): Promise<RestoreResultDto> {
  return request<RestoreResultDto>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-VeriDone-CSRF': csrfToken },
    body: file,
  });
}

/** Runs a restore and rolls it back, so the operator sees what it would add before confirming. */
export function previewWorkspaceFile(file: Blob, csrfToken: string): Promise<RestoreResultDto> {
  return sendWorkspaceFile('/api/v1/workspace/preview', file, csrfToken);
}

export function importWorkspaceFile(file: Blob, csrfToken: string): Promise<RestoreResultDto> {
  return sendWorkspaceFile('/api/v1/workspace/import', file, csrfToken);
}
