import type { PendingCheckinPayload } from "@/modules/checkins/domain/outbox/PendingCheckin";
import type { DrinkEntry, DrinkType } from "@/lib/types";

type Coords = { lat: number; lng: number };

type CheckinFields = {
  name: string;
  type: DrinkType;
  venue: string;
  coords: Coords | null;
};

type OriginalLocation = Pick<DrinkEntry, "venue" | "lat" | "lng">;

/** Turns the check-in form's fields into what gets saved. `original` is the check-in being edited, if any. */
export class CheckinPayloadBuilder {
  static build(fields: CheckinFields, original?: OriginalLocation): PendingCheckinPayload {
    const coords = CheckinPayloadBuilder.coordsToSave(fields, original);
    return {
      drinkName: fields.name.trim() || null,
      drinkType: fields.type,
      venue: fields.venue.trim() || null,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
    };
  }

  /**
   * Clearing the venue of an existing check-in removes its location too: the
   * coordinates it came with would resolve straight back to that venue.
   * Coordinates captured during the edit are new information and are kept.
   */
  static coordsToSave({ venue, coords }: Pick<CheckinFields, "venue" | "coords">, original?: OriginalLocation): Coords | null {
    const clearedVenue = !!original?.venue && !venue.trim();
    const unchanged = coords?.lat === original?.lat && coords?.lng === original?.lng;
    return clearedVenue && unchanged ? null : coords;
  }
}
