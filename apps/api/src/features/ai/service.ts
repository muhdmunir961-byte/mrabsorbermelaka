import type { SessionUser } from '../../auth/session.js';
import { forbidden } from '../../errors.js';
import { readSetting, setSetting } from '../settings/service.js';
import { recordAudit } from '../audit/service.js';
import { prisma } from '../../db.js';
import { branchScope } from '../../auth/guard.js';
import { workDateFor } from '../../time.js';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';

export interface AiConfigView {
  configured: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  apiKeyMasked: string | null;
}

export async function getAiConfig(user: SessionUser): Promise<AiConfigView> {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh lihat konfigurasi AI');
  }
  const [provider, baseUrl, model, apiKey] = await Promise.all([
    readSetting('ai.provider'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
    readSetting('ai.apiKey'),
  ]);
  return {
    configured: Boolean(apiKey),
    provider: provider ?? 'openai-compatible',
    baseUrl: baseUrl ?? DEFAULT_BASE_URL,
    model: model ?? DEFAULT_MODEL,
    apiKeyMasked: apiKey ? '••••••••' + apiKey.slice(-4) : null,
  };
}

export async function saveAiConfig(
  user: SessionUser,
  input: { provider?: string; baseUrl?: string; model?: string; apiKey?: string },
) {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh simpan kunci API AI');
  }
  if (input.provider !== undefined) await setSetting(user, 'ai.provider', input.provider);
  if (input.baseUrl !== undefined) await setSetting(user, 'ai.baseUrl', input.baseUrl);
  if (input.model !== undefined) await setSetting(user, 'ai.model', input.model);
  if (input.apiKey !== undefined && input.apiKey !== '') {
    await setSetting(user, 'ai.apiKey', input.apiKey);
  }
  await recordAudit({
    actor: user,
    action: 'AI_CONFIG_UPDATED',
    entityType: 'AppSetting',
    entityId: 'ai',
  });
  return getAiConfig(user);
}

/** Clears the stored AI provider, base URL, model and API key (PRODUCER only). */
export async function resetAiConfig(user: SessionUser): Promise<AiConfigView> {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh reset konfigurasi AI');
  }
  await prisma.appSetting.deleteMany({
    where: { key: { in: ['ai.provider', 'ai.baseUrl', 'ai.model', 'ai.apiKey', 'ai.configured'] } },
  });
  await recordAudit({
    actor: user,
    action: 'AI_CONFIG_RESET',
    entityType: 'AppSetting',
    entityId: 'ai',
  });
  return getAiConfig(user);
}

export interface AiModelsInput {
  baseUrl?: string;
  apiKey?: string;
}

export async function listAiModels(
  user: SessionUser,
  input: AiModelsInput,
): Promise<{ models: string[]; baseUrl: string }> {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Hanya PRODUCER boleh cari model AI');
  }
  const [storedBaseUrl, storedApiKey] = await Promise.all([
    readSetting('ai.baseUrl'),
    readSetting('ai.apiKey'),
  ]);
  const baseUrl = (input.baseUrl?.trim() || storedBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const apiKey = input.apiKey?.trim() || storedApiKey;
  if (!apiKey) {
    throw forbidden('Masukkan API key dahulu sebelum cari model');
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw forbidden('Base URL tidak sah');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw forbidden('Base URL mesti bermula dengan http:// atau https://');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    throw new Error('Tidak dapat hubungi provider AI. Semak Base URL dan rangkaian.');
  }
  clearTimeout(timer);
  const data = (await res.json().catch(() => null)) as {
    data?: { id?: string }[];
    models?: ({ id?: string; name?: string } | string)[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `Provider AI pulangkan ralat (${res.status})`);
  }
  const rawList: string[] = [];
  if (Array.isArray(data?.data)) {
    for (const m of data.data) if (m?.id) rawList.push(String(m.id));
  } else if (Array.isArray(data?.models)) {
    for (const m of data.models) {
      if (typeof m === 'string') rawList.push(m);
      else if (m?.id) rawList.push(String(m.id));
      else if (m?.name) rawList.push(String(m.name));
    }
  }
  const models = [...new Set(rawList.map((m) => m.trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
  if (!models.length) {
    throw new Error('Provider tidak pulangkan sebarang model dari /models');
  }
  return { models, baseUrl };
}

/** Live, role-scoped snapshot of the workshop that ABSO uses as grounding context. */
export async function liveContext(user: SessionUser): Promise<string> {
  const scope = await branchScope(user);
  const branchWhere = scope.all ? {} : { branchId: { in: scope.branchIds } };
  const today = workDateFor();
  const [activeJobs, late, present, lowStock, pendingLeave, appts, blocked, doneToday, staff, me] =
    await Promise.all([
      prisma.job.count({
        where: { ...branchWhere, status: { in: ['ASSIGNED', 'IN_PROGRESS', 'BLOCKED'] } },
      }),
      prisma.attendanceRecord.count({ where: { workDate: today, state: 'LATE' } }),
      prisma.attendanceRecord.count({ where: { workDate: today, clockInAt: { not: null } } }),
      prisma.stockLevel.findMany({
        where: { item: { minLevel: { gt: 0 } } },
        include: { item: { select: { name: true, minLevel: true } } },
        take: 20,
      }),
      prisma.leaveRequest.count({ where: { status: 'PENDING' } }),
      prisma.appointment.count({ where: { ...branchWhere, status: { in: ['BOOKED', 'ARRIVED'] } } }),
      prisma.job.count({ where: { ...branchWhere, status: 'BLOCKED' } }),
      prisma.job.count({ where: { ...branchWhere, status: 'COMPLETED', completedAt: { gte: today } } }),
      prisma.employee.count({ where: { status: 'ACTIVE', ...(scope.all ? {} : { branchId: { in: scope.branchIds } }) } }),
      prisma.employee.findUnique({
        where: { id: user.employeeId },
        select: { fullName: true, role: true, branch: { select: { name: true } } },
      }),
    ]);
  const low = lowStock.filter((row) => row.quantity <= row.item.minLevel);
  const lowText =
    low.length > 0
      ? low.map((row) => `${row.item.name} (${row.quantity} left, min ${row.item.minLevel})`).join(', ')
      : 'none';
  return [
    `Date: ${today.toISOString().slice(0, 10)}.`,
    `Signed-in user: ${me?.fullName ?? user.fullName} (${me?.role ?? user.role})${me?.branch?.name ? ` at ${me.branch.name}` : ''}.`,
    `Attendance today: ${present} clocked in, ${late} late, out of ${staff} active staff.`,
    `Jobs: ${activeJobs} active (${blocked} blocked), ${doneToday} completed today.`,
    `Active appointments: ${appts}.`,
    `Leave/claims waiting approval: ${pendingLeave}.`,
    `Low stock: ${lowText}.`,
  ].join(' ');
}

export async function aiChat(
  user: SessionUser,
  input: { message: string; history?: { role: 'user' | 'assistant'; content: string }[] },
): Promise<{ reply: string; model?: string }> {
  const [apiKey, baseUrl, model] = await Promise.all([
    readSetting('ai.apiKey'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
  ]);
  if (!apiKey) {
    throw forbidden(
      'Kunci API AI belum ditetapkan. Hanya PRODUCER boleh menetapkannya dalam Admin.',
    );
  }
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const context = await liveContext(user).catch(() => '');
  const messages = [
    {
      role: 'system',
      content:
        'You are ABSO, the built-in assistant of the MR Absorber Melaka HR and workshop operations system. ' +
        'Answer briefly and accurately in English. Support every role (owner, producer, admin/HR, foreman, staff): ' +
        'explain how to use any page, summarise the live data below, suggest next steps and draft messages or entries. ' +
        'Never approve leave, payroll, payments or delete data — a human presses the button. ' +
        'If the user asks in Malay, reply in English unless they explicitly ask for Malay. ' +
        'Live system data: ' + context,
    },
    ...(input.history ?? []).slice(-10),
    { role: 'user', content: input.message },
  ];
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model ?? DEFAULT_MODEL,
      messages,
      temperature: 0.3,
      max_tokens: 700,
    }),
  });
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `AI provider error (${res.status})`);
  }
  const reply = data?.choices?.[0]?.message?.content?.trim();
  if (!reply) throw new Error('AI provider returned an empty reply');
  // The model/provider stays private: only PRODUCER sees which model answered.
  if (user.role === 'PRODUCER') return { reply, model: model ?? DEFAULT_MODEL };
  return { reply };
}

const STOCK_SCAN_IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export interface StockScanFields {
  name: string | null;
  sku: string | null;
  unit: string | null;
  batchNo: string | null;
  seriesNo: string | null;
  stockDate: string | null;
  vehiclePlate: string | null;
  partPosition: string | null;
  supplierName: string | null;
  serviceName: string | null;
  minLevel: number | null;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || /^(null|none|tiada|n\/a|-)$/i.test(text)) return null;
  return text.slice(0, max);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const stripped = text
    .replace(/```json/gi, '```')
    .replace(/```/g, '')
    .trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(stripped.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Reads a stock label / part photo with the configured AI model (vision) and
 * returns the fields the add-stock form needs, batch number included.
 * The model only suggests values; the employee can still edit everything.
 */
export async function extractStockFields(
  _user: SessionUser,
  input: { image: string; hint?: string },
): Promise<{ fields: StockScanFields; model?: string }> {
  if (!STOCK_SCAN_IMAGE.test(input.image)) {
    throw forbidden('Format gambar tidak sah. Guna JPG, PNG atau WebP.');
  }
  const [apiKey, baseUrl, model] = await Promise.all([
    readSetting('ai.apiKey'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
  ]);
  if (!apiKey) {
    throw forbidden(
      'Kunci API AI belum ditetapkan. Hanya PRODUCER boleh menetapkannya dalam Admin.',
    );
  }
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const system =
    'Anda pembantu inventori bengkel kereta MR Absorber Melaka. Anda membaca gambar label kotak/part/stok dan pulangkan HANYA satu objek JSON sah (tiada teks lain, tiada markdown) dengan kunci: ' +
    'name (nama produk penuh, jika ada), sku (kod/part number pada label jika ada), unit (set/pcs/pair/unit), ' +
    'batchNo (NOMBOR BATCH/LOT — paling penting, baca digit/aksara dengan tepat), seriesNo (nombor siri jika ada), ' +
    'stockDate (YYYY-MM-DD jika tertera, jika tiada null), vehiclePlate (no plat jika ada), ' +
    'partPosition (FRT/RR/FL/FR/RL atau Other jika tertera), supplierName (jenama/pembekal jika ada), ' +
    'serviceName (jenis servis jika ada), minLevel (integer 0 jika tiada). ' +
    'Jika sesuatu medan tiada dalam gambar, letak null. Jangan reka nombor batch.';
  const userText =
    'Baca gambar ini dan isi medan stok.' +
    (input.hint ? ` Petunjuk pekerja: ${input.hint.slice(0, 200)}` : '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: model ?? DEFAULT_MODEL,
        temperature: 0.1,
        max_tokens: 700,
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content: [
              { type: 'text', text: userText },
              { type: 'image_url', image_url: { url: input.image } },
            ],
          },
        ],
      }),
    });
  } catch {
    clearTimeout(timer);
    throw forbidden('AI tidak dapat dihubungi. Semak sambungan dan tetapan AI.');
  }
  clearTimeout(timer);
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw forbidden(
      data?.error?.message ??
        `AI provider menolak gambar (${res.status}). Pastikan model AI menyokong gambar.`,
    );
  }
  const content = data?.choices?.[0]?.message?.content ?? '';
  const parsed = parseJsonObject(content);
  if (!parsed) {
    throw forbidden('AI tidak pulangkan data stok yang sah. Cuba ambil gambar lebih jelas.');
  }
  const rawDate = cleanText(parsed.stockDate, 20);
  const stockDate = rawDate && /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : null;
  const rawMin = Number(parsed.minLevel);
  const fields: StockScanFields = {
    name: cleanText(parsed.name, 120),
    sku: cleanText(parsed.sku, 40),
    unit: cleanText(parsed.unit, 20),
    batchNo: cleanText(parsed.batchNo ?? parsed.batch ?? parsed.lot, 60),
    seriesNo: cleanText(parsed.seriesNo ?? parsed.series, 60),
    stockDate,
    vehiclePlate: cleanText(parsed.vehiclePlate ?? parsed.plate, 20),
    partPosition: cleanText(parsed.partPosition, 20),
    supplierName: cleanText(parsed.supplierName ?? parsed.supplier ?? parsed.brand, 120),
    serviceName: cleanText(parsed.serviceName ?? parsed.service, 120),
    minLevel: Number.isFinite(rawMin) && rawMin >= 0 ? Math.min(100000, Math.round(rawMin)) : null,
  };
  return { fields, model: model ?? DEFAULT_MODEL };
}

const FACE_VERIFY_IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export interface AiFaceVerdict {
  /** True when both pictures show the same person. */
  same: boolean;
  /** 0-100 confidence reported by the model. */
  confidence: number;
  reason: string;
  /** True when the picture is not one clear face at all (no face, several faces, covered). */
  isFace: boolean;
}

/**
 * AI identifier: compares the enrolled reference photo with a live capture and
 * reports whether they are the same person. Used when the local face-api
 * descriptor is close but not inside the threshold. Returns null when no AI key
 * is configured or the model cannot be reached.
 */
export async function verifyFaceWithAi(
  reference: string,
  capture: string,
): Promise<AiFaceVerdict | null> {
  if (!FACE_VERIFY_IMAGE.test(reference) || !FACE_VERIFY_IMAGE.test(capture)) return null;
  const [apiKey, baseUrl, model] = await Promise.all([
    readSetting('ai.apiKey'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
  ]);
  if (!apiKey) return null;
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: model ?? DEFAULT_MODEL,
        temperature: 0,
        max_tokens: 200,
        messages: [
          {
            role: 'system',
            content:
              'You are a face-identity checker for an HR attendance system. The first image is the enrolled reference photo of the employee; the second is the live capture taken just now. ' +
              'Return ONLY one JSON object, no markdown: {"same":true|false,"isFace":true|false,"confidence":0-100,"reason":"short English reason"}. ' +
              'isFace is true only when the second image shows exactly one clear, uncropped human face, eyes open, well lit, not blurred. ' +
              'A cut-off face (chin/forehead/cheeks outside the frame), a blurred image or a photo of a screen means isFace=false. ' +
              'same is true only when both images show the same person (compare facial structure, not lighting, glasses or angle). ' +
              'Be strict: different person, a photo of a screen, or an unreadable face means same=false.',
          },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Image 1 = enrolled reference. Image 2 = live attendance capture. Same person?' },
              { type: 'image_url', image_url: { url: reference } },
              { type: 'image_url', image_url: { url: capture } },
            ],
          },
        ],
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
    } | null;
    const content = data?.choices?.[0]?.message?.content ?? '';
    const parsed = parseJsonObject(content);
    if (!parsed) return null;
    const conf = Number(parsed.confidence);
    return {
      same: parsed.same === true,
      isFace: parsed.isFace !== false,
      confidence: Number.isFinite(conf) ? Math.max(0, Math.min(100, Math.round(conf))) : 0,
      reason: cleanText(parsed.reason, 160) ?? '',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface AiEnrollVerdict {
  isFace: boolean;
  quality: 'GOOD' | 'POOR';
  confidence: number;
  reason: string;
}

/**
 * Mandatory AI face analysis at enrolment: the vision model must confirm the
 * photo is one clear, uncropped, well-lit human face before the descriptor is
 * saved. Never throws — returns null when the model cannot be reached.
 */
export async function analyseEnrollFace(image: string): Promise<AiEnrollVerdict | null> {
  if (!FACE_VERIFY_IMAGE.test(image)) return null;
  const [apiKey, baseUrl, model] = await Promise.all([
    readSetting('ai.apiKey'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
  ]);
  if (!apiKey) return null;
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: model ?? DEFAULT_MODEL,
        temperature: 0,
        max_tokens: 200,
        messages: [
          {
            role: 'system',
            content:
              'You are a face-enrolment checker for an HR attendance system. ' +
              'Return ONLY one JSON object, no markdown: {"isFace":true|false,"quality":"GOOD|POOR","confidence":0-100,"reason":"short English reason"}. ' +
              'isFace is true only when the image shows exactly one clear, uncropped human face: whole head, chin and forehead inside the frame, eyes open, well lit, not blurred, not a photo of a screen, not a drawing. ' +
              'A cut-off face, blur, darkness, extra people, or a photo of a screen means isFace=false. ' +
              'quality is POOR when isFace is false or the face is partially obstructed or unreadable; confidence is how sure you are of your verdict.',
          },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Enrolment selfie. Is this one clear, uncropped, well-lit human face?' },
              { type: 'image_url', image_url: { url: image } },
            ],
          },
        ],
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
    } | null;
    const parsed = parseJsonObject(data?.choices?.[0]?.message?.content ?? '');
    if (!parsed) return null;
    const conf = Number(parsed.confidence);
    const confidence = Number.isFinite(conf) ? Math.max(0, Math.min(100, Math.round(conf))) : 0;
    const isFace = parsed.isFace === true;
    return {
      isFace,
      quality: parsed.quality === 'GOOD' && isFace ? 'GOOD' : 'POOR',
      confidence,
      reason: cleanText(parsed.reason, 160) ?? '',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface ReviewAnalysis {
  sentiment: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';
  tags: string[];
  summary: string;
  reply: string;
}

/**
 * Reads a customer review (stars + comment) with the configured AI model and
 * returns sentiment, topic tags, a one-line summary and a ready-to-send reply.
 * Never throws: when AI is unavailable the review simply stays unanalysed.
 */
export async function analyseReview(input: {
  stars: number;
  comment?: string | null;
  branchName?: string | null;
  mechanicName?: string | null;
}): Promise<ReviewAnalysis | null> {
  const [apiKey, baseUrl, model] = await Promise.all([
    readSetting('ai.apiKey'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
  ]);
  if (!apiKey) return null;
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: model ?? DEFAULT_MODEL,
        temperature: 0.2,
        max_tokens: 350,
        messages: [
          {
            role: 'system',
            content:
              'You analyse customer reviews for a car workshop (MR Absorber Melaka). ' +
              'Return ONLY one JSON object, no markdown: {"sentiment":"POSITIVE|NEUTRAL|NEGATIVE","tags":["..."],"summary":"one short English line","reply":"short polite English reply to the customer"}. ' +
              'tags: up to 4 short English topic words chosen from: service, mechanic, price, waiting-time, cleanliness, communication, quality, staff, parking. ' +
              'sentiment must reflect both the star score and the words. ' +
              'If the review is in Malay or Chinese, still answer in English. Never invent facts not in the review.',
          },
          {
            role: 'user',
            content:
              `Stars: ${input.stars}/5` +
              (input.branchName ? `\nBranch: ${input.branchName}` : '') +
              (input.mechanicName ? `\nMechanic: ${input.mechanicName}` : '') +
              `\nComment: ${(input.comment ?? '').trim() || '(no comment)'}`,
          },
        ],
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
    } | null;
    const parsed = parseJsonObject(data?.choices?.[0]?.message?.content ?? '');
    if (!parsed) return null;
    const rawSent = String(parsed.sentiment ?? '').toUpperCase();
    const sentiment: ReviewAnalysis['sentiment'] =
      rawSent === 'POSITIVE' || rawSent === 'NEGATIVE' ? rawSent : 'NEUTRAL';
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags
          .map((t) => cleanText(t, 24))
          .filter((t): t is string => Boolean(t))
          .slice(0, 4)
      : [];
    return {
      sentiment,
      tags,
      summary: cleanText(parsed.summary, 160) ?? '',
      reply: cleanText(parsed.reply, 400) ?? '',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
