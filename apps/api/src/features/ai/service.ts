import type { SessionUser } from '../../auth/session.js';
import { forbidden } from '../../errors.js';
import { decryptField } from '../../crypto/field.js';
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
    throw forbidden('Only a PRODUCER can view the AI configuration');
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
    throw forbidden('Only a PRODUCER can save the AI API key');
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
    throw forbidden('Only a PRODUCER can reset the AI configuration');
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


/** Who may view the AI provider settings: Producer alone. */
function assertCanViewAi(user: SessionUser) {
  if (user.role !== 'PRODUCER') {
    throw forbidden('Only a PRODUCER can view the AI configuration');
  }
}

/** AI config itself is Producer-only; everything else in Admin is open to owner + admin. */
export const AI_ADMIN_ROLES: readonly string[] = ['PRODUCER'];

export async function getAiSettingsFor(user: SessionUser): Promise<AiConfigView> {
  assertCanViewAi(user);
  return getAiConfig(user);
}

/** Masked list of integration keys for the Admin screen (PRODUCER only). */
export async function listIntegrationsFor(user: SessionUser): Promise<Record<string, string>> {
  assertCanViewAi(user);
  const rows = await prisma.appSetting.findMany({
    where: {
      OR: [
        { key: { startsWith: 'telegram.' } },
        { key: { startsWith: 'payments.' } },
        { key: { startsWith: 'whatsapp.' } },
        { key: { startsWith: 'push.' } },
      ],
    },
  });
  const out: Record<string, string> = {};
  for (const row of rows) {
    if (row.key === 'push.publicKey') {
      out[row.key] = row.value;
      continue;
    }
    try {
      out[row.key] = `••••••••${decryptField(row.value).slice(-4)}`;
    } catch {
      out[row.key] = '••••';
    }
  }
  return out;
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
    throw forbidden('Only a PRODUCER can look up AI models');
  }
  const [storedBaseUrl, storedApiKey] = await Promise.all([
    readSetting('ai.baseUrl'),
    readSetting('ai.apiKey'),
  ]);
  const baseUrl = (input.baseUrl?.trim() || storedBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const apiKey = input.apiKey?.trim() || storedApiKey;
  if (!apiKey) {
    throw forbidden('Enter an API key before looking up models');
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw forbidden('The base URL is not valid');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw forbidden('The base URL must start with http:// or https://');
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
    throw new Error('Could not reach the AI provider. Check the base URL and network.');
  }
  clearTimeout(timer);
  const data = (await res.json().catch(() => null)) as {
    data?: { id?: string }[];
    models?: ({ id?: string; name?: string } | string)[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `The AI provider returned an error (${res.status})`);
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
    throw new Error('The provider returned no models from /models');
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
      'The AI API key is not set. Only a PRODUCER can set it in Admin.',
    );
  }
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const context = await liveContext(user).catch(() => '');
  const { actionsForRole } = await import('./actions.js');
  const actions = actionsForRole(user.role);
  const actionSpec = actions.length
    ? ' You can perform these actions for this user, each one is shown to them for confirmation before it runs: ' +
      actions
        .map(
          (a) =>
            `${a.name}(${Object.keys(a.args)
              .map((k) => `${k}: ${a.args[k]}`)
              .join(', ')})${a.destructive ? ' [DESTRUCTIVE, needs confirm=' + a.confirmPhrase + ']' : ''} — ${a.description}`,
        )
        .join('; ') +
      '. When the user asks you to change something you have an action for, answer in one short sentence and then add a fenced block exactly like: ```action {"action":"name","args":{...}}``` (include "confirm" inside args for destructive actions). Never claim an action already ran; the app asks the user to confirm.'
    : ' This user can only read; do not propose actions.';
  const messages = [
    {
      role: 'system',
      content:
        'You are ABSO, the built-in assistant of the MR Absorber Melaka HR and workshop operations system. ' +
        'Answer briefly and accurately in English. Support every role (owner, producer, admin/HR, foreman, staff): ' +
        'explain how to use any page, summarise the live data below, suggest next steps and draft messages or entries. ' +
        'Money modules are hidden; never move money or run payroll. ' +
        'If the user asks in Malay, reply in English unless they explicitly ask for Malay. ' +
        actionSpec +
        ' Live system data: ' + context,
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
  /** Purchase cost per unit in sen (read from the price label). */
  costSen: number | null;
  location: string | null;
  details: string | null;
}

export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || /^(null|none|tiada|n\/a|-)$/i.test(text)) return null;
  return text.slice(0, max);
}

export function parseJsonObject(text: string): Record<string, unknown> | null {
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
    throw forbidden('Invalid image format. Use JPG, PNG or WebP.');
  }
  const [apiKey, baseUrl, model] = await Promise.all([
    readSetting('ai.apiKey'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
  ]);
  if (!apiKey) {
    throw forbidden(
      'The AI API key is not set. Only a PRODUCER can set it in Admin.',
    );
  }
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const system =
    'Anda pembantu inventori bengkel kereta MR Absorber Melaka. Anda membaca gambar label kotak/part/stok dan pulangkan HANYA satu objek JSON sah (tiada teks lain, tiada markdown) dengan kunci: ' +
    'name (nama produk penuh, jika ada), sku (kod/part number pada label jika ada), unit (set/pcs/pair/unit), ' +
    'batchNo (NOMBOR BATCH/LOT — paling penting, baca digit/aksara dengan tepat), seriesNo (nombor siri jika ada), ' +
    'stockDate (YYYY-MM-DD jika tertera, jika tiada null), vehiclePlate (no plat jika ada), ' +
    'partPosition (FRT/RR/FL/FR/RL atau Other jika tertera), supplierName (jenama/pembekal jika ada), ' +
    'serviceName (jenis servis jika ada), minLevel (integer 0 jika tiada), '
    'costPrice (harga belian per unit dalam RM, contoh 12.50 — dari label harga jika ada), location (rak/shelf jika tertera), '
    'details (butiran tambahan ringkas: OEM no., ukuran, bahan, kereta sesuai — satu baris). ' +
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
    throw forbidden('The AI is unreachable. Check the connection and AI settings.');
  }
  clearTimeout(timer);
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw forbidden(
      data?.error?.message ??
        `The AI provider rejected the image (${res.status}). Make sure the AI model supports images.`,
    );
  }
  const content = data?.choices?.[0]?.message?.content ?? '';
  const parsed = parseJsonObject(content);
  if (!parsed) {
    throw forbidden('The AI did not return valid stock data. Try a clearer photo.');
  }
  const fields = toStockFields(parsed);
  return { fields, model: model ?? DEFAULT_MODEL };
}

/** Extracts the JSON array (or single object) of stock items from a model reply. */
export function parseStockItems(content: string): Record<string, unknown>[] {
  let list: Record<string, unknown>[] = [];
  const arrStart = content.indexOf('[');
  const arrEnd = content.lastIndexOf(']');
  if (arrStart >= 0 && arrEnd > arrStart) {
    try {
      const parsed = JSON.parse(content.slice(arrStart, arrEnd + 1));
      if (Array.isArray(parsed)) list = parsed.filter((x) => x && typeof x === 'object');
    } catch {
      list = [];
    }
  }
  if (!list.length) {
    const single = parseJsonObject(content);
    if (single) list = [single];
  }
  return list;
}

/** Normalises one raw stock item (batch no., date, min level, ...) for the add-stock form. */
export function toStockFields(raw: Record<string, unknown>): StockScanFields {
  const rawDate = cleanText(raw.stockDate, 20);
  const stockDate = rawDate && /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : null;
  const rawMin = Number(raw.minLevel);
  return {
    name: cleanText(raw.name, 120),
    sku: cleanText(raw.sku, 40),
    unit: cleanText(raw.unit, 20),
    batchNo: cleanText(raw.batchNo ?? raw.batch ?? raw.lot, 60),
    seriesNo: cleanText(raw.seriesNo ?? raw.series, 60),
    stockDate,
    vehiclePlate: cleanText(raw.vehiclePlate ?? raw.plate, 20),
    partPosition: cleanText(raw.partPosition, 20),
    supplierName: cleanText(raw.supplierName ?? raw.supplier ?? raw.brand, 120),
    serviceName: cleanText(raw.serviceName ?? raw.service, 120),
    minLevel: Number.isFinite(rawMin) && rawMin >= 0 ? Math.min(100000, Math.round(rawMin)) : null,
    costSen: toSen(raw.costSen ?? raw.costPrice ?? raw.price ?? raw.harga),
    location: cleanText(raw.location, 60),
    details: cleanText(raw.details, 600),
  };
}

/** Money from the model: accepts sen (int) or RM (decimal with . or ,). */
export function toSen(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // values below 1000 are treated as RM; larger ints as sen
    return value >= 1000 ? Math.round(value) : Math.round(value * 100);
  }
  const text = cleanText(value, 40);
  if (!text) return null;
  const cleaned = text.replace(/[^0-9.,]/g, '').replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100);
}

/**
 * Batch stock scan: several part/label photos at once (or one photo of several
 * items). The vision model returns one JSON array so the add-stock form can
 * create every item in a single save.
 */
export async function extractStockFieldsBatch(
  _user: SessionUser,
  input: { images: string[]; hint?: string },
): Promise<{ items: StockScanFields[]; model?: string }> {
  if (!input.images.length) throw forbidden('Add at least one photo.');
  if (input.images.some((img) => !STOCK_SCAN_IMAGE.test(img))) {
    throw forbidden('Invalid image format. Use JPG, PNG or WebP.');
  }
  const [apiKey, baseUrl, model] = await Promise.all([
    readSetting('ai.apiKey'),
    readSetting('ai.baseUrl'),
    readSetting('ai.model'),
  ]);
  if (!apiKey) {
    throw forbidden('The AI API key is not set. Only a PRODUCER can set it in Admin.');
  }
  const url = `${(baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`;
  const system =
    'Anda pembantu inventori bengkel kereta MR Absorber Melaka. Anda membaca SATU ATAU LEBIH gambar label kotak/part/stok dan pulangkan HANYA satu array JSON sah (tiada teks lain, tiada markdown). ' +
    'Setiap elemen array ialah satu item: ' +
    '{name, sku, unit, batchNo, seriesNo, stockDate, vehiclePlate, partPosition, supplierName, serviceName, minLevel, costPrice, location, details}. ' +
    'batchNo ialah NOMBOR BATCH/LOT — baca digit/aksara dengan tepat, jangan reka. ' +
    'Jika satu gambar mengandungi beberapa item, pulangkan setiap satu sebagai elemen berasingan. ' +
    'Jika sesuatu medan tiada, letak null. unit: set/pcs/pair/unit. partPosition: FRT/RR/FL/FR/RL atau Other. minLevel integer 0 jika tiada.';
  const userText =
    'Baca ' + input.images.length + ' gambar ini dan pulangkan array JSON setiap item stok.' +
    (input.hint ? ` Petunjuk pekerja: ${input.hint.slice(0, 200)}` : '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: model ?? DEFAULT_MODEL,
        temperature: 0.1,
        max_tokens: 1600,
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content: [
              { type: 'text', text: userText },
              ...input.images.map((image) => ({ type: 'image_url', image_url: { url: image } })),
            ],
          },
        ],
      }),
    });
  } catch {
    clearTimeout(timer);
    throw forbidden('The AI is unreachable. Check the connection and AI settings.');
  }
  clearTimeout(timer);
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) {
    throw forbidden(
      data?.error?.message ??
        `The AI provider rejected the images (${res.status}). Make sure the AI model supports images.`,
    );
  }
  const content = data?.choices?.[0]?.message?.content ?? '';
  const list = parseStockItems(content);
  if (!list.length) throw forbidden('The AI did not return valid stock data. Try clearer photos.');
  return { items: list.slice(0, 40).map(toStockFields), model: model ?? DEFAULT_MODEL };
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
