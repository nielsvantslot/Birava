/** Stops this device from receiving the signed-in account's push notifications. */
export interface IPushUnsubscriber {
  unsubscribe(): Promise<void>;
}
