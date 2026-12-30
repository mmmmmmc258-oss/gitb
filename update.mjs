// 每天跑一次：在全 GitHub 的热门项目里，按真实涨星排出 1/3/7/30 天榜和总榜（board.json），
// 再给已经写好介绍的项目配上星数和涨星，写成 apps.json（App 读这个）
// 只用 gh 命令，GitHub Actions 自带。用法：node update.mjs
// 同一天里再跑（比如刚加了介绍），涨星直接用 board.json 里当天查过的，不重新扫，几分钟就好；要重扫加 --full
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';

const read = (f, d) => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d;
const write = (f, v, s = 1) => { fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, s) + '\n'); fs.renameSync(f + '.tmp', f); };
const nap = ms => new Promise(r => setTimeout(r, ms));
const gh = (...a) => JSON.parse(execFileSync('gh', ['api', ...a], {encoding: 'utf8', maxBuffer: 1 << 27, stdio: ['ignore', 'pipe', 'pipe']}));
const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
const dayOf = n => new Date(now - n * 864e5).toISOString().slice(0, 10);
const today = dayOf(0), WINDOWS = [1, 3, 7, 30];

const FULL = process.argv.includes('--full'), TOP = 60, BUDGET = 880;   // Actions 一小时只给 1000 次查询

// GitHub 搜索一分钟最多 30 次，所以每次之间歇一下；失败会重试
async function search(q, page = 1) {
  for (let i = 0; ; i++) {
    await nap(2300);
    try {
      const r = gh('-X', 'GET', 'search/repositories', '-f', 'q=' + q, '-f', 'sort=stars', '-f', 'per_page=100', '-f', 'page=' + page);
      if (r.incomplete_results && i < 5) { await nap(3000 * i); continue; }   // GitHub 没搜完就返回了，会漏项目，要重搜
      return r.items;
    } catch (e) { if (i >= 6) throw e; await nap(20000); }
  }
}

const catalog = read('catalog.json'), seen = read('seen.json', {}), old = read('apps.json', {apps: []}), last = read('board.json', {repos: {}});
const ids = catalog.map(a => a.id), key = r => r.toLowerCase();
if (new Set(ids).size !== ids.length || ids.some(i => !/^[a-z0-9]+$/.test(i) || /^(license|log|find|add)$/.test(i))) throw Error('catalog.json 里的 id 重复或不合规');
if (new Set(catalog.map(a => key(a.repo))).size !== ids.length) throw Error('catalog.json 里有重复的项目');
const DRAWN = 'powertoys excalidraw localsend readest squoosh handbrake organicmaps'.split(' ');   // 这几个的头像直接画在 App 里，没有图片
for (const a of catalog) for (const p of [a.id + '-0', ...(DRAWN.includes(a.id) ? [] : [a.id + '-f']), ...a.shots]) if (!fs.existsSync(`img/${p}.webp`)) throw Error(`缺图 img/${p}.webp`);

// 1. App 里的项目：抓最新星数
const found = new Map(), put = r => found.set(key(r.full_name), r), mine = catalog.map(a => a.repo);
for (let i = 0; i < mine.length; i += 5) (await search(mine.slice(i, i + 5).map(r => 'repo:' + r).join(' '))).forEach(put);
if (!mine.some(r => found.has(key(r)))) throw Error('一个项目都没抓到，今天不更新');

// 2. 扫一遍全 GitHub 的热门和新项目。一次搜索最多给 1000 个，所以按星数从高到低一段一段取
const scan = FULL || last.day !== today;
async function pool(q, lo) {
  for (let hi = 1e7; hi >= lo;) {
    let min = hi, n = 0;
    for (let p = 1; p <= 10; p++) { const l = await search(`stars:${lo}..${hi} archived:false ${q}`, p); l.forEach(put); n += l.length; if (l.length) min = l.at(-1).stargazers_count; if (l.length < 100) return; }
    hi = min < hi ? min : hi - 1;
  }
}
const repos = {};   // 今天查过涨星的：{小写名: {repo, star, inc, …}}
if (scan) {
  const usual = Math.max(...[1, 2, 3, 4, 5, 6, 7].map(n => Object.keys(read(`days/${dayOf(n)}.json`, {})).length));   // 最近一周最多扫到过几个
  for (let i = 0; i < 2; i++) {
    await pool(`created:>${dayOf(31)}`, 200);
    await pool(`created:${dayOf(200)}..${dayOf(31)}`, 1500);
    await pool('', 20000);
    await pool(`pushed:>${dayOf(30)}`, 5000);
    if (found.size >= usual * .96) break;
    console.log(`只扫到 ${found.size} 个，前几天有 ${usual} 个，${i ? '补扫后还是少，先用这些' : '多半漏了，再扫一遍补上'}`);
  }
  const snap = {};
  for (const [k, r] of [...found].sort((a, b) => a[0] < b[0] ? -1 : 1)) snap[k] = r.stargazers_count;
  write(`days/${today}.json`, snap, 0);
  for (const f of fs.readdirSync('days')) if (f.slice(0, 10) < dayOf(40)) fs.rmSync('days/' + f);
} else Object.assign(repos, last.repos);

// 3. 真实涨星：GitHub 官方的每日涨星记录（stargazers/history，按周一条，days 从周日起每天一个数），
// 加的是今天之前整 N 天。项目建好之前的日子算 0；别的缺了就是没有，不估
let asked = 0, failed = 0;
function history(r) {
  asked++;
  try {
    const day = {}, out = {}, born = r.created_at.slice(0, 10);
    for (const w of gh(`repos/${r.full_name}/stargazers/history?per_page=6`)) w.days.forEach((n, i) => { day[new Date((w.week + i * 86400) * 1000).toISOString().slice(0, 10)] = n; });
    for (const n of WINDOWS) { const l = Array.from({length: n}, (_, i) => day[dayOf(i + 1)] ?? (dayOf(i + 1) < born ? 0 : null)); if (l.every(Number.isInteger)) out[n] = l.reduce((a, b) => a + b, 0); }
    return out;
  } catch (e) { failed++; console.log(`${r.full_name} 没拿到涨星记录：` + String(e.stderr || e.message).slice(0, 120)); return {}; }
}
const check = k => { const r = found.get(k); if (r && !repos[k]?.inc?.[30] && asked < BUDGET + 60) repos[k] = {inc: history(r)}; };
mine.map(key).forEach(check);
if (scan) {
  // 一万多个项目没法都查，先估谁涨得多：昨天、上周、上月记的星数相减；新项目看平均每天多少星；昨天榜上的接着查
  const days = [...found.values()].map(r => ({k: key(r.full_name), star: r.stargazers_count, age: Math.max(1, (now - Date.parse(r.created_at)) / 864e5)}));
  const past = Object.fromEntries(WINDOWS.map(n => [n, read(`days/${dayOf(n)}.json`, {})]));
  const top = (score, n) => days.map(d => [score(d), d.k]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, n).map(x => x[1]);
  const order = [read('watch.json', []).map(key), ...WINDOWS.map(n => top(d => last.repos[d.k]?.inc?.[n] || 0, 120)),
    ...WINDOWS.map(n => top(d => d.k in past[n] ? d.star - past[n][d.k] : 0, 200)), ...[1, 3, 7, 30].map(n => top(d => d.star / Math.max(d.age, n), 200))];
  for (let i = 0; i < Math.max(...order.map(l => l.length)); i++) for (const l of order) if (l[i] && asked < BUDGET) check(l[i]);
  if (failed > asked / 5) throw Error(`涨星记录 ${asked} 个里有 ${failed} 个没拿到，今天的榜不准，不更新`);
  const got = Object.values(repos).filter(r => 1 in r.inc).length;
  if (got < asked * .8) throw Error(`昨天的涨星只有 ${got}/${asked} 个项目有，GitHub 可能还没算完，等下一次再跑`);
}
for (const k in repos) { const r = found.get(k); if (r) Object.assign(repos[k], {repo: r.full_name, star: r.stargazers_count, born: r.created_at.slice(0, 10), pushed: r.pushed_at.slice(0, 10), lang: r.language, home: r.homepage || '', about: (r.description || '').slice(0, 300)}); }

// 4. 五个榜，每个前 60 名；总榜按总星数。seen.json 里的（恶意、破解、色情这类）不上榜
const rank = score => Object.keys(repos).filter(k => !(k in seen) && score(repos[k]) > 0).sort((a, b) => score(repos[b]) - score(repos[a]) || (a < b ? -1 : 1)).slice(0, TOP);
if (scan) for (const [k, r] of [...found].sort((a, b) => b[1].stargazers_count - a[1].stargazers_count).slice(0, TOP)) repos[k] ??= {repo: r.full_name, star: r.stargazers_count, born: r.created_at.slice(0, 10), pushed: r.pushed_at.slice(0, 10), lang: r.language, home: r.homepage || '', about: (r.description || '').slice(0, 300), inc: {}};
const lists = {...Object.fromEntries(WINDOWS.map(n => [n, rank(r => r.inc[n] || 0)])), all: rank(r => r.star)};
write('board.json', {day: today, at: now.toISOString(), scanned: scan ? found.size : last.scanned, checked: Object.keys(repos).length, lists, repos}, 0);

// 5. App 读的数据
const cn = d => `${+d.slice(5, 7)} 月 ${+d.slice(8, 10)} 日`;
const apps = catalog.map(a => {
  const {repo, ...rest} = a, r = found.get(key(repo)), was = old.apps.find(x => x.id === a.id);
  if (!r) { console.log('这次没抓到，沿用上次的：' + repo); return was ? {...rest, star: was.star, on: was.on, upd: was.upd, inc: {}} : null; }
  return {...rest, star: r.stargazers_count, on: cn(today), upd: r.pushed_at.slice(0, 10), inc: repos[key(repo)]?.inc || {}};
}).filter(Boolean);
write('apps.json', {v: 1, at: now.toISOString(), day: cn(today), apps});

const have = new Set(mine.map(key));
console.log(`${today}：扫了 ${found.size} 个，查了 ${asked} 个的涨星（${failed} 个没拿到），App 里 ${apps.length} 个`);
for (const n in lists) console.log(`${n} 榜前 20 里还没写介绍的：` + (lists[n].slice(0, 20).filter(k => !have.has(k)).join(' ') || '没有'));
