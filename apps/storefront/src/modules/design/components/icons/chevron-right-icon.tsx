import { base, type IconProps } from "./base"

export const ChevronRightIcon = ({ size, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="m9.5 6 6 6-6 6" />
  </svg>
)
