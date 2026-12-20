import { useState } from "react";
import { BlockerList } from "../components/BlockerList";
import { btnPrimaryClasses, btnSecondaryClasses } from "../components/buttonStyles";
import { ChevronIcon } from "../components/ChevronIcon";
import { FieldError } from "../components/FieldError";
import { Select } from "../components/Select";
import { leadTimeOptions } from "../lib/leadTime";
import { isValidPostalCode } from "../lib/postalCode";
import { fieldIds, globalBlockers, todayUtc } from "../lib/stepBlockers";
import { useForm } from "../state/FormContext";
import type { LeadTimePreference } from "../types/manifest";

export function StepGlobal() {
  const { config, global, setGlobal, setStep } = useForm();
  const [moreDetailsOpen, setMoreDetailsOpen] = useState<boolean | null>(null);
  const moreOpen = moreDetailsOpen ?? Boolean(global.reference_number);
  const postalValid = isValidPostalCode(global.shipping_destination.postal_code);
  const needsTargetDate = global.lead_time_preference === "target_date";
  const today = todayUtc();
  const blockers = globalBlockers(global, today);
  const canContinue = blockers.length === 0;
  const targetDateInPast = needsTargetDate && global.required_delivery_date !== "" && global.required_delivery_date < today;

  return (
    <section className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-slate-950">RFQ details</h1>
        <p className="mt-2 text-sm text-slate-600">Orders outside North America should be emailed to {config.internationalRfqEmail}.</p>
      </div>
      <label className="block text-sm font-medium text-slate-800">
        Shipping ZIP or postal code
        <input
          autoComplete="postal-code"
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
          id={fieldIds.postalCode}
          onChange={(event) => setGlobal({ ...global, shipping_destination: { postal_code: event.target.value } })}
          value={global.shipping_destination.postal_code}
        />
      </label>
      <FieldError message={global.shipping_destination.postal_code && !postalValid ? "Enter a valid US ZIP or Canadian postal code." : null} />
      <label className="block text-sm font-medium text-slate-800">
        Lead time preference
        <Select
          id={fieldIds.leadTime}
          onChange={(event) => {
            const lead_time_preference = event.target.value as LeadTimePreference | "";
            setGlobal({
              ...global,
              lead_time_preference,
              required_delivery_date: lead_time_preference === "target_date" ? global.required_delivery_date : "",
            });
          }}
          value={global.lead_time_preference}
          wrapperClassName="mt-1"
        >
          <option value="">Select timing</option>
          {leadTimeOptions.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </Select>
      </label>
      {needsTargetDate ? (
        <label className="block text-sm font-medium text-slate-800">
          Target date
          <input
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
            id={fieldIds.targetDate}
            min={today}
            onChange={(event) => setGlobal({ ...global, required_delivery_date: event.target.value })}
            type="date"
            value={global.required_delivery_date}
          />
        </label>
      ) : null}
      <FieldError message={targetDateInPast ? "Choose a target date of today or later." : null} />
      <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-800">
        {/* shrink-0 keeps the long label from squeezing the box to a dot on phones. */}
        <input
          checked={global.nda_required}
          className="mt-0.5 h-4 w-4 shrink-0"
          onChange={(event) => setGlobal({ ...global, nda_required: event.target.checked })}
          type="checkbox"
        />
        <span>
          Treat as NDA - These parts will be completely excluded from posting on social media or being used in any marketing
          materials.
        </span>
      </label>
      {global.nda_required ? (
        <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-700">
          If you require a formal NDA signed by both parties before sharing any IP, please email {config.salesContactEmail}.
        </p>
      ) : null}
      <label className="block text-sm font-medium text-slate-800">
        Additional notes
        <textarea
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
          onChange={(event) => setGlobal({ ...global, notes: event.target.value || null })}
          value={global.notes ?? ""}
        />
      </label>
      <div className="border-t border-slate-200 pt-3">
        <button
          aria-controls="rfq-more-details"
          aria-expanded={moreOpen}
          className="flex items-center gap-1 text-sm font-medium text-slate-700 transition-colors duration-150 hover:text-slate-950"
          onClick={() => setMoreDetailsOpen(!moreOpen)}
          type="button"
        >
          <ChevronIcon className={`h-4 w-4 transition-transform ${moreOpen ? "rotate-180" : ""}`} />
          More details
        </button>
        {moreOpen ? (
          <div className="mt-3" id="rfq-more-details">
            <label className="block text-sm font-medium text-slate-800">
              Reference number
              <input
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
                onChange={(event) => setGlobal({ ...global, reference_number: event.target.value || null })}
                value={global.reference_number ?? ""}
              />
              <span className="mt-1 block text-xs text-slate-500">
                Optional - any reference you want us to use on quotes and other documents.
              </span>
            </label>
          </div>
        ) : null}
      </div>
      <BlockerList blockers={blockers} id="global-blockers" />
      <div className="flex flex-wrap gap-3">
        <button className={btnSecondaryClasses} onClick={() => setStep("partMeta")} type="button">
          Back
        </button>
        <button
          aria-describedby={blockers.length > 0 ? "global-blockers" : undefined}
          className={btnPrimaryClasses}
          disabled={!canContinue}
          onClick={() => setStep("review")}
          type="button"
        >
          Continue to review
        </button>
      </div>
    </section>
  );
}
