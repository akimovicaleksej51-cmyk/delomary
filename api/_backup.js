// 20.12.2026: еженедельная РЕЗЕРВНАЯ КОПИЯ базы — Лёше (@loeoox) в Telegram.
// Не роут (файл начинается с "_").
//
// Раз в неделю (по понедельникам, из ежедневной проверки job=sweep, ~06:00 по
// Минску, без звука) бот присылает два файла:
//   backup-ГГГГ-ММ-ДД.json — ВСЯ база как есть (каждый ключ и его значение).
//                            По нему можно восстановить данные, если с базой
//                            что-то случится. Хранить и никуда не выкладывать:
//                            там телефоны гостей.
//   backup-ГГГГ-ММ-ДД.xlsx — то же самое, но удобно читать: листы «Квест»,
//                            «Комната», «Расходы и выплаты».
// Служебные ключи (кеш, счётчики попыток входа, счёт запросов) не выгружаются.
// Если Лёша не писал боту /start — файлы уходят в общий чат броней.
//
// Стоит примерно 2 запроса к базе на каждый ключ раз в неделю (около 1–2%
// месячного лимита).

import { kv, kvPipeline } from './_kv.js';
import { getActorsMap } from './_reminders.js';
import { todayISO } from './_time.js';
import { buildXlsx } from './_xlsx.js';

export const BACKUP_RECIPIENT = 'loeoox'; // Лёша
const SKIP = [/^cache:/, /^kvusage:/, /^kvalert:/, /attempts:/i, /^pendingActorReply:/, /^summarysent:/, /^roomremsched:/, /^backupsent:/, /^errnotify:/, /^shiftremind:/, /^datav$/];

async function scanAllKeys() {
  const keys = [];
  let cursor = '0';
  for (let i = 0; i < 200; i++) { // предохранитель
    // eslint-disable-next-line no-await-in-loop
    const out = await kv('scan', cursor, 'MATCH', '*', 'COUNT', '1000');
    if (!Array.isArray(out)) return null;
    cursor = String(out[0]);
    (out[1] || []).forEach((k) => { if (!SKIP.some((re) => re.test(k))) keys.push(k); });
    if (cursor === '0') break;
  }
  return [...new Set(keys)].sort();
}

const READ_BY_TYPE = {
  string: (k) => ['GET', k],
  hash: (k) => ['HGETALL', k],
  list: (k) => ['LRANGE', k, '0', '-1'],
  set: (k) => ['SMEMBERS', k],
  zset: (k) => ['ZRANGE', k, '0', '-1', 'WITHSCORES'],
};
function tryJson(v) {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
}

// { ok, data: { ключ: { type, value } }, keys } — value уже разобран из JSON, где можно.
export async function dumpDatabase() {
  const keys = await scanAllKeys();
  if (!keys) return { ok: false, error: 'База не ответила на SCAN' };
  const data = {};
  for (let i = 0; i < keys.length; i += 200) {
    const part = keys.slice(i, i + 200);
    // eslint-disable-next-line no-await-in-loop
    const types = await kvPipeline(part.map((k) => ['TYPE', k]));
    if (!Array.isArray(types)) return { ok: false, error: 'База не ответила на TYPE' };
    const reads = [];
    part.forEach((k, j) => {
      const t = types[j] && types[j].result;
      if (READ_BY_TYPE[t]) reads.push({ k, t, cmd: READ_BY_TYPE[t](k) });
    });
    if (!reads.length) continue;
    // eslint-disable-next-line no-await-in-loop
    const vals = await kvPipeline(reads.map((r) => r.cmd));
    if (!Array.isArray(vals)) return { ok: false, error: 'База не ответила на чтение' };
    reads.forEach((r, j) => {
      let v = vals[j] && vals[j].result;
      if (r.t === 'hash' && Array.isArray(v)) {
        const o = {}; for (let x = 0; x < v.length - 1; x += 2) o[v[x]] = tryJson(v[x + 1]); v = o;
      } else if (r.t === 'list' || r.t === 'set') {
        v = (v || []).map(tryJson);
      } else {
        v = tryJson(v);
      }
      data[r.k] = { type: r.t, value: v };
    });
  }
  return { ok: true, data, keys: keys.length };
}

const num = (v) => { const x = parseFloat(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(x) ? x : ''; };

// Листы Excel из выгрузки.
export function backupSheets(data) {
  const quest = [['Дата', 'Время', 'Статус', 'Тип', 'Имя', 'Телефон', 'Игроков', 'Цена', 'Нал', 'Безнал', 'ЕРИП', 'Источник', 'Сверка', 'Комментарий']];
  const room = [['Дата', 'С', 'До', 'Сеансов', 'Тип', 'Имя', 'Телефон', 'Цена', 'Нал', 'Безнал', 'ЕРИП', 'Источник', 'Сверка', 'Ответственный', 'Комментарий']];
  const outs = [['Дата', 'Вид', 'Описание', 'Кому', 'Сумма']];
  const seenRoom = new Set();
  Object.keys(data).sort().forEach((k) => {
    const { type, value } = data[k];
    let m = k.match(/^(bookings|history):(\d{4}-\d{2}-\d{2})$/);
    if (m && type === 'hash') {
      Object.values(value || {}).forEach((r) => {
        if (!r || typeof r !== 'object') return;
        const mc = r.manualCloseout;
        quest.push([m[2], r.time || '', m[1] === 'history' ? (r.status || 'история') : (r.status || 'active'), r.type === 'technical' ? 'тех.' : 'клиент',
          r.name || '', r.phone || '', r.players || '', num(r.price), num(r.payCash), num(r.payCard), num(r.payErip), r.channel || '',
          mc && mc.done ? (mc.played === false ? 'не состоялась' : 'проведена') : '', r.comment || '']);
      });
      return;
    }
    m = k.match(/^roombookings:(\d{4}-\d{2}-\d{2})$/);
    if (m && type === 'hash') {
      Object.values(value || {}).forEach((r) => {
        if (!r || typeof r !== 'object' || !r.bookingId || seenRoom.has(r.bookingId)) return;
        seenRoom.add(r.bookingId);
        const c = r.closeout && r.closeout.done ? r.closeout : null;
        room.push([r.dateISO || m[1], r.startTime || '', r.endTime || '', Number(r.sessions || r.hours) || '', r.technical ? 'тех.' : 'гости',
          r.technical ? '' : (r.name || ''), r.phone || '', num(r.price), num(r.payCash), num(r.payCard), num(r.payErip), r.channel || '',
          c ? (c.played === false ? 'не состоялась' : 'проведена') : '', c ? (c.responsible || '') : '', r.comment || '']);
      });
      return;
    }
    m = k.match(/^cashouts:(\d{4}-\d{2}-\d{2})$/);
    if (m && Array.isArray(value)) {
      value.forEach((c) => {
        if (!c) return;
        const kind = c.kind === 'payroll' ? ((c.actor || /^\s*(зп|з\/п|зарплат)/i.test(c.label || '')) ? 'ЗП' : 'Инкассация') : 'Расход';
        outs.push([m[1], kind, c.label || '', c.actor || '', num(c.amount)]);
      });
    }
  });
  return [
    { name: 'Квест', rows: quest, cols: [11, 7, 12, 8, 20, 16, 8, 8, 8, 8, 8, 14, 14, 40] },
    { name: 'Комната', rows: room, cols: [11, 6, 6, 8, 8, 20, 16, 8, 8, 8, 8, 14, 14, 16, 40] },
    { name: 'Расходы и выплаты', rows: outs, cols: [11, 12, 36, 16, 10] },
  ];
}

async function tgSendDocument(chatId, filename, bytes, mime, caption) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return { ok: false, error: 'not-configured' };
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    if (caption) fd.append('caption', caption);
    fd.append('disable_notification', 'true');
    fd.append('document', new Blob([bytes], { type: mime }), filename);
    const r = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: fd });
    const data = await r.json().catch(() => ({}));
    return { ok: !!data.ok, error: data.ok ? '' : (data.description || 'Telegram не принял файл') };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// Собирает и отправляет копию. { once:true } — не больше раза в неделю (для
// ежедневной проверки). Возвращает { ok, keys, sentTo, error? }.
export async function sendBackup({ once = false, now = new Date() } = {}) {
  const day = todayISO();
  if (once) {
    const first = await kv('set', `backupsent:${day}`, '1', 'NX', 'EX', 6 * 24 * 3600);
    if (first !== 'OK') return { ok: true, skipped: true };
  }
  const dump = await dumpDatabase();
  if (!dump.ok) {
    if (once) await kv('del', `backupsent:${day}`);
    return { ok: false, error: dump.error };
  }
  const json = Buffer.from(JSON.stringify({ createdAt: now.toISOString(), site: 'loonygames.by', keys: dump.keys, data: dump.data }, null, 1), 'utf8');
  const sheets = backupSheets(dump.data);
  const xlsx = buildXlsx(sheets);
  const actors = await getActorsMap();
  const a = actors[BACKUP_RECIPIENT];
  let chatId = a && a.chatId;
  let prefix = '';
  if (!chatId) { chatId = process.env.TELEGRAM_CHAT_ID; prefix = `Для Лёши (@${BACKUP_RECIPIENT}). `; }
  const counts = `квест: ${sheets[0].rows.length - 1}, комната: ${sheets[1].rows.length - 1}, расходы и выплаты: ${sheets[2].rows.length - 1}`;
  const r1 = await tgSendDocument(chatId, `backup-${day}.xlsx`, xlsx,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    `${prefix}Резервная копия базы сайта за ${day}. Записей — ${counts}.`);
  const r2 = await tgSendDocument(chatId, `backup-${day}.json`, json, 'application/json',
    'Полная копия базы (для восстановления). Хранить у себя, никуда не выкладывать — там телефоны гостей.');
  const ok = r1.ok && r2.ok;
  if (once && !ok) await kv('del', `backupsent:${day}`); // не дошло — попробуем завтра
  return { ok, keys: dump.keys, sentTo: prefix ? 'общий чат' : BACKUP_RECIPIENT, error: ok ? '' : (r1.error || r2.error) };
}
