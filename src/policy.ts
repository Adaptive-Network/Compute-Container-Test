// Pure helpers: sandbox names, network policies, payload validation. No SDK calls, so tests run without Vercel.
import { createHash } from "node:crypto";
import type { NetworkPolicy } from "@vercel/sandbox";

export const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SAFE = /^[\w.-]+$/;

export type Pkg = { name: string; version: string };

const hash12 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
export const hosts = (csv = "") => csv.split(",").map((h) => h.trim()).filter(Boolean);
export const pluginsHash = (pkgs: Pkg[]) => hash12(pkgs.map((p) => `${p.name}@${p.version}`).sort().join("\n"));

export const names = {
  base: (version: string) => `base-${version}`,
  script: (scriptId: string) => `s2-${scriptId.toLowerCase()}`,
  image: (scriptId: string, pkgs: Pkg[]) => `s3-${scriptId.toLowerCase()}-${pluginsHash(pkgs)}`,
};

// ponytail: host lists are best guesses until the first real run; failures name the missing host.
export const BASE_HOSTS = [
  "dot.net",
  "dotnet.microsoft.com",
  "builds.dotnet.microsoft.com",
  "ci.dot.net",
  "api.nuget.org",
  "mcneel-packages.s3.amazonaws.com",
  "mirrors.edge.kernel.org",
];
export const YAK_HOSTS = ["yak.rhino3d.com", "files.mcneel.com"];

const allow = (list: string[]) => Object.fromEntries(list.map((h) => [h, []]));
const bearer = (token: string) => [{ transform: [{ headers: { Authorization: `Bearer ${token}` } }] }];

export const basePolicy = (): NetworkPolicy => ({ allow: allow(BASE_HOSTS) });

/** Stage 2: provider gets the caller's JWT injected by the firewall; download hosts are plain allow. */
export const scriptPolicy = (providerUrl: string, downloadHosts: string[], jwt: string): NetworkPolicy => ({
  allow: { ...allow(downloadHosts), [new URL(providerUrl).hostname]: bearer(jwt) },
});

export const pluginsPolicy = (solveHosts: string[]): NetworkPolicy => ({ allow: allow([...YAK_HOSTS, ...solveHosts]) });

export const solvePolicy = (solveHosts: string[]): NetworkPolicy =>
  solveHosts.length ? { allow: allow(solveHosts) } : "deny-all";

export const callbackPolicy = (callbackUrl: string, secret: string): NetworkPolicy => ({
  allow: { [new URL(callbackUrl).hostname]: bearer(secret) },
});

// ponytail: /io shape assumed (Inputs[].Name/AtLeast/AtMost); verify against a real Compute response.
type IoInput = { Name: string; AtLeast?: number; AtMost?: number };
export type Io = { Inputs?: IoInput[] };

/** Returns every problem with a payload; empty array means valid. */
export function validatePayload(io: Io, payload: unknown): string[] {
  const values = (payload as { values?: unknown })?.values;
  if (!Array.isArray(values)) return ["payload.values must be an array"];
  const inputs = new Map((io.Inputs ?? []).map((i) => [i.Name, i]));
  const given = new Set<string>();
  const errors: string[] = [];
  for (const v of values as { ParamName?: unknown; InnerTree?: unknown }[]) {
    const name = v?.ParamName;
    if (typeof name !== "string") { errors.push("every value needs a string ParamName"); continue; }
    given.add(name);
    const input = inputs.get(name);
    if (!input) { errors.push(`unknown input: ${name}`); continue; }
    if (!v.InnerTree || typeof v.InnerTree !== "object") { errors.push(`${name}: InnerTree must be an object`); continue; }
    const count = Object.values(v.InnerTree).reduce((n: number, b) => n + (Array.isArray(b) ? b.length : 0), 0);
    if (input.AtLeast != null && count < input.AtLeast) errors.push(`${name}: needs at least ${input.AtLeast} item(s), got ${count}`);
    if (input.AtMost != null && input.AtMost >= 0 && count > input.AtMost) errors.push(`${name}: allows at most ${input.AtMost} item(s), got ${count}`);
  }
  for (const [name, i] of inputs) if ((i.AtLeast ?? 0) > 0 && !given.has(name)) errors.push(`missing input: ${name}`);
  return errors;
}
