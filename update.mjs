// 每天跑一次：记下星数 → 算 1/3/7/30 天涨了多少 → 写 apps.json（App 读这个）
// 只用 gh 命令，GitHub Actions 自带。用法：node update.mjs
// 找新项目：node update.mjs --candidates <文件>，只把候选写到那个文件，不改仓库里的东西。候选没筛过，不要提交上来
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';

const read = (f, d) => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d;
const write = (f, v, s = 1) => { fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, s) + '\n'); fs.renameSync(f + '.tmp', f); };
const nap = ms => new Promise(r => setTimeout(r, ms));
const gh = (...a) => JSON.parse(execFileSync('gh', ['api', ...a], {encoding: 'utf8', maxBuffer: 1 << 27, stdio: ['ignore', 'pipe', 'pipe']}));
const now = process.env.NOW ? new Date(process.env.NOW) : new Date();
const dayOf = n => new Date(now - n * 864e5).toISOString().slice(0, 10);
const OUT = process.argv[2] === '--candidates' ? process.argv[3] : '';
if (process.argv[2] && !OUT) throw Error('用法：node update.mjs [--candidates 文件]');
const today = dayOf(0), WINDOWS = [1, 3, 7, 30];

// GitHub 搜索一分钟最多 30 次，所以每次之间歇一下；失败重试两次
async function search(q, page = 1, per = 100) {
  for (let i = 0; ; i++) {
    await nap(2300);
    try {
      const r = gh('-X', 'GET', 'search/repositories', '-f', 'q=' + q, '-f', 'sort=stars', '-f', 'per_page=' + per, '-f', 'page=' + page);
      if (r.incomplete_results && i < 2) continue;
      return r.items;
    } catch (e) { if (i >= 2) throw e; await nap(20000); }
  }
}

const catalog = read('catalog.json'), seen = read('seen.json', {}), old = read('apps.json', {apps: []});
const ids = catalog.map(a => a.id);
if (new Set(ids).size !== ids.length || ids.some(i => !/^[a-z0-9]+$/.test(i) || /^(license|log|find|add)$/.test(i))) throw Error('catalog.json 里的 id 重复或不合规');
for (const a of catalog) for (const p of [a.id + '-0', ...a.shots]) if (!fs.existsSync(`img/${p}.webp`)) throw Error(`缺图 img/${p}.webp`);

// 1. 抓星数
const BAD = /nsfw|porn|hentai|uncensored|18\+|\bsex|jailbreak|破甲|破限|crack|keygen|piracy|cheat|aimbot|exploit|pentest|渗透/i;   // 这类不碰
const found = new Map(), put = r => { if (mine.includes(r.full_name) || !BAD.test([r.full_name, r.description, ...(r.topics || [])].join(' '))) found.set(r.full_name.toLowerCase(), r); };
const mine = catalog.map(a => a.repo);
for (let i = 0; i < mine.length; i += 5) (await search(mine.slice(i, i + 5).map(r => 'repo:' + r).join(' '))).forEach(put);
if (!mine.some(r => found.has(r.toLowerCase()))) throw Error('一个项目都没抓到，今天不更新');
const got = new Set(mine.map(r => r.toLowerCase()).filter(r => found.has(r)));

// 2. 顺便记一大批热门项目的星数，用来发现突然涨起来的
const pool = async (q, pages) => { for (let p = 1; p <= pages; p++) { const l = await search(q, p); l.forEach(put); if (l.length < 100) break; } };
const fresh = dayOf(60);
try {
  await pool('stars:>45000 archived:false', 10);
  await pool('stars:20000..45000 archived:false', 10);
  await pool(`created:>${fresh} stars:>300 archived:false`, 5);
} catch (e) { console.log('热门项目没抓全，先用抓到的：' + String(e.message).slice(0, 200)); }

const snap = {};
for (const [k, r] of [...found].sort((a, b) => a[0] < b[0] ? -1 : 1)) snap[k] = r.stargazers_count;
if (!OUT) write(`days/${today}.json`, snap, 0);
if (!OUT) for (const f of fs.readdirSync('days')) if (f.slice(0, 10) < dayOf(40)) fs.rmSync('days/' + f);

// 3. 算涨星。只认正好那天的记录；7 天、30 天允许差一天。没有就是没有，不估
const past = Object.fromEntries(WINDOWS.map(n => [n, [read(`days/${dayOf(n)}.json`), n >= 7 ? read(`days/${dayOf(n + 1)}.json`) : null].filter(Boolean)]));
const grew = (repo, n) => { const k = repo.toLowerCase(), was = past[n].find(d => k in d); return was && k in snap ? snap[k] - was[k] : null; };

// 记录还没攒够时，问 GitHub 要“最近点星的时间”直接数（不扣掉取消的星）。拿不到就空着
let budget = 700;
function counted(repo) {
  const [owner, name] = repo.split('/'), out = {}, cut = WINDOWS.map(n => +now - n * 864e5);
  const q = 'query($o:String!,$n:String!,$c:String){repository(owner:$o,name:$n){stargazers(first:100,after:$c,orderBy:{field:STARRED_AT,direction:DESC}){edges{starredAt}pageInfo{hasNextPage endCursor}}}}';
  let cur = '', n = 0, i = 0, prev = Infinity;
  try {
    for (let p = 0; p < 150 && budget-- > 0; p++) {
      const s = gh('graphql', '-f', 'query=' + q, '-f', 'o=' + owner, '-f', 'n=' + name, ...(cur ? ['-f', 'c=' + cur] : [])).data.repository.stargazers;
      for (const e of s.edges) {
        const t = Date.parse(e.starredAt);
        if (!(t <= prev)) throw Error('顺序不对'); prev = t;
        while (i < cut.length && t < cut[i]) out[WINDOWS[i++]] = n;
        n++;
      }
      if (i >= cut.length) break;
      if (!s.pageInfo.hasNextPage) break;
      cur = s.pageInfo.endCursor;
    }
  } catch (e) { console.log(`${repo} 数不了最近点星：` + String(e.stderr || e.message).slice(0, 160)); }
  return out;
}

if (!OUT) {
const cn = d => `${+d.slice(5, 7)} 月 ${+d.slice(8, 10)} 日`;
const apps = catalog.map(a => {
  const {repo, ...rest} = a, r = found.get(repo.toLowerCase()), was = old.apps.find(x => x.id === a.id);
  if (!r) { console.log('这次没抓到，沿用上次的：' + repo); return was ? {...rest, star: was.star, on: was.on, upd: was.upd, inc: {}} : null; }
  const inc = {}; for (const n of WINDOWS) { const v = grew(repo, n); if (v !== null) inc[n] = v; }
  if (WINDOWS.some(n => !(n in inc))) { const c = counted(repo); for (const n of WINDOWS) if (!(n in inc) && n in c) inc[n] = c[n]; }
  return {...rest, star: r.stargazers_count, on: cn(today), upd: r.pushed_at.slice(0, 10), inc};
}).filter(Boolean);
write('apps.json', {v: 1, at: now.toISOString(), day: cn(today), apps});
console.log(`${today}：App 里 ${apps.length} 个，记了 ${found.size} 个项目的星数`);
console.log(apps.map(a => `${a.name} ${a.star} ${JSON.stringify(a.inc)}`).join('\n'));
} else {
// 4. 候选：不在 App 里、也没被筛掉过的。涨得快的和新冒头的在前
const cand = [...found.values()].filter(r => !got.has(r.full_name.toLowerCase()) && !(r.full_name.toLowerCase() in seen) && !r.fork).map(r => ({
  repo: r.full_name, star: r.stargazers_count, up1: grew(r.full_name, 1), up7: grew(r.full_name, 7), created: r.created_at.slice(0, 10), pushed: r.pushed_at.slice(0, 10),
  lang: r.language, license: r.license?.spdx_id || null, home: r.homepage || '', about: (r.description || '').slice(0, 200), topics: (r.topics || []).slice(0, 8),
}));
const age = c => Math.max(1, (now - Date.parse(c.created)) / 864e5);
const heat = c => c.up7 ?? (c.up1 !== null ? c.up1 * 7 : c.created >= fresh ? c.star / age(c) * 7 : 0);
cand.sort((a, b) => heat(b) - heat(a) || b.star - a.star);
write(OUT, {at: now.toISOString(), list: cand.slice(0, 150)});
console.log(`候选 ${cand.length} 个，写了前 150 个到 ${OUT}`);
}
