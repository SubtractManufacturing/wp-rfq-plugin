import { ApiError } from "../types/api";

const FIELD_LABELS: Record<string, string> = {
  first_name: "First name",
  last_name: "Last name",
  email: "Email",
  company: "Company",
  phone: "Phone",
  phone_country_code: "Phone country",
  job_title: "Job title",
  "global.shipping_destination": "Shipping ZIP or postal code",
  "global.shipping_destination.postal_code": "Shipping ZIP or postal code",
  "global.lead_time_preference": "Lead time",
  "global.required_delivery_date": "Target date",
  "global.reference_number": "Reference number",
  "global.notes": "Additional notes",
  "global.nda_required": "NDA",
};

const PART_FIELD_LABELS: Record<string, string> = {
  material: "material",
  tolerance: "tolerance",
  tolerance_detail: "tolerance",
  quantity: "quantity",
  target_unit_price: "target price",
  finish: "finish",
  finish_color: "finish color",
  finish_specification: "finish description",
  plastic_color: "plastic color",
  notes: "notes",
  threads_features: "threads/features",
  part_file_key: "file",
  drawing_file_keys: "supporting files",
};

/** Human label for a server field key such as `contact.email` or `parts.1.quantity`. */
export function fieldLabel(key: string): string {
  const part = key.match(/^parts\.(\d+)(?:\.([a-z_]+))?/);
  if (part) {
    const number = Number(part[1]) + 1;
    const field = part[2] ? PART_FIELD_LABELS[part[2]] ?? part[2].replace(/_/g, " ") : null;
    return field ? `Part ${number} ${field}` : `Part ${number}`;
  }
  const bare = key.replace(/^contact\./, "");
  return FIELD_LABELS[key] ?? FIELD_LABELS[bare] ?? bare.replace(/^global\./, "").replace(/[._]/g, " ");
}

/**
 * The server's per-field reasons as readable lines, e.g.
 * "Email: A valid email address is required." Empty when it sent none.
 */
export function apiFieldMessages(error: unknown): string[] {
  if (!(error instanceof ApiError)) {
    return [];
  }
  return Object.entries(error.fields).map(([key, message]) => `${fieldLabel(key)}: ${message}`);
}
