import type { BaseWorkRequest } from "@cafm/shared-schema";

// V140 (Section 189): the 78 -> 90 team-leader approval step now exists, so 100% is
// reachable only from 90%.
export function canApproveWorkRequestAt90(wr: BaseWorkRequest): boolean {
  return wr.Percentage === 78;
}

export function ninetyPercentTransitionError(wr: BaseWorkRequest): string | null {
  return canApproveWorkRequestAt90(wr)
    ? null
    : `${wr.WR_ID}: Team Leader Approved (90%) is only available at Technically Completed (78%).`;
}

export function canCloseWorkRequestAt100(wr: BaseWorkRequest): boolean {
  return wr.Percentage === 90;
}

export function hundredPercentTransitionError(wr: BaseWorkRequest): string | null {
  return canCloseWorkRequestAt100(wr)
    ? null
    : `${wr.WR_ID}: Complete (100%) is only available after Team Leader Approved (90%).`;
}

export function assertCanCloseWorkRequestAt100(wr: BaseWorkRequest): void {
  const error = hundredPercentTransitionError(wr);
  if (error) throw new Error(error);
}
