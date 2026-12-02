import type { ReactNode } from "react";

export interface AlertBannerProps {
  readonly children: ReactNode;
  readonly className?: string;
}

export function AlertBanner({ children, className = "" }: AlertBannerProps) {
  return (
    <div className={`workbench-alert ${className}`.trim()} role="alert">
      {children}
    </div>
  );
}
