import { useEffect, useRef, useState } from "react";
import type { SiteId } from "@cafm/shared-schema";
import type { DemoData } from "./cafm-data";
import { hydrateCachedState } from "./cafm-cached-state";
import { CacheConflict, PortalCache } from "./portal-cache";
import { isReloading } from "./sync-control";
import type { PendingEdits } from "./portal-cache-legacy";

export function usePortalCache(site: SiteId) {
  const [cache] = useState(() => new PortalCache(site));
  const [warning, setWarning] = useState<string | null>(null);
  const unsafe = useRef(false);
  const recoveredDraft = useRef(false);
  const retry = useRef<(() => void) | null>(null);
  const sequence = useRef(0);
  const writable = useRef(false);

  useEffect(() => {
    function protectDraft(event: BeforeUnloadEvent) {
      if (unsafe.current && !isReloading(site)) {
        event.preventDefault();
        event.returnValue = true;
      }
    }
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [site]);

  async function restore() {
    const { record, parsed, warning } = await cache.load();
    setWarning(warning);
    try {
      const data = parsed ? hydrateCachedState(parsed, site) : null;
      writable.current = !warning;
      recoveredDraft.current = !!record?.pending;
      return { data, revision: record?.revision ?? null, pending: record?.pending ?? null };
    } catch (error) {
      console.warn("Local CAFM data could not be restored.", error);
      setWarning("The local copy was kept for recovery. Check server sync before closing this page.");
      return { data: null, revision: null, pending: null };
    }
  }

  async function persist(data: DemoData, revision: number | null, pending: PendingEdits | null) {
    const request = ++sequence.current;
    retry.current = null;
    unsafe.current = !!pending;
    if (!writable.current) {
      if (recoveredDraft.current && !pending && revision !== null) cache.retireAcknowledgedLegacy();
      return;
    }
    try {
      await cache.save({ snapshot: JSON.stringify(data), revision, pending }, !pending && revision !== null);
      if (request === sequence.current) {
        unsafe.current = false;
        setWarning(null);
      }
    } catch (error) {
      console.warn("Could not save this site's local copy.", error);
      if (request === sequence.current) {
        if (error instanceof CacheConflict) {
          setWarning(`${error.message} Keep this tab open until your edits sync to the server.`);
        } else {
          retry.current = () => { void persist(data, revision, pending); };
          setWarning("Browser storage could not be updated. Edits can still sync to the server. Keep this page open until they do.");
        }
      }
    }
  }

  return {
    restore, persist, warning,
    canResumeDraft: () => !recoveredDraft.current || cache.canResumeDraft(),
    retryFailedWrite: () => retry.current?.(),
    allowDiscard: () => { unsafe.current = false; retry.current = null; },
  };
}
