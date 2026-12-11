import type { Department, Party } from "../../model/types";
import { departmentOf } from "../../model/department";
import { PartySwatch } from "../ui/PartySwatch";
import { TagCombobox } from "./TagCombobox";

interface Props {
  value: string[];
  parties: Party[];
  departments: Department[];
  onChange: (ids: string[]) => void;
  onCreateParty: (name: string) => string;
  ariaLabel: string;
}

export function ContributorsCombobox({
  value,
  parties,
  departments,
  onChange,
  onCreateParty,
  ariaLabel,
}: Props) {
  return (
    <TagCombobox
      value={value}
      options={parties}
      onChange={onChange}
      onCreate={onCreateParty}
      ariaLabel={ariaLabel}
      placeholder="Add…"
      swatch={(p, size) => <PartySwatch party={p} size={size} />}
      noun="parties"
      unknownLabel="Unknown party"
      detail={(p) => departmentOf(p, departments)?.name}
    />
  );
}
