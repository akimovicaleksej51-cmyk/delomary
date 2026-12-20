// 20.12.2026: сообщения Лёше (@loeoox) в Telegram, когда на сайте ошибка.
// Не роут (файл начинается с "_").
//
// Каждая серверная функция обёрнута в withErrorAlerts() (последняя строка
// файла: `export default withErrorAlerts('имя', handler)`). Обёртка ловит:
//   - ответы с кодом 500 и выше (бронь не дошла до Telegram, база не
//     ответила, SMS не ушла из админки и т.п.) — с текстом ошибки из ответа;
//   - упавший код (исключение) — тогда ещё и отвечает 500 сама.
// Ошибки самого посетителя (неверный телефон, занятое время — коды 4xx) не
// присылаются. Одинаковая ошибка — не чаще раза в час (метка в базе; если
// база сама лежит — метка в памяти сервера).
// Если Лёша не писал боту /start или база не отвечает (не узнать его чат) —
// сообщение уходит в общий чат броней с пометкой «Для Лёши».
//
// Отдельно: когда база отвечает, что кончился лимит запросов, api/_kv.js
// сразу зовёт notifyError() — это самая важная поломка.

import crypto from 'crypto';

export const ERROR_RECIPIENT = 'loeoox'; // Лёша
const THROTTLE_SECONDS = 60 * 60;
const memThrottle = new Map(); // ключ -> время, до которого молчим (если база недоступна)
let cachedChatId = null;
let busy = false; // защита от петли: ошибка внутри самого уведомления

function fingerprint(s) { return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16); }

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

// where — где (функция), what — короткое описание, details — подробности.
// Никогда не бросает исключений и не ломает ответ посетителю.
export async function notifyError(where, what, details = '') {
  if (busy) return false;
  busy = true;
  try {
    const key = `errnotify:${fingerprint(`${where}|${what}`)}`;
    const now = Date.now();
    const memUntil = memThrottle.get(key) || 0;
    if (memUntil > now) return false;
    memThrottle.set(key, now + THROTTLE_SECONDS * 1000);

    const { kv } = await import('./_kv.js');
    const first = await kv('set', key, '1', 'NX', 'EX', THROTTLE_SECONDS);
    if (first === null) {
      // null — либо уже отправляли (NX не сработал), либо база не ответила.
      const exists = await kv('exists', key);
      if (exists === 1) return false; // уже отправляли в этот час
    }

    let chatId = cachedChatId;
    try {
      const { getActorsMap } = await import('./_reminders.js');
      const a = (await getActorsMap())[ERROR_RECIPIENT];
      if (a && a.chatId) { chatId = a.chatId; cachedChatId = a.chatId; }
    } catch { /* база недоступна — ниже запасной вариант */ }

    const time = new Date(now + 3 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
    const text = [
      `ОШИБКА НА САЙТЕ: ${what}`,
      '',
      `Где: ${where}`,
      details ? `Подробности: ${String(details).slice(0, 700)}` : null,
      `Время: ${time} (Минск)`,
      'Такая же ошибка в ближайший час больше не придёт.',
    ].filter((l) => l !== null).join('\n');

    if (chatId && await tg(chatId, text)) return true;
    return tg(process.env.TELEGRAM_CHAT_ID, `Для Лёши (@${ERROR_RECIPIENT}):\n\n${text}`);
  } catch (err) {
    console.error('notifyError failed:', err);
    return false;
  } finally {
    busy = false;
  }
}

// Обёртка для серверной функции Vercel.
export function withErrorAlerts(name, handler) {
  return async function wrapped(req, res) {
    let code = 200;
    const origStatus = res.status.bind(res);
    res.status = (c) => { code = Number(c) || code; return origStatus(c); };
    const origJson = res.json.bind(res);
    let alerted = null;
    res.json = (body) => {
      if (code >= 500 && !alerted) {
        const msg = body && typeof body === 'object' ? (body.error || body.message || '') : '';
        const path = `${req.method} ${String(req.url || '').split('?')[0]}${req.query && req.query.job ? ` (job=${req.query.job})` : ''}`;
        alerted = notifyError(name, `ответ ${code}${msg ? ` — ${String(msg).slice(0, 160)}` : ''}`, path);
      }
      return origJson(body);
    };
    try {
      const out = await handler(req, res);
      if (alerted) await alerted; // дождаться отправки, пока функция не заморожена
      return out;
    } catch (err) {
      console.error(`${name}: необработанная ошибка:`, err);
      await notifyError(name, `код упал: ${(err && err.message) || err}`, String((err && err.stack) || '').split('\n').slice(0, 4).join(' | '));
      if (!res.headersSent) {
        try { origStatus(500); return origJson({ error: 'Внутренняя ошибка. Попробуйте ещё раз или позвоните нам: +375 (29) 176-19-84.' }); } catch { /* ignore */ }
      }
      return undefined;
    }
  };
}
