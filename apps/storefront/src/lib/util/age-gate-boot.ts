/**
 * What "I am 21 or older" does. One function for two callers: the gate's component, and the script in the root layout's <head>.
 * On a phone the button shows one to three seconds before the app has started, and a tap in that time was lost: the script
 * catches it, and the style sheet hides the gate at once. Next's error page has no such script, so there the component's
 * own call is the only one. Self-contained, because the script carries it as text.
 */
export function confirmAge() {
  const { dataset } = document.documentElement
  document.cookie = "rf_age_ok=1; Max-Age=2592000; Path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "")
  // For the visit counter (modules/tracking/tracking-boot.tsx): passed on this page, not on an earlier one.
  if (dataset.ageGate !== "ok") dataset.agePassed = ""
  dataset.ageGate = "ok"
}

export const AGE_GATE_CONFIRM = `document.addEventListener("click",function(e){var t=e.target;t&&t.closest&&t.closest("#age-gate-confirm")&&(${confirmAge.toString()})()},true)`
