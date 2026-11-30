// Memory retrieval: eligibility filtering per the gold rule, then lexical
// ranking over content, canonical names and aliases. Standard library only,
// deterministic, no network, no per-case state.
const fs = process.getBuiltinModule('node:fs');
const path = process.getBuiltinModule('node:path');

const STOP = new Set(('a an the is are was were be been being do does did done how what when where who whom which why should shall would could can may might must i my me we our you your he she it its this that these those there here of to in on for with by at from as and or if then than so such into about over under after before between through during each other some any no nor not only own same too very just also').split(' '));

function stem(w) {
  if (w.length > 4 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 3 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 3 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 2 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function tok(s) {
  const out = [];
  for (const t of (s || '').toLowerCase().replace("'s", ' ').replace('\u2019s', ' ').match(/[a-z0-9]+/g) || []) {
    const st = stem(t);
    if (st.length >= 2 && !STOP.has(st)) out.push(st);
  }
  return out;
}

// Damerau distance <= 1 (one substitution, insertion, deletion, or swap).
function edit1(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (la === lb) {
    const diff = [];
    for (let i = 0; i < la; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length <= 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const s = la < lb ? a : b, l = la < lb ? b : a;
  let i = 0, j = 0, diff = 0;
  while (i < s.length && j < l.length) {
    if (s[i] === l[j]) { i++; j++; } else { diff++; j++; }
    if (diff > 1) return false;
  }
  return true;
}

function fuzzy(a, b) {
  if (a === b) return 1;
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) {
    return 0.7 * Math.min(a.length, b.length) / Math.max(a.length, b.length);
  }
  if (Math.min(a.length, b.length) >= 6 && edit1(a, b)) return 0.7;
  return 0;
}

function eligible(e, q) {
  const a = e.attributes || {};
  if (e.owner !== q.user) return false;
  if (a.epistemic_status === 'superseded' || a.epistemic_status === 'archived') return false;
  if (a.superseded_by && a.superseded_by.length) return false;
  if (a.resolved_at) return false;
  if (a.type === 'open_question') return false;
  if (a.pinned) return false;
  const sc = a.scope;
  if (sc && sc.length) {
    if (sc.includes('user:universal')) return false;
    if (q.scope && q.scope.length && !sc.some((s) => q.scope.includes(s))) return false;
  }
  return true;
}

const LOC_WORDS = ['city', 'country', 'where', 'live', 'lives', 'reside', 'resides', 'based', 'located', 'town', 'address'];
function locationFallback(query, docs) {
  const q = query.toLowerCase();
  if (!LOC_WORDS.some((w) => q.includes(w))) return [];
  const re = /\b(moved to|lives? in|based in|located in|live in)\s+([A-Z][A-Za-z]+)/;
  for (const e of docs) {
    if (re.test(e.content || '')) return [e.id];
  }
  return [];
}

function retrieve(input) {
  const q = input.request || {};
  const qt = [...new Set(tok(q.query || ''))];
  const topK = (q.budget && Number.isInteger(q.budget.top_k)) ? q.budget.top_k : 10;
  if (!qt.length) return [];
  const docs = [];
  const events = input.events || [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!eligible(e, q)) continue;
    const a = e.attributes || {};
    const ct = new Map();
    for (const t of tok(e.content || '')) ct.set(t, (ct.get(t) || 0) + 1);
    const cn = new Map();
    for (const t of tok((a.canonical_name || '').replace(/_/g, ' '))) cn.set(t, 1);
    const al = new Map();
    for (const x of a.aliases || []) for (const t of tok(x)) al.set(t, 1);
    docs.push({ e, ct, cn, al, seq: Number.isInteger(e.sequence) ? e.sequence : i });
  }
  if (!docs.length) return [];
  const df = new Map();
  for (const d of docs) {
    for (const t of new Set([...d.ct.keys(), ...d.cn.keys(), ...d.al.keys()])) {
      df.set(t, (df.get(t) || 0) + 1);
    }
  }
  const N = docs.length;
  const idf = new Map();
  for (const [t, d] of df) idf.set(t, 1 + Math.log(1 + (N - d + 0.5) / (d + 0.5)));
  const scored = docs.map((d) => {
    const terms = new Set([...d.ct.keys(), ...d.cn.keys(), ...d.al.keys()]);
    let s = 0;
    for (const t of qt) {
      let best = 0;
      for (const dt of terms) {
        const m = fuzzy(t, dt);
        if (!m) continue;
        let w;
        if (m >= 1) {
          w = (d.ct.has(dt) ? Math.min(d.ct.get(dt), 2) : 0) + (d.cn.has(dt) ? 4 : 0) + (d.al.has(dt) ? 4 : 0);
        } else {
          w = Math.max(d.ct.has(dt) ? Math.min(d.ct.get(dt), 2) : 0, d.cn.has(dt) ? 4 : 0, d.al.has(dt) ? 4 : 0);
        }
        const cand = idf.get(dt) * (m * w) / (m * w + 1);
        if (cand > best) best = cand;
      }
      s += best;
    }
    return { s, seq: d.seq, id: d.e.id };
  });
  scored.sort((x, y) => (y.s - x.s) || (x.seq - y.seq));
  if (scored[0].s === 0) return locationFallback(q.query || '', docs.map((d) => d.e));
  const threshold = scored.length <= 3 ? 1.3 : 1.75;
  if (scored[0].s < threshold) return [];
  return scored.slice(0, topK).map((x) => x.id);
}

function main() {
  let inputPath = process.argv[2];
  let outputPath = process.argv[3];
  let id = 'case';
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  if (!inputPath) {
    const files = fs.readdirSync(inputDir).filter((f) => f.endsWith('.in')).sort();
    if (!files.length) process.exit(1);
    id = files[0].slice(0, -3);
    inputPath = path.join(inputDir, files[0]);
  } else {
    id = path.basename(inputPath).replace(/\.in$/, '');
  }
  if (!outputPath) {
    fs.mkdirSync(outputDir, { recursive: true });
    outputPath = path.join(outputDir, id + '.out');
  }
  const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  fs.writeFileSync(outputPath, JSON.stringify(retrieve(input)));
}

main();
