import { model } from "@medusajs/framework/utils"

// The ipinfo lookup budget: uncached lookups charged per minute (id = "ilu_<YYYY-MM-DDTHH:MM>"). The rolling caps
// (IPINFO_LOOKUPS_PER_MINUTE, IPINFO_LOOKUPS_PER_DAY) are read from these rows under an advisory lock, so every
// process shares one budget. Counts only: no address. The retention job deletes rows older than two days.
const IpLookupUsage = model
  .define("ip_lookup_usage", {
    id: model.text().primaryKey(),
    minute: model.dateTime(),
    lookups: model.number().default(0),
  })
  .indexes([{ on: ["minute"] }])

export default IpLookupUsage
