// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { useRef } from 'react';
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

describe('moving focus to what the page shows', () => {
  // jsdom lays nothing out, so every element would read as hidden; here an element shows when it is in the page.
  const laidOut = () =>
    vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.parentElement;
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
