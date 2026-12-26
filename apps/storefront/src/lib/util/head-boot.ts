import { AGE_EXEMPT_PATH_SOURCE } from "@lib/age-exempt"
import { AGE_GATE_CONFIRM } from "@lib/util/age-gate-boot"
import { CUT_OFF_BOOT } from "@lib/util/cut-off"
import { EARLY_PRESS_BOOT } from "@lib/util/early-press"
import { THEME_BOOT } from "@lib/util/theme"

// Skip the age gate for visitors who already confirmed. The unsubscribe and confirm-email pages (bare layout, no catalog, reached
// from an email link) get "exempt": NOT "ok", so tracking, the bag and the product modal stay off, nothing is recorded as an age
// confirmation, and the gate returns on any other page (lib/age-exempt.ts). It also copies the rf_si hint cookie (set by the shell
// after a signed-in visit) to html[data-signed-in], so the home page can keep room for the signed-in rails that load later.
const AGE_GATE_BOOT = `try{var d=document.documentElement;d.dataset.ageGate=/(?:^|; )rf_age_ok=1/.test(document.cookie)?"ok":new RegExp(${JSON.stringify(AGE_EXEMPT_PATH_SOURCE)}).test(location.pathname)?"exempt":"pending";/(?:^|; )rf_si=1/.test(document.cookie)&&d.setAttribute("data-signed-in","")}catch(e){}`

/**
 * The script in the <head> of every page, run before the first paint. A semicolon between the parts, never a line break alone: a
 * part that starts with a bracket would call the part before it, and nothing after that would run.
 */
export const HEAD_BOOT = [AGE_GATE_BOOT, THEME_BOOT, AGE_GATE_CONFIRM, EARLY_PRESS_BOOT, CUT_OFF_BOOT].join(";\n")
