import { ControlFlow } from "./ControlFlow";

/** For an action whose result has no `error?` of its own (or that returns nothing), that shape is added. */
type CallResult<R> = Exclude<R, void | undefined> | { error?: string };

/**
 * Browser-side calls to server actions. An action rejects when the network is
 * down or the server throws, and a rejection inside `startTransition` replaces
 * the whole page with the error boundary. This turns it into the same
 * `{ error }` result an expected failure returns, so one rollback path
 * handles both.
 */
export class ActionCaller {
  static readonly FAILED_MESSAGE = "Something went wrong. Check your connection and try again.";

  static run<R extends { error?: string }>(call: () => Promise<R>): Promise<R>;
  static run<R>(call: () => Promise<R>): Promise<CallResult<R>>;
  static async run<R>(call: () => Promise<R>): Promise<CallResult<R>> {
    try {
      return ((await call()) ?? {}) as CallResult<R>;
    } catch (error) {
      if (ControlFlow.isNextControlFlow(error)) throw error;
      return { error: ActionCaller.FAILED_MESSAGE } as CallResult<R>;
    }
  }
}
