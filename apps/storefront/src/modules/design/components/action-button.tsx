import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { ComponentPropsWithRef, ReactNode } from "react"
import { actionButtonClasses, type Size, type Variant } from "./action-button-classes"

export { actionButtonClasses }

type CommonProps = {
  variant?: Variant
  size?: Size
  fullWidth?: boolean
  className?: string
  children?: ReactNode
  leading?: ReactNode
  trailing?: ReactNode
}

type ButtonProps = CommonProps &
  Omit<ComponentPropsWithRef<"button">, "className" | "children"> & {
    href?: undefined
    external?: undefined
    isLoading?: boolean
  }

type LinkProps = CommonProps & {
  /** Storefront path; the country code is added automatically. */
  href: string
  /** Treat href as an absolute external URL. */
  external?: boolean
  onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void
  "data-testid"?: string
}

/**
 * The shared call to action. Renders a storefront link when `href` is given,
 * otherwise a real <button>.
 */
export default function ActionButton(props: ButtonProps | LinkProps) {
  const { variant, size, fullWidth, className, children, leading, trailing } =
    props
  const classes = actionButtonClasses({ variant, size, fullWidth, className })

  if (props.href !== undefined) {
    const { href, external, onClick } = props
    const inner = (
      <>
        {leading}
        {children}
        {trailing}
      </>
    )
    if (external) {
      return (
        <a
          href={href}
          className={classes}
          rel="noopener noreferrer"
          data-testid={props["data-testid"]}
        >
          {inner}
        </a>
      )
    }
    return (
      <LocalizedClientLink
        href={href}
        className={classes}
        onClick={onClick}
        data-testid={props["data-testid"]}
      >
        {inner}
      </LocalizedClientLink>
    )
  }

  const {
    // strip our own props so they are not spread onto the DOM node
    variant: _v,
    size: _s,
    fullWidth: _f,
    className: _c,
    children: _ch,
    leading: _l,
    trailing: _t,
    isLoading,
    disabled,
    type = "button",
    ...rest
  } = props as ButtonProps

  return (
    <button
      type={type}
      disabled={disabled || isLoading}
      aria-busy={isLoading || undefined}
      className={classes}
      {...rest}
    >
      {isLoading ? (
        <span
          aria-hidden
          className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      ) : (
        leading
      )}
      {children}
      {!isLoading && trailing}
    </button>
  )
}
