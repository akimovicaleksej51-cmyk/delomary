// 27.12.2026: напоминание о НЕПРОВЕДЁННОЙ СВЕРКЕ. Не роут.
//
// Сверку проводят вручную в панели персонала (manualCloseout у квеста,
// closeout у комнаты; бот-сверка выключена, см. api/_closeout.js). Если
// примерно через 30 минут после конца игры или брони комнаты сверку так и не
// провели — людям в смене приходит одно сообщение в Telegram:
//   квест   — через 90 минут после начала (игра ~60 мин + 30 мин),
//             кому: актёр/актриса в смене квеста на время игры;
//   комната — через 30 минут после времени «до»,
//             кому: люди в смене комнаты на время начала, а если смену
//             комнаты не поставили — смена квеста на это время.
// Одно напоминание на бронь (отметка sverkaReminder в брони). Если смены нет
// или никто в ней не писал боту /start — напоминание не уходит (в вечерней
// сводке Наташе такие брони и так видны как «без сверки»).
// Старые брони (просрочено больше чем на 6 часов) не трогаем — чтобы после
// включения не посыпались напоминания за прошлые дни.
//
// Запускается из задания job=roomReminders (QStash, раз в 10 минут, см.
// api/_roomreminders.js). Обычный запуск без просроченных сверок — 2 запроса
// к базе (готовый ответ из кеша).

import { kv, kvCachedRead, pairsToObject } from './_kv.js';
import { businessDateTime } from './_time.js';
import { uniqueRoomRecords, roomMin, markRoomSverkaReminder } from './_rooms.js';
import { getActorsMap, resolveActorUsernamesForSlotSync } from './_reminders.js';
import { roomShiftUsernamesAt } from './_roomreminders.js';

export const QUEST_SVERKA_AFTER_START_MIN = 90;
export const ROOM_SVERKA_AFTER_END_MIN = 30;
const MAX_LATE_MIN = 6 * 60;

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
function dayLabel(iso) { const [, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]}`; }
function at(dateISO, time) {
  const m = roomMin(time);
  return Number.isFinite(m) ? businessDateTime(dateISO, Math.floor(m / 60), m % 60).getTime() : NaN;
}
function staffLink() {
  const base = (process.env.SITE_URL || 'https://loonygames.by').replace(/\/$/, '');
  return `${base}/staff.html`;
}

export function questSverkaText(r) {
  return [
    'Не проведена сверка квеста.',
    '',
    `${dayLabel(r.dateISO)}, ${r.time} — ${r.name || 'без имени'}${r.players ? `, ${r.players} чел.` : ''}`,
    'Проведите сверку в панели персонала, чтобы деньги попали в кассу:',
    staffLink(),
  ].join('\n');
}
export function roomSverkaText(r) {
  return [
    'Не проведена сверка комнаты.',
    '',
    `${dayLabel(r.dateISO)}, ${r.startTime} до ${r.endTime} — ${r.name || 'без имени'}`,
    'Проведите сверку в панели персонала, чтобы деньги попали в кассу:',
    staffLink(),
  ].join('\n');
}

async function tg(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    const d = await r.json().catch(() => ({}));
    return !!d.ok;
  } catch { return false; }
}

// Просроченные сверки за дату: [{ kind:'quest'|'room', rec, field? }]
export function dueSverkas(dateISO, questHash, roomRaw, nowMs) {
  const out = [];
  const isDue = (dueMs) => Number.isFinite(dueMs) && nowMs >= dueMs && nowMs - dueMs <= MAX_LATE_MIN * 60000;
  Object.entries(questHash || {}).forEach(([field, raw]) => {
    let r; try { r = JSON.parse(raw); } catch { return; }
    if (!r || r.type !== 'customer' || r.status === 'cancelled' || r.status === 'rescheduled') return;
    if (r.manualCloseout && r.manualCloseout.done) return;
    if (r.sverkaReminder) return;
    const t = r.time || field;
    if (isDue(at(dateISO, t) + QUEST_SVERKA_AFTER_START_MIN * 60000)) out.push({ kind: 'quest', field, rec: { ...r, dateISO: r.dateISO || dateISO, time: t } });
  });
  uniqueRoomRecords(roomRaw).forEach((r) => {
    if (!r || r.technical || (r.closeout && r.closeout.done) || r.sverkaReminder) return;
    if (isDue(at(dateISO, r.endTime) + ROOM_SVERKA_AFTER_END_MIN * 60000)) out.push({ kind: 'room', rec: { ...r, dateISO: r.dateISO || dateISO } });
  });
  return out;
}

// Один прогон по датам (обычно сегодня и, после полуночи, вчера).
export async function runSverkaReminders(dates, now = new Date()) {
  const nowMs = now.getTime();
  const stats = { due: 0, sent: 0, noShift: 0, notRegistered: [] };
  let actors = null;
  for (const dateISO of dates) {
    // eslint-disable-next-line no-await-in-loop
    const res = await kvCachedRead([['HGETALL', `bookings:${dateISO}`], ['HGETALL', `roombookings:${dateISO}`]]);
    if (!res) continue;
    const due = dueSverkas(dateISO, pairsToObject(res[0] && res[0].result), res[1] && res[1].result, nowMs);
    stats.due += due.length;
    if (!due.length) continue;
    // eslint-disable-next-line no-await-in-loop
    const [shiftsRaw, roomShiftsRaw] = await Promise.all([kv('get', `shifts:${dateISO}`), kv('get', `roomshifts:${dateISO}`)]);
    let shifts = {}, roomShifts = {};
    try { shifts = JSON.parse(shiftsRaw || '{}') || {}; } catch { shifts = {}; }
    try { roomShifts = JSON.parse(roomShiftsRaw || '{}') || {}; } catch { roomShifts = {}; }
    // eslint-disable-next-line no-await-in-loop
    if (!actors) actors = await getActorsMap();

    for (const item of due) {
      const r = item.rec;
      let who;
      if (item.kind === 'quest') who = resolveActorUsernamesForSlotSync(shifts, r.time);
      else {
        who = roomShiftUsernamesAt(roomShifts, r.startTime);
        if (!who.length) who = resolveActorUsernamesForSlotSync(shifts, r.startTime);
      }
      if (!who.length) { stats.noShift += 1; continue; }
      const text = item.kind === 'quest' ? questSverkaText(r) : roomSverkaText(r);
      const sentTo = [];
      for (const u of who) {
        const a = actors[u];
        if (!a || !a.chatId) { if (!stats.notRegistered.includes(u)) stats.notRegistered.push(u); continue; }
        // eslint-disable-next-line no-await-in-loop
        if (await tg(a.chatId, text)) sentTo.push(u);
      }
      if (!sentTo.length) continue; // некому доставить — попробуем в следующий раз (вдруг напишут /start)
      stats.sent += sentTo.length;
      const mark = { at: new Date(nowMs).toISOString(), to: sentTo };
      if (item.kind === 'quest') {
        // свежая версия брони — вдруг её только что поменяли в админке
        // eslint-disable-next-line no-await-in-loop
        const raw = await kv('hget', `bookings:${dateISO}`, item.field);
        let fresh = null; try { fresh = JSON.parse(raw); } catch { fresh = null; }
        if (fresh && !(fresh.manualCloseout && fresh.manualCloseout.done)) {
          fresh.sverkaReminder = mark;
          // eslint-disable-next-line no-await-in-loop
          await kv('hset', `bookings:${dateISO}`, item.field, JSON.stringify(fresh));
        }
      } else {
        // eslint-disable-next-line no-await-in-loop
        await markRoomSverkaReminder(dateISO, r.bookingId, mark);
      }
    }
  }
  return stats;
}
