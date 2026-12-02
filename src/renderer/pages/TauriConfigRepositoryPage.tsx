import { FolderOpen, RefreshCw, Search, Store } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AlertBanner } from "../components/AlertBanner";
import { Button } from "../components/Button";
import { PageHeader } from "../components/PageHeader";
import { WorkbenchIcon } from "../components/WorkbenchIcon";
import type {
  ConfigRepositoryState,
  RepositoryConfig,
  RepositoryConfigStatus,
} from "../../shared/tauri_desktop_contract";
import { toDesktopError, type TauriDesktopClient } from "../desktop_client";

const repository_status: Record<
  RepositoryConfigStatus,
  { label: string; action: string | null; cssStatus: string }
> = {
  available: { label: "可安装", action: "安装", cssStatus: "available" },
  installed: { label: "已安装", action: null, cssStatus: "installed" },
  updateAvailable: {
    label: "可更新",
    action: "更新",
    cssStatus: "update_available",
  },
  removed: { label: "已从源移除", action: null, cssStatus: "removed" },
};

const repository_sources = [
  { id: "official", label: "官方仓库" },
  { id: "local", label: "本地目录" },
] as const;
type RepositorySource = (typeof repository_sources)[number]["id"];
type OfficialFilter = "all" | "installed" | "updateAvailable" | "available";
type OfficialRefreshStatus =
  | "loading"
  | "refreshing"
  | "refreshed"
  | "offline"
  | "working"
  | "completed"
  | "error";

export function TauriConfigRepositoryPage({
  client,
}: {
  client: Pick<
    TauriDesktopClient,
    | "getConfigRepositoryState"
    | "refreshConfigRepository"
    | "installConfig"
    | "updateConfig"
    | "uninstallConfig"
    | "selectLocalConfigDirectory"
  >;
}) {
  const [source, set_source] = useState<RepositorySource>("official");
  const [official_filter, set_official_filter] =
    useState<OfficialFilter>("all");
  const [official_query, set_official_query] = useState("");
  const [local_query, set_local_query] = useState("");
  const [state, set_state] = useState<ConfigRepositoryState | null>(null);
  const [busy_id, set_busy_id] = useState<string | null>(null);
  const [official_message, set_official_message] =
    useState("正在读取配置状态…");
  const [official_status, set_official_status] =
    useState<OfficialRefreshStatus>("loading");
  const [local_message, set_local_message] = useState("");
  const [official_error, set_official_error] = useState<string | null>(null);
  const [local_error, set_local_error] = useState<string | null>(null);
  const official_version = useRef(0);
  const local_version = useRef(0);

  const apply_source_state = (
    target: RepositorySource,
    next: ConfigRepositoryState,
  ) => {
    set_state((previous) => {
      if (!previous) return next;
      if (target === "official") {
        return {
          ...previous,
          official: next.official,
          sourceError: next.sourceError,
        };
      }
      return {
        ...previous,
        localDirectory: next.localDirectory,
        localConfigs: next.localConfigs,
        localError: next.localError,
      };
    });
  };

  const run = async (
    target: RepositorySource,
    label: string,
    operation: () => Promise<ConfigRepositoryState>,
    id: string | null = null,
  ) => {
    const version_ref =
      target === "official" ? official_version : local_version;
    const version = ++version_ref.current;
    set_busy_id(id ?? label);
    const set_message =
      target === "official" ? set_official_message : set_local_message;
    const set_error =
      target === "official" ? set_official_error : set_local_error;
    set_error(null);
    set_message(
      label === "刷新"
        ? "正在刷新官方目录；若远端限流，最多等待 30 秒后重试一次，应用其他功能不受影响。"
        : `${label}中…`,
    );
    if (target === "official") {
      set_official_status(label === "刷新" ? "refreshing" : "working");
    }
    try {
      const next = await operation();
      if (version_ref.current === version) {
        apply_source_state(target, next);
        set_message(`${label}完成。`);
        if (target === "official") {
          set_official_status(
            label === "刷新"
              ? next.sourceError
                ? "offline"
                : "refreshed"
              : "completed",
          );
        }
      }
    } catch (reason) {
      if (version_ref.current === version) {
        set_error(toDesktopError(reason).message);
        set_message(`${label}失败，请按提示重试。`);
        if (target === "official") {
          set_official_status("error");
        }
      }
    } finally {
      if (version_ref.current === version) {
        set_busy_id(null);
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    const initial_official = official_version.current;
    const initial_local = local_version.current;
    void client
      .getConfigRepositoryState()
      .then((initial) => {
        if (cancelled) return null;
        if (official_version.current === initial_official) {
          apply_source_state("official", initial);
          set_official_message(
            "正在刷新官方目录；若远端限流，最多等待 30 秒后重试一次，应用其他功能不受影响。",
          );
          set_official_status("refreshing");
        }
        if (local_version.current === initial_local) {
          apply_source_state("local", initial);
        }
        if (official_version.current !== initial_official) return null;
        return client.refreshConfigRepository();
      })
      .then((refreshed) => {
        if (
          cancelled ||
          !refreshed ||
          official_version.current !== initial_official
        )
          return;
        apply_source_state("official", refreshed);
        set_official_message(
          refreshed.sourceError
            ? "官方目录离线；已安装和本地配置仍可使用。"
            : "官方目录已刷新。",
        );
        set_official_status(refreshed.sourceError ? "offline" : "refreshed");
      })
      .catch((reason: unknown) => {
        if (cancelled || official_version.current !== initial_official) return;
        set_official_error(toDesktopError(reason).message);
        set_official_message("配置状态读取失败。");
        set_official_status("error");
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  const action = (config: RepositoryConfig) => {
    if (config.status === "available") {
      return run(
        "official",
        "安装",
        () => client.installConfig(config.id),
        config.id,
      );
    }
    if (config.status === "updateAvailable") {
      return run(
        "official",
        "更新",
        () => client.updateConfig(config.id),
        config.id,
      );
    }
  };

  const official_configs = state?.official ?? [];
  const local_configs = state?.localConfigs ?? [];

  const repository_counts = {
    all: official_configs.length,
    installed: official_configs.filter(({ status }) => status !== "available")
      .length,
    update: official_configs.filter(
      ({ status }) => status === "updateAvailable",
    ).length,
    available: official_configs.filter(({ status }) => status === "available")
      .length,
  };

  const official_filter_options: Array<{
    id: OfficialFilter;
    label: string;
    count: number;
  }> = [
    { id: "all", label: "全部", count: repository_counts.all },
    { id: "installed", label: "已安装", count: repository_counts.installed },
    {
      id: "updateAvailable",
      label: "可更新",
      count: repository_counts.update,
    },
    { id: "available", label: "可安装", count: repository_counts.available },
  ];

  const normalized_official_query = official_query.trim().toLowerCase();
  const filtered_official = official_configs.filter((config) => {
    if (official_filter === "installed" && config.status === "available") {
      return false;
    }
    if (
      official_filter === "updateAvailable" &&
      config.status !== "updateAvailable"
    ) {
      return false;
    }
    if (official_filter === "available" && config.status !== "available") {
      return false;
    }
    if (!normalized_official_query) return true;
    return (
      config.name.toLowerCase().includes(normalized_official_query) ||
      config.id.toLowerCase().includes(normalized_official_query) ||
      config.description.toLowerCase().includes(normalized_official_query)
    );
  });

  const normalized_local_query = local_query.trim().toLowerCase();
  const filtered_local = local_configs.filter((config) => {
    if (!normalized_local_query) return true;
    return (
      config.name.toLowerCase().includes(normalized_local_query) ||
      config.id.toLowerCase().includes(normalized_local_query) ||
      config.description.toLowerCase().includes(normalized_local_query)
    );
  });

  return (
    <section
      className="renderer-placeholder repository-page"
      aria-labelledby="config-repository-title"
    >
      <PageHeader
        icon={Store}
        title="配置仓库"
        title_id="config-repository-title"
        actions={
          <div
            className="repository-source-switch"
            role="group"
            aria-label="配置来源"
          >
            {repository_sources.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`repository-source-tab${source === entry.id ? " is-active" : ""}`}
                aria-pressed={source === entry.id}
                onClick={() => set_source(entry.id)}
              >
                {entry.label}
              </button>
            ))}
          </div>
        }
      />

      <div className={`repository-toolbar repository-toolbar--${source}`}>
        {source === "official" ? (
          <>
            <div
              className="repository-filter-group"
              role="group"
              aria-label="筛选官方配置状态"
            >
              {official_filter_options.map((option) => {
                const active = official_filter === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`repository-filter-chip${active ? " is-active" : ""}`}
                    aria-pressed={active}
                    onClick={() => set_official_filter(option.id)}
                  >
                    <span>{option.label}</span>
                    <span className="repository-filter-count">
                      {option.count}
                    </span>
                  </button>
                );
              })}
            </div>
            <label className="repository-search">
              <WorkbenchIcon icon={Search} aria-hidden="true" size={14} />
              <span className="sr-only">搜索官方配置</span>
              <input
                autoComplete="off"
                placeholder="搜索配置名称或 ID"
                type="search"
                value={official_query}
                onChange={(event) => set_official_query(event.target.value)}
              />
            </label>
            <div
              className="repository-status"
              data-testid="repository-refresh-status"
              data-status={official_status}
              role="status"
              title={official_message}
            >
              {official_message}
            </div>
            <Button
              variant="secondary"
              size="compact"
              disabled={busy_id !== null}
              onClick={() =>
                void run("official", "刷新", () =>
                  client.refreshConfigRepository(true),
                )
              }
            >
              <WorkbenchIcon icon={RefreshCw} size={14} aria-hidden="true" />
              刷新官方目录
            </Button>
          </>
        ) : (
          <>
            <span className="repository-local-count">
              本地配置 <strong>{local_configs.length}</strong> 项
            </span>
            <p
              className="repository-directory"
              title={state?.localDirectory ?? undefined}
            >
              {state?.localDirectory ?? "尚未选择目录"}
            </p>
            <label className="repository-search">
              <WorkbenchIcon icon={Search} aria-hidden="true" size={14} />
              <span className="sr-only">搜索本地配置</span>
              <input
                autoComplete="off"
                placeholder="搜索配置名称或 ID"
                type="search"
                value={local_query}
                onChange={(event) => set_local_query(event.target.value)}
              />
            </label>
            {local_message && (
              <div
                className="repository-status repository-status--local"
                role="status"
                title={local_message}
              >
                {local_message}
              </div>
            )}
            <Button
              variant="secondary"
              size="compact"
              disabled={busy_id !== null}
              onClick={() =>
                void run("local", "选择目录", () =>
                  client.selectLocalConfigDirectory(),
                )
              }
            >
              <WorkbenchIcon icon={FolderOpen} size={14} aria-hidden="true" />
              选择本地目录
            </Button>
          </>
        )}
      </div>

      {source === "official" && (official_error || state?.sourceError) && (
        <AlertBanner>
          {official_error ?? `官方目录：${state?.sourceError}`}
        </AlertBanner>
      )}
      {source === "local" && local_error && (
        <AlertBanner>{local_error}</AlertBanner>
      )}

      {source === "official" ? (
        <section
          className="repository-source official-source"
          aria-label="官方目录"
        >
          <div className="repository-list workbench-scroll-region">
            {filtered_official.length > 0 ? (
              filtered_official.map((config) => {
                const status = repository_status[config.status];
                const is_update = config.status === "updateAvailable";
                return (
                  <article
                    className="repository-card"
                    data-testid="repository-card"
                    data-config-id={config.id}
                    data-status={status.cssStatus}
                    key={config.id}
                  >
                    <div className="repository-card-body">
                      <div className="repository-card-title">
                        <h3 title={config.name}>{config.name}</h3>
                        <span className="repository-card-badge">
                          {status.label}
                        </span>
                      </div>
                      <code data-testid="repository-card-id" title={config.id}>
                        {config.id}
                      </code>
                      <p title={config.description || undefined}>
                        {config.description || "暂无说明"}
                      </p>
                    </div>
                    <div className="repository-card-actions">
                      {config.status !== "available" && (
                        <Button
                          className="repository-action repository-action--uninstall"
                          data-testid="repository-uninstall-button"
                          data-action="uninstall"
                          variant="ghost"
                          size="compact"
                          type="button"
                          disabled={busy_id !== null}
                          onClick={() =>
                            void run(
                              "official",
                              "卸载",
                              () => client.uninstallConfig(config.id),
                              config.id,
                            )
                          }
                        >
                          卸载
                        </Button>
                      )}
                      {status.action && (
                        <Button
                          className={`repository-action${is_update ? "" : " repository-action--install"}`}
                          data-testid={
                            is_update
                              ? "repository-update-button"
                              : "repository-install-button"
                          }
                          data-action={is_update ? "update" : "install"}
                          variant={is_update ? "primary" : "secondary"}
                          size="compact"
                          type="button"
                          disabled={busy_id !== null}
                          onClick={() => void action(config)}
                        >
                          {busy_id === config.id
                            ? `${status.action}中…`
                            : status.action}
                        </Button>
                      )}
                    </div>
                  </article>
                );
              })
            ) : (
              <p className="repository-empty">
                {official_configs.length === 0
                  ? "刷新官方目录以查看可安装配置。"
                  : "没有符合当前筛选或搜索条件的配置。"}
              </p>
            )}
          </div>
        </section>
      ) : (
        <section
          className="repository-source local-source"
          aria-label="本地目录"
        >
          {state?.localError && <AlertBanner>{state.localError}</AlertBanner>}
          <div className="local-config-list workbench-scroll-region">
            {filtered_local.length > 0 ? (
              filtered_local.map((config) => (
                <article className="local-config-card" key={config.id}>
                  <div className="local-config-card-body">
                    <div className="local-config-card-title">
                      <strong title={config.name}>{config.name}</strong>
                      <span className="local-config-badge">本地</span>
                    </div>
                    <code title={config.id}>{config.id}</code>
                    <p title={config.description || undefined}>
                      {config.description || "本地自定义配置"}
                    </p>
                  </div>
                  <div className="local-config-card-meta">
                    {config.terminations.length} 个终止条件 ·{" "}
                    {config.items.length} 个物品
                  </div>
                </article>
              ))
            ) : (
              <p className="repository-empty">
                {!state?.localDirectory
                  ? "尚未选择本地目录，点击上方“选择本地目录”即可导入本地配置。"
                  : local_configs.length === 0
                    ? "目录中没有通过校验的配置。"
                    : "没有匹配当前搜索条件的本地配置。"}
              </p>
            )}
          </div>
        </section>
      )}
    </section>
  );
}
