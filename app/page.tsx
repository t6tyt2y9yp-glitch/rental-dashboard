"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  createClient,
  type Session,
  type RealtimePostgresChangesPayload,
  type SupabaseClient,
  type User,
} from "@supabase/supabase-js";
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
  useVelocity,
  type Transition,
} from "framer-motion";

const RENT_TIERS = [2500, 3000, 5000] as const;

/** Smooth card expand/collapse and list reflow — soft deceleration, no hard stop. */
const APPLE_FLUID = {
  type: "spring",
  stiffness: 300,
  damping: 32,
  mass: 0.9,
} as const satisfies Transition;

/** Tab pills, chevrons, and press rebounds. */
const APPLE_SNAPPY = {
  type: "spring",
  stiffness: 460,
  damping: 34,
  mass: 0.8,
} as const satisfies Transition;

/** Pop-ups, sheets, and success modal. */
const APPLE_MODAL = {
  type: "spring",
  stiffness: 320,
  damping: 28,
  mass: 0.95,
} as const satisfies Transition;

/** Weighted tab slide — heavy mass and light damping give momentum and a soft overshoot. */
const APPLE_WEIGHTED_SLIDE = {
  type: "spring" as const,
  stiffness: 240,
  damping: 21,
  mass: 1.2,
  restDelta: 0.5,
};

const TAB_EXIT_SPRING = {
  type: "spring" as const,
  stiffness: 260,
  damping: 26,
  mass: 1.1,
};

/** Dock padding (Tailwind p-1.5) — lens and pointer math share this inset. */
const DOCK_PADDING_PX = 6;

type DashboardTab = "units" | "ledger" | "expenses";

const DASHBOARD_TAB_ORDER: DashboardTab[] = ["units", "ledger", "expenses"];

const tabPanelVariants = {
  enter: (direction: number) => ({
    x: direction > 0 ? "92%" : "-92%",
    opacity: 0.65,
    scale: 0.96,
  }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
    transition: APPLE_WEIGHTED_SLIDE,
  },
  exit: (direction: number) => ({
    x: direction > 0 ? "-92%" : "92%",
    opacity: 0.55,
    scale: 0.96,
    transition: TAB_EXIT_SPRING,
  }),
};

/** Magnifier lift and per-tab magnify spring inside the dock. */
const DOCK_LENS_SPRING = {
  type: "spring" as const,
  stiffness: 380,
  damping: 24,
  mass: 0.7,
};

type HapticType =
  | "selection"
  | "light"
  | "medium"
  | "success"
  | "warning"
  | "error";

const HAPTIC_PATTERNS: Record<HapticType, number | number[]> = {
  selection: 8,
  light: 12,
  medium: 20,
  success: [15, 45, 25],
  warning: [35, 50, 35],
  error: [90, 45, 140],
};

function triggerHaptic(type: HapticType) {
  try {
    navigator.vibrate?.(HAPTIC_PATTERNS[type]);
  } catch {
    // iOS Safari and unsupported browsers ignore vibration safely.
  }
}
const UNIT_STATUSES = ["Occupied", "Vacant", "Maintenance"] as const;
const PAYMENT_STATUSES = ["Paid", "Partial", "Unpaid"] as const;
const PAYMENT_METHODS = ["Cash", "GCash"] as const;
const PAYMENT_TYPES = ["full", "rent_only", "electricity_only"] as const;
const PAYMENT_TYPE_LABELS: Record<(typeof PAYMENT_TYPES)[number], string> = {
  full: "Full",
  rent_only: "Rent Only",
  electricity_only: "Electricity Only",
};
const ADMIN_EMAIL = "kylemata313131@gmail.com";
const DISPLAY_NAME_BY_EMAIL: Record<string, string> = {
  [ADMIN_EMAIL]: "Kyle",
};
const ELECTRICITY_RATE_STORAGE_KEY = "rental-dashboard:electricity-rate";
const ELECTRICITY_RATE_DISMISSED_KEY =
  "rental-dashboard:electricity-rate-dismissed-at";
/** Toggle silly suffixes on warning / error / blocker copy. Set false to disable. */
const ALERT_SUFFIX_ENABLED = true;
const ALERT_SUFFIXES = [
  ", Renzo.",
  ", dumbass.",
  ", yot.",
  ", midget.",
  ", procrastinator.",
  ", dickhead.",
  ", you mentally challenged individual.",
  ", beggar.",
  ", cunt.",
  ", retard.",
  ", mihay.",
  ", mata.",
] as const;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ALERT_SUFFIX_PATTERN = new RegExp(
  `(?:${ALERT_SUFFIXES.map((suffix) => escapeRegExp(suffix)).join("|")})$`,
  "iu",
);

function stripAlertSuffixes(message: string) {
  let text = message.replace(ALERT_SUFFIX_PATTERN, "").trimEnd();
  // Also drop a trailing period/exclamation left on the base copy.
  text = text.replace(/[.!]+\s*$/u, "").trimEnd();
  return text;
}

function messageAlreadyHasAlertSuffix(message: string) {
  return ALERT_SUFFIX_PATTERN.test(message.trimEnd());
}

function pickRandomAlertSuffix() {
  const index = Math.floor(Math.random() * ALERT_SUFFIXES.length);
  return ALERT_SUFFIXES[index] ?? ALERT_SUFFIXES[0];
}

function formatAlert(message: string) {
  // Already locked in (e.g. formatted when set into state) — do not re-roll.
  if (messageAlreadyHasAlertSuffix(message)) {
    return message;
  }

  const trimmed = stripAlertSuffixes(message);
  if (!trimmed) {
    return message;
  }
  if (!ALERT_SUFFIX_ENABLED) {
    return `${trimmed}.`;
  }
  return `${trimmed}${pickRandomAlertSuffix()}`;
}
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

type RentTier = (typeof RENT_TIERS)[number];
type UnitStatus = (typeof UNIT_STATUSES)[number];
type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
type PaymentMethod = (typeof PAYMENT_METHODS)[number];
type PaymentType = (typeof PAYMENT_TYPES)[number];

type ReceiptExtraction = {
  unit: string;
  payment_type?: PaymentType | null;
  current_reading?: number | null;
  /** Legacy alias of current_reading. */
  current_kwh?: number | null;
  missing_kwh?: boolean;
  payment_date: string | null;
  rent_paid: number | null;
  electricity_paid: number | null;
  billing_period: string | null;
  total_paid: number | null;
  payment_method?: PaymentMethod | null;
};

type BatchMatchedUnit = {
  unitId: string;
  label: string;
  baseRent: RentTier;
};

type ReceiptErrorType = "EXTERNAL_OVERLOAD" | "IMAGE_ERROR";

type BatchFailedItem = {
  fileName: string;
  /** Tenant/unit name detected by OCR, shown instead of the raw filename. */
  unitLabel?: string | null;
  /** Clean Staff-facing reason (no HTTP codes / API internals). */
  reason: string;
  errorType: ReceiptErrorType;
  /** Admin-only diagnostic (e.g. "[429] Gemini rate/quota…"). */
  adminDetails?: string | null;
  /** Kept for EXTERNAL_OVERLOAD so Retry can re-scan without a retake. */
  file?: File;
};

const STAFF_SCANNER_UNAVAILABLE_MESSAGE =
  "Scanner is temporarily unavailable—please tap Retry.";

type BatchProgress = {
  current: number;
  total: number;
};

type DashboardUnit = {
  id: string;
  label: string;
  baseRent: RentTier;
  status: UnitStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod | "";
  /** What the pending/active receipt covers (Full, Rent Only, Electricity Only). */
  paymentType: PaymentType;
  /** OCR could not read the kWh meter reading. Derived/cleared via isMissingKwh. */
  missingKwh: boolean;
  paymentId: string | null;
  previousReading: string;
  currentReading: string;
  paymentDate: string;
  billingPeriod: string;
  /** OCR draft only — never overwrites active billingPeriod. */
  scannedBillingPeriod: string | null;
  rentPaid: string;
  electricityPaid: string;
  amountPaid: string;
  balance: number;
  receiptUrl: string | null;
  message: string | null;
};

type UnitRow = Record<string, unknown>;
type PaymentRow = Record<string, unknown>;

type LedgerEntry = {
  id: string;
  unitName: string;
  totalPaid: number;
  baseRent: number;
  rentPaid: number | null;
  consumedKwh: number | null;
  electricityRate: number | null;
  electricityCharge: number | null;
  billingPeriod: string | null;
  amountPaid: number | null;
  wholeNumber: boolean;
  datePaid: string;
  paymentMethod: string;
  status: PaymentStatus;
  receiptUrl: string | null;
  receivedBy: string;
};

type PaymentHistoryRecord = {
  id: string;
  unitId: string | null;
  unitName: string;
  paymentType: PaymentType | null;
  totalDue: number | null;
  paymentDate: string | null;
  baseRent: number | null;
  rentPaid: number | null;
  consumedKwh: number | null;
  electricityRate: number | null;
  electricityCharge: number | null;
  billingPeriod: string | null;
  amountPaid: number | null;
  totalPaid: number | null;
  paymentMethod: string;
  status: PaymentStatus;
  receiptUrl: string | null;
  receivedBy: string | null;
};

type PaymentEditDraft = {
  id: string;
  unitName: string;
  baseRent: string;
  rentPaid: string;
  electricityPaid: string;
  consumedKwh: string;
  totalDue: string;
  paymentMethod: PaymentMethod | "";
  status: PaymentStatus;
  billingPeriod: string;
  paymentDate: string;
};

type MeterBill = {
  consumed: number | null;
  electricityCharge: number | null;
  totalAmountDue: number | null;
  roundsToWholePeso: boolean;
};

function asBalance(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return 0;
  }
  const amount = typeof value === "number" ? value : Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

function readingToInput(value: unknown) {
  if (value === null || value === undefined || value === "") {
    return "";
  }
  const amount = typeof value === "number" ? value : Number(value);
  return Number.isFinite(amount) ? String(amount) : "";
}

function moneyToInput(value: unknown) {
  return readingToInput(value);
}

function getManilaDateParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);

  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);

  return {
    year: Number.isFinite(year) ? year : date.getFullYear(),
    // 0-indexed month to match MONTH_NAMES
    monthIndex: Number.isFinite(month) ? month - 1 : date.getMonth(),
    day: Number.isFinite(day) ? day : date.getDate(),
  };
}

function formatBillingPeriodRange(
  startMonthIndex: number,
  startYear: number,
  endMonthIndex: number,
  endYear: number,
) {
  if (startYear === endYear) {
    return `${MONTH_NAMES[startMonthIndex]} - ${MONTH_NAMES[endMonthIndex]} ${endYear}`;
  }
  return `${MONTH_NAMES[startMonthIndex]} ${startYear} - ${MONTH_NAMES[endMonthIndex]} ${endYear}`;
}

/** `YYYY-MM` in Asia/Manila, compared to settings.last_auto_rollover_month. */
function getManilaYearMonth(date: Date) {
  const { year, monthIndex } = getManilaDateParts(date);
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
}

/**
 * Expected period in Asia/Manila.
 * Before the 10th: (month - 2) – (month - 1). On/after the 10th: (month - 1) – month.
 * Dec 3 → October - November. Dec 10 → November - December.
 */
function getExpectedBillingPeriod(date: Date) {
  const { year, monthIndex, day } = getManilaDateParts(date);
  const endMonthIndex = day < 10 ? (monthIndex + 11) % 12 : monthIndex;
  const endYear = day < 10 && monthIndex === 0 ? year - 1 : year;
  const startMonthIndex = (endMonthIndex + 11) % 12;
  const startYear = startMonthIndex > endMonthIndex ? endYear - 1 : endYear;
  return formatBillingPeriodRange(
    startMonthIndex,
    startYear,
    endMonthIndex,
    endYear,
  );
}

function defaultBillingPeriodFromToday() {
  return getExpectedBillingPeriod(new Date());
}

function shiftBillingPeriod(currentPeriod: string, delta: number) {
  let period = currentPeriod.trim() || defaultBillingPeriodFromToday();
  if (delta === 0) {
    return period;
  }

  const step = delta > 0 ? 1 : -1;
  const count = Math.abs(delta);

  for (let index = 0; index < count; index += 1) {
    const match = /^([A-Za-z]+)\s*-\s*([A-Za-z]+)\s+(\d{4})$/.exec(period);
    if (!match) {
      period = defaultBillingPeriodFromToday();
      continue;
    }

    const startIndex = MONTH_NAMES.findIndex(
      (month) => month.toLowerCase() === match[1].toLowerCase(),
    );
    const endIndex = MONTH_NAMES.findIndex(
      (month) => month.toLowerCase() === match[2].toLowerCase(),
    );
    const endYear = Number(match[3]);
    if (startIndex < 0 || endIndex < 0 || !Number.isFinite(endYear)) {
      period = defaultBillingPeriodFromToday();
      continue;
    }

    if (step > 0) {
      const nextStart = endIndex;
      const nextEnd = (endIndex + 1) % 12;
      const nextYear = endIndex === 11 ? endYear + 1 : endYear;
      period = `${MONTH_NAMES[nextStart]} - ${MONTH_NAMES[nextEnd]} ${nextYear}`;
    } else {
      const prevEnd = startIndex;
      const prevStart = (startIndex - 1 + 12) % 12;
      const startYear = startIndex > endIndex ? endYear - 1 : endYear;
      period = `${MONTH_NAMES[prevStart]} - ${MONTH_NAMES[prevEnd]} ${startYear}`;
    }
  }

  return period;
}

function getNextBillingPeriod(currentPeriod: string) {
  const trimmed = currentPeriod.trim();
  if (!trimmed) {
    return defaultBillingPeriodFromToday();
  }
  return shiftBillingPeriod(trimmed, 1);
}

type PendingPeriodChange = {
  direction: "next" | "prev";
  from: string;
  to: string;
};

function readStoredElectricityRate() {
  try {
    return localStorage.getItem(ELECTRICITY_RATE_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredElectricityRate(value: string) {
  try {
    if (!value) {
      localStorage.removeItem(ELECTRICITY_RATE_STORAGE_KEY);
      return;
    }
    localStorage.setItem(ELECTRICITY_RATE_STORAGE_KEY, value);
  } catch {
    // Ignore storage failures (private mode, etc.).
  }
}

function clearStoredElectricityRate() {
  writeStoredElectricityRate("");
}

function readRateNoticeDismissedAt() {
  try {
    return localStorage.getItem(ELECTRICITY_RATE_DISMISSED_KEY);
  } catch {
    return null;
  }
}

function writeRateNoticeDismissedAt(iso: string) {
  try {
    localStorage.setItem(ELECTRICITY_RATE_DISMISSED_KEY, iso);
  } catch {
    // Ignore storage failures (private mode, etc.).
  }
}

type ElectricityRateMeta = {
  rate: number | null;
  updatedBy: string | null;
  updatedAt: string | null;
};

type ElectricityRateNotice = {
  rate: number | null;
  updatedBy: string;
  updatedAt: string;
};

function rateMetaFromUnitRows(rows: UnitRow[]): ElectricityRateMeta {
  let best: ElectricityRateMeta = {
    rate: null,
    updatedBy: null,
    updatedAt: null,
  };
  let bestTime = Number.NEGATIVE_INFINITY;

  for (const row of rows) {
    const updatedAt =
      typeof row.electricity_rate_updated_at === "string" &&
      row.electricity_rate_updated_at
        ? row.electricity_rate_updated_at
        : null;
    const updatedBy =
      typeof row.electricity_rate_updated_by === "string" &&
      row.electricity_rate_updated_by
        ? row.electricity_rate_updated_by
        : null;
    const raw = row.electricity_rate;
    const parsed =
      raw === null || raw === undefined || raw === ""
        ? null
        : Number(raw);
    const rate =
      parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    const time = updatedAt ? Date.parse(updatedAt) : Number.NEGATIVE_INFINITY;

    if (
      time > bestTime ||
      (time === bestTime && best.rate == null && rate != null)
    ) {
      bestTime = time;
      best = { rate, updatedBy, updatedAt };
    }
  }

  return best;
}

function formatRateNoticeTime(iso: string) {
  try {
    return `${new Date(iso).toLocaleString("en-PH", {
      timeZone: "Asia/Singapore",
      dateStyle: "medium",
      timeStyle: "short",
    })} (Asia/Singapore)`;
  } catch {
    return iso;
  }
}

function formatRateNoticeActor(email: string | null | undefined) {
  if (!email) {
    return "someone";
  }
  return DISPLAY_NAME_BY_EMAIL[email] ?? email;
}

function shouldShowRateNotice(updatedAt: string | null | undefined) {
  if (!updatedAt) {
    return false;
  }
  const dismissedAt = readRateNoticeDismissedAt();
  if (!dismissedAt) {
    return true;
  }
  const updatedMs = Date.parse(updatedAt);
  const dismissedMs = Date.parse(dismissedAt);
  if (!Number.isFinite(updatedMs)) {
    return false;
  }
  if (!Number.isFinite(dismissedMs)) {
    return true;
  }
  return updatedMs > dismissedMs;
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const sync = () => setIsMobile(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  return isMobile;
}

type AudioContextRef = { current: AudioContext | null };

function getAudioContextConstructor(): (typeof AudioContext) | null {
  if (typeof window === "undefined") {
    return null;
  }
  const withWebkit = window as Window & {
    webkitAudioContext?: typeof AudioContext;
  };
  return window.AudioContext ?? withWebkit.webkitAudioContext ?? null;
}

function unlockAudio(audioCtxRef: AudioContextRef) {
  try {
    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) {
      return;
    }
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
  } catch {
    // Silent fallback for unsupported / restricted browsers.
  }
}

function scheduleBellPartial(
  ctx: AudioContext,
  destination: AudioNode,
  frequency: number,
  startAt: number,
  peakGain: number,
  duration: number,
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(frequency, startAt);
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peakGain, startAt + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  osc.connect(gain);
  gain.connect(destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.05);
}

function playApplePayChime(audioCtxRef: AudioContextRef) {
  try {
    unlockAudio(audioCtxRef);
    const ctx = audioCtxRef.current;
    if (!ctx) {
      return;
    }
    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.18, ctx.currentTime);
    master.connect(ctx.destination);

    const t0 = ctx.currentTime;
    // Note 1: B5 + 2nd harmonic
    scheduleBellPartial(ctx, master, 987.77, t0, 1, 0.28);
    scheduleBellPartial(ctx, master, 1975.53, t0, 0.2, 0.28);
    // Note 2: E6 + 2nd harmonic
    scheduleBellPartial(ctx, master, 1318.51, t0 + 0.11, 1, 0.55);
    scheduleBellPartial(ctx, master, 2637.02, t0 + 0.11, 0.2, 0.55);
  } catch {
    // Silent fallback if audio is blocked or unavailable.
  }
}

const appleErrorSfxCooldownRef = { current: 0 };
const APPLE_ERROR_SFX_COOLDOWN_MS = 500;

function scheduleErrorThud(
  ctx: AudioContext,
  destination: AudioNode,
  options: {
    startAt: number;
    triHz: number;
    sawHz: number;
    lowpassHz: number;
    duration: number;
  },
) {
  const { startAt, triHz, sawHz, lowpassHz, duration } = options;

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(lowpassHz, startAt);
  filter.Q.setValueAtTime(0.7, startAt);
  filter.connect(destination);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(1, startAt + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  gain.connect(filter);

  const triangle = ctx.createOscillator();
  triangle.type = "triangle";
  triangle.frequency.setValueAtTime(triHz, startAt);
  triangle.connect(gain);

  const saw = ctx.createOscillator();
  saw.type = "sawtooth";
  saw.frequency.setValueAtTime(sawHz, startAt);
  const sawGain = ctx.createGain();
  sawGain.gain.setValueAtTime(0.32, startAt);
  saw.connect(sawGain);
  sawGain.connect(gain);

  triangle.start(startAt);
  saw.start(startAt);
  triangle.stop(startAt + duration + 0.05);
  saw.stop(startAt + duration + 0.05);
}

function playAppleErrorSfx(
  audioCtxRef: AudioContextRef,
  options?: { haptic?: boolean },
) {
  try {
    const now =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - appleErrorSfxCooldownRef.current < APPLE_ERROR_SFX_COOLDOWN_MS) {
      return;
    }
    appleErrorSfxCooldownRef.current = now;

    unlockAudio(audioCtxRef);
    const ctx = audioCtxRef.current;
    if (!ctx) {
      return;
    }
    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-18, ctx.currentTime);
    compressor.knee.setValueAtTime(12, ctx.currentTime);
    compressor.ratio.setValueAtTime(8, ctx.currentTime);
    compressor.attack.setValueAtTime(0.003, ctx.currentTime);
    compressor.release.setValueAtTime(0.12, ctx.currentTime);
    compressor.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.75, ctx.currentTime);
    master.connect(compressor);

    const t0 = ctx.currentTime;
    // Thud 1
    scheduleErrorThud(ctx, master, {
      startAt: t0,
      triHz: 210,
      sawHz: 105,
      lowpassHz: 700,
      duration: 0.14,
    });
    // Thud 2
    scheduleErrorThud(ctx, master, {
      startAt: t0 + 0.14,
      triHz: 155,
      sawHz: 77.5,
      lowpassHz: 600,
      duration: 0.24,
    });

    if (options?.haptic !== false) {
      triggerHaptic("error");
    }
  } catch {
    // Silent fallback if audio is blocked or unavailable.
  }
}

function PaymentStatusBadge({
  status,
  isMobile,
  className,
  label,
}: {
  status: PaymentStatus;
  isMobile: boolean;
  className: string;
  label?: string;
}) {
  const text = label ?? status;
  if (!isMobile) {
    return <span className={className}>{text}</span>;
  }

  return (
    <motion.span
      key={status}
      initial={{ scale: 0.85 }}
      animate={{ scale: 1 }}
      transition={APPLE_SNAPPY}
      className={className}
    >
      {text}
    </motion.span>
  );
}

const AppleModalBackdrop = forwardRef<
  HTMLDivElement,
  {
    children: ReactNode;
    onDismiss?: () => void;
    zClass?: string;
    panelClassName?: string;
    isNightMode?: boolean;
  }
>(function AppleModalBackdrop(
  {
    children,
    onDismiss,
    zClass = "z-[55]",
    panelClassName = "w-full max-w-md",
    isNightMode = false,
  },
  ref,
) {
  return (
    <motion.div
      ref={ref}
      className={`fixed inset-0 ${zClass} flex items-end justify-center p-4 backdrop-blur-sm sm:items-center ${
        isNightMode ? "bg-black/70" : "bg-slate-900/40"
      } ${THEME_TRANSITION}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={APPLE_MODAL}
      onClick={onDismiss}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 10 }}
        transition={APPLE_MODAL}
        className={panelClassName}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </motion.div>
    </motion.div>
  );
});

function MobileSuccessOverlay({
  message,
  onDismiss,
  isNightMode = false,
}: {
  message: string;
  onDismiss: () => void;
  isNightMode?: boolean;
}) {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, 2200);
    return () => window.clearTimeout(timer);
  }, [message, onDismiss]);

  return (
    <motion.div
      className={`fixed inset-0 z-[70] flex items-center justify-center p-6 backdrop-blur-sm md:hidden ${
        isNightMode ? "bg-black/70" : "bg-slate-950/35"
      } ${THEME_TRANSITION}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={APPLE_MODAL}
      onClick={onDismiss}
    >
      <motion.div
        role="status"
        aria-live="polite"
        initial={{ opacity: 0, scale: 0.94, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 10 }}
        transition={APPLE_MODAL}
        className={`w-full max-w-sm rounded-3xl px-6 py-8 text-center shadow-2xl backdrop-blur-xl ${
          isNightMode
            ? "border border-zinc-700/80 bg-[#1C1C1E]/85 text-white"
            : "border border-white/40 bg-white/80"
        } ${THEME_TRANSITION}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto flex h-20 w-20 items-center justify-center">
          <svg viewBox="0 0 72 72" className="h-20 w-20" aria-hidden="true">
            <motion.circle
              cx="36"
              cy="36"
              r="30"
              fill="none"
              stroke="#16a34a"
              strokeWidth="4"
              initial={{ pathLength: 0, opacity: 0.35 }}
              animate={{ pathLength: 1, opacity: 1 }}
              transition={APPLE_FLUID}
            />
            <motion.path
              d="M22 37.5 L31.5 47 L51 27"
              fill="none"
              stroke="#16a34a"
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ ...APPLE_FLUID, delay: 0.08 }}
            />
          </svg>
        </div>
        <p
          className={`mt-4 text-lg font-semibold tracking-tight ${
            isNightMode ? "text-white" : "text-slate-900"
          }`}
        >
          {message}
        </p>
        <p
          className={`mt-1 text-sm ${
            isNightMode ? "text-zinc-400" : "text-slate-500"
          }`}
        >
          Tap anywhere to dismiss
        </p>
      </motion.div>
    </motion.div>
  );
}

type Expense = {
  id: string;
  description: string;
  amount: number;
  expenseDate: string;
};

function getBrowserSupabase(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    return null;
  }

  return createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
}

const supabase = getBrowserSupabase();

function peso(amount: number) {
  return `₱${amount.toLocaleString("en-PH")}`;
}

const THEME_TRANSITION = "transition-colors duration-700 ease-in-out";

type ThemePreference = "auto" | "light" | "dark";

function fieldClassFor(night: boolean) {
  return night
    ? "min-h-12 w-full rounded-lg border border-white/10 bg-[#2C2C2E] px-3 py-3 text-base font-normal tabular-nums text-white placeholder-zinc-400 outline-none focus:border-zinc-500"
    : "min-h-12 w-full rounded-lg border border-black/10 bg-white px-3 py-3 text-base font-normal tabular-nums text-slate-900 outline-none focus:border-slate-900";
}

function compactFieldClassFor(night: boolean) {
  return night
    ? "block h-9 w-full max-w-full min-w-0 appearance-none rounded-lg border border-white/10 bg-[#2C2C2E] px-2.5 text-sm font-normal tabular-nums text-white placeholder-zinc-500 outline-none focus:border-zinc-500"
    : "block h-9 w-full max-w-full min-w-0 appearance-none rounded-lg border border-black/10 bg-white px-2.5 text-sm font-normal tabular-nums text-slate-900 placeholder-slate-400 outline-none focus:border-slate-400";
}

const selectChevronStyle: CSSProperties = {
  backgroundImage:
    "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%238e8e93' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
  backgroundRepeat: "no-repeat",
  backgroundPosition: "right 0.6rem center",
  backgroundSize: "0.75rem",
};

const primaryButtonClass =
  "inline-flex min-h-12 w-full items-center justify-center rounded-lg bg-slate-900 px-4 py-3 text-sm font-medium text-white hover:bg-slate-700 sm:w-auto";

function secondaryButtonClassFor(night: boolean) {
  return night
    ? "inline-flex min-h-10 items-center justify-center rounded-lg border border-white/10 bg-[#2C2C2E] px-3 py-2 text-sm font-medium text-zinc-100 hover:bg-zinc-800"
    : "inline-flex min-h-10 items-center justify-center rounded-lg border border-black/10 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50";
}

function dangerButtonClassFor(night: boolean) {
  return night
    ? "inline-flex min-h-10 items-center justify-center rounded-lg border border-red-800 bg-red-950/70 px-3 py-2 text-sm font-medium text-red-300 hover:bg-red-950"
    : "inline-flex min-h-10 items-center justify-center rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800 hover:bg-rose-100";
}

/** @deprecated Prefer fieldClassFor(isNightMode) inside Home — kept for any stray refs during edit. */
const fieldClass = fieldClassFor(false);
const secondaryButtonClass = secondaryButtonClassFor(false);
const dangerButtonClass = dangerButtonClassFor(false);

function asRentTier(value: unknown): RentTier | null {
  const amount = typeof value === "number" ? value : Number(value);
  return RENT_TIERS.find((tier) => tier === amount) ?? null;
}

function asUnitStatus(value: unknown): UnitStatus {
  return UNIT_STATUSES.find((status) => status === value) ?? "Occupied";
}

function asPaymentStatus(value: unknown): PaymentStatus {
  if (value === "Paid" || value === "Partial" || value === "Unpaid") {
    return value;
  }
  return "Unpaid";
}

function asPaymentMethod(value: unknown): PaymentMethod | "" {
  return PAYMENT_METHODS.find((method) => method === value) ?? "";
}

function textValue(row: UnitRow, keys: string[]) {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number") {
      return String(value);
    }
  }
  return null;
}

function rowTime(row: PaymentRow) {
  const raw = row.created_at ?? row.inserted_at ?? row.updated_at;
  const time = typeof raw === "string" ? Date.parse(raw) : 0;
  return Number.isFinite(time) ? time : 0;
}

function mapUnits(unitRows: UnitRow[], paymentRows: PaymentRow[]): DashboardUnit[] {
  const latestPayment = new Map<string, PaymentRow>();

  for (const payment of paymentRows) {
    const unitId = payment.unit_id ?? payment.unitId;
    if (typeof unitId !== "string" && typeof unitId !== "number") {
      continue;
    }
    const key = String(unitId);
    const current = latestPayment.get(key);
    if (!current || rowTime(payment) >= rowTime(current)) {
      latestPayment.set(key, payment);
    }
  }

  return unitRows.flatMap((row) => {
    const baseRent = asRentTier(row.base_rent ?? row.baseRent);
    if (baseRent === null || row.id === undefined || row.id === null) {
      return [];
    }

    const id = String(row.id);
    const payment = latestPayment.get(id);
    const label =
      textValue(row, [
        "unit_number",
        "unit_name",
        "name",
        "label",
        "number",
        "code",
        "title",
      ]) ?? `Unit ${id.slice(0, 8)}`;

    return [
      {
        id,
        label,
        baseRent,
        status: asUnitStatus(row.status),
        paymentStatus: asPaymentStatus(row.payment_status ?? payment?.status),
        paymentMethod: asPaymentMethod(
          row.payment_method ?? payment?.payment_method ?? payment?.method,
        ),
        paymentType:
          asPaymentType(row.payment_type) ??
          (asPaymentStatus(row.payment_status ?? payment?.status) === "Partial"
            ? "electricity_only"
            : "full"),
        missingKwh: row.missing_kwh === true,
        // Don't re-link last month's Payments row after a new-month reset.
        paymentId:
          asPaymentStatus(row.payment_status) === "Unpaid" ||
          payment?.id === undefined ||
          payment?.id === null
            ? null
            : String(payment.id),
        previousReading: readingToInput(
          row.previous_reading ?? row.previousReading,
        ),
        currentReading: readingToInput(
          row.current_reading ?? row.currentReading,
        ),
        paymentDate:
          typeof row.payment_date === "string" && row.payment_date
            ? row.payment_date.slice(0, 10)
            : "",
        billingPeriod:
          typeof row.billing_period === "string" ? row.billing_period.trim() : "",
        // Fall back to the matching Paid Payments row so a null column never
        // turns a verified payment into a false "period could not be read".
        scannedBillingPeriod:
          typeof row.scanned_billing_period === "string" &&
          row.scanned_billing_period.trim()
            ? row.scanned_billing_period.trim()
            : asPaymentStatus(row.payment_status) === "Paid" &&
                asPaymentStatus(payment?.status) === "Paid" &&
                typeof payment?.billing_period === "string" &&
                payment.billing_period.trim()
              ? payment.billing_period.trim()
              : null,
        rentPaid: moneyToInput(row.rent_paid),
        electricityPaid: moneyToInput(row.electricity_paid),
        amountPaid: moneyToInput(row.total_paid ?? row.amount_paid),
        balance: asBalance(row.balance),
        // Units.receipt_url is the current-month draft; do not fall back to ledger history.
        receiptUrl:
          typeof row.receipt_url === "string" ? row.receipt_url : null,
        message: null,
      },
    ];
  });
}

function statusTone(status: PaymentStatus, night = false) {
  if (night) {
    if (status === "Paid") {
      return "bg-emerald-950/70 text-emerald-300 ring-emerald-800";
    }
    if (status === "Partial") {
      return "bg-orange-950/70 text-orange-300 ring-orange-800";
    }
    return "bg-red-950/70 text-red-300 ring-red-800";
  }
  if (status === "Paid") {
    return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  }
  if (status === "Partial") {
    return "bg-orange-50 text-orange-700 ring-orange-200";
  }
  return "bg-red-50 text-red-700 ring-red-200";
}

function occupancyTone(night: boolean) {
  return night
    ? "rounded-full border border-white/10 bg-zinc-800 px-2 py-0.5 text-[11px] font-semibold text-zinc-300"
    : "rounded-full border border-black/10 bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600";
}

function mapExpense(row: Record<string, unknown>): Expense | null {
  if (row.id === undefined || row.id === null) {
    return null;
  }

  const amount = typeof row.amount === "number" ? row.amount : Number(row.amount);
  const description = typeof row.description === "string" ? row.description.trim() : "";
  const rawDate = row.expense_date;
  const expenseDate = typeof rawDate === "string" ? rawDate : "";

  if (!description || !Number.isFinite(amount)) {
    return null;
  }

  return {
    id: String(row.id),
    description,
    amount,
    expenseDate,
  };
}

function historyNumber(value: unknown) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Cash recorded on a Payments row. Never falls back to expected total_due. */
function collectedPaymentAmount(row: PaymentRow) {
  const raw =
    row.total_paid !== null &&
    row.total_paid !== undefined &&
    row.total_paid !== ""
      ? row.total_paid
      : row.amount_paid;
  return historyNumber(raw) ?? 0;
}

function formatRatePeso(rate: number) {
  return `₱${rate.toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatConsumedKwhLine(
  consumedKwh: number | null,
  electricityRate: number | null,
  electricityCharge: number | null,
  wholeNumber = false,
) {
  if (consumedKwh == null) {
    return "—";
  }

  const kwhLabel = `${consumedKwh.toLocaleString("en-PH")} kWh`;
  if (electricityRate == null) {
    return kwhLabel;
  }

  const chargeLabel =
    electricityCharge == null
      ? "—"
      : formatMaybePeso(electricityCharge, wholeNumber);

  return `${kwhLabel} × ${formatRatePeso(electricityRate)}/kWh = ${chargeLabel}`;
}

function mapPaymentHistory(
  rows: PaymentRow[],
  unitLabels: Map<string, string>,
): PaymentHistoryRecord[] {
  return rows
    .flatMap((row) => {
      if (row.id === undefined || row.id === null) {
        return [];
      }
      const unitId = row.unit_id ?? row.unitId;
      const unitKey =
        typeof unitId === "string" || typeof unitId === "number"
          ? String(unitId)
          : "";
      const paymentDate =
        typeof row.payment_date === "string"
          ? row.payment_date
          : typeof row.created_at === "string"
            ? row.created_at
            : null;

      const billingPeriod =
        typeof row.billing_period === "string" && row.billing_period.trim()
          ? row.billing_period.trim()
          : null;

      return [
        {
          id: String(row.id),
          unitId: unitKey || null,
          paymentType: asPaymentType(row.payment_type),
          totalDue: historyNumber(row.total_due),
          unitName:
            unitLabels.get(unitKey) ??
            (unitKey ? `Unit ${unitKey.slice(0, 8)}` : "Unknown unit"),
          paymentDate,
          baseRent: historyNumber(row.base_rent ?? row.baseRent),
          rentPaid: historyNumber(row.rent_paid),
          consumedKwh: historyNumber(row.consumed_kwh),
          electricityRate: historyNumber(row.electricity_rate),
          electricityCharge: historyNumber(
            row.electricity_charge ?? row.electricity_fee,
          ),
          billingPeriod,
          amountPaid: historyNumber(row.amount_paid ?? row.total_due),
          totalPaid: historyNumber(
            row.amount_paid ?? row.total_due ?? row.totalPaid,
          ),
          paymentMethod: asPaymentMethod(row.payment_method ?? row.method) || "",
          status: asPaymentStatus(row.status),
          receiptUrl: typeof row.receipt_url === "string" ? row.receipt_url : null,
          receivedBy:
            typeof row.received_by === "string" && row.received_by.trim()
              ? row.received_by.trim()
              : null,
        },
      ];
    })
    .sort((a, b) => {
      const aTime = a.paymentDate ? Date.parse(a.paymentDate) : 0;
      const bTime = b.paymentDate ? Date.parse(b.paymentDate) : 0;
      return (
        (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0)
      );
    });
}

function paymentsToLedger(
  rows: PaymentRow[],
  unitLabels: Map<string, string>,
): LedgerEntry[] {
  return mapPaymentHistory(rows, unitLabels).flatMap((record) => {
    if (
      record.status !== "Paid" ||
      record.baseRent === null ||
      record.totalPaid === null
    ) {
      return [];
    }

    return [
      {
        id: record.id,
        unitName: record.unitName,
        totalPaid: record.totalPaid,
        baseRent: record.baseRent,
        rentPaid: record.rentPaid,
        consumedKwh: record.consumedKwh,
        electricityRate: record.electricityRate,
        electricityCharge: record.electricityCharge,
        billingPeriod: record.billingPeriod,
        amountPaid: record.amountPaid,
        wholeNumber: record.baseRent === 5000,
        datePaid: record.paymentDate ?? new Date().toISOString(),
        paymentMethod: record.paymentMethod || "—",
        status: record.status,
        receiptUrl: record.receiptUrl,
        receivedBy: record.receivedBy ?? "—",
      },
    ];
  });
}

function nullableNumberInput(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "" : String(value);
}

function parseOptionalNumber(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const amount = Number(trimmed);
  return Number.isFinite(amount) ? amount : null;
}

function historyRecordToEditDraft(record: PaymentHistoryRecord): PaymentEditDraft {
  return {
    id: record.id,
    unitName: record.unitName,
    baseRent: nullableNumberInput(record.baseRent),
    rentPaid: nullableNumberInput(record.rentPaid ?? record.baseRent),
    electricityPaid: nullableNumberInput(record.electricityCharge),
    consumedKwh: nullableNumberInput(record.consumedKwh),
    totalDue: nullableNumberInput(record.amountPaid ?? record.totalPaid),
    paymentMethod: asPaymentMethod(record.paymentMethod) || "",
    status: record.status,
    billingPeriod: record.billingPeriod ?? "",
    paymentDate: record.paymentDate ? record.paymentDate.slice(0, 10) : "",
  };
}

function ledgerEntryToEditDraft(entry: LedgerEntry): PaymentEditDraft {
  return {
    id: entry.id,
    unitName: entry.unitName,
    baseRent: nullableNumberInput(entry.baseRent),
    rentPaid: nullableNumberInput(entry.rentPaid ?? entry.baseRent),
    electricityPaid: nullableNumberInput(entry.electricityCharge),
    consumedKwh: nullableNumberInput(entry.consumedKwh),
    totalDue: nullableNumberInput(entry.amountPaid ?? entry.totalPaid),
    paymentMethod: asPaymentMethod(entry.paymentMethod) || "",
    status: entry.status,
    billingPeriod: entry.billingPeriod ?? "",
    paymentDate: entry.datePaid ? entry.datePaid.slice(0, 10) : "",
  };
}

function sortPaymentHistory(records: PaymentHistoryRecord[]) {
  return [...records].sort((a, b) => {
    const aTime = a.paymentDate ? Date.parse(a.paymentDate) : 0;
    const bTime = b.paymentDate ? Date.parse(b.paymentDate) : 0;
    return (
      (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0)
    );
  });
}

function sortLedgerEntries(entries: LedgerEntry[]) {
  return [...entries].sort((a, b) => {
    const aTime = Date.parse(a.datePaid);
    const bTime = Date.parse(b.datePaid);
    return (
      (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0)
    );
  });
}

function hasScannedReceipt(item: DashboardUnit) {
  // Unit card stores the uploaded receipt on receiptUrl after a scan.
  return Boolean(item.receiptUrl);
}

const MONTH_NAME_LOOKUP: Record<string, string> = {
  jan: "january",
  january: "january",
  feb: "february",
  february: "february",
  mar: "march",
  march: "march",
  apr: "april",
  april: "april",
  may: "may",
  jun: "june",
  june: "june",
  jul: "july",
  july: "july",
  aug: "august",
  august: "august",
  sep: "september",
  sept: "september",
  september: "september",
  oct: "october",
  october: "october",
  nov: "november",
  november: "november",
  dec: "december",
  december: "december",
};

function normalizeBillingPeriod(value: string | null | undefined) {
  if (!value) {
    return "";
  }

  const text = value
    .toLowerCase()
    .replace(/[–—−]/g, "-")
    .replace(/,/g, " ")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();

  return text
    .split(" ")
    .map((token) => {
      if (token === "-") {
        return "-";
      }
      const cleaned = token.replace(/[^a-z0-9]/g, "");
      if (!cleaned) {
        return "";
      }
      if (/^\d{4}$/.test(cleaned)) {
        return cleaned;
      }
      return (
        MONTH_NAME_LOOKUP[cleaned] ??
        MONTH_NAME_LOOKUP[cleaned.slice(0, 3)] ??
        cleaned
      );
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasBillingPeriodMismatch(item: DashboardUnit) {
  if (!item.receiptUrl) {
    return false;
  }
  const scanned = item.scannedBillingPeriod?.trim() ?? "";
  if (!scanned) {
    return true;
  }
  return (
    normalizeBillingPeriod(scanned) !==
    normalizeBillingPeriod(item.billingPeriod)
  );
}

function billingPeriodMismatchMessage(item: DashboardUnit) {
  const scanned = item.scannedBillingPeriod?.trim() ?? "";
  if (!scanned) {
    return "Billing period could not be read from the receipt. Please check the photo or re-scan.";
  }
  const active = item.billingPeriod.trim() || "—";
  return `Wrong billing period on receipt: Receipt says ${scanned}, but current billing period is ${active}.`;
}

const SETTINGS_TABLE = "settings";
const SETTINGS_ROW_ID = 1;

type SharedSettings = {
  activeBillingPeriod: string | null;
  lastAutoRolloverMonth: string | null;
  electricityRate: number | null;
  updatedBy: string | null;
  updatedAt: string | null;
};

function sharedSettingsFromRow(row: Record<string, unknown>): SharedSettings {
  const period =
    typeof row.active_billing_period === "string" &&
    row.active_billing_period.trim()
      ? row.active_billing_period.trim()
      : null;
  const rawRate = row.electricity_rate;
  const parsedRate =
    rawRate === null || rawRate === undefined || rawRate === ""
      ? null
      : Number(rawRate);
  const lastAutoRolloverMonth =
    typeof row.last_auto_rollover_month === "string" &&
    row.last_auto_rollover_month.trim()
      ? row.last_auto_rollover_month.trim()
      : null;
  return {
    activeBillingPeriod: period,
    lastAutoRolloverMonth,
    electricityRate:
      parsedRate !== null && Number.isFinite(parsedRate) && parsedRate > 0
        ? parsedRate
        : null,
    updatedBy:
      typeof row.updated_by === "string" && row.updated_by.trim()
        ? row.updated_by.trim()
        : null,
    updatedAt:
      typeof row.updated_at === "string" && row.updated_at.trim()
        ? row.updated_at
        : null,
  };
}

function isMissingTableError(error: { message?: string; code?: string }) {
  return (
    error.code === "PGRST205" ||
    error.code === "42P01" ||
    /could not find the table|relation .* does not exist/i.test(
      error.message ?? "",
    )
  );
}

type LiveSyncApi = {
  onSettings: (
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ) => void;
  onUnit: (
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ) => void;
  onPayment: (
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ) => void;
  onExpense: (
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ) => void;
  resync: () => Promise<void>;
};

/** Short, role-level label for live-sync toasts ("Admin" / "Staff"). */
function actorToastLabel(updatedBy: string | null | undefined) {
  if (!updatedBy) {
    return "another user";
  }
  const value = updatedBy.trim().toLowerCase();
  const adminName = (DISPLAY_NAME_BY_EMAIL[ADMIN_EMAIL] ?? "").toLowerCase();
  return value === ADMIN_EMAIL || (adminName !== "" && value === adminName)
    ? "Admin"
    : "Staff";
}

/** Applies a Units row from Supabase onto local state without clobbering UI-only fields. */
function mergeUnitFromRow(
  local: DashboardUnit | undefined,
  row: UnitRow,
): DashboardUnit | null {
  const [mapped] = mapUnits([row], []);
  if (!mapped) {
    return null;
  }
  if (!local) {
    return mapped;
  }

  const merged: DashboardUnit = {
    ...local,
    ...mapped,
    paymentId: mapped.paymentStatus === "Unpaid" ? null : local.paymentId,
    message: local.message,
  };
  if (!("payment_method" in row)) {
    merged.paymentMethod = local.paymentMethod;
  }
  if (
    !("scanned_billing_period" in row) ||
    (mapped.scannedBillingPeriod === null &&
      mapped.paymentStatus === "Paid" &&
      local.scannedBillingPeriod)
  ) {
    merged.scannedBillingPeriod = local.scannedBillingPeriod;
  }
  if (!("payment_type" in row)) {
    merged.paymentType = local.paymentType;
  }
  if (!("missing_kwh" in row)) {
    merged.missingKwh = local.missingKwh;
  }
  return merged;
}

function liveUnitChanged(
  local: DashboardUnit | undefined,
  next: DashboardUnit,
) {
  if (!local) {
    return true;
  }
  return (
    local.paymentStatus !== next.paymentStatus ||
    local.status !== next.status ||
    local.receiptUrl !== next.receiptUrl ||
    local.currentReading !== next.currentReading ||
    local.amountPaid !== next.amountPaid ||
    local.paymentType !== next.paymentType ||
    local.balance !== next.balance
  );
}

function asPaymentType(value: unknown): PaymentType | null {
  return value === "full" ||
    value === "rent_only" ||
    value === "electricity_only"
    ? value
    : null;
}

/** True while a Full/Electricity receipt exists without a usable kWh reading. */
function isMissingKwh(item: DashboardUnit) {
  if (item.status !== "Occupied" || item.paymentStatus === "Paid") {
    return false;
  }
  if (item.paymentType === "rent_only") {
    return false;
  }
  if (item.currentReading.trim() !== "") {
    return false;
  }
  return item.missingKwh || Boolean(item.receiptUrl);
}

type UnitFlags = {
  partialLabel: string | null;
  partialMessage: string | null;
  missingKwh: boolean;
  balDue: boolean;
  balMessage: string | null;
  periodError: boolean;
  reasons: string[];
};

type HeaderBadgeTone = "red" | "amber" | "emerald" | "yellow" | "muted";

const HEADER_BADGE_TONES: Record<HeaderBadgeTone, string> = {
  red: "bg-red-500/15 text-red-500 border border-red-500/30",
  amber: "bg-amber-500/15 text-amber-500 border border-amber-500/30",
  emerald: "bg-emerald-500/15 text-emerald-500 border border-emerald-500/30",
  yellow: "bg-yellow-500/15 text-yellow-500 border border-yellow-500/30",
  muted: "bg-zinc-500/10 text-zinc-400 border border-zinc-500/20",
};

function HeaderIconBadge({
  tone,
  label,
  children,
}: {
  tone: HeaderBadgeTone;
  label: string;
  children: ReactNode;
}) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${HEADER_BADGE_TONES[tone]}`}
    >
      <svg
        viewBox="0 0 24 24"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {children}
      </svg>
    </span>
  );
}

function CalendarXGlyph() {
  return (
    <>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18M9.5 13.5l5 5M14.5 13.5l-5 5" />
    </>
  );
}

function PieHalfGlyph() {
  return (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" fillOpacity="0.4" />
    </>
  );
}

function CheckGlyph() {
  return <path d="M5 12.5l4.5 4.5L19 7.5" />;
}

function ClockGlyph() {
  return (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  );
}

function BoltOffGlyph() {
  return (
    <>
      <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
      <path d="M3 3l18 18" />
    </>
  );
}

function HistoryGlyph() {
  return (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </>
  );
}

function UserSlashGlyph() {
  return (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
      <path d="M3 3l18 18" />
    </>
  );
}

function WarningIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      fill="currentColor"
      className={className ?? "h-3 w-3 shrink-0"}
    >
      <path
        fillRule="evenodd"
        d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 6a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 6zm0 9a1 1 0 100-2 1 1 0 000 2z"
        clipRule="evenodd"
      />
    </svg>
  );
}

type RemainingPayment = {
  periodKey: string;
  billingPeriod: string;
  electricityDue: boolean;
  shortfall: number;
};

function isRentOnlyRecord(record: PaymentHistoryRecord) {
  if (record.paymentType) {
    return record.paymentType === "rent_only";
  }
  return (
    record.status === "Partial" &&
    (record.electricityCharge == null || record.electricityCharge <= 0)
  );
}

/** Billing periods that still owe electricity or have a peso shortfall. */
function computeRemainingPayments(
  records: PaymentHistoryRecord[],
): RemainingPayment[] {
  const groups = new Map<string, PaymentHistoryRecord[]>();
  for (const record of records) {
    const key = normalizeBillingPeriod(record.billingPeriod);
    const group = groups.get(key);
    if (group) {
      group.push(record);
    } else {
      groups.set(key, [record]);
    }
  }

  const remaining: RemainingPayment[] = [];
  for (const [periodKey, group] of groups) {
    if (group.some((record) => record.status === "Paid")) {
      continue;
    }
    const electricityDue = group.some(isRentOnlyRecord);
    const due = group.reduce((sum, record) => sum + (record.totalDue ?? 0), 0);
    const paid = group.reduce((sum, record) => sum + (record.totalPaid ?? 0), 0);
    const shortfall = Math.max(0, due - paid);
    if (!electricityDue && shortfall < 0.01) {
      continue;
    }
    remaining.push({
      periodKey,
      billingPeriod:
        group.find((record) => record.billingPeriod)?.billingPeriod ??
        "No billing period",
      electricityDue,
      shortfall: shortfall < 0.01 ? 0 : shortfall,
    });
  }
  return remaining;
}

function getStaffMarkPaidBlockers(item: DashboardUnit): string[] {
  const blockers: string[] = [];

  if (!item.paymentMethod) {
    blockers.push("payment method");
  }

  const totalPaid = Number(item.amountPaid);
  if (
    item.amountPaid.trim() === "" ||
    !Number.isFinite(totalPaid) ||
    totalPaid <= 0
  ) {
    blockers.push("total paid");
  }

  if (item.paymentType === "rent_only") {
    return blockers;
  }

  if (item.currentReading.trim() === "") {
    blockers.push("current reading");
  } else if (
    item.previousReading.trim() !== "" &&
    Number.isFinite(Number(item.previousReading)) &&
    Number.isFinite(Number(item.currentReading)) &&
    Number(item.currentReading) < Number(item.previousReading)
  ) {
    blockers.push("readings");
  }

  return blockers;
}

const STAFF_RECEIPT_REQUIRED_HINT =
  "Scan a receipt image first before marking as paid.";

function staffMarkPaidHint(blockers: string[]) {
  const needsMethod = blockers.includes("payment method");
  const needsTotal = blockers.includes("total paid");
  const needsReadings =
    blockers.includes("current reading") || blockers.includes("readings");

  if (needsMethod && needsReadings && !needsTotal) {
    return "Select a payment method and enter readings first.";
  }
  if (needsMethod && needsTotal && needsReadings) {
    return "Select a payment method, enter total paid, and enter readings first.";
  }
  if (needsMethod && needsTotal) {
    return "Select a payment method and enter total paid first.";
  }
  if (needsTotal && needsReadings) {
    return "Enter total paid and readings first.";
  }
  if (needsMethod) {
    return "Select a payment method first.";
  }
  if (needsTotal) {
    return "Enter total paid first.";
  }
  if (needsReadings) {
    return "Enter valid meter readings first.";
  }
  return "Complete the required payment fields first.";
}

function formatExpenseDate(value: string) {
  if (!value) {
    return "—";
  }

  const date = new Date(value.includes("T") ? value : `${value.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function paymentMonthKey(value: string) {
  if (!value) {
    return null;
  }

  const sliced = value.slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(sliced)) {
    return sliced;
  }

  const date = new Date(value.includes("T") ? value : `${value.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${date.getFullYear()}-${month}`;
}

function formatMonthOption(monthKey: string) {
  const [yearText, monthText] = monthKey.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return monthKey;
  }

  return new Date(year, month - 1, 1).toLocaleDateString("en-PH", {
    year: "numeric",
    month: "long",
  });
}

function isAdminEmail(email: string | null | undefined) {
  return (email ?? "").trim().toLowerCase() === ADMIN_EMAIL;
}

function receivedByFromUser(user: User | null) {
  const email = user?.email?.trim();
  if (!email) {
    return "Unknown";
  }
  const mapped = DISPLAY_NAME_BY_EMAIL[email.toLowerCase()];
  return mapped ?? email;
}

function normalizeUnitName(value: string) {
  return value
    .trim()
    .toUpperCase()
    .replace(/UNIT/g, "")
    .replace(/\s+/g, "");
}

function findUnitByReceiptName(units: DashboardUnit[], unitName: string) {
  const needle = normalizeUnitName(unitName);
  if (!needle) {
    return null;
  }

  return (
    units.find((unit) => normalizeUnitName(unit.label) === needle) ?? null
  );
}

function resolveActiveBillingPeriod(
  unitRows: DashboardUnit[],
  sharedBillingPeriod: string | null,
  placeholder: string,
) {
  const fromUnits = unitRows.find((unit) => unit.billingPeriod.trim())
    ?.billingPeriod;
  return sharedBillingPeriod?.trim() || fromUnits?.trim() || placeholder;
}

function paymentUnitName(row: PaymentRow) {
  for (const key of ["unit_name", "unit_number", "unit", "name"]) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

function paymentsMatchingPeriod(rows: PaymentRow[], activePeriod: string) {
  const activeKey = normalizeBillingPeriod(activePeriod);
  if (!activeKey) {
    return [];
  }
  return rows.filter(
    (row) =>
      normalizeBillingPeriod(
        typeof row.billing_period === "string" ? row.billing_period : "",
      ) === activeKey,
  );
}

function isConfirmedFullPayment(row: PaymentRow) {
  if (asPaymentStatus(row.status) !== "Paid") {
    return false;
  }
  const type = asPaymentType(row.payment_type);
  return type === "full" || type === null;
}

function isRentOnlyPayment(row: PaymentRow) {
  const type = asPaymentType(row.payment_type);
  if (type === "rent_only") {
    return true;
  }
  return type === null && asPaymentStatus(row.status) === "Partial";
}

function isElectricityOnlyPayment(row: PaymentRow) {
  return asPaymentType(row.payment_type) === "electricity_only";
}

/** Paid / Partial / Unpaid for one unit's payments inside a single billing period. */
function derivePeriodPaymentStatus(rows: PaymentRow[]): PaymentStatus {
  if (rows.length === 0) {
    return "Unpaid";
  }
  const hasFull = rows.some(isConfirmedFullPayment);
  const hasRent = rows.some(isRentOnlyPayment);
  const hasElectricity = rows.some(isElectricityOnlyPayment);
  if (hasFull || (hasRent && hasElectricity)) {
    return "Paid";
  }

  const paidSum = rows.reduce((sum, row) => {
    const status = asPaymentStatus(row.status);
    if (status !== "Paid" && status !== "Partial") {
      return sum;
    }
    return sum + collectedPaymentAmount(row);
  }, 0);
  const dueSum = rows.reduce(
    (sum, row) => sum + (historyNumber(row.total_due) ?? 0),
    0,
  );
  const onlyRent = hasRent && !hasElectricity;
  const onlyElectricity = hasElectricity && !hasRent;
  if (
    !onlyRent &&
    !onlyElectricity &&
    dueSum > 0 &&
    paidSum + 0.009 >= dueSum
  ) {
    return "Paid";
  }
  if (
    onlyRent ||
    onlyElectricity ||
    (paidSum > 0 && (dueSum <= 0 || paidSum + 0.009 < dueSum))
  ) {
    return "Partial";
  }
  return "Unpaid";
}

function paymentRowText(row: PaymentRow | undefined, keys: string[]) {
  if (!row) {
    return "";
  }
  for (const key of keys) {
    const amount = historyNumber(row[key]);
    if (amount != null) {
      return String(amount);
    }
  }
  return "";
}

function paymentRowReceipt(row: PaymentRow | undefined) {
  if (!row || typeof row.receipt_url !== "string" || !row.receipt_url.trim()) {
    return null;
  }
  return row.receipt_url;
}

function preferredPeriodPayment(rows: PaymentRow[]) {
  const confirmed = rows.filter(
    (row) => asPaymentStatus(row.status) !== "Unpaid",
  );
  const pool = confirmed.length > 0 ? confirmed : rows;
  return (
    pool.find(isConfirmedFullPayment) ??
    pool.reduce((best, row) => (rowTime(row) >= rowTime(best) ? row : best))
  );
}

function hydrateUnitFromPeriodPayments(
  unit: DashboardUnit,
  rows: PaymentRow[],
  status: "Paid" | "Partial",
): DashboardUnit {
  const source = preferredPeriodPayment(rows);
  const rentRow = rows.find(isRentOnlyPayment);
  const electricityRow = rows.find(isElectricityOnlyPayment);
  const receipt =
    paymentRowReceipt(source) ??
    paymentRowReceipt(electricityRow) ??
    paymentRowReceipt(rentRow);
  const collected = rows.reduce((sum, row) => {
    const rowStatus = asPaymentStatus(row.status);
    if (rowStatus !== "Paid" && rowStatus !== "Partial") {
      return sum;
    }
    return sum + collectedPaymentAmount(row);
  }, 0);
  const periodLabel =
    typeof source.billing_period === "string" && source.billing_period.trim()
      ? source.billing_period.trim()
      : unit.billingPeriod;
  const paymentDate =
    typeof source.payment_date === "string" && source.payment_date
      ? source.payment_date.slice(0, 10)
      : "";

  return {
    ...unit,
    paymentStatus: status,
    paymentType: status === "Paid" ? "full" : "rent_only",
    paymentId:
      source.id === undefined || source.id === null ? null : String(source.id),
    paymentMethod: asPaymentMethod(source.payment_method ?? source.method),
    currentReading: paymentRowText(source, [
      "current_reading",
      "currentReading",
      "current_kwh",
    ]),
    paymentDate,
    billingPeriod: periodLabel,
    scannedBillingPeriod: periodLabel,
    rentPaid:
      paymentRowText(source, ["rent_paid"]) ||
      paymentRowText(rentRow, ["rent_paid"]),
    electricityPaid:
      paymentRowText(source, [
        "electricity_charge",
        "electricity_paid",
        "electricity_fee",
      ]) ||
      paymentRowText(electricityRow, [
        "electricity_charge",
        "electricity_paid",
        "electricity_fee",
      ]),
    amountPaid: collected > 0 ? String(collected) : "",
    receiptUrl: receipt,
    missingKwh: false,
  };
}

function clearPeriodPaymentDisplay(unit: DashboardUnit): DashboardUnit {
  return {
    ...unit,
    paymentStatus: "Unpaid",
    paymentType: "full",
    paymentId: null,
    currentReading: "",
    paymentDate: "",
    scannedBillingPeriod: null,
    rentPaid: "",
    electricityPaid: "",
    amountPaid: "",
    receiptUrl: null,
    missingKwh: false,
  };
}

function projectUnitForPeriod(
  unit: DashboardUnit,
  rows: PaymentRow[],
  viewingDraft: boolean,
): DashboardUnit {
  const status = derivePeriodPaymentStatus(rows);
  // The live partial workflow (rent recorded, electricity still being entered)
  // stays editable. Any other period hydrates from that period's payments.
  if (
    viewingDraft &&
    status === "Partial" &&
    unit.paymentStatus === "Partial"
  ) {
    return unit;
  }
  if (status === "Paid" || status === "Partial") {
    return hydrateUnitFromPeriodPayments(unit, rows, status);
  }
  if (viewingDraft && unit.paymentStatus === "Unpaid") {
    return unit;
  }
  return clearPeriodPaymentDisplay(unit);
}

function projectUnitsForActivePeriod(
  unitRows: DashboardUnit[],
  paymentRows: PaymentRow[],
  activePeriod: string,
  draftPeriod: string,
): DashboardUnit[] {
  const activeKey = normalizeBillingPeriod(activePeriod);
  const viewingDraft =
    activeKey !== "" && activeKey === normalizeBillingPeriod(draftPeriod);
  const matched = paymentsMatchingPeriod(paymentRows, activePeriod);
  const byId = new Map<string, PaymentRow[]>();
  const byName = new Map<string, PaymentRow[]>();

  for (const row of matched) {
    const rawId = row.unit_id ?? row.unitId;
    if (typeof rawId === "string" || typeof rawId === "number") {
      const key = String(rawId);
      const list = byId.get(key);
      if (list) {
        list.push(row);
      } else {
        byId.set(key, [row]);
      }
      continue;
    }
    const nameKey = normalizeUnitName(paymentUnitName(row));
    if (!nameKey) {
      continue;
    }
    const list = byName.get(nameKey);
    if (list) {
      list.push(row);
    } else {
      byName.set(nameKey, [row]);
    }
  }

  return unitRows.map((unit) => {
    const rows =
      byId.get(unit.id) ?? byName.get(normalizeUnitName(unit.label)) ?? [];
    return projectUnitForPeriod(unit, rows, viewingDraft);
  });
}

function hasFiniteInput(value: string) {
  if (!value.trim()) {
    return false;
  }
  return Number.isFinite(Number(value));
}

function ocrMoneyMismatch(item: DashboardUnit) {
  if (
    !hasFiniteInput(item.rentPaid) ||
    !hasFiniteInput(item.electricityPaid) ||
    !hasFiniteInput(item.amountPaid)
  ) {
    return false;
  }
  const rent = Number(item.rentPaid);
  const electricity = Number(item.electricityPaid);
  const total = Number(item.amountPaid);
  return Math.abs(rent + electricity - total) > 0.009;
}

function ocrReadingMismatch(item: DashboardUnit) {
  if (
    !hasFiniteInput(item.previousReading) ||
    !hasFiniteInput(item.currentReading)
  ) {
    return false;
  }
  return Number(item.currentReading) < Number(item.previousReading);
}

function ReceiptThumbnail({
  receiptUrl,
  label,
  className,
  onOpen,
}: {
  receiptUrl: string;
  label: string;
  className?: string;
  onOpen: () => void;
}) {
  const [expired, setExpired] = useState(false);

  if (!receiptUrl || expired) {
    return (
      <div
        className={`rounded-xl bg-slate-50 px-3 py-6 text-center text-sm text-slate-500 ring-1 ring-slate-200 ${className ?? ""}`}
      >
        Image archived/expired
      </div>
    );
  }

  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.96 }}
      transition={APPLE_SNAPPY}
      onClick={(event) => {
        event.stopPropagation();
        triggerHaptic("medium");
        onOpen();
      }}
      className={`group overflow-hidden rounded-xl bg-slate-50 text-left ring-1 ring-slate-200 ${className ?? ""}`}
    >
      <img
        src={receiptUrl}
        alt={`Receipt for ${label}`}
        className="h-36 w-full object-cover transition group-hover:opacity-95 sm:h-40"
        onError={() => setExpired(true)}
      />
      <span className="block px-3 py-2 text-xs font-medium text-slate-600">
        Tap to verify receipt photo
      </span>
    </motion.button>
  );
}

function sanitizeKwhReading(value: unknown): string {
  const digits = String(value ?? "").replace(/[^\d.]/g, "");
  if (!digits || digits === ".") {
    return "";
  }
  // Keep a single decimal point if present; strip trailing junk decimals.
  const match = /^(\d+)(?:\.(\d+))?/.exec(digits);
  if (!match) {
    return "";
  }
  return match[2] ? `${match[1]}.${match[2]}` : match[1];
}

function unitPatchFromExtraction(
  extraction: ReceiptExtraction,
  receiptUrl: string | null,
): Partial<DashboardUnit> {
  const paymentType = asPaymentType(extraction.payment_type) ?? "full";
  const reading = sanitizeKwhReading(
    extraction.current_reading ?? extraction.current_kwh ?? null,
  );
  const unitPatch: Partial<DashboardUnit> = {
    receiptUrl,
    paymentType,
    missingKwh: paymentType !== "rent_only" && reading === "",
    // Keep OCR period on a draft field — never overwrite active billingPeriod.
    scannedBillingPeriod:
      typeof extraction.billing_period === "string" &&
      extraction.billing_period.trim()
        ? extraction.billing_period.trim()
        : null,
    message: null,
  };
  if (reading !== "") {
    unitPatch.currentReading = reading;
  }
  if (
    extraction.payment_method === "Cash" ||
    extraction.payment_method === "GCash"
  ) {
    unitPatch.paymentMethod = extraction.payment_method;
  }
  if (typeof extraction.payment_date === "string" && extraction.payment_date) {
    unitPatch.paymentDate = extraction.payment_date;
  }
  if (
    typeof extraction.rent_paid === "number" &&
    Number.isFinite(extraction.rent_paid)
  ) {
    unitPatch.rentPaid = String(extraction.rent_paid);
  }
  if (
    typeof extraction.electricity_paid === "number" &&
    Number.isFinite(extraction.electricity_paid)
  ) {
    unitPatch.electricityPaid = String(extraction.electricity_paid);
  }
  if (
    typeof extraction.total_paid === "number" &&
    Number.isFinite(extraction.total_paid)
  ) {
    unitPatch.amountPaid = String(extraction.total_paid);
  }
  return unitPatch;
}

function compressReceiptImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      const maxWidth = 1200;
      const scale = image.width > maxWidth ? maxWidth / image.width : 1;
      const width = Math.max(1, Math.round(image.width * scale));
      const height = Math.max(1, Math.round(image.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");

      if (!context) {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("Could not compress that image."));
        return;
      }

      context.drawImage(image, 0, 0, width, height);
      URL.revokeObjectURL(objectUrl);
      // 1200px max width + 0.75 JPEG keeps handwriting crisp while shrinking uploads.
      resolve(canvas.toDataURL("image/jpeg", 0.75));
    };

    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not read that image."));
    };

    image.src = objectUrl;
  });
}

function dataUrlToBlob(dataUrl: string) {
  const [header, data] = dataUrl.split(",");
  const mimeType = /^data:([^;]+);base64$/i.exec(header)?.[1] ?? "image/jpeg";
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return new Blob([bytes], { type: mimeType });
}

async function uploadReceiptImage(unitId: string, dataUrl: string) {
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }

  const path = `drafts/${unitId}-${Date.now()}.jpg`;
  const { error } = await supabase.storage.from("receipts").upload(path, dataUrlToBlob(dataUrl), {
    contentType: "image/jpeg",
    upsert: false,
  });

  if (error) {
    throw new Error(error.message);
  }

  return supabase.storage.from("receipts").getPublicUrl(path).data.publicUrl;
}

function nullableNumberFromInput(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const amount = Number(trimmed);
  return Number.isFinite(amount) ? amount : null;
}

/** Draft fields persisted on Units so scans/edits survive reload and account switches. */
function unitDraftDbPayload(unit: DashboardUnit): Record<string, unknown> {
  return {
    receipt_url: unit.receiptUrl,
    previous_reading: nullableNumberFromInput(unit.previousReading),
    current_reading: nullableNumberFromInput(unit.currentReading),
    payment_date: unit.paymentDate.trim() || null,
    billing_period: unit.billingPeriod.trim() || null,
    rent_paid: nullableNumberFromInput(unit.rentPaid),
    electricity_paid: nullableNumberFromInput(unit.electricityPaid),
    total_paid: nullableNumberFromInput(unit.amountPaid),
    payment_method: unit.paymentMethod || null,
    scanned_billing_period: unit.scannedBillingPeriod,
    payment_type: unit.paymentType,
    missing_kwh: isMissingKwh(unit),
    status: unit.status,
  };
}

const OPTIONAL_UNIT_COLUMNS = [
  "scanned_billing_period",
  "payment_method",
  "payment_type",
  "missing_kwh",
  "updated_by",
  "updated_at",
] as const;

const OPTIONAL_PAYMENT_COLUMNS = [
  "payment_type",
  "updated_by",
  "updated_at",
] as const;

function isMissingColumnError(message: string, column: string) {
  return (
    message.includes(column) &&
    /column|schema cache|does not exist|Could not find/i.test(message)
  );
}

const RECEIPTS_BUCKET = "receipts";

/** Extract the object path inside the `receipts` bucket from a public URL. */
function receiptUrlToStoragePath(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }

  const markers = [
    `/storage/v1/object/public/${RECEIPTS_BUCKET}/`,
    `/storage/v1/object/sign/${RECEIPTS_BUCKET}/`,
    `/${RECEIPTS_BUCKET}/`,
  ];

  for (const marker of markers) {
    const index = trimmed.indexOf(marker);
    if (index >= 0) {
      const raw = trimmed.slice(index + marker.length).split("?")[0] ?? "";
      const path = decodeURIComponent(raw).replace(/^\/+/, "");
      return path || null;
    }
  }

  return null;
}

export default function Home() {
  const isMobile = useIsMobile();
  const reduceMotion = useReducedMotion();
  const audioCtxRef = useRef<AudioContext | null>(null);
  const [mobileSuccess, setMobileSuccess] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [activeTier, setActiveTier] = useState<RentTier>(2500);
  const [units, setUnits] = useState<DashboardUnit[]>([]);
  const unitsRef = useRef(units);
  unitsRef.current = units;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const user = session?.user ?? null;
  const sessionUserId = user?.id ?? null;
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expensesLoading, setExpensesLoading] = useState(true);
  const [expensesError, setExpensesError] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [savingExpense, setSavingExpense] = useState(false);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [allPaymentRows, setAllPaymentRows] = useState<PaymentRow[]>([]);
  const [ledgerSearch, setLedgerSearch] = useState("");
  const [ledgerMonth, setLedgerMonth] = useState(""); // "" = All Months
  const [electricityRateInput, setElectricityRateInput] = useState("");
  const [electricityRateNotice, setElectricityRateNotice] =
    useState<ElectricityRateNotice | null>(null);
  const [startingNewMonth, setStartingNewMonth] = useState(false);
  const [pendingPeriodChange, setPendingPeriodChange] =
    useState<PendingPeriodChange | null>(null);
  const [periodResetChecked, setPeriodResetChecked] = useState(true);
  const [confirmingPeriodChange, setConfirmingPeriodChange] = useState(false);
  const [autoPeriodNotice, setAutoPeriodNotice] = useState<string | null>(null);
  const [sharedBillingPeriod, setSharedBillingPeriod] = useState<string | null>(
    null,
  );
  const sharedBillingPeriodRef = useRef<string | null>(null);
  const sharedRateRef = useRef<number | null>(null);
  const [settingsAvailable, setSettingsAvailable] = useState<boolean | null>(
    null,
  );
  const [settingsHydrated, setSettingsHydrated] = useState(false);
  const lastSettingsWriteAtRef = useRef(new Set<number>());
  const recentLocalWritesRef = useRef(new Map<string, number>());
  const [liveToast, setLiveToast] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const liveToastTimerRef = useRef<number | null>(null);
  const lastSettingsToastAtRef = useRef(0);
  const lastToastedPeriodRef = useRef<string | null>(null);
  const resyncInFlightRef = useRef(false);
  const lastResyncAtRef = useRef(0);
  const liveApiRef = useRef<LiveSyncApi | null>(null);
  const expensesRef = useRef(expenses);
  expensesRef.current = expenses;
  const [freshScanUnitIds, setFreshScanUnitIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [themePreference, setThemePreference] =
    useState<ThemePreference>("auto");
  // Static false for prerender — real clock sync happens in useEffect only.
  const [isNightMode, setIsNightMode] = useState(false);
  const hasAutoAdjustedRef = useRef(false);
  const lastAutoRolloverMonthRef = useRef<string | null>(null);
  /** Period the in-progress unit draft belongs to. Period browsing does not move it. */
  const draftBillingPeriodRef = useRef("");
  /** Locked random suffixes for inline unit blockers — stable across keystrokes. */
  const alertSuffixCacheRef = useRef<Record<string, string>>({});

  function formatUnitAlert(
    unitId: string,
    alertKey: string,
    message: string,
  ): string {
    const cacheKey = `${unitId}-${alertKey}`;
    const cached = alertSuffixCacheRef.current[cacheKey];
    const base = stripAlertSuffixes(message);
    if (!base) {
      return message;
    }
    if (!ALERT_SUFFIX_ENABLED) {
      return `${base}.`;
    }
    if (cached) {
      return `${base}${cached}`;
    }
    // Avoid hydration mismatch — only roll a suffix after mount on the client.
    if (typeof window === "undefined") {
      return base;
    }
    const suffix = pickRandomAlertSuffix();
    alertSuffixCacheRef.current[cacheKey] = suffix;
    return `${base}${suffix}`;
  }

  function syncUnitAlertCache(
    unitId: string,
    activeKeys: Iterable<string>,
  ) {
    const active = new Set(activeKeys);
    const prefix = `${unitId}-`;
    for (const key of Object.keys(alertSuffixCacheRef.current)) {
      if (key.startsWith(prefix)) {
        const alertKey = key.slice(prefix.length);
        if (!active.has(alertKey)) {
          delete alertSuffixCacheRef.current[key];
        }
      }
    }
  }
  const lastRateUpdatedAtRef = useRef<string | null>(null);
  const persistRateTimerRef = useRef<number | null>(null);
  const [scanningReceipt, setScanningReceipt] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null);
  const [batchMatched, setBatchMatched] = useState<BatchMatchedUnit[]>([]);
  const [batchFailed, setBatchFailed] = useState<BatchFailedItem[]>([]);
  const [receiptNotice, setReceiptNotice] = useState<string | null>(null);
  const [receiptNoticeIsError, setReceiptNoticeIsError] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expandedUnitId, setExpandedUnitId] = useState<string | null>(null);
  const [billingPeriodSlideDir, setBillingPeriodSlideDir] = useState<1 | -1>(1);
  const [selectedDesktopUnitId, setSelectedDesktopUnitId] = useState<
    string | null
  >(null);
  const [selectedUnitName, setSelectedUnitName] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [paymentHistory, setPaymentHistory] = useState<PaymentHistoryRecord[]>([]);
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [selectedLedgerEntry, setSelectedLedgerEntry] = useState<LedgerEntry | null>(null);
  const [expandedPaymentId, setExpandedPaymentId] = useState<string | null>(null);
  const [paymentEditDraft, setPaymentEditDraft] = useState<PaymentEditDraft | null>(
    null,
  );
  const [savingPaymentEdit, setSavingPaymentEdit] = useState(false);
  const [paymentEditError, setPaymentEditError] = useState<string | null>(null);
  const [deletingPaymentId, setDeletingPaymentId] = useState<string | null>(null);
  const [pendingPaidUnitId, setPendingPaidUnitId] = useState<string | null>(null);
  const [confirmingPaid, setConfirmingPaid] = useState(false);
  const [deletePeriodFilesOpen, setDeletePeriodFilesOpen] = useState(false);
  const [deletePeriodTarget, setDeletePeriodTarget] = useState("");
  const [deletePeriodPassword, setDeletePeriodPassword] = useState("");
  const [deletePeriodError, setDeletePeriodError] = useState<string | null>(null);
  const [deletingPeriodFiles, setDeletingPeriodFiles] = useState(false);
  const [unitSaveStatuses, setUnitSaveStatuses] = useState<
    Record<string, "saving" | "saved" | "error">
  >({});
  const draftSaveTimersRef = useRef<Map<string, number>>(new Map());
  const draftSaveInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const draftSaveQueuedIdsRef = useRef<Set<string>>(new Set());
  const savedStatusClearTimersRef = useRef<Map<string, number>>(new Map());
  /** Optional Units columns — disabled after a schema-cache miss so drafts still save. */
  const unitsDraftColumnsRef = useRef<
    Record<(typeof OPTIONAL_UNIT_COLUMNS)[number], boolean>
  >({
    scanned_billing_period: true,
    payment_method: true,
    payment_type: true,
    missing_kwh: true,
    updated_by: true,
    updated_at: true,
  });
  const paymentsColumnsRef = useRef<
    Record<(typeof OPTIONAL_PAYMENT_COLUMNS)[number], boolean>
  >({
    payment_type: true,
    updated_by: true,
    updated_at: true,
  });

  const isAdmin = isAdminEmail(user?.email);
  const roleLabel = isAdmin ? "Admin" : "Staff";
  const [activeTab, setActiveTab] = useState<DashboardTab>("units");
  const [tabDirection, setTabDirection] = useState(0);
  const scanFileInputRef = useRef<HTMLInputElement | null>(null);
  // Expenses is available to Admin and Staff in this file — show the tab for both.
  const dockTabs: { id: DashboardTab; label: string }[] = [
    { id: "units", label: "Units" },
    { id: "ledger", label: "Ledger" },
    { id: "expenses", label: "Expenses" },
  ];

  function selectDashboardTab(next: DashboardTab) {
    const from = DASHBOARD_TAB_ORDER.indexOf(activeTab);
    const to = DASHBOARD_TAB_ORDER.indexOf(next);
    setTabDirection(to === from ? 0 : to > from ? 1 : -1);
    setActiveTab(next);
  }

  const dockRef = useRef<HTMLDivElement | null>(null);
  const dockObserverRef = useRef<ResizeObserver | null>(null);
  const dockGestureRef = useRef<{
    pointerId: number;
    startIndex: number;
    left: number;
    width: number;
    overscrolling: boolean;
  } | null>(null);
  const dockSquashTimerRef = useRef<number | null>(null);
  const dockIndexRef = useRef(0);
  const [isDraggingDock, setIsDraggingDock] = useState(false);
  const [dockInnerWidth, setDockInnerWidth] = useState(0);
  const lensX = useMotionValue(0);
  const smoothLensX = useSpring(lensX, {
    stiffness: 320,
    damping: 22,
    mass: 1.05,
  });
  const lensMaxX = useMotionValue(0);
  // Spring overshoot is clamped so the magnifier never leaves the dock's inner track.
  const clampedLensX = useTransform(
    [smoothLensX, lensMaxX],
    ([x, max]: number[]) => Math.min(Math.max(x, 0), max),
  );
  const dockStretchXTarget = useMotionValue(1);
  const dockStretchYTarget = useMotionValue(1);
  const dockShiftXTarget = useMotionValue(0);
  const dockOriginX = useMotionValue(0.5);
  const dockStretchSpring = { stiffness: 360, damping: 22, mass: 0.8 };
  const dockStretchX = useSpring(dockStretchXTarget, dockStretchSpring);
  const dockStretchY = useSpring(dockStretchYTarget, dockStretchSpring);
  const dockShiftX = useSpring(dockShiftXTarget, dockStretchSpring);
  const lensVelocity = useVelocity(smoothLensX);
  const lensSpeed = useTransform(lensVelocity, (velocity) =>
    Math.min(Math.abs(velocity) / 2400, 1),
  );
  const lensVelocityStretchX = useSpring(
    useTransform(lensSpeed, (speed) => 1 + 0.12 * speed),
    { stiffness: 500, damping: 32, mass: 0.5 },
  );
  const lensVelocityStretchY = useSpring(
    useTransform(lensSpeed, (speed) => 1 - 0.06 * speed),
    { stiffness: 500, damping: 32, mass: 0.5 },
  );
  const dockTabWidth = dockInnerWidth / dockTabs.length;
  const activeTabIndex = Math.max(
    0,
    dockTabs.findIndex((tab) => tab.id === activeTab),
  );

  const attachDockNode = useCallback((node: HTMLDivElement | null) => {
    dockObserverRef.current?.disconnect();
    dockObserverRef.current = null;
    dockRef.current = node;
    if (!node) {
      return;
    }
    const measure = () =>
      setDockInnerWidth(Math.max(0, node.clientWidth - DOCK_PADDING_PX * 2));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    dockObserverRef.current = observer;
  }, []);

  useEffect(() => {
    lensMaxX.set(Math.max(0, dockInnerWidth - dockTabWidth));
  }, [dockInnerWidth, dockTabWidth, lensMaxX]);

  useEffect(() => {
    const offset = dockIndexRef.current * dockTabWidth;
    lensX.jump(offset);
    smoothLensX.jump(offset);
  }, [dockTabWidth, lensX, smoothLensX]);

  useEffect(() => {
    dockIndexRef.current = activeTabIndex;
    if (!isDraggingDock) {
      lensX.set(activeTabIndex * dockTabWidth);
    }
  }, [activeTabIndex, dockTabWidth, isDraggingDock, lensX]);

  function followDockPointer(clientX: number) {
    const node = dockRef.current;
    if (!node) {
      return;
    }
    const gesture = dockGestureRef.current;
    if (!gesture) {
      return;
    }
    const count = dockTabs.length;
    const innerWidth = Math.max(0, node.clientWidth - DOCK_PADDING_PX * 2);
    const tabWidth = innerWidth / count;
    if (tabWidth <= 0) {
      return;
    }
    // Geometry is captured at pointer-down so the stretching pill doesn't skew the math.
    const pillX = clientX - gesture.left;
    const overscroll =
      pillX < 0 ? pillX : pillX > gesture.width ? pillX - gesture.width : 0;
    if (overscroll !== 0) {
      const pull = Math.tanh(Math.abs(overscroll) / 80);
      const direction = overscroll < 0 ? -1 : 1;
      dockOriginX.set(direction < 0 ? 1 : 0);
      dockStretchXTarget.set(1 + 0.1 * pull);
      dockStretchYTarget.set(1 - 0.08 * pull);
      dockShiftXTarget.set(direction * 10 * pull);
      if (!gesture.overscrolling) {
        gesture.overscrolling = true;
        triggerHaptic("light");
      }
    } else if (gesture.overscrolling) {
      gesture.overscrolling = false;
      dockStretchXTarget.set(1);
      dockStretchYTarget.set(1);
      dockShiftXTarget.set(0);
    }

    const relativeX = Math.min(
      Math.max(pillX - node.clientLeft - DOCK_PADDING_PX, 0),
      innerWidth,
    );
    lensX.set(
      Math.min(Math.max(relativeX - tabWidth / 2, 0), innerWidth - tabWidth),
    );

    const index = Math.min(count - 1, Math.floor(relativeX / tabWidth));
    const previous = dockIndexRef.current;
    if (index === previous) {
      return;
    }
    dockIndexRef.current = index;
    triggerHaptic("selection");
    setTabDirection(index > previous ? 1 : -1);
    setActiveTab(dockTabs[index].id);
  }

  function handleDockPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = event.currentTarget.getBoundingClientRect();
    dockGestureRef.current = {
      pointerId: event.pointerId,
      startIndex: dockIndexRef.current,
      left: rect.left,
      width: rect.width,
      overscrolling: false,
    };
    setIsDraggingDock(true);
    dockOriginX.set(0.5);
    dockStretchXTarget.set(1.04);
    dockStretchYTarget.set(0.96);
    if (dockSquashTimerRef.current !== null) {
      window.clearTimeout(dockSquashTimerRef.current);
    }
    dockSquashTimerRef.current = window.setTimeout(() => {
      dockSquashTimerRef.current = null;
      if (!dockGestureRef.current?.overscrolling) {
        dockStretchXTarget.set(1);
        dockStretchYTarget.set(1);
      }
    }, 110);
    followDockPointer(event.clientX);
  }

  function handleDockPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (dockGestureRef.current?.pointerId !== event.pointerId) {
      return;
    }
    followDockPointer(event.clientX);
  }

  function endDockPointer(event: ReactPointerEvent<HTMLDivElement>) {
    const gesture = dockGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    dockGestureRef.current = null;
    if (dockSquashTimerRef.current !== null) {
      window.clearTimeout(dockSquashTimerRef.current);
      dockSquashTimerRef.current = null;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dockStretchXTarget.set(1);
    dockStretchYTarget.set(1);
    dockShiftXTarget.set(0);
    setIsDraggingDock(false);
    if (dockIndexRef.current !== gesture.startIndex) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  const hasValidElectricityRate =
    electricityRateInput !== "" &&
    Number.isFinite(Number(electricityRateInput)) &&
    Number(electricityRateInput) > 0;
  // Never fall back to a default rate when the input is cleared or invalid.
  const electricityRate = hasValidElectricityRate ? electricityRateInput : null;
  const electricityRateRequiredMessage =
    "Enter an Electricity Rate (₱ / kWh) at the top before marking as paid.";
  const [billingPeriodPlaceholder, setBillingPeriodPlaceholder] = useState(
    "Month - Month YYYY",
  );

  useEffect(() => {
    // Defer Date.now() so prerender does not capture a blocking current-time read.
    setBillingPeriodPlaceholder(getNextBillingPeriod(""));
  }, []);

  useEffect(() => {
    const syncNightMode = () => {
      if (themePreference === "light") {
        setIsNightMode(false);
        return;
      }
      if (themePreference === "dark") {
        setIsNightMode(true);
        return;
      }
      const hour = new Date().getHours();
      setIsNightMode(hour >= 18 || hour < 6);
    };

    syncNightMode();
    const timer = window.setInterval(syncNightMode, 60_000);
    return () => window.clearInterval(timer);
  }, [themePreference]);

  const fieldClass = fieldClassFor(isNightMode);
  const compactFieldClass = compactFieldClassFor(isNightMode);
  const secondaryButtonClass = secondaryButtonClassFor(isNightMode);
  const dangerButtonClass = dangerButtonClassFor(isNightMode);
  const pageShellClass = isNightMode
    ? `min-h-full bg-black text-zinc-100 ${THEME_TRANSITION}`
    : `min-h-full bg-[#F5F5F7] text-slate-900 ${THEME_TRANSITION}`;
  const cardShellClass = isNightMode
    ? `bg-[#1C1C1E] border border-white/10 ${THEME_TRANSITION}`
    : `bg-white border border-black/10 ${THEME_TRANSITION}`;
  const nestedBoxClass = isNightMode
    ? `bg-[#2C2C2E] border border-white/10 ${THEME_TRANSITION}`
    : `bg-slate-50 border border-black/10 ${THEME_TRANSITION}`;
  const mutedTextClass = isNightMode ? "text-zinc-400" : "text-slate-500";
  const labelTextClass = isNightMode ? "text-zinc-300" : "text-slate-700";
  const headingTextClass = isNightMode ? "text-white" : "text-slate-900";
  const compactLabelClass = `text-[11px] font-medium uppercase tracking-wider ${
    isNightMode ? "text-zinc-400" : "text-slate-500"
  }`;
  const hairlineBorderClass = isNightMode
    ? "border-white/10"
    : "border-black/10";
  const modalPanelClass = isNightMode
    ? `rounded-2xl border border-zinc-700/80 bg-[#1C1C1E]/85 p-5 text-white shadow-xl backdrop-blur-xl ${THEME_TRANSITION}`
    : `rounded-2xl border border-white/40 bg-white/90 p-5 shadow-xl backdrop-blur-xl ${THEME_TRANSITION}`;
  const errorBannerClass = isNightMode
    ? "rounded-xl border border-red-800 bg-red-950/70 px-4 py-3 text-sm text-red-300"
    : "rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800";
  const warningBannerClass = isNightMode
    ? "rounded-2xl bg-amber-950/70 px-4 py-3 text-amber-200 ring-1 ring-amber-800"
    : "rounded-2xl bg-amber-50 px-4 py-3 text-amber-950 ring-1 ring-amber-200";
  const infoBannerClass = isNightMode
    ? "rounded-2xl bg-sky-950/70 px-4 py-3 text-sky-200 ring-1 ring-sky-800"
    : "rounded-2xl bg-sky-50 px-4 py-3 text-sky-950 ring-1 ring-sky-200";

  function cycleThemePreference() {
    triggerHaptic("selection");
    setThemePreference((current) =>
      current === "auto" ? "light" : current === "light" ? "dark" : "auto",
    );
  }

  function applyElectricityRateMeta(
    meta: ElectricityRateMeta,
    options?: { showNotice?: boolean; allowClear?: boolean },
  ) {
    if (meta.rate != null) {
      const text = String(meta.rate);
      setElectricityRateInput(text);
      writeStoredElectricityRate(text);
    } else if (options?.allowClear !== false && meta.updatedAt) {
      // Only blank the input when Supabase recorded an intentional clear
      // (Start New Month / explicit wipe). Never wipe a valid rate because
      // Units simply have no stamp yet.
      setElectricityRateInput("");
      clearStoredElectricityRate();
    }

    if (meta.updatedAt) {
      lastRateUpdatedAtRef.current = meta.updatedAt;
    }

    if (
      options?.showNotice &&
      meta.updatedAt &&
      shouldShowRateNotice(meta.updatedAt)
    ) {
      setElectricityRateNotice({
        rate: meta.rate,
        updatedBy: formatRateNoticeActor(meta.updatedBy),
        updatedAt: meta.updatedAt,
      });
    }
  }

  function dismissElectricityRateNotice() {
    const stamp =
      electricityRateNotice?.updatedAt ?? new Date().toISOString();
    writeRateNoticeDismissedAt(stamp);
    setElectricityRateNotice(null);
  }

  useEffect(() => {
    // Seed from local cache only when empty — never overwrite a valid value with "".
    const cached = readStoredElectricityRate();
    if (
      cached !== "" &&
      Number.isFinite(Number(cached)) &&
      Number(cached) > 0
    ) {
      setElectricityRateInput((current) =>
        current !== "" &&
        Number.isFinite(Number(current)) &&
        Number(current) > 0
          ? current
          : cached,
      );
    }
  }, []);

  useEffect(() => {
    if (!supabase) {
      setSession(null);
      setAuthReady(true);
      return;
    }

    let cancelled = false;

    void supabase.auth.getSession().then(({ data }) => {
      if (cancelled) {
        return;
      }
      setSession(data.session ?? null);
      setAuthReady(true);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setAuthReady(true);
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    // Wait until auth has resolved so the Units fetch is not skipped on the
    // initial null-session render before getSession()/onAuthStateChange run.
    if (!authReady) {
      return;
    }

    let cancelled = false;

    function clearDraftSaveTimers() {
      for (const timer of draftSaveTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      draftSaveTimersRef.current.clear();
      draftSaveQueuedIdsRef.current.clear();
      for (const timer of savedStatusClearTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      savedStatusClearTimersRef.current.clear();
    }

    async function loadDashboard() {
      if (!sessionUserId) {
        if (!cancelled) {
          clearDraftSaveTimers();
          setUnitSaveStatuses({});
          setUnits([]);
          setLedger([]);
          setExpenses([]);
          setLoadError(null);
          setExpensesError(null);
          setSharedPeriodLocal(null);
          lastAutoRolloverMonthRef.current = null;
          hasAutoAdjustedRef.current = false;
          draftBillingPeriodRef.current = "";
          setSettingsAvailable(null);
          setSettingsHydrated(false);
          setLoading(false);
          setExpensesLoading(false);
        }
        return;
      }

      if (!supabase) {
        if (!cancelled) {
          setLoadError(formatAlert("Supabase URL or anon key is missing."));
          setExpensesError(formatAlert("Supabase URL or anon key is missing."));
          setLoading(false);
          setExpensesLoading(false);
        }
        return;
      }

      // Fresh hydrate from Units — shared draft state for Staff and Admin.
      clearDraftSaveTimers();
      setUnitSaveStatuses({});
      setLoading(true);
      setExpensesLoading(true);
      setLoadError(null);

      setSettingsHydrated(false);
      hasAutoAdjustedRef.current = false;
      draftBillingPeriodRef.current = "";

      const [
        settingsResult,
        { data: unitRows, error: unitError },
        expenseResult,
        paymentResult,
      ] = await Promise.all([
        supabase
          .from(SETTINGS_TABLE)
          .select("*")
          .eq("id", SETTINGS_ROW_ID)
          .maybeSingle(),
        supabase.from("Units").select("*"),
        supabase.from("Expenses").select("id, description, amount, expense_date"),
        supabase
          .from("Payments")
          .select("*")
          .order("payment_date", { ascending: false })
          .order("created_at", { ascending: false }),
      ]);

      let paymentRows = paymentResult.data;
      let paymentError = paymentResult.error;
      if (paymentError && /payment_date|created_at/i.test(paymentError.message)) {
        const fallback = await supabase
          .from("Payments")
          .select("*")
          .order("created_at", { ascending: false });
        paymentRows = fallback.data;
        paymentError = fallback.error;
      }

      if (cancelled) {
        return;
      }

      if (expenseResult.error) {
        setExpensesError(formatAlert(expenseResult.error.message));
        setExpenses([]);
      } else {
        const mappedExpenses = (expenseResult.data ?? [])
          .flatMap((row) => {
            const expense = mapExpense(row);
            return expense ? [expense] : [];
          })
          .sort((a, b) => b.expenseDate.localeCompare(a.expenseDate));
        setExpenses(mappedExpenses);
        setExpensesError(null);
      }
      setExpensesLoading(false);

      if (unitError) {
        console.error("Supabase Units query failed:", unitError);
        setLoadError(formatAlert(unitError.message));
        setUnits([]);
        setLedger([]);
        setLoading(false);
        return;
      }

      let settingsOk = true;
      let settingsRow: Record<string, unknown> | null = null;
      if (settingsResult.error) {
        if (isMissingTableError(settingsResult.error)) {
          settingsOk = false;
        } else {
          console.error("Supabase Settings query failed:", settingsResult.error);
        }
      } else {
        settingsRow = (settingsResult.data as Record<string, unknown> | null) ?? null;
      }
      setSettingsAvailable(settingsOk);
      const sharedSettings = settingsRow
        ? sharedSettingsFromRow(settingsRow)
        : null;

      const safeUnitRows = unitRows ?? [];
      const safePaymentRows = paymentError ? [] : (paymentRows ?? []);
      const mappedFromDb = mapUnits(safeUnitRows, safePaymentRows).sort((a, b) =>
        a.label.localeCompare(b.label, undefined, { numeric: true }),
      );

      // Single source of truth: the shared Settings row decides the period.
      let sharedPeriod = sharedSettings?.activeBillingPeriod ?? null;
      const needsPeriodBootstrap = settingsOk && !sharedPeriod;
      if (!sharedPeriod && settingsOk) {
        sharedPeriod =
          mappedFromDb.find((unit) => unit.billingPeriod.trim())
            ?.billingPeriod.trim() ?? getExpectedBillingPeriod(new Date());
      }
      const mapped = sharedPeriod
        ? mappedFromDb.map((unit) =>
            unit.billingPeriod === sharedPeriod
              ? unit
              : { ...unit, billingPeriod: sharedPeriod },
          )
        : mappedFromDb;
      lastAutoRolloverMonthRef.current =
        sharedSettings?.lastAutoRolloverMonth ?? null;
      draftBillingPeriodRef.current = sharedPeriod ?? "";
      setSharedPeriodLocal(sharedPeriod);

      const labels = new Map(mapped.map((unit) => [unit.id, unit.label]));
      unitsRef.current = mapped;
      setUnits(mapped);
      setLedger(paymentsToLedger(safePaymentRows, labels));
      setAllPaymentRows(safePaymentRows);

      // Prefer the shared Settings rate, then Units.electricity_rate.
      const unitRateMeta = rateMetaFromUnitRows(safeUnitRows);
      const rateMeta: ElectricityRateMeta = {
        rate: sharedSettings?.electricityRate ?? unitRateMeta.rate,
        updatedBy: unitRateMeta.updatedBy ?? sharedSettings?.updatedBy ?? null,
        updatedAt: unitRateMeta.updatedAt ?? sharedSettings?.updatedAt ?? null,
      };
      sharedRateRef.current = rateMeta.rate;

      if (settingsOk && (!settingsRow || needsPeriodBootstrap)) {
        // Seed an empty period only after the settings read. Never replaces a stored one.
        await writeSharedSettings({
          active_billing_period: sharedPeriod,
          ...(!settingsRow && rateMeta.rate != null
            ? { electricity_rate: rateMeta.rate }
            : {}),
        });
        if (cancelled) {
          return;
        }
      }
      setSettingsHydrated(true);
      if (rateMeta.rate != null) {
        applyElectricityRateMeta(rateMeta, { showNotice: true });
      } else if (rateMeta.updatedAt) {
        // Intentional clear (billing rollover) — blank is correct.
        applyElectricityRateMeta(rateMeta, {
          showNotice: true,
          allowClear: true,
        });
      } else {
        // No Supabase rate yet: keep any valid cache/input and push it up so
        // the next login hydrates from Units instead of localStorage alone.
        const cached = readStoredElectricityRate();
        const fallback =
          cached !== "" &&
          Number.isFinite(Number(cached)) &&
          Number(cached) > 0
            ? cached
            : "";
        if (fallback) {
          setElectricityRateInput(fallback);
          void writeElectricityRateToUnits(Number(fallback), {
            showNotice: false,
          });
        }
      }

      if (paymentError) {
        setLoadError(formatAlert(paymentError.message));
      } else if ((unitRows?.length ?? 0) > 0 && mapped.length === 0) {
        setLoadError(
          formatAlert(
            "Units were found, but none have a base rent of ₱2,500, ₱3,000, or ₱5,000.",
          ),
        );
      } else {
        setLoadError(null);
      }
      setLoading(false);
    }

    void loadDashboard();

    return () => {
      cancelled = true;
    };
  }, [authReady, sessionUserId]);

  useEffect(() => {
    if (
      loading ||
      !settingsHydrated ||
      settingsAvailable !== true ||
      !sessionUserId ||
      hasAutoAdjustedRef.current ||
      startingNewMonth ||
      confirmingPeriodChange
    ) {
      return;
    }

    // Date read stays inside this effect only (hydration / prerender safe).
    const now = new Date();
    const { day } = getManilaDateParts(now);
    const currentYearMonth = getManilaYearMonth(now);
    const alreadyRolled =
      lastAutoRolloverMonthRef.current === currentYearMonth;

    // Before the 10th, and after this month's one-time stamp, keep the stored period.
    if (day < 10 || alreadyRolled) {
      hasAutoAdjustedRef.current = true;
      return;
    }

    const expectedPeriod = getExpectedBillingPeriod(now);
    const storedPeriod = sharedBillingPeriodRef.current?.trim() ?? "";
    hasAutoAdjustedRef.current = true;
    let cancelled = false;

    void (async () => {
      const periodChanges = storedPeriod !== expectedPeriod;
      if (periodChanges) {
        setStartingNewMonth(true);
      }
      try {
        const claim = await claimAutoRollover(
          lastAutoRolloverMonthRef.current,
          currentYearMonth,
          expectedPeriod,
        );
        if (claim === "lost") {
          // Another device already stamped this month — adopt its period.
          await liveApiRef.current?.resync();
          return;
        }
        if (claim !== "claimed") {
          return;
        }
        lastAutoRolloverMonthRef.current = currentYearMonth;
        if (!periodChanges) {
          return;
        }
        await applyBillingPeriodRollover(expectedPeriod, {
          skipSettingsWrite: true,
          updatedBy: "auto-rollover",
        });
        if (!cancelled) {
          setAutoPeriodNotice(
            `Billing period automatically updated to ${expectedPeriod} (10th of the month).`,
          );
        }
      } catch (error) {
        console.error("Automatic billing period rollover failed:", error);
      } finally {
        if (!cancelled && periodChanges) {
          setStartingNewMonth(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // applyBillingPeriodRollover is a function declaration in this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once after units load; refs guard re-entry
  }, [
    loading,
    settingsHydrated,
    settingsAvailable,
    sessionUserId,
    startingNewMonth,
    confirmingPeriodChange,
  ]);

  function showLiveToast(message: string, options?: { settings?: boolean }) {
    if (options?.settings) {
      lastSettingsToastAtRef.current = Date.now();
    }
    setLiveToast({ id: Date.now(), message });
    if (liveToastTimerRef.current !== null) {
      window.clearTimeout(liveToastTimerRef.current);
    }
    liveToastTimerRef.current = window.setTimeout(() => {
      setLiveToast(null);
      liveToastTimerRef.current = null;
    }, 4200);
  }

  function markLocalWrite(key: string) {
    recentLocalWritesRef.current.set(key, Date.now());
  }

  function isRecentLocalWrite(key: string) {
    const at = recentLocalWritesRef.current.get(key);
    return at !== undefined && Date.now() - at < 4000;
  }

  function noteSettingsWrite(stamp: string) {
    const at = Date.parse(stamp);
    if (Number.isFinite(at)) {
      lastSettingsWriteAtRef.current.add(at);
    }
  }

  function isOwnSettingsStamp(stamp: string | null) {
    if (!stamp) {
      return false;
    }
    const at = Date.parse(stamp);
    return Number.isFinite(at) && lastSettingsWriteAtRef.current.has(at);
  }

  function setSharedPeriodLocal(period: string | null) {
    sharedBillingPeriodRef.current = period;
    setSharedBillingPeriod(period);
  }

  /** Upserts the single shared settings row (id = 1). */
  async function writeSharedSettings(
    patch: {
      active_billing_period?: string | null;
      electricity_rate?: number | null;
    },
    stamp: string = new Date().toISOString(),
    updatedBy: string = receivedByFromUser(user),
  ) {
    if (!supabase || settingsAvailable === false) {
      return false;
    }

    if ("electricity_rate" in patch) {
      sharedRateRef.current = patch.electricity_rate ?? null;
    }
    noteSettingsWrite(stamp);

    const { error } = await supabase.from(SETTINGS_TABLE).upsert(
      {
        id: SETTINGS_ROW_ID,
        ...patch,
        updated_by: updatedBy,
        updated_at: stamp,
      },
      { onConflict: "id" },
    );

    if (error) {
      if (isMissingTableError(error)) {
        setSettingsAvailable(false);
      } else {
        console.error("[settings] write failed:", error.message);
      }
      return false;
    }
    return true;
  }

  /** Compare-and-set so only one device stamps this Manila month. */
  async function claimAutoRollover(
    fromMonth: string | null,
    currentYearMonth: string,
    expectedPeriod: string,
  ): Promise<"claimed" | "lost" | "unavailable"> {
    if (!supabase || settingsAvailable !== true) {
      return "unavailable";
    }

    const stamp = new Date().toISOString();
    noteSettingsWrite(stamp);
    let query = supabase
      .from(SETTINGS_TABLE)
      .update({
        active_billing_period: expectedPeriod,
        last_auto_rollover_month: currentYearMonth,
        updated_by: "auto-rollover",
        updated_at: stamp,
      })
      .eq("id", SETTINGS_ROW_ID);
    query = fromMonth
      ? query.eq("last_auto_rollover_month", fromMonth)
      : query.is("last_auto_rollover_month", null);

    const { data, error } = await query.select("id");
    if (error) {
      console.error("[settings] auto-rollover failed:", error.message);
      if (isMissingTableError(error)) {
        setSettingsAvailable(false);
      }
      return "unavailable";
    }
    return (data?.length ?? 0) > 0 ? "claimed" : "lost";
  }

  function applySharedSettings(
    settings: SharedSettings,
    options: { announce: boolean },
  ) {
    lastAutoRolloverMonthRef.current = settings.lastAutoRolloverMonth;
    const mine = isOwnSettingsStamp(settings.updatedAt);
    const announce = options.announce && !mine;

    const period = settings.activeBillingPeriod;
    if (period && period !== sharedBillingPeriodRef.current) {
      setSharedPeriodLocal(period);
      setUnits((current) => {
        if (current.every((unit) => unit.billingPeriod === period)) {
          return current;
        }
        return current.map((unit) =>
          unit.billingPeriod === period ? unit : { ...unit, billingPeriod: period },
        );
      });
      if (announce && lastToastedPeriodRef.current !== period) {
        lastToastedPeriodRef.current = period;
        showLiveToast(`Billing period updated to ${period}`, {
          settings: true,
        });
      }
    }

    if (settings.electricityRate !== sharedRateRef.current) {
      sharedRateRef.current = settings.electricityRate;
      applyElectricityRateMeta(
        {
          rate: settings.electricityRate,
          updatedBy: settings.updatedBy,
          updatedAt: settings.updatedAt,
        },
        { showNotice: announce },
      );
      if (announce && settings.electricityRate !== null) {
        lastSettingsToastAtRef.current = Date.now();
      }
    }
  }

  function sortUnitsByLabel(rows: DashboardUnit[]) {
    return [...rows].sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { numeric: true }),
    );
  }

  function handleSettingsChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ) {
    if (payload.eventType === "DELETE") {
      return;
    }
    const settings = sharedSettingsFromRow(
      payload.new as Record<string, unknown>,
    );
    if (isOwnSettingsStamp(settings.updatedAt)) {
      return;
    }
    applySharedSettings(settings, { announce: true });
  }

  function handleUnitChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ) {
    if (payload.eventType === "DELETE") {
      const removedId = String((payload.old as UnitRow)?.id ?? "");
      if (removedId) {
        setUnits((current) => current.filter((unit) => unit.id !== removedId));
      }
      return;
    }

    const row = payload.new as UnitRow;
    if (row.id === undefined || row.id === null) {
      return;
    }
    const id = String(row.id);

    if (settingsAvailable === false && payload.eventType === "UPDATE") {
      const previous = payload.old as UnitRow;
      const nextUpdatedAt =
        typeof row.electricity_rate_updated_at === "string"
          ? row.electricity_rate_updated_at
          : null;
      if (
        nextUpdatedAt &&
        previous?.electricity_rate_updated_at !== nextUpdatedAt &&
        lastRateUpdatedAtRef.current !== nextUpdatedAt
      ) {
        applyElectricityRateMeta(rateMetaFromUnitRows([row]), {
          showNotice: true,
        });
      }
    }

    if (
      draftSaveQueuedIdsRef.current.has(id) ||
      draftSaveInFlightRef.current.has(id)
    ) {
      return;
    }

    const local = unitsRef.current.find((unit) => unit.id === id);
    let merged = mergeUnitFromRow(local, row);
    if (!merged) {
      return;
    }
    const shared = sharedBillingPeriodRef.current;
    if (shared && merged.billingPeriod !== shared) {
      merged = { ...merged, billingPeriod: shared };
    }
    const nextUnit = merged;

    setUnits((current) => {
      const exists = current.some((unit) => unit.id === id);
      const next = exists
        ? current.map((unit) => (unit.id === id ? nextUnit : unit))
        : sortUnitsByLabel([...current, nextUnit]);
      return next;
    });

    const updatedBy =
      typeof row.updated_by === "string" && row.updated_by.trim()
        ? row.updated_by.trim()
        : null;
    const own = isRecentLocalWrite(id);

    if (settingsAvailable === false && local && nextUnit.billingPeriod) {
      if (
        local.billingPeriod !== nextUnit.billingPeriod &&
        !own &&
        lastToastedPeriodRef.current !== nextUnit.billingPeriod
      ) {
        lastToastedPeriodRef.current = nextUnit.billingPeriod;
        showLiveToast(`Billing period updated to ${nextUnit.billingPeriod}`, {
          settings: true,
        });
        return;
      }
    }

    if (
      !own &&
      liveUnitChanged(local, nextUnit) &&
      Date.now() - lastSettingsToastAtRef.current > 6000
    ) {
      showLiveToast(
        local
          ? `${nextUnit.label} updated by ${actorToastLabel(updatedBy)}`
          : `${nextUnit.label} added by ${actorToastLabel(updatedBy)}`,
      );
    }
  }

  function handlePaymentChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ) {
    if (payload.eventType === "DELETE") {
      const removedId = String((payload.old as PaymentRow)?.id ?? "");
      if (removedId) {
        syncSharedPaymentDelete(removedId);
      }
      return;
    }

    const row = payload.new as PaymentRow;
    if (row.id === undefined || row.id === null) {
      return;
    }
    syncSharedPaymentUpdate(row);

    const author =
      typeof row.updated_by === "string" && row.updated_by.trim()
        ? row.updated_by.trim()
        : typeof row.received_by === "string" && row.received_by.trim()
          ? row.received_by.trim()
          : null;
    const unitId =
      row.unit_id !== undefined && row.unit_id !== null
        ? String(row.unit_id)
        : null;
    if (
      isRecentLocalWrite(`payment:${String(row.id)}`) ||
      (unitId !== null && isRecentLocalWrite(unitId))
    ) {
      return;
    }
    if (Date.now() - lastSettingsToastAtRef.current <= 6000) {
      return;
    }
    const label =
      unitsRef.current.find((unit) => unit.id === unitId)?.label ?? "Payment";
    showLiveToast(
      payload.eventType === "INSERT"
        ? `${label} payment recorded by ${actorToastLabel(author)}`
        : `${label} payment updated by ${actorToastLabel(author)}`,
    );
  }

  function handleExpenseChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ) {
    if (payload.eventType === "DELETE") {
      const removedId = String((payload.old as Record<string, unknown>)?.id ?? "");
      if (removedId) {
        setExpenses((current) =>
          current.filter((expense) => expense.id !== removedId),
        );
      }
      return;
    }

    const expense = mapExpense(payload.new as Record<string, unknown>);
    if (!expense) {
      return;
    }
    const known = expensesRef.current.some((item) => item.id === expense.id);
    setExpenses((current) =>
      current.some((item) => item.id === expense.id)
        ? current.map((item) => (item.id === expense.id ? expense : item))
        : [expense, ...current],
    );
    if (!known && !isRecentLocalWrite("expenses")) {
      showLiveToast(`Expense added: ${expense.description}`);
    }
  }

  /** Quietly re-fetches shared data after the app returns to the foreground. */
  async function silentResync() {
    if (!supabase || !sessionUserId) {
      return;
    }
    if (resyncInFlightRef.current) {
      return;
    }
    if (Date.now() - lastResyncAtRef.current < 1500) {
      return;
    }

    resyncInFlightRef.current = true;
    const client = supabase;
    try {
      const [settingsResult, unitResult, paymentResult, expenseResult] =
        await Promise.all([
          settingsAvailable === false
            ? Promise.resolve(null)
            : client
                .from(SETTINGS_TABLE)
                .select("*")
                .eq("id", SETTINGS_ROW_ID)
                .maybeSingle(),
          client.from("Units").select("*"),
          client
            .from("Payments")
            .select("*")
            .order("payment_date", { ascending: false, nullsFirst: false })
            .order("created_at", { ascending: false }),
          client.from("Expenses").select("id, description, amount, expense_date"),
        ]);

      if (settingsResult) {
        if (settingsResult.error) {
          if (isMissingTableError(settingsResult.error)) {
            setSettingsAvailable(false);
          }
        } else if (settingsResult.data) {
          applySharedSettings(
            sharedSettingsFromRow(settingsResult.data as Record<string, unknown>),
            { announce: true },
          );
        }
      }

      if (!unitResult.error && unitResult.data) {
        const shared = sharedBillingPeriodRef.current;
        const incoming = unitResult.data as UnitRow[];
        const incomingIds = new Set(incoming.map((row) => String(row.id)));
        const current = unitsRef.current;
        const merged: DashboardUnit[] = [];

        for (const row of incoming) {
          const id = String(row.id);
          const local = current.find((unit) => unit.id === id);
          if (
            local &&
            (draftSaveQueuedIdsRef.current.has(id) ||
              draftSaveInFlightRef.current.has(id))
          ) {
            merged.push(local);
            continue;
          }
          const next = mergeUnitFromRow(local, row);
          if (next) {
            merged.push(
              shared && next.billingPeriod !== shared
                ? { ...next, billingPeriod: shared }
                : next,
            );
          }
        }
        for (const local of current) {
          if (
            !incomingIds.has(local.id) &&
            (draftSaveQueuedIdsRef.current.has(local.id) ||
              draftSaveInFlightRef.current.has(local.id))
          ) {
            merged.push(local);
          }
        }
        setUnits(sortUnitsByLabel(merged));
      }

      if (!paymentResult.error && paymentResult.data) {
        const rows = paymentResult.data as PaymentRow[];
        setAllPaymentRows(rows);
        const labels = new Map(
          unitsRef.current.map((unit) => [unit.id, unit.label]),
        );
        setLedger(paymentsToLedger(rows, labels));
      }

      if (!expenseResult.error && expenseResult.data) {
        setExpenses(
          (expenseResult.data as Record<string, unknown>[])
            .map(mapExpense)
            .filter((expense): expense is Expense => expense !== null)
            .sort((a, b) => b.expenseDate.localeCompare(a.expenseDate)),
        );
      }
    } catch (error) {
      console.warn("[live-sync] resync failed:", error);
    } finally {
      resyncInFlightRef.current = false;
      lastResyncAtRef.current = Date.now();
    }
  }

  useEffect(() => {
    liveApiRef.current = {
      onSettings: handleSettingsChange,
      onUnit: handleUnitChange,
      onPayment: handlePaymentChange,
      onExpense: handleExpenseChange,
      resync: silentResync,
    };
  });

  useEffect(() => {
    return () => {
      if (liveToastTimerRef.current !== null) {
        window.clearTimeout(liveToastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!supabase || !sessionUserId || settingsAvailable === null) {
      return;
    }

    const client = supabase;
    let subscribedOnce = false;
    let channel = client
      .channel("rental-live-sync")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "Units" },
        (payload) => liveApiRef.current?.onUnit(payload),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "Payments" },
        (payload) => liveApiRef.current?.onPayment(payload),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "Expenses" },
        (payload) => liveApiRef.current?.onExpense(payload),
      );

    if (settingsAvailable) {
      channel = channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: SETTINGS_TABLE },
        (payload) => liveApiRef.current?.onSettings(payload),
      );
    }

    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") {
        if (subscribedOnce) {
          void liveApiRef.current?.resync();
        }
        subscribedOnce = true;
      }
    });

    return () => {
      void client.removeChannel(channel);
    };
  }, [sessionUserId, settingsAvailable]);

  useEffect(() => {
    if (!sessionUserId) {
      return;
    }

    function resyncIfVisible() {
      if (document.visibilityState === "visible") {
        void liveApiRef.current?.resync();
      }
    }

    document.addEventListener("visibilitychange", resyncIfVisible);
    window.addEventListener("focus", resyncIfVisible);
    window.addEventListener("pageshow", resyncIfVisible);
    window.addEventListener("online", resyncIfVisible);
    return () => {
      document.removeEventListener("visibilitychange", resyncIfVisible);
      window.removeEventListener("focus", resyncIfVisible);
      window.removeEventListener("pageshow", resyncIfVisible);
      window.removeEventListener("online", resyncIfVisible);
    };
  }, [sessionUserId]);

  const periodUnits = useMemo(
    () =>
      projectUnitsForActivePeriod(
        units,
        allPaymentRows,
        resolveActiveBillingPeriod(
          units,
          sharedBillingPeriod,
          billingPeriodPlaceholder,
        ),
        draftBillingPeriodRef.current,
      ),
    [units, allPaymentRows, sharedBillingPeriod, billingPeriodPlaceholder],
  );

  const visibleUnits = useMemo(
    () => periodUnits.filter((item) => item.baseRent === activeTier),
    [periodUnits, activeTier],
  );

  useEffect(() => {
    if (visibleUnits.length === 0) {
      setSelectedDesktopUnitId(null);
      return;
    }

    setSelectedDesktopUnitId((current) =>
      current && visibleUnits.some((unit) => unit.id === current)
        ? current
        : visibleUnits[0].id,
    );
  }, [visibleUnits]);

  const selectedDesktopUnit =
    visibleUnits.find((unit) => unit.id === selectedDesktopUnitId) ?? null;

  function announceSuccess(message: string) {
    triggerHaptic("success");
    if (isMobile && !reduceMotion) {
      setMobileSuccess(message);
      setReceiptNotice(null);
      setReceiptNoticeIsError(false);
      return;
    }
    setReceiptNoticeIsError(false);
    setReceiptNotice(message);
  }

  function announceWarning() {
    playAppleErrorSfx(audioCtxRef);
  }

  const ledgerMonthOptions = useMemo(() => {
    const months = new Set<string>();
    for (const entry of ledger) {
      const key = paymentMonthKey(entry.datePaid);
      if (key) {
        months.add(key);
      }
    }
    return [...months].sort((a, b) => b.localeCompare(a));
  }, [ledger]);

  const ledgerFilterActive =
    ledgerSearch.trim() !== "" || ledgerMonth !== "";

  const filteredLedger = useMemo(() => {
    const query = ledgerSearch.trim().toLowerCase();
    return ledger.filter((entry) => {
      const matchesSearch =
        query === "" ||
        entry.unitName.toLowerCase().includes(query) ||
        entry.receivedBy.toLowerCase().includes(query);
      const matchesMonth =
        ledgerMonth === "" || paymentMonthKey(entry.datePaid) === ledgerMonth;
      return matchesSearch && matchesMonth;
    });
  }, [ledger, ledgerMonth, ledgerSearch]);

  /** Billing periods that currently have at least one saved receipt image. */
  const periodsWithReceiptFiles = useMemo(() => {
    const counts = new Map<string, number>();
    const seenUrls = new Set<string>();

    const addUrl = (period: string, url: string | null | undefined) => {
      const trimmedPeriod = period.trim();
      const trimmedUrl = url?.trim() ?? "";
      if (!trimmedPeriod || !trimmedUrl) {
        return;
      }
      const dedupeKey = `${trimmedPeriod}::${trimmedUrl}`;
      if (seenUrls.has(dedupeKey)) {
        return;
      }
      seenUrls.add(dedupeKey);
      counts.set(trimmedPeriod, (counts.get(trimmedPeriod) ?? 0) + 1);
    };

    for (const entry of ledger) {
      addUrl(entry.billingPeriod ?? "", entry.receiptUrl);
    }
    for (const unit of units) {
      addUrl(unit.billingPeriod, unit.receiptUrl);
    }

    return [...counts.entries()]
      .map(([period, count]) => ({ period, count }))
      .sort((a, b) => b.period.localeCompare(a.period));
  }, [ledger, units]);

  const deletePeriodFileCount = useMemo(() => {
    const period = deletePeriodTarget.trim();
    if (!period) {
      return 0;
    }
    return (
      periodsWithReceiptFiles.find((row) => row.period === period)?.count ?? 0
    );
  }, [deletePeriodTarget, periodsWithReceiptFiles]);

  async function writeElectricityRateToUnits(
    rate: number | null,
    options?: { showNotice?: boolean; updatedBy?: string },
  ) {
    if (!supabase) {
      return;
    }

    const updatedAt = new Date().toISOString();
    const updatedBy = user?.email ?? null;
    lastRateUpdatedAtRef.current = updatedAt;

    await writeSharedSettings(
      { electricity_rate: rate },
      updatedAt,
      options?.updatedBy,
    );

    const ids = unitsRef.current.map((unit) => unit.id);
    if (ids.length === 0) {
      return;
    }

    const error = await updateUnitRow(ids, {
      electricity_rate: rate,
      electricity_rate_updated_by: updatedBy,
      electricity_rate_updated_at: updatedAt,
    });

    if (error) {
      console.error("Failed to save electricity rate:", error);
      return;
    }

    // Local sessions still get the banner if they reopen later; active peers
    // receive the realtime UPDATE. Show locally for the editor too.
    applyElectricityRateMeta(
      {
        rate,
        updatedBy,
        updatedAt,
      },
      { showNotice: options?.showNotice ?? true },
    );
  }

  async function persistElectricityRate(value: string) {
    setElectricityRateInput(value);

    if (value === "") {
      clearStoredElectricityRate();
      await writeElectricityRateToUnits(null);
      return;
    }

    const valid = Number.isFinite(Number(value)) && Number(value) > 0;
    if (!valid) {
      return;
    }

    writeStoredElectricityRate(value);
    await writeElectricityRateToUnits(Number(value));
  }

  function schedulePersistElectricityRate(value: string) {
    setElectricityRateInput(value);
    if (value === "") {
      clearStoredElectricityRate();
    } else if (Number.isFinite(Number(value)) && Number(value) > 0) {
      writeStoredElectricityRate(value);
    }

    if (persistRateTimerRef.current) {
      window.clearTimeout(persistRateTimerRef.current);
    }
    persistRateTimerRef.current = window.setTimeout(() => {
      persistRateTimerRef.current = null;
      void persistElectricityRate(value);
    }, 500);
  }

  function flushPersistElectricityRate(value?: string) {
    if (persistRateTimerRef.current) {
      window.clearTimeout(persistRateTimerRef.current);
      persistRateTimerRef.current = null;
    }
    void persistElectricityRate(value ?? electricityRateInput);
  }

  async function clearElectricityRateEverywhere(updatedBy?: string) {
    setElectricityRateInput("");
    clearStoredElectricityRate();
    await writeElectricityRateToUnits(null, { updatedBy });
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) {
      setLoginError(formatAlert("Supabase is not configured."));
      return;
    }

    setSigningIn(true);
    setLoginError(null);

    const { error } = await supabase.auth.signInWithPassword({
      email: loginEmail.trim(),
      password: loginPassword,
    });

    setSigningIn(false);

    if (error) {
      announceWarning();
      setLoginError(formatAlert(error.message));
      return;
    }

    setLoginPassword("");
  }

  async function signOut() {
    if (!supabase) {
      return;
    }

    setSigningOut(true);
    setLoginError(null);
    try {
      await flushAllPendingUnitDraftSaves();
    } catch (error) {
      console.error("Failed to flush unit draft saves before sign out:", error);
    }
    const { error } = await supabase.auth.signOut();
    setSigningOut(false);

    if (error) {
      setLoadError(formatAlert(error.message));
    }
  }

  async function addExpense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedDescription = description.trim();
    const parsedAmount = Number(amount);

    if (!trimmedDescription) {
      setExpensesError(formatAlert("Enter a description."));
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setExpensesError(formatAlert("Enter an amount of zero or more."));
      return;
    }
    if (!supabase) {
      setExpensesError(formatAlert("Supabase is not configured."));
      return;
    }

    setSavingExpense(true);
    setExpensesError(null);
    markLocalWrite("expenses");

    const { data, error } = await supabase
      .from("Expenses")
      .insert({
        description: trimmedDescription,
        amount: parsedAmount,
        expense_date: new Date().toISOString().slice(0, 10),
      })
      .select("id, description, amount, expense_date")
      .single();

    setSavingExpense(false);

    if (error) {
      announceWarning();
      setExpensesError(formatAlert(error.message));
      return;
    }

    const expense = mapExpense(data);
    if (expense) {
      setExpenses((current) =>
        current.some((item) => item.id === expense.id)
          ? current
          : [expense, ...current],
      );
    }
    setDescription("");
    setAmount("");
  }

  function patchUnit(id: string, patch: Partial<DashboardUnit>) {
    setUnits((current) => {
      const next = current.map((item) =>
        item.id === id ? { ...item, ...patch } : item,
      );
      unitsRef.current = next;
      return next;
    });
  }

  function setUnitSaveStatus(
    unitId: string,
    status: "saving" | "saved" | "error" | null,
  ) {
    const clearTimer = savedStatusClearTimersRef.current.get(unitId);
    if (clearTimer) {
      window.clearTimeout(clearTimer);
      savedStatusClearTimersRef.current.delete(unitId);
    }

    setUnitSaveStatuses((current) => {
      if (status === null) {
        if (!(unitId in current)) {
          return current;
        }
        const next = { ...current };
        delete next[unitId];
        return next;
      }
      return { ...current, [unitId]: status };
    });

    if (status === "saved") {
      const timer = window.setTimeout(() => {
        savedStatusClearTimersRef.current.delete(unitId);
        setUnitSaveStatuses((current) => {
          if (current[unitId] !== "saved") {
            return current;
          }
          const next = { ...current };
          delete next[unitId];
          return next;
        });
      }, 2000);
      savedStatusClearTimersRef.current.set(unitId, timer);
    }
  }

  /** Updates Units row(s), dropping optional columns this project's schema lacks. */
  async function updateUnitRow(
    unitIdOrIds: string | string[],
    payload: Record<string, unknown>,
  ): Promise<{ message: string } | null> {
    if (!supabase) {
      return { message: "Supabase is not configured." };
    }

    const ids = Array.isArray(unitIdOrIds) ? unitIdOrIds : [unitIdOrIds];
    if (ids.length === 0) {
      return null;
    }
    for (const id of ids) {
      markLocalWrite(id);
    }

    const body = { ...payload };
    if (!("updated_by" in body)) {
      body.updated_by = receivedByFromUser(user);
    }
    if (!("updated_at" in body)) {
      body.updated_at = new Date().toISOString();
    }
    for (const column of OPTIONAL_UNIT_COLUMNS) {
      if (!unitsDraftColumnsRef.current[column]) {
        delete body[column];
      }
    }

    const run = () => {
      const query = supabase.from("Units").update(body);
      return Array.isArray(unitIdOrIds)
        ? query.in("id", unitIdOrIds)
        : query.eq("id", unitIdOrIds);
    };

    let { error } = await run();

    for (
      let attempt = 0;
      attempt < OPTIONAL_UNIT_COLUMNS.length && error;
      attempt += 1
    ) {
      let stripped = false;
      for (const column of OPTIONAL_UNIT_COLUMNS) {
        if (column in body && isMissingColumnError(error.message, column)) {
          unitsDraftColumnsRef.current[column] = false;
          delete body[column];
          stripped = true;
        }
      }
      if (!stripped) {
        break;
      }
      ({ error } = await run());
    }

    return error ? { message: error.message } : null;
  }

  async function persistUnitDraftNow(unitId: string) {
    if (!supabase) {
      setUnitSaveStatus(unitId, "error");
      return;
    }

    const unit = unitsRef.current.find((row) => row.id === unitId);
    if (!unit) {
      return;
    }

    setUnitSaveStatus(unitId, "saving");

    const error = await updateUnitRow(unitId, unitDraftDbPayload(unit));

    if (error) {
      console.error("Unit draft save failed:", error);
      setUnitSaveStatus(unitId, "error");
      patchUnit(unitId, { message: formatAlert(error.message) });
      return;
    }

    setUnitSaveStatus(unitId, "saved");
  }

  function queueUnitDraftSave(unitId: string, delayMs = 500) {
    draftSaveQueuedIdsRef.current.add(unitId);
    const existing = draftSaveTimersRef.current.get(unitId);
    if (existing) {
      window.clearTimeout(existing);
    }
    const timer = window.setTimeout(() => {
      draftSaveTimersRef.current.delete(unitId);
      void flushUnitDraftSave(unitId);
    }, delayMs);
    draftSaveTimersRef.current.set(unitId, timer);
  }

  async function flushUnitDraftSave(unitId: string) {
    const existingTimer = draftSaveTimersRef.current.get(unitId);
    if (existingTimer) {
      window.clearTimeout(existingTimer);
      draftSaveTimersRef.current.delete(unitId);
    }
    draftSaveQueuedIdsRef.current.delete(unitId);

    const prior = draftSaveInFlightRef.current.get(unitId);
    if (prior) {
      await prior;
    }

    const run = persistUnitDraftNow(unitId).finally(() => {
      if (draftSaveInFlightRef.current.get(unitId) === run) {
        draftSaveInFlightRef.current.delete(unitId);
      }
    });
    draftSaveInFlightRef.current.set(unitId, run);
    await run;
  }

  async function flushAllPendingUnitDraftSaves() {
    const ids = new Set<string>([
      ...draftSaveQueuedIdsRef.current,
      ...draftSaveTimersRef.current.keys(),
      ...draftSaveInFlightRef.current.keys(),
    ]);
    await Promise.all([...ids].map((id) => flushUnitDraftSave(id)));
  }

  function editUnitDraftField(
    unitId: string,
    patch: Partial<DashboardUnit>,
    options?: { immediate?: boolean },
  ) {
    const resolvedMissingKwh =
      (typeof patch.currentReading === "string" &&
        patch.currentReading.trim() !== "") ||
      patch.paymentType === "rent_only";
    draftBillingPeriodRef.current = resolveActiveBillingPeriod(
      unitsRef.current,
      sharedBillingPeriodRef.current,
      billingPeriodPlaceholder,
    );
    patchUnit(unitId, {
      ...patch,
      ...(resolvedMissingKwh ? { missingKwh: false } : {}),
      message: null,
    });
    if (options?.immediate) {
      void flushUnitDraftSave(unitId);
      return;
    }
    queueUnitDraftSave(unitId);
  }

  async function clearBalance(item: DashboardUnit) {
    if (!isAdmin) {
      return;
    }
    if (item.balance <= 0) {
      return;
    }

    const confirmed = window.confirm(
      `Clear remaining balance of ${peso(item.balance)} for ${item.label}?`,
    );
    if (!confirmed) {
      return;
    }

    if (!supabase) {
      patchUnit(item.id, { message: formatAlert("Supabase is not configured.") });
      return;
    }

    const previousBalance = item.balance;
    patchUnit(item.id, { balance: 0, message: null });

    const error = await updateUnitRow(item.id, { balance: 0 });

    if (error) {
      patchUnit(item.id, {
        balance: previousBalance,
        message: formatAlert(error.message),
      });
    }
  }

  async function changeStatus(item: DashboardUnit, status: UnitStatus) {
    if (!isAdmin) {
      patchUnit(item.id, {
        message: formatAlert("Only Admin can change unit status."),
      });
      return;
    }

    patchUnit(item.id, { status, message: null });
    if (!supabase) {
      patchUnit(item.id, {
        status: item.status,
        message: formatAlert("Supabase is not configured."),
      });
      return;
    }

    setUnitSaveStatus(item.id, "saving");
    const error = await updateUnitRow(item.id, { status });

    if (error) {
      setUnitSaveStatus(item.id, "error");
      patchUnit(item.id, {
        status: item.status,
        message: formatAlert(error.message),
      });
      return;
    }

    setUnitSaveStatus(item.id, "saved");
  }

  async function changeMethod(item: DashboardUnit, paymentMethod: PaymentMethod) {
    // Persist draft method on Units immediately — do not insert a Payments row.
    editUnitDraftField(item.id, { paymentMethod }, { immediate: true });

    if (!supabase || !item.paymentId) {
      return;
    }

    // Keep an existing ledger payment method in sync when already linked.
    const { error } = await updatePaymentRow(item.paymentId, {
      payment_method: paymentMethod,
    });

    if (error) {
      patchUnit(item.id, { message: formatAlert(error.message) });
    }
  }

  const activeBillingPeriod = useMemo(
    () =>
      resolveActiveBillingPeriod(
        units,
        sharedBillingPeriod,
        billingPeriodPlaceholder,
      ),
    [billingPeriodPlaceholder, sharedBillingPeriod, units],
  );

  const remainingByUnit = useMemo(() => {
    const byUnit = new Map<string, PaymentHistoryRecord[]>();
    for (const record of mapPaymentHistory(allPaymentRows, new Map())) {
      if (!record.unitId) {
        continue;
      }
      const list = byUnit.get(record.unitId);
      if (list) {
        list.push(record);
      } else {
        byUnit.set(record.unitId, [record]);
      }
    }

    const remaining = new Map<string, RemainingPayment[]>();
    for (const [unitId, records] of byUnit) {
      const entries = computeRemainingPayments(records);
      if (entries.length > 0) {
        remaining.set(unitId, entries);
      }
    }
    return remaining;
  }, [allPaymentRows]);

  /** Units whose Paid status is backed by a Paid Payments row for their billing period. */
  const verifiedPaidUnitIds = useMemo(() => {
    const activeKey = normalizeBillingPeriod(activeBillingPeriod);
    const paidPeriodsByUnit = new Map<string, Set<string>>();
    for (const row of allPaymentRows) {
      const rawUnitId = row.unit_id ?? row.unitId;
      if (rawUnitId === undefined || rawUnitId === null) {
        continue;
      }
      if (asPaymentStatus(row.status) !== "Paid") {
        continue;
      }
      const key = String(rawUnitId);
      const periods = paidPeriodsByUnit.get(key) ?? new Set<string>();
      periods.add(
        normalizeBillingPeriod(
          typeof row.billing_period === "string" ? row.billing_period : "",
        ),
      );
      paidPeriodsByUnit.set(key, periods);
    }

    const verified = new Set<string>();
    for (const unit of periodUnits) {
      if (unit.paymentStatus !== "Paid") {
        continue;
      }
      const periods = paidPeriodsByUnit.get(unit.id);
      if (!periods) {
        continue;
      }
      const unitKey = normalizeBillingPeriod(unit.billingPeriod) || activeKey;
      if (periods.has(unitKey) || periods.has("")) {
        verified.add(unit.id);
      }
    }
    return verified;
  }, [activeBillingPeriod, allPaymentRows, periodUnits]);

  /** A real period error: ignores verified-Paid units unless a new receipt was just scanned. */
  function hasPeriodError(item: DashboardUnit) {
    if (!hasBillingPeriodMismatch(item)) {
      return false;
    }
    return !verifiedPaidUnitIds.has(item.id) || freshScanUnitIds.has(item.id);
  }

  function markFreshScan(unitId: string) {
    setFreshScanUnitIds((current) => {
      if (current.has(unitId)) {
        return current;
      }
      const next = new Set(current);
      next.add(unitId);
      return next;
    });
  }

  function clearFreshScan(unitId: string) {
    setFreshScanUnitIds((current) => {
      if (!current.has(unitId)) {
        return current;
      }
      const next = new Set(current);
      next.delete(unitId);
      return next;
    });
  }

  function badgeStatusFor(item: DashboardUnit): PaymentStatus {
    return item.paymentStatus === "Paid" &&
      unitFlagsById.get(item.id)?.periodError
      ? "Unpaid"
      : item.paymentStatus;
  }

  function badgeLabelFor(item: DashboardUnit): string | undefined {
    const flags = unitFlagsById.get(item.id);
    if (flags?.periodError && item.paymentStatus === "Paid") {
      return "Period Error";
    }
    return flags?.partialLabel ?? undefined;
  }

  const unitFlagsById = useMemo(() => {
    const flagsById = new Map<string, UnitFlags>();
    const activeKey = normalizeBillingPeriod(activeBillingPeriod);

    for (const unit of periodUnits) {
      const entries = remainingByUnit.get(unit.id) ?? [];
      const unitKey = normalizeBillingPeriod(unit.billingPeriod) || activeKey;
      const currentEntries = entries.filter(
        (entry) => entry.periodKey === unitKey || entry.periodKey === "",
      );
      const priorEntries = entries.filter(
        (entry) => entry.periodKey !== "" && entry.periodKey !== unitKey,
      );

      let partialLabel: string | null = null;
      let partialMessage: string | null = null;
      if (unit.paymentStatus === "Partial") {
        const shortfall = currentEntries.reduce(
          (sum, entry) => sum + entry.shortfall,
          0,
        );
        if (shortfall > 0) {
          partialLabel = `Partial · ${formatMaybePeso(shortfall)} Due`;
          partialMessage = `Partial payment: ${formatMaybePeso(shortfall)} is still due for this billing period. Record the remaining payment`;
        } else {
          partialLabel = "Partial · Elect Due";
          partialMessage =
            "Rent was paid but electricity is still due. Choose Electricity Only, enter the kWh reading, and mark as paid";
        }
      }

      const occupied = unit.status === "Occupied";
      const missingKwh = occupied && isMissingKwh(unit);
      const balDue = occupied && (priorEntries.length > 0 || unit.balance > 0);
      let balMessage: string | null = null;
      if (balDue) {
        const priorPeriods = priorEntries
          .map((entry) => entry.billingPeriod)
          .join(", ");
        balMessage =
          priorEntries.length > 0
            ? `Unresolved balance from a previous billing period (${priorPeriods}). Open History to see Remaining Payments Needed`
            : `Carried-over balance of ${formatMaybePeso(unit.balance)} from a previous billing period`;
      }

      const periodError =
        hasBillingPeriodMismatch(unit) &&
        (!verifiedPaidUnitIds.has(unit.id) || freshScanUnitIds.has(unit.id));

      const reasons: string[] = [];
      if (periodError) {
        reasons.push("Period Error");
      }
      if (occupied && partialLabel) {
        reasons.push("Partial");
      }
      if (missingKwh) {
        reasons.push("Missing kWh");
      }
      if (balDue) {
        reasons.push("Bal Due");
      }

      flagsById.set(unit.id, {
        partialLabel,
        partialMessage,
        missingKwh,
        balDue,
        balMessage,
        periodError,
        reasons,
      });
    }

    return flagsById;
  }, [
    activeBillingPeriod,
    freshScanUnitIds,
    periodUnits,
    remainingByUnit,
    verifiedPaidUnitIds,
  ]);

  const needsActionUnits = useMemo(
    () =>
        periodUnits
        .filter((unit) => (unitFlagsById.get(unit.id)?.reasons.length ?? 0) > 0)
        .sort((a, b) =>
          a.label.localeCompare(b.label, undefined, { numeric: true }),
        ),
    [periodUnits, unitFlagsById],
  );

  const monthlyPeriodProgress = useMemo(() => {
    const occupied = periodUnits.filter((unit) => unit.status === "Occupied");
    const paidCount = occupied.filter(
      (unit) => unit.paymentStatus === "Paid",
    ).length;
    const collected = paymentsMatchingPeriod(
      allPaymentRows,
      activeBillingPeriod,
    ).reduce((sum, row) => {
      const status = asPaymentStatus(row.status);
      if (status !== "Paid" && status !== "Partial") {
        return sum;
      }
      return sum + collectedPaymentAmount(row);
    }, 0);
    const total = occupied.length;
    return {
      paidCount,
      total,
      collected,
      ratio: total > 0 ? Math.min(1, paidCount / total) : 0,
    };
  }, [activeBillingPeriod, allPaymentRows, periodUnits]);

  const batchUnpaidMissing = useMemo<BatchMatchedUnit[]>(() => {
    const matchedIds = new Set(batchMatched.map((unit) => unit.unitId));
    return periodUnits
      .filter(
        (unit) =>
          unit.status === "Occupied" &&
          unit.paymentStatus === "Unpaid" &&
          !unit.receiptUrl &&
          !matchedIds.has(unit.id),
      )
      .map((unit) => ({
        unitId: unit.id,
        label: unit.label,
        baseRent: unit.baseRent,
      }))
      .sort((a, b) =>
        a.label.localeCompare(b.label, undefined, { numeric: true }),
      );
  }, [batchMatched, periodUnits]);

  function requestBillingPeriodStep(direction: "next" | "prev") {
    triggerHaptic("selection");
    if (!isAdmin || startingNewMonth || confirmingPeriodChange) {
      return;
    }

    const from = activeBillingPeriod;
    const to = shiftBillingPeriod(from, direction === "next" ? 1 : -1);
    if (to === from) {
      return;
    }

    unlockAudio(audioCtxRef);
    setBillingPeriodSlideDir(direction === "next" ? 1 : -1);
    triggerHaptic("warning");
    playAppleErrorSfx(audioCtxRef, { haptic: false });
    setPeriodResetChecked(direction === "next");
    setPendingPeriodChange({ direction, from, to });
  }

  async function applyBillingPeriodLabelOnly(nextPeriod: string) {
    // Label-only step (prev / unchecked next): never touch Storage or Payments.
    const updated = unitsRef.current.map((unit) => ({
      ...unit,
      billingPeriod: nextPeriod,
      message: null,
    }));
    setUnits(updated);
    unitsRef.current = updated;
    setBillingPeriodPlaceholder(nextPeriod);
    setSharedPeriodLocal(nextPeriod);

    if (!supabase) {
      return;
    }

    await writeSharedSettings({ active_billing_period: nextPeriod });

    const ids = updated.map((unit) => unit.id);
    if (ids.length === 0) {
      return;
    }

    const error = await updateUnitRow(ids, { billing_period: nextPeriod });

    if (error) {
      announceWarning();
      window.alert(formatAlert(error.message));
    }
  }

  async function applyBillingPeriodRollover(
    nextPeriod: string,
    options?: { skipSettingsWrite?: boolean; updatedBy?: string },
  ) {
    // Start New Month / auto 10th-of-month rollover:
    // - NEVER call supabase.storage.from(...).remove(...)
    // - NEVER delete or alter historical Payments rows
    // Only clear active Units draft fields so ledger receipt photos stay intact.
    const before = unitsRef.current;
    draftBillingPeriodRef.current = nextPeriod;
    setSharedPeriodLocal(nextPeriod);
    if (!options?.skipSettingsWrite) {
      await writeSharedSettings({ active_billing_period: nextPeriod });
    }
    await clearElectricityRateEverywhere(options?.updatedBy);

    const rolled = before.map((unit) => {
      const currentNum = Number(unit.currentReading);
      const hasValidCurrent =
        unit.currentReading.trim() !== "" &&
        Number.isFinite(currentNum) &&
        currentNum > 0;

      return {
        ...unit,
        previousReading: hasValidCurrent
          ? String(currentNum)
          : unit.previousReading,
        currentReading: "",
        paymentDate: "",
        billingPeriod: nextPeriod,
        scannedBillingPeriod: null,
        paymentType: "full" as const,
        missingKwh: false,
        rentPaid: "",
        electricityPaid: "",
        amountPaid: "",
        paymentStatus:
          unit.status === "Occupied" ? ("Unpaid" as const) : unit.paymentStatus,
        paymentId: null,
        receiptUrl: null,
        message: null,
      };
    });

    setUnits(rolled);
    unitsRef.current = rolled;
    setBillingPeriodPlaceholder(nextPeriod);

    if (!supabase) {
      return;
    }

    await Promise.all(
      before.map(async (unit, index) => {
        const next = rolled[index];
        const currentNum = Number(unit.currentReading);
        const hasValidCurrent =
          unit.currentReading.trim() !== "" &&
          Number.isFinite(currentNum) &&
          currentNum > 0;

        const payload: Record<string, unknown> = {
          current_reading: null,
          payment_date: null,
          rent_paid: null,
          electricity_paid: null,
          total_paid: null,
          // Clear active draft receipt only — Payments.receipt_url is untouched.
          receipt_url: null,
          billing_period: nextPeriod,
        };
        payload.payment_method = null;
        payload.scanned_billing_period = null;
        payload.payment_type = "full";
        payload.missing_kwh = false;

        if (hasValidCurrent) {
          payload.previous_reading = currentNum;
        }

        if (next.status === "Occupied") {
          payload.payment_status = "Unpaid";
        }

        await updateUnitRow(unit.id, payload);
      }),
    );
  }

  async function confirmBillingPeriodChange() {
    if (!isAdmin) {
      return;
    }
    if (!pendingPeriodChange || confirmingPeriodChange || startingNewMonth) {
      return;
    }

    const pending = pendingPeriodChange;
    const shouldRollover =
      pending.direction === "next" && periodResetChecked;

    setConfirmingPeriodChange(true);
    setStartingNewMonth(true);
    try {
      if (shouldRollover) {
        await applyBillingPeriodRollover(pending.to);
      } else {
        await applyBillingPeriodLabelOnly(pending.to);
      }
      setPendingPeriodChange(null);
    } finally {
      setConfirmingPeriodChange(false);
      setStartingNewMonth(false);
    }
  }

  function canSubmitMarkAsPaid(item: DashboardUnit) {
    if (item.paymentStatus === "Paid") {
      return false;
    }
    if (item.paymentType !== "rent_only" && !hasValidElectricityRate) {
      return false;
    }
    if (getStaffMarkPaidBlockers(item).length > 0) {
      return false;
    }
    if (!isAdmin && !hasScannedReceipt(item)) {
      return false;
    }
    if (!isAdmin && hasPeriodError(item)) {
      return false;
    }
    return true;
  }

  function requestMarkAsPaid(item: DashboardUnit) {
    unlockAudio(audioCtxRef);

    if (item.paymentStatus === "Paid") {
      return;
    }

    if (!isAdmin && !hasScannedReceipt(item)) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(STAFF_RECEIPT_REQUIRED_HINT),
      });
      return;
    }

    if (!isAdmin && hasPeriodError(item)) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(billingPeriodMismatchMessage(item)),
      });
      return;
    }

    if (item.paymentType !== "rent_only" && !hasValidElectricityRate) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(electricityRateRequiredMessage),
      });
      return;
    }

    const blockers = getStaffMarkPaidBlockers(item);
    if (blockers.length > 0) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(staffMarkPaidHint(blockers)),
      });
      return;
    }

    if (!isAdmin) {
      triggerHaptic("medium");
      setPendingPaidUnitId(item.id);
      return;
    }

    if (hasPeriodError(item)) {
      announceWarning();
      const confirmed = window.confirm(
        `${formatAlert(billingPeriodMismatchMessage(item))}\n\nLog this payment anyway?`,
      );
      if (!confirmed) {
        return;
      }
    }

    void changePaymentStatus(item, "Paid");
  }

  async function confirmStaffMarkAsPaid() {
    if (!pendingPaidUnitId) {
      return;
    }

    const item = unitsRef.current.find((unit) => unit.id === pendingPaidUnitId);
    if (!item) {
      setPendingPaidUnitId(null);
      return;
    }

    if (!canSubmitMarkAsPaid(item)) {
      announceWarning();
      const blockers = getStaffMarkPaidBlockers(item);
      patchUnit(item.id, {
        message: formatAlert(
          !isAdmin && !hasScannedReceipt(item)
            ? STAFF_RECEIPT_REQUIRED_HINT
            : !isAdmin && hasPeriodError(item)
              ? billingPeriodMismatchMessage(item)
              : item.paymentType !== "rent_only" && !hasValidElectricityRate
                ? electricityRateRequiredMessage
                : staffMarkPaidHint(blockers),
        ),
      });
      setPendingPaidUnitId(null);
      return;
    }

    setConfirmingPaid(true);
    try {
      await changePaymentStatus(item, "Paid");
    } finally {
      setConfirmingPaid(false);
      setPendingPaidUnitId(null);
    }
  }

  /** Writes a Payments row, dropping optional columns this project's schema lacks. */
  async function runPaymentWrite(
    body: Record<string, unknown>,
    execute: (
      payload: Record<string, unknown>,
    ) => PromiseLike<{
      data: PaymentRow | null;
      error: { message: string } | null;
    }>,
  ) {
    const next = { ...body };
    if (!("updated_by" in next)) {
      next.updated_by = receivedByFromUser(user);
    }
    if (!("updated_at" in next)) {
      next.updated_at = new Date().toISOString();
    }
    for (const column of OPTIONAL_PAYMENT_COLUMNS) {
      if (!paymentsColumnsRef.current[column]) {
        delete next[column];
      }
    }

    let result = await execute(next);
    for (
      let attempt = 0;
      attempt < OPTIONAL_PAYMENT_COLUMNS.length && result.error;
      attempt += 1
    ) {
      let stripped = false;
      for (const column of OPTIONAL_PAYMENT_COLUMNS) {
        if (
          column in next &&
          isMissingColumnError(result.error.message, column)
        ) {
          paymentsColumnsRef.current[column] = false;
          delete next[column];
          stripped = true;
        }
      }
      if (!stripped) {
        break;
      }
      result = await execute(next);
    }
    return result;
  }

  async function insertPaymentRow(row: Record<string, unknown>) {
    if (!supabase) {
      return {
        data: null as PaymentRow | null,
        error: { message: "Supabase is not configured." } as {
          message: string;
        } | null,
      };
    }

    const client = supabase;
    if (row.unit_id !== undefined && row.unit_id !== null) {
      markLocalWrite(String(row.unit_id));
    }
    return runPaymentWrite(row, (payload) =>
      client.from("Payments").insert(payload).select("*").single(),
    );
  }

  async function updatePaymentRow(
    paymentId: string,
    patch: Record<string, unknown>,
  ) {
    if (!supabase) {
      return {
        data: null as PaymentRow | null,
        error: { message: "Supabase is not configured." } as {
          message: string;
        } | null,
      };
    }

    const client = supabase;
    markLocalWrite(`payment:${paymentId}`);
    return runPaymentWrite(patch, (payload) =>
      client
        .from("Payments")
        .update(payload)
        .eq("id", paymentId)
        .select("*")
        .single(),
    );
  }

  async function recordPartialPayment(item: DashboardUnit) {
    if (item.paymentStatus === "Paid") {
      return;
    }

    if (!isAdmin && !hasScannedReceipt(item)) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(STAFF_RECEIPT_REQUIRED_HINT),
      });
      return;
    }

    if (!isAdmin && hasPeriodError(item)) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(billingPeriodMismatchMessage(item)),
      });
      return;
    }

    const blockers = getStaffMarkPaidBlockers(item);
    if (blockers.length > 0) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(staffMarkPaidHint(blockers)),
      });
      return;
    }

    if (!supabase) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert("Supabase is not configured."),
      });
      return;
    }

    if (isMobile) {
      unlockAudio(audioCtxRef);
    }

    const amountPaid = Number(item.amountPaid);
    const scannedRent = Number(item.rentPaid);
    const rentPaidSnapshot =
      item.rentPaid.trim() !== "" && Number.isFinite(scannedRent)
        ? scannedRent
        : amountPaid;
    const rentDue = item.baseRent + item.balance;
    const paymentDate =
      item.paymentDate.trim() || new Date().toISOString().slice(0, 10);
    const billingPeriod = item.billingPeriod.trim() || null;

    const { data, error } = await insertPaymentRow({
      unit_id: item.id,
      base_rent: Number(item.baseRent),
      rent_paid: rentPaidSnapshot,
      electricity_fee: 0,
      electricity_rate: null,
      electricity_charge: 0,
      consumed_kwh: null,
      payment_date: paymentDate,
      billing_period: billingPeriod,
      amount_paid: amountPaid,
      total_due: Math.max(rentDue, amountPaid),
      status: "Partial",
      payment_type: "rent_only",
      payment_method: item.paymentMethod || null,
      receipt_url: item.receiptUrl,
      received_by: receivedByFromUser(user),
    });

    if (error || !data) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(error?.message ?? "Could not record the payment."),
      });
      return;
    }

    const unitPartialError = await updateUnitRow(item.id, {
      payment_status: "Partial",
    });

    if (unitPartialError) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(unitPartialError.message),
      });
      return;
    }

    const clearedDraft: Partial<DashboardUnit> = {
      paymentId: String(data.id),
      paymentStatus: "Partial",
      paymentType: "electricity_only",
      missingKwh: false,
      receiptUrl: null,
      scannedBillingPeriod: null,
      paymentDate: "",
      rentPaid: "",
      electricityPaid: "",
      amountPaid: "",
      message: null,
    };
    patchUnit(item.id, clearedDraft);
    unitsRef.current = unitsRef.current.map((unit) =>
      unit.id === item.id ? { ...unit, ...clearedDraft } : unit,
    );
    await persistUnitDraftNow(item.id);

    setAllPaymentRows((current) => [
      data,
      ...current.filter((row) => String(row.id) !== String(data.id)),
    ]);

    const labels = new Map(
      unitsRef.current.map((unit) => [unit.id, unit.label]),
    );
    const [entry] = paymentsToLedger([data], labels);
    if (entry) {
      setLedger((current) => [
        entry,
        ...current.filter((row) => row.id !== entry.id),
      ]);
    }

    if (isMobile) {
      playApplePayChime(audioCtxRef);
    }
    announceSuccess(`${item.label} Partial Payment Recorded`);
  }

  async function changePaymentStatus(item: DashboardUnit, next: PaymentStatus) {
    if (next === item.paymentStatus) {
      return;
    }

    // Staff cannot change payment status via dropdown — only Mark as Paid.
    if (!isAdmin && next !== "Paid") {
      return;
    }

    const markingPaid = next === "Paid";
    if (markingPaid && item.paymentType === "rent_only") {
      await recordPartialPayment(item);
      return;
    }
    if (markingPaid && !isAdmin && !hasScannedReceipt(item)) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(STAFF_RECEIPT_REQUIRED_HINT),
      });
      return;
    }

    if (markingPaid && !isAdmin && hasPeriodError(item)) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(billingPeriodMismatchMessage(item)),
      });
      return;
    }

    if (markingPaid && !hasValidElectricityRate) {
      announceWarning();
      patchUnit(item.id, {
        message: formatAlert(electricityRateRequiredMessage),
      });
      return;
    }

    if (markingPaid) {
      const blockers = getStaffMarkPaidBlockers(item);
      if (blockers.length > 0) {
        announceWarning();
        patchUnit(item.id, {
          message: formatAlert(staffMarkPaidHint(blockers)),
        });
        return;
      }
    }

    // Unlock audio during the user gesture so iOS/Android allow the success chime.
    // Do NOT flip local status to Paid until Supabase writes succeed.
    if (markingPaid && isMobile) {
      unlockAudio(audioCtxRef);
    }

    const bill = markingPaid
      ? meterBill(
          item.previousReading,
          item.currentReading,
          electricityRate,
          item.baseRent,
          item.balance,
        )
      : null;

    const receivedBy = markingPaid ? receivedByFromUser(user) : null;
    const consumedKwh = bill?.consumed == null ? null : Number(bill.consumed);
    const rateSnapshot =
      electricityRate !== null && Number.isFinite(Number(electricityRate))
        ? Number(electricityRate)
        : null;
    const scannedElectricity = Number(item.electricityPaid);
    const hasScannedElectricity =
      item.electricityPaid.trim() !== "" && Number.isFinite(scannedElectricity);
    const calculatedElectricity =
      consumedKwh != null && rateSnapshot != null
        ? Number((consumedKwh * rateSnapshot).toFixed(bill?.roundsToWholePeso ? 0 : 2))
        : bill?.electricityCharge == null
          ? null
          : Number(bill.electricityCharge);
    const electricityChargeSnapshot = hasScannedElectricity
      ? scannedElectricity
      : calculatedElectricity;
    const scannedRent = Number(item.rentPaid);
    const electricityOnly = item.paymentType === "electricity_only";
    const rentPaidSnapshot =
      item.rentPaid.trim() !== "" && Number.isFinite(scannedRent)
        ? scannedRent
        : electricityOnly
          ? 0
          : Number(item.baseRent);
    const totalDue = electricityOnly
      ? (electricityChargeSnapshot ?? 0) + item.balance
      : bill?.totalAmountDue == null
        ? item.baseRent + item.balance
        : Number(bill.totalAmountDue);
    const scannedTotal = Number(item.amountPaid);
    const amountPaid =
      item.amountPaid.trim() !== "" && Number.isFinite(scannedTotal)
        ? scannedTotal
        : totalDue;
    const nextBalance = Math.max(0, totalDue - amountPaid);
    const paymentDate =
      item.paymentDate.trim() || new Date().toISOString().slice(0, 10);
    const billingPeriod = item.billingPeriod.trim() || null;

    if (markingPaid) {
      if (!supabase) {
        announceWarning();
        patchUnit(item.id, {
          paymentStatus: item.paymentStatus,
          message: formatAlert("Supabase is not configured."),
        });
        return;
      }

      const { data, error } = await insertPaymentRow({
        unit_id: item.id,
        base_rent: Number(item.baseRent),
        rent_paid: rentPaidSnapshot,
        electricity_fee: electricityChargeSnapshot ?? 0,
        electricity_rate: rateSnapshot,
        electricity_charge: electricityChargeSnapshot,
        consumed_kwh: consumedKwh,
        payment_date: paymentDate,
        billing_period: billingPeriod,
        amount_paid: amountPaid,
        total_due: amountPaid,
        status: "Paid",
        payment_type: electricityOnly ? "electricity_only" : "full",
        payment_method: item.paymentMethod || null,
        receipt_url: item.receiptUrl,
        received_by: receivedBy,
      });

      if (error || !data) {
        announceWarning();
        patchUnit(item.id, {
          paymentStatus: item.paymentStatus,
          message: formatAlert(error?.message ?? "Could not save the payment."),
        });
        return;
      }

      const confirmedScanPeriod =
        item.scannedBillingPeriod?.trim() ||
        billingPeriod?.trim() ||
        item.billingPeriod.trim() ||
        null;
      const unitPaidError = await updateUnitRow(item.id, {
        scanned_billing_period: confirmedScanPeriod,
        balance: nextBalance,
        payment_status: "Paid",
        payment_date: paymentDate,
        billing_period: billingPeriod,
        rent_paid: rentPaidSnapshot,
        electricity_paid: electricityChargeSnapshot,
        total_paid: amountPaid,
        receipt_url: item.receiptUrl,
      });

      if (unitPaidError) {
        announceWarning();
        patchUnit(item.id, {
          paymentStatus: item.paymentStatus,
          message: formatAlert(unitPaidError.message),
        });
        return;
      }

      setAllPaymentRows((current) => [
        data,
        ...current.filter((row) => String(row.id) !== String(data.id)),
      ]);

      clearFreshScan(item.id);
      patchUnit(item.id, {
        paymentId: String(data.id),
        paymentStatus: "Paid",
        scannedBillingPeriod: confirmedScanPeriod,
        missingKwh: false,
        balance: nextBalance,
        paymentDate,
        billingPeriod: billingPeriod ?? item.billingPeriod,
        rentPaid: String(rentPaidSnapshot),
        electricityPaid:
          electricityChargeSnapshot == null
            ? item.electricityPaid
            : String(electricityChargeSnapshot),
        amountPaid: String(amountPaid),
        message: null,
      });

      const labels = new Map(
        unitsRef.current.map((unit) => [unit.id, unit.label]),
      );
      const [entry] = paymentsToLedger([data], labels);
      if (entry) {
        setLedger((current) => [
          entry,
          ...current.filter((row) => row.id !== entry.id),
        ]);
      }

      if (isMobile) {
        playApplePayChime(audioCtxRef);
      }
      announceSuccess(`${item.label} Marked as Paid`);
      return;
    }

    if (supabase) {
      const unitStatusError = await updateUnitRow(item.id, {
        payment_status: next,
      });

      if (unitStatusError) {
        announceWarning();
        patchUnit(item.id, {
          paymentStatus: item.paymentStatus,
          message: formatAlert(unitStatusError.message),
        });
        return;
      }
    }

    if (supabase && item.paymentId) {
      const { error } = await updatePaymentRow(item.paymentId, {
        status: next,
      });

      if (error) {
        announceWarning();
        patchUnit(item.id, {
          paymentStatus: item.paymentStatus,
          message: formatAlert(error.message),
        });
        return;
      }
    }

    patchUnit(item.id, { paymentStatus: next, message: null });
  }

  function focusUnitFromChip(unit: DashboardUnit) {
    triggerHaptic("selection");
    setActiveTier(unit.baseRent);
    setSelectedDesktopUnitId(unit.id);
    setExpandedUnitId(unit.id);

    let attempts = 0;
    const scrollWhenReady = () => {
      attempts += 1;
      const target = [
        document.getElementById(`unit-card-${unit.id}`),
        document.getElementById(`unit-row-${unit.id}`),
      ].find((element) => element && element.offsetParent !== null);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        window.setTimeout(
          () => target.scrollIntoView({ behavior: "smooth", block: "center" }),
          380,
        );
        return;
      }
      if (attempts < 14) {
        window.setTimeout(scrollWhenReady, 100);
      }
    };
    window.setTimeout(scrollWhenReady, 80);
  }

  /** Collapsed-header icons: slot 1 = primary status, slot 2 = one secondary alert. */
  function renderUnitHeaderBadges(item: DashboardUnit) {
    const flags = unitFlagsById.get(item.id);
    const periodError = flags?.periodError === true;

    let primary: ReactNode;
    if (periodError) {
      primary = (
        <HeaderIconBadge
          tone="red"
          label="Period Error — billing period on the receipt could not be verified"
        >
          <CalendarXGlyph />
        </HeaderIconBadge>
      );
    } else if (item.paymentStatus === "Partial") {
      primary = (
        <HeaderIconBadge
          tone="amber"
          label={flags?.partialLabel ?? "Partial payment"}
        >
          <PieHalfGlyph />
        </HeaderIconBadge>
      );
    } else if (item.paymentStatus === "Paid") {
      primary = (
        <HeaderIconBadge tone="emerald" label="Paid">
          <CheckGlyph />
        </HeaderIconBadge>
      );
    } else {
      primary = (
        <HeaderIconBadge tone="red" label="Unpaid">
          <ClockGlyph />
        </HeaderIconBadge>
      );
    }

    let secondary: ReactNode = null;
    if (!periodError) {
      if (flags?.missingKwh) {
        secondary = (
          <HeaderIconBadge tone="yellow" label="Missing kWh">
            <BoltOffGlyph />
          </HeaderIconBadge>
        );
      } else if (flags?.balDue) {
        secondary = (
          <HeaderIconBadge tone="amber" label="Prior balance due">
            <HistoryGlyph />
          </HeaderIconBadge>
        );
      }
    }

    return (
      <>
        {item.status === "Vacant" ? (
          <HeaderIconBadge tone="muted" label="Vacant">
            <UserSlashGlyph />
          </HeaderIconBadge>
        ) : null}
        {primary}
        {secondary}
      </>
    );
  }

  function renderUnitFlagPills(
    item: DashboardUnit,
    options?: { selected?: boolean; wrap?: boolean },
  ) {
    const flags = unitFlagsById.get(item.id);
    if (!flags || (!flags.missingKwh && !flags.balDue && !flags.periodError)) {
      return null;
    }

    const selected = options?.selected === true;
    const base =
      "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1";
    const missingTone = selected
      ? "bg-white/10 text-yellow-300 ring-white/20"
      : isNightMode
        ? "bg-yellow-950/70 text-yellow-300 ring-yellow-700"
        : "bg-yellow-100 text-yellow-800 ring-yellow-300";
    const balTone = selected
      ? "bg-white/10 text-amber-300 ring-white/20"
      : isNightMode
        ? "bg-amber-950/70 text-amber-300 ring-amber-800"
        : "bg-amber-50 text-amber-800 ring-amber-300";

    const periodTone = selected
      ? "bg-white/10 text-red-300 ring-white/20"
      : isNightMode
        ? "bg-red-950/70 text-red-300 ring-red-800"
        : "bg-red-50 text-red-700 ring-red-200";

    const pills = (
      <>
        {flags.periodError ? (
          <span className={`${base} ${periodTone}`}>
            <WarningIcon />
            Period Error
          </span>
        ) : null}
        {flags.missingKwh ? (
          <span className={`${base} ${missingTone}`}>
            <WarningIcon />
            Missing kWh
          </span>
        ) : null}
        {flags.balDue ? (
          <span className={`${base} ${balTone}`}>Bal Due</span>
        ) : null}
      </>
    );

    return options?.wrap ? (
      <span className="mt-1.5 flex flex-wrap items-center gap-1">{pills}</span>
    ) : (
      pills
    );
  }

  function focusMatchedUnit(unit: BatchMatchedUnit) {
    setActiveTier(unit.baseRent);
    setSelectedDesktopUnitId(unit.unitId);
    setExpandedUnitId(unit.unitId);
  }

  function renderUnitEditor(
    item: DashboardUnit,
    _options?: { split?: boolean },
  ) {
    const bill = meterBill(
      item.previousReading,
      item.currentReading,
      electricityRate,
      item.baseRent,
      item.balance,
    );
    const totalDueDisplay =
      bill.totalAmountDue == null
        ? item.baseRent + item.balance
        : bill.totalAmountDue;
    const moneyMismatch = ocrMoneyMismatch(item);
    const readingMismatch = ocrReadingMismatch(item);
    const billingMismatch = hasPeriodError(item);
    const saveStatus = unitSaveStatuses[item.id];
    const markPaidBlockers = getStaffMarkPaidBlockers(item);
    const scannedReceipt = hasScannedReceipt(item);
    const periodMismatch = hasPeriodError(item);
    const cannotMarkPaid = !canSubmitMarkAsPaid(item);
    const flags = unitFlagsById.get(item.id);
    const isRentOnly = item.paymentType === "rent_only";
    const needsRate = !isRentOnly;
    const flagBanners: { key: string; text: string; tone: "yellow" | "amber" }[] =
      [];
    if (flags?.missingKwh) {
      flagBanners.push({
        key: "missing-kwh",
        text: "kWh reading couldn't be extracted—check receipt photo and type it in",
        tone: "yellow",
      });
    }
    if (flags?.partialMessage) {
      flagBanners.push({
        key: "partial-due",
        text: flags.partialMessage,
        tone: "amber",
      });
    }
    if (flags?.balMessage) {
      flagBanners.push({
        key: "bal-due",
        text: flags.balMessage,
        tone: "amber",
      });
    }
    const markPaidHintKey = !hasValidElectricityRate && needsRate
      ? "electricity-rate"
      : !isAdmin && !scannedReceipt
        ? "receipt-required"
        : !isAdmin && periodMismatch
          ? "billing-mismatch-hint"
          : markPaidBlockers.length > 0
            ? `blockers:${markPaidBlockers.slice().sort().join(",")}`
            : null;
    const markPaidHint = !hasValidElectricityRate && needsRate
      ? electricityRateRequiredMessage
      : !isAdmin && !scannedReceipt
        ? STAFF_RECEIPT_REQUIRED_HINT
        : !isAdmin && periodMismatch
          ? billingPeriodMismatchMessage(item)
          : markPaidBlockers.length > 0
            ? staffMarkPaidHint(markPaidBlockers)
            : null;

    const activeAlertKeys = [
      billingMismatch ? "billing-mismatch" : null,
      moneyMismatch ? "money-mismatch" : null,
      readingMismatch ? "reading-mismatch" : null,
      ...flagBanners.map((banner) => banner.key),
      markPaidHintKey,
    ].filter((key): key is string => key != null);
    syncUnitAlertCache(item.id, activeAlertKeys);

    const readOnlyField =
      !isAdmin
        ? isNightMode
          ? " cursor-not-allowed opacity-70"
          : " cursor-not-allowed opacity-70"
        : "";

    return (
      <div className="flex flex-col gap-2.5">
        {saveStatus ? (
          <p
            className={`text-[11px] font-medium ${
              saveStatus === "saving"
                ? mutedTextClass
                : saveStatus === "saved"
                  ? isNightMode
                    ? "text-emerald-400"
                    : "text-emerald-700"
                  : isNightMode
                    ? "text-red-300"
                    : "text-rose-700"
            }`}
            aria-live="polite"
          >
            {saveStatus === "saving"
              ? "Saving…"
              : saveStatus === "saved"
                ? "Saved"
                : "Save failed"}
          </p>
        ) : null}

        {item.receiptUrl ? (
          <ReceiptThumbnail
            receiptUrl={item.receiptUrl}
            label={item.label}
            onOpen={() => setReceiptPreview(item.receiptUrl)}
          />
        ) : null}

        {flagBanners.map((banner) => (
          <p
            key={banner.key}
            role="status"
            className={`flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              banner.tone === "yellow"
                ? isNightMode
                  ? "border-yellow-700 bg-yellow-950/50 text-yellow-200"
                  : "border-yellow-300 bg-yellow-50 text-yellow-900"
                : isNightMode
                  ? "border-amber-800 bg-amber-950/50 text-amber-200"
                  : "border-amber-300 bg-amber-50 text-amber-900"
            }`}
          >
            <WarningIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">
              {formatUnitAlert(item.id, banner.key, banner.text)}
            </span>
          </p>
        ))}
        {billingMismatch ? (
          <div
            role="alert"
            className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              isNightMode
                ? "border-red-800 bg-red-950/50 text-red-200"
                : "border-rose-300 bg-rose-50 text-rose-900"
            }`}
          >
            {formatUnitAlert(
              item.id,
              "billing-mismatch",
              billingPeriodMismatchMessage(item),
            )}
          </div>
        ) : null}
        {moneyMismatch ? (
          <p
            role="status"
            className={`rounded-lg border px-2.5 py-1.5 text-xs ${
              isNightMode
                ? "border-amber-800 bg-amber-950/50 text-amber-200"
                : "border-amber-300 bg-amber-50 text-amber-900"
            }`}
          >
            {formatUnitAlert(
              item.id,
              "money-mismatch",
              `Amount mismatch: rent paid (${peso(Number(item.rentPaid))}) + electricity paid (${peso(Number(item.electricityPaid))}) does not equal total paid (${peso(Number(item.amountPaid))}). Check the receipt before marking as paid.`,
            )}
          </p>
        ) : null}
        {readingMismatch ? (
          <p
            role="status"
            className={`rounded-lg border px-2.5 py-1.5 text-xs ${
              isNightMode
                ? "border-red-800 bg-red-950/50 text-red-200"
                : "border-rose-300 bg-rose-50 text-rose-900"
            }`}
          >
            {formatUnitAlert(
              item.id,
              "reading-mismatch",
              `Reading mismatch: current kWh (${Number(item.currentReading).toLocaleString("en-PH")}) is lower than previous kWh (${Number(item.previousReading).toLocaleString("en-PH")}). Verify the handwritten meter reading.`,
            )}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
          <div className="col-span-2 min-w-0">
            <span className={`mb-1 block truncate ${compactLabelClass}`}>
              Payment Type
            </span>
            <div
              role="radiogroup"
              aria-label="Payment type"
              className={`grid grid-cols-3 gap-1 rounded-lg p-0.5 ${nestedBoxClass}`}
            >
              {PAYMENT_TYPES.map((type) => {
                const active = item.paymentType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={item.paymentStatus === "Paid"}
                    onClick={() => {
                      if (active) {
                        return;
                      }
                      triggerHaptic("selection");
                      editUnitDraftField(
                        item.id,
                        { paymentType: type },
                        { immediate: true },
                      );
                    }}
                    className={`min-w-0 truncate rounded-md px-1.5 py-1.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                      active
                        ? isNightMode
                          ? "bg-zinc-100 text-zinc-900"
                          : "bg-slate-900 text-white"
                        : isNightMode
                          ? "text-zinc-400 hover:text-zinc-200"
                          : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    {PAYMENT_TYPE_LABELS[type]}
                  </button>
                );
              })}
            </div>
          </div>
          <label className={`block min-w-0 ${compactLabelClass}`}>
            <span className="mb-1 block truncate">Previous kWh</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={item.previousReading}
              readOnly={!isAdmin}
              disabled={!isAdmin}
              onChange={(event) => {
                if (!isAdmin) {
                  return;
                }
                editUnitDraftField(item.id, {
                  previousReading: event.target.value,
                });
              }}
              onBlur={() => {
                if (!isAdmin) {
                  return;
                }
                void flushUnitDraftSave(item.id);
              }}
              placeholder="0"
              className={`${compactFieldClass}${readOnlyField}`}
            />
          </label>
          <label className={`block min-w-0 ${compactLabelClass}`}>
            <span className="mb-1 block truncate">Current kWh</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={item.currentReading}
              onChange={(event) =>
                editUnitDraftField(item.id, {
                  currentReading: event.target.value,
                })
              }
              onBlur={() => {
                void flushUnitDraftSave(item.id);
              }}
              placeholder="0"
              className={`${compactFieldClass}${
                flags?.missingKwh ? " border-yellow-500 ring-1 ring-yellow-400" : ""
              }`}
            />
          </label>

          <label className={`block min-w-0 ${compactLabelClass}`}>
            <span className="mb-1 block truncate">Rent Paid</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={item.rentPaid}
              onChange={(event) =>
                editUnitDraftField(item.id, {
                  rentPaid: event.target.value,
                })
              }
              onBlur={() => {
                void flushUnitDraftSave(item.id);
              }}
              placeholder="2500"
              className={compactFieldClass}
            />
          </label>
          <label className={`block min-w-0 ${compactLabelClass}`}>
            <span className="mb-1 block truncate">Electricity Paid</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={item.electricityPaid}
              onChange={(event) =>
                editUnitDraftField(item.id, {
                  electricityPaid: event.target.value,
                })
              }
              onBlur={() => {
                void flushUnitDraftSave(item.id);
              }}
              placeholder="126"
              className={compactFieldClass}
            />
          </label>

          <label className={`block min-w-0 ${compactLabelClass}`}>
            <span className="mb-1 block truncate">Payment Date</span>
            <input
              type="date"
              value={item.paymentDate}
              onChange={(event) =>
                editUnitDraftField(
                  item.id,
                  { paymentDate: event.target.value },
                  { immediate: true },
                )
              }
              onBlur={() => {
                void flushUnitDraftSave(item.id);
              }}
              className={compactFieldClass}
            />
          </label>
          <label className={`block min-w-0 ${compactLabelClass}`}>
            <span className="mb-1 block truncate">Payment Method</span>
            <select
              value={item.paymentMethod}
              onChange={(event) =>
                void changeMethod(item, event.target.value as PaymentMethod)
              }
              className={`${compactFieldClass} pr-7`}
              style={selectChevronStyle}
            >
              <option value="" disabled>
                Choose
              </option>
              {PAYMENT_METHODS.map((method) => (
                <option key={method} value={method}>
                  {method}
                </option>
              ))}
            </select>
          </label>

          <label className={`block min-w-0 ${compactLabelClass}`}>
            <span className="mb-1 block truncate">Total Paid</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={item.amountPaid}
              onChange={(event) =>
                editUnitDraftField(item.id, {
                  amountPaid: event.target.value,
                })
              }
              onBlur={() => {
                void flushUnitDraftSave(item.id);
              }}
              placeholder="2626"
              className={compactFieldClass}
            />
          </label>
          <div className="grid min-w-0 grid-cols-1 gap-2.5">
            <label className={`block min-w-0 ${compactLabelClass}`}>
              <span className="mb-1 block truncate">Unit Status</span>
              {isAdmin ? (
                <select
                  value={item.status}
                  onChange={(event) =>
                    void changeStatus(item, event.target.value as UnitStatus)
                  }
                  className={`${compactFieldClass} pr-7`}
              style={selectChevronStyle}
                >
                  {UNIT_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={item.status}
                  readOnly
                  disabled
                  className={`${compactFieldClass} cursor-not-allowed opacity-70`}
                />
              )}
            </label>
            {isAdmin ? (
              <label className={`block min-w-0 ${compactLabelClass}`}>
                <span className="mb-1 block truncate">Payment Status</span>
                <select
                  value={item.paymentStatus}
                  onChange={(event) => {
                    const next = event.target.value as PaymentStatus;
                    if (next === "Paid") {
                      requestMarkAsPaid(item);
                      return;
                    }
                    void changePaymentStatus(item, next);
                  }}
                  className={`${compactFieldClass} pr-7 ${statusTone(badgeStatusFor(item), isNightMode)}`}
                  style={selectChevronStyle}
                >
                  {PAYMENT_STATUSES.map((status) => (
                    <option
                      key={status}
                      value={status}
                      disabled={
                        status === "Paid" && !canSubmitMarkAsPaid(item)
                      }
                    >
                      {status}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>

          <label className={`col-span-2 block min-w-0 ${compactLabelClass}`}>
            <span className="mb-1 block truncate">Billing Period</span>
            <input
              type="text"
              value={item.billingPeriod}
              readOnly
              disabled
              title="Shared billing period — change it with the < / > controls (Admin)"
              placeholder={billingPeriodPlaceholder}
              className={`${compactFieldClass} cursor-not-allowed opacity-70`}
            />
          </label>
        </div>

        <div
          className={`grid grid-cols-3 gap-1 rounded-xl py-2 text-center ${nestedBoxClass}`}
        >
          <div>
            <p className={compactLabelClass}>Used kWh</p>
            <p className={`mt-0.5 text-sm font-semibold tabular-nums ${headingTextClass}`}>
              {bill.consumed === null
                ? "—"
                : bill.roundsToWholePeso
                  ? bill.consumed.toFixed(0)
                  : bill.consumed.toLocaleString("en-PH")}
            </p>
          </div>
          <div>
            <p className={compactLabelClass}>Electricity</p>
            <p className={`mt-0.5 text-sm font-semibold tabular-nums ${headingTextClass}`}>
              {formatMaybePeso(bill.electricityCharge, bill.roundsToWholePeso)}
            </p>
          </div>
          <div>
            <p className={compactLabelClass}>Total Due</p>
            <p className={`mt-0.5 text-sm font-bold tabular-nums ${headingTextClass}`}>
              {formatMaybePeso(totalDueDisplay, bill.roundsToWholePeso)}
            </p>
            {item.balance > 0 ? (
              <p className="mt-0.5 text-[10px] tabular-nums text-amber-600">
                +{peso(item.balance)} bal
                {isAdmin ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      void clearBalance(item);
                    }}
                    className="ml-1 underline"
                  >
                    Clear
                  </button>
                ) : null}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            transition={APPLE_SNAPPY}
            onClick={(event) => {
              event.stopPropagation();
              triggerHaptic("light");
              void openPaymentHistory(item);
            }}
            className={`${secondaryButtonClass} h-10 w-1/3 shrink-0`}
          >
            History
          </motion.button>
          <span
            className="inline-flex min-w-0 flex-1"
            onClick={(event) => {
              event.stopPropagation();
              triggerHaptic("light");
              unlockAudio(audioCtxRef);
              if (cannotMarkPaid && item.paymentStatus !== "Paid") {
                announceWarning();
                return;
              }
              requestMarkAsPaid(item);
            }}
          >
            <motion.button
              type="button"
              disabled={cannotMarkPaid}
              tabIndex={cannotMarkPaid ? -1 : undefined}
              whileTap={cannotMarkPaid ? undefined : { scale: 0.96 }}
              transition={APPLE_SNAPPY}
              className="pointer-events-none inline-flex h-10 w-full items-center justify-center rounded-lg bg-slate-900 px-3 text-sm font-medium text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {isRentOnly ? "Record Partial Payment" : "Mark as Paid"}
            </motion.button>
          </span>
        </div>

        {markPaidHint && markPaidHintKey ? (
          <p
            className={`text-xs ${
              isNightMode ? "text-amber-300" : "text-amber-700"
            }`}
          >
            {formatUnitAlert(item.id, markPaidHintKey, markPaidHint)}
          </p>
        ) : null}
        {item.message ? (
          <p
            className={`text-xs ${
              isNightMode ? "text-red-300" : "text-rose-700"
            }`}
          >
            {formatAlert(item.message)}
          </p>
        ) : null}
      </div>
    );
  }

  function parseReceiptApiError(
    payload: unknown,
    responseOk: boolean,
  ): {
    errorType: ReceiptErrorType;
    message: string;
    adminDetails: string | null;
  } | null {
    if (responseOk) {
      return null;
    }

    if (payload && typeof payload === "object") {
      const record = payload as Record<string, unknown>;
      const message =
        typeof record.message === "string"
          ? record.message
          : typeof record.error === "string"
            ? record.error
            : STAFF_SCANNER_UNAVAILABLE_MESSAGE;
      const adminDetails =
        typeof record.adminDetails === "string" && record.adminDetails.trim()
          ? record.adminDetails.trim()
          : null;
      const errorType: ReceiptErrorType =
        record.errorType === "EXTERNAL_OVERLOAD" ||
        record.errorType === "IMAGE_ERROR"
          ? record.errorType
          : /404|NOT_FOUND|400|401|403|503|429|500|overloaded|unavailable|rate.?limit|timeout|network|scanner is temporarily unavailable/i.test(
                `${message} ${adminDetails ?? ""}`,
              )
            ? "EXTERNAL_OVERLOAD"
            : "IMAGE_ERROR";
      const cleanMessage =
        errorType === "EXTERNAL_OVERLOAD"
          ? STAFF_SCANNER_UNAVAILABLE_MESSAGE
          : message;
      return { errorType, message: cleanMessage, adminDetails };
    }

    return {
      errorType: "EXTERNAL_OVERLOAD",
      message: STAFF_SCANNER_UNAVAILABLE_MESSAGE,
      adminDetails: "[API] Scanner request failed.",
    };
  }

  async function processReceiptFile(file: File): Promise<{
    matched: BatchMatchedUnit | null;
    failed: BatchFailedItem | null;
  }> {
    const image = await compressReceiptImage(file);
    let payload: unknown;
    let response: Response;

    try {
      response = await fetch("/api/extract-receipt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image, mimeType: "image/jpeg" }),
      });
      payload = await response.json();
    } catch {
      return {
        matched: null,
        failed: {
          fileName: file.name,
          reason: STAFF_SCANNER_UNAVAILABLE_MESSAGE,
          adminDetails: "[TIMEOUT] Request timed out.",
          errorType: "EXTERNAL_OVERLOAD",
          file,
        },
      };
    }

    const apiError = parseReceiptApiError(payload, response.ok);
    if (apiError) {
      return {
        matched: null,
        failed: {
          fileName: file.name,
          reason: apiError.message,
          adminDetails: apiError.adminDetails,
          errorType: apiError.errorType,
          file:
            apiError.errorType === "EXTERNAL_OVERLOAD" ? file : undefined,
        },
      };
    }

    const extraction = payload as ReceiptExtraction;

    const unitName =
      typeof extraction.unit === "string" ? extraction.unit.trim() : "";
    const matched = findUnitByReceiptName(unitsRef.current, unitName);

    if (!matched) {
      return {
        matched: null,
        failed: {
          fileName: file.name,
          unitLabel: unitName || null,
          reason: formatAlert(
            unitName
              ? `No unit matches “${unitName}”.`
              : "The receipt did not include a unit name.",
          ),
          errorType: "IMAGE_ERROR",
        },
      };
    }

    let receiptUrl: string | null = null;
    try {
      receiptUrl = await uploadReceiptImage(matched.id, image);
    } catch (error) {
      // Still populate OCR fields even if storage fails; note it in the message.
      const uploadMessage = formatAlert(
        error instanceof Error
          ? error.message
          : "Could not store the receipt image.",
      );
      const unitPatch = unitPatchFromExtraction(extraction, null);
      markFreshScan(matched.id);
      setUnits((prev) => {
        const next = prev.map((unit) =>
          unit.id === matched.id
            ? {
                ...unit,
                ...unitPatch,
                message: uploadMessage,
              }
            : unit,
        );
        unitsRef.current = next;
        return next;
      });
      // Persist OCR draft fields without the image so Staff/Admin still share values.
      await persistUnitDraftNow(matched.id);
      return {
        matched: {
          unitId: matched.id,
          label: matched.label,
          baseRent: matched.baseRent,
        },
        failed: {
          fileName: file.name,
          unitLabel: matched.label,
          reason: `Matched ${matched.label}, but the receipt image could not be saved—please retry.`,
          adminDetails: `[API] Receipt image was not stored: ${stripAlertSuffixes(uploadMessage)}`,
          errorType: "EXTERNAL_OVERLOAD",
          file,
        },
      };
    }

    // Draft only: populate editable card fields. Never auto Mark as Paid.
    // Upload + Units update happen immediately — do not wait for Mark as Paid.
    const unitPatch = unitPatchFromExtraction(extraction, receiptUrl);
    markFreshScan(matched.id);
    setUnits((prev) => {
      const next = prev.map((unit) =>
        unit.id === matched.id ? { ...unit, ...unitPatch } : unit,
      );
      unitsRef.current = next;
      return next;
    });
    await persistUnitDraftNow(matched.id);

    return {
      matched: {
        unitId: matched.id,
        label: matched.label,
        baseRent: matched.baseRent,
      },
      failed: null,
    };
  }

  async function scanGlobalReceiptBatch(
    files: File[],
    options?: { mergeResults?: boolean },
  ) {
    if (files.length === 0) {
      return;
    }

    const mergeResults = options?.mergeResults === true;
    setScanningReceipt(true);
    setReceiptNotice(null);
    setReceiptNoticeIsError(false);
    if (!mergeResults) {
      setBatchMatched([]);
      setBatchFailed([]);
    }
    setBatchProgress({ current: 0, total: files.length });

    const matchedUnits: BatchMatchedUnit[] = mergeResults
      ? [...batchMatched]
      : [];
    const failedItems: BatchFailedItem[] = mergeResults
      ? batchFailed.filter((item) => item.errorType !== "EXTERNAL_OVERLOAD")
      : [];
    const matchedIds = new Set<string>(matchedUnits.map((unit) => unit.unitId));
    // Strict sequential queue — concurrency 1 — to avoid Gemini burst/RPM spikes.
    const interImageDelayMs = 1500;

    function publishBatchProgress() {
      matchedUnits.sort((a, b) =>
        a.label.localeCompare(b.label, undefined, { numeric: true }),
      );
      setBatchMatched([...matchedUnits]);
      setBatchFailed([...failedItems]);
    }

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      setBatchProgress({ current: index + 1, total: files.length });

      try {
        const result = await processReceiptFile(file);
        if (result.matched && !matchedIds.has(result.matched.unitId)) {
          matchedIds.add(result.matched.unitId);
          matchedUnits.push(result.matched);
        }
        if (result.failed) {
          failedItems.push(result.failed);
        }
      } catch (error) {
        failedItems.push({
          fileName: file.name,
          reason: STAFF_SCANNER_UNAVAILABLE_MESSAGE,
          adminDetails:
            error instanceof Error
              ? `[API] ${error.message}`
              : "[API] Scanner request failed.",
          errorType: "EXTERNAL_OVERLOAD",
          file,
        });
      }

      // Persist partial matches/failures immediately so later overloads don't wipe progress.
      publishBatchProgress();

      if (index < files.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, interImageDelayMs));
      }
    }

    setBatchProgress(null);
    setScanningReceipt(false);

    const totalFailed = mergeResults
      ? failedItems.length +
        batchFailed.filter((item) => item.errorType === "IMAGE_ERROR").length
      : failedItems.length;
    const totalMatched = mergeResults
      ? matchedIds.size
      : matchedUnits.length;

    if (failedItems.length > 0) {
      announceWarning();
    }

    if (totalMatched === 0 && totalFailed > 0) {
      setReceiptNoticeIsError(true);
      setReceiptNotice(
        formatAlert(
          `Batch finished with ${totalFailed} issue${totalFailed === 1 ? "" : "s"} and no matched units.`,
        ),
      );
    } else if (totalMatched > 0) {
      const summary =
        totalFailed === 0
          ? `Scan Complete — ${totalMatched} Unit${totalMatched === 1 ? "" : "s"} Updated`
          : `Scan Complete — ${totalMatched} matched, ${totalFailed} need attention`;
      announceSuccess(summary);
      if (totalFailed > 0) {
        setReceiptNoticeIsError(false);
        setReceiptNotice(
          formatAlert(
            `Batch finished: ${totalMatched} matched, ${totalFailed} need attention.`,
          ),
        );
      }
      const hasScanWarning = [...matchedIds].some((unitId) => {
        const unit = unitsRef.current.find((row) => row.id === unitId);
        return (
          unit != null &&
          (isMissingKwh(unit) ||
            hasPeriodError(unit) ||
            ocrMoneyMismatch(unit) ||
            ocrReadingMismatch(unit))
        );
      });
      if (hasScanWarning) {
        announceWarning();
      }
    } else {
      setReceiptNoticeIsError(false);
      setReceiptNotice(formatAlert("Batch finished with no matched units."));
    }
  }

  async function retryServerFailedScans() {
    const serverFailed = batchFailed.filter(
      (item) => item.errorType === "EXTERNAL_OVERLOAD" && item.file,
    );
    if (serverFailed.length === 0 || scanningReceipt) {
      return;
    }

    unlockAudio(audioCtxRef);
    const files = serverFailed
      .map((item) => item.file)
      .filter((file): file is File => file instanceof File);
    setBatchFailed((current) =>
      current.filter((item) => item.errorType !== "EXTERNAL_OVERLOAD"),
    );
    await scanGlobalReceiptBatch(files, { mergeResults: true });
  }

  function unitLabelsMap() {
    return new Map(unitsRef.current.map((item) => [item.id, item.label]));
  }

  function syncSharedPaymentUpdate(row: PaymentRow) {
    const labels = unitLabelsMap();
    const [historyRecord] = mapPaymentHistory([row], labels);
    const [ledgerEntry] = paymentsToLedger([row], labels);
    const paymentId = String(row.id);

    setAllPaymentRows((current) => [
      row,
      ...current.filter((existing) => String(existing.id) !== paymentId),
    ]);

    if (historyRecord) {
      setPaymentHistory((current) => {
        if (!current.some((record) => record.id === paymentId)) {
          return current;
        }
        return sortPaymentHistory([
          historyRecord,
          ...current.filter((record) => record.id !== paymentId),
        ]);
      });
    }

    setLedger((current) => {
      const without = current.filter((entry) => entry.id !== paymentId);
      if (!ledgerEntry) {
        return without;
      }
      return sortLedgerEntries([ledgerEntry, ...without]);
    });

    setSelectedLedgerEntry((current) => {
      if (!current || current.id !== paymentId) {
        return current;
      }
      return ledgerEntry ?? null;
    });
  }

  function syncSharedPaymentDelete(paymentId: string) {
    setAllPaymentRows((current) =>
      current.filter((row) => String(row.id) !== paymentId),
    );
    setPaymentHistory((current) =>
      current.filter((record) => record.id !== paymentId),
    );
    setLedger((current) => current.filter((entry) => entry.id !== paymentId));
    setSelectedLedgerEntry((current) =>
      current?.id === paymentId ? null : current,
    );
    setPaymentEditDraft((current) =>
      current?.id === paymentId ? null : current,
    );
    setExpandedPaymentId((current) =>
      current === paymentId ? null : current,
    );
  }

  function openPaymentEditFromHistory(record: PaymentHistoryRecord) {
    if (!isAdmin) {
      return;
    }
    triggerHaptic("medium");
    setPaymentEditError(null);
    setPaymentEditDraft(historyRecordToEditDraft(record));
  }

  function openPaymentEditFromLedger(entry: LedgerEntry) {
    if (!isAdmin) {
      return;
    }
    triggerHaptic("medium");
    setPaymentEditError(null);
    setPaymentEditDraft(ledgerEntryToEditDraft(entry));
  }

  async function savePaymentEdit() {
    if (!isAdmin) {
      return;
    }
    if (!paymentEditDraft) {
      return;
    }
    if (!supabase) {
      setPaymentEditError(formatAlert("Supabase is not configured."));
      return;
    }

    const draft = paymentEditDraft;
    const baseRent = parseOptionalNumber(draft.baseRent);
    const rentPaid = parseOptionalNumber(draft.rentPaid);
    const electricityPaid = parseOptionalNumber(draft.electricityPaid);
    const consumedKwh = parseOptionalNumber(draft.consumedKwh);
    const totalDue = parseOptionalNumber(draft.totalDue);

    setSavingPaymentEdit(true);
    setPaymentEditError(null);

    const { data, error } = await updatePaymentRow(draft.id, {
      base_rent: baseRent,
      rent_paid: rentPaid,
      electricity_fee: electricityPaid ?? 0,
      electricity_charge: electricityPaid,
      consumed_kwh: consumedKwh,
      total_due: totalDue,
      amount_paid: totalDue,
      payment_method: draft.paymentMethod || null,
      status: draft.status,
      billing_period: draft.billingPeriod.trim() || null,
      payment_date: draft.paymentDate.trim() || null,
    });

    setSavingPaymentEdit(false);

    if (error) {
      announceWarning();
      setPaymentEditError(formatAlert(error.message));
      return;
    }

    if (data) {
      syncSharedPaymentUpdate(data);
    }
    setPaymentEditDraft(null);
  }

  async function deletePaymentRecord(paymentId: string, unitName: string) {
    if (!isAdmin) {
      return;
    }
    if (!supabase) {
      return;
    }

    const confirmed = window.confirm(
      `Delete this payment record for ${unitName}? This cannot be undone.`,
    );
    if (!confirmed) {
      return;
    }

    setDeletingPaymentId(paymentId);

    const { data: paymentRow, error: fetchError } = await supabase
      .from("Payments")
      .select("*")
      .eq("id", paymentId)
      .maybeSingle();

    if (fetchError) {
      setDeletingPaymentId(null);
      announceWarning();
      window.alert(formatAlert(fetchError.message));
      return;
    }

    const unitIdFromPayment =
      paymentRow?.unit_id !== undefined && paymentRow?.unit_id !== null
        ? String(paymentRow.unit_id)
        : paymentRow?.unitId !== undefined && paymentRow?.unitId !== null
          ? String(paymentRow.unitId)
          : null;
    const unitFromName = unitsRef.current.find(
      (unit) => unit.label === unitName,
    );
    const unitId = unitIdFromPayment ?? unitFromName?.id ?? null;

    const { error } = await supabase
      .from("Payments")
      .delete()
      .eq("id", paymentId);

    if (error) {
      setDeletingPaymentId(null);
      announceWarning();
      window.alert(formatAlert(error.message));
      return;
    }

    syncSharedPaymentDelete(paymentId);

    if (unitId) {
      const unit = unitsRef.current.find((row) => row.id === unitId);
      const currentPeriod = unit?.billingPeriod.trim() ?? "";

      const { data: remainingRows, error: remainingError } = await supabase
        .from("Payments")
        .select("id, billing_period, status")
        .eq("unit_id", unitId);

      if (remainingError) {
        setDeletingPaymentId(null);
        announceWarning();
        window.alert(formatAlert(remainingError.message));
        return;
      }

      const hasCurrentPeriodPayment = (remainingRows ?? []).some((row) => {
        if (asPaymentStatus(row.status) !== "Paid") {
          return false;
        }
        const period =
          typeof row.billing_period === "string"
            ? row.billing_period.trim()
            : "";
        if (currentPeriod) {
          return period === currentPeriod;
        }
        // Unit has no billing period set — treat empty-period Paid rows as current.
        return period === "";
      });

      // Historical delete + current-period Paid still exists → leave Paid.
      // No remaining Paid payment for the unit's current billing period → Unpaid.
      const shouldRevert = !hasCurrentPeriodPayment;

      if (shouldRevert) {
        const unitError = await updateUnitRow(unitId, {
          payment_status: "Unpaid",
          payment_date: null,
          rent_paid: null,
          electricity_paid: null,
          total_paid: null,
        });

        if (unitError) {
          setDeletingPaymentId(null);
          announceWarning();
          window.alert(formatAlert(unitError.message));
          return;
        }

        patchUnit(unitId, {
          paymentStatus: "Unpaid",
          paymentDate: "",
          rentPaid: "",
          electricityPaid: "",
          amountPaid: "",
          paymentId: null,
          message: null,
        });
      }
    }

    setDeletingPaymentId(null);
  }

  function openDeletePeriodFilesModal() {
    if (!isAdmin) {
      return;
    }

    unlockAudio(audioCtxRef);
    triggerHaptic("warning");
    playAppleErrorSfx(audioCtxRef, { haptic: false });

    let defaultPeriod = "";
    if (ledgerMonth) {
      const fromFilter = ledger.find(
        (entry) =>
          paymentMonthKey(entry.datePaid) === ledgerMonth &&
          entry.billingPeriod?.trim() &&
          entry.receiptUrl?.trim(),
      );
      defaultPeriod = fromFilter?.billingPeriod?.trim() ?? "";
      if (!defaultPeriod) {
        const anyInMonth = ledger.find(
          (entry) =>
            paymentMonthKey(entry.datePaid) === ledgerMonth &&
            entry.billingPeriod?.trim(),
        );
        defaultPeriod = anyInMonth?.billingPeriod?.trim() ?? "";
      }
    }

    const periodOptions = periodsWithReceiptFiles.map((row) => row.period);
    if (periodOptions.length === 0) {
      defaultPeriod = "";
    } else if (!defaultPeriod || !periodOptions.includes(defaultPeriod)) {
      defaultPeriod = periodOptions.includes(activeBillingPeriod)
        ? activeBillingPeriod
        : (periodOptions[0] ?? "");
    }

    setDeletePeriodTarget(defaultPeriod);
    setDeletePeriodPassword("");
    setDeletePeriodError(null);
    setDeletePeriodFilesOpen(true);
  }

  async function confirmDeletePeriodFiles() {
    if (!isAdmin) {
      return;
    }
    if (!supabase) {
      setDeletePeriodError(formatAlert("Supabase is not configured."));
      return;
    }

    const selectedPeriod = deletePeriodTarget.trim();
    const password = deletePeriodPassword;
    const currentUserEmail = user?.email?.trim() ?? "";

    if (!selectedPeriod) {
      setDeletePeriodError(formatAlert("Select a billing period."));
      return;
    }
    if (!password) {
      return;
    }
    if (!currentUserEmail) {
      setDeletePeriodError(formatAlert("No signed-in Admin account found."));
      return;
    }

    setDeletingPeriodFiles(true);
    setDeletePeriodError(null);

    const { error: authError } = await supabase.auth.signInWithPassword({
      email: currentUserEmail,
      password,
    });

    if (authError) {
      setDeletingPeriodFiles(false);
      playAppleErrorSfx(audioCtxRef, { haptic: false });
      triggerHaptic("error");
      setDeletePeriodError(formatAlert("Incorrect Admin password"));
      return;
    }

    try {
      const paymentTargets = ledger.filter(
        (entry) =>
          (entry.billingPeriod?.trim() ?? "") === selectedPeriod &&
          Boolean(entry.receiptUrl?.trim()),
      );
      const unitTargets =
        selectedPeriod === activeBillingPeriod.trim()
          ? unitsRef.current.filter((unit) => Boolean(unit.receiptUrl?.trim()))
          : [];

      const urlSet = new Set<string>();
      for (const entry of paymentTargets) {
        if (entry.receiptUrl?.trim()) {
          urlSet.add(entry.receiptUrl.trim());
        }
      }
      for (const unit of unitTargets) {
        if (unit.receiptUrl?.trim()) {
          urlSet.add(unit.receiptUrl.trim());
        }
      }

      const filePaths = [...urlSet]
        .map((url) => receiptUrlToStoragePath(url))
        .filter((path): path is string => Boolean(path));

      if (filePaths.length > 0) {
        const { error: storageError } = await supabase.storage
          .from(RECEIPTS_BUCKET)
          .remove(filePaths);
        if (storageError) {
          setDeletingPeriodFiles(false);
          announceWarning();
          setDeletePeriodError(formatAlert(storageError.message));
          return;
        }
      }

      const paymentIds = paymentTargets.map((entry) => entry.id);
      if (paymentIds.length > 0) {
        const { error: paymentUpdateError } = await supabase
          .from("Payments")
          .update({ receipt_url: null })
          .in("id", paymentIds);
        if (paymentUpdateError) {
          setDeletingPeriodFiles(false);
          announceWarning();
          setDeletePeriodError(formatAlert(paymentUpdateError.message));
          return;
        }
      }

      const unitIds = unitTargets.map((unit) => unit.id);
      if (unitIds.length > 0) {
        const unitUpdateError = await updateUnitRow(unitIds, {
          receipt_url: null,
        });
        if (unitUpdateError) {
          setDeletingPeriodFiles(false);
          announceWarning();
          setDeletePeriodError(formatAlert(unitUpdateError.message));
          return;
        }
      }

      if (paymentIds.length > 0) {
        const clearedIds = new Set(paymentIds);
        setLedger((current) =>
          current.map((entry) =>
            clearedIds.has(entry.id) ? { ...entry, receiptUrl: null } : entry,
          ),
        );
      }

      if (unitIds.length > 0) {
        const clearedUnitIds = new Set(unitIds);
        setUnits((current) => {
          const next = current.map((unit) =>
            clearedUnitIds.has(unit.id)
              ? {
                  ...unit,
                  receiptUrl: null,
                  scannedBillingPeriod: null,
                }
              : unit,
          );
          unitsRef.current = next;
          return next;
        });
      }

      setDeletePeriodPassword("");
      setDeletePeriodError(null);
      setDeletePeriodFilesOpen(false);
      announceSuccess(
        `Deleted ${filePaths.length} receipt file${
          filePaths.length === 1 ? "" : "s"
        } for ${selectedPeriod}.`,
      );
    } catch (error) {
      announceWarning();
      setDeletePeriodError(
        formatAlert(
          error instanceof Error ? error.message : "Failed to delete period files.",
        ),
      );
    } finally {
      setDeletingPeriodFiles(false);
    }
  }

  async function openPaymentHistory(unit: DashboardUnit) {
    triggerHaptic("medium");
    setSelectedUnitName(unit.label);
    setHistoryOpen(true);
    setReceiptPreview(null);
    setHistoryLoading(true);
    setHistoryError(null);

    if (!supabase) {
      setHistoryError(formatAlert("Supabase is not configured."));
      setHistoryLoading(false);
      return;
    }

    const unitLabels = new Map(
      unitsRef.current.map((item) => [item.id, item.label]),
    );

    async function loadPayments(
      column: "unit_name" | "unit_id",
      value: string,
      orderColumn: "payment_date" | "created_at",
    ) {
      return supabase!
        .from("Payments")
        .select("*")
        .eq(column, value)
        .order(orderColumn, { ascending: false });
    }

    let column: "unit_name" | "unit_id" = "unit_name";
    let value = unit.label;
    let { data, error } = await loadPayments(column, value, "payment_date");

    if (error && /unit_name/i.test(error.message)) {
      column = "unit_id";
      value = unit.id;
      ({ data, error } = await loadPayments(column, value, "payment_date"));
    }

    if (error && /payment_date/i.test(error.message)) {
      ({ data, error } = await loadPayments(column, value, "created_at"));
    }

    if (error) {
      announceWarning();
      setHistoryError(formatAlert(error.message));
      setPaymentHistory([]);
      setHistoryLoading(false);
      return;
    }

    setPaymentHistory(mapPaymentHistory(data ?? [], unitLabels));
    setHistoryLoading(false);
  }

  if (!authReady) {
    return (
      <div
        className={`flex items-center justify-center px-5 ${pageShellClass}`}
      >
        <p className={`text-sm ${mutedTextClass}`}>Checking session…</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div
        className={`flex items-center justify-center px-5 ${pageShellClass}`}
      >
        <form
          onSubmit={(event) => void signIn(event)}
          className={`w-full max-w-md rounded-2xl p-6 sm:p-8 ${cardShellClass}`}
        >
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium tracking-wide text-slate-500">
              Rental ledger
            </p>
            <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
            <p className="text-sm text-slate-600">
              Use your email and password to open the dashboard.
            </p>
          </div>
          <div className="mt-6 flex flex-col gap-4">
            <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
              Email
              <input
                type="email"
                autoComplete="email"
                required
                value={loginEmail}
                onChange={(event) => setLoginEmail(event.target.value)}
                className={fieldClass}
              />
            </label>
            <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
              Password
              <input
                type="password"
                autoComplete="current-password"
                required
                value={loginPassword}
                onChange={(event) => setLoginPassword(event.target.value)}
                className={fieldClass}
              />
            </label>
            {loginError ? (
              <p className={errorBannerClass}>{formatAlert(loginError)}</p>
            ) : null}
            <button
              type="submit"
              disabled={signingIn}
              className={`${primaryButtonClass} disabled:cursor-not-allowed disabled:bg-slate-400`}
            >
              {signingIn ? "Signing in…" : "Sign In"}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className={pageShellClass}>
      <header
        className={`sticky top-0 z-40 border-b backdrop-blur-xl ${hairlineBorderClass} ${
          isNightMode ? "bg-black/80" : "bg-[#F5F5F7]/80"
        } ${THEME_TRANSITION}`}
      >
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1
                className={`truncate text-base font-semibold tracking-tight sm:text-lg ${headingTextClass}`}
              >
                Rental Ledger
              </h1>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                  isAdmin
                    ? "bg-slate-900 text-white"
                    : isNightMode
                      ? "bg-zinc-800 text-zinc-200"
                      : "bg-slate-200 text-slate-700"
                }`}
              >
                {roleLabel}
              </span>
            </div>
            {user.email ? (
              <p className={`truncate text-[11px] ${mutedTextClass}`}>
                {user.email}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              transition={APPLE_SNAPPY}
              onClick={cycleThemePreference}
              aria-label={`Theme: ${themePreference}. Click to cycle Auto, Light, Dark.`}
              title={`Theme: ${themePreference}`}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full border ${hairlineBorderClass} ${
                isNightMode
                  ? "bg-[#2C2C2E] text-zinc-100"
                  : "bg-white text-slate-700"
              }`}
            >
              {themePreference === "dark" ||
              (themePreference === "auto" && isNightMode) ? (
                <svg
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="h-3.5 w-3.5"
                  aria-hidden="true"
                >
                  <path d="M17.293 13.293A8 8 0 0 1 6.707 2.707a8.001 8.001 0 1 0 10.586 10.586Z" />
                </svg>
              ) : (
                <svg
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="h-3.5 w-3.5"
                  aria-hidden="true"
                >
                  <path d="M10 2a1 1 0 0 1 1 1v1a1 1 0 1 1-2 0V3a1 1 0 0 1 1-1Zm0 12a1 1 0 0 1 1 1v1a1 1 0 1 1-2 0v-1a1 1 0 0 1 1-1Zm8-4a1 1 0 0 1-1 1h-1a1 1 0 1 1 0-2h1a1 1 0 0 1 1 1ZM4 10a1 1 0 0 1-1 1H2a1 1 0 1 1 0-2h1a1 1 0 0 1 1 1Zm11.657 5.657a1 1 0 0 1-1.414 0l-.707-.707a1 1 0 0 1 1.414-1.414l.707.707a1 1 0 0 1 0 1.414Zm-9.9-9.9a1 1 0 0 1-1.414 0l-.707-.707A1 1 0 0 1 4.05 2.636l.707.707a1 1 0 0 1 0 1.414Zm9.9-1.414a1 1 0 0 1 0 1.414l-.707.707A1 1 0 1 1 13.536 4.05l.707-.707a1 1 0 0 1 1.414 0Zm-9.9 9.9a1 1 0 0 1 0 1.414l-.707.707A1 1 0 1 1 2.636 15.95l.707-.707a1 1 0 0 1 1.414 0ZM10 6a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z" />
                </svg>
              )}
            </motion.button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              transition={APPLE_SNAPPY}
              onClick={() => void signOut()}
              disabled={signingOut}
              aria-label="Sign Out"
              title="Sign Out"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full border disabled:opacity-50 ${hairlineBorderClass} ${
                isNightMode
                  ? "bg-[#2C2C2E] text-zinc-100"
                  : "bg-white text-slate-700"
              }`}
            >
              <svg
                viewBox="0 0 20 20"
                fill="currentColor"
                className="h-3.5 w-3.5"
                aria-hidden="true"
              >
                <path
                  fillRule="evenodd"
                  d="M3 4.75A1.75 1.75 0 0 1 4.75 3h5.5a.75.75 0 0 1 0 1.5h-5.5a.25.25 0 0 0-.25.25v10.5c0 .138.112.25.25.25h5.5a.75.75 0 0 1 0 1.5h-5.5A1.75 1.75 0 0 1 3 15.25V4.75Zm10.28 1.97a.75.75 0 0 1 1.06 0l2.75 2.75a.75.75 0 0 1 0 1.06l-2.75 2.75a.75.75 0 1 1-1.06-1.06l1.47-1.47H8.75a.75.75 0 0 1 0-1.5h6.001l-1.47-1.47a.75.75 0 0 1 0-1.06Z"
                  clipRule="evenodd"
                />
              </svg>
            </motion.button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-3 pb-28 sm:px-6 sm:py-4 lg:px-8">
        <input
          ref={scanFileInputRef}
          type="file"
          accept="image/*"
          multiple
          disabled={scanningReceipt}
          className="sr-only"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(event) => {
            const selected = event.target.files
              ? Array.from(event.target.files)
              : [];
            event.target.value = "";
            if (selected.length > 0) {
              void scanGlobalReceiptBatch(selected);
            }
          }}
        />
        {electricityRateNotice ? (
          <div
            role="status"
            className={`flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between ${warningBannerClass}`}
          >
            <p className="text-sm font-medium sm:text-[0.95rem]">
              {formatUnitAlert(
                "__global__",
                `rate-notice-${electricityRateNotice.updatedAt}`,
                electricityRateNotice.rate == null
                  ? `Electricity rate cleared by ${electricityRateNotice.updatedBy} at ${formatRateNoticeTime(electricityRateNotice.updatedAt)}`
                  : `Electricity rate updated to ₱${Number(
                      electricityRateNotice.rate,
                    ).toLocaleString("en-PH", {
                      minimumFractionDigits: 0,
                      maximumFractionDigits: 4,
                    })}/kWh by ${electricityRateNotice.updatedBy} at ${formatRateNoticeTime(electricityRateNotice.updatedAt)}`,
              )}
            </p>
            <button
              type="button"
              onClick={() => {
                delete alertSuffixCacheRef.current[
                  `__global__-rate-notice-${electricityRateNotice.updatedAt}`
                ];
                dismissElectricityRateNotice();
              }}
              className="shrink-0 rounded-xl bg-amber-900 px-3 py-2 text-sm font-semibold text-white"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {autoPeriodNotice ? (
          <div
            role="status"
            className={`flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between ${infoBannerClass}`}
          >
            <p className="text-sm font-medium sm:text-[0.95rem]">
              {autoPeriodNotice}
            </p>
            <button
              type="button"
              onClick={() => setAutoPeriodNotice(null)}
              className="shrink-0 rounded-xl bg-sky-900 px-3 py-2 text-sm font-semibold text-white"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        <div className="relative overflow-x-clip">
        <AnimatePresence custom={tabDirection} mode="popLayout" initial={false}>
          {activeTab === "units" ? (
            <motion.div
              key="tab-units"
              custom={tabDirection}
              variants={tabPanelVariants}
              initial={reduceMotion ? false : "enter"}
              animate="center"
              exit={reduceMotion ? undefined : "exit"}
              className="flex flex-col gap-3"
            >
        <section
          aria-label="Global controls"
          className={`flex flex-col gap-2.5 rounded-2xl p-3 ${cardShellClass}`}
        >
          {isAdmin ? (
            <div
              aria-label="Billing period"
              className={`inline-flex h-9 w-full items-center justify-between gap-1 rounded-lg border px-0.5 ${hairlineBorderClass} ${
                isNightMode ? "bg-[#2C2C2E]" : "bg-white"
              }`}
            >
              <motion.button
                type="button"
                aria-label="Previous billing period"
                disabled={
                  startingNewMonth ||
                  confirmingPeriodChange ||
                  pendingPeriodChange !== null
                }
                whileTap={{ scale: 0.96 }}
                transition={APPLE_SNAPPY}
                onClick={() => requestBillingPeriodStep("prev")}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-50 ${
                  isNightMode
                    ? "text-zinc-100 hover:bg-zinc-800"
                    : "text-slate-800 hover:bg-slate-100"
                }`}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path
                    d="M12.5 5 7.5 10l5 5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </motion.button>
              <span
                className={`relative min-w-0 flex-1 overflow-hidden px-2 text-center text-sm font-semibold tabular-nums ${headingTextClass}`}
              >
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={activeBillingPeriod}
                    initial={{
                      opacity: 0,
                      x: billingPeriodSlideDir * 18,
                    }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{
                      opacity: 0,
                      x: billingPeriodSlideDir * -18,
                    }}
                    transition={APPLE_SNAPPY}
                    className="block truncate"
                  >
                    {activeBillingPeriod}
                  </motion.span>
                </AnimatePresence>
              </span>
              <motion.button
                type="button"
                aria-label="Next billing period"
                disabled={
                  startingNewMonth ||
                  confirmingPeriodChange ||
                  pendingPeriodChange !== null
                }
                whileTap={{ scale: 0.96 }}
                transition={APPLE_SNAPPY}
                onClick={() => requestBillingPeriodStep("next")}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-50 ${
                  isNightMode
                    ? "text-zinc-100 hover:bg-zinc-800"
                    : "text-slate-800 hover:bg-slate-100"
                }`}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path
                    d="M7.5 5 12.5 10l-5 5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </motion.button>
            </div>
          ) : (
            <div
              className={`flex h-9 items-center justify-center rounded-lg border px-3 text-sm font-semibold tabular-nums ${hairlineBorderClass} ${
                isNightMode
                  ? "bg-[#2C2C2E] text-zinc-100"
                  : "bg-white text-slate-800"
              }`}
            >
              {activeBillingPeriod}
            </div>
          )}

          <div className="flex items-center gap-2">
            <label
              className={`inline-flex h-10 w-28 shrink-0 items-center gap-1 rounded-lg border px-2 text-sm ${hairlineBorderClass} ${
                isNightMode ? "bg-[#2C2C2E]" : "bg-white"
              }`}
              title="Electricity Rate (₱ / kWh)"
            >
              <span className={`text-xs ${mutedTextClass}`}>₱</span>
              <input
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                aria-label="Electricity Rate per kWh"
                value={electricityRateInput}
                onChange={(event) => {
                  schedulePersistElectricityRate(event.target.value);
                }}
                onBlur={(event) => {
                  flushPersistElectricityRate(event.target.value);
                }}
                placeholder="0"
                className={`h-full min-w-0 flex-1 bg-transparent text-sm tabular-nums outline-none ${
                  isNightMode
                    ? "text-white placeholder-zinc-500"
                    : "text-slate-900"
                }`}
              />
              <span className={`shrink-0 text-[10px] ${mutedTextClass}`}>
                /kWh
              </span>
            </label>

            <div
              className={`relative flex h-10 min-w-0 flex-1 flex-col justify-center overflow-hidden rounded-lg border px-3 ${hairlineBorderClass} ${
                isNightMode ? "bg-[#2C2C2E]" : "bg-white"
              }`}
              aria-label={`Monthly progress: ${monthlyPeriodProgress.paidCount} of ${monthlyPeriodProgress.total} occupied units paid`}
            >
              <p
                className={`truncate text-xs font-semibold tabular-nums sm:text-sm ${headingTextClass}`}
              >
                <span className="tabular-nums">
                  {monthlyPeriodProgress.paidCount}/
                  {monthlyPeriodProgress.total}
                </span>{" "}
                Paid
                {isAdmin ? (
                  <>
                    <span className={`font-medium ${mutedTextClass}`}> · </span>
                    <span className="tabular-nums">
                      {peso(monthlyPeriodProgress.collected)}
                    </span>
                  </>
                ) : null}
              </p>
              <div
                className={`absolute inset-x-0 bottom-0 h-[2px] ${
                  isNightMode ? "bg-zinc-700" : "bg-slate-200"
                }`}
              >
                <motion.div
                  className={`h-full ${
                    isNightMode ? "bg-emerald-400" : "bg-emerald-600"
                  }`}
                  initial={false}
                  animate={{
                    width: `${Math.round(monthlyPeriodProgress.ratio * 100)}%`,
                  }}
                  transition={APPLE_FLUID}
                />
              </div>
            </div>
          </div>
        </section>

        <header className="flex flex-col gap-2.5">
          <h2
            className={`text-lg font-semibold tracking-tight ${headingTextClass}`}
          >
            Units
          </h2>
          {batchProgress ? (
            <div
              className={`rounded-xl border px-3 py-2.5 ${hairlineBorderClass} ${
                isNightMode ? "bg-[#1C1C1E]" : "bg-white"
              }`}
            >
              <div className="flex items-center justify-between gap-3 text-sm">
                <p className={`font-medium ${headingTextClass}`}>
                  Scanning {batchProgress.current}/{batchProgress.total}…
                </p>
                <p className={`tabular-nums ${mutedTextClass}`}>
                  {Math.round(
                    (batchProgress.current / batchProgress.total) * 100,
                  )}
                  %
                </p>
              </div>
              <div
                className={`mt-2 h-1.5 overflow-hidden rounded-full ${
                  isNightMode ? "bg-zinc-800" : "bg-slate-100"
                }`}
              >
                <div
                  className="h-full rounded-full bg-slate-900 transition-all duration-300"
                  style={{
                    width: `${Math.max(
                      4,
                      (batchProgress.current / batchProgress.total) * 100,
                    )}%`,
                  }}
                />
              </div>
            </div>
          ) : null}
          {receiptNotice ? (
            <p
              className={`rounded-xl px-4 py-3 text-sm ${
                receiptNoticeIsError
                  ? isNightMode
                    ? "border border-red-800 bg-red-950/70 text-red-300"
                    : "border border-rose-200 bg-rose-50 text-rose-800"
                  : isNightMode
                    ? "border border-emerald-800 bg-emerald-950/70 text-emerald-300"
                    : "border border-emerald-200 bg-emerald-50 text-emerald-800"
              }`}
            >
              {receiptNoticeIsError
                ? formatAlert(receiptNotice)
                : receiptNotice}
            </p>
          ) : null}
          {!scanningReceipt &&
          (batchMatched.length > 0 || batchFailed.length > 0) ? (
            <div
              className={`overflow-hidden rounded-xl px-4 py-3 ${
                isNightMode
                  ? "border border-white/10 bg-[#1C1C1E]"
                  : "border border-black/10 bg-white"
              } ${THEME_TRANSITION}`}
            >
              <div className="min-w-0">
                <p className={`${compactLabelClass} mb-2`}>Matched Scans</p>
                {batchMatched.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {batchMatched.map((unit) => (
                      <button
                        key={unit.unitId}
                        type="button"
                        onClick={() => focusMatchedUnit(unit)}
                        className="rounded-full bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-700"
                      >
                        {unit.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className={`text-xs ${mutedTextClass}`}>
                    No receipts matched yet.
                  </p>
                )}
              </div>

              {batchUnpaidMissing.length > 0 ? (
                <div className={`mt-3 min-w-0 border-t pt-3 ${hairlineBorderClass}`}>
                  <p className={`${compactLabelClass} mb-2`}>
                    Still Unpaid / Missing Scan
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {batchUnpaidMissing.map((unit) => (
                      <button
                        key={unit.unitId}
                        type="button"
                        onClick={() => focusMatchedUnit(unit)}
                        className={`rounded-full border px-3 py-1 text-xs font-medium ${
                          isNightMode
                            ? "border-amber-400/25 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20"
                            : "border-amber-300/60 bg-amber-50 text-amber-800 hover:bg-amber-100"
                        }`}
                      >
                        {unit.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {batchFailed.length > 0 ? (
                <div className={`mt-3 min-w-0 border-t pt-3 ${hairlineBorderClass}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p
                      className={`${compactLabelClass} ${
                        isNightMode ? "!text-rose-300" : "!text-rose-700"
                      }`}
                    >
                      Needs Attention / Failed
                    </p>
                    {batchFailed.some(
                      (item) => item.errorType === "EXTERNAL_OVERLOAD",
                    ) ? (
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.96 }}
                        transition={APPLE_SNAPPY}
                        onClick={() => {
                          triggerHaptic("light");
                          void retryServerFailedScans();
                        }}
                        disabled={scanningReceipt}
                        className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Retry Server Errors
                      </motion.button>
                    ) : null}
                  </div>
                  <ul className="mt-2 space-y-1.5 text-sm">
                    {batchFailed.map((item, index) => {
                      const isServer = item.errorType === "EXTERNAL_OVERLOAD";
                      const detailText =
                        isServer && isAdmin && item.adminDetails
                          ? item.adminDetails
                          : formatAlert(item.reason);
                      const displayName =
                        item.unitLabel?.trim() || `Receipt #${index + 1}`;
                      return (
                        <li
                          key={`${item.errorType}-${index}-${displayName}`}
                          className={`min-w-0 overflow-hidden break-words rounded-lg px-3 py-2 ${
                            isServer
                              ? isNightMode
                                ? "bg-amber-400/10 text-amber-200"
                                : "bg-amber-50 text-amber-900"
                              : isNightMode
                                ? "bg-rose-400/10 text-rose-200"
                                : "bg-rose-50 text-rose-700"
                          }`}
                        >
                          <span
                            className={`mr-2 inline-flex rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                              isServer
                                ? "bg-amber-200 text-amber-900"
                                : "bg-rose-200 text-rose-900"
                            }`}
                          >
                            {isServer ? "Server" : "Image"}
                          </span>
                          <span className="font-semibold">{displayName}</span>
                          <span className="opacity-90"> — {detailText}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </header>

        {loadError ? (
          <p className={errorBannerClass}>{formatAlert(loadError)}</p>
        ) : null}

        {needsActionUnits.length > 0 ? (
          <section
            aria-label="Needs action"
            className={`rounded-2xl px-3 py-2.5 ${cardShellClass}`}
          >
            <div className="flex items-center gap-1.5">
              <WarningIcon
                className={`h-3.5 w-3.5 shrink-0 ${
                  isNightMode ? "text-amber-300" : "text-amber-600"
                }`}
              />
              <h2
                className={`text-xs font-semibold uppercase tracking-wide ${
                  isNightMode ? "text-amber-300" : "text-amber-700"
                }`}
              >
                Needs Action
              </h2>
              <span className={`text-xs tabular-nums ${mutedTextClass}`}>
                {needsActionUnits.length}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {needsActionUnits.map((unit) => (
                <motion.button
                  key={unit.id}
                  type="button"
                  whileTap={{ scale: 0.94 }}
                  transition={APPLE_SNAPPY}
                  onClick={() => focusUnitFromChip(unit)}
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${
                    isNightMode
                      ? "bg-amber-950/60 text-amber-200 ring-amber-800"
                      : "bg-amber-50 text-amber-900 ring-amber-200"
                  }`}
                >
                  <span className="tabular-nums">{unit.label}</span>
                  {" · "}
                  {(unitFlagsById.get(unit.id)?.reasons ?? []).join(", ")}
                </motion.button>
              ))}
            </div>
          </section>
        ) : null}

        <LayoutGroup id="rent-tiers">
          <div
            role="tablist"
            aria-label="Rent tiers"
            className={`grid w-full grid-cols-3 gap-1 rounded-xl p-1 ${cardShellClass}`}
          >
            {RENT_TIERS.map((tier) => {
              const count = units.filter(
                (item) => item.baseRent === tier,
              ).length;
              const selected = activeTier === tier;
              return (
                <motion.button
                  key={tier}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  whileTap={{ scale: 0.96 }}
                  transition={APPLE_SNAPPY}
                  onClick={() => {
                    triggerHaptic("selection");
                    setActiveTier(tier);
                  }}
                  className="relative overflow-hidden rounded-lg px-2 py-2 text-center"
                >
                  {selected ? (
                    <motion.span
                      layoutId="activeRentTierPill"
                      className="absolute inset-0 rounded-lg bg-slate-900"
                      transition={APPLE_SNAPPY}
                    />
                  ) : null}
                  <span
                    className={`relative z-10 block text-sm font-bold tabular-nums ${
                      selected
                        ? "text-white"
                        : isNightMode
                          ? "text-zinc-100"
                          : "text-slate-800"
                    }`}
                  >
                    {peso(tier)}
                  </span>
                  <span
                    className={`relative z-10 mt-0.5 block text-[11px] tabular-nums ${
                      selected
                        ? "text-white/70"
                        : mutedTextClass
                    }`}
                  >
                    {count}
                  </span>
                </motion.button>
              );
            })}
          </div>
        </LayoutGroup>

        {loading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,0.35fr)_minmax(0,0.65fr)]">
            <div
              className={`h-64 animate-pulse rounded-2xl ${cardShellClass}`}
            />
            <div
              className={`hidden h-64 animate-pulse rounded-2xl md:block ${cardShellClass}`}
            />
          </div>
        ) : visibleUnits.length === 0 ? (
          <p
            className={`rounded-2xl px-6 py-16 text-center ${mutedTextClass} ${cardShellClass}`}
          >
            No units at {peso(activeTier)}.
          </p>
        ) : (
          <>
            <section className="grid grid-cols-1 gap-4 md:hidden">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={activeTier}
                  initial={
                    reduceMotion ? false : { opacity: 0, y: 6 }
                  }
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduceMotion ? undefined : { opacity: 0, y: -4 }}
                  transition={APPLE_FLUID}
                  className="grid grid-cols-1 gap-2.5"
                >
                  <LayoutGroup id="unit-cards">
                    {visibleUnits.map((item) => {
                      const expanded = expandedUnitId === item.id;
                      return (
                        <motion.article
                          key={item.id}
                          id={`unit-card-${item.id}`}
                          layout="position"
                          transition={APPLE_FLUID}
                          whileTap={{ scale: 0.98 }}
                          className={`overflow-hidden rounded-2xl ${cardShellClass}`}
                        >
                          <motion.button
                            type="button"
                            aria-expanded={expanded}
                            whileTap={{ scale: 0.98 }}
                            transition={APPLE_SNAPPY}
                            onClick={() => {
                              triggerHaptic("light");
                              setExpandedUnitId((current) =>
                                current === item.id ? null : item.id,
                              );
                            }}
                            className="flex w-full items-center gap-3 px-4 py-3 text-left"
                          >
                            <h2 className="min-w-0 truncate text-base font-semibold tabular-nums">
                              {item.label}
                            </h2>
                            <div className="ml-auto flex shrink-0 items-center gap-1.5">
                              {unitSaveStatuses[item.id] ? (
                                <span
                                  role="status"
                                  aria-label={
                                    unitSaveStatuses[item.id] === "saving"
                                      ? "Saving"
                                      : unitSaveStatuses[item.id] === "saved"
                                        ? "Saved"
                                        : "Save failed"
                                  }
                                  title={
                                    unitSaveStatuses[item.id] === "saving"
                                      ? "Saving…"
                                      : unitSaveStatuses[item.id] === "saved"
                                        ? "Saved"
                                        : "Save failed"
                                  }
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    unitSaveStatuses[item.id] === "saving"
                                      ? "animate-pulse bg-zinc-400"
                                      : unitSaveStatuses[item.id] === "saved"
                                        ? "bg-emerald-500"
                                        : "bg-red-500"
                                  }`}
                                />
                              ) : null}
                              {renderUnitHeaderBadges(item)}
                              <motion.svg
                                viewBox="0 0 20 20"
                                fill="currentColor"
                                aria-hidden="true"
                                animate={{ rotate: expanded ? 180 : 0 }}
                                transition={APPLE_SNAPPY}
                                className="h-5 w-5 shrink-0 text-slate-500"
                              >
                                <path
                                  fillRule="evenodd"
                                  d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z"
                                  clipRule="evenodd"
                                />
                              </motion.svg>
                            </div>
                          </motion.button>
                          <AnimatePresence initial={false}>
                            {expanded ? (
                              <motion.div
                                key={`${item.id}-body`}
                                initial={
                                  reduceMotion
                                    ? false
                                    : {
                                        height: 0,
                                        opacity: 0,
                                        y: -4,
                                      }
                                }
                                animate={{
                                  height: "auto",
                                  opacity: 1,
                                  y: 0,
                                  transition: APPLE_FLUID,
                                }}
                                exit={
                                  reduceMotion
                                    ? undefined
                                    : {
                                        height: 0,
                                        opacity: 0,
                                        y: -4,
                                        transition: {
                                          ...APPLE_FLUID,
                                          stiffness: 340,
                                        },
                                      }
                                }
                                className="overflow-hidden origin-top"
                              >
                                <div
                                  className={`border-t px-4 py-3 ${hairlineBorderClass}`}
                                >
                                  {renderUnitEditor(item)}
                                </div>
                              </motion.div>
                            ) : null}
                          </AnimatePresence>
                        </motion.article>
                      );
                    })}
                  </LayoutGroup>
                </motion.div>
              </AnimatePresence>
            </section>

            <section className="hidden md:grid md:grid-cols-[minmax(0,0.35fr)_minmax(0,0.65fr)] md:items-start md:gap-4">
              <div
                className={`max-h-[calc(100vh-8rem)] space-y-2 overflow-y-auto rounded-2xl p-2 ${cardShellClass}`}
              >
                {visibleUnits.map((item) => {
                  const selected = item.id === selectedDesktopUnitId;
                  return (
                    <motion.button
                      key={item.id}
                      id={`unit-row-${item.id}`}
                      type="button"
                      layout="position"
                      transition={APPLE_FLUID}
                      whileTap={{ scale: 0.96 }}
                      onClick={() => {
                        triggerHaptic("selection");
                        setSelectedDesktopUnitId(item.id);
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-3 text-left ${
                        selected
                          ? "bg-slate-900 text-white ring-2 ring-slate-900"
                          : isNightMode
                            ? "bg-[#2C2C2E] text-zinc-100 ring-1 ring-transparent hover:bg-zinc-800"
                            : "bg-slate-50 text-slate-900 ring-1 ring-transparent hover:bg-slate-100"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-base font-semibold">
                          {item.label}
                        </span>
                        <span
                          className={`mt-1 block text-xs ${
                            selected ? "text-slate-300" : "text-slate-500"
                          }`}
                        >
                          {item.status}
                        </span>
                        {renderUnitFlagPills(item, { selected, wrap: true })}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${
                          selected
                            ? "bg-white/10 text-white ring-white/20"
                            : statusTone(badgeStatusFor(item), isNightMode)
                        }`}
                      >
                        {badgeLabelFor(item) ?? item.paymentStatus}
                      </span>
                    </motion.button>
                  );
                })}
              </div>

              <div className={`sticky top-4 rounded-2xl p-5 ${cardShellClass}`}>
                {selectedDesktopUnit ? (
                  <>
                    <div
                      className={`mb-5 flex flex-wrap items-center gap-2 border-b pb-4 ${
                        isNightMode ? "border-zinc-800" : "border-slate-100"
                      }`}
                    >
                      <h2
                        className={`text-xl font-semibold tracking-tight ${headingTextClass}`}
                      >
                        {selectedDesktopUnit.label}
                      </h2>
                      <PaymentStatusBadge
                        status={badgeStatusFor(selectedDesktopUnit)}
                        label={badgeLabelFor(selectedDesktopUnit)}
                        isMobile={false}
                        className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${statusTone(badgeStatusFor(selectedDesktopUnit), isNightMode)}`}
                      />
                      {renderUnitFlagPills(selectedDesktopUnit)}
                      <span className={occupancyTone(isNightMode)}>
                        {selectedDesktopUnit.status}
                      </span>
                    </div>
                    {renderUnitEditor(selectedDesktopUnit, { split: true })}
                  </>
                ) : (
                  <p className="text-sm text-slate-500">
                    Select a unit to edit payment details.
                  </p>
                )}
              </div>
            </section>
          </>
        )}
            </motion.div>
          ) : activeTab === "expenses" ? (
            <motion.div
              key="tab-expenses"
              custom={tabDirection}
              variants={tabPanelVariants}
              initial={reduceMotion ? false : "enter"}
              animate="center"
              exit={reduceMotion ? undefined : "exit"}
              className="flex flex-col gap-3"
            >
        <section className={`rounded-2xl p-5 sm:p-6 ${cardShellClass}`}>
          <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2
                className={`text-xl font-semibold tracking-tight ${headingTextClass}`}
              >
                Business Expenses
              </h2>
              <p
                className={`mt-1 text-sm ${
                  isNightMode ? "text-zinc-300" : "text-slate-600"
                }`}
              >
                Record costs outside monthly rent.
              </p>
            </div>
            <p
              className={`text-sm font-medium ${
                isNightMode ? "text-zinc-300" : "text-slate-600"
              }`}
            >
              {expenses.length} {expenses.length === 1 ? "expense" : "expenses"}
              {expenses.length > 0
                ? ` · ${peso(expenses.reduce((sum, expense) => sum + expense.amount, 0))}`
                : ""}
            </p>
          </div>

          <form
            onSubmit={(event) => void addExpense(event)}
            className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_9rem_auto] md:items-end"
          >
            <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
              Description
              <input
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Repairs, supplies, utilities"
                className={fieldClass}
              />
            </label>
            <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
              Amount
              <input
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="0.00"
                className={fieldClass}
              />
            </label>
            <button
              type="submit"
              disabled={savingExpense}
              className={`${primaryButtonClass} disabled:cursor-not-allowed disabled:bg-slate-400`}
            >
              {savingExpense ? "Adding…" : "Add Expense"}
            </button>
          </form>

          {expensesError ? (
            <p
              className={`mt-3 text-sm ${
                isNightMode ? "text-red-300" : "text-rose-700"
              }`}
            >
              {formatAlert(expensesError)}
            </p>
          ) : null}

          {expensesLoading ? (
            <div
              className={`mt-5 h-24 animate-pulse rounded-xl ${
                isNightMode ? "bg-zinc-800" : "bg-slate-100"
              }`}
            />
          ) : expenses.length === 0 ? (
            <p
              className={`mt-5 rounded-xl px-4 py-6 text-sm ${
                isNightMode
                  ? "bg-[#2C2C2E] text-zinc-300"
                  : "bg-slate-50 text-slate-600"
              }`}
            >
              No expenses yet.
            </p>
          ) : (
            <ul
              className={`mt-5 divide-y ${
                isNightMode ? "divide-zinc-800" : "divide-slate-100"
              }`}
            >
              {expenses.map((expense) => (
                <li
                  key={expense.id}
                  className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p
                      className={
                        isNightMode
                          ? "font-medium text-white"
                          : "font-medium text-slate-900"
                      }
                    >
                      {expense.description}
                    </p>
                    <p
                      className={`text-sm ${
                        isNightMode ? "text-zinc-300" : "text-slate-600"
                      }`}
                    >
                      {formatExpenseDate(expense.expenseDate)}
                    </p>
                  </div>
                  <p
                    className={
                      isNightMode
                        ? "text-sm font-medium text-white"
                        : "text-sm font-medium text-slate-900"
                    }
                  >
                    {peso(expense.amount)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
            </motion.div>
          ) : (
            <motion.div
              key="tab-ledger"
              custom={tabDirection}
              variants={tabPanelVariants}
              initial={reduceMotion ? false : "enter"}
              animate="center"
              exit={reduceMotion ? undefined : "exit"}
              className="flex flex-col gap-3"
            >
        <section className={`rounded-2xl p-4 sm:p-6 ${cardShellClass}`}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2
                className={`text-xl font-semibold tracking-tight ${
                  isNightMode ? "text-white" : "text-slate-900"
                }`}
              >
                Payment Ledger
              </h2>
              <p
                className={`mt-1 text-sm ${
                  isNightMode ? "text-zinc-400" : "text-slate-500"
                }`}
              >
                All payments are listed below. Use search or month to narrow the
                list.
              </p>
            </div>
            {isAdmin ? (
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={APPLE_SNAPPY}
                onClick={openDeletePeriodFilesModal}
                className={`${dangerButtonClass} shrink-0 text-xs sm:mt-0.5`}
              >
                Delete Period Files
              </motion.button>
            ) : null}
          </div>

          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end">
            <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
              Search
              <input
                type="search"
                value={ledgerSearch}
                onChange={(event) => setLedgerSearch(event.target.value)}
                placeholder="Unit name or received by"
                className={fieldClass}
              />
            </label>
            <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
              Month
              <select
                value={ledgerMonth}
                onChange={(event) => setLedgerMonth(event.target.value)}
                className={fieldClass}
              >
                <option value="">All Months</option>
                {ledgerMonthOptions.map((monthKey) => (
                  <option key={monthKey} value={monthKey}>
                    {formatMonthOption(monthKey)}
                  </option>
                ))}
              </select>
            </label>
            {ledgerFilterActive ? (
              <button
                type="button"
                onClick={() => {
                  setLedgerSearch("");
                  setLedgerMonth("");
                  setSelectedLedgerEntry(null);
                  setExpandedPaymentId(null);
                }}
                className={primaryButtonClass}
              >
                Clear
              </button>
            ) : (
              <div className="hidden sm:block" aria-hidden="true" />
            )}
          </div>

          {ledger.length === 0 ? (
            <p
              className={`mt-5 rounded-xl px-4 py-6 text-sm ${
                isNightMode
                  ? "bg-[#2C2C2E] text-zinc-400"
                  : "bg-slate-50 text-slate-500"
              }`}
            >
              No payments recorded yet.
            </p>
          ) : filteredLedger.length === 0 ? (
            <p
              className={`mt-5 rounded-xl px-4 py-6 text-sm ${
                isNightMode
                  ? "bg-[#2C2C2E] text-zinc-400"
                  : "bg-slate-50 text-slate-500"
              }`}
            >
              No matching payments.
            </p>
          ) : (
            <div
              className={`mt-5 max-h-80 overflow-y-auto rounded-xl border ${
                isNightMode ? "border-zinc-800" : "border-slate-100"
              }`}
            >
              <LayoutGroup id="payment-ledger">
              <ul
                className={`divide-y ${
                  isNightMode ? "divide-zinc-800" : "divide-slate-100"
                }`}
              >
                {filteredLedger.map((entry) => {
                  const expanded = expandedPaymentId === entry.id;
                  const ledgerLabelClass = isNightMode
                    ? "text-zinc-400"
                    : "text-slate-500";
                  const ledgerValueClass = isNightMode
                    ? "font-medium text-white"
                    : "font-medium text-slate-900";
                  const expandedDetails = (
                    <div
                      className={`space-y-3 border-t px-4 pb-3 pt-3 ${
                        isNightMode ? "border-zinc-800" : "border-slate-100"
                      }`}
                    >
                      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                        <div>
                          <dt className={ledgerLabelClass}>Date paid</dt>
                          <dd className={ledgerValueClass}>
                            {formatExpenseDate(entry.datePaid)}
                          </dd>
                        </div>
                        <div>
                          <dt className={ledgerLabelClass}>Billing period</dt>
                          <dd className={ledgerValueClass}>
                            {entry.billingPeriod ?? "—"}
                          </dd>
                        </div>
                        <div>
                          <dt className={ledgerLabelClass}>Rent paid</dt>
                          <dd className={ledgerValueClass}>
                            {formatMaybePeso(
                              entry.rentPaid ?? entry.baseRent,
                              entry.wholeNumber,
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className={ledgerLabelClass}>Electricity paid</dt>
                          <dd className={ledgerValueClass}>
                            {formatMaybePeso(
                              entry.electricityCharge,
                              entry.wholeNumber,
                            )}
                          </dd>
                        </div>
                        <div className="sm:col-span-2">
                          <dt className={ledgerLabelClass}>Consumed kWh</dt>
                          <dd className={ledgerValueClass}>
                            {formatConsumedKwhLine(
                              entry.consumedKwh,
                              entry.electricityRate,
                              entry.electricityCharge,
                              entry.wholeNumber,
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className={ledgerLabelClass}>Total amount paid</dt>
                          <dd className={ledgerValueClass}>
                            {formatMaybePeso(
                              entry.amountPaid ?? entry.totalPaid,
                              entry.wholeNumber,
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className={ledgerLabelClass}>Payment method</dt>
                          <dd className={ledgerValueClass}>
                            {entry.paymentMethod}
                          </dd>
                        </div>
                        <div>
                          <dt className={ledgerLabelClass}>Received by</dt>
                          <dd className={ledgerValueClass}>
                            {entry.receivedBy}
                          </dd>
                        </div>
                      </dl>
                      {entry.receiptUrl ? (
                        <ReceiptThumbnail
                          receiptUrl={entry.receiptUrl}
                          label={entry.unitName}
                          className="max-w-xs"
                          onOpen={() => setReceiptPreview(entry.receiptUrl)}
                        />
                      ) : (
                        <p
                          className={`text-sm ${
                            isNightMode ? "text-zinc-400" : "text-slate-400"
                          }`}
                        >
                          No receipt
                        </p>
                      )}
                      {isAdmin ? (
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className={secondaryButtonClass}
                            onClick={(event) => {
                              event.stopPropagation();
                              openPaymentEditFromLedger(entry);
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className={dangerButtonClass}
                            disabled={deletingPaymentId === entry.id}
                            onClick={(event) => {
                              event.stopPropagation();
                              void deletePaymentRecord(
                                entry.id,
                                entry.unitName,
                              );
                            }}
                          >
                            {deletingPaymentId === entry.id
                              ? "Deleting…"
                              : "Delete"}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );

                  return (
                    <motion.li
                      key={entry.id}
                      layout="position"
                      transition={APPLE_FLUID}
                      className={
                        isNightMode
                          ? "hover:bg-zinc-800/60"
                          : "hover:bg-slate-50"
                      }
                    >
                      <motion.button
                        type="button"
                        aria-expanded={expanded}
                        whileTap={{ scale: 0.96 }}
                        transition={APPLE_SNAPPY}
                        onClick={() => {
                          triggerHaptic("light");
                          setExpandedPaymentId((current) =>
                            current === entry.id ? null : entry.id,
                          );
                        }}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                      >
                        <div className="min-w-0">
                          <p
                            className={`truncate font-semibold ${
                              isNightMode ? "text-white" : "text-slate-900"
                            }`}
                          >
                            {entry.unitName}
                          </p>
                          <p
                            className={`mt-0.5 truncate text-sm ${
                              isNightMode ? "text-zinc-400" : "text-slate-500"
                            }`}
                          >
                            {entry.billingPeriod?.trim() || "—"}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <p
                            className={`font-semibold ${
                              isNightMode ? "text-white" : "text-slate-900"
                            }`}
                          >
                            {formatMaybePeso(
                              entry.totalPaid,
                              entry.wholeNumber,
                            )}
                          </p>
                          <motion.svg
                            aria-hidden="true"
                            viewBox="0 0 20 20"
                            animate={{ rotate: expanded ? 180 : 0 }}
                            transition={APPLE_SNAPPY}
                            className={`h-4 w-4 ${
                              isNightMode ? "text-white" : "text-slate-900"
                            }`}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                          >
                            <path
                              d="M5 7.5 10 12.5 15 7.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </motion.svg>
                        </div>
                      </motion.button>
                      <AnimatePresence initial={false}>
                        {expanded ? (
                          <motion.div
                            key={`${entry.id}-details`}
                            initial={
                              reduceMotion
                                ? false
                                : { height: 0, opacity: 0, y: -4 }
                            }
                            animate={{
                              height: "auto",
                              opacity: 1,
                              y: 0,
                              transition: APPLE_FLUID,
                            }}
                            exit={
                              reduceMotion
                                ? undefined
                                : {
                                    height: 0,
                                    opacity: 0,
                                    y: -4,
                                    transition: {
                                      ...APPLE_FLUID,
                                      stiffness: 340,
                                    },
                                  }
                            }
                            className="overflow-hidden"
                          >
                            {expandedDetails}
                          </motion.div>
                        ) : null}
                      </AnimatePresence>
                    </motion.li>
                  );
                })}
              </ul>
              </LayoutGroup>
            </div>
          )}
        </section>
            </motion.div>
          )}
        </AnimatePresence>
        </div>

      </main>

      <nav
        aria-label="Primary"
        className="pointer-events-none fixed bottom-5 left-1/2 z-40 flex w-full max-w-6xl -translate-x-1/2 items-center justify-center gap-3 px-4"
      >
        <motion.div
          ref={attachDockNode}
          role="tablist"
          aria-label="Dashboard tabs"
          onPointerDown={handleDockPointerDown}
          onPointerMove={handleDockPointerMove}
          onPointerUp={endDockPointer}
          onPointerCancel={endDockPointer}
          style={{
            scaleX: dockStretchX,
            scaleY: dockStretchY,
            x: dockShiftX,
            originX: dockOriginX,
          }}
          className={`pointer-events-auto relative grid w-[min(19rem,calc(100vw-7.5rem))] touch-none select-none ${
            dockTabs.length === 2 ? "grid-cols-2" : "grid-cols-3"
          } rounded-full p-1.5 ${
            isNightMode
              ? "border border-white/15 bg-zinc-900/35 shadow-[0_16px_40px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.35)] backdrop-blur-2xl backdrop-saturate-150"
              : "border border-white/30 bg-white/35 shadow-[0_12px_32px_rgba(0,0,0,0.12),inset_0_1px_0_rgba(255,255,255,0.35)] backdrop-blur-2xl backdrop-saturate-150"
          }`}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-full"
          >
            <motion.div
              initial={false}
              animate={{ scale: isDraggingDock ? 1.06 : 1 }}
              transition={DOCK_LENS_SPRING}
              style={{
                x: clampedLensX,
                width: `calc((100% - ${DOCK_PADDING_PX * 2}px) / ${dockTabs.length})`,
              }}
              className="absolute bottom-1.5 left-1.5 top-1.5"
            >
              <motion.div
                style={{
                  scaleX: lensVelocityStretchX,
                  scaleY: lensVelocityStretchY,
                }}
                className={`relative h-full w-full overflow-hidden rounded-full border backdrop-blur-md ${
                  isNightMode
                    ? "border-white/40 bg-white/25 shadow-[0_8px_24px_rgba(0,0,0,0.35),inset_0_1px_2px_rgba(255,255,255,0.45)]"
                    : "border-white bg-white/90 shadow-[0_8px_24px_rgba(0,0,0,0.14),inset_0_1px_2px_rgba(255,255,255,1)]"
                }`}
              >
                <motion.span
                  initial={false}
                  animate={{ opacity: isDraggingDock ? 1 : 0 }}
                  transition={DOCK_LENS_SPRING}
                  className={`absolute inset-0 rounded-full border-2 ${
                    isNightMode
                      ? "border-white/80 shadow-[inset_0_0_12px_rgba(255,255,255,0.35),0_0_14px_rgba(255,255,255,0.3)]"
                      : "border-white shadow-[inset_0_0_10px_rgba(255,255,255,1),0_0_12px_rgba(255,255,255,0.9)]"
                  }`}
                />
                <motion.span
                  initial={false}
                  animate={{ opacity: isDraggingDock ? 1 : 0 }}
                  transition={DOCK_LENS_SPRING}
                  className={`absolute inset-0 rounded-full ${
                    isNightMode
                      ? "bg-[radial-gradient(ellipse_at_50%_15%,rgba(255,255,255,0.45),rgba(255,255,255,0)_65%)]"
                      : "bg-[radial-gradient(ellipse_at_50%_15%,rgba(255,255,255,1),rgba(255,255,255,0)_65%)]"
                  }`}
                />
              </motion.div>
            </motion.div>
          </div>
          {dockTabs.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={(event) => {
                  // Pointer taps are handled by the dock; this covers keyboard activation.
                  if (event.detail !== 0) {
                    return;
                  }
                  triggerHaptic("selection");
                  selectDashboardTab(tab.id);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className={`relative z-10 flex min-w-0 flex-col items-center justify-center rounded-full py-1.5 ${
                  selected
                    ? isNightMode
                      ? "text-white"
                      : "text-slate-900"
                    : mutedTextClass
                }`}
                aria-current={selected ? "page" : undefined}
              >
                <span className="relative z-10 flex flex-col items-center gap-0.5">
                  <motion.div
                    animate={{
                      scale: selected ? 1.14 : 1,
                      y: selected ? -1.5 : 0,
                    }}
                    transition={DOCK_LENS_SPRING}
                  >
                    {tab.id === "units" ? (
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        className="h-5 w-5"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-9.5Z"
                        />
                      </svg>
                    ) : tab.id === "ledger" ? (
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        className="h-5 w-5"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M7 4h10a2 2 0 0 1 2 2v14l-3-2-3 2-3-2-3 2V6a2 2 0 0 1 2-2Z"
                        />
                        <path
                          strokeLinecap="round"
                          d="M9 9h6M9 13h6"
                        />
                      </svg>
                    ) : (
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        className="h-5 w-5"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M6 7h12v13H6V7Z"
                        />
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M9 7V5a3 3 0 0 1 6 0v2M9 12h6M9 16h4"
                        />
                      </svg>
                    )}
                  </motion.div>
                  <motion.span
                    animate={{
                      scale: selected ? 1.14 : 1,
                      y: selected ? -1.5 : 0,
                    }}
                    transition={DOCK_LENS_SPRING}
                    className="text-[10px] font-medium leading-none"
                  >
                    {tab.label}
                  </motion.span>
                </span>
              </button>
            );
          })}
        </motion.div>

        <div className="relative shrink-0">
          {scanningReceipt ? (
            <motion.span
              aria-hidden="true"
              className={`pointer-events-none absolute -inset-1 rounded-full ${
                isNightMode
                  ? "bg-emerald-400/25"
                  : "bg-emerald-500/20"
              }`}
              animate={{
                opacity: [0.35, 0.75, 0.35],
                scale: [1, 1.08, 1],
              }}
              transition={{
                duration: 1.4,
                ease: "easeInOut",
                repeat: Number.POSITIVE_INFINITY,
              }}
            />
          ) : null}
          <motion.button
            type="button"
            whileTap={{ scale: 0.86, rotate: -8 }}
            transition={APPLE_SNAPPY}
            disabled={scanningReceipt}
            aria-label={
              scanningReceipt ? "Scanning receipts…" : "Scan Receipts"
            }
            onClick={() => {
              unlockAudio(audioCtxRef);
              triggerHaptic("medium");
              selectDashboardTab("units");
              window.scrollTo({ top: 0, behavior: "smooth" });
              window.requestAnimationFrame(() => {
                scanFileInputRef.current?.click();
              });
            }}
            className={`pointer-events-auto relative z-10 flex h-14 w-14 items-center justify-center rounded-full disabled:opacity-60 ${
              isNightMode
                ? "border border-white/20 bg-[#1C1C1E]/60 shadow-[0_16px_40px_rgba(0,0,0,0.6),inset_0_1px_1px_rgba(255,255,255,0.2)] backdrop-blur-2xl backdrop-saturate-150"
                : "border border-white/80 bg-white/60 shadow-[0_12px_32px_rgba(0,0,0,0.12),inset_0_1px_1px_rgba(255,255,255,0.95)] backdrop-blur-2xl backdrop-saturate-150"
            }`}
          >
            {scanningReceipt ? (
              <motion.svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className={`h-6 w-6 ${headingTextClass}`}
                animate={{ rotate: 360 }}
                transition={{
                  duration: 0.9,
                  ease: "linear",
                  repeat: Number.POSITIVE_INFINITY,
                }}
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  d="M12 3a9 9 0 1 1-9 9"
                />
              </motion.svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                className={`h-6 w-6 ${headingTextClass}`}
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"
                />
                <rect x="8" y="8" width="8" height="8" rx="1.5" />
              </svg>
            )}
          </motion.button>
        </div>
      </nav>

      <AnimatePresence>
        {selectedLedgerEntry ? (
          <AppleModalBackdrop
            isNightMode={isNightMode}
            key="ledger-detail-modal"
            zClass="z-50"
            panelClassName="w-full max-w-lg"
            onDismiss={() => setSelectedLedgerEntry(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="ledger-detail-title"
              className={`w-full ${modalPanelClass}`}
            >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="ledger-detail-title" className="text-xl font-semibold">
                  {selectedLedgerEntry.unitName}
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  {formatExpenseDate(selectedLedgerEntry.datePaid)}
                </p>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {isAdmin ? (
                  <>
                    <button
                      type="button"
                      className={secondaryButtonClass}
                      onClick={() =>
                        openPaymentEditFromLedger(selectedLedgerEntry)
                      }
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={dangerButtonClass}
                      disabled={deletingPaymentId === selectedLedgerEntry.id}
                      onClick={() =>
                        void deletePaymentRecord(
                          selectedLedgerEntry.id,
                          selectedLedgerEntry.unitName,
                        )
                      }
                    >
                      {deletingPaymentId === selectedLedgerEntry.id
                        ? "Deleting…"
                        : "Delete"}
                    </button>
                  </>
                ) : null}
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  transition={APPLE_SNAPPY}
                  onClick={() => {
                    triggerHaptic("light");
                    setSelectedLedgerEntry(null);
                  }}
                  className={primaryButtonClass}
                >
                  Close
                </motion.button>
              </div>
            </div>
            <div className="mt-5 flex flex-col gap-4 sm:flex-row">
              {selectedLedgerEntry.receiptUrl ? (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  transition={APPLE_SNAPPY}
                  onClick={() => {
                    triggerHaptic("medium");
                    setReceiptPreview(selectedLedgerEntry.receiptUrl);
                  }}
                  className="h-28 w-full overflow-hidden rounded-xl ring-1 ring-slate-200 sm:h-36 sm:w-36"
                >
                  <img
                    src={selectedLedgerEntry.receiptUrl}
                    alt={`Receipt for ${selectedLedgerEntry.unitName}`}
                    className="h-full w-full object-cover"
                  />
                </motion.button>
              ) : (
                <div className="flex h-28 w-full items-center justify-center rounded-xl bg-slate-50 text-sm text-slate-400 ring-1 ring-slate-200 sm:h-36 sm:w-36">
                  No receipt
                </div>
              )}
              <dl className="grid flex-1 grid-cols-1 gap-3 text-sm">
                <div>
                  <dt className="text-slate-500">Billing period</dt>
                  <dd className="font-medium">
                    {selectedLedgerEntry.billingPeriod ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Rent paid</dt>
                  <dd className="font-medium">
                    {formatMaybePeso(
                      selectedLedgerEntry.rentPaid ??
                        selectedLedgerEntry.baseRent ??
                        null,
                      selectedLedgerEntry.wholeNumber,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Electricity paid</dt>
                  <dd className="font-medium">
                    {formatMaybePeso(
                      selectedLedgerEntry.electricityCharge,
                      selectedLedgerEntry.wholeNumber,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Consumed kWh</dt>
                  <dd className="font-medium">
                    {formatConsumedKwhLine(
                      selectedLedgerEntry.consumedKwh,
                      selectedLedgerEntry.electricityRate,
                      selectedLedgerEntry.electricityCharge,
                      selectedLedgerEntry.wholeNumber,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Total amount paid</dt>
                  <dd className="text-base font-semibold">
                    {formatMaybePeso(
                      selectedLedgerEntry.amountPaid ??
                        selectedLedgerEntry.totalPaid,
                      selectedLedgerEntry.wholeNumber,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Received by</dt>
                  <dd className="font-medium">{selectedLedgerEntry.receivedBy}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Payment method</dt>
                  <dd className="font-medium">{selectedLedgerEntry.paymentMethod}</dd>
                </div>
              </dl>
            </div>
            </div>
          </AppleModalBackdrop>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {historyOpen ? (
          <motion.div
            key="payment-history-modal"
            className={`fixed inset-0 z-50 backdrop-blur-sm ${
              isNightMode ? "bg-black/70" : "bg-slate-900/40"
            }`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={APPLE_MODAL}
            onClick={() => {
              setReceiptPreview(null);
              setHistoryOpen(false);
            }}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="payment-history-title"
              className={`flex h-full w-full flex-col backdrop-blur-xl ${
                isNightMode
                  ? "bg-black/95 text-zinc-100"
                  : "bg-slate-100/95"
              } ${THEME_TRANSITION}`}
              initial={{ opacity: 0, scale: 0.94, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              transition={APPLE_MODAL}
              onClick={(event) => event.stopPropagation()}
            >
            <div
              className={`flex items-center justify-between gap-3 border-b px-5 py-4 ${
                isNightMode
                  ? "border-zinc-800 bg-[#1C1C1E]"
                  : "border-slate-200 bg-white"
              } ${THEME_TRANSITION}`}
            >
              <div>
                <h2
                  id="payment-history-title"
                  className={`text-xl font-semibold tracking-tight ${headingTextClass}`}
                >
                  {selectedUnitName ?? "Payment History"}
                </h2>
                <p className={`mt-1 text-sm ${mutedTextClass}`}>
                  Payment history for this unit, newest first.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setReceiptPreview(null);
                  setHistoryOpen(false);
                }}
                className={primaryButtonClass}
              >
                Close
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">
              {!historyLoading && !historyError
                ? (() => {
                    const remaining = computeRemainingPayments(paymentHistory);
                    if (remaining.length === 0) {
                      return null;
                    }
                    return (
                      <section
                        aria-label="Remaining payments needed"
                        className={`mb-4 rounded-2xl border px-4 py-3 ${
                          isNightMode
                            ? "border-amber-800 bg-amber-950/40 text-amber-100"
                            : "border-amber-300 bg-amber-50 text-amber-900"
                        }`}
                      >
                        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                          <WarningIcon className="h-4 w-4 shrink-0" />
                          Remaining Payments Needed
                        </h3>
                        <ul className="mt-2 space-y-1.5 text-sm">
                          {remaining.map((entry) => (
                            <li
                              key={entry.periodKey || "no-period"}
                              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
                            >
                              <span className="font-medium">
                                {entry.billingPeriod}
                              </span>
                              <span className="tabular-nums">
                                {[
                                  entry.electricityDue
                                    ? "Electricity unpaid"
                                    : null,
                                  entry.shortfall > 0
                                    ? `${formatMaybePeso(entry.shortfall)} short`
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    );
                  })()
                : null}
              {historyLoading ? (
                <div
                  className={`h-24 animate-pulse rounded-xl ${
                    isNightMode ? "bg-[#2C2C2E]" : "bg-white"
                  }`}
                />
              ) : historyError ? (
                <p className={errorBannerClass}>
                  {formatAlert(historyError)}
                </p>
              ) : paymentHistory.length === 0 ? (
                <p
                  className={`rounded-xl px-4 py-6 text-sm ${mutedTextClass} ${cardShellClass}`}
                >
                  No payments recorded for {selectedUnitName ?? "this unit"} yet.
                </p>
              ) : (
                <ul
                  className={`divide-y overflow-hidden rounded-2xl ${
                    isNightMode
                      ? "divide-zinc-800 bg-[#1C1C1E] ring-1 ring-zinc-800"
                      : "divide-slate-200 bg-white ring-1 ring-slate-200"
                  } ${THEME_TRANSITION}`}
                >
                  {paymentHistory.map((record) => (
                    <li
                      key={record.id}
                      className="flex flex-col gap-3 px-4 py-4"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                        {record.receiptUrl ? (
                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.96 }}
                            transition={APPLE_SNAPPY}
                            onClick={() => {
                              triggerHaptic("medium");
                              setReceiptPreview(record.receiptUrl);
                            }}
                            className="h-16 w-16 shrink-0 overflow-hidden rounded-lg ring-1 ring-slate-200"
                          >
                            <img
                              src={record.receiptUrl}
                              alt={`Receipt for ${record.unitName}`}
                              className="h-full w-full object-cover"
                            />
                          </motion.button>
                        ) : (
                          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-slate-50 text-center text-xs text-slate-400 ring-1 ring-slate-200">
                            No receipt
                          </div>
                        )}
                        <dl className="grid flex-1 grid-cols-1 gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
                          <div>
                            <dt className="text-slate-500">Unit name</dt>
                            <dd className="font-semibold text-slate-900">
                              {record.unitName}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Payment date</dt>
                            <dd className="font-medium">
                              {record.paymentDate
                                ? formatExpenseDate(record.paymentDate)
                                : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Billing period</dt>
                            <dd className="font-medium">
                              {record.billingPeriod ?? "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Rent paid</dt>
                            <dd className="font-medium">
                              {formatMaybePeso(
                                record.rentPaid ?? record.baseRent,
                              )}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Electricity paid</dt>
                            <dd className="font-medium">
                              {formatMaybePeso(record.electricityCharge)}
                            </dd>
                          </div>
                          <div className="sm:col-span-2 lg:col-span-3">
                            <dt className="text-slate-500">Consumed kWh</dt>
                            <dd className="font-medium">
                              {formatConsumedKwhLine(
                                record.consumedKwh,
                                record.electricityRate,
                                record.electricityCharge,
                                record.baseRent === 5000,
                              )}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Total amount paid</dt>
                            <dd className="font-semibold text-slate-900">
                              {formatMaybePeso(
                                record.amountPaid ?? record.totalPaid,
                              )}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Payment method</dt>
                            <dd className="font-medium">
                              {record.paymentMethod || "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Status</dt>
                            <dd className="font-medium">{record.status}</dd>
                          </div>
                          <div>
                            <dt className="text-slate-500">Received by</dt>
                            <dd className="font-medium">
                              {record.receivedBy ?? "—"}
                            </dd>
                          </div>
                        </dl>
                      </div>
                      {isAdmin ? (
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className={secondaryButtonClass}
                            onClick={() => openPaymentEditFromHistory(record)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className={dangerButtonClass}
                            disabled={deletingPaymentId === record.id}
                            onClick={() =>
                              void deletePaymentRecord(
                                record.id,
                                record.unitName,
                              )
                            }
                          >
                            {deletingPaymentId === record.id
                              ? "Deleting…"
                              : "Delete"}
                          </button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {deletePeriodFilesOpen ? (
          <AppleModalBackdrop
            isNightMode={isNightMode}
            key="delete-period-files-modal"
            onDismiss={
              deletingPeriodFiles
                ? undefined
                : () => {
                    setDeletePeriodFilesOpen(false);
                    setDeletePeriodPassword("");
                    setDeletePeriodError(null);
                  }
            }
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-period-files-title"
              className={`w-full ${modalPanelClass} ${
                isNightMode ? "border-red-900" : "border-rose-200/80"
              }`}
            >
              <h2
                id="delete-period-files-title"
                className={`text-xl font-semibold tracking-tight ${headingTextClass}`}
              >
                Delete Period Files
              </h2>
              <p className={`mt-1 text-sm ${mutedTextClass}`}>
                Admin-only. Receipt photos are removed from storage permanently.
              </p>

              <label
                className={`mt-5 flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}
              >
                Billing Period
                <select
                  value={deletePeriodTarget}
                  disabled={deletingPeriodFiles}
                  onChange={(event) => {
                    setDeletePeriodTarget(event.target.value);
                    setDeletePeriodError(null);
                  }}
                  className={fieldClass}
                >
                  {periodsWithReceiptFiles.length === 0 ? (
                    <option value="">No periods with receipt files</option>
                  ) : (
                    periodsWithReceiptFiles.map((row) => (
                      <option key={row.period} value={row.period}>
                        {row.period} ({row.count} file
                        {row.count === 1 ? "" : "s"})
                      </option>
                    ))
                  )}
                </select>
              </label>

              <p
                className={`mt-3 text-sm font-medium ${
                  isNightMode ? "text-red-300" : "text-rose-800"
                }`}
              >
                {deletePeriodFileCount} receipt file
                {deletePeriodFileCount === 1 ? "" : "s"} will be deleted for{" "}
                {deletePeriodTarget.trim() || "—"}.
              </p>

              <p
                className={`mt-3 rounded-xl px-3 py-3 text-sm ${
                  isNightMode
                    ? "bg-red-950/50 text-red-200 ring-1 ring-red-900"
                    : "bg-rose-50 text-rose-900 ring-1 ring-rose-200"
                }`}
              >
                This permanently deletes all receipt image files for{" "}
                <span className="font-semibold">
                  {deletePeriodTarget.trim() || "—"}
                </span>{" "}
                from storage. Payment numbers stay in the ledger, but the photos
                cannot be recovered.
              </p>

              <label
                className={`mt-4 flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}
              >
                Admin Password
                <input
                  type="password"
                  autoComplete="current-password"
                  value={deletePeriodPassword}
                  disabled={deletingPeriodFiles}
                  placeholder="Enter your Admin password"
                  onChange={(event) => {
                    setDeletePeriodPassword(event.target.value);
                    setDeletePeriodError(null);
                  }}
                  className={fieldClass}
                />
              </label>

              {deletePeriodError ? (
                <p className={`mt-3 ${errorBannerClass}`}>{deletePeriodError}</p>
              ) : null}

              <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-end">
                <motion.button
                  type="button"
                  disabled={deletingPeriodFiles}
                  whileTap={{ scale: 0.96 }}
                  transition={APPLE_SNAPPY}
                  onClick={() => {
                    triggerHaptic("light");
                    setDeletePeriodFilesOpen(false);
                    setDeletePeriodPassword("");
                    setDeletePeriodError(null);
                  }}
                  className={secondaryButtonClass}
                >
                  Cancel
                </motion.button>
                <motion.button
                  type="button"
                  disabled={
                    deletingPeriodFiles ||
                    !deletePeriodPassword ||
                    !deletePeriodTarget.trim() ||
                    deletePeriodFileCount === 0
                  }
                  whileTap={{ scale: 0.96 }}
                  transition={APPLE_SNAPPY}
                  onClick={() => {
                    triggerHaptic("warning");
                    void confirmDeletePeriodFiles();
                  }}
                  className={`${dangerButtonClass} disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  {deletingPeriodFiles
                    ? "Deleting…"
                    : "Permanently Delete Files"}
                </motion.button>
              </div>
            </div>
          </AppleModalBackdrop>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {pendingPeriodChange ? (
          <AppleModalBackdrop
            isNightMode={isNightMode}
            key="period-change-modal"
            onDismiss={
              confirmingPeriodChange
                ? undefined
                : () => setPendingPeriodChange(null)
            }
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="confirm-period-title"
              className={`w-full ${modalPanelClass} ${isNightMode ? 'border-amber-800' : 'border-amber-200/80'}`}
            >
              <h2
                id="confirm-period-title"
                className={`text-xl font-semibold tracking-tight ${headingTextClass}`}
              >
                Confirm Billing Period Change
              </h2>
              <p className={`mt-2 text-sm ${labelTextClass}`}>
                Switch billing period from{" "}
                <span className="font-semibold">
                  {pendingPeriodChange.from}
                </span>{" "}
                to{" "}
                <span className="font-semibold">
                  {pendingPeriodChange.to}
                </span>
                ?
              </p>
              {pendingPeriodChange.direction === "next" ? (
                <label className="mt-4 flex items-start gap-3 rounded-xl bg-amber-50 px-3 py-3 text-sm text-amber-950 ring-1 ring-amber-200">
                  <input
                    type="checkbox"
                    checked={periodResetChecked}
                    onChange={(event) =>
                      setPeriodResetChecked(event.target.checked)
                    }
                    className="mt-1 h-4 w-4 rounded border-slate-300"
                  />
                  <span>
                    Start new month (roll over Current kWh → Previous kWh,
                    clear Electricity Rate, and reset occupied units to
                    Unpaid)
                  </span>
                </label>
              ) : (
                <p className="mt-4 rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-600 ring-1 ring-slate-200">
                  Stepping back only updates the active billing period label.
                  It will not wipe existing meter readings or payment
                  statuses.
                </p>
              )}
              <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-end">
                <motion.button
                  type="button"
                  disabled={confirmingPeriodChange}
                  whileTap={{ scale: 0.96 }}
                  transition={APPLE_SNAPPY}
                  onClick={() => {
                    triggerHaptic("light");
                    setPendingPeriodChange(null);
                  }}
                  className={secondaryButtonClass}
                >
                  Cancel
                </motion.button>
                <motion.button
                  type="button"
                  disabled={confirmingPeriodChange}
                  whileTap={{ scale: 0.96 }}
                  transition={APPLE_SNAPPY}
                  onClick={() => {
                    triggerHaptic("light");
                    void confirmBillingPeriodChange();
                  }}
                  className={`${primaryButtonClass} disabled:cursor-not-allowed disabled:bg-slate-400`}
                >
                  {confirmingPeriodChange ? "Updating…" : "Confirm Change"}
                </motion.button>
              </div>
            </div>
          </AppleModalBackdrop>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {pendingPaidUnitId
          ? (() => {
              const pendingUnit = periodUnits.find(
                (unit) => unit.id === pendingPaidUnitId,
              );
              if (!pendingUnit) {
                return null;
              }
              const totalPaidValue = Number(pendingUnit.amountPaid);
              return (
                <AppleModalBackdrop
                  isNightMode={isNightMode}
                  key="confirm-paid-modal"
                  onDismiss={
                    confirmingPaid
                      ? undefined
                      : () => setPendingPaidUnitId(null)
                  }
                >
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="confirm-paid-title"
                    className={`w-full ${modalPanelClass}`}
                  >
                    <h2
                      id="confirm-paid-title"
                      className={`text-xl font-semibold tracking-tight ${headingTextClass}`}
                    >
                      Confirm payment
                    </h2>
                    <p className={`mt-1 text-sm ${mutedTextClass}`}>
                      Double-check these details before saving.
                    </p>
                    <dl className="mt-5 grid grid-cols-1 gap-3 text-sm">
                      <div>
                        <dt className="text-slate-500">Unit name</dt>
                        <dd className="font-semibold text-slate-900">
                          {pendingUnit.label}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Billing period</dt>
                        <dd className="font-medium text-slate-900">
                          {pendingUnit.billingPeriod.trim() || "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Total paid</dt>
                        <dd className="font-semibold text-slate-900">
                          {Number.isFinite(totalPaidValue)
                            ? formatMaybePeso(totalPaidValue)
                            : "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Payment method</dt>
                        <dd className="font-medium text-slate-900">
                          {pendingUnit.paymentMethod || "—"}
                        </dd>
                      </div>
                    </dl>
                    <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-end">
                      <motion.button
                        type="button"
                        disabled={confirmingPaid}
                        whileTap={{ scale: 0.96 }}
                        transition={APPLE_SNAPPY}
                        onClick={() => {
                          triggerHaptic("light");
                          setPendingPaidUnitId(null);
                        }}
                        className={secondaryButtonClass}
                      >
                        Cancel
                      </motion.button>
                      <motion.button
                        type="button"
                        disabled={confirmingPaid}
                        whileTap={{ scale: 0.96 }}
                        transition={APPLE_SNAPPY}
                        onClick={() => {
                          triggerHaptic("light");
                          unlockAudio(audioCtxRef);
                          void confirmStaffMarkAsPaid();
                        }}
                        className={`${primaryButtonClass} disabled:cursor-not-allowed disabled:bg-slate-400`}
                      >
                        {confirmingPaid ? "Saving…" : "Confirm Payment"}
                      </motion.button>
                    </div>
                  </div>
                </AppleModalBackdrop>
              );
            })()
          : null}
      </AnimatePresence>

      <AnimatePresence>
        {paymentEditDraft ? (
          <AppleModalBackdrop
            isNightMode={isNightMode}
            key="edit-payment-modal"
            panelClassName="max-h-[90vh] w-full max-w-lg overflow-y-auto"
            onDismiss={
              savingPaymentEdit
                ? undefined
                : () => {
                    setPaymentEditDraft(null);
                    setPaymentEditError(null);
                  }
            }
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="edit-payment-title"
              className={`w-full ${modalPanelClass}`}
            >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="edit-payment-title"
                  className="text-xl font-semibold tracking-tight"
                >
                  Edit payment
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  {paymentEditDraft.unitName}
                </p>
              </div>
              <button
                type="button"
                disabled={savingPaymentEdit}
                onClick={() => {
                  setPaymentEditDraft(null);
                  setPaymentEditError(null);
                }}
                className={secondaryButtonClass}
              >
                Close
              </button>
            </div>
            <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
                Base rent
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={paymentEditDraft.baseRent}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? { ...current, baseRent: event.target.value }
                        : current,
                    )
                  }
                  className={fieldClass}
                />
              </label>
              <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
                Rent paid
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={paymentEditDraft.rentPaid}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? { ...current, rentPaid: event.target.value }
                        : current,
                    )
                  }
                  className={fieldClass}
                />
              </label>
              <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
                Electricity paid
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={paymentEditDraft.electricityPaid}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? { ...current, electricityPaid: event.target.value }
                        : current,
                    )
                  }
                  className={fieldClass}
                />
              </label>
              <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
                Consumed kWh
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={paymentEditDraft.consumedKwh}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? { ...current, consumedKwh: event.target.value }
                        : current,
                    )
                  }
                  className={fieldClass}
                />
              </label>
              <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
                Total due / paid
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={paymentEditDraft.totalDue}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? { ...current, totalDue: event.target.value }
                        : current,
                    )
                  }
                  className={fieldClass}
                />
              </label>
              <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
                Payment method
                <select
                  value={paymentEditDraft.paymentMethod}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? {
                            ...current,
                            paymentMethod: asPaymentMethod(event.target.value),
                          }
                        : current,
                    )
                  }
                  className={fieldClass}
                >
                  <option value="">Choose method</option>
                  {PAYMENT_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {method}
                    </option>
                  ))}
                </select>
              </label>
              <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
                Status
                <select
                  value={paymentEditDraft.status}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? {
                            ...current,
                            status: event.target.value as PaymentStatus,
                          }
                        : current,
                    )
                  }
                  className={fieldClass}
                >
                  {PAYMENT_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </label>
              <label className={`flex flex-col gap-1.5 text-sm font-medium ${labelTextClass}`}>
                Payment date
                <input
                  type="date"
                  value={paymentEditDraft.paymentDate}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? { ...current, paymentDate: event.target.value }
                        : current,
                    )
                  }
                  className={fieldClass}
                />
              </label>
              <label className={`flex flex-col gap-1.5 text-sm font-medium sm:col-span-2 ${labelTextClass}`}>
                Billing period
                <input
                  type="text"
                  value={paymentEditDraft.billingPeriod}
                  onChange={(event) =>
                    setPaymentEditDraft((current) =>
                      current
                        ? { ...current, billingPeriod: event.target.value }
                        : current,
                    )
                  }
                  className={fieldClass}
                />
              </label>
            </div>
            {paymentEditError ? (
              <p className="mt-3 text-sm text-rose-700">
                {formatAlert(paymentEditError)}
              </p>
            ) : null}
            <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={savingPaymentEdit}
                onClick={() => {
                  setPaymentEditDraft(null);
                  setPaymentEditError(null);
                }}
                className={secondaryButtonClass}
              >
                Cancel
              </button>
              <motion.button
                type="button"
                disabled={savingPaymentEdit}
                whileTap={{ scale: 0.96 }}
                transition={APPLE_SNAPPY}
                onClick={() => {
                  triggerHaptic("light");
                  void savePaymentEdit();
                }}
                className={`${primaryButtonClass} disabled:cursor-not-allowed disabled:bg-slate-400`}
              >
                {savingPaymentEdit ? "Saving…" : "Save Changes"}
              </motion.button>
            </div>
            </div>
          </AppleModalBackdrop>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {receiptPreview ? (
          <motion.div
            key="receipt-preview-modal"
            className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/90 p-3 backdrop-blur-sm sm:p-5"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={APPLE_MODAL}
            onClick={() => setReceiptPreview(null)}
          >
            <motion.div
              className="max-h-full max-w-full overflow-auto overscroll-contain"
              initial={{ opacity: 0, scale: 0.94, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              transition={APPLE_MODAL}
              onClick={(event) => event.stopPropagation()}
            >
              <img
                src={receiptPreview}
                alt="Receipt"
                className="mx-auto block h-auto w-auto max-w-[min(100vw-1.5rem,56rem)] origin-center touch-manipulation rounded-lg object-contain"
              />
              <p className="mt-3 text-center text-sm text-slate-300">
                Pinch to zoom · tap outside to close
              </p>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {liveToast ? (
          <motion.div
            key={liveToast.id}
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: -12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            className="pointer-events-none fixed inset-x-0 top-3 z-[70] flex justify-center px-4"
          >
            <div
              className={`flex max-w-md items-center gap-2 rounded-full px-3.5 py-2 text-xs font-medium shadow-lg ring-1 backdrop-blur-xl ${
                isNightMode
                  ? "bg-zinc-900/90 text-zinc-100 ring-white/15"
                  : "bg-white/90 text-slate-800 ring-black/10"
              }`}
            >
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              <span className="min-w-0 truncate">{liveToast.message}</span>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {isMobile && mobileSuccess ? (
          <MobileSuccessOverlay
            key={mobileSuccess}
            message={mobileSuccess}
            isNightMode={isNightMode}
            onDismiss={() => setMobileSuccess(null)}
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function meterBill(
  previousReading: string,
  currentReading: string,
  electricityRate: string | null,
  baseRent: number,
  balance = 0,
): MeterBill {
  const previous = Number(previousReading);
  const current = Number(currentReading);
  const rate = electricityRate === null ? null : Number(electricityRate);
  const hasReadings =
    previousReading !== "" &&
    currentReading !== "" &&
    Number.isFinite(previous) &&
    Number.isFinite(current);
  const rawConsumed = hasReadings ? Math.abs(previous - current) : null;
  const roundsToWholePeso = baseRent === 5000;
  const consumed =
    rawConsumed === null
      ? null
      : roundsToWholePeso
        ? Math.round(rawConsumed)
        : rawConsumed;
  const electricityCharge =
    consumed !== null && rate !== null && Number.isFinite(rate)
      ? roundsToWholePeso
        ? Number((consumed * rate).toFixed(0))
        : consumed * rate
      : null;
  const totalAmountDue =
    electricityCharge === null
      ? null
      : baseRent + electricityCharge + balance;

  return { consumed, electricityCharge, totalAmountDue, roundsToWholePeso };
}

function formatMaybePeso(value: number | null, wholeNumber = false) {
  if (value === null) {
    return "—";
  }
  if (wholeNumber) {
    return `₱${Number(value.toFixed(0)).toLocaleString("en-PH", {
      maximumFractionDigits: 0,
    })}`;
  }
  return peso(value);
}
