import { Text } from "@medusajs/ui"
import { useRef, useState, type DragEvent } from "react"
import { COA_ACCEPT } from "./coa-api"

type Props = {
  multiple?: boolean
  disabled?: boolean
  title: string
  hint: string
  onFiles: (files: File[]) => void
}

// Drag-and-drop target for certificate files (PDF or image). Keyboard: focus
// it and press Enter or Space to open the file picker.
export const CoaDropzone = ({ multiple = false, disabled = false, title, hint, onFiles }: Props) => {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  const take = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? [])
    if (files.length && !disabled) {
      onFiles(multiple ? files : files.slice(0, 1))
    }
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    take(event.dataTransfer.files)
  }

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label={`${title}. ${hint}`}
      className={`flex flex-col items-center gap-y-2 rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors ${
        disabled
          ? "border-ui-border-base bg-ui-bg-disabled cursor-not-allowed"
          : dragging
            ? "border-ui-border-interactive bg-ui-bg-highlight cursor-pointer"
            : "border-ui-border-strong bg-ui-bg-subtle cursor-pointer"
      }`}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if (!disabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault()
          inputRef.current?.click()
        }
      }}
      onDragOver={(e) => {
        e.preventDefault()
        if (!disabled) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <Text weight="plus">{title}</Text>
      <Text size="small" className="text-ui-fg-subtle">
        {hint}
      </Text>
      <input
        ref={inputRef}
        type="file"
        accept={COA_ACCEPT}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        data-testid="coa-upload-input"
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ""
        }}
      />
    </div>
  )
}
