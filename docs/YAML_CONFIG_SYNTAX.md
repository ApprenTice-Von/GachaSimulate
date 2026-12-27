# YAML 配置语法

每个配置目录包含 `manifest.yaml`、`config.yaml` 和清单列出的终止文件。主配置定义如何抽取和处理物品，终止文件决定保留量和何时停止。模拟请求选择一个终止文件和一个统计物品。

## 最小示例

`config.yaml` 中的 `draw_count` 是普通物品。这里每次主抽前加一，第 5 抽额外赠送积分。重复皮肤每件分解为 20 积分。

```yaml
schema_version: 3
items:
  - draw_count: 抽数
  - skin: 皮肤
  - point: 积分
initial: change main
every_draw: draw_count += 1
pools:
  - id: main
    entries:
      - { probability: 0.01, do: skin += 1 }
      - { probability: 0.99, do: point += 1 }
rules:
  - milestones: draw_count
    awards:
      - { at: 5, do: point += 5 }
resolve:
  - { item: skin, keep: 0, batch: 1, do: point += 20 }
```

`termination.yaml` 保留一件皮肤。两个条件同时满足时，记录第一条原因。

```yaml
keep: { skin: 1 }
finish:
  first:
    - { when: skin >= 1, stop: 抽中皮肤 }
    - { when: point >= 100, stop: 积分兑换 }
```

`manifest.yaml` 负责展示名称和终止文件列表。

```yaml
id: example
name: 皮肤抽取
description: 抽中或积分兑换
terminations:
  - { file: termination.yaml, name: 获得皮肤 }
```

## 文件和标量

- 每份文件最多 1 MiB，使用单文档 YAML 1.2，禁止 alias。映射键必须是字符串且不能重复。除 manifest 的 `metadata` 内容外，各层只接受本文列出的字段。
- 只有主配置声明 `schema_version: 3`，必须是整数。主配置使用 `items` 和非空 `pools`，可选 `initial`、`every_draw`、`rules` 和 `resolve`。使用 `stages` 时省略 `pools` 和 `rules`，显式 `items` 也可省略。终止文件只含必填 `finish` 和可选 `keep`。
- 物品、池和规则 ID 匹配 `[A-Za-z_][A-Za-z0-9_]*`，各自唯一，引用必须存在。`items` 是有序列表，每项为裸 ID 或单键映射 `{id: 展示名}`。裸 ID 也用作展示名。展示名去掉首尾 Unicode 空白后不能为空。展开后至少有一个物品。
- 数量、档位、比较值和保留量为 0 至 9,007,199,254,740,991 的安全整数。增减量和批量必须大于 0。YAML 整数字段拒绝浮点数和字符串，所有数字字段拒绝布尔值。表达式内使用十进制数字。
- 动作、比较和原因是字符串。布尔值形式的 ID、含 `: ` 或注释符的文本应加引号。

## 动作和抽池

`initial`、`every_draw` 和 `do` 接受单个动作字符串或有序列表。允许空动作的地方，省略、`null` 和空列表等价。

| 写法                                 | 效果                                               |
| ------------------------------------ | -------------------------------------------------- |
| `item += n`、`item -= n`、`item = n` | 增加、扣减或设置库存。增加和设置后立即检查分解。   |
| `draw pool_id`                       | 同步抽取指定池并执行命中奖项的动作，不进入新一轮。 |
| `change pool_id`                     | 立即切换主池。主抽之前切换会影响当轮主抽。         |
| `terminate 原因`                     | 立即停止本次模拟，截断所有剩余动作和阶段。         |

命令和目标之间使用一个或多个普通空格。物品操作符和比较操作符两侧可用空格或制表符，不接受换行。

`pools` 按顺序列出 `id` 和非空 `entries`。首池是默认主池。每项可用 `do` 指定动作，省略表示空奖。每个池统一选用一种计量方式。

- `probability` 为有限正数，概率和与 1 的误差最多为 `1e-9`。
- `weight` 为有限正数，权重总和也必须有限。按总和归一化累计权重。
- 按声明顺序用 `f64` 累加，最后一个阈值固定为 1。从 0 开始所有阈值必须严格递增。每次抽池都消耗随机数，包括必中奖池。

## 条件和终止

普通规则必须声明 `id` 和 `mode`，再选择以下一种形式。每条规则至少包含一个非空动作。

1. `when` 搭配 `do`。`when` 是单个比较字符串或以 `all`、`any` 为键的非空条件列表，可以嵌套。内部只写判断。比较左侧为物品 ID，右侧为非负安全整数，支持 `==`、`!=`、`<`、`<=`、`>`、`>=`。
2. `first` 是非空的有序分支列表，每项使用 `when` 和 `do`。展开为一个 OR 节点，动作挂在各分支的条件根上，只选首个满足的分支。`once` 状态属于整条规则。
3. `tree` 显式描述带动作的条件树。每个节点从 `check` 比较字符串、`all` 子节点列表或 `any` 子节点列表中选择一个，可附加 `do`。子列表不能为空。

```yaml
rules:
  - id: free_draw
    mode: once
    when: { all: [draw_count >= 10, skin == 0] }
    do: draw main
  - id: bonus
    mode: per_draw
    first:
      - { when: point >= 80, do: point += 2 }
      - { when: draw_count >= 20, do: point += 1 }
  - id: exchange
    mode: repeat
    when: point >= 100
    do: [point -= 100, terminate 积分兑换]
```

`finish` 支持单个 `when + stop`、有序 `first` 列表或显式 `tree`。列表中每个分支使用 `when + stop`。`stop` 在可选的 `do` 后追加一个终止动作。显式树的每条成功路径都必须包含 `terminate`。两种终止写法均将连续 Unicode 空白合并为单个空格，去掉首尾空白并拒绝空原因。每个终止文件与主配置合并后最多有 65,536 种不同原因，按文本排序并重映射动作索引。

```yaml
finish:
  tree:
    any:
      - all:
          - { check: skin >= 1, do: point += 1 }
          - { check: draw_count <= 10, do: terminate 十抽内获得 }
        do: point = 0
      - check: point >= 100
        do: terminate 积分兑换
```

求值时只判断并收集动作。`all` 要求全部满足，失败时撤销该分支收集的动作。`any` 按序取首个成功分支。成功后先执行父节点动作，再按声明顺序执行子节点动作。上例只有前两个检查都通过，才会先清零积分再加一并终止。

## 档位奖励和分阶段抽池

`milestones` 在 `rules` 中的原位置逐行生成 `once` 规则，检查指定物品 `>= at`。`awards` 非空，档位严格递增，同档奖励合写在一个非空 `do` 中。每行可指定 `id`，默认按 `物品ID_十进制档位` 生成，例如 `draw_count_5`。生成的 ID 总计最多 1 MiB，和显式规则 ID 一起检查冲突。

以下主配置使用 `stages`。行内 `item` 与 `items` 的单项写法相同，按行追加到显式声明之后，均可被选为统计物品。

```yaml
schema_version: 3
items: [draw_count]
every_draw: draw_count += 1
stages:
  - { pool: a, item: { shard_a: 碎片甲 }, chance: 0.25, rule: next_pool }
  - { pool: b, item: shard_b, chance: 1 }
```

`stages` 非空。每行生成一个池，`chance` 在 `(0, 1]` 内，命中时该物品加一。剩余概率为空奖，必中奖时省略空奖。非末行必须声明 `rule`，生成同名 `once` 规则，在规则阶段检查该物品 `>= 1` 并切换到下一池。末行禁止 `rule`。终止目标由独立文件声明，例如 `finish: {when: {all: [shard_a >= 1, shard_b >= 1]}, stop: 集齐}`。

## 执行顺序

每次模拟从零库存和首池开始，执行一次 `initial`。每轮依次执行 `every_draw`、当前主池抽取及奖项动作、按声明顺序执行规则、检查 `finish`。未终止则重复下一轮。嵌套抽取和分解同步完成。

- `once` 命中后不再检查。
- `per_draw` 每轮最多执行一次，下一轮重新检查。
- `repeat` 命中后在同一轮立即重检，直到条件不成立或模拟终止。展开后必须是单个比较节点。动作直接包含 `terminate` 时可以退出，否则对被检查物品必须恰好有一次直接写入，嵌套抽池或分解不能写回该物品。

`repeat` 的写入必须能使比较失效。`>=` 或 `>` 用正数扣减，`<=` 或 `<` 用正数增加，`==` 可用任一方向，`!=` 必须赋为比较值。所有比较都允许直接赋为使条件不成立的非负常量。

## 即时分解

`resolve` 中每个 `item` 最多出现一次，必须给出基础 `keep`。终止文件的 `keep` 是物品 ID 到保留量的映射，有效保留量取两者最大值。没有分解器时保留量不影响库存。保留声明不产生终止条件。

- `batch + do` 每批先扣除自身 `batch` 件，再执行非空 `do`，其中禁止额外扣减。
- `steps` 显式指定顺序，与 `batch + do` 互斥。必须恰好一次扣减自身，不得扣减其他物品。该动作的数量就是批量。例如 `{item: skin, keep: 1, steps: [point += 20, skin -= 1]}` 先加积分再扣皮肤。
- 增加或赋值后，超出有效保留量的库存按整批逐次执行分解，扣减不触发分解。
- 池与分解器的同步调用图必须无环。`draw` 调用目标池，对有分解器的物品执行 `+=` 或 `=` 会调用分解器。编译器合并同一池所有奖项的调用，忽略直接 `terminate` 后不可达的动作。自环、池间环、分解器间环及混合环均为编译错误。

## 终止安全边界

编译器检查同步调用环、`repeat` 的退出条件以及每条终止路径的动作。它无法保证随机过程最终一定命中终止条件。

每次模拟最多执行 1,000,000 步，同步动作帧最多 1,024 层。每次动作分派和每个实际求值的条件节点各消耗一步，跨抽取累计。超限分别报 `runtime step limit exceeded` 或 `runtime frame depth limit exceeded`。任一次超限都使整批任务失败，不提交正式 GSR。

条件深度上限为 256 层，`first` 生成的 OR 根也占一层。计步依据展开后的程序，包括档位检查、换池、每批扣减和 `stop` 生成的终止动作。短路未访问的节点不计步。引擎优化跳过的物理比较仍按原始求值路径计步。

## 清单和编译入口

`manifest.yaml` 根对象：

```ebnf
Manifest = {
  "id": ManifestId,
  "name": NonEmptyString,
  "description": String,
  "terminations": [ ManifestTermination, ... ],
  "metadata"?: AnyYamlValue,
}
ManifestId = ASCII letter, digit, "_" or "-", one or more
ManifestTermination = {
  "file": FileName,
  "name": NonEmptyString,
}
FileName = NonEmptyString without "/" or "\\"
```

`id`、`name`、`description` 和非空 `terminations` 列表均为必填；`id` 只允许
ASCII 字母、数字、下划线和连字符。termination 的 `file` 只能是当前配置目录下的
非空文件名，不能包含路径分隔符；`name` 必须是非空字符串。可选的 `metadata` 用于记录
来源、成本等信息，其内容保存在原始 YAML 和归档中，编译时跳过该字段的值。
根对象和 termination 条目不允许其他字段。

- `read_config_items` 只读取物品声明，包括 `stages` 追加项。局部读取可省略版本，显式声明时必须合法。
- `validate_config_files` 只准备一次主配置，终止列表为空时仍校验主配置。主配置失败只返回 `config.yaml`，否则独立校验各终止文件，按输入顺序返回失败文件及对应诊断。
- `compile_yaml` 接收主配置、终止文件、清单和 `result_item`。`compile_snapshot` 仅编译清单列出且快照包含的指定终止文件。清单及包文件集合的分发限制见[配置仓库协议](CONFIG_REPOSITORY.md)。
- `result_item` 必须引用已声明物品，只选择期末读取的库存。负结果或汇总溢出会导致模拟失败。物品 ID 和展示名写入 [GSR](GSR.md) 和 [Analysis](ANALYSIS.md)。累计获得量或消耗量需由配置单独维护。
