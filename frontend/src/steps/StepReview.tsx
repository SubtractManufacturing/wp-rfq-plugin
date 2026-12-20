import { useRef, useState, type ReactNode } from "react";
import { apiFetch } from "../api/client";
import { BlockerList, focusField } from "../components/BlockerList";
import { btnPrimaryClasses, btnSecondaryClasses, btnTextLinkClasses } from "../components/buttonStyles";
import { FieldError } from "../components/FieldError";
import { Spinner } from "../components/Spinner";
import { apiFieldMessages } from "../lib/apiErrors";
import { buildManifest } from "../lib/manifest";
import { allBlockers, type Blocker } from "../lib/stepBlockers";
import { formatPhoneSummary } from "../lib/phone";
import { useForm } from "../state/FormContext";
import type { SubmitResponse } from "../types/api";
import { leadTimeLabels } from "../lib/leadTime";
import { parsePartTolerance, toleranceDisplay, toleranceLabel } from "../lib/tolerances";
import type { StepId } from "../types/manifest";

export function StepReview({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const {
    config,
    contact,
    global,
    parts,
    sessionId,
    setReceiptNumber,
    setStep,
    setSubmitError,
    submitError,
    token,
  } = useForm();

  const [submitting, setSubmitting] = useState(false);
  const [submitFieldErrors, setSubmitFieldErrors] = useState<string[]>([]);
  // Steps can be reached out of order from the progress bar, so check everything before submitting.
  const blockers = allBlockers(contact, parts, global, config.materials);
  // Ref guard: state updates are async, so rapid double-clicks could otherwise slip through.
  const submittingRef = useRef(false);

  const submit = async () => {
    if (submittingRef.current || blockers.length > 0) {
      return;
    }

    if (!sessionId || !token) {
      setSubmitError("Session expired. Return to contact and continue again.");
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    const manifest = buildManifest(sessionId, contact, parts, global, config.materials);
    try {
      const response = await apiFetch<SubmitResponse>(`/sessions/${sessionId}/submit`, {
        method: "POST",
        token,
        fetchImpl,
        body: manifest,
      });
      setSubmitError(null);
      setSubmitFieldErrors([]);
      setReceiptNumber(response.receipt_number);
    } catch (error) {
      setSubmitFieldErrors(apiFieldMessages(error));
      setSubmitError(error instanceof Error ? error.message : "Submission failed. Please retry.");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const edit = (step: StepId) => () => setStep(step);
  const fixBlocker = (blocker: Blocker) => {
    setStep(blocker.step);
    // Wait for the step to render before focusing its field.
    requestAnimationFrame(() => focusField(blocker.targetId));
  };

  return (
    <section className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-slate-950">Review and submit</h1>
        <p className="mt-2 text-sm text-slate-600">Confirm your RFQ details before submitting.</p>
      </div>

      <ReviewSection onEdit={edit("contact")} title="Contact">
        <p>{contact.first_name} {contact.last_name}</p>
        <p>{contact.email}</p>
        {contact.company ? <p>{contact.company}</p> : null}
        {contact.phone ? <p>{formatPhoneSummary(contact.phone, contact.phone_country)}</p> : null}
      </ReviewSection>

      <ReviewSection onEdit={edit("uploads")} title="Parts">
        {parts.map((part, index) => (
          <div className="mt-3 border-t border-slate-100 pt-3 first:mt-0 first:border-t-0 first:pt-0" key={part.part_id}>
            <p className="break-all font-medium text-slate-900">
              <span className="mr-2 text-slate-400">{index + 1}.</span>
              {part.partFile?.filename ?? `Part ${index + 1}`}
            </p>
            <p>Drawings: {part.drawings.filter((drawing) => drawing.status === "confirmed").map((drawing) => drawing.filename).join(", ") || "None"}</p>
            <p>Material: {part.material}</p>
            {part.plastic_color ? <p>Plastic color: {part.plastic_color}</p> : null}
            {part.finish ? (
              <p>
                Finish: {part.finish}
                {part.finish_color ? ` - ${part.finish_color}` : ""}
                {part.finish_specification ? ` - ${part.finish_specification}` : ""}
              </p>
            ) : null}
            <p>
              Global tolerance: {toleranceLabel(part.tolerance, part.material, config.materials)}
              {part.tolerance === "custom" && toleranceDisplay(parsePartTolerance(part))
                ? ` (${toleranceDisplay(parsePartTolerance(part))})`
                : ""}
            </p>
            <p>Quantity: {part.quantity}</p>
            {part.threads_features ? <p>Threads/features: {part.threads_features}</p> : null}
            {part.target_unit_price !== null ? <p>Target unit price: ${part.target_unit_price.toFixed(2)}</p> : null}
            {part.notes ? <p>Notes: {part.notes}</p> : null}
          </div>
        ))}
      </ReviewSection>

      <ReviewSection onEdit={edit("global")} title="RFQ details">
        <p>Shipping postal code: {global.shipping_destination.postal_code}</p>
        <p>Lead time: {global.lead_time_preference ? leadTimeLabels[global.lead_time_preference] : "-"}</p>
        {global.lead_time_preference === "target_date" && global.required_delivery_date ? (
          <p>Target date: {global.required_delivery_date}</p>
        ) : null}
        {global.reference_number ? <p>Reference number: {global.reference_number}</p> : null}
        <p>NDA required: {global.nda_required ? "Yes" : "No"}</p>
        {global.notes ? <p>Notes: {global.notes}</p> : null}
      </ReviewSection>

      <BlockerList
        actionLabel="Fix"
        blockers={blockers}
        id="review-blockers"
        onSelect={fixBlocker}
        title="Before you can submit:"
      />
      <FieldError message={submitError} />
      {submitError && submitFieldErrors.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-red-700">
          {submitFieldErrors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      ) : null}
      {submitError ? (
        <p className="text-sm text-slate-600">Submission failed, but your work is saved. Retry submission without re-uploading files.</p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <button
          className={`${btnSecondaryClasses} disabled:cursor-not-allowed disabled:opacity-50`}
          disabled={submitting}
          onClick={() => setStep("global")}
          type="button"
        >
          Back
        </button>
        {/* aria-disabled (not disabled) keeps the button dark while busy, so it reads as "working", not "unavailable". */}
        <button
          aria-busy={submitting}
          aria-describedby={blockers.length > 0 ? "review-blockers" : undefined}
          aria-disabled={submitting}
          className={`${btnPrimaryClasses} inline-flex items-center gap-2${submitting ? " cursor-wait" : ""}`}
          disabled={blockers.length > 0 && !submitting}
          onClick={() => void submit()}
          type="button"
        >
          {submitting ? <Spinner /> : null}
          {submitting ? "Submitting…" : submitError ? "Retry Submission" : "Submit RFQ"}
        </button>
      </div>
    </section>
  );
}

function ReviewSection({
  title,
  onEdit,
  children,
}: {
  title: string;
  onEdit: () => void;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-slate-200 p-4 text-sm text-slate-700">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        <button className={btnTextLinkClasses} onClick={onEdit} type="button">
          Edit
        </button>
      </div>
      <div className="mt-3 space-y-1">{children}</div>
    </div>
  );
}
