# API

A stateless Hono service that starts one workflow per operation and returns its `runId` immediately. Progress and results are read back by that ID.

Routes are in [[src/index.ts]], and [[openapi.json]] is the full reference.

## Access control

Every route except `/healthz` needs a valid JWT. Routes that use a script also ask the script provider whether this caller may use it.

[[src/index.ts#checkAccess]] forwards the caller's token to the provider. It is needed on every use because snapshots are shared between users: an existing template says nothing about who may run it.

Two checks are missing on purpose, and matter before the API is shared more widely:

- **Run ownership.** Anyone signed in who has a `runId` can read or cancel that run; [[src/index.ts#runOf]] relies on IDs being unguessable. The UI checks ownership in its own database.
- **Base builds.** Any signed-in caller can rebuild the base.

## Runs and results

Every operation is a run with a status, an outcome and an event stream. A finished run's outcome says whether the work itself succeeded.

A run can therefore be `completed` while its outcome is `failed`; see [[architecture#Architecture#Key decisions#Workflows return failures]]. Asking for a solve's result returns `202` until it finishes.

Building a script or template that already exists returns `cached: true` with no new run, unless `?force=true` is passed.

## Events

Runs stream typed events and log lines as server-sent events, followed by a final `end` event. The types in [[src/events.ts#RunEvent]] are shared with the UI.

Each event's ID is its position in the stream, so a client that reconnects with `Last-Event-ID` misses and repeats nothing.
