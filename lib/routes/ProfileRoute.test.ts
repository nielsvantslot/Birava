import { describe, expect, it } from "vitest";
import { decodeUsernameParam } from "@/lib/utils";
import { ProfileRoute } from "./ProfileRoute";

describe("ProfileRoute", () => {
  it("keeps a username with reserved characters in one path segment", () => {
    for (const username of ["a/b", "what?", "no#1", "100%", "jan de vries"]) {
      const url = new URL(ProfileRoute.followers(username), "https://birava.test");
      expect(url.search + url.hash).toBe("");
      const segments = url.pathname.split("/");
      expect(segments).toHaveLength(4);
      expect(decodeUsernameParam(segments[2]!)).toBe(username);
    }
  });

  it("leaves a plain username readable", () => {
    expect(ProfileRoute.page("sanne_b")).toBe("/profile/sanne_b");
    expect(ProfileRoute.following("sanne_b")).toBe("/profile/sanne_b/following");
  });
});
