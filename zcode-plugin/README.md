# Reporter reminder（ZCode 插件 · Rust）

基于 ZCode Hook 协议的汇报提醒插件。v0.3.0 起，每条已落盘的助手回复计一轮思考，无论是否调用工具；默认每满 5 轮提醒一次，下一条回复先写三行检查点再继续原任务。每次 Hook 直接执行原生 Rust 二进制 `bin/reporter-hook.exe`，不启动 Node、不常驻 daemon、不开放网络端口。

## 安装

1. 在 ZCode 中打开 **插件市场 → 添加 → 添加插件市场**。
2. 填入 GitHub 仓库 `Mng12345/reporter`，确认风险提示后添加。
3. 在 **个人** 分段找到 `reporter-reminder`，更新或安装 `0.3.0` 并启用。
4. 新开会话；已打开的会话可发送 `/reload`。

插件包当前直接提供 Windows x64 预编译二进制，不需要目标机器安装 Node.js。其他平台需从源码构建：

```powershell
cargo build --release --manifest-path zcode-plugin/Cargo.toml
Copy-Item zcode-plugin/target/release/reporter-hook.exe zcode-plugin/bin/reporter-hook.exe -Force
```

`Cargo.toml`/`Cargo.lock` 固定依赖；release 构建使用优化、LTO 和 strip。Rust 源码主要位于 `src/`。

## 它做什么

- `UserPromptSubmit`：真实用户提交新请求时，清零当前会话的轮次、提醒状态与已计回复标识。
- 工具事件 `PreToolUse`、`PostToolUse`、`PostToolUseFailure`：把当前 `tool_use_id` 对应到所属助手消息。只要该助手消息尚未计过，就加 1 轮；同一消息的多个并行工具只计一次。优先只读查询 ZCode 本地数据库的 `part.data.callID → message_id`，数据库不可用或未命中时再尝试 `transcript_path`。回退 transcript 的 `id:` 键会归一成同一 `zcode-db:` 标识，避免与数据库路径重复计轮。
- `Stop`：**新口径的必要环节**。模型只发纯文字最终答复时不经过任何工具事件，因此在 `Stop` 只读查询数据库，取当前会话最新一条 `role=assistant` 的消息；若它尚未计过就加 1 轮。最终回复如果带工具，工具事件已经计过同一条消息，`Stop` 不再重复计数。之后若到点，返回 `decision: "block"` 与三行提醒，让模型再回复一条。
- 提醒文案告诉模型：每条助手回复计 1 轮，无论是否调用工具；满轮后在下一条回复开头先写检查点，再继续原任务。`PreToolUse` 等工具事件在到点时通过 `hookSpecificOutput.additionalContext` 注入提醒。
- **汇报回复也计轮**：`Stop` 触发后模型写的那条检查点回复同样落盘为新的助手消息，下次 `Stop` 会把它加 1 轮。默认第 5 轮提醒，汇报回复是第 6 轮；累计到第 10 轮再提醒。间隔 2 时第 2 轮提醒、第 3 轮汇报计轮但不立即再次到期。最小间隔为 2，不会自触发死循环。
- 会话状态写入 ZCode 分配的 `ZCODE_PLUGIN_DATA`，按会话 ID 的 SHA-256 命名；不记录对话正文、不访问网络。Hook 进程出错时 fail-open，不拦截工具或任务。

**兼容性限制**：SQLite 的 `message`/`part` 表、`data` JSON 的 `role`/`callID` 以及 Hook `Stop` 的调度都不是稳定公开契约。若未来 ZCode 改变内部 schema，或终于填充官方 `transcript_path`，需按实际客户端重新核对查询和去重路径。

## 配置与升级

`plugin.json` 通过 `userConfig.interval` 声明「提醒间隔（思考轮）」，默认 `5`，要求大于 1 的整数。运行时会读取 `--interval`（清单里尝试绑定 `${user_config.interval}`）、`CLAUDE_PLUGIN_OPTION_INTERVAL`、`ZCODE_PLUGIN_OPTION_INTERVAL`、`REPORTER_REMINDER_INTERVAL`，最后读取插件数据目录下可选的 `settings.json` 的 `interval`；1、0、负数、小数或非数字均无效，最后退回 `5`。

可用环境变量 `ZCODE_REPORTER_DB_PATH` 覆盖默认的 ZCode 数据库路径，用于非标准数据目录或测试。

状态文件格式版本升为 `2`，仍是同目录下同名的 JSON：`version: 2`，字段 `round`、`lastRemindedRound`、`lastCountedMessageKey`。v0.2.0 写下的 `version: 1` 状态视为不兼容，加载时告警并丢弃，当前会话从零重新计数；不迁移旧轮数。

## 自动验证状态（v0.3.0）

已验证：

- `cargo test`：22 项通过（12 项单元测试 + 10 项集成/CLI 测试）。
- 单元测试覆盖：提醒文案六行契约；间隔 2 有效、1/0/小数/非数字无效并退回 5；状态 v2 往返且 v1 不兼容从零开始；SQLite 工具调用归属并行去重；只找目标会话最新助手消息，不会把用户消息当成最终回复；transcript 不同回退标识不会因归一化而误去重。
- 集成测试覆盖：第五轮提醒；每条助手消息只计一次；无工具最终纯文字回复由 `Stop` 计入并在第 5 轮产生提醒；第 6 轮汇报回复计轮后第 10 轮才再提醒；间隔 2 时第 3 轮汇报不立刻再触发；`PreToolUse` 与 `Stop` 对同一条带工具的回复不重复计数；无数据库时 `Stop` 仍可对已计轮数到点提醒；`UserPromptSubmit` 仅重置本会话；空 transcript 时的数据库回退；CLI 协议与坏输入 fail-open。

**尚待在真实 ZCode 客户端验证（v0.3.0 的关键门槛）：**

- ZCode 4.2.0 是否对 reporter 插件实际调用 `Stop`。v0.2.0 时期本机多日日志未见 reporter 的 `Stop` 记录，因此不能从自动测试推断真机已生效。
- `Stop` 触发时，最终助手消息与 `role=assistant` 是否已写入 SQLite 并可见。
- `Stop` 返回 `decision: "block"` 后，ZCode 是否继续生成一条新回复；该汇报回复落盘后是否再次调用 `Stop` 并被计为下一轮（默认第 6 轮），而不会立刻再次拦截。
- 从插件市场更新后，`${ZCODE_PLUGIN_ROOT}` 执行、`${user_config.interval}` 展开或回退、`additionalContext` 的可见性，以及子代理是否触发这些 Hook；这些沿用 v0.2.0 尚未全部完成的验收项。

若真机不调用 `Stop` 或 `Stop` 时数据库没有最终回复，则本版无法兑现「纯文字最终答复也计轮并汇报」，需要显式降级或另行设计，不能宣称已完整支持。

## 测试与构建

```powershell
cargo fmt --manifest-path zcode-plugin/Cargo.toml --check
cargo test --manifest-path zcode-plugin/Cargo.toml
cargo clippy --manifest-path zcode-plugin/Cargo.toml --all-targets -- -D warnings
cargo build --release --manifest-path zcode-plugin/Cargo.toml
```

在仓库根目录还可运行 `npm test`（共享脚本一致性 + DSH tests + `cargo test`）。运行 `cargo` 需要 Rust 工具链在 `PATH` 中。
