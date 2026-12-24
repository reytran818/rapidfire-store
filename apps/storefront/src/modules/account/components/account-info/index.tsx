import { Badge, Button, clx } from "@modules/common/components/ui"
import { useEffect, useLayoutEffect, useRef } from "react"

import useToggleState from "@lib/hooks/use-toggle-state"
import { useFormStatus } from "react-dom"

type AccountInfoProps = {
  label: string
  currentInfo: string | React.ReactNode
  isSuccess?: boolean
  isError?: boolean
  errorMessage?: string
  clearState: () => void
  children?: React.ReactNode
  'data-testid'?: string
}

const AccountInfo = ({
  label,
  currentInfo,
  isSuccess,
  isError,
  clearState,
  errorMessage = "An error occurred, please try again",
  children,
  'data-testid': dataTestid
}: AccountInfoProps) => {
  const { state, open, close } = useToggleState()
  const fieldsRef = useRef<HTMLDivElement>(null)

  const { pending } = useFormStatus()

  const handleToggle = () => {
    clearState()
    if (state) {
      // Keep Cancel a reset button until its native form reset has run.
      setTimeout(close, 100)
    } else {
      open()
    }
  }

  useLayoutEffect(() => {
    if (!state) return

    fieldsRef.current?.querySelector<HTMLElement>(
      ":is(input:not([type=hidden], [readonly]), select, textarea:not([readonly])):not(:disabled)"
    )?.focus()
  }, [state])

  useEffect(() => {
    if (isSuccess) {
      close()
    }
  }, [isSuccess, close])

  return (
    <div className={clx("original-account-info rf-profile-editor text-note", { "rf-profile-editor-open": state })} data-testid={dataTestid}>
      <div className="rf-profile-value">
        <h2 className="text-body font-semibold">{label}</h2>
        <div className="min-w-0">
          {typeof currentInfo === "string" ? (
            <span className="font-semibold" data-testid="current-info">{currentInfo}</span>
          ) : (
            currentInfo
          )}
        </div>
      </div>
      <div
        className={clx(
          "transition-opacity duration-base ease-standard motion-reduce:transition-none overflow-hidden",
          {
            "max-h-[1000px] opacity-100": isSuccess,
            "max-h-0 opacity-0 invisible": !isSuccess,
          }
        )}
        data-testid="success-message"
      >
        <Badge className="p-2 my-4" color="green">
          <span>{label} updated successfully</span>
        </Badge>
      </div>

      <div
        className={clx(
          "transition-opacity duration-base ease-standard motion-reduce:transition-none overflow-hidden",
          {
            "max-h-[1000px] opacity-100": isError,
            "max-h-0 opacity-0 invisible": !isError,
          }
        )}
        data-testid="error-message"
      >
        <div role="alert">
          {isError && (
            <Badge className="p-2 my-4" color="red">
              <span>{errorMessage}</span>
            </Badge>
          )}
        </div>
      </div>

      <div
        className={clx(
          "transition-opacity duration-base ease-standard motion-reduce:transition-none overflow-visible",
          {
            "max-h-[1000px] opacity-100": state,
            "max-h-0 opacity-0 invisible": !state,
          }
        )}
      >
        <div ref={fieldsRef} className="min-w-0 pt-4">{children}</div>
      </div>

      <div className="rf-profile-actions flex flex-wrap gap-3">
        <Button
          variant="secondary"
          className="min-h-11"
          onClick={handleToggle}
          type={state ? "reset" : "button"}
          data-testid="edit-button"
          data-active={state}
          aria-label={state ? `Cancel editing ${label}` : `Edit ${label}`}
        >
          {state ? "Cancel" : "Edit"}
        </Button>
        <Button
          isLoading={pending}
          className={clx("min-h-11", { "!hidden": !state })}
          type="submit"
          data-testid="save-button"
          aria-label={`Save changes to ${label}`}
        >
          Save changes
        </Button>
      </div>
    </div>
  )
}

export default AccountInfo
