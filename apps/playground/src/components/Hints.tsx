import type { Hint } from "../lib/hints";

/** Small, state-aware offers; clicking one sends the same command a person could say. */
export function Hints({ hints, onUse }: { hints: Hint[]; onUse(hint: Hint): void }) {
  // The rail stays a hint strip, not a second command palette.
  const visible = hints.slice(0, 3);
  if (!visible.length) return null;
  return (
    <section className="hints" aria-label="Next steps">
      <span className="hints__label">Next</span>
      <div className="hints__list">
        {visible.map((hint) => (
          <button
            key={hint.id}
            type="button"
            className="hints__chip"
            onClick={() => onUse(hint)}
            title={hint.text}
          >
            {hint.label}
          </button>
        ))}
      </div>
    </section>
  );
}
