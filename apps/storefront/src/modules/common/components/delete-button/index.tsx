import { useRequestGeneration } from "@lib/hooks/use-request-generation"
import { deleteLineItem } from "@lib/bag/actions"
import { Spinner, Trash } from "@medusajs/icons"
import { clx } from "@modules/common/components/ui"
import { useEffect, useState } from "react"

const DeleteButton = ({
  id,
  children,
  className,
  label = "Remove item",
  "data-testid": testId,
}: {
  id: string
  children?: React.ReactNode
  className?: string
  /** Accessible name (the button shows only an icon unless it has children). */
  label?: string
  "data-testid"?: string
}) => {
  const [isDeleting, setIsDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const requests = useRequestGeneration([id])
  useEffect(() => { setIsDeleting(false) }, [id])
  const handleDelete = async (id: string) => {
    const current = requests.begin()
    setIsDeleting(true)
    setError(null)
    try {
      const result = await deleteLineItem(id)
      if (!current()) return
      if (!result.ok) setError(result.message)
    } catch {
      if (!current()) return
      setError("We could not remove that item. Please try again.")
    } finally {
      if (current()) setIsDeleting(false)
    }
  }

  return (
    <div
      className={clx(
        "flex items-center justify-between text-small-regular",
        className
      )}
    >
      <button
        className="flex min-h-11 min-w-11 items-center justify-center gap-x-1 rounded-btn text-ui-fg-subtle hover:text-ui-fg-base cursor-pointer"
        onClick={() => handleDelete(id)}
        disabled={isDeleting}
        aria-label={label}
        data-testid={testId}
      >
        {isDeleting ? <Spinner className="animate-spin" /> : <Trash />}
        <span>{children}</span>
      </button>
      <span role="alert" className="text-danger text-small-regular">{error}</span>
    </div>
  )
}

export default DeleteButton
