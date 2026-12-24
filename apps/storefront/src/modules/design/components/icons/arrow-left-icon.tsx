import { base, type IconProps } from "./base"

export const ArrowLeftIcon = ({ size, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="M19 12H5m5-5-5 5 5 5" />
  </svg>
)
