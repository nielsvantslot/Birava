import { describe, expect, it } from "vitest";
import { StoredUrlVersion, avatarSrc, drinkPhotoSrc } from "./utils";

const STORED = "https://store.private.blob.vercel-storage.com/avatars/u1/0b6f.webp";

describe("media URLs", () => {
  it("stay as they were without a stored URL", () => {
    expect(avatarSrc("u1")).toBe("/api/avatars/u1");
    expect(drinkPhotoSrc("e1")).toBe("/api/photos/e1");
    expect(drinkPhotoSrc("e1", "thumb")).toBe("/api/photos/e1?size=thumb");
  });

  it("change when the stored file does, and only then", () => {
    expect(avatarSrc("u1", STORED)).toBe(avatarSrc("u1", STORED));
    expect(avatarSrc("u1", STORED)).not.toBe(avatarSrc("u1", STORED.replace("0b6f", "0b6e")));
    const v = StoredUrlVersion.of(STORED);
    expect(drinkPhotoSrc("e1", undefined, STORED)).toBe(`/api/photos/e1?v=${v}`);
    expect(drinkPhotoSrc("e1", "thumb", STORED)).toBe(`/api/photos/e1?size=thumb&v=${v}`);
  });

  it("carry a short token that reveals nothing of the stored URL", () => {
    expect(StoredUrlVersion.of(STORED)).toMatch(/^[0-9a-z]{1,11}$/);
  });
});
