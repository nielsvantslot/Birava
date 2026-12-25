import { z } from "zod";
import crypto from "crypto";
import { ApiError } from "@/lib/gateway/ApiError";
import { gateway } from "@/modules/identity/server/gateway";
import { avatarPhotoService } from "@/modules/media/server/avatarPhoto";
import { StoredUrlVersion } from "@/lib/utils";
import { getViewableAvatarUrl } from "@/modules/identity/server/userQueries";

// Avatars are stored private (mirrors check-in photos, /api/photos/[entryId])
// — a browser can't fetch a private blob directly, so every <img> renders
// through this proxy instead of the raw stored URL (see lib/utils.ts's
// avatarSrc). The path is permanent per user and its content changes on every
// re-upload, so only a request naming the current version (`?v=`, see
// StoredUrlVersion) may be kept — anything else gets `no-cache`, which forces
// a conditional revalidation on every request (cheap: a 304 via the ETag below
// when nothing changed) instead of silently serving a stale avatar for a year.
const VERSIONED_CACHE_CONTROL = "private, max-age=31536000, immutable";
const UNVERSIONED_CACHE_CONTROL = "private, no-cache";

export const GET = gateway.route.authed(
  { name: "avatars.get", params: z.object({ userId: z.string().min(1) }), query: z.object({ v: z.string().optional() }) },
  async ({ request, input }) => {
    const { userId } = input.params;

    const avatarUrl = await getViewableAvatarUrl(userId);
    if (!avatarUrl) throw ApiError.notFound();
    const cacheControl = input.query.v === StoredUrlVersion.of(avatarUrl) ? VERSIONED_CACHE_CONTROL : UNVERSIONED_CACHE_CONTROL;

    const etag = `"${crypto.createHash("sha1").update(avatarUrl).digest("hex")}"`;
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, "Cache-Control": cacheControl },
      });
    }

    const photo = await avatarPhotoService.read(avatarUrl);
    if (!photo) throw ApiError.notFound();

    return new Response(photo.stream, {
      headers: {
        "Content-Type": photo.contentType,
        "Cache-Control": cacheControl,
        ETag: etag,
      },
    });
  }
);
