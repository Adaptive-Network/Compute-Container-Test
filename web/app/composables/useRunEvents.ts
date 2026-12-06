// Live events + logs for one run, from GET /api/runs/:runId/events (SSE). Uses fetch rather than EventSource
// because EventSource can't send the Authorization header. Reconnects with Last-Event-ID, so nothing is missed
// or repeated if the connection drops.
import type { RunEvent } from "./useApi";

export function useRunEvents(runId: () => string) {
  const { accessToken } = useAuth();
  const events = ref<RunEvent[]>([]);
  const ended = ref(false);
  let controller: AbortController | undefined;

  async function connect() {
    controller?.abort();
    const ctrl = (controller = new AbortController());
    events.value = [];
    ended.value = false;
    let lastId: string | undefined;

    for (let attempt = 0; attempt < 10 && !ended.value && !ctrl.signal.aborted; attempt++) {
      try {
        const res = await fetch(`/api/runs/${runId()}/events`, {
          headers: { Authorization: `Bearer ${await accessToken()}`, ...(lastId ? { "Last-Event-ID": lastId } : {}) },
          signal: ctrl.signal,
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          const messages = buffer.split("\n\n");
          buffer = messages.pop() ?? "";
          for (const m of messages) {
            const field = (name: string) => m.split("\n").find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2);
            if (field("event") === "end") ended.value = true;
            const data = field("data");
            const id = field("id");
            if (id !== undefined && data) {
              events.value.push(JSON.parse(data));
              lastId = id;
            }
          }
        }
      } catch {
        if (ctrl.signal.aborted) return;
      }
      if (!ended.value) await new Promise((r) => setTimeout(r, 1500));
    }
  }

  const stop = () => controller?.abort();
  onUnmounted(stop);
  return { events, ended, connect, stop };
}
