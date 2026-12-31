// Runs only on the "copy to another device" page of the update site. The code
// is in the link's #fragment (never sent to any server); hand it to the
// extension, which opens its own import screen showing what would change.
import { findCode } from '../shared/transfer';

const code = findCode(location.hash);
const say = (text: string) => {
  const el = document.getElementById('status');
  if (el) el.textContent = text;
};
if (code) {
  void browser.runtime.sendMessage({ type: 'sync:offer', code }).then((ok) => {
    say(ok ? 'GetWreckedAds opened its import screen in a new tab. Nothing changes until you press Import there.' : 'GetWreckedAds couldn’t read this link. Make a fresh one on your other device.');
  }).catch(() => say('GetWreckedAds couldn’t read this link.'));
} else {
  say('GetWreckedAds is installed here. Open a “copy to another device” link to bring settings over.');
}
