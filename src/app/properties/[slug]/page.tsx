import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { notFound } from "next/navigation";
import Link from "next/link";
import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import PropertyGallery from "@/components/ui/PropertyGallery";
import ScrollReveal from "@/components/ui/ScrollReveal";
import BookingCard from "@/components/ui/BookingCard";
import StickyBookingBar from "@/components/ui/StickyBookingBar";
import { BookingQuoteProvider } from "@/components/ui/BookingQuoteContext";
import Testimonials from "@/components/sections/Testimonials";
import { buildPropertyJsonLd } from "@/lib/property-schema";
import { clampSeoTitle, socialMetadata, stripBrandSuffix } from "@/lib/seo-metadata";
import { buildOccupancyNote, normalizePricingProse, sanitizeChargeProse } from "@/lib/occupancy";
import { sanitizeListingCopy } from "@/lib/kitchen-checkin-sanitizer";
import { buildPropertyPageH1 } from "@/lib/property-name";
import { getBestFor } from "@/lib/property-display";
import { selectFeaturedTestimonials } from "@/lib/testimonials";
import { getWalkthroughVideoUrl } from "@/lib/walkthrough-videos";
import FeaturedReviews from "@/components/ui/FeaturedReviews";
import PropertyWalkthrough from "@/components/ui/PropertyWalkthrough";

export const dynamic = "force-dynamic";

/**
 * Listings that get the `/weddings-accommodation` cross-link. Entourage-sized
 * configurations only — the wedding pitch is "the whole party under one roof",
 * which the sleeps-7 configuration doesn't answer.
 */
const WEDDING_PAGE_SLUGS = [
  "mickey-in-lipa--full-family-house--sleeps-15",
  "mickey-in-lipa--family-house--sleeps-11",
];

const AMENITY_ICONS: Record<string, string> = {
  WiFi: "wifi",
  AC: "snowflake",
  Parking: "car",
  TV: "tv",
  Kitchen: "utensils",
  Pool: "water-ladder",
  Washer: "shirt",
  Coffee: "mug-hot",
};

type BestForSegment = {
  title: string;
  body: string;
  internalLinkLabel?: string;
  internalLinkUrl?: string;
};

type AmenitySection = {
  section: string;
  body?: string;
  items: string[];
};

type NeighborhoodGroup = {
  radiusLabel: string;
  places: string[];
};

type HousePolicies = {
  checkInTime?: string;
  checkOutTime?: string;
  maxGuests?: number;
  smoking?: string;
  parties?: string;
  pets?: string;
  notes?: string[];
};

type PricingNotes = {
  rate?: string;
  weeklyDiscount?: string;
  monthlyDiscount?: string;
  paymentMethods?: string;
  deposit?: string;
  cancellation?: string;
};

type PropertyFaq = { question: string; answer: string };

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const property = await prisma.property.findUnique({
    where: { slug, isActive: true },
    select: {
      name: true,
      description: true,
      location: true,
      type: true,
      featuredImage: true,
      images: true,
      seoTitle: true,
      seoDescription: true,
      pricePerNight: true,
      includedGuests: true,
    },
  });

  if (!property) {
    return { alternates: { canonical: `/properties/${slug}` } };
  }

  // Seeded seoTitle values already end in "| Haven in Lipa"; strip it so the
  // root template appends the brand exactly once (was doubled on every listing).
  // clampSeoTitle then caps the rendered <title> (this string + the root
  // template's suffix) at ~60 chars so Google stops truncating it mid-word
  // (2026-12-01 SEO review).
  const title = clampSeoTitle(
    stripBrandSuffix(
      property.seoTitle ||
        `${property.name} — ${property.type} Vacation Rental in ${property.location}`
    )
  );
  // Share image: featured → first gallery photo → site default (socialMetadata).
  const shareImageUrl = property.featuredImage || safeJsonParse<string[]>(property.images, [])[0];
  const description = normalizePricingProse(
    property.seoDescription ||
      (property.description
        ? property.description.slice(0, 155).replace(/\s+\S*$/, "")
        : `${property.type} vacation rental in ${property.location}, Batangas. Book direct and save 15–20% on platform fees.`),
    { pricePerNight: Number(property.pricePerNight), includedGuests: property.includedGuests }
  );

  return {
    title,
    description,
    alternates: {
      canonical: `/properties/${slug}`,
    },
    ...socialMetadata({
      title,
      description,
      path: `/properties/${slug}`,
      image: shareImageUrl ? { url: shareImageUrl, alt: property.name } : null,
    }),
  };
}

export default async function PropertyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  // Accepted so a future date-capture surface on the listing grid can deep-link
  // straight into a pre-filled widget. Nothing links here with dates today.
  searchParams: Promise<{ checkIn?: string; checkOut?: string; guests?: string }>;
}) {
  const { slug } = await params;
  const { checkIn: qCheckIn, checkOut: qCheckOut, guests: qGuests } = await searchParams;
  const property = await prisma.property.findUnique({ where: { slug, isActive: true } });
  if (!property) notFound();

  // Pull a handful of active testimonials for the JSON-LD `review` entities.
  // Cap at 8 — Google's VacationRental rich result only needs ≥1 to clear
  // the optional `review` warning, and 8 is the soft ceiling for what
  // surfaces in rich snippets without bloating the JSON-LD.
  const reviewTestimonials = await prisma.testimonial.findMany({
    where: { propertyId: property.id, isActive: true },
    orderBy: { createdAt: "desc" },
    take: 8,
  });

  const rawImages: string[] = safeJsonParse(property.images, []);
  const featuredUrl = property.featuredImage ?? null;
  const images = featuredUrl
    ? [featuredUrl, ...rawImages.filter((u) => u !== featuredUrl)]
    : rawImages;
  const amenities: string[] = safeJsonParse(property.amenities, []);
  // Sanitized against stale "Stove (gas)" / B34-only 3pm-check-in copy before parsing, so a
  // deploy fixes the live page even before the production DB row is hand-corrected (see
  // kitchen-checkin-sanitizer.ts, DEC-042).
  const imageAlts: string[] = safeJsonParse(sanitizeListingCopy(property.imageAlts ?? "[]", property.slug), []);
  const bestForSegments: BestForSegment[] = safeJsonParse(sanitizeListingCopy(property.bestForSegments ?? "[]", property.slug), []);
  const amenityDetails: AmenitySection[] = safeJsonParse(sanitizeListingCopy(property.amenityDetails ?? "[]", property.slug), []);
  const neighborhoodPlaces: NeighborhoodGroup[] = safeJsonParse(property.neighborhoodPlaces, []);
  const housePolicies: HousePolicies = safeJsonParse(sanitizeListingCopy(property.housePolicies ?? "{}", property.slug), {});
  const pricingNotes: PricingNotes = safeJsonParse(property.pricingNotes, {});
  const propertyFaqs: PropertyFaq[] = safeJsonParse(sanitizeListingCopy(property.propertyFaqs ?? "[]", property.slug), []);
  const coverImage = featuredUrl || images[0] || null;
  const bestFor = getBestFor(property.slug);
  const featuredTestimonials = selectFeaturedTestimonials(reviewTestimonials);
  const walkthroughUrl = getWalkthroughVideoUrl(property.slug);

  // The three fields every fee surface on this page reads from.
  const occupancy = {
    maxGuests: property.maxGuests,
    includedGuests: property.includedGuests,
    extraGuestFeePerNight: Number(property.extraGuestFeePerNight),
  };

  // Force base-rate / included-guest numbers in authored prose to the live DB
  // values so the copy can't drift from pricePerNight / includedGuests, and
  // rewrite any vague "additional charges may apply" wording with real numbers.
  const normRate = (t: string | null | undefined) =>
    normalizePricingProse(
      t,
      {
        pricePerNight: Number(property.pricePerNight),
        includedGuests: property.includedGuests,
      },
      occupancy
    );

  // Clamp a URL-supplied guest count into the property's real range.
  const initialGuests = (() => {
    const n = Number(qGuests);
    if (!Number.isFinite(n)) return "";
    return String(Math.min(Math.max(Math.trunc(n), 1), property.maxGuests));
  })();

  const jsonLd = buildPropertyJsonLd(property, reviewTestimonials);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <ScrollReveal />
      {/* BookingQuoteProvider (DEC-039) shares the quote (dates/guests/total)
          between BookingCard below and the mobile StickyBookingBar further
          down, without a second BookingCard instance or a client-state
          rewrite of this server component. */}
      <BookingQuoteProvider>
      <Navbar />
      <main className="bg-offwhite min-h-screen">

        {/* Hero banner — shorter on mobile so the booking widget below it is
            reachable in one short scroll rather than 19 sections down. */}
        <div className="relative h-[40vh] min-h-[280px] lg:h-[55vh] lg:min-h-[340px] overflow-hidden">
          {coverImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={coverImage}
              alt={imageAlts[0] || `${property.name} — vacation rental in ${property.location}, Batangas`}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full" style={{ background: "linear-gradient(135deg,#1e3310,#3B5323,#2C2C2C)" }} />
          )}
          <div className="absolute inset-0" style={{ background: "linear-gradient(180deg,rgba(0,0,0,.25) 0%,rgba(0,0,0,.65) 100%)" }} />
          <div className="absolute bottom-0 left-0 right-0 p-8 max-w-6xl mx-auto">
            <div className="flex items-end justify-between gap-4 flex-wrap">
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <span className="bg-white/15 backdrop-blur-sm text-white text-[11px] font-semibold px-3 py-1 rounded-full border border-white/20">
                    <i className="fa-solid fa-location-dot mr-1.5" />{property.location}
                  </span>
                  <span className="bg-white/15 backdrop-blur-sm text-white text-[11px] font-semibold px-3 py-1 rounded-full border border-white/20">
                    {property.type} · Entire Unit
                  </span>
                  {property.tagline && (
                    <span className="bg-white/15 backdrop-blur-sm text-white text-[11px] font-semibold px-3 py-1 rounded-full border border-white/20">
                      {property.tagline}
                    </span>
                  )}
                </div>
                <h1 className="font-serif font-semibold text-white leading-tight" style={{ fontSize: "clamp(1.6rem,4vw,2.5rem)" }}>
                  {buildPropertyPageH1(property.name, property.location, property.slug)}
                </h1>
                {/* DEC-034: the raw keyword-stuffed Property.name used to render here
                    (October SEO review note — H1 should name the home + Lipa City, not
                    the Airbnb-style listing title, but the title was kept visible as
                    context). Replaced with the one-line "best for" so the subtitle is
                    useful to a visitor instead of repeating the keyword string. */}
                {bestFor && <p className="text-white/55 text-[12.5px] mt-1">{bestFor}</p>}
              </div>
              <div className="text-right">
                {Number(property.pricePerNight) > 0 ? (
                  <>
                    <div className="text-white/60 text-[12px] font-medium uppercase tracking-wider mb-1">Starting from</div>
                    <div className="font-bold text-white" style={{ fontSize: "clamp(1.5rem,3vw,2rem)" }}>
                      ₱{Number(property.pricePerNight).toLocaleString()}
                    </div>
                    <div className="text-white/60 text-[13px]">per night</div>
                  </>
                ) : (
                  <div className="text-white/70 text-[14px] font-medium">Rate coming soon</div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Back link */}
        <div className="max-w-6xl mx-auto px-6 pt-6">
          <Link href="/#properties" className="inline-flex items-center gap-2 text-[13px] text-charcoal/50 hover:text-forest transition-colors">
            <i className="fa-solid fa-arrow-left text-[11px]" /> Back to Properties
          </Link>
        </div>

        {/* Gallery — only when multiple images. Desktop keeps it above the fold-line
            grid; mobile renders it below the booking widget instead (see below), so
            the date picker isn't pushed off-screen by a full-width photo grid. */}
        {images.length > 1 && (
          <div className="hidden lg:block max-w-6xl mx-auto px-6 mt-5">
            <PropertyGallery
              images={images}
              name={property.name}
              imageAlts={imageAlts}
              location={property.location}
            />
          </div>
        )}

        {/* Main content */}
        <div className="max-w-6xl mx-auto px-6 py-10 grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-10">

          {/* Booking card — first in DOM so mobile gets it directly under the hero;
              `lg:order-2` puts it back in the right rail on desktop. One instance,
              so there is no duplicated date/availability state to keep in sync. */}
          <div
            id="book"
            className="order-1 lg:order-2 scroll-mt-[90px] lg:sticky lg:top-[90px] self-start lg:max-h-[calc(100vh-110px)] lg:overflow-y-auto"
          >
            <BookingCard
              slug={property.slug}
              pricePerNight={Number(property.pricePerNight)}
              maxGuests={property.maxGuests}
              includedGuests={property.includedGuests}
              extraGuestFeePerNight={Number(property.extraGuestFeePerNight)}
              bedrooms={property.bedrooms}
              bathrooms={property.bathrooms}
              location={property.location}
              type={property.type}
              initialCheckIn={qCheckIn ?? ""}
              initialCheckOut={qCheckOut ?? ""}
              initialGuests={initialGuests}
              depositNote={pricingNotes.deposit}
              cancellationNote={pricingNotes.cancellation}
            />
          </div>

          {/* Left — details */}
          <div className="order-2 lg:order-1 space-y-10">

            {/* Gallery — mobile only; the desktop copy sits above this grid */}
            {images.length > 1 && (
              <div className="lg:hidden">
                <PropertyGallery
                  images={images}
                  name={property.name}
                  imageAlts={imageAlts}
                  location={property.location}
                />
              </div>
            )}

            {/* Demonstration & proof (DEC-034): top-of-page reviews + an optional
                walkthrough video, right after the gallery so a visitor sees social
                proof before scrolling through the full description. */}
            <FeaturedReviews testimonials={featuredTestimonials} totalCount={reviewTestimonials.length} />
            <PropertyWalkthrough url={walkthroughUrl} name={property.name} />

            {/* Stats bar */}
            <div className="flex flex-wrap gap-6 py-6 border-y border-black/[.08]">
              {[
                { icon: "bed", label: "Bedrooms", value: property.bedrooms },
                { icon: "bath", label: "Bathrooms", value: property.bathrooms },
                { icon: "user-group", label: "Max Guests", value: property.maxGuests },
                ...(property.aggregateReviewCount
                  ? [{ icon: "star", label: "Verified Reviews", value: property.aggregateReviewCount }]
                  : []),
              ].map(({ icon, label, value }) => (
                <div key={label} className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-forest/10 flex items-center justify-center">
                    <i className={`fa-solid fa-${icon} text-forest text-[14px]`} />
                  </div>
                  <div>
                    <div className="font-semibold text-charcoal text-[15px]">{value}</div>
                    <div className="text-[11px] text-charcoal/45">{label}</div>
                  </div>
                </div>
              ))}
            </div>

            {/* Occupancy + extra-guest fee (factual capacity note) */}
            <p className="text-[13px] text-charcoal/55 leading-relaxed -mt-4">
              {buildOccupancyNote({
                maxGuests: property.maxGuests,
                includedGuests: property.includedGuests,
                extraGuestFeePerNight: Number(property.extraGuestFeePerNight),
              })}
            </p>

            {/* Hero summary */}
            {property.heroSummary && (
              <div>
                <p className="text-charcoal/75 text-[16px] leading-[1.85]">
                  {normRate(property.heroSummary)}
                </p>
              </div>
            )}

            {/* Honest description */}
            <div>
              <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-3">About this property</h2>
              <div className="text-charcoal/65 text-[15px] leading-[1.8] whitespace-pre-line">{property.description}</div>
            </div>

            {/* Who this property is best for */}
            {bestForSegments.length > 0 && (
              <div>
                <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">Who this property is best for</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {bestForSegments.map((seg) => (
                    <div
                      key={seg.title}
                      className="bg-white rounded-[12px] p-6 border-l-[3px]"
                      style={{ borderLeftColor: "#3B5323", boxShadow: "0 2px 16px rgba(0,0,0,.04)" }}
                    >
                      <h3 className="font-semibold text-charcoal text-[15px] mb-2">{seg.title}</h3>
                      <p className="text-charcoal/65 text-[14px] leading-[1.75]">{seg.body}</p>
                      {seg.internalLinkUrl && seg.internalLinkLabel && (
                        <a
                          href={seg.internalLinkUrl}
                          {...(seg.internalLinkUrl.startsWith("http")
                            ? { target: "_blank", rel: "noopener noreferrer" }
                            : {})}
                          className="inline-flex items-center gap-1.5 mt-3 text-[13px] font-semibold text-forest hover:underline"
                        >
                          {seg.internalLinkLabel}
                          <i className="fa-solid fa-arrow-right text-[11px]" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Amenities pill grid (existing, kept) */}
            {amenities.length > 0 && (
              <div>
                <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">Amenities</h2>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {amenities.map((a) => (
                    <div key={a} className="flex items-center gap-3 bg-white rounded-[10px] px-4 py-3 border border-black/[.06]">
                      <div className="w-8 h-8 rounded-lg bg-cream flex items-center justify-center flex-shrink-0">
                        <i className={`fa-solid fa-${AMENITY_ICONS[a] ?? "check"} text-forest text-[13px]`} />
                      </div>
                      <span className="text-[13.5px] font-medium text-charcoal/75">{a}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Full amenity tour */}
            {amenityDetails.length > 0 && (
              <div>
                <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">What&rsquo;s inside</h2>
                <div className="space-y-5">
                  {amenityDetails.map((sec) => (
                    <div key={sec.section} className="bg-white rounded-[12px] p-6 border border-black/[.06]">
                      <h3 className="font-semibold text-charcoal text-[15px] mb-2">{sec.section}</h3>
                      {sec.body && (
                        <p className="text-charcoal/65 text-[14px] leading-[1.75] mb-3">{sec.body}</p>
                      )}
                      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 list-disc pl-5 text-charcoal/70 text-[14px] leading-[1.7]">
                        {sec.items.map((it, i) => (
                          <li key={i}>{it}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Neighborhood */}
            {neighborhoodPlaces.length > 0 && (
              <div>
                <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">The neighborhood</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {neighborhoodPlaces.map((group) => (
                    <div
                      key={group.radiusLabel}
                      className="bg-white rounded-[12px] p-6 border border-black/[.06]"
                    >
                      <h3 className="font-semibold text-forest text-[14px] uppercase tracking-wide mb-3">
                        {group.radiusLabel}
                      </h3>
                      <ul className="space-y-1.5 text-charcoal/70 text-[14px] leading-[1.7]">
                        {group.places.map((p, i) => (
                          <li key={i} className="flex gap-2">
                            <i className="fa-solid fa-location-dot text-forest/50 text-[11px] mt-1.5 shrink-0" />
                            <span>{p}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Where you'll be — area-level map centered on BellaVita Subdivision,
                Brgy. Anilao, Lipa City. The bbox shows the neighborhood only (no
                exact pin) to preserve the gated-village privacy; the exact address
                is shared after booking. OpenStreetMap is used because Google's
                ?output=embed URL now returns X-Frame-Options: SAMEORIGIN and is
                refused inside an iframe. */}
            <div>
              <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">Where you&apos;ll be</h2>
              <div className="rounded-[12px] overflow-hidden border border-black/[.06]">
                <iframe
                  title={`Map of ${property.location || "BellaVita, Anilao, Lipa City"}, Batangas`}
                  src="https://www.openstreetmap.org/export/embed.html?bbox=121.16261,13.9124,121.18661,13.9284&layer=mapnik"
                  loading="lazy"
                  referrerPolicy="no-referrer-when-downgrade"
                  className="w-full aspect-[16/9] border-0 block"
                />
                <p className="text-charcoal/45 text-[12.5px] px-4 py-2.5 bg-white">
                  Approximate area only — the exact address and gate details are shared after your booking is confirmed.
                </p>
              </div>
            </div>

            {/* Guest Reviews — full list. id="reviews" is the jump-link target from
                the featured-reviews block above the fold. */}
            <div id="reviews" className="scroll-mt-[90px]">
              <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">What guests say</h2>
              <Testimonials propertyId={property.id} />
            </div>

            {/* House rules + check-in/check-out */}
            {(housePolicies.checkInTime ||
              housePolicies.checkOutTime ||
              housePolicies.maxGuests ||
              housePolicies.smoking ||
              housePolicies.parties ||
              housePolicies.pets ||
              property.propertyRules) && (
              <div>
                <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">House rules &amp; check-in/check-out</h2>
                <div className="bg-white rounded-[12px] p-6 border border-black/[.06] space-y-2 text-charcoal/75 text-[14px] leading-[1.8]">
                  {housePolicies.checkInTime && (
                    <div><strong>Check-in:</strong> {housePolicies.checkInTime}</div>
                  )}
                  {housePolicies.checkOutTime && (
                    <div><strong>Check-out:</strong> {housePolicies.checkOutTime}</div>
                  )}
                  {typeof housePolicies.maxGuests === "number" && (
                    <div><strong>Maximum guests:</strong> {housePolicies.maxGuests} (strictly enforced)</div>
                  )}
                  {housePolicies.smoking && (
                    <div><strong>Smoking:</strong> {housePolicies.smoking}</div>
                  )}
                  {housePolicies.parties && (
                    <div><strong>Parties / events:</strong> {housePolicies.parties}</div>
                  )}
                  {housePolicies.pets && (
                    <div><strong>Pets:</strong> {housePolicies.pets}</div>
                  )}
                  {property.propertyRules && (
                    <div className="mt-3 pt-3 border-t border-black/[.06] whitespace-pre-line">
                      {sanitizeChargeProse(sanitizeListingCopy(property.propertyRules, property.slug), occupancy)}
                    </div>
                  )}
                  <div className="text-[13px] text-charcoal/55 pt-2">
                    Full refund policy on the <Link href="/terms" className="text-forest hover:underline">Terms of Service</Link>.
                  </div>
                </div>
              </div>
            )}

            {/* Pricing + payment */}
            <div>
              <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">Pricing &amp; payment</h2>
              <div className="bg-white rounded-[12px] p-6 border border-black/[.06] space-y-2 text-charcoal/75 text-[14px] leading-[1.8]">
                <div>
                  <strong>Rate:</strong>{" "}
                  {pricingNotes.rate
                    ? normRate(pricingNotes.rate)
                    : Number(property.pricePerNight) > 0
                    ? `From ₱${Number(property.pricePerNight).toLocaleString()} per night`
                    : "Rate coming soon"}
                </div>
                {pricingNotes.weeklyDiscount && <div>{pricingNotes.weeklyDiscount}</div>}
                {pricingNotes.monthlyDiscount && <div>{pricingNotes.monthlyDiscount}</div>}
                <div>
                  <strong>Payment methods:</strong>{" "}
                  {pricingNotes.paymentMethods ||
                    "GCash, BPI InstaPay (no fees), Credit/Debit Card (6% processing fee applies)"}
                </div>
                {pricingNotes.deposit && (
                  <div><strong>Payment:</strong> {pricingNotes.deposit}</div>
                )}
                {pricingNotes.cancellation && (
                  <div><strong>Cancellation:</strong> {pricingNotes.cancellation}</div>
                )}
              </div>
            </div>

            {/* Property FAQ */}
            {propertyFaqs.length > 0 && (
              <div>
                <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-4">Frequently asked</h2>
                <div className="space-y-3">
                  {propertyFaqs.map((faq, i) => (
                    <div
                      key={i}
                      className="bg-white rounded-[12px] p-6 border-l-[3px]"
                      style={{ borderLeftColor: "#C4A862", boxShadow: "0 2px 16px rgba(0,0,0,.04)" }}
                    >
                      <h3 className="font-semibold text-forest text-[14.5px] mb-2">{faq.question}</h3>
                      <p className="text-charcoal/70 text-[14px] leading-[1.75]">{faq.answer}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-4 text-[13px] text-charcoal/55">
                  More common questions on our <Link href="/faq" className="text-forest hover:underline">FAQ page</Link>.
                </div>
              </div>
            )}

            {/* Wedding cross-link. Only the two configurations a wedding party
                realistically books — the entourage-sized ones. Not on the
                sleeps-7 configuration, where the pitch doesn't hold. */}
            {WEDDING_PAGE_SLUGS.includes(property.slug) && (
              <div
                className="rounded-[14px] p-6 border-l-[3px]"
                style={{ borderLeftColor: "#C4A862", background: "rgba(196,168,98,0.06)" }}
              >
                <h2 className="font-semibold text-charcoal text-[15px] mb-2">Booking for a wedding?</h2>
                <p className="text-charcoal/70 text-[14.5px] leading-[1.75]">
                  We wrote a page on{" "}
                  <Link href="/weddings-accommodation" className="text-forest hover:underline font-medium">
                    where your wedding party stays in Lipa
                  </Link>{" "}
                  — drive times to the churches, what a whole house changes on the morning of, and
                  how many people we can sleep across both houses.
                </p>
              </div>
            )}

            {/* Book direct CTA */}
            <div
              className="rounded-[16px] p-8"
              style={{
                background:
                  "linear-gradient(135deg, rgba(59,83,35,0.06), rgba(196,168,98,0.10))",
                border: "1px solid rgba(59,83,35,0.15)",
              }}
            >
              <h2 className="font-serif font-semibold text-charcoal text-[1.3rem] mb-2">Book direct, save 15–20%</h2>
              <p className="text-charcoal/70 text-[14.5px] leading-[1.75] mb-4">
                Skip the platform service fee, talk to a real host, get more flexible cancellations and check-in. Use the booking card on this page or message Melody on the homepage — we usually reply within an hour during the day.
              </p>
              <div className="flex flex-wrap gap-3">
                <Link
                  href="/#contact"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-full text-[13.5px] font-semibold text-white"
                  style={{
                    background: "linear-gradient(135deg,#FF5371,#E03D5A)",
                    boxShadow: "0 4px 14px rgba(255,83,113,.30)",
                  }}
                >
                  <i className="fa-solid fa-envelope" /> Message us
                </Link>
                {/* Was blog article #6, retired and 301'd to /staycation. The
                    book-direct argument now lives in that page's "The 14-20%
                    you don't pay" section. */}
                <Link
                  href="/staycation"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-full text-[13.5px] font-semibold transition-all duration-300 hover:bg-black/5"
                  style={{
                    color: "#2C2C2C",
                    border: "2px solid rgba(44,44,44,0.22)",
                  }}
                >
                  <i className="fa-solid fa-circle-info" /> Why book direct
                </Link>
              </div>
            </div>
          </div>

        </div>
      </main>

      {/* Mobile-only persistent CTA. Desktop is covered by the sticky right rail. */}
      {Number(property.pricePerNight) > 0 && (
        <StickyBookingBar
          slug={property.slug}
          name={property.name}
          pricePerNight={Number(property.pricePerNight)}
          maxGuests={property.maxGuests}
        />
      )}
      </BookingQuoteProvider>

      <Footer />
    </>
  );
}
