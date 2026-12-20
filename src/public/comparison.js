export const comparisonPeriods = {
  '1d': { label: '1J', duration: 864e5 },
  '7d': { label: '7J', duration: 7 * 864e5 },
  '1m': { label: '1M', duration: 30 * 864e5 },
  '3m': { label: '3M', duration: 91 * 864e5 },
  '6m': { label: '6M', duration: 183 * 864e5 },
  ytd: { label: 'YTD', duration: 'ytd' },
  all: { label: 'TOUT', duration: Infinity },
};

export function comparisonSeriesForPeriod(series, range, now = Date.now()) {
  const period = comparisonPeriods[range] || comparisonPeriods.all;
  const start = period.duration === 'ytd'
    ? new Date(new Date(now).getFullYear(), 0, 1).getTime()
    : period.duration === Infinity ? -Infinity : now - period.duration;
  const points = series.filter(point => point.time >= start && point.time <= now);
  if (!points.length) return [];
  // Every line (real, virtual, v<key>…) is rebased on its first value in the window. A line that
  // starts later (a recent portfolio) stays null until its first observation.
  const keys = [...new Set(points.flatMap(point => Object.keys(point)))].filter(key => key !== 'time');
  const bases = {};
  for (const key of keys) {
    const first = points.find(point => Number.isFinite(point[key]));
    if (first) bases[key] = 100 + first[key];
  }
  if (Object.values(bases).some(base => base <= 0)) return [];
  return points.map(point => {
    const rebased = { ...point };
    for (const key of keys) rebased[key] = Number.isFinite(point[key]) && bases[key] ? ((100 + point[key]) / bases[key] - 1) * 100 : null;
    return rebased;
  });
}
