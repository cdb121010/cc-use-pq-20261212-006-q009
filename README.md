# Quay Recorder | 分拣台运行取证

操作员要查清一箱货为什么改道、哪个箱占着格子，或两次试车从哪个动作开始分歧。这里用本地合成的三道分拣台复现工况。Node.js 负责采集、解释和复核，fixtures/chute.c 是唯一受测的原生模拟器。工具不接受外部程序路径。

## 运行

使用 Linux x86-64、Node.js 24.22.2、npm 11.19.1、Debian Clang 14.0.6、GNU nm 2.40 和系统 C 开发环境。无第三方 npm 包。需要可执行的临时目录，构建和采集会自动清理临时程序。以下操作均可离线执行，在仓库根目录启动，归档目的目录需尚不存在。

```sh
npm run build
npm test
npm run demo
node desk.js run samples/day.json
node desk.js capture samples/day.json /tmp/quay-day
node desk.js why /tmp/quay-day 4
node desk.js slots /tmp/quay-day 41
node desk.js box /tmp/quay-day A01
node desk.js frame /tmp/quay-day 10
node desk.js window /tmp/quay-day 3 11
node desk.js review /tmp/quay-day --json
node desk.js repeat /tmp/quay-day
node desk.js compare samples/day.json samples/diversion.json
node desk.js capture samples/diversion.json /tmp/quay-alt
node desk.js diff /tmp/quay-day /tmp/quay-alt
```

build 调用 check，实际编译并跑改道及提箱。run 只显示报告。capture 核验归档后交付，可用 review 从原始材料重算，repeat 则重新编译并比对字节与回执。compare 跑两个计划，diff 读取两个已有归档。归档查询无需重新编译。命令末尾加 --json 获得单行完整结果，错误写入标准错误并退出 2。业务拒件或对账异常仍有有效报告。

day 中第 4 项先遇到 1 道满格，未执行该道卡闸，转入 2 道。why 可看到持位箱 B02、C03 及排队时间分摊。另一个计划让 A01 在 0 道卡闸，两次第一个不同决定落在第 9、10 帧的 gate。比较按动作、箱号和同类出现次序匹配，按左侧计划顺序找首个共同作业的路径分歧，增删项另列。依赖只表示当时实际满格的持有人，无法据此保证删除某箱就能消除改道。

## 班次计划

```json
{"name":"south","capacity":[1,2,1],"jobs":[
  {"at":0,"box":"Q1","lane":2,"weight":40,"scan":"blur","jam":[2]},
  {"at":8,"box":"Q1","action":"collect"}
]}
```

计划限 1 MiB。name 和 box 为 1 至 40 位英文字母、数字、下划线或短横线，以字母或数字起头。三道容量各为 1 至 255。每班 1 至 4096 条，at 为 0 至十亿的整数，按到达时刻非降序排列，同刻按输入顺序串行处理。作业和帧从 1 编号，货道从 0 编号。

默认动作 send。箱号只能发送一次，lane 为首选道，weight 为 1 至 65535 的整数。scan 默认为 ok，blur 复扫成功，bad 两次失败。识别成功后才检查重量，超过 120 拒收。按首选道循环试遍三道，每道先看 blocked 关闭，再看容量，预留成功才受 jam 影响。两张列表可省略，各自内部不能重复。卡闸需回退，成功后永久持位至提箱。collect 只带 at、box 和 action，必须引用先前发送过的箱号，未装上或重复提取会得到 absent。

## 证据与读数

Clang 函数进出探针在运行中写入独立的文件描述符 3。每条 QY v1 帧为小端 48 字节。偏移 0 至 3 为 QY、版本及进出标记，4、8、12 为序号、控制器时刻和作业号，16 和 24 各为 64 位映像相对入口和调用点。32 至 37 为货道（255 表示无）、结果码、三道占用和动作，38 为两字节重量，40 为箱号对应的数字标识，44 为前 44 字节的 FNV-1a 校验。frame 展示字节位置和嵌套路径。无法闭合的栈、时钟矛盾、断帧、库存矛盾均会中止复核。

时间单位为模拟控制器工作量，与主机耗时无关。slots 在指定时刻展示已完成交接、暂占、在办与等待；box 追溯正式持位及受影响的尝试。window 使用左闭右开区间，结束不能超过班次结束时刻，恰在右端交单的作业不计入窗口回执。满格时长包含暂占。排队总量累计所有等待箱的时长，可能超过班次长度。p95 按到达至结束的耗时取向上取整的秩。

标准输出回执独立记录作业号、箱标识、结果、货道和结束时刻。缺单、重单、冲突或无效单据使整班进入 RECONCILE，保留现场推导的库存。单据齐全但有拒收、无道可走或空提时为 EXCEPTIONS，其余为 BALANCED。

归档包含 plan.json、image.json、calls.qy、receipts.txt 和 manifest.json。清单记录大小、SHA-256 和摘要，适用于本机可信试验的意外损坏检测。没有签名或外部时间见证。请为每次采集指定独占的新目录。复演与跨班差异要求映像和源码指纹一致。
