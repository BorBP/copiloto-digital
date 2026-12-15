import type { Pool } from 'pg';
import type { PilotRun } from '@copiloto/contracts';
import type { Actor } from './auth.js';
import { fingerprint, transaction } from './database.js';
import { ApiError, notFound } from './errors.js';
import { getMetrics } from './measurements.js';

export function pilotIndicators(input: PilotRun) {
  const ratio = (numerator: number, denominator: number) =>
    denominator === 0 ? null : (100 * numerator) / denominator;
  const baselinePerCase =
    input.comparable && input.baseline && input.baseline.cases > 0
      ? input.baseline.minutes / input.baseline.cases
      : null;
  const systemPerCase =
    input.observed.cases > 0 ? input.observed.minutes / input.observed.cases : null;
  return {
    context: input.context,
    reportingSource: 'staff_observation',
    independentlyVerified: false,
    autoResolvedQueries: {
      numerator: input.observed.autoResolvedQueries,
      denominator: input.observed.queries,
      percent: ratio(input.observed.autoResolvedQueries, input.observed.queries),
    },
    autoEnteredOrders: {
      numerator: input.observed.autoEnteredOrders,
      denominator: input.observed.orders,
      percent: ratio(input.observed.autoEnteredOrders, input.observed.orders),
    },
    casesWithErrors: {
      numerator: input.observed.casesWithErrors,
      denominator: input.observed.cases,
      percent: ratio(input.observed.casesWithErrors, input.observed.cases),
    },
    time: {
      comparable: input.comparable,
      baselineMinutesPerCase: baselinePerCase,
      systemMinutesPerCase: systemPerCase,
      savedMinutesPerCase:
        baselinePerCase !== null && systemPerCase !== null ? baselinePerCase - systemPerCase : null,
      savedPercent:
        baselinePerCase !== null && baselinePerCase > 0 && systemPerCase !== null
          ? (100 * (baselinePerCase - systemPerCase)) / baselinePerCase
          : null,
    },
    ease: {
      responses: input.easeScores.length,
      mean: input.easeScores.length
        ? input.easeScores.reduce((sum, score) => sum + score, 0) / input.easeScores.length
        : null,
      scale: '1-5',
    },
    cost: input.cost,
    note: 'La muestra y comparabilidad son declaradas por el personal. No sumar muestras superpuestas ni proyectar costo mensual/ROI automáticamente. Respuesta útil se conserva en el snapshot de API con cobertura y no medidos.',
  };
}

interface PilotRunRow {
  id: string;
  name: string;
  context: PilotRun['context'];
  actor_id: string;
  period_from: Date;
  period_to: Date;
  created_at: Date;
  observation: PilotRun;
  metrics_snapshot: unknown;
  request_hash: string;
}

function dto(row: PilotRunRow) {
  return {
    id: row.id,
    name: row.name,
    context: row.context,
    actorId: row.actor_id,
    period: {
      from: row.period_from.toISOString(),
      to: row.period_to.toISOString(),
      endExclusive: true,
    },
    createdAt: row.created_at.toISOString(),
    observation: row.observation,
    indicators: pilotIndicators(row.observation),
    metricsSnapshot: row.metrics_snapshot,
  };
}

export async function createPilotRun(pool: Pool, actor: Actor, input: PilotRun) {
  const hash = fingerprint(input);
  const replay = (row: PilotRunRow) => {
    if (row.request_hash !== hash)
      throw new ApiError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'La muestra ya fue registrada con otros datos.',
      );
    return { data: dto(row), replayed: true };
  };
  // Persisted evidence can be replayed without recomputing a growing history.
  // A second check under the lock below protects simultaneous first attempts.
  const existing = await pool.query(
    'SELECT * FROM pilot_runs WHERE actor_id=$1 AND idempotency_key=$2',
    [actor.id, input.idempotencyKey],
  );
  if (existing.rowCount) return replay(existing.rows[0]);
  // Snapshot is an independent repeatable-read sample taken at registration,
  // not a claim that operator observations were machine-verified.
  const metrics = await getMetrics(pool, {
    from: input.from,
    to: input.to,
    scope: input.context === 'synthetic' ? 'all' : 'operational',
  });
  return transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
      actor.id,
      input.idempotencyKey,
    ]);
    const prior = await client.query(
      'SELECT * FROM pilot_runs WHERE actor_id=$1 AND idempotency_key=$2',
      [actor.id, input.idempotencyKey],
    );
    if (prior.rowCount) return replay(prior.rows[0]);
    const row = (
      await client.query(
        `INSERT INTO pilot_runs(actor_id,idempotency_key,request_hash,name,context,period_from,period_to,observation,metrics_snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) RETURNING *`,
        [
          actor.id,
          input.idempotencyKey,
          hash,
          input.name,
          input.context,
          input.from,
          input.to,
          JSON.stringify(input),
          JSON.stringify(metrics),
        ],
      )
    ).rows[0];
    return { data: dto(row), replayed: false };
  });
}
export async function listPilotRuns(pool: Pool, limit: number, offset: number) {
  return (
    await pool.query('SELECT * FROM pilot_runs ORDER BY created_at DESC,id LIMIT $1 OFFSET $2', [
      limit,
      offset,
    ])
  ).rows.map(dto);
}
export async function readPilotRun(pool: Pool, id: string) {
  const row = (await pool.query('SELECT * FROM pilot_runs WHERE id=$1', [id])).rows[0];
  if (!row) notFound('Muestra de piloto');
  return dto(row);
}
