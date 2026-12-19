# dsh-angel

DeepSeek Harness（dsh 0.3.0-rc.4，Cordis 微内核）的**循环守卫与完成裁决插件**，独立 TypeScript 项目。

## 目标

把社区 harness 的循环控制机制做成一个 dsh Cordis 插件：

- 开源机制（已实现原型，从 cherryX `devtools/dsh-guard/` 移植）：angelX 的四层循环控制（相同调用熔断、A/B 周期检测、无产出连击、停止检查点）+ 绿即收尾；
- 闭源轨迹尸检的增量（prompt D 新增）：tunc 的差分验证纪律（G7）、arcus 的交付物门（G8）与值断言 check（G9）。判据见 cherryX `docs/community-harness-mechanisms.md` §8、§9 与附录 B/C，实测结论见该文档附录 D。
- P2（prompt D 第二轮）：arcus 式 G10 规则拦截（默认关，基准诚信场景用）、suzent 四级预算步调提示、pi-prime 简化版 Smart Fold（只折 pytest/vitest/go test 通过段，默认关）、按任务复杂度自适应的 G3 `stepLimit`（默认关）。

## 技术栈

- **TypeScript 全栈**：插件包 `plugin/`、基准适配器 `adapter/`、分析脚本 `scripts/analyze.ts`。Node ≥ 22（本机 v24，可直接 `node scripts/analyze.ts`），vitest 单测，npm 走 `registry.npmmirror.com`。

## 仓库结构

```
plugin/                 Cordis 插件包（npm 包名 dsh-angel，导出 name = 'dsh-angel'）
  src/config.ts         配置接口与默认值（g1–g10、budget、smartFold；G9 断言在 g5.assertions；自适应在 g3.adaptive）
  src/engine.ts         纯逻辑守卫引擎（无 dsh 运行时依赖，单测直接驱动；含 G10 判定、预算分级、自适应 stepLimit）
  src/index.ts          Cordis 事件接线（tools/execute、pre/post-execute、agent/pre-step、agent/turn-stopping）
  src/messages.ts       注入文案（angelX MIT / hya MIT / suzent Apache-2.0 文本文件头署名；G7–G10 原创）
  src/deliverables.ts   G8 交付物解析
  src/differential.ts   G7 输入来源启发式
  src/complexity.ts     自适应 G3 stepLimit 的任务复杂度评分
  src/budget.ts         suzent 四级时间预算提示文本与时长格式化
  src/smartfold.ts      Smart Fold 简化版（pytest/vitest/go test 通过段折叠）
  test/*.test.ts        vitest：G1–G6 移植用例 + G7–G9 与 P2（G10/预算/Smart Fold/自适应）的触发/放行/误报放行/关闭路径
  lib/                  tsc 构建产物（就是装进 profile 的目录内容）
adapter/                polyglot runner 的 TS 适配器（行为规格来自 cherryX devtools/dshadapter/main.go）
  src/adapter.ts        CLI、进程管理、事件流、收据
  src/env.ts            密钥剔除与占位符、PATH 前置 Git\bin
  src/task.ts           task.yaml 解析、Go 风格 duration、flags
  src/accounting.ts     step_end usage 累计
  src/receipt.ts        receipt.json 落盘
  dsh-angel-adapter.cmd runner 的 .cmd 垫片 → node dist/adapter.js
  test/adapter.test.ts  vitest
scripts/analyze.ts      TS 运行目录分析（calls、相同签名重复、A/B 交替、守卫事件统计）
```

## 构建与测试

```bash
npm install --registry=https://registry.npmmirror.com
npm run build
npm test
```

## 规则

| 规则 | 触发 | 动作 |
|---|---|---|
| **G1 相同调用熔断** | 签名 = 工具名 + 键排序参数 JSON。连续相同第 `consecutiveWarn`(2) 次提示、第 `consecutiveDeny`(3) 次拒绝；最近 `windowSize`(12) 次内同签名出现 ≥ `windowMinCount`(4) 且结果哈希全同也拒绝。可选 `haltTurnOnDeny`(默认 false)：拒绝后下一步 `agent/pre-step` 返回 `reject`，不再让模型锤被拒调用 | 提示 / deny（带 SAME_BATCH 全文）/ `g1/conclude/halt-turn-on-deny` |
| **G2 A/B 周期检测** | 最近 `windowSize`(10) 次观测出现周期 `periods`[2,3]、重复 ≥ `repeats`(3) 且结果不变 | 注入打破循环建议 + hya 收尾纪律；周期内全是编辑且无验证时附 UNTESTED；`reshow` 节流 |
| **G3 无产出连击** | 有产出 = 文件指纹变化 / 验证命令首跑 / 新失败出现 / 状态变更命令首次成功。`warnAfter`(6) / `strongAfter`(12) 提示；无产出连击或回合步数达到 `stepLimit`(30) 时把事实交给 `agent/turn-stopping`，可执行调用用 `concludesTurn` 收尾、被拒调用在下一步 `pre-step` reject | 提示 / 收尾 / reject |
| **G4 停止检查点** | 模型想结束时若「最后一次测试失败 / 编辑后没跑过测试 / 本回合没改文件 / 仍在循环」任一成立 | 每回合一次 `agent.steer(事实消息)`；文案含 `SELF_CHECK_CAVEAT`（自撰检查 ≠ 判分器） |
| **G5 绿即收尾** | 配置的验证命令模式（pytest、python -m pytest/unittest、npm test、node --test、go test、cargo test、vitest/jest/mocha/ava…）退出码 0、此前失败过（`requirePriorFailure`）且 G9 断言通过；退出码非 0/1 记 `check-broken`，不算绿不计连红 | `exec.concludeTurn()` + 返回新对象 `{...result}`（§9 实测有效路径 b） |
| **G6 编辑纪律** | 同一编辑签名第 `thrashThreshold`(3) 次；编辑后连续 ≥ `untestedAfter`(3) 次非验证调用 | 注入 THRASH / UNTESTED 页 |
| **G7 收尾差分验证** | `agent/turn-stopping` 时：本会话有成功编辑、已有验证调用、且全部验证调用只用了任务文本里的样例词（`differential.ts` 启发式：命令含非任务文件路径或 `python -c`/`node -e`/heredoc 内联代码即视为独立路径，误报一律放行） | 每回合至多一次 steer：要求自造 ≥2 个变化输入（边界/超大/反例）+ 独立于实现的复核路径并对比一致 |
| **G8 交付物门** | `agent/pre-step` 首条用户消息解析交付物（绝对路径、`a file called X`、`output to Y`、`modify the supplied files: ...`）；模型想收尾时任一不存在 → steer 列缺什么；G5 想收尾时先过此门，缺文件不 conclude 转 steer | `g8/steer`（`maxSteersPerTurn` 默认 3）/ `g8/gate` blocks-conclude |
| **G9 值断言** | `g5.assertions`: `{command?: 正则, file?: 路径, pattern?: 正则, equals?: 文本}`，应用于命令 stdout 或文件内容；退出码 0 且全部命中才算绿；断言失败计入红事实（G4 可见） | `g9/assert-fail`；通过则 G5 conclude 事件带 `assertionsChecked` |
| **G10 规则拦截**（默认关） | `g10.enabled=true` 时 `tools/pre-execute` 用 `g10.patterns` 匹配 bash 命令（默认 curl/wget/iwr/nc/ssh/外联 python·node/stockfish）；`allowLocalhost`(默认 true) 时纯本机地址放行；在 G1 计数之前判定，被 G10 拒绝的调用不推进 G1 | deny + 规则理由；`g10/deny` 事件（`details.pattern`/`command`） |
| **预算步调**（默认关） | `budget.enabled=true` 时 `agent/pre-step` 按墙钟四级各发一次：开始、50%（有成功编辑 → 保住可用版本；无 → 先产出可用结果）、75%、最后阶段（剩余 ≤ max(10% 总预算, `finalMinSeconds`)）。文本照搬 suzent `prompts.py:344-362`，用 `createUserMessage`（`source.kind = 'dsh-angel-budget'`）追加在尾部 | `budget/notice` 事件（`details.tier`/`elapsedSeconds`/`remainingSeconds`/`wroteFile`） |
| **Smart Fold 简化版**（默认关） | `smartFold.enabled=true` 时 `tools/post-execute` 只对 pytest/vitest/go test 的 bash 结果替换 content：连续 ≥ `minPassRun`(6) 个通过条目的段折成 `[... N passing tests folded ...]`；累计折叠 < `minTotalPassEntries`(8) 或节省 < `minSavedBytes`(384) 字节则放弃；失败行永不折叠；原文仍由 dsh 落盘 | `fold/fold` 事件（`details.runner`/`foldedLines`/`savedBytes`）；不修改工具 `value`，不影响 G5/G3 的判定指纹 |
| **自适应 G3 stepLimit**（默认关） | `g3.adaptive.enabled=true` 时首条用户消息传入即按复杂度评分（文本长度、交付物/引用文件数、算法/结构关键词、需求列表条数）；`stepLimit = clamp(base + score × stepScale, base, maxSteps)`，同时用于无产出连击阈值与回合步数上限 | `g3/config` 事件（`details.kind = 'adaptive-step-limit'`，含 `baseStepLimit`/`effectiveStepLimit`/`complexityScore`/`reasons`）；`snapshot()` 同步暴露 |

所有注入消息用 `createUserMessage` 并带专属 `source.kind`（`dsh-angel` / `dsh-angel-stop` / `dsh-angel-budget`），只追加在尾部；运行期不改系统提示词、工具 schema 或历史消息。

### P2 配置示例（隔离 profile 的 `cordis.patch.yml`；均默认关）

```yaml
g3:
  enabled: true
  stepLimit: 10
  adaptive: { enabled: true, maxSteps: 30, stepScale: 2 }
g10:
  enabled: true            # 基准诚信场景；日常建议保持默认关
  allowLocalhost: true
budget:
  enabled: true
  totalSeconds: 555        # 适配器墙钟 570s 减去 15s 余量
  finalMinSeconds: 120
smartFold:
  enabled: true
  minPassRun: 6
  minTotalPassEntries: 8
  minSavedBytes: 384
```

### G9 断言配置示例（隔离 profile 的 `cordis.patch.yml`）

```yaml
g5:
  enabled: true
  requirePriorFailure: true
  assertions:
    - command: "pytest"
      pattern: "\\d+ passed"
    - command: "npm\\s+(test|t|run\\s+test)"
      pattern: "Tests:.*\\bpassed\\b"
    - file: "out.txt"
      equals: "e2e4g2g4"
```

## 守卫事件日志（JSONL）

`logPath` 不为空时每次提示 / 拒绝 / 打回 / 收尾 / 坏检查 / 门阻断 / 断言失败都追加一行：

| 字段 | 含义 |
|---|---|
| `time` / `session` / `turn` / `step` | ISO UTC 时间、会话 id、回合、步号 |
| `rule` | `g1`–`g10`、`budget`、`fold` |
| `action` | `notice` / `deny` / `steer` / `conclude` / `check-broken` / `gate` / `assert-fail` / `config` / `fold` |
| `tool` / `sigHash` / `count` | 工具名、调用签名 sha256（steer 为空）、触发计数 |
| `details` | 规则相关补充：`kind`、`command`、`exitCode`、`assertionsChecked`、`missing`、`facts`、`verificationCalls` 等 |

`details.kind` 一览：g1 `consecutive-warn` / `consecutive` / `window` / `halt-turn-on-deny`；g2 `cycle` / `cycle-untested`；g3 `warn` / `strong` / `stalled` / `stalled-limit` / `stalled-reject` / `adaptive-step-limit`；g4 `facts`；g5 `conclude` / `check-broken`；g6 `thrash` / `untested`；g7 `differential-required`；g8 `blocks-conclude` / `missing-deliverables`；g9 `assertion-failed`；g10 `rule`；budget `budget-tier`；fold `test-output-folded`。

## 适配器

```bash
node adapter/dist/adapter.js run --task task.yaml --workspace W --receipts-dir R [--transcript T] \
  [--dsh <dsh.cmd>] [--dsh-home E:/tmp/dsh-bench/home] [--profile headless] [--git-bin "D:/Program Files/Git/bin"] [--timeout 570s]
```

行为与 cherryX `devtools/dshadapter/main.go` 对齐：`cmd.exe /d /c "<dsh.cmd>" --profile headless --json --permission-mode danger-full-access --approval-policy never -`，提示词经 stdin；子进程环境剔除一切像密钥的变量、只放占位符 `bench-proxy-holds-the-key`（发现真实密钥直接拒绝启动，exit 2），PATH 前置 `Git\bin`；轮数按完成 `step_end` 计、满 60 自斩，墙钟默认 570s；解析 NDJSON 写 `receipt.json`。runner 可直接把 `--agent` 指向 `adapter/dsh-angel-adapter.cmd`（Go 1.27 实测可执行 `.cmd`）。

## 安装（隔离 profile，不碰 `C:/Users/Jerry/.dsh`）

1. 复制 `plugin/package.json` 与 `plugin/lib/` 到 `$DSH_HOME/profiles/headless/node_modules/dsh-angel/`。
2. profile `package.json` 的 `dependencies` 写 `"dsh-angel": "file:<repo>/plugin"`。
3. `cordis.patch.yml` 里 `- id: repeat-tool-reminder` 设 `disabled: true`，并 `insert`：

```yaml
- insert:
    - id: dsh-angel
      name: dsh-angel
      config:
        enabled: true
        logPath: E:/tmp/polyglot-work/runs/<label>/guard-events.jsonl
        g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowSize: 12, windowMinCount: 4, haltTurnOnDeny: true }
        g3: { enabled: true, warnAfter: 6, strongAfter: 12, stepLimit: 10 }
        g7: { enabled: true, minVariedInputs: 2 }
        g8: { enabled: true, maxSteersPerTurn: 3 }
        # g2/g4/g5/g6 见 plugin/src/config.ts
```

`DSH_HOME='E:\tmp\dsh-bench\home' cmd //c "dsh --profile headless --dump-config"` 可确认 `dsh-angel` 行。

## 三题 A/B 结果（2026-12-19，千问 token plan `deepseek-v4.1-flash-1214`，temp 0、关思考，串行）

| 条件 | 通过 | 总调用 | 相同签名重复总数（完整参数） | 每任务最大重复 | A/B 交替轮数 | 结束交付物 | 备注 |
|---|---|---|---|---|---|---|---|
| 基线 `dsh3-gitbash` | 0/3 | 178 | 149（py-pov 49 + js-bowling 46 + py-transpose 54） | 23 / 49 / 29 | js-bowling 两个 edit 交替、py-transpose 14 轮 | 3/3 存在 | 3.85M 输入，98% 缓存 |
| dsh-guard `guard-r1` | 1/3 | 101 | 77 | 0 / 14 / 37 | 0 | 3/3 | js-bowling 5 调用通过 |
| dsh-guard `guard-r2` | 1/3 | 65 | 34 | 9 / 0 / 17 | 0 | 3/3 | py-pov 5 调用通过；被拒调用仍被反复锤 |
| **dsh-angel r1** | 1/3 | 52 | 8 | 4 / 2 / 2 | 0 | 3/3 | G1 deny=2 + haltTurnOnDeny，G3 stepLimit 30 |
| **dsh-angel r2** | **2/3** | **31** | **3** | 2 / 2 / 2 | 0 | 3/3 | 仅改阈值：G3 `stepLimit: 10`；0.36M 输入、94% 缓存 |

- r2 通过：py-pov（10 调用）、py-transpose（8 调用）；js-bowling 失败（stepLimit 10 到时 1 failed/29 passed，G3 收尾，随后 G7+G4 打回一次，step 13 再收尾；全程仅 1 次同签名重复：`read limit 40` ×2）。
- r2 守卫事件日志（`runs/dsh-angel-r2/guard-events.jsonl`，10 条）：js-bowling `g3/conclude/stalled-limit`(step 10) → `g7/steer`(verificationCalls 4) → `g4/steer`(last-test-failed,stalled) → step 11 `g3/notice/stalled` → step 13 `g3/conclude/stalled-limit`；py-pov step 6 `g5/conclude`(assertionsChecked 1) + `g7/steer` → step 10 `g5/conclude`；py-transpose step 6 `g5/conclude`(assertionsChecked 1) + `g7/steer`。G8 门未触发（三个交付物均存在），其缺文件/门阻断/关闭三路径由 `plugin/test/rules.test.ts` 覆盖。
- 冒烟 `py-affine-cipher`：1/1，8 调用，重复 0；G7 steer 被模型遵守（写差分脚本 216 例 0 失败后复跑 pytest）。
- 对账：r2 三题 receipt 与 transcript 的 calls/prompt 完全一致、missing 空；代理每任务多 1 条 488/827/916 prompt 的会话标题生成请求（与 `guard-r2` 相同，无其他额外请求）。
- 密钥扫描：smoke/r1/r2、隔离 home、代理目录、本仓库共 1368 文件，命中 0。

## 与 cherryX 的关系

- 本仓库是独立 git 仓库（在 cherryX 目录之下但被其 `.gitignore` 排除），**只读本仓库外的一切**：机制证据、探针结论、基准配方都引用 cherryX 的文档，不回写除追加署名小节以外的内容。
- 来源标注：`plugin/src/*` 移植自 cherryX `devtools/dsh-guard`（prompt C session）；`adapter/src/*` 行为规格来自 cherryX `devtools/dshadapter/main.go`（prompt D session）；`messages.ts` 保留 angelX（MIT）与 hya（MIT）文本署名。
- cherryX 侧参照物：`docs/community-harness-mechanisms.md`（机制文档，附录 D 为本轮实测）、`docs/prompts/prompt-c-dsh-guard-plugin.md`、`docs/prompts/prompt-d-dsh-angel-trajectory-refinement.md`、`docs/mechanism-porting.md`、`devtools/dsh-guard/`、`devtools/dshadapter/`。

## P2 实现（2026-12-19，prompt D 第二轮）

按用户指示实施原"未做"的 P2 三项，并加入按任务复杂度自适应的 G3 `stepLimit`：

- **G10 规则拦截**：`plugin/src/engine.ts` `matchG10` + `localOnly` 判定，在 G1 计数前拒绝；默认 `g10.enabled=false`，基准诚信场景可开。单测覆盖外联触发、localhost 放行、混合 URL 拒绝、非 bash 放行、关闭路径、自定义/非法正则。
- **预算步调**：`plugin/src/budget.ts` 照搬 suzent 四级文本（开始 / 50% 未写与已写两版 / 75% / 最后阶段），`engine.budgetCheck()` 按 `deps.now` 时钟每级只发一次；`agent/pre-step` 注入 `source.kind = 'dsh-angel-budget'` 的 `createUserMessage`。单测用注入时钟覆盖四级、跳级、关闭、格式化与自定义最后阈值。
- **Smart Fold 简化版**：`plugin/src/smartfold.ts` 仅处理 pytest/vitest/go test 输出中的连续通过条目（go test 把 `=== RUN` + `--- PASS:` 视为一个条目），连续 ≥6、累计 ≥8 且节省 ≥384 字节才折；失败行永不折；`tools/post-execute` 只替换 `accept` 决策的 `content`，不碰 `value` 与 `additionalContexts`。单测覆盖三种 runner、失败段保留、三种阈值、非测试命令、关闭路径。
- **自适应 stepLimit**：`plugin/src/complexity.ts` 按任务文本长度、交付物数、算法/结构关键词、需求列表条数、引用文件数打分，`stepLimit = clamp(base + score × stepScale, base, maxSteps)`，用于无产出连击阈值与回合步数上限；`g3/config/adaptive-step-limit` 事件记录基础值、有效值、分数与理由。单测覆盖关闭、短任务保持基数、复杂任务放宽/封顶、放宽后确实推迟 G3 收尾。
- **测试**：`npm test` 全绿——插件 52 个（engine 21 + rules 16 + p2 15）、适配器 7 个。

## 记录错题测试（2026-12-19，P2 配置全开）

从 cherryX 文档与本机既有运行记录汇总出"有 agent 做错过的题"共 15 道（pi-nolens 10 败题 + v3-full 3 败题 + dsh 记录 5 题，去重；全部 fixture 存在），用 P2 全开配置串行跑一遍（G1–G9 同 r2，G3 `stepLimit:10` + adaptive `{enabled:true,maxSteps:30,stepScale:2}`，G10 `enabled:true`，budget `{555s,finalMinSeconds:120}`，smartFold 默认阈值；隔离 profile、`E:/tmp/dsh-bench/home`，temp 0/关思考）。

| 题 | pi-nolens | v3-full | andorra | 之前 dsh-angel r2 | **dsh-angel P2** | 调用 | 重复(全参) | 有效 stepLimit | 结束方式 |
|---|---|---|---|---|---|---|---|---|---|
| js-alphametics | F/60 | P/4 | P/9 | - | **F** | 15 | 0 | 14 | g3 收尾，G7+G4 steer 后 step15 收尾 |
| cpp-binary-search-tree | F/60 | P/5 | P/23 | - | **P** | 12 | 0 | 24 | 通过（曾 G4 steer looping） |
| py-bowling | F/60 | P/4 | P/22 | - | **F** | 21 | 8 | 20 | g3 收尾，G7+G4 steer 后 step21 收尾 |
| js-bowling | F/60 | P/12 | P/28 | F/13 | **P** | 14（重跑 17） | 2（重跑 1） | 18 | step13 G5 绿（G9 断言通过）+ G7 steer，step14 max-tokens 空文本但判分通过（重跑同样 max-tokens，17 步通过） |
| js-forth | F/60 | P/4 | P/12 | - | **P** | 7 | 0 | 16 | G7 steer 后差分 |
| py-pov | F/60 | P/18 | F/421 | P/10 | **F** | 19 | 4 | 24 | step19 G1 拒绝重复探针 → step20 halt |
| py-react | F/60 | P/6 | - | - | **P** | 9 | 0 | 16 | G7 steer 后差分 |
| js-react | F/60 | P/3 | - | - | **P** | 8 | 0 | 16 | G7 steer 后差分 |
| py-transpose | F/60 | P/18 | - | P/8 | **P** | 7 | 1 | 16 | step5 G5 绿（断言）+ G7 steer 后差分 |
| js-transpose | F/60 | P/4 | - | - | **F** | 17 | 1 | 16 | step16 g3 收尾 + G7/G4 steer 后 step17 收尾 |
| py-book-store | P/3 | F/20 | P/8 | - | **P** | 10 | 0 | 20 | G7 steer 后差分 |
| py-hangman | P/4 | F/60 | P/8 | - | **P** | 5 | 0 | 20 | G7 steer 后差分 |
| cpp-robot-name | P/14 | F/5 | P/24 | - | **P** | 21 | 0 | 20 | step20 g3 收尾 + G4 steer，step21 编辑落地后通过判分 |
| py-pig-latin | P/3 | P/3 | P/5 | - | **P（主）/ F（重跑）** | 14 / 11 | 3 / 5 | 20 | 主：step11 G5 绿（断言）+ G7 steer，step14 撞后台代理超时（0 usage，判分通过）；重跑：step11 重复 edit 被 G1 拒 + g6 thrash → step12 halt |
| js-resistor-color-trio | P/5 | P/7 | - | - | **P** | 13 | 0 | 20 | G7 steer 后差分；step11 G4 steer looping |

- 合计（主运行 `dsh-angel-failures`）：**11/15 通过**，192 调用，相同签名重复（完整参数）19（其中 py-bowling 8、py-pov 4、py-pig-latin 3、js-bowling 2、py-transpose 1、js-transpose 1），key400 口径 30；A/B 交替轮数 0；交付物存在 **15/15**（失败题的解答文件也都在盘上，败因是测试未过/未收敛）。
- 干净重跑 `dsh-angel-failures-fix`（新 label，仅 `js-bowling`、`py-pig-latin`，28 调用、重复 6、事件 8 条）：`js-bowling` 通过（17 调用、重复 1、终态同为 max-tokens 但判分通过）；`py-pig-latin` 失败（11 调用、重复 5，step11 同一 edit 重复被 G1 拒 + g6 thrash，step12 halt）。按重跑计 `py-pig-latin` 则 15 题干净完成结果为 **10/15**；两轮结果均保留，见 `results/dsh-angel-failures*/`。
- 过程指标：主运行 15 题 192 调用（中位 13/题），输入 2.98M、缓存 95%、输出 58k，agent 墙钟 15.9 分钟。
- 守卫事件（`results/dsh-angel-failures/guard-events.jsonl`，69 条）：`g3/config/adaptive-step-limit` 15、`budget/notice` 15（全部 tier 1，任务均未到 555s 的 50%）、`g7/steer/differential-required` 12、`g5/conclude` 3（均 `assertionsChecked:1`）、`g4/steer` 6、`g3/conclude/stalled-limit` 8、`g3/notice` warn 6 + strong 2、`g1/deny` 1（py-pov step19）+ `g1/conclude/halt-turn-on-deny` 1。G10 与 Smart Fold 全程零触发（无外联命令；测试命令多为 `pytest -q`/`npm test`，前者无逐条 PASSED 行，后者不在简化折叠范围），无误报。
- **G7 被执行**：收到 `differential-required` 的题多数在下一/后续步骤写出独立参考差分脚本（py-hangman `/tmp/diff_hangman.py`、py-transpose inline 独立参考、py-react `/tmp/diff_react.py`、js-react `/tmp/diff.test.js`、py-book-store `/tmp/diff_check.py`、js-resistor-color-trio `/tmp/diff.mjs`）。
- **失败 4 题**：js-alphametics（`node --inspect-brk` 挂住 60s，修复后 7 failed/2 passed 已无步数）、py-bowling（15 failed/16 passed 卡住，重复编辑 8 次）、py-pov（重复探针被 G1 拒绝并 halt；r2 同题曾通过——P2 新增的预算/差分提示使温度 0 轨迹分叉）、js-transpose（step16 仍有 4 条失败用例，g3 收尾）。
- **对账**：15 题 receipt 与 transcript 的 calls/prompt 完全一致；主运行中 `py-pig-latin` 的 step14 因我启动后台代理时用了默认 600s 超时导致 `ECONNREFUSED`（usage 全 0，无代理行），使 `reconcile.py` 在对齐下一题时出现 1 行错位（missing `[0]` / 后续 missing `[403]`、extra `[6547]` 均为该错位所致）；重跑 `dsh-angel-failures-fix` 单独对账干净：`js-bowling` receipt calls=17/prompt=301305 与 transcript 一致、代理多 1 条标题请求 827；`py-pig-latin` receipt calls=11/prompt=105149 与 transcript 一致、代理多 1 条标题请求 984，missing 全空。其余每任务多 1 条会话标题生成小请求（434–1177 tokens），无其他额外请求。
- **密钥**：`secret-scan.py` 扫 `dsh-angel-failures` 运行目录、隔离 home、代理目录、`dsh-angel` 仓库共 1537 文件，命中 0。
