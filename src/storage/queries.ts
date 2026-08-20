import type BetterSqlite3 from 'better-sqlite3';

/** A single data point in a time-series trend. */
export interface TrendPoint {
  date: string;
  passRate: number;
  avgDuration: number;
  avgCost: number;
  runCount: number;
}

/** Aggregated summary for a single agent. */
export interface AgentSummary {
  agent: string;
  totalRuns: number;
  passCount: number;
  failCount: number;
  errorCount: number;
  passRate: number;
  avgDuration: number;
  avgCost: number;
  totalTokensInput: number;
  totalTokensOutput: number;
}

/**
 * Get daily trend data, optionally filtered by agent.
 * Returns one TrendPoint per day ordered chronologically.
 */
export function getTrends(db: BetterSqlite3.Database, agent?: string): TrendPoint[] {
  const where = agent ? 'WHERE agent = @agent' : '';
  const params: Record<string, unknown> = agent ? { agent } : {};

  const sql = `
    SELECT
      DATE(timestamp) AS date,
      ROUND(SUM(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) / COUNT(*) * 100, 2) AS passRate,
      ROUND(AVG(total_duration), 2) AS avgDuration,
      ROUND(AVG(total_cost), 6) AS avgCost,
      COUNT(*) AS runCount
    FROM runs
    ${where}
    GROUP BY DATE(timestamp)
    ORDER BY date ASC
  `;

  return db.prepare(sql).all(params) as TrendPoint[];
}

/**
 * Get aggregated summaries grouped by agent.
 * Returns one AgentSummary per distinct agent, ordered by total runs descending.
 */
export function getAgentSummaries(db: BetterSqlite3.Database): AgentSummary[] {
  const sql = `
    SELECT
      agent,
      COUNT(*) AS totalRuns,
      SUM(CASE WHEN status = 'pass' THEN 1 ELSE 0 END) AS passCount,
      SUM(CASE WHEN status = 'fail' THEN 1 ELSE 0 END) AS failCount,
      SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errorCount,
      ROUND(SUM(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) / COUNT(*) * 100, 2) AS passRate,
      ROUND(AVG(total_duration), 2) AS avgDuration,
      ROUND(AVG(total_cost), 6) AS avgCost,
      SUM(total_input_tokens) AS totalTokensInput,
      SUM(total_output_tokens) AS totalTokensOutput
    FROM runs
    GROUP BY agent
    ORDER BY totalRuns DESC
  `;

  return db.prepare(sql).all() as AgentSummary[];
}
