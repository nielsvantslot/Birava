import { beforeEach, describe, expect, it, vi } from "vitest";
import convert from "heic-convert";
import { PhotoTooLargeError } from "../Errors/PhotoTooLargeError";
import { UnreadablePhotoError } from "../Errors/UnreadablePhotoError";
import { SharpImageProcessor } from "./SharpImageProcessor";

vi.mock("heic-convert", () => ({ default: vi.fn() }));

const processor = new SharpImageProcessor({ maxDimension: 100, quality: 80, maxInputBytes: 10 });
const heic = (bytes: number) => new File([new Uint8Array(bytes)], "photo.heic", { type: "image/heic" });

describe("SharpImageProcessor.processUpload", () => {
  beforeEach(() => {
    vi.mocked(convert).mockReset();
  });

  it("refuses an oversized HEIC without decoding it", async () => {
    await expect(processor.processUpload(heic(11))).rejects.toBeInstanceOf(PhotoTooLargeError);
    expect(convert).not.toHaveBeenCalled();
  });

  it("calls a HEIC that can't be decoded unreadable, not a server fault", async () => {
    vi.mocked(convert).mockRejectedValue(new Error("bad heic"));
    await expect(processor.processUpload(heic(5))).rejects.toBeInstanceOf(UnreadablePhotoError);
  });
});
