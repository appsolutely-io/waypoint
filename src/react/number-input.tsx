import { useState, type ComponentType, type ReactElement } from "react";
import type { InputProps } from "./ui";

const sameNumber = (text: string, value: string): boolean =>
  text === value ||
  (text.trim() !== "" &&
    value.trim() !== "" &&
    Number.isFinite(Number(text)) &&
    Number(text) === Number(value));

export function NumberInput({
  as: Input,
  owner,
  value,
  onChange,
  ...props
}: Omit<InputProps, "type"> & {
  as: ComponentType<InputProps>;
  owner?: unknown;
}): ReactElement {
  const [entry, setEntry] = useState({ text: value, owner });
  let text = entry.text;
  // External values replace spelling only when it no longer represents them.
  if (entry.owner !== owner || !sameNumber(text, value)) {
    text = value;
    setEntry({ text, owner });
  }
  return (
    <Input
      {...props}
      type="number"
      value={text}
      onChange={(next) => {
        setEntry({ text: next, owner });
        onChange(next);
      }}
    />
  );
}
