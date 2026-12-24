// One id per build, shared by every place that must agree: the X-RF-Build header, NEXT_PUBLIC_BUILD_ID (baked into
// the worker served at /sw.js) and generateBuildId. next.config.js is evaluated more than once (the build, its
// workers, `next start`), so a bare Date.now() could differ between evaluations and make every cached page look
// like another build's. RF_BUILD_ID (set in CI) wins; otherwise the first evaluation generates an id and exports it
// in the environment, which child processes inherit.
function resolveBuildId(env = process.env) {
  if (env.RF_BUILD_ID) return env.RF_BUILD_ID
  if (!env.RF_BUILD_ID_AUTO) env.RF_BUILD_ID_AUTO = Date.now().toString(36)
  return env.RF_BUILD_ID_AUTO
}

module.exports = { resolveBuildId }
