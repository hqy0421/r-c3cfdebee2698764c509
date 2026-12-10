# ManifestParity

用两次本机构建的清单和实际交付字节核对馆藏前端。每个入口有独立的引用闭包和审阅指纹。已有决定只适用于当时查到的那份证据。准入重新读取实物，整批通过后把入口和字节共同封存在 SQLite，历史地址继续读取该次发行。

## Windows 本机运行

需 Node.js 24 及以上和 npm。浏览器测试用本机 Chrome，也可通过 CHROME_PATH 指向兼容的 Edge 浏览器。依赖锁无第三方运行时包。

```powershell
npm.cmd ci --offline --no-audit --no-fund
npm.cmd run build
npm.cmd test
npm.cmd run test:browser
npm.cmd start
```

访问 http://127.0.0.1:4026/。默认状态和构建输出位于此仓的 .local/。可用 PARITY_HOME 指定本地状态目录，用 PORT 改本机端口。脚本打印独立的参照与候选构建目录所在的案卷路径。构建可指定输出父目录及候选配方，例如 npm.cmd run build -- .local mispacked。候选配方包括 identical、revision、legend（共享图例同一次修订，被三个入口共同引用）、missing、mispacked、extra；复现联席批准主流程可直接用 npm run build -- .local legend。

## 样本流程

1. 打开默认「馆藏冬季修订」。在「港湾图集」选择 atlas-cards 展开两侧字节证据。批准修订差异时填复核人与说明。
   「重现核对」可按原配方在独立临时目录重新构建，查找清单事实及实物差异。
2. 在「发行批次」勾选「港湾图集」和「编目案头」，填写操作人，点击「核对准入」及「确认发行」。回执中可打开真实的封存页面和校验封存摘要。发行档案也列出 /current/atlas 等固定地址。固定地址在复验所需实物后跳转到对应快照。
3. 共享图例联席批准：新建案卷时候选构建选择「共享图例修订」（配方 `legend`）。`data/legend.json` 被 atlas、desk、print 三个入口经 `assets/reader.js` 共同引用，候选侧是同一次字节修订：各入口的差异有不同 deltaId 与证据指纹，但槽位、路径、类型及 before/after 的摘要和字节数完全对应。在「联席批准 · 共享图例」面板勾选本次共同批准的入口（默认全选），填写复核人与说明，点击「一次登记 · 联席批准」。后端在单个事务内先完成全部校验，再写一条联席登记和每个受益入口各自的标准批准行（带联席编号互链），因此一次登记即可让所选组全部准入；未勾选的组外入口（如 print）仍停留在待复核，整批勾选三者时会被它单独阻断。
   - 严格资格：每个所选入口都必须在参照与候选两侧闭包中实际使用这份共享件，且物理对应一致。只拥有同名槽位件、或只有 added/removed 单侧路径的入口会被拒绝（`joint-change-not-shared` / `joint-member-not-shared`），不能搭用决定。
   - 原子性：登记前任一参与入口的证据指纹（stamp）或关联实物发生变化、或卡片存在摘要/长度等故障，整次登记失败并回滚，reviews 与联席登记表都不会留下部分批准行（`stale-evidence` / `broken-evidence`）。
   - 时效性：联席决定按 `(case, entry, stamp, deltaId)` 生效；登记之后才新引用该图例的入口（新入口或闭包新增引用）不在受益名单内，仍须走自己的单入口复核。联席批准也不覆盖受益入口的其他差异（例如 atlas 另有 atlas-cards 变更时仍需单独批准）。
   - 发行后，获准入口的封存快照与 `/issues/{n}/data/legend.json`、`/current/{entry}` 跳转的发布页都读到新版图例字节；回执「放行所用决定」会标注「联席 #n」。联席登记可用同一指纹以 `withdraw` 动作整体撤回，撤回后组内入口恢复待复核。
4. 新建「原样重建」对「缺少图集资料」或「案头资料错装」的案卷。选择受影响入口及另一入口，核对整批阻断原因。受影响范围可从闭包与实际摘要追查。
5. 从任意有效发行下载交付包，在发行档案的「核对离线交付包」选中文件。校验回执、对象摘要及入口和文件的双向归属，无需原构建目录。

入口 API 位于 /api/home、/api/cases、/api/cases/{id} 及其 graph、slot、bytes、decide、preview、publish 请求。联席能力读取 /api/cases/{id}/joints（共享变化组、各成员当前决定与联席登记记录），写入 /api/cases/{id}/joint-decide，请求体为 `{ slot 或 changeKey, entries: [...], stamps: { entry: 当前 stamp }, reviewer, note, action?: 'approve'|'withdraw' }`（也接受 `members: [{entry, stamp}]` 形状；`joint`、`joint-approve`、`decide-joint`、`group-decide`、`shared-decide` 为同义路由）。/api/issues/{number} 提供回执，后缀 /integrity 和 /packet 分别提供封存复验和交付包。公开的本机发行地址有 /current/{entry} 和 /issues/{number}/{path}。构建配方与文件均为仓内合成馆藏材料。

浏览器测试默认临时运行并清理本仓的 Chrome 配置目录。可保存机器可读的 CDP 实测与 Navigation/Resource Timing 数据。

```powershell
npm.cmd run test:browser -- --evidence .local/chromium-evidence.json
```

工作台通过回环提供单机流程。复核人与操作人是本地记录标签。交付包摘要校验自洽性，发行身份由交付双方确认。
