import type { Blocker } from "../lib/stepBlockers";

/** Scroll a field into view and put the cursor in it. */
export function focusField(id: string | undefined) {
  if (!id) {
    return;
  }
  const element = document.getElementById(id);
  if (!element) {
    return;
  }
  element.scrollIntoView?.({ block: "center", behavior: "smooth" });
  element.focus({ preventScroll: true });
}

/**
 * Says why the primary button is unavailable. Each item jumps to the field
 * that needs attention, so a disabled button never leaves the customer guessing.
 */
export function BlockerList({
  blockers,
  id,
  title = "To continue:",
  onSelect,
  actionLabel,
}: {
  blockers: Blocker[];
  id: string;
  title?: string;
  /** Defaults to focusing the blocker's field on this step. */
  onSelect?: (blocker: Blocker) => void;
  /** Optional trailing link text per item, e.g. "Fix". */
  actionLabel?: string;
}) {
  if (blockers.length === 0) {
    return null;
  }

  const select = onSelect ?? ((blocker: Blocker) => focusField(blocker.targetId));
  const clickable = (blocker: Blocker) => Boolean(onSelect || blocker.targetId);

  return (
    <div aria-live="polite" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" id={id} role="status">
      <p className="font-medium">{title}</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {blockers.map((blocker) => (
          <li key={blocker.key}>
            {clickable(blocker) && !actionLabel ? (
              <button
                className="text-left underline decoration-amber-400 underline-offset-2 transition-colors duration-150 hover:text-amber-950 hover:decoration-amber-700"
                onClick={() => select(blocker)}
                type="button"
              >
                {blocker.message}
              </button>
            ) : (
              <>
                {blocker.message}
                {clickable(blocker) && actionLabel ? (
                  <>
                    {" "}
                    <button
                      className="font-medium underline decoration-amber-400 underline-offset-2 transition-colors duration-150 hover:text-amber-950 hover:decoration-amber-700"
                      onClick={() => select(blocker)}
                      type="button"
                    >
                      {actionLabel}
                    </button>
                  </>
                ) : null}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
