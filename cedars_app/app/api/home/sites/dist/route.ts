/**
 * Distribution of bill savings across sites served: each site's claimed bill
 * savings (electric + gas, CEDARS_PROTO_CLAIM.BILL_SAVINGS) summed per group,
 * counted in log10 bins of 1/8 decade. The four groups with the most bill
 * savings get their own curve; the rest are "Other". A site in two groups
 * counts once in each.
 *
 * GET /api/home/sites/dist?year=&pa=&by=Program|PA|Sector|Measure&prg=
 */

import { paShort } from '@/lib/cedars-meta';
import { errorResponse, n, pick, readFilters, rows, T, whereFor } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const BY = ['Program', 'PA', 'Sector', 'Measure'] as const;
/** Claim-table group column per "By". Only these strings reach SQL. */
const GROUP_SQL: Record<(typeof BY)[number], string> = {
  Program: "PA || '|' || COALESCE(PROGRAM_NAME, PROGRAM_ID, 'Unnamed program')",
  PA: 'PA',
  Sector: "COALESCE(SECTOR, 'Unassigned')",
  Measure: "COALESCE(MEASURE_GROUP, 'Unclassified')",
};
const BINS_PER_DECADE = 8;

export type SiteDist = {
  binsPerDecade: number;
  groups: { label: string; sites: number; total: number; median: number; bins: [number, number][] }[];
};

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const by = pick(new URL(req.url).searchParams.get('by'), BY, 'Program');
    const w = whereFor(f);
    const r = await rows(
      `WITH s AS (
         SELECT ${GROUP_SQL[by]} AS G, SITE_ID, SUM(BILL_SAVINGS) AS B
           FROM ${T.claim} WHERE ${w.sql} AND SITE_ID IS NOT NULL
          GROUP BY 1, 2 HAVING SUM(BILL_SAVINGS) > 0
       ),
       top AS (SELECT G FROM s GROUP BY G ORDER BY SUM(B) DESC LIMIT 4),
       g AS (SELECT IFF(G IN (SELECT G FROM top), G, 'Other') AS G, B FROM s),
       st AS (SELECT G, COUNT(*) AS SITES, SUM(B) AS TOT, MEDIAN(B) AS MED FROM g GROUP BY G)
       SELECT g.G, FLOOR(LOG(10, g.B) * ${BINS_PER_DECADE}) AS K, COUNT(*) AS N,
              ANY_VALUE(st.SITES) AS SITES, ANY_VALUE(st.TOT) AS TOT, ANY_VALUE(st.MED) AS MED
         FROM g JOIN st ON st.G = g.G
        GROUP BY 1, 2 ORDER BY 1, 2`,
      w.binds,
    );
    const label = (g: string) => {
      if (g === 'Other') return g;
      if (by === 'Program') {
        const [pa, ...name] = g.split('|');
        return `${paShort(pa)} ${name.join('|')}`;
      }
      return by === 'PA' ? paShort(g) : g;
    };
    const groups = new Map<string, SiteDist['groups'][number]>();
    for (const x of r) {
      const g = String(x.G);
      if (!groups.has(g)) groups.set(g, { label: label(g), sites: n(x.SITES), total: n(x.TOT), median: n(x.MED), bins: [] });
      groups.get(g)!.bins.push([n(x.K), n(x.N)]);
    }
    const out: SiteDist = {
      binsPerDecade: BINS_PER_DECADE,
      groups: [...groups.values()].sort((a, b) => (a.label === 'Other' ? 1 : b.label === 'Other' ? -1 : b.total - a.total)),
    };
    return Response.json(out);
  } catch (e) {
    return errorResponse('home sites dist route', e);
  }
}
