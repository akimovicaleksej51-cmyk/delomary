// 20.12.2026: напоминания человеку в СМЕНЕ КОМНАТЫ перед бронью комнаты.
// Не роут (файл начинается с "_").
//
// Как работает. Расписание QStash (cron, раз в 10 минут с 09:00 до 01:59 по
// Минску) дёргает /api/internal-jobs?job=roomReminders. Задание смотрит брони
// комнаты на сегодня: у каждой брони гостей, до начала которой осталось
// 90 минут или меньше, ищет, кто в смене комнаты (roomshifts:<date>, см.
// api/admin/shifts.js) на время начала, и шлёт им в Telegram напоминание.
// Кому уже отправлено — записано в брони (roomReminders: { ник: время }),
// повторно не шлём. Если смену поставили или поменяли позже — новый человек
// получит напоминание при следующем запуске (если до начала ещё есть время).
//
// Так проще и надёжнее, чем планировать отдельное сообщение на каждую бронь:
// не нужно ничего пересчитывать при переносе, отмене, смене времени или
// смены — задание каждый раз смотрит на то, что есть сейчас.
//
// Расписание создаётся само (ensureRoomReminderSchedule): при ежедневной
// проверке (job=sweep) и при сохранении смены комнаты. Нужны те же
// переменные, что у напоминаний квеста: QSTASH_TOKEN, SITE_URL,
// REMINDER_WEBHOOK_SECRET, TELEGRAM_BOT_TOKEN.
//
// Человек должен один раз написать боту /start (как актёры квеста) — иначе
// написать ему некуда.

import { kv, kvCachedRead } from './_kv.js';
import { todayISO, businessDateTime } from './_time.js';
import { roomKey, uniqueRoomRecords, roomMin, markRoomReminders } from './_rooms.js';
import { getActorsMap } from './_reminders.js';

export const ROOM_REMINDER_LEAD_MINUTES = 90;
export const ROOM_SHIFT_SLOTS = ['room-1', 'room-2'];
const SCHEDULE_ID = 'room-reminders';
// QStash считает cron в UTC: 06:00–22:59 UTC = 09:00–01:59 по Минску.
// 27.12.2026: продлено до 02:00 ночи (было до 22:00) — то же задание теперь
// напоминает о непроведённых сверках (api/_sverkareminders.js), а поздние
// игры и брони комнаты заканчиваются после полуночи.
const SCHEDULE_CRON = '*/10 6-22 * * *';

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
function dayLabel(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}, ${WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`;
}
function sessWord(n) {
  const a = n % 10, b = n % 100;
  return `${n} ${a === 1 && b !== 11 ? 'сеанс' : (a >= 2 && a <= 4 && (b < 12 || b > 14)) ? 'сеанса' : 'сеансов'}`;
}

// Кто в смене комнаты на время `time` в этот день (ники, без повторов).
export function roomShiftUsernamesAt(roomShifts, time) {
  const out = [];
  ROOM_SHIFT_SLOTS.forEach((slot) => {
    const s = roomShifts && roomShifts[slot];
    if (s && s.actorUsername && s.start <= time && time < s.end && !out.includes(s.actorUsername)) out.push(s.actorUsername);
  });
  return out;
}

export function roomReminderText(rec, minutesLeft) {
  const n = Number(rec.sessions || rec.hours) || 0;
  const lines = [
    `Напоминание: через ${minutesLeft} мин бронь комнаты Loony Room.`,
    '',
    `${dayLabel(rec.dateISO)} · ${rec.startTime} до ${rec.endTime}${n ? ` (${sessWord(n)})` : ''}`,
    `Гость: ${rec.name || 'без имени'}${rec.phone ? `, ${rec.phone}` : ''}`,
    rec.hostGameLabel ? `Ведущий: ${rec.hostGameLabel}` : null,
    rec.comment ? `Комментарий гостя: ${rec.comment}` : null,
    Array.isArray(rec.notes) && rec.notes.length ? `Комментарии менеджеров: ${rec.notes.map((x) => x.text).join(' | ')}` : null,
    rec.price !== undefined && rec.price !== '' ? `Цена: ${rec.price} Br` : null,
  ];
  return lines.filter((l) => l !== null).join('\n');
}

async function sendTelegram(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    const data = await r.json().catch(() => ({}));
    if (!data.ok) console.error('Комната, напоминание: Telegram API error:', data);
    return !!data.ok;
  } catch (err) {
    console.error('Комната, напоминание: Telegram недоступен:', err);
    return false;
  }
}

// Одно прохождение. Возвращает { checked, due, sent, noShift, notRegistered }.
export async function runRoomReminders(now = new Date()) {
  const dateISO = todayISO();
  const res = await kvCachedRead([['HGETALL', roomKey(dateISO)]]);
  const recs = uniqueRoomRecords(res && res[0] && res[0].result);
  const nowMs = now.getTime();
  const due = recs.filter((r) => {
    if (!r || r.technical || !r.startTime) return false;
    const m = roomMin(r.startTime);
    if (!Number.isFinite(m)) return false;
    const left = (businessDateTime(dateISO, Math.floor(m / 60), m % 60).getTime() - nowMs) / 60000;
    return left > 0 && left <= ROOM_REMINDER_LEAD_MINUTES;
  });
  const stats = { checked: recs.length, due: due.length, sent: 0, noShift: 0, notRegistered: [] };
  if (!due.length) return stats; // обычный случай — дальше базу не трогаем

  let roomShifts = {};
  try { roomShifts = JSON.parse((await kv('get', `roomshifts:${dateISO}`)) || '{}') || {}; } catch { roomShifts = {}; }
  const actors = await getActorsMap();

  for (const rec of due) {
    const who = roomShiftUsernamesAt(roomShifts, rec.startTime);
    if (!who.length) { stats.noShift += 1; continue; }
    const already = rec.roomReminders && typeof rec.roomReminders === 'object' ? rec.roomReminders : {};
    const m = roomMin(rec.startTime);
    const left = Math.max(1, Math.round((businessDateTime(dateISO, Math.floor(m / 60), m % 60).getTime() - nowMs) / 60000));
    const sentNow = {};
    for (const u of who) {
      if (already[u]) continue;
      const a = actors[u];
      if (!a || !a.chatId) { if (!stats.notRegistered.includes(u)) stats.notRegistered.push(u); continue; }
      // eslint-disable-next-line no-await-in-loop
      if (await sendTelegram(a.chatId, roomReminderText(rec, left))) { sentNow[u] = new Date().toISOString(); stats.sent += 1; }
    }
    if (Object.keys(sentNow).length) {
      // eslint-disable-next-line no-await-in-loop
      await markRoomReminders(dateISO, rec.bookingId, sentNow);
    }
  }
  return stats;
}

// Создаёт или обновляет расписание QStash (один и тот же id — дублей не будет).
// force:false — не чаще раза в 6 дней (метка в базе), чтобы не дёргать QStash
// при каждом сохранении смены.
export async function ensureRoomReminderSchedule({ force = false } = {}) {
  const token = process.env.QSTASH_TOKEN;
  const siteUrl = process.env.SITE_URL;
  const secret = process.env.REMINDER_WEBHOOK_SECRET;
  if (!token || !siteUrl || !secret) return { ok: false, reason: 'not-configured' };
  if (!force && (await kv('get', 'roomremsched:v2'))) return { ok: true, skipped: true };
  const destination = `${siteUrl.replace(/\/$/, '')}/api/internal-jobs?job=roomReminders`;
  try {
    const r = await fetch(`https://qstash.upstash.io/v2/schedules/${destination}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Upstash-Cron': SCHEDULE_CRON,
        'Upstash-Schedule-Id': SCHEDULE_ID,
        'Upstash-Forward-X-Reminder-Secret': secret,
      },
      body: '{}',
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('QStash schedule failed:', data); return { ok: false, error: data }; }
    await kv('set', 'roomremsched:v2', '1', 'EX', 6 * 24 * 3600);
    return { ok: true, scheduleId: data.scheduleId || SCHEDULE_ID };
  } catch (err) {
    console.error('QStash недоступен:', err);
    return { ok: false };
  }
}
