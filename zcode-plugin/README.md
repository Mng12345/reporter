# Reporter reminder（ZCode 插件）

基于 ZCode 官方 Hook 协议的汇报提醒插件：每个会话独立统计「含工具调用的助手回复」，默认每 5 轮在模型下一次回复前补充一条三行检查点提醒。它是 `@mng12345/reporter` 之外的可选插件，不修改 `SKILL.md`，也不要求先安装该技能。

## 安装

1. 在 ZCode 中打开 **插件市场 → 添加 → 添加插件市场**。
2. 填入 GitHub 仓库 `Mng12345/reporter`，确认风险提示后添加。
3. 在 **个人** 分段找到 `reporter-reminder`，安装并启用。
4. 新开会话；已打开的会话可发送 `/reload`。

插件 Hook 使用 `type: "process"` 启动 `node`，因此目标机器的 `PATH` 中需要可用的 Node.js。

## 它做什么

- `UserPromptSubmit`：真实用户提交新请求时，清零当前会话的轮次与提醒状态。
- `PreToolUse`：读取 ZCode 传入的临时 `transcript_path`，把当前 `tool_use_id` 对应到所属助手消息；同一条助手消息只在第一次见到时计 1 轮，并行工具调用不会重复计数。到点后以 `hookSpecificOutput.additionalContext` 返回提醒。
- `PostToolUse` / `PostToolUseFailure`：当 PreToolUse 阶段尚无法识别消息时补记；失败的工具调用同样属于含工具调用的助手回复。
- `Stop`：若仍到点未提醒，返回 `decision: "block"` 与 `reason`，让 Agent 继续一轮写检查点；提醒后即标记，不会重复阻断。
- 会话状态写入 ZCode 分配的 `ZCODE_PLUGIN_DATA`，按会话 ID 的 SHA-256 命名；不记录对话正文、不访问网络、不读取凭据。Hook 进程出错时 fail-open，不拦截工具或任务。

## 配置

`plugin.json` 通过 `userConfig.interval` 声明「提醒间隔（轮）」，默认 `5`。运行时会读取 `--interval`（清单里尝试绑定 `${user_config.interval}`）、`CLAUDE_PLUGIN_OPTION_INTERVAL`、`ZCODE_PLUGIN_OPTION_INTERVAL`、`REPORTER_REMINDER_INTERVAL`，最后读取插件数据目录下可选的 `settings.json` 的 `interval`；无效值退回 `5`。

## 验证范围（v0.1.0）

已验证：

- 纯规则与 DSH 版共用同一份源码，DSH 原有 19 项测试全部通过。
- ZCode 适配层 12 项测试通过：模拟 Hook stdin/stdout、`transcript_path` 助手消息去重、并行工具、失败工具、用户清零、多会话隔离、Stop 兜底、损坏状态 fail-open、CLI 协议与非法 JSON、清单结构。
- `npm test`：31/31 通过。

**尚待在真实 ZCode 客户端中验证**：

- ZCode 实际生成的临时 transcript JSONL 是否采用本实现已识别的消息/工具块结构，以及并行工具调用时 `tool_use_id` 的事件顺序。
- 真实运行中 `userConfig.interval` 是否会替换 Hook 参数里的占位符，或需要环境变量/`settings.json` 回退。
- `additionalContext` 在 ZCode UI 中是否显示为用户可见消息；官方文档只保证它进入模型上下文。
- 子智能体是否触发这些 Hook、它们的 `session_id` 是否独立。

若日志出现 `could not resolve the assistant message for this tool call from transcript`，说明当前客户端 transcript 格式与 `lib/transcript.mjs` 的适配不同；应先修正适配并用真实会话重新验证，不应直接把它当作完成。

## 测试

在仓库根目录运行：

```powershell
npm test
```

只运行 ZCode 测试：

```powershell
node --test "zcode-plugin/test/*.test.mjs"
```
