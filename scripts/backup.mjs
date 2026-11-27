/**
 * 每日热备
 *
 * WAL 模式下不能直接复制 .db（会漏掉 -wal 里未 checkpoint 的数据），
 * 必须用 VACUUM INTO 由 SQLite 自己导出快照。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'data', 'app.db');
const OUT_DIR = path.join(ROOT, 'data', 'backup');
const KEEP = 7;

if (!fs.existsSync(SRC)) {
  console.error(`[backup] 源库不存在：${SRC}`);
  process.exit(1);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const out = path.join(OUT_DIR, `app-${day}.db`);
if (fs.existsSync(out)) fs.rmSync(out);

const db = new DatabaseSync(SRC);
try {
  db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

// 只保留最近 KEEP 份
const files = fs.readdirSync(OUT_DIR).filter(f => f.endsWith('.db')).sort();
for (const f of files.slice(0, Math.max(0, files.length - KEEP))) {
  fs.rmSync(path.join(OUT_DIR, f));
}

const mb = (fs.statSync(out).size / 1048576).toFixed(1);
console.log(`[backup] ${out} ${mb} MB（保留 ${Math.min(files.length, KEEP)} 份）`);
