import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { canonicalJson, defaultContract, type RepositorySnapshot } from '@veridone/core';
import type { ReceiptPreview } from '@veridone/adapters';

const migrationOne = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  );

  CREATE TABLE approved_roots (
    id TEXT PRIMARY KEY,
    canonical_path TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE repositories (
    id TEXT PRIMARY KEY,
    canonical_path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    branch TEXT,
    head TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    status_entries_json TEXT NOT NULL,
    submodule_entries_json TEXT NOT NULL,
    contract_version TEXT NOT NULL,
    check_definition_version TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE receipts (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL UNIQUE,
    source_path TEXT NOT NULL UNIQUE,
    task_type TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    stage_count INTEGER NOT NULL,
    degraded INTEGER NOT NULL CHECK (degraded IN (0, 1)),
    imported_at TEXT NOT NULL
  );

  CREATE TABLE work_items (
    id TEXT PRIMARY KEY,
    repository_id TEXT REFERENCES repositories(id) ON DELETE SET NULL,
    source_type TEXT NOT NULL,
    source_ref TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    claim TEXT NOT NULL,
    source_label TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    snapshot_fingerprint TEXT,
    human_verdict TEXT CHECK (human_verdict IN ('accepted', 'changes-requested', 'rejected'))
  );

  CREATE INDEX repositories_updated_at_idx ON repositories(updated_at DESC);
  CREATE INDEX receipts_started_at_idx ON receipts(started_at DESC);
  CREATE INDEX work_items_updated_at_idx ON work_items(updated_at DESC);
`;

const migrationTwo = `
  CREATE TABLE acceptance_contracts (
    id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    title TEXT NOT NULL,
    criteria_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE checks (
    id TEXT PRIMARY KEY,
    repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    executable TEXT NOT NULL,
    args_json TEXT NOT NULL,
    cwd_relative TEXT NOT NULL,
    timeout_ms INTEGER NOT NULL,
    max_output_bytes INTEGER NOT NULL,
    definition_hash TEXT NOT NULL,
    approved_at TEXT NOT NULL
  );

  CREATE TABLE evidence (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    check_id TEXT NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    result TEXT NOT NULL,
    repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
    snapshot_fingerprint TEXT NOT NULL,
    head TEXT NOT NULL,
    contract_version TEXT NOT NULL,
    check_definition_version TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    stdout TEXT NOT NULL,
    stderr TEXT NOT NULL,
    artifact_hashes_json TEXT NOT NULL,
    invalid_reason TEXT
  );

  CREATE TABLE verdicts (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    decision TEXT NOT NULL CHECK (decision IN ('accepted', 'changes-requested', 'rejected')),
    note TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    snapshot_fingerprint TEXT NOT NULL,
    contract_version TEXT NOT NULL,
    evidence_ids_json TEXT NOT NULL,
    override_reason TEXT
  );

  CREATE INDEX checks_repository_idx ON checks(repository_id);
  CREATE INDEX evidence_work_item_idx ON evidence(work_item_id, completed_at DESC);
  CREATE INDEX verdicts_work_item_idx ON verdicts(work_item_id, decided_at DESC);
`;

const migrationThree = `
  ALTER TABLE repositories ADD COLUMN worktree_hash TEXT NOT NULL
    DEFAULT '0000000000000000000000000000000000000000000000000000000000000000';
  ALTER TABLE repositories ADD COLUMN diff_stats_json TEXT NOT NULL
    DEFAULT '{"changedFiles":0,"additions":0,"deletions":0,"binaryFiles":0,"untrackedFiles":0}';
`;

const migrationFour = `
  ALTER TABLE checks ADD COLUMN version_args_json TEXT NOT NULL DEFAULT '["--version"]';
  ALTER TABLE checks ADD COLUMN scope_paths_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE evidence ADD COLUMN tool_version TEXT;
  ALTER TABLE evidence ADD COLUMN exit_code INTEGER;
`;

// Evidence recorded before this migration ran in the operator's work tree and keeps a null isolation.
const migrationFive = `
  ALTER TABLE evidence ADD COLUMN isolation TEXT CHECK (isolation IN ('clean-checkout'));
`;

// Checks approved before this migration have no pinned tool and must be pinned before they run.
const migrationSix = `
  ALTER TABLE checks ADD COLUMN resolved_executable TEXT;
  ALTER TABLE checks ADD COLUMN executable_sha256 TEXT;
  ALTER TABLE evidence ADD COLUMN tool_path TEXT;
  ALTER TABLE evidence ADD COLUMN tool_sha256 TEXT;
`;

// Each work item's verdicts form a chain: a verdict names the one it supersedes and carries the
// next sequence number. Existing verdicts are chained in the order they were decided. From here on
// the database accepts a verdict only at the head of its chain and refuses to change or remove
// verdicts and evidence.
const migrationSeven = `
  ALTER TABLE verdicts ADD COLUMN sequence INTEGER;
  ALTER TABLE verdicts ADD COLUMN previous_verdict_id TEXT REFERENCES verdicts(id);
  UPDATE verdicts SET sequence = (
    SELECT COUNT(*) FROM verdicts AS earlier
    WHERE earlier.work_item_id = verdicts.work_item_id
      AND (earlier.decided_at < verdicts.decided_at
        OR (earlier.decided_at = verdicts.decided_at AND earlier.rowid <= verdicts.rowid))
  );
  UPDATE verdicts SET previous_verdict_id = (
    SELECT earlier.id FROM verdicts AS earlier
    WHERE earlier.work_item_id = verdicts.work_item_id AND earlier.sequence = verdicts.sequence - 1
  );
  CREATE UNIQUE INDEX verdicts_sequence_idx ON verdicts(work_item_id, sequence);

  CREATE TRIGGER verdicts_extend_head BEFORE INSERT ON verdicts
  WHEN NEW.sequence IS NOT (
      SELECT COALESCE(MAX(sequence), 0) + 1 FROM verdicts WHERE work_item_id = NEW.work_item_id
    )
    OR NEW.previous_verdict_id IS NOT (
      SELECT id FROM verdicts WHERE work_item_id = NEW.work_item_id ORDER BY sequence DESC LIMIT 1
    )
  BEGIN
    SELECT RAISE(ABORT, 'A verdict must extend the latest verdict of its work item.');
  END;
  CREATE TRIGGER verdicts_no_update BEFORE UPDATE ON verdicts
  BEGIN
    SELECT RAISE(ABORT, 'Verdict history is append-only.');
  END;
  CREATE TRIGGER verdicts_no_delete BEFORE DELETE ON verdicts
  BEGIN
    SELECT RAISE(ABORT, 'Verdict history is append-only.');
  END;

  ALTER TABLE evidence ADD COLUMN origin TEXT NOT NULL DEFAULT 'local'
    CHECK (origin IN ('local', 'imported'));
  CREATE TRIGGER evidence_no_update BEFORE UPDATE ON evidence
  BEGIN
    SELECT RAISE(ABORT, 'Evidence is append-only.');
  END;
  CREATE TRIGGER evidence_no_delete BEFORE DELETE ON evidence
  BEGIN
    SELECT RAISE(ABORT, 'Evidence is append-only.');
  END;
`;

// A verdict records the hash of the claim the reviewer read; earlier verdicts keep a null hash.
const migrationEight = `
  ALTER TABLE verdicts ADD COLUMN claim_hash TEXT;
`;

// Key material this workspace keeps for itself, created on first use; workspace backups leave it out.
const migrationNine = `
  CREATE TABLE workspace_keys (
    purpose TEXT PRIMARY KEY,
    material TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`;

// A root restored from a backup waits for the operator; only approved roots bound what VeriDone reads.
const migrationTen = `
  ALTER TABLE approved_roots ADD COLUMN status TEXT NOT NULL DEFAULT 'approved'
    CHECK (status IN ('approved', 'pending'));
`;

// The same pinned tool can prepare the checkout, for example with a frozen dependency install, before the check.
const migrationEleven = `
  ALTER TABLE checks ADD COLUMN setup_args_json TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE checks ADD COLUMN setup_timeout_ms INTEGER NOT NULL DEFAULT 600000;
`;

// A check leaves the gate by retirement, with a reason; its record and evidence stay in the history.
const migrationTwelve = `
  ALTER TABLE checks ADD COLUMN retired_at TEXT;
  ALTER TABLE checks ADD COLUMN retired_reason TEXT;
`;

// A receipt is identified by its run id, and one file can hold a new run each time an agent writes it.
const migrationThirteen = `
  CREATE TABLE receipts_by_run (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL UNIQUE,
    source_path TEXT NOT NULL,
    task_type TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    stage_count INTEGER NOT NULL,
    degraded INTEGER NOT NULL CHECK (degraded IN (0, 1)),
    imported_at TEXT NOT NULL
  );
  INSERT INTO receipts_by_run (
    id, run_id, source_path, task_type, status, started_at, completed_at, stage_count, degraded,
    imported_at
  )
  SELECT
    id, run_id, source_path, task_type, status, started_at, completed_at, stage_count, degraded,
    imported_at
  FROM receipts;
  DROP TABLE receipts;
  ALTER TABLE receipts_by_run RENAME TO receipts;
  CREATE INDEX receipts_started_at_idx ON receipts(started_at DESC);
`;

// SQLite's REPLACE removes a conflicting row without firing delete triggers unless the connection enables recursive
// triggers, which each connection chooses for itself. A row that would conflict is refused before that can happen.
const migrationFourteen = `
  CREATE TRIGGER verdicts_no_replace BEFORE INSERT ON verdicts
  WHEN EXISTS (SELECT 1 FROM verdicts WHERE id = NEW.id OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'Verdict history is append-only.');
  END;
  CREATE TRIGGER evidence_no_replace BEFORE INSERT ON evidence
  WHEN EXISTS (SELECT 1 FROM evidence WHERE id = NEW.id OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'Evidence is append-only.');
  END;
`;

// A root, repository or work item leaves the workspace by removal, with a reason. Evidence and verdicts point at
// repository and work item rows and refuse deletion, and packets redact the paths root and repository rows hold, so
// the rows stay.
const migrationFifteen = `
  ALTER TABLE approved_roots ADD COLUMN removed_at TEXT;
  ALTER TABLE approved_roots ADD COLUMN removed_reason TEXT;
  ALTER TABLE repositories ADD COLUMN removed_at TEXT;
  ALTER TABLE repositories ADD COLUMN removed_reason TEXT;
  ALTER TABLE work_items ADD COLUMN removed_at TEXT;
  ALTER TABLE work_items ADD COLUMN removed_reason TEXT;
`;

export type WorkspaceKeyPurpose = 'packet-pseudonyms' | 'packet-signing';

const createKeyMaterial: Record<WorkspaceKeyPurpose, () => string> = {
  'packet-pseudonyms': () => randomBytes(32).toString('hex'),
  // An Ed25519 private key in PKCS #8 PEM; packets carry its public half.
  'packet-signing': () =>
    generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

/** SHA-256 of the title and claim a reviewer reads before deciding. */
export function claimHash(workItem: { title: string; claim: string }): string {
  return createHash('sha256')
    .update(canonicalJson({ title: workItem.title, claim: workItem.claim }))
    .digest('hex');
}

/** What a reviewer saw when opening a verdict; a verdict is recorded only while all of it holds. */
export interface VerdictExpectation {
  fingerprint: string | null;
  verdictId: string | null;
  claimHash: string;
}

export class VerdictConflictError extends Error {
  override readonly name = 'VerdictConflictError';

  constructor(
    readonly reason: 'repository-changed' | 'verdict-changed' | 'claim-changed' | 'sent-changed',
    message: string,
    readonly current: VerdictExpectation,
  ) {
    super(message);
  }
}

/** A record the operator took out of the workspace, and why; both null while it is in. Its row and history stay. */
export interface Removable {
  removedAt: string | null;
  removedReason: string | null;
}

/** A removed record refuses what needs it in the workspace, and the message says how to bring it back. */
export class RemovedRecordError extends Error {
  override readonly name = 'RemovedRecordError';
}

export function assertWorkItemInWorkspace(workItem: Removable & { title: string }): void {
  if (workItem.removedAt) {
    throw new RemovedRecordError(
      `The work item "${workItem.title}" was removed. Put it back under Removed first.`,
    );
  }
}

export function assertRepositoryInWorkspace(repository: Removable & { name: string }): void {
  if (repository.removedAt) {
    throw new RemovedRecordError(
      `The repository ${repository.name} was removed. Put it back under Removed first.`,
    );
  }
}

export interface ApprovedRootRecord extends Removable {
  id: string;
  path: string;
  label: string;
  createdAt: string;
  /** `pending` for a root restored from a backup until the operator approves it on this machine. */
  status: 'approved' | 'pending';
}

interface RootRow {
  id: string;
  canonical_path: string;
  label: string;
  created_at: string;
  status: string;
  removed_at: string | null;
  removed_reason: string | null;
}

const rootColumns = 'id, canonical_path, label, created_at, status, removed_at, removed_reason';

function rootFromRow(row: RootRow): ApprovedRootRecord {
  return {
    id: row.id,
    path: row.canonical_path,
    label: row.label,
    createdAt: row.created_at,
    status: row.status === 'pending' ? 'pending' : 'approved',
    removedAt: row.removed_at,
    removedReason: row.removed_reason,
  };
}

export interface RepositoryRecord extends Removable {
  id: string;
  path: string;
  name: string;
  snapshot: RepositorySnapshot;
  updatedAt: string;
}

export interface ReceiptRecord extends Omit<
  ReceiptPreview,
  'sourcePath' | 'sourceType' | 'sourceLabel' | 'title' | 'claim'
> {
  id: string;
  sourcePath: string;
  importedAt: string;
}

export interface WorkItemRecord extends Removable {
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
  /** SHA-256 of the title and claim, computed when the record is read. */
  claimHash: string;
}

export interface ContractRecord {
  id: string;
  version: string;
  title: string;
  criteria: unknown[];
  createdAt: string;
}

export interface CheckRecord {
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
  /** Canonical path of the tool file the operator approved; null until the tool is pinned. */
  resolvedExecutable: string | null;
  executableSha256: string | null;
  definitionHash: string;
  approvedAt: string;
  /** Arguments the pinned tool runs in the checkout before the check; empty for no setup. */
  setupArgs: string[];
  setupTimeoutMs: number;
  /** When the operator took this check out of the gate, and why; null while it counts. */
  retiredAt: string | null;
  retiredReason: string | null;
}

export interface EvidenceRecord {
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
  startedAt: string;
  completedAt: string;
  durationMs: number;
  toolVersion: string | null;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  artifactHashes: string[];
  invalidReason: string | null;
  /** `clean-checkout` when the check ran in a verifier-owned checkout of the bound commit. */
  isolation: 'clean-checkout' | null;
  /** The pinned tool file that ran, and its SHA-256 as verified immediately before the run. */
  toolPath: string | null;
  toolSha256: string | null;
  /** `imported` evidence came from a workspace backup; it stays history and satisfies no gate. */
  origin: 'local' | 'imported';
}

/** An evidence record without its output, which can run to millions of characters per record. */
export type EvidenceSummary = Omit<EvidenceRecord, 'stdout' | 'stderr'>;

const evidenceSummaryColumns = `
  id, work_item_id, check_id, kind, label, result, repository_id, snapshot_fingerprint, head,
  contract_version, check_definition_version, started_at, completed_at, duration_ms, tool_version,
  exit_code, artifact_hashes_json, invalid_reason, isolation, tool_path, tool_sha256, origin
`;

export interface VerdictRecord {
  id: string;
  workItemId: string;
  decision: 'accepted' | 'changes-requested' | 'rejected';
  note: string;
  decidedAt: string;
  snapshotFingerprint: string;
  contractVersion: string;
  evidenceIds: string[];
  overrideReason: string | null;
  /** Position in the work item's verdict chain, starting at 1. */
  sequence: number;
  /** The verdict this one supersedes; null for the first verdict on a work item. */
  previousVerdictId: string | null;
  /** Hash of the claim the reviewer read; null for verdicts recorded before it was kept. */
  claimHash: string | null;
}

export class VeriDoneDatabase {
  readonly connection: Database.Database;

  constructor(filename: string) {
    if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
    this.connection = new Database(filename);
    this.connection.pragma('foreign_keys = ON');
    this.connection.pragma('journal_mode = WAL');
    this.connection.pragma('synchronous = NORMAL');
    this.migrate();
  }

  private migrate(): void {
    this.connection.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)',
    );
    const migrations = [
      { version: 1, sql: migrationOne },
      { version: 2, sql: migrationTwo },
      { version: 3, sql: migrationThree },
      { version: 4, sql: migrationFour },
      { version: 5, sql: migrationFive },
      { version: 6, sql: migrationSix },
      { version: 7, sql: migrationSeven },
      { version: 8, sql: migrationEight },
      { version: 9, sql: migrationNine },
      { version: 10, sql: migrationTen },
      { version: 11, sql: migrationEleven },
      { version: 12, sql: migrationTwelve },
      { version: 13, sql: migrationThirteen },
      { version: 14, sql: migrationFourteen },
      { version: 15, sql: migrationFifteen },
    ];

    for (const migration of migrations) {
      const existing = this.connection
        .prepare('SELECT version FROM schema_migrations WHERE version = ?')
        .get(migration.version);
      if (existing) continue;
      this.connection.transaction(() => {
        this.connection.exec(migration.sql);
        this.connection
          .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(migration.version, new Date().toISOString());
      })();
    }

    this.connection
      .prepare(
        `INSERT OR IGNORE INTO acceptance_contracts
          (id, version, title, criteria_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        defaultContract.id,
        defaultContract.version,
        defaultContract.title,
        JSON.stringify(defaultContract.criteria),
        new Date().toISOString(),
      );
  }

  close(): void {
    this.connection.close();
  }

  /** This workspace's key material for one purpose, created on first use. */
  workspaceKey(purpose: WorkspaceKeyPurpose): string {
    const select = this.connection.prepare('SELECT material FROM workspace_keys WHERE purpose = ?');
    const existing = select.get(purpose) as { material: string } | undefined;
    if (existing) return existing.material;
    this.connection
      .prepare(
        'INSERT OR IGNORE INTO workspace_keys (purpose, material, created_at) VALUES (?, ?, ?)',
      )
      .run(purpose, createKeyMaterial[purpose](), new Date().toISOString());
    return (select.get(purpose) as { material: string }).material;
  }

  /** Adds a root the operator chose; adding the path of a restored or a removed root again approves it. */
  addApprovedRoot(canonicalPath: string, label = path.basename(canonicalPath)): ApprovedRootRecord {
    this.connection
      .prepare(
        `INSERT INTO approved_roots (id, canonical_path, label, created_at, status)
         VALUES (@id, @path, @label, @createdAt, 'approved')
         ON CONFLICT(canonical_path) DO UPDATE SET
           label = excluded.label,
           status = 'approved',
           removed_at = NULL,
           removed_reason = NULL`,
      )
      .run({
        id: randomUUID(),
        path: canonicalPath,
        label: label || canonicalPath,
        createdAt: new Date().toISOString(),
      });
    const existing = this.connection
      .prepare(`SELECT ${rootColumns} FROM approved_roots WHERE canonical_path = ?`)
      .get(canonicalPath) as RootRow | undefined;
    if (!existing) throw new Error('The approved root could not be persisted.');
    return rootFromRow(existing);
  }

  /** The roots that bound what VeriDone reads. */
  listApprovedRoots(): ApprovedRootRecord[] {
    return this.listActiveRoots().filter((root) => root.status === 'approved');
  }

  /** The roots in the workspace, restored ones still waiting for approval included. */
  listActiveRoots(): ApprovedRootRecord[] {
    return this.listRoots().filter((root) => root.removedAt === null);
  }

  /**
   * Every root, removed ones included: packets redact their paths, and backups carry them. What acts on a root reads
   * `listActiveRoots` or `listApprovedRoots`.
   */
  listRoots(): ApprovedRootRecord[] {
    return (
      this.connection
        .prepare(`SELECT ${rootColumns} FROM approved_roots ORDER BY label COLLATE NOCASE`)
        .all() as RootRow[]
    ).map(rootFromRow);
  }

  getRoot(id: string): ApprovedRootRecord | null {
    const row = this.connection
      .prepare(`SELECT ${rootColumns} FROM approved_roots WHERE id = ?`)
      .get(id) as RootRow | undefined;
    return row ? rootFromRow(row) : null;
  }

  getApprovedRoot(id: string): ApprovedRootRecord | null {
    const root = this.getRoot(id);
    return root?.status === 'approved' && root.removedAt === null ? root : null;
  }

  /** Approves a restored root, or puts a removed one back. */
  approveRoot(id: string): ApprovedRootRecord | null {
    this.connection
      .prepare(
        "UPDATE approved_roots SET status = 'approved', removed_at = NULL, removed_reason = NULL WHERE id = ?",
      )
      .run(id);
    return this.getRoot(id);
  }

  /** Takes a root out of what VeriDone reads, with the repositories named that the operator removes along with it. */
  removeRoot(
    id: string,
    reason: string,
    repositoryIds: readonly string[] = [],
  ): { root: ApprovedRootRecord; repositories: RepositoryRecord[] } {
    return this.connection.transaction(() => {
      const removedAt = new Date().toISOString();
      const result = this.connection
        .prepare(
          'UPDATE approved_roots SET removed_at = ?, removed_reason = ? WHERE id = ? AND removed_at IS NULL',
        )
        .run(removedAt, reason, id);
      const root = this.getRoot(id);
      if (!root) throw new Error('The root does not exist.');
      if (result.changes !== 1) {
        throw new RemovedRecordError(`The root ${root.label} is already removed.`);
      }
      return {
        root,
        repositories: repositoryIds.map((item) => this.removeRepository(item, reason)),
      };
    })();
  }

  /** The stored row of a repository the operator removed; such a row keeps its last captured state. */
  private removedRepositoryAt(canonicalPath: string): RepositoryRecord | null {
    const row = this.connection
      .prepare('SELECT * FROM repositories WHERE canonical_path = ? AND removed_at IS NOT NULL')
      .get(canonicalPath) as Record<string, unknown> | undefined;
    return row ? this.repositoryFromRow(row) : null;
  }

  /**
   * Stores what a capture read. A capture can finish after the operator removed the repository, which it then leaves
   * as it is; only the operator adding the repository again, with `putBack`, brings it back.
   */
  upsertRepository(
    canonicalPath: string,
    captured: RepositorySnapshot,
    options: { putBack?: boolean } = {},
  ): RepositoryRecord {
    if (!options.putBack) {
      const removed = this.removedRepositoryAt(canonicalPath);
      if (removed) return removed;
    }
    // A capture can finish after the check set changed. The version comes from the set as it stands now, so that
    // a slow capture never writes an older version back and lets evidence from that older set count again.
    const snapshot: RepositorySnapshot = {
      ...captured,
      checkDefinitionVersion:
        this.activeCheckVersion(captured.repositoryId) ?? captured.checkDefinitionVersion,
    };
    const updatedAt = new Date().toISOString();
    const values = {
      id: snapshot.repositoryId,
      path: canonicalPath,
      name: path.basename(canonicalPath),
      branch: snapshot.branch,
      head: snapshot.head,
      fingerprint: snapshot.fingerprint,
      statusEntries: JSON.stringify(snapshot.statusEntries),
      submoduleEntries: JSON.stringify(snapshot.submoduleEntries),
      worktreeHash: snapshot.worktreeHash,
      diffStats: JSON.stringify(snapshot.diffStats),
      contractVersion: snapshot.contractVersion,
      checkDefinitionVersion: snapshot.checkDefinitionVersion,
      capturedAt: snapshot.capturedAt,
      updatedAt,
    };
    this.connection
      .prepare(
        `INSERT INTO repositories (
          id, canonical_path, name, branch, head, fingerprint, status_entries_json,
          submodule_entries_json, worktree_hash, diff_stats_json, contract_version,
          check_definition_version, captured_at, updated_at
        ) VALUES (
          @id, @path, @name, @branch, @head, @fingerprint, @statusEntries,
          @submoduleEntries, @worktreeHash, @diffStats, @contractVersion,
          @checkDefinitionVersion, @capturedAt, @updatedAt
        ) ON CONFLICT(canonical_path) DO UPDATE SET
          id = excluded.id,
          name = excluded.name,
          branch = excluded.branch,
          head = excluded.head,
          fingerprint = excluded.fingerprint,
          status_entries_json = excluded.status_entries_json,
          submodule_entries_json = excluded.submodule_entries_json,
          worktree_hash = excluded.worktree_hash,
          diff_stats_json = excluded.diff_stats_json,
          contract_version = excluded.contract_version,
          check_definition_version = excluded.check_definition_version,
          captured_at = excluded.captured_at,
          updated_at = excluded.updated_at,
          removed_at = NULL,
          removed_reason = NULL`,
      )
      .run(values);
    return {
      id: snapshot.repositoryId,
      path: canonicalPath,
      name: values.name,
      snapshot,
      updatedAt,
      removedAt: null,
      removedReason: null,
    };
  }

  /**
   * Every repository, removed ones included: their work items, evidence and packets read them, packets redact their
   * paths, and backups carry them. What acts on a repository reads `listActiveRepositories`.
   */
  listRepositories(): RepositoryRecord[] {
    return (
      this.connection.prepare('SELECT * FROM repositories ORDER BY updated_at DESC').all() as Array<
        Record<string, unknown>
      >
    ).map((row) => this.repositoryFromRow(row));
  }

  listActiveRepositories(): RepositoryRecord[] {
    return this.listRepositories().filter((repository) => repository.removedAt === null);
  }

  getRepository(id: string): RepositoryRecord | null {
    const row = this.connection.prepare('SELECT * FROM repositories WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    return row ? this.repositoryFromRow(row) : null;
  }

  /** Stops reading a repository. Its checks and the work items bound to it stay, on the last state captured. */
  removeRepository(id: string, reason: string): RepositoryRecord {
    const result = this.connection
      .prepare(
        'UPDATE repositories SET removed_at = ?, removed_reason = ? WHERE id = ? AND removed_at IS NULL',
      )
      .run(new Date().toISOString(), reason, id);
    const repository = this.getRepository(id);
    if (!repository) throw new Error('The repository does not exist.');
    if (result.changes !== 1) {
      throw new RemovedRecordError(`The repository ${repository.name} is already removed.`);
    }
    return repository;
  }

  putBackRepository(id: string): RepositoryRecord {
    const result = this.connection
      .prepare(
        'UPDATE repositories SET removed_at = NULL, removed_reason = NULL WHERE id = ? AND removed_at IS NOT NULL',
      )
      .run(id);
    if (result.changes !== 1) throw new Error('The repository is not removed.');
    const repository = this.getRepository(id);
    if (!repository) throw new Error('The repository could not be read.');
    return repository;
  }

  private repositoryFromRow(row: Record<string, unknown>): RepositoryRecord {
    const snapshot: RepositorySnapshot = {
      repositoryId: String(row.id),
      head: String(row.head),
      branch: row.branch === null ? null : String(row.branch),
      statusEntries: JSON.parse(String(row.status_entries_json)) as string[],
      submoduleEntries: JSON.parse(String(row.submodule_entries_json)) as string[],
      worktreeHash: String(row.worktree_hash),
      diffStats: JSON.parse(String(row.diff_stats_json)) as RepositorySnapshot['diffStats'],
      contractVersion: String(row.contract_version),
      checkDefinitionVersion: String(row.check_definition_version),
      fingerprint: String(row.fingerprint),
      capturedAt: String(row.captured_at),
    };
    return {
      id: String(row.id),
      path: String(row.canonical_path),
      name: String(row.name),
      snapshot,
      updatedAt: String(row.updated_at),
      removedAt: row.removed_at === null ? null : String(row.removed_at),
      removedReason: row.removed_reason === null ? null : String(row.removed_reason),
    };
  }

  importReceipt(preview: ReceiptPreview): { receipt: ReceiptRecord; workItem: WorkItemRecord } {
    const importedAt = new Date().toISOString();
    const receipt: ReceiptRecord = {
      id: randomUUID(),
      ...preview,
      importedAt,
    };
    const workItem: WorkItemRecord = {
      id: randomUUID(),
      repositoryId: null,
      sourceType: preview.sourceType,
      sourceRef: `${preview.sourceType}:${preview.runId}`,
      title: preview.title,
      claim: preview.claim,
      sourceLabel: preview.sourceLabel,
      updatedAt: preview.completedAt ?? preview.startedAt,
      snapshotFingerprint: null,
      humanVerdict: null,
      claimHash: claimHash(preview),
      removedAt: null,
      removedReason: null,
    };

    this.connection.transaction(() => {
      const existing = this.connection
        .prepare('SELECT id, title, claim, removed_at FROM work_items WHERE source_ref = ?')
        .get(workItem.sourceRef) as
        { id: string; title: string; claim: string; removed_at: string | null } | undefined;
      // A work item the operator removed stays as it is, with its receipt, whatever the run reports now: a receipt
      // changed behind it could clear what holds its gate when it goes back.
      const removed = Boolean(existing?.removed_at);
      // A verdict judged the claim it was recorded on; a re-import must not change that claim.
      if (
        existing &&
        !removed &&
        claimHash(existing) !== workItem.claimHash &&
        this.latestVerdict(existing.id)
      ) {
        throw new Error(
          `The work item for ${workItem.sourceRef} already has a verdict, so its claim cannot change. Import the revised claim under a new run_id.`,
        );
      }
      this.connection
        .prepare(
          `INSERT INTO receipts (
            id, run_id, source_path, task_type, status, started_at, completed_at,
            stage_count, degraded, imported_at
          ) VALUES (
            @id, @runId, @sourcePath, @taskType, @status, @startedAt, @completedAt,
            @stageCount, @degraded, @importedAt
          ) ON CONFLICT(run_id) DO ${
            removed
              ? 'NOTHING'
              : `UPDATE SET
            source_path = excluded.source_path,
            task_type = excluded.task_type,
            status = excluded.status,
            started_at = excluded.started_at,
            completed_at = excluded.completed_at,
            stage_count = excluded.stage_count,
            degraded = excluded.degraded,
            imported_at = excluded.imported_at`
          }`,
        )
        .run({ ...receipt, degraded: receipt.degraded ? 1 : 0 });
      if (removed) return;
      this.connection
        .prepare(
          `INSERT INTO work_items (
            id, repository_id, source_type, source_ref, title, claim, source_label,
            updated_at, snapshot_fingerprint, human_verdict
          ) VALUES (
            @id, @repositoryId, @sourceType, @sourceRef, @title, @claim, @sourceLabel,
            @updatedAt, @snapshotFingerprint, @humanVerdict
          ) ON CONFLICT(source_ref) DO UPDATE SET
            title = excluded.title,
            claim = excluded.claim,
            source_label = excluded.source_label,
            updated_at = excluded.updated_at`,
        )
        .run(workItem);
    })();

    const persistedReceipt = this.listReceipts().find((item) => item.runId === preview.runId);
    const persistedWorkItem = this.listWorkItems().find(
      (item) => item.sourceRef === workItem.sourceRef,
    );
    if (!persistedReceipt || !persistedWorkItem)
      throw new Error('The receipt import did not commit.');
    return { receipt: persistedReceipt, workItem: persistedWorkItem };
  }

  importReceipts(
    previews: ReceiptPreview[],
  ): Array<{ receipt: ReceiptRecord; workItem: WorkItemRecord }> {
    return this.connection.transaction(() =>
      previews.map((preview) => this.importReceipt(preview)),
    )();
  }

  listReceipts(): ReceiptRecord[] {
    return (
      this.connection.prepare('SELECT * FROM receipts ORDER BY started_at DESC').all() as Array<
        Record<string, unknown>
      >
    ).map((row) => ({
      id: String(row.id),
      runId: String(row.run_id),
      sourcePath: String(row.source_path),
      taskType: String(row.task_type),
      status: String(row.status),
      startedAt: String(row.started_at),
      completedAt: row.completed_at === null ? null : String(row.completed_at),
      stageCount: Number(row.stage_count),
      degraded: Boolean(row.degraded),
      importedAt: String(row.imported_at),
    }));
  }

  /**
   * Every work item, removed ones included: packets and backups read them. What acts on a work item reads
   * `listActiveWorkItems`.
   */
  listWorkItems(): WorkItemRecord[] {
    return (
      this.connection.prepare('SELECT * FROM work_items ORDER BY updated_at DESC').all() as Array<
        Record<string, unknown>
      >
    ).map((row) => ({
      id: String(row.id),
      repositoryId: row.repository_id === null ? null : String(row.repository_id),
      sourceType: String(row.source_type),
      sourceRef: String(row.source_ref),
      title: String(row.title),
      claim: String(row.claim),
      sourceLabel: String(row.source_label),
      updatedAt: String(row.updated_at),
      snapshotFingerprint:
        row.snapshot_fingerprint === null ? null : String(row.snapshot_fingerprint),
      humanVerdict:
        row.human_verdict === null
          ? null
          : (String(row.human_verdict) as WorkItemRecord['humanVerdict']),
      claimHash: claimHash({ title: String(row.title), claim: String(row.claim) }),
      removedAt: row.removed_at === null ? null : String(row.removed_at),
      removedReason: row.removed_reason === null ? null : String(row.removed_reason),
    }));
  }

  listActiveWorkItems(): WorkItemRecord[] {
    return this.listWorkItems().filter((item) => item.removedAt === null);
  }

  getWorkItem(id: string): WorkItemRecord | null {
    return this.listWorkItems().find((item) => item.id === id) ?? null;
  }

  /** Takes a work item out of the inbox and the gates. Its receipt, evidence and verdicts stay. */
  removeWorkItem(id: string, reason: string): WorkItemRecord {
    const result = this.connection
      .prepare(
        'UPDATE work_items SET removed_at = ?, removed_reason = ? WHERE id = ? AND removed_at IS NULL',
      )
      .run(new Date().toISOString(), reason, id);
    const workItem = this.getWorkItem(id);
    if (!workItem) throw new Error('The work item does not exist.');
    if (result.changes !== 1) {
      throw new RemovedRecordError(`The work item "${workItem.title}" is already removed.`);
    }
    return workItem;
  }

  putBackWorkItem(id: string): WorkItemRecord {
    const result = this.connection
      .prepare(
        'UPDATE work_items SET removed_at = NULL, removed_reason = NULL WHERE id = ? AND removed_at IS NOT NULL',
      )
      .run(id);
    if (result.changes !== 1) throw new Error('The work item is not removed.');
    const workItem = this.getWorkItem(id);
    if (!workItem) throw new Error('The work item could not be read.');
    return workItem;
  }

  listContracts(): ContractRecord[] {
    return (
      this.connection
        .prepare('SELECT * FROM acceptance_contracts ORDER BY created_at')
        .all() as Array<Record<string, unknown>>
    ).map((row) => ({
      id: String(row.id),
      version: String(row.version),
      title: String(row.title),
      criteria: JSON.parse(String(row.criteria_json)) as unknown[],
      createdAt: String(row.created_at),
    }));
  }

  linkWorkItem(workItemId: string, repositoryId: string): WorkItemRecord {
    const repository = this.getRepository(repositoryId);
    if (!repository) throw new Error('The repository does not exist.');
    assertRepositoryInWorkspace(repository);
    const current = this.getWorkItem(workItemId);
    if (current) assertWorkItemInWorkspace(current);
    const result = this.connection
      .prepare(
        `UPDATE work_items
         SET repository_id = ?, snapshot_fingerprint = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(repositoryId, repository.snapshot.fingerprint, new Date().toISOString(), workItemId);
    if (result.changes !== 1) throw new Error('The work item does not exist.');
    const workItem = this.getWorkItem(workItemId);
    if (!workItem) throw new Error('The linked work item could not be read.');
    return workItem;
  }

  addCheck(
    input: Omit<CheckRecord, 'id' | 'approvedAt' | 'retiredAt' | 'retiredReason'>,
  ): CheckRecord {
    const repository = this.getRepository(input.repositoryId);
    if (!repository) throw new Error('The repository does not exist.');
    assertRepositoryInWorkspace(repository);
    const record: CheckRecord = {
      ...input,
      id: randomUUID(),
      approvedAt: new Date().toISOString(),
      retiredAt: null,
      retiredReason: null,
    };
    this.connection
      .prepare(
        `INSERT INTO checks (
          id, repository_id, label, kind, executable, args_json, cwd_relative,
          timeout_ms, max_output_bytes, definition_hash, approved_at,
          version_args_json, scope_paths_json, resolved_executable, executable_sha256,
          setup_args_json, setup_timeout_ms
        ) VALUES (
          @id, @repositoryId, @label, @kind, @executable, @argsJson, @cwdRelative,
          @timeoutMs, @maxOutputBytes, @definitionHash, @approvedAt,
          @versionArgsJson, @scopePathsJson, @resolvedExecutable, @executableSha256,
          @setupArgsJson, @setupTimeoutMs
        )`,
      )
      .run({
        ...record,
        argsJson: JSON.stringify(record.args),
        versionArgsJson: JSON.stringify(record.versionArgs),
        scopePathsJson: JSON.stringify(record.scopePaths),
        setupArgsJson: JSON.stringify(record.setupArgs),
      });
    this.recordCheckVersion(record.repositoryId);
    return record;
  }

  /** The version of a repository's check set, which evidence must match to count; null with no check counting. */
  activeCheckVersion(repositoryId: string): string | null {
    const checks = this.listActiveChecks(repositoryId);
    if (checks.length === 0) return null;
    return createHash('sha256')
      .update(canonicalJson(checks.map((check) => check.definitionHash).sort()))
      .digest('hex');
  }

  /** Stores the check set's version as soon as the set changes, ahead of the next capture of the repository. */
  private recordCheckVersion(repositoryId: string): void {
    const version = this.activeCheckVersion(repositoryId);
    if (version === null) return;
    this.connection
      .prepare('UPDATE repositories SET check_definition_version = ? WHERE id = ?')
      .run(version, repositoryId);
  }

  /** Records a newly approved tool file for a check; its definition hash changes with it. */
  updateCheckPin(
    checkId: string,
    tool: { path: string; sha256: string },
    definitionHash: string,
  ): CheckRecord {
    const result = this.connection
      .prepare(
        `UPDATE checks
         SET resolved_executable = ?, executable_sha256 = ?, definition_hash = ?, approved_at = ?
         WHERE id = ?`,
      )
      .run(tool.path, tool.sha256, definitionHash, new Date().toISOString(), checkId);
    if (result.changes !== 1) throw new Error('The approved check does not exist.');
    const check = this.getCheck(checkId);
    if (!check) throw new Error('The pinned check could not be read.');
    this.recordCheckVersion(check.repositoryId);
    return check;
  }

  /** Takes a check out of the gate. The record and its evidence stay in the history. */
  retireCheck(checkId: string, reason: string): CheckRecord {
    const result = this.connection
      .prepare(
        `UPDATE checks SET retired_at = ?, retired_reason = ? WHERE id = ? AND retired_at IS NULL`,
      )
      .run(new Date().toISOString(), reason, checkId);
    if (result.changes !== 1) throw new Error('The check is already retired or does not exist.');
    const check = this.getCheck(checkId);
    if (!check) throw new Error('The retired check could not be read.');
    this.recordCheckVersion(check.repositoryId);
    return check;
  }

  /** Approves a new definition and retires the old check together, so a refusal leaves neither half done. */
  replaceCheck(
    checkId: string,
    replacement: Parameters<VeriDoneDatabase['addCheck']>[0],
    reason: string,
  ): { check: CheckRecord; retired: CheckRecord } {
    return this.connection.transaction(() => {
      const check = this.addCheck(replacement);
      return { check, retired: this.retireCheck(checkId, reason) };
    })();
  }

  /** The checks that count toward a repository's gate. */
  listActiveChecks(repositoryId: string): CheckRecord[] {
    return this.listChecks().filter(
      (check) => check.repositoryId === repositoryId && check.retiredAt === null,
    );
  }

  listChecks(): CheckRecord[] {
    return (
      this.connection.prepare('SELECT * FROM checks ORDER BY approved_at').all() as Array<
        Record<string, unknown>
      >
    ).map((row) => ({
      id: String(row.id),
      repositoryId: String(row.repository_id),
      label: String(row.label),
      kind: String(row.kind),
      executable: String(row.executable),
      args: JSON.parse(String(row.args_json)) as string[],
      versionArgs: JSON.parse(String(row.version_args_json)) as string[],
      scopePaths: JSON.parse(String(row.scope_paths_json)) as string[],
      cwdRelative: String(row.cwd_relative),
      timeoutMs: Number(row.timeout_ms),
      maxOutputBytes: Number(row.max_output_bytes),
      resolvedExecutable: row.resolved_executable === null ? null : String(row.resolved_executable),
      executableSha256: row.executable_sha256 === null ? null : String(row.executable_sha256),
      definitionHash: String(row.definition_hash),
      approvedAt: String(row.approved_at),
      setupArgs: JSON.parse(String(row.setup_args_json)) as string[],
      setupTimeoutMs: Number(row.setup_timeout_ms),
      retiredAt: row.retired_at === null ? null : String(row.retired_at),
      retiredReason: row.retired_reason === null ? null : String(row.retired_reason),
    }));
  }

  getCheck(id: string): CheckRecord | null {
    return this.listChecks().find((check) => check.id === id) ?? null;
  }

  recordEvidence(input: Omit<EvidenceRecord, 'id'>): EvidenceRecord {
    const record: EvidenceRecord = { ...input, id: randomUUID() };
    this.insertEvidence(record);
    return record;
  }

  /** Adds evidence from a workspace backup under its original ID, marked as imported. */
  recordImportedEvidence(input: Omit<EvidenceRecord, 'origin'>): EvidenceRecord {
    const record: EvidenceRecord = { ...input, origin: 'imported' };
    this.insertEvidence(record);
    return record;
  }

  private insertEvidence(record: EvidenceRecord): void {
    this.connection
      .prepare(
        `INSERT INTO evidence (
          id, work_item_id, check_id, kind, label, result, repository_id,
          snapshot_fingerprint, head, contract_version, check_definition_version,
          started_at, completed_at, duration_ms, tool_version, exit_code, stdout, stderr,
          artifact_hashes_json, invalid_reason, isolation, tool_path, tool_sha256, origin
        ) VALUES (
          @id, @workItemId, @checkId, @kind, @label, @result, @repositoryId,
          @snapshotFingerprint, @head, @contractVersion, @checkDefinitionVersion,
          @startedAt, @completedAt, @durationMs, @toolVersion, @exitCode, @stdout, @stderr,
          @artifactHashesJson, @invalidReason, @isolation, @toolPath, @toolSha256, @origin
        )`,
      )
      .run({ ...record, artifactHashesJson: JSON.stringify(record.artifactHashes) });
  }

  /** The bytes of stored check output, read without loading it. */
  evidenceOutputBytes(): number {
    const row = this.connection
      .prepare(
        `SELECT COALESCE(SUM(LENGTH(CAST(stdout AS BLOB)) + LENGTH(CAST(stderr AS BLOB))), 0) AS bytes
         FROM evidence`,
      )
      .get() as { bytes: number };
    return row.bytes;
  }

  getEvidence(id: string): EvidenceRecord | null {
    const row = this.connection.prepare('SELECT * FROM evidence WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    return row ? this.evidenceFromRow(row) : null;
  }

  listEvidence(workItemId?: string): EvidenceRecord[] {
    const rows = workItemId
      ? (this.connection
          .prepare('SELECT * FROM evidence WHERE work_item_id = ? ORDER BY completed_at DESC')
          .all(workItemId) as Array<Record<string, unknown>>)
      : (this.connection
          .prepare('SELECT * FROM evidence ORDER BY completed_at DESC')
          .all() as Array<Record<string, unknown>>);
    return rows.map((row) => this.evidenceFromRow(row));
  }

  /** Evidence without its output, for reads that run often or need only the result. */
  listEvidenceSummaries(workItemId?: string): EvidenceSummary[] {
    const rows = workItemId
      ? (this.connection
          .prepare(
            `SELECT ${evidenceSummaryColumns} FROM evidence WHERE work_item_id = ? ORDER BY completed_at DESC`,
          )
          .all(workItemId) as Array<Record<string, unknown>>)
      : (this.connection
          .prepare(`SELECT ${evidenceSummaryColumns} FROM evidence ORDER BY completed_at DESC`)
          .all() as Array<Record<string, unknown>>);
    return rows.map((row) => this.evidenceSummaryFromRow(row));
  }

  private evidenceFromRow(row: Record<string, unknown>): EvidenceRecord {
    return {
      ...this.evidenceSummaryFromRow(row),
      stdout: String(row.stdout),
      stderr: String(row.stderr),
    };
  }

  private evidenceSummaryFromRow(row: Record<string, unknown>): EvidenceSummary {
    return {
      id: String(row.id),
      workItemId: String(row.work_item_id),
      checkId: String(row.check_id),
      kind: String(row.kind),
      label: String(row.label),
      result: String(row.result),
      repositoryId: String(row.repository_id),
      snapshotFingerprint: String(row.snapshot_fingerprint),
      head: String(row.head),
      contractVersion: String(row.contract_version),
      checkDefinitionVersion: String(row.check_definition_version),
      startedAt: String(row.started_at),
      completedAt: String(row.completed_at),
      durationMs: Number(row.duration_ms),
      toolVersion: row.tool_version === null ? null : String(row.tool_version),
      exitCode: row.exit_code === null ? null : Number(row.exit_code),
      artifactHashes: JSON.parse(String(row.artifact_hashes_json)) as string[],
      invalidReason: row.invalid_reason === null ? null : String(row.invalid_reason),
      isolation: row.isolation === 'clean-checkout' ? 'clean-checkout' : null,
      toolPath: row.tool_path === null ? null : String(row.tool_path),
      toolSha256: row.tool_sha256 === null ? null : String(row.tool_sha256),
      origin: row.origin === 'imported' ? 'imported' : 'local',
    };
  }

  /** The state a verdict on this work item is compared with: its repository's fingerprint, latest verdict and claim. */
  private currentExpectation(workItem: WorkItemRecord): {
    current: VerdictExpectation;
    head: VerdictRecord | null;
  } {
    const repository = workItem.repositoryId ? this.getRepository(workItem.repositoryId) : null;
    const head = this.latestVerdict(workItem.id);
    return {
      current: {
        fingerprint: repository?.snapshot.fingerprint ?? null,
        verdictId: head?.id ?? null,
        claimHash: workItem.claimHash,
      },
      head,
    };
  }

  /**
   * The verdict a page sent before under this id, whose first answer may never have reached it; null when no verdict has
   * the id. The same id with another work item, decision, note or override reason is another verdict, refused with a
   * VerdictConflictError. A verdict recorded with no override reason kept none because every gate passed then, so any
   * reason sent again with it changes nothing.
   */
  verdictSentBefore(
    id: string,
    sent: Pick<VerdictRecord, 'workItemId' | 'decision' | 'note' | 'overrideReason'>,
  ): VerdictRecord | null {
    const recorded = this.getVerdict(id);
    if (!recorded) return null;
    if (
      recorded.workItemId === sent.workItemId &&
      recorded.decision === sent.decision &&
      recorded.note === sent.note &&
      (recorded.overrideReason === null || recorded.overrideReason === sent.overrideReason)
    ) {
      return recorded;
    }
    const workItem = this.getWorkItem(sent.workItemId);
    throw new VerdictConflictError(
      'sent-changed',
      'This verdict was recorded when it was first sent, with the decision, note, and override reason it had then. Close this dialog to see it.',
      workItem
        ? this.currentExpectation(workItem).current
        : { fingerprint: null, verdictId: null, claimHash: '' },
    );
  }

  /** Throws a VerdictConflictError unless the work item still looks as the reviewer saw it. */
  assertVerdictExpectation(
    workItemId: string,
    expected: VerdictExpectation,
  ): { workItem: WorkItemRecord; head: VerdictRecord | null } {
    const workItem = this.getWorkItem(workItemId);
    if (!workItem) throw new Error('The work item does not exist.');
    assertWorkItemInWorkspace(workItem);
    const { current, head } = this.currentExpectation(workItem);
    if (current.fingerprint !== expected.fingerprint) {
      throw new VerdictConflictError(
        'repository-changed',
        'The repository changed after this verdict was opened. Review its current state and decide again.',
        current,
      );
    }
    if (current.verdictId !== expected.verdictId) {
      throw new VerdictConflictError(
        'verdict-changed',
        'Another verdict was recorded for this work item after this one was opened. Review it and decide again.',
        current,
      );
    }
    if (current.claimHash !== expected.claimHash) {
      throw new VerdictConflictError(
        'claim-changed',
        'The claim changed after this verdict was opened. Review the new claim and decide again.',
        current,
      );
    }
    return { workItem, head };
  }

  /**
   * Records a verdict as a compare-and-swap: it is appended only if the repository fingerprint,
   * the latest verdict, and the claim still match what the reviewer saw. `sent` is the verdict as its request sent it,
   * with the override reason a passing gate set drops from the record, for the look for an id already recorded.
   */
  recordVerdict(
    input: Omit<
      VerdictRecord,
      'id' | 'decidedAt' | 'sequence' | 'previousVerdictId' | 'claimHash'
    > & { id?: string },
    expected: VerdictExpectation,
    sent: Pick<VerdictRecord, 'workItemId' | 'decision' | 'note' | 'overrideReason'> = input,
  ): VerdictRecord {
    // IMMEDIATE takes the write lock before reading, so no other writer can interleave.
    return this.connection
      .transaction(() => {
        // Two servers on one database file can both pass the route's look for this id before either writes. The second
        // is refused by its comparison with the state its reviewer saw if the first wrote before it, and otherwise finds
        // the first's record here, under the write lock, compared with what its request sent.
        const recorded = input.id ? this.verdictSentBefore(input.id, sent) : null;
        if (recorded) return recorded;
        const { workItem, head } = this.assertVerdictExpectation(input.workItemId, expected);
        const record: VerdictRecord = {
          ...input,
          id: input.id ?? randomUUID(),
          decidedAt: new Date().toISOString(),
          sequence: (head?.sequence ?? 0) + 1,
          previousVerdictId: head?.id ?? null,
          claimHash: workItem.claimHash,
        };
        this.appendVerdict(record);
        return record;
      })
      .immediate();
  }

  /**
   * Appends a complete verdict record. The database refuses it unless it extends the latest
   * verdict of its work item, so callers that replay a history must replay it in order.
   */
  appendVerdict(record: VerdictRecord): void {
    this.connection
      .prepare(
        `INSERT INTO verdicts (
          id, work_item_id, decision, note, decided_at, snapshot_fingerprint,
          contract_version, evidence_ids_json, override_reason, sequence, previous_verdict_id,
          claim_hash
        ) VALUES (
          @id, @workItemId, @decision, @note, @decidedAt, @snapshotFingerprint,
          @contractVersion, @evidenceIdsJson, @overrideReason, @sequence, @previousVerdictId,
          @claimHash
        )`,
      )
      .run({ ...record, evidenceIdsJson: JSON.stringify(record.evidenceIds) });
    this.connection
      .prepare('UPDATE work_items SET human_verdict = ?, updated_at = ? WHERE id = ?')
      .run(record.decision, record.decidedAt, record.workItemId);
  }

  latestVerdict(workItemId: string): VerdictRecord | null {
    const row = this.connection
      .prepare('SELECT * FROM verdicts WHERE work_item_id = ? ORDER BY sequence DESC LIMIT 1')
      .get(workItemId) as Record<string, unknown> | undefined;
    return row ? this.verdictFromRow(row) : null;
  }

  getVerdict(id: string): VerdictRecord | null {
    const row = this.connection.prepare('SELECT * FROM verdicts WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    return row ? this.verdictFromRow(row) : null;
  }

  /** One work item's verdicts newest first by chain position; all verdicts newest first by time. */
  listVerdicts(workItemId?: string): VerdictRecord[] {
    const rows = workItemId
      ? (this.connection
          .prepare('SELECT * FROM verdicts WHERE work_item_id = ? ORDER BY sequence DESC')
          .all(workItemId) as Array<Record<string, unknown>>)
      : (this.connection
          .prepare('SELECT * FROM verdicts ORDER BY decided_at DESC, sequence DESC')
          .all() as Array<Record<string, unknown>>);
    return rows.map((row) => this.verdictFromRow(row));
  }

  private verdictFromRow(row: Record<string, unknown>): VerdictRecord {
    return {
      id: String(row.id),
      workItemId: String(row.work_item_id),
      decision: String(row.decision) as VerdictRecord['decision'],
      note: String(row.note),
      decidedAt: String(row.decided_at),
      snapshotFingerprint: String(row.snapshot_fingerprint),
      contractVersion: String(row.contract_version),
      evidenceIds: JSON.parse(String(row.evidence_ids_json)) as string[],
      overrideReason: row.override_reason === null ? null : String(row.override_reason),
      sequence: Number(row.sequence),
      previousVerdictId: row.previous_verdict_id === null ? null : String(row.previous_verdict_id),
      claimHash: row.claim_hash === null ? null : String(row.claim_hash),
    };
  }
}
