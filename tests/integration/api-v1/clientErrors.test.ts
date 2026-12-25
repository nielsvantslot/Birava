import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { withRequestHeaders } from "../setup";
import { V1TestClient } from "./V1TestClient";
import { V1World } from "./V1World";

const client = new V1TestClient();
const NO_SUCH_ID = "00000000-0000-4000-8000-000000000000";

/** Ordinary mistakes by a client: each has its own answer, none is a 500. */
describe("/api/v1 client errors", () => {
  it("answers 400 to malformed JSON", async () => {
    const { token } = await V1World.create();
    const headers = { host: "app.test", authorization: `Bearer ${token}`, "content-type": "application/json" };
    const response = await withRequestHeaders(headers, async () =>
      client.app.fetch(new Request("http://app.test/api/v1/checkins", { method: "POST", headers, body: "{ nope" }))
    );
    expect(response.status).toBe(400);
  });

  it("answers 404 for a cheer, comment or follow of something that doesn't exist", async () => {
    const { token } = await V1World.create();
    const statuses = [
      await client.call("POST", `/sessions/${NO_SUCH_ID}/cheer`, { token }),
      await client.call("POST", `/sessions/${NO_SUCH_ID}/comments`, { token, body: { body: "hi" } }),
      await client.call("PUT", `/users/${NO_SUCH_ID}/follow`, { token }),
    ].map((r) => r.status);
    expect(statuses).toEqual([404, 404, 404]);
  });

  it("lets a follow be repeated without a second notification, and refuses following yourself", async () => {
    const world = await V1World.create();
    const other = await world.otherUser();
    const follow = (id: string) => client.call("PUT", `/users/${id}/follow`, { token: world.token });

    expect((await follow(other.id)).status).toBe(204);
    expect((await follow(other.id)).status).toBe(204);
    expect((await follow(world.user.id)).status).toBe(400);
    expect(await db.follow.count({ where: { followerId: world.user.id } })).toBe(1);
  });

  it("keeps what a PATCH leaves out and clears what it sets to null", async () => {
    const world = await V1World.create();
    const { id } = await world.checkin();
    const patch = (body: object) => client.call("PATCH", `/checkins/${id}`, { token: world.token, body });

    expect((await patch({ drinkType: "Wine" })).status).toBe(200);
    expect(await db.drinkEntry.findUniqueOrThrow({ where: { id } })).toMatchObject({ drinkName: "IPA", drinkType: "Wine" });
    expect((await patch({ drinkName: null })).status).toBe(200);
    expect(await db.drinkEntry.findUniqueOrThrow({ where: { id } })).toMatchObject({ drinkName: null, drinkType: "Wine" });
  });
});
