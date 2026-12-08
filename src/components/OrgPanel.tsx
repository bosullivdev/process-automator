import { useState } from "react";
import type { OrgUnit } from "../model/types";
import { MAX_ORG_LEVELS, shownTiers, tierName, unitUsage } from "../model/org";
import { useStore } from "../store/workspace";

const LEVEL_LABELS = ["Parties only", "2 levels", "3 levels"];

/** A text field that commits on blur or Enter and puts the old value back on Escape. */
function NameInput({
  value,
  label,
  onCommit,
  className = "",
  boxed = false,
}: {
  value: string;
  label: string;
  onCommit: (name: string) => void;
  className?: string;
  /** Drawn as an ordinary bordered field instead of text that turns into a field on focus. */
  boxed?: boolean;
}) {
  return (
    <input
      className={`${boxed ? "" : "cell-input rounded px-1"} h-7 min-w-0 ${className}`}
      aria-label={label}
      defaultValue={value}
      key={value}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && v !== value) onCommit(v);
        // A name that was refused (empty, or already taken) goes back to what it was.
        e.target.value = value;
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          e.stopPropagation();
          (e.target as HTMLInputElement).value = value;
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** One-line form that adds a unit. */
function AddUnit({ label, onAdd }: { label: string; onAdd: (name: string) => void }) {
  const [name, setName] = useState("");
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        onAdd(name);
        setName("");
      }}
    >
      <input
        className="input h-7 text-xs"
        placeholder={label}
        aria-label={label}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <button className="btn h-7 px-2 text-xs" type="submit" aria-label={`Create: ${label}`}>
        +
      </button>
    </form>
  );
}

/**
 * Organisation settings at the top of the party sheet: how many levels the
 * lane titles show, what the levels are called, and the units themselves
 * (teams, and the departments they sit in). Parties are placed in a unit
 * from their own row in the sheet.
 */
export function OrgPanel() {
  const org = useStore((s) => s.org);
  const parties = useStore((s) => s.parties);
  const setOrgLevels = useStore((s) => s.setOrgLevels);
  const setTierName = useStore((s) => s.setTierName);
  const addOrgUnit = useStore((s) => s.addOrgUnit);
  const renameOrgUnit = useStore((s) => s.renameOrgUnit);
  const setOrgUnitParent = useStore((s) => s.setOrgUnitParent);
  const deleteOrgUnit = useStore((s) => s.deleteOrgUnit);

  const tiers = shownTiers(org);
  const byName = (a: OrgUnit, b: OrgUnit) => a.name.localeCompare(b.name);
  const lower = (tier: number) => tierName(org, tier).toLowerCase();
  const outer = org.levels === 3 ? org.units.filter((u) => u.tier === 2).sort(byName) : [];
  const inner = org.units.filter((u) => u.tier === 1).sort(byName);
  const parentOf = (u: OrgUnit) => outer.find((o) => o.id === u.parentId);

  const unitRow = (u: OrgUnit, indent: boolean) => {
    const usage = unitUsage(u.id, org, parties);
    const inUse = usage.parties + usage.units > 0;
    const holds = [
      usage.units && `${usage.units} ${lower(u.tier - 1)}${usage.units === 1 ? "" : "s"}`,
      usage.parties && `${usage.parties} ${usage.parties === 1 ? "party" : "parties"}`,
    ]
      .filter(Boolean)
      .join(" and ");
    return (
      <li
        key={u.id}
        className={`flex items-center gap-2 ${indent ? "pl-4" : ""}`}
        data-org-unit-id={u.id}
      >
        <NameInput
          value={u.name}
          label={`Name of ${lower(u.tier)} ${u.name}`}
          onCommit={(name) => renameOrgUnit(u.id, name)}
          className={`flex-1 ${u.tier === 2 ? "font-medium" : ""}`}
        />
        {u.tier === 1 && org.levels === 3 && outer.length > 0 && (
          <select
            className="input h-7 w-32 text-xs"
            aria-label={`${tierName(org, 2)} of ${u.name}`}
            value={parentOf(u)?.id ?? ""}
            onChange={(e) => setOrgUnitParent(u.id, e.target.value || undefined)}
          >
            <option value="">No {lower(2)}</option>
            {outer.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        )}
        <button
          className="btn h-7 px-2 text-xs"
          aria-label={`Remove ${lower(u.tier)} ${u.name}`}
          disabled={inUse}
          title={inUse ? `${holds} still in it. Move them out first.` : undefined}
          onClick={() => deleteOrgUnit(u.id)}
        >
          Remove
        </button>
      </li>
    );
  };

  const loose = inner.filter((u) => !parentOf(u));

  return (
    <section
      className="flex flex-col gap-2 border-b p-3"
      style={{ borderColor: "var(--border)" }}
      aria-label="Organisation levels"
    >
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium">Organisation levels</span>
        <div className="flex-1" />
        <div className="flex gap-1" role="group" aria-label="Organisation levels shown on the map">
          {Array.from({ length: MAX_ORG_LEVELS }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              className={`btn h-7 px-2 text-xs ${org.levels === n ? "btn-active" : ""}`}
              aria-pressed={org.levels === n}
              onClick={() => setOrgLevels(n)}
            >
              {LEVEL_LABELS[n - 1]}
            </button>
          ))}
        </div>
      </div>
      {org.levels === 1 ? (
        <p className="text-xs text-[var(--text-muted)]">
          Add a level to group the lanes: boxes before the lane titles show the team each party is
          in, and with three levels the department each team is in.
        </p>
      ) : (
        <>
          <div className="flex items-end gap-2 text-xs" data-testid="org-level-names">
            {tiers.map((tier) => (
              <label key={tier} className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-[var(--text-muted)]">
                  Level {org.levels - tier} is called
                </span>
                <NameInput
                  value={tierName(org, tier)}
                  label={`Name of level ${org.levels - tier}`}
                  onCommit={(name) => setTierName(tier, name)}
                  className="input w-full text-xs"
                  boxed
                />
              </label>
            ))}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[var(--text-muted)]">Level {org.levels}</span>
              <span className="flex h-7 items-center">Parties (the lanes)</span>
            </div>
          </div>
          <details open>
            <summary className="cursor-pointer text-xs text-[var(--text-muted)]">
              {tiers.map((tier) => `${tierName(org, tier)}s`).join(" and ")}{" "}
              <span>({org.units.filter((u) => tiers.includes(u.tier)).length})</span>
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              {org.levels === 3 ? (
                <>
                  {outer.map((o) => (
                    <ul key={o.id} className="flex flex-col gap-1">
                      {unitRow(o, false)}
                      {inner.filter((u) => u.parentId === o.id).map((u) => unitRow(u, true))}
                      <li className="pl-4">
                        <AddUnit
                          label={`New ${lower(1)} in ${o.name}`}
                          onAdd={(name) => addOrgUnit(name, 1, o.id)}
                        />
                      </li>
                    </ul>
                  ))}
                  <AddUnit label={`New ${lower(2)}`} onAdd={(name) => addOrgUnit(name, 2)} />
                  <h4 className="mt-1 text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                    {tierName(org, 1)}s in no {lower(2)}
                  </h4>
                  <ul className="flex flex-col gap-1">{loose.map((u) => unitRow(u, false))}</ul>
                  <AddUnit
                    label={`New ${lower(1)} in no ${lower(2)}`}
                    onAdd={(name) => addOrgUnit(name, 1)}
                  />
                </>
              ) : (
                <>
                  <ul className="flex flex-col gap-1">{inner.map((u) => unitRow(u, false))}</ul>
                  <AddUnit label={`New ${lower(1)}`} onAdd={(name) => addOrgUnit(name, 1)} />
                </>
              )}
            </div>
          </details>
        </>
      )}
    </section>
  );
}
