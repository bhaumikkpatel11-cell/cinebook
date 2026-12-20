import type { Pool } from '@cinebook/db';
import { requireRole, trustInternal } from '@cinebook/http';
import type { RedisClient } from '@cinebook/redis';
import { Router, type Request, type Response } from 'express';

function getIstTodayStart(): Date {
  const now = new Date();
  const istStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return new Date(`${istStr}T00:00:00+05:30`);
}

async function safeGetNumber(redis: RedisClient, key: string): Promise<number> {
  try {
    const raw = await redis.get(key);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function createPaymentAdminRouter(options: {
  pool: Pool;
  redis: RedisClient;
  internalToken: string;
}): Router {
  const { pool, redis, internalToken } = options;
  const router = Router();
  const adminAuth = [trustInternal(internalToken), requireRole('ADMIN')];

  router.get('/admin/stats', ...adminAuth, async (_req: Request, res: Response) => {
    const istStart = getIstTodayStart();

    const [aggRes, rule1, rule2, rule3, anomalies] = await Promise.all([
      pool.query<{
        revenue_paise: string;
        refunds_paise: string;
        succeeded: string;
        failed: string;
        refunded: string;
      }>(
        `SELECT
           COALESCE(SUM(amount_paise) FILTER (WHERE status = 'SUCCEEDED'), 0)::bigint::text AS revenue_paise,
           COALESCE(SUM(amount_paise) FILTER (WHERE status IN ('REFUNDED', 'REFUND_PENDING')), 0)::bigint::text AS refunds_paise,
           COUNT(*) FILTER (WHERE status = 'SUCCEEDED')::text AS succeeded,
           COUNT(*) FILTER (WHERE status = 'FAILED')::text AS failed,
           COUNT(*) FILTER (WHERE status = 'REFUNDED')::text AS refunded
         FROM payments
         WHERE updated_at >= $1`,
        [istStart],
      ),
      safeGetNumber(redis, 'metrics:payment:reconciled:1'),
      safeGetNumber(redis, 'metrics:payment:reconciled:2'),
      safeGetNumber(redis, 'metrics:payment:reconciled:3'),
      safeGetNumber(redis, 'metrics:payment:anomalies'),
    ]);

    const row = aggRes.rows[0];
    res.status(200).json({
      revenueTodayPaise: Number(row?.revenue_paise ?? 0),
      refundsTodayPaise: Number(row?.refunds_paise ?? 0),
      paymentsToday: {
        succeeded: Number(row?.succeeded ?? 0),
        failed: Number(row?.failed ?? 0),
        refunded: Number(row?.refunded ?? 0),
      },
      reconciled: { rule1, rule2, rule3 },
      anomalies,
    });
  });

  return router;
}
