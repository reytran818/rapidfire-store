// The service worker's body with the build id written into it. A worker whose bytes never change between
// deploys is never updated by the browser (its registration URL, ?v=<old build>, returns identical bytes), so a
// visitor stays on the old worker and its old cached pages. Embedding the id makes every deploy a new worker.
export const BUILD_TOKEN = "__RF_BUILD_ID__"

export function serviceWorkerSource(template: string, buildId: string): string {
  // The id ends up inside a string literal: keep it to a harmless alphabet.
  const safe = buildId.replace(/[^A-Za-z0-9_-]/g, "") || "dev"
  return template.split(BUILD_TOKEN).join(safe)
}
