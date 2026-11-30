import { X } from 'lucide-react';
import { useId, useRef, useState } from 'react';

import { removeWorkItem, type WorkItemDto } from '../api.js';
import { useDialogFocus } from './useDialogFocus.js';
import { useStillOpen } from './useStillOpen.js';

/** Takes a work item out of the inbox, with a reason; what was recorded about it stays. */
export function RemoveWorkItemDialog({
  open,
  workItem,
  evidenceCount,
  verdictCount,
  removedSinceOpened = false,
  csrfToken,
  onClose,
  onRemoved,
}: {
  open: boolean;
  workItem: Pick<WorkItemDto, 'id' | 'title' | 'claimHash'>;
  evidenceCount: number;
  verdictCount: number;
  /** Set when the work item left the workspace after the dialog opened, as by an earlier removal landing. */
  removedSinceOpened?: boolean;
  csrfToken: string;
  onClose: () => void;
  /** Refreshes the page; the argument says whether this dialog still shows when the removal lands. */
  onRemoved: (dialogOpen: () => boolean) => Promise<void>;
}) {
  const titleId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  // Set once the service has removed the work item for this dialog; the dialog then sends nothing more, and the item
  // leaving the page is this removal.
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useDialogFocus(open, onClose, dialog, closeButton);
  const stillOpen = useStillOpen(open, true);

  if (!open) return null;

  // Closing the dialog leaves the removal to the service and the page to its refresh; a dialog opened since is left
  // as it is.
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const shown = stillOpen();
    setSaving(true);
    setError(null);
    try {
      await removeWorkItem(workItem, reason.trim(), csrfToken);
    } catch (caught) {
      if (!shown()) return;
      setError(caught instanceof Error ? caught.message : 'The work item could not be removed.');
      setSaving(false);
      return;
    }
    if (shown()) setRemoved(true);
    try {
      await onRemoved(shown);
      if (shown()) onClose();
    } catch (caught) {
      if (!shown()) return;
      setError(
        `The work item is removed. ${caught instanceof Error ? caught.message : 'The page could not refresh.'}`,
      );
    } finally {
      if (shown()) setSaving(false);
    }
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        ref={dialog}
        className="source-dialog verdict-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span className="section-label">Work item</span>
            <h2 id={titleId}>Remove this work item</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} ref={closeButton}>
            <X aria-hidden="true" size={18} />
            <span className="sr-only">Close removal dialog</span>
          </button>
        </header>
        <section className="repository-link-summary" aria-label="Work item to remove">
          <div>
            <span>
              <strong>{workItem.title}</strong>
            </span>
          </div>
        </section>
        <p className="dialog-intro">
          It leaves the inbox. Its {evidenceCount} evidence{' '}
          {evidenceCount === 1 ? 'record' : 'records'} and {verdictCount}{' '}
          {verdictCount === 1 ? 'verdict' : 'verdicts'} stay on record. Packets show this removal
          and its reason, and you can put it back under Removed.
        </p>
        <form onSubmit={submit}>
          <label>
            <span className="field-label">Why it is removed</span>
            <textarea
              className="text-field verdict-note"
              value={reason}
              maxLength={2_000}
              onChange={(event) => setReason(event.currentTarget.value)}
              required
            />
          </label>
          <div className="dialog-message" aria-live="polite">
            {/* The removal elsewhere is why the button is off now, ahead of any earlier refusal. */}
            {removedSinceOpened && !saving && !removed ? (
              <span className="error-message">
                This work item was removed after this dialog opened. It is listed under Removed,
                where you can put it back.
              </span>
            ) : (
              error && <span className="error-message">{error}</span>
            )}
          </div>
          <footer>
            <button className="secondary-action" type="button" onClick={onClose}>
              Keep it
            </button>
            <button
              className="primary-action"
              type="submit"
              disabled={saving || removed || removedSinceOpened || reason.trim() === ''}
            >
              {saving ? 'Removing…' : 'Remove work item'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
