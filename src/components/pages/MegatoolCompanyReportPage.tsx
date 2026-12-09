import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { post, ErrorBox } from './MegatoolAutozalivBuilderPage';
import { buildReportHtml, reportFileName, type Period, type Report } from '@/lib/companyReportHtml';

// Company Report (megatool-company-report): the Telegram bot's group report page (same HTML, built in the browser from the
// stored report) for the signed-in user's Binom group. n8n owns the email -> group map and a cooldown per user AND period
// (2 h for now, later once a day reset at 00:00 Kyiv). A report takes 1-3 min (> Cloudflare's 100 s), so 'run' starts it
// in the background and the tab polls 'check' until it is stored.
//   check {period} -> { ok, group, period, periods: {<p>: PeriodMeta}, last: Report|null }
//   run   {period} -> { ok, started } | { ok, running } | { ok, on_cooldown, next_refresh_at }
const WEBHOOK = import.meta.env.PUBLIC_WEBHOOK_COMPANY_REPORT_URL as string | undefined;
const ENV = 'PUBLIC_WEBHOOK_COMPANY_REPORT_URL';
const MOCK = import.meta.env.DEV && !WEBHOOK; // local dev without the webhook: fake n8n (see mockCall)
const POLL_MS = 30_000; // each check is one n8n execution: keep it rare (a report takes minutes)
const POLL_MAX_MS = 10 * 60_000;

const PERIODS: { value: Period; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7d', label: 'Last 7 days' },
];
type PeriodMeta = { running: boolean; started_at: string | null; generated_at: string | null; last_error: string | null; next_refresh_at: string | null };
export type CheckResult = { group: string | null; period?: Period; periods: Partial<Record<Period, PeriodMeta>>; last: Report | null };

const fmtTime = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString('en-GB', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

export const callCompanyReport = (body: object, timeout = 60_000): Promise<any> =>
  MOCK ? mockCall(body as any) : post(WEBHOOK, ENV, body, timeout);

function download(r: Report) {
  const url = URL.createObjectURL(new Blob([buildReportHtml(r)], { type: 'text/html;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: reportFileName(r) });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function MegatoolCompanyReportPage({ email, initial }: { email: string; initial: CheckResult }) {
  const first = initial.period || '7d';
  const [period, setPeriod] = useState<Period>(first);
  const [meta, setMeta] = useState(initial.periods);
  const [reports, setReports] = useState<Partial<Record<Period, Report | null>>>({ [first]: initial.last });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(Date.now());
  const polling = useRef<Set<Period>>(new Set());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const check = async (p: Period) => {
    const res: CheckResult = await callCompanyReport({ action: 'check', email, period: p });
    setMeta(res.periods);
    setReports((r) => ({ ...r, [p]: res.last }));
    return res;
  };

  // Poll 'check' until the background run of period p is done (report stored or an error recorded).
  const poll = async (p: Period) => {
    if (polling.current.has(p)) return;
    polling.current.add(p);
    const t0 = Date.now();
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const m = (await check(p)).periods[p];
        if (!m?.running) {
          if (m?.last_error) setError(m.last_error);
          return;
        }
        if (Date.now() - t0 > POLL_MAX_MS) throw new Error('The report is still running after 10 min — check back later');
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      polling.current.delete(p);
    }
  };

  // follow runs that were already going when the tab opened (other tab / before a reload)
  useEffect(() => {
    for (const p of PERIODS) if (initial.periods[p.value]?.running) poll(p.value);
  }, []);

  const pick = async (p: Period) => {
    setPeriod(p);
    setError(undefined);
    if (p in reports) return;
    setBusy(true);
    try {
      await check(p);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    const p = period;
    setBusy(true);
    setError(undefined);
    try {
      const res = await callCompanyReport({ action: 'run', email, period: p });
      if (res.on_cooldown) {
        setMeta((m) => ({ ...m, [p]: { ...(m[p] as PeriodMeta), next_refresh_at: res.next_refresh_at } }));
        return;
      }
      setMeta((m) => ({ ...m, [p]: { ...(m[p] as PeriodMeta), running: true, started_at: res.started_at || new Date().toISOString(), last_error: null } }));
      poll(p);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const r = reports[period] || null;
  const m = meta[period];
  const cooldown = !!m?.next_refresh_at && new Date(m.next_refresh_at).getTime() > now;
  const html = useMemo(() => (r ? buildReportHtml(r) : ''), [r]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-slate-100">
      <div className="m-4 mb-2 flex flex-wrap items-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
        <span className="whitespace-nowrap font-semibold text-slate-800">Company Report</span>
        <span className="rounded bg-slate-800 px-2 py-0.5 text-white">{initial.group}</span>
        <div className="flex gap-1">
          {PERIODS.map((p) => (
            <button key={p.value} type="button" onClick={() => pick(p.value)} disabled={busy}
              className={`rounded px-2 py-1 ${period === p.value ? 'bg-slate-800 text-white' : 'bg-slate-100 hover:bg-slate-200'}`}>
              {p.label}{meta[p.value]?.running ? ' ⏳' : ''}
            </button>
          ))}
        </div>
        {MOCK && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-800">mock data</span>}
        <div className="ml-auto flex items-center gap-2">
          {m?.running && <span className="text-blue-700">⏳ Building the report (1–3 min), started {fmtTime(m.started_at)}…</span>}
          {!m?.running && cooldown && <span>Next refresh at {fmtTime(m?.next_refresh_at)}</span>}
          <Button size="sm" variant="outline" className="h-7" onClick={refresh} disabled={busy || !!m?.running || cooldown}>↻ Refresh</Button>
          <Button size="sm" className="h-7" onClick={() => r && download(r)} disabled={!r}>⬇ Download</Button>
        </div>
      </div>

      {error && <ErrorBox msg={error} />}

      <div className="mx-4 mb-4 min-h-0 flex-1 overflow-hidden rounded border border-slate-200 bg-white">
        {r ? (
          <iframe title="Company report" srcDoc={html} sandbox="allow-scripts" className="h-full w-full border-0" />
        ) : (
          <div className="py-16 text-center text-sm text-slate-400">
            {busy ? 'Loading…' : m?.running ? 'Building the report…' : 'No report for this period yet — press ↻ Refresh to build it.'}
          </div>
        )}
      </div>
    </div>
  );
}

// ---- dev mock: stands in for n8n until the webhook exists (same contract, state in localStorage, 5 s "runs").
// Every dev email gets the test group; the real email -> group map lives in n8n only.
const MOCK_COOLDOWN_MS = 2 * 3600_000;
async function mockCall(body: { action: string; email: string; period?: Period }): Promise<any> {
  await new Promise((r) => setTimeout(r, 300));
  const group = 'Mariana_Turkivska', period = body.period || '7d';
  const key = `mock-company-report:${body.email}`;
  const all = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, { last?: Report; started_at?: string; next_refresh_at?: string }>;
  for (const [p, s] of Object.entries(all)) {
    if (s.started_at && Date.now() - Date.parse(s.started_at) > 5_000) {
      s.last = mockReport(group, p as Period);
      s.next_refresh_at = new Date(Date.parse(s.started_at) + MOCK_COOLDOWN_MS).toISOString();
      delete s.started_at;
    }
  }
  const s = (all[period] = all[period] || {});
  const save = () => localStorage.setItem(key, JSON.stringify(all));
  const periods = Object.fromEntries(PERIODS.map(({ value: p }) => {
    const x = all[p] || {};
    return [p, { running: !!x.started_at, started_at: x.started_at || null, generated_at: x.last?.at || null, last_error: null, next_refresh_at: x.next_refresh_at || null }];
  }));
  if (body.action === 'run') {
    if (s.started_at) return { ok: true, running: true };
    if (s.next_refresh_at && Date.parse(s.next_refresh_at) > Date.now()) return { ok: true, on_cooldown: true, next_refresh_at: s.next_refresh_at };
    s.started_at = new Date().toISOString();
    save();
    return { ok: true, started: true, started_at: s.started_at };
  }
  save();
  return { ok: true, group, period, periods, last: s.last || null };
}
function mockReport(group: string, period: Period): Report {
  const day = (k: number) => new Date(Date.now() - k * 864e5).toISOString().slice(0, 10);
  const [d1, d2] = period === 'today' ? [day(0), day(0)] : period === 'yesterday' ? [day(1), day(1)] : [day(7), day(1)];
  const row = (id: number, name: string, cost: number, revenue: number, leads: number, human: number, e5: number, flags: [any, string][], status = 'ACTIVE') => ({
    id, name, status, clicks: Math.round(human * 1.4), human, leads, cost, cost_src: status ? 'FB' as const : 'BN' as const,
    fb_spend: status ? cost : null, bn_cost: cost, revenue, profit: Math.round((revenue - cost) * 100) / 100,
    roi: cost ? Math.round(((revenue - cost) / cost) * 1000) / 10 : null, cpl: leads ? Math.round((cost / leads) * 100) / 100 : null,
    e5, e5_pct: human ? Math.round((e5 / human) * 10000) / 100 : 0, e5_loss: human ? Math.round((cost * e5) / human * 100) / 100 : 0, budget: null, flags,
  });
  const rows = [
    row(52378, 'System1 | Dental Implants for Veterans (VA) | US | FB | Mariana_Turkivska', 1077.91, 1557.45, 1385, 6042, 0, [['green', 'ROI 44%, +479.54$']]),
    row(46752, 'Recs 23/10 | Grants for Single Fathers | US | FB | Mariana_Turkivska', 709.02, 1024.2, 501, 2377, 40, [['orange', 'event_5 1.7% (40/2377), втрачено ~$11.93'], ['green', 'ROI 44%, +315.18$']]),
    row(52099, 'System1 | Dental Implants for Centrelink | AU | FB | Mariana_Turkivska', 96.4, 52.3, 4, 890, 3, [['red', 'ROI -46%, -44.10$'], ['yellow', 'FB $96.40 vs Binom $84.00']]),
    row(44807, '(off) Cars (Boleto) | BR | FB | Mariana_Turkivska', 34.8, 0, 0, 310, 1, [['red', 'спенд $34.80, 0 лідів']], ''),
  ];
  const cost = rows.reduce((s, x) => s + x.cost, 0), revenue = rows.reduce((s, x) => s + x.revenue, 0), leads = rows.reduce((s, x) => s + x.leads, 0);
  const histDays = period === '7d' ? 7 : 1;
  return {
    group, period, d1, d2, at: new Date().toISOString(), rows,
    totals: { cost: Math.round(cost * 100) / 100, revenue: Math.round(revenue * 100) / 100, profit: Math.round((revenue - cost) * 100) / 100,
      leads, roi: Math.round(((revenue - cost) / cost) * 1000) / 10, cpl: Math.round((cost / leads) * 100) / 100, e5_pct: 0.46, e5_loss: 12.4,
      campaigns: rows.length, rejects_period: 2 },
    hist: Array.from({ length: histDays }, (_, k) => {
      const c = 700 + 90 * Math.sin(k), rv = c * (1.1 + 0.2 * Math.cos(k * 1.7));
      return { date: day(histDays - k), cost: Math.round(c), revenue: Math.round(rv), profit: Math.round(rv - c), roi: Math.round(((rv - c) / c) * 1000) / 10,
        leads: 900 + k * 40, cpl: Math.round((c / (900 + k * 40)) * 1000) / 1000, e5_pct: 0.4 + k * 0.12, campaigns: 50 };
    }),
    hours: histDays === 1 ? Array.from({ length: 24 }, (_, h) => {
      const human = Math.round(1100 + 700 * Math.cos((h / 24) * 2 * Math.PI)), leads = Math.round(human * 0.22);
      return { hour: `${String(h).padStart(2, '0')}:00`, human, leads, revenue: Math.round(leads * 0.95), cr: Math.round((leads / human) * 10000) / 100 };
    }) : [],
    rj: { log: [{ date: d2, account_id: 'act_1', ad_id: '1', ad: 'ad 1', campaign_id: '120001', campaign: rows[0].name }, { date: d1, account_id: 'act_1', ad_id: '2', ad: 'ad 2', campaign_id: '120009', campaign: '' }],
      live: [], error: null, accounts: ['1708296250603792'] },
    domains: [
      { domain: 'smartlivingtips.com', campaigns: 2, cost: 1786.93, revenue: 2581.65, profit: 794.72, roi: 44.5, leads: 1886, cpl: 0.95, clicks: 11986 },
      { domain: 'dailyhealthguide.co.uk', campaigns: 2, cost: 131.2, revenue: 52.3, profit: -78.9, roi: -60.1, leads: 4, cpl: 32.8, clicks: 1680 },
    ],
  };
}
