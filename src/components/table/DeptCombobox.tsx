import { useState } from "react";
import type { Department, Party } from "../../model/types";
import { departmentOf, splitDepartmentEntry } from "../../model/department";
import { matchParty } from "../../model/party";
import { Popover } from "../ui/Popover";
import { PartyList } from "./PartyList";
import { usePartyPicker, type PickerItem } from "./usePartyPicker";

interface Props {
  /** The step's owners, owner first. With none the step is unassigned and the cell is off. */
  owners: Party[];
  departments: Department[];
  /**
   * One department name per owner, in the owners' order: "" = no department,
   * undefined = leave that owner as it is.
   */
  onChange: (names: Array<string | undefined>) => void;
  ariaLabel: string;
}

const NONE = "–";

/** A typed department name as Enter would take it: an existing department's own spelling, else as typed. */
function resolveName(name: string, departments: readonly Department[]): string {
  const m = matchParty(name, departments);
  return m.kind === "exact" ? m.party.name : name.trim();
}

/**
 * The Dept cell: which department the step's owner sits in. Together with the
 * Owner cell it names the party, so "HR" + "Faculty" and "HR" + "Central" are
 * two parties with a lane each. A step with several owners shows one
 * department per owner, "Faculty, Central"; one name alone applies to all.
 */
export function DeptCombobox({ owners, departments, onChange, ariaLabel }: Props) {
  const names = owners.map((o) => departmentOf(o, departments)?.name ?? "");
  const settled = names.every((n) => n === names[0])
    ? (names[0] ?? "")
    : names.map((n) => n || NONE).join(", ");
  // null = "not editing": show the settled text.
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const query = draft ?? settled;
  const [open, setOpenRaw] = useState(false);
  const [activeOverride, setActiveOverride] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);

  // Until the user types, the list is every department rather than a search for the current one.
  const { items, defaultIndex } = usePartyPicker(editing ? query : "", departments, {
    allowClear: true,
  });
  // Several owners and several names: one department each, by position.
  const parts = owners.length > 1 && editing ? splitDepartmentEntry(query) : [];
  const each =
    parts.length > 1
      ? owners.map((_, i) =>
          parts[i] === undefined ? undefined : resolveName(parts[i], departments),
        )
      : null;

  const active = activeOverride ?? defaultIndex;
  const setActive = (fn: number | ((a: number) => number)) =>
    setActiveOverride(typeof fn === "function" ? fn(active) : fn);
  const setOpen = (o: boolean) => {
    setOpenRaw(o);
    if (!o) {
      setDraft(null);
      setActiveOverride(null);
    }
  };

  const all = (name: string) => onChange(owners.map(() => name));
  const pick = (item: PickerItem<Department> | undefined) => {
    if (item?.kind === "party") all(item.party.name);
    else if (item?.kind === "create") all(item.name);
    else if (item?.kind === "clear") all("");
    setOpen(false);
  };
  /** Take what was typed, the way Enter, Tab and leaving the cell all do. */
  const commit = () => {
    if (!editing || query.trim() === settled) setOpen(false);
    else if (each) {
      onChange(each);
      setOpen(false);
    } else if (query.trim() === "") pick({ kind: "clear" });
    else pick(items[active]);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      else setActive((a) => (a + 1) % Math.max(1, items.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (!open) setOpen(true);
      // A list entry reached with the arrow keys is chosen even when nothing was typed.
      else if (!each && activeOverride !== null) pick(items[active]);
      else commit();
    } else if (e.key === "Tab") {
      if (open) commit();
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const off = owners.length === 0;
  return (
    <div ref={setAnchor} className="flex h-full items-center">
      <input
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        className="cell-input"
        value={query}
        disabled={off}
        title={
          off
            ? "Give the step an owner first"
            : "The department the owner sits in. The same owner name in another department is a separate party with its own lane."
        }
        onChange={(e) => {
          setDraft(e.target.value);
          setActiveOverride(null);
          setOpenRaw(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => open && commit()}
        onKeyDown={onKeyDown}
      />
      <Popover anchor={anchor} open={open && !off} onClose={() => setOpen(false)}>
        {each ? (
          <ul className="flex flex-col px-2 py-1.5 text-xs">
            {owners.map((o, i) => (
              <li key={o.id} className="truncate">
                {o.name}
                <span className="text-[var(--text-muted)]">
                  {" "}
                  · {each[i] === undefined ? names[i] || NONE : each[i] || NONE}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <PartyList
            items={items}
            active={active}
            onPick={pick}
            onHover={setActive}
            swatch={() => null}
            noun="departments"
            clearLabel="No department"
          />
        )}
      </Popover>
    </div>
  );
}
