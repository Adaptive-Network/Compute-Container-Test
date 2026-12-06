// Events written to a workflow run's stream and served as SSE at GET /runs/:runId/events.
// Shared with the web UI (web/ imports these types). Timestamps are epoch ms, taken outside the VM.

export type RunEvent = { timestamp: number } & (
  | { type: "StageStarted"; step: string }
  | { type: "StageFinished"; step: string; durationMs: number }
  | { type: "SandboxReady"; sandbox: string }
  | { type: "RhinoStarting" }
  | { type: "RhinoReady"; startupMs: number }
  | { type: "SolveStarted" }
  | { type: "SolveFinished"; durationMs: number }
  | { type: "SolveFailed"; error: string }
  | { type: "Log"; source: "install" | "compute" | "yak" | "script"; line: string }
  | { type: "Failed"; error: string }
);

export type RunEventType = RunEvent["type"];

/** Durations for analytics: how long waiting for Rhino took vs the solve itself. */
export type SolveTimings = {
  sandboxBootMs: number | null;   // workflow start → solve sandbox created from the template
  rhinoStartupMs: number | null;  // Compute launched → healthcheck passing
  solveMs: number | null;         // measured by solve-one.sh inside the VM: the /grasshopper call, which on a fresh
                                  // sandbox includes rhino.compute starting its compute.geometry child (~10 s)
  totalMs: number;                // workflow start → result collected
};

/** Billing window: Compute uptime, recorded outside the VM. */
export type ComputeWindow = { computeStartedAt: string | null; computeEndedAt: string | null };

export type Failure = { status: "failed"; error: string; step?: string };

export type SolveOutcome =
  | ({ status: "succeeded"; result: unknown; timings: SolveTimings } & ComputeWindow)
  | (Failure & { timings: Partial<SolveTimings> } & ComputeWindow);

export type BaseOutcome = { status: "succeeded"; base: string } | Failure;
export type ScriptOutcome =
  | { status: "succeeded"; ScriptId: string; path: string; bytes: number; sha256: string; plugins: Plugin[] }
  | Failure;
export type ImageOutcome = { status: "succeeded"; imageKey: string; packages: Pkg[] } | Failure;
/** Upload pipeline: base (if missing), then script, then template, in one run. */
export type PipelineOutcome =
  | { status: "succeeded"; ScriptId: string; path: string; bytes: number; sha256: string; plugins: Plugin[]; imageKey: string; packages: Pkg[] }
  | Failure;

export type Plugin = { name: string | null; version: string | null; author: string | null; id: string | null };
export type Pkg = { name: string; version: string };
