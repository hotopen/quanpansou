/**
 * P1 静态演示数据
 * 生成规则：固定标题 × 版本变体 × 13 类网盘，确定性伪随机（同一关键词结果稳定）。
 * 其中故意埋入：广告 2 条、重复 URL 2 条、失效 1 条，用于验证清洗逻辑。
 */

const GB = 1024 ** 3;

const GROUPS = [
  { key: '流浪地球2', base: '流浪地球2', year: '2023', gb: 28 },
  { key: '流浪地球', base: '流浪地球', year: '2019', gb: 12 },
  { key: '三体', base: '三体', year: '2023', gb: 7, series: '全30集' },
  { key: '庆余年', base: '庆余年', year: '2024', gb: 6, series: '全36集' },
  { key: '黑神话悟空', base: '黑神话：悟空', year: '2024', gb: 62 },
  { key: '黑神话', base: '黑神话：悟空', year: '2024', gb: 62 },
  { key: '哪吒', base: '哪吒之魔童闹海', year: '2025', gb: 22 },
  { key: '沙丘', base: '沙丘2', year: '2024', gb: 30 },
  { key: '繁花', base: '繁花', year: '2023', gb: 9, series: '全30集' },
  { key: '狂飙', base: '狂飙', year: '2023', gb: 8, series: '全39集' },
];

const EDITIONS = [
  { tag: '4K.HDR.60帧.国语中字', gb: 1.0 },
  { tag: '2160P.蓝光原盘.REMUX.H.265', gb: 1.6 },
  { tag: '1080P.国粤双语.中英字幕', gb: 0.5 },
  { tag: 'WEB-DL.4K.HDR10+.DTS-HD', gb: 0.9 },
  { tag: '1080P.中英双字.H.264', gb: 0.45 },
  { tag: '8K.超清.收藏版.杜比视界', gb: 2.4 },
  { tag: '4K.SDR.国语.外挂字幕', gb: 0.8 },
  { tag: '720P.国语中字', gb: 0.25 },
];

const TYPE_ORDER = [
  'quark', 'baidu', 'aliyun', 'xunlei', 'uc', 'mobile', 'guangya',
  'tianyi', '115', 'pikpak', '123', 'magnet', 'ed2k',
];

/** 每类条目数：quark 最多，用于演示分页与 Tab 计数差异 */
const TYPE_WEIGHTS = {
  quark: 62, baidu: 41, aliyun: 36, xunlei: 26, uc: 29, mobile: 21,
  guangya: 16, tianyi: 23, 115: 18, pikpak: 15, 123: 20, magnet: 19, ed2k: 13,
};

function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function hex(str, len) {
  let out = '';
  let salt = 0;
  while (out.length < len) {
    out += fnv(`${str}#${salt++}`);
  }
  return out.slice(0, len);
}

function makeUrl(type, seed) {
  const h = hex(seed, 12);
  switch (type) {
    case 'quark': return `https://pan.quark.cn/s/${h}`;
    case 'baidu': return `https://pan.baidu.com/s/1${hex(seed + 'b', 10)}`;
    case 'aliyun': return `https://www.aliyundrive.com/s/${hex(seed + 'a', 11)}`;
    case 'xunlei': return `https://pan.xunlei.com/s/${hex(seed + 'x', 14)}`;
    case 'uc': return `https://drive.uc.cn/s/${h}`;
    case 'mobile': return `https://yun.139.com/shareweb/#/w/i/${hex(seed + 'm', 12)}`;
    case 'guangya': return `https://pan.guangyapan.com/s/${h}`;
    case 'tianyi': return `https://cloud.189.cn/t/${hex(seed + 't', 12)}`;
    case '115': return `https://115.com/s/${hex(seed + 'n', 11)}`;
    case 'pikpak': return `https://mypikpak.com/s/${hex(seed + 'p', 12)}`;
    case '123': return `https://www.123pan.com/s/${hex(seed + 'e', 11)}`;
    case 'magnet': return `magnet:?xt=urn:btih:${hex(seed + 'g', 40)}`;
    case 'ed2k': return `ed2k://|file|${hex(seed + 'd', 8)}.mkv|${1073741824}|${hex(seed + 'f', 32)}|/`;
    default: return `https://example.com/${h}`;
  }
}

function pickGroup(kw) {
  const k = String(kw || '').trim();
  if (!k) return null;
  let best = null;
  for (const g of GROUPS) {
    if (k === g.key) return g;
    if (k.includes(g.key) || g.key.includes(k)) {
      if (!best || g.key.length > best.key.length) best = g;
    }
  }
  return best;
}

/** 生成某一关键词的 merged_by_type */
export function buildMockMerged(kw) {
  const group = pickGroup(kw) || {
    base: String(kw).trim(),
    year: String(new Date().getFullYear()),
    gb: 4,
  };

  const items = [];
  let i = 0;

  for (const type of TYPE_ORDER) {
    const weight = TYPE_WEIGHTS[type] || 10;
    for (let j = 0; j < weight; j++, i++) {
      const ed = EDITIONS[i % EDITIONS.length];
      const seed = `${group.base}|${type}|${ed.tag}|${i}`;
      const size = Math.round(ed.gb * group.gb * GB * (0.85 + (i % 5) * 0.06));

      let note = `${group.base}.${group.year}.${ed.tag}`;
      if (group.series && i % 3 === 0) note = `${group.base}.${group.year}.${group.series}.${ed.tag}`;

      items.push({
        disk_type: type,
        url: makeUrl(type, seed),
        password: type === 'baidu' && i % 4 === 0 ? hex(seed + 'pwd', 4) : '',
        note,
        datetime: new Date(Date.now() - (i * 1.7 + 0.6) * 3600e3).toISOString(),
        source: 'demo',
        size_bytes: size,
        _seed: seed,
      });
    }
  }

  // 广告样本（应被过滤）
  items.push({
    disk_type: 'quark',
    url: 'https://pan.quark.cn/s/ad0000000001',
    password: '',
    note: '加微信 vx123456 进群领取 100T 免费资源大合集',
    datetime: new Date().toISOString(),
    source: 'demo',
    size_bytes: 0,
  });
  items.push({
    disk_type: 'baidu',
    url: 'https://pan.baidu.com/s/1ad00000002',
    password: '',
    note: '关注公众号 网盘搜索神器 资源违规两分钟删除',
    datetime: new Date().toISOString(),
    source: 'demo',
    size_bytes: 0,
  });

  // 重复样本（应被去重）
  if (items[0]) {
    items.push({ ...items[0], note: `${items[0].note} 备用`, datetime: new Date().toISOString() });
  }

  // 失效样本
  items.push({
    disk_type: 'aliyun',
    url: 'https://www.aliyundrive.com/s/expired000001',
    password: '',
    note: `${group.base}.${group.year}.4K.HDR.已失效样本`,
    datetime: new Date(Date.now() - 86400e3 * 30).toISOString(),
    source: 'demo',
    size_bytes: 0,
    _expired: true,
  });

  return items;
}

export const SUGGEST_WORDS = [
  '流浪地球2', '流浪地球2 4K', '流浪地球2 蓝光',
  '三体 电视剧', '三体 动画', '三体 全集',
  '庆余年 第二季', '庆余年 全集',
  '黑神话悟空', '黑神话悟空 修改器',
  '哪吒之魔童闹海', '哪吒 4K',
  '沙丘2', '繁花 全集', '狂飙 全集',
  '周处除三害', '热辣滚烫', '第二十条',
  '奥本海默', '芭比', '蜘蛛侠 纵横宇宙',
];

export const HOT_WORDS = [
  '流浪地球2', '三体', '庆余年', '黑神话悟空', '哪吒',
  '繁花', '狂飙', '沙丘2', '奥本海默', '周处除三害',
];