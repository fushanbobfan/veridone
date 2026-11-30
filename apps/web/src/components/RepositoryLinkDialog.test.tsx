// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RepositoryDto } from '../api.js';
import { RepositoryLinkDialog } from './RepositoryLinkDialog.js';

const repositories: RepositoryDto[] = [
  {
    id: 'repo-a',
    path: 'D:\\work\\alpha',
    name: 'alpha',
    snapshot: {
      repositoryId: 'repo-a',
      head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      branch: 'main',
      statusEntries: [],
      worktreeHash: 'worktree-a',
      diffStats: {
        changedFiles: 0,
        additions: 0,
        deletions: 0,
        binaryFiles: 0,
        untrackedFiles: 0,
      },
      fingerprint: '1111111111111111111111111111111111111111111111111111111111111111',
      contractVersion: 'default-v1',
      checkDefinitionVersion: 'default-v1',
      capturedAt: '2026-07-22T19:00:00.000Z',
    },
    updatedAt: '2026-07-22T19:00:00.000Z',
    removedAt: null,
    removedReason: null,
  },
  {
    id: 'repo-b',
    path: 'D:\\work\\beta',
    name: 'beta',
    snapshot: {
      repositoryId: 'repo-b',
      head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      branch: 'agent/review',
      statusEntries: [' M README.md'],
      worktreeHash: 'worktree-b',
      diffStats: {
        changedFiles: 1,
        additions: 1,
        deletions: 0,
        binaryFiles: 0,
        untrackedFiles: 0,
      },
      fingerprint: '2222222222222222222222222222222222222222222222222222222222222222',
      contractVersion: 'default-v1',
      checkDefinitionVersion: 'default-v1',
      capturedAt: '2026-07-22T19:00:00.000Z',
    },
    updatedAt: '2026-07-22T19:00:00.000Z',
    removedAt: null,
    removedReason: null,
  },
];

afterEach(cleanup);

describe('repository link dialog', () => {
  it('requires an explicit repository choice and submits the selected snapshot', async () => {
    const user = userEvent.setup();
    const onLink = vi.fn(async () => undefined);

    render(
      <RepositoryLinkDialog
        open
        workItemId="item"
        workItemTitle="Verify the reported change"
        repositories={repositories}
        onClose={() => undefined}
        onLink={onLink}
      />,
    );

    const submit = screen.getByRole('button', { name: 'Link current snapshot' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Repository' }), 'repo-b');
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByLabelText('Selected repository snapshot').textContent).toContain(
      '1 worktree change',
    );
    expect(screen.getByLabelText('Selected repository snapshot').textContent).toContain(
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );

    await user.click(submit);
    expect(onLink).toHaveBeenCalledOnce();
    expect(onLink).toHaveBeenCalledWith('repo-b');
  });

  it('leaves the dialog opened again as it is when an earlier link lands', async () => {
    const user = userEvent.setup();
    const links: Array<() => void> = [];
    const onLink = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          links.push(resolve);
        }),
    );
    const onClose = vi.fn();
    const props = {
      workItemId: 'item',
      workItemTitle: 'Verify the reported change',
      repositories,
      onClose,
      onLink,
    };
    const { rerender } = render(<RepositoryLinkDialog open {...props} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Repository' }), 'repo-b');
    await user.click(screen.getByRole('button', { name: 'Link current snapshot' }));

    // The link is slow; the operator closes the dialog, opens it again and links another repository.
    rerender(<RepositoryLinkDialog open={false} {...props} />);
    rerender(<RepositoryLinkDialog open {...props} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Repository' }), 'repo-a');
    await user.click(screen.getByRole('button', { name: 'Link current snapshot' }));

    await act(async () => links[0]?.());
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Linking snapshot…' }).disabled,
    ).toBe(true);

    await act(async () => links[1]?.());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows a late refusal when it opens again for the same work item, and not for another one', async () => {
    const user = userEvent.setup();
    const refusals: Array<(error: Error) => void> = [];
    const onLink = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          refusals.push(reject);
        }),
    );
    const props = { workItemTitle: 'Verify', repositories, onClose: () => undefined, onLink };
    const { rerender } = render(<RepositoryLinkDialog open workItemId="item" {...props} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Repository' }), 'repo-b');
    await user.click(screen.getByRole('button', { name: 'Link current snapshot' }));
    rerender(<RepositoryLinkDialog open={false} workItemId="item" {...props} />);
    rerender(<RepositoryLinkDialog open workItemId="item" {...props} />);
    await act(async () => refusals[0]?.(new Error('The repository changed after it was chosen.')));
    expect(screen.getByText('The repository changed after it was chosen.')).toBeTruthy();

    // The same refusal reaches a dialog opened since for another work item, which it does not concern.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Repository' }), 'repo-b');
    await user.click(screen.getByRole('button', { name: 'Link current snapshot' }));
    rerender(<RepositoryLinkDialog open={false} workItemId="item" {...props} />);
    rerender(<RepositoryLinkDialog open workItemId="other" {...props} />);
    await act(async () => refusals[1]?.(new Error('The repository changed after it was chosen.')));
    expect(screen.queryByText('The repository changed after it was chosen.')).toBeNull();
  });

  it('drops a refusal kept for the next opening when another work item is selected first', async () => {
    const user = userEvent.setup();
    const refusals: Array<(error: Error) => void> = [];
    const onLink = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          refusals.push(reject);
        }),
    );
    const props = { workItemTitle: 'Verify', repositories, onClose: () => undefined, onLink };
    const { rerender } = render(<RepositoryLinkDialog open workItemId="item" {...props} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Repository' }), 'repo-b');
    await user.click(screen.getByRole('button', { name: 'Link current snapshot' }));

    // The refusal arrives while the dialog is closed and still names the same work item; then another is selected.
    rerender(<RepositoryLinkDialog open={false} workItemId="item" {...props} />);
    await act(async () => refusals[0]?.(new Error('The repository changed after it was chosen.')));
    rerender(<RepositoryLinkDialog open={false} workItemId="other" {...props} />);
    rerender(<RepositoryLinkDialog open workItemId="other" {...props} />);

    expect(screen.queryByText('The repository changed after it was chosen.')).toBeNull();
  });
});
