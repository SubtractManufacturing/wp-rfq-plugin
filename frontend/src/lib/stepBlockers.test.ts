import { describe, expect, it } from "vitest";
import type { PartRow } from "../types/manifest";
import { emptyContact, emptyGlobal } from "../types/manifest";
import { contactBlockers, globalBlockers, isValidEmail, partMetaBlockers, uploadBlockers } from "./stepBlockers";

const confirmed = (filename: string) => ({
  file_key: `k/${filename}`,
  filename,
  content_type: "application/octet-stream",
  status: "confirmed" as const,
  progress: 100,
});

const part = (overrides: Partial<PartRow> = {}): PartRow => ({
  part_id: "p1",
  partFile: confirmed("a.step"),
  drawings: [],
  material: "Customer-supplied brass",
  tolerance: "custom",
  tolerance_detail: null,
  tolerance_value: "0.005",
  tolerance_unit: "in",
  threads_features: null,
  quantity: 1,
  target_unit_price: null,
  notes: null,
  ...overrides,
});

describe("step blockers", () => {
  it("checks email the way the server does for common typos", () => {
    expect(isValidEmail("jane@example.com")).toBe(true);
    expect(isValidEmail(" jane@example.co.uk ")).toBe(true);
    for (const bad of ["jane", "jane@", "jane@example", "jane @example.com", "@example.com", "jane@example."]) {
      expect(isValidEmail(bad), bad).toBe(false);
    }
  });

  it("explains each missing contact field and a bad optional phone", () => {
    expect(contactBlockers(emptyContact).map((b) => b.message)).toEqual([
      "Enter your first name.",
      "Enter your last name.",
      "Enter your email address.",
    ]);
    const phone = contactBlockers({ ...emptyContact, first_name: "A", last_name: "B", email: "a@b.co", phone: "555" });
    expect(phone).toHaveLength(1);
    expect(phone[0]?.message).toMatch(/phone is optional/i);
  });

  it("explains upload blockers", () => {
    expect(uploadBlockers([]).map((b) => b.message)).toEqual(["Upload at least one part file."]);
    const uploading = part({ partFile: { ...confirmed("a.step"), status: "uploading" } });
    const drawing = { ...confirmed("d.pdf"), status: "pending" as const };
    expect(uploadBlockers([{ ...uploading, drawings: [drawing] }])[0]?.message).toBe("Wait for 2 uploads to finish.");
    const failed = part({ partFile: { ...confirmed("bad.step"), status: "error" } });
    expect(uploadBlockers([failed]).map((b) => b.message)).toEqual(["bad.step didn't upload. Retry it or remove it."]);
    expect(uploadBlockers([part()])).toEqual([]);
  });

  it("groups part problems into one line per part", () => {
    const blockers = partMetaBlockers(
      [
        part({ quantity: 0, material: "" }),
        part({ part_id: "p2", partFile: confirmed("b.step"), tolerance_value: "  " }),
        part({ part_id: "p3", partFile: confirmed("c.step"), tolerance_value: "per drawing", finish: "Other: specify" }),
        part({ part_id: "p4", partFile: confirmed("d.step"), quantity: 2.5 }),
      ],
      [],
      { p2: "Enter a valid price of 0 or greater." },
    );
    expect(blockers.map((b) => b.message)).toEqual([
      "Part 1 (a.step): enter a whole-number quantity of 1 or more and choose a material.",
      "Part 2 (b.step): enter a global tolerance and fix the target price.",
      "Part 3 (c.step): describe the finish you need.",
      "Part 4 (d.step): enter a whole-number quantity of 1 or more.",
    ]);
    expect(blockers[1]?.targetId).toBe("rfq-tolerance-p2");
  });

  it("does not ask for a typed tolerance when a catalog tier is chosen", () => {
    const catalog = [{ id: "6061", label: "6061", aliases: [], show_in_dropdown: true, group: "Metal" }];
    expect(partMetaBlockers([part({ material: "6061", tolerance: "standard", tolerance_value: null })], catalog)).toEqual([]);
  });

  it("explains RFQ detail blockers, comparing target dates the way the server does", () => {
    expect(globalBlockers(emptyGlobal, "2026-12-19").map((b) => b.message)).toEqual([
      "Enter the shipping ZIP or postal code.",
      "Choose a lead time preference.",
    ]);
    const base = { ...emptyGlobal, shipping_destination: { postal_code: "6060" }, lead_time_preference: "target_date" as const };
    expect(globalBlockers(base, "2026-12-19").map((b) => b.message)).toEqual([
      "Enter a valid US ZIP or Canadian postal code.",
      "Choose a target date.",
    ]);
    const past = { ...base, shipping_destination: { postal_code: "K1A 0B1" }, required_delivery_date: "2026-12-18" };
    expect(globalBlockers(past, "2026-12-19").map((b) => b.message)).toEqual(["Choose a target date of today or later."]);
    expect(globalBlockers({ ...past, required_delivery_date: "2026-12-19" }, "2026-12-19")).toEqual([]);
  });
});
