# Snapshot chain

A template is built in three stages. Each stage boots from the previous stage's snapshot, so slow installs happen once and solves start from a ready machine.

Each stage uses a persistent sandbox with a fixed name, and stopping it saves its snapshot. [[src/sandbox.ts#createStage]] deletes any leftover sandbox of that name first. [[src/sandbox.ts#finishStage]] saves on success and deletes on failure, so a broken build never looks finished.

## Stages

Every stage has one job and only the network access that job needs. The policies are in [[isolation#Isolation#Network policy]].

### Base

Installs .NET, Rhino Compute, Yak, the helper scripts and the plugin parser, by running [[vm/install.sh]] in a sandbox made from [[image/Dockerfile]].

[[src/sandbox.ts#startBase]] uploads the `vm/` files, which [[scripts/embed-vm.mjs]] bundles into the API so it does not depend on the deployed file layout. The base snapshot never expires.

### Script

Adds one Grasshopper definition to the base and lists the plugins it uses. The sandbox has no network at all.

[[src/sandbox.ts#loadDefinition]] reads the file from Garage outside the VM and writes it in, owned by root so a solve cannot change it. A VM download would need the caller's token, which could expire during a long base build and would be stored in run history.

### Plugins

Installs the Yak packages one at a time with [[src/sandbox.ts#installPackage]], as the same user Compute runs as. The resulting snapshot is the template that solves boot from.

## Names and versions

Stage names say exactly what a snapshot contains, so they double as cache keys. [[src/policy.ts#names]] builds them.

| Stage | Name |
|---|---|
| Base | `base-{version}` |
| Script | `s2-{version}-{ScriptId}` |
| Template | `s3-{version}-{ScriptId}-{pluginsHash}` |

The template name is the `imageKey` that callers pass when solving. [[src/policy.ts#parseImageKey]] reads the ScriptId back out, which lets the API check access without a database. [[src/policy.ts#pluginsHash]] ignores the order of packages.

### Base version

`BASE_VERSION` is part of every stage name, so changing it makes old scripts and templates unreachable and forces new builds. Change it after editing anything in `vm/`.

[[src/sandbox.ts#baseVersion]] validates the value. Existing uploads need a rebuild from the UI to get a template on the new base.

## Snapshot availability

A sandbox keeps pointing at its last snapshot even after that snapshot is deleted or expires, so finding the sandbox is not enough.

[[src/sandbox.ts#stageExists]] and [[src/sandbox.ts#snapshotOf]] also check the snapshot's status. Deleting a stage sandbox removes its orphaned snapshots too, which would otherwise keep using storage.

## Upload pipeline

[[workflows/stages.ts#scriptPipeline]] runs all three stages as one run with one event stream. It builds the base only if it is missing, and always rebuilds the script and template.

Two uploads that both find the base missing will both build it, and the second deletes the first's sandbox. Build the base once before uploading in parallel.

## Plugin detection

The `gh-plugins` tool ([[vm/gh-plugins/Program.cs]]) reads a definition's plugin libraries with Rhino's own `GH_IO`, for both `.gh` and `.ghx` files.

[[workflows/stages.ts#planTemplateStep]] treats each library name and version as a Yak package. Libraries without a usable name or version are skipped with a log line. A library name does not always match its Yak package, in which case the install can fail.
