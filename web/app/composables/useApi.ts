// Calls this app's server routes (server/api/**) with the signed-in user's token, and keeps the state the
// screens share (current script, chosen template, batch). The server routes own Postgres and call the Hono API.
import type { RunEvent } from "../../../src/events";

export type { RunEvent };
export type Run = {
  runId: string; kind: "base" | "script" | "image" | "solve" | "pipeline"; status: "running" | "succeeded" | "failed"; error: string | null;
  scriptId: string | null; imageKey: string | null; batchId: string | null; n: number | null;
  sandboxBootMs: number | null; rhinoStartupMs: number | null; solveMs: number | null; totalMs: number | null;
  computeStartedAt: string | null; computeEndedAt: string | null; createdAt: string; finishedAt: string | null; hasResult: boolean;
};
export type ScriptFile = {
  scriptId: string; fileName: string; status: "running" | "ready" | "failed"; runId: string | null; error: string | null;
  createdAt: string; imageKey: string | null;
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
    const form = opts.body instanceof FormData; // multipart: the browser sets the content type and boundary
    const res = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers: { Authorization: `Bearer ${await accessToken()}`, ...(opts.body === undefined || form ? {} : { "Content-Type": "application/json" }) },
      body: opts.body === undefined ? undefined : form ? (opts.body as FormData) : JSON.stringify(opts.body),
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
      scriptId: (saved.scriptId as string) ?? "",
      imageKey: (saved.imageKey as string) ?? "",
      batchId: (saved.batchId as string) ?? "",
    };
  });
  watch(ws, (v) => localStorage.setItem("rhino-workspace", JSON.stringify(v)), { deep: true });
  return { ws };
}

/** Uploaded scripts (by file name), shared by the upload list and the script pickers on the Solve and Batches tabs. */
export function useScriptFiles() {
  const { api } = useApi();
  const { ws } = useWorkspace();
  const files = useState<ScriptFile[]>("scriptFiles", () => []);
  const ready = computed(() => files.value.filter((f) => f.status === "ready" && f.imageKey));
  async function refresh() {
    files.value = await api<ScriptFile[]>("/script-files");
  }
  /** Makes this script current: solves and batches use its newest template. */
  function use(f: ScriptFile) {
    ws.value.scriptId = f.scriptId;
    if (f.imageKey) ws.value.imageKey = f.imageKey;
  }
  return { files, ready, refresh, use };
}

/** Toast for any thrown error, including the API's per-field validation errors. */
export function useErrorToast() {
  const toast = useToast();
  return (e: unknown) => {
    const err = e as ApiError;
    toast.add({ title: err.message ?? String(e), description: err.details?.join("\n"), color: "error", icon: "i-lucide-circle-alert", duration: 10_000 });
  };
}
