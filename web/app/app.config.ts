// Monotone, Notion-like: every semantic colour is the same warm grey (stone), so nothing in the UI is
// coloured. Status is shown by badge shape and icon instead (see utils/gh.ts statusBadge).
export default defineAppConfig({
  ui: {
    colors: {
      primary: "stone",
      secondary: "stone",
      success: "stone",
      info: "stone",
      warning: "stone",
      error: "stone",
      neutral: "stone",
    },
    // Tooltips wrap instead of truncating (text-clip replaces the default `truncate`).
    tooltip: { slots: { content: "h-auto max-w-80 py-1.5", text: "text-clip whitespace-normal text-pretty" } },
  },
});
