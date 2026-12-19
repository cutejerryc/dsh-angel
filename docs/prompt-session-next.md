# 提示词 E：dsh-angel——补齐 angelX 级机制并完成验证（独立 TS 仓库，续作）

> 用法：整段复制到新的 AI agent 会话。工作目录 `E:/Desktop/创作/cherryX/dsh-angel/`（独立 git 仓库，已 push 到 `https://github.com/cutejerryc/dsh-angel.git`）。
> 先读下面「参考文件」；动手前确认仓库当前 HEAD 与工作区状态。`E:/Desktop/创作/cherryX/`（除向机制文档**只追加署名小节**外）与 `E:/Desktop/创作/cherryX/_reference/` 一律只读。

## 项目背景与现状（不要重做已完成的）

- **项目**：dsh-angel = DeepSeek Harness（dsh 0.3.0-rc.4）的 TypeScript 守卫插件 + polyglot 基准适配器。来源：prompt C 的 `devtools/dsh-guard` 原型，后续叠加 G7–G12、G10、预算步调、Smart Fold、自适应 stepLimit。所有代码在 `plugin/src/`（`engine.ts` 主引擎、`config.ts`、`messages.ts`、`index.ts` 钩子接线、`contract.ts` G12、`differential.ts`、`deliverables.ts`、`smartfold.ts`、`budget.ts`、`complexity.ts`）与 `adapter/src/`。
- **当前 HEAD/提交**：`bdb74c5 fix: harden G5 masked exits, G11 diagnostic probes, Git Bash python3 shim; add g12b retest`（已推送；如需提交新变更用 conventional commit，push 需登录就先问用户）。
- **已实现规则**：
  - G1 相同调用/错误循环拒绝（可配 `haltTurnOnDeny`）；G2 A/B 周期；G3 步数/无产出连击（含自适应 stepLimit）；G4 收尾检查点（RED/UNTESTED/NO_EDIT/LOOP）；G5 验证命令模式 + 首次绿才收尾 + G9 值断言（`pattern`/`equals`，支持 file）；G6 thrash/untested；G7 差分验证 steer（已强化：输入表示轴/原库独立参考/第二实例）；G8 交付物门；G9 值断言；G10 外联/查解法拦截（默认关）；G11 probe-spiral/edit-thrash/red-streak/final-mile/post-edit/filtered-failure；G12 任务书契约守卫（`ground-truth-tool`/`enumerate-all`/`numeric-threshold`/`unlabeled-instance`）；budget 四级提示（默认关）；Smart Fold（默认关）。
  - 最近修复：G5 复合命令/管道掩码退出码假绿（`verificationStatusMasked` + `hasExplicitPassSummary`，无输出判 broken）；G11 对"执行项目代码且结果新颖"的诊断探针不再计入 probe 预算；适配器在 `$DSH_HOME/shims/python3` 生成 Git Bash 垫片（WSL→Git Bash 的 `python3` 缺失）。
  - 单测当前：plugin 84 项（engine/rules/g11/p2/g12/fixes），adapter 8 项全绿；`npm test`、`npm run build` 通过。
- **最近实测（千问 token plan `deepseek-v4.1-flash-1214`，temp 0 / 关思考 / max_tokens 8192，隔离 `DSH_HOME=E:/tmp/dsh-bench/home`，串行）**：
  - `dsh-angel-g12` 5 道历史失败题（js-alphametics, py-bowling, py-pig-latin, py-pov, js-transpose）3/5，76 调用，重复 18（全参）/24（key400）。
  - 修复后 `dsh-angel-g12b` 复测 py-bowling、py-pov：**2/2**（17 + 10 调用，31 passed / 15 passed），27 调用，对账 missing none，secret-scan 0。
  - 失败归因证据见 `results/dsh-angel-g12/summary.md`、`results/dsh-angel-g12b/summary.md` 与下面的 arena 轨迹分析。
- **桌面版已安装**：`C:/Users/Jerry/.dsh/profiles/desktop/` 下已备份（`cordis.patch.yml.bak-20261219-221541-dsh-angel`、`package.json.bak-20261219-221541-dsh-angel`）、复制 `node_modules/dsh-angel/`、`package.json` 加 file 依赖、`cordis.patch.yml` 根层 `- insert:` dsh-angel（默认配置，logPath `C:/Users/Jerry/.dsh/profiles/desktop/dsh-angel-events.jsonl`）。桌面版默认 Git Bash（`bash-sandbox` 开、`pwsh-sandbox` 关，标准 preset 中 `tool-bash` 开、`tool-pwsh` 关）。**后续改插件后需重新同步 `plugin/lib` 到桌面 profile 的 node_modules 并备份配置；改动桌面配置前先问用户。**
- **bench 环境**：`E:/tmp/polyglot-work/polyglot-runner.exe`（105 题 Exercism 类题集，`tasks105.txt`）；`E:/tmp/dsh-bench/{start-proxy.sh,dshstats.py,dshdetail.py,reconcile.py,secret-scan.py}`；隔离 profile `E:/tmp/dsh-bench/home/profiles/headless/`（已装入插件副本与 `cordis.patch.yml`，基准配置见 `results/headless-cordis.patch.g12b.yml`）；`scripts/analyze.ts`。

## 参考文件（按优先级读）

**本仓库（直接读）**
1. `README.md` — 机制演变、实测记录、bench 配置与结果。
2. `results/dsh-angel-g12/summary.md`、`results/dsh-angel-g12b/summary.md`、`results/headless-cordis.patch.g12b.yml` — 最新运行结果、守卫配置（G1–G12、budget、smartFold、adaptive stepLimit）。
3. `plugin/src/{engine,config,messages,index,contract,differential,deliverables,smartfold,budget,complexity,util}.ts` 与 `plugin/test/*.test.ts` — 现有实现与单测写法（合成调用序列、不联网；每条规则覆盖触发/放行/误报放行/关闭）。
4. `adapter/src/{adapter,env,task,accounting,receipt}.ts` 与 `adapter/test/adapter.test.ts` — 适配器与 Git Bash shim 实现。
5. `scripts/analyze.ts` — 运行结果分析脚本（可扩展）。

**机制与设计文档（只读）**
6. `E:/Desktop/创作/cherryX/docs/community-harness-mechanisms.md` — 重点 §3（angelX 全套机制，尤其 §3.2 小工作区预读+写后自动测试+绿即收尾、§3.3 循环探测器与 loop collapse、§3.4 进度账本、§3.5 编辑纪律、§3.6 验证事实、§3.7 停止检查点、§3.9 上下文卫生、§3.14 作者经验）、§8（dsh 0.3.0-rc.4 扩展点与探针结论）、附录 B/C/G（tunc/arcus 尸检与 arena 25 题失败题对比、G12）；**只允许在文件末尾追加署名小节，不改别人的段落**。
7. `E:/Desktop/创作/cherryX/docs/prompts/prompt-d-dsh-angel-trajectory-refinement.md` — 本仓库最初的规则来源（G7–G10、P2、密钥/隔离纪律）。
8. `E:/Desktop/创作/cherryX/docs/mechanism-porting.md` — 设计稿。
9. `E:/Desktop/创作/cherryX/docs/prompts/prompt-c-dsh-guard-plugin.md` — 前一轮任务书（G1–G6 原始需求与 A/B 流程）。

**angelX 源码（只读，机制移植以源码为准）**
10. `E:/Desktop/创作/cherryX/_reference/angelX/` — 重点 `cockpit/src/agent/harness/task_mode.rs`（`apply_small_workspace_route`、`preread_small_workspace`、`append_test_after_write`、`full_green_line`、`completion_notice`）、`cockpit/src/agent/harness/book/l_loops.rs`（SAME_BATCH/近似重复/STORM/POLL/CYCLE、`collapse_repeats`、`mask_digits`）、`cockpit/src/agent/harness/book/d3456_advisories.rs`（THRASH/FANOUT/CASCADE/POST_EDIT/GREEN/FINAL_MILE）、`cockpit/src/agent/harness/book/v_verification.rs`（RED_STREAK/UNTESTED/FLAKY/TESTS_EDITED/WEAK/ACCEPTANCE）、`cockpit/src/agent/harness/book/q_stop.rs`（停止检查点优先级）、`cockpit/src/agent/harness/trajectory.rs`（`hop_progress`/`unproductive_escalation`）、`cockpit/src/agent/harness/turn/mod.rs`、`turn/verify.rs`、`harness/compact.rs`（`maybe_dedupe_inspection_results`/aging）、`turn/classify.rs`、`harness/registry.rs`（`essential` schema）、`src/terminal` 不是此项目重点。
11. `E:/Desktop/创作/cherryX/_reference/` 下其它社区方案源码（pi-prime、suzent、hya、nomos-adapter）只读参考，不重复下载。

**轨迹/榜单数据（本地已有，优先用这些，避免重新下载）**
12. `E:/tmp/tunc-traj/` — 公开轨迹：`angelx/official-docker-angelx-vision1-ds1214-100/`（angelX ds-1214）、`arcus/arena-040-a-revise-ds/`（arcus ds-1017）、`andorra/andorra-code-0.1.23-kimi-k3-k4/`、`job/2026-12-15__19-40-46/`（tunc-cli ds-1214，ATIF v1.8）；分析脚本 `analyze_tunc.py`/`analyze_arcus.py`/`extract_traj.py`/`diff_check.py`。
13. `E:/tmp/arena-lite.json`、`E:/tmp/arena-submissions.json` — arena 25 题 × 4 attempts × 7 模型 × 38 harness 的 lite 数据（outcome 0=pass）。
14. `E:/tmp/polyglot-work/runs/v3-full/`（cherryX research-agent v3 102/105 对照）、transcripts 格式参考 `E:/tmp/polyglot-work/runs/dsh-angel-g12*/transcripts/*.jsonl`。

**dsh 运行时与扩展点（需要进一步确认时读）**
15. 插件当前使用 `@deepseek-ai/cordis`（`ctx.on`）、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-llm`（`createUserMessage`），类型声明在 `plugin/src/dsh-modules.d.ts`。事件钩子目前接入：`agent/pre-step`（可返回 `{kind:'reject'}` 或 `{...decision, messages}`）、`tools/pre-execute`（`deny`/`next`）、`tools/execute`（`exec.concludeTurn()` + 返回新对象 `{...result}`）、`tools/post-execute`（`additionalContexts`、替换 `content`）、`agent/turn-stopping`（`payload.agent.steer`）。
16. 需要确认是否存在可改写请求消息/追加工具批次的钩子时，查看桌面版 dsh 运行时与已装包：`C:/Users/Jerry/AppData/Local/Programs/DeepSeek Harness/resources/runtime/`（或 `E:/tmp/dsh-bench/asar-extract.cjs` 解出的 asar 内容 / `headless-help.txt`、`probe/`），以及 `E:/tmp/dsh-bench/home/profiles/headless/node_modules/`、`E:/tmp/dsh-bench/headless-dump.txt`。

## 本轮要做的「剩余功能」（按优先级）

先读 angelX 对应源码与轨迹证据，再决定实现方式；每条新机制都要有 vitest 单测（触发 / 放行 / 误报放行 / 配置关闭）。目标是补齐目前已知的、决定 angelX 104/105 与 dsh-angel 差距的机制。

### P1：写后自动测试 + 绿即收尾（angelX `task_mode.rs`）
- 研究 dsh 钩子能否在编辑/写入批次后自动追加验证命令，或至少在 `tools/post-execute` 给 edit/write 结果追加明确可执行的收尾提醒（"run the configured verification command now before any further edit"）；接入现有 G5 验证命令模式/断言。
- 若 dsh 允许，实现"编辑后未验证就禁止继续编辑/收尾"的硬纪律或自动验证；验证通过时按有效路径 `concludeTurn()`（参考机制文档 §9：必须在 `await next()` 之后调 `exec.concludeTurn()` 并返回 `{...result}`）。
- 与 G4 `editedSinceTest`、G5 `conclude`、G11 `postEdit` 协调，避免重复提示/死循环；配置开关控制。

### P2：循环折叠 / 上下文去重（angelX `l_loops.rs collapse_repeats` + `compact.rs` dedupe/aging）
- 在可获取请求历史的位置（优先查 `agent/pre-step` 的 `decision.messages`/`payload.messages` 或其它钩子）实现：
  - 重复工具调用+结果（数字掩码后签名出现 ≥3 次）在请求上下文中只保留第一份并附一条 harness 说明；或
  - 同结果只读结果的收据化去重（200 字节起、哈希碰撞保留两份）。
- 必须保证缓存前缀稳定（不改写旧历史，只改写本次新增尾部）或至少不破坏 dsh 现有请求缓存；若 API 不支持，明确记录为 dsh 内核限制并给出可落地替代（例如拒绝/收束动态 + 压缩提示），不要假装已实现。

### P3：整文件重写保护（anti blind-rewrite）
- 针对 py-bowling/py-pov 轨迹：同一文件自上次绿验证后 `write` 整文件重写 ≥N 次（或连续相同/高度相似内容）时，拒绝/降级 `write` 并提示使用 `edit` 做最小改动，或强制先做一次诊断/验证；`edit` 永不 halt 的既有原则保持。
- 需要配置开关与阈值，避免阻断正常首次创建文件；对"旧内容与新内容实际相同"以及 G1 拒绝已有路径不要重复计数。

### P4：收尾与终止细节
- 修复/确认 `haltTurnOnDeny` 通过 `agent/pre-step` 返回 reject 导致 dsh 非零退出、适配器记 `terminated_by: error` 的问题（或让适配器区分"守卫主动结束"与真实错误；不要把通过的任务记成 error）。
- 复核 G5 掩码退出码修复与 G11 诊断探针修复在真实轨迹上的表现；检查是否还需要把 `; rm`/管道/`||` 之外的掩码形式（换行多命令、`&&` 后清理）纳入。
- 可根据时间补 G13：资源/性能边界（检测 `Killed`/OOM/exit 137、引导按最大规模+余量验证）与 G12 误报统计；但不要膨胀范围导致 P1–P3 做不完。

### 验证与交付
- 单测：`npm test`（plugin + adapter）与 `npm run build` 全绿；新建规则测试文件遵循现有 `test/*.test.ts` 风格（合成调用序列、不联网）。
- 干跑与冒烟：把 `plugin/lib` 同步到 `E:/tmp/dsh-bench/home/profiles/headless/node_modules/dsh-angel/lib`，`DSH_HOME='E:\tmp\dsh-bench\home' cmd //c "dsh --profile headless --dump-config" | grep -n "dsh-angel"` 可见配置与新增参数。
- 实测（付费/千问 token plan 前先确认；一次只跑一个条件、不并发；累计 ≤ 4 轮三题，超出先问用户）：建议用此前失败题 `py-bowling,py-pov`（及/或 `js-transpose,js-alphametics,py-pig-latin`）串行跑小样本；流程见下面命令；记录通过数、总调用数、相同签名重复（全参/key400）、A/B 交替、交付物存在性、守卫事件逐条可解释。
- 每次运行后：`reconcile.py` 对账（missing none）、`secret-scan.py` 扫运行目录+隔离 home+代理目录+`dsh-angel` 仓库（命中 0）；退出后关闭代理（`netstat -ano | grep ':8123'` + `taskkill`）。
- 文档：更新 `README.md`（机制/配置/实测）；向 `cherryX/docs/community-harness-mechanisms.md` **末尾只追加**署名小节（如附录 H，写清实测结论与限制）；不修改 cherryX 其它文件。
- 桌面版：若修改插件，重新构建并同步 `plugin/lib`（+`package.json`）到 `C:/Users/Jerry/.dsh/profiles/desktop/node_modules/dsh-angel/`；如改 `cordis.patch.yml` 先备份并问用户。桌面版默认用 Git Bash（已确认），不要改成 pwsh。
- git：仓库内小步提交（conventional commit）；push/建远程/改 remote 前如需登录先问用户。最终报告提交历史、配置差异、测试结果、已知限制。

## 基准运行命令（复用既有配方，改配置前先问）

```bash
# 1) 起计量代理（真实密钥只进代理进程；后台运行且 disable_timeout=true，避免 600s 被杀）
bash E:/tmp/dsh-bench/start-proxy.sh <label>

# 2) 确认插件在隔离 headless profile 中生效
DSH_HOME='E:\tmp\dsh-bench\home' cmd //c "dsh --profile headless --dump-config" | grep -n "dsh-angel"

# 3) 串行跑小样本（任务文件/配置按需要的 label 放到 results/）
export POLYGLOT_WORK=E:/tmp/polyglot-work
E:/tmp/polyglot-work/polyglot-runner.exe run \
  --agent "E:/Desktop/创作/cherryX/dsh-angel/adapter/dsh-angel-adapter.cmd" \
  --tasks py-bowling,py-pov --skip-validate --label <X> \
  --out E:/tmp/polyglot-work/runs/<X> \
  --api-base http://127.0.0.1:8123/v1 --model deepseek-v4.1-flash-1214

# 4) 汇总 / 明细 / 对账 / 密钥扫描
python -I E:/tmp/dsh-bench/dshstats.py E:/tmp/polyglot-work/runs/<X> --summary
python -I E:/tmp/dsh-bench/dshdetail.py <transcript> --tests --repeats --edits
python -I E:/tmp/dsh-bench/reconcile.py E:/tmp/polyglot-work/runs E:/tmp/dsh-bench/proxy/calls-<label>.jsonl <X>
python -I E:/tmp/dsh-bench/secret-scan.py <运行目录> E:/tmp/dsh-bench/home E:/tmp/dsh-bench/proxy E:/Desktop/创作/cherryX/dsh-angel
```

## 纪律（每步遵守）

- **密钥铁律**：agent 进程环境只允许占位符 `bench-proxy-holds-the-key`；真实密钥只在计量代理进程；密钥值不写入文件/日志/对话；发现真实密钥在适配器 env 直接拒绝启动；用完按上面的 secret-scan 扫描。
- **环境隔离**：实验只用 `DSH_HOME=E:/tmp/dsh-bench/home` 的 headless profile；不要动 `C:/Users/Jerry/.dsh/`（桌面 profile 需改动时先备份 `cordis.patch.yml` 并征得用户同意）；配置 `E:/tmp/dsh-bench/` 改前先问。
- **套餐条款**：千问 token plan 只允许小样本、不能并发（一次只跑一个条件）；全量 105 题必须走 DeepSeek 官方 key 且开跑前先问用户。
- **边界**：`E:/Desktop/创作/cherryX/` 除机制文档末尾署名小节外对项目只读；`_reference/` 只读（不要在参考仓库里跑会写索引的 git 命令）；不要在 `devtools/dsh-guard/` 上改（并行工作线）。
- **决策先问用户**：实验设计变更、花钱/全量运行、换 key、push/建远程、装/改桌面版、提交 cherryX 侧内容。
- **Windows/Git Bash 陷阱**：PowerShell 用 `pwsh` 7.x；python 用 `python -I`（中文输出加 `-X utf8`；宿主脚本不要用 `python3`，只有适配器给 dsh 子进程提供 python3 垫片）；路径用 `E:/...`；前台 `sleep ≥ 25 秒` 禁止；大目录 `du/find` 会超时；Git Bash 里 dsh 用 `cmd //c "dsh …"`；npm 用 `registry.npmmirror.com`；后台任务 `run_in_background=true` + `disable_timeout=true`；停代理用 `netstat -ano | grep ':8123' | grep LISTENING` + `taskkill //PID <pid> //F`（`TaskStop` 可能阻塞）；并行子代理 ≤ 2–3 个。
- **语言**：对用户用中文汇报，文件引用用完整路径或 workspace 相对路径（外部文件用绝对路径）。

## 验收标准

1. P1–P4 按实现情况完成（或对 dsh API 无法支持的部分给出明确证据与替代方案），每条新机制有单测（触发/放行/误报放行/关闭），`npm test` 与 `npm run build` 全绿。
2. 隔离 headless profile 的 `--dump-config` 能看到插件及新配置；小样本运行结果与守卫事件逐条可解释；`reconcile.py` missing none、`secret-scan.py` 命中 0。
3. README 与机制文档追加署名小节更新；桌面版插件文件同步（配置改动已备份并告知）；提交历史清晰，push 状态向用户报告。
