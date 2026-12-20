import type { MaterialOption } from "../types/config";
import type { Tolerance } from "../types/manifest";
import { findMaterialByLabel } from "./materials";

export type ToleranceCategory = "metal" | "plastic";
export type ToleranceTier = "economy" | "standard" | "tight";

/** Global tolerance amounts in inches (numeric part only), by material category and tier. */
export const TOLERANCE_INCHES: Record<ToleranceCategory, Record<ToleranceTier, string>> = {
  metal: { economy: "0.010", standard: "0.005", tight: "0.003" },
  plastic: { economy: "0.020", standard: "0.010", tight: "0.005" },
};

/** Global tolerance values in inches, by material category and tier. */
export const TOLERANCE_VALUES: Record<ToleranceCategory, Record<ToleranceTier, string>> = {
  metal: { economy: '±0.010"', standard: '±0.005"', tight: '±0.003"' },
  plastic: { economy: '±0.020"', standard: '±0.010"', tight: '±0.005"' },
};

/** Catalog groups with a known tolerance table. "Metal" and "Plastic" cover earlier catalogs and admin overrides. */
const METAL_GROUPS = new Set(["Steels", "Non-Ferrous", "Exotics", "Metal"]);
const PLASTIC_GROUPS = new Set(["Plastics", "Plastic"]);

const PLASTIC_KEYWORDS = [
  "plastic",
  "abs",
  "nylon",
  "acetal",
  "delrin",
  "polycarbonate",
  "lexan",
  "acrylic",
  "pmma",
  "plexiglass",
  "peek",
  "ptfe",
  "teflon",
  "uhmw",
  "hdpe",
  "polyethylene",
  "pvc",
  "ultem",
  "pei",
];

/**
 * Whether global tolerance values should use the metal or plastic table.
 * Catalog materials in a known group use that group's table; custom text and
 * other groups fall back to keyword matching, then metal (the tighter, safer
 * default to quote against).
 */
export function toleranceCategoryForMaterial(material: string, materials: MaterialOption[]): ToleranceCategory {
  const group = findMaterialByLabel(material, materials)?.group ?? "";
  if (PLASTIC_GROUPS.has(group)) {
    return "plastic";
  }
  if (METAL_GROUPS.has(group)) {
    return "metal";
  }
  const text = material.toLowerCase();
  return PLASTIC_KEYWORDS.some((keyword) => text.includes(keyword)) ? "plastic" : "metal";
}

/** Legacy "precision" selections read as the tight tier. */
export function normalizeTolerance(tolerance: Tolerance): ToleranceTier | "custom" {
  return tolerance === "precision" ? "tight" : tolerance;
}

const TIER_LABELS: Record<ToleranceTier, string> = {
  economy: "Economy",
  standard: "Standard",
  tight: "Tight",
};

/** Dropdown/review label for a tier, e.g. `Standard (±0.005")`. */
export function toleranceTierLabel(tier: ToleranceTier, category: ToleranceCategory): string {
  return `${TIER_LABELS[tier]} (${TOLERANCE_VALUES[category][tier]})`;
}

/** Full label for a part's global tolerance, e.g. `Tight (±0.005")` or `Custom`. */
export function toleranceLabel(tolerance: Tolerance, material: string, materials: MaterialOption[]): string {
  const normalized = normalizeTolerance(tolerance);
  if (normalized === "custom") {
    return "Custom";
  }
  return toleranceTierLabel(normalized, toleranceCategoryForMaterial(material, materials));
}


/** Unit picked in the dropdown next to a typed tolerance. */
export type ToleranceUnit = "in" | "mm";

/** Units a customer can write inside the tolerance text itself. */
export type TypedToleranceUnit = "in" | "mm" | "thou" | "um";

const UNIT_WORDS: Record<TypedToleranceUnit, string[]> = {
  in: ['"', "''", "\u201D", "\u2033", "in", "in.", "inch", "inches"],
  mm: ["mm", "millimeter", "millimeters", "millimetre", "millimetres"],
  thou: ["thou", "thous", "thousandths", "mil", "mils"],
  um: ["um", "\u00B5m", "\u03BCm", "micron", "microns", "micrometer", "micrometers", "micrometre", "micrometres"],
};

const INCHES_PER_UNIT: Record<TypedToleranceUnit, number> = {
  in: 1,
  mm: 1 / 25.4,
  thou: 0.001,
  um: 1 / 25400,
};

const ALL_UNIT_WORDS = Object.values(UNIT_WORDS).flat();

/** Above this many inches a tolerance is probably a slipped decimal point (5 instead of 0.005). */
const WIDE_TOLERANCE_INCHES = 0.25;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Longest first so "inches" wins over "in". Word units must not run into more letters ("in bores" is not a unit).
const UNIT_PATTERN = [...ALL_UNIT_WORDS]
  .sort((a, b) => b.length - a.length)
  .map((word) => (/^[a-z\u00B5\u03BC]/i.test(word) ? `${escapeRegExp(word)}(?![a-z])` : escapeRegExp(word)))
  .join("|");
const NUMBER_PATTERN = String.raw`\d+(?:\.\d*)?|\.\d+`;
const SYMMETRIC_PREFIX = String.raw`(?:\u00B1|\+\s*\/\s*-|\+\s*-|-\s*\/\s*\+)`;

const SYMMETRIC_RE = new RegExp(String.raw`^(?:${SYMMETRIC_PREFIX}\s*)?(${NUMBER_PATTERN})\s*(${UNIT_PATTERN})?$`, "i");
const BILATERAL_RE = new RegExp(
  String.raw`^([+-])\s*(${NUMBER_PATTERN})\s*(${UNIT_PATTERN})?\s*[\/,;]?\s*([+-])\s*(${NUMBER_PATTERN})\s*(${UNIT_PATTERN})?$`,
  "i",
);
const SINGLE_SIGNED_RE = new RegExp(String.raw`^[+-]\s*(?:${NUMBER_PATTERN})\s*(?:${UNIT_PATTERN})?$`, "i");

function unitFromWord(word: string | undefined): TypedToleranceUnit | null {
  if (!word) {
    return null;
  }
  const lower = word.toLowerCase();
  for (const unit of Object.keys(UNIT_WORDS) as TypedToleranceUnit[]) {
    if (UNIT_WORDS[unit].includes(lower)) {
      return unit;
    }
  }
  return null;
}

/** A unit the customer wrote in the text, if any. */
function explicitUnitIn(text: string): TypedToleranceUnit | null {
  const match = text.match(new RegExp(String.raw`(?:\d|\.)\s*(${UNIT_PATTERN})`, "i"));
  return unitFromWord(match?.[1]);
}

/**
 * Same-meaning spellings collapse to one form before parsing: Unicode minus
 * and dashes become "-", and "plus or minus" / "plus" / "minus" become signs.
 */
function normalizeToleranceText(raw: string): string {
  return raw
    .trim()
    .replace(/[\u2212\u2012\u2013\u2014]/g, "-")
    .replace(/\bplus\s*(?:or|\/)\s*minus\b/gi, "\u00B1")
    .replace(/\bplus\b/gi, "+")
    .replace(/\bminus\b/gi, "-")
    .trim();
}

/** Digits as typed, made readable: ".005" -> "0.005", "5." -> "5". Keeps trailing zeros (0.010 stays 0.010). */
function tidyDigits(digits: string): string {
  let tidy = digits.startsWith(".") ? `0${digits}` : digits;
  if (tidy.endsWith(".")) {
    tidy = tidy.slice(0, -1);
  }
  return tidy;
}

export interface ToleranceSide {
  sign: "+" | "-";
  /** Digits as the customer typed them, tidied. */
  digits: string;
  value: number;
}

export type ParsedTolerance =
  | { kind: "empty" }
  /** Only signs or punctuation so far, e.g. "±" or "+/-". */
  | { kind: "incomplete" }
  /** One amount, equal plus and minus: "0.005", "±0.1 mm", "+/- 5 thou". */
  | { kind: "symmetric"; digits: string; value: number; unit: TypedToleranceUnit; unitTyped: boolean }
  /** Different plus and minus: "+0.001/-0.010". upper is the larger signed value. */
  | { kind: "bilateral"; upper: ToleranceSide; lower: ToleranceSide; unit: TypedToleranceUnit; unitTyped: boolean }
  /**
   * Anything else, sent as typed. unit is the dropdown unit when the text is
   * only numbers and signs with no unit of its own (e.g. "+0.005"), so the
   * quoter still knows the unit; null for words ("per drawing").
   */
  | { kind: "freeform"; text: string; unit: ToleranceUnit | null };

/** Whether the text has words that are not units, i.e. the customer is describing it in their own words. */
function hasDescriptiveWords(text: string): boolean {
  const words = text.match(/[a-z\u00B5\u03BC]+/gi) ?? [];
  return words.some((word) => {
    const lower = word.toLowerCase();
    return !ALL_UNIT_WORDS.some((unitWord) => unitWord.startsWith(lower));
  });
}

/**
 * Read a typed global tolerance. Never rejects text: anything that is not a
 * recognizable number or plus/minus pair is kept verbatim as freeform.
 * `fallbackUnit` is the dropdown unit, used when the text names no unit.
 */
export function parseTolerance(raw: string | null | undefined, fallbackUnit: ToleranceUnit | null | undefined): ParsedTolerance {
  const original = (raw ?? "").trim();
  if (original === "") {
    return { kind: "empty" };
  }
  if (!/[0-9a-z\u00B5\u03BC]/i.test(original)) {
    return { kind: "incomplete" };
  }

  const dropdownUnit: ToleranceUnit = fallbackUnit ?? "in";
  const text = normalizeToleranceText(original);

  const symmetric = text.match(SYMMETRIC_RE);
  if (symmetric) {
    const typedUnit = unitFromWord(symmetric[2]);
    const digits = tidyDigits(symmetric[1] ?? "");
    return { kind: "symmetric", digits, value: Number(digits), unit: typedUnit ?? dropdownUnit, unitTyped: typedUnit !== null };
  }

  const bilateral = text.match(BILATERAL_RE);
  if (bilateral) {
    const firstUnit = unitFromWord(bilateral[3]);
    const secondUnit = unitFromWord(bilateral[6]);
    // Different units on each side ("+0.001\" / -0.02 mm") are left as typed.
    if (!(firstUnit && secondUnit && firstUnit !== secondUnit)) {
      const side = (sign: string | undefined, rawDigits: string | undefined): ToleranceSide => {
        const digits = tidyDigits(rawDigits ?? "");
        return { sign: sign === "-" ? "-" : "+", digits, value: Number(digits) };
      };
      const signed = (s: ToleranceSide) => (s.sign === "-" ? -s.value : s.value);
      let upper = side(bilateral[1], bilateral[2]);
      let lower = side(bilateral[4], bilateral[5]);
      if (signed(lower) > signed(upper) || (signed(lower) === signed(upper) && lower.sign === "+" && upper.sign === "-")) {
        [upper, lower] = [lower, upper];
      }
      const typedUnit = firstUnit ?? secondUnit;
      const unit = typedUnit ?? dropdownUnit;
      if (upper.sign !== lower.sign && upper.value === lower.value) {
        // "+0.005/-0.005" is just ±0.005.
        return { kind: "symmetric", digits: upper.digits, value: upper.value, unit, unitTyped: typedUnit !== null };
      }
      return { kind: "bilateral", upper, lower, unit, unitTyped: typedUnit !== null };
    }
  }

  // A lone ' or prime is a feet mark or a typo; either way, don't label it with a unit.
  const unitless = explicitUnitIn(text) === null && !hasDescriptiveWords(text) && !/['\u2019\u2032]/.test(text);
  return { kind: "freeform", text: original, unit: unitless ? dropdownUnit : null };
}

/** True until the customer has typed something usable. Blocks Continue. */
export function isToleranceMissing(parsed: ParsedTolerance): boolean {
  return parsed.kind === "empty" || parsed.kind === "incomplete";
}

/** The unit written in the text, if any. The dropdown follows it and is locked while it is there. */
export function typedToleranceUnit(raw: string | null | undefined): ToleranceUnit | null {
  const unit = explicitUnitIn(normalizeToleranceText(raw ?? ""));
  if (unit === null) {
    return null;
  }
  return unit === "mm" || unit === "um" ? "mm" : "in";
}

/** Whether the inches/millimeters dropdown means anything for this text. Hidden once the customer writes words. */
export function toleranceUnitApplies(raw: string | null | undefined): boolean {
  return !hasDescriptiveWords(normalizeToleranceText(raw ?? ""));
}

/**
 * Whether to show the ± symbol in front of the field: while it is empty or
 * holds a bare amount, including a unit the customer is still typing
 * ("0.005 m" on the way to "mm"). It goes away as soon as they type a sign,
 * a slash, or words, so it never contradicts what they wrote.
 */
export function showsPlusMinusPrefix(raw: string | null | undefined): boolean {
  const text = (raw ?? "").trim();
  if (text === "") {
    return true;
  }
  const match = text.match(/^(?:\d+\.?\d*|\.\d*)\s*([a-z\u00B5\u03BC"'\u201D\u2033.]*)$/i);
  if (!match) {
    return false;
  }
  const unit = (match[1] ?? "").toLowerCase();
  return unit === "" || ALL_UNIT_WORDS.some((word) => word.startsWith(unit));
}

function formatInches(value: number, unit: TypedToleranceUnit, digits: string): string {
  if (unit === "in") {
    return digits;
  }
  return String(Number((value * INCHES_PER_UNIT[unit]).toFixed(5)));
}

const UNIT_SUFFIX: Record<TypedToleranceUnit, string> = { in: '"', mm: " mm", thou: " thou", um: " \u00B5m" };

/**
 * The manifest `tolerance` string for a typed tolerance, verbatim for ERP
 * import. Numbers are converted to inches (`+/- 0.005"`, `+0.001" / -0.01"`);
 * anything else is the customer's text. Empty when nothing usable was typed.
 */
export function manifestToleranceForTyped(parsed: ParsedTolerance): string {
  switch (parsed.kind) {
    case "symmetric":
      return `+/- ${formatInches(parsed.value, parsed.unit, parsed.digits)}"`;
    case "bilateral": {
      const side = (s: ToleranceSide) => `${s.sign}${formatInches(s.value, parsed.unit, s.digits)}"`;
      return `${side(parsed.upper)} / ${side(parsed.lower)}`;
    }
    case "freeform":
      return parsed.unit ? `${parsed.text} (${parsed.unit})` : parsed.text;
    default:
      return "";
  }
}

/** What the customer typed, in their own unit, for helper text and the review screen. */
export function toleranceDisplay(parsed: ParsedTolerance): string | null {
  switch (parsed.kind) {
    case "symmetric":
      return `\u00B1${parsed.digits}${UNIT_SUFFIX[parsed.unit]}`;
    case "bilateral": {
      const suffix = UNIT_SUFFIX[parsed.unit];
      return `${parsed.upper.sign}${parsed.upper.digits}${suffix} / ${parsed.lower.sign}${parsed.lower.digits}${suffix}`;
    }
    case "freeform":
      return parsed.unit ? `${parsed.text} (${parsed.unit === "mm" ? "mm" : "inches"})` : parsed.text;
    default:
      return null;
  }
}

/**
 * A gentle, non-blocking note about likely mistakes. The customer can always
 * continue; the note only asks them to double-check.
 */
export function toleranceAdvice(parsed: ParsedTolerance): string | null {
  if (parsed.kind === "symmetric" || parsed.kind === "bilateral") {
    const amounts = parsed.kind === "symmetric" ? [parsed.value] : [parsed.upper.value, parsed.lower.value];
    if (amounts.every((amount) => amount === 0)) {
      return "A tolerance of zero can't be held. Enter how far the part may vary, like 0.005.";
    }
    const widestInches = Math.max(...amounts) * INCHES_PER_UNIT[parsed.unit];
    if (widestInches > WIDE_TOLERANCE_INCHES) {
      const example = parsed.unit === "mm" || parsed.unit === "um" ? "0.05 mm" : '0.005" or 5 thou';
      return `That's a very loose tolerance (${toleranceDisplay(parsed)}). If that's a typo, check the decimal point, e.g. ${example}.`;
    }
    return null;
  }
  if (parsed.kind === "freeform") {
    const text = normalizeToleranceText(parsed.text);
    if (/\d,\d/.test(text)) {
      return "Commas are sent exactly as typed. For decimals, use a period, like 0.005.";
    }
    if (SINGLE_SIGNED_RE.test(text)) {
      return "Only one side is given, so we'll send it as typed. If the other side is zero, write it like +0.005 / -0.";
    }
  }
  return null;
}

/** Live helper under the field: how the form reads what was typed. */
export function toleranceInterpretation(parsed: ParsedTolerance): string {
  switch (parsed.kind) {
    case "symmetric":
      return `Equal plus and minus: ${toleranceDisplay(parsed)}`;
    case "bilateral":
      return parsed.upper.sign !== parsed.lower.sign
        ? `Different plus and minus: ${toleranceDisplay(parsed)}`
        : `Upper and lower limits: ${toleranceDisplay(parsed)}`;
    case "freeform":
      return parsed.unit
        ? `We'll send this to our quoting team exactly as typed, in ${parsed.unit === "mm" ? "millimeters" : "inches"}.`
        : "We'll send this to our quoting team exactly as typed.";
    case "incomplete":
      return "Add a number, or describe the tolerance in words.";
    default:
      return 'One number for an equal ± tolerance (0.005), plus and minus values (+0.001 / -0.010), or words like "per drawing".';
  }
}

/** The raw text behind a part's custom tolerance. Older drafts kept catalog "Custom" text in tolerance_detail. */
export function customToleranceRaw(part: { tolerance_value?: string | null; tolerance_detail?: string | null }): string {
  return part.tolerance_value ?? part.tolerance_detail ?? "";
}

/** Parse a part's custom tolerance from its stored fields. */
export function parsePartTolerance(part: {
  tolerance_value?: string | null;
  tolerance_detail?: string | null;
  tolerance_unit?: ToleranceUnit | null;
}): ParsedTolerance {
  return parseTolerance(customToleranceRaw(part), part.tolerance_unit);
}

/** Manifest (v2+) tolerance string for a tier, e.g. `+/- 0.005"`. Sent verbatim for ERP import. */
export function manifestToleranceForTier(tier: ToleranceTier, category: ToleranceCategory): string {
  return `+/- ${TOLERANCE_INCHES[category][tier]}"`;
}

/**
 * The v2+ manifest tolerance for a part: always the actual tolerance, never a
 * tier label, so the ERP can import it verbatim.
 */
export function manifestToleranceForPart(
  part: {
    tolerance: Tolerance;
    tolerance_detail?: string | null;
    tolerance_value?: string | null;
    tolerance_unit?: ToleranceUnit | null;
    material: string;
  },
  materials: MaterialOption[],
): string {
  const normalized = normalizeTolerance(part.tolerance);
  if (normalized === "custom") {
    return manifestToleranceForTyped(parsePartTolerance(part));
  }
  return manifestToleranceForTier(normalized, toleranceCategoryForMaterial(part.material, materials));
}
