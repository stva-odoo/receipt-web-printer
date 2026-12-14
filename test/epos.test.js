const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { start, stop, spyEmits, request } = require("./helpers");

let spy;
before(start);
after(stop);
beforeEach(() => {
  spy = spyEmits();
});
afterEach(() => spy.restore());

const TEXT_XML =
  '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><text>Hello&#10;</text><text>World</text></epos-print>';

for (const path of ["/shop/cgi-bin/epos/service.cgi", "/printer/shop/cgi-bin/epos/service.cgi"]) {
  test(`ePOS text on ${path}`, async () => {
    const res = await request(path, { headers: { "Content-Type": "text/xml" }, body: TEXT_XML });
    assert.equal(res.status, 200);
    assert.match(res.text, /success='true'/);
    assert.deepEqual(spy.emitted, [
      { room: "shop", event: "new-text", data: { text: "Hello\nWorld" } },
    ]);
  });
}

// Content types seen from real clients: all must still be read as text.
for (const contentType of ["application/xml", "text/plain", "application/json"]) {
  test(`ePOS body sent as ${contentType} is read as XML`, async () => {
    const res = await request("/shop/cgi-bin/epos/service.cgi", {
      headers: { "Content-Type": contentType },
      body: TEXT_XML,
    });
    assert.equal(res.status, 200);
    assert.equal(spy.emitted[0]?.data.text, "Hello\nWorld");
  });
}

test("ePOS pulse opens the cash drawer", async () => {
  const res = await request("/shop/cgi-bin/epos/service.cgi", {
    headers: { "Content-Type": "text/xml" },
    body: '<epos-print><pulse drawer="drawer_1" time="pulse_100"/></epos-print>',
  });
  assert.equal(res.status, 200);
  assert.deepEqual(spy.emitted, [
    { room: "shop", event: "new-text", data: { text: "Cash drawer opened." } },
  ]);
});

test("ePOS body without Content-Type is read as XML", async () => {
  const res = await request("/shop/cgi-bin/epos/service.cgi", { body: TEXT_XML });
  assert.equal(res.status, 200);
  assert.equal(spy.emitted[0]?.data.text, "Hello\nWorld");
});

test("ePOS request without body is rejected", async () => {
  const res = await request("/shop/cgi-bin/epos/service.cgi");
  assert.equal(res.status, 400);
});
