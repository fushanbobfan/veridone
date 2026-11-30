import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { VerdictConflictError } from './database.js';
import { buildAcceptancePacket } from './packet.js';
import { boundWorkspace } from './test-fixtures.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function workspace() {
  const fixture = await boundWorkspace();
  cleanups.push(fixture.cleanup);
  return fixture;
}

interface VerdictResponse {
  verdict: {
    id: string;
    overrideReason: string | null;
    sequence: number;
    previousVerdictId: string | null;
    claimHash: string | null;
  };
}

interface ConflictResponse {
  error: string;
  reason: string;
  message: string;
}

describe('verdict recording', () => {
  it('records an override reason only when required gates are open', async () => {
    const { post, workItemId, approveCheck, decide } = await workspace();
    const checkId = await approveCheck('process.stdout.write("verified")');

    const overridden = await decide<VerdictResponse>('accepted', 'Accepted before the check ran.', {
      overrideReason: 'The maintainer reviewed the diff by hand.',
    });
    expect(overridden.status).toBe(201);
    expect(overridden.body.verdict.overrideReason).toBe(
      'The maintainer reviewed the diff by hand.',
    );

    const run = await post<{ readiness: { ready: boolean } }>(`/api/v1/checks/${checkId}/run`, {
      workItemId,
    });
    expect(run.body.readiness.ready).toBe(true);

    const accepted = await decide<VerdictResponse>(
      'accepted',
      'Accepted with fresh passing evidence.',
      { overrideReason: 'Sent by a client that thought the gates were open.' },
    );
    expect(accepted.status).toBe(201);
    expect(accepted.body.verdict.overrideReason).toBeNull();
  }, 60_000);

  it('records the claim it judged and the verdict it supersedes', async () => {
    const { decide, expectedState } = await workspace();

    const first = await decide<VerdictResponse>('changes-requested', 'Add a regression test.');
    const second = await decide<VerdictResponse>('rejected', 'The test is still missing.');

    expect(first.body.verdict).toMatchObject({ sequence: 1, previousVerdictId: null });
    expect(second.body.verdict).toMatchObject({
      sequence: 2,
      previousVerdictId: first.body.verdict.id,
      claimHash: (await expectedState()).claimHash,
    });
  }, 60_000);
  it('heads the packet with the latest verdict of the chain, whatever the clocks recorded', async () => {
    const fixture = await workspace();
    await fixture.decide('changes-requested', 'Add a regression test.');
    const first = fixture.database.latestVerdict(fixture.workItemId);
    if (!first) throw new Error('The verdict was not recorded.');
    fixture.database.appendVerdict({
      ...first,
      id: randomUUID(),
      decision: 'rejected',
      note: 'Recorded on a machine whose clock ran behind.',
      decidedAt: '2020-01-01T00:00:00.000Z',
      sequence: 2,
      previousVerdictId: first.id,
    });

    const { packet } = await buildAcceptancePacket(fixture.database, fixture.workItemId);

    expect(packet.verdicts.map((verdict) => verdict.decision)).toEqual([
      'rejected',
      'changes-requested',
    ]);
  }, 60_000);
});

describe('verdicts are compare-and-swap writes', () => {
  it('refuses a verdict on a repository state the reviewer did not see', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    // No refresh runs between the change and the decision; the verdict request captures it.
    await writeFile(path.join(fixture.repositoryPath, 'later.txt'), 'written after review\n');

    const response = await fixture.decide<ConflictResponse>('rejected', 'Rejecting what I saw.', {
      expected,
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      error: 'verdict_conflict',
      reason: 'repository-changed',
    });
    expect(fixture.database.listVerdicts(fixture.workItemId)).toEqual([]);
  }, 60_000);

  it('refuses a verdict when another one was recorded after the reviewer looked', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();

    const first = await fixture.decide('changes-requested', 'First reviewer.', { expected });
    const late = await fixture.decide<ConflictResponse>('rejected', 'Second reviewer.', {
      expected,
    });

    expect(first.status).toBe(201);
    expect(late.status).toBe(409);
    expect(late.body.reason).toBe('verdict-changed');
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('refuses a verdict when the claim changed after the reviewer read it', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    await fixture.writeReceipt('The importer is fixed and also faster.');
    expect((await fixture.importReceipt()).status).toBe(201);

    const response = await fixture.decide<ConflictResponse>('rejected', 'Judged the old claim.', {
      expected,
    });

    expect(response.status).toBe(409);
    expect(response.body.reason).toBe('claim-changed');
  }, 60_000);

  it('records exactly one of two verdicts sent against the same state', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();

    const responses = await Promise.all([
      fixture.decide('rejected', 'Reviewer A.', { expected }),
      fixture.decide('changes-requested', 'Reviewer B.', { expected }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('refuses the second of two verdicts expecting the same state inside one store transaction', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    const verdict = {
      workItemId: fixture.workItemId,
      decision: 'rejected' as const,
      note: 'Reviewer A.',
      snapshotFingerprint: expected.fingerprint ?? '',
      contractVersion: 'default-v1',
      evidenceIds: [],
      overrideReason: null,
    };

    fixture.database.recordVerdict(verdict, expected);

    expect(() =>
      fixture.database.recordVerdict({ ...verdict, note: 'Reviewer B.' }, expected),
    ).toThrow(VerdictConflictError);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('records a verdict sent again with its id once, and answers again with that record', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    const id = randomUUID();

    const first = await fixture.decide<VerdictResponse>('rejected', 'Not this way.', {
      expected,
      id,
    });
    // The first answer never reached the page, which sends the same verdict again.
    const again = await fixture.decide<VerdictResponse>('rejected', 'Not this way.', {
      expected,
      id,
    });

    expect(first.status).toBe(201);
    expect(first.body.verdict.id).toBe(id);
    expect(again.status).toBe(200);
    expect(again.body.verdict).toEqual(first.body.verdict);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('refuses a verdict sent again with its id once its work item is removed, and records nothing more', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    const id = randomUUID();
    const first = await fixture.decide<VerdictResponse>('rejected', 'Not this way.', {
      expected,
      id,
    });
    expect(first.status).toBe(201);
    expect(first.body.verdict.id).toBe(id);
    // The first answer never reached the page, and another window removed the work item before it was sent again.
    const removal = await fixture.post(`/api/v1/work-items/${fixture.workItemId}/remove`, {
      reason: 'Added by mistake.',
      expected: { claimHash: expected.claimHash },
    });
    expect(removal.status).toBe(200);

    const again = await fixture.decide<{ error: string; message: string }>(
      'rejected',
      'Not this way.',
      { expected, id },
    );

    expect(again.status).toBe(409);
    expect(again.body.error).toBe('record_removed');
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('refuses a verdict sent again with its id and another decision or note', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    const id = randomUUID();
    await fixture.decide('rejected', 'Not this way.', { expected, id });

    const edited = await fixture.decide<ConflictResponse>('rejected', 'Edited after the error.', {
      expected,
      id,
    });
    const changed = await fixture.decide<ConflictResponse>('changes-requested', 'Not this way.', {
      expected,
      id,
    });

    for (const response of [edited, changed]) {
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ error: 'verdict_conflict', reason: 'sent-changed' });
      expect(response.body.message).toMatch(/recorded when it was first sent/u);
    }
    expect(
      fixture.database.listVerdicts(fixture.workItemId).map((verdict) => verdict.note),
    ).toEqual(['Not this way.']);
  }, 60_000);

  it('refuses a verdict id that is not a UUID', async () => {
    const fixture = await workspace();

    const response = await fixture.decide<{ error: string }>('rejected', 'Not this way.', {
      id: 'chosen-by-hand',
    });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('invalid_request');
    expect(fixture.database.listVerdicts(fixture.workItemId)).toEqual([]);
  }, 60_000);

  it('returns the recorded verdict when the store is asked to record the same id again', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    const verdict = {
      id: randomUUID(),
      workItemId: fixture.workItemId,
      decision: 'rejected' as const,
      note: 'Reviewer A.',
      snapshotFingerprint: expected.fingerprint ?? '',
      contractVersion: 'default-v1',
      evidenceIds: [],
      overrideReason: null,
    };

    // A request that passed the route's own look before another one with the same id wrote finds it here.
    const first = fixture.database.recordVerdict(verdict, expected);
    const second = fixture.database.recordVerdict(verdict, expected);

    expect(second).toEqual(first);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('compares an id recorded again with the reason its request sent, also inside the store', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    const verdict = {
      id: randomUUID(),
      workItemId: fixture.workItemId,
      decision: 'accepted' as const,
      note: 'Reviewed by hand.',
      snapshotFingerprint: expected.fingerprint ?? '',
      contractVersion: 'default-v1',
      evidenceIds: [],
      overrideReason: 'The maintainer reviewed the diff by hand.',
    };
    const first = fixture.database.recordVerdict(verdict, expected);

    // A server that found every gate passing records no reason, while its request sent the same one.
    const sent = {
      workItemId: verdict.workItemId,
      decision: verdict.decision,
      note: verdict.note,
      overrideReason: verdict.overrideReason,
    };
    const second = fixture.database.recordVerdict(
      { ...verdict, overrideReason: null },
      expected,
      sent,
    );

    expect(second).toEqual(first);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('hands the store the override reason its request sent', async () => {
    const fixture = await workspace();
    const checkId = await fixture.approveCheck('process.stdout.write("verified")');
    const id = randomUUID();
    const reason = 'The maintainer reviewed the diff by hand.';
    const first = await fixture.decide<VerdictResponse>('accepted', 'Reviewed by hand.', {
      id,
      overrideReason: reason,
    });
    expect(first.body.verdict.overrideReason).toBe(reason);
    const run = await fixture.post<{ readiness: { ready: boolean } }>(
      `/api/v1/checks/${checkId}/run`,
      { workItemId: fixture.workItemId },
    );
    expect(run.body.readiness.ready).toBe(true);

    // The route's own look misses, as on a second server that looked before the first one wrote. Every gate passes now,
    // so the record this request would write keeps no reason; the store compares the reason the request sent.
    vi.spyOn(fixture.database, 'verdictSentBefore').mockReturnValueOnce(null);
    const again = await fixture.decide<VerdictResponse>('accepted', 'Reviewed by hand.', {
      id,
      overrideReason: reason,
    });

    expect(again.body.verdict).toEqual(first.body.verdict);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('answers a verdict kept with no override reason as the same when sent again with one', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    const id = randomUUID();
    // A rejection keeps no override reason, whatever its request sent.
    const first = await fixture.decide<VerdictResponse>('rejected', 'Not this way.', {
      expected,
      id,
      overrideReason: 'Sent with the rejection.',
    });
    expect(first.status).toBe(201);
    expect(first.body.verdict.overrideReason).toBeNull();

    const again = await fixture.decide<VerdictResponse>('rejected', 'Not this way.', {
      expected,
      id,
      overrideReason: 'Another reason.',
    });

    expect(again.status).toBe(200);
    expect(again.body.verdict).toEqual(first.body.verdict);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('records one verdict when two requests carry the same id at once', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    const id = randomUUID();

    // In one server the second request finds the first at the route's own look, since nothing awaits between that look
    // and the write. The store's look, which two servers on one database file need, is checked through the store on
    // one connection by the two tests above.
    const responses = await Promise.all([
      fixture.decide<VerdictResponse>('rejected', 'Not this way.', { expected, id }),
      fixture.decide<VerdictResponse>('rejected', 'Not this way.', { expected, id }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 201]);
    expect(responses[0]?.body.verdict.id).toBe(id);
    expect(responses[1]?.body.verdict.id).toBe(id);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('refuses a verdict sent again with its id and another override reason', async () => {
    const fixture = await workspace();
    const expected = await fixture.expectedState();
    await fixture.approveCheck('process.stdout.write("verified")');
    const id = randomUUID();
    const first = await fixture.decide<VerdictResponse>('accepted', 'Reviewed by hand.', {
      expected,
      id,
      overrideReason: 'The maintainer reviewed the diff by hand.',
    });
    expect(first.body.verdict.overrideReason).toBe('The maintainer reviewed the diff by hand.');

    const edited = await fixture.decide<ConflictResponse>('accepted', 'Reviewed by hand.', {
      expected,
      id,
      overrideReason: 'Edited after the error.',
    });
    const same = await fixture.decide<VerdictResponse>('accepted', 'Reviewed by hand.', {
      expected,
      id,
      overrideReason: 'The maintainer reviewed the diff by hand.',
    });

    expect(edited.status).toBe(409);
    expect(edited.body.reason).toBe('sent-changed');
    expect(same.status).toBe(200);
    expect(fixture.database.listVerdicts(fixture.workItemId)).toHaveLength(1);
  }, 60_000);

  it('keeps the claim of a work item that already has a verdict', async () => {
    const fixture = await workspace();
    await fixture.decide('changes-requested', 'Needs a regression test.');
    await fixture.writeReceipt('A different claim under the same run.');

    const reimport = await fixture.importReceipt();

    expect(reimport.status).toBe(400);
    expect(reimport.body).toMatchObject({
      message: expect.stringMatching(/already has a verdict/u),
    });
    expect(fixture.database.getWorkItem(fixture.workItemId)?.claim).toBe('The importer is fixed.');
  }, 60_000);
});
