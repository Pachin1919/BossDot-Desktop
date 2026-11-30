# BossDot

BossDot 是基于 [BossClaw v2.6.3](https://github.com/YanQuan-dozzy/Boss-Claw/releases/tag/v2.6.3) 二次开发的 Windows 求职工作台。它把线上意向读取、岗位与招呼语审核、定制简历和模型配置放在同一个 Electron 应用中。用户可以在桌面端操作，也可以经本机 MCP 控制桥读取状态、提交草稿和核对队列。

## BossDot 做了哪些改进

BossDot 沿用 BossClaw 的 Electron 主进程、React 和 TypeScript 界面、平台适配、岗位队列和 Skills。下表列出 BossDot 在这个底座上修改的部分。

| 领域 | BossDot 的改动 | 实现和验证入口 |
| --- | --- | --- |
| 内置浏览器 | 增加网页缩放按钮和记忆，修复 Windows 自绘标题栏拖动。仅把 HTTP(S) 链接交给系统浏览器，拦截误触发 Windows 应用选择弹窗的 `chrome-error://`。 | [BrowserView](desktop-app/src/components/BrowserView.tsx) · [桌面回归](qa/run-electron-ui-smoke.cjs) |
| 线上简历 | 从已登录的 BOSS 工作台读取求职意向、工作经历和项目经历。界面和 MCP 共用解析结果，过滤输出中的手机号等联系方式。 | [资料解析](desktop-app/src/lib/bossclaw/bossOnlineProfile.ts) · [MCP 动作](mcp/bossclaw-mcp/src/tools/control.mjs) |
| 任务可见性 | MCP 搜索可写入任务记录，日志显示成功或平台错误。对队列岗位运行分析时，将结果写回原岗位，并保留已有招呼草稿。岗位仍可由用户逐条审核。 | [控制运行时](desktop-app/src/lib/controlRuntime.ts) |
| 简历定制 | 复用原定制页和生成入口。逐句核对摘录、来源和事实，来源或复检不通过时保留预览。LangGraph 管理生成和验证节点，SQLite 保存检查点。支持 DOCX 与 PDF 导出。 | [证据检查](desktop-app/src/lib/bossclaw/tailorEvidence.ts) · [LangGraph](desktop-app/src/lib/bossclaw/tailorWorkflow.ts) · [导出与恢复回归](desktop-app/scripts/tailor-artifact-regression.mjs) |
| 模型接入 | OpenAI 官方端点使用 Responses API，兼容服务继续使用各自的协议。通过 Electron 网络栈读取系统代理，按端点取模型目录，支持搜索选择、权限和配额诊断。模型能力决定哪些控件可编辑。 | [服务商预设](desktop-app/src/lib/bossclaw/providerPresets.ts) · [请求适配](desktop-app/src/lib/bossclaw/llm.ts) · [设置页](desktop-app/src/pages/Settings.tsx) |
| 模型 API Key 安全存储 | 使用 Electron `safeStorage` 在本机加密保存服务商 API Key；已有设置中的明文 Key 在成功迁移后从设置中清理。备份和导出不包含密钥，模型请求由 Electron 主进程读取密钥并代理。 | [加密存储](desktop-app/electron/modelKeys.cjs) · [旧设置迁移](desktop-app/src/lib/modelCredentials.ts) · [备份脱敏](desktop-app/electron/settingsSecrets.mjs) |
| Windows 桌面体验 | 使用独立的应用标识、图标和本机数据目录。更新绿色主题、导航和状态提示。保留原应用的 Skills 勾选与导入功能。 | [应用标识](desktop-app/resources/app-identity.json) · [主题](desktop-app/src/index.polish.css) · [Skills](desktop-app/src/lib/bossclaw/skills.ts) |

## 多版简历整理

在 **简历中心 → 多版简历整理** 中添加同一人的两个或更多版本。可以一次多选 PDF、DOCX、DOC、TXT 或 Markdown，也可以分批补充。点击「整理简历」后，可查看两份带原文的草稿。

| 输出 | 怎样使用 |
| --- | --- |
| **履历事实** | 建立履历主档草稿。每次经历一条，分别核对雇主、服务客户、时间、任职性质与职能。实质冲突逐项保留候选值和原文。 |
| **岗位素材** | 从同一段经历拆出本人做过的事、方法和交付。每条辅助材料有编号、主档出处和逐字引文，可被多个岗位方向引用。 |

可以分别复制两份 Markdown 草稿。用户核实后，将履历事实和岗位素材用于筛选、首条招呼语以及有后续的岗位定制。 [主档与辅助材料的交付标准](desktop-app/skills/resume-circles/references/deliverables.md) · [两个虚拟案例](desktop-app/skills/resume-circles/references/examples.md)

导入的文件先在本机解析。点击「整理简历」时，版本编号和过滤常见联系方式后的正文会交给配置的模型或在线 Agent。

## 从源码构建

使用 Windows 10 或 11 和 Node.js 24。将仓库克隆到本机，运行下列命令。

```powershell
Set-Location desktop-app
npm ci
npm run package:dir
Set-Location ..
.\启动BossDot.cmd
```

在 **设置 → AI / LLM 配置** 选择服务商，填写 API Key，打开 **模型 ID** 下拉获取目录，再点 **测试连接**。到 **简历中心** 导入材料，到 **工作台 → 待确认** 检查岗位和草稿。可用的模型取决于服务商、账号和实际端点。

要通过 MCP 使用应用，运行 `启动BossDot-Agent.cmd`。加载仓库的 [MCP 配置](.mcp.json) 后，可以调用 `bossclaw_app_state` 读取状态，经 `bossclaw_app_action` 查询模型目录、读取线上资料或管理本地队列。没有配置模型 API Key 时，在线 Agent 可以通过 `bossclaw_agent_tasks` 和 `bossclaw_agent_submit` 完成支持代答的 AI 任务。执行模式在应用设置中由用户控制。

模型调用会把生成所需的提示词与选取材料发给配置的服务商。登录状态、队列、简历存储和 LangGraph 检查点保存在本机。公开仓库的回归使用合成简历和岗位资料。

## 验证

完成 Windows 源码构建后，在仓库根目录运行这些命令。

```powershell
node qa/run-electron-ui-smoke.cjs
node qa/run-bossdot-chrome-error.cjs
node desktop-app/scripts/tailor-artifact-regression.mjs
npm run test:all --prefix desktop-app -- --only resume-circles
npm run selftest --prefix mcp/bossclaw-mcp
```

Windows 桌面回归使用打包程序、隔离的测试配置和本地夹具，覆盖缩放、拖动、Skills、模型目录、任务记录、来源校验及文档导出。

## 来源与引用

- **代码底座**使用 YanQuan-dozzy 等贡献者维护的 [BossClaw v2.6.3](https://github.com/YanQuan-dozzy/Boss-Claw/releases/tag/v2.6.3)。BossDot 保留 [Apache-2.0 许可证](LICENSE) 和 [上游 NOTICE](NOTICE)。原版使用文档可在 [BossClaw 仓库](https://github.com/YanQuan-dozzy/Boss-Claw/tree/v2.6.3) 查看。
- **设计参考**包括 [BossHunter](https://github.com/shengjidaguai-china/BossHunter) 的沟通草稿审核和任务跟踪。BossHunter 的实现及 PolyForm Noncommercial 许可归原项目。
- **引用 BossDot**时使用 [CITATION.cff](CITATION.cff) 中的项目、上游代码和设计参考信息。
