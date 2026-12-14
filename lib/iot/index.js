const archiver = require("archiver");

const MODULE_NAME = "fake_iot_printer";

const MANIFEST = `
{
    'name': 'Fake IoT Thermal Printer',
    'version': '1.0',
    'category': 'Tools',
    'summary': 'Creates a fake IoT Box and Thermal Printer device',
    'depends': ['iot'],
    'data': [
        'data.xml',
    ],
    'installable': True,
    'application': False,
    'author': 'Receipt Web Printer',
    'license': 'LGPL-3',
}
`;

// Only fields that exist from Odoo 16 to 20. `subtype` only exists in 18
// and 19, so a server action sets it when the field is there. It is not a
// Python hook because "Import module" (base_import_module) only loads data
// files and never runs Python code from the module.
// The version looks like an old image (YYYY.MM.DD): Odoo 19 then skips
// WebRTC, which the fake box does not support, instead of waiting 5s for it.
const DATA = (serverIp, printerName) => `
<odoo>
  <record id="fake_iot_box" model="iot.box">
      <field name="name">Fake IoT Box</field>
      <field name="identifier">00:00:00:00:00:00</field>
      <field name="ip">${serverIp}</field>
      <field name="version">Fake 2025.01.01</field>
  </record>

  <record id="iot_printer" model="iot.device">
      <field name="name">Printer ${printerName}</field>
      <field name="iot_id" ref="fake_iot_box" />
      <field name="identifier">printer_identifier</field>
      <field name="type">printer</field>
      <field name="connection">network</field>
  </record>

  <record id="set_printer_subtype" model="ir.actions.server">
      <field name="name">Fake IoT: set receipt printer subtype</field>
      <field name="model_id" ref="iot.model_iot_device" />
      <field name="state">code</field>
      <field name="code">
if env['ir.model.fields'].search_count([('model', '=', 'iot.device'), ('name', '=', 'subtype')]):
    env.ref('${MODULE_NAME}.iot_printer').write({'subtype': 'receipt_printer'})
      </field>
  </record>
  <function model="ir.actions.server" name="run" eval="[ref('set_printer_subtype')]" />
</odoo>
`;

async function generateIOTModule(serverIp, printerName, res) {
  res.setHeader("Content-Type", "application/zip");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="fake_iot_printer_' + printerName + '_module.zip"'
  );

  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.pipe(res);

  archive.append(MANIFEST, { name: `${MODULE_NAME}/__manifest__.py` });
  // Empty, but needed for Odoo to find the module in an addons path.
  archive.append("", { name: `${MODULE_NAME}/__init__.py` });
  archive.append(DATA(serverIp, printerName), {
    name: `${MODULE_NAME}/data.xml`,
  });

  await archive.finalize();
}

module.exports = {
  generateIOTModule,
  MODULE_NAME,
  MANIFEST,
  DATA,
};
