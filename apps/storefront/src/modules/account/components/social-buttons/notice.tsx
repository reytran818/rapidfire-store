type Props = {
  tone: "error" | "info"
  children: React.ReactNode
  "data-testid"?: string
}

/** A message above the sign-in form: social errors (alert) and the "sign in to link" prompt (status). */
export default function SocialNotice({ tone, children, "data-testid": testId }: Props) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={
        tone === "error"
          ? "w-full mb-6 text-small-regular text-danger bg-panel border border-hairline-strong rounded-panel p-4"
          : "w-full mb-6 text-small-regular text-fg bg-panel border border-hairline rounded-panel p-4"
      }
      data-testid={testId}
    >
      {children}
    </div>
  )
}
