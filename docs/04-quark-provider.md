# 夸克 Provider（基于实测）

> 官方 Skill 版本 1.0.25
> 安装位置 `~/.qwen/skills/quarkclouddrive/`
> 入口 `scripts/quark-drive.cjs`（打包产物，**不读源码**，只调命令）

---

## 1. 调用约定

### 1.1 进程调用

```js
spawn(process.execPath, [
  CLI_PATH, 'saveas',
  '--url', url,
  '--passcode', passcode,
  '--to-pdir-path', bucketPath,
  '--session-input', rawUserQuery,
  '--session-id', sessionId
], {
  env: { ...process.env, CLAUDECODE: '1' },   // 必须，否则 -104
  timeout: 60_000,
  windowsHide: true
})
```

**必须注意**：

| 约束 | 说明 |
|---|---|
| `CLAUDECODE=1` | 不加会返回 `code -104 无法识别当前 Agent 环境`（已实测） |
| `--session-input` | 传用户原始提问；非对话场景可省略 |
| `--session-id` | 格式 `{unix秒}-{6位随机}`，同一会话复用 |
| 输出格式 | NDJSON，逐行 `{code,msg,action,type,data}`；取最后一条 `type:"result"` |
| 单进程串行 | 转存并发必须为 1，避免同账号并发冲突 |
| 超时 | 转存 60s，分享 30s，查询 15s |

### 1.2 输出解析

```js
function parseNdjson(stdout) {
  let last = null;
  for (const line of stdout.split('\n')) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try { const o = JSON.parse(s); if (o.type === 'result') last = o; } catch {}
  }
  return last;
}
```

---

## 2. 能力矩阵（实测）

| 能力 | 命令 | 关键参数 | 返回 | 状态 |
|---|---|---|---|---|
| 登录 | `login --token <code>` | 授权码 | `status: install_confirmed` | ✅ 已验证 |
| 用户/容量 | `get-user-info` | — | `vipInfo{capacity,used,vipType,expiresIn}`、`nickname` | ✅ 已验证 |
| 转存 | `saveas` | `--url --passcode --to-pdir-path` | 待实测 | ✅ 命令存在 |
| 创建分享 | `share <fids...>` | `--title --url-type --expired-type` | 待实测 | ✅ 命令存在 |
| 分享详情 | `share-detail --url` | — | 待实测 | ✅ 命令存在 |
| 分享内搜索 | `share-search` | — | 待实测 | ✅ 命令存在 |
| 列目录 | `browse --parent-fid` | `--all --task-dir` | FID/名称/大小 | ✅ 命令存在 |
| 网盘内搜索 | `search --keyword` | `--parent-fid --stdout-only` | FID 列表 | ✅ 命令存在 |
| 建目录 | `create-folder` | 路径/父 FID | FID | ✅ 命令存在 |
| 移动 | `move <fids...>` | 目标目录 | — | ✅ 命令存在 |
| 删除 | — | — | — | ❌ **不存在** |
| 清空目录/回收站 | — | — | — | ❌ **不存在** |
| 下载 | `download` | — | 本地文件 | ✅ 命令存在 |
| 上传 | `upload` | `--parent-fid` | — | ✅ 命令存在 |

**结论**：转存、分享、列目录、建目录、移动都有；**唯独没有删除**。容量回收必须由 `cleanup.mjs`（Cookie）承担。

---

## 3. Provider 接口

```ts
interface QuarkProvider {
  // 探活：同时返回容量，可兼作"健康检查"
  health(): Promise<{
    ok: boolean; health: 'ok'|'expired'|'captcha'|'unbound';
    nickname?: string; vip?: string;
    capacity?: number; used?: number; vipExpireAt?: string;
  }>;

  // 建目录（幂等：已存在则返回已有 FID）
  ensureDir(path: string): Promise<{ fid: string }>;

  // 转存，并返回可用于分享的文件 FID
  saveAs(input: {
    url: string; passcode?: string; toPath: string;
  }): Promise<{
    fileFid: string; name?: string; size?: number;
  }>;

  // 创建分享
  createShare(input: {
    fids: string[]; title?: string; expiredType?: number;
  }): Promise<{ shareUrl: string; passcode: string }>;

  // 列目录（用于校验与取 FID）
  listDir(input: { path?: string; fid?: string }): Promise<Array<{
    fid: string; name: string; size: number; isDir: boolean; updatedAt?: string;
  }>>;
}
```

实现类：`QuarkSkillProvider`（`src/server/lib/quark.mjs`）。

---

## 4. 转存后如何拿到 FID（已定论：方案 A）

`saveas` 的 `data.save_as.save_as_top_fids[]` 直接给出可用于 `share` 的短 FID，**不需要**目录差集或文件名匹配。

| 优先级 | 方案 | 状态 |
|---|---|---|
| A | `saveas` 返回 `save_as.save_as_top_fids[]` | ✅ **已实测，采用**（T1/T9） |
| B | `browse --parent-fid <桶 FID>` 按文件名匹配 | 仅作为兜底，当前未启用 |
| C | `search --keyword <文件名>` | 不采用（同名文件会取错） |

同一次 `saveas` 还会返回 `save_as.to_pdir_fid`，它是**桶目录的短 FID**，可以直接存进 `buckets.pdir_fid` 供 P4 删除模块当 `parent_fid` 使用（T8）。

---

## 5. 分享有效期（已实测）

`--expired-type <number>` 是数字枚举。**实测 `1` = 永久**：

```json
{ "expired_type": 1, "expired_at": 4102416000000, "expired_left": 2306722100674 }
```

`4102416000000` = 2100-01-01，即"永久"。设计上直接取 `1`，因为：

- 前端展示 10 分钟是**展示层倒计时**，不依赖真实有效期
- 分享长期有效 → 可缓存复用 → 创建分享次数从「点击数」降到「资源数」
- 真实回收由 `cleanup` 删除文件触发，删除后分享自然失效

`2/3/4` 的映射待需要时再测，当前不需要。

---

## 6. 失败模式与处理

| 现象 | 判定 | 处理 |
|---|---|---|
| `code -104` | 缺 `CLAUDECODE` | 注入环境变量重试一次 |
| `code -1408` / msg 含"未授权" | 授权失效 | `accounts.health='unbound'`，全站降级为原链接，告警 |
| msg 含"容量"/"空间不足" | 容量满 | `capacity.mjs` 置 `stop`，触发紧急回收 |
| msg 含"验证码"/"验证" | 风控 | `health='captcha'`，暂停转存与删除，人工介入 |
| HTTP/进程超时 | 网络或卡死 | 重试 2 次（退避 2s/6s），仍失败则任务 `failed` |
| 分享创建被拒 | 频控/权限 | 退避 30s 重试 1 次，仍失败 → `degraded` |
| 转存成功但无 FID | 返回值缺失 | 走「目录差集」方案 B |

**重试上限**：转存 3 次、分享 2 次、删除 3 次。超过即终结并写 `events`。

---

## 7. 登录态管理

```
启动时：get-user-info → 更新 accounts（昵称/容量/会员/到期）
每 30 分钟：get-user-info 探活
失效时：health=expired → 暂停转存队列 → 告警（不自动 login，因为需人工授权码）
维护方式：运维执行
  node quark-drive.cjs login --token <新授权码>
  然后 POST /api/admin/quark/refresh
```

**为什么不在服务里自动 login**：`login` 需要人工在浏览器授权或提供一次性授权码，无法在后台静默完成。自动化它既不安全也不稳定。

---

## 8. 频控预算

| 操作 | 频率 | 说明 |
|---|---|---|
| `saveas` | 串行，间隔 3–8s 随机 | 500 次/天，约 1 次/3 分钟，压力很小 |
| `share` | 每个资源 1 次（缓存复用） | 500 次/天 |
| `get-user-info` | 30 分钟 1 次 | 探活 |
| `browse` | 转存后 1 次 + 删除前 1 次 | 约 1000 次/天 |
| 删除（Cookie） | 4 次/天 | 独立模块 |

**总调用 ≈ 2500 次/天**，平均 1.7 次/分钟。这个量级对单账号是温和的，真正的风险点是**并发**与**异常重试**，所以必须串行 + 失败即停。

---

## 9. 实测记录（2026-11-26，真实账号）

### 9.1 已确认

| # | 结论 | 证据 |
|---|---|---|
| T1 | `saveas` 返回 `data.save_as.save_as_top_fids[]`（32 位短 FID），可直接传给 `share` | 转存返回 `["a45237ee89274172a04852603a66f32a"]` |
| T2 | `share` 返回 `{pwd_id, share_url, url_type, expired_type}`；`url_type=1` 时**不返回 passcode** | `https://pan.quark.cn/s/abc123def456` |
| T3 | `--expired-type 1` = **永久**（`expired_at` = 2100-01-01） | `share-detail` |
| T4 | `browse` 输出 JSONL，字段 `fid/filename/size/file_type/full_path/created_at`；**FID 为 100 字符加密串**，与 `saveas` 的 32 位短 FID 格式不同 | 根目录 7 项 |
| T5 | `--to-pdir-path` **生效**，缺失子目录会自动创建；返回的 `save_path` 字段不可信（显示"来自：分享"） | 文件实际位于 `推广中转/test` |
| T6 | 根目录实际存在 `推广中转`、`来自：ClaudeCode`、`来自：分享`、`文件分享`、`夸克云解压`、`我的备份`、`夸克上传文件` | `browse --parent-fid 0` |

实测中使用的资源仅 **133 MB**（295 个 txt 文件的合集），占用可忽略。

### 9.2 由此产生的设计修正

1. **不需要"目录差集"**：`save_as_top_fids` 直接可用，`Provider.saveAs` 返回该字段即可。
2. **FID 双格式**：`transfers.file_fid` 存**短 FID**（供 `share`）；删除前用 `browse` 取**长 FID**，两者不可混用。
3. **分享默认永久**：`--expired-type 1`，与前端 10 分钟倒计时完全兼容。
4. **`url_type=1` 无提取码**：推广更方便；若需防爬/限流，改 `url_type=2` 并回传 `passcode`（待测）。
5. **目录以 `--to-pdir-path` 为准**，忽略返回值里的 `save_path`。
6. **桶路径白名单**：根目录 `/推广中转/` 真实存在，正则可直接使用。

### 9.3 P3 真实链路实测（端到端）

| # | 项目 | 结论 |
|---|---|---|
| T7 | 端到端耗时 | `saveas` + `share` = **11.1 s**（首次），二次 `acquire` 命中缓存 **0 次 CLI 调用** |
| T8 | `saveas` 的 `save_as.to_pdir_fid` | 是**桶目录的短 FID**，可直接作为后续 `browse`/删除的 `parent_fid` 保存 |
| T9 | `file_fid` 与分享内容 | `saveas` 的 `save_as_top_fids[0]` 与生成的分享里文件的 fid **一致**，可作为唯一对账键 |
| T10 | `browse` 输出结构 | `result.data.file_list` 只是**最多 5 条的预览**；全量必须用 `--all --task-dir <dir>`，然后读 `data.file_path` 指向的 JSONL |
| T11 | `browse` 副作用 | 不传 `--task-dir` 时会在**当前工作目录**生成 `browse/*.jsonl`，必须显式传任务目录 |
| T12 | 客态链接检测 | `share-detail --url` 无需登录即可判断链接有效性，适合放在"验证链接"阶段 |
| T13 | 错误码归类 | `41006` 不存在 / `41011` 已失效 / `41012` 取消分享 / `41031` 分享者被封禁，均属**不可重试**的链接失效 |
| T14 | 上游数据质量 | 15 条样本中 **7 条已失效（47%）**，说明"先验证再转存"比"直接转存"更省配额 |

**T13 的代价已实测**：归类修复前，`41012` 落进 `unknown`（可重试），一条失效链接会连跑 **3 次 `saveas`**（3×12 s + 8 s 退避）；修复后一次即终止。日志证据：`[queue] 任务 2 第 1/2 次失败（unknown）`。

**由 T14 得出的待办（P4）**：`acquire` 前先跑一次 `share-detail`（客态、不消耗转存额度），失效的直接给原链接并把 `resources.status` 置 `invalid`。**已于 2026-11-26 落地**，见 9.3.1。

### 9.3.1 链接检测实测（客态，不占额度）

对库中 15 条 quark 资源跑 `share-detail`：

| 结果 | 条数 | 错误码分布 |
|---|---|---|
| 有效 | 8 | — |
| 失效 | 7 | `41006`×1、`41011`×1、`41012`×3、`41031`×2 |

- 单条耗时约 **1.2–2.0 s**；批量并发 2、5 条约 **2.5 s**
- 同一链接多次检测结论一致，无抖动
- 检测**不需要登录**，与转存用的登录态互不影响
- 收益：失效链接从「排队 12 s 后失败」变成「立即降级」，结果页也能如实标红

因此 `verifyLink` 放在队列 `verifying` 阶段，并给结论设 6 小时有效期（`CHECK_TTL_HOURS`），避免每次获取都多花 2 s。

### 9.4 剩余待测

| # | 项目 | 触发条件 |
|---|---|---|
| T15 | `expired-type 2/3` 的实际天数 | 需要时 |
| T16 | `url-type 2` 是否返回 `passcode` | 需要私密分享时 |
| T17 | 转存频控阈值 | 上线前压测 |
| T18 | 网页删除接口参数、长/短 FID 兼容性 | 拿到 Cookie |
| T19 | 删除非空目录是否支持 | 拿到 Cookie |
| T20 | Cookie 保活时长 | 拿到 Cookie |

---

## 10. 合规边界

- 只调官方命令，不逆向 Skill 内部实现（`SKILL.md` 明确禁止读源码）。
- 删除走用户自己的网页登录态，只操作白名单目录。
- 不做验证码绕过、设备指纹伪造、多账号轮换规避。
- 所有操作写 `events`，可审计。