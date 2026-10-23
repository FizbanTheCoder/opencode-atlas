'use client';

import { useEffect, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { formatDurationMs } from '../lib/format';
import { getCurrentProject, scopeQuery } from '../lib/current-project';
import { ChipList, KindChip } from './ChipList';
import { RunLifecycleButtons } from './RunLifecycleButtons';
import VoiceRunsSection from './VoiceRunsSection';

const DEFAULT_RUNS_LIMIT = 50;

interface Run {
  id: string;
  agent: string;
  eval_spec: string;
  description: string | null;
  status: string;
  timestamp: string;
  runner: string | null;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost: number;
  total_duration: number;
  git_branch: string | null;
  git_commit: string | null;
  suite: string | null;
  target: string | null;
  usedAgents: string[];
  usedSkills: string[];
  usedCommands: string[];
  usedModels: string[];
  archived?: boolean;
  archived_at?: string | null;
  /** Effective `pass_threshold` (0–1), null when unknown or mixed per case. */
  pass_threshold: number | null;
  case_count: number | null;
  cases_passed: number | null;
}

interface RunsFacets {
  suites: string[];
  statuses: string[];
  runners: string[];
  agents: string[];
  skills: string[];
  commands: string[];
  models: string[];
}

interface RunsListPayload {
  runs: Run[];
  total: number;
  limit: number;
  offset: number;
  page: number;
  pageCount: number;
  filters: RunsFacets;
}

const EMPTY_FACETS: RunsFacets = {
  suites: [],
  statuses: ['pass', 'fail', 'error'],
  runners: [],
  agents: [],
  skills: [],
  commands: [],
  models: [],
};

const PAGE_SIZES = [25, 50, 100, 200];

type FilterKey =
  | 'suite'
  | 'status'
  | 'runner'
  | 'agent'
  | 'skill'
  | 'command'
  | 'model'
  | 'q'
  | 'branch'
  | 'sort'
  | 'dir'
  | 'page'
  | 'limit';

/**
 * Columns whose header sorts the table. `key` is the value sent as `sort` and
 * must match a key of the server's SORT_COLUMNS allow-list. `defaultDir` is
 * the direction a freshly picked column starts in: newest/highest/largest
 * first for most, but alphabetical for status so failures read first.
 */
const SORT_COLUMNS: Record<string, { label: string; defaultDir: 'asc' | 'desc' }> = {
  timestamp: { label: 'Date', defaultDir: 'desc' },
  duration: { label: 'Duration', defaultDir: 'desc' },
  cost: { label: 'Cost', defaultDir: 'desc' },
  status: { label: 'Status', defaultDir: 'asc' },
  tokens: { label: 'Tokens (in/out)', defaultDir: 'desc' },
};

const SORT_LABEL = Object.fromEntries(
  Object.entries(SORT_COLUMNS).map(([k, v]) => [k, v.label]),
) as Record<string, string>;

const statusColor: Record<string, string> = {
  pass: '#22c55e',
  fail: '#ef4444',
  error: '#f59e0b',
};

const badgeStyle = (status: string): React.CSSProperties => ({
  display: 'inline-block',
  padding: '0.15rem 0.6rem',
  borderRadius: '9999px',
  fontSize: '0.75rem',
  fontWeight: 600,
  color: '#0f172a',
  backgroundColor: statusColor[status] ?? '#94a3b8',
});

const thStyle: React.CSSProperties = {
  padding: '0.6rem 0.75rem',
  textAlign: 'left',
  color: '#94a3b8',
  fontSize: '0.75rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  borderBottom: '1px solid #334155',
};

const sortThBtnStyle: React.CSSProperties = {
  all: 'unset',
  cursor: 'pointer',
  font: 'inherit',
  color: 'inherit',
  textTransform: 'inherit',
  letterSpacing: 'inherit',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.15rem',
};

const tdStyle: React.CSSProperties = {
  padding: '0.6rem 0.75rem',
  borderBottom: '1px solid #1e293b',
  fontSize: '0.85rem',
};

const controlStyle: React.CSSProperties = {
  backgroundColor: '#1e293b',
  color: '#e2e8f0',
  border: '1px solid #334155',
  borderRadius: '0.375rem',
  padding: '0.4rem 0.6rem',
  fontSize: '0.85rem',
};

/** Emphasised button for the primary action (archive). */
const primaryBtnStyle: React.CSSProperties = {
  ...controlStyle,
  cursor: 'pointer',
  backgroundColor: '#38bdf8',
  color: '#0f172a',
  borderColor: '#38bdf8',
  fontWeight: 600,
};

const pageBtnStyle = (active: boolean, disabled: boolean): React.CSSProperties => ({
  ...controlStyle,
  padding: '0.3rem 0.65rem',
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.45 : 1,
  backgroundColor: active ? '#334155' : '#1e293b',
  color: active ? '#f8fafc' : '#e2e8f0',
  borderColor: active ? '#38bdf8' : '#334155',
});

function readFilters(sp: URLSearchParams): Record<FilterKey, string> {
  return {
    suite: sp.get('suite') ?? '',
    status: sp.get('status') ?? '',
    runner: sp.get('runner') ?? '',
    agent: sp.get('agent') ?? '',
    skill: sp.get('skill') ?? '',
    command: sp.get('command') ?? '',
    model: sp.get('model') ?? '',
    q: sp.get('q') ?? '',
    branch: sp.get('branch') ?? '',
    sort: sp.get('sort') ?? '',
    dir: sp.get('dir') ?? '',
    page: sp.get('page') ?? '',
    limit: sp.get('limit') ?? '',
  };
}

/**
 * Query string for /api/runs.
 *
 * `scopeQuery` already appends the global branch scope from localStorage, and
 * it goes out *before* our extras. URLSearchParams.get() returns the first
 * occurrence, so a page-level `branch` would be silently dropped whenever the
 * nav scope is set. When this page has its own branch filter we therefore build
 * the string ourselves and emit `branch` once, ahead of the extras, so the
 * narrower selection wins instead of being ignored.
 */
function runsApiQuery(
  filters: Record<FilterKey, string>,
  archived: boolean,
): string {
  const extra: Record<string, string> = {
    limit: filters.limit || String(DEFAULT_RUNS_LIMIT),
    page: filters.page || '1',
    suite: filters.suite,
    status: filters.status,
    runner: filters.runner,
    agent: filters.agent,
    skill: filters.skill,
    command: filters.command,
    model: filters.model,
    q: filters.q,
    sort: filters.sort,
    dir: filters.dir,
    archived: archived ? '1' : '',
  };
  if (!filters.branch) return scopeQuery(extra);

  const parts: string[] = [];
  const project = getCurrentProject();
  if (project) parts.push(`project=${encodeURIComponent(project)}`);
  parts.push(`branch=${encodeURIComponent(filters.branch)}`);
  for (const [k, v] of Object.entries(extra)) {
    if (v) parts.push(`${k}=${encodeURIComponent(v)}`);
  }
  return `?${parts.join('&')}`;
}

function runsHref(filters: Record<string, string>, archived: boolean): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) sp.set(key, value);
  }
  const base = archived ? '/archived' : '/runs';
  const q = sp.toString();
  return q ? `${base}?${q}` : base;
}

function optionList(values: string[], selected: string): string[] {
  if (selected && !values.includes(selected)) return [selected, ...values];
  return values;
}

function paginationItems(page: number, pageCount: number): Array<number | 'ellipsis'> {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1);
  const items: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(pageCount - 1, page + 1);
  if (start > 2) items.push('ellipsis');
  for (let i = start; i <= end; i++) items.push(i);
  if (end < pageCount - 1) items.push('ellipsis');
  items.push(pageCount);
  return items;
}

function hasActiveFilters(filters: Record<FilterKey, string>): boolean {
  return Boolean(
    filters.suite ||
      filters.status ||
      filters.runner ||
      filters.agent ||
      filters.skill ||
      filters.command ||
      filters.model ||
      filters.q ||
      filters.branch,
  );
}

/** Table header that sorts the runs list when clicked. */
function SortableTh({
  label,
  sortKey,
  activeSort,
  dir,
  title,
  onSort,
}: {
  label: string;
  sortKey: string;
  activeSort: string;
  dir: string;
  title?: string;
  onSort: (key: string) => void;
}) {
  const active = activeSort === sortKey;
  const arrow = active ? (dir === 'asc' ? ' ▲' : ' ▼') : '';
  return (
    <th style={thStyle} title={title ?? `Sort by ${label.toLowerCase()}`} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        style={{
          ...sortThBtnStyle,
          color: active ? '#e2e8f0' : '#94a3b8',
        }}
      >
        {label}
        {arrow}
      </button>
    </th>
  );
}

/** "5/7 (71%)" against the run's threshold, or "—" when the run has no counts. */
function PassRateCell({ run }: { run: Run }) {
  if (!run.case_count) {
    return <span style={{ color: '#64748b' }}>—</span>;
  }
  const rate = (run.cases_passed ?? 0) / run.case_count;
  const threshold = run.pass_threshold;
  const meets = threshold == null ? rate === 1 : rate >= threshold;
  return (
    <span
      style={{ fontFamily: 'monospace', fontSize: '0.8rem', color: meets ? '#22c55e' : '#f59e0b' }}
      title={
        threshold == null
          ? 'No pass_threshold recorded for this run'
          : `pass_threshold: ${(threshold * 100).toFixed(0)}%`
      }
    >
      {run.cases_passed ?? 0}/{run.case_count} ({(rate * 100).toFixed(0)}%)
      <span style={{ color: '#64748b' }}>
        {' '}≥ {threshold == null ? '—' : `${(threshold * 100).toFixed(0)}%`}
      </span>
    </span>
  );
}

function FilterSelect({
  label,
  value,
  allLabel,
  options,
  onChange,
}: {
  label: string;
  value: string;
  allLabel: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: '8.5rem' }}>
      <span style={{ fontSize: '0.7rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
        {label}
      </span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        style={controlStyle}
      >
        <option value="">{allLabel}</option>
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    </label>
  );
}

export function RunsView({ archived }: { archived: boolean }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const filters = readFilters(searchParams);
  const urlQ = filters.q;

  const [runs, setRuns] = useState<Run[]>([]);
  const [facets, setFacets] = useState<RunsFacets>(EMPTY_FACETS);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [limit, setLimit] = useState(DEFAULT_RUNS_LIMIT);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [qDraft, setQDraft] = useState(urlQ);
  const [refresh, setRefresh] = useState(0);
  // Branches that have runs, plus the project's live current branch (#53).
  const [branches, setBranches] = useState<string[]>([]);
  /**
   * Ids selected for a bulk action (#46). Deliberately local, not in the URL:
   * a selection is transient and belongs to the rows of the page it was made
   * on, so putting it in the query string would only fight the sort/branch
   * filters already encoded there.
   */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    const project = getCurrentProject();
    fetch(`/api/branches${project ? `?project=${encodeURIComponent(project)}` : ''}`)
      .then((r) => (r.ok ? r.json() : { branches: [], current: null }))
      .then((data: { branches?: string[]; current?: string | null }) => {
        const listed = Array.isArray(data.branches) ? data.branches : [];
        // Offer the live branch even before it has any runs on it.
        setBranches(data.current && !listed.includes(data.current) ? [data.current, ...listed] : listed);
      })
      .catch(() => {});
  }, [refresh]);

  useEffect(() => {
    setQDraft(urlQ);
  }, [urlQ]);

  // Selected ids belong to the old page's rows; after a page change they point
  // at nothing, so drop them rather than acting on a phantom selection.
  useEffect(() => {
    setSelected(new Set());
    setBulkError(null);
  }, [filters.page]);

  useEffect(() => {
    if (qDraft === urlQ) return;
    const timer = setTimeout(() => {
      const next = { ...readFilters(searchParams), q: qDraft, page: '' };
      router.replace(runsHref(next, archived));
    }, 300);
    return () => clearTimeout(timer);
  }, [qDraft, urlQ, router, searchParams, archived]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const qs = runsApiQuery(filters, archived);
    fetch(`/api/runs${qs}`, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: RunsListPayload) => {
        if (!Array.isArray(data.runs)) throw new Error('Unexpected /api/runs payload');
        setRuns(data.runs);
        setFacets(data.filters ?? EMPTY_FACETS);
        setTotal(data.total);
        setPage(data.page);
        setPageCount(data.pageCount);
        setLimit(data.limit);
        setOffset(data.offset);
        setLoading(false);
      })
      .catch((e: Error) => {
        if (e.name === 'AbortError') return;
        setError(e.message);
        setLoading(false);
      });
    return () => controller.abort();
  }, [
    filters.suite,
    filters.status,
    filters.runner,
    filters.agent,
    filters.skill,
    filters.command,
    filters.model,
    filters.q,
    filters.branch,
    filters.sort,
    filters.dir,
    filters.page,
    filters.limit,
    archived,
    refresh,
  ]);

  const setFilter = (key: FilterKey, value: string, mode: 'push' | 'replace' = 'push') => {
    const next = { ...readFilters(searchParams), [key]: value };
    if (key !== 'page') next.page = '';
    const href = runsHref(next, archived);
    if (mode === 'replace') router.replace(href);
    else router.push(href);
  };

  /**
   * Clicking the active column flips its direction; clicking a new column
   * selects it with that column's natural direction.
   */
  const toggleSort = (key: string, defaultDir: 'asc' | 'desc') => {
    const next = { ...readFilters(searchParams) };
    const flipping = next.sort === key;
    next.sort = key;
    next.dir = flipping ? (next.dir === 'asc' ? 'desc' : 'asc') : defaultDir;
    next.page = '';
    router.push(runsHref(next, archived));
  };

  const pageIds = runs.map((r) => r.id);
  const selectedOnPage = pageIds.filter((id) => selected.has(id));
  const allOnPageSelected = pageIds.length > 0 && selectedOnPage.length === pageIds.length;
  const someOnPageSelected = selectedOnPage.length > 0 && !allOnPageSelected;

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** Header checkbox: select every row on this page, or clear the selection. */
  const toggleAllOnPage = () => {
    setSelected(allOnPageSelected ? new Set() : new Set(pageIds));
  };

  /**
   * POST /api/runs/bulk, then drop the selection and reload the list. The
   * response's `missing` ids are runs that were already gone — not an error,
   * so only report the count when nothing at all was changed.
   */
  const runBulkAction = async (action: 'archive' | 'delete') => {
    const runIds = selectedOnPage;
    if (runIds.length === 0 || bulkBusy) return;
    if (
      action === 'delete' &&
      !window.confirm(
        `Permanently delete ${runIds.length} run${runIds.length === 1 ? '' : 's'}? This cannot be undone.`,
      )
    ) {
      return;
    }
    setBulkBusy(true);
    setBulkError(null);
    try {
      const res = await fetch('/api/runs/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runIds, action }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        affected?: string[];
        missing?: string[];
        count?: number;
      };
      const affected = data.affected?.length ?? 0;
      const missing = data.missing?.length ?? 0;
      const label = action === 'archive' ? 'Archived' : 'Deleted';
      setSelected(new Set());
      setRefresh((n) => n + 1);
      if (affected === 0) {
        setBulkError(`${label} nothing — ${missing} selected run${missing === 1 ? ' was' : 's were'} already gone.`);
      } else if (missing > 0) {
        setBulkError(`${label} ${affected} run${affected === 1 ? '' : 's'}; ${missing} already gone.`);
      }
    } catch (e) {
      setBulkError(e instanceof Error ? e.message : 'Bulk action failed');
    } finally {
      setBulkBusy(false);
    }
  };

  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = offset + runs.length;
  const filtered = hasActiveFilters(filters);
  const rangeLabel =
    loading && runs.length === 0
      ? 'Loading…'
      : total === 0
        ? `Showing 0 of 0${filtered ? ' (filtered)' : ''}`
        : `Showing ${rangeStart}–${rangeEnd} of ${total}${filtered ? ' (filtered)' : ''}`;

  const renderPager = () =>
    pageCount > 1 ? (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => setFilter('page', String(page - 1))}
          style={pageBtnStyle(false, page <= 1)}
        >
          Previous
        </button>
        {paginationItems(page, pageCount).map((item, i) =>
          item === 'ellipsis' ? (
            <span key={`e-${i}`} style={{ color: '#64748b', padding: '0 0.2rem' }}>
              …
            </span>
          ) : (
            <button
              key={item}
              type="button"
              disabled={item === page}
              onClick={() => setFilter('page', String(item))}
              style={pageBtnStyle(item === page, item === page)}
            >
              {item}
            </button>
          ),
        )}
        <button
          type="button"
          disabled={page >= pageCount}
          onClick={() => setFilter('page', String(page + 1))}
          style={pageBtnStyle(false, page >= pageCount)}
        >
          Next
        </button>
      </div>
    ) : null;

  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          marginBottom: '1rem',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1 style={{ marginTop: 0, marginBottom: 0 }}>{archived ? 'Archived runs' : 'Runs'}</h1>
          {archived ? (
            <p style={{ margin: '0.35rem 0 0', color: '#94a3b8', fontSize: '0.85rem', maxWidth: '40rem' }}>
              Archived runs are hidden from Overview, Trends, Compare, and the main Runs list. Restore one to
              bring it back into stats, or delete it permanently.
            </p>
          ) : (
            <p style={{ margin: '0.35rem 0 0', fontSize: '0.85rem' }}>
              <Link href="/archived" style={{ color: '#38bdf8', textDecoration: 'none' }}>
                View archived runs
              </Link>
            </p>
          )}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.75rem' }}>
          <div style={{ color: '#94a3b8', fontSize: '0.85rem' }}>{rangeLabel}</div>
          {renderPager()}
        </div>
      </div>

      {!archived && <VoiceRunsSection />}

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.75rem',
          alignItems: 'flex-end',
          marginBottom: '1.25rem',
          backgroundColor: '#1e293b',
          borderRadius: '0.5rem',
          padding: '0.85rem 1rem',
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', flex: '1 1 14rem' }}>
          <span style={{ fontSize: '0.7rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Search
          </span>
          <input
            type="search"
            value={qDraft}
            onChange={(e) => setQDraft(e.target.value)}
            placeholder="Suite, run id, agent, skill, model…"
            aria-label="Search runs"
            style={{ ...controlStyle, width: '100%', boxSizing: 'border-box' }}
          />
        </label>
        <FilterSelect
          label="Branch"
          value={filters.branch}
          allLabel="All branches"
          options={optionList(branches, filters.branch)}
          onChange={(v) => setFilter('branch', v)}
        />
        <FilterSelect
          label="Suite"
          value={filters.suite}
          allLabel="All suites"
          options={optionList(facets.suites, filters.suite)}
          onChange={(v) => setFilter('suite', v)}
        />
        <FilterSelect
          label="Status"
          value={filters.status}
          allLabel="All statuses"
          options={optionList(facets.statuses, filters.status)}
          onChange={(v) => setFilter('status', v)}
        />
        <FilterSelect
          label="Runner"
          value={filters.runner}
          allLabel="All runners"
          options={optionList(facets.runners, filters.runner)}
          onChange={(v) => setFilter('runner', v)}
        />
        <FilterSelect
          label="Agent"
          value={filters.agent}
          allLabel="All agents"
          options={optionList(facets.agents, filters.agent)}
          onChange={(v) => setFilter('agent', v)}
        />
        <FilterSelect
          label="Skill"
          value={filters.skill}
          allLabel="All skills"
          options={optionList(facets.skills, filters.skill)}
          onChange={(v) => setFilter('skill', v)}
        />
        <FilterSelect
          label="Command"
          value={filters.command}
          allLabel="All commands"
          options={optionList(facets.commands, filters.command)}
          onChange={(v) => setFilter('command', v)}
        />
        <FilterSelect
          label="Model"
          value={filters.model}
          allLabel="All models"
          options={optionList(facets.models, filters.model)}
          onChange={(v) => setFilter('model', v)}
        />
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: '7rem' }}>
          <span style={{ fontSize: '0.7rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Page size
          </span>
          <select
            value={String(filters.limit || DEFAULT_RUNS_LIMIT)}
            aria-label="Page size"
            onChange={(e) =>
              setFilter('limit', e.target.value === String(DEFAULT_RUNS_LIMIT) ? '' : e.target.value)
            }
            style={controlStyle}
          >
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n} / page
              </option>
            ))}
          </select>
        </label>
        {filtered ? (
          <button
            type="button"
            onClick={() => router.push(archived ? '/archived' : '/runs')}
            style={{ ...controlStyle, cursor: 'pointer', height: '2.15rem' }}
          >
            Clear filters
          </button>
        ) : null}
      </div>

      {error ? (
        <div
          style={{
            padding: '0.85rem 1rem',
            marginBottom: '1rem',
            color: '#ef4444',
            backgroundColor: '#1e293b',
            borderRadius: '0.5rem',
          }}
        >
          Error loading runs: {error}
        </div>
      ) : null}

      {loading && runs.length === 0 && !error ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8' }}>Loading runs…</div>
      ) : runs.length === 0 && !error ? (
        <div
          style={{
            backgroundColor: '#1e293b',
            borderRadius: '0.5rem',
            padding: '2rem',
            textAlign: 'center',
            color: '#64748b',
          }}
        >
          No {archived ? 'archived ' : ''}runs found{filtered ? ' for the current filters' : ''}.
        </div>
      ) : (
        <div style={{ opacity: loading ? 0.65 : 1 }}>
          {selectedOnPage.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '0.75rem',
                marginBottom: '0.75rem',
                padding: '0.6rem 0.9rem',
                backgroundColor: '#1e293b',
                border: '1px solid #38bdf8',
                borderRadius: '0.5rem',
              }}
            >
              <span style={{ color: '#e2e8f0', fontSize: '0.85rem' }}>
                {selectedOnPage.length} selected on this page
              </span>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => runBulkAction('archive')}
                style={{
                  ...primaryBtnStyle,
                  cursor: bulkBusy ? 'default' : 'pointer',
                  opacity: bulkBusy ? 0.6 : 1,
                }}
              >
                Archive
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => runBulkAction('delete')}
                style={{
                  ...controlStyle,
                  cursor: bulkBusy ? 'default' : 'pointer',
                  opacity: bulkBusy ? 0.6 : 1,
                  color: '#ef4444',
                  borderColor: '#7f1d1d',
                }}
              >
                Delete
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => {
                  setSelected(new Set());
                  setBulkError(null);
                }}
                style={{ ...controlStyle, cursor: bulkBusy ? 'default' : 'pointer', opacity: bulkBusy ? 0.6 : 1 }}
              >
                Clear
              </button>
              {bulkError ? (
                <span style={{ color: '#f59e0b', fontSize: '0.8rem' }}>{bulkError}</span>
              ) : null}
            </div>
          ) : null}

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', backgroundColor: '#1e293b', borderRadius: '0.5rem' }}>
              <thead>
                <tr>
                  <th style={{ ...thStyle, width: '2rem' }}>
                    <input
                      type="checkbox"
                      checked={allOnPageSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someOnPageSelected;
                      }}
                      onChange={toggleAllOnPage}
                      disabled={pageIds.length === 0}
                      aria-label="Select all runs on this page"
                      title="Select all runs on this page"
                      style={{ cursor: pageIds.length === 0 ? 'default' : 'pointer' }}
                    />
                  </th>
                  <th style={thStyle}>Run ID</th>
                  <th style={thStyle}>Suite</th>
                  <th style={thStyle}>Target</th>
                  <th style={thStyle}>Agents</th>
                  <th style={thStyle}>Skills</th>
                  <th style={thStyle}>Commands</th>
                  <th style={thStyle}>Model</th>
                  <th style={thStyle}>Runner</th>
                  <SortableTh
                    label={SORT_LABEL.status}
                    sortKey="status"
                    activeSort={filters.sort}
                    dir={filters.dir}
                    onSort={(key) => toggleSort(key, SORT_COLUMNS[key].defaultDir)}
                  />
                  <th style={thStyle} title="Cases meeting pass_threshold / total cases">
                    Pass rate ≥ threshold
                  </th>
                  <SortableTh
                    label={SORT_LABEL.tokens}
                    sortKey="tokens"
                    activeSort={filters.sort}
                    dir={filters.dir}
                    onSort={(key) => toggleSort(key, SORT_COLUMNS[key].defaultDir)}
                  />
                  <SortableTh
                    label={SORT_LABEL.cost}
                    sortKey="cost"
                    activeSort={filters.sort}
                    dir={filters.dir}
                    onSort={(key) => toggleSort(key, SORT_COLUMNS[key].defaultDir)}
                  />
                  <SortableTh
                    label={SORT_LABEL.duration}
                    sortKey="duration"
                    activeSort={filters.sort}
                    dir={filters.dir}
                    onSort={(key) => toggleSort(key, SORT_COLUMNS[key].defaultDir)}
                  />
                  <th style={thStyle}>Branch</th>
                  <SortableTh
                    label={SORT_LABEL.timestamp}
                    sortKey="timestamp"
                    activeSort={filters.sort}
                    dir={filters.dir}
                    onSort={(key) => toggleSort(key, SORT_COLUMNS[key].defaultDir)}
                  />
                  <th style={thStyle}>Commit</th>
                  <th style={thStyle}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id} style={{ transition: 'background 0.15s' }}>
                    <td style={tdStyle}>
                      <input
                        type="checkbox"
                        checked={selected.has(run.id)}
                        onChange={() => toggleOne(run.id)}
                        aria-label={`Select run ${run.id}`}
                        style={{ cursor: 'pointer' }}
                      />
                    </td>
                    <td style={tdStyle}>
                      <Link
                        href={`/runs/${run.id}`}
                        style={{ color: '#38bdf8', textDecoration: 'none', fontFamily: 'monospace', fontSize: '0.8rem' }}
                      >
                        {run.id.slice(0, 8)}
                      </Link>
                    </td>
                    <td style={tdStyle}>
                      <span style={{ color: '#e2e8f0', fontWeight: 600 }}>
                        {run.suite || run.eval_spec || '—'}
                      </span>
                      {run.description?.trim() ? (
                        <div style={{ color: '#64748b', fontSize: '0.75rem', marginTop: '0.15rem' }}>
                          {run.description}
                        </div>
                      ) : null}
                    </td>
                    <td style={tdStyle}>
                      <KindChip label={run.target || run.agent || 'unknown'} />
                    </td>
                    <td style={tdStyle}>
                      <ChipList items={run.usedAgents ?? []} kind="agent" />
                    </td>
                    <td style={tdStyle}>
                      <ChipList items={run.usedSkills ?? []} kind="skill" />
                    </td>
                    <td style={tdStyle}>
                      <ChipList items={run.usedCommands ?? []} kind="command" />
                    </td>
                    <td style={tdStyle}>
                      <ChipList items={run.usedModels ?? []} kind="model" />
                    </td>
                    <td style={{ ...tdStyle, fontSize: '0.8rem', color: '#94a3b8' }}>
                      {run.runner ?? '—'}
                    </td>
                    <td style={tdStyle}>
                      <span style={badgeStyle(run.status)}>{run.status}</span>
                    </td>
                    <td style={tdStyle}>
                      <PassRateCell run={run} />
                    </td>
                    <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                      {run.total_input_tokens.toLocaleString()} / {run.total_output_tokens.toLocaleString()}
                    </td>
                    <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                      ${run.total_cost.toFixed(4)}
                    </td>
                    <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem' }}>
                      {formatDurationMs(run.total_duration)}
                    </td>
                    <td style={{ ...tdStyle, fontSize: '0.8rem', color: '#94a3b8' }}>
                      {run.git_branch ?? '—'}
                    </td>
                    <td style={{ ...tdStyle, color: '#94a3b8', fontSize: '0.8rem' }}>
                      {new Date(run.timestamp).toLocaleString()}
                    </td>
                    <td style={{ ...tdStyle, fontFamily: 'monospace', fontSize: '0.8rem', color: '#94a3b8' }}>
                      {run.git_commit ? run.git_commit.slice(0, 7) : '—'}
                    </td>
                    <td style={tdStyle}>
                      <RunLifecycleButtons
                        id={run.id}
                        archived={archived || !!run.archived}
                        onDone={() => setRefresh((n) => n + 1)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pageCount > 1 ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                marginTop: '1rem',
              }}
            >
              <div style={{ color: '#94a3b8', fontSize: '0.85rem' }}>
                Page {page} of {pageCount}
              </div>
              {renderPager()}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
