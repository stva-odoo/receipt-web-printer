// Minimal port of the IoT box event manager
// (odoo/addons/iot_drivers/event_manager.py + controllers/driver.py `event`).
//
// Odoo 19.0 only considers a print done once it receives a "success" event
// on /iot_drivers/event, so the fake box has to emit one after each action.

const EVENT_TTL = 5; // seconds, same retention as the real box
const POLL_TIMEOUT = 25000; // real box waits 50s, client gives up after 60s

const boxes = new Map();

function getBox(key) {
  if (!boxes.has(key)) {
    boxes.set(key, { events: [], waiting: new Set() });
  }
  return boxes.get(key);
}

function now() {
  return Date.now() / 1000;
}

function listensTo(listener, deviceIdentifier) {
  const devices = listener?.devices || {};
  return Array.isArray(devices)
    ? devices.includes(deviceIdentifier)
    : Object.hasOwn(devices, deviceIdentifier);
}

function matches(event, listener) {
  return (
    listensTo(listener, event.device_identifier) &&
    event.time > (listener.last_event || 0)
  );
}

function pushEvent(key, event) {
  const box = getBox(key);
  const newEvent = { time: now(), ...event };
  box.events = box.events.filter((e) => e.time >= now() - EVENT_TTL);
  box.events.push(newEvent);
  for (const waiter of [...box.waiting]) {
    if (matches(newEvent, waiter.listener)) {
      waiter.resolve(newEvent);
    }
  }
}

/**
 * Resolves with the first event matching `listener` (already stored or
 * emitted within `timeout`), or null. `signal` aborts the wait.
 */
function waitForEvent(key, listener, { timeout = POLL_TIMEOUT, signal } = {}) {
  const box = getBox(key);
  const stored = box.events.find(
    (e) => e.time >= now() - EVENT_TTL && matches(e, listener)
  );
  if (stored) {
    return Promise.resolve({ ...stored, session_id: listener.session_id });
  }

  return new Promise((resolve) => {
    const waiter = {
      listener,
      resolve: (event) => {
        clearTimeout(timer);
        box.waiting.delete(waiter);
        resolve(event && { ...event, session_id: listener.session_id });
      },
    };
    const timer = setTimeout(() => waiter.resolve(null), timeout);
    box.waiting.add(waiter);
    signal?.addEventListener("abort", () => waiter.resolve(null));
  });
}

module.exports = { pushEvent, waitForEvent };
