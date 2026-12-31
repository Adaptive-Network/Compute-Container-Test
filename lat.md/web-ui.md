# Web UI

A Nuxt app whose server routes own all stored state. The browser talks only to those routes, which call the API with the signed-in user's token.

## Sign-in

The browser signs in to Keycloak with authorization code and PKCE, using a public client with no secret. [[web/app/composables/useAuth.ts#useAuth]] keeps tokens in session storage.

[[web/server/utils/auth.ts#requireUser]] verifies the token on every route, and its `sub` becomes the owner of the rows. The API verifies the same token again.

## Stored state

Postgres holds uploads, scripts, templates, runs and batches. The Drizzle schema in [[web/server/db/schema.ts]] is the source of truth, and migrations are generated from it.

Runs and batches belong to one user. Uploaded scripts are listed for every signed-in user, though only the uploader can retry them, and the API still checks access before a solve.

## Uploads

An upload is stored in Garage under a new ScriptId, then starts the [[snapshots#Snapshot chain#Upload pipeline]]. File names are unique so the UI can show names instead of IDs.

[[web/server/utils/upload.ts#checkUpload]] validates the file. The [[web/server/api/scripts/upload.post.ts|upload route]] reserves the name first and frees it if storage fails. If only the pipeline fails to start, the file is kept and can be retried.

Uploads cannot be deleted or renamed, so a name stays taken.

## Run syncing

The API never notifies the UI. A run's outcome is stored the first time someone asks about it after it finishes.

[[web/server/utils/runs.ts#syncRun]] checks the API, and [[web/server/utils/runs.ts#applyOutcome]] writes the results in one transaction. Only the first sync to claim the row applies the outcome, so concurrent polls are safe.

## Batches

A batch is up to 500 payloads solved as separate solves, with 1 to 20 running at once. Batches exist only in the UI; the API sees ordinary solves.

Payloads can be added or removed only while the batch is `open`; starting it locks the list. A failed payload does not stop the rest, and the batch then ends as `completed_with_errors`.

### Batch pump

[[web/server/utils/runs.ts#pumpBatch]] starts pending payloads until the concurrency limit is reached. It runs when a batch starts and each time the batch or one of its running solves is polled.

**A batch therefore stops advancing if nobody is polling it.** The Batches tab polls every 4 seconds. Rows are selected with `SKIP LOCKED`, so two pumps cannot start the same payload.

## Live events

[[web/app/composables/useRunEvents.ts#useRunEvents]] reads the event stream with `fetch`, because `EventSource` cannot send an Authorization header. It resumes from the last event ID after a dropped connection.
