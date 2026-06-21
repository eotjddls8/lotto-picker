/* 🎯 패턴 로또 추첨기
 * - 역대 당첨번호를 GitHub 미러(smok95.github.io/lotto)에서 가져와 localStorage에 캐시
 * - 패턴(합계/홀짝/고저/연속수/번호대) 분포를 학습
 * - 말도 안 되는 조합 + 역대 당첨 조합을 제외하고, 학습한 패턴에 맞는 번호만 추천
 */

const MIRROR = (n) => `https://smok95.github.io/lotto/results/${n}.json`;
const LATEST = "https://smok95.github.io/lotto/results/latest.json";
const CACHE_KEY = "lotto_draws_v1";
const CONCURRENCY = 40;

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const dot = $("dot"), statusText = $("statusText");
const genBtn = $("genBtn"), reloadBtn = $("reloadBtn");
const resultsEl = $("results"), analysisEl = $("analysis");
const analysisCard = $("analysisCard"), ruleListEl = $("ruleList"), dataMetaEl = $("dataMeta");

let DRAWS = [];   // [{n, nums:[6 sorted], bonus, date}]
let STATS = null; // 학습된 패턴
let PAST_SET = new Set(); // 역대 조합 key

// ---------- 상태 표시 ----------
function setStatus(text, kind = "loading") {
  statusText.textContent = text;
  dot.className = "dot " + kind;
}

// ---------- 데이터 로드 ----------
function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function saveCache(arr) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(arr)); } catch {}
}

async function fetchDraw(n) {
  const res = await fetch(MIRROR(n));
  if (!res.ok) throw new Error("draw " + n + " HTTP " + res.status);
  const d = await res.json();
  return {
    n: d.draw_no,
    nums: [...d.numbers].sort((a, b) => a - b),
    bonus: d.bonus_no,
    date: (d.date || "").slice(0, 10),
  };
}

// 동시성 제한 풀
async function fetchRange(from, to, onProgress) {
  const queue = [];
  for (let n = from; n <= to; n++) queue.push(n);
  const out = [];
  let done = 0;
  async function worker() {
    while (queue.length) {
      const n = queue.shift();
      try { out.push(await fetchDraw(n)); }
      catch (e) { /* 빠진 회차는 건너뜀 */ }
      done++;
      if (onProgress && done % 20 === 0) onProgress(done);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return out;
}

async function loadData(force = false) {
  setStatus("최신 회차 확인 중…", "loading");
  genBtn.disabled = true;

  let cached = force ? [] : loadCache();
  const latest = await (await fetch(LATEST)).json();
  const latestNo = latest.draw_no;

  const haveMax = cached.reduce((m, d) => Math.max(m, d.n), 0);

  if (haveMax < latestNo) {
    const from = haveMax + 1;
    setStatus(`역대 당첨번호 불러오는 중… (${from}~${latestNo}회)`, "loading");
    const fresh = await fetchRange(from, latestNo, (done) =>
      setStatus(`역대 당첨번호 불러오는 중… ${done}/${latestNo - from + 1}`, "loading")
    );
    cached = cached.concat(fresh);
  }

  cached.sort((a, b) => a.n - b.n);
  DRAWS = cached;
  saveCache(DRAWS);

  buildModel();
  const last = DRAWS[DRAWS.length - 1];
  setStatus(`준비 완료 · 역대 ${DRAWS.length}회 학습 (최신 ${last.n}회, ${last.date})`, "ready");
  dataMetaEl.textContent = `1~${last.n}회 (${last.date} 기준)`;
  genBtn.disabled = false;
}

// ---------- 패턴 분석 ----------
const keyOf = (nums) => nums.join("-");

function decadeOf(n) {
  if (n <= 10) return 0;
  if (n <= 20) return 1;
  if (n <= 30) return 2;
  if (n <= 40) return 3;
  return 4;
}
function oddCount(nums) { return nums.filter((x) => x % 2 === 1).length; }
function lowCount(nums) { return nums.filter((x) => x <= 22).length; }
function sumOf(nums) { return nums.reduce((a, b) => a + b, 0); }
function distinctDecades(nums) { return new Set(nums.map(decadeOf)).size; }
function maxConsecRun(nums) {
  let best = 1, cur = 1;
  for (let i = 1; i < nums.length; i++) {
    cur = nums[i] === nums[i - 1] + 1 ? cur + 1 : 1;
    best = Math.max(best, cur);
  }
  return best;
}
function isArithmetic(nums) {
  const step = nums[1] - nums[0];
  for (let i = 2; i < nums.length; i++) if (nums[i] - nums[i - 1] !== step) return false;
  return true;
}
function percentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.round((p / 100) * (sortedArr.length - 1))));
  return sortedArr[idx];
}

function buildModel() {
  PAST_SET = new Set(DRAWS.map((d) => keyOf(d.nums)));

  const sums = [], runs = [], decs = [];
  const oddHist = Array(7).fill(0), lowHist = Array(7).fill(0);

  for (const d of DRAWS) {
    sums.push(sumOf(d.nums));
    runs.push(maxConsecRun(d.nums));
    decs.push(distinctDecades(d.nums));
    oddHist[oddCount(d.nums)]++;
    lowHist[lowCount(d.nums)]++;
  }
  sums.sort((a, b) => a - b);
  runs.sort((a, b) => a - b);
  decs.sort((a, b) => a - b);

  const total = DRAWS.length;
  const allow = (hist, thr = 0.03) =>
    new Set(hist.map((c, i) => (c / total >= thr ? i : -1)).filter((i) => i >= 0));

  STATS = {
    total,
    sumLo: percentile(sums, 5),
    sumHi: percentile(sums, 95),
    sumAvg: Math.round(sums.reduce((a, b) => a + b, 0) / total),
    allowedOdd: allow(oddHist),
    allowedLow: allow(lowHist),
    maxRunAllowed: Math.max(2, percentile(runs, 90)), // 보통 2~3
    minDecades: Math.max(3, percentile(decs, 10)),    // 보통 4~5
    oddHist, lowHist,
  };

  renderAnalysis();
}

// ---------- 제외 규칙 ----------
// 누가 봐도 "말도 안 되는" 조합 (역대 패턴과 무관하게 항상 제외)
function isAbsurd(nums) {
  if (maxConsecRun(nums) >= 5) return true;            // 1-2-3-4-5-6 류 (연속 5개 이상)
  if (isArithmetic(nums)) return true;                 // 등차수열 (5,10,15,20,25,30 등)
  if (oddCount(nums) === 0 || oddCount(nums) === 6) return true; // 전부 짝 or 전부 홀
  if (distinctDecades(nums) === 1) return true;        // 같은 십의 자리에 몰빵
  const lastDigits = new Set(nums.map((x) => x % 10));
  if (lastDigits.size === 1) return true;              // 끝자리가 전부 같음
  return false;
}

// 역대 패턴에 "닮은" 조합인가
function matchesPattern(nums) {
  const s = sumOf(nums);
  if (s < STATS.sumLo || s > STATS.sumHi) return false;
  if (!STATS.allowedOdd.has(oddCount(nums))) return false;
  if (!STATS.allowedLow.has(lowCount(nums))) return false;
  if (maxConsecRun(nums) > STATS.maxRunAllowed) return false;
  if (distinctDecades(nums) < STATS.minDecades) return false;
  return true;
}

// ---------- 추첨 ----------
function randomCombo() {
  const pool = Array.from({ length: 45 }, (_, i) => i + 1);
  for (let i = 0; i < 6; i++) {
    const j = i + Math.floor(Math.random() * (45 - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 6).sort((a, b) => a - b);
}

function generateOne() {
  for (let attempt = 0; attempt < 50000; attempt++) {
    const c = randomCombo();
    if (PAST_SET.has(keyOf(c))) continue; // 역대 당첨 조합 제외
    if (isAbsurd(c)) continue;            // 말도 안 되는 조합 제외
    if (!matchesPattern(c)) continue;     // 역대 패턴과 유사한 것만
    return c;
  }
  return null;
}

function generate(count) {
  const seen = new Set();
  const games = [];
  let guard = 0;
  while (games.length < count && guard < count * 200) {
    guard++;
    const c = generateOne();
    if (!c) break;
    const k = keyOf(c);
    if (seen.has(k)) continue; // 이번 추첨 내 중복 방지
    seen.add(k);
    games.push(c);
  }
  return games;
}

// ---------- 렌더링 ----------
function ballClass(n) { return "c" + (decadeOf(n) + 1); }

function renderGames(games) {
  resultsEl.innerHTML = "";
  if (!games.length) {
    resultsEl.innerHTML = `<div class="card">조건에 맞는 번호를 찾지 못했어요. 다시 시도해보세요.</div>`;
    return;
  }
  games.forEach((g, i) => {
    const row = document.createElement("div");
    row.className = "game-row";
    row.style.animationDelay = i * 0.05 + "s";
    const balls = g.map((n) => `<div class="ball ${ballClass(n)}">${n}</div>`).join("");
    row.innerHTML = `
      <span class="label">${String.fromCharCode(65 + i)}</span>
      <div class="balls">${balls}</div>
      <div class="tags">
        <span class="tag">합 ${sumOf(g)}</span>
        <span class="tag">홀${oddCount(g)}:짝${6 - oddCount(g)}</span>
        <span class="tag">저${lowCount(g)}:고${6 - lowCount(g)}</span>
      </div>`;
    resultsEl.appendChild(row);
  });
}

function renderAnalysis() {
  const s = STATS;
  const fmtSet = (set) => [...set].sort((a, b) => a - b).join(", ");
  analysisEl.innerHTML = `
    <div class="stat"><div class="k">학습한 회차</div><div class="v">${s.total}회</div></div>
    <div class="stat"><div class="k">평균 합계</div><div class="v">${s.sumAvg}</div></div>
    <div class="stat"><div class="k">합계 추천 구간</div><div class="v">${s.sumLo} ~ ${s.sumHi}</div></div>
    <div class="stat"><div class="k">자주 나온 홀수 개수</div><div class="v">${fmtSet(s.allowedOdd)}개</div></div>
    <div class="stat"><div class="k">자주 나온 저번호 개수</div><div class="v">${fmtSet(s.allowedLow)}개</div></div>
    <div class="stat"><div class="k">허용 연속수</div><div class="v">최대 ${s.maxRunAllowed}연속</div></div>
  `;
  ruleListEl.innerHTML = `
    <li><b>역대 당첨 조합 제외</b>: 지금까지 ${s.total}회 나온 똑같은 조합은 뽑지 않음</li>
    <li><b>말도 안 되는 조합 제외</b>: 5연속 이상(1·2·3·4·5·6류), 등차수열, 전부 홀/짝, 한 십의자리 몰빵, 끝자리 전부 동일</li>
    <li><b>합계</b>: 역대 5~95% 구간(${s.sumLo}~${s.sumHi}) 안에 들어오게</li>
    <li><b>홀짝·고저 비율</b>: 역대에 자주 나온 비율(전체의 3% 이상)만 허용</li>
    <li><b>번호대 분산</b>: 최소 ${s.minDecades}개 십의자리에 걸치게, 연속수는 최대 ${s.maxRunAllowed}개까지</li>
  `;
  analysisCard.hidden = false;
}

// ---------- 이벤트 ----------
genBtn.addEventListener("click", () => {
  const count = parseInt($("gameCount").value, 10);
  renderGames(generate(count));
});
reloadBtn.addEventListener("click", async () => {
  try { await loadData(true); }
  catch (e) { setStatus("새로고침 실패: " + e.message, "error"); }
});

// ---------- 시작 ----------
(async function init() {
  try {
    await loadData(false);
  } catch (e) {
    setStatus("데이터를 불러오지 못했어요: " + e.message + " (인터넷 연결 확인)", "error");
  }
})();
