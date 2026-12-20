// 20.12.2026: предупреждение, что база данных (Upstash, через Vercel KV)
// подходит к месячному лимиту запросов. Не роут.
//
// В октябре 2026 бесплатный лимит кончился, и сайт перестал отвечать до
// начала месяца. Теперь api/_kv.js сам считает запросы (ключ
// kvusage:<ГГГГ-ММ>, см. noteUsage там), а эта проверка раз в час (из
// задания напоминаний комнаты) и раз в сутки (ежедневная проверка) смотрит,
// сколько набралось, и при 75% и 90% лимита пишет Лёше (@loeoox) в Telegram —
// по одному разу на каждый порог в месяц. Если Лёша ещё не писал боту /start,
// сообщение уходит в общий чат броней (TELEGRAM_CHAT_ID).
//
// Счёт приблизительный и скорее занижен (последние несколько запросов
// каждого сервера могут не попасть в счёт) — поэтому пороги с запасом.
// Лимит по умолчанию — 500 000 запросов в месяц (бесплатный тариф Upstash);
// если тариф другой, задайте KV_MONTHLY_LIMIT в настройках Vercel.

import { kv, kvUsageKey } from './_kv.js';
import { getActorsMap } from './_reminders.js';

export const KV_ALERT_RECIPIENT = 'loeoox'; // Лёша
export const KV_ALERT_THRESHOLDS = [75, 90];

function kvLimit() {
  const n = Number(process.env.KV_MONTHLY_LIMIT);
  return Number.isFinite(n) && n > 0 ? n : 500000;
}
function fmt(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }

export function kvUsageAlertText({ used, limit, pct, projected, month }) {
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [
    `БАЗА ДАННЫХ САЙТА: ИСПОЛЬЗОВАНО ${pct}% МЕСЯЧНОГО ЛИМИТА`,
    '',
    `Запросов в этом месяце: около ${fmt(used)} из ${fmt(limit)}.`,
    projected > limit
      ? `При таком темпе лимит кончится раньше конца месяца (к ${daysInMonth}-му было бы около ${fmt(projected)}).`
      : `При таком темпе к концу месяца будет около ${fmt(projected)} — должно хватить.`,
    'Если лимит кончится, до 1-го числа сайт перестанет принимать брони, а админка — показывать данные.',
    'Что сделать: в Vercel → Storage → база → перейти на платный тариф (Pay as you go), или написать разработчику.',
  ].join('\n');
}

async function sendTo(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    const data = await r.json().catch(() => ({}));
    return !!data.ok;
  } catch { return false; }
}

// Возвращает { used, limit, pct, alerted: [порог] }.
export async function checkKvUsage(now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const usedRaw = await kv('get', kvUsageKey(now));
  const used = Number(usedRaw) || 0;
  const limit = kvLimit();
  const pct = Math.floor((used / limit) * 100);
  const day = now.getUTCDate() + now.getUTCHours() / 24;
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const projected = day > 0.5 ? (used / day) * daysInMonth : used;
  const alerted = [];
  for (const t of KV_ALERT_THRESHOLDS) {
    if (pct < t) continue;
    // eslint-disable-next-line no-await-in-loop
    const first = await kv('set', `kvalert:${month}:${t}`, '1', 'NX', 'EX', 40 * 24 * 3600);
    if (first !== 'OK') continue;
    const text = kvUsageAlertText({ used, limit, pct, projected, month });
    // eslint-disable-next-line no-await-in-loop
    const actors = await getActorsMap();
    const a = actors[KV_ALERT_RECIPIENT];
    // eslint-disable-next-line no-await-in-loop
    let ok = a && a.chatId ? await sendTo(a.chatId, text) : false;
    if (!ok) {
      // Лёша не писал боту /start — в общий чат броней, с пометкой
      // eslint-disable-next-line no-await-in-loop
      ok = await sendTo(process.env.TELEGRAM_CHAT_ID, `Для Лёши (@${KV_ALERT_RECIPIENT}):\n\n${text}`);
    }
    // eslint-disable-next-line no-await-in-loop
    if (!ok) await kv('del', `kvalert:${month}:${t}`); // не дошло — попробуем в следующий раз
    else alerted.push(t);
  }
  return { used, limit, pct, projected: Math.round(projected), alerted };
}
