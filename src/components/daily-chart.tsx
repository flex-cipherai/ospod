/** Bars per day. Single series: the card's heading names it, so there's no legend. */
export function DailyChart({
  data,
  unit,
  height = "h-48",
}: {
  data: { day: string; value: number }[];
  /** Singular word for one unit, e.g. "download". */
  unit: string;
  height?: string;
}) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const total = data.reduce((sum, d) => sum + d.value, 0);
  const fmt = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const num = (n: number) => new Intl.NumberFormat("en-US").format(n);
  // Round the top gridline to a friendly number.
  const top = max <= 5 ? max : Math.ceil(max / Math.pow(10, Math.floor(Math.log10(max)) - 1)) * Math.pow(10, Math.floor(Math.log10(max)) - 1);

  return (
    <figure>
      <div className={`relative ml-8 ${height}`} aria-hidden="true">
        {[0, 0.5, 1].map((f) => (
          <div key={f} className="absolute inset-x-0 border-t border-dashed border-line" style={{ bottom: `${f * 100}%` }}>
            <span className="absolute -top-2.5 -left-1 -translate-x-full pr-1 text-[11px] text-subtle tabular-nums">{num(Math.round(top * f))}</span>
          </div>
        ))}
        <div className="absolute inset-0 flex items-end gap-[2px]">
          {data.map((d) => (
            <div key={d.day} className="group relative flex h-full flex-1 items-end">
              <div
                className="w-full rounded-t-[4px] bg-ink transition-colors group-hover:bg-periwinkle"
                style={{ height: d.value ? `${(d.value / top) * 100}%` : "0", minHeight: d.value ? 3 : 0 }}
              />
              <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 rounded-lg bg-ink px-2.5 py-1.5 text-xs whitespace-nowrap text-white shadow-lg group-hover:block">
                <span className="text-mist">{fmt(d.day)}</span> · <strong>{num(d.value)}</strong> {unit}
                {d.value === 1 ? "" : "s"}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-2 ml-8 flex justify-between text-[11px] text-subtle" aria-hidden="true">
        <span>{data[0] && fmt(data[0].day)}</span>
        <span>{data.length > 0 && fmt(data[data.length - 1].day)}</span>
      </div>
      <figcaption className="sr-only">
        {num(total)} {unit}s in this period.
        <table>
          <thead>
            <tr>
              <th>Day</th>
              <th>{unit}s</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.day}>
                <td>{fmt(d.day)}</td>
                <td>{d.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
    </figure>
  );
}

/** A ranked list with a bar behind each row, for apps and countries. */
export function RankedBars({ rows, empty }: { rows: { label: string; value: number }[]; empty: string }) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  if (rows.length === 0 || total === 0) return <p className="text-[15px] text-muted">{empty}</p>;
  const max = Math.max(...rows.map((r) => r.value));
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="relative overflow-hidden rounded-lg">
          <div className="absolute inset-y-0 left-0 rounded-lg bg-periwinkle-soft" style={{ width: `${(r.value / max) * 100}%` }} aria-hidden="true" />
          <div className="relative flex items-center justify-between gap-3 px-3 py-2 text-[15px]">
            <span className="truncate font-medium">{r.label}</span>
            <span className="shrink-0 text-slate tabular-nums">
              {new Intl.NumberFormat("en-US").format(r.value)} <span className="text-subtle">· {Math.round((r.value / total) * 100)}%</span>
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}
