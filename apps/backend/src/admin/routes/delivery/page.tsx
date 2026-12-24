import { defineRouteConfig } from "@medusajs/admin-sdk"
import {
  Alert,
  Button,
  Container,
  Heading,
  Input,
  Label,
  Switch,
  Text,
  Textarea,
  toast,
} from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { deliveryRequest } from "../../lib/delivery-api"
import type { DeliverySettings } from "../../../lib/delivery/windows"

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
]
const DeliverySettingsPage = () => {
  const cache = useQueryClient()
  const { data, isLoading, error } = useQuery({
    queryKey: ["delivery-settings"],
    queryFn: () =>
      deliveryRequest<{ settings: DeliverySettings }>("delivery/settings"),
  })
  const [settings, setSettings] = useState<DeliverySettings | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (data) setSettings(data.settings)
  }, [data])
  if (isLoading)
    return (
      <Container>
        <Text>Loading delivery settings...</Text>
      </Container>
    )
  if (error)
    return (
      <Container>
        <Alert variant="error">{error.message}</Alert>
      </Container>
    )
  if (!settings) return null
  const update = (patch: Partial<DeliverySettings>) =>
    setSettings({ ...settings, ...patch })
  const save = async () => {
    setBusy(true)
    try {
      await deliveryRequest("delivery/settings", settings)
      toast.success("Delivery settings saved")
      await cache.invalidateQueries({ queryKey: ["delivery-settings"] })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Container className="flex flex-col gap-6 max-w-4xl">
      <Heading>Delivery</Heading>
      <Text>
        Windows are off until areas and hours are configured and enabled. All
        times use America/Los_Angeles. Standard Shipping prices stay the same.
      </Text>
      <div className="flex items-center gap-3">
        <Switch
          id="delivery-enabled"
          checked={settings.enabled}
          onCheckedChange={(enabled) => update({ enabled })}
        />
        <Label htmlFor="delivery-enabled">
          Enable delivery windows at checkout
        </Label>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="outside-message">Outside area message</Label>
        <Textarea
          id="outside-message"
          value={settings.outside_message}
          onChange={(e) => update({ outside_message: e.target.value })}
        />
      </div>
      <Heading level="h2">Delivery areas</Heading>
      {settings.areas.map((area, i) => (
        <fieldset key={i} className="border rounded p-4 flex flex-col gap-3">
          <legend>Area {i + 1}</legend>
          <Label htmlFor={`area-${i}`}>Area name</Label>
          <Input
            id={`area-${i}`}
            value={area.name}
            onChange={(e) =>
              update({
                areas: settings.areas.map((a, n) =>
                  n === i ? { ...a, name: e.target.value } : a,
                ),
              })
            }
          />
          <Label htmlFor={`zips-${i}`}>
            ZIP codes, separated by commas or spaces
          </Label>
          <Textarea
            id={`zips-${i}`}
            key={area.zips.join(",")}
            defaultValue={area.zips.join(", ")}
            onBlur={(e) =>
              update({
                areas: settings.areas.map((a, n) =>
                  n === i
                    ? {
                        ...a,
                        zips: e.target.value.split(/[\s,]+/).filter(Boolean),
                      }
                    : a,
                ),
              })
            }
          />
          <Button
            variant="secondary"
            onClick={() =>
              update({ areas: settings.areas.filter((_, n) => n !== i) })
            }
          >
            Remove area {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        variant="secondary"
        onClick={() =>
          update({ areas: [...settings.areas, { name: "", zips: [] }] })
        }
      >
        Add area
      </Button>
      <Heading level="h2">Opening days and hours</Heading>
      <Text>
        Same-day hours only. Repeated autumn clock times use their first
        occurrence; nonexistent spring clock boundaries are skipped.
      </Text>
      {DAYS.map((name, i) => (
        <fieldset key={name} className="flex flex-wrap items-center gap-3">
          <legend className="sr-only">{name}</legend>
          <Switch
            id={`day-${i}`}
            checked={!!settings.hours[String(i)]}
            onCheckedChange={(on) => {
              const hours = { ...settings.hours }
              if (on) hours[String(i)] = { open: "00:00", close: "00:00" }
              else delete hours[String(i)]
              update({ hours })
            }}
          />
          <Label htmlFor={`day-${i}`}>{name}</Label>
          {settings.hours[String(i)] && (
            <>
              <Label htmlFor={`open-${i}`}>Open</Label>
              <Input
                id={`open-${i}`}
                type="time"
                value={settings.hours[String(i)].open}
                onChange={(e) =>
                  update({
                    hours: {
                      ...settings.hours,
                      [i]: {
                        ...settings.hours[String(i)],
                        open: e.target.value,
                      },
                    },
                  })
                }
              />
              <Label htmlFor={`close-${i}`}>Close</Label>
              <Input
                id={`close-${i}`}
                type="time"
                value={settings.hours[String(i)].close}
                onChange={(e) =>
                  update({
                    hours: {
                      ...settings.hours,
                      [i]: {
                        ...settings.hours[String(i)],
                        close: e.target.value,
                      },
                    },
                  })
                }
              />
            </>
          )}
        </fieldset>
      ))}
      {(
        [
          ["window_minutes", "Window length (minutes)"],
          ["lead_minutes", "Lead time (minutes)"],
          ["capacity", "Maximum orders per window"],
          ["days_ahead", "Days ahead, including today"],
        ] as const
      ).map(([key, label]) => (
        <div key={key}>
          <Label htmlFor={key}>{label}</Label>
          <Input
            id={key}
            type="number"
            value={settings[key]}
            onChange={(e) => update({ [key]: Number(e.target.value) })}
          />
        </div>
      ))}
      <div>
        <Label htmlFor="cutoff">Same-day cutoff</Label>
        <Input
          id="cutoff"
          type="time"
          value={settings.cutoff}
          onChange={(e) => update({ cutoff: e.target.value })}
        />
      </div>
      <div>
        <Label htmlFor="closed">Closed dates, one YYYY-MM-DD per line</Label>
        <Textarea
          id="closed"
          key={settings.closed_dates.join(",")}
          defaultValue={settings.closed_dates.join("\n")}
          onBlur={(e) =>
            update({
              closed_dates: e.target.value.split(/[\s,]+/).filter(Boolean),
            })
          }
        />
      </div>
      <Button isLoading={busy} onClick={save}>
        Save delivery settings
      </Button>
    </Container>
  )
}
export const config = defineRouteConfig({
  label: "Delivery settings",
  nested: "/orders",
  rank: 6,
})
export default DeliverySettingsPage
