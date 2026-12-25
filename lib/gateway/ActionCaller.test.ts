import { describe, expect, it } from "vitest";
import { ActionCaller } from "./ActionCaller";

describe("ActionCaller.run", () => {
  it("passes a result through untouched", async () => {
    expect(await ActionCaller.run(async () => ({ count: 2 }))).toEqual({ count: 2 });
    expect(await ActionCaller.run(async () => ({ error: "No." }))).toEqual({ error: "No." });
  });

  it("turns an action that returns nothing into an empty success", async () => {
    expect(await ActionCaller.run(async () => {})).toEqual({});
  });

  it("turns a rejection into an error result instead of letting it reach the error boundary", async () => {
    const result = await ActionCaller.run(async (): Promise<{ error?: string }> => {
      throw new TypeError("Failed to fetch");
    });
    expect(result.error).toBe(ActionCaller.FAILED_MESSAGE);
  });

  it("lets Next's own redirect and notFound throws through", async () => {
    const redirect = Object.assign(new Error("redirect"), { digest: "NEXT_REDIRECT;push;/login;307;" });
    await expect(
      ActionCaller.run(async () => {
        throw redirect;
      })
    ).rejects.toBe(redirect);
  });
});
