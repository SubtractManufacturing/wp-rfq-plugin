import { describe, expect, it } from "vitest";
import type { MaterialOption } from "../types/config";
import {
  isToleranceMissing,
  manifestToleranceForPart,
  manifestToleranceForTyped,
  normalizeTolerance,
  parseTolerance,
  showsPlusMinusPrefix,
  toleranceAdvice,
  toleranceCategoryForMaterial,
  toleranceDisplay,
  toleranceInterpretation,
  toleranceLabel,
  toleranceTierLabel,
  toleranceUnitApplies,
  typedToleranceUnit,
  type ToleranceUnit,
} from "./tolerances";

const catalog: MaterialOption[] = [
  { id: "6061", label: "6061-T6 Aluminum", aliases: ["6061"], show_in_dropdown: true, group: "Metal", type: "Aluminum" },
  { id: "abs", label: "ABS", aliases: ["abs"], show_in_dropdown: false, group: "Plastic", type: "ABS" },
];

// @covers AC-WP-034
describe("global tolerance values", () => {
  it("shows metal values in inches for metal materials", () => {
    expect(toleranceTierLabel("economy", "metal")).toBe('Economy (±0.010")');
    expect(toleranceTierLabel("standard", "metal")).toBe('Standard (±0.005")');
    expect(toleranceTierLabel("tight", "metal")).toBe('Tight (±0.003")');
  });

  it("shows plastic values in inches for plastic materials", () => {
    expect(toleranceTierLabel("economy", "plastic")).toBe('Economy (±0.020")');
    expect(toleranceTierLabel("standard", "plastic")).toBe('Standard (±0.010")');
    expect(toleranceTierLabel("tight", "plastic")).toBe('Tight (±0.005")');
  });

  it("picks the category from the catalog group, then custom-text keywords", () => {
    expect(toleranceCategoryForMaterial("6061-T6 Aluminum", catalog)).toBe("metal");
    expect(toleranceCategoryForMaterial("ABS", catalog)).toBe("plastic");
    expect(toleranceCategoryForMaterial("Customer-supplied nylon bar", catalog)).toBe("plastic");
    expect(toleranceCategoryForMaterial("Customer-supplied brass", catalog)).toBe("metal");
    expect(toleranceCategoryForMaterial("", catalog)).toBe("metal");
  });

  it("knows the current catalog groups and uses keywords for any other group", () => {
    const entry = (label: string, group: string): MaterialOption => ({
      id: label,
      label,
      aliases: [],
      show_in_dropdown: false,
      group,
      type: "Any",
    });
    const grouped = [
      entry("1018 Steel", "Steels"),
      entry("C360 Brass", "Non-Ferrous"),
      entry("Inconel 718", "Exotics"),
      entry("PPS", "Plastics"),
      entry("Cast Nylon", "Polymers"),
      entry("Monel 400", "Specialty"),
    ];

    expect(toleranceCategoryForMaterial("1018 Steel", grouped)).toBe("metal");
    expect(toleranceCategoryForMaterial("C360 Brass", grouped)).toBe("metal");
    expect(toleranceCategoryForMaterial("Inconel 718", grouped)).toBe("metal");
    expect(toleranceCategoryForMaterial("PPS", grouped)).toBe("plastic");
    expect(toleranceCategoryForMaterial("Cast Nylon", grouped)).toBe("plastic");
    expect(toleranceCategoryForMaterial("Monel 400", grouped)).toBe("metal");
  });

  it("builds the v2 manifest tolerance as the actual value, never a tier label", () => {
    expect(manifestToleranceForPart({ tolerance: "standard", material: "6061-T6 Aluminum" }, catalog)).toBe('+/- 0.005"');
    expect(manifestToleranceForPart({ tolerance: "economy", material: "ABS" }, catalog)).toBe('+/- 0.020"');
    expect(manifestToleranceForPart({ tolerance: "tight", material: "ABS" }, catalog)).toBe('+/- 0.005"');
    expect(manifestToleranceForPart({ tolerance: "precision", material: "6061-T6 Aluminum" }, catalog)).toBe('+/- 0.003"');
    expect(
      manifestToleranceForPart({ tolerance: "custom", tolerance_detail: "±0.001 on all diameters", material: "ABS" }, catalog),
    ).toBe("±0.001 on all diameters");
    // Older drafts kept catalog "Custom" text in tolerance_detail; a plain amount is still read as a number.
    expect(manifestToleranceForPart({ tolerance: "custom", tolerance_detail: "±0.001 in", material: "ABS" }, catalog)).toBe(
      '+/- 0.001"',
    );
    expect(
      manifestToleranceForPart(
        { tolerance: "custom", tolerance_value: "0.1", tolerance_unit: "mm", material: "Customer-supplied brass" },
        catalog,
      ),
    ).toBe('+/- 0.00394"');
  });

  it("labels a part tolerance and reads legacy precision as tight", () => {
    expect(toleranceLabel("standard", "ABS", catalog)).toBe('Standard (±0.010")');
    expect(toleranceLabel("precision", "6061-T6 Aluminum", catalog)).toBe('Tight (±0.003")');
    expect(toleranceLabel("custom", "ABS", catalog)).toBe("Custom");
    expect(normalizeTolerance("precision")).toBe("tight");
  });
});

const manifestFor = (raw: string, unit: ToleranceUnit = "in") => manifestToleranceForTyped(parseTolerance(raw, unit));
const displayFor = (raw: string, unit: ToleranceUnit = "in") => toleranceDisplay(parseTolerance(raw, unit));

describe("typed global tolerance", () => {
  it("reads one amount as an equal plus/minus tolerance in any common spelling", () => {
    for (const raw of ["0.005", ".005", "0.005\"", "±0.005", "± .005", "+/-0.005", "+/- 0.005 in", "+- .005", "-/+0.005", "0.005 inch", "0.005 inches", "0.005 IN.", "0.005\u201D", "plus or minus 0.005", "plus/minus .005\""]) {
      expect(manifestFor(raw), raw).toBe('+/- 0.005"');
    }
    expect(displayFor(".005")).toBe('±0.005"');
  });

  it("keeps the digits the customer typed, trailing zeros included", () => {
    expect(manifestFor("0.010")).toBe('+/- 0.010"');
    expect(manifestFor("5.")).toBe('+/- 5"');
  });

  it("uses a unit typed in the text over the dropdown, and converts it to inches", () => {
    expect(manifestFor("0.1", "mm")).toBe('+/- 0.00394"');
    expect(manifestFor("1", "mm")).toBe('+/- 0.03937"');
    expect(manifestFor("0.1mm", "in")).toBe('+/- 0.00394"');
    expect(manifestFor("0.1 millimeters", "in")).toBe('+/- 0.00394"');
    expect(manifestFor("0.005\"", "mm")).toBe('+/- 0.005"');
    expect(manifestFor("5 thou", "mm")).toBe('+/- 0.005"');
    expect(manifestFor("5 mils")).toBe('+/- 0.005"');
    expect(manifestFor("25 \u00B5m")).toBe('+/- 0.00098"');
    expect(manifestFor("25um")).toBe('+/- 0.00098"');
    expect(displayFor("0.1", "mm")).toBe("±0.1 mm");
    expect(displayFor("5 thou")).toBe("±5 thou");
    expect(typedToleranceUnit("0.1 mm")).toBe("mm");
    expect(typedToleranceUnit("25 microns")).toBe("mm");
    expect(typedToleranceUnit("5 thou")).toBe("in");
    expect(typedToleranceUnit("0.005")).toBeNull();
    expect(typedToleranceUnit("per drawing")).toBeNull();
  });

  it("reads different plus and minus values, upper limit first", () => {
    expect(manifestFor("+0.001/-0.010")).toBe('+0.001" / -0.010"');
    expect(manifestFor("+.001 / -.010\"")).toBe('+0.001" / -0.010"');
    expect(manifestFor("-0.010 +0.001")).toBe('+0.001" / -0.010"');
    expect(manifestFor("+0.001, -0.010")).toBe('+0.001" / -0.010"');
    expect(manifestFor("+0.001-0.010")).toBe('+0.001" / -0.010"');
    expect(manifestFor("+ 0.001 / - 0.010 in")).toBe('+0.001" / -0.010"');
    expect(manifestFor("+0.001 \u2212 0.010")).toBe('+0.001" / -0.010"');
    expect(manifestFor("+0.001 \u2013 0.010")).toBe('+0.001" / -0.010"');
    expect(manifestFor("plus 0.001 minus 0.010")).toBe('+0.001" / -0.010"');
    expect(manifestFor("+1/-10 thou")).toBe('+0.001" / -0.01"');
    expect(manifestFor("+0.1mm/-0.2mm")).toBe('+0.00394" / -0.00787"');
    expect(manifestFor("+0.1/-0.2", "mm")).toBe('+0.00394" / -0.00787"');
    expect(displayFor("+0.1/-0.2", "mm")).toBe("+0.1 mm / -0.2 mm");
  });

  it("handles one-sided and same-sign limits", () => {
    expect(manifestFor("+0.000/-0.005")).toBe('+0.000" / -0.005"');
    expect(manifestFor("-0/+0.005")).toBe('+0.005" / -0"');
    expect(manifestFor("+0.001/+0.003")).toBe('+0.003" / +0.001"');
    expect(toleranceInterpretation(parseTolerance("+0.001/+0.003", "in"))).toBe('Upper and lower limits: +0.003" / +0.001"');
  });

  it("collapses equal plus and minus values to the standard form", () => {
    expect(manifestFor("+0.005/-0.005")).toBe('+/- 0.005"');
  });

  it("keeps anything else exactly as typed instead of rejecting it", () => {
    for (const raw of ["per drawing", "See print", "ISO 2768-m", "+0.001/-0.010 on bore diameters", "0.005 in bores", "+0.001\" / -0.02 mm", "0.005'"]) {
      expect(manifestFor(raw), raw).toBe(raw);
      expect(displayFor(raw), raw).toBe(raw);
    }
  });

  it("labels the unit on number-only text it cannot read, so the quoter knows it", () => {
    expect(manifestFor("+1,000 -10,000")).toBe("+1,000 -10,000 (in)");
    expect(manifestFor("+0.005", "mm")).toBe("+0.005 (mm)");
    expect(displayFor("+0.005", "mm")).toBe("+0.005 (mm)");
    expect(manifestFor("0,05 mm")).toBe("0,05 mm");
  });

  it("trims surrounding whitespace but blocks only when nothing usable was typed", () => {
    expect(manifestFor("  0.005  ")).toBe('+/- 0.005"');
    expect(manifestFor("  per drawing ")).toBe("per drawing");
    for (const raw of ["", "   ", "±", "+/-", ".", "-", "/"]) {
      expect(isToleranceMissing(parseTolerance(raw, "in")), raw).toBe(true);
    }
    for (const raw of ["0", "per drawing", "+0.005", "+1,000 -10,000"]) {
      expect(isToleranceMissing(parseTolerance(raw, "in")), raw).toBe(false);
    }
  });

  it("shows the ± prefix only while the field is empty or holds a bare amount", () => {
    for (const raw of ["", "0", "0.", ".", ".00", "0.005", "0.005 ", "0.1 m", "0.1 mm", "0.005 i", "0.005 in", "0.005\"", "5 th", "5 thou"]) {
      expect(showsPlusMinusPrefix(raw), raw).toBe(true);
    }
    for (const raw of ["+", "-", "±0.005", "+/-0.005", "+0.001/", "0.005/", "per", "0.005 x", "0.005 in bores", "ISO 2768"]) {
      expect(showsPlusMinusPrefix(raw), raw).toBe(false);
    }
  });

  it("offers the unit dropdown until the customer writes words", () => {
    for (const raw of ["", "0.005", "+0.001/-0.010", "+1,000 -10,000", "0.1 m", "0.1 mm"]) {
      expect(toleranceUnitApplies(raw), raw).toBe(true);
    }
    for (const raw of ["per drawing", "0.005 on bores", "ISO 2768-m"]) {
      expect(toleranceUnitApplies(raw), raw).toBe(false);
    }
  });

  it("flags likely mistakes without blocking", () => {
    expect(toleranceAdvice(parseTolerance("0", "in"))).toMatch(/zero/);
    expect(toleranceAdvice(parseTolerance("+0/-0", "in"))).toMatch(/zero/);
    expect(toleranceAdvice(parseTolerance("5", "in"))).toMatch(/very loose tolerance \(±5"\)/);
    expect(toleranceAdvice(parseTolerance("+1/-10", "in"))).toMatch(/5 thou/);
    expect(toleranceAdvice(parseTolerance("10", "mm"))).toMatch(/0\.05 mm/);
    expect(toleranceAdvice(parseTolerance("+1,000 -10,000", "in"))).toMatch(/Commas/);
    expect(toleranceAdvice(parseTolerance("+0.005", "in"))).toMatch(/one side/);
    expect(toleranceAdvice(parseTolerance("0.005", "in"))).toBeNull();
    expect(toleranceAdvice(parseTolerance("0.1", "mm"))).toBeNull();
    expect(toleranceAdvice(parseTolerance("5 thou", "in"))).toBeNull();
    expect(toleranceAdvice(parseTolerance("per drawing", "in"))).toBeNull();
  });

  it("tells the customer how their entry was read", () => {
    expect(toleranceInterpretation(parseTolerance("0.005", "in"))).toBe('Equal plus and minus: ±0.005"');
    expect(toleranceInterpretation(parseTolerance("+0.001/-0.010", "in"))).toBe('Different plus and minus: +0.001" / -0.010"');
    expect(toleranceInterpretation(parseTolerance("per drawing", "in"))).toMatch(/exactly as typed\.$/);
    expect(toleranceInterpretation(parseTolerance("+0.005", "mm"))).toMatch(/exactly as typed, in millimeters/);
    expect(toleranceInterpretation(parseTolerance("±", "in"))).toMatch(/Add a number/);
  });
});
