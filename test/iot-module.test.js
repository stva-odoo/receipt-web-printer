const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { start, stop, request } = require("./helpers");

before(start);
after(stop);

// Fields of iot.box / iot.device present in every Odoo version from 16 to 20.
const COMMON_FIELDS = {
  "iot.box": ["name", "identifier", "ip", "version"],
  "iot.device": ["name", "iot_id", "identifier", "type", "connection"],
};

function unzip(buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-iot-module-"));
  const zipPath = path.join(dir, "module.zip");
  fs.writeFileSync(zipPath, buffer);
  execFileSync("unzip", ["-q", zipPath, "-d", dir]);
  const read = (name) => fs.readFileSync(path.join(dir, "fake_iot_printer", name), "utf8");
  const files = fs.readdirSync(path.join(dir, "fake_iot_printer")).sort();
  return { files, read, cleanup: () => fs.rmSync(dir, { recursive: true }) };
}

test("GET /iot/:name returns an installable module zip", async () => {
  const res = await request("/iot/shop", { method: "GET" });
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/zip");
  assert.match(res.headers["content-disposition"], /fake_iot_printer_shop_module\.zip/);

  const zip = unzip(res.buffer);
  try {
    // "Import module" only loads data files: no Python code may be needed.
    // The empty __init__.py is needed to install it from an addons path.
    assert.deepEqual(zip.files, ["__init__.py", "__manifest__.py", "data.xml"]);
    assert.equal(zip.read("__init__.py"), "");

    const manifest = zip.read("__manifest__.py");
    assert.match(manifest, /'depends': \['iot'\]/);
    assert.doesNotMatch(manifest, /_hook/);

    const data = zip.read("data.xml");
    assert.match(data, /<field name="ip">shop\.pos\.stva\.ovh<\/field>/);
    // Odoo 19 skips WebRTC (not supported by the fake box) for this format.
    assert.match(data, /<field name="version">[^<]*\d{4}\.\d{2}\.\d{2}[^<]*<\/field>/);

    for (const [model, allowed] of Object.entries(COMMON_FIELDS)) {
      const record = data.match(new RegExp(`<record [^>]*model="${model}">([\\s\\S]*?)</record>`));
      assert.ok(record, `no ${model} record`);
      const fields = [...record[1].matchAll(/<field name="(\w+)"/g)].map((m) => m[1]);
      for (const field of fields) {
        assert.ok(allowed.includes(field), `${model}.${field} does not exist in every Odoo version`);
      }
    }

    // subtype (Odoo 18/19 only) is set by a server action, only if the field exists.
    assert.match(data, /model="ir.actions.server"/);
    assert.match(data, /\('name', '=', 'subtype'\)/);
    assert.match(data, /<function model="ir.actions.server" name="run"/);
  } finally {
    zip.cleanup();
  }
});
