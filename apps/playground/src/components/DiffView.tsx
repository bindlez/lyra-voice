import type { DiffLine } from "../lib/surgical";

function lineNumber(line: DiffLine): string {
  if (line.kind === "remove") return line.beforeLine ? String(line.beforeLine) : "";
  return line.afterLine ? String(line.afterLine) : "";
}

function sign(line: DiffLine): string {
  if (line.kind === "add") return "+";
  if (line.kind === "remove") return "−";
  return " ";
}

/** One exact, scrollable line diff. Used by the live review and the Drafts card. */
export function DiffView({
  lines,
  className,
}: {
  lines: DiffLine[];
  className?: string;
}) {
  return (
    <div
      className={["patch__diff", className].filter(Boolean).join(" ")}
      role="region"
      aria-label="Changed lines"
    >
      {lines.map((line, index) =>
        line.kind === "gap" ? (
          <div key={`gap-${index}`} className="patch__gap" aria-hidden="true">
            ⋯
          </div>
        ) : (
          <div
            key={`${line.kind}-${line.beforeLine ?? "x"}-${line.afterLine ?? "x"}-${index}`}
            className={`patch__line patch__line--${line.kind}`}
          >
            <span className="patch__number">{lineNumber(line)}</span>
            <span className="patch__sign" aria-hidden="true">
              {sign(line)}
            </span>
            <code className="patch__text">{line.text || " "}</code>
          </div>
        ),
      )}
    </div>
  );
}
