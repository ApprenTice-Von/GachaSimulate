import type { LucideIcon, LucideProps } from "lucide-react";

type WorkbenchIconProps = Omit<LucideProps, "size"> & {
  icon: LucideIcon;
  size: number;
};

export function WorkbenchIcon({
  icon: Icon,
  size,
  strokeWidth = 1.75,
  strokeLinecap = "square",
  strokeLinejoin = "miter",
  style,
  ...props
}: WorkbenchIconProps) {
  const length = `${size}px`;
  return (
    <Icon
      {...props}
      strokeWidth={strokeWidth}
      strokeLinecap={strokeLinecap}
      strokeLinejoin={strokeLinejoin}
      style={{ ...style, width: length, height: length }}
    />
  );
}
