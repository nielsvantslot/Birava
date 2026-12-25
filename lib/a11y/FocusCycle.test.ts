import { describe, expect, it } from "vitest";
import { FocusCycle } from "./FocusCycle";

describe("FocusCycle.target", () => {
  it("wraps from the last element to the first, and back", () => {
    expect(FocusCycle.target(3, 2, false)).toBe(0);
    expect(FocusCycle.target(3, 0, true)).toBe(2);
  });

  it("leaves a move inside the dialog to the browser", () => {
    expect(FocusCycle.target(3, 0, false)).toBeNull();
    expect(FocusCycle.target(3, 2, true)).toBeNull();
  });

  it("pulls focus in when it is not on one of the dialog's elements", () => {
    expect(FocusCycle.target(3, -1, false)).toBe(0);
    expect(FocusCycle.target(3, -1, true)).toBe(2);
  });
});
