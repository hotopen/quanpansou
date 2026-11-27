# 转存、分享与容量回收

> 本文定义三个状态机、容量模型、删除模块与风控参数。
> 当前账号实测：26.00 TB（**赠送空间**）、已用 2.68 TB；标准 SVIP 6 TB，最高 10 TB。
> 日增 500 资源，平均 50 GB。所有阈值按账号动态计算。

---

## 1. 容量模型（参数化）

> 前提修正：**26 TB 是赠送空间**，标准 SVIP 仅 6 TB，最高 10 TB。赠送到期、换号都会让容量突变，
> 因此所有阈值必须按「当前活跃账号」计算，不能写死 26 TB。

### 1.1 基本公式

```
quota      = account.quota_bytes ?? capacity_bytes × 0.85
单桶体积   = 桶内资源数 × 平均资源体积
日均体积   = 日资源数 × 平均体积
峰值占用   = 单桶体积 × 同时存在的桶数
准入       = (used + Σ pending 预估) < quota
```

### 1.2 各容量档位的可行参数（日 500 资源 × 50 GB，桶 2 小时）

> 决策：按 **10 TB 为长期基准**，桶时长 **2 小时**，保留 **3 个桶**（覆盖 6 小时）。
> 单桶 ≈ 500 ÷ 12 × 50 GB ≈ **2.08 TB**。

| 容量 | 安全线(85%) | 桶时长 | 保留桶数 | 峰值占用 | 删除频率 | 结论 |
|---|---|---|---|---|---|---|
| 26 TB（当前赠送） | 22.1 TB | 2h | 3 | 6.25 TB | 12 次/天 | ✅ 很宽裕 |
| **10 TB（目标）** | 8.5 TB | 2h | 3 | 6.25 TB | 12 次/天 | ✅ 余量 2.25 TB |
| 10 TB | 8.5 TB | 2h | 4 | 8.30 TB | 12 次/天 | ⚠️ 临界，不建议 |
| 6 TB（兜底） | 5.1 TB | 2h | 2 | 4.16 TB | 12 次/天 | ✅ 紧但可用 |
| 6 TB | 5.1 TB | 2h | 3 | 6.25 TB | 12 次/天 | ❌ 超安全线 |
| 10 GB（免费号） | 8.5 GB | — | — | — | — | ❌ 装不下任何一个资源 |

**结论**：

- **10T**：2h 桶 × 3，峰值 6.25 TB，安全线 8.5 TB，**余量 2.25 TB**，删除每 2 小时一次。
- **26T**：同一套参数自然更宽裕，无需调整。
- **6T**：保留桶数降到 2（4.16 TB），仍可行；若日转存量上涨，退到选择性转存。
- **10GB**：转存模式不成立，只能做"只导流给原链接"。

删除 12 次/天看着频繁，但每次只删**一个约 42 文件的目录**，单次请求量很小；相比 6h 桶删 125 个文件，风控特征反而更温和。

### 1.3 选择性转存（容量不足时的准入策略）

```js
if (quotaRatio >= 0.85) {
  if (resource.hit_count >= HOT_THRESHOLD) enqueueTransfer();
  else return { mode: 'degraded', reason: 'quota_stop', share_url: source_url };
}
```

`HOT_THRESHOLD` 默认 3（被点 3 次才值得占 50 GB）。容量越紧，阈值越高。

理由：转存成本应花在会被反复访问的资源上；冷门资源直接给原链接，用户照样能拿到内容。

### 1.4 换号模型

`accounts` 表支持多号，同一时刻只有一个 `is_active = 1`（部分唯一索引保证）。

**换号方式：手动**（决策：不做自动切换）

系统只做「换号建议」，不自动切：

| 信号 | 动作 |
|---|---|
| `used / quota ≥ 0.85` 且无可回收桶 | 写 `events(quota_warn)` + 控制台提示"建议换号" |
| `health ≠ ok` | 报警，暂停转存；由运维换号 |
| 会员到期 / 赠送空间到期 | 到期前 7 天提示 |
| 人工切换 | `POST /api/admin/account/activate` |

**换号动作**（由接口触发，非自动）：

```
1. 旧号 is_active=0，health='retired'
2. 新号 is_active=1，立即探活并写入 capacity/used
3. 不改动旧号的 transfers / shares —— 旧分享继续服务，
   直到其文件被回收或旧号失效
4. 旧号桶转为 sealed，按原计划回收；不再接收新写入
```

**分享复用必须校验归属账号**：

```sql
-- 命中缓存的前提：分享所属账号仍健康
SELECT s.share_url, s.passcode
FROM shares s
JOIN transfers t ON t.id = s.transfer_id
JOIN accounts  a ON a.id = s.account_id
WHERE t.resource_id = ?
  AND s.state = 'valid'
  AND a.health = 'ok'
  AND (t.expires_at IS NULL OR t.expires_at > datetime('now'))
ORDER BY s.created_at DESC LIMIT 1;
```

命中 → 直接返回；**账号失效 → 用当前 active 账号重新转存**。

**换号的代价**：旧号缓存全部作废，新号从零开始，短期内命中率下降。所以换号应**主动提前做**，不要等容量满了被动做。

### 1.5 三种容量状态

| 状态 | 条件 | 行为 |
|---|---|---|
| `normal` | ratio < 0.75 | 正常转存 |
| `warn` | 0.75 ≤ ratio < 0.85 | 正常转存 + 告警；提前触发回收 |
| `stop` | ratio ≥ 0.85 | 选择性转存（热门仍转），其余降级原链接 |
| `quota_stop` | 容量未知 / 账号到期 / 骤降 >30% | 全部降级原链接，告警 |

### 1.6 赠送空间到期的探测

`get-user-info` 只返回 `vipInfo.expiresIn`，**不返回赠送空间到期时间**。缓解措施：

- 每天记录一次 `capacity_bytes`，若 24 小时内骤降 > 30% → `quota_stop` + 告警
- 准入使用「近 7 天最小容量」而非当前值，避免骤降瞬间超容
- `accounts.gift_expire_at` 允许人工填写（如果夸克 App 里能看到）

---

## 2. 状态机

### 2.1 转存任务 `transfers.state`

```
                     ┌──────────────┐
     acquire ───────►│   pending    │
                     └──────┬───────┘
                            │ worker 取出
                     ┌──────▼───────┐
                     │   running    │◄──── 重试(≤3)
                     └──┬────────┬──┘
             成功        │        │ 失败
        ┌───────────────▼──┐  ┌──▼────────────┐
        │    succeeded     │  │    failed     │
        └───┬──────────┬───┘  └──┬────────────┘
   桶回收  │          │ 分享失效   │ 重试耗尽
   ┌───────▼──┐   ┌───▼──────┐  ┌─▼──────────────┐
   │ deleted  │   │ invalid  │  │ degraded(给原链)│
   └──────────┘   └──────────┘  └────────────────┘
```

字段随状态变化：

| 状态 | stage | 其他字段 |
|---|---|---|
| `pending` | null | `bucket_id` 已分配 |
| `running` | `verifying` → `transferring` → `sharing` | `attempts++` |
| `succeeded` | `done` | `file_fid`、`size_bytes`、`finished_at`、`expires_at` |
| `failed` | null | `error_code`、`error_msg` |
| `deleted` | `done` | `expires_at` 已过，文件已删 |

**`verifying` 是真实动作**（2026-11-26 起）：进 `transferring` 之前先跑一次客态 `share-detail`，
不登录、不消耗转存额度。判定失效 → 直接 `failed(invalid_link)` 并写 `resources.status='invalid'`，
不浪费 `saveas`；网络类失败不阻断，交给 `saveas` 自己报错。结论按 `CHECK_TTL_HOURS`（默认 6h）复用。

**已知失效不进队**：`acquire` 发现 `resources.status` 为 `invalid/blocked` 时，
直接返回 `mode:degraded / reason:invalid_link`，0 次 CLI 调用。

### 2.2 分享 `shares.state`

```
created ──► valid ──┬──► invalid（文件被删/分享被撤）
                    └──► revoked（人工撤销）
```

**复用规则**：同一 `transfer_id` 下存在 `valid` 且未过期的 share，直接复用，不重复创建。

### 2.3 回收桶 `buckets.state`

```
open ──(到点封桶)──► sealed ──(清理成功)──► cleaned
                        └──(清理失败)────► failed
```

**写新读旧**：转存只写入 `open` 桶；清理只处理 `sealed` 桶。两者永不重叠。

**当前实现状态（2026-11-26）**

| 环节 | 状态 | 说明 |
|---|---|---|
| 开桶 / 封桶 | ✅ 已实现 | `currentBucket()` 写新桶时顺手封掉上一时段的 open 桶 |
| 定时巡检 | ✅ 已实现 | 每 10 分钟 `rotateBuckets()`，`sealed` 超限打印告警 |
| 时钟回拨自愈 | ✅ 已实现 | 重访已封桶时自动重新置 `open`，避免写进 sealed 桶 |
| 删除能力 | ✅ 已验证 | `action_type=2` 直接释放容量，见 §4.3 |
| 回收调度 | ✅ 已实现 | 每 30 分钟检查，`sealed` 超过保留数就删最旧的 |
| 回收开关 | ⚠️ 默认关闭 | 必须 `CLEANUP_ENABLED=1` 才会真删，否则只告警 |

> **默认关闭是刻意的**：代码写对了不等于该直接上线删你的文件。开启前建议先用
> `POST /api/admin/cleanup/run {"dry": true}` 看清「将会删哪些、多大体积」。

---

## 3. 转存队列

### 3.1 队列结构

单进程、单 worker、FIFO + 优先级：

| 优先级 | 来源 |
|---|---|
| 高 | 用户实时点击 `acquire` |
| 低 | 后台预热（热门资源批量转存） |

`TRANSFER_CONCURRENCY = 1`，因为夸克同账号并发会互相干扰。

### 3.2 令牌桶

```
容量 3，补充速率 1/4s  → 峰值 3 次突发，长期 15 次/分钟
```

超过时任务留在 `pending`，前端显示"排队中（前面 N 个）"。

### 3.3 重试策略

| 次数 | 间隔 | 备注 |
|---|---|---|
| 1 | 2s | 立即重试 |
| 2 | 6s | |
| 3 | 18s | 之后终结 |

**不可重试的错误**：容量不足、未授权、验证码、链接已失效（直接置 `failed`/降级，不浪费配额）。

### 3.4 幂等

- 入队前查 `uq_transfer_active`，已存在则直接复用。
- 转存成功后若写库失败，重启时用 `search`/`browse` 对账，按 `file_name` 找回归属。

---

## 4. 删除模块（cleanup）

> 独立进程内模块，**只做删除**，不复用转存的令牌桶与重试策略。
> 官方 Skill 无删除能力，此模块走夸克网页接口 + Cookie。

### 4.1 触发

```
每 2 小时：
  1. 封当前桶（sealed），创建下一个桶（open）
  2. 选出「最旧且无 running 转存」的 sealed 桶
  3. 创建 cleanup_job（scheduled）
  4. 到点执行
```

保留 3 个桶（open + 2 sealed），最旧桶在封桶时已存在 4 小时，足够完成其内所有转存。

### 4.2 执行流程

```
1. 白名单校验：bucket.path 必须 /^\/推广中转\/\d{4}-\d{2}-\d{2}-\d{2}$/
2. 一致性校验：官方 CLI browse 列出桶内 FID（不信任数据库）
3. 删除前快照：记录 fid 列表与数量
4. 调用网页删除：
   POST https://drive-pc.quark.cn/1/clouddrive/file/delete?pr=ucpro&fr=pc
   body: { action_type, filelist: [fid...], pdir_fid }
   批量 ≤ 50，批次间隔 1.5–4s 随机
5. 删除后校验：browse 再列一次，应为空
6. 更新：bucket=cleaned，关联 transfers=deleted，shares=invalid
7. 写 events(cleanup_ok, deleted_count)
```

### 4.3 关键参数（已实测，2026-11-26）

| 参数 | 实测值 | 说明 |
|---|---|---|
| `action_type` | **2** | 直接删除并释放容量，**不是**扔进回收站占着（实测差值 = 统计体积） |
| 删除响应 | `{task_id, finish:false}` | 异步任务，3 秒后复查已生效 |
| FID | 100 字符长串 | `file/sort` 返回，与 `saveas` 的短 FID 不可混用 |
| 递归 | 支持 | 删顶层目录会连带删除内部全部内容 |
| 单批数量 | 50 | 上限，超过服务端可能拒绝 |
| 批次间隔 | 1500–4000ms 随机 | 避免固定节奏被风控 |
| 单次任务上限 | 1 个桶 | 不跨桶 |
| 删除后复核 | `file/sort` 应为空 | 有残留则判失败，**不改数据库状态** |
| 失败处理 | 立即停止 | 不重试、不降级、不继续下一个桶 |

**实测记录**

| 时间 | 目标 | 体积 | 结果 |
|---|---|---|---|
| 11-26 21:5x | `/推广中转/test` | 0.13 GB / 235 文件 | 一次请求成功，容量 2763.012 → 2762.881 GB，**释放 0.131 GB** |

> 结论：**不需要追加「清空回收站」步骤**，`action_type=2` 就是硬删除。

### 4.3.1 接口形态

```
GET  /1/clouddrive/file/sort?pr=ucpro&fr=pc&pdir_fid=<FID>&_page=1&_size=100&_fetch_total=1&_sort=file_type:asc,updated_at:desc
POST /1/clouddrive/file/delete?pr=ucpro&fr=pc
     body: { action_type: 2, filelist: ["<fid>", ...], pdir_fid: "<父目录 FID>", exclude_fids: [] }
```

鉴权只需 `Cookie: __pus=...; __puus=...`（`__kp` / `__uid` 可带）。缺少 `__pus` 时返回 `31001 require login [guest]`。

### 4.4 安全护栏

| 护栏 | 实现 |
|---|---|
| 路径白名单 | 正则不匹配 → 拒绝并 `events(cleanup_reject)` |
| FID 白名单 | 只删 `browse` 实际列出的 FID，不接受外部传入 |
| 分享保护 | 删除前把关联 `shares` 置 `invalid`，避免用户拿到死链还显示"有效" |
| 失败即停 | 遇 `captcha`/`401` → 立即暂停，不重试 |
| Cookie 隔离 | 只存本地文件，日志只打印前 6 位 |
| 可回滚 | 删除不可逆；所以只删 `sealed` 桶，且该桶内资源已超过保留期 |

### 4.5 Cookie 失效处理

```
health = expired
  → cleanup=paused
  → 通知运维（events + 控制台）
  → 转存不受影响（官方 Skill 鉴权独立）
  → 用户提供新 Cookie → POST /api/admin/cookie → health=ok
```

---

## 5. 一天的时间线（示例，2 小时桶）

```
00:00  封桶 11-25-22 → 建桶 11-26-00 → 删桶 11-25-20
02:00  封桶 11-26-00 → 建桶 11-26-02 → 删桶 11-25-22
04:00  封桶 11-26-02 → 建桶 11-26-04 → 删桶 11-26-00
06:00  封桶 11-26-04 → 建桶 11-26-06 → 删桶 11-26-02
...每 2 小时一轮，全天 12 次

任一时刻存在的桶：3 个（open + 2 sealed），约 6.25 TB
删除调用：12 次/天，每次 1 个目录（约 42 个文件，一批完成）
```

对比：若用 6h 桶，同时存在 3 个桶就是 18.75 TB，10T 账号直接超容；2h 桶把峰值压到 6.25 TB，代价是删除从 4 次/天变成 12 次/天。

---

## 6. 降级矩阵

| 故障 | 搜索 | 获取 | 清理 | 前端表现 |
|---|---|---|---|---|
| PanSou 挂了 | 用本地缓存 | 正常 | 正常 | 结果顶部提示"数据可能不完整" |
| 夸克 Skill 挂了 | 正常 | 降级给原链接 | 正常 | 弹层显示原链接 |
| Cookie 失效 | 正常 | 正常 | 暂停 | 无感（仅后台告警） |
| 容量 stop | 正常 | 选择性转存或降级 | 紧急触发 | 弹层提示"当前繁忙" |
| 账号失效（换号） | 正常 | 用新号重新转存 | 旧号暂停 | 稍慢，无感 |
| 赠送空间到期 | 正常 | `quota_stop` 降级 | 暂停 | "当前繁忙" |
| 频控 2006 | 正常 | 排队 | 暂停 | "排队中，约 N 秒" |
| 验证码 | 正常 | 暂停 | 暂停 | "服务维护中" |

**原则**：任何单点故障都不能让站点整体不可用。最差情况是"能搜、能给原链接"。

---

## 7. 监控指标

| 指标 | 来源 | 告警阈值 |
|---|---|---|
| 转存成功率（1h） | `transfers` | < 80% |
| 平均转存耗时 | `transfers` | > 60s |
| 队列积压 | 内存 | > 20 |
| 容量水位 | `accounts` | > 75% |
| 清理成功率 | `cleanup_jobs` | < 100% 连续 2 次 |
| Cookie 健康 | `accounts.health` | ≠ ok |
| 搜索命中率 | `search_cache` 未命中率 | > 80% |
| 每日转存体积 | `transfers.size_bytes` | > 20 TB |

---

## 8. 运维手册（简版）

```bash
# 查看状态
curl http://127.0.0.1:8787/api/health

# 强制回收一次
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" \
     http://127.0.0.1:8787/api/admin/cleanup/run

# 更新 Cookie
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"cookie":"__pus=..."}' \
     http://127.0.0.1:8787/api/admin/cookie

# 暂停全部转存
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" \
     http://127.0.0.1:8787/api/admin/pause
```