// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { focusCurrentView, useDialogFocus } from './useDialogFocus.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Dialog() {
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useDialogFocus(true, () => undefined, dialog, closeButton);
  return (
    <div ref={dialog}>
      <button ref={closeButton}>Close</button>
      <input aria-label="Reason" />
    </div>
  );
}

/** Holds the frames a dialog asks for, and returns what lands them. */
function holdFrames(): () => void {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => {
    frames.push(frame);
    return frames.length;
  });
  return () => frames.splice(0).forEach((frame) => frame(0));
}

describe('the first focus of a dialog', () => {
  it('reaches its first target when focus is still outside the dialog', () => {
    const landFrames = holdFrames();
    render(<Dialog />);
    expect(document.activeElement).toBe(document.body);

    landFrames();

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('leaves a field someone reached before its frame landed', () => {
    const landFrames = holdFrames();
    render(<Dialog />);
    const reason = screen.getByLabelText('Reason');
    reason.focus();

    landFrames();

    expect(document.activeElement).toBe(reason);
  });
});

/** A dialog between two controls of the page, with an optional control before its first one or after its last. */
function TabDialog({ before, after }: { before?: ReactNode; after?: ReactNode }) {
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useDialogFocus(true, () => undefined, dialog, closeButton);
  return (
    <>
      <button type="button">Before</button>
      <div ref={dialog}>
        {before}
        <button ref={closeButton} type="button">
          Close
        </button>
        <input aria-label="Reason" />
        <button type="button">Record</button>
        {after}
      </div>
      <button type="button">After</button>
    </>
  );
}

describe('Tab in a dialog', () => {
  // The dialog's first frame lands before any key, so it cannot pull focus back into the dialog afterwards.
  const opened = (slots: { before?: ReactNode; after?: ReactNode } = {}) => {
    const landFrames = holdFrames();
    render(<TabDialog {...slots} />);
    landFrames();
    return userEvent.setup();
  };

  it('goes from the last control round to the first', async () => {
    const user = opened();
    screen.getByRole('button', { name: 'Record' }).focus();

    await user.tab();

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('goes from the first control round to the last with Shift', async () => {
    const user = opened();
    screen.getByRole('button', { name: 'Close' }).focus();

    await user.tab({ shift: true });

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Record' }));
  });

  it('moves on to the next control between the first and the last', async () => {
    const user = opened();
    screen.getByRole('button', { name: 'Close' }).focus();

    await user.tab();

    expect(document.activeElement).toBe(screen.getByLabelText('Reason'));
  });

  it('goes round past a hidden control', async () => {
    const user = opened({
      after: (
        <button type="button" hidden>
          Undo
        </button>
      ),
    });
    screen.getByRole('button', { name: 'Record' }).focus();

    await user.tab();

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('goes round past a control hidden from assistive technology', async () => {
    const user = opened({
      after: (
        <button type="button" aria-hidden="true">
          Undo
        </button>
      ),
    });
    screen.getByRole('button', { name: 'Record' }).focus();

    await user.tab();

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
  });

  it('goes round past a hidden control with Shift', async () => {
    const user = opened({
      before: (
        <button type="button" hidden>
          Undo
        </button>
      ),
    });
    screen.getByRole('button', { name: 'Close' }).focus();

    await user.tab({ shift: true });

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Record' }));
  });

  it('goes round past a control hidden from assistive technology with Shift', async () => {
    const user = opened({
      before: (
        <button type="button" aria-hidden="true">
          Undo
        </button>
      ),
    });
    screen.getByRole('button', { name: 'Close' }).focus();

    await user.tab({ shift: true });

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Record' }));
  });
});

describe('moving focus to what the page shows', () => {
  // jsdom lays nothing out, so every element would read as hidden; here an element shows when it is in the page,
  // outside a hidden element, as display: none would leave it.
  const laidOut = () =>
    vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.closest('[hidden]') ? null : this.parentElement;
    });

  it('moves focus to the review over the inbox when both show', () => {
    laidOut();
    render(
      <>
        <h2 id="inbox-title" tabIndex={-1}>
          Inbox
        </h2>
        <h2 id="review-detail" tabIndex={-1}>
          Review
        </h2>
      </>,
    );

    focusCurrentView();

    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Review' }));
  });

  it('moves focus to the inbox when the review does not show, as on a phone', () => {
    laidOut();
    render(
      <>
        <section hidden>
          <h2 id="review-detail" tabIndex={-1}>
            Review
          </h2>
        </section>
        <h2 id="inbox-title" tabIndex={-1}>
          Inbox
        </h2>
      </>,
    );

    focusCurrentView();

    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Inbox' }));
  });

  it('moves focus to the review when no dialog is open', () => {
    laidOut();
    render(
      <h2 id="review-detail" tabIndex={-1}>
        Review
      </h2>,
    );

    focusCurrentView();

    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Review' }));
  });

  it('leaves focus in a dialog that is open', () => {
    laidOut();
    render(
      <>
        <h2 id="review-detail" tabIndex={-1}>
          Review
        </h2>
        <div role="dialog" aria-modal="true" aria-label="Verdict">
          <textarea aria-label="Decision note" />
        </div>
      </>,
    );
    const note = screen.getByLabelText('Decision note');
    note.focus();

    focusCurrentView();

    expect(document.activeElement).toBe(note);
  });

  it('leaves focus on a control outside the review that the operator went to', () => {
    laidOut();
    render(
      <>
        <h2 id="review-detail" tabIndex={-1}>
          Review
        </h2>
        <input type="search" aria-label="Search reviews" />
      </>,
    );
    const search = screen.getByRole('searchbox', { name: 'Search reviews' });
    search.focus();

    focusCurrentView();

    expect(document.activeElement).toBe(search);
  });

  it('leaves focus alone while a dialog is open, even when nothing in it holds focus', () => {
    laidOut();
    render(
      <>
        <h2 id="review-detail" tabIndex={-1}>
          Review
        </h2>
        <div role="dialog" aria-modal="true" aria-label="Verdict">
          <button type="button">Record</button>
        </div>
      </>,
    );
    // As after a click on a button in WebKit, which gives the button no focus.
    expect(document.activeElement).toBe(document.body);

    focusCurrentView();

    expect(document.activeElement).toBe(document.body);
  });
});
