export const HISTOGRAM_BUCKETS = [5, 25, 100, 500, 2000] as const;

type MetricType = 'counter' | 'histogram';
type LabelValue = string | number;
export type MetricLabels = Record<string, LabelValue>;

interface MetricDefinition {
  name: string;
  type: MetricType;
  help: string;
}

interface CounterSeries {
  labels: MetricLabels;
  value: number;
}

interface HistogramSeries {
  labels: MetricLabels;
  counts: number[];
  sum: number;
  count: number;
}

const DEFINITIONS: MetricDefinition[] = [
  {
    name: 'rm_api_requests_total',
    type: 'counter',
    help: 'API requests by route and status.',
  },
  {
    name: 'rm_api_request_duration_ms',
    type: 'histogram',
    help: 'API request duration in milliseconds.',
  },
  {
    name: 'rm_queue_jobs_total',
    type: 'counter',
    help: 'Queue jobs by state.',
  },
  {
    name: 'rm_queue_wait_ms',
    type: 'histogram',
    help: 'Queue wait time in milliseconds.',
  },
  {
    name: 'rm_agent_duration_ms',
    type: 'histogram',
    help: 'Agent consultation duration in milliseconds.',
  },
  {
    name: 'rm_mcp_tool_duration_ms',
    type: 'histogram',
    help: 'MCP tool call duration in milliseconds.',
  },
  {
    name: 'rm_mcp_errors_total',
    type: 'counter',
    help: 'MCP errors by server and code.',
  },
  {
    name: 'rm_memory_search_duration_ms',
    type: 'histogram',
    help: 'Memory search duration in milliseconds.',
  },
];

const definitionsByName = new Map(
  DEFINITIONS.map((definition) => [definition.name, definition]),
);
const counters = new Map<string, Map<string, CounterSeries>>();
const histograms = new Map<string, Map<string, HistogramSeries>>();

/** `METRICS_ENABLED=false` disables every producer; all other values enable. */
export function isMetricsEnabled(): boolean {
  const value = process.env.METRICS_ENABLED;
  return value === undefined || value.trim().toLowerCase() !== 'false';
}

function sortedLabels(labels: MetricLabels): [string, LabelValue][] {
  return Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
}

function labelKey(labels: MetricLabels): string {
  return JSON.stringify(sortedLabels(labels));
}

function requireDefinition(name: string, type: MetricType): MetricDefinition {
  const definition = definitionsByName.get(name);
  if (!definition || definition.type !== type) {
    throw new Error(`Unknown ${type} metric: ${name}`);
  }
  return definition;
}

function escapeLabel(value: LabelValue): string {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/"/g, '\\"');
}

function formatLabels(labels: MetricLabels, extra?: [string, LabelValue]) {
  const entries = sortedLabels(labels);
  if (extra) entries.push(extra);
  if (entries.length === 0) return '';
  const body = entries
    .map(([key, value]) => `${key}="${escapeLabel(value)}"`)
    .join(',');
  return `{${body}}`;
}

function increment(name: string, labels: MetricLabels = {}, value = 1): void {
  if (!isMetricsEnabled()) return;
  requireDefinition(name, 'counter');
  if (!Number.isFinite(value)) throw new TypeError('Counter value must be finite');
  let series = counters.get(name);
  if (!series) {
    series = new Map();
    counters.set(name, series);
  }
  const key = labelKey(labels);
  const existing = series.get(key);
  if (existing) existing.value += value;
  else series.set(key, { labels: { ...labels }, value });
}

function observe(name: string, value: number, labels: MetricLabels = {}): void {
  if (!isMetricsEnabled()) return;
  requireDefinition(name, 'histogram');
  if (!Number.isFinite(value)) throw new TypeError('Observation must be finite');
  let series = histograms.get(name);
  if (!series) {
    series = new Map();
    histograms.set(name, series);
  }
  const key = labelKey(labels);
  const existing = series.get(key);
  if (existing) {
    HISTOGRAM_BUCKETS.forEach((upperBound, index) => {
      if (value <= upperBound) existing.counts[index] += 1;
    });
    existing.counts[existing.counts.length - 1] += 1;
    existing.sum += value;
    existing.count += 1;
  } else {
    const buckets = HISTOGRAM_BUCKETS.map((upperBound) =>
      value <= upperBound ? 1 : 0,
    );
    series.set(key, {
      labels: { ...labels },
      counts: [...buckets, 1],
      sum: value,
      count: 1,
    });
  }
}

function renderCounter(definition: MetricDefinition): string {
  const lines = [
    `# HELP ${definition.name} ${definition.help}`,
    `# TYPE ${definition.name} counter`,
  ];
  const series = [...(counters.get(definition.name)?.values() ?? [])].sort(
    (a, b) => labelKey(a.labels).localeCompare(labelKey(b.labels)),
  );
  for (const entry of series) {
    lines.push(
      `${definition.name}${formatLabels(entry.labels)} ${entry.value}`,
    );
  }
  return lines.join('\n');
}

function renderHistogram(definition: MetricDefinition): string {
  const lines = [
    `# HELP ${definition.name} ${definition.help}`,
    `# TYPE ${definition.name} histogram`,
  ];
  const series = [...(histograms.get(definition.name)?.values() ?? [])].sort(
    (a, b) => labelKey(a.labels).localeCompare(labelKey(b.labels)),
  );
  for (const entry of series) {
    const bucketLabels = [...HISTOGRAM_BUCKETS, '+Inf'];
    entry.counts.forEach((count, index) => {
      lines.push(
        `${definition.name}_bucket${formatLabels(entry.labels, [
          'le',
          bucketLabels[index],
        ])} ${count}`,
      );
    });
    lines.push(
      `${definition.name}_sum${formatLabels(entry.labels)} ${entry.sum}`,
    );
    lines.push(
      `${definition.name}_count${formatLabels(entry.labels)} ${entry.count}`,
    );
  }
  return lines.join('\n');
}

/** Prometheus-style text exposition. No collector or cross-process aggregation. */
function render(): string {
  return DEFINITIONS.map((definition) =>
    definition.type === 'counter'
      ? renderCounter(definition)
      : renderHistogram(definition),
  ).join('\n');
}

function reset(): void {
  counters.clear();
  histograms.clear();
}

export const metrics = { increment, observe, render, reset };
