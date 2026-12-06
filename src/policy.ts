// Pure helpers: sandbox names and network policies. No SDK calls, so tests run without Vercel.
import { createHash } from "node:crypto";
import type { NetworkPolicy } from "@vercel/sandbox";
import { runName } from "./names.ts";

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
  run: runName,
};

const IMAGE_KEY = /^s3-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([0-9a-f]{12})$/;

/** The ScriptId an image (template) was built from, or null if `key` isn't an image key. Keeps access checks stateless. */
export const scriptIdOf = (key: unknown) => (typeof key === "string" ? IMAGE_KEY.exec(key)?.[1] ?? null : null);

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

/** Stage 3 only installs Yak packages; Compute doesn't run here any more (no /io capture). */
export const pluginsPolicy = (): NetworkPolicy => ({ allow: allow(YAK_HOSTS) });

export const solvePolicy = (solveHosts: string[]): NetworkPolicy =>
  solveHosts.length ? { allow: allow(solveHosts) } : "deny-all";
