/**
 * Mission contacts: the client's own `resource/missions/definitions/sponsors.xml` (read from the install at runtime,
 * never committed). It is retail's contact list for the "Missile" mission system: 67 contacts, each with an id (the
 * one the server's 80 95 / 80 99 / 80 9c carry), an org (0 for a neighbourhood informant), a name in
 * stringtable_client, a portrait rid and, for org contacts, a procedural-text code and an intro string.
 *
 * Which org contacts the Contacts List shows: client.dll 7.6005 (0x620d2b20, per mxo-hd docs/MISSIONS.md) checks bit
 * `org - 1` of the intro-state byte, which the margin background (type 02) sets at login and a successful mission
 * end (80 a2) replaces.
 */

export interface Contact {
  id: number;
  org: number;
  name: string;
  nameId: number;
  portrait: number;
  code?: string;
  introTextId?: number;
  minRep?: number;
  maxRep?: number;
}

/** The org names of sponsors.xml's org numbers (mxo-hd docs/MISSIONS.md "Contacts"). 9 to 14 are archived copies. */
export const ORGS: Record<number, string> = {
  0: 'Neighborhood', 1: 'Zion', 2: 'Machines', 3: 'Merovingian', 4: 'Niobe', 5: 'EPN', 6: 'Cypherites', 7: 'GM', 8: 'Operator',
};

const num = (s: string | undefined) => (s === undefined ? undefined : s.trim().toLowerCase().startsWith('0x') ? parseInt(s, 16) : parseInt(s, 10));

/** Parses sponsors.xml (attribute order and line breaks don't matter; comments are skipped). */
export function parseSponsors(xml: string): Contact[] {
  const body = xml.replace(/<!--[\s\S]*?-->/g, '');
  const out: Contact[] = [];
  for (const m of body.matchAll(/<contact\s([^>]*?)\/?>/g)) {
    const a: Record<string, string> = {};
    for (const p of m[1].matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)) a[p[1]] = p[2];
    const id = num(a.id), org = num(a.org);
    if (id === undefined || org === undefined || Number.isNaN(id)) continue;
    out.push({
      id, org, name: a.name ?? `Contact ${id}`, nameId: num(a['name-id']) ?? 0, portrait: num(a.face) ?? 0,
      code: a.code, introTextId: num(a['intro-text-id']) || undefined, minRep: num(a['min-rep']), maxRep: num(a['max-rep']),
    });
  }
  return out;
}

/** The org contacts the intro-state mask makes available (bit org-1), in org order; the archived copies are not listed. */
export function storyContacts(all: Contact[], mask: number): Contact[] {
  return all.filter((c) => c.org >= 1 && c.org <= 8 && (mask >> (c.org - 1)) & 1).sort((a, b) => a.org - b.org);
}

export const SPONSORS_PATH = 'resource/missions/definitions/sponsors.xml';
