# reporter

> Agent skill：周期复盘、累计规划与进度汇报。

为 Agent 提供一套定期复盘与持续规划的执行规则：同一轮对话里每累计 5 轮含工具调用的回复，综合历轮进展、此前计划和最新结果，核对实际推进情况，决定下一步，并向用户输出四行检查点（`目标：` / `累计进展：` / `判断：` / `下一步：`）。检查点供用户了解进展，也作为 Agent 后续执行的依据；每个含工具调用的回复首行仍写 `R{n}` 自证标记。

每次形成或调整下一步计划，都须先回顾当前可见上下文中的累计状态，即使尚未到 5 轮检查点。用户回话后触发计数清零，已有进展、总结和规划仍须承接。

本技能的规则正文原来嵌在全局 `AGENTS.md` 里，现在抽成独立技能包，方便多客户端共用与版本化分发。

## 安装

```bash
npm i -g @mng12345/reporter
```

包不包含安装脚本，安装只负责提供技能文件。

## 升级与修改

已安装的技能目录视为只读产物，不直接编辑包文件或客户端链接指向的技能文件。完整更新顺序如下：

1. 在源码仓库修改，更新版本与日志。
2. 提交并推送到 GitHub，创建并推送对应的 `v<version>` 标签。
3. 将新版本发布到 npm。
4. 从 npm 安装新版本，再按下方说明创建或核对各客户端的技能链接。

通过包管理器升级：

```bash
npm i -g @mng12345/reporter@latest
```

已有指向全局安装位置的客户端链接无需重建。

## 接到客户端（必须手动一步）

客户端不会自动发现 `node_modules` 里的技能，需要把技能目录链接到各客户端的技能根目录。

Windows（PowerShell，普通权限即可）：

```powershell
$pkg = Join-Path (npm prefix -g) 'node_modules\@mng12345\reporter'
New-Item -ItemType Junction -Path "$env:USERPROFILE\.agents\skills\reporter" -Target $pkg
New-Item -ItemType Junction -Path "$env:USERPROFILE\.zcode\skills\reporter" -Target $pkg
```

macOS / Linux：

```bash
pkg="$(npm prefix -g)/lib/node_modules/@mng12345/reporter"
ln -s "$pkg" ~/.agents/skills/reporter
ln -s "$pkg" ~/.zcode/skills/reporter
```

链接建好后，`~/.agents/skills/reporter/SKILL.md` 即可被读取技能目录的客户端识别。

## 使用

技能按需加载，不会自动生效。会话开始或工具调用密集时手动调用：

```
/reporter
```

也可以直接对 Agent 说「按 reporter 的节奏复盘并汇报」。

每次到达检查点，Agent 先回顾累计进展、核对计划落实情况，再作出判断并规划下一步。四行模板如下：

```text
目标：当前任务目标及完成标准。
累计进展：已完成、未完成、阻碍，以及此前计划的落实情况。
判断：结合历轮结果，决定继续或调整什么，并给出简短依据。
下一步：紧接着执行的具体动作，以及要解决或验证的问题。
```

检查点之后继续执行任务。用户要求简短时可压缩展示，累计复盘与每 5 轮一次的汇报仍照常进行。

## 与全局 AGENTS.md 的关系

装好本技能后，全局 `AGENTS.md` 里原来那段「工具调用节奏与中途汇报（硬规则）」可以删掉：规则正文已完整搬进 `SKILL.md`。删之前请先确认技能能被正常加载。

## 许可

[MIT](./LICENSE) © 2026 Mng12345
