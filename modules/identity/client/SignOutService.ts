import type { IPushUnsubscriber } from "./IPushUnsubscriber";

/** Signs the user out of this device. */
export class SignOutService {
  constructor(
    private readonly push: IPushUnsubscriber,
    private readonly postLogout: () => Promise<{ ok: boolean }>,
    private readonly pushTimeoutMs = 2_500
  ) {}

  /**
   * True once the server has ended the session. Push goes first because
   * removing the subscription needs that session; it is best effort and never
   * holds sign-out up for longer than the timeout.
   */
  async signOut(): Promise<boolean> {
    await this.releasePush();
    try {
      return (await this.postLogout()).ok;
    } catch {
      return false;
    }
  }

  private async releasePush(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.pushTimeoutMs);
    });
    await Promise.race([this.push.unsubscribe().catch(() => {}), timeout]);
    clearTimeout(timer);
  }
}
