import type { BuildRecord } from "../lib/buildSession";
import { functionBlock } from "../lib/surgical";

/**
 * Kept builds are the app's memory and its named targets. “Use” aims the next
 * follow-up at a record; “Prove” re-runs the exact recorded checks; “Try” calls
 * the built function with arguments instead of guessing a test.
 */
export function Toolbox({
  records,
  code,
  activeId,
  onSelect,
  onProve,
  onTry,
  onFresh,
}: {
  records: BuildRecord[];
  code: string;
  activeId: string | null;
  onSelect(id: string): void;
  onProve(id: string): void;
  onTry(id: string, args: string): void;
  onFresh(): void;
}) {
  const active = records.find((record) => record.id === activeId) ?? null;
  const available = (record: BuildRecord) =>
    record.name
      ? Boolean(functionBlock(code, record.name))
      : Boolean(record.code.trim() && code.includes(record.code.trim()));
  return (
    <section className="panel toolbox" aria-label="Toolbox of kept builds">
      <header className="panel__head">
        <h2 className="panel__title">Toolbox</h2>
        <span className="panel__meta">{records.length}</span>
        <button
          type="button"
          className="toolbox__fresh"
          onClick={onFresh}
          title="Clear this workspace and start from the starter file"
        >
          Start fresh
        </button>
      </header>
      <div className="toolbox__body">
        <p className="panel__meta" role="status" aria-live="polite">
          {active
            ? `Target: ${active.name ?? active.request}${available(active) ? "" : " · not in the file"}`
            : "Pick a build to target a follow-up by name."}
        </p>
        {records.length ? (
          <ul className="toolbox__list">
            {records.map((record) => {
              const name = record.name ?? "build";
              const selected = record.id === activeId;
              const present = available(record);
              return (
                <li
                  key={record.id}
                  className="toolbox__item"
                  data-active={selected || undefined}
                  data-missing={!present || undefined}
                >
                  <button
                    type="button"
                    className="toolbox__choose"
                    aria-pressed={selected}
                    aria-label={`${name}: ${record.request}. ${present ? (selected ? "Active target" : "Use as target") : "Not in the file"}`}
                    title={
                      present
                        ? `${record.request} — use this build for the next follow-up`
                        : "This build is no longer in the file"
                    }
                    onClick={() => onSelect(record.id)}
                  >
                    <span className="toolbox__name">{name}</span>
                    <span className="toolbox__request">{record.request}</span>
                  </button>
                  <span
                    className="toolbox__badge"
                    data-tone={record.checks?.failed ? "error" : record.runnable ? "ok" : "warn"}
                    title={
                      record.checks
                        ? `${record.checks.passed}/${record.checks.total} checks passed`
                        : record.runnable
                          ? "The file ran"
                          : "This build did not run"
                    }
                  >
                    {record.checks
                      ? `${record.checks.passed}/${record.checks.total}`
                      : record.runnable
                        ? "runs"
                        : "not run"}
                  </span>
                  <div className="toolbox__actions">
                    <button
                      type="button"
                      className="toolbox__action"
                      aria-pressed={selected}
                      disabled={!present}
                      onClick={() => onSelect(record.id)}
                      title={
                        present
                          ? `Target ${name} for the next follow-up`
                          : "This build is no longer in the file"
                      }
                    >
                      {selected ? "Targeted" : "Use"}
                    </button>
                    <button
                      type="button"
                      className="toolbox__action"
                      disabled={!record.checkCases?.length}
                      onClick={() => onProve(record.id)}
                      title={record.checkCases?.length ? "Re-run the recorded checks" : "No checks recorded"}
                      aria-label={`Prove ${name}`}
                    >
                      Prove
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="toolbox__empty">
            Keep a build and it lands here, with its checks and a name you can use in a follow-up.
          </p>
        )}
        {active?.name && available(active) ? (
          <div className="toolbox__try">
            <label htmlFor="toolbox-args">Try {active.name} with</label>
            <TryRow key={active.id} name={active.name} onTry={(args) => onTry(active.id, args)} />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function TryRow({ name, onTry }: { name: string; onTry(args: string): void }) {
  return (
    <form
      className="toolbox__try-row"
      aria-label={`Call ${name} with arguments`}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const args = String(data.get("args") ?? "").trim();
        if (args) onTry(args);
      }}
    >
      <input
        id="toolbox-args"
        name="args"
        className="toolbox__args"
        placeholder="5 or “hello”"
        defaultValue="5"
        maxLength={80}
        autoComplete="off"
      />
      <button type="submit" className="toolbox__action">
        Run call
      </button>
      <span className="toolbox__call" aria-hidden="true">
        {name}(…)
      </span>
    </form>
  );
}
