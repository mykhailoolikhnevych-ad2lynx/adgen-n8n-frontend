import TEMPLATE from './companyReportTemplate.html?raw';

// Company Report page = the Telegram bot's HTML report (marta/report.py write_html), filled the same way:
// companyReportTemplate.html is its TEMPLATE copied verbatim (+ a Domains tab); tiles and texts follow Python formatting.

export type Period = 'today' | 'yesterday' | '7d';
export type Flag = [color: 'red' | 'orange' | 'yellow' | 'green', text: string];
export type ReportRow = {
  id: number; name: string; status: string; clicks: number; human: number; leads: number; cost: number; cost_src: 'FB' | 'BN';
  fb_spend: number | null; bn_cost: number; revenue: number; profit: number; roi: number | null; cpl: number | null;
  e5: number | null; e5_pct: number | null; e5_loss: number | null; budget: number | null; flags: Flag[];
};
export type Report = {
  group: string; period: Period; d1: string; d2: string; at: string;
  rows: ReportRow[];
  totals: {
    cost: number; revenue: number; profit: number; leads: number; roi: number | null; cpl: number | null;
    e5_pct: number | null; e5_loss: number | null; campaigns: number; rejects_period?: number;
  };
  hist: unknown[]; hours: unknown[]; rj: { log: unknown[]; live: unknown[]; error: string | null; accounts?: string[] };
  domains?: unknown[];
};

// report.PERIODS (the page title is in Ukrainian, like the bot's)
export const PERIOD_TITLE: Record<Period, string> = { today: 'Сьогодні', yesterday: 'Вчора', '7d': 'Останні 7 днів' };
const E5_PCT = '1.0';
const TZ = 'Europe/Kyiv';

// Python "{:.kf}": round half to even on the exact binary value
function fx(v: number, k: number) {
  const [i, fr] = Math.abs(v).toFixed(60).split('.');
  let s = Math.abs(v).toFixed(k);
  if (/^50*$/.test(fr.slice(k)) && +(i + fr.slice(0, k)).slice(-1) % 2 === 0) s = k ? `${i}.${fr.slice(0, k)}` : i;
  return (v < 0 && /[1-9]/.test(s) ? '-' : '') + s;
}
const commas = (s: string) => s.replace(/^(-?)(\d+)/, (_, m, d) => m + d.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
const py = (v: number | null | undefined) => (v == null ? 'None' : Number.isInteger(v) ? v.toFixed(1) : String(v)); // str(float)
const m = (v: number | null | undefined, sign = false) =>
  v == null ? 'n/a' : sign ? `${v >= 0 ? '+' : ''}${commas(fx(v, 0))}$` : `$${commas(fx(v, 0))}`;   // report._m
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[c]!);

function kyiv(iso: string) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso)).map((x) => [x.type, x.value]),
  ) as Record<string, string>;
}
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

export function reportFileName(r: Report) {
  const p = kyiv(r.at);
  return `${r.group.replace(/[^A-Za-z0-9_.-]/g, '_')}_${r.period}_${p.year}${p.month}${p.day}_${p.hour}${p.minute}.html`;
}

export function buildReportHtml(r: Report) {
  const t = r.totals, at = kyiv(r.at);
  const rows = r.rows.map((x) => ({
    id: x.id, name: x.name, status: x.status, clicks: x.clicks, human: x.human, leads: x.leads, cost: x.cost, cost_src: x.cost_src,
    fb_spend: x.fb_spend, bn_cost: x.bn_cost, revenue: x.revenue, profit: x.profit, roi: x.roi, cpl: x.cpl, e5: x.e5,
    e5_pct: x.e5_pct, e5_loss: x.e5_loss, budget: x.budget, flags: x.flags,
  }));
  const J = JSON.stringify;
  const data = `{"rows":${J(rows)},"hist":${J(r.hist)},"hours":${J(r.hours)},"rj":${J(r.rj)},"e5":${E5_PCT},"period":${J([r.d1, r.d2])},"domains":${J(r.domains || [])}}`
    .replace(/<\//g, '<\\/');
  const when = dmy(r.d1) + (r.d1 !== r.d2 ? ` – ${dmy(r.d2)}` : '');
  const tiles: [string, string][] = [
    ['Spend', m(t.cost)], ['Revenue', m(t.revenue)], ['Profit', m(t.profit, true)], ['ROI', `${py(t.roi)}%`],
    ['Leads', commas(fx(t.leads, 0))], ['CPL', `$${py(t.cpl)}`], ['event_5', t.e5_pct != null ? `${py(t.e5_pct)}%` : 'n/a'],
    ['event_5 loss', m(t.e5_loss)], ['Campaigns', String(t.campaigns)], ['Rejects', String(t.rejects_period ?? 0)],
  ];
  // split/join, not String.replace: the data may contain "$&" and friends
  const fill = (s: string, key: string, v: string) => s.split(key).join(v);
  let page = fill(TEMPLATE, '%TITLE%', esc(`${r.group} · ${PERIOD_TITLE[r.period]}`));
  page = fill(page, '%SUB%', esc(`${when} · built ${at.day}.${at.month} ${at.hour}:${at.minute} Kyiv · ilab · Facebook`));
  page = fill(page, '%TILES%', tiles.map(([k, v]) => `<div class="tile"><span class="mut small">${k}</span><b>${v}</b></div>`).join(''));
  page = fill(page, '%E5%', E5_PCT);
  return fill(page, '%DATA%', data);
}
