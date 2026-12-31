# Architecture

Runs Grasshopper definitions on Rhino Compute on demand: one isolated Vercel Sandbox microVM per solve, driven by Vercel Workflows, with no always-on Compute server.

## Goals

Four goals explain most of the design, and each one rules out a simpler alternative.

- **Minimise Compute uptime.** Compute runs only while a solve needs it. Slow installs happen ahead of time, in the [[snapshots#Snapshot chain]].
- **Isolate Compute.** Definitions can contain C# or Python, so every solve is treated as untrusted code. See [[isolation#Isolation]].
- **Distribute solves.** Every solve is an independent workflow and sandbox, so many run in parallel.
- **Isolate plugins.** Each script and plugin set gets its own template, so plugin versions never share a process or filesystem.

## Components

Three programs share the work: a stateless API, durable workflows that control the sandboxes, and a web UI that owns all stored state.

- **Hono API** ([[src/index.ts]]) checks the caller, starts a workflow and returns its `runId`. See [[api#API]].
- **Workflows** ([[workflows/stages.ts]]) orchestrate the stages; [[src/sandbox.ts]] does the sandbox work.
- **Nuxt UI** ([[web]]) stores scripts, templates, runs and batches in Postgres. See [[web-ui#Web UI]].

Keycloak, Garage and a script provider sit around these. [[local-stack#Local stack]] describes the local versions.

## Key decisions

These choices shape the code and are easy to undo by accident.

### The API keeps no state

The API has no database. Callers store the IDs they get back, and Vercel tracks runs and snapshots, so the API scales without coordination.

Whether a stage has been built is asked of the Sandbox SDK by [[src/sandbox.ts#stageExists]]. The cost is that the API cannot check who owns a run; see [[api#API#Access control]].

### Sandboxes are driven from outside

Workflows control each VM through the SDK, and the VM never calls back. Compute therefore needs no open port and holds no credentials for the API.

Timestamps used for billing and most timings are also taken outside the VM. The exception is `solveMs`, described in [[solves#Solves#Timings]].

### Workflow bodies only orchestrate

Workflow functions run in a restricted environment without Node modules, so all I/O happens in functions marked `"use step"`.

This is why [[src/names.ts#runName]] has its own file: workflow bodies need it, and [[src/policy.ts]] imports `node:crypto`.

### Workflows return failures

A workflow returns a `failed` outcome instead of throwing, so callers always get a body. [[workflows/stages.ts#settle]] does this for builds, and [[workflows/stages.ts#solve]] handles its own.

Errors that a retry cannot fix are wrapped by [[workflows/stages.ts#fatal]], so the workflow engine does not repeat the step.
