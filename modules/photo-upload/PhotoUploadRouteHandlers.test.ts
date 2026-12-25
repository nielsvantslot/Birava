import { describe, expect, it, vi } from "vitest";
import { PhotoNotFoundError } from "./Errors/PhotoNotFoundError";
import { PhotoUploadRouteError } from "./Errors/PhotoUploadRouteError";
import { UnreadablePhotoError } from "./Errors/UnreadablePhotoError";
import { PhotoUploadRouteHandlers } from "./PhotoUploadRouteHandlers";
import type { IPhotoUploadService } from "./services/IPhotoUploadService";

const request = new Request("http://localhost/");
const file = new File(["x"], "p.jpg", { type: "image/jpeg" });

function failingWith(error: Error) {
  const fail = vi.fn().mockRejectedValue(error);
  const service = { processAndStore: fail, finalizeDirectUpload: fail } as unknown as IPhotoUploadService;
  return {
    upload: () => PhotoUploadRouteHandlers.upload(service, { file, request, ownerId: "u1" }),
    finalize: () => PhotoUploadRouteHandlers.finalize(service, { url: "raw", request, ownerId: "u1" }),
  };
}

describe("PhotoUploadRouteHandlers failures", () => {
  it("answers 400 when the photo itself was rejected", async () => {
    const { upload, finalize } = failingWith(new UnreadablePhotoError("Bad photo"));
    await expect(upload()).rejects.toMatchObject({ status: 400, message: "Bad photo" });
    await expect(finalize()).rejects.toMatchObject({ status: 400, message: "Bad photo" });
  });

  it("lets a storage fault through as unexpected, so the client knows a retry can work", async () => {
    const { upload, finalize } = failingWith(new Error("storage down"));
    await expect(upload()).rejects.not.toBeInstanceOf(PhotoUploadRouteError);
    await expect(finalize()).rejects.not.toBeInstanceOf(PhotoUploadRouteError);
  });

  it("treats a raw upload it cannot read back as a storage fault: a retry uploads it again", async () => {
    const error = await failingWith(new PhotoNotFoundError("Upload not found.")).finalize().catch((e: unknown) => e);
    expect(error).toMatchObject({ message: "Couldn't read the raw upload back from storage." });
    expect(error).not.toBeInstanceOf(PhotoNotFoundError);
  });
});
