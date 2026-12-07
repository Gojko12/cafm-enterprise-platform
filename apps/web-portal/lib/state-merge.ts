import { isListField, unionListField } from "./wr-patches";

type Rec = Record<string, unknown>;

export const recordStamp = (record: Rec): number =>
  Math.max(Date.parse(String(record.updatedAt ?? "")) || 0, Date.parse(String(record.UpdatedAt ?? "")) || 0);

function mergeList(local: unknown, remote: unknown, key: string): Rec[] | undefined {
  if (!Array.isArray(local) && !Array.isArray(remote)) return undefined;
  const merged = new Map<string, Rec>();
  for (const item of (Array.isArray(remote) ? remote : []) as Rec[]) merged.set(String(item[key]), item);
  for (const item of (Array.isArray(local) ? local : []) as Rec[]) {
    const other = merged.get(String(item[key]));
    if (!other || recordStamp(item) >= recordStamp(other)) merged.set(String(item[key]), item);
  }
  return [...merged.values()];
}

// V132 (Section 181) photo safety, widened by V134.1 (Section 183 hotfix): a dirty
// local WR must never silently drop server-side changes the local copy does not know
// about. The local record overlays the server one, and EVERY list field (Attachments,
// Activity, ChecklistResults, QA entries...) is UNIONED by stable id - Attachments keep
// the server-wins rule on id conflicts (unionListField). Live loss on 06-12: a pushed
// photo was wiped from the server WR by the other client's merged push.
function mergeWrServerListsUnion(local: Rec, server: Rec | undefined): Rec {
  if (!server) return local;
  const merged: Rec = { ...server, ...local };
  for (const [field, value] of Object.entries(local)) {
    if (isListField(field)) merged[field] = unionListField(field, server[field], value);
  }
  return merged;
}

function mergeWorkRequests(local: unknown, remote: unknown, dirtyWrIds?: ReadonlySet<string>): Rec[] | undefined {
  if (!Array.isArray(local) && !Array.isArray(remote)) return undefined;
  const merged = new Map<string, Rec>();
  for (const item of (Array.isArray(remote) ? remote : []) as Rec[]) merged.set(String(item.WR_ID), item);
  for (const item of (Array.isArray(local) ? local : []) as Rec[]) {
    const id = String(item.WR_ID);
    const server = merged.get(id);
    // A locally created WR that the server does not have yet (e.g. a Fast Job from the BIM or
    // floor-plan viewer) is ALWAYS preserved, and dirty local edits are kept until the
    // POST /api/cafm-state succeeds and clears their dirty IDs.
    if (!server || dirtyWrIds?.has(id) && recordStamp(item) >= recordStamp(server)) merged.set(id, server ? mergeWrServerListsUnion(item, server) : item);
  }
  return [...merged.values()];
}

// Per-record newest-wins merge so a stale tab or device never reverts newer server work.
export function mergeRemoteState<T extends object>(local: T, remote: unknown, dirtyWrIds?: ReadonlySet<string>): T {
  if (!remote || typeof remote !== "object") return local;
  const source = local as Rec;
  const server = remote as Rec;
  const next: Rec = { ...source };
  const workRequests = mergeWorkRequests(source.workRequests, server.workRequests, dirtyWrIds);
  if (workRequests) next.workRequests = workRequests;
  for (const [field, key] of [["auditFindings", "id"], ["auditInspections", "id"], ["suppressedPmOccurrences", "id"], ["blueprintAuditLog", "id"], ["pmCoordination", "id"], ["stakeholderTeams", "id"], ["coordinationRequirements", "id"], ["onboardingRequests", "id"]] as const) {
    const merged = mergeList(source[field], server[field], key);
    if (merged) next[field] = merged;
  }
  return next as T;
}

// V134.1 (Section 183 hotfix): V134 merge semantics - this NEVER throws on concurrent
// changes (the old baseline throws at the former lines 73/85 wedged the 409 rebase into
// the stuck banner on 07-12 11:50Z). Dirty non-WR fields overlay the server copy; a
// dirty WR keeps the local edit with ALL list fields unioned server-side (Attachments
// keep server-wins); the dirty WR is re-pushed as field patches and the server's
// receive-time LWW is the final arbiter. The stuck banner is reserved for genuine
// 400/401/403/422 rejections.
export function mergeUserEdits<T extends { workRequests: { WR_ID: string }[] }>(
  local: T, remote: T, dirtyIds: ReadonlySet<string>, dirtyFields: ReadonlySet<string>,
): T {
  const next = { ...remote };
  for (const field of dirtyFields) {
    if (field === "workRequests") continue;
    next[field as keyof T] = local[field as keyof T];
  }
  const localById = new Map(local.workRequests.map((wr) => [wr.WR_ID, wr]));
  const serverById = new Map(remote.workRequests.map((wr) => [wr.WR_ID, wr]));
  for (const id of dirtyIds) {
    const edited = localById.get(id);
    const server = serverById.get(id);
    if (edited) serverById.set(id, mergeWrServerListsUnion(edited as unknown as Rec, server as Rec | undefined) as typeof edited);
    else serverById.delete(id);
  }
  next.workRequests = [...serverById.values()];
  return next;
}

export function stampChangedWorkRequests<T extends { WR_ID: string }>(previous: T[], next: T[]): T[] {
  const before = new Map(previous.map((wr) => [wr.WR_ID, wr]));
  const now = new Date().toISOString();
  let changed = false;
  const result = next.map((wr) => {
    const old = before.get(wr.WR_ID);
    if (old === wr) return wr;
    if (old && JSON.stringify(old) === JSON.stringify(wr)) return wr;
    changed = true;
    return { ...wr, updatedAt: now, UpdatedAt: now };
  });
  return changed ? result : next;
}
