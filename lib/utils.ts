import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function generateInviteCode() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

/**
 * The `?v=` token of a served avatar or photo. Both live at a permanent URL
 * (keyed by user or check-in id) while the file behind it can be replaced, so
 * the token is what makes a cached response safe to keep. A 53-bit
 * non-cryptographic hash (cyrb53): it has to run synchronously in the browser,
 * and it is too short to recover the stored URL from.
 */
export class StoredUrlVersion {
  static of(storedUrl: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < storedUrl.length; i++) {
      const code = storedUrl.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
}

/** Pass the check-in's stored photo URL whenever it is at hand: only a versioned URL is cached without asking the server again. */
export function drinkPhotoSrc(entryId: string, size?: "thumb", storedUrl?: string | null) {
  const query = [size && `size=${size}`, storedUrl && `v=${StoredUrlVersion.of(storedUrl)}`].filter(Boolean).join("&");
  return `/api/photos/${entryId}${query && `?${query}`}`;
}

/** Avatars are stored as private blobs (like check-in photos) — always render through this proxy, never the raw stored URL directly. Pass that stored URL to version the link, as with drinkPhotoSrc. */
export function avatarSrc(userId: string, storedUrl?: string | null) {
  return storedUrl ? `/api/avatars/${userId}?v=${StoredUrlVersion.of(storedUrl)}` : `/api/avatars/${userId}`;
}

/**
 * Dynamic route segments (e.g. `[username]`) arrive from `params` still
 * percent-encoded in this app's Next.js version — a username containing a
 * space or other reserved character (allowed; see userCommands.ts, which
 * only trims, never restricts the charset) round-trips through a profile
 * link as literally "Some%20User", not "Some User", so it must be decoded
 * before use as an exact-match DB lookup value or it will never match a
 * real row. Returns null for a malformed percent-sequence so callers can
 * notFound() it the same as any other nonexistent username.
 */
export function decodeUsernameParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}
