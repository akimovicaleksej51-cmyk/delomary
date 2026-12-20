// 20.12.2026: SMS гостям с просьбой оставить отзыв на Яндекс Картах.
// Не роут (файл начинается с "_").
//
// Каждый день около 12:00 по Минску (из задания job=roomReminders, которое
// QStash запускает каждые 10 минут — см. api/_roomreminders.js) берутся брони
// ВЧЕРАШНЕГО дня — квест и комната — и гостям, у которых игра/комната
// состоялась (сверка проведена и не отмечено «не состоялась»), уходит одна
// SMS от LOONY.BY:
//   «Спасибо за игру в «Дело Мэри»! Будем рады отзыву: loonygames.by/otzyv»
//   «Спасибо, что были в Loony Room! Будем рады отзыву: loonygames.by/otzyv»
// Ссылка loonygames.by/otzyv ведёт на страницу отзывов на Яндекс Картах
// (переадресация в vercel.json) — так SMS укладывается в одну часть.
//
// Один телефон получает такую SMS не чаще раза в 60 дней (кто пришёл и на
// квест, и в комнату — получит одну). Без сверки, техническим броням и
// отменённым — не шлём. Все отправки видны в журнале SMS в админке.
// Выключить: REVIEW_SMS_ENABLED = false ниже.

import { kv, kvPipeline, pairsToObject } from './_kv.js';
import { uniqueRoomRecords } from './_rooms.js';
import { sendSms, logSms, isSmsConfigured, normalizePhoneForRocketSms, isValidByPhone } from './_sms.js';

export const REVIEW_SMS_ENABLED = true;
export const REVIEW_URL = 'https://yandex.by/maps/org/loony_games/9967372788/reviews/';
export const REVIEW_SHORT = 'loonygames.by/otzyv';
export const REVIEW_SMS_QUEST = `Спасибо за игру в «Дело Мэри»! Будем рады отзыву: ${REVIEW_SHORT}`;
export const REVIEW_SMS_ROOM = `Спасибо, что были в Loony Room! Будем рады отзыву: ${REVIEW_SHORT}`;
const PER_PHONE_DAYS = 60;
const MAX_PER_RUN = 60;

// Кому писать за день dateISO: [{ phone, kind:'квест'|'комната', text, name, time }]
export function reviewCandidates(dateISO, questHash, roomHashRaw) {
  const out = [];
  Object.values(questHash || {}).forEach((raw) => {
    let r; try { r = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return; }
    if (!r || r.type !== 'customer' || r.status === 'cancelled' || r.status === 'rescheduled') return;
    const mc = r.manualCloseout;
    if (!(mc && mc.done) || mc.played === false) return;
    out.push({ phone: r.phone, kind: 'квест', text: REVIEW_SMS_QUEST, name: r.name || '', time: r.time || '' });
  });
  uniqueRoomRecords(roomHashRaw).forEach((r) => {
    if (!r || r.technical) return;
    const c = r.closeout;
    if (!(c && c.done) || c.played === false) return;
    out.push({ phone: r.phone, kind: 'комната', text: REVIEW_SMS_ROOM, name: r.name || '', time: r.startTime || '' });
  });
  // один телефон — одна SMS (квест важнее)
  const seen = new Set();
  return out.filter((x) => {
    const p = normalizePhoneForRocketSms(x.phone);
    if (!isValidByPhone(p) || seen.has(p)) return false;
    seen.add(p); x.phone = p; return true;
  });
}

// { ok, dateISO, candidates, sent, skipped, failed } — один прогон за день.
export async function sendReviewSmsForDate(dateISO) {
  if (!REVIEW_SMS_ENABLED) return { ok: true, disabled: true };
  if (!isSmsConfigured()) return { ok: false, error: 'NOT_CONFIGURED' };
  const first = await kv('set', `reviewrun:${dateISO}`, '1', 'NX', 'EX', 3 * 24 * 3600);
  if (first !== 'OK') return { ok: true, alreadyDone: true };
  const res = await kvPipeline([['HGETALL', `bookings:${dateISO}`], ['HGETALL', `roombookings:${dateISO}`]]);
  if (!Array.isArray(res)) { await kv('del', `reviewrun:${dateISO}`); return { ok: false, error: 'База не ответила' }; }
  const list = reviewCandidates(dateISO, pairsToObject(res[0] && res[0].result), res[1] && res[1].result).slice(0, MAX_PER_RUN);
  const stats = { ok: true, dateISO, candidates: list.length, sent: 0, skipped: 0, failed: 0 };
  for (const x of list) {
    // eslint-disable-next-line no-await-in-loop
    const fresh = await kv('set', `reviewsms:${x.phone}`, dateISO, 'NX', 'EX', PER_PHONE_DAYS * 24 * 3600);
    if (fresh !== 'OK') { stats.skipped += 1; continue; }
    let out;
    // eslint-disable-next-line no-await-in-loop
    try { out = await sendSms(x.phone, x.text); } catch { out = { ok: false, error: 'EXCEPTION' }; }
    // eslint-disable-next-line no-await-in-loop
    await logSms({ kind: `отзыв (${x.kind})`, phone: x.phone, dateISO, time: x.time, ok: !!out.ok, id: out.id || null, error: out.ok ? null : out.error });
    if (out.ok) stats.sent += 1;
    else {
      stats.failed += 1;
      // eslint-disable-next-line no-await-in-loop
      await kv('del', `reviewsms:${x.phone}`); // не ушла — пусть можно будет в другой раз
    }
  }
  return stats;
}

// «Вчера» по Минску.
export function yesterdayMinskISO(now = new Date()) {
  return new Date(now.getTime() + 3 * 3600 * 1000 - 24 * 3600 * 1000).toISOString().slice(0, 10);
}
