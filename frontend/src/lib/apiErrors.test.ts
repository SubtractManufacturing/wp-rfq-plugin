import { describe, expect, it } from "vitest";
import { ApiError } from "../types/api";
import { apiFieldMessages, fieldLabel } from "./apiErrors";

describe("API field errors", () => {
  it("labels server field keys in plain words", () => {
    expect(fieldLabel("email")).toBe("Email");
    expect(fieldLabel("contact.email")).toBe("Email");
    expect(fieldLabel("parts.0.quantity")).toBe("Part 1 quantity");
    expect(fieldLabel("parts.2.target_unit_price")).toBe("Part 3 target price");
    expect(fieldLabel("parts.1")).toBe("Part 2");
    expect(fieldLabel("global.shipping_destination.postal_code")).toBe("Shipping ZIP or postal code");
    expect(fieldLabel("global.something_new")).toBe("something new");
  });

  it("turns an ApiError's fields into readable lines", () => {
    const error = new ApiError("One or more fields are invalid.", "rfq_validation_error", 400, {
      email: "A valid email address is required.",
    });
    expect(apiFieldMessages(error)).toEqual(["Email: A valid email address is required."]);
    expect(apiFieldMessages(new Error("boom"))).toEqual([]);
  });
});
