export const comparisonPeriods = {
  '1d': { label: '1D', duration: 864e5 },
  '7d': { label: '7D', duration: 7 * 864e5 },
  '1m': { label: '1M', duration: 30 * 864e5 },
  '3m': { label: '3M', duration: 91 * 864e5 },
  ytd: { label: 'YTD', duration: 'ytd' },
  all: { label: 'ALL Time', duration: Infinity },
};

export function comparisonSeriesForPeriod(series, range, now = Date.now()) {
  const period = comparisonPeriods[range] || comparisonPeriods.all;
  const start = period.duration === 'ytd'
    ? new Date(new Date(now).getFullYear(), 0, 1).getTime()
    : period.duration === Infinity ? -Infinity : now - period.duration;
  const points = series.filter(point => point.time >= start && point.time <= now);
  if (!points.length) return [];
  const realBase = 100 + points[0].real;
  const virtualBase = 100 + points[0].virtual;
  if (realBase <= 0 || virtualBase <= 0) return [];
  return points.map(point => ({
    ...point,
    real: ((100 + point.real) / realBase - 1) * 100,
    virtual: ((100 + point.virtual) / virtualBase - 1) * 100,
  }));
}
