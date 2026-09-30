'use client';

import React, { useEffect, useState, useMemo } from 'react';
import { formatDurationMs, msToSeconds } from '../../lib/format';
import { scopeQuery } from '../../lib/current-project';

/* ---------- Chart.js dynamic import (fallback if not installed) ---------- */
let Line: React.ComponentType<Record<string, unknown>> | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('chart.js/auto');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rc2 = require('react-chartjs-2');
  Line = rc2.Line;
} catch {
  /* Chart.js not available — will render fallback table */
}

/* ---------- Types ---------- */
interface Suite {
  suite: string;
  totalRuns: number;
  usedModels?: string[];
}

interface TrendPoint {
  date: string;
  avgTokensIn: number;
  avgTokensOut: number;
  avgCost: number;
  avgDuration: number;
  passRate: number;
  /** Mean configured `pass_threshold` for that day; null when none recorded. */
  avgPassThreshold: number | null;
  runCount: number;
}

/* ---------- Styles ---------- */
const cardStyle: React.CSSProperties = {
  backgroundColor: '#1e293b',
  borderRadius: '0.5rem',
  padding: '1.5rem',
};

const titleStyle: React.CSSProperties = {
  fontSize: '1rem',
  fontWeight: 600,
  color: '#e2e8f0',
  marginBottom: '1rem',
  marginTop: 0,
};

const selectStyle: React.CSSProperties = {
  backgroundColor: '#1e293b',
  color: '#e2e8f0',
  border: '1px solid #334155',
  borderRadius: '0.375rem',
  padding: '0.5rem 0.75rem',
  fontSize: '0.9rem',
  cursor: 'pointer',
  outline: 'none',
};

/* ---------- Chart helpers ---------- */
const baseScaleOptions = {
  grid: { color: '#334155' },
  ticks: { color: '#94a3b8' },
};

function makeDataset(label: string, data: number[], color = '#38bdf8') {
  return {
    label,
    data,
    borderColor: color,
    backgroundColor: color + '22',
    tension: 0.3,
    pointRadius: 3,
    pointHoverRadius: 5,
    fill: true,
  };
}

function chartOptions(yTitle: string, isPercent = false): Record<string, unknown> {
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { labels: { color: '#94a3b8' } },
    },
    scales: {
      x: { ...baseScaleOptions },
      y: {
        ...baseScaleOptions,
        title: { display: true, text: yTitle, color: '#94a3b8' },
        ...(isPercent ? { min: 0, max: 100 } : {}),
      },
    },
  };
}

/* ---------- Fallback table ---------- */
function FallbackTable({ data }: { data: TrendPoint[] }) {
  const cellStyle: React.CSSProperties = {
    padding: '0.5rem 1rem',
    borderBottom: '1px solid #334155',
    textAlign: 'right',
  };
  const headerStyle: React.CSSProperties = {
    ...cellStyle,
    color: '#94a3b8',
    fontWeight: 600,
    textAlign: 'right',
  };

  return (
    <div style={{ overflowX: 'auto' }}>
      <p style={{ color: '#f59e0b', marginBottom: '1rem', fontSize: '0.85rem' }}>
        ⚠ Chart.js not available — showing data as table
      </p>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
        <thead>
          <tr>
            <th style={{ ...headerStyle, textAlign: 'left' }}>Date</th>
            <th style={headerStyle}>Pass Rate</th>
            <th style={headerStyle}>Threshold</th>
            <th style={headerStyle}>Tokens In</th>
            <th style={headerStyle}>Tokens Out</th>
            <th style={headerStyle}>Avg Cost</th>
            <th style={headerStyle}>Avg Duration</th>
            <th style={headerStyle}>Runs</th>
          </tr>
        </thead>
        <tbody>
          {data.map((t) => (
            <tr key={t.date}>
              <td style={{ ...cellStyle, textAlign: 'left', color: '#e2e8f0' }}>{t.date}</td>
              <td style={{ ...cellStyle, color: t.passRate >= (t.avgPassThreshold ?? 0.8) ? '#22c55e' : t.passRate >= 0.5 ? '#f59e0b' : '#ef4444' }}>
                {(t.passRate * 100).toFixed(1)}%
              </td>
              <td style={{ ...cellStyle, color: '#94a3b8' }}>
                {t.avgPassThreshold == null ? '—' : `≥ ${(t.avgPassThreshold * 100).toFixed(0)}%`}
              </td>
              <td style={cellStyle}>{Math.round(t.avgTokensIn).toLocaleString()}</td>
              <td style={cellStyle}>{Math.round(t.avgTokensOut).toLocaleString()}</td>
              <td style={cellStyle}>${t.avgCost.toFixed(4)}</td>
              <td style={cellStyle}>{formatDurationMs(t.avgDuration)}</td>
              <td style={cellStyle}>{t.runCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Page component ---------- */
export default function TrendsPage() {
  const [suites, setSuites] = useState<Suite[]>([]);
  const [selectedSuite, setSelectedSuite] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [trends, setTrends] = useState<TrendPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /* Fetch suite list once */
  useEffect(() => {
    fetch(`/api/agents${scopeQuery()}`)
      .then((r) => {
        if (!r.ok) throw new Error(`Suites API ${r.status}`);
        return r.json();
      })
      .then((data) => setSuites(data))
      .catch(() => {
        /* non-critical — dropdown just won't populate */
      });
  }, []);

  const models = useMemo(() => {
    const set = new Set<string>();
    for (const suite of suites) {
      for (const model of suite.usedModels ?? []) {
        if (model.trim()) set.add(model);
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [suites]);

  /* Fetch trends when selected suite or model changes */
  useEffect(() => {
    setLoading(true);
    setError(null);
    const url = `/api/trends${scopeQuery({ suite: selectedSuite, model: selectedModel })}`;
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`Trends API ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (data.error) throw new Error(data.error);
        setTrends(data);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [selectedSuite, selectedModel]);

  /* Derived chart data */
  const labels = useMemo(() => trends.map((t) => t.date), [trends]);

  const passRateData = useMemo(() => {
    const datasets: Array<Record<string, unknown>> = [
      makeDataset('Pass Rate (%)', trends.map((t) => t.passRate * 100), '#22c55e'),
    ];
    // Overlay the configured pass_threshold so a dip below it is visible.
    if (trends.some((t) => t.avgPassThreshold != null)) {
      datasets.push({
        ...makeDataset(
          'Pass Threshold (%)',
          trends.map((t) => (t.avgPassThreshold == null ? null : t.avgPassThreshold * 100)) as number[],
          '#f59e0b',
        ),
        borderDash: [6, 4],
        fill: false,
        pointRadius: 0,
        spanGaps: true,
      });
    }
    return { labels, datasets };
  }, [labels, trends]);

  const tokenData = useMemo(
    () => ({
      labels,
      datasets: [
        makeDataset('Avg Tokens In', trends.map((t) => t.avgTokensIn), '#38bdf8'),
        makeDataset('Avg Tokens Out', trends.map((t) => t.avgTokensOut), '#f59e0b'),
      ],
    }),
    [labels, trends],
  );

  const costData = useMemo(
    () => ({
      labels,
      datasets: [makeDataset('Avg Cost ($)', trends.map((t) => t.avgCost), '#a78bfa')],
    }),
    [labels, trends],
  );

  const durationData = useMemo(
    () => ({
      labels,
      datasets: [makeDataset('Avg Duration (s)', trends.map((t) => msToSeconds(t.avgDuration)), '#fb923c')],
    }),
    [labels, trends],
  );

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem' }}>
        <div>
          <h1 style={{ marginTop: 0, marginBottom: '0.25rem' }}>Trends</h1>
          <p style={{ color: '#94a3b8', margin: 0 }}>
            Pass rate, cost, and duration trends per eval suite (YAML file).
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <select
            value={selectedSuite}
            onChange={(e) => setSelectedSuite(e.target.value)}
            style={selectStyle}
            aria-label="Suite"
          >
            <option value="">All suites</option>
            {suites.map((a) => (
              <option key={a.suite} value={a.suite}>
                {a.suite}
              </option>
            ))}
          </select>
          <select
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            style={selectStyle}
            aria-label="Model"
          >
            <option value="">All models</option>
            {models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading && (
        <div style={{ textAlign: 'center', padding: '3rem', color: '#94a3b8' }}>
          Loading trends…
        </div>
      )}

      {error && (
        <div
          style={{
            backgroundColor: '#1e293b',
            borderRadius: '0.5rem',
            padding: '1.5rem',
            color: '#ef4444',
            textAlign: 'center',
          }}
        >
          Error: {error}
        </div>
      )}

      {!loading && !error && trends.length === 0 && (
        <div
          style={{
            backgroundColor: '#1e293b',
            borderRadius: '0.5rem',
            padding: '2rem',
            textAlign: 'center',
            color: '#64748b',
          }}
        >
          No trend data available{selectedSuite ? ` for ${selectedSuite}` : ''}
          {selectedModel ? ` (${selectedModel})` : ''}.
        </div>
      )}

      {!loading && !error && trends.length > 0 && (
        <>
          {Line ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
              <div style={cardStyle}>
                <h3 style={titleStyle}>Pass Rate</h3>
                <div style={{ height: '280px' }}>
                  <Line data={passRateData} options={chartOptions('Pass Rate (%)', true)} />
                </div>
              </div>
              <div style={cardStyle}>
                <h3 style={titleStyle}>Token Usage</h3>
                <div style={{ height: '280px' }}>
                  <Line data={tokenData} options={chartOptions('Tokens')} />
                </div>
              </div>
              <div style={cardStyle}>
                <h3 style={titleStyle}>Cost</h3>
                <div style={{ height: '280px' }}>
                  <Line data={costData} options={chartOptions('Cost ($)')} />
                </div>
              </div>
              <div style={cardStyle}>
                <h3 style={titleStyle}>Duration</h3>
                <div style={{ height: '280px' }}>
                  <Line data={durationData} options={chartOptions('Duration (s)')} />
                </div>
              </div>
            </div>
          ) : (
            <div style={cardStyle}>
              <FallbackTable data={trends} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
