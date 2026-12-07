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

// V132 (Section 181): photo safety. A dirty local WR must never silently drop
// server-side changes the local copy does not know about - specifically
// wr.Attachments (live loss on 06-12: a pushed photo was wiped from the server WR
// by the other client's merged push). Locked decision: UNION the attachment
// lists with the server-side attachment winning on id conflicts; every other
// field of the dirty local WR keeps winning exactly as before.
function mergeAttachmentsServerWins(local: Rec, server: Rec | undefined): Rec {
  const localAtt = Array.isArray(local.Attachments) ? local.Attachments : [];
  const serverAtt = server && Array.isArray(server.Attachments) ? server.Attachments : [];
  if (!server || serverAtt.length === 0) return local;
  if (localAtt.length === 0) return { ...local, Attachments: serverAtt };
  const attId = (a: unknown) => String((a as Rec)?.id ?? JSON.stringify(a));
  const serverIds = new Set(serverAtt.map(attId));
  const kept = localAtt.filter((a) => !serverIds.has(attId(a)));
  return { ...local, Attachments: [...serverAtt, ...kept] };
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
    if (!server || dirtyWrIds?.has(id) && recordStamp(item) >= recordStamp(server)) merged.set(id, server ? mergeAttachmentsServerWins(item, server) : item);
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

export function mergeUserEdits<T extends { workRequests: { WR_ID: string }[] }>(
  local: T, remote: T, dirtyIds: ReadonlySet<string>, dirtyFields: ReadonlySet<string>, baseline?: T,
): T {
  const next = { ...remote };
  for (const field of dirtyFields) {
    if (field === "workRequests") continue;
    const key = field as keyof T;
    if (baseline && JSON.stringify(baseline[key]) !== JSON.stringify(remote[key]) &&
        JSON.stringify(local[key]) !== JSON.stringify(remote[key])) {
      throw new Error(`Concurrent changes to ${field} require conflict resolution; local edits are retained.`);
    }
    next[key] = local[key];
  }
  const localById = new Map(local.workRequests.map((wr) => [wr.WR_ID, wr]));
  const baseById = new Map(baseline?.workRequests.map((wr) => [wr.WR_ID, wr]) ?? []);
  const serverById = new Map(remote.workRequests.map((wr) => [wr.WR_ID, wr]));
  for (const id of dirtyIds) {
    const edited = localById.get(id);
    const server = serverById.get(id);
    if (baseline && JSON.stringify(baseById.get(id)) !== JSON.stringify(server) &&
        JSON.stringify(edited) !== JSON.stringify(server)) {
      throw new Error(`Work request ${id} changed elsewhere; local edits are retained for conflict resolution.`);
    }
    // V132 (Section 181): keep the local edit but union Attachments server-wins, so a
    // photo pushed by another client is never silently dropped by this merge.
    if (edited) serverById.set(id, mergeAttachmentsServerWins(edited as unknown as Rec, server as Rec | undefined) as typeof edited);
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
