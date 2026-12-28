import { useState, type ComponentType, type ReactElement } from "react";
import type { InputProps } from "./ui";

const decimal = (text: string): string | undefined => {
  if (!Number.isFinite(Number(text))) return undefined;
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text.trim());
  if (!match || !(match[2] || match[3])) return undefined;
  const fraction = match[3] ?? "";
  const digits = (match[2]! + fraction).replace(/^0+/, "");
  if (digits === "") return "0";
  const significant = digits.replace(/0+$/, "");
  const exponent =
    BigInt(match[4] ?? "0") -
    BigInt(fraction.length) +
    BigInt(digits.length - significant.length);
  return `${match[1] === "-" ? "-" : ""}${significant}e${exponent}`;
};

const sameNumber = (text: string, value: string): boolean => {
  if (text === value) return true;
  const normalized = decimal(text);
  return normalized !== undefined && normalized === decimal(value);
};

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
  // Rounding must not hide a difference between displayed and stored decimals.
  if (entry.owner !== owner || !sameNumber(text, value)) {
    text = value;
    setEntry({ text, owner });
  }
  return (
    <Input
      {...props}
      type="number"
      value={text}
      onChange={(next, details) => {
        setEntry({ text: next, owner });
        onChange(next, details);
      }}
    />
  );
}
