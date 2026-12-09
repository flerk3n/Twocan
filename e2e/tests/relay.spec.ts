import { expect, test } from "./fixtures.ts";
import { acceptOffer, received, sha256, share, testFile, twoPeople } from "./transfer-helpers.ts";

/**
 * Forces both browsers onto the TURN relay, through real Cloudflare Realtime TURN. Runs only
 * when CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_API_TOKEN are set (never in CI).
 */
const FORCE_RELAY = () => {
  const Original = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Original {
    constructor(config?: RTCConfiguration) {
      super({ ...config, iceTransportPolicy: "relay" });
    }
  };
};

test("a relayed transfer shows the relay notice and arrives intact", async ({ browser }) => {
  test.skip(!process.env.CLOUDFLARE_TURN_KEY_ID, "needs Cloudflare TURN keys");
  const people = await twoPeople(browser);
  for (const p of [people.sender, people.receiver]) await p.context().addInitScript(FORCE_RELAY);
  const file = testFile("relayed.bin", 2 * 1024 * 1024, 9);
  const { link } = await share(people.sender, [file]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 45_000 });
  await expect(people.receiver.getByTestId("connection")).toHaveAttribute(
    "data-connection",
    /^relay-/,
  );
  await expect(people.receiver.getByTestId("relay-notice")).toContainText("5.00 GB");
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 60_000 });
  const got = await received(people.receiver);
  expect(got["relayed.bin"]).toEqual({ size: file.buffer.length, sha256: sha256(file.buffer) });
  await people.close();
});
