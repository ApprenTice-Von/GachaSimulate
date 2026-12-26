# 配置仓库协议

> 版本号：v1

配置仓库协议定义 repository index、配置 manifest 和下载包的文件集合。纯协议校验（`read_repository_index`、`read_repository_manifest`、`validate_config_package`）由 `gachasimulate-config` 提供，默认不执行网络请求、ZIP 解压或文件系统操作（启用可选 `zip` 特性时额外提供内存 ZIP 解包与快照提取 `extract_package_zip`、`load_package_zip_snapshot`）；`gachasimulate-config-store` 负责 HTTPS 下载、内存 ZIP 校验后暂存安装、跨进程根目录锁（`.store.lock`）与有界本地目录扫描。

模拟 YAML 的结构与语义仍由 `gachasimulate-config` 编译器定义，见 [YAML 配置语法](YAML_CONFIG_SYNTAX.md)。仓库协议只在其上增加分发所需的命名、大小、完整性和跨平台安全约束。

## 协议组成

```text
repository index
  -> download_url 指向的 ZIP
    -> manifest.yaml
    -> config.yaml
    -> manifest 声明的 termination YAML
```

## Repository index

index 是 JSON 对象：

```json
{
  "format_version": 1,
  "configs": [
    {
      "id": "example",
      "name": "示例配置",
      "description": "说明",
      "download_url": "packages/example.zip",
      "sha256": "...64 个小写十六进制字符..."
    }
  ]
}
```

根对象和 entry 通过 `serde_json` 直接反序列化并严格拒绝未知字段（`read_repository_index`）。index 的 UTF-8 文本不超过 1 MiB，最多包含 1,024 个 entry。

每个 entry 遵循以下约束：

- `id` 是最多 64 UTF-8 bytes 的安全小写配置 ID，匹配 `[a-z0-9][a-z0-9_-]*`，且不能是 Windows 保留设备名；
- `id` 唯一，`configs` 按 ID 的 ASCII 顺序排列，以产生可复现 diff 并便于 CI 执行确定性检查；
- `name` 是非空字符串，不超过 256 UTF-8 bytes；
- `description` 不超过 8 KiB UTF-8 bytes；
- `download_url` 是不带 query、fragment 或百分号编码（禁止包含 `%`）的安全相对 URL 路径，不能包含首尾空格、绝对路径、其他源/scheme、反斜杠、空路径段、`.`、`..` 或 ASCII 控制字符（不再做多层 `%25` 解码）；该限制保证配置包位于 index 所在源；
- `sha256` 是 64 个小写十六进制字符。

## Repository manifest

`manifest.yaml` 先按 Config Compiler 的 manifest 语法解析，再施加仓库约束：

- `id` 使用与 index entry 相同的安全小写配置 ID；
- `name` 非空且不超过 256 UTF-8 bytes；
- `description` 不超过 8 KiB UTF-8 bytes；
- `terminations` 最多包含 62 项；
- termination `file` 是不超过 255 UTF-8 bytes 的安全小写 `.yaml` 文件名，不包含目录且不能是 Windows 保留设备名；
- termination `file` 唯一；
- termination `name` 非空且不超过 128 UTF-8 bytes。

Compiler 允许的可选 `metadata` 保持原样；仓库协议不解释其内部结构。

## 配置包文件集合

安装端将 ZIP 解压后的平面文件清单交给 `validate_config_package`。协议只允许：

```text
manifest.yaml
config.yaml
<manifest.terminations 中声明的每个 file>
```

所有必需文件都必须存在，且不能包含额外、嵌套、重复或大小写折叠后冲突的文件。安装目录 ID 必须等于 `manifest.id`。

配置包最多包含 64 个文件，每个解压后文件的 `size` 不超过 1 MiB。由于文件数和单文件大小已共同保证传给 validator 的解压后文件内容总量不超过 64 MiB，协议不再设置重复的总大小限制；ZIP 压缩包本身及解压过程的资源限制属于安装流程。

## 职责边界

协议校验层只校验传入的文本和文件清单：

- 相对地址解析、HTTP redirect、最终响应来源、网络访问和 SHA-256 比对属于安装流程；协议校验只约束 index 中的 `download_url` 文本；
- ZIP 条目读取、解压和落盘安全属于安装流程（`gachasimulate-config` 启用可选 `zip` 特性时提供纯内存解包入口 `extract_package_zip`、`load_package_zip_snapshot`）；
- `config.yaml` 与 termination 的模拟语义，以及 index、manifest 和文件集合的纯协议校验（`read_repository_index`、`read_repository_manifest`、`validate_config_package`）属于 `gachasimulate-config`；
- HTTPS 下载、内存 ZIP 校验后暂存切换安装、`.store.lock` 根目录锁与有界本地目录扫描属于 `gachasimulate-config-store`：
  - 下载层强制 HTTPS、全局 30 秒超时与最多 5 次重定向（包下载要求同源），遇到 HTTP 429 或其他非 2xx 响应直接报错由用户重试，不执行自动休眠重试；
  - 安装/更新先在内存中解压 ZIP 并完整通过 `validate_config_package` 与 `validate_config_files` 校验，再写入 `.staging/` 暂存目录、原子切换替换 `installed/<id>` 并原子写入 `installed-meta/<id>.json`（不维护 WAL 事务日志或备份回滚状态机；启动时清理残留 `.staging/`）；
  - 保留 `<configs_dir>/.store.lock` 跨进程排他锁（`try_lock()`），本地目录扫描与读取采用有界普通目录读取（最多 64 个文件、单文件 ≤ 1 MiB），不再执行祖先目录句柄锁定或重解析点拒绝检查。

## 修改检查

修改本协议时同步检查：

- `crates/gachasimulate-config` 的 manifest 语法、纯协议校验（`read_repository_index`、`read_repository_manifest`、`validate_config_package`）与行为测试；
- `crates/gachasimulate-config-store` 的 HTTPS 下载、内存 ZIP 校验与暂存切换安装、`.store.lock` 与有界本地扫描测试；
- Tauri 桌面配置仓库命令与工作台行为测试；
- index 与配置仓库 CI 的生成和确定性检查；
- `format_version`、兼容策略以及正式配置仓库是否需要同步迁移。
