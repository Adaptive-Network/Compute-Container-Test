// Calls the Hono API through the /api proxy with the signed-in user's token, and keeps the
// state the screens share (current script, images, chosen image, batch, recent runs).
export type Plugin = { name: string | null; version: string | null; author: string | null; id: string | null };
export type Package = { name: string; version: string };
export type IoInput = { Name: string; ParamType: string; AtLeast: number; AtMost: number; Description?: string; Default?: GhValue | null };
export type Io = { Inputs: IoInput[]; Outputs: { Name: string; ParamType: string }[]; Warnings?: unknown[]; Errors?: unknown[] };
export type GhItem = { type: string; data: string };
export type GhValue = { ParamName: string; InnerTree: Record<string, GhItem[]> };
export type Image = { imageKey: string; packages: Package[]; io: Io; createdAt?: string };
export type Script = { ScriptId: string; path: string; bytes: number; sha256: string; plugins: Plugin[] };
export type Run = {
  runId: string; kind: string; status: string; workflowStatus: string | null; imageKey: string | null; vcpus: number;
  computeStartedAt: string | null; computeEndedAt: string | null; runtimeMs: number | null; error: string | null;
};
export type Batch = {
  batchId: string; imageKey: string; status: string; runId: string | null;
  callback: { status: string; lastStatusCode: number | null } | null;
  payloads: { payloadId: number; status: string; error: string | null; durationMs: number | null; preview: string | null }[];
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
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const details = Array.isArray(data.errors) ? data.errors : data.detail ? [typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail, null, 2)] : [];
      throw new ApiError(data.error || `HTTP ${res.status}`, res.status, details);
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
      runs: (saved.runs as { runId: string; kind: string; at: string }[]) ?? [],
    };
  });
  watch(ws, (v) => localStorage.setItem("rhino-workspace", JSON.stringify(v)), { deep: true });

  const rememberRun = (runId: string, kind: string) => {
    ws.value.runs = [{ runId, kind, at: new Date().toISOString() }, ...ws.value.runs.filter((r) => r.runId !== runId)].slice(0, 20);
  };
  return { ws, rememberRun };
}

/** Images built for the current script; shared by the pipeline and solve screens. */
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
