

## P1–P4：写后验证门、整文件重写保护、上下文去重收据与优雅收尾（2026-12-19 续作）

本轮在既有 G1–G12 之上完成 P1–P4。三项新开关默认关闭；P4 只在开启 `g1.haltTurnOnDeny` 时生效。代码在 `plugin/src/{config,engine,messages,index}.ts` 与 `adapter/src/{accounting,adapter}.ts`，新测在 `plugin/test/{p1p3,p4,dedupe}.test.ts` 和 `adapter/test/adapter.test.ts`。

- **P1 写后验证门**（`g5.verifyAfterEdit`，`g5.verifyGateMaxBlocks` 默认 2）：成功 edit/write 后由 `tools/post-execute` 注入 `g5/notice/verify-after-edit` 完整句提醒；命令提示优先用上次验证命令，否则按工作区文件推断（pytest -q / npm test / go test ./... / cargo test）。`tools/pre-execute` 在下一次编辑前要求至少一次真实验证尝试（绿、红或 broken 均可解锁；被拒调用不算），最多拒绝 `verifyGateMaxBlocks` 次避免死锁；`agent/turn-stopping` 对未验证编辑发 `g5/steer/verify-before-finish`，并抑制 G4 的重复 `edited-untested` 以及 G11 `postEdit` 重复提示。开启后，编辑后的首个退出码 0 且通过 G5/G9 裁决的验证可绕过 `requirePriorFailure`，沿用 `tools/execute` 的“`await next()` 之后调 `exec.concludeTurn()` 并返回 `{...result}`”路径收尾。
  - DSH 0.3.0-rc.4 的 `tools/post-execute` 只能改当前结果 content 或附加 `additionalContexts`，不能从 hook 发起一个新的 bash 工具调用；因此“自动测试”落为明确提醒 + 强制先验证门，而不是 hook 内执行命令。
- **P2 尾部只读结果收据化**（`contextDedupe`，默认关；`minBytes:200`, `minRepeats:3`, `maxBytes:262144`, `maxEntries:64`）：`read/read_file/glob/grep` 的字节完全相同的只读结果自第 3 次出现起，仅把本次新增的尾结果 content 替换成短收据（含首次调用序号、工具、步、hash 前 16 位、出现次数）；第一份全文保持不变。先比 SHA-256 再做逐字节比较，哈希碰撞/内容差异保留两份；只改当前 `tools/post-execute` 的新结果，不改写旧历史，缓存前缀稳定。
  - 没有伪称“重写整段请求历史”：0.3.0-rc.4 的 `agent/pre-step` 只拿 `claimed` inbox 消息（`dsh-agent-loop/lib/index.js:719-731`），`agent/request` 只返回请求配置（同文件 1005-1010），没有暴露可安全改写的完整请求历史。替代是既有 G1/G2/G11 拒绝/收束动态 + Smart Fold + 上述 tail-only 收据。
- **P3 反盲写**（`g11.rewriteGuard` 默认关；`rewriteLimit:2`, `rewriteSimilarity:0.9`）：同一文件自上次绿验证后的成功 `write` 计数；达到阈值且自上次 write 后没有真实验证尝试时拒绝；与上次 write 内容相似度（行多重集与字符 4-gram Jaccard 取大）≥ 阈值时拒绝，提示改用 `edit`。首次创建不受影响，`edit` 不会被该门拒绝；G1 先裁决，同一调用不会重复记 G1/P3 两笔拒绝，被拒 write 不增加计数。任意真实验证尝试解锁一次（limit 路径），绿验证清零计数。
- **P4 优雅收尾与错误区分**：`haltTurnOnDeny` 不再在 `agent/pre-step` 直接 `reject`，而是先给模型发一条 `STOP NOW` steer 消息（`source.kind=dsh-angel-halt`，要求不再调工具并给最终答复）；模型若再次触发待决 halt，才退回 `{kind:'reject'}` 硬拒绝。软停后本轮 `agent/turn-stopping` 不再发 G4/G7/G8/G12/G5 steer，避免重新打开已停回合。适配器 `Accounting` 读取 `dsh --json` 的 `status/turn_end.reason.kind`：硬 `blocked` 记为 `terminated_by: guard-blocked`（退出 0、无 error），真实非零退出仍为 `error`（退出 1）。G5 `verificationStatusMasked` 增补换行多命令与后台 `&`（忽略引号、heredoc、重定向与本行注释），`&&` 后清理命令仍安全放行。G11 `denyProbes` 的 pre-execute 现在放行项目 import/诊断命令（执行前无法知道输出是否新颖）；`onResult` 对新结果清零、对重复结果照常累计，下一条普通探针仍会被拒。
- **测试与构建**：插件 106 项（新增 p1p3 11、p4 6、dedupe 4、fixes 诊断预算 +1） + 适配器 9 项全绿；`npm run build` 通过。所有新规则均覆盖触发、放行/误报放行、配置关闭。对既有 g12b 轨迹复核：`py-bowling` 5 次验证调用、`py-pov` 4 次验证调用，均无真正的 mask 假绿（`py-bowling` 唯一含换行的命中是 heredoc 正文，已被 `stripHeredocBodies` 剥离）；g12b 无 `g11/deny/probe-denied`，本轮两次小样本的 `probe-denied` 已逐条复核（见下）。
- **隔离与干跑**：`plugin/lib` 已同步到 headless profile（`E:/tmp/dsh-bench/home/profiles/headless/node_modules/dsh-angel/lib`）与桌面 profile（`C:/Users/Jerry/.dsh/profiles/desktop/node_modules/dsh-angel/lib`；旧 lib 备份在 `C:/Users/Jerry/.dsh/profiles/desktop/dsh-angel-lib.bak-20261219-p1p3`，未改桌面 `cordis.patch.yml`）。`DSH_HOME=E:/tmp/dsh-bench/home dsh --profile headless --dump-config` 可见 `dsh-angel` 和 `verifyAfterEdit`、`verifyGateMaxBlocks`、`rewriteGuard`、`rewriteLimit`、`rewriteSimilarity`、`contextDedupe`、`minBytes`、`minRepeats`。
- **小样本** `dsh-angel-p1p3`（千问 token plan `deepseek-v4.1-flash-1214`，temp 0/关思考，隔离 headless，串行 1 轮 2 题；配置 `results/headless-cordis.patch.p1p3.yml`；产物 `results/dsh-angel-p1p3/`）：**1/2**，`py-bowling` PASS（20 calls，31 passed），`py-pov` FAIL（25 calls，5 failed/10 passed）；合计 45 calls、0.89M input（96% cached）、13.3k output、1.8 分钟；两题 `agent_exit:0`、`terminated_by:completed`。39 条守卫事件：`g5` 写后验证提醒 9、`verify-before-edit` 1、`g5/conclude` 1、`verify-before-finish` 1；`g11` rewrite-similar 2、edit-thrash 3、red-streak 2、probe-spiral 1、probe-denied 1、final-mile 2；`g1` deny 1 + halt-turn-on-deny 1（`stopMode:steer`）；G2 cycle 1；G3 自适应 2/warn 1/strong 1/conclude 3；G4 steer 2；G7 steer 2；budget 2；`contextDedupe` 0（本样本无达到 200B/3 次阈值的重复只读结果，由单测覆盖）。事件逐条见 `results/dsh-angel-p1p3/summary.md`。
  - 首轮实跑在“软停后抑制 turn-stopping 重开”修复前完成：`py-bowling` step17 软停后 G4 looping steer 仍重开了回合，模型继续至 step20。随后已补 `softHaltSent` 抑制与 `plugin/test/p4.test.ts` 用例（当前 106 项插件单测全绿）。
- **追加复测** `dsh-angel-p1p3b`（修复后，配置 `results/headless-cordis.patch.p1p3b.yml`，仅 logPath 与 p1p3 不同；产物 `results/dsh-angel-p1p3b/`）：**1/2**，`py-bowling` FAIL（21 calls，1 failed/30 passed），`py-pov` PASS（17 calls，15 passed）；合计 38 calls、1.09M input（95% cached）、16k output、2.0 分钟；两题 `agent_exit:0`、`terminated_by:completed`。26 条事件：g5 verify-after-edit 7、verify-before-edit 1、conclude 2；g11 edit-thrash 1、red-streak 1、probe-spiral 1、probe-denied 1、final-mile 1；g1 deny（consecutive-error，edit）2、g6 thrash 1；g3 config 2/warn 1/stalled 1/conclude 1；g7 steer 1；budget 2；`contextDedupe` 0。关键确认：`py-bowling` step4 未验证 edit 被 P1 拒（block 1/2）后验证；step20 进入 stalled、step21 `g3/conclude/stalled-reject` 以 `stopMode:steer` 软停，此后**没有**任何 G4/G7/G5 stop-checkpoint steer，回合直接 `completed`/exit 0，验证了软停重开抑制。`py-pov` step16 的 heredoc 差分诊断脚本被 G11 `probe-denied` 拒，暴露出 pre-execute 在执行前看不到输出新颖性的缺口（该轮在此缺口修复前完成，py-pov 仍通过）；随后已修复为项目诊断命令放行、重复结果继续累计，并新增/更新 `fixes` 单测（插件 106 项全绿）。
- **对账与密钥**：两轮 `reconcile.py` 均 `missing: none`；每任务仅多 1 条会话标题请求（1117/916 tokens）；`secret-scan.py` 对 p1p3 扫 1695 文件、p1p3b 扫 1740 文件均命中 0；两轮代理均已关闭，8123 无监听。

## G11：来自社区榜单 harness 的非收敛守卫（2026-12-19，社区方案跟进轮）

按用户要求，从 https://arena.frontierharness.org/ 的 community 类 harness 中按"各参与模型上的分数 / 花费 / 时间"筛选机制来源，并结合公开轨迹与源码分析：

- 榜单汇总（All models：pass / $/题 / 秒/题 / 模型数）：`tunc-cli` 0.960 / 0.0184 / 254s（1 模型，闭源）、`dwoagent` 0.920 / 0.060 / 696s、`arcus` 0.910 / 0.195 / 347s（5）、`deepai-health-expert-work` 0.900、`angelx` 0.895 / 0.145 / 435s（6，MIT）、`andorra-code` 0.888 / 0.160 / 285s（5，最快之一，闭源但 `@andorra-labs/code` npm 包含可读编译 JS）、`pi-prime` 0.875 / 0.037 / 371s（2，Apache-2.0）、`flywork` 0.873、`suzent` 0.870（Apache-2.0）、`hya` 0.857（MIT）、`nomos` 0.856（适配器 gist）。1214 榜：`tunc-cli` 0.96（$0.018/254s）、`angelx` 0.91（$0.016/233s）、`hya` 0.89（$0.0095/491s）。已有源码在 cherryX `_reference/` 的：angelX、pi-prime、suzent、hya、nomos-adapter（不重复下载）；本轮新取：`@andorra-labs/code@0.1.28`（`E:/tmp/andorra-npm/package`）与 kimi-k3 的 100 条公开轨迹（`E:/tmp/tunc-traj/andorra/`；steps 1369、calls 1489、相同签名重复 30、`prepare_finish` 89 次）。
- 采用/吸收的机制与出处：
  - **Andorra Code 0.1.28**（`dist/src/cycle-detector.js`、`tool-failure-tracker.js`、`decision/checks.js`、`FactContinuations.js`）：`shell_churn`（连续无工作区编辑的 shell 步）、`edit_thrash`（同文件自上次通过验证后的编辑数 + cooldown，含 inline shell patch）、周期 1/2/3 循环、同签名失败上限 3、"Do not repeat the same arguments — inspect the error"、测试摘要解析（`testRunVerdict`）、显示管道剥离（`stripOutputFilter` / `replayableTestRun`，`head/tail/grep/sed -n/cat` 不改变测试运行身份）、空测试运行不算绿（`hasEmptyTestRunSummary`）。
  - **angelX（MIT）**（`cockpit/src/agent/harness/book/d3456_advisories.rs`、`v_verification.rs`）：`RED_STREAK`（3 连失败 → VERIFICATION RECOVERY）、`FINAL_MILE`（临近回合上限的收尾提示）、`POST_EDIT`（首次编辑后的逻辑复核）。其 0.1.6 注释明确记录：DeepSeek polyglot 上"只用完整句子的建议、不停止不拒绝"解出 26/26，而把同样提示压缩成短标或改成拒绝的构建在难题上败给探针循环——因此 G11 的 probe-spiral 默认**只建议**（`denyProbes: false`），基准配置显式开启拒绝。
- 新增规则（`plugin/src/{config,engine,messages}.ts`，`plugin/test/g11.test.ts`）：
  - `g11` probe-spiral：连续非编辑/非验证调用达到 `probeStreak`（默认 8，基准 4）发完整句子建议；`denyProbes=true` 时随后拒绝非验证、非编辑 shell 探针（`g11/deny/probe-denied`，不计入 G1）；read/edit/write/验证仍放行。`looksMutatingShell` 会剥离 heredoc 正文与引号串（修复 `=>` 被误判为重定向导致探针循环漏检）。
  - `g11` edit-thrash：每个文件自上次通过验证后的成功编辑计数，达到 `editThrash`（默认 4，基准 3）后每 `editThrashCooldown` 次再提醒"STRATEGY RESET REQUIRED…"，通过验证清零。
  - `g11` red-streak：连续 `redStreak`（默认 3）及其倍数次失败验证发 VERIFICATION RECOVERY 提示。
  - `g11` final-mile：g3 开启时在 `step >= stepLimit - finalMileSteps` 每回合一次收尾提示。
  - `g11.postEdit` / `g11.filteredFailureNotice`（默认关，可配）：POST_EDIT 逻辑复核提示；失败验证输出被 `| head/tail/grep/sed` 截断时提示重跑无管道命令读取期望/实际差异。
  - G5 归一化：`normalizeVerificationCommand` 剥离 `cd … &&`、`2>&1` 与显示管道；`verificationFamily` 识别 pytest/unittest/npm-test/vitest/jest/mocha/node-test/go-test/cargo-test；换管道后的绿跑仍算"先前红过"；exit 0 但 0 tests 判红；首次绿只有配置的 G9 值断言通过才收尾（`assertionsChecked > 0`）。
  - G1 改进：同签名重复且上次已报错 → 针对性拒绝（`details.kind=consecutive-error`）不 halt；编辑类工具（edit/write/apply_patch…）永不触发 `haltTurnOnDeny`（只拒绝，允许模型改正）。
- 单测：插件 70 项（engine 21 + rules 16 + p2 15 + g11 18）全绿；适配器 7 项全绿。

### 记录错题复测（千问 token plan `deepseek-v4.1-flash-1214`，temp 0/关思考，隔离 headless profile，串行）

目标集：上一轮 15 题运行中失败的 5 题（`js-alphametics, py-bowling, py-pig-latin, py-pov, js-transpose`）。守卫配置见 `results/headless-cordis.patch.g11.yml`（G1–G10、budget、smartFold、自适应 stepLimit 同 P2；g11 `probeStreak:4, denyProbes:true, editThrash:3, cooldown:2, redStreak:3, finalMileSteps:4, postEdit:false, filteredFailureNotice:false`；`repeat-tool-reminder disabled:true`）。中间变体 `results/headless-cordis.patch.g11d.yml` 试了 `stepLimit base 12 / probeStreak 6 / denyProbes false / editThrash 4 / postEdit+filteredFailure on`。

| 运行（label） | 题集 | 通过 | 调用合计 | 相同签名重复（全参 / key400） | 结果明细 |
|---|---|---|---|---|---|
| `dsh-angel-g11b` | 5 题 | **2/5** | 49 | 12 / 15 | alphametics P(5, 9 passed)、pig-latin P(10, 22 passed)、bowling F(7, G1 在重复 write 上 halt)、pov F(10, 同上)、transpose F(17, 4 failed/9 passed) |
| `dsh-angel-g11c` | 3 题 | **1/3** | 47 | 10 / 12 | pov P(9, 15 passed)、bowling F(21, 20-21 failed，G11 probe-denied 后 G3 收尾)、transpose F(17, 4 failed/9 passed) |
| `dsh-angel-g11d` | 5 题 | **1/5** | 103 | 23 / 41 | alphametics P(17)、pig-latin F(22, 2 failed/20 passed)、pov F(27, 11 failed/4 passed，18 连探针)、bowling F(19)、transpose F(18, 5 failed/8 passed) |
| `dsh-angel-g11e` | 3 题（最终代码复验） | **0/3** | 60 | 15 / 17 | alphametics F(15, 7 failed/2 passed)、pig-latin F(21, 2 failed/20 passed)、pov F(24, 10 failed/5 passed) |

- 同配置复跑并不稳定：`js-alphametics`、`py-pig-latin`、`py-pov` 各自在 g11b/g11c 中通过过一次，但 g11e（最终代码、同一 g11 配置）三题全败；对比 transcript 可见同一题在 temp 0 下第 3 步起模型生成内容就不同（例如 alphametics 的首次 write 内容不同），说明该端点并非严格确定性，剩余通过率受模型采样波动主导。所有 5 题在四轮中至少 3 题（alphametics、pig-latin、pov）曾通过；`py-bowling` 与 `js-transpose` 四轮全败。
- 守卫事件（逐条可解释，详见各 `results/dsh-angel-g11*/guard-events.jsonl`）：g11b 12 条（5 次 edit-thrash、2 次 red-streak、1 次 final-mile、2 次 g1/conclude/halt-turn-on-deny、1 次 g5/conclude 等）；g11c 10 类共 24 条（含 `g11/deny/probe-denied` step21、`g11/notice/red-streak` 3、`g11/notice/edit-thrash` 5、`g11/notice/final-mile` 2、`g3/conclude/stalled-limit` 3 + `stalled-reject` 1）；g11d 包含 `post-edit` 5、`filtered-failure` 4、`probe-spiral` 4（修复 `=>` 误判前的漏检仍导致了 18 连探针）；g11e 含 `g11/deny/probe-denied`（pov step16）与多次 edit-thrash/red-streak。
- 对账：reconcile.py 四轮均 `missing: none`，每任务只多 1 条会话标题生成小请求（434–1117 tokens），无其他额外请求。密钥扫描 `secret-scan.py`（g11e 运行目录、隔离 home、代理目录、仓库；另扫 g11b/c/d 运行目录）命中 0。
- 残留失败原因（代码/模型层面，非守卫误拦）：
  - `py-bowling`：模型反复把 `_frame_complete`/`_is_complete` 的单投球帧完成条件写反（`len==1` 时应是 strike 才完整），整文件重写 5 次同一缺陷且自检差分脚本写到 `/tmp`（旧 `looksMutatingShell` 因 `=>` 误判为编辑而未计 probe）；已修判据，但模型本身未收敛。
  - `js-transpose`：模型用 `npm test | grep -E "Tests:|×"` / `head` 反复截断输出，丢失 expected/received diff，转置末尾空格规则写错（4–5 failed）；filtered-failure 提示默认关（g11d 开启后模型仍过滤，且总体回归），保留为可选配置。
- 结论：本轮把社区方案中可机检的非收敛/验证纪律机制落成了代码与单测；它们能约束循环（重复调用 12–23 次/组）与提前止损，但无法补足 1214 小模型本身的算法正确性；对这 5 道边界题，通过与否在采样噪声内波动。仓库默认 `denyProbes:false, filteredFailureNotice:false, postEdit:false`（angelX 的建议优先原则），基准 patch 显式打开 probe 拒绝。


## G12：任务书契约守卫（arena 失败轨迹尸检，2026-12-19）

对 arena frontierharness 榜单（25 题 lite，16 个 community harness）及公开轨迹（angelX ds-1214 100 trials、tunc-cli ds-1214 100 trials、arcus ds-1017 100 trials、andorra kimi-k3 100 trials）做失败题对比后，归纳出四条跨 harness 共同盲区，并在 `plugin/src/{contract,messages,config,engine,index}.ts` 实现 `g12`（`plugin/test/g12.test.ts`）：

- **ground-truth-tool**：题面点名 ground truth 工具与精确 flags（如 dna-insert 的 `primer3 oligotm -tp 1 -sc 1 -mv 50 -dv 2 -n 0.8 -d 500`），失败轨迹用自写公式自检（自检 Tm 差 1.3°C，判分器 6.49°C > 5）。G12 在收尾时要求命令/产物中出现该工具名与全部 flags（词边界匹配，避免 `-d` 被 `-dv` 误命中）。
- **enumerate-all**：题面要求列出全部合法答案（chess-best-move："If there are multiple winning moves, print them all, one per line"），失败轨迹只验证"唯一 mate-in-1"而漏掉 `g2g4`。要求有穷举/枚举证据才放行。
- **numeric-threshold**：题面给出精度/性能阈值（caffe-cifar-10 ≥45%，实测 0.43；portfolio N=5000 ≥1.2×，实测 1.10×）。要求工作记录中出现该阈值字面量（按最大规模验证并留余量）。
- **unlabeled-instance**：题面只给单个 example、声明测试视频/输入不可见（video-processing）。要求出现 synthetic/generated/perturbed 等独立实例测试证据。
- 误报一律放行：无上述句式的普通题面 `parseTaskContract` 返回空；证据匹配宽松（`numeric` 只要数字出现、`enumerate`/`unlabeled` 命中关键词即可）；每个契约每会话最多 steer 一次，`g12.maxSteersPerTurn` 默认 2；`g12.enabled=false` 完全不解析。
- 同时强化 G7 `differentialSteerText`：要求遍历输入表示轴（color type、bit depth、palette、compression filter、encoding、line endings、ordering），优先用原始库/直接参考答案做独立复核，并构造第二个独立实例（不只测题给的 example）。这对应 pytorch-model-cli（angelX 0/4 ds-1214、arcus 1/4 均因解码/数值路径在少数图片翻类，tunc 4/4 做了 79 个跨位深/色彩类型/滤波器的差分测试）。
- 单测：插件 80 项（engine 21 + rules 16 + p2 15 + g11 18 + g12 10）全绿；适配器 7 项全绿；`npm run build` 通过。
