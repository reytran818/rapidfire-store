// Pages reached from an email link that show NO catalog and need no age confirmation to be used: unsubscribing must
// not need an extra click. They render in the bare route group (app/[countryCode]/(bare)): no nav, bag, product modal,
// upsells, personalisation or tracking, only a logo and a minimal footer.
//
// On these paths html[data-age-gate] is "exempt", NOT "ok": everything that waits for a passed age gate (tracking,
// the bag, the product modal, personalisation) stays off, and the gate dialog is shown again as soon as the visitor
// navigates anywhere else (components in modules/layout/components/age-gate and app/layout.tsx share this pattern).
export const AGE_EXEMPT_PATH_SOURCE = "^\\/[a-z]{2}\\/(?:unsubscribe|email\\/confirm)\\/?$"

export const isAgeExemptPath = (pathname: string) => new RegExp(AGE_EXEMPT_PATH_SOURCE).test(pathname)
