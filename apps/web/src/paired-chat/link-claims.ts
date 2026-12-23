// story 5228 — a plain link inside a page of this window that leads to another screen of the app is answered with «open it on the main computer» (app.tsx). A screen that CAN open some of those addresses itself (the
// documents screen opens a link to a document in its own pane) claims them here first: a claim takes the address and returns true when it opened it; every address no claim takes still gets the one answer.
type Claim = (url: URL) => boolean;
const claims = new Set<Claim>();

export function claimLinks(claim: Claim): () => void {
  claims.add(claim);
  return () => { claims.delete(claim); };
}

export function linkClaimed(url: URL): boolean {
  for (const claim of [...claims]) if (claim(url)) return true;
  return false;
}
