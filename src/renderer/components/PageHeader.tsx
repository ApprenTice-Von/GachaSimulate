import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { WorkbenchIcon } from "./WorkbenchIcon";

export interface PageHeaderProps {
  readonly icon: LucideIcon;
  readonly icon_size?: number;
  readonly eyebrow?: string;
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly title_id?: string;
  readonly actions?: ReactNode;
  readonly className?: string;
}

export function PageHeader({
  icon,
  icon_size = 18,
  title,
  subtitle,
  title_id,
  actions,
  className = "",
}: PageHeaderProps) {
  const classes = [
    "page-heading",
    actions ? "page-heading--with-action" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <header className={classes}>
      <div className="page-heading-lead">
        <span className="page-heading-icon" aria-hidden="true">
          <WorkbenchIcon icon={icon} size={icon_size} />
        </span>
        <h1 className="page-title" id={title_id}>
          {title}
        </h1>
        {subtitle && <div className="page-subtitle">{subtitle}</div>}
      </div>
      {actions && <div className="page-heading-actions">{actions}</div>}
    </header>
  );
}
