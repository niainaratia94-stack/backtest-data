// Alaivo avy amin'ny Dukascopy (maimaim-poana) ny bougies M1 an'ny paire iray ary tehirizo ho rakitra isaky ny taona :
//   data/<PAIRE>/<taona>.json + data/<PAIRE>/index.json   (format kely : écarts entre bougies, prix en entiers, UTC)
// Fampiasana (alefan'ny workflow GitHub Actions, tsy mila ny PC) :
//   node scripts/fetch-data.mjs EURUSD 2003-01-01 2026-12-14 data
// Ny taona vaovao indrindra no alaina aloha ; ny taona vita (talohan'ny taona ankehitriny) dia tsy alaina indray.
import fs from "node:fs";
import path from "node:path";
import { getHistoricalRates } from "dukascopy-node";

const INSTRUMENTS = {
  EURUSD: { id: "eurusd", digits: 5, earliest: "2003-05-05" },
  GBPUSD: { id: "gbpusd", digits: 5, earliest: "2003-05-05" },
  XAUUSD: { id: "xauusd", digits: 2, earliest: "2009-03-16" },
  USDJPY: { id: "usdjpy", digits: 3, earliest: "2003-05-05" },
  AUDUSD: { id: "audusd", digits: 5, earliest: "2003-08-04" },
  USDCAD: { id: "usdcad", digits: 5, earliest: "2003-08-04" },
};
const [symbolArg = "", fromArg = "2003-01-01", toArg = "", outArg = "data"] = process.argv.slice(2);
const symbol = symbolArg.trim().toUpperCase();
const inst = INSTRUMENTS[symbol];
if (!inst) {
  console.error(`Paire tsy fantatra : "${symbolArg}". Safidy : ${Object.keys(INSTRUMENTS).join(", ")}`);
  process.exit(1);
}
const today = new Date().toISOString().slice(0, 10);
const from = new Date(Math.max(new Date(`${fromArg}T00:00:00Z`).getTime(), new Date(`${inst.earliest}T00:00:00Z`).getTime()));
const to = new Date(new Date(`${toArg || today}T00:00:00Z`).getTime() + 86400000);
if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
  console.error("Daty tsy mety.");
  process.exit(1);
}
const dir = path.join(outArg, symbol);
fs.mkdirSync(dir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mul = 10 ** inst.digits;
const currentYear = new Date().getUTCFullYear();

async function fetchMonth(a, b) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      return await getHistoricalRates({
        instrument: inst.id,
        dates: { from: a, to: b },
        timeframe: "m1",
        format: "array",
        priceType: "bid",
        volumes: true,
        ignoreFlats: true,
        utcOffset: 0,
        useCache: false,
        batchSize: 10,
        pauseBetweenBatchesMs: 300,
        retryCount: 3,
        failAfterRetryCount: true,
      });
    } catch (err) {
      console.log(`   ⚠ ${symbol} ${a.toISOString().slice(0, 7)} (andrana ${attempt}/4): ${err && err.message ? err.message : err}`);
      await sleep(3000 * attempt);
    }
  }
  throw new Error(`Tsy afaka naka ${symbol} ${a.toISOString().slice(0, 7)} aorian'ny andrana 4.`);
}

function encodeYear(rows) {
  const dt = [], o = [], h = [], l = [], c = [], v = [];
  let prevT = 0, prevC = 0;
  for (const r of rows) {
    dt.push(r.t - prevT);
    o.push(r.o - prevC);
    h.push(r.h - Math.max(r.o, r.c));
    l.push(Math.min(r.o, r.c) - r.l);
    c.push(r.c - r.o);
    v.push(r.v);
    prevT = r.t;
    prevC = r.c;
  }
  const first = rows[0], last = rows[rows.length - 1];
  return { symbol, digits: inst.digits, count: rows.length, start: first.t, end: last.t, dt, o, h, l, c, v };
}

// Index efa misy (mba tsy hamaky ny rakitra rehetra indray).
const indexFile = path.join(dir, "index.json");
const meta = new Map();
try {
  for (const y of JSON.parse(fs.readFileSync(indexFile, "utf8")).years) meta.set(y.year, y);
} catch {
  // tsy misy index : manomboka amin'ny foana
}
const writeIndex = () => {
  const years = [...meta.values()].sort((a, b) => a.year - b.year);
  fs.writeFileSync(indexFile, JSON.stringify({ symbol, digits: inst.digits, years }));
};

let empty = 0;
for (let year = Math.min(to.getUTCFullYear(), currentYear); year >= from.getUTCFullYear(); year--) {
  const file = path.join(dir, `${year}.json`);
  if (year < currentYear && fs.existsSync(file) && meta.has(year)) {
    console.log(`${symbol} ${year} · efa ao, lasa`);
    continue;
  }
  const rows = [];
  let lastT = 0;
  for (let m = 0; m < 12; m++) {
    const a = new Date(Math.max(Date.UTC(year, m, 1), from.getTime()));
    const b = new Date(Math.min(Date.UTC(year, m + 1, 1), to.getTime()));
    if (a >= b) continue;
    for (const r of await fetchMonth(a, b)) {
      const t = Math.round(r[0] / 1000);
      if (t <= lastT) continue; // doublon eo amin'ny sisin'ny volana
      lastT = t;
      rows.push({ t, o: Math.round(r[1] * mul), h: Math.round(r[2] * mul), l: Math.round(r[3] * mul), c: Math.round(r[4] * mul), v: Math.max(1, Math.round((r[5] ?? 0) * 100)) });
    }
    console.log(`${symbol} ${year}-${String(m + 1).padStart(2, "0")} · ${rows.length} bougies`);
  }
  if (rows.length === 0) {
    console.log(`${symbol} ${year} · tsy misy data`);
    if (++empty >= 2) break; // talohan'ny daty voalohany misy data
    continue;
  }
  empty = 0;
  const out = encodeYear(rows);
  fs.writeFileSync(file, JSON.stringify(out));
  meta.set(year, { year, count: out.count, start: out.start, end: out.end });
  writeIndex(); // soratana isaky ny taona : azo antoka na tapaka aza ny workflow
  console.log(`✔ ${symbol} ${year}: ${out.count} bougies · ${(fs.statSync(file).size / 1e6).toFixed(2)} Mo`);
}
writeIndex();
console.log(`Tapitra ${symbol}.`);
