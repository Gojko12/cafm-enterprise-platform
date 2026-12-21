// npm run test:cache:browser from apps/web-portal. Use an installed Chrome,
// Edge or Chromium executable (BROWSER_PATH overrides automatic discovery).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

let browser, bundle;
before(async () => {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
    entryPoints: ["tests/portal-cache-fixture.jsx"], tsconfig: "tsconfig.json",
    bundle: true, write: false, jsx: "automatic",
    define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
  });
  bundle = outputFiles[0].text;
  browser = process.env.BROWSER_PATH
    ? await chromium.launch({ executablePath: process.env.BROWSER_PATH })
    : await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch({ channel: "msedge" }));
});
after(async () => browser?.close());

async function openPage(t, sharedContext) {
  const context = sharedContext ?? await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(async () => {
    if (!sharedContext) await context.close();
    else if (!page.isClosed()) await page.close();
    assert.deepEqual(errors, [], "Errors in browser page");
  });
  // Every request stays in the test, even when the browser reloads the document.
  const origin = "http://127.0.0.1/";
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === origin) return route.fulfill({ contentType: "text/html", body: '<main></main><script src="/test.js"></script>' });
    if (url === origin + "test.js") return route.fulfill({ contentType: "application/javascript", body: bundle });
    return route.abort();
  });
  await page.goto(origin);
  return page;
}

async function mount(page, options = {}) {
  await page.evaluate((opts) => window.fixture.start(opts), options);
  await page.locator("#ready").waitFor();
}

async function cached(page, revision, description, pending = false) {
  const expected = { revision, description, pending };
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const row = await page.evaluate(() => window.fixture.cache());
    if (row?.revision === revision && row.description === description && !!row.pending === pending) return row;
    await delay(80);
  }
  const actual = await page.evaluate(async () => ({
    cache: await window.fixture.cache(), current: document.querySelector("#ready")?.textContent,
    revision: window.fixture.api.revision, notices: document.body.innerText,
  }));
  assert.fail(`Expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
}

test("V156 draft survives migration and offline reload, then syncs one patch under its original actor", async (t) => {
  const page = await openPage(t);
  await mount(page, { online: false, legacy: true });
  const row = await cached(page, 7, "migrated draft", true);
  const wrId = await page.evaluate(() => window.fixture.wrId);
  assert.equal(row.pending.actorId, "previous-user");
  assert.deepEqual(row.pending.dirtyWrIds, [wrId]);
  assert.deepEqual(row.pending.dirtyFields, ["workRequests"]);
  await page.waitForFunction(() => !Object.keys(localStorage).some((key) => key.startsWith("cafm-demo-")));
  await page.reload();
  await mount(page, { online: false });
  assert.equal(await page.locator("#ready").textContent(), "migrated draft");
  await page.evaluate(() => window.fixture.reconnect());
  const saved = await cached(page, 9, "migrated draft");
  assert.equal(saved.pending, null);
  const posts = await page.evaluate(() => window.fixture.api.posts);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].actor, "previous-user");
  assert.equal(posts[0].revision, 8);
  assert.deepEqual(posts[0].delta.wrPatches.map((patch) => patch.wrId), [wrId]);
  assert.equal(posts[0].delta.wrPatches[0].set.Description.value, "migrated draft");
});

test("a snapshot over 5 MiB and the last of several rapid edits survive an offline restart", async (t) => {
  const page = await openPage(t);
  await mount(page, { large: true, location: "02-ESOC" });
  assert.ok((await cached(page, 8, "initial")).size > 5 * 1024 * 1024);
  await page.evaluate(() => {
    window.fixture.api.online = false;
    for (const edit of ["first", "second", "Žoga ⚙"]) window.fixture.edit(edit);
  });
  const row = await cached(page, 8, "Žoga ⚙", true);
  assert.equal(row.pending.actorId, "test-user");
  assert.equal(row.site, "02-ESOC");
  assert.equal(await page.evaluate(() => localStorage.getItem("cafm-demo-data-v24:02-ESOC")), null);
  await page.reload();
  await mount(page, { online: false, location: "02-ESOC" });
  assert.equal(await page.locator("#ready").textContent(), "Žoga ⚙");
  assert.ok((await cached(page, 8, "Žoga ⚙", true)).size > 5 * 1024 * 1024);
});

test("Inspect cache reports UTF-8 size, site, revision, draft state and largest fields", async (t) => {
  const page = await openPage(t);
  await mount(page, { large: true });
  await cached(page, 8, "initial");
  await page.evaluate(() => {
    window.fixture.api.online = false;
    window.fixture.edit("working draft");
  });
  const draft = await cached(page, 8, "working draft", true);
  await page.getByRole("button", { name: "Inspect cache" }).click();
  const status = page.getByRole("status");
  await status.waitFor();
  const size = `${(draft.size / 1024 ** 2).toFixed(2)} MiB`;
  assert.equal(await status.textContent(), `Total cached JSON · ${size}`);
  const summary = page.locator("summary").filter({ hasText: "01-ESTEC" });
  assert.ok((await summary.textContent()).includes(size));
  assert.match(await summary.textContent(), /Revision 8.*Draft pending/);
  await summary.click();
  await page.getByRole("heading", { name: "Largest JSON fields" }).waitFor();
  assert.equal(await page.locator("dt").first().textContent(), "mobileMutationIds");
  assert.equal(await page.locator("dd").first().textContent(), "6.00 MiB");
  await page.evaluate(() => window.fixture.reconnect());
  await cached(page, 9, "working draft");
  await page.getByRole("button", { name: "Refresh" }).click();
  await summary.filter({ hasText: /Revision 9.*No pending draft/ }).waitFor();
});

test("full and incomplete delta polls cache the correct snapshot with its matching revision", async (t) => {
  const page = await openPage(t);
  await mount(page);
  await cached(page, 8, "initial");
  await page.evaluate(() => window.fixture.serverChange("delta edit", "complete"));
  await cached(page, 9, "delta edit");
  await page.evaluate(() => window.fixture.serverChange("fallback full read", "incomplete"));
  await cached(page, 10, "fallback full read");
  assert.equal(await page.evaluate(() => window.fixture.api.deltaReads), 2);
  assert.equal(await page.evaluate(() => window.fixture.api.posts.length), 0);
  await page.reload();
  await mount(page, { online: false });
  assert.equal(await page.locator("#ready").textContent(), "fallback full read");
});

test("a delayed acknowledgement retains edits made during the POST", async (t) => {
  const page = await openPage(t);
  await mount(page);
  await cached(page, 8, "initial");
  await page.evaluate(() => {
    window.fixture.api.hold = true;
    window.fixture.edit("before POST");
  });
  await page.waitForFunction(() => !!window.fixture.api.release);
  await page.evaluate(() => window.fixture.edit("during POST"));
  await cached(page, 8, "during POST", true);
  await page.evaluate(() => {
    window.fixture.api.online = false;
    window.fixture.api.release();
  });
  const row = await cached(page, 9, "during POST", true);
  assert.equal(row.pending.revision, 9);
  assert.deepEqual(row.pending.dirtyWrIds, [await page.evaluate(() => window.fixture.wrId)]);
  await page.evaluate(() => window.fixture.reconnect());
  await cached(page, 10, "during POST");
});

test("switching sites and confirming a manual reload discards only the selected site", async (t) => {
  const page = await openPage(t);
  await mount(page);
  await cached(page, 8, "initial");
  await page.evaluate(() => {
    window.fixture.api.online = false;
    window.fixture.edit("ESTEC offline");
    window.fixture.start({ location: "02-ESOC" });
  });
  await page.locator("#ready").waitFor();
  await cached(page, 8, "initial");
  await page.evaluate(() => {
    window.fixture.api.online = false;
    window.fixture.edit("ESOC offline");
  });
  await cached(page, 8, "ESOC offline", true);
  page.once("dialog", (dialog) => dialog.accept());
  const reload = page.waitForEvent("load");
  await page.evaluate(() => window.fixture.discard());
  await reload;
  await mount(page, { location: "02-ESOC" });
  await cached(page, 8, "initial");
  assert.equal(await page.evaluate(() => window.fixture.api.posts.length), 0);
  await mount(page, { online: false });
  assert.equal(await page.locator("#ready").textContent(), "ESTEC offline");
  await cached(page, 8, "ESTEC offline", true);
});

test("a stale tab warns before it can overwrite a pending draft from another tab", async (t) => {
  const first = await openPage(t);
  await mount(first);
  await cached(first, 8, "initial");
  const second = await openPage(t, first.context());
  await mount(second);
  await cached(second, 8, "initial");
  await first.evaluate(() => {
    window.fixture.api.online = false;
    window.fixture.edit("first draft");
  });
  await cached(first, 8, "first draft", true);
  await second.evaluate(() => {
    window.fixture.api.online = false;
    window.fixture.edit("second draft");
  });
  await second.getByRole("alert").filter({ hasText: /storage|cache|another tab/i }).waitFor();
  assert.equal((await second.evaluate(() => window.fixture.cache())).description, "first draft");
});

test("a second tab reading a draft offline preserves the owner's edits and never replays a stale draft", async (t) => {
  const first = await openPage(t);
  await mount(first);
  await cached(first, 8, "initial");
  await first.evaluate(() => {
    window.fixture.api.online = false;
    window.fixture.edit("original draft");
  });
  await cached(first, 8, "original draft", true);
  const reader = await openPage(t, first.context());
  await mount(reader, { online: false });
  assert.equal(await reader.locator("#ready").textContent(), "original draft");
  await cached(reader, 8, "original draft", true);
  await first.evaluate(() => window.fixture.edit("second edit from original tab"));
  await cached(first, 8, "second edit from original tab", true);
  await first.evaluate(() => window.fixture.reconnect());
  await cached(first, 9, "second edit from original tab");
  assert.equal(await first.evaluate(() => window.fixture.api.posts.length), 1);
  await reader.evaluate(() => {
    window.fixture.serverUpdate(9, "second edit from original tab");
    window.fixture.reconnect();
  });
  await reader.waitForFunction(() =>
    document.querySelector("#ready")?.textContent === "second edit from original tab" ||
    [...document.querySelectorAll('[role="alert"]')].some((el) => /reload|another tab/i.test(el.textContent)));
  await cached(reader, 9, "second edit from original tab");
  assert.equal(await reader.evaluate(() => window.fixture.api.posts.length), 0);
});

test("a healthy poll repairs a failed acknowledgement write without replaying the POST", async (t) => {
  const page = await openPage(t);
  await mount(page);
  await cached(page, 8, "initial");
  await page.evaluate(() => {
    window.fixture.api.hold = true;
    window.fixture.edit("saved before quota failure");
  });
  await page.waitForFunction(() => !!window.fixture.api.release);
  await cached(page, 8, "saved before quota failure", true);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    window.fixture.api.restoreQuota = () => { IDBObjectStore.prototype.put = put; };
    IDBObjectStore.prototype.put = function (row, ...args) {
      if (this.name === "sites" && row.revision === 9 && !row.pending) {
        throw new DOMException("Test quota pressure", "QuotaExceededError");
      }
      return put.call(this, row, ...args);
    };
    window.fixture.api.release();
  });
  const warning = page.getByRole("alert").filter({ hasText: /storage|cache/i });
  await warning.waitFor();
  assert.ok(!(await page.evaluate(() => window.fixture.cache()))?.pending);
  await page.evaluate(() => {
    window.fixture.api.restoreQuota();
    window.fixture.reconnect();
  });
  await cached(page, 9, "saved before quota failure");
  await warning.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.fixture.api.posts.length), 1);
  await page.reload();
  await mount(page, { online: false, revision: 9, serverText: "saved before quota failure" });
  assert.equal(await page.locator("#ready").textContent(), "saved before quota failure");
  await page.evaluate(() => window.fixture.reconnect());
  await page.waitForFunction(() => !document.body.innerText.includes("Test network is offline"));
  await cached(page, 9, "saved before quota failure");
  assert.equal(await page.evaluate(() => window.fixture.api.posts.length), 0);
});

test("denied IndexedDB warns and retires a legacy draft only after server acknowledgement", async (t) => {
  const page = await openPage(t);
  await page.evaluate(() => {
    indexedDB.open = () => { throw new DOMException("Test access denied", "SecurityError"); };
  });
  await mount(page, { online: false, legacy: true });
  await page.getByRole("alert").filter({ hasText: /storage|cache/i }).waitFor();
  assert.ok(await page.evaluate(() => localStorage.getItem("cafm-demo-pending-v1:01-ESTEC")));
  await page.evaluate(() => {
    window.fixture.api.hold = true;
    window.fixture.reconnect();
  });
  await page.waitForFunction(() => !!window.fixture.api.release);
  assert.ok(await page.evaluate(() => localStorage.getItem("cafm-demo-pending-v1:01-ESTEC")));
  await page.evaluate(() => window.fixture.api.release());
  await page.waitForFunction(() => !localStorage.getItem("cafm-demo-pending-v1:01-ESTEC"));
  await page.evaluate(() => window.fixture.edit("online while storage is blocked"));
  await page.waitForFunction(() => window.fixture.api.revision === 10);
  assert.equal(await page.evaluate(() => window.fixture.api.posts[1].delta.wrPatches[0].set.Description.value),
    "online while storage is blocked");
});

test("409 rebase preserves a concurrent field, retries at the fresh revision and clears the draft", async (t) => {
  const page = await openPage(t);
  await mount(page);
  await cached(page, 8, "initial");
  await page.evaluate(() => {
    window.fixture.api.conflict = true;
    window.fixture.edit("my local change");
  });
  assert.equal((await cached(page, 10, "my local change")).concurrent, true);
  assert.deepEqual(await page.evaluate(() => window.fixture.api.posts.map((post) => post.revision)), [8, 9]);
});

test("a permanent rejection keeps the draft recoverable until explicit discard", async (t) => {
  const page = await openPage(t);
  await mount(page);
  await cached(page, 8, "initial");
  await page.evaluate(() => {
    window.fixture.api.reject = true;
    window.fixture.edit("invalid change");
  });
  const discard = page.getByRole("button", { name: /Discard local changes/ });
  await discard.waitFor();
  await cached(page, 8, "invalid change", true);
  await Promise.all([page.waitForEvent("load"), discard.click()]);
  await mount(page);
  await cached(page, 8, "initial");
  await page.reload();
  await mount(page, { online: false });
  assert.equal(await page.locator("#ready").textContent(), "initial");
});

test("optimistic imports roll back on rejection and persist on acknowledgement", async (t) => {
  const page = await openPage(t);
  await mount(page);
  await cached(page, 8, "initial");
  await assert.rejects(page.evaluate(() => {
    window.fixture.api.reject = true;
    return window.fixture.commit("rejected");
  }), /Rejected by test server/);
  await page.getByText("initial", { exact: true }).waitFor();
  await cached(page, 8, "initial");
  await page.evaluate(() => {
    window.fixture.api.reject = false;
    return window.fixture.commit("imported");
  });
  await cached(page, 9, "imported");
  await page.reload();
  await mount(page, { online: false });
  assert.equal(await page.locator("#ready").textContent(), "imported");
});

test("administrator reload discards the draft before rehydration, once per epoch", async (t) => {
  const page = await openPage(t);
  await mount(page, { online: false, legacy: true });
  await cached(page, 7, "migrated draft", true);
  const reload = page.waitForEvent("load");
  await page.evaluate(() => {
    window.fixture.api.epoch = 1;
    window.fixture.reconnect();
  });
  await reload;
  await mount(page, { epoch: 1 });
  await cached(page, 8, "initial");
  assert.equal(await page.evaluate(() => window.fixture.api.posts.length), 0);
  await page.getByRole("status").filter({ hasText: "test maintenance" }).waitFor();
  await page.reload();
  await mount(page, { epoch: 1 });
  assert.equal(await page.getByRole("status").count(), 0);
});

test("with localStorage denied, a forced reload still runs once and sync resumes", async (t) => {
  const page = await openPage(t);
  await mount(page, { online: false, legacy: true });
  await cached(page, 7, "migrated draft", true);
  function denyLocalStorage() {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() { throw new DOMException("Test storage access denied", "SecurityError"); },
    });
  }
  await page.addInitScript(denyLocalStorage);
  await page.evaluate(denyLocalStorage);
  const reload = page.waitForEvent("load");
  await page.evaluate(() => {
    window.fixture.api.epoch = 42;
    window.fixture.reconnect();
  });
  await reload;
  await mount(page, { epoch: 42 });
  await cached(page, 8, "initial");
  assert.equal(await page.evaluate(() => window.fixture.api.posts.length), 0);
  await page.evaluate(() => window.fixture.edit("after administrator reload"));
  await cached(page, 9, "after administrator reload");
});
