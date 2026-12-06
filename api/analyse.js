// Fonction serveur Vercel : prédictions des prochains matchs d'une compétition.
// Économie de requêtes : 2 requêtes API par compétition (classement + matchs),
// mises en cache (classement 24 h, matchs 6 h) et partagées entre tous les visiteurs.
const BASE = 'https://v3.football.api-sports.io';
const LEAGUES = { 61: 'Ligue 1', 39: 'Premier League', 140: 'La Liga', 135: 'Serie A', 78: 'Bundesliga', 2: 'Ligue des champions' };
const AVG = 1.35;
const mem = {};
 
async function cached(key, ttl, fn) {
  const e = mem[key];
  if (e && Date.now() - e.t < ttl) return e.v;
  const v = await fn();
  mem[key] = { t: Date.now(), v };
  return v;
}
async function get(path) {
  const r = await fetch(BASE + path, { headers: { 'x-apisports-key': process.env.API_FOOTBALL_KEY } });
  if (!r.ok) throw new Error('API ' + r.status);
  const j = await r.json();
  const er = j.errors;
  const msg = Array.isArray(er) ? er.join(' ') : Object.values(er || {}).join(' ');
  if (msg) throw new Error(msg);
  return j.response || [];
}
const iso = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const seasonNow = () => { const d = new Date(); return d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; };
 
const table = (league, season) => cached('st' + league, 24 * 3600e3, async () => {
  const r = await get(`/standings?league=${league}&season=${season}`);
  const rows = ((r[0] && r[0].league && r[0].league.standings) || []).flat();
  const m = {}; for (const x of rows) m[x.team.id] = x; return m;
});
const upcoming = (league, season) => cached('fx' + league, 6 * 3600e3, () =>
  get(`/fixtures?league=${league}&season=${season}&from=${iso(0)}&to=${iso(8)}&status=NS`));
 
function rates(row, venue) {
  const a = row.all, v = row[venue], ap = a.played || 0, vp = v.played || 0;
  const gf = ap ? a.goals.for / ap : AVG, ga = ap ? a.goals.against / ap : AVG;
  return { gf: (gf + (vp >= 3 ? v.goals.for / vp : gf)) / 2, ga: (ga + (vp >= 3 ? v.goals.against / vp : ga)) / 2 };
}
function formPts(form) {
  const s = (form || '').slice(-5); let p = 0;
  for (const c of s) p += c === 'W' ? 3 : c === 'D' ? 1 : 0;
  return s.length ? p * 5 / s.length : 7.5;
}
const pois = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
 
function predict(H, A) {
  const hr = rates(H, 'home'), ar = rates(A, 'away');
  const hf = formPts(H.form), af = formPts(A.form);
  const lh = Math.max(.2, (hr.gf + ar.ga) / 2 * (.9 + hf / 15 * .2));
  const la = Math.max(.2, (ar.gf + hr.ga) / 2 * (.9 + af / 15 * .2));
  let p1 = 0, pn = 0, p2 = 0, btts = 0, o25 = 0; const sc = [];
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
    const p = pois(lh, i) * pois(la, j);
    if (i > j) p1 += p; else if (i === j) pn += p; else p2 += p;
    if (i > 0 && j > 0) btts += p; if (i + j > 2) o25 += p; sc.push([i, j, p]);
  }
  const t = p1 + pn + p2; p1 /= t; pn /= t; p2 /= t;
  sc.sort((x, y) => y[2] - x[2]);
  const mx = Math.max(p1, pn, p2);
  return { p: [p1, pn, p2], scores: sc.slice(0, 3), btts, o25, lh, la,
    conf: Math.max(35, Math.min(95, Math.round(40 + (mx - .34) * 110))) };
}
 
module.exports = async (req, res) => {
  try {
    if (!process.env.API_FOOTBALL_KEY) return res.status(500).json({ error: 'Clé API manquante côté serveur.' });
    const league = Number(req.query.league) || 61;
    if (!LEAGUES[league]) return res.status(400).json({ error: 'Compétition inconnue.' });
    const season = seasonNow();
    const [fx, tb] = await Promise.all([upcoming(league, season), table(league, season)]);
    const matches = fx.map(f => {
      const H = tb[f.teams.home.id], A = tb[f.teams.away.id];
      return {
        id: f.fixture.id, date: f.fixture.date,
        home: { name: f.teams.home.name, logo: f.teams.home.logo, form: H ? H.form : '' },
        away: { name: f.teams.away.name, logo: f.teams.away.logo, form: A ? A.form : '' },
        pred: H && A ? predict(H, A) : null
      };
    }).sort((a, b) => new Date(a.date) - new Date(b.date));
    res.setHeader('Cache-Control', 'public, s-maxage=21600, stale-while-revalidate=86400');
    res.json({ league: LEAGUES[league], matches });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};
