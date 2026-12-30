import { staffCreationProviderGate } from "./creation-auth"
import { staffGate, staffLoginWatch } from "./gate"
import { storeRuleShaping } from "./store-rule-shaping"

// Spread into src/api/middlewares.ts. The gate runs on every /admin request (role check + activity log); the login
// watch logs failed admin sign-ins and alerts on repeats.
export const staffRoutes = [
  { matcher: "/auth/:auth_provider/user", methods: ["POST"] as ("POST")[], middlewares: [staffCreationProviderGate] },
  { matcher: "/cloud/auth/users", methods: ["POST"] as ("POST")[], middlewares: [staffCreationProviderGate] },
  {
    matcher: "/admin/*",
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as ("GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE")[],
    middlewares: [staffGate],
  },
  // Public responses never carry a pricing or shipping rule that names a customer (audit 8, round 3).
  {
    matcher: "/store/*",
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as ("GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE")[],
    middlewares: [storeRuleShaping],
  },
  // Every actor, not only "user": one email has one password, so a staff password can also be tried at the shoppers' sign-in.
  {
    matcher: "/auth/:actor_type/emailpass",
    methods: ["POST"] as ("POST")[],
    middlewares: [staffLoginWatch],
  },
]
