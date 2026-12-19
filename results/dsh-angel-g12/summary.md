# dsh-angel-g12（G12 + 强化 G7 后复测记录错题 5 道）

- 条件：千问 token plan `deepseek-v4.1-flash-1214`，temp 0 / 关思考 / max_tokens 8192，隔离 `DSH_HOME=E:/tmp/dsh-bench/home`，串行；配置 `results/headless-cordis.patch.g12.yml`（g11e 相同 G1–G11/budget/smartFold/adaptive stepLimit 配置 + G12 `enabled:true, maxSteersPerTurn:2`）。
- 题集：`js-alphametics, py-bowling, py-pig-latin, py-pov, js-transpose`（g11b–g11e 中全部出现过的失败题）。
- 结果：**3/5 通过**（js-alphametics P/11、py-pig-latin P/11、js-transpose P/9；py-bowling F/21 13 failed、py-pov F/24 7 failed）；总调用 76（中位 11），输入 1.49M（缓存 94%），输出 23k，agent 5.1 分钟；相同签名重复 18（全参）/ 24（key400）。
- 交付物存在 5/5；对账 `reconcile.py` missing: none（每任务多 1 条会话标题请求 434–1117 tokens）；secret-scan 命中 0。
- 守卫事件 50 条：G12 触发 0（这批 Exercism 题面不含 ground-truth flags / 全解枚举 / 数值阈值 / 隐藏实例契约句式；G12 逻辑由 `plugin/test/g12.test.ts` 10 项覆盖）；G7 steer 4 次（alphametics step3、pig-latin step8、transpose step3、bowling step20），alphametics/transpose/pig-latin 收到后编写独立差分脚本并最终通过；G11 事件含 probe-spiral/deny（pov step12）、edit-thrash 5、red-streak 3、final-mile 2；py-bowling/py-pov 由 G1 deny→halt 收尾（exit 1 被适配器记为 terminated_by error）。
- 已知守卫瑕疵：js-transpose step9 的 G5 绿发生在 `sed ... && grep ... && cp ... && npx jest diff.test.js | tail -8; rm -f ...` 上——管道与结尾 `rm` 掩盖了真实退出码（假绿），但最终判分通过 13/13；后续可把带 `; rm`/管道掩盖状态码的复合命令从 G5 绿判定中排除。
