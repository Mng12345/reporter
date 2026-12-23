# Reporter reminder（ZCode 插件 · Rust）

基于 ZCode 官方 Hook 协议的汇报提醒插件：每个会话独立统计「含工具调用的助手回复」，默认每 5 轮在模型下一次回复前补充一条三行检查点提醒。v0.2.0 起，每次 Hook 直接执行原生 Rust 二进制 `bin/reporter-hook.exe`，不启动 Node、不常驻 daemon、不开放网络端口。

## 安装

1. 在 ZCode 中打开 **插件市场 → 添加 → 添加插件市场**。
2. 填入 GitHub 仓库 `Mng12345/reporter`，确认风险提示后添加。
3. 在 **个人** 分段找到 `reporter-reminder`，更新或安装 `0.2.0` 并启用。
4. 新开会话；已打开的会话可发送 `/reload`。

插件包当前直接提供 Windows x64 预编译二进制，不需要目标机器安装 Node.js。其他平台需从源码构建：

```powershell
cargo build --release --manifest-path zcode-plugin/Cargo.toml
Copy-Item zcode-plugin/target/release/reporter-hook.exe zcode-plugin/bin/reporter-hook.exe -Force
```

`Cargo.toml`/`Cargo.lock` 固定依赖；release 构建使用优化、LTO 和 strip。Rust 源码主要位于 `src/`，状态文件格式与 0.1.0 兼容。

## 它做什么

- `UserPromptSubmit`：真实用户提交新请求时，清零当前会话的轮次与提醒状态。
- `PreToolUse`：先读取 ZCode 传入的临时 `transcript_path`，把当前 `tool_use_id` 对应到所属助手消息；同一条助手消息只在第一次见到时计 1 轮，并行工具调用不会重复计数。到点后以 `hookSpecificOutput.additionalContext` 返回提醒。
- **ZCode 4.2.0 的 transcript 回退**：实测该版本 Hook 传入的 `transcript_path` 文件为 0 字节。此时只读查询 ZCode 本地会话数据库 `~/.zcode/cli/db/db.sqlite`：用当前会话最近消息和 `message_id`/`part.data` 的工具 `callID` 找出所属助手消息，再按 `message_id` 去重。优先走会话时间索引和 `message_id` 索引，正常只查最近 80 条消息。
- `PostToolUse` / `PostToolUseFailure`：当 PreToolUse 阶段尚无法识别消息时补记；失败的工具调用同样属于含工具调用的助手回复。
- `Stop`：若到点仍未提醒，返回 `decision: "block"` 与 `reason`，让 Agent 继续一轮写检查点；提醒后即标记，不会重复阻断。
- 会话状态写入 ZCode 分配的 `ZCODE_PLUGIN_DATA`，按会话 ID 的 SHA-256 命名，JSON 格式与 0.1.0 一致；不记录对话正文、不访问网络。Hook 进程出错时 fail-open，不拦截工具或任务。

**兼容性限制**：SQLite 的 `message`/`part` 表及 `data` JSON 里的 `callID` 不是 ZCode 公开的插件 API。若未来 ZCode 改变内部 schema，或终于填充官方 `transcript_path`，应优先使用/修复既有 transcript 路径，不能把数据库回退当成永久稳定契约。数据库查询失败或无匹配时只告警、不计数。

## 配置

`plugin.json` 通过 `userConfig.interval` 声明「提醒间隔（轮）」，默认 `5`。运行时会读取 `--interval`（清单里尝试绑定 `${user_config.interval}`）、`CLAUDE_PLUGIN_OPTION_INTERVAL`、`ZCODE_PLUGIN_OPTION_INTERVAL`、`REPORTER_REMINDER_INTERVAL`，最后读取插件数据目录下可选的 `settings.json` 的 `interval`；无效值退回 `5`。

可用环境变量 `ZCODE_REPORTER_DB_PATH` 覆盖默认的 ZCode 数据库路径，用于非标准数据目录或测试。

## 验证与性能（v0.2.0）

已验证：

- Rust `cargo test`：13 项通过（8 项单元测试 + 5 项集成/CLI 测试），覆盖第 5 轮提醒、同一助手消息的并行工具去重、用户消息只重置当前会话、空 transcript 的 SQLite 回退、Stop 兜底、状态损坏 fail-open、非法 JSON、stdout 协议。
- DSH 原 19 项测试全部通过；DSH 仍使用 `shared/reporter-core.mjs` 的纯规则，ZCode Rust 版独立复制同一份提醒文案。
- 用真实 ZCode 4.2.0 Hook payload 和当前约 1.1 GB 的会话数据库，对 release exe 做完整进程烟测：空 transcript 时命中 `message_id`，状态由 `round: 1` 递增；预置 `round: 4` 后产生合法 `additionalContext` 的「已完成 5 轮」提醒。
- 本机 Windows x64 同一 payload/数据库上的完整进程耗时（从父进程到退出）：Rust release 30 次，最小 14.7 ms、中位 18.1 ms、p95 20.6 ms；一次很慢的冷启动约 226.9 ms。旧 Node 版完整 Hook 进程 15 次，中位约 112 ms，p95 约 134 ms（两者都包含启动+处理，未包含 ZCode runner 的 `durationMs` 开销）。

**尚待在真实 ZCode 客户端中验证（v0.2.0）：**

- 从插件市场更新到 0.2.0 后，ZCode 是否正常展开 `${ZCODE_PLUGIN_ROOT}` 并执行 `bin/reporter-hook.exe`；日志中应出现 `plugin.reporter-reminder` 的 `hook.run.allowed` 并给出 `durationMs`。
- 实际 ZCode 中的 `userConfig.interval` 是否替换 Hook 参数里的占位符，或需要环境变量/`settings.json` 回退；0.1.0 时未确认该项。
- `additionalContext` 在 ZCode UI 中是否展示为可见消息；官方文档只保证它进入模型上下文。
- 子智能体是否触发这些 Hook、它们的 `session_id` 是否独立。
- 是否还存在「同一会话最近 80 条消息内找当前工具调用」以外的形态；全 session 回退在本机 4 万 part 的会话上约 235–264 ms，只在快速索引未命中时发生。

## 测试与构建

```powershell
cargo fmt --manifest-path zcode-plugin/Cargo.toml --check
cargo test --manifest-path zcode-plugin/Cargo.toml
cargo build --release --manifest-path zcode-plugin/Cargo.toml
```

在仓库根目录还可运行 `npm test`（共享脚本一致性 + DSH tests + `cargo test`）。运行 `cargo` 需要 Rust 工具链在 `PATH` 中。
