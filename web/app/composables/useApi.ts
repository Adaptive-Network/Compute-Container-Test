// Calls this app's server routes (server/api/**) with the signed-in user's token, and keeps the state the
// screens share (current script, chosen template, batch). The server routes own Postgres and call the Hono API.
import type { RunEvent } from "../../../src/events";

export type { RunEvent };
export type Plugin = { name: string | null; version: string | null; author: string | null; id: string | null };
export type Package = { name: string; version: string };
export type GhItem = { type: string; data: string };
export type GhValue = { ParamName: string; InnerTree: Record<string, GhItem[]> };
export type Image = { imageKey: string; packages: Package[]; createdAt?: string };
export type Script = { ScriptId: string; bytes: number; sha256: string; plugins: Plugin[] };
export type Run = {
  run_id: string; kind: "base" | "script" | "image" | "solve"; status: "running" | "succeeded" | "failed"; error: string | null;
  script_id: string | null; image_key: string | null; batch_id: string | null; n: number | null;
  sandbox_boot_ms: number | null; rhino_startup_ms: number | null; solve_ms: number | null; total_ms: number | null;
  compute_started_at: string | null; compute_ended_at: string | null; created_at: string; finished_at: string | null; hasResult: boolean;
};
export type Batch = {
  batchId: string; imageKey: string; status: string; concurrency: number;
  payloads: { payloadId: number; status: string; runId: string | null; error: string | null; durationMs: number | null; preview: string | null }[];
};

export class ApiError extends Error {
  constructor(message: string, public status: number, public details: string[] = []) {
    super(message);
  }
}

export function useApi() {
  const { accessToken } = useAuth();

  async function api<T>(path: string, opts: { method?: string; body?: unknown; text?: boolean } = {}): Promise<T> {
    const res = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers: { Authorization: `Bearer ${await accessToken()}`, ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    if (opts.text && res.ok) return (await res.text()) as T;
    if (res.status === 204) return null as T;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // Nitro errors carry the API's body (error, step, detail) in `data`.
      const inner = data.data ?? {};
      const detail = inner.detail ?? data.detail;
      const details = detail ? [typeof detail === "string" ? detail : JSON.stringify(detail, null, 2)] : [];
      throw new ApiError(inner.error || data.statusMessage || data.message || `HTTP ${res.status}`, res.status, details);
    }
    return data as T;
  }

  return { api };
}

/** Shared screen state, kept in localStorage so a reload doesn't lose the current IDs. */
export function useWorkspace() {
  const ws = useState("workspace", () => {
    const saved = (() => {
      try {
        return JSON.parse(localStorage.getItem("rhino-workspace") ?? "{}");
      } catch {
        return {};
      }
    })();
    return {
      scriptId: (saved.scriptId as string) ?? (useRuntimeConfig().public.defaultScriptId as string),
      imageKey: (saved.imageKey as string) ?? "",
      batchId: (saved.batchId as string) ?? "",
      // In-flight pipeline runs, so a reload can reattach to them.
      baseRunId: (saved.baseRunId as string) ?? "",
      scriptRunId: (saved.scriptRunId as string) ?? "",
      imageRunId: (saved.imageRunId as string) ?? "",
    };
  });
  watch(ws, (v) => localStorage.setItem("rhino-workspace", JSON.stringify(v)), { deep: true });
  return { ws };
}

/** Templates (stage-3 images) built for the current script; shared by the pipeline, solve and batch screens. */
export function useImages() {
  const { api } = useApi();
  const { ws } = useWorkspace();
  const images = useState<Image[]>("images", () => []);
  const selected = computed(() => images.value.find((i) => i.imageKey === ws.value.imageKey) ?? null);
  async function refresh() {
    images.value = ws.value.scriptId ? await api<Image[]>(`/scripts/${ws.value.scriptId}/images`) : [];
    if (!ws.value.imageKey && images.value[0]) ws.value.imageKey = images.value[0].imageKey;
  }
  return { images, selected, refresh };
}

/** Toast for any thrown error, including the API's per-field validation errors. */
export function useErrorToast() {
  const toast = useToast();
  return (e: unknown) => {
    const err = e as ApiError;
    toast.add({ title: err.message ?? String(e), description: err.details?.join("\n"), color: "error", icon: "i-lucide-circle-alert", duration: 10_000 });
  };
}
