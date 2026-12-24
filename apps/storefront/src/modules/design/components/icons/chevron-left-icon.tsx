import { base, type IconProps } from "./base"

export const ChevronLeftIcon = ({ size, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="m14.5 6-6 6 6 6" />
  </svg>
)
