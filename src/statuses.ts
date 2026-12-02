import { statuses } from './lookups.js';
import type { BaselineStatus } from './types.js';

export function baselineStatusOf(featureId: string): BaselineStatus | null {
  return statuses.get(featureId)?.[0] ?? null;
}

export function yearOf(featureId: string): number | null {
  return statuses.get(featureId)?.[1] ?? null;
}
