import type { ComponentProps, ReactNode } from "react";

export interface PanelProps extends ComponentProps<"section"> {
  readonly kicker: string;
  readonly title: string;
  readonly title_id?: string;
  readonly header_extra?: ReactNode;
  readonly children: ReactNode;
}

export function Panel({
  kicker,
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
        <div>
          <p className="panel-kicker">{kicker}</p>
          <h2 className="panel-title" id={title_id}>
            {title}
          </h2>
        </div>
        {header_extra}
      </header>
      {children}
    </section>
  );
}
