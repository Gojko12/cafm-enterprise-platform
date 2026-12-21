// Loaded only by portal-cache.browser.mjs in an isolated browser context.
import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { PortalCacheStatus } from "@/components/common/PortalCacheStatus";
import { SiteContext } from "@/lib/contexts/SiteContext";
import { CafmStoreProvider, seedSiteData, useCafmStore } from "@/lib/cafm-store";
import { applyDeltaPatches } from "@/lib/wr-patches";

const api = { posts: [] };
const root = createRoot(document.querySelector("main"));
let site, wrId, store;

// Keep the real request parser, delta builder, conflict handling and provider.
// Inject only a transport with a synthetic server and deterministic failures.
window.fetch = async (url, init) => {
  if (!url.startsWith("/api/cafm-state") || init.headers["X-CAFM-Site-Id"] !== site) {
    throw new Error("Unexpected request");
  }
  if (!api.online) throw new TypeError("Test network is offline");
  if (init.method === "POST") {
    const body = JSON.parse(init.body);
    api.posts.push({ actor: init.headers["X-CAFM-Actor-Id"], ...body });
    if (api.hold) {
      api.hold = false;
      await new Promise((resolve) => { api.release = resolve; });
    }
    if (api.reject) return Response.json({ error: "Rejected by test server" }, { status: 422 });
    if (api.conflict) {
      api.conflict = false;
      api.state.mobileMutationIds = ["concurrent-edit"];
      api.revision++;
    }
    if (body.revision !== api.revision) {
      return Response.json({ error: "State changed", revision: api.revision }, { status: 409 });
    }
    api.state = body.state ?? applyDeltaPatches(api.state, body.delta, Date.now());
    api.revision++;
  }
  const unchanged = init.headers["X-CAFM-Revision"] === String(api.revision);
  if (!unchanged && api.delta && url.includes("?since=")) {
    api.deltaReads = (api.deltaReads ?? 0) + 1;
    return Response.json({
      revision: api.revision, state: null,
      delta: {
        complete: api.delta === "complete", since: Number(init.headers["X-CAFM-Revision"]),
        changedKinds: ["workRequests"], changedWrIds: [wrId], deletedWrIds: [], collections: {},
        workRequests: api.state.workRequests.filter((wr) => wr.WR_ID === wrId),
      },
    });
  }
  return Response.json({
    revision: api.revision, unchanged, state: unchanged ? null : api.state,
    syncControl: { mode: api.epoch ? "reload" : "normal", reloadEpoch: api.epoch, message: "test maintenance" },
  });
};

function Probe() {
  const current = useCafmStore();
  useLayoutEffect(() => { store = current; });
  return <>
    <div id="ready">{description(current.data)}</div>
    <PortalCacheStatus scope="*" />
  </>;
}

function description(data) {
  return data.workRequests.find((wr) => wr.WR_ID === wrId)?.Description;
}

function withDescription(data, Description) {
  return {
    ...data,
    workRequests: data.workRequests.map((wr) => wr.WR_ID === wrId ? { ...wr, Description } : wr),
  };
}

function start({
  online = true, legacy = false, large = false, epoch = 0, location = "01-ESTEC",
  revision = 8, serverText = "initial",
} = {}) {
  site = location;
  api.revision = revision;
  api.epoch = epoch;
  api.online = online;
  api.state = seedSiteData(site);
  wrId = api.state.workRequests.find((wr) => wr.WR_Type === "FJ").WR_ID;
  api.state = withDescription(api.state, serverText);
  if (large) api.state.mobileMutationIds = ["x".repeat(6 * 1024 * 1024)];
  if (legacy) {
    const draft = withDescription(api.state, "migrated draft");
    // Keep the V156 fixture comfortably below the localStorage quota.
    draft.workRequests = draft.workRequests.filter((wr) => wr.WR_ID === wrId);
    localStorage.setItem(`cafm-demo-data-v24:${site}`, JSON.stringify(draft));
    localStorage.setItem(`cafm-demo-base-v2:${site}`, JSON.stringify({ revision: 7 }));
    localStorage.setItem(`cafm-demo-pending-v1:${site}`, JSON.stringify({
      revision: 7, userEdits: true, actorId: "previous-user", dirtyWrIds: [wrId], dirtyFields: ["workRequests"],
    }));
  }
  flushSync(() => root.render(
    <SiteContext.Provider value={{ activeSiteId: site, activePerson: "test-user" }}>
      <CafmStoreProvider><Probe /></CafmStoreProvider>
    </SiteContext.Provider>,
  ));
}

// Read committed data through a separate connection, independently of the app.
async function cache() {
  const database = await new Promise((resolve, reject) => {
    const open = indexedDB.open("cafm-portal");
    open.onupgradeneeded = () => open.transaction.abort();
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    const row = await new Promise((resolve, reject) => {
      const read = database.transaction("sites").objectStore("sites").get(site);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    if (!row) return null;
    const state = JSON.parse(row.snapshot);
    return {
      revision: row.revision, pending: row.pending, description: description(state),
      size: new TextEncoder().encode(row.snapshot).byteLength,
      site: state.sites[0], concurrent: state.mobileMutationIds?.includes("concurrent-edit"),
    };
  } finally { database.close(); }
}

window.fixture = {
  api, start, cache,
  get wrId() { return wrId; },
  edit(text) { flushSync(() => store.setData((current) => withDescription(current, text))); },
  commit(text) { return store.commitSnapshot(store.data, withDescription(store.data, text), { optimistic: true }); },
  serverUpdate(revision, text) {
    api.revision = revision;
    api.state = withDescription(api.state, text);
  },
  reconnect() { api.online = true; window.dispatchEvent(new Event("focus")); },
  serverChange(description, delta) {
    api.state = withDescription(api.state, description);
    api.revision++;
    api.delta = delta;
    window.dispatchEvent(new Event("focus"));
  },
  discard() { store.reloadFromServer(); },
};
