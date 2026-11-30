import { useCallback, useEffect, useRef } from 'react';

/**
 * Lets an action that waits for the service ask, once the answer is in, whether the dialog still shows what the
 * action started from. The answer turns false when the dialog unmounts and, with `endsWhenClosed`, when it closes: set
 * it for a dialog whose fields start over at each opening. A dialog that keeps its draft across openings leaves it
 * unset, since the draft a person reopens is the one the action sent.
 *
 * Call the returned function before the first await, and the function it returns after each one.
 */
export function useStillOpen(open: boolean, endsWhenClosed: boolean): () => () => boolean {
  const opening = useRef(0);
  const live = endsWhenClosed ? open : true;
  useEffect(() => {
    if (!live) return undefined;
    return () => {
      opening.current += 1;
    };
  }, [live]);
  return useCallback(() => {
    const started = opening.current;
    return () => opening.current === started;
  }, []);
}
