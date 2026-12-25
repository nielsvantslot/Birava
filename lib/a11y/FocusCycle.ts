/** Where Tab goes inside a dialog, kept apart from the DOM so it can be unit tested. */
export class FocusCycle {
  /** Index to focus, or null to let the browser move focus itself. `current` is -1 when focus is on none of them. */
  static target(count: number, current: number, backwards: boolean): number | null {
    if (count === 0) return null;
    if (current === -1) return backwards ? count - 1 : 0;
    if (backwards) return current === 0 ? count - 1 : null;
    return current === count - 1 ? 0 : null;
  }
}
