import { z } from 'zod';

export const entryLimit = z.preprocess(
  (value) => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value,
  z.number().int().positive().safe(),
);
