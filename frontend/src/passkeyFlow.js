import { PasskeyAPI } from "./api.js";
import { assertionAnswer, passkeyErrorText, requestOptions } from "./passkeys.js";

// Signs in with a passkey: no name or password is typed, the device offers
// the passkeys it has for this site. Resolves with the signed-in person.
export async function signInWithPasskey(credentials = navigator.credentials, api = PasskeyAPI) {
  const begin = await api.loginBegin();
  let cred;
  try { cred = await credentials.get(requestOptions(begin.options)); }
  catch (e) { throw new Error(passkeyErrorText(e)); }
  if (!cred) throw new Error("No passkey was chosen.");
  return api.loginFinish(begin.session, assertionAnswer(cred));
}
