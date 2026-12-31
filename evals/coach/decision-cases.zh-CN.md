# 复盘讲完，下一波你会怎么打？

这两局用于人工校准。主持人一次只读一个暂停题，先记下玩家的选择和理由，再揭开该段记录。讲完第一段，留下一段让玩家独立判断。不要提前展示赛果、完整报告或后文。

题面和核对表可离线使用。链接只读线上已存录像的证据，不需要生成复盘。时刻均为局内时钟。全图回看能核对敌人的状态，不能证明玩家当时看见了谁、知道谁的冷却或听到了什么指挥。

## 兽王 · 9100904020

**先停在 25:10。** 你和天怒刚拆掉对面上二塔。斯温在下，天怒的大还在转。现在你会喊什么？假设你回头是想接尸王，斧王追来时，你准备怎样用吼？什么情况下才值得留下来打？

**再停在 33:26。** 你刚用过 TP，准备回中路守家。斧王在中，天怒活着，大招已好。落地后你会先找谁？如果这次也吼斧王，怎么判断有人能接上？你最担心对面谁来反打？

<details>
<summary>兽王 · 答完后逐段核对</summary>

- [上一次团战后的建筑交换](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=decision:beastmaster:8)　23:15 交手结束，我方零死，对方三死。24:28 我方下一塔先掉。25:00 兽王、天怒开始打对方上二塔，25:05 拆掉。先后顺序不能证明击杀直接换来这座塔。
- [25:10 兵线](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=fights:beastmaster:9) 和 [英雄状态](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=state:beastmaster:1510)　上路兵线在敌方半场，下路在我方半场。斯温在下，大招还差 42 秒，天怒大招还差 17 秒。这里有小兵实体采样，不能由此认定斯温有意拒绝支援。
- [25:19 状态](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=state:beastmaster:1519) 和 [25:19.8 咆哮](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=cast:beastmaster:primal_roar:5)　天怒离兽王已从 979 拉开到 3,828，大招还差 8 秒。兽王吼斧王，随后尸王、斧王、兽王依次阵亡。能换到人，不能证明留下来最划算，也不能保证撤退救得下尸王。
- [33:23.1 用 TP](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=log:item_use:886) 后，[33:26](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=state:beastmaster:2006) 兽王仍在下路，[33:27](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=state:beastmaster:2007) 才采到他在斧王身边。斧王从 33:26.9 已受晕眩，不能把整段控制都归给兽王。
- [33:27.4 吼斧王](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=cast:beastmaster:primal_roar:8)，[33:30.2 天怒开大](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=log:cast:1356)，[伤害打到斧王](https://dota2.ai/api/agent/9100904020/evidence?hero=beastmaster&lang=zh&ref=log:damage:6823)，33:31.2 天怒击杀斧王。技能就绪、到场和实际打出伤害要分别核对。

**追问**　接尸王时，吼完用这段时间撤还是继续打？守家时，假如天怒接不上，谁还能补伤害？如果把吼交在前排，下一手谁能拦幻刺？

</details>

## 潮汐猎人 · 9091400302

**先停在 21:56。** 幽鬼还要 41 秒才复活。假如队友提议开雾去找熊战士，你跟吗？如果已经碰上他，你会用毁灭做什么？

**再停在 35:01。** 幽鬼还要 4 秒复活，帕吉和术士满血，已经在中路交手。假如能确认熊战士只剩两成多血，你会交毁灭还是留着？说一个会让你改主意的信号。

**最后停在 39:35。** 帕吉被缠住，幽鬼在场但鬼影重重还没好，术士有大。你想用毁灭先解决什么问题？如果术士先放了大，你希望谁来接下一手？

<details>
<summary>潮汐猎人 · 答完后逐段核对</summary>

- [21:56](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=state:tidehunter:1316) 幽鬼还差 41 秒复活。[21:57 四人开雾](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=macro:tidehunter:smoke:2)，22:13–22:14 破雾。[22:13](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=state:tidehunter:1333) 幽鬼还差 24 秒，熊战士 96% 血，激怒就绪。破雾后 20 秒内我方四死，对方一死。别把碰面后的信息提前到出发时。
- [35:01](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=state:tidehunter:2101) 熊战士 23% 血，激怒还差 11 秒。幽鬼尚未复活。[35:02 潮汐放大](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=cast:tidehunter:ravage:8)，[35:02.2 术士放大](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=cast:warlock:rain_of_chaos:7)，35:02.7 熊战士阵亡，35:10 幽鬼击杀编织者。
- [35:10 团后](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=decision:tidehunter:11) 接下来两分钟没记录到我方拆建筑或拿盾。中路只有 34:47 的补刀位置可供参考，上下路未知。不能断言当时有兵线能推塔，也不能说队伍什么都没做。
- [39:35 整秒采样](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=state:tidehunter:2375) 帕吉 68% 血，处于缠绕。术士和潮汐大招都可用。[39:35.4 术士先放混乱之祭](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=cast:warlock:rain_of_chaos:8)，[39:35.8 潮汐放毁灭](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=cast:tidehunter:ravage:9)。
- [39:36](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=state:tidehunter:2376) 帕吉 39% 血，混乱之祭还差 165 秒。帕吉 39:36.9 阵亡。[39:39](https://dota2.ai/api/agent/9091400302/evidence?hero=tidehunter&lang=zh&ref=state:tidehunter:2379) 混乱之祭还差 162 秒，帕吉已死。不能拿这次冷却倒推开团前术士没大。

**追问**　主动找满血核心和接手已经打起来的团，各值得花什么代价？两次都交了双大，还要看谁能继续输出、谁需要掩护。只统计毁灭打到多少人，答不出下一步。

</details>

## 人工判分

沿用[盲评办法](README.md#盲评先看录像)。评复盘时只看玩家实际读到的讲解。评玩家能否迁移时，只看听完第一段后独立回答的后续题。两项分开记录。

先核事实。混用出手前后的状态、虚构视野或意图、把推测说成必然，均判该题失败。证据缺失时保留未知。事实过关后，每题按以下三点各记一分。

1. 指出自己还来得及改变的动作和时机。
2. 比较两种选择的收益与代价，讲清队友怎样接、对手怎样破。
3. 指出一个会让自己改判的具体信号，并说明会怎么改。

允许不同打法。两名评委独立记录依据，有分歧就回片核对。按局汇总，不把同局多个时刻算作独立样本，也不由这两局推断普遍提升。
