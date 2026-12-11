# 合成研究索引的引文账本

档案室可以用这套离线命令行工具接收研究作品和引文的交接册，检查收册状态，按学科和机构对账，签发可从原件复核的汇总。示例中的作品、机构和规则均为合成。

## 开始使用

需要 Node.js 22。npm ci 安装锁定的 TypeScript 依赖，npm run build 编译，npm test 运行测试，npm run acceptance 使用独立临时文件完成两期签发与回查。编译后用 npm run ledger -- 操作名运行。tests/sample.ts 提供可生成的输入。

原件清单是 JSON 对象，sources 数组中每项包含唯一 label 和相对清单目录的 file。策略文件包含 ledger、institutions 和 subjects。机构配置 id、name 和可提交的 fields，学科配置 id、name 及签发最低作品数 minimum。时间以交接纪要的整数分钟为单位，与作品发表年相互独立。--cutoff 含这一分钟，--first 和 --last 含两端。--width 指读取原始字节的块长，默认 65536 字节。

## 收册及计算口径

每条记录由 RS 字节 0x1E、单行 UTF-8 JSON 正文、LF 字节组成。单条正文最多 32768 字节。一个文件可依次装若干交接册，相邻册可独立核验。开册字段为 kind=open、schema=1、issuer、issue 和 minute。正文填完后，合册记录含 kind=close、entries 和 digest。digest 是每条正文记录整帧的 32 字节 SHA-256 按原顺序拼接后再取 SHA-256 的十六进制表示。原件引用包括文件标签、册号、提交方、起始偏移、排除末端的结束偏移和整帧 SHA-256。

作品记录为 kind=work，带 id、version、title、field、year 及 affiliations。引用记录为 kind=cite，带 id、version、from、to 及 evidence。撤回记录为 kind=retire，带 target（work 或 cite）、id、version 和 note。修订号从 1 连续递增，第一份受理的提交方保有更正权。同一分钟的同号同版本若出现不同内容则隔离。同机构同交接册编号收到不同内容也视为竞争。完全相同的交接册按原件标签及所在位置选择一份，仍可在收册视图检查镜像。损坏的册不发生业务变化。

统计仅计入在报告发表年范围内的作品及其发出引用。较早的被引作品仍可作为端点。撤回的作品不构成可连结端点。引文须由发出作品的提交方发出，同一对起止作品只计一条有向关系，保留其他已认可证据。每篇被统计作品对其去重后的机构发出共 10000 个份额单位。每条有效引文在起点和终点分别清算 10000 单位。单位不能整除时，余数按机构编号的稳定顺序分发。每个学科的份额、引用矩阵和汇总应各自平衡。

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
| attest | 传 --grant、--name 和 --out，按评审组授权分段签发受限引文路径证明；可加 --prior 处理重新申请。 |
| check | 传 --manifest、--policy、--grant 和 --archive，由接收方在其授权范围内核对证明；可加 --expect 比对预先认可的签发核对值。 |

正常退出 0。当前覆盖不足的预览退出 2，复核结果有差或找不到原始引用时退出 3。输入错误或失败的签发退出 1。签发不覆盖已有文件。按原时点复算需要保留签发时使用的交接册和标签。

## 分段授权与受限路径证明

跨领域评审只能核对两端公开作品；中间尚未解禁的合作稿只用于路径核验，不对外暴露编号、题名、机构或邻接边。授权册是一个 JSON 对象，含 id、ledger、cutoff、validFrom、validTo、公开端点 from/to、maxHops、显式解禁的 declassify 列表，以及按段声明的 hops。每段含允许学科 fields 与闭合时间窗 from/through（均含两端），时间以交接纪要的整数分钟计。段窗必须落在总有效期内且不超过 cutoff，长度受 maxHops 限制。

attest 在 cutoff 时点重建账本，并把受理历史还原成时间线：只有作品、引文在该段窗口内同时有效（作品未撤回、引文由发出作品的提交方签发且未撤回）时该段才成立。路径逐段满足学科与长度约束；同一对端点存在多条路径时，按节点与引文编号稳定排序后取确定性的一条。撤回的作品不构成可连结端点。无可证明路径时只回一份 decision=unavailable 的封套，不含任何受限节点或失败明细。

证明正文对中间作品只给出 SHA-256 承诺（域分隔的 work/record/cite 承诺，绑定该版本原始整帧摘要），公开端点与 declassify 中显式列出的作品才出现编号。输出不出现受限作品的编号、题名、机构名或越权邻接边；签发前会对规范化正文做一次受限值扫描。正文经规范化后取 SHA-256 作为 checksum，随证明一起落盘，签发不覆盖已有文件。

重新申请通过 --prior 给出先前证明：链路仍在返回 renewed，中间稿撤回导致无路返回 revoked（新封套为 unavailable），任一边存在真正可查的合法替代并改走新链路返回 alternative，先前本就无路则返回 granted/unavailable。旧证明不被改写，仍可按其自身前提与 checksum 核对。

接收方只有授权册、预先认可的核对值和这一份证明。check 校验封套 checksum、授权范围与有效期、每段学科与时间窗、段间承诺链接、首尾公开端点、解禁清单，并复跑受限值扫描；--expect 不匹配即判定被调包。证明不通过或核对值不符退出 3，合规退出 0，unavailable 封套在范围一致时退出 2。证明本身不携带可回溯到受限节点的明文，因此换一个授权范围或换一版同端点证据都会在 checksum 或范围核对中暴露。
