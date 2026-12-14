// ============================================================
// Property Map — how a finished report becomes a map pin.
//
// The map has no listings feed (no NZ portal publishes an API), so it fills up
// from properties users actually run through Tectara. This is the payload
// that carries a completed report to /api/map/from-report: just the fields the
// map needs, rather than the whole StoredReport, which is mostly per-item prose
// the map never reads.
//
// Client + server safe — types and pure functions only.
// ============================================================

import { keepaliveFor } from "@/lib/http/keepalive";
import type { StoredReport } from "@/lib/report-store";
import { labourMultiplierFor } from "@/lib/labour-rates";
import type { ScrapedListing } from "@/lib/scraper/types";
import type { MarketRent, CapitalGrowth, SuburbValue } from "@/lib/scoring/investment";
import { computeRepairAllowance } from "./repair-allowance";
import { valueProperty } from "@/lib/scoring/property-value";
import { withMeasuredSiteAll } from "@/lib/scoring/measured-site";
import type { CompletenessSignal } from "./report-completeness";
import { pinFinanceFrom, type PinFinance } from "./pin-finance";

export interface ReportContribution {
  /** The report this came from, so the pin can link back to it. */
  reportId: string;
  listing: ScrapedListing;
  /** Buyer base score, 0–1000. */
  score: number;
  /** Cost of the work the report pre-ticks, at Replace-Budget / tradie. */
  repairAllowance: number;
  repairBreakdown: Record<string, number>;
  marketRent?: MarketRent;
  capitalGrowth?: CapitalGrowth;
  suburbValue?: SuburbValue;
  /**
   * THE valuation — the one the report itself shows, land + improvements.
   *
   * The map used to work out its own from the suburb $/m², the score and the
   * floor area, which produced a different number for the same house and had no
   * land in it at all. A pin now carries the report's figure or it carries
   * none. Null is a normal answer: no floor area, no land area or no comparable
   * sales all mean the report couldn't value it either, and the pin says so
   * rather than inventing a second opinion.
   *
   * Trusted from the caller exactly as `score` and `repairAllowance` already
   * are — the payload is deliberately the slim slice of a report the map needs,
   * not the sub-item prose it would take to recompute this server-side.
   */
  roiqValuation: number | null;
  /**
   * What the analysis actually managed. A grey pin only turns into a coloured
   * one when there is a whole report behind it — see report-completeness.ts.
   */
  completeness: CompletenessSignal;
  /** What the map needs to run this property's Financial tab — see pin-finance.ts. */
  finance?: PinFinance | null;
}

/**
 * Whether a report should go on the shared map.
 *
 * Only properties that are PUBLICLY FOR SALE belong there. A property the
 * pipeline resolved to a live listing is already public — its address, price and
 * photos are on the open web. A manual photo upload is not: it may well be the
 * user's own house, or one they walked through, and publishing that would be a
 * privacy breach dressed up as a feature.
 *
 * So the test is that the analysis actually FOUND the property listed for sale
 * (`scrapedOk`, set by both the direct scrape and the address search) with a
 * price and an address to place it by — and that its photos came off the web
 * rather than out of the user's camera roll, which is what tells an upload apart
 * from a listing the upload flow marks `scrapedOk` too.
 */
export function isPublicListing(listing: ScrapedListing): boolean {
  if (!listing?.scrapedOk) return false;
  if (!listing.address?.trim()) return false;
  if (!(typeof listing.askingPrice === "number" && listing.askingPrice > 0)) return false;

  const photos = listing.photoUrls ?? [];
  const uploaded = photos.some((u) => typeof u === "string" && u.startsWith("data:"));
  return !uploaded;
}

/** Pull the map-relevant slice out of a finished report. */
export function contributionFrom(report: StoredReport): ReportContribution {
  return {
    reportId: report.id,
    listing: report.listing,
    score: Math.round(report.scores.buyer.base),
    ...(() => {
      const r = computeRepairAllowance(report.subItems ?? [], {
        floorAreaSqm: report.listing.floorAreaSqm,
        bedrooms: report.listing.bedrooms,
        bathrooms: report.listing.bathrooms,
      });
      return { repairAllowance: r.total, repairBreakdown: r.breakdown };
    })(),
    marketRent: report.marketRent,
    capitalGrowth: report.capitalGrowth,
    suburbValue: report.suburbValue,
    // The raw sub-items, not any effective ones: a pin records what the
    // analysis said when it was made, and nobody had been to the property yet.
    roiqValuation:
      valueProperty({
        // Raw analysis, but with the site geometry's measurements in place of
        // the photo reads — the same facts the report's land value uses.
        subItems: withMeasuredSiteAll(report.subItems ?? [], report.listing.siteLayout),
        floorAreaSqm: report.listing.floorAreaSqm,
        labourMultiplier: labourMultiplierFor(report.listing),
        roof: { footprintM2: report.listing.siteLayout?.mainBuildingAreaSqm ?? null },
        nearbyTypical: report.listing.siteLayout?.measured?.nearby ?? null,
        bathrooms: report.listing.bathrooms,
        bedrooms: report.listing.bedrooms,
        buildYear: report.listing.buildYear,
        landAreaSqm: report.listing.landAreaSqm,
        extraDwellings: report.extraDwellings,
        suburbValue: report.suburbValue,
        titleType: report.listing.titleType,
        propertyType: report.listing.propertyType,
        landShareFraction: report.listing.landShareFraction,
        landCoOwners: report.listing.landCoOwners,
        crossLeaseSharing: report.context?.crossLeaseSharing,
      })?.total ?? null,
    finance: pinFinanceFrom(report),
    completeness: {
      photosAnalysed: report.photosAnalysed ?? 0,
      assessedPoints: report.scores.buyer.assessedPoints,
      unassessedPoints: report.scores.buyer.unassessedPoints,
      score: Math.round(report.scores.buyer.base),
      landOnly: report.landOnly,
    },
  };
}

/**
 * Send a finished report to the map. Fire-and-forget on purpose: the user is
 * being navigated to their report, and a map contribution failing must never
 * block or interrupt that.
 */
export function contributeToMap(report: StoredReport): void {
  if (!isPublicListing(report.listing)) return;
  try {
    const body = JSON.stringify(contributionFrom(report));
    void fetch("/api/map/from-report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: keepaliveFor(body), // see lib/http/keepalive.ts
    }).catch(() => {
      /* the report is what matters; the pin is a bonus */
    });
  } catch {
    /* non-fatal */
  }
}
