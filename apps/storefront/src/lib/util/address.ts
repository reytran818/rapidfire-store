/** The states checkout offers: the 50 and DC. An order stores the code, which is what a parcel label needs. */
export const US_STATES: ReadonlyArray<readonly [code: string, name: string]> = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"],
  ["CO", "Colorado"], ["CT", "Connecticut"], ["DE", "Delaware"], ["DC", "District of Columbia"],
  ["FL", "Florida"], ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
  ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"],
  ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"],
  ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"], ["NV", "Nevada"],
  ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"],
  ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"], ["OR", "Oregon"],
  ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina"], ["SD", "South Dakota"],
  ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"],
  ["WA", "Washington"], ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
]

const codeBySpelling = new Map(US_STATES.flatMap(([code, name]) => [[code, code], [name.toUpperCase(), code]]))

/** The code for a state however it was typed ("ca", "California", "US-CA"): saved addresses hold all of these. Null when it is no state. */
export const usStateCode = (typed: string | null | undefined): string | null =>
  codeBySpelling.get((typed ?? "").toUpperCase().replace(/\./g, "").replace(/\s+/g, " ").trim().replace(/^US-/, "")) ?? null

/** "Los Angeles, CA 90001", the way the order emails write it. */
export const cityLine = (
  address: { city?: string | null; province?: string | null; postal_code?: string | null } | null | undefined
): string =>
  [[address?.city, address?.province].filter(Boolean).join(", "), address?.postal_code].filter(Boolean).join(" ")
