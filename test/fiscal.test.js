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

const FISCAL_XML =
  '<printerFiscalReceipt><beginFiscalReceipt operator="1"/><printRecItem operator="1" description="Coffee" quantity="1" unitPrice="1.50" department="1"/><endFiscalReceipt operator="1"/></printerFiscalReceipt>';

for (const path of ["/it/cgi-bin/fpmate.cgi", "/printer/it/cgi-bin/fpmate.cgi"]) {
  for (const contentType of ["text/xml", "application/xml", "text/plain", "application/json"]) {
    test(`fiscal command on ${path} as ${contentType}`, async () => {
      const res = await request(path, { headers: { "Content-Type": contentType }, body: FISCAL_XML });
      assert.equal(res.status, 200);
      assert.match(res.headers["content-type"], /application\/xml/);
      assert.match(res.text, /<result success="true" code="200" status="OK">/);

      assert.equal(spy.emitted.length, 1);
      const { room, event, data } = spy.emitted[0];
      assert.equal(room, "it");
      assert.equal(event, "new-xml");
      assert.match(data.originalData, /description="Coffee"/);
    });
  }
}

test("an invalid fiscal body does not crash the server", async () => {
  const res = await request("/it/cgi-bin/fpmate.cgi", {
    headers: { "Content-Type": "text/xml" },
    body: "not xml <<<",
  });
  assert.equal(res.status, 200);
  // Let the formatting run, it happens after the response is sent.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(spy.emitted[0]?.data.originalData, "not xml <<<");

  const next = await request("/it/cgi-bin/fpmate.cgi", {
    headers: { "Content-Type": "text/xml" },
    body: FISCAL_XML,
  });
  assert.equal(next.status, 200);
});
