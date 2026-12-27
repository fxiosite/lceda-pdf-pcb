---
name: skill-lceda-pro
description: 通过嘉立创EDA专业版客户端命令行（lceda-pro / JLCEDA Pro）完成设计任务：检查端点连接、创建或打开 .eprj3 工程、用 Source API 绘制原理图与 PCB、运行 DRC、导出网表/BOM/Gerber/STEP/截图、校验磁盘产物并关闭会话。当用户要求用 lceda-pro 命令行自动化设计、生成、导出或校验嘉立创EDA专业版工程时使用。
argument-hint: <设计/导出任务描述>
---

# skill-lceda-pro

## 概览

`lceda-pro`（本机 `/usr/local/bin/lceda-pro`，JLCEDA Pro 4.1.140）是嘉立创EDA专业版客户端内置 CLI，同一二进制负责 GUI 与命令行。一个会话（session）= 一个编辑器窗口；`invoke` 在该窗口内执行 JavaScript，可访问完整扩展 API。

权威流程：https://prodocs.lceda.cn/storage/texts/api/guide/cli-for-ai.md 。规则/签名拿不准时先抓该文档；**文档与本机 `--help` / `doc api` / `doc format` 冲突时，以本机输出为准**。

## 硬性规则

1. 动手前先 `lceda-pro doctor`，并向用户确认工程信息（见第 1 步）。
2. 每条命令返回统一 JSON 信封：先看顶层 `ok`。`invoke` 的 `ok:true` 只表示代码执行完毕，必须在 JS 内校验业务结果并 `throw`，事后检查 `value`；`format validate` 要看 `value.ok` / `value.summary` / `value.problems`。
3. 关键命令执行后：保存返回 JSON 作证据，并检查磁盘产物（存在、非空、数量/内容正确）。未验证不得汇报完成。
4. 不要绕过编辑器直接并发改它正打开的 `.eprj3` 文件（双向同步会冲突）；手写页面走 Workflow B，写盘前必须 `format validate --file`。
5. 路径用正斜杠；只在 `APP_PROJECT_DIR`（`SYS_FileSystem.getProjectsPaths()`）允许的工程目录内写文件。
6. 绝不自行计算引脚坐标，一律用 `SCH_SourcePin.getGeometry()` 读取。
7. 批量放置按 20~25 个组件分批；长代码写成 `.js` 用 `--code-file`（避开 ~32KB 命令行上限，`--code` 超长会 `ENAMETOOLONG` 且无 JSON 返回）。
8. 用就绪屏障等待，不用固定 sleep。
9. 会话：先 `session list` 看能否复用；**不要关闭/abort 用户打开或其他来源的会话**；自己 `open` 的会话收尾时必须 `session close --session <id> --destroy`。
10. 不猜命令与 API：先 `--help`、`doc api --search`、`doc format --search`。耗时长的操作先告知用户。

## 第 0 步：端点自检（动手前必做）

```bash
lceda-pro doctor
```

检查 `ok:true`、`value.connected`、`value.versionMatch`：
- `connected:false`：让用户手动打开嘉立创EDA专业版客户端后重试（或直接 `lceda-pro open` 新建会话）。不要自行下载或安装客户端。
- `versionMatch:false`：重启编辑器，仍不行提示用户升级客户端。
- `endpoint` 是本机桥接名（如 `JLCEDAPro08b78cb9`），同一时刻只有一个活动桥。

## 第 1 步：向用户确认（不得编造）

动手前用精简问题向用户确认：
1. 目标工程目录或要打开的工程；是新建还是修改现有工程。
2. 需要构建/导出什么（原理图、PCB、网表、BOM、Gerber、STEP、截图等）。
3. 需要用户拍板的值：工程友好名（`projectFriendlyName`）、工程名（`projectName`，仅小写字母/数字/连字符且唯一）、描述、输出目录等。
4. 提醒：纯 GUI 步骤（如导入 `.eext` 扩展）只能用户操作；在线版不支持会话/桥接功能。

工程根目录以客户端 `config.json` 的 `APP_PROJECT_DIR` 为准（本机通常为 `~/Documents/LCEDA-Pro/projects`，脚本里用 `SYS_FileSystem.getProjectsPaths()` 查询）。

## 第 2 步：会话与工程

```bash
lceda-pro session list      # 先看是否有同一工程的存活会话可复用
lceda-pro open              # 新建空会话（4.1.140 默认 headless；--no-headless 才开可见窗口）
lceda-pro open --path "/abs/path/MyBoard.eprj3"   # 打开已有 .eprj3（可选 --mode offline|half_offline|online）
```

从 `open` 返回的 `value.sessionId` 保存为 `$S`，后续命令统一带 `--session "$S"`；不要对同一工程反复 `open`。

新建工程骨架（通过 API，不要手写索引文件）：

```javascript
// step1_create_proj.js
const uuid = await eda.dmt_Project.createProject(
  'MyBoard', 'my-board', undefined, undefined, '描述', undefined, EDMT_ProjectFileFormat.EPRJ3
);
await eda.dmt_Project.openProject(uuid);
await eda.dmt_Project.waitForReady();
const schUuid = await eda.dmt_Schematic.createSchematic();
const pageUuid = await eda.dmt_Schematic.createSchematicPage(schUuid);
const pcbUuid = await eda.dmt_Pcb.createPcb();
const boardName = await eda.dmt_Board.createBoard(schUuid, pcbUuid);
await eda.dmt_Project.waitForReady();
return { uuid, board: boardName, schematic: schUuid, page: pageUuid, pcb: pcbUuid };
```

`.eprj3` 是目录工程：`<工程名>.eprj3` 为索引，页面在 `sch/<原理图名>/<页名>.esch2`，PCB 在 `pcb/<PCB名>.epcb2`。实际文件名以磁盘为准。

## 第 3 步：先查 API 再写代码

```bash
lceda-pro doc api --search <keyword>                          # 按关键词找类/方法
lceda-pro doc api --class-name DMT_Project                    # 类方法列表 + callPath
lceda-pro doc api --class-name SCH_SourcePrimitiveComponent --method-name addNetFlag
lceda-pro doc format --search <keyword>                       # 查设计文件格式
```

`callPath` 是 `eda` 对象上的属性名（`DMT_Project` → `eda.dmt_Project`）。PCB/DMT Source 类在 4.1.140 为 @alpha、帮助里可能无签名，先小步实测确认。

## 核心流程（Workflow A：扩展 API，首选）

每次 `invoke` 是独立的 async 函数体：用 `return` 返回结果，可直接 `await`，参数通过 `--args '{"k":"v"}'` 从 `__CLI__.args` 读取（每次都要重新推导 `ctx`，变量不跨调用保留）。

1. **放置元件与网络标志**（Source API，不渲染每步画布、几何精确）：
   - 文档上下文：`p = await eda.dmt_Project.getCurrentProjectInfo()`，取 `p.uuid`、`p.data[0].schematic.name`、`p.data[0].schematic.page[0].name` 组成 `{ projectId, schematicName, pageName }`。
   - 搜器件：`const lib = await eda.lib_LibrariesList.getSystemLibraryUuid(); await eda.lib_Device.search('0603WAF1001T5E')`；精确 LCSC 用 `getByLcscIds()`，批量用 `batchSearchDevices()`。`search()` 是模糊匹配，必须核对料号再使用。
   - 放置：`eda.sch_SourcePrimitiveComponent.add({ ...ctx, libraryUuid, name, x, y, designator, rotation, mirror })`，检查 `r.ok`，取 `r.value.primitiveId`。
   - 引脚几何：`eda.sch_SourcePin.getGeometry({ ...ctx, primitiveId })` 返回每脚连接点、`side`、`length`、`direction`、`bodyBBox`；连线端点必须与之完全一致。`x/y` 是器件锚点不是体中心，必要时先查 `LIB_Symbol.getGeometry(...)`。
   - 网络标志：`eda.sch_SourcePrimitiveComponent.addNetFlag({ ...ctx, type: 'Power'|'Ground', net, x, y, rotation, mirror })`，字段以本机 `doc api` 为准。
   - 不要把 `Symbol`/`Device`/`Footprint`/`Unique ID` 等内部键放进 `properties`。
2. **连线**：`eda.sch_SourcePrimitiveWire.add({ ...ctx, line: [x1,y1,x2,y2,...], net? })`，每段必须水平或垂直，不自动合并/吸附；T 接需先把原导线拆段；仅穿过引脚不形成连接。
3. **等待屏障（四种，勿混用）**：
   - 磁盘落盘：`eda.sch_SourceDocument.waitForPersistReady({ projectId, docIds?, timeoutMs? })`（默认 30s，上限 120s；`PERSIST_TIMEOUT` 可调大重试；`notApplicable:true` 也算成功）。读 `.esch2`/`.epcb2`、关工程前必须等它。
   - 画布重建（DRC/网表/区域查询/渲染前）：`eda.sch_Document.waitForAllDocsConsistent()`。PCB 编辑激活时它返回 `ok:false` 且 `timeout:false`，表示不可用而非超时。
   - 工程树：`eda.dmt_Project.waitForReady()`（`createProject`/`openProject` 后）。
   - 文档页签：`eda.dmt_EditorControl.waitForDocumentReady(tabId)`（`openDocument()` 后）。
   - Source 写入后网表/DRC 约 1 秒异步刷新；快照旧了稍等重试，不要当成写入失败。立即校验读写用 Source 的 `get` / `getGeometry`。
4. **保存与检查**：`await eda.sch_Document.save()` / `await eda.pcb_Document.save()`。原理图 DRC：`eda.sch_Drc.check(true, false, true)` 返回违规明细数组，`check(true, false, false)` 返回布尔。PCB DRC：`eda.pcb_Drc.check(...)`，失败时 `eda.pcb_Drc.checkDetailed()`。
5. **导出**（方法返回 `File`/`Blob`，用 `eda.sys_FileSystem.saveFileToFileSystem(uri, data)` 写盘，返回布尔；`uri` 以 `/` 结尾视为目录；无 force 参数，覆盖前先 `deleteFileInFileSystem`）：
   - 网表：`eda.sch_ManufactureData.getNetlistFile('MyBoard_NET', 'Protel2')`（可 `await f.text()` 直接断言网络连接）。
   - BOM：`eda.sch_ManufactureData.getBomFile('BOM', 'csv'|'xlsx')`；PCB 侧 `eda.pcb_ManufactureData.getBomFile(...)`。
   - 截图：整页 `eda.sch_ManufactureData.getPngFile(name, { width: 1400 })`；当前视口 `eda.dmt_EditorControl.getCurrentRenderedAreaImage(tabId)`（先 `openDocument` + `zoomToAllPrimitives`）。
   - 制造文件：`eda.pcb_ManufactureData.getGerberFile(...)`、`getPickAndPlaceFile(name, 'csv')`、`get3DFile(...)`。
   - 返回 JSON 需 Base64 时用官方文档 6.6 节的 `FileReader` 转码；直接写盘用 6.7 节 `SYS_FileSystem` API。
6. **PCB**：`openDocument(pcbUuid)` + `waitForDocumentReady(tabId)` → 板框 `eda.pcb_PrimitivePolyline.create('', 11, eda.pcb_MathPolygon.createPolygon([...]), 10, false)`（层 11 = BOARD_OUTLINE）→ `eda.pcb_Document.importChanges(undefined, true)`（需同 Board 关联原理图）→ 自动布线 `eda.pcb_Document.startAutoRouting({ optimization: 2 })`（ULTRA_FAST），轮询 `getAutoJobStatus(jobId)` 直到 `completed|failed|canceled`，仅 `completed` 才提交几何 → `zoomToBoardOutline()` 截图 → `pcb_Document.save()`。批量编辑用 `beginCommandGroup` / `commitCommandGroup` / `rollbackCommandGroup`。元件坐标需自行规划。

### 关键命令校验与留证（每步必做）

`scripts/invoke-check.sh` 封装 `invoke`：完整 JSON 存证据文件，校验顶层 `ok` 与 `value.ok`，失败返回非零：

```bash
<SKILL_DIR>/scripts/invoke-check.sh "$S" step3_place.js outputs/evidence/03_place.json
<SKILL_DIR>/scripts/invoke-check.sh "$S" step5_stats.js outputs/evidence/05_stats.json --args '{"designator":"R1"}'
```

每个关键步骤后依次确认：
1. 脚本输出 `OK:` 且退出码 0。
2. 磁盘产物：`ls -l <路径>` 存在且大小 > 0；文本产物（网表/BOM CSV）抽检关键网络与料号；PNG 用 Read 查看；工程文件已落在工程目录内。
3. 数量与预期一致（元件数、导线数、网络表），不一致则重跑/重写后重新验证。

## Workflow B：直接写 `.eprj3` 源文件（适合批量生成）

1. 先用 API 建工程骨架并存出空页面，避免手写索引文件。
2. 库文档（`SYMBOL` / `FOOTPRINT` / `DEVICE`）先用 API 放置一次并保存，再从磁盘 `.esch2` 原样摘取；写入顺序 `SYMBOL → FOOTPRINT → DEVICE → BLOB → SCH_PAGE`。
3. 写业务记录前逐字段查 `lceda-pro doc format --class-name <type>`（如 `TMSchComponent`、`TSchAttr`、`TWire`、`TSchLine`、`TPcbLine`、`TPcbPoly`）。
4. 行格式：`{"type":...,"ticket":...,"id":...}||{payload}|\n`（shell 与 payload 用 `||` 分隔，行尾 `|` + LF）；`id` 文档内唯一，`ticket` 唯一且组件 ticket 小于其属性 ticket；原理图文件 `COMPONENT.rotation = (360 - API角度) % 360`，PCB 角度同 API；PCB 层 1 顶层、11 板框；`PAD_NET` id 为 `["PAD_NET",<cid>,<pad号>,<pad局部id>]`。
5. **写盘前门禁**：`lceda-pro format validate --file <path>`（必要时 `--fail-on-problem`），查看 `value.ok` / `summary` / `problems`；有 ERROR 不得写入工程或打开。
6. 复制进工程目录后用 `waitForAllDocsConsistent()` / `waitForDocumentReady` 等就绪，再核对对象数量、DRC 与截图；数量不对就整文件重写（编辑器会整体重载）。

## 本机 4.1.140 实测要点

- `lceda-pro open` 默认 `headless: true`，要可见窗口用 `--no-headless`；`open` 支持 `--mode online|half_offline|offline`。
- `invoke` 支持 `--ext-uuid`（默认 `eda`）；`--timeout` 取 1~86400000 ms，超时只是停止等待，代码仍在编辑器内继续运行。
- 国内版可执行文件是 `lceda-pro`（海外版 `easyeda-pro`）。
- 写文件被拒/不可见：路径超出白名单，先用 `SYS_FileSystem.getProjectsPaths()` 查根目录，写到工程目录内。
- 原理图坐标单位 10mil，原点在 A4 页左下角、Y 向上（A4 1170×825）；PCB 单位 mil。
- 错误码：`PERSIST_TIMEOUT` 可重试；`PERSIST_FAILED` / `INTERNAL_ERROR` 是真实失败；`SESSION_RELOADING` 出现在 `mode switch` 切换中。

## 收尾与汇报（必做）

1. 落盘并保存：`waitForPersistReady`，必要时 `sch_Document.save()` / `pcb_Document.save()` 后再落盘。
2. 关闭自己创建的会话（不要动用户或其他来源的会话）：
   ```bash
   lceda-pro session close --session "$S" --destroy
   lceda-pro session list    # 复核该 sessionId 已关闭/不在 alive 列表
   ```
3. 用中文向用户汇报，包含三要素：
   - **工程目录**：`.eprj3` 绝对路径及磁盘文件清单。
   - **导出产物**：每个产物绝对路径 + 大小 + 校验结果（DRC、网表/BOM/截图核对）。
   - **会话关闭情况**：sessionId、`session close --destroy` 的返回 `ok`、`session list` 复核结果；若按用户要求保留会话需明确说明。
   - 任何未完成或未验证项如实列出。

## 资源

- `scripts/invoke-check.sh`：执行 `lceda-pro invoke --code-file`，保存证据 JSON，校验顶层 `ok` 与 `value.ok`，失败非零退出。
- 官方权威指南：https://prodocs.lceda.cn/storage/texts/api/guide/cli-for-ai.md
- 本机权威查询：`lceda-pro --help`、`lceda-pro <cmd> --help`、`lceda-pro doc api`、`lceda-pro doc format`。

## 实机补充：USB 电流表 V3（4.1.140）

- `doctor` 显示 connected=false 时可用独立空白 `open` 启动本机客户端，随即复查版本。创建工程后轮询板、原理图、页和 PCB 是否已出现，避免重复建板。关闭后会话可能以 status=closed 留在列表。
- `ATTRMATCHCODE` 先核对工程内 DEVICE 的 Manufacturer Part、Supplier Part 和原始 Name 表达式。若 BOM 值只是 Type-C、6V 等分类或额定值，保留器件库的名称关联。核对料号后才可恢复关联。检查同一 WIRE 内重复的 NET 属性，禁止跨导线批量删同名标签。
- 以实际封装焊盘为准。对近放和去耦可提供未旋转的 targetOffsetMm；不能把原理图的引脚坐标当作 PCB 封装坐标。用 setState_PrimitiveLock 锁定指定接口，板框 create 第五参数是 primitiveLock，复开检查锁定状态。
- 先复核间距矩阵、线宽、过孔、POWER 规则与网络绑定，再按实际坐标预布晶振、采样和差分线。已有预布线时不可 clearRouting。局部布线用 existingPrimitiveMode: 'keep'。普通引擎通过 RoutingNets 指定网络；极速引擎通过 engineConfig.skipNets 排除预布网络。勿把自动布线完成当作已布通。
- 覆铜重建后检查槽孔、焊盘、线间距和飞线。单独核对实际线宽及孔径。导出 Protel2 列表含 DESIGNATOR 标记和引脚附加信息。归档前关闭独立会话，在副本上验证格式，解压复开后复验 ERC、网表、DRC。不可用 lenient 或修改规则掩盖错误。
