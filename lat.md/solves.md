# Solves

Each solve boots a new sandbox from a template, starts Compute, runs one payload and is thrown away, so callers never share a process or filesystem.

[[workflows/stages.ts#solve]] runs the whole sequence. The sandbox is created by [[src/sandbox.ts#createRun]] as non-persistent, so a solve can never change its template.

## Sequence

The workflow starts Compute, launches the solve as a background command, polls until it ends, then reads the result and stops the sandbox.

1. [[src/sandbox.ts#launchCompute]] writes the licence token and API key, then starts Compute as the `solver` user.
2. [[src/sandbox.ts#waitHealthy]] waits up to 180 seconds for Compute's health check.
3. [[src/sandbox.ts#launchSolve]] writes the payload and starts [[vm/solve-one.sh]].
4. [[workflows/stages.ts#waitForCommand]] polls, forwarding new log lines as events.
5. [[workflows/stages.ts#collectStep]] reads the result and stops Compute.

Polling backs off from 2 to 15 seconds. The workflow is suspended in between, so a long solve holds no request open and is limited only by the sandbox lifetime, `SOLVE_TIMEOUT_MIN`.

## Payloads

Payloads use Compute's own format and are passed through without checking their inputs. Compute reports bad inputs when the solve runs.

[[vm/solve-one.sh]] adds only the definition (`algo`) and `pointer`. The workflow never parses the payload, and the API only rejects one that is empty or too large.

## Timings

Each solve reports where its time went, so the cost of cold starts can be measured before deciding to keep anything warm. The fields are in [[src/events.ts#SolveTimings]].

| Field | Covers |
|---|---|
| `sandboxBootMs` | Workflow start until the sandbox is ready |
| `rhinoStartupMs` | Launching Compute until its health check passes |
| `solveMs` | The `/grasshopper` call, measured inside the VM |
| `totalMs` | Workflow start until the result is collected |

`solveMs` includes about 10 seconds of Rhino and Grasshopper loading. The health check passes once `rhino.compute` is listening, but it starts its `compute.geometry` child only on the first real request. Compute is deliberately not primed.

[[src/events.ts#ComputeWindow]] records when Compute started and ended, as the billing figure.
