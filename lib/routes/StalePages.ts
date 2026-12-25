import { ProfileRoute } from "./ProfileRoute";

const FEED = ["/dashboard", "/dashboard?tab=you"];

/**
 * The pages each mutation changes, for `invalidateCachedPages`, where the
 * action itself doesn't return `revalidatedPaths`. The service worker's cache
 * is keyed by exact URL, query string included.
 */
export class StalePages {
  static afterSessionInteraction(sessionId: string): string[] {
    return [...FEED, `/sessions/${sessionId}`];
  }

  static afterFollowChange(username: string): string[] {
    return [
      ...FEED,
      "/people",
      "/profile",
      "/profile/followers",
      "/profile/following",
      ProfileRoute.page(username),
      ProfileRoute.followers(username),
      ProfileRoute.following(username),
    ];
  }

  static afterProfileEdit(...usernames: string[]): string[] {
    return [...FEED, "/profile", "/settings", "/settings/profile", ...usernames.map(ProfileRoute.page)];
  }

  static afterNotificationsRead(): string[] {
    return ["/notifications", ...FEED];
  }
}
