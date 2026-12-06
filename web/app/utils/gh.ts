// Converts between form text (one item per line) and Compute's InnerTree values.
// Compute sends string data JSON-quoted ("\"Jack\"") and numbers bare ("2.5").
import type { GhItem, GhValue, Io, IoInput } from "~/composables/useApi";

const TYPE_BY_PARAM: Record<string, string> = {
  Text: "System.String",
  String: "System.String",
  Number: "System.Double",
  Integer: "System.Int32",
  Boolean: "System.Boolean",
};

export function ghType(input: IoInput) {
  return input.Default?.InnerTree?.["{0}"]?.[0]?.type ?? TYPE_BY_PARAM[input.ParamType] ?? "System.String";
}

export function decodeItem(item: GhItem): string {
  try {
    const v = JSON.parse(item.data);
    return typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    return item.data;
  }
}

export function encodeItem(type: string, text: string): GhItem {
  return { type, data: type === "System.String" ? JSON.stringify(text) : text.trim() };
}

/** Default form text for an input: its default value's items, one per line. */
export function defaultText(input: IoInput) {
  return Object.values(input.Default?.InnerTree ?? {}).flat().map(decodeItem).join("\n");
}

/** Builds the payload values from form text; blank inputs are left out (the API reports missing required ones). */
export function toValues(io: Io, form: Record<string, string>): GhValue[] {
  return io.Inputs.flatMap((input) => {
    const lines = (form[input.Name] ?? "").split("\n").filter((l) => l.trim() !== "");
    if (!lines.length) return [];
    const type = ghType(input);
    return [{ ParamName: input.Name, InnerTree: { "{0}": lines.map((l) => encodeItem(type, l)) } }];
  });
}

/** Output values as { name, items[] } for display. */
export function readOutputs(result: unknown) {
  const values = (result as { values?: GhValue[] })?.values ?? [];
  return values.map((v) => ({ name: v.ParamName, items: Object.values(v.InnerTree ?? {}).flat().map(decodeItem) }));
}

export const statusColor = (s: string) =>
  ({ completed: "success", succeeded: "success", delivered: "success", running: "info", open: "neutral", pending: "neutral", completed_with_errors: "warning", failed: "error" } as const)[s] ?? "neutral";
