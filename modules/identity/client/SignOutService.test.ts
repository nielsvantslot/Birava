import { describe, expect, it } from "vitest";
import { SignOutService } from "./SignOutService";

const ok = async () => ({ ok: true });

describe("SignOutService.signOut", () => {
  it("releases the push subscription before ending the session", async () => {
    const calls: string[] = [];
    const service = new SignOutService(
      { unsubscribe: async () => void calls.push("push") },
      async () => {
        calls.push("logout");
        return { ok: true };
      }
    );
    expect(await service.signOut()).toBe(true);
    expect(calls).toEqual(["push", "logout"]);
  });

  it("still signs out when releasing push fails", async () => {
    const service = new SignOutService({ unsubscribe: () => Promise.reject(new Error("offline")) }, ok);
    expect(await service.signOut()).toBe(true);
  });

  it("still signs out when releasing push hangs", async () => {
    const service = new SignOutService({ unsubscribe: () => new Promise(() => {}) }, ok, 5);
    expect(await service.signOut()).toBe(true);
  });

  it("reports failure when the logout request fails or is refused", async () => {
    const push = { unsubscribe: async () => {} };
    expect(await new SignOutService(push, () => Promise.reject(new TypeError("Failed to fetch"))).signOut()).toBe(false);
    expect(await new SignOutService(push, async () => ({ ok: false })).signOut()).toBe(false);
  });
});
