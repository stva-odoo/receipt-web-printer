const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { start, stop, spyEmits, request, iotHost, receiptDir } = require("./helpers");

let spy;
before(start);
after(stop);
beforeEach(() => {
  spy = spyEmits();
});
afterEach(() => spy.restore());

const JSON_HEADERS = (printer) => ({ "Content-Type": "application/json", Host: iotHost(printer) });
const RECEIPT = Buffer.from("fake jpeg").toString("base64");

function action(route, printer, { sessionId = "action-1", data } = {}) {
  return request(route, {
    headers: JSON_HEADERS(printer),
    body: {
      jsonrpc: "2.0",
      method: "call",
      id: 7,
      params: { session_id: sessionId, device_identifier: "printer_identifier", data },
    },
  });
}

function poll(route, printer, listener, signal) {
  return request(route, {
    headers: JSON_HEADERS(printer),
    body: { jsonrpc: "2.0", method: "call", id: 8, params: { listener } },
    signal,
  });
}

function listener(lastEvent = 0) {
  return { session_id: "listener-1", last_event: lastEvent, devices: { printer_identifier: {} } };
}

/** Resolves to null if no answer comes within `ms`. */
async function pollWithin(ms, ...args) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const res = await poll(...args, controller.signal);
  clearTimeout(timer);
  return res;
}

// Odoo 16-18 call /hw_drivers, 19-20 /iot_drivers. 16-18 send `data` as a
// JSON string, 19-20 as an object.
for (const route of ["/hw_drivers/action", "/iot_drivers/action"]) {
  for (const asString of [true, false]) {
    test(`print on ${route} (data as ${asString ? "string" : "object"})`, async () => {
      const data = { action: "print_receipt", receipt: RECEIPT };
      const res = await action(route, "shop", { data: asString ? JSON.stringify(data) : data });

      assert.equal(res.status, 200);
      assert.equal(res.json.id, 7);
      const result = res.json.result;
      // 16-18: result !== false; 19: owner; 20: status "success" and result not "pending".
      assert.equal(result.status, "success");
      assert.equal(result.result, true);
      assert.equal(result.owner, "action-1");
      assert.equal(result.session_id, "action-1");
      assert.equal(result.device_identifier, "printer_identifier");

      assert.equal(spy.emitted.length, 1);
      assert.equal(spy.emitted[0].room, "shop");
      assert.equal(spy.emitted[0].event, "new-image");
      const file = path.join(receiptDir, path.basename(spy.emitted[0].data.filename));
      assert.equal(fs.readFileSync(file, "utf8"), "fake jpeg");
    });
  }
}

test("cashbox action", async () => {
  const res = await action("/iot_drivers/action", "shop", { data: { action: "cashbox" } });
  assert.equal(res.json.result.status, "success");
  assert.deepEqual(spy.emitted, [
    { room: "shop", event: "new-text", data: { text: "Cash drawer opened." } },
  ]);
});

test("action without receipt (e.g. connection test) succeeds and is shown", async () => {
  const res = await action("/iot_drivers/action", "shop", { data: { action: "test_protocol" } });
  assert.equal(res.json.result.status, "success");
  assert.equal(spy.emitted.length, 1);
  assert.equal(spy.emitted[0].event, "new-action");
  assert.equal(spy.emitted[0].data.action, "test_protocol");
});

test("status action from the printer form prints a test ticket", async () => {
  const res = await request("/iot_drivers/action", {
    headers: JSON_HEADERS("stva"),
    body: {
      params: {
        session_id: "eba7c5fa43ce3ca0",
        device_identifier: "printer_identifier",
        data: { action: "status", printer_name: "Printer", action_unique_id: "eba7c5fa43ce3ca0" },
      },
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.result.status, "success");
  assert.deepEqual(spy.emitted, [
    { room: "stva", event: "new-text", data: { text: "Test print for Printer" } },
  ]);
});

test("status action without printer name prints the box status", async () => {
  const res = await action("/iot_drivers/action", "shop", { data: { action: "status" } });
  assert.equal(res.json.result.status, "success");
  assert.equal(spy.emitted.length, 1);
  assert.equal(spy.emitted[0].event, "new-text");
  assert.match(spy.emitted[0].data.text, /^IoT Box Connected\n/);
  assert.match(spy.emitted[0].data.text, /shop\.localhost:\d+/);
});

test("action without data is rejected", async () => {
  const res = await action("/iot_drivers/action", "shop", { data: undefined });
  assert.equal(res.status, 400);
});

// Odoo 19 waits for a "success" event whose owner is the action id.
test("Odoo 19: a poll started before the print receives the success event", async () => {
  const pending = poll("/iot_drivers/event", "box19a", listener());
  await new Promise((r) => setTimeout(r, 100));
  await action("/iot_drivers/action", "box19a", {
    sessionId: "print-42",
    data: { action: "print_receipt", receipt: RECEIPT },
  });

  const res = await pending;
  assert.equal(res.status, 200);
  assert.equal(res.json.id, 8);
  const event = res.json.result;
  assert.equal(event.session_id, "listener-1");
  assert.equal(event.owner, "print-42");
  assert.equal(event.status, "success");
  assert.equal(event.device_identifier, "printer_identifier");
});

test("Odoo 19: a poll started just after the print gets the stored event, once", async () => {
  await action("/hw_drivers/action", "box19b", {
    sessionId: "print-43",
    data: { action: "print_receipt", receipt: RECEIPT },
  });

  const res = await poll("/hw_drivers/event", "box19b", listener());
  assert.equal(res.json.result.owner, "print-43");

  // Polling again with last_event set must not replay it (no tight loop).
  const again = await pollWithin(300, "/hw_drivers/event", "box19b", listener(res.json.result.time));
  assert.equal(again, null);
});

test("events are not delivered to another box", async () => {
  const other = pollWithin(500, "/iot_drivers/event", "otherbox", listener());
  await action("/iot_drivers/action", "box19c", {
    data: { action: "print_receipt", receipt: RECEIPT },
  });
  assert.equal(await other, null);
});

test("events for another device are not delivered", async () => {
  const otherDevice = { session_id: "l", last_event: 0, devices: { scale_identifier: {} } };
  const pending = pollWithin(500, "/iot_drivers/event", "box19d", otherDevice);
  await action("/iot_drivers/action", "box19d", {
    data: { action: "print_receipt", receipt: RECEIPT },
  });
  assert.equal(await pending, null);
});
