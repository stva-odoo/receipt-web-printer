const http = require("http");
const Module = require("module");

// `canvas` is a native module: when its binding is not built (e.g. on a dev
// machine), replace it so the server can still be loaded. Only the ePOS
// raster conversion needs it, and these tests do not cover it.
try {
  require("canvas");
} catch {
  const originalLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "canvas") {
      return { createCanvas() {}, loadImage() {} };
    }
    return originalLoad.call(this, request, ...rest);
  };
}

const { server, io, receiptDir } = require("../index");

let port;

async function start() {
  if (!server.listening) {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  }
  port = server.address().port;
  return port;
}

async function stop() {
  io.close();
  await new Promise((resolve) => server.close(resolve));
}

/**
 * Collects what the server pushes to the printer pages (socket.io rooms).
 */
function spyEmits() {
  const emitted = [];
  const originalTo = io.to.bind(io);
  io.to = (room) => ({
    emit: (event, data) => {
      emitted.push({ room, event, data });
      return originalTo(room).emit(event, data);
    },
  });
  return {
    emitted,
    restore: () => {
      io.to = originalTo;
    },
  };
}

/**
 * Plain http request, so the Host header can be set (the IoT routes use it
 * to find the printer). Resolves to null when `signal` aborts it.
 */
function request(path, { method = "POST", headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method, headers, signal },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString("utf8");
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer, text, json });
        });
      }
    );
    req.on("error", (err) => (err.name === "AbortError" ? resolve(null) : reject(err)));
    if (body !== undefined) {
      req.write(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function iotHost(printerName) {
  return `${printerName}.localhost:${port}`;
}

module.exports = { start, stop, spyEmits, request, iotHost, receiptDir };
