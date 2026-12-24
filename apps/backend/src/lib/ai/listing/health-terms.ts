/**
 * The repo's health and treatment vocabulary (regex fragments, one per word family). Shared by the
 * listing compliance check and by search, so the two cannot drift apart.
 */
export const HEALTH_CLAIM_TERMS: string[] = [
      "treat(?:s|ed|ing|ment|ments)?", "cur(?:e|es|ed|ing)", "heal(?:s|ed|ing)?", "reliev(?:e|es|ed|ing)", "relief",
      "sooth(?:e|es|ed|ing)", "eas(?:e|es|ed|ing)", "sleep(?:y|ing|less)?", "insomnia", "pain(?:s|ful)?", "aches?",
      "anxiety", "anxious", "stress(?:ed|ful)?", "inflammation", "appetite", "munchies", "nausea", "focus(?:ed)?",
      "mood", "medical", "medicinal", "medicine", "therapeutic", "therapy", "wellness", "remed(?:y|ies)",
      "recovery", "restorative", "calm(?:ing)?", "nightcap", "health(?:y)?", "benefits?", "symptoms?",
      "depression", "ptsd", "migraines?", "seizures?", "arthritis",
    ]
