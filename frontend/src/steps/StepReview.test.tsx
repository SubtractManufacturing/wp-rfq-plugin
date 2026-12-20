import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { FormProvider, useForm } from "../state/FormContext";
import type { RfqFormConfig } from "../types/config";
import type { PartRow } from "../types/manifest";
import { emptyContact, emptyGlobal } from "../types/manifest";
import { StepReview } from "./StepReview";

const config: RfqFormConfig = {
  restBase: "https://example.test/wp-json/rfq/v1",
  nonce: "nonce",
  airtableEmbedUrl: "https://airtable.com/embed/app",
  internationalRfqEmail: "rfq@example.test",
  salesContactEmail: "sales@example.test",
  maxParts: 20,
  materials: [],
};

const completePart: PartRow = {
  part_id: "11111111-1111-4111-8111-111111111111",
  partFile: { file_key: "k/a.step", filename: "a.step", content_type: "application/octet-stream", status: "confirmed", progress: 100 },
  drawings: [],
  material: "Customer-supplied brass",
  tolerance: "custom",
  tolerance_detail: null,
  tolerance_value: "+0.001/-0.010",
  tolerance_unit: "in",
  threads_features: null,
  quantity: 2,
  target_unit_price: null,
  notes: null,
};

const defaultParts = [completePart];
const incompleteParts = [{ ...completePart, material: "", quantity: 0 }];

// Default must be a stable array: a fresh one each render would re-run the effect forever.
function SeedComplete({ parts = defaultParts }: { parts?: PartRow[] }) {
  const { setContact, setParts, setGlobal } = useForm();
  useEffect(() => {
    setContact({ ...emptyContact, first_name: "Ada", last_name: "Lovelace", email: "ada@example.test" });
    setParts(parts);
    setGlobal({ ...emptyGlobal, lead_time_preference: "standard", shipping_destination: { postal_code: "60601" } });
  }, [parts, setContact, setGlobal, setParts]);
  return null;
}

function renderReview(fetchMock: typeof fetch, { seed = true, parts }: { seed?: boolean; parts?: PartRow[] } = {}) {
  return render(
    <FormProvider config={config} sessionId="session-1" token="jwt">
      {seed ? <SeedComplete parts={parts} /> : null}
      <StepReview fetchImpl={fetchMock} />
    </FormProvider>,
  );
}

describe("StepReview submit feedback", () => {
  it("shows a spinner and ignores repeated clicks while the submit is in flight", async () => {
    const user = userEvent.setup();
    let resolveSubmit: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    renderReview(fetchMock as unknown as typeof fetch);

    const submit = screen.getByRole("button", { name: /submit rfq/i });
    await user.click(submit);
    await user.click(submit);
    await user.click(submit);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /submitting/i })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("spinner")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /back/i })).toBeDisabled();

    resolveSubmit(new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
    await waitFor(() => expect(screen.queryByTestId("spinner")).not.toBeInTheDocument());
  });

  it("lets the customer retry after a failed submit", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "Server error" }), { status: 500 }));
    renderReview(fetchMock as unknown as typeof fetch);

    await user.click(screen.getByRole("button", { name: /submit rfq/i }));

    const retry = await screen.findByRole("button", { name: /retry submission/i });
    expect(retry).toHaveAttribute("aria-busy", "false");
    await user.click(retry);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("shows a typed tolerance in the customer's own terms", () => {
    renderReview(vi.fn() as unknown as typeof fetch);
    expect(screen.getByText(/global tolerance: custom \(\+0\.001" \/ -0\.010"\)/i)).toBeInTheDocument();
  });

  it("lists what is missing from any step and keeps Submit unavailable until it is fixed", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    // Reached from the progress bar without finishing part details.
    renderReview(fetchMock as unknown as typeof fetch, { parts: incompleteParts });

    expect(screen.getByText("Before you can submit:")).toBeInTheDocument();
    expect(
      screen.getByText(/part 1 \(a\.step\): enter a whole-number quantity of 1 or more and choose a material\./i),
    ).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: /submit rfq/i });
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("links each missing item back to the step that owns it", async () => {
    const user = userEvent.setup();

    function StepProbe() {
      const { step } = useForm();
      return <p data-testid="step">{step}</p>;
    }

    render(
      <FormProvider config={config} sessionId="session-1" token="jwt">
        <StepReview fetchImpl={vi.fn() as unknown as typeof fetch} />
        <StepProbe />
      </FormProvider>,
    );

    expect(screen.getByText("Enter your email address.")).toBeInTheDocument();
    expect(screen.getByText("Choose a lead time preference.")).toBeInTheDocument();
    const fixLinks = screen.getAllByRole("button", { name: "Fix" });
    await user.click(fixLinks[fixLinks.length - 1] as HTMLElement);
    expect(screen.getByTestId("step")).toHaveTextContent("global");
  });

  it("explains each field the server rejected instead of a generic error", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "rfq_validation_error",
          message: "One or more fields are invalid.",
          data: { status: 400, params: { "parts.0.quantity": "Quantity must be an integer greater than or equal to 1." } },
        }),
        { status: 400 },
      ),
    );
    renderReview(fetchMock as unknown as typeof fetch);

    await user.click(screen.getByRole("button", { name: /submit rfq/i }));

    expect(await screen.findByText("Part 1 quantity: Quantity must be an integer greater than or equal to 1.")).toBeInTheDocument();
  });
});
