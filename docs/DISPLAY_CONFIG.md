# DisplayConfig

DisplayConfig v2 是 GSR 对应的独立展示配置，以 `<stem>.visualize.json` sidecar 保存。它与 [Analysis](ANALYSIS.md) 共同构成桌面端结果展示和素材导出的唯一输入契约。

## 结构与字段职责

对象必须满足 [`display_config.schema.json`](schemas/display_config.schema.json)。所有字段均必填，不允许未知字段：

```json
{
  "display_version": 2,
  "title": "模拟结果分布",
  "target": "获得目标物品",
  "result_item_name": "抽数",
  "note": "示例说明",
  "subtitle": "",
  "result_item_unit": "抽"
}
```

| 字段 | 约束与用途 |
| --- | --- |
| `display_version` | 固定为整数 `2` |
| `title` | 字符串，画面主标题 |
| `target` | 字符串，目标说明；不修改模拟目标或规则 |
| `result_item_name` | 非空字符串，控制结果物品的展示名称，不修改 item ID |
| `note` | 字符串，画面说明 |
| `subtitle` | 字符串，主标题下的副标题；空字符串表示不展示副标题 |
| `result_item_unit` | 字符串，累计结果和统计指标展示值的单位；空字符串表示不追加单位 |

除 `result_item_name` 外，字符串字段允许为空。CDF 坐标轴标题与刻度保持无单位，具体展示原则见 [Visualization Design](VISUALIZATION_DESIGN.md#数据表达与文案)。

## 数据来源与保存

`result_item.id`、`totals.result`、`totals.runs`、CDF、统计指标和终止原因来自 GSR 经 analyzer 生成的 Analysis，不能由 DisplayConfig 覆盖。`result_item_name` 只控制展示名称，单位和说明也不参与统计计算。

桌面端的结果可视化与图表预览共享当前 GSR 会话。Rust 宿主通过 worker 调用 `gachasimulate-engine` analyzer 并校验 Analysis；画面中可直接编辑的六个展示字段在编辑态下仅更新内存草稿并实时预览画面效果，不自动写盘。编辑态实时预览允许 `result_item_name` 暂为空字符串，避免用户清空重填时中断输入；仅在用户显式点击“保存”或“完成编辑”提交持久化时，才校验 `result_item_name` 非空与 16 MiB 序列化上限（不合法时展示行内错误提示并中止保存），通过后写临时文件并原子替换目标 sidecar。重新打开结果时只从 sidecar 恢复展示配置，分析数据从 GSR 重新获取；打开阶段若 sidecar 非法则拒绝载入且不自动覆盖，而在已打开会话中执行保存时不再重读旧 sidecar，会直接原子覆盖外部已损坏的 sidecar。

编辑期间用户可以随时点击“放弃更改”或“退出编辑”，仅在前端重置本地内存草稿并恢复最近一次成功载入或保存的展示配置（不向宿主发送 IPC 请求）；保存失败后同样保留草稿供重试或显式放弃。放弃操作只清除当前前端会话的草稿和保存错误，保留已有 sidecar。

未有 sidecar 时，标题、目标和副标题分别默认为“标题待填写”“目标待填写”和“副标题待填写”，供用户编辑；已有 sidecar 时恢复其中的原文。

DisplayConfig sidecar 使用独立的 16 MiB 大小上限。视图模型只在内存中合并已校验的 `Analysis + DisplayConfig`，不将 Analysis 写入 sidecar，也不修改 GSR。

## 校验与兼容边界

JSON Schema（[`display_config.schema.json`](schemas/display_config.schema.json)）记录字段、类型、必填项和局部取值约束。运行时前端 `validate_display_config` 是零 `eval` 的 TypeScript 校验函数，按该 Schema 契约在外部读取与提交保存边界逐项校验输入（编辑态实时预览放宽为允许 `result_item_name` 暂为空字符串），目前没有额外语义规则；Rust 宿主在读取和保存 sidecar 时同样执行完整结构与 16 MiB 上限校验；TypeScript 类型是消费方的静态视图，不独立定义格式。

DisplayConfig v1、旧完整 JSON 和旧字段均按非法配置拒绝，不做隐式兼容、迁移或自动改写。需要兼容时，应明确修改契约与迁移策略。

修改输入结构时，同步更新 Schema、零 `eval` 运行时校验函数、TypeScript 类型、共享 fixture 和相关测试。结果会话和共享视图模型边界见 [Architecture](../ARCHITECTURE.md#可视化与导出)，检查范围见 [Development Checks](DEVELOPMENT_CHECKS.md)。
