import {
  customToleranceRaw,
  parseTolerance,
  showsPlusMinusPrefix,
  toleranceAdvice,
  toleranceInterpretation,
  toleranceUnitApplies,
  typedToleranceUnit,
  type ToleranceUnit,
} from "../lib/tolerances";
import type { PartRow } from "../types/manifest";
import { Select } from "./Select";

type ToleranceFields = Pick<PartRow, "tolerance" | "tolerance_detail" | "tolerance_value" | "tolerance_unit">;

/**
 * Freeform global tolerance. Customers can type one amount (shown with a ±),
 * different plus and minus values, a unit, or their own words. Nothing they
 * type is stripped or rejected; the helper line says how it will be read.
 */
export function ToleranceField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: ToleranceFields;
  onChange: (patch: Partial<ToleranceFields>) => void;
}) {
  const raw = customToleranceRaw(value);
  const dropdownUnit: ToleranceUnit = value.tolerance_unit ?? "in";
  const parsed = parseTolerance(raw, dropdownUnit);
  const showPrefix = showsPlusMinusPrefix(raw);
  const typedUnit = typedToleranceUnit(raw);
  const unitApplies = toleranceUnitApplies(raw);
  const advice = toleranceAdvice(parsed);
  const hintId = `${id}-hint`;
  const adviceId = `${id}-advice`;

  return (
    <div>
      <label className="block text-sm font-medium text-slate-800" htmlFor={id}>
        {label}
      </label>
      {/* Stacked on phones so freeform text like "+0.001/-0.010" has the full width. */}
      <div className="mt-1 flex flex-col gap-2 sm:flex-row">
        <span className="relative block min-w-0 flex-1">
          {showPrefix ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500"
              data-testid={`${id}-plus-minus`}
            >
              ±
            </span>
          ) : null}
          <input
            aria-describedby={advice ? `${hintId} ${adviceId}` : hintId}
            autoComplete="off"
            className={`w-full rounded-md border border-slate-300 py-2 pr-3 ${showPrefix ? "pl-8" : "pl-3"}`}
            id={id}
            maxLength={200}
            onChange={(event) =>
              // Stored exactly as typed. Older drafts kept this text in tolerance_detail, so clear it.
              onChange({ tolerance: "custom", tolerance_value: event.target.value, tolerance_detail: null })
            }
            placeholder="0.005"
            spellCheck={false}
            value={raw}
          />
        </span>
        {unitApplies ? (
          <Select
            aria-label="Tolerance unit"
            disabled={typedUnit !== null}
            onChange={(event) => onChange({ tolerance_unit: event.target.value as ToleranceUnit })}
            title={typedUnit !== null ? "Using the unit you typed" : undefined}
            value={typedUnit ?? dropdownUnit}
            wrapperClassName="sm:w-44 sm:shrink-0"
          >
            <option value="in">Inches (")</option>
            <option value="mm">Millimeters (mm)</option>
          </Select>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-slate-500" id={hintId}>
        {toleranceInterpretation(parsed)}
      </p>
      {advice ? (
        <p className="mt-1 text-xs text-amber-700" id={adviceId}>
          {advice}
        </p>
      ) : null}
    </div>
  );
}
