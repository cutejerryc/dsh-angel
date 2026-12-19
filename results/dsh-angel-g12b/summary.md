# dsh-angel-g12b（G5 掩码退出码 / G11 诊断探针 / Git Bash python3 垫片修复后复测 py-bowling、py-pov）

- 条件：千问 token plan `deepseek-v4.1-flash-1214`，temp 0 / 关思考 / max_tokens 8192，隔离 `DSH_HOME=E:/tmp/dsh-bench/home`，串行；配置 `results/headless-cordis.patch.g12b.yml`（同 g12，G11 `probeStreak:4, denyProbes:true`）。
- 结果：**2/2 通过**：py-bowling P/17（31 passed；之前 13 failed/21）；py-pov P/10（15 passed；之前 7 failed/24）。调用合计 27（中位 13.5），输入 0.51M（缓存 93%），输出 7k，agent 1.4 min。
- 守卫事件 14 条：adapt stepLimit 20/24；py-bowling g11 red-streak×1、edit-thrash×3、final-mile×1、g5 conclude（`python -m pytest -q`，assertionsChecked 1）step17；py-pov edit-thrash step6、g5 conclude step8 + g7 steer step8、g5 conclude step10（均 assertionsChecked 1）。G11 未再误拒诊断探针；本轮无掩码退出码假绿。
- 对账：reconcile.py missing: none（每任务多 1 条会话标题请求 1117/916 tokens）；secret-scan.py 命中 0。
- 说明：端点 temp 0 非严格确定，g12→g12b 通过率变化同时包含修复与采样波动；修复由 `plugin/test/fixes.test.ts`（4 项）与 `adapter/test/adapter.test.ts`（shim 1 项）单测覆盖。
