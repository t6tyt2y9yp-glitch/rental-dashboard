import { GoogleGenAI } from "@google/genai";

const PRIMARY_MODEL = "gemini-3.6-flash";
/** Lighter fallback when the primary model stays overloaded / unavailable. */
const FALLBACK_MODEL = "gemini-3.5-flash-lite";
const MAX_GEMINI_ATTEMPTS = 3;

const SYSTEM_INSTRUCTION = `Analyze this handwritten rental receipt or notebook ledger page.
Extract ALL of these fields:
1. unit: the tenant or unit identifier next to "RECEIVED from" (e.g. "9n", "9N", "8N", "Unit 1"). Copy as written.
2. payment_type: what this receipt pays for. Use exactly one of:
   - "full": rent AND electricity were paid (e.g. "₱2,500 + ₱126").
   - "rent_only": only RENT was paid; there is no electricity amount (e.g. "Rent only", "₱2,500 rent").
   - "electricity_only": only ELECTRICITY was paid; there is no rent amount.
3. current_reading: the current kWh meter reading as a number ONLY (digits). Look anywhere near the top header / title area, including when the reading is jammed against printed text with no space (e.g. "RECEIPT713kwh", "RECEIPT 713 kWh", "713kwh"). Extract only the numeric value (713). Do not include the word kWh/Kwh. If payment_type is "rent_only", return null. If the reading is missing or unreadable, return null — NEVER guess and NEVER skip the other fields.
4. payment_date: the receipt date as ISO YYYY-MM-DD (e.g. "2026-11-18" from "Date: November 18, 2026").
5. rent_paid: the rent peso amount as a number (e.g. 2500 from "₱2,500 + ₱126").
6. electricity_paid: the electricity peso amount as a number (e.g. 126). Use 0 for rent_only receipts.
7. billing_period: ALWAYS extract the period from parentheses and/or after "As payment for" / "payment for", even when handwriting is cursive or the hyphen is tight with no spaces (e.g. "October-November 2026", "(October-November 2026)"). Write month names in full with spaced hyphens like "October - November 2026" (expand abbreviations such as "Oct - Nov 2026"). If the billing period is missing, blank, cut off, or unreadable, return null (not an empty string and not a guess).
8. total_paid: the total peso amount paid as a number (e.g. 2626).
9. payment_method: "Cash" or "GCash" if the receipt shows it, otherwise null.

Return ONLY a raw JSON object with exactly these keys:
unit (string), payment_type ("full"|"rent_only"|"electricity_only"), current_reading (number|null), payment_date (string|null), rent_paid (number|null), electricity_paid (number|null), billing_period (string|null), total_paid (number|null), payment_method (string|null).
Do not use markdown or code fences.
If a field is missing, use an empty string for unit/payment_date strings, null for billing_period when unreadable/missing, or null for numbers. A missing kWh reading must never stop you from extracting the other fields.`;

type PaymentType = "full" | "rent_only" | "electricity_only";

type ReceiptExtraction = {
  unit: string;
  payment_type: PaymentType;
  current_reading: number | null;
  /** Alias of current_reading kept for older clients. */
  current_kwh: number | null;
  /** True when a full/electricity receipt has no readable kWh reading. */
  missing_kwh: boolean;
  payment_date: string | null;
  rent_paid: number | null;
  electricity_paid: number | null;
  billing_period: string | null;
  total_paid: number | null;
  payment_method: "Cash" | "GCash" | null;
};

type ReceiptErrorType = "EXTERNAL_OVERLOAD" | "IMAGE_ERROR";

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
]);

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** Clean Staff-facing copy — never includes HTTP codes, model names, or raw API text. */
const STAFF_EXTERNAL_MESSAGE =
  "Scanner is temporarily unavailable—please tap Retry.";

function jsonError(
  errorType: ReceiptErrorType,
  message: string,
  status: number,
  adminDetails?: string,
) {
  const body: Record<string, string> = {
    errorType,
    message,
    error: message,
  };
  if (adminDetails) {
    body.adminDetails = adminDetails;
  }
  return Response.json(body, { status });
}

function getGeminiErrorStatus(error: unknown) {
  if (!error || typeof error !== "object") {
    return NaN;
  }
  if ("status" in error) {
    const status = Number((error as { status?: unknown }).status);
    if (Number.isFinite(status)) {
      return status;
    }
  }
  if ("code" in error) {
    const code = Number((error as { code?: unknown }).code);
    if (Number.isFinite(code)) {
      return code;
    }
  }
  return NaN;
}

function getGeminiErrorText(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  try {
    return JSON.stringify(error ?? "");
  } catch {
    return "Receipt extraction failed.";
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseImage(body: unknown): { data: string; mimeType: string } | null {
  if (!body || typeof body !== "object") {
    return null;
  }

  const record = body as Record<string, unknown>;
  const rawImage = record.image ?? record.imageBase64;
  if (typeof rawImage !== "string" || rawImage.trim().length === 0) {
    return null;
  }

  let mimeType =
    typeof record.mimeType === "string" ? record.mimeType.toLowerCase() : "";
  let data = rawImage.trim();

  const dataUrl = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(data);
  if (dataUrl) {
    mimeType = dataUrl[1].toLowerCase();
    data = dataUrl[2];
  }

  data = data.replace(/\s/g, "");
  if (!mimeType) {
    mimeType = "image/jpeg";
  }

  if (!ALLOWED_MIME_TYPES.has(mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    return null;
  }

  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const bytes = (data.length * 3) / 4 - padding;
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_IMAGE_BYTES) {
    return null;
  }

  return { data, mimeType };
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === "string") {
    const normalized = value.replace(/,/g, "").replace(/[^\d.-]/g, "");
    if (normalized === "" || normalized === "-" || normalized === ".") {
      return null;
    }
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).trim();
  return text ? text : null;
}

const MONTH_FULL_NAMES: Record<string, string> = {
  jan: "January",
  january: "January",
  feb: "February",
  february: "February",
  mar: "March",
  march: "March",
  apr: "April",
  april: "April",
  may: "May",
  jun: "June",
  june: "June",
  jul: "July",
  july: "July",
  aug: "August",
  august: "August",
  sep: "September",
  sept: "September",
  september: "September",
  oct: "October",
  october: "October",
  nov: "November",
  november: "November",
  dec: "December",
  december: "December",
};

function normalizeBillingPeriod(value: unknown): string | null {
  const text = toNullableString(value);
  if (!text) {
    return null;
  }

  // Drop wrapping parentheses, expand month abbreviations, and space tight hyphens.
  const unwrapped = text.replace(/^\((.*)\)$/, "$1").trim();
  const expanded = unwrapped.replace(/[A-Za-z]+\.?/g, (token) => {
    const key = token.replace(/\./g, "").toLowerCase();
    return MONTH_FULL_NAMES[key] ?? token;
  });
  const spaced = expanded
    .replace(/([A-Za-z0-9])\s*[-–—]\s*([A-Za-z0-9])/g, "$1 - $2")
    .replace(/\s+/g, " ")
    .trim();
  return spaced || null;
}

function toIsoDate(value: unknown): string | null {
  const text = toNullableString(value);
  if (!text) {
    return null;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }

  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) {
    return null;
  }

  return new Date(parsed).toISOString().slice(0, 10);
}

function normalizePaymentType(
  value: unknown,
  rentPaid: number | null,
  electricityPaid: number | null,
): PaymentType {
  const text = typeof value === "string" ? value.toLowerCase().trim() : "";
  const compact = text.replace(/[^a-z]/g, "");
  if (compact === "rentonly" || compact === "rent") {
    return "rent_only";
  }
  if (
    compact === "electricityonly" ||
    compact === "electonly" ||
    compact === "electricity" ||
    compact === "elect"
  ) {
    return "electricity_only";
  }
  if (compact === "full" || compact === "rentandelectricity") {
    return "full";
  }

  // Model gave nothing usable — infer from the amounts.
  const hasRent = rentPaid !== null && rentPaid > 0;
  const hasElectricity = electricityPaid !== null && electricityPaid > 0;
  if (hasRent && !hasElectricity) {
    return "rent_only";
  }
  if (hasElectricity && !hasRent) {
    return "electricity_only";
  }
  return "full";
}

function normalizePaymentMethod(value: unknown): "Cash" | "GCash" | null {
  const text = toNullableString(value)?.toLowerCase().replace(/[^a-z]/g, "");
  if (text === "cash") {
    return "Cash";
  }
  if (text === "gcash") {
    return "GCash";
  }
  return null;
}

function parseReceipt(text: string): ReceiptExtraction {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const jsonText = fenced?.[1] ?? trimmed;
  const parsed: unknown = JSON.parse(jsonText);

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The receipt could not be read clearly. Please re-scan.");
  }

  const record = parsed as Record<string, unknown>;
  const unit =
    toNullableString(record.unit) ??
    toNullableString(record.unitName) ??
    "";
  const payment_date = toIsoDate(record.payment_date);
  const rawRent = toNullableNumber(record.rent_paid);
  const rawElectricity = toNullableNumber(record.electricity_paid);
  const billing_period = normalizeBillingPeriod(record.billing_period);
  const rawTotal =
    toNullableNumber(record.total_paid) ?? toNullableNumber(record.amountPaid);
  const payment_type = normalizePaymentType(
    record.payment_type,
    rawRent,
    rawElectricity,
  );

  const rawReading =
    toNullableNumber(record.current_reading) ??
    toNullableNumber(record.current_kwh) ??
    toNullableNumber(record.currentReading);

  // Rent-only receipts never need a meter reading or electricity amount.
  if (payment_type === "rent_only") {
    return {
      unit,
      payment_type,
      current_reading: null,
      current_kwh: null,
      missing_kwh: false,
      payment_date,
      rent_paid: rawRent ?? rawTotal,
      electricity_paid: 0,
      billing_period,
      total_paid: rawTotal ?? rawRent,
      payment_method: normalizePaymentMethod(record.payment_method),
    };
  }

  // A missing/unreadable kWh must never reject the scan — flag it instead.
  const current_reading =
    rawReading !== null && rawReading > 0 ? rawReading : null;

  return {
    unit,
    payment_type,
    current_reading,
    current_kwh: current_reading,
    missing_kwh: current_reading === null,
    payment_date,
    rent_paid: rawRent,
    electricity_paid: rawElectricity,
    billing_period,
    total_paid: rawTotal,
    payment_method: normalizePaymentMethod(record.payment_method),
  };
}

function publicErrorMessage(error: unknown, apiKey: string) {
  const message =
    error instanceof Error ? error.message : "Receipt extraction failed.";
  return message.split(apiKey).join("[redacted]");
}

function shortAdminReason(error: unknown, apiKey: string) {
  const raw = publicErrorMessage(error, apiKey)
    .replace(/\s+/g, " ")
    .replace(/gemini-[\w.-]+/gi, "model")
    .trim();
  if (!raw) {
    return "unknown error";
  }
  return raw.length > 120 ? `${raw.slice(0, 117)}…` : raw;
}

/** Technical diagnostic line for Admin only — never sent as Staff `message`. */
function buildAdminDetails(error: unknown, apiKey: string): string {
  const status = getGeminiErrorStatus(error);
  const text = getGeminiErrorText(error);
  const timedOut =
    status === 504 || /timeout|timed out|DEADLINE_EXCEEDED/i.test(text);

  if (timedOut) {
    return "[TIMEOUT] Request timed out.";
  }
  if (status === 429 || /429|RESOURCE_EXHAUSTED|rate.?limit|quota/i.test(text)) {
    return "[429] Gemini rate/quota limit reached—wait 1 minute and retry.";
  }
  if (status === 503 || /503|UNAVAILABLE|overloaded/i.test(text)) {
    return "[503] Gemini server overloaded.";
  }
  if (status === 404 || /404|NOT_FOUND/i.test(text)) {
    return `[404] API error: ${shortAdminReason(error, apiKey)}`;
  }
  if (status === 403 || /403|PERMISSION_DENIED/i.test(text)) {
    return `[403] API error: ${shortAdminReason(error, apiKey)}`;
  }
  if (status === 401 || /401|UNAUTHENTICATED/i.test(text)) {
    return `[401] API error: ${shortAdminReason(error, apiKey)}`;
  }
  if (status === 400 || /400|INVALID_ARGUMENT/i.test(text)) {
    return `[400] API error: ${shortAdminReason(error, apiKey)}`;
  }
  if (Number.isFinite(status) && status > 0) {
    return `[${status}] API error: ${shortAdminReason(error, apiKey)}`;
  }
  return `[API] ${shortAdminReason(error, apiKey)}`;
}

function isExternalOverloadError(error: unknown) {
  const status = getGeminiErrorStatus(error);
  // Gemini HTTP / API failures are always server/external — never IMAGE_ERROR.
  if ([400, 401, 403, 404, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }

  const message = getGeminiErrorText(error);
  return /404|NOT_FOUND|400|401|403|INVALID_ARGUMENT|PERMISSION|UNAUTHENTICATED|503|429|500|502|504|UNAVAILABLE|RESOURCE_EXHAUSTED|rate.?limit|timeout|timed out|ECONNRESET|ENOTFOUND|fetch failed|network|overloaded|quota|model/i.test(
    message,
  );
}

/** 404/auth/bad-request will not recover on the same model — skip primary retries. */
function shouldRetryPrimaryModel(error: unknown) {
  const status = getGeminiErrorStatus(error);
  if ([400, 401, 403, 404].includes(status)) {
    return false;
  }
  const message = getGeminiErrorText(error);
  if (/404|NOT_FOUND|INVALID_ARGUMENT|PERMISSION_DENIED|UNAUTHENTICATED/i.test(message)) {
    return false;
  }
  return isExternalOverloadError(error);
}

const RECEIPT_RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "unit",
    "payment_type",
    "current_reading",
    "payment_date",
    "rent_paid",
    "electricity_paid",
    "billing_period",
    "total_paid",
    "payment_method",
  ],
  properties: {
    unit: { type: "string" },
    payment_type: {
      type: "string",
      enum: ["full", "rent_only", "electricity_only"],
    },
    current_reading: {
      anyOf: [{ type: "number" }, { type: "null" }],
    },
    payment_date: {
      anyOf: [{ type: "string" }, { type: "null" }],
    },
    rent_paid: {
      anyOf: [{ type: "number" }, { type: "null" }],
    },
    electricity_paid: {
      anyOf: [{ type: "number" }, { type: "null" }],
    },
    billing_period: {
      anyOf: [{ type: "string" }, { type: "null" }],
    },
    total_paid: {
      anyOf: [{ type: "number" }, { type: "null" }],
    },
    payment_method: {
      anyOf: [{ type: "string" }, { type: "null" }],
    },
  },
} as const;

async function generateReceiptOnce(
  ai: GoogleGenAI,
  image: { data: string; mimeType: string },
  model: string,
) {
  return ai.models.generateContent({
    model,
    contents: [
      {
        inlineData: {
          mimeType: image.mimeType,
          data: image.data,
        },
      },
    ],
    config: {
      systemInstruction: SYSTEM_INSTRUCTION,
      responseMimeType: "application/json",
      responseJsonSchema: RECEIPT_RESPONSE_SCHEMA,
    },
  });
}

async function generateReceiptWithRetry(
  ai: GoogleGenAI,
  image: { data: string; mimeType: string },
) {
  let lastError: unknown;
  let primaryOverload = false;

  for (let attempt = 0; attempt < MAX_GEMINI_ATTEMPTS; attempt += 1) {
    try {
      return await generateReceiptOnce(ai, image, PRIMARY_MODEL);
    } catch (error) {
      lastError = error;
      if (!isExternalOverloadError(error)) {
        throw error;
      }
      primaryOverload = true;
      const isLastAttempt = attempt >= MAX_GEMINI_ATTEMPTS - 1;
      if (!shouldRetryPrimaryModel(error) || isLastAttempt) {
        break;
      }
      // 2s → 4s → 8s exponential backoff on 503 / 429.
      const delayMs = 2000 * 2 ** attempt;
      await sleep(delayMs);
    }
  }

  if (primaryOverload) {
    try {
      // Fallback uses default model parameters (no temperature / topP / topK).
      return await generateReceiptOnce(ai, image, FALLBACK_MODEL);
    } catch (fallbackError) {
      lastError = fallbackError;
      if (!isExternalOverloadError(fallbackError)) {
        throw fallbackError;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Receipt extraction failed.");
}

export async function POST(request: Request) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return jsonError(
      "EXTERNAL_OVERLOAD",
      STAFF_EXTERNAL_MESSAGE,
      500,
      "[500] Server is missing GEMINI_API_KEY.",
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("IMAGE_ERROR", "Request body must be JSON.", 400);
  }

  const image = parseImage(body);
  if (!image) {
    return jsonError(
      "IMAGE_ERROR",
      "Expected a base64 image in the image field, optionally as a data URL.",
      400,
    );
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await generateReceiptWithRetry(ai, image);

    if (!response.text) {
      return jsonError(
        "EXTERNAL_OVERLOAD",
        STAFF_EXTERNAL_MESSAGE,
        503,
        "[503] Gemini server overloaded.",
      );
    }

    try {
      return Response.json(parseReceipt(response.text));
    } catch (parseError) {
      const message = publicErrorMessage(parseError, apiKey);
      return jsonError("IMAGE_ERROR", message, 422);
    }
  } catch (error) {
    // Staff gets a clean message; Admin gets status/reason via adminDetails.
    if (isExternalOverloadError(error)) {
      return jsonError(
        "EXTERNAL_OVERLOAD",
        STAFF_EXTERNAL_MESSAGE,
        503,
        buildAdminDetails(error, apiKey),
      );
    }

    console.error(
      "Receipt extraction failed:",
      publicErrorMessage(error, apiKey),
    );
    return jsonError(
      "EXTERNAL_OVERLOAD",
      STAFF_EXTERNAL_MESSAGE,
      502,
      buildAdminDetails(error, apiKey),
    );
  }
}
