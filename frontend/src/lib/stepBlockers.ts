import type { MaterialOption } from "../types/config";
import type { ContactState, GlobalState, PartRow, StepId, UploadedFile } from "../types/manifest";
import { findMaterialByLabel, isOtherFinish } from "./materials";
import { getPhoneValidationError } from "./phone";
import { isValidPostalCode } from "./postalCode";
import { isToleranceMissing, normalizeTolerance, parsePartTolerance } from "./tolerances";

/** Something that stops the customer from moving on, said in plain words. */
export interface Blocker {
  /** Stable React key. */
  key: string;
  /** What to do, e.g. "Enter your email address." */
  message: string;
  /** The step that owns the problem; the review screen links back to it. */
  step: StepId;
  /** Element to focus when the customer clicks the message. */
  targetId?: string;
}

/** DOM ids shared by the steps and their blocker links. */
export const fieldIds = {
  firstName: "rfq-contact-first-name",
  lastName: "rfq-contact-last-name",
  email: "rfq-contact-email",
  phone: "rfq-contact-phone",
  postalCode: "rfq-shipping-postal-code",
  leadTime: "rfq-lead-time",
  targetDate: "rfq-target-date",
  partCard: (partId: string) => `rfq-part-${partId}`,
  quantity: (partId: string) => `rfq-quantity-${partId}`,
  tolerance: (partId: string) => `rfq-tolerance-${partId}`,
  finishSpec: (partId: string) => `material-${partId}-finish-spec`,
  targetPrice: (partId: string) => `rfq-target-price-${partId}`,
};

// Close to PHP's FILTER_VALIDATE_EMAIL for what people actually mistype: a missing @, domain, or dot.
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim());
}

export function contactBlockers(contact: ContactState): Blocker[] {
  const blockers: Blocker[] = [];
  const add = (key: string, message: string, targetId: string) => blockers.push({ key, message, step: "contact", targetId });

  if (contact.first_name.trim() === "") {
    add("first_name", "Enter your first name.", fieldIds.firstName);
  }
  if (contact.last_name.trim() === "") {
    add("last_name", "Enter your last name.", fieldIds.lastName);
  }
  if (contact.email.trim() === "") {
    add("email", "Enter your email address.", fieldIds.email);
  } else if (!isValidEmail(contact.email)) {
    add("email", "Enter a complete email address, like name@company.com.", fieldIds.email);
  }
  const phoneError = getPhoneValidationError(contact.phone, contact.phone_country);
  if (phoneError) {
    add("phone", `${phoneError} Phone is optional, so you can also leave it blank.`, fieldIds.phone);
  }
  return blockers;
}

function isInFlight(file: UploadedFile | null): boolean {
  return file?.status === "pending" || file?.status === "uploading";
}

export function uploadBlockers(parts: PartRow[]): Blocker[] {
  if (parts.length === 0) {
    return [{ key: "no-parts", message: "Upload at least one part file.", step: "uploads" }];
  }

  const blockers: Blocker[] = [];
  const inFlight = parts.reduce(
    (count, part) => count + (isInFlight(part.partFile) ? 1 : 0) + part.drawings.filter(isInFlight).length,
    0,
  );
  if (inFlight > 0) {
    blockers.push({
      key: "in-flight",
      message: inFlight === 1 ? "Wait for 1 upload to finish." : `Wait for ${inFlight} uploads to finish.`,
      step: "uploads",
    });
  }

  parts.forEach((part, index) => {
    if (part.partFile?.status === "error") {
      blockers.push({
        key: `failed-${part.part_id}`,
        message: `${part.partFile.filename || `Part ${index + 1}`} didn't upload. Retry it or remove it.`,
        step: "uploads",
      });
    }
  });

  if (blockers.length === 0 && !parts.some((part) => part.partFile?.status === "confirmed")) {
    blockers.push({ key: "no-parts", message: "Upload at least one part file.", step: "uploads" });
  }
  return blockers;
}

function joinWithAnd(items: string[]): string {
  if (items.length <= 1) {
    return items[0] ?? "";
  }
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function partLabel(part: PartRow, index: number): string {
  const filename = part.partFile?.filename;
  return filename ? `Part ${index + 1} (${filename})` : `Part ${index + 1}`;
}

/** What is missing on each part card, one line per part. */
export function partMetaBlockers(
  parts: PartRow[],
  materials: MaterialOption[],
  priceErrors: Record<string, string> = {},
): Blocker[] {
  const blockers: Blocker[] = [];

  parts.forEach((part, index) => {
    const issues: Array<{ text: string; targetId: string }> = [];
    const hasMaterial = part.material.trim() !== "";

    if (!Number.isInteger(part.quantity) || part.quantity < 1) {
      issues.push({ text: "enter a whole-number quantity of 1 or more", targetId: fieldIds.quantity(part.part_id) });
    }
    if (!hasMaterial) {
      issues.push({ text: "choose a material", targetId: fieldIds.partCard(part.part_id) });
    } else {
      const isCustomMaterial = findMaterialByLabel(part.material, materials) === null;
      const needsTypedTolerance = isCustomMaterial || normalizeTolerance(part.tolerance) === "custom";
      if (needsTypedTolerance && isToleranceMissing(parsePartTolerance(part))) {
        issues.push({ text: "enter a global tolerance", targetId: fieldIds.tolerance(part.part_id) });
      }
      if (isOtherFinish(part.finish) && (part.finish_specification?.trim() ?? "") === "") {
        issues.push({ text: "describe the finish you need", targetId: fieldIds.finishSpec(part.part_id) });
      }
    }
    if (priceErrors[part.part_id]) {
      issues.push({ text: "fix the target price", targetId: fieldIds.targetPrice(part.part_id) });
    }

    if (issues.length > 0) {
      const texts = issues.map((issue) => issue.text);
      blockers.push({
        key: `part-${part.part_id}`,
        message: `${partLabel(part, index)}: ${joinWithAnd(texts)}.`,
        step: "partMeta",
        targetId: issues[0]?.targetId,
      });
    }
  });

  return blockers;
}

/** Today's date as the server checks it (UTC), YYYY-MM-DD. */
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function globalBlockers(global: GlobalState, today: string = todayUtc()): Blocker[] {
  const blockers: Blocker[] = [];
  const add = (key: string, message: string, targetId: string) => blockers.push({ key, message, step: "global", targetId });
  const postalCode = global.shipping_destination.postal_code;

  if (postalCode.trim() === "") {
    add("postal_code", "Enter the shipping ZIP or postal code.", fieldIds.postalCode);
  } else if (!isValidPostalCode(postalCode)) {
    add("postal_code", "Enter a valid US ZIP or Canadian postal code.", fieldIds.postalCode);
  }
  if (global.lead_time_preference === "") {
    add("lead_time", "Choose a lead time preference.", fieldIds.leadTime);
  } else if (global.lead_time_preference === "target_date") {
    if (global.required_delivery_date === "") {
      add("target_date", "Choose a target date.", fieldIds.targetDate);
    } else if (global.required_delivery_date < today) {
      add("target_date", "Choose a target date of today or later.", fieldIds.targetDate);
    }
  }
  return blockers;
}

/** Everything still blocking submission, across all steps. Steps can be reached out of order from the progress bar. */
export function allBlockers(
  contact: ContactState,
  parts: PartRow[],
  global: GlobalState,
  materials: MaterialOption[],
  today?: string,
): Blocker[] {
  return [
    ...contactBlockers(contact),
    ...uploadBlockers(parts),
    ...partMetaBlockers(parts, materials),
    ...globalBlockers(global, today),
  ];
}
