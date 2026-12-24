import { Plus, XMark } from "@medusajs/icons"
import { Badge, Button, IconButton, Input, Select, Text } from "@medusajs/ui"
import { useState, type DragEvent } from "react"
import type { GoodPhoto } from "./api"

export type BoardGroup = { key: string; label: string; photo_ids: string[]; reasons: string[] }

type Props = {
  photos: GoodPhoto[]
  groups: BoardGroup[]
  maxPerProduct: number
  onChange: (groups: BoardGroup[]) => void
}

// Bulk upload: photos sorted into products. Drag a photo onto another group
// (or use its "Move to" menu, which also works from the keyboard), rename a
// group, start a new one, or remove a photo.
export const GroupBoard = ({ photos, groups, maxPerProduct, onChange }: Props) => {
  const [dragging, setDragging] = useState<string | null>(null)
  const byId = new Map(photos.map((p) => [p.photo_id, p]))

  const move = (photoId: string, toKey: string) => {
    const next = groups.map((g) => ({ ...g, photo_ids: g.photo_ids.filter((id) => id !== photoId) }))
    const target = next.find((g) => g.key === toKey)
    if (target) target.photo_ids.push(photoId)
    onChange(next.filter((g) => g.photo_ids.length > 0 || g.key === toKey))
  }
  const remove = (photoId: string) =>
    onChange(groups.map((g) => ({ ...g, photo_ids: g.photo_ids.filter((id) => id !== photoId) })).filter((g) => g.photo_ids.length))
  const addGroup = () => {
    const key = `new-${Date.now().toString(36)}`
    onChange([...groups, { key, label: `Product ${groups.length + 1}`, photo_ids: [], reasons: [] }])
  }

  return (
    <div className="flex flex-col gap-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((group, gi) => {
          const tooMany = group.photo_ids.length > maxPerProduct
          return (
            <div
              key={group.key}
              className={`flex flex-col gap-y-3 rounded-lg border p-3 ${dragging ? "border-dashed" : ""}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e: DragEvent<HTMLDivElement>) => {
                e.preventDefault()
                const id = e.dataTransfer.getData("text/plain")
                if (id) move(id, group.key)
                setDragging(null)
              }}
              aria-label={`Product group ${gi + 1}: ${group.label}`}
              role="group"
            >
              <div className="flex items-center gap-x-2">
                <Input
                  size="small"
                  aria-label={`Name of group ${gi + 1}`}
                  value={group.label}
                  onChange={(e) => onChange(groups.map((g) => (g.key === group.key ? { ...g, label: e.target.value } : g)))}
                />
                <Badge size="2xsmall" color={tooMany ? "red" : "grey"}>
                  {group.photo_ids.length} photo{group.photo_ids.length === 1 ? "" : "s"}
                </Badge>
              </div>
              {group.reasons.length > 0 && (
                <Text size="xsmall" className="text-ui-fg-subtle">
                  Grouped by: {group.reasons.join(", ")}
                </Text>
              )}
              {tooMany && (
                <Text size="xsmall" className="text-ui-fg-error">
                  At most {maxPerProduct} photos per product; move some to another group.
                </Text>
              )}
              <div className="grid grid-cols-2 gap-2">
                {group.photo_ids.map((id) => {
                  const photo = byId.get(id)
                  if (!photo) return null
                  return (
                    <div
                      key={id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", id)
                        setDragging(id)
                      }}
                      onDragEnd={() => setDragging(null)}
                      className="flex cursor-grab flex-col gap-y-1 rounded border p-1"
                    >
                      {photo.url ? (
                        <img src={photo.url} alt={photo.file_name} className="bg-ui-bg-subtle h-24 w-full rounded object-contain" />
                      ) : null}
                      <Text size="xsmall" className="truncate" title={photo.file_name}>
                        {photo.file_name}
                      </Text>
                      <div className="flex items-center gap-x-1">
                        <Select value={group.key} onValueChange={(to) => move(id, to)}>
                          <Select.Trigger aria-label={`Move ${photo.file_name} to`} className="h-7 min-w-0 flex-1 text-xs">
                            <Select.Value />
                          </Select.Trigger>
                          <Select.Content>
                            {groups.map((g, i) => (
                              <Select.Item key={g.key} value={g.key}>
                                {i + 1}. {g.label || "Untitled"}
                              </Select.Item>
                            ))}
                          </Select.Content>
                        </Select>
                        <IconButton size="2xsmall" variant="transparent" aria-label={`Remove ${photo.file_name}`} onClick={() => remove(id)}>
                          <XMark />
                        </IconButton>
                      </div>
                    </div>
                  )
                })}
                {!group.photo_ids.length && (
                  <Text size="xsmall" className="text-ui-fg-muted col-span-2 py-6 text-center">
                    Drop photos here
                  </Text>
                )}
              </div>
            </div>
          )
        })}
      </div>
      <div>
        <Button size="small" variant="secondary" onClick={addGroup}>
          <Plus /> New product group
        </Button>
      </div>
    </div>
  )
}
