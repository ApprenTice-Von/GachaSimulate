import type { ComponentProps, ReactNode } from "react";

export interface PanelProps extends ComponentProps<"section"> {
  readonly title: string;
  readonly title_id?: string;
  readonly header_extra?: ReactNode;
  readonly children: ReactNode;
}

export function Panel({
  title,
  title_id,
  header_extra,
  className = "",
  children,
  ...rest
}: PanelProps) {
  return (
    <section {...rest} className={`instrument-panel ${className}`.trim()}>
      <header className="panel-heading">
        <h2 className="panel-title" id={title_id}>
          {title}
        </h2>
        {header_extra}
      </header>
      {children}
    </section>
  );
}
