# 合成研究索引的引文账本

档案室可以用这套离线命令行工具接收研究作品和引文的交接册，检查收册状态，按学科和机构对账，签发可从原件复核的汇总。示例中的作品、机构和规则均为合成。

## 开始使用

需要 Node.js 22。npm ci 安装锁定的 TypeScript 依赖，npm run build 编译，npm test 运行测试，npm run acceptance 使用独立临时文件完成两期签发与回查。编译后用 npm run ledger -- 操作名运行。tests/sample.ts 提供可生成的输入。

原件清单是 JSON 对象，sources 数组中每项包含唯一 label 和相对清单目录的 file。策略文件包含 ledger、institutions 和 subjects。机构配置 id、name 和可提交的 fields，学科配置 id、name 及签发最低作品数 minimum。时间以交接纪要的整数分钟为单位，与作品发表年相互独立。--cutoff 含这一分钟，--first 和 --last 含两端。--width 指读取原始字节的块长，默认 65536 字节。

## 收册及计算口径

每条记录由 RS 字节 0x1E、单行 UTF-8 JSON 正文、LF 字节组成。单条正文最多 32768 字节。一个文件可依次装若干交接册，相邻册可独立核验。开册字段为 kind=open、schema=1、issuer、issue 和 minute。正文填完后，合册记录含 kind=close、entries 和 digest。digest 是每条正文记录整帧的 32 字节 SHA-256 按原顺序拼接后再取 SHA-256 的十六进制表示。原件引用包括文件标签、册号、提交方、起始偏移、排除末端的结束偏移和整帧 SHA-256。

作品记录为 kind=work，带 id、version、title、field、year 及 affiliations。引用记录为 kind=cite，带 id、version、from、to 及 evidence。撤回记录为 kind=retire，带 target（work 或 cite）、id、version 和 note。修订号从 1 连续递增，第一份受理的提交方保有更正权。同一分钟的同号同版本若出现不同内容则隔离。同机构同交接册编号收到不同内容也视为竞争。完全相同的交接册按原件标签及所在位置选择一份，仍可在收册视图检查镜像。损坏的册不发生业务变化。

统计仅计入在报告发表年范围内的作品及其发出引用。较早的被引作品仍可作为端点。撤回的作品不构成可连结端点。引文须由发出作品的提交方发出，同一对起止作品只计一条有向关系，保留其他已认可证据。每篇被统计作品对其去重后的机构发出共 10000 个份额单位。每条有效引文在起点和终点分别清算 10000 单位。单位不能整除时，余数按机构编号的稳定顺序分发。每个学科的份额、引用矩阵和汇总应各自平衡。

## 限定路径证明

跨领域评审组只获准查看两端公开的作品，中间可能隔着还未解禁的合作稿。档案室可以受理评审组按声明范围和期限给出的可分段授权，并据现有已查的引文有向链出具一份限定证明：只断言两端之间存在一条满足限定长度与学科要求的有向链，以及它经过哪些已声明的学科，不暴露中间稿的编号、题名、机构或越权邻接边。

授权文件是 JSON 对象：panel 与 issue 标识评审组和本次授权，fields 是声明的学科范围，open 与 close 是以交接分钟计的期限，from 与 to 是两端公开作品，depth 是限定链长，segments 是逐段授权可用于新证明的引文编号。grant 操作受理授权并给出签发核对值，核对值绑定授权全文、账本标识与策略内容，经预先认可后交给接收方。

prove 操作在授权期限与 --cutoff 的较早者所对应的账本上，从 from 到 to 寻找确定性的最短有向链：每一段都须在该时点有效、经分段授权（引文或其并列证据任一被授权即可），每一环作品的学科都须落在声明范围内。同一对端点有多条路径时按稳定顺序取最短。证明只含两端公开作品的编号、版本与学科、实际跳数、经过的声明内学科、所记时点和逐段承诺哈希，seal 绑定全部正文。无可证明路径时只给通用决定，不点名任何节点。重新申请时附 --prior 指向上一次证明：路径与端点版本不变为 reaffirmed，中间稿撤回或端点另有合法替代而改走他链为 renewed，已无任何可证明路径为 withdrawn；先前发过的证明不受后续撤回影响。

证明正文示例字段：grant、check、ledger、period、minute、from、to、depth、limit、fields、chain，外加 seal。audit 操作按证明所记时点重放交接册并复算同一条链，核验先前发出的证明在当时的前提下成立；未经授权的旧稿只参与这种核验，不能进入新证明。check 操作供接收方仅凭其授权范围、预先认可的签发核对值与证明本身核对：另一范围的证据核对值不符，另一版同端点的证据版本不符，正文被改动则 seal 不符，均判无效。

## 操作

| 操作 | 主要用途 |
| --- | --- |
| preview | 传 --manifest、--policy、--first、--last 和 --cutoff，显示收册状态、指标和未采用的引文。 |
| explain | 同 preview，另用 --ref 给作品编号，回看当前附属机构、交接和引文。 |
| route | 同 explain，可用 --depth 限定从作品查的最长引用链。 |
| field | 同 preview，另用 --field 取得一项学科及关联矩阵。 |
| partners | 同 preview，另用 --institution 取合作量与例证。可用 --field 限定学科，--examples 限定每伙伴附带的最多实例。 |
| edges | 同 explain，列直接关联边和被排除的边及引用。 |
| revisions | 同 preview，可给 --issuer 限定一方，查看各修订的受理、拒绝和来源。 |
| balance | 同 preview，检查机构份额和跨学科矩阵与汇总能否分别核对。 |
| issue | 同 preview，另给 --name 和 --out，把汇总和实际使用的出处签发到新路径。 |
| verify | 传 --manifest 和 --archive，按档案原规则及时点重建。 |
| original | 同 verify，另用 --ref 给作品或引用编号，取可由原始范围及摘要复核的记录。 |
| compare | 传 --prior 和 --archive，比对同一账本同一发表期先后签发的工作量、学科总项和来源差异。 |
| grant | 传 --policy 和 --authorization，受理评审组的可分段授权，给出签发核对值。 |
| prove | 同 preview，另传 --authorization 和 --out，出具限定路径证明；可用 --prior 带上次证明给出重新申请决定。 |
| audit | 传 --manifest、--policy、--authorization 和 --proof，按证明所记时点重放并核验。 |
| check | 传 --proof、--check 和 --scope，接收方凭授权范围与预先认可的核对值验证证明。 |

正常退出 0。当前覆盖不足的预览与无可证明路径的签发退出 2，复核结果有差、找不到原始引用或证明核对不符退出 3。输入错误或失败的签发退出 1。签发不覆盖已有文件。按原时点复算需要保留签发时使用的交接册和标签。
