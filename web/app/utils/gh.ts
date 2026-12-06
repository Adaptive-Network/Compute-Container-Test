// Helpers for Compute payloads and results. The UI no longer knows a definition's inputs up front (no /io),
// so payloads are written as raw Compute JSON and Compute reports problems when the solve runs.
import type { GhItem, GhValue } from "~/composables/useApi";

/** Matches the test definition (ScriptId 1111…): one text input called "Name". */
export const EXAMPLE_PAYLOAD = JSON.stringify(
  { values: [{ ParamName: "Name", InnerTree: { "{0}": [{ type: "System.String", data: '"Jack"' }] } }] },
  null,
  2,
);

/** Parses editor text into a payload object, or returns an error message. */
export function parsePayload(text: string): { payload: Record<string, unknown> } | { error: string } {
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "The payload must be a JSON object, e.g. { \"values\": [...] }" };
    return { payload: v };
  } catch (e) {
    return { error: `Not valid JSON: ${(e as Error).message}` };
  }
}

/** Parses batch editor text: one payload object, or an array of them. */
export function parsePayloads(text: string): { payloads: Record<string, unknown>[] } | { error: string } {
  try {
    const v = JSON.parse(text);
    const list = Array.isArray(v) ? v : [v];
    if (!list.length || list.some((p) => !p || typeof p !== "object" || Array.isArray(p))) return { error: "Expected a payload object or an array of payload objects" };
    return { payloads: list };
  } catch (e) {
    return { error: `Not valid JSON: ${(e as Error).message}` };
  }
}

export function decodeItem(item: GhItem): string {
  try {
    const v = JSON.parse(item.data);
    return typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    return item.data;
  }
}

/** Output values as { name, items[] } for display. */
export function readOutputs(result: unknown) {
  const values = (result as { values?: GhValue[] })?.values ?? [];
  return values.map((v) => ({ name: v.ParamName, items: Object.values(v.InnerTree ?? {}).flat().map(decodeItem) }));
}

export const ms = (v: number | null | undefined) => (v == null ? "—" : v < 10_000 ? `${v} ms` : `${(v / 1000).toFixed(1)} s`);

export const statusColor = (s: string) =>
  ({ completed: "success", succeeded: "success", running: "info", open: "neutral", pending: "neutral", completed_with_errors: "warning", failed: "error" } as const)[s] ?? "neutral";
