// story 5115 — the request body of «make an organization»: whatever the person typed, plus the zone of the browser they are in
// (IANA), so the organization's «today» is theirs from the first day. Only a NEW organization gets it (it starts with no zone);
// an organization that already exists is never filled in behind anyone's back. No zone known (a browser that will not say) = left out.
import { runtimeTimeZone } from '@/lib/viewer-time-zone';

export function newOrgBody<T extends Record<string, unknown>>(fields: T): T & { timezone?: string } {
  const zone = runtimeTimeZone();
  return zone ? { ...fields, timezone: zone } : fields;
}
