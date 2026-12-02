/** Jell's published moving-average periods. Implemented from the public description. */
export const trendLines = [
  { key: 'ema13', length: 13, kind: 'ema', label: 'EMA 13', color: '#29998b' },
  { key: 'ema25', length: 25, kind: 'ema', label: 'EMA 25', color: '#327ac0' },
  { key: 'ema32', length: 32, kind: 'ema', label: 'EMA 32', color: '#7054b0' },
  { key: 'sma100', length: 100, kind: 'sma', label: 'SMA 100', color: '#92651c' },
  { key: 'ema200', length: 200, kind: 'ema', label: 'EMA 200', color: '#bc4e7a' },
  { key: 'sma200', length: 200, kind: 'sma', label: 'SMA 200', color: '#794fc2' },
  { key: 'sma300', length: 300, kind: 'sma', label: 'SMA 300', color: '#516679' },
  { key: 'emaH4', length: 200, kind: 'h4', label: 'EMA 200 H4', color: '#cc6a24' }
];

function averages(bars) {
  const values = {};
  for (const {key, length, kind} of trendLines) {
    if (kind === 'h4') continue;
    let previous = null;
    let total = 0;
    let start = 0;
    const alpha = 2 / (length + 1);
    values[key] = bars.map((bar, index) => {
      // The archive uses daily bars outside the hourly window. Never mix both in an average.
      if (index && bar.resolution !== bars[index - 1].resolution) {
        previous = null;
        total = 0;
        start = index;
      }
      if (kind === 'ema') {
        previous = previous === null ? bar.close : previous + alpha * (bar.close - previous);
        return previous;
      }
      total += bar.close;
      if (index - start >= length) total -= bars[index - length].close;
      return index - start + 1 >= length ? total / length : null;
    });
  }
  return values;
}

function h4Samples(hours, sessionDate) {
  // Start each four-hour block at the first bar of the instrument's regular session.
  // Nominal close times intentionally exclude unfinished bars from the next EMA update.
  const groups = [];
  let day;
  let start;
  for (const [time, price] of hours) {
    const currentDay = sessionDate(time);
    if (currentDay !== day) {
      day = currentDay;
      start = time;
    }
    const bucket = start + Math.floor((time - start) / 14400) * 14400;
    let group = groups.at(-1);
    if (!group || group.bucket !== bucket) {
      group = { bucket };
      groups.push(group);
    }
    group.end = time + 3600;
    group.close = price;
  }
  let ema = null;
  const alpha = 2 / 201;
  return groups.map((group, index) => {
    ema = ema === null ? group.close : ema + alpha * (group.close - ema);
    return { time: group.end, value: index >= 199 ? ema : null };
  });
}

export function calculateTrend(bars, hours, sessionDate, asOf) {
  const values = averages(bars);
  const groups = h4Samples(hours || [], sessionDate);
  const lastDay = asOf ? sessionDate(asOf) : '';
  let next = 0;
  let last = null;
  values.emaH4 = bars.map(bar => {
    const sampleTime = bar.resolution === '1d'
      ? sessionDate(bar.time) === lastDay ? asOf : bar.time + 86400 - 1
      : bar.time;
    while (next < groups.length && groups[next].time <= sampleTime) {
      last = groups[next++].value;
    }
    return last;
  });
  return values;
}
