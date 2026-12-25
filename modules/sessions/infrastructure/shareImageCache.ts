import { randomUUID } from "crypto";
import { StreamBufferConverter } from "@/modules/photo-upload/StreamBufferConverter";
import { StorageAdapterFactory } from "@/modules/media/server/storageAdapterFactory";

/**
 * Composition root for caching rendered session share images (see
 * app/api/sessions/[id]/share-image/route.ts). Reuses the same storage
 * backend as check-in photos (modules/media/server/photoUpload.ts, via StorageAdapterFactory)
 * as its own storage, since share images have none of the resize/HEIC/LQIP
 * needs PhotoUploadService exists for; this just needs put/get/del of an
 * already-finished image buffer.
 */
const storage = StorageAdapterFactory.create();
const KEY_PREFIX = "share-images";

function imageFile(buffer: Buffer, name: string, type: string): File {
  return new File([Uint8Array.from(buffer)], name, { type });
}

/**
 * Persists both rendered variants under a key of their own. A fixed
 * per-session key can't be written twice (Vercel Blob refuses to overwrite),
 * so after the first edit no render was ever cached again. The replaced
 * render is no longer referenced by any session, and cleanupOrphanedBlobs
 * removes it.
 *
 * Opaque is stored as JPEG, not the PNG next/og's ImageResponse produces it
 * as — a rasterized basemap composited into the card makes PNG's lossless
 * encoding balloon to multiple MB, which dominates the share sheet's
 * "Preparing…" time on a real network far more than server render cost does.
 * Transparent has no basemap (route line only) and needs its alpha channel,
 * so it stays PNG — it's already tiny (route.tsx does the JPEG re-encode
 * before calling store, this just labels the two differently).
 */
async function store(
  sessionId: string,
  opaque: Buffer,
  transparent: Buffer
): Promise<{ opaqueUrl: string; transparentUrl: string }> {
  const key = `${KEY_PREFIX}/${sessionId}/${randomUUID()}`;
  const [{ url: opaqueUrl }, { url: transparentUrl }] = await Promise.all([
    storage.put(`${key}/opaque.jpg`, imageFile(opaque, "opaque.jpg", "image/jpeg")),
    storage.put(
      `${key}/transparent.png`,
      imageFile(transparent, "transparent.png", "image/png")
    ),
  ]);
  return { opaqueUrl, transparentUrl };
}

async function read(url: string): Promise<Buffer | null> {
  const stored = await storage.get(url);
  if (!stored) return null;
  return StreamBufferConverter.toBuffer(stored.stream);
}

/**
 * Best-effort delete for a session whose cache will never be regenerated
 * (its DrinkSession row is being deleted or merged away). Ordinary
 * invalidation just nulls the DB fields and leaves the old render to
 * cleanupOrphanedBlobs.
 */
async function remove(url: string | null | undefined): Promise<void> {
  if (!url) return;
  await storage.del(url);
}

export const shareImageCache = { store, read, remove };
