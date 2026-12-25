import { describe, expect, it } from "vitest";
import photoLoader from "./imageLoader";

describe("photoLoader", () => {
  it("adds the width to a plain and to an already versioned URL", () => {
    expect(photoLoader({ src: "/api/photos/e1", width: 480 })).toBe("/api/photos/e1?w=480");
    expect(photoLoader({ src: "/api/photos/e1?v=abc", width: 480 })).toBe("/api/photos/e1?v=abc&w=480");
  });
});
