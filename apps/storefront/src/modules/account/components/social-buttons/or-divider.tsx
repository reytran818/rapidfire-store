/** "or" between the social buttons and the email form. */
export default function OrDivider() {
  return (
    <div className="flex items-center gap-x-3 w-full my-6" aria-hidden="true">
      <span className="h-px flex-1 bg-hairline" />
      <span className="text-small-regular text-ui-fg-subtle uppercase">or</span>
      <span className="h-px flex-1 bg-hairline" />
    </div>
  )
}
