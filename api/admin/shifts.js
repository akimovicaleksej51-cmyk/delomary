// Serverless function (Vercel Node.js runtime).
// Admin-only endpoint for the weekly actor-shift schedule that drives
// Telegram reminders (see api/_reminders.js for the full data model and
// api/telegram-webhook.js for how an actor's username becomes messageable).
// Same auth pattern as api/admin/bookings.js: every request needs the
// X-Admin-Password header, rate-limited per IP.
//
// Every day has exactly 4 fixed slots (SHIFT_SLOTS in api/_reminders.js):
// two for an actor, two for an actress. The admin panel always shows all
// 4 rows for every visible day — there's no open-ended "add a shift" list,
// just filling in (or clearing) one of the 4 slots.
//
// GET  ?from=<ISO date>&days=<n>
//   Returns { shifts: { '<ISO date>': { 'actor-1': {start,end,actorUsername}, ... } },
//             actors: { '<username>': { displayName, registered: bool } } }
//   for `days` consecutive dates starting at `from` (default 14, max 31).
//   A day with nothing filled in simply has {} — missing slots aren't sent.
//   `actors` only exposes displayName/registered — never the chat id.
//
// POST body.action:
//   { action:'setSlot', dateISO, slot, start, end, actorUsername }
//       Fills in one of the 4 slots for that date (slot must be one of
//       SHIFT_SLOTS). Send start/end/actorUsername all empty to CLEAR that
//       slot instead (removes it from that date's schedule). Also
//       BACKFILLS: any booking already on this date that falls inside the
//       new slot's time range, and doesn't yet have a reminder/sverka
//       scheduled for this performer, gets one scheduled right now — see
//       resyncShiftAssignments() below. This matters a lot in practice: if a
//       booking gets entered (from the site or the admin panel) BEFORE the
//       shift for that time is assigned, scheduleReminder()/
//       scheduleGameCloseout() find no performer yet and schedule nothing
//       — and without this backfill, that booking's sverka would only ever
//       get caught by the once-a-day cron sweep (api/internal-jobs.js (?job=sweep)),
//       which could be many hours after the game already happened. Setting
//       the shift (even just re-saving the same slot) now immediately
//       fixes that instead of waiting on the sweep.
//   { action:'runCloseoutNow', dateISO, slot }
//       Manually sends the sverka right now for every booking in that
//       (date, slot) shift that hasn't been sent one yet — regardless of
//       whether each booking's own 60-minutes-after-start automatic QStash
//       job has already fired. See runCloseoutForSlot() in
//       api/_closeout.js (each shift's actual per-booking sverka timing is
//       now set independently by scheduleGameCloseout() when the booking
//       is created — this button doesn't change that schedule, it's purely
//       "send anything still pending, right now"). Only (re)sends for
//       bookings that don't already have a reply/awaiting status, so it's
//       always safe to click again.
//   { action:'cancelCloseoutForSlot', dateISO, slot }
//       Undoes an ALREADY-COMPLETED sverka (closeoutStatus 'confirmed' or
//       'edited') for every booking that (date, slot) shift's actor covers
//       — the whole-shift counterpart of api/admin/bookings.js's
//       'cancelCloseout' (which does one booking at a time from its own
//       card). See cancelCloseoutForSlot() in api/_closeout.js for exactly
//       which fields get cleared. Bookings still 'awaiting' a reply, or
//       with no sverka yet, are left alone. Doesn't resend anything — use
//       'runCloseoutNow' (the "Сверка сейчас" button) afterwards for that.

import { withErrorAlerts } from '../_errnotify.js'; // 20.12.2026: ошибки 5xx — Лёше в Telegram
import { kv } from '../_kv.js';
import { getShiftsForDate, saveShiftsForDate, getActorsMap, SHIFT_SLOTS, scheduleReminder, cancelReminder, resolveActorUsernamesForSlotSync } from '../_reminders.js';
import { getActorNames, setActorName, cleanUsername } from '../_names.js';
import { ensureRoomReminderSchedule } from '../_roomreminders.js';

// ── 20.12.2026: СМЕНЫ КОМНАТЫ (Loony Room) ──────────────────────────────────
// Отдельно от смен квеста — те управляют напоминаниями и сверками актёров, а
// эти просто показывают, кто работает в комнате. Два фиксированных места в
// день, как у квеста:
//   roomshifts:<ISO date>  STRING, JSON { 'room-1': { start, end, actorUsername }, 'room-2': … }
// Люди — те же, что в списке сотрудников (ник Telegram → имя).
export const ROOM_SHIFT_SLOTS = ['room-1', 'room-2'];
const ROOM_SHIFTS_TTL_SECONDS = 60 * 60 * 24 * 120;
async function getRoomShiftsForDate(dateISO) {
  const raw = await kv('get', `roomshifts:${dateISO}`);
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch { return {}; }
}
async function saveRoomShiftsForDate(dateISO, map) {
  const key = `roomshifts:${dateISO}`;
  if (!Object.keys(map).length) { await kv('del', key); return; }
  await kv('set', key, JSON.stringify(map), 'EX', ROOM_SHIFTS_TTL_SECONDS);
}
import { runCloseoutForSlot, cancelCloseoutForSlot, scheduleGameCloseout, cancelGameCloseout } from '../_closeout.js';
import { getClientIp, checkRateLimit, recordFailedAttempt, clearAttempts, retryAfterMinutesLabel, safeEqual } from '../_ratelimit.js';
import { todayISO, businessDateTime } from '../_time.js';

// 11.10.2026: после ЛЮБОГО изменения смены (поменяли человека, время, очистили
// слот, «Поменять» в панели актёров) пересобираем, кто ведёт каждую бронь
// этого дня — по ВСЕМ броням дня, а не только по попавшим в новый промежуток:
//   • у кого смену забрали — его напоминание и сверка отменяются в QStash
//     (раньше они оставались, и уведомление приходило прошлому человеку,
//     а в карточке брони так и висел он);
//   • новому человеку напоминание и сверка планируются сразу;
//   • если время напоминания уже прошло — новый человек всё равно виден в
//     карточке (с пометкой «не отправлено — время прошло»).
// Брони, которые уже прошли, не трогаем — там «кто вёл игру» решает сверка.
async function resyncShiftAssignments(dateISO, shiftsMap) {
  const hashKey = `bookings:${dateISO}`;
  const raw = await kv('hgetall', hashKey);
  if (!Array.isArray(raw) || !raw.length) return 0;
  const nowMs = Date.now();
  let changed = 0;
  await Promise.all(Array.from({ length: Math.floor(raw.length / 2) }, (_, i) => i).map(async (i) => {
    const field = raw[i * 2];
    let record;
    try { record = JSON.parse(raw[i * 2 + 1]); } catch { return; }
    if (!record || record.type !== 'customer') return;
    if (record.status === 'cancelled' || record.status === 'rescheduled') return;
    const time = record.time || field;
    const startAt = businessDateTime(dateISO, Number(time.slice(0, 2)), Number(time.slice(3, 5)) || 0);
    if (!startAt || startAt.getTime() <= nowMs) return; // игра уже началась/прошла

    const current = resolveActorUsernamesForSlotSync(shiftsMap, time);
    const oldRem = Array.isArray(record.reminders) ? record.reminders : [];
    const oldClo = Array.isArray(record.closeouts) ? record.closeouts : [];
    const goneRem = oldRem.filter((r) => r && !current.includes(r.actorUsername));
    const goneClo = oldClo.filter((c) => c && !current.includes(c.actorUsername));
    await Promise.all([cancelReminder({ reminders: goneRem }), cancelGameCloseout({ closeouts: goneClo })]);

    const base = {
      ...record, dateISO: record.dateISO || dateISO, time,
      reminders: oldRem.filter((r) => r && current.includes(r.actorUsername)),
      closeouts: oldClo.filter((c) => c && current.includes(c.actorUsername)),
    };
    const [remPatch, cloPatch] = await Promise.all([scheduleReminder(base), scheduleGameCloseout(base)]);
    let reminders = remPatch.reminders || base.reminders;
    const closeouts = cloPatch.closeouts || base.closeouts;
    // Кого назначили, но напоминание поставить не удалось (время уже прошло и т.п.) —
    // всё равно показываем в карточке, чтобы там был актуальный человек.
    const reminderTimePassed = startAt.getTime() - 90 * 60 * 1000 <= nowMs;
    current.forEach((u) => {
      if (!reminders.some((r) => r && r.actorUsername === u)) {
        reminders = [...reminders, { actorUsername: u, status: reminderTimePassed ? 'missed' : 'pending' }];
      }
    });
    const before = JSON.stringify([oldRem, oldClo]);
    const after = JSON.stringify([reminders, closeouts]);
    if (before === after) return;
    const updated = { ...record, reminders };
    if (closeouts.length || oldClo.length) updated.closeouts = closeouts;
    await kv('hset', hashKey, field, JSON.stringify(updated));
    changed += 1;
  }));
  return changed;
}

function checkAuth(req) {
  const adminPassword = process.env.ADMIN_PASSWORD;
  const provided = req.headers['x-admin-password'];
  return Boolean(adminPassword) && typeof provided === 'string' && safeEqual(provided, adminPassword);
}

function isValidDateISO(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

function isValidHHMM(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

function isoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// 01.01.2027: РАЗОВО, по просьбе владельца — убрать Матвея из списка
// сотрудников. Срабатывает один раз (ключ ниже — и отметка, и копия записи на
// случай возврата); если подходящих людей не ровно один — ничего не трогаем.
// Смены и история игр не меняются. После срабатывания блок можно удалить.
const REMOVED_KEY = 'removedActor:matvey-20270101';
async function removeMatveyOnce(actors, actorsRaw) {
  try {
    const found = Object.keys(actors).filter((u) => /^(матвей|матвій|matve[iy]|matvej)(\s|$)/i.test(String(actors[u].name || actors[u].displayName).trim()));
    if (found.length !== 1) return;
    const u = found[0];
    const copy = JSON.stringify({ username: u, name: actors[u].name, record: actorsRaw[u] || null, removedAt: Date.now() });
    if ((await kv('set', REMOVED_KEY, copy, 'NX')) !== 'OK') {
      // уже убирали: скрыть только при одновременной загрузке двух окон,
      // а если человека позже добавят снова — он останется
      const prev = JSON.parse((await kv('get', REMOVED_KEY)) || 'null');
      if (prev && prev.username === u && Date.now() - prev.removedAt < 30000) delete actors[u];
      return;
    }
    await Promise.all([kv('hdel', 'actors', u), kv('hdel', 'actorNames', u)]);
    delete actors[u];
  } catch (err) { console.error('removeMatveyOnce failed:', err); }
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  const ip = getClientIp(req);
  const rate = await checkRateLimit(ip);
  if (rate.limited) {
    return res.status(429).json({
      error: `Слишком много попыток входа. Попробуйте снова через ${retryAfterMinutesLabel(rate.retryAfterSeconds)}`,
    });
  }
  if (!checkAuth(req)) {
    await recordFailedAttempt(ip);
    return res.status(401).json({ error: 'Неверный пароль.' });
  }
  await clearAttempts(ip);

  if (req.method === 'GET') {
    const fromISO = isValidDateISO(req.query && req.query.from) ? req.query.from : todayISO();
    let days = parseInt((req.query && req.query.days) || '14', 10);
    if (!Number.isFinite(days) || days < 1) days = 14;
    days = Math.min(days, 31);

    const [y, m, d] = fromISO.split('-').map(Number);
    const start = new Date(y, m - 1, d);
    const dates = [];
    for (let i = 0; i < days; i++) {
      const dd = new Date(start);
      dd.setDate(start.getDate() + i);
      dates.push(isoDate(dd));
    }

    const shiftsByDate = {};
    const roomShiftsByDate = {};
    await Promise.all(dates.map(async (iso) => {
      const [q, r] = await Promise.all([getShiftsForDate(iso), getRoomShiftsForDate(iso)]);
      shiftsByDate[iso] = q;
      roomShiftsByDate[iso] = r;
    }));

    const [actorsRaw, names] = await Promise.all([getActorsMap(), getActorNames()]);
    const actors = {};
    Object.entries(actorsRaw).forEach(([username, info]) => {
      actors[username] = { displayName: info.displayName || '', name: names[username] || '', tgName: info.tgName || '', registered: Boolean(info.chatId) };
    });
    // 07.10.2026: люди, у которых есть имя, но которые ещё не писали боту, —
    // тоже в списке (их можно ставить в смену; напоминания пойдут после /start).
    Object.entries(names).forEach(([username, name]) => {
      if (!actors[username]) actors[username] = { displayName: name, name, tgName: '', registered: false };
    });

    await removeMatveyOnce(actors, actorsRaw);

    return res.status(200).json({ shifts: shiftsByDate, roomShifts: roomShiftsByDate, actors });
  }

  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { body = {}; }
    }
    body = body || {};

    // 20.12.2026: смена комнаты — { action:'setRoomSlot', dateISO, slot:'room-1'|'room-2', start, end, actorUsername }
    // Все три поля пустые — убрать смену; человек необязателен (свободная смена).
    if (body.action === 'setRoomSlot') {
      const cleanDateISO = isValidDateISO(body.dateISO) ? body.dateISO : '';
      const slot = typeof body.slot === 'string' ? body.slot : '';
      if (!cleanDateISO || !ROOM_SHIFT_SLOTS.includes(slot)) return res.status(400).json({ error: 'Некорректная дата или смена.' });
      const start = isValidHHMM(body.start) ? body.start : '';
      const end = isValidHHMM(body.end) ? body.end : '';
      const who = typeof body.actorUsername === 'string' ? body.actorUsername.trim().replace(/^@/, '').toLowerCase().slice(0, 40) : '';
      const map = await getRoomShiftsForDate(cleanDateISO);
      if (!start && !end && !who) {
        delete map[slot];
      } else {
        if (!start || !end) return res.status(400).json({ error: 'Укажите время начала и конца — или очистите все поля, чтобы убрать смену.' });
        if (end <= start) return res.status(400).json({ error: 'Время окончания должно быть позже начала.' });
        map[slot] = { start, end, actorUsername: who };
      }
      await saveRoomShiftsForDate(cleanDateISO, map);
      // напоминания комнаты работают по расписанию QStash — убедимся, что оно есть
      try { await ensureRoomReminderSchedule(); } catch { /* не критично: ежедневная проверка создаст */ }
      return res.status(200).json({ ok: true, roomShifts: map });
    }

    if (body.action === 'setSlot') {
      const cleanDateISO = isValidDateISO(body.dateISO) ? body.dateISO : '';
      const slot = typeof body.slot === 'string' ? body.slot : '';
      if (!cleanDateISO || !SHIFT_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'Некорректная дата или смена.' });
      }

      const cleanStart = isValidHHMM(body.start) ? body.start : '';
      const cleanEnd = isValidHHMM(body.end) ? body.end : '';
      const cleanActor = typeof body.actorUsername === 'string'
        ? body.actorUsername.trim().replace(/^@/, '').toLowerCase().slice(0, 40)
        : '';

      const shiftsMap = await getShiftsForDate(cleanDateISO);

      // All three fields blank → clear this slot instead of setting it.
      if (!cleanStart && !cleanEnd && !cleanActor) {
        delete shiftsMap[slot];
        await saveShiftsForDate(cleanDateISO, shiftsMap);
        const resynced = await resyncShiftAssignments(cleanDateISO, shiftsMap);
        return res.status(200).json({ ok: true, shifts: shiftsMap, resynced });
      }

      // 29.09.2026: actorUsername used to be REQUIRED alongside start/end —
      // the only way to remove a person already assigned to a slot was to
      // wipe the whole slot (start+end too), losing the time range the
      // owner had already set up for it. That made "this actor can't make
      // it, find someone else for the same window" impossible without
      // retyping the times from scratch. actorUsername is now optional: a
      // slot can be "vacant" (start+end set, nobody assigned yet). Every
      // consumer of shift data already only acts on a slot when
      // s.actorUsername is truthy (resolveActorUsernamesForSlotSync in
      // api/_reminders.js, resolveWorkedField in api/telegram-webhook.js,
      // canRunNow in admin.html hiding the sverka buttons for an empty
      // slot) — so a vacant slot safely sends no reminders/sverka and
      // credits no one's game count, without needing any other change.
      if (!cleanStart || !cleanEnd) {
        return res.status(400).json({ error: 'Укажите время начала и конца — или очистите все поля (включая username), чтобы убрать смену целиком.' });
      }
      if (cleanEnd <= cleanStart) {
        return res.status(400).json({ error: 'Время окончания должно быть позже начала.' });
      }

      shiftsMap[slot] = { start: cleanStart, end: cleanEnd, actorUsername: cleanActor };
      await saveShiftsForDate(cleanDateISO, shiftsMap);
      // Note: sverka (closeout) scheduling is no longer tied to shift
      // start/end times at all — each individual booking schedules its own
      // sverka 60 minutes after ITS game starts (scheduleGameCloseout() in
      // api/_closeout.js, called from api/book.js and
      // api/admin/bookings.js). Saving a shift here only affects who gets
      // reminders/sverka messages for bookings in this time window, not
      // when those messages fire — EXCEPT for bookings that already exist
      // on this date and missed their scheduling because no shift covered
      // them yet at the time they were made. resyncShiftAssignments() catches
      // those up immediately instead of leaving them for tomorrow's cron.
      const resynced = await resyncShiftAssignments(cleanDateISO, shiftsMap);

      return res.status(200).json({ ok: true, shifts: shiftsMap, resynced });
    }

    // 07.10.2026: имя сотрудника для ника (пустое имя — вернуть по умолчанию)
    if (body.action === 'setActorName') {
      const username = cleanUsername(body.username);
      if (!username || !/^[a-z0-9_]{3,40}$/.test(username)) {
        return res.status(400).json({ error: 'Укажите ник в Telegram (латиница, цифры, _).' });
      }
      await setActorName(username, typeof body.name === 'string' ? body.name : '');
      return res.status(200).json({ ok: true, names: await getActorNames() });
    }

    if (body.action === 'runCloseoutNow') {
      const cleanDateISO = isValidDateISO(body.dateISO) ? body.dateISO : '';
      const slot = typeof body.slot === 'string' ? body.slot : '';
      if (!cleanDateISO || !SHIFT_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'Некорректная дата или смена.' });
      }
      try {
        const result = await runCloseoutForSlot(cleanDateISO, slot);
        return res.status(200).json(result);
      } catch (err) {
        console.error('runCloseoutNow failed:', err);
        return res.status(500).json({ ok: false, error: 'Не удалось выполнить сверку — ошибка сервера.' });
      }
    }

    if (body.action === 'cancelCloseoutForSlot') {
      const cleanDateISO = isValidDateISO(body.dateISO) ? body.dateISO : '';
      const slot = typeof body.slot === 'string' ? body.slot : '';
      if (!cleanDateISO || !SHIFT_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'Некорректная дата или смена.' });
      }
      try {
        const result = await cancelCloseoutForSlot(cleanDateISO, slot);
        return res.status(200).json(result);
      } catch (err) {
        console.error('cancelCloseoutForSlot failed:', err);
        return res.status(500).json({ ok: false, error: 'Не удалось отменить сверку — ошибка сервера.' });
      }
    }

    return res.status(400).json({ error: 'Неизвестное действие.' });
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'Method not allowed' });
}

export default withErrorAlerts('admin/shifts', handler);
