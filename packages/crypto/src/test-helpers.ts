import { utf8 } from "./bytes.ts";
import { cpaceStart } from "./cpace.ts";
import { CPACE_AD, channelId, deriveSessionSecrets, type SessionSecrets } from "./keys.ts";

/** Runs a full CPace exchange and key schedule for both roles. Test-only. */
export async function pairedSecrets(
  senderPassword = utf8("pw"),
  receiverPassword = senderPassword,
): Promise<{ sender: SessionSecrets; receiver: SessionSecrets }> {
  const ci = channelId(new Uint8Array(12).fill(3));
  const sid = new Uint8Array(16).fill(4);
  const s = cpaceStart({
    role: "initiator",
    prs: senderPassword,
    ci,
    sid,
    ad: CPACE_AD.sender,
    peerAd: CPACE_AD.receiver,
  });
  const r = cpaceStart({
    role: "responder",
    prs: receiverPassword,
    ci,
    sid,
    ad: CPACE_AD.receiver,
    peerAd: CPACE_AD.sender,
  });
  const [sender, receiver] = await Promise.all([
    deriveSessionSecrets(s.finish(r.message), ci, sid),
    deriveSessionSecrets(r.finish(s.message), ci, sid),
  ]);
  return { sender, receiver };
}
