import { ExternalLink, Monitor, Moon, Settings, Sun } from "lucide-react";
import { useState } from "react";
import { app_info, type AppLink } from "../../shared/app_info";
import { AlertBanner } from "../components/AlertBanner";
import { Button } from "../components/Button";
import { PageHeader } from "../components/PageHeader";
import { Panel } from "../components/Panel";
import { WorkbenchIcon } from "../components/WorkbenchIcon";
import type { TauriDesktopClient } from "../desktop_client";
import type { WorkbenchTheme } from "../theme";

const links: Array<{ id: AppLink; label: string }> = [
  { id: "project", label: "项目主页" },
  { id: "issues", label: "问题反馈" },
  { id: "license", label: "开源许可证" },
  { id: "notices", label: "第三方声明" },
];

export function TauriSettingsPage({
  client,
  theme,
  on_theme,
  theme_error,
}: {
  client: Pick<TauriDesktopClient, "openAppLink">;
  theme: WorkbenchTheme;
  on_theme: (theme: WorkbenchTheme) => void;
  theme_error: string | null;
}) {
  const [link_error, set_link_error] = useState<string | null>(null);
  const open_link = async (link: AppLink) => {
    set_link_error(null);
    try {
      await client.openAppLink(link);
    } catch {
      set_link_error("无法打开链接，请检查默认浏览器后重试。");
    }
  };

  return (
    <section
      className="renderer-placeholder settings-page"
      aria-labelledby="settings-title"
    >
      <PageHeader
        icon={Settings}
        eyebrow="PREFERENCES"
        title="设置"
        title_id="settings-title"
      />
      <div className="settings-body">
        <Panel
          className="settings-panel"
          aria-labelledby="appearance-title"
          kicker="APPEARANCE"
          title="外观"
          title_id="appearance-title"
        >
          <div className="settings-appearance">
            <div>
              <h3 className="settings-label">工作台主题</h3>
            </div>
            <fieldset className="settings-theme-options">
              <legend className="sr-only">工作台主题</legend>
              {(
                [
                  { value: "light", label: "浅色", icon: Sun },
                  { value: "dark", label: "深色", icon: Moon },
                  { value: "system", label: "跟随系统", icon: Monitor },
                ] as const
              ).map(({ value, label, icon: Icon }) => (
                <label key={value} className="settings-theme-option">
                  <input
                    type="radio"
                    name="workbench-theme"
                    value={value}
                    checked={theme === value}
                    onChange={() => on_theme(value)}
                  />
                  <WorkbenchIcon icon={Icon} aria-hidden="true" size={15} />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
          </div>
          <p className="settings-description settings-theme-note">
            主题仅用于工作台。结果图表与导出素材始终使用深色。
          </p>
          {theme_error && <AlertBanner>{theme_error}</AlertBanner>}
        </Panel>
        <Panel
          className="settings-panel"
          aria-labelledby="software-title"
          kicker="APPLICATION"
          title="软件信息"
          title_id="software-title"
        >
          <h3 className="settings-app-name">{app_info.name}</h3>
          <p className="settings-description">
            可配置的 Monte Carlo
            抽卡模拟与结果分析工具，用于分析物品数量分布、分位数与终止原因。
          </p>
          <dl className="settings-metadata">
            <div>
              <dt>版本</dt>
              <dd data-testid="app-version">{app_info.version}</dd>
            </div>
            <div>
              <dt>许可证</dt>
              <dd>{app_info.license}</dd>
            </div>
          </dl>
          <div className="settings-links" role="group" aria-label="项目链接">
            {links.map(({ id, label }) => (
              <Button
                key={id}
                variant="secondary"
                size="compact"
                onClick={() => void open_link(id)}
              >
                {label}
                <WorkbenchIcon
                  icon={ExternalLink}
                  aria-hidden="true"
                  size={13}
                />
              </Button>
            ))}
          </div>
          {link_error && <AlertBanner>{link_error}</AlertBanner>}
        </Panel>
      </div>
    </section>
  );
}
