import { container } from "@medusajs/framework"
import { installFeelingsWriteGuards } from "../../lib/ai/feelings/write-guard"

// Workflow discovery follows module boot and precedes HTTP and worker jobs.
installFeelingsWriteGuards(container)
