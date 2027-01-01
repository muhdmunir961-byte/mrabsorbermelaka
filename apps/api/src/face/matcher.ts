import { chromium, type Browser, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../env.js';

/**
 * Face matching runs in Chromium, not in the Node process.
 *
 * Why: @vladmandic/face-api's node build needs @tensorflow/tfjs-node, which calls
 * util.isNullOrUndefined — removed from Node 22 onward. Running the browser build
 * in the environment it was written for avoids patching a dependency, and the
 * models are the unmodified ones shipped in the package.
 *
 * Cost, stated plainly: this keeps one headless Chromium process alive and each
 * comparison crosses a page boundary. That is why the endpoint is rate limited.
 */
const here = fileURLToPath(new URL('.', import.meta.url));
const PACKAGE_ROOT = join(here, '../../../../node_modules/@vladmandic/face-api');
// Resolved against the package, never against the process cwd: the API is started
// from apps/api, so a relative default would point outside the workspace.
const MODEL_ROOT = join(PACKAGE_ROOT, env.FACE_MODEL_DIR);

const MIME: Record<string, string> = {
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.bin': 'application/octet-stream',
};

interface Matcher {
  server: Server;
  browser: Browser;
  page: Page;
}

let matcherPromise: Promise<Matcher> | null = null;

async function start(): Promise<Matcher> {
  // The request listener is deliberately not `async`: a rejected promise inside a
  // Node http handler would be unhandled, so the work is wrapped and errors are
  // answered explicitly.
  const server = createServer((request, response) => {
    void (async () => {
      const path = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '/');
      if (path === '/') {
        response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>
<script type="module">
import * as faceapi from '/dist/face-api.esm.js';
// Force the CPU backend: in headless Chromium (no GPU / software GL) tfjs tries
// WebGL and crashes the renderer ("clientWaitSync" loop), which closed the page
// and made every face check fail with "Target page has been closed".
await faceapi.tf.setBackend('cpu');
await faceapi.tf.ready();
await faceapi.nets.tinyFaceDetector.loadFromUri('/model');
await faceapi.nets.faceLandmark68Net.loadFromUri('/model');
await faceapi.nets.faceRecognitionNet.loadFromUri('/model');

// A named helper on the page. Playwright evaluates simple expressions against
// this, so no function body is ever shipped from Node into the browser.
window.faceCompare = async (reference, capture, threshold) => {
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 });
  const load = (src) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
  const describe = async (src) => {
    const img = await load(src);
    if (!img) return null;
    const result = await faceapi
      .detectSingleFace(img, options)
      .withFaceLandmarks()
      .withFaceDescriptor();
    return result ? result.descriptor : null;
  };
  const a = await describe(reference);
  const b = await describe(capture);
  if (!a || !b) return { distance: null };
  return { distance: faceapi.euclideanDistance(a, b) };
};

// Extract the 128-d face descriptor only (used for enrolment so the DB can
// store the encrypted descriptor instead of re-detecting on every check).
window.faceDescribe = async (src) => {
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 });
  const img = await new Promise((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = src;
  });
  if (!img) return { descriptor: null };
  const result = await faceapi
    .detectSingleFace(img, options)
    .withFaceLandmarks()
    .withFaceDescriptor();
  if (!result) return { descriptor: null };
  const b = result.detection.box;
  return {
    descriptor: Array.from(result.descriptor),
    box: { x: b.x, y: b.y, width: b.width, height: b.height },
    imageWidth: img.naturalWidth || img.width,
    imageHeight: img.naturalHeight || img.height,
  };
};

// Fast box-only detection for the live camera position check. Skips the
// landmarks + 128-d descriptor (which cost seconds on CPU).
window.faceBox = async (src) => {
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 });
  const img = await new Promise((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = src;
  });
  if (!img) return { found: false };
  const res = await faceapi.detectSingleFace(img, options);
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!res) return { found: false, imageWidth: iw, imageHeight: ih };
  const b = res.box;
  return {
    found: true,
    box: { x: b.x, y: b.y, width: b.width, height: b.height },
    score: res.score ?? null,
    imageWidth: iw,
    imageHeight: ih,
  };
};

// Compare a stored descriptor against a live capture without touching the
// stored reference photo.
window.faceCompareDescriptor = async (descriptor, capture) => {
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 });
  const img = await new Promise((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = capture;
  });
  if (!img) return { distance: null };
  const result = await faceapi
    .detectSingleFace(img, options)
    .withFaceLandmarks()
    .withFaceDescriptor();
  if (!result) return { distance: null };
  const live = Array.from(result.descriptor);
  const stored = Array.from(descriptor);
  if (stored.length !== live.length) return { distance: null };
  return { distance: faceapi.euclideanDistance(stored, live) };
};

// Landmark geometry for the liveness challenge: where the nose sits relative to
// the eyes (yaw), how open the eyes are (blink) and how wide the mouth is.
window.faceLandmarkBox = async (src) => {
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 });
  const img = await new Promise((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = src;
  });
  if (!img) return { found: false };
  const result = await faceapi
    .detectSingleFace(img, options)
    .withFaceLandmarks();
  if (!result) return { found: false };
  const lm = result.landmarks;
  const pts = lm.positions ? lm.positions : null;
  if (!pts || pts.length < 68) return { found: false };
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  // 68-point layout: 36-41 left eye, 42-47 right eye, 30 nose tip,
  // 48-59 mouth, 0-16 jaw.
  const avg = (a) => a.reduce((s, p) => s + p.x, 0) / a.length;
  const avgY = (a) => a.reduce((s, p) => s + p.y, 0) / a.length;
  const leftEye = pts.slice(36, 42);
  const rightEye = pts.slice(42, 48);
  const eyeL = { x: avg(leftEye), y: avgY(leftEye) };
  const eyeR = { x: avg(rightEye), y: avgY(rightEye) };
  const nose = pts[30];
  const eyeMidX = (eyeL.x + eyeR.x) / 2;
  const eyeDist = Math.abs(eyeR.x - eyeL.x) || 1;
  // Yaw: +1 = nose far to the right of the eye midpoint, -1 = far left.
  const yaw = (nose.x - eyeMidX) / eyeDist;
  // Eye openness: vertical gap between upper and lower lids vs eye width.
  const eyeOpen = (eye) => {
    const w = Math.abs(eye[3].x - eye[0].x) || 1;
    const h = Math.abs(eye[1].y - eye[5].y);
    return h / w;
  };
  const openL = eyeOpen(leftEye);
  const openR = eyeOpen(rightEye);
  // Mouth openness: inner lip gap / mouth width.
  const mouthW = Math.abs(pts[54].x - pts[48].x) || 1;
  const mouthOpen = Math.abs(pts[57].y - pts[51].y) / mouthW;
  return { found: true, yaw, eyeOpen: (openL + openR) / 2, mouthOpen, eyeDist, iw, ih };
};
window.ready = true;
</script>`);
        return;
      }
      const file = path.startsWith('/dist/')
        ? join(PACKAGE_ROOT, path)
        : join(MODEL_ROOT, path.replace(/^\/model\//, ''));
      try {
        const body = await readFile(file);
        response
          .writeHead(200, {
            'content-type': MIME[extname(file)] ?? 'application/octet-stream',
          })
          .end(body);
      } catch {
        response.writeHead(404).end('not found');
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('Could not bind the face matcher server');
  }

  const browser = await chromium.launch({
    // A container ships Chromium from apt, so the bundled download is skipped.
    ...(env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {}),
    args: ['--disable-dev-shm-usage', '--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${address.port}/`);
  await page.waitForFunction(
    () => (window as unknown as { ready?: boolean }).ready === true,
    null,
    { timeout: 60_000 },
  );

  return { server, browser, page };
}

async function getMatcher(): Promise<Matcher> {
  if (!matcherPromise) {
    matcherPromise = start().catch((error: unknown) => {
      matcherPromise = null;
      throw error;
    });
  }
  return matcherPromise;
}

/** Drops a crashed/closed Chromium so the next call starts a fresh one. */
async function resetMatcher(): Promise<void> {
  const pending = matcherPromise;
  matcherPromise = null;
  if (!pending) return;
  try {
    const matcher = await pending;
    await matcher.browser.close().catch(() => null);
    matcher.server.close();
  } catch {
    // already gone
  }
}

/** Runs a page evaluation; one crash (closed renderer) is retried on a fresh browser. */
async function evaluateInMatcher<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const matcher = await getMatcher();
      return await fn(matcher.page);
    } catch (error) {
      lastError = error;
      await resetMatcher();
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Face matcher failed');
}

/** Starts Chromium and loads the models so the first employee scan is not slow. */
export function warmFaceMatcher(): void {
  void getMatcher().catch(() => null);
}

export interface FaceDescribeResult {
  faceFound: boolean;
  descriptor: number[] | null;
  /** Face box in pixels, when a face was found. */
  box: { x: number; y: number; width: number; height: number } | null;
  imageWidth: number;
  imageHeight: number;
  /** 0 = dead centre, 1 = at the edge. Null when no face. */
  centerOffsetX: number | null;
  centerOffsetY: number | null;
  /** Signed offset of the face centre from the frame centre (-0.5 .. 0.5). */
  offsetX: number | null;
  offsetY: number | null;
  /** Face box height relative to the image height. */
  sizeRatio: number | null;
}

/** Extracts the 128-float face descriptor plus box metadata from a data URL image. */
export async function describeFace(dataUrl: string): Promise<FaceDescribeResult> {
  const outcome = await evaluateInMatcher((page) =>
    page.evaluate(
      (src) =>
        (
          window as unknown as {
            faceDescribe: (s: string) => Promise<{
              descriptor: number[] | null;
              box?: { x: number; y: number; width: number; height: number };
              imageWidth?: number;
              imageHeight?: number;
            }>;
          }
        ).faceDescribe(src),
      dataUrl,
    ),
  );
  if (!outcome.descriptor || outcome.descriptor.length !== 128 || !outcome.box) {
    return {
      faceFound: false,
      descriptor: null,
      box: null,
      imageWidth: outcome.imageWidth ?? 0,
      imageHeight: outcome.imageHeight ?? 0,
      centerOffsetX: null,
      centerOffsetY: null,
      offsetX: null,
      offsetY: null,
      sizeRatio: null,
    };
  }
  const iw = outcome.imageWidth || 1;
  const ih = outcome.imageHeight || 1;
  const cx = (outcome.box.x + outcome.box.width / 2) / iw;
  const cy = (outcome.box.y + outcome.box.height / 2) / ih;
  return {
    faceFound: true,
    descriptor: outcome.descriptor,
    box: outcome.box,
    imageWidth: iw,
    imageHeight: ih,
    centerOffsetX: Math.abs(cx - 0.5),
    centerOffsetY: Math.abs(cy - 0.5),
    offsetX: cx - 0.5,
    offsetY: cy - 0.5,
    sizeRatio: outcome.box.height / ih,
  };
}

/** Box-only face detection for the live camera guide (no descriptor). */
export async function detectFaceBox(dataUrl: string): Promise<FaceDescribeResult> {
  const outcome = await evaluateInMatcher((page) =>
    page.evaluate(
      (src) =>
        (
          window as unknown as {
            faceBox: (s: string) => Promise<{
              found: boolean;
              box?: { x: number; y: number; width: number; height: number };
              score?: number | null;
              imageWidth?: number;
              imageHeight?: number;
            }>;
          }
        ).faceBox(src),
      dataUrl,
    ),
  );
  if (!outcome.found || !outcome.box) {
    return {
      faceFound: false,
      descriptor: null,
      box: null,
      imageWidth: outcome.imageWidth ?? 0,
      imageHeight: outcome.imageHeight ?? 0,
      centerOffsetX: null,
      centerOffsetY: null,
      offsetX: null,
      offsetY: null,
      sizeRatio: null,
    };
  }
  const iw = outcome.imageWidth || 1;
  const ih = outcome.imageHeight || 1;
  const cx = (outcome.box.x + outcome.box.width / 2) / iw;
  const cy = (outcome.box.y + outcome.box.height / 2) / ih;
  return {
    faceFound: true,
    descriptor: null,
    box: outcome.box,
    imageWidth: iw,
    imageHeight: ih,
    centerOffsetX: Math.abs(cx - 0.5),
    centerOffsetY: Math.abs(cy - 0.5),
    offsetX: cx - 0.5,
    offsetY: cy - 0.5,
    sizeRatio: outcome.box.height / ih,
  };
}

export interface StoredFaceData {
  version?: number;
  descriptor?: number[];
  image?: string;
}

/**
 * Compares a live capture with the encrypted payload stored at enrolment.
 * New enrolments hold the 128-d descriptor; legacy rows held the reference
 * image, which is still supported.
 */
export async function matchEnrollment(
  storedPlaintext: string,
  captureDataUrl: string,
  threshold = 0.45,
): Promise<FaceMatchResult> {
  let parsed: StoredFaceData | null = null;
  try {
    parsed = JSON.parse(storedPlaintext) as StoredFaceData;
  } catch {
    // Malformed / legacy plain text: fall through to image comparison.
  }
  if (parsed && Array.isArray(parsed.descriptor) && parsed.descriptor.length === 128) {
    const outcome = await evaluateInMatcher((page) =>
      page.evaluate(
        (args) =>
          (
            window as unknown as {
              faceCompareDescriptor: (
                d: number[],
                c: string,
              ) => Promise<{ distance: number | null }>;
            }
          ).faceCompareDescriptor(args.descriptor, args.capture),
        { descriptor: parsed.descriptor as number[], capture: captureDataUrl },
      ),
    );
    if (outcome.distance === null) {
      return {
        faceFound: false,
        descriptorsFound: 0,
        distance: null,
        threshold,
        match: false,
        detectionScore: null,
      };
    }
    return {
      faceFound: true,
      descriptorsFound: 1,
      distance: Number(outcome.distance.toFixed(4)),
      threshold,
      match: outcome.distance <= threshold,
      detectionScore: null,
    };
  }
  const reference = parsed && typeof parsed.image === 'string' ? parsed.image : storedPlaintext;
  return compareFaces(reference, captureDataUrl, threshold);
}

export interface FaceMatchResult {
  faceFound: boolean;
  descriptorsFound: number;
  distance: number | null;
  threshold: number;
  match: boolean;
  detectionScore: number | null;
}

/**
 * Compares a live capture against the enrolled descriptor.
 * Both images are base64 data URLs (JPEG or PNG).
 *
 * The comparison itself lives on the page (`window.faceCompare`), so this side
 * only passes strings in and reads a number out.
 */
export async function compareFaces(
  referenceDataUrl: string,
  captureDataUrl: string,
  threshold = 0.45,
): Promise<FaceMatchResult> {
  // A single expression: the page owns the helper, so nothing is evaluated here.
  const outcome = await evaluateInMatcher((page) =>
    page.evaluate(
      (args) =>
        (
          window as unknown as {
            faceCompare: (a: string, b: string) => Promise<{ distance: number | null }>;
          }
        ).faceCompare(args.reference, args.capture),
      { reference: referenceDataUrl, capture: captureDataUrl },
    ),
  );

  if (outcome.distance === null) {
    return {
      faceFound: false,
      descriptorsFound: 0,
      distance: null,
      threshold,
      match: false,
      detectionScore: null,
    };
  }

  return {
    faceFound: true,
    descriptorsFound: 1,
    distance: Number(outcome.distance.toFixed(4)),
    threshold,
    match: outcome.distance <= threshold,
    detectionScore: null,
  };
}

export async function shutdownFaceMatcher(): Promise<void> {
  if (!matcherPromise) return;
  const matcher = await matcherPromise.catch(() => null);
  matcherPromise = null;
  if (!matcher) return;
  await matcher.browser.close();
  await new Promise<void>((resolve) => matcher.server.close(() => resolve()));
}

export interface LandmarkResult {
  found: boolean;
  yaw: number | null;
  eyeOpen: number | null;
  mouthOpen: number | null;
  eyeDist: number | null;
  iw: number | null;
  ih: number | null;
}

/** Landmark geometry for the liveness challenge (yaw, eye openness, mouth). */
export async function faceLandmarks(dataUrl: string): Promise<LandmarkResult> {
  const outcome = await evaluateInMatcher((page) =>
    page.evaluate(
      (src) =>
        (
          window as unknown as {
            faceLandmarkBox: (s: string) => Promise<{
              found: boolean;
              yaw?: number;
              eyeOpen?: number;
              mouthOpen?: number;
              eyeDist?: number;
              iw?: number;
              ih?: number;
            }>;
          }
        ).faceLandmarkBox(src),
      dataUrl,
    ),
  );
  if (!outcome.found) {
    return { found: false, yaw: null, eyeOpen: null, mouthOpen: null, eyeDist: null, iw: null, ih: null };
  }
  return {
    found: true,
    yaw: outcome.yaw ?? null,
    eyeOpen: outcome.eyeOpen ?? null,
    mouthOpen: outcome.mouthOpen ?? null,
    eyeDist: outcome.eyeDist ?? null,
    iw: outcome.iw ?? null,
    ih: outcome.ih ?? null,
  };
}
