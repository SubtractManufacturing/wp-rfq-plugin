import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { describe, expect, it } from "vitest";
import { FormProvider, useForm } from "../state/FormContext";
import type { RfqFormConfig } from "../types/config";
import { emptyGlobal } from "../types/manifest";
import { StepGlobal } from "./StepGlobal";

const config: RfqFormConfig = {
  restBase: "https://example.test/wp-json/rfq/v1",
  nonce: "nonce",
  airtableEmbedUrl: "",
  internationalRfqEmail: "large-rfq@example.test",
  salesContactEmail: "sales@example.test",
  maxParts: 20,
  materials: [],
};

function Seed({ referenceNumber }: { referenceNumber: string | null }) {
  const { setGlobal } = useForm();
  useEffect(() => {
    setGlobal({ ...emptyGlobal, reference_number: referenceNumber });
  }, [referenceNumber, setGlobal]);
  return null;
}

describe("StepGlobal reference number", () => {
  it("hides the reference number behind a More details toggle placed after notes", async () => {
    const user = userEvent.setup();
    render(
      <FormProvider config={config}>
        <StepGlobal />
      </FormProvider>,
    );

    expect(screen.queryByLabelText(/purchase order/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/reference number/i)).not.toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: "More details" });
    const notes = screen.getByLabelText("Additional notes");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(notes.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const field = screen.getByLabelText(/reference number/i);
    expect(field).toBeInTheDocument();
    expect(screen.getByText(/quotes and other documents/i)).toBeInTheDocument();

    await user.type(field, "JOB-42");
    expect(field).toHaveValue("JOB-42");

    await user.click(toggle);
    expect(screen.queryByLabelText(/reference number/i)).not.toBeInTheDocument();
  });

  it("starts expanded when a reference number is already set", () => {
    render(
      <FormProvider config={config}>
        <Seed referenceNumber="JOB-42" />
        <StepGlobal />
      </FormProvider>,
    );

    expect(screen.getByRole("button", { name: "More details" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText(/reference number/i)).toHaveValue("JOB-42");
  });
});

describe("StepGlobal navigation", () => {
  // @covers AC-WP-036
  it("goes back to part details even before the RFQ details are complete", async () => {
    const user = userEvent.setup();

    function StepProbe() {
      const { step } = useForm();
      return <p data-testid="step">{step}</p>;
    }

    render(
      <FormProvider config={config}>
        <StepGlobal />
        <StepProbe />
      </FormProvider>,
    );

    expect(screen.getByRole("button", { name: "Continue to review" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("step")).toHaveTextContent("partMeta");
  });

  it("lists what is missing and flags a target date in the past", async () => {
    const user = userEvent.setup();
    render(
      <FormProvider config={config}>
        <StepGlobal />
      </FormProvider>,
    );

    const continueButton = screen.getByRole("button", { name: "Continue to review" });
    expect(continueButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Enter the shipping ZIP or postal code." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose a lead time preference." })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Choose a lead time preference." }));
    expect(screen.getByLabelText(/lead time preference/i)).toHaveFocus();

    await user.type(screen.getByLabelText(/shipping zip/i), "60601");
    await user.selectOptions(screen.getByLabelText(/lead time preference/i), "target_date");
    expect(screen.getByRole("button", { name: "Choose a target date." })).toBeInTheDocument();

    const date = screen.getByLabelText(/target date/i);
    await user.type(date, "2020-01-01");
    expect(screen.getAllByText("Choose a target date of today or later.").length).toBeGreaterThan(0);
    expect(continueButton).toBeDisabled();

    await user.clear(date);
    await user.type(date, "2999-01-01");
    expect(continueButton).toBeEnabled();
  });
});
