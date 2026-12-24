import { base, type IconProps } from "./base"

export const ChevronDownIcon = ({ size, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="m6 9.5 6 6 6-6" />
  </svg>
)
