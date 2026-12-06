// Sandbox names that workflow bodies need. Kept free of Node imports: workflow functions can't load node:* modules.

/** Throwaway solve sandbox, named after the workflow run so it can be found from the runId. */
export const runName = (workflowRunId: string) => `run-${workflowRunId.toLowerCase()}`;
