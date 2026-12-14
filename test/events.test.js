const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pushEvent, waitForEvent } = require("../lib/iot/events");

const listener = (devices) => ({ session_id: "s", last_event: 0, devices });

test("resolves null when no event comes before the timeout", async () => {
  assert.equal(await waitForEvent("t1", listener({ p: {} }), { timeout: 50 }), null);
});

test("resolves null when the request is aborted", async () => {
  const controller = new AbortController();
  const pending = waitForEvent("t2", listener({ p: {} }), { signal: controller.signal });
  controller.abort();
  assert.equal(await pending, null);
});

test("accepts devices as an object or a list", async () => {
  for (const devices of [{ p: {} }, ["p"]]) {
    const key = `t3-${Array.isArray(devices)}`;
    const pending = waitForEvent(key, listener(devices), { timeout: 1000 });
    pushEvent(key, { device_identifier: "p", status: "success" });
    const event = await pending;
    assert.equal(event.status, "success");
    assert.equal(event.session_id, "s");
  }
});

test("an event is only delivered to the waiters of its box", async () => {
  const other = waitForEvent("t4-other", listener({ p: {} }), { timeout: 100 });
  pushEvent("t4", { device_identifier: "p", status: "success" });
  assert.equal(await other, null);
});
