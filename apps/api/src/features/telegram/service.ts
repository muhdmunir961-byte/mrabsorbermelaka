import { readSetting } from '../settings/service.js';

/**
 * Sends clock-in details (and the face photo when clocked in by face) to the
 * workshop's Telegram chat. Token and chat id live in AppSetting (secret,
 * PRODUCER-only) or the TELEGRAM_* environment variables; nothing is ever
 * returned to the browser.
 */
export interface ClockInTelegramInput {
  employeeName: string;
  branchName: string;
  method: string;
  state: string;
  clockInAt: Date;
  distanceM: number;
  coverMode: string | null;
  faceImageData: string | null;
}

async function telegramConfig(): Promise<{ token: string; chatId: string } | null> {
  const [tokenSetting, chatSetting] = await Promise.all([
    readSetting('telegram.botToken'),
    readSetting('telegram.chatId'),
  ]);
  const token = tokenSetting ?? process.env.TELEGRAM_BOT_TOKEN ?? '';
  const chatId = chatSetting ?? process.env.TELEGRAM_CHAT_ID ?? '';
  if (!token || !chatId) return null;
  return { token, chatId };
}

export async function telegramConfigured(): Promise<boolean> {
  return (await telegramConfig()) !== null;
}

export async function notifyClockInTelegram(input: ClockInTelegramInput): Promise<void> {
  const config = await telegramConfig();
  if (!config) return;
  const time = new Intl.DateTimeFormat('ms-MY', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(input.clockInAt);
  const lines = [
    `🕒 Daftar masuk: ${input.employeeName}`,
    `Cawangan: ${input.branchName}`,
    `Masa: ${time} (${input.state === 'LATE' ? 'Lewat' : 'Tepat masa'})`,
    `Kaedah: ${input.method} · Jarak GPS: ${input.distanceM} m`,
    input.coverMode ? `Mod: ${input.coverMode}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const base = `https://api.telegram.org/bot${config.token}`;
  try {
    if (input.faceImageData) {
      const match = /^data:image\/(jpeg|png);base64,(.+)$/.exec(input.faceImageData);
      if (match) {
        const form = new FormData();
        form.append('chat_id', config.chatId);
        form.append('caption', lines);
        const bytes = Buffer.from(match[2] ?? '', 'base64');
        form.append(
          'photo',
          new Blob([bytes], { type: `image/${match[1] === 'png' ? 'png' : 'jpeg'}` }),
          'clockin.jpg',
        );
        await fetch(`${base}/sendPhoto`, { method: 'POST', body: form }).catch(() => null);
        return;
      }
    }
    await fetch(`${base}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: config.chatId, text: lines }),
    }).catch(() => null);
  } catch (error) {
    console.warn('[telegram] failed', error instanceof Error ? error.message : error);
  }
}

export async function sendTelegramTest(): Promise<{ ok: boolean }> {
  const config = await telegramConfig();
  if (!config) return { ok: false };
  const res = await fetch(`https://api.telegram.org/bot${config.token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: config.chatId,
      text: 'MR Absorber HR: Telegram connection test succeeded.',
    }),
  }).catch(() => null);
  return { ok: Boolean(res?.ok) };
}

/** Sends a plain text alert to the configured Telegram chat, if any. */
export async function sendTelegramText(text: string): Promise<boolean> {
  const config = await telegramConfig();
  if (!config) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: config.chatId, text }),
    });
    return Boolean(res.ok);
  } catch (error) {
    console.warn('[telegram] failed', error instanceof Error ? error.message : error);
    return false;
  }
}
