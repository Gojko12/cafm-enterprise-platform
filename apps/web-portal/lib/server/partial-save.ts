// V132 (Section 181): per-collection save split. The route diffs the stored state
// against the next state (computeSyncLogEntry already produces changedKinds) and sends
// ONLY the changed kinds to /rpc/cafm_save_state_partial, so the RPC request body stays
// small (an 11 KB phone delta no longer drags a ~3 MB p_blocks through the gateway -
// the live 26-37 s pushes, 504s and the 520 were all on that big body).
//
// Deploy safety in BOTH directions: cafm_save_state_partial only exists after Gregor
// pastes scripts/supabase-v132-partial-save.sql. On the legacy database PostgREST answers
// the unknown argument with 404/PGRST202, and we fall back to the classic full-state
// /rpc/cafm_save_state call, whose contract is unchanged. Once the script is pasted, the
// partial RPC merges stored kinds with the incoming ones INSIDE one transaction
// (advisory lock -> revision check -> sync_log row -> delegated cafm_save_state, whose
// V57.1 per-kind skip-unchanged guards then avoid rewriting untouched collections).
// The per-site revision guard, mutation-id dedup (mobileMutationIds rides as a changed
// kind) and atomicity are therefore all preserved.
import { SAVE_RPC_TIMEOUT_MS, supabaseRequestWithRetry, type SupabaseBackend } from "./database";

export interface SaveLogEntry {
  revision: number;
  changedKinds: string[];
  changedWrIds: string[];
  deletedWrIds: string[];
}

function isMissingFunction404(error: unknown): boolean {
  return error instanceof Error && "status" in error && (error as { status?: unknown }).status === 404;
}

export async function saveSitePartial(
  storage: SupabaseBackend,
  site: string,
  expectedRevision: number,
  newRevision: number,
  state: Record<string, unknown>,
  logEntry: SaveLogEntry,
  // V133 (Section 182): attribution for the sync-log row - actor identity and
  // source (web|mobile|script). Sent as p_actor/p_source; on a pre-V133 database
  // (9-arg RPC not pasted yet) the call 404s and the legacy full-save fallback
  // below runs instead, so deploy order is safe in both directions.
  actor = "unknown",
  source = "unknown",
): Promise<unknown> {
  // workRequests is the huge kind (~2 MB): on incremental saves send only the changed /
  // added WR records as p_wr_rows and the removed ids as p_wr_deleted instead of the whole
  // array (the RPC upserts them row-by-row). On a first save (expectedRevision 0) there is
  // no stored array to diff against, so the full kind goes into p_blocks as before.
  const wrChanged = logEntry.changedWrIds.length > 0 || logEntry.deletedWrIds.length > 0;
  const wrSplit = wrChanged && expectedRevision > 0;
  const changedKinds = wrSplit ? logEntry.changedKinds.filter((kind) => kind !== "workRequests") : logEntry.changedKinds;
  const blocks = Object.fromEntries(changedKinds.map((kind) => [kind, state[kind]]));
  const wrRows = wrSplit
    ? (state.workRequests as Record<string, unknown>[]).filter((wr) => logEntry.changedWrIds.includes(String(wr.WR_ID)))
    : null;
  try {
    // V136 (Section 185): only the save RPC gets the tighter CAFM_SAVE_RPC_TIMEOUT_MS budget.
    return await supabaseRequestWithRetry(storage, "/rpc/cafm_save_state_partial", {
      method: "POST",
      signal: AbortSignal.timeout(SAVE_RPC_TIMEOUT_MS),
      body: JSON.stringify({
        p_site_id: site,
        p_expected_revision: expectedRevision,
        p_new_revision: newRevision,
        p_blocks: blocks,
        p_sync_log: logEntry,
        p_wr_rows: wrRows,
        p_wr_deleted: wrSplit ? logEntry.deletedWrIds : null,
        p_actor: actor,
        p_source: source,
      }),
    });
  } catch (error) {
    if (!isMissingFunction404(error)) throw error;
    // Legacy database (partial RPC not pasted yet): full-state save, byte-identical
    // contract, same tightened save-RPC budget (V136, Section 185).
    return supabaseRequestWithRetry(storage, "/rpc/cafm_save_state", {
      method: "POST",
      signal: AbortSignal.timeout(SAVE_RPC_TIMEOUT_MS),
      body: JSON.stringify({
        p_site_id: site,
        p_expected_revision: expectedRevision,
        p_new_revision: newRevision,
        p_blocks: state,
      }),
    });
  }
}
