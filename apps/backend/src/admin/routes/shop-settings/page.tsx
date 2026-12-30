import { defineRouteConfig } from "@medusajs/admin-sdk"
import { TIMING_NOTE } from "../../../lib/shop-settings/timing"
import { isRefusal } from "../../lib/refusal"
import { Alert, Badge, Button, Container, Heading, Input, Label, Switch, Text, Textarea, toast, Toaster } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import {
  ConflictError, getShopSettings, listToText, moveBlock, previewEmail, saveShopSettings, sendTestEmail, SOURCE_LABEL, textToList, toggleBlock,
  type EmailView, type GroupView, type SettingView, type ShopSettingsView,
} from "../../lib/shop-settings-api"

const TABS = [
  { id: "business", label: "Business details" },
  { id: "alerts", label: "Staff alerts" },
  { id: "emails", label: "Emails" },
  { id: "orders", label: "Order rules" },
  { id: "dashboard", label: "Customer dashboard" },
  { id: "photos", label: "Uploaded photos" },
  { id: "server", label: "Set on the server" },
] as const
type TabId = (typeof TABS)[number]["id"]

const SOURCE_COLOR = { stored: "blue", server: "grey", default: "grey" } as const

const Hint = ({ children }: { children: React.ReactNode }) => (
  <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">{children}</Text>
)

// ---- one field -------------------------------------------------------------------------------------------------
type Draft = Record<string, unknown>

function Field({ s, draft, setDraft, onReset, disabled }: { s: SettingView; draft: Draft; setDraft: (d: Draft) => void; onReset: (key: string) => void; disabled: boolean }) {
  const value = s.key in draft ? draft[s.key] : s.value
  const set = (v: unknown) => setDraft({ ...draft, [s.key]: v })
  const id = `f-${s.key}`
  const max = s.limits?.maxLength
  return (
    <div className="flex flex-col gap-y-1 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id} size="small" weight="plus">{s.label}</Label>
        <Badge size="2xsmall" color={SOURCE_COLOR[s.source]}>{SOURCE_LABEL[s.source]}</Badge>
        {s.source === "stored" && (
          <Button size="small" variant="transparent" disabled={disabled} onClick={() => onReset(s.key)}>Use the server value</Button>
        )}
      </div>
      {s.kind === "boolean" ? (
        <Switch id={id} checked={Boolean(value)} disabled={disabled} onCheckedChange={set} aria-label={s.label} />
      ) : s.kind === "integer" || s.kind === "number" ? (
        <Input id={id} type="number" className="max-w-40" min={s.limits?.min} max={s.limits?.max} step={s.kind === "integer" ? 1 : 0.01}
          value={String(value ?? "")} disabled={disabled} onChange={(e) => set(e.target.value === "" ? "" : Number(e.target.value))} />
      ) : s.kind === "email_list" ? (
        <Textarea id={id} rows={3} className="max-w-xl" value={listToText(value)} disabled={disabled}
          placeholder="One address per line" onChange={(e) => set(textToList(e.target.value))} />
      ) : s.multiline ? (
        <Textarea id={id} rows={4} className="max-w-xl" maxLength={max} value={String(value ?? "")} disabled={disabled} onChange={(e) => set(e.target.value)} />
      ) : (
        <Input id={id} className="max-w-xl" maxLength={max} value={String(value ?? "")} disabled={disabled} onChange={(e) => set(e.target.value)} />
      )}
      <Hint>
        {s.help}
        {max ? ` Up to ${max} characters.` : ""}
        {s.limits?.min !== undefined && s.limits?.max !== undefined ? ` Between ${s.limits.min} and ${s.limits.max}.` : ""}
      </Hint>
      {s.applies_note && <Hint>When it applies: {s.applies_note}</Hint>}
      {s.source === "server" && <Hint>The server currently supplies this value. Saving here replaces it.</Hint>}
      <Hint>Used by: {s.used_by}.{s.changed_at ? ` Last changed ${new Date(s.changed_at).toLocaleString()}.` : ""}</Hint>
    </div>
  )
}

// ---- a group of plain fields ------------------------------------------------------------------------------------
function GroupForm({ group, can, onSaved }: { group: GroupView; can: boolean; onSaved: (v: ShopSettingsView) => void }) {
  const [draft, setDraft] = useState<Draft>({})
  const [error, setError] = useState<string | null>(null)
  const dirty = group.settings.filter((s) => s.key in draft && JSON.stringify(draft[s.key]) !== JSON.stringify(s.value))
  const save = useMutation({
    mutationFn: (args: { changes?: Array<{ key: string; value: unknown; version: number }>; resets?: Array<{ key: string; version: number }> }) => saveShopSettings(group.id, args),
    onSuccess: (r) => { setDraft({}); setError(null); toast.success(`Saved. ${TIMING_NOTE}`); onSaved(r.view) },
    onError: (e: Error) => {
      setError(e.message)
      if (e instanceof ConflictError) toast.error("Someone else changed this. Reload the page to see their change.")
    },
  })
  return (
    <div className="flex flex-col gap-y-2">
      {error && <Alert variant="error">{error}</Alert>}
      <div className="divide-y divide-ui-border-base">
        {group.settings.map((s) => (
          <Field key={s.key} s={s} draft={draft} setDraft={setDraft} disabled={!can || save.isPending}
            onReset={(key) => save.mutate({ resets: [{ key, version: s.version }] })} />
        ))}
      </div>
      <div className="flex items-center gap-x-3">
        <Button disabled={!can || dirty.length === 0 || save.isPending} isLoading={save.isPending}
          onClick={() => save.mutate({ changes: dirty.map((s) => ({ key: s.key, value: draft[s.key], version: s.version })) })}>
          Save changes
        </Button>
        {dirty.length > 0 && <Button variant="secondary" disabled={save.isPending} onClick={() => setDraft({})}>Discard</Button>}
        <Hint>{dirty.length ? `${dirty.length} unsaved` : "Nothing unsaved"}</Hint>
      </div>
      {group.links.length > 0 && (
        <div className="mt-4 flex flex-col gap-y-1">
          <Text size="small" weight="plus">Other settings that already have their own page</Text>
          {group.links.map((l) => (
            <Text key={l.path} size="small"><Link className="text-ui-fg-interactive underline" to={l.path}>{l.label}</Link> <span className="text-ui-fg-subtle">{l.note}</span></Text>
          ))}
        </div>
      )}
    </div>
  )
}

// ---- emails ------------------------------------------------------------------------------------------------------
function EmailEditor({ email, can, onSaved }: { email: EmailView; can: boolean; onSaved: (v: ShopSettingsView) => void }) {
  const [subject, setSubject] = useState(email.copy.subject ?? "")
  const [intro, setIntro] = useState(email.copy.intro ?? "")
  const [html, setHtml] = useState("")
  const [shownSubject, setShownSubject] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const draft = useMemo(() => ({ ...(subject.trim() ? { subject: subject.trim() } : {}), ...(intro.trim() ? { intro: intro.trim() } : {}) }), [subject, intro])
  const stamp = useRef(0)
  useEffect(() => {
    const mine = ++stamp.current
    const t = setTimeout(() => {
      previewEmail(email.id, email.editable ? draft : null)
        .then((r) => { if (mine === stamp.current) { setHtml(r.html); setShownSubject(r.subject); setProblem(null) } })
        .catch((e: Error) => { if (mine === stamp.current) setProblem(e.message) })
    }, 350)
    return () => clearTimeout(t)
  }, [email.id, email.editable, draft])
  const save = useMutation({
    mutationFn: (value: { subject?: string; intro?: string }) => saveShopSettings("emails", { changes: [{ key: email.copy_key as string, value, version: email.copy_version }] }),
    onSuccess: (r) => { toast.success("Wording saved"); onSaved(r.view) },
    onError: (e: Error) => setProblem(e.message),
  })
  const back = useMutation({
    mutationFn: () => saveShopSettings("emails", { resets: [{ key: email.copy_key as string, version: email.copy_version }] }),
    onSuccess: (r) => { setSubject(""); setIntro(""); toast.success("Back to the original wording"); onSaved(r.view) },
    onError: (e: Error) => setProblem(e.message),
  })
  const test = useMutation({
    mutationFn: () => sendTestEmail(email.id, email.editable ? draft : null),
    onSuccess: (r) => (r.status === "sent" ? toast.success("Sent to your own address") : toast.warning(`Not sent: ${r.reason ?? r.status}`)),
    onError: (e: Error) => toast.error(e.message),
  })
  const same = (email.copy.subject ?? "") === subject.trim() && (email.copy.intro ?? "") === intro.trim()
  return (
    <div className="grid gap-4 px-5 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-y-3">
        {email.editable ? (
          <>
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus" htmlFor={`s-${email.id}`}>Subject</Label>
              <Input id={`s-${email.id}`} maxLength={120} value={subject} disabled={!can} placeholder="Leave empty to keep the original" onChange={(e) => setSubject(e.target.value)} />
              <Hint>{subject.length} of 120 characters</Hint>
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" weight="plus" htmlFor={`i-${email.id}`}>Opening line</Label>
              <Textarea id={`i-${email.id}`} rows={3} maxLength={300} value={intro} disabled={!can} placeholder="One extra line shown above the email's content" onChange={(e) => setIntro(e.target.value)} />
              <Hint>{intro.length} of 300 characters. Plain text only; no links or formatting.</Hint>
            </div>
            <Hint>You can use {email.placeholders.map((p) => `{${p}}`).join(" and ") || "no placeholders"}. Anything else in braces is refused.</Hint>
          </>
        ) : (
          <Hint>The wording of this email is fixed.</Hint>
        )}
        {problem && <Alert variant="error">{problem}</Alert>}
        <div className="flex flex-wrap gap-2">
          {email.editable && <Button disabled={!can || same || save.isPending} isLoading={save.isPending} onClick={() => save.mutate(draft)}>Save wording</Button>}
          {email.editable && email.copy_version > 0 && <Button variant="secondary" disabled={!can || back.isPending} onClick={() => back.mutate()}>Back to the original</Button>}
          <Button variant="secondary" disabled={!can || test.isPending} isLoading={test.isPending} onClick={() => test.mutate()}>Send me a test</Button>
        </div>
        <Hint>A test goes only to your own staff address, uses made-up order details, and is limited to 5 an hour.</Hint>
      </div>
      <div className="flex min-w-0 flex-col gap-y-1">
        <Text size="small" weight="plus">Preview</Text>
        <Text size="small" className="text-ui-fg-subtle break-words">Subject: {shownSubject || "..."}</Text>
        <iframe title={`Preview of ${email.label}`} sandbox="" srcDoc={html} className="h-[520px] w-full rounded-md border border-ui-border-base bg-white" />
      </div>
    </div>
  )
}

function EmailsTab({ view, can, onSaved, group }: { view: ShopSettingsView; can: boolean; onSaved: (v: ShopSettingsView) => void; group: GroupView }) {
  const [open, setOpen] = useState<string | null>(null)
  const toggle = useMutation({
    mutationFn: (e: EmailView) => saveShopSettings("emails", { changes: [{ key: e.switch_key as string, value: !e.switch_on, version: e.switch_version as number }] }),
    onSuccess: (r) => { toast.success("Saved"); onSaved(r.view) },
    onError: (e: Error) => toast.error(e.message),
  })
  const sections = [{ title: "Emails customers get", rows: view.emails.filter((e) => e.audience === "customer") }, { title: "Emails staff get", rows: view.emails.filter((e) => e.audience === "staff") }]
  return (
    <div className="flex flex-col gap-y-4">
      {sections.map((sec) => (
        <div key={sec.title} className="flex flex-col">
          <Heading level="h3" className="mb-2">{sec.title}</Heading>
          <div className="divide-y divide-ui-border-base rounded-md border border-ui-border-base">
            {sec.rows.map((e) => (
              <div key={e.id}>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                  <div className="min-w-0 flex-1 basis-60">
                    <Text size="small" weight="plus">{e.label}</Text>
                    <Hint>{e.when}</Hint>
                  </div>
                  {e.optional === null ? (
                    <Badge size="2xsmall" color="grey">Always sent</Badge>
                  ) : e.optional.kind === "own" ? (
                    <div className="flex items-center gap-2">
                      <Switch checked={Boolean(e.switch_on)} disabled={!can || toggle.isPending} aria-label={`Send ${e.label}`} onCheckedChange={() => toggle.mutate(e)} />
                      <Text size="small">{e.switch_on ? "On" : "Off"}</Text>
                    </div>
                  ) : (
                    <Text size="small">
                      <Badge size="2xsmall" color={e.switch_on ? "green" : "grey"}>{e.switch_on === null ? "Unknown" : e.switch_on ? "On" : "Off"}</Badge>{" "}
                      <Link className="text-ui-fg-interactive underline" to={e.optional.path}>Switch on the {e.optional.page} page</Link>
                    </Text>
                  )}
                  <Button size="small" variant="secondary" onClick={() => setOpen(open === e.id ? null : e.id)} aria-expanded={open === e.id}>
                    {open === e.id ? "Close" : e.editable ? "Preview and wording" : "Preview"}
                  </Button>
                </div>
                {open === e.id && <EmailEditor email={e} can={can} onSaved={onSaved} />}
              </div>
            ))}
          </div>
        </div>
      ))}
      <Hint>Password reset, verify email, order confirmed, cancelled, refunded and staff security emails can never be switched off.</Hint>
      {group.links.length > 0 && group.links.map((l) => (
        <Text key={l.path} size="small"><Link className="text-ui-fg-interactive underline" to={l.path}>{l.label}</Link> <span className="text-ui-fg-subtle">{l.note}</span></Text>
      ))}
    </div>
  )
}

// ---- dashboard ----------------------------------------------------------------------------------------------------
function DashboardTab({ view, group, can, onSaved }: { view: ShopSettingsView; group: GroupView; can: boolean; onSaved: (v: ShopSettingsView) => void }) {
  const setting = group.settings.find((s) => s.key === "dashboard.blocks") as SettingView
  const hiddenSetting = group.settings.find((s) => s.key === "dashboard.hidden") as SettingView
  // Staff keep the order they arranged and the blocks they turned OFF. A block in neither list shows (a new one).
  const fromServer = () => {
    const hidden = ((hiddenSetting.value as string[]) ?? []).filter((id) => id !== "current")
    const arranged = ((setting.value as string[]) ?? []).filter((id) => view.dashboard_blocks.some((b) => b.id === id))
    const missing = view.dashboard_blocks.map((b) => b.id).filter((id) => !arranged.includes(id) && !hidden.includes(id))
    return { order: [...arranged.filter((id) => !hidden.includes(id)), ...missing], hidden }
  }
  const [order, setOrder] = useState<string[]>(() => fromServer().order)
  const [hidden, setHidden] = useState<string[]>(() => fromServer().hidden)
  useEffect(() => { const s = fromServer(); setOrder(s.order); setHidden(s.hidden) }, [setting.value, hiddenSetting.value])
  const toggle = (id: string) => {
    if (order.includes(id)) { setOrder(order.filter((x) => x !== id)); setHidden([...hidden, id]) }
    else { setOrder(toggleBlock(order, id)); setHidden(hidden.filter((x) => x !== id)) }
  }
  const save = useMutation({
    mutationFn: () => saveShopSettings("dashboard", { changes: [
      { key: setting.key, value: [...order, ...hidden], version: setting.version },
      { key: hiddenSetting.key, value: hidden, version: hiddenSetting.version },
    ] }),
    onSuccess: (r) => { toast.success(`Saved. ${TIMING_NOTE}`); onSaved(r.view) },
    onError: (e: Error) => toast.error(e.message),
  })
  const off = view.dashboard_blocks.filter((b) => !order.includes(b.id))
  const unchanged = JSON.stringify({ order, hidden }) === JSON.stringify(fromServer())
  return (
    <div className="flex max-w-xl flex-col gap-y-3">
      <Hint>{setting.help}</Hint>
      <ol className="flex flex-col gap-y-2">
        {order.map((id, i) => {
          const b = view.dashboard_blocks.find((x) => x.id === id)
          return (
            <li key={id} className="flex flex-wrap items-center gap-2 rounded-md border border-ui-border-base px-3 py-2">
              <Text size="small" className="flex-1">{i + 1}. {b?.label ?? id}{b?.locked ? " (always first, always on)" : ""}</Text>
              {!b?.locked && (
                <>
                  <Button size="small" variant="secondary" disabled={!can || i <= 1} aria-label={`Move ${b?.label} up`} onClick={() => setOrder(moveBlock(order, id, -1))}>Up</Button>
                  <Button size="small" variant="secondary" disabled={!can || i === order.length - 1} aria-label={`Move ${b?.label} down`} onClick={() => setOrder(moveBlock(order, id, 1))}>Down</Button>
                  <Switch checked aria-label={`Show ${b?.label}`} disabled={!can} onCheckedChange={() => toggle(id)} />
                </>
              )}
            </li>
          )
        })}
      </ol>
      {off.length > 0 && (
        <div className="flex flex-col gap-y-2">
          <Text size="small" weight="plus">Hidden blocks</Text>
          {off.map((b) => (
            <div key={b.id} className="flex items-center gap-2 rounded-md border border-dashed border-ui-border-strong px-3 py-2">
              <Text size="small" className="flex-1">{b.label}</Text>
              <Switch checked={false} aria-label={`Show ${b.label}`} disabled={!can} onCheckedChange={() => toggle(b.id)} />
            </div>
          ))}
        </div>
      )}
      <div className="flex gap-x-3">
        <Button disabled={!can || save.isPending || unchanged} isLoading={save.isPending} onClick={() => save.mutate()}>Save changes</Button>
        {(setting.source === "stored" || hiddenSetting.source === "stored") && (
          <Button variant="secondary" disabled={!can} onClick={() => saveShopSettings("dashboard", { resets: [setting, hiddenSetting].filter((s) => s.source === "stored").map((s) => ({ key: s.key, version: s.version })) }).then((r) => { toast.success("Back to the original order"); onSaved(r.view) }).catch((e: Error) => toast.error(e.message))}>Back to the original</Button>
        )}
      </div>
    </div>
  )
}

// ---- server-only -------------------------------------------------------------------------------------------------
function ServerTab({ view }: { view: ShopSettingsView }) {
  return (
    <div className="flex flex-col gap-y-2">
      <Hint>These stay on the server on purpose: whoever changes them could redirect customers' money or weaken the shop's protection. This page only shows whether each is set, never its value.</Hint>
      <div className="divide-y divide-ui-border-base rounded-md border border-ui-border-base">
        {view.server.map((s) => (
          <div key={s.name} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
            <div className="min-w-0 flex-1 basis-60"><Text size="small" weight="plus">{s.name}</Text><Hint>{s.why}</Hint></div>
            <Badge size="2xsmall" color={s.set ? "green" : "grey"}>Set on the server: {s.set ? "yes" : "no"}</Badge>
          </div>
        ))}
      </div>
    </div>
  )
}

// ---- page ---------------------------------------------------------------------------------------------------------
const ShopSettingsPage = () => {
  const qc = useQueryClient()
  const query = useQuery({ queryKey: ["shop-settings"], queryFn: getShopSettings })
  const [tab, setTab] = useState<TabId>("business")
  const onSaved = (v: ShopSettingsView) => qc.setQueryData(["shop-settings"], v)
  const view = query.data
  const can = true // the server decides: every route needs the owner permission
  return (
    <div className="flex flex-col gap-y-3">
      <Toaster />
      <Container className="flex flex-col gap-y-1 px-6 py-4">
        <Heading>Shop settings</Heading>
        <Text size="small" className="text-ui-fg-subtle">Everything you may want to change without a new release. {TIMING_NOTE} Changes are recorded in Activity.</Text>
      </Container>
      {query.isError && <Alert variant="error">{(query.error as Error).message} {!isRefusal(query.error) && <Button size="small" variant="secondary" onClick={() => query.refetch()}>Try again</Button>}</Alert>}
      {view && (
        <>
          {(view.readiness.missing.length > 0 || view.readiness.marketing_blockers.length > 0) && (
            <Alert variant="warning">
              Still missing: {view.readiness.missing.join(", ") || "nothing in business details"}.
              {view.readiness.marketing_blockers.length > 0 && <> Marketing email is held back until: {view.readiness.marketing_blockers.join("; ")}.</>}
              {view.readiness.production === false && (view.readiness.marketing_needs?.length ?? 0) > 0 && (
                <> Marketing email is only held back on the live shop, where it needs {view.readiness.marketing_needs!.join(" and ")}.</>
              )}
            </Alert>
          )}
          {!view.readiness.sends_real_email && (
            <Alert variant="info">Email service: {view.readiness.provider}. No real email goes out until a mail service is set on the server.</Alert>
          )}
          <div role="tablist" aria-label="Settings groups" className="flex flex-wrap gap-2">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`min-h-8 rounded-md border px-3 text-sm font-medium focus-visible:shadow-borders-focus ${
                  tab === t.id ? "border-ui-fg-base bg-ui-bg-base-pressed text-ui-fg-base" : "border-ui-border-base bg-ui-bg-base text-ui-fg-subtle hover:bg-ui-bg-base-hover"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <Container className="px-6 py-4" role="tabpanel">
            {(() => {
              if (tab === "server") return <ServerTab view={view} />
              const group = view.groups.find((g) => g.id === tab) as GroupView
              return (
                <div className="flex flex-col gap-y-2">
                  <div><Heading level="h2">{group.title}</Heading><Hint>{group.blurb}</Hint></div>
                  {tab === "emails" ? (
                    <EmailsTab view={view} can={can} onSaved={onSaved} group={group} />
                  ) : tab === "dashboard" ? (
                    <DashboardTab view={view} group={group} can={can} onSaved={onSaved} />
                  ) : (
                    <GroupForm group={group} can={can} onSaved={onSaved} />
                  )}
                </div>
              )
            })()}
          </Container>
        </>
      )}
    </div>
  )
}

export const config = defineRouteConfig({})

export default ShopSettingsPage
