# dsh-angel

DeepSeek Harness（dsh 0.3.0-rc.4，Cordis 微内核）的**循环守卫与完成裁决插件**，独立 TypeScript 项目。

## 目标

把社区 harness 的循环控制机制做成一个 dsh Cordis 插件：

- 开源机制（已实现原型，见 cherryX `devtools/dsh-guard/`，本轮移植进来继续）：angelX 的四层循环控制（相同调用熔断、A/B 周期检测、无产出连击、停止检查点）+ 绿即收尾；
- 闭源轨迹尸检的增量（本轮新增）：tunc 的差分验证纪律、arcus 的交付物门与值断言 check（判据见 cherryX `docs/community-harness-mechanisms.md` 附录 B/C）。

## 技术栈

- **TypeScript 全栈**（用户 2026-12-19 指定，不再用 Go）：插件包 + 基准适配器 + 分析脚本全部 TS。
- Node ≥ 22，vitest 测试，npm 走 `registry.npmmirror.com`。

## 与 cherryX 的关系

- 本仓库是独立 git 仓库（在 cherryX 目录之下但被其 `.gitignore` 排除），**只读本仓库外的一切**：机制证据、探针结论、基准配方都引用 cherryX 的文档，不回写除追加小节以外的内容。
- cherryX 侧参照物：`docs/community-harness-mechanisms.md`（机制文档）、`docs/prompts/prompt-c-dsh-guard-plugin.md`（前一轮任务书）、`docs/mechanism-porting.md`（设计稿）、`devtools/dsh-guard/`（前一轮 TS 插件原型，移植来源）、`devtools/dshadapter/`（Go 适配器，只读作行为规格）。

## 任务书

`cherryX/docs/prompts/prompt-d-dsh-angel-trajectory-refinement.md`（提示词 D）。
