import { base, type IconProps } from "./base"

export const ArrowRightIcon = ({ size, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="M5 12h14m-5-5 5 5-5 5" />
  </svg>
)
