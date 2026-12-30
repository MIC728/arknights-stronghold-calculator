export function MetricNumber({ value, format }: {
  value: number | null | undefined;
  format: (n: number) => string;
}) {
  return <span className="metric-number">{value != null && Number.isFinite(value) ? format(value) : '—'}</span>;
}
