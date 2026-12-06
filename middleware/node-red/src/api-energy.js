// GET /api/energy -> energy statistics per hour (last 24 h) and per day (last 7 days).
// Values are estimates: W = I x NOMINAL_VOLTAGE x POWER_FACTOR, counted only while the relay is ON.
const s = flow.get('iot55');
const e = (s && s.energy) || { since: Date.now(), totalWh: 0, savedTotalWh: 0, hours: {}, days: {} };
const num = (name, fallback) => {
    const value = Number(env.get(name));
    return Number.isFinite(value) && value > 0 ? value : fallback;
};
const voltage = num('NOMINAL_VOLTAGE', 220);
const powerFactor = num('POWER_FACTOR', 1);
const pricePerKwh = num('ENERGY_PRICE_PER_KWH', 2500);
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const round = (v, digits) => Math.round((v || 0) * Math.pow(10, digits)) / Math.pow(10, digits);
const row = (key, label, b) => ({
    key, label,
    wh: round(b && b.wh, 2), kwh: round((b && b.wh || 0) / 1000, 4),
    savedWh: round(b && b.savedWh, 2), onMinutes: round((b && b.onSec || 0) / 60, 1), peakA: round(b && b.peakA, 2)
});

const nowDate = new Date();
const hourly = [];
for (let i = 23; i >= 0; i--) {
    const d = new Date(nowDate.getTime());
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() - i);
    const key = dayKey(d) + ' ' + pad(d.getHours());
    hourly.push(row(key, pad(d.getHours()) + 'h', e.hours[key]));
}
const daily = [];
for (let i = 6; i >= 0; i--) {
    const d = new Date(nowDate.getTime());
    d.setDate(d.getDate() - i);
    const key = dayKey(d);
    daily.push(row(key, pad(d.getDate()) + '/' + pad(d.getMonth() + 1), e.days[key]));
}

const today = daily[daily.length - 1];
const nowW = s && s.relay === true && s.currentA !== null && s.online ? s.currentA * voltage * powerFactor : 0;
msg.headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
msg.payload = {
    generatedAt: nowDate.getTime(),
    since: e.since,
    assumptions: { voltage, powerFactor, pricePerKwh, note: 'Estimated from current x nominal voltage while the relay is ON' },
    nowW: round(nowW, 1),
    totalWh: round(e.totalWh, 2),
    savedTotalWh: round(e.savedTotalWh, 2),
    today,
    thisHour: hourly[hourly.length - 1],
    savedTodayCost: round(today.savedWh / 1000 * pricePerKwh, 0),
    hourly,
    daily
};
return msg;
