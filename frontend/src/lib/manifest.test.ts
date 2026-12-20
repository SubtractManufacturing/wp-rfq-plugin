import { describe, expect, it } from "vitest";
import { buildManifest } from "./manifest";
import { emptyContact, emptyGlobal, type PartRow } from "../types/manifest";

const confirmedPart: PartRow = {
  part_id: "part-1",
  partFile: {
    file_key: "intake/session/parts/file.step",
    filename: "file.step",
    content_type: "application/octet-stream",
    status: "confirmed",
    progress: 100,
  },
  drawings: [
    {
      file_key: "intake/session/drawings/file.pdf",
      filename: "file.pdf",
      content_type: "application/pdf",
      status: "confirmed",
      progress: 100,
    },
  ],
  material: "1018 Steel",
  tolerance: "standard",
  tolerance_detail: null,
  threads_features: null,
  quantity: 2,
  target_unit_price: null,
  notes: null,
};

describe("buildManifest", () => {
  // @covers AC-WP-004
  // @covers AC-WP-013
  it("builds the server manifest from confirmed files only", () => {
    expect(
      buildManifest("session", { ...emptyContact, first_name: "Jane", last_name: "Smith", email: "jane@example.com", company: "Acme" }, [confirmedPart], {
        ...emptyGlobal,
        required_delivery_date: "2026-08-01",
        lead_time_preference: "standard",
        shipping_destination: { postal_code: "90210" },
      }),
    ).toMatchObject({
      manifest_version: 3,
      session_id: "session",
      parts: [
        {
          part_file_key: "intake/session/parts/file.step",
          drawing_file_keys: ["intake/session/drawings/file.pdf"],
          material: "1018 Steel",
          tolerance: '+/- 0.005"',
          tolerance_detail: null,
          quantity: 2,
        },
      ],
      global: { lead_time_preference: "standard", required_delivery_date: null },
    });
  });

  // @covers AC-WP-035
  it("puts manifest_version first in the manifest", () => {
    const manifest = buildManifest("session", emptyContact, [confirmedPart], emptyGlobal);
    expect(Object.keys(manifest)[0]).toBe("manifest_version");
    expect(manifest.manifest_version).toBe(3);
  });

  it("sends a customer reference number instead of a purchase order", () => {
    const manifest = buildManifest("session", emptyContact, [confirmedPart], {
      ...emptyGlobal,
      reference_number: "JOB-42",
    });

    expect(manifest.global.reference_number).toBe("JOB-42");
    expect(manifest.global).not.toHaveProperty("po_number");
  });

  it("includes finish and plastic color selections on each part", () => {
    const manifest = buildManifest(
      "session",
      emptyContact,
      [
        {
          ...confirmedPart,
          finish: "Anodize Type II",
          finish_color: "Black",
          finish_specification: null,
          plastic_color: "Black",
        },
      ],
      emptyGlobal,
    );

    expect(manifest.parts[0]).toMatchObject({
      finish: "Anodize Type II",
      finish_color: "Black",
      finish_specification: null,
      plastic_color: "Black",
    });
  });

  it("converts a typed custom-material tolerance from millimeters to inches in the manifest", () => {
    const manifest = buildManifest(
      "session",
      emptyContact,
      [
        {
          ...confirmedPart,
          material: "Customer-supplied brass",
          tolerance: "custom",
          tolerance_detail: null,
          tolerance_value: "0.1",
          tolerance_unit: "mm",
        },
      ],
      emptyGlobal,
    );

    expect(manifest.parts[0]?.tolerance).toBe('+/- 0.00394"');
    expect(manifest.parts[0]?.tolerance_detail).toBeNull();
  });

  it("includes target date only when lead time is Meet Target Date", () => {
    expect(
      buildManifest("session", { ...emptyContact, first_name: "Jane", last_name: "Smith", email: "jane@example.com" }, [], {
        ...emptyGlobal,
        required_delivery_date: "2026-08-01",
        lead_time_preference: "target_date",
        shipping_destination: { postal_code: "90210" },
      }).global.required_delivery_date,
    ).toBe("2026-08-01");
  });

  it("includes international phone metadata in the contact section", () => {
    expect(
      buildManifest(
        "session",
        {
          ...emptyContact,
          first_name: "Jane",
          last_name: "Smith",
          email: "jane@example.com",
          phone: "07911 123456",
          phone_country: "GB",
          phone_country_code: "44",
        },
        [],
        emptyGlobal,
      ).contact,
    ).toEqual({
      first_name: "Jane",
      last_name: "Smith",
      email: "jane@example.com",
      company: null,
      phone: "7911123456",
      phone_country_code: "44",
      job_title: null,
    });
  });

  it("omits unconfirmed parts and keeps custom tolerance details", () => {
    const customPart: PartRow = {
      ...confirmedPart,
      part_id: "part-2",
      partFile: {
        file_key: "",
        filename: "pending.step",
        content_type: "application/octet-stream",
        status: "pending",
        progress: 0,
      },
      tolerance: "custom",
      tolerance_detail: "±0.001 on all diameters",
    };

    const manifest = buildManifest(
      "session",
      emptyContact,
      [confirmedPart, customPart],
      emptyGlobal,
    );

    expect(manifest.parts).toHaveLength(1);
    expect(manifest.parts[0]?.tolerance_detail).toBeNull();

    const customOnly = buildManifest(
      "session",
      emptyContact,
      [{ ...customPart, partFile: confirmedPart.partFile }],
      emptyGlobal,
    );
    // In v2 the custom tolerance text itself is sent as the tolerance, verbatim.
    expect(customOnly.parts[0]?.tolerance).toBe("±0.001 on all diameters");
    expect(customOnly.parts[0]?.tolerance_detail).toBeNull();
  });

  it("sends typed tolerances as actual tolerance strings without changing the manifest version", () => {
    const typed = (tolerance_value: string, tolerance_unit: "in" | "mm" = "in") =>
      buildManifest("session", emptyContact, [{ ...confirmedPart, tolerance: "custom", tolerance_value, tolerance_unit }], emptyGlobal)
        .parts[0]?.tolerance;

    expect(typed("+0.001/-0.010")).toBe('+0.001" / -0.010"');
    expect(typed("+0.02/-0.05", "mm")).toBe('+0.00079" / -0.00197"');
    expect(typed("per drawing")).toBe("per drawing");
    expect(typed("+1,000 -10,000")).toBe("+1,000 -10,000 (in)");
    expect(buildManifest("session", emptyContact, [confirmedPart], emptyGlobal).manifest_version).toBe(3);
  });

  it("defaults missing part file keys to an empty string in the manifest", () => {
    const partWithoutKey: PartRow = {
      ...confirmedPart,
      partFile: {
        filename: "file.step",
        content_type: "application/octet-stream",
        status: "confirmed",
        progress: 100,
      } as PartRow["partFile"],
    };

    const manifest = buildManifest("session", emptyContact, [partWithoutKey], emptyGlobal);

    expect(manifest.parts).toHaveLength(1);
    expect(manifest.parts[0]?.part_file_key).toBe("");
  });
});
