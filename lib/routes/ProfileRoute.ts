/** Links to someone's public profile. Usernames may contain any character, so they are always encoded. */
export class ProfileRoute {
  static page(username: string): string {
    return `/profile/${encodeURIComponent(username)}`;
  }

  static followers(username: string): string {
    return `${ProfileRoute.page(username)}/followers`;
  }

  static following(username: string): string {
    return `${ProfileRoute.page(username)}/following`;
  }
}
