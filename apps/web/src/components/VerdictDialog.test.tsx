// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VerdictDialog } from './VerdictDialog.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const subject = {
  title: 'Binding item B',
  repository: 'binding-b',
  head: 'b'.repeat(40),
  fingerprint: '2'.repeat(64),
};
const expected = { fingerprint: '2'.repeat(64), verdictId: null, claimHash: '3'.repeat(64) };

describe('verdict dialog', () => {
  it('names the work item it decides and records the verdict for the state it showed', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ verdict: {} }), { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onRecorded = vi.fn(async () => undefined);

    render(
      <VerdictDialog
        open
        workItemId="work-b"
        subject={subject}
        expected={expected}
        decision="rejected"
        csrfToken="token"
        onClose={() => undefined}
        onRecorded={onRecorded}
      />,
    );

    const shown = screen.getByLabelText('Verdict subject').textContent ?? '';
    expect(shown).toContain('Binding item B');
    expect(shown).toContain('binding-b');
    expect(shown).toContain('b'.repeat(12));
    expect(shown).toContain('2'.repeat(12));

    await user.type(screen.getByLabelText('Decision note'), 'Rejecting item B after review.');
    await user.click(screen.getByRole('button', { name: 'Record rejection' }));

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/work-items/work-b/verdicts');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      decision: 'rejected',
      expected,
    });
    expect(onRecorded).toHaveBeenCalledOnce();
  });

  it('will not record a verdict after the work item changed under it', () => {
    render(
      <VerdictDialog
        open
        workItemId="work-b"
        subject={subject}
        expected={expected}
        changedSinceOpened="The repository changed after this dialog opened."
        decision="accepted"
        csrfToken="token"
        onClose={() => undefined}
        onRecorded={async () => undefined}
      />,
    );

    expect(screen.getByText(/The repository changed after this dialog opened/u)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Record acceptance' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('shows the reason when the server refuses a verdict on a changed state', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: 'verdict_conflict',
              reason: 'verdict-changed',
              message: 'Another verdict was recorded for this work item after this one was opened.',
            }),
            { status: 409 },
          ),
      ),
    );
    const onRecorded = vi.fn(async () => undefined);

    render(
      <VerdictDialog
        open
        workItemId="work-b"
        subject={subject}
        expected={expected}
        decision="changes-requested"
        csrfToken="token"
        onClose={() => undefined}
        onRecorded={onRecorded}
      />,
    );
    await user.type(screen.getByLabelText('Decision note'), 'Add a regression test.');
    await user.click(screen.getByRole('button', { name: 'Record request' }));

    expect(await screen.findByText(/Another verdict was recorded/u)).toBeTruthy();
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it('says its verdict is recorded, and sends no second one, when the page cannot refresh', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ verdict: {} }), { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <VerdictDialog
        open
        workItemId="work-b"
        subject={subject}
        expected={expected}
        decision="accepted"
        csrfToken="token"
        onClose={() => undefined}
        onRecorded={async () => {
          throw new Error('The local service did not answer.');
        }}
      />,
    );
    await user.type(screen.getByLabelText('Decision note'), 'Reviewed the change.');
    await user.click(screen.getByRole('button', { name: 'Record acceptance' }));

    expect(
      await screen.findByText('The verdict is recorded. The local service did not answer.'),
    ).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Record acceptance' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('says what changed once the page reports a change after a send that recorded nothing', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 502 })),
    );
    const props = {
      open: true,
      workItemId: 'work-b',
      subject,
      expected,
      decision: 'rejected' as const,
      csrfToken: 'token',
      onClose: () => undefined,
      onRecorded: async () => undefined,
    };
    const { rerender } = render(<VerdictDialog {...props} />);
    await user.type(screen.getByLabelText('Decision note'), 'Not this way.');
    await user.click(screen.getByRole('button', { name: 'Record rejection' }));
    expect(await screen.findByText('The local service did not answer.')).toBeTruthy();

    // The request never reached the service, and the page's next refresh shows a verdict recorded from another window.
    rerender(
      <VerdictDialog
        {...props}
        changedSinceOpened="Another verdict was recorded after this dialog opened."
      />,
    );

    expect(
      screen.getByText(
        'Another verdict was recorded after this dialog opened. Close this dialog and review the current state before deciding.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('The local service did not answer.')).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Record rejection' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('keeps saying its verdict is recorded over a change the page reports', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ verdict: {} }), { status: 201 })),
    );
    const props = {
      open: true,
      workItemId: 'work-b',
      subject,
      expected,
      decision: 'accepted' as const,
      csrfToken: 'token',
      onClose: () => undefined,
      onRecorded: async () => {
        throw new Error('The local service did not answer.');
      },
    };
    const { rerender } = render(<VerdictDialog {...props} />);
    await user.type(screen.getByLabelText('Decision note'), 'Reviewed the change.');
    await user.click(screen.getByRole('button', { name: 'Record acceptance' }));
    expect(
      await screen.findByText('The verdict is recorded. The local service did not answer.'),
    ).toBeTruthy();

    rerender(
      <VerdictDialog
        {...props}
        changedSinceOpened="Another verdict was recorded after this dialog opened."
      />,
    );

    expect(
      screen.getByText('The verdict is recorded. The local service did not answer.'),
    ).toBeTruthy();
    expect(screen.queryByText(/Close this dialog and review/u)).toBeNull();
  });

  it("leaves a change to the service's answer while its send is on the way", async () => {
    const user = userEvent.setup();
    let answer = (_response: Response) => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    const props = {
      open: true,
      workItemId: 'work-b',
      subject,
      expected,
      decision: 'rejected' as const,
      csrfToken: 'token',
      onClose: () => undefined,
      onRecorded: async () => undefined,
    };
    const { rerender } = render(<VerdictDialog {...props} />);
    await user.type(screen.getByLabelText('Decision note'), 'Not this way.');
    await user.click(screen.getByRole('button', { name: 'Record rejection' }));

    // The page's refresh shows a verdict from another window while the request is on its way.
    rerender(
      <VerdictDialog
        {...props}
        changedSinceOpened="Another verdict was recorded after this dialog opened."
      />,
    );
    expect(screen.getByRole('button', { name: 'Recording…' })).toBeTruthy();
    expect(screen.queryByText(/Close this dialog and review/u)).toBeNull();

    // The service refuses it for that verdict, and the dialog then says what changed.
    await act(async () =>
      answer(
        new Response(
          JSON.stringify({
            error: 'verdict_conflict',
            reason: 'verdict-changed',
            message:
              'Another verdict was recorded for this work item after this one was opened. Review it and decide again.',
          }),
          { status: 409 },
        ),
      ),
    );
    expect(
      screen.getByText(
        'Another verdict was recorded after this dialog opened. Close this dialog and review the current state before deciding.',
      ),
    ).toBeTruthy();
  });
});

describe('a verdict whose answer is lost', () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

  it('carries one id each time it is sent', async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .fn(async (_url: string, _init?: RequestInit) => new Response('', { status: 502 }))
      .mockImplementationOnce(async () => new Response('', { status: 502 }))
      .mockImplementationOnce(
        async () => new Response(JSON.stringify({ verdict: {} }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);
    render(
      <VerdictDialog
        open
        workItemId="work-b"
        subject={subject}
        expected={expected}
        decision="rejected"
        csrfToken="token"
        onClose={() => undefined}
        onRecorded={async () => undefined}
      />,
    );

    await user.type(screen.getByLabelText('Decision note'), 'Not this way.');
    await user.click(screen.getByRole('button', { name: 'Record rejection' }));
    expect(await screen.findByText('The local service did not answer.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Record rejection' }));

    const sent = fetchMock.mock.calls.map(
      (call) => (JSON.parse(String(call[1]?.body)) as { id: string }).id,
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatch(uuid);
    expect(sent[1]).toBe(sent[0]);
  });

  it('says its verdict is recorded once the page shows it, and sends nothing more', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response('', { status: 502 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const props = {
      open: true,
      workItemId: 'work-b',
      subject,
      expected,
      decision: 'rejected' as const,
      csrfToken: 'token',
      onClose: () => undefined,
      onRecorded: async () => undefined,
    };
    const { rerender } = render(<VerdictDialog {...props} />);
    await user.type(screen.getByLabelText('Decision note'), 'Not this way.');
    await user.click(screen.getByRole('button', { name: 'Record rejection' }));
    expect(await screen.findByText('The local service did not answer.')).toBeTruthy();
    const { id } = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { id: string };

    // The service had recorded it; the page's next refresh shows it as the latest verdict.
    const recorded = { id, note: 'Not this way.', overrideReason: null };
    rerender(<VerdictDialog {...props} verdictsOnRecord={[recorded]} />);
    expect(screen.getByText(/The verdict is recorded/u)).toBeTruthy();
    expect(screen.queryByText(/later edits/u)).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Record rejection' }).disabled,
    ).toBe(true);

    // The page also reads the change against what the dialog opened on; its own verdict is what changed.
    const changed = 'Another verdict was recorded after this dialog opened.';
    rerender(
      <VerdictDialog {...props} verdictsOnRecord={[recorded]} changedSinceOpened={changed} />,
    );
    expect(screen.getByText(/The verdict is recorded/u)).toBeTruthy();
    expect(screen.queryByText(/Another verdict/u)).toBeNull();

    // A verdict from another window follows it; this dialog's verdict is still recorded. The service lists a work
    // item's verdicts newest first.
    const later = {
      id: '6f1c2d3e-4b5a-4c6d-8e7f-901a2b3c4d5e',
      note: 'Later.',
      overrideReason: null,
    };
    rerender(
      <VerdictDialog
        {...props}
        verdictsOnRecord={[later, recorded]}
        changedSinceOpened={changed}
      />,
    );
    expect(
      screen.getByText('The verdict is recorded. Close this dialog to see it in the review.'),
    ).toBeTruthy();
    expect(screen.queryByText('The local service did not answer.')).toBeNull();

    // The work item leaves the workspace; its verdicts go with it under Removed.
    rerender(
      <VerdictDialog
        {...props}
        verdictsOnRecord={[later, recorded]}
        changedSinceOpened="This work item was removed after this dialog opened."
        removedSinceOpened
      />,
    );
    expect(
      screen.getByText(
        'The verdict is recorded. This work item was removed after this dialog opened; you can find it under Removed.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/see it in the review/u)).toBeNull();
  });

  it('says its verdict is recorded while its own answer is still on the way', async () => {
    const user = userEvent.setup();
    let failRequest = () => {};
    const fetchMock = vi.fn(
      (_url: string, _init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          failRequest = () => reject(new TypeError('Failed to fetch'));
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const props = {
      open: true,
      workItemId: 'work-b',
      subject,
      expected,
      decision: 'rejected' as const,
      csrfToken: 'token',
      onClose: () => undefined,
      onRecorded: async () => undefined,
    };
    const { rerender } = render(<VerdictDialog {...props} />);
    await user.type(screen.getByLabelText('Decision note'), 'Not this way.');
    await user.click(screen.getByRole('button', { name: 'Record rejection' }));
    expect(screen.getByRole('button', { name: 'Recording…' })).toBeTruthy();
    const { id } = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { id: string };

    // The service recorded it and the page's refresh shows it, while the answer to the request still hangs.
    rerender(
      <VerdictDialog
        {...props}
        verdictsOnRecord={[{ id, note: 'Not this way.', overrideReason: null }]}
      />,
    );

    expect(screen.getByText(/The verdict is recorded/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Recording…' })).toBeNull();

    // The request then fails on its way back; the verdict the page shows is still recorded.
    await act(async () => failRequest());
    expect(screen.getByText(/The verdict is recorded/u)).toBeTruthy();
    expect(screen.queryByText('The local service did not answer.')).toBeNull();
  });

  it('says the verdict is recorded as it was sent once its note or reason is edited', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response('', { status: 502 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const props = {
      open: true,
      workItemId: 'work-b',
      subject,
      expected,
      decision: 'accepted' as const,
      overrideRequired: true,
      csrfToken: 'token',
      onClose: () => undefined,
      onRecorded: async () => undefined,
    };
    const { rerender } = render(<VerdictDialog {...props} />);
    const note = screen.getByLabelText('Decision note');
    const reason = screen.getByLabelText('Override reason');
    await user.type(note, 'Reviewed the change.');
    await user.type(reason, 'The gate is flaky.');
    await user.click(screen.getByRole('button', { name: 'Record override acceptance' }));
    expect(await screen.findByText('The local service did not answer.')).toBeTruthy();
    const { id } = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { id: string };
    const sent = { id, note: 'Reviewed the change.', overrideReason: 'The gate is flaky.' };
    const edited = /recorded as it was sent, before your later edits/u;

    rerender(<VerdictDialog {...props} verdictsOnRecord={[sent]} />);
    expect(screen.getByText(/The verdict is recorded/u)).toBeTruthy();
    expect(screen.queryByText(edited)).toBeNull();

    // The note edited after it was sent, then put back.
    await user.type(note, ' And the tests.');
    expect(screen.getByText(edited)).toBeTruthy();
    await user.clear(note);
    await user.type(note, 'Reviewed the change.');
    expect(screen.queryByText(edited)).toBeNull();

    // The reason edited after it was sent.
    await user.type(reason, ' Known since Monday.');
    expect(screen.getByText(edited)).toBeTruthy();

    // A verdict kept with no reason, as when its gates all passed by the time it was recorded: the reason typed here
    // is in no record to differ from.
    rerender(<VerdictDialog {...props} verdictsOnRecord={[{ ...sent, overrideReason: null }]} />);
    expect(screen.getByText(/The verdict is recorded/u)).toBeTruthy();
    expect(screen.queryByText(edited)).toBeNull();
  });
});
