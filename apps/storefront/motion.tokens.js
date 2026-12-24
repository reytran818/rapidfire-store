// Motion tokens: the single source of truth for durations and easings.
// tailwind.config.js turns them into CSS variables (--rf-dur-*, --rf-ease-*)
// and utilities (duration-fast, ease-enter, ...). Components must use the
// utilities or variables, never raw milliseconds. Animate transform and
// opacity only; never width, height, top or left.
module.exports = {
  duration: {
    instant: "100ms", // press feedback
    fast: "150ms", // hovers, exits
    base: "200ms", // fades, small movements
    slow: "280ms", // sheets and modals entering
    long: "450ms", // progress and emphasis
    "logo-ink": "300ms",
    "logo-leave": "700ms",
    "arcade-sheet": "280ms",
    "arcade-flight": "280ms",
    "arcade-reveal": "200ms",
    "calm": "200ms",
  },
  easing: {
    standard: "cubic-bezier(0.2, 0, 0, 1)",
    enter: "cubic-bezier(0, 0, 0.2, 1)",
    exit: "cubic-bezier(0.4, 0, 1, 1)",
    // Critically damped spring look (fast start, settles with no overshoot):
    // sheets snapping, the bag count bump, the thumbnail flying to the bag.
    spring: "cubic-bezier(0.22, 1, 0.36, 1)",
    "logo-spring": "linear(0, 0.55 14%, 0.9 25%, 1.0375 33%, 1.02 49%, 1 68%, 1)",
  },
}
