// 27.12.2026: напоминание Наташе, что СМЕНЫ НЕ РАССТАВЛЕНЫ. Не роут.
//
// Раз в день около 10:00 по Минску (из задания job=roomReminders, QStash)
// проверяются ближайшие 7 дней, начиная с сегодняшнего:
//   квест   — день, где в сменах никого нет (нет ни одной смены с человеком),
//             и брони, на время которых нет актёра или нет актрисы
//             (спектакль на двоих — нужны оба);
//   комната — брони гостей, на время начала которых нет человека в смене
//             комнаты.
// Дни (и часы), закрытые техническими бронями, смены не требуют: квест
// считается «без смен» только если в этот день остался хотя бы один сеанс,
// не закрытый технической бронью (а сегодня — ещё не начавшийся). Брони
// гостей проверяются всегда. Технические брони комнаты смены не требуют.
// Если что-то не расставлено — Наташе (SUMMARY_RECIPIENTS в api/_summary.js)
// уходит одно сообщение со списком. Когда всё расставлено — ничего не
// приходит. Не чаще раза в день (метка shiftremind:<дата>).

import { kv, kvPipeline, pairsToObject } from './_kv.js';
import { todayISO } from './_time.js';
import { uniqueRoomRecords } from './_rooms.js';
import { notifyOwner } from './_summary.js';
import { escapeTgHtml } from './_telegram.js';
import { roomShiftUsernamesAt } from './_roomreminders.js';
import { slotsFor } from './_pricing.js';

export const SHIFT_CHECK_DAYS = 7;
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
function dayLabel(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}, ${WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`;
}
function plusDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function parse(raw) { try { const o = JSON.parse(raw || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }

const covers = (s, time) => s && s.actorUsername && s.start <= time && time < s.end;

// Проблемы одного дня: { dateISO, questEmpty, questGaps:[{time, missing:[...]}], roomGaps:[{time,name}] } или null
export function dayProblems(dateISO, shifts, roomShifts, questHash, roomRaw, nowMinskTime = '') {
  const hasAnyQuest = ['actor-1', 'actor-2', 'actress-1', 'actress-2'].some((k) => shifts[k] && shifts[k].actorUsername);
  // 27.12.2026: сеансы, закрытые техническими бронями, смены не требуют
  const technicalTimes = new Set();
  Object.entries(questHash || {}).forEach(([field, raw]) => {
    let r; try { r = JSON.parse(raw); } catch { return; }
    if (r && r.type === 'technical') technicalTimes.add(r.time || field);
  });
  const openSlots = slotsFor(dateISO).filter((t) => !technicalTimes.has(t) && !(nowMinskTime && t <= nowMinskTime));
  const questGaps = [];
  Object.entries(questHash || {}).forEach(([field, raw]) => {
    let r; try { r = JSON.parse(raw); } catch { return; }
    if (!r || r.type !== 'customer' || r.status === 'cancelled' || r.status === 'rescheduled') return;
    const t = r.time || field;
    if (nowMinskTime && t <= nowMinskTime) return; // игра уже идёт или прошла
    const missing = [];
    if (!covers(shifts['actor-1'], t) && !covers(shifts['actor-2'], t)) missing.push('актёра');
    if (!covers(shifts['actress-1'], t) && !covers(shifts['actress-2'], t)) missing.push('актрисы');
    if (missing.length) questGaps.push({ time: t, missing });
  });
  const roomGaps = [];
  uniqueRoomRecords(roomRaw).forEach((r) => {
    if (!r || r.technical || !r.startTime) return;
    if (nowMinskTime && r.startTime <= nowMinskTime) return;
    if (!roomShiftUsernamesAt(roomShifts, r.startTime).length) roomGaps.push({ time: r.startTime, name: r.name || '' });
  });
  questGaps.sort((a, b) => a.time.localeCompare(b.time));
  roomGaps.sort((a, b) => a.time.localeCompare(b.time));
  const questEmpty = !hasAnyQuest && (openSlots.length > 0 || questGaps.length > 0);
  if (!questEmpty && !questGaps.length && !roomGaps.length) return null;
  return { dateISO, questEmpty, questGaps, roomGaps };
}

export function shiftReminderText(problems) {
  const base = (process.env.SITE_URL || 'https://loonygames.by').replace(/\/$/, '');
  const lines = ['<b>СМЕНЫ НЕ РАССТАВЛЕНЫ</b>', 'Ближайшие 7 дней:', ''];
  problems.forEach((p) => {
    lines.push(`<b>${escapeTgHtml(dayLabel(p.dateISO))}</b>`);
    if (p.questEmpty) lines.push(`• Квест: смен нет${p.questGaps.length ? ` (броней: ${p.questGaps.length})` : ''}`);
    else if (p.questGaps.length) {
      p.questGaps.forEach((g) => lines.push(`• Квест ${escapeTgHtml(g.time)}: нет ${g.missing.join(' и ')}`));
    }
    p.roomGaps.forEach((g) => lines.push(`• Комната ${escapeTgHtml(g.time)}${g.name ? ` (${escapeTgHtml(g.name)})` : ''}: нет смены комнаты`));
    lines.push('');
  });
  lines.push(`Расставить: ${base}/admin.html → «Смены и напоминания».`);
  lines.push('<i>Напоминание будет приходить раз в день, пока всё не расставлено.</i>');
  return lines.join('\n');
}

// { ok, problems, sent?, skipped? }. once:true — не чаще раза в день.
export async function checkShiftsAndRemind({ once = true, now = new Date() } = {}) {
  const today = todayISO();
  const dates = Array.from({ length: SHIFT_CHECK_DAYS }, (_, i) => plusDays(today, i));
  const cmds = [];
  dates.forEach((d) => {
    cmds.push(['GET', `shifts:${d}`], ['GET', `roomshifts:${d}`], ['HGETALL', `bookings:${d}`], ['HGETALL', `roombookings:${d}`]);
  });
  const res = await kvPipeline(cmds);
  if (!Array.isArray(res)) return { ok: false, error: 'База не ответила' };
  const nowTime = new Date(now.getTime() + 3 * 3600 * 1000).toISOString().slice(11, 16);
  const problems = [];
  dates.forEach((d, i) => {
    const g = (j) => res[i * 4 + j] && res[i * 4 + j].result;
    const p = dayProblems(d, parse(g(0)), parse(g(1)), pairsToObject(g(2)), g(3), d === today ? nowTime : '');
    if (p) problems.push(p);
  });
  if (!problems.length) return { ok: true, problems: 0 };
  if (once) {
    const first = await kv('set', `shiftremind:${today}`, '1', 'NX', 'EX', 30 * 3600);
    if (first !== 'OK') return { ok: true, problems: problems.length, skipped: true };
  }
  const out = await notifyOwner(shiftReminderText(problems));
  if (once && !out.ok) await kv('del', `shiftremind:${today}`); // не дошло — попробуем через 10 минут
  return { ok: out.ok, problems: problems.length, sent: out.sent, missing: out.missing };
}
