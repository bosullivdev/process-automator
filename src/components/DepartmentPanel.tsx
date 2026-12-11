import { useState } from "react";
import { departmentUsage } from "../model/department";
import { useStore } from "../store/workspace";

/**
 * The departments, at the top of the party sheet: rename, remove, add.
 * Departments are usually made by typing in the table's Dept column; a party
 * is moved between them from its own row in the sheet.
 */
export function DepartmentPanel() {
  const departments = useStore((s) => s.departments);
  const parties = useStore((s) => s.parties);
  const addDepartment = useStore((s) => s.addDepartment);
  const renameDepartment = useStore((s) => s.renameDepartment);
  const deleteDepartment = useStore((s) => s.deleteDepartment);
  const [name, setName] = useState("");
  const sorted = [...departments].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <section
      className="flex flex-col gap-2 border-b p-3"
      style={{ borderColor: "var(--border)" }}
      aria-label="Departments"
    >
      <details open={departments.length > 0}>
        <summary className="cursor-pointer text-xs font-medium">
          Departments <span className="text-[var(--text-muted)]">{departments.length}</span>
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <p className="text-xs text-[var(--text-muted)]">
            The same party can exist in several departments, each with its own lane: HR in Faculty
            and HR in Central. Lanes of one department are drawn together under its box.
          </p>
          <ul className="flex flex-col gap-1">
            {sorted.map((d) => {
              const count = departmentUsage(d.id, parties);
              return (
                <li key={d.id} className="flex items-center gap-2" data-department-id={d.id}>
                  <input
                    className="cell-input h-7 min-w-0 flex-1 rounded px-1"
                    aria-label={`Name of department ${d.name}`}
                    defaultValue={d.name}
                    key={d.name}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v && v !== d.name) renameDepartment(d.id, v);
                      // A name that was refused (empty, or already taken) goes back to what it was.
                      e.target.value = d.name;
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        (e.target as HTMLInputElement).value = d.name;
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                  />
                  <span className="shrink-0 text-xs text-[var(--text-muted)]">
                    {count} {count === 1 ? "party" : "parties"}
                  </span>
                  <button
                    className="btn h-7 px-2 text-xs"
                    aria-label={`Remove department ${d.name}`}
                    disabled={count > 0}
                    title={count > 0 ? "Parties still sit in it. Move them out first." : undefined}
                    onClick={() => deleteDepartment(d.id)}
                  >
                    Remove
                  </button>
                </li>
              );
            })}
          </ul>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              addDepartment(name);
              setName("");
            }}
          >
            <input
              className="input h-7 text-xs"
              placeholder="New department"
              aria-label="New department"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="btn h-7 px-2 text-xs" type="submit" aria-label="Add department">
              +
            </button>
          </form>
        </div>
      </details>
    </section>
  );
}
