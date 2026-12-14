const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const xmlFormat = require("xml-formatter");
var cors = require("cors");
const path = require("path");
const hljs = require("highlight.js/lib/core");
hljs.registerLanguage("xml", require("highlight.js/lib/languages/xml"));

const { convertRasterFile } = require("./lib/epson");
const { generateIOTModule } = require("./lib/iot");
const { pushEvent, waitForEvent } = require("./lib/iot/events");

const os = require("os");
const fs = require("fs-extra");
const slugify = require("slugify");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const receiptDir = path.join(os.tmpdir(), "pos_receipt/");
fs.emptyDirSync(receiptDir);

app.use(cors());
app.use(express.static(path.join(__dirname, "public")));
app.use("/receipt", express.static(receiptDir));
app.use(
  express.raw({
    type: ["image/*", "text/plain"],
    limit: "2mb",
  })
);

// IoT JSON-RPC payloads. Registered before the catch-all text parser below,
// otherwise they end up as a plain string. Only on the IoT routes, so other
// routes keep reading any body as text.
app.use(
  express.json({
    limit: "2mb",
    type: (req) =>
      /^\/(hw|iot)_drivers\//.test(req.path) && Boolean(req.is("json")),
  })
);

app.use(
  express.text({
    // Any other body, also when there is no Content-Type at all.
    type: () => true,
  })
);
app.set("view engine", "ejs");

const serverHostName = process.env.SERVER_HOST_NAME || "pos.stva.ovh";

async function processReceipt(req, res) {
  const printerName = req.params.name;

  const xml = req.body;
  if ((typeof xml !== "string" && !Buffer.isBuffer(xml)) || !xml.length) {
    return res.status(400).send("Missing ePOS XML body");
  }

  try {
    if (xml.indexOf("<image") >= 0) {
      const filename = `r-${Date.now()}.jpg`;
      const destFilePath = path.join(receiptDir, filename);
      const warning = await convertRasterFile(req.body, destFilePath);
      io.to(printerName).emit("new-image", {
        filename: "/receipt/" + filename,
        warning,
      });
    } else if (xml.indexOf("<pulse") >= 0) {
      io.to(printerName).emit("new-text", {
        text: "Cash drawer opened.",
      });
    } else if (xml.indexOf("<text") >= 0) {
      const xmlData = Buffer.isBuffer(xml) ? xml.toString("utf8") : xml;
      const textMatches = [
        ...xmlData.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi),
      ];
      const combinedText = textMatches
        .map((m) => m[1].replace(/&#10;/g, "\n").replace(/&#13;/g, "\r").trim())
        .join("\n");
      io.to(printerName).emit("new-text", {
        text: combinedText,
      });
    }

    res.send("<response success='true' code=''></response>");
  } catch (err) {
    console.error("Error converting data:", err);
    return res.sendStatus(500);
  }
}

app.get("/printer/:name", async (req, res) => {
  const originalPrinterName = req.params.name;
  const printerName = slugify(originalPrinterName, {
    lower: true, // Required for iot module
    remove: /[*+~.()'"!:@]/g,
  });
  //TODO url for http, and https server name
  res.render("printer", {
    originalPrinterName,
    printerName: printerName,
    iotUrl: "/iot/" + printerName,
    http_ip: serverHostName + "/" + printerName,
  });
});

app.post("/:name/cgi-bin/epos/service.cgi", processReceipt);
app.post("/printer/:name/cgi-bin/epos/service.cgi", processReceipt);

app.get("/hw_proxy/hello", async (req, res) => {
  res.json({ result: true });
});

// IoT

// Mimics the response of a real IoT box (iot_drivers communication.handle_message).
function iotResponse(req, extra = {}) {
  const params = req.body?.params || {};
  return {
    jsonrpc: "2.0",
    id: req.body?.id ?? null,
    result: {
      session_id: params.session_id || "0",
      owner: params.session_id || "0", // read by Odoo <= 19.0
      iot_box_identifier: "00:00:00:00:00:00",
      device_identifier: params.device_identifier,
      time: Date.now() / 1000,
      ...extra,
    },
  };
}

// Same text as the test ticket of a real box: "Test print for <printer>" from
// the printer form, else the box status (here without network details).
function iotStatusTicket(data, host) {
  if (data.printer_name) {
    return `Test print for ${data.printer_name}`;
  }
  return [
    "IoT Box Connected",
    "",
    "Identifier:",
    "00:00:00:00:00:00",
    "",
    "IoT Box Address:",
    host,
  ].join("\n");
}

// How each version decides that a print succeeded:
// - 16.0 to 18.0: the action response `result` is not false;
// - 19.0: a "success" event whose `owner` is the action id, on /iot_drivers/event;
// - 20.0: `result.status === "success"` in the action response (a `result`
//   other than "pending" resolves it immediately, without waiting for an event).
async function processIOReceipt(req, res) {
  const printerName = req.headers.host.split(".")[0];
  const params = req.body?.params;
  const data = params?.data;
  if (!data) {
    return res.status(400).send("Missing receipt data");
  }

  try {
    const parsedData = typeof data === "string" ? JSON.parse(data) : data;

    if (parsedData.action === "cashbox") {
      io.to(printerName).emit("new-text", { text: "Cash drawer opened." });
    } else if (parsedData.receipt) {
      const base64Image = parsedData.receipt.replace(
        /^data:image\/\w+;base64,/,
        ""
      );
      const imageBuffer = Buffer.from(base64Image, "base64");
      const filename = `iot-${Date.now()}.jpg`;
      const destFilePath = path.join(receiptDir, filename);
      await fs.writeFile(destFilePath, imageBuffer);
      io.to(printerName).emit("new-image", {
        filename: "/receipt/" + filename,
      });
    } else if (parsedData.action === "status") {
      // A real box prints a test ticket (iot_drivers printer_driver_L.status)
      io.to(printerName).emit("new-text", {
        text: iotStatusTicket(parsedData, req.headers.host),
      });
    } else {
      // Other actions: show what Odoo sent.
      io.to(printerName).emit("new-action", {
        action: parsedData.action || "unknown",
        route: req.path,
        params: { ...params, data: parsedData },
      });
    }

    res.json(iotResponse(req, { status: "success", result: true }));
    pushEvent(req.headers.host, {
      device_identifier: params.device_identifier,
      session_id: params.session_id,
      owner: params.session_id,
      status: "success",
      result: true,
    });
  } catch (err) {
    console.error("Error iot:", err);
    return res.sendStatus(500);
  }
}

// Odoo 19.0+ calls /iot_drivers/*, older versions /hw_drivers/*.
app.post(["/iot_drivers/action", "/hw_drivers/action"], processIOReceipt);

// Long-polling endpoint. Without it Odoo gets a 404 and flags the box as
// unreachable; Odoo 19.0 also waits here for the print confirmation.
app.post(["/iot_drivers/event", "/hw_drivers/event"], async (req, res) => {
  const listener = req.body?.params?.listener || {};
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  const event = await waitForEvent(req.headers.host, listener, {
    signal: abort.signal,
  });
  if (!res.writableEnded && !abort.signal.aborted) {
    res.json({ jsonrpc: "2.0", id: req.body?.id ?? null, result: event });
  }
});

app.get("/iot/:name", async (req, res) => {
  const printerName = req.params.name;
  await generateIOTModule(printerName + "." + serverHostName, printerName, res);
});

// Italian fiscal printer

async function processItFiscalCommand(req, res) {
  const printerName = req.params.name;
  const xmlBody = Buffer.isBuffer(req.body)
    ? req.body.toString("utf8")
    : typeof req.body === "string"
    ? req.body
    : "";

  //TODO handle more response
  const xmlResponse = `
  <response>
    <data >
      <result success="true" code="200" status="OK">
        <info>
          <responseData>xxx</responseData>
        </info>
      </result>
    </data>
  </response>
`;

  res.status(200).type("application/xml").send(xmlResponse);

  // An invalid body must not crash the server: show it as it came.
  let formattedXML;
  try {
    formattedXML = xmlFormat(xmlBody);
  } catch (err) {
    console.warn("Invalid fiscal XML:", err.message);
    formattedXML = xmlBody;
  }
  io.to(printerName).emit("new-xml", {
    data: hljs.highlight(formattedXML, { language: "xml" }).value,
    originalData: formattedXML,
    date: Date.now,
  });
}

app.post("/:name/cgi-bin/fpmate.cgi", processItFiscalCommand);
app.post("/printer/:name/cgi-bin/fpmate.cgi", processItFiscalCommand);

// Middleware for authenticating sockets
io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  socket.join(token);
  next();
});

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`Printer listening on port ${PORT}`);
  });
}

module.exports = { app, server, io, receiptDir };
