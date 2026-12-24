import { base, type IconProps } from "./base"

export const FlameIcon = ({ size, ...p }: IconProps) => (
  <svg {...base(size)} fill="currentColor" stroke="none" {...p}>
    <path d="M12 2c.5 3.2-1 4.8-2.4 6.4C8.3 9.9 7 11.4 7 14a5 5 0 0 0 10 0c0-2-.9-3.4-1.8-4.5-.2 1.1-.8 1.9-1.7 2.2C14 8.6 13.3 5.4 12 2Z" />
  </svg>
)
