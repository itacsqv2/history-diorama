/** Spike instrumentation: time from a polity filter change to the map's next idle frame. */
export const perf = {
  filterCalls: 0,
  samples: [] as number[],
  record(ms: number) {
    this.samples.push(ms);
    if (this.samples.length > 500) this.samples.shift();
  },
  summary() {
    const s = [...this.samples].sort((a, b) => a - b);
    const q = (p: number) => (s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]) : null);
    return { n: s.length, p50: q(0.5), p95: q(0.95), max: q(1) };
  },
};

(window as unknown as { __perf: typeof perf }).__perf = perf;
