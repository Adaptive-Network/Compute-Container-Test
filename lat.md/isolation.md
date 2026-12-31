# Isolation

Definitions can contain arbitrary C# or Python, so the sandbox is the security boundary. Network access, user permissions and secrets are each limited separately.

## Network policy

Every sandbox is created with its stage's policy already set, so it never boots with open internet access. The policy can only be changed from outside the VM.

| Stage | Allowed | Defined by |
|---|---|---|
| Base | Install hosts | [[src/policy.ts#basePolicy]] |
| Script | Nothing | [[src/sandbox.ts#createScriptStage]] |
| Plugins | Yak hosts | [[src/policy.ts#pluginsPolicy]] |
| Solve | `SOLVE_ALLOW_HOSTS`, or nothing if empty | [[src/policy.ts#solvePolicy]] |

Solves need `cloudzoo.rhino3d.com` for Rhino licensing; without it Grasshopper fails to load. Hosts are matched on the TLS handshake, which is why [[image/Dockerfile]] switches apt to an https mirror.

## Unprivileged solves

Compute and the solve script run as `solver`, a user without write access to the definition or helper scripts. Each VM runs only one solve.

Compute listens on `localhost` inside the VM, and no ports are opened.

## Secrets

Caller tokens and storage keys never enter a VM. The Rhino licence token and Compute key do, and only for the length of a solve.

[[src/sandbox.ts#launchCompute]] writes both to an environment file at boot, so they are never saved in a snapshot and can be rotated without a rebuild. [[src/sandbox.ts#stopCompute]] deletes the file. [[src/sandbox.ts#sh]] takes secrets through `env`, never in the script text.

Code inside a definition can still read the licence token from Compute's environment. The network policy limits where it could be sent.
