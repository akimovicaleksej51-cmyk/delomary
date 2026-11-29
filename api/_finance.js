// Shared helpers for the "Касса" (cash register) feature: a manually-set
// opening balance plus every day's cash movements since combine into a
// running balance the admin panel can show at a glance — replacing the
// running-total column the owner used to keep by hand in a spreadsheet.
//
// Not a route — Vercel ignores files starting with "_" — imported by
// api/admin/finance.js and api/admin/bookings.js.
//
// ── Data model ──────────────────────────────────────────────────────────
//   cashouts:<ISO date>   STRING, JSON array of cash-outflow entries for
//                          that date — a general expense, or a salary/
//                          collection ("инкассация") payout, both of which
//                          remove physical cash from the register:
//                          [{ id, kind:'expense'|'payroll', label, amount,
//                             createdAt, actor?, paidGames?, selfReported? }]
//                          kind 'payroll' = ЗП (with actor) or инкассация.
//                          `amount` is always a positive number — `kind`
//                          just says whether it was an expense or a payout;
//                          the register only cares that cash left.
//   cashRegisterOpening    STRING, JSON anchor point the running balance is
//                          computed forward from:
//                          { balance, sinceDateISO }
//                          Everything from the day AFTER sinceDateISO
//                          onward is added/subtracted automatically by
//                          computeCashRegister(); re-setting this (the
//                          admin panel's "точка отсчёта") both corrects the
//                          balance and bounds how far back a computation
//                          ever has to scan.
//
// Cash IN is read directly off booking records — every CUSTOMER booking's
// `payCash` field (set from the admin panel's booking-detail edit form, see
// api/admin/bookings.js) — never a separate ledger entry, so there's only
// one place cash-from-a-booking is ever recorded. Card/ERIP payments never
// touch this register at all: only physical cash affects the count in the
// drawer.

import { kv, kvPipeline, pairsToObject, kvCachedRead } from './_kv.js';
import { getNameAliases } from './_names.js';
import { uniqueRoomRecords, roomPaid, roomSessionStarts } from './_rooms.js';

const OPENING_KEY = 'cashRegisterOpening';
const CASHOUTS_TTL_SECONDS = 60 * 60 * 24 * 400; // cashouts matter long-term for the register's history
const MAX_RANGE_DAYS = 400; // sanity cap so a very old opening date can't trigger a huge scan
const RECENT_WINDOW_DAYS = 30; // how far back the "recent entries" list in the admin UI looks
const DEFAULT_SINCE = '2020-01-01';

function isoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseISO(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y || 2020, (m || 1) - 1, d || 1);
}

// Every date from sinceISO through toISO, BOTH inclusive — capped to the
// MAX_RANGE_DAYS closest to toISO (not the ones right after sinceISO).
//
// "Opening balance" here means the standard bookkeeping sense: the amount
// in the register at the START of sinceISO, before that day's own activity
// — so sinceISO's own bookings/cashouts still count on top of it. This
// matters for the common real workflow: someone opens Касса mid-day, counts
// the physical cash, and sets that as today's opening balance BEFORE
// logging anything else today — every booking or expense they then record
// today (and every day after) needs to add on top of that number, or the
// balance looks stuck at whatever it was for the rest of the day.
//
// The MAX_RANGE_DAYS cap also matters on its own: nobody is required to set
// an opening balance before using Касса at all, so sinceISO defaults to
// DEFAULT_SINCE (a fixed date years in the past). Counting forward from
// THAT date would spend the entire 400-day budget on ancient history and
// never reach "today" — every cashout and every booking's cash would
// silently never be counted, and the balance would look permanently stuck.
// Counting backward from toISO instead guarantees recent activity (today
// included) is always in range, at the cost of ignoring anything older
// than MAX_RANGE_DAYS when nobody has ever set a real opening balance —
// which is fine, since KV itself doesn't keep bookings/cashouts that old.
function datesFromAnchor(sinceISO, toISO) {
  const start = parseISO(sinceISO);
  const end = parseISO(toISO);
  const totalDays = Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1;
  if (totalDays <= 0) return [];
  const daysToInclude = Math.min(totalDays, MAX_RANGE_DAYS);
  const dates = [];
  for (let i = daysToInclude - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(d.getDate() - i);
    dates.push(isoDate(d));
  }
  return dates;
}

// Parses a loosely-typed money value ("160", "160 Br", "160,50") into a
// plain number, defaulting to 0 for anything unparseable.
export function toAmount(v) {
  if (v == null || v === '') return 0;
  const n = parseFloat(String(v).replace(',', '.').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export async function getOpeningBalance() {
  const raw = await kv('get', OPENING_KEY);
  if (!raw) return { balance: 0, sinceDateISO: DEFAULT_SINCE };
  try {
    const obj = JSON.parse(raw);
    return {
      balance: toAmount(obj.balance),
      sinceDateISO: typeof obj.sinceDateISO === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.sinceDateISO)
        ? obj.sinceDateISO
        : DEFAULT_SINCE,
    };
  } catch {
    return { balance: 0, sinceDateISO: DEFAULT_SINCE };
  }
}

export async function setOpeningBalance(balance, sinceDateISO) {
  await kv('set', OPENING_KEY, JSON.stringify({ balance: toAmount(balance), sinceDateISO }));
}

export async function getCashoutsForDate(dateISO) {
  const raw = await kv('get', `cashouts:${dateISO}`);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export async function saveCashoutsForDate(dateISO, list) {
  const key = `cashouts:${dateISO}`;
  if (!list.length) {
    await kv('del', key);
    return;
  }
  await kv('set', key, JSON.stringify(list));
  await kv('expire', key, CASHOUTS_TTL_SECONDS);
}

// Sums every customer booking's payCash across bookings:<date> AND
// history:<date> for the given dates in one pipelined round-trip. A
// booking that was later cancelled still counts here by default — if cash
// genuinely got refunded, the admin can just clear that booking's payCash
// by editing it.
//
// 23.09.2026: a RESCHEDULED booking is different from a cancelled one, and
// is deliberately excluded here — when a booking moves to a new date/time
// (api/admin/bookings.js's 'reschedule' action), the vacated slot's old
// record is kept in history:<fromDate> as a status:'rescheduled' snapshot
// purely so the move stays visible there, but it's still the exact same
// payment as the live record now sitting at the new date/time — counting
// both was double-counting every single payment on every reschedule (a
// 200 Br cash booking moved from Tuesday to Thursday made Касса show 400
// Br for one game, permanently, since nothing ever reconciled it). This
// filter fixes it retroactively too, since the total is computed fresh
// from these records every time rather than stored pre-summed anywhere.
async function sumCashInForDates(dates) {
  if (!dates.length) return 0;
  const results = await kvCachedRead([
    ...dates.map((iso) => ['HGETALL', `bookings:${iso}`]),
    ...dates.map((iso) => ['HGETALL', `history:${iso}`]),
    ...dates.map((iso) => ['HGETALL', `roombookings:${iso}`]),
  ]);
  if (!results) return 0;
  let total = 0;
  // 09.10.2026: наличные за комнату (Loony Room) тоже идут в кассу
  results.slice(dates.length * 2).forEach((entry) => {
    uniqueRoomRecords(entry && entry.result).forEach((rec) => { total += roomPaid(rec).cash; });
  });
  results.slice(0, dates.length * 2).forEach((entry) => {
    const obj = pairsToObject(entry && entry.result);
    Object.values(obj).forEach((raw) => {
      try {
        const record = JSON.parse(raw);
        if (record.type === 'customer' && record.status !== 'rescheduled') total += toAmount(record.payCash);
      } catch {
        // skip malformed entry
      }
    });
  });
  return total;
}

async function sumCashOutForDates(dates) {
  if (!dates.length) return 0;
  const results = await kvCachedRead(dates.map((iso) => ['GET', `cashouts:${iso}`]));
  if (!results) return 0;
  let total = 0;
  results.forEach((entry) => {
    const raw = entry && entry.result;
    if (!raw) return;
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) arr.forEach((c) => { total += toAmount(c.amount); });
    } catch {
      // skip malformed entry
    }
  });
  return total;
}

// The full computed state of the register as of `toISO` (usually today):
// the manually-set opening balance, plus every cash movement since, plus a
// short recent-entries list for the admin panel.
export async function computeCashRegister(toISO) {
  const opening = await getOpeningBalance();
  const dates = datesFromAnchor(opening.sinceDateISO, toISO);

  const [cashIn, cashOut] = await Promise.all([
    sumCashInForDates(dates),
    sumCashOutForDates(dates),
  ]);

  const balance = opening.balance + cashIn - cashOut;

  // 05.10.2026: "на начало смены" / "на конец смены" (owner's request). A
  // shift here = one business day. Start of shift = what was in the drawer
  // when today began = end of the previous shift, already net of any
  // инкассация/расход dated on an earlier day. End of shift = the running
  // balance right now, including everything recorded for today so far.
  // Only meaningful once toISO is inside the tracked range; if the anchor
  // ("точка отсчёта") was set for today itself, start of shift is just the
  // anchor amount.
  const [shiftIn, shiftOut, shiftCounts] = dates.includes(toISO)
    ? await Promise.all([sumCashInForDates([toISO]), sumCashOutForDates([toISO]), getCashCounts(toISO)])
    : [0, 0, await getCashCounts(toISO)];
  const shiftStart = balance - shiftIn + shiftOut;
  // 26.11.2026: сумма, которую сотрудник сам вписал на начало смены (окно перед
  // первой сверкой в staff.html). null — ещё не вписана.
  // 29.11.2026: если смотрим «сегодня» — берём день СМЕНЫ (до 05:00 утра это
  // ещё вчерашняя смена, см. shiftDateISO ниже), иначе — сам день.
  const shiftDay = toISO === minskTodayISO() ? shiftDateISO() : toISO;
  const [shiftStartEntered, shiftEnds] = await Promise.all([getShiftStart(shiftDay), getShiftEnds(shiftDay)]);

  // Recent cashouts for the admin list — a separate, shorter window so the
  // panel doesn't have to render months of history every time it opens.
  const today = parseISO(toISO);
  const recentDates = [];
  for (let i = 0; i < RECENT_WINDOW_DAYS; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    recentDates.push(isoDate(d));
  }
  const recentResults = await kvCachedRead(recentDates.map((iso) => ['GET', `cashouts:${iso}`]));
  const recentCashouts = [];
  (recentResults || []).forEach((entry, i) => {
    const raw = entry && entry.result;
    if (!raw) return;
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        arr.forEach((c) => recentCashouts.push({ ...c, dateISO: recentDates[i] }));
      }
    } catch {
      // skip malformed entry
    }
  });
  recentCashouts.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  return {
    balance,
    sinceDateISO: opening.sinceDateISO,
    openingBalance: opening.balance,
    asOfISO: toISO,
    cashIn,
    cashOut,
    recentCashouts: recentCashouts.slice(0, 50),
    shift: {
      dateISO: toISO,
      start: shiftStart,
      cashIn: shiftIn,
      cashOut: shiftOut,
      end: balance,
      counts: shiftCounts,
      // { amount, at, by, computed } или null
      startEntered: shiftStartEntered,
      // 29.11.2026: закрытия смены (сумма на конец, см. addShiftEnd) — последнее в конце
      endEntered: shiftEnds.length ? shiftEnds[shiftEnds.length - 1] : null,
      ends: shiftEnds,
      shiftDateISO: shiftDay,
    },
  };
}

// ── 26.11.2026: сумма в кассе на НАЧАЛО СМЕНЫ — вводится вручную ─────────────
// Перед первой сверкой за смену сотрудник в staff.html должен пересчитать
// наличные и вписать, сколько их в кассе. Окно нельзя пропустить, а сервер не
// принимает сверку без этой суммы (см. api/admin/bookings.js). Смена = рабочий
// день, как и везде в Кассе.
//   shiftstart:<ISO date>  STRING, JSON { amount, at, by, computed }
//                          amount   — что вписал сотрудник
//                          at       — когда (ISO)
//                          by       — кто вписал (имя из окна)
//                          computed — сколько на начало смены насчитала
//                                     система в этот момент (для сравнения)
// Сумма НЕ меняет расчёт остатка кассы — только показывается рядом с ним.
const SHIFTSTART_TTL_SECONDS = 60 * 60 * 24 * 400;

export async function getShiftStart(dateISO) {
  const raw = await kv('get', `shiftstart:${dateISO}`);
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || !Number.isFinite(Number(obj.amount))) return null;
    return {
      amount: Number(obj.amount),
      at: typeof obj.at === 'string' ? obj.at : '',
      by: typeof obj.by === 'string' ? obj.by : '',
      computed: Number.isFinite(Number(obj.computed)) ? Number(obj.computed) : null,
    };
  } catch {
    return null;
  }
}

// Записывает сумму на начало смены. По умолчанию — только если за этот день
// её ещё нет (две сотрудницы не затрут друг друга: первая запись побеждает).
// override:true — перезаписать (кнопка «Изменить» в админке).
// Возвращает { ok:true, entry } | { ok:false, exists:true, entry } | { ok:false, error }.
export async function setShiftStart(dateISO, { amount, by, computed }, { override = false } = {}) {
  const entry = {
    amount: toAmount(amount),
    at: new Date().toISOString(),
    by: String(by || '').trim().slice(0, 60),
    computed: Number.isFinite(Number(computed)) ? Math.round(Number(computed) * 100) / 100 : null,
  };
  const key = `shiftstart:${dateISO}`;
  const json = JSON.stringify(entry);
  const res = override
    ? await kv('set', key, json, 'EX', SHIFTSTART_TTL_SECONDS)
    : await kv('set', key, json, 'EX', SHIFTSTART_TTL_SECONDS, 'NX');
  if (res === 'OK') return { ok: true, entry };
  // null: либо ключ уже есть (NX), либо база не ответила — различаем повторным чтением
  const existing = await getShiftStart(dateISO);
  if (existing && !override) return { ok: false, exists: true, entry: existing };
  return { ok: false, error: 'Не удалось сохранить. Попробуйте ещё раз.' };
}

// ============================================================================
// 05.10.2026: "куда делись 180 Br" — shift start/end, cash counts, and a
// day-by-day ledger (owner's request).
//
// Data model additions:
//   cashcount:<ISO date>    STRING, JSON array of physical cash counts done
//                            that day: [{ id, amount, expected, at, note }]
//                            `expected` is what Касса computed at the moment
//                            of counting, so the difference stays exactly
//                            what the person saw, even if records are edited
//                            later.
//   cashRegisterOpeningLog  STRING, JSON array (newest last, capped) of every
//                            "точка отсчёта" change: { at, sinceDateISO,
//                            balance, computedBefore } — `computedBefore` is
//                            what the register said the drawer held at the
//                            start of that day just BEFORE it was overwritten.
//                            Re-setting the anchor used to leave no trace at
//                            all, which is exactly the kind of thing that makes
//                            a shortfall impossible to find afterwards.
// ============================================================================

const CASHCOUNT_TTL_SECONDS = 60 * 60 * 24 * 400;
const OPENING_LOG_KEY = 'cashRegisterOpeningLog';
const OPENING_LOG_MAX = 100;
const LEDGER_MAX_DAYS = 62;

export async function getCashCounts(dateISO) {
  const raw = await kv('get', `cashcount:${dateISO}`);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export async function saveCashCounts(dateISO, list) {
  const key = `cashcount:${dateISO}`;
  if (!list.length) {
    await kv('del', key);
    return;
  }
  await kv('set', key, JSON.stringify(list));
  await kv('expire', key, CASHCOUNT_TTL_SECONDS);
}

export async function getOpeningLog() {
  const raw = await kv('get', OPENING_LOG_KEY);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export async function appendOpeningLog(entry) {
  const list = await getOpeningLog();
  list.push(entry);
  await kv('set', OPENING_LOG_KEY, JSON.stringify(list.slice(-OPENING_LOG_MAX)));
}

function prevISO(iso) {
  const d = parseISO(iso);
  d.setDate(d.getDate() - 1);
  return isoDate(d);
}

// What the register says was in the drawer at the START of dateISO, under the
// CURRENT anchor — or null if that day is before the tracked range.
export async function balanceAtStartOf(dateISO) {
  const opening = await getOpeningBalance();
  if (dateISO < opening.sinceDateISO) return null;
  if (dateISO === opening.sinceDateISO) return opening.balance;
  const state = await computeCashRegister(prevISO(dateISO));
  return state.balance;
}

function cashInEntry(record, timeKey, where) {
  const amount = toAmount(record.payCash);
  if (!amount) return null; // negative = a refund typed in as minus — still counted, like the register does
  if (record.type !== 'customer' || record.status === 'rescheduled') return null;
  const cancelled = record.status === 'cancelled';
  return {
    time: record.time || String(timeKey).split('@')[0],
    name: record.name || '',
    phone: record.phone || '',
    amount,
    price: toAmount(record.price),
    payCard: toAmount(record.payCard),
    payErip: toAmount(record.payErip),
    channel: record.channel || '',
    status: cancelled ? 'cancelled' : 'active',
    where,
    key: String(timeKey), // hash field — lets Бухгалтерия fix a cancelled booking's cash
    // A cancelled booking still counts in Касса on purpose (cash already
    // taken isn't un-collected by a cancel) — but if the money was handed
    // back, or the same client was simply re-booked as a NEW booking with
    // the cash entered again, the register now expects money that isn't in
    // the drawer. The single most likely cause of an unexplained shortfall,
    // so it's flagged loudly in the ledger.
    warning: cancelled ? 'cancelled-with-cash' : '',
  };
}

// Day-by-day ledger for [fromISO, toISO] (clamped to today and to
// LEDGER_MAX_DAYS), using EXACTLY the same rules as computeCashRegister so the
// last day's closing always equals the Касса balance.
export async function buildCashLedger(fromISO, toISO, todayISOValue) {
  const lastISO = toISO > todayISOValue ? todayISOValue : toISO;
  if (fromISO > lastISO) return { days: [], anchor: await getOpeningBalance(), openingLog: await getOpeningLog() };

  const range = [];
  {
    const end = parseISO(lastISO);
    const start = parseISO(fromISO);
    const total = Math.round((end - start) / 86400000) + 1;
    const n = Math.min(total, LEDGER_MAX_DAYS);
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(end);
      d.setDate(d.getDate() - i);
      range.push(isoDate(d));
    }
  }

  const [opening, openingLog] = await Promise.all([getOpeningBalance(), getOpeningLog()]);
  // The set of days the register actually sums over, computed exactly like
  // computeCashRegister(today) does.
  const regDates = datesFromAnchor(opening.sinceDateISO, todayISOValue);
  const regStart = regDates.length ? regDates[0] : todayISOValue;
  const tracked = (iso) => iso >= regStart && iso <= todayISOValue;

  // Balance at the start of the first tracked day in range.
  const firstTracked = range.find(tracked);
  let running = null;
  if (firstTracked) {
    const before = regDates.filter((iso) => iso < firstTracked);
    const [inBefore, outBefore] = await Promise.all([sumCashInForDates(before), sumCashOutForDates(before)]);
    running = opening.balance + inBefore - outBefore;
  }

  const [bookingRes, historyRes, cashoutRes, countRes, roomRes] = await Promise.all([
    kvCachedRead(range.map((iso) => ['HGETALL', `bookings:${iso}`])),
    kvCachedRead(range.map((iso) => ['HGETALL', `history:${iso}`])),
    kvCachedRead(range.map((iso) => ['GET', `cashouts:${iso}`])),
    kvCachedRead(range.map((iso) => ['GET', `cashcount:${iso}`])),
    kvCachedRead(range.map((iso) => ['HGETALL', `roombookings:${iso}`])),
  ]);

  const days = range.map((iso, i) => {
    const ins = [];
    [[bookingRes, 'bookings'], [historyRes, 'history']].forEach(([resArr, where]) => {
      const obj = pairsToObject(resArr && resArr[i] && resArr[i].result);
      Object.entries(obj).forEach(([key, raw]) => {
        try {
          const e = cashInEntry(JSON.parse(raw), key, where);
          if (e) ins.push(e);
        } catch { /* skip malformed */ }
      });
    });
    // 09.10.2026: наличные за комнату (Loony Room)
    uniqueRoomRecords(roomRes && roomRes[i] && roomRes[i].result).forEach((rec) => {
      const paid = roomPaid(rec);
      if (!paid.cash) return;
      ins.push({
        time: rec.startTime || '', name: `Комната · ${rec.name || ''}`.trim(), phone: rec.phone || '',
        amount: paid.cash, price: toAmount(rec.price), payCard: paid.card, payErip: paid.erip,
        channel: 'Loony Room', status: 'active', where: 'room', key: rec.bookingId, warning: '',
      });
    });
    ins.sort((a, b) => String(a.time).localeCompare(String(b.time)));

    let outs = [];
    try {
      const raw = cashoutRes && cashoutRes[i] && cashoutRes[i].result;
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) {
        outs = arr.map((c) => ({
          id: c.id, kind: c.kind === 'payroll' ? 'payroll' : 'expense', label: c.label || '',
          amount: toAmount(c.amount), createdAt: c.createdAt || '', actor: c.actor || '',
        }));
      }
    } catch { /* skip */ }
    outs.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

    let counts = [];
    try {
      const raw = countRes && countRes[i] && countRes[i].result;
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) counts = arr;
    } catch { /* skip */ }

    const cashIn = ins.reduce((sum, e) => sum + e.amount, 0);
    const cashOut = outs.reduce((sum, e) => sum + e.amount, 0);
    const isTracked = tracked(iso);
    const anchorEvents = openingLog.filter((l) => l.sinceDateISO === iso);
    let openingBal = null;
    let closingBal = null;
    if (isTracked && running != null) {
      openingBal = running;
      closingBal = running + cashIn - cashOut;
      running = closingBal;
    }
    return {
      dateISO: iso,
      tracked: isTracked,
      isAnchorDay: iso === opening.sinceDateISO,
      opening: openingBal,
      closing: closingBal,
      cashIn,
      cashOut,
      ins,
      outs,
      counts,
      anchorEvents,
      warnings: ins.filter((e) => e.warning).length,
    };
  });

  return { days, anchor: opening, regStart, openingLog };
}

// 06.10.2026: every game ("YYYY-MM-DD|HH:MM") already covered by a ЗП payout
// for this person, looking back `days` days from todayISOValue. Used to stop
// the same games being paid twice — e.g. an actor marks "забрал ЗП" in
// staff.html while a manager pays the same days from admin.html.
// 06.10.2026 (update 91): "все деньги уже забирали" — games that were paid
// out BEFORE payouts were tracked per game. They're marked as paid WITHOUT
// touching the register (the cash left long ago and is already reflected in
// the balance), so they live in their own key instead of cashouts:<date>:
//   payrollSettled  STRING, JSON array of
//                   [{ id, actor, paidGames:["YYYY-MM-DD|HH:MM",...], createdAt, label }]
const SETTLED_KEY = 'payrollSettled';

export async function getSettledMarkers() {
  const raw = await kv('get', SETTLED_KEY);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export async function saveSettledMarkers(list) {
  if (!list.length) {
    await kv('del', SETTLED_KEY);
    return;
  }
  const res = await kv('set', SETTLED_KEY, JSON.stringify(list));
  if (res == null) throw new Error('KV write failed');
}

export async function getPaidGamesForActor(actor, todayISOValue, days = 120) {
  const dates = [];
  const end = parseISO(todayISOValue);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(d.getDate() - i);
    dates.push(isoDate(d));
  }
  const results = await kvCachedRead(dates.map((iso) => ['GET', `cashouts:${iso}`]));
  const paid = new Set();
  // 07.10.2026: старые подписи этого же человека тоже считаются (api/_names.js)
  const aliases = await getNameAliases();
  const canon = (n) => aliases[n] || n;
  const me = canon(actor);
  (results || []).forEach((entry) => {
    const raw = entry && entry.result;
    if (!raw) return;
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        arr.forEach((c) => {
          if (c.kind === 'payroll' && c.actor && canon(c.actor) === me && Array.isArray(c.paidGames)) c.paidGames.forEach((k) => paid.add(k));
        });
      }
    } catch { /* skip */ }
  });
  (await getSettledMarkers()).forEach((m) => {
    if (m && m.actor && canon(m.actor) === me && Array.isArray(m.paidGames)) m.paidGames.forEach((k) => paid.add(k));
  });
  return paid;
}

// ── 23.10.2026: ЗП за комнату отдыха ─────────────────────────────────────
// Сеанс комнаты оплачивается как «игра» в общей системе ЗП: ключ выплаты
// "YYYY-MM-DD|комната HH:MM" (комната одна, поэтому дата + начало сеанса
// однозначны). Выплата — обычная запись «ЗП» в cashouts:<дата> с actor и
// paidGames, поэтому Касса, Бухгалтерия и «Мои игры и ЗП» видят её сами.
export const ROOM_PAY_PER_SESSION = 15;
export function roomSessionKey(dateISO, time) {
  return `${dateISO}|комната ${time}`;
}

// Все уже выплаченные ключи (любого человека) за последние `days` дней:
// Map key -> { actor, dateISO, settled }.
export async function getAllPaidKeys(todayISOValue, days = 120) {
  const dates = [];
  const end = parseISO(todayISOValue);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(d.getDate() - i);
    dates.push(isoDate(d));
  }
  const results = await kvCachedRead(dates.map((iso) => ['GET', `cashouts:${iso}`]));
  const paid = new Map();
  (results || []).forEach((entry, i) => {
    const raw = entry && entry.result;
    if (!raw) return;
    try {
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      arr.forEach((c) => {
        if (c.kind === 'payroll' && c.actor && Array.isArray(c.paidGames)) {
          c.paidGames.forEach((k) => { if (!paid.has(k)) paid.set(k, { actor: c.actor, dateISO: dates[i], settled: false, amount: toAmount(c.amount) }); });
        }
      });
    } catch { /* skip */ }
  });
  (await getSettledMarkers()).forEach((m) => {
    if (m && m.actor && Array.isArray(m.paidGames)) m.paidGames.forEach((k) => { if (!paid.has(k)) paid.set(k, { actor: m.actor, dateISO: m.dateISO || '', settled: true }); });
  });
  return paid;
}

// Какие сеансы этой брони комнаты уже выплачены: { '18:00': { actor, dateISO, settled } }.
export async function roomPaidSessions(rec, todayISOValue) {
  const paid = await getAllPaidKeys(todayISOValue);
  const out = {};
  roomSessionStarts(rec).forEach((t) => {
    const p = paid.get(roomSessionKey(rec.dateISO, t));
    if (p) out[t] = p;
  });
  return out;
}

// Выплаты «забрал ЗП» прямо из сверки комнаты. payouts: [{ name, times:[…], amount }].
// Каждый сеанс можно выплатить только тому, кто его вёл, и только один раз.
// Возвращает { ok, created:[…] } или { ok:false, status, error }.
export async function addRoomPayouts(rec, payouts, { todayISOValue, selfReported = false } = {}) {
  const list = (Array.isArray(payouts) ? payouts : []).slice(0, 10);
  if (!list.length) return { ok: true, created: [] };
  const staff = (rec.closeout && Array.isArray(rec.closeout.staff)) ? rec.closeout.staff : [];
  const whoRan = {};
  staff.forEach((x) => { whoRan[x.time] = x.name; });
  const paid = await getAllPaidKeys(todayISOValue);
  const entries = [];
  for (const p of list) {
    const name = typeof (p && p.name) === 'string' ? p.name.trim().slice(0, 60) : '';
    const times = [...new Set((Array.isArray(p && p.times) ? p.times : []).filter((t) => typeof t === 'string' && whoRan[t] !== undefined))];
    const amount = toAmount(p && p.amount);
    if (!name || !times.length) continue;
    if (!(amount > 0)) return { ok: false, status: 400, error: `Укажите сумму ЗП для ${name}.` };
    const foreign = times.filter((t) => whoRan[t] !== name);
    if (foreign.length) return { ok: false, status: 400, error: `${name} не вёл(а) сеанс ${foreign.join(', ')} — проверьте, кто вёл комнату.` };
    const keys = times.map((t) => roomSessionKey(rec.dateISO, t));
    const dup = keys.filter((k) => paid.has(k));
    if (dup.length) return { ok: false, status: 409, error: `ЗП за сеанс ${dup.map((k) => k.split(' ').pop()).join(', ')} уже выплачена. Обновите окно.` };
    const word = times.length === 1 ? 'сеанс' : (times.length < 5 ? 'сеанса' : 'сеансов');
    const [y, m, d] = rec.dateISO.split('-');
    entries.push({
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      kind: 'payroll',
      label: `ЗП ${name} — комната ${d}.${m} (${times.length} ${word})`.slice(0, 200),
      amount,
      createdAt: new Date().toISOString(),
      actor: name,
      paidGames: keys,
      room: true,
      ...(selfReported ? { selfReported: true } : {}),
    });
  }
  if (!entries.length) return { ok: true, created: [] };
  const day = await getCashoutsForDate(todayISOValue);
  await saveCashoutsForDate(todayISOValue, [...day, ...entries]);
  return { ok: true, created: entries };
}

// ── 04.11.2026: безнал за день (только для админки менеджеров) ────────────
// «День» для безнала — с 01:00 до 01:00 следующего дня по Минску: до часа
// ночи ещё показываем вчерашний день, в 01:00 счётчик начинается с нуля.
// Считается по броням этого дня (квест + комната отдыха), как наличные в
// Кассе: оплата записана в бронь при сверке/редактировании. Перенесённые
// брони не считаются (их оплата уже в брони на новой дате), комната со
// сверкой «не состоялась» — тоже.
export function nonCashBusinessDate(now = new Date()) {
  return new Date(now.getTime() + 3 * 3600 * 1000 - 3600 * 1000).toISOString().slice(0, 10);
}
export async function computeNonCashDay(now = new Date()) {
  const dateISO = nonCashBusinessDate(now);
  const res = await kvCachedRead([
    ['HGETALL', `bookings:${dateISO}`],
    ['HGETALL', `history:${dateISO}`],
    ['HGETALL', `roombookings:${dateISO}`],
  ]);
  const out = { dateISO, card: 0, erip: 0, count: 0, resetsAt: '01:00', items: [] };
  if (!res) return { ...out, error: true };
  [0, 1].forEach((i) => {
    Object.values(pairsToObject(res[i] && res[i].result)).forEach((raw) => {
      try {
        const r = JSON.parse(raw);
        if (r.type !== 'customer' || r.status === 'rescheduled') return;
        const card = toAmount(r.payCard), erip = toAmount(r.payErip);
        if (!card && !erip) return;
        out.card += card; out.erip += erip; out.count += 1;
        out.items.push({ kind: 'quest', time: r.time || '', name: r.name || '', card, erip, cancelled: i === 1 });
      } catch { /* skip */ }
    });
  });
  uniqueRoomRecords(res[2] && res[2].result).forEach((rec) => {
    const p = roomPaid(rec);
    if (!p.card && !p.erip) return;
    out.card += p.card; out.erip += p.erip; out.count += 1;
    out.items.push({ kind: 'room', time: rec.startTime || '', name: rec.name || '', card: p.card, erip: p.erip });
  });
  out.card = Math.round(out.card * 100) / 100;
  out.erip = Math.round(out.erip * 100) / 100;
  out.items.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  return out;
}

// ── 29.11.2026: день СМЕНЫ и сумма на КОНЕЦ смены ───────────────────────────
// Смена заканчивается после полуночи (последняя игра в 23:00, сверки и
// закрытие — около 00:30–01:30). Поэтому «день смены» считается до 05:00 утра
// по Минску: в 00:40 это ещё вчерашняя смена. По нему записываются сумма на
// начало смены, закрытие смены и считается вечерняя сводка.
export const SHIFT_CUTOFF_HOUR = 5;
export function shiftDateISO(now = new Date()) {
  return new Date(now.getTime() + 3 * 3600 * 1000 - SHIFT_CUTOFF_HOUR * 3600 * 1000).toISOString().slice(0, 10);
}
function minskTodayISO(now = new Date()) {
  return new Date(now.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

//   shiftend:<ISO date>  STRING, JSON array закрытий смены (обычно одно; если
//                        пересчитали ещё раз — несколько, последнее главное):
//                        [{ id, amount, expected, by, note, at }]
//                        expected — сколько по системе должно быть в кассе в
//                        момент закрытия (как у пересчёта кассы).
export async function getShiftEnds(dateISO) {
  const raw = await kv('get', `shiftend:${dateISO}`);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => x && Number.isFinite(Number(x.amount))) : [];
  } catch {
    return [];
  }
}
export async function addShiftEnd(dateISO, { amount, expected, by, note }) {
  const list = await getShiftEnds(dateISO);
  const entry = {
    id: `se${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    amount: toAmount(amount),
    expected: Math.round((Number(expected) || 0) * 100) / 100,
    by: String(by || '').trim().slice(0, 60),
    note: String(note || '').trim().slice(0, 200),
    at: new Date().toISOString(),
  };
  list.push(entry);
  const ok = await kv('set', `shiftend:${dateISO}`, JSON.stringify(list.slice(-10)), 'EX', SHIFTSTART_TTL_SECONDS);
  return ok === 'OK' ? entry : null;
}
