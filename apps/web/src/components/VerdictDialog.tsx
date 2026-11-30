import { useId, useRef, useState } from 'react';
import {
  Check,
  GitBranch,
  GitCommitHorizontal,
  MessageSquareWarning,
  ShieldCheck,
  X,
} from 'lucide-react';

import { createVerdict, type VerdictDto, type VerdictExpectation } from '../api.js';
import { useDialogFocus } from './useDialogFocus.js';
import { useStillOpen } from './useStillOpen.js';

export function VerdictDialog({
  open,
  workItemId,
  subject,
  expected,
  changedSinceOpened = null,
  removedSinceOpened = false,
  verdictsOnRecord = [],
  decision,
  overrideRequired = false,
  csrfToken,
  onClose,
  onRecorded,
}: {
  open: boolean;
  workItemId: string;
  subject: { title: string; repository: string; head: string; fingerprint: string };
  /** The state shown when the dialog opened; the server records the verdict only while it holds. */
  expected: VerdictExpectation;
  /** Set when the workspace has moved on since the dialog opened. */
  changedSinceOpened?: string | null;
  /** Set when the work item has left the workspace since the dialog opened. */
  removedSinceOpened?: boolean;
  /** The verdicts the page shows for this work item now. */
  verdictsOnRecord?: ReadonlyArray<Pick<VerdictDto, 'id' | 'note' | 'overrideReason'>>;
  decision: 'accepted' | 'changes-requested' | 'rejected';
  overrideRequired?: boolean;
  csrfToken: string;
  onClose: () => void;
  onRecorded: () => Promise<void>;
}) {
  const titleId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const [note, setNote] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);
  // Set once the service has recorded this dialog's verdict; the dialog then sends nothing more. From the moment the
  // verdict is sent, a change the page reports may be that verdict, so the service's answer decides.
  const [recorded, setRecorded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The id this verdict carries each time it is sent, so the service records it once even when an answer is lost.
  const [verdictId] = useState(() => crypto.randomUUID());

  useDialogFocus(open, onClose, dialog, closeButton);
  const stillOpen = useStillOpen(open, true);

  if (!open) return null;
  const accepting = decision === 'accepted';
  const rejecting = decision === 'rejected';
  // The page shows this dialog's own verdict, as after an answer that never arrived or one that has not arrived yet:
  // the verdict is recorded, whatever its request still says, with what was sent then, also once another follows it.
  const onRecord = verdictsOnRecord.find((verdict) => verdict.id === verdictId) ?? null;
  const ownOnRecord = onRecord !== null;
  // A reason is kept only with an acceptance whose gates were open; with none on record, the one typed here changes
  // nothing.
  const editedSinceSent =
    onRecord !== null &&
    (onRecord.note !== note ||
      (onRecord.overrideReason !== null && onRecord.overrideReason !== overrideReason));
  // A change the page reports outranks the error of a send that recorded nothing, which is about a state the page has
  // moved past. Once the verdict is recorded, the error says so and keeps its place.
  const showChange = Boolean(changedSinceOpened) && !saving && !recorded;

  // Closing the dialog leaves the verdict to the service and the page to its refresh; a dialog opened since is left
  // as it is.
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const shown = stillOpen();
    setSaving(true);
    setError(null);
    try {
      await createVerdict(
        workItemId,
        decision,
        note,
        csrfToken,
        expected,
        overrideRequired ? overrideReason : null,
        verdictId,
      );
    } catch (caught) {
      if (!shown()) return;
      setError(caught instanceof Error ? caught.message : 'The verdict could not be recorded.');
      setSaving(false);
      return;
    }
    if (shown()) setRecorded(true);
    try {
      await onRecorded();
      if (!shown()) return;
      setNote('');
      setOverrideReason('');
      setRecorded(false);
      onClose();
    } catch (caught) {
      if (!shown()) return;
      setError(
        `The verdict is recorded. ${caught instanceof Error ? caught.message : 'The page could not refresh.'}`,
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
            <span className="section-label">Human verdict</span>
            <h2 id={titleId}>
              {overrideRequired
                ? 'Accept with override'
                : accepting
                  ? 'Accept this work'
                  : rejecting
                    ? 'Reject this work'
                    : 'Request changes'}
            </h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} ref={closeButton}>
            <X aria-hidden="true" size={18} />
            <span className="sr-only">Close verdict dialog</span>
          </button>
        </header>
        <p className="dialog-intro">
          {overrideRequired
            ? 'Required gates are open. Record why you are accepting despite that evidence gap.'
            : accepting
              ? 'Your decision is bound to the current fingerprint and selected evidence.'
              : rejecting
                ? 'A rejection remains append-only and bound to the current repository state.'
                : 'Record what must change so the decision remains auditable.'}
        </p>
        <section className="repository-link-summary" aria-label="Verdict subject">
          <div>
            <GitBranch aria-hidden="true" size={15} />
            <span>
              <strong>{subject.title}</strong>
              <small>{subject.repository}</small>
            </span>
          </div>
          <div>
            <GitCommitHorizontal aria-hidden="true" size={15} />
            <span>
              <strong className="mono">{subject.head || 'Unbound'}</strong>
            </span>
          </div>
          <div>
            <ShieldCheck aria-hidden="true" size={15} />
            <span>
              <strong>Fingerprint</strong>
              <small className="mono">
                {subject.fingerprint ? `${subject.fingerprint.slice(0, 16)}…` : 'Unbound'}
              </small>
            </span>
          </div>
        </section>
        <form onSubmit={submit}>
          <label>
            <span className="field-label">Decision note</span>
            <textarea
              className="text-field verdict-note"
              value={note}
              onChange={(event) => setNote(event.currentTarget.value)}
              placeholder={
                accepting
                  ? 'What did you personally review?'
                  : rejecting
                    ? 'Why should this work not be accepted?'
                    : 'What evidence or implementation must change?'
              }
              required
            />
          </label>
          {overrideRequired && (
            <label>
              <span className="field-label">Override reason</span>
              <textarea
                className="text-field verdict-note"
                value={overrideReason}
                onChange={(event) => setOverrideReason(event.currentTarget.value)}
                placeholder="Why is accepting with open or stale gates justified?"
                required
              />
            </label>
          )}
          <div className="dialog-message" aria-live="polite">
            {ownOnRecord ? (
              <span className="success-message">
                {editedSinceSent
                  ? 'The verdict is recorded as it was sent, before your later edits.'
                  : 'The verdict is recorded.'}{' '}
                {removedSinceOpened
                  ? 'This work item was removed after this dialog opened; you can find it under Removed.'
                  : 'Close this dialog to see it in the review.'}
              </span>
            ) : showChange ? (
              <span className="error-message">
                {changedSinceOpened} Close this dialog and review the current state before deciding.
              </span>
            ) : (
              error && <span className="error-message">{error}</span>
            )}
          </div>
          <footer>
            <button className="secondary-action" type="button" onClick={onClose}>
              Cancel
            </button>
            <button
              className="primary-action"
              type="submit"
              disabled={saving || recorded || ownOnRecord || Boolean(changedSinceOpened)}
            >
              {accepting ? (
                <Check aria-hidden="true" size={15} />
              ) : (
                <MessageSquareWarning aria-hidden="true" size={15} />
              )}
              {saving && !ownOnRecord
                ? 'Recording…'
                : overrideRequired
                  ? 'Record override acceptance'
                  : accepting
                    ? 'Record acceptance'
                    : rejecting
                      ? 'Record rejection'
                      : 'Record request'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
