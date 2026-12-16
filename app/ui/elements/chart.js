'use client';

// show_chart: bar, line or pie in plain SVG (Recharts would add ~150 KB gzipped for three chart types).
// The service does not match series lengths to the labels: missing values are skipped, extra ones get blank labels.
import { need } from './index';

const COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--muted-foreground)'];
const W = 420, H = 220, L = 44, R = 8, T = 10, B = 26;
const num = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
// values past ±1e15 are drawn at that edge, so the axis maths never overflows to NaN
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v) => Math.max(-1e15, Math.min(1e15, v));
const short = (s) => (s.length > 10 ? `${s.slice(0, 9)}…` : s);

function Pie({ labels, values }) {
  const slices = values.map((v, i) => ({ v: finite(v) && v > 0 ? v : 0, label: labels[i] ?? '', color: COLORS[i % COLORS.length] })).filter((s) => s.v);
  const total = slices.reduce((n, s) => n + s.v, 0);
  const r = (H - T - 10) / 2, cx = W / 2, cy = H / 2;
  let at = -Math.PI / 2;
  return <>
    {slices.map((s, i) => {
      const a = (s.v / total) * Math.PI * 2, x0 = cx + r * Math.cos(at), y0 = cy + r * Math.sin(at);
      at += a;
      const tip = <title>{`${s.label}: ${s.v} (${Math.round((s.v / total) * 100)}%)`}</title>;
      return slices.length === 1 ? <circle key={i} cx={cx} cy={cy} r={r} fill={s.color}>{tip}</circle>
        : <path key={i} d={`M${cx},${cy} L${x0},${y0} A${r},${r} 0 ${a > Math.PI ? 1 : 0} 1 ${cx + r * Math.cos(at)},${cy + r * Math.sin(at)} Z`} fill={s.color} stroke="var(--background)">{tip}</path>;
    })}
  </>;
}

function Axes({ type, labels, series, n }) {
  const all = series.flatMap((s) => s.values.filter(finite));
  let lo = Math.min(0, ...all), hi = Math.max(0, ...all);
  if (hi === lo) hi = lo + 1;
  const pw = W - L - R, ph = H - T - B, gw = pw / n;
  const y = (v) => T + ((hi - v) / (hi - lo)) * ph;
  const every = Math.ceil(n / 8);
  return <>
    {[lo, (lo + hi) / 2, hi].map((v) => <g key={v}>
      <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--border)"/>
      <text x={L - 6} y={y(v)} dy="0.35em" textAnchor="end" className="fill-muted-foreground">{num.format(v)}</text>
    </g>)}
    {lo < 0 && <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="var(--muted-foreground)"/>}
    {Array.from({ length: n }, (_, i) => i % every === 0 && <text key={i} x={L + (i + 0.5) * gw} y={H - 8} textAnchor="middle" className="fill-muted-foreground">{short(labels[i] ?? '')}</text>)}
    {series.map((s, k) => {
      const color = COLORS[k % COLORS.length];
      const points = s.values.map((v, i) => finite(v) && { v, i, x: L + (i + 0.5) * gw, tip: <title>{`${labels[i] ?? ''} · ${s.name}: ${v}`}</title> }).filter(Boolean);
      if (type === 'line') return <g key={k}>
        <polyline points={points.map((p) => `${p.x},${y(p.v)}`).join(' ')} fill="none" stroke={color} strokeWidth="2"/>
        {points.map((p) => <circle key={p.i} cx={p.x} cy={y(p.v)} r="3" fill={color}>{p.tip}</circle>)}
      </g>;
      const bw = (gw * 0.8) / series.length;
      return <g key={k}>{points.map((p) => <rect key={p.i} x={L + p.i * gw + gw * 0.1 + k * bw} width={Math.max(bw - 1, 1)} y={y(Math.max(p.v, 0))} height={Math.abs(y(p.v) - y(0))} fill={color}>{p.tip}</rect>)}</g>;
    })}
  </>;
}

export default function Chart({ data }) {
  need(['bar', 'line', 'pie'].includes(data.type) && Array.isArray(data.series) && data.series.every((s) => Array.isArray(s?.values)));
  const labels = Array.isArray(data.labels) ? data.labels.map(String) : [];
  const series = data.series.map((s) => ({ name: typeof s.name === 'string' ? s.name : '', values: s.values.map((v) => (finite(v) ? clamp(v) : null)) }));
  const pie = data.type === 'pie';
  const n = Math.max(labels.length, ...series.map((s) => s.values.length), 1);
  const keys = pie ? labels.slice(0, series[0]?.values.length ?? 0) : series.map((s) => s.name);
  return <figure className="ui-chart flex flex-col gap-2 rounded-md border p-3">
    {data.title && <figcaption className="text-sm font-semibold">{String(data.title)}</figcaption>}
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-w-lg text-[12px]" role="img" aria-label={String(data.title || `${data.type} chart`)}>
      {pie ? <Pie labels={labels} values={series[0]?.values || []}/> : <Axes type={data.type} labels={labels} series={series} n={n}/>}
    </svg>
    {keys.length > 0 && <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {keys.map((k, i) => <li key={i} className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: COLORS[i % COLORS.length] }}/>{k}</li>)}
    </ul>}
  </figure>;
}
