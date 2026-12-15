import { z } from 'zod';
const count = z.number().int().min(0).max(1000000);
const minutes = z.number().finite().min(0).max(10000000);
export const pilotRunSchema = z
  .object({
    idempotencyKey: z.uuid().transform((value) => value.toLowerCase()),
    name: z.string().trim().min(1).max(160),
    context: z.enum(['synthetic', 'restaurant']),
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    observed: z
      .object({
        cases: count,
        minutes,
        queries: count,
        autoResolvedQueries: count,
        orders: count,
        autoEnteredOrders: count,
        casesWithErrors: count,
      })
      .strict(),
    baseline: z.object({ cases: count, minutes }).strict().nullable(),
    comparable: z.boolean(),
    easeScores: z.array(z.number().int().min(1).max(5)).max(1000),
    cost: z
      .object({
        currency: z.literal('CLP'),
        amount: z.number().finite().min(0).max(1000000000),
        kind: z.enum(['observed', 'estimated']),
        reference: z.string().trim().min(1).max(300),
      })
      .strict()
      .nullable(),
    notes: z.string().trim().max(1000).default(''),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (Date.parse(value.from) >= Date.parse(value.to))
      ctx.addIssue({ code: 'custom', message: 'La ventana debe tener inicio anterior a fin.' });
    if (
      value.observed.autoResolvedQueries > value.observed.queries ||
      value.observed.autoEnteredOrders > value.observed.orders ||
      value.observed.casesWithErrors > value.observed.cases
    )
      ctx.addIssue({ code: 'custom', message: 'Los numeradores no pueden superar sus muestras.' });
    if (
      value.comparable &&
      (!value.baseline || value.baseline.cases < 1 || value.observed.cases < 1)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Para comparar tiempo se requieren dos muestras positivas.',
      });
  });
export type PilotRun = z.infer<typeof pilotRunSchema>;
