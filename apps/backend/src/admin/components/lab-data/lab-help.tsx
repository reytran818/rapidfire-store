import { InformationCircleSolid } from "@medusajs/icons"
import { Heading, Text } from "@medusajs/ui"

// Plain-language guidance for staff who are not technical.
export const LabHelp = () => (
  <div className="bg-ui-bg-subtle grid gap-4 px-6 py-4 md:grid-cols-3">
    <div className="flex flex-col gap-y-1">
      <Heading level="h3" className="flex items-center gap-x-1.5 text-sm">
        <InformationCircleSolid className="text-ui-fg-muted" />
        What is a COA?
      </Heading>
      <Text size="small" className="text-ui-fg-subtle">
        A COA (certificate of analysis) is the report a licensed testing lab gives you for a batch. It
        lists the THC and CBD results, the terpenes and the lab name and test date. Only type in what
        the COA says. If a number is not on it, leave the box empty. The store never guesses.
      </Text>
    </div>
    <div className="flex flex-col gap-y-1">
      <Heading level="h3" className="flex items-center gap-x-1.5 text-sm">
        <InformationCircleSolid className="text-ui-fg-muted" />
        Percent or milligrams?
      </Heading>
      <Text size="small" className="text-ui-fg-subtle">
        Flower, pre-rolls, vapes and concentrates are measured in percent (%), for example THC 24.1%.
        Edibles, tinctures, drinks and similar products are measured in milligrams (mg): mg per piece
        and mg in the whole package. Use the unit the COA uses.
      </Text>
    </div>
    <div className="flex flex-col gap-y-1">
      <Heading level="h3" className="flex items-center gap-x-1.5 text-sm">
        <InformationCircleSolid className="text-ui-fg-muted" />
        Empty boxes and CLEAR
      </Heading>
      <Text size="small" className="text-ui-fg-subtle">
        An empty box (or empty spreadsheet cell) means <strong>leave as is</strong>. To remove a value
        that is already saved, type <code className="bg-ui-bg-base rounded px-1">CLEAR</code> in the
        spreadsheet cell, or empty the box here and save.
      </Text>
    </div>
  </div>
)
