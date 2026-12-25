import { describe, expect, it } from "vitest";
import { CheckinPayloadBuilder } from "./CheckinPayloadBuilder";

const fields = { name: " IPA ", type: "Beer" as const, venue: " Bar A ", coords: { lat: 52.1, lng: 4.3 } };
const original = { venue: "Bar A", lat: 52.1, lng: 4.3 };

describe("CheckinPayloadBuilder", () => {
  it("trims the texts and sends the coordinates along", () => {
    expect(CheckinPayloadBuilder.build(fields)).toEqual({ drinkName: "IPA", drinkType: "Beer", venue: "Bar A", lat: 52.1, lng: 4.3 });
  });

  it("keeps a new check-in's coordinates without a venue name", () => {
    expect(CheckinPayloadBuilder.build({ ...fields, venue: "" })).toMatchObject({ venue: null, lat: 52.1, lng: 4.3 });
  });

  it("drops the location when an edit clears the venue it had", () => {
    expect(CheckinPayloadBuilder.build({ ...fields, venue: " " }, original)).toMatchObject({ venue: null, lat: null, lng: null });
  });

  it("keeps coordinates captured during the edit, and those of a check-in that never had a venue name", () => {
    expect(CheckinPayloadBuilder.build({ ...fields, venue: "", coords: { lat: 1, lng: 2 } }, original)).toMatchObject({ lat: 1, lng: 2 });
    expect(CheckinPayloadBuilder.build({ ...fields, venue: "" }, { ...original, venue: null })).toMatchObject({ lat: 52.1, lng: 4.3 });
  });
});
