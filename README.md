# reporter

> Agent skill：工具调用节奏与中途汇报。

给 Agent 装一套「别长时间不出声」的硬规则：同一轮对话里连续调用 5 轮工具，就必须向用户汇报一次；汇报固定三行（`本轮：` / `进展：` / `下一步：`）；每个含工具调用的回复首行写 `R{n}` 自证标记。每轮总结与安排下一步前，须参考当前可见上下文中此前所有轮次的总结和计划，核对实际推进情况，发现偏离用户目标时及时纠正。

本技能的规则正文原来嵌在全局 `AGENTS.md` 里，现在抽成独立技能包，方便多客户端共用与版本化分发，并补充历轮承接和方向纠偏规则。

## 安装

```bash
npm i -g @mng12345/reporter
```

包不包含安装脚本，安装只负责提供技能文件。

## 升级与修改

已安装的技能目录视为只读产物，不直接编辑包文件或客户端链接指向的技能文件。修改应在源码仓库完成，更新版本并发布到 npm，再通过包管理器升级：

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

也可以直接对 Agent 说「按 reporter 的节奏汇报」。

## 与全局 AGENTS.md 的关系

装好本技能后，全局 `AGENTS.md` 里原来那段「工具调用节奏与中途汇报（硬规则）」可以删掉：规则正文已完整搬进 `SKILL.md`。删之前请先确认技能能被正常加载。

## 许可

[MIT](./LICENSE) © 2026 Mng12345
