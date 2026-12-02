import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { WorkbenchIcon } from "./WorkbenchIcon";

export interface PageHeaderProps {
  readonly icon: LucideIcon;
  readonly icon_size?: number;
  readonly eyebrow?: string;
  readonly title: string;
  readonly title_id?: string;
  readonly actions?: ReactNode;
  readonly className?: string;
}

export function PageHeader({
  icon,
  icon_size = 18,
  eyebrow,
  title,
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
      <div className="renderer-placeholder-mark" aria-hidden="true">
        <WorkbenchIcon icon={icon} size={icon_size} />
      </div>
      {eyebrow ? (
        <div>
          <p className="renderer-eyebrow">{eyebrow}</p>
          <h1 className="page-title" id={title_id}>
            {title}
          </h1>
        </div>
      ) : (
        <h1 className="page-title page-title--standalone" id={title_id}>
          {title}
        </h1>
      )}
      {actions}
    </header>
  );
}
