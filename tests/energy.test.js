// Unit tests for the energy statistics (hourly / daily Wh) in the state engine and GET /api/energy.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (name) => fs.readFileSync(path.join(__dirname, '../middleware/node-red/src', name), 'utf8');
const ENGINE = read('state-engine.js');
const API_ENERGY = read('api-energy.js');
const BASE = 'iot55/device01/';

function createRig(envVars = {}) {
  const context = {};
  const clock = { now: new Date(2026, 9, 9, 10, 0, 0).getTime() }; // 09/10/2026 10:00 local
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.now])); }
    static now() { return clock.now; }
  }
  const flow = { get: (k) => context[k], set: (k, v) => { context[k] = v; } };
  const env = { get: (k) => envVars[k] };
  const engine = new Function('msg', 'flow', 'env', 'node', 'Date', ENGINE);
  const api = new Function('msg', 'flow', 'env', 'Date', API_ENERGY);
  const send = (topic, payload) => engine({ topic, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) }, flow, env, { warn() {} }, FakeDate);
  return {
    mqtt: (suffix, payload) => send(BASE + suffix, payload),
    advance: (ms) => { clock.now += ms; },
    setTime: (h, m, sec = 0) => { const d = new Date(clock.now); d.setHours(h, m, sec, 0); clock.now = d.getTime(); },
    report: () => api({}, flow, env, FakeDate).payload,
    get s() { return context.iot55; }
  };
}

const telemetry = (o = {}) => ({
  device_id: 'device01', current_signal: 350, current_a: 1.71, threshold_signal: 700,
  presence: false, store_status: 'OPEN', relay: true, mode: 'AUTO', override_active: false, ...o
});

function onlineRig(env) {
  const r = createRig(env);
  r.mqtt('status', { device_id: 'device01', online: true });
  r.mqtt('relay/state', { state: 'ON', changed_by: 'DASHBOARD' });
  r.mqtt('telemetry', telemetry());
  return r;
}
const expectedWh = (amps, seconds, volts = 220) => amps * volts * seconds / 3600;

test('ENERGY-01 energy accumulates while the relay is ON (W = I x 220 V)', () => {
  const r = onlineRig();
  for (let i = 0; i < 30; i++) { r.advance(2000); r.mqtt('telemetry', telemetry()); } // 60 s
  assert.ok(Math.abs(r.s.energy.totalWh - expectedWh(1.71, 60)) < 1e-6);
  const hour = r.s.energy.hours['2026-10-09 10'];
  const day = r.s.energy.days['2026-10-09'];
  assert.ok(Math.abs(hour.wh - expectedWh(1.71, 60)) < 1e-6);
  assert.equal(day.wh, hour.wh);
  assert.equal(Math.round(hour.onSec), 60);
  assert.equal(hour.peakA, 1.71);
});

test('ENERGY-02 nominal voltage and power factor come from the environment', () => {
  const r = onlineRig({ NOMINAL_VOLTAGE: '230', POWER_FACTOR: '0.8' });
  r.advance(2000); r.mqtt('telemetry', telemetry());
  assert.ok(Math.abs(r.s.energy.totalWh - 1.71 * 230 * 0.8 * 2 / 3600) < 1e-9);
});

test('ENERGY-03 no energy while the relay is OFF', () => {
  const r = onlineRig();
  r.mqtt('relay/state', { state: 'OFF', changed_by: 'DASHBOARD' });
  for (let i = 0; i < 10; i++) { r.advance(2000); r.mqtt('telemetry', telemetry({ relay: false })); }
  assert.equal(r.s.energy.totalWh, 0);
});

test('ENERGY-04 a long silence (device offline) is not integrated', () => {
  const r = onlineRig();
  r.advance(60000); // no telemetry for 60 s
  r.mqtt('telemetry', telemetry());
  assert.equal(r.s.energy.totalWh, 0);
});

test('ENERGY-05 energy is split between hour buckets at the hour boundary', () => {
  const r = createRig();
  r.setTime(10, 59, 50);
  r.mqtt('status', { device_id: 'device01', online: true });
  r.mqtt('relay/state', { state: 'ON', changed_by: 'DASHBOARD' });
  r.mqtt('telemetry', telemetry());
  for (let i = 0; i < 10; i++) { r.advance(2000); r.mqtt('telemetry', telemetry()); } // 10:59:52 .. 11:00:10
  const keys = Object.keys(r.s.energy.hours).sort();
  assert.deepEqual(keys, ['2026-10-09 10', '2026-10-09 11']);
  const total = keys.reduce((sum, k) => sum + r.s.energy.hours[k].wh, 0);
  assert.ok(Math.abs(total - expectedWh(1.71, 20)) < 1e-6);
  assert.equal(Object.keys(r.s.energy.days).length, 1);
});

test('ENERGY-06 energy avoided by the after-hours shutdown is estimated', () => {
  const r = onlineRig({ AUTO_SHUTDOWN_DELAY_SECONDS: '10' });
  r.advance(2000); r.mqtt('telemetry', telemetry());
  r.advance(1000); r.mqtt('telemetry', telemetry({ store_status: 'CLOSED' }));
  r.advance(10000); const shut = r.mqtt('telemetry', telemetry({ store_status: 'CLOSED' }));
  assert.equal(shut[0].length, 1, 'shutdown command sent');
  r.mqtt('relay/state', { state: 'OFF', changed_by: 'AUTO_RULE1' });
  const usedBefore = r.s.energy.totalWh;
  for (let i = 0; i < 5; i++) { r.advance(2000); r.mqtt('telemetry', telemetry({ store_status: 'CLOSED', relay: false })); }
  assert.equal(r.s.energy.totalWh, usedBefore, 'no consumption while the load is off');
  assert.ok(Math.abs(r.s.energy.savedTotalWh - expectedWh(1.71, 10)) < 1e-6);
});

test('ENERGY-07 old buckets are pruned (72 hours, 31 days)', () => {
  const r = onlineRig();
  for (let i = 0; i < 100; i++) { // one sample per hour for 100 hours
    r.advance(3600 * 1000);
    r.mqtt('status', { device_id: 'device01', online: true });
    r.mqtt('telemetry', telemetry());
    r.advance(2000); r.mqtt('telemetry', telemetry());
  }
  assert.ok(Object.keys(r.s.energy.hours).length <= 72);
});

test('ENERGY-08 GET /api/energy returns 24 hourly and 7 daily rows with zero fill', () => {
  const r = onlineRig();
  for (let i = 0; i < 30; i++) { r.advance(2000); r.mqtt('telemetry', telemetry()); }
  const rep = r.report();
  assert.equal(rep.hourly.length, 24);
  assert.equal(rep.daily.length, 7);
  assert.equal(rep.hourly[23].key, '2026-10-09 10');
  assert.equal(rep.daily[6].key, '2026-10-09');
  assert.equal(rep.hourly[0].wh, 0);
  assert.equal(rep.daily[0].wh, 0);
  assert.equal(rep.today.wh, Math.round(expectedWh(1.71, 60) * 100) / 100);
  assert.equal(rep.thisHour.wh, rep.today.wh);
  assert.equal(rep.assumptions.voltage, 220);
  assert.equal(rep.nowW, Math.round(1.71 * 220 * 10) / 10);
});

test('ENERGY-09 GET /api/energy works before any data and reports 0 W when offline', () => {
  const r = createRig();
  const rep = r.report();
  assert.equal(rep.totalWh, 0);
  assert.equal(rep.nowW, 0);
  assert.equal(rep.hourly.every((h) => h.wh === 0), true);
});
