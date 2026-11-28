# GSR

> 版本号：v3（流式分块布局）

GSR 是 little-endian 二进制结果交换格式。GSR 为每次模拟保存所选 result item 的期末库存与终止原因，采用可顺序写入的分块布局，无需在内存中持有全量结果数组。

## 固定头部与字符串表

固定 header 为 48 bytes（`GSR_HEADER_BYTES`）：

| Offset | 字段 |
| -----: | --- |
| 0 | `char[4]` magic：`GSR\0` |
| 4 | `u32` version：`3` |
| 8 | `u32` header size：`48` |
| 12 | `u32` flags：`0` |
| 16 | `u64` total runs |
| 24 | `i64` seed |
| 32 | `u32` reason count |
| 36 | `u32` result ID byte length |
| 40 | `u32` result name byte length |
| 44 | `u32` reserved：`0` |

紧随 header 之后依次写入：

1. UTF-8 result item ID；
2. UTF-8 result item display name；
3. `reason_count` 个按名称排序、去重后的 reason 字符串，每项编码为 `u32` 字节长度 + UTF-8 字节。

## 分块记录区与固定尾部

每个 chunk 包含 16 bytes 分块头（`start_run: u64`、`record_count: u64`，单块条数受 `1..=MAX_CHUNK_RECORDS` 约束），后接 `record_count` 条 12 bytes 的配对记录（`value: u64`、`reason_index: u32`）。各分块按 `start_run` 严格连续覆盖 `0..total_runs`。

所有分块写入完毕后，在文件末尾追加 24 bytes 固定 trailer（`total_result: u64`、`chunk_count: u64`、`file_size: u64`），使顺序流式写入无需回写文件头。

## 校验约束

`gachasimulate-gsr` 的 reader/writer 拒绝超过上限的文件、run 数、reason 数与字符串长度、非法 UTF-8、缺块、重复序号、越界原因索引、截断、trailing data 与算术溢出；分析器在输出紧凑 JSON 字节下界超过 64 MiB 时提前中止。旧版 GSR v1/v2 均不兼容，直接拒绝。

分析输出契约见 [Analysis JSON](ANALYSIS.md)。
