// Pure data — B34 (Cozy 1-Bedroom + Spacious 2-Bedroom) property SEO content.
// Deliberately has NO Prisma import and NO top-level side effects: it exists
// so this content can be imported by both prisma/seed-property-seo.ts (the
// seeding script) and scripts/fix-property-content.ts (the one-time
// production content-correction script) without either accidentally
// triggering the other's write routine. See DEC-016 for why this file exists.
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
  checkInTime: string;
  checkOutTime: string;
  maxGuests: number;
  smoking: string;
  parties: string;
  pets: string;
  notes?: string[];
};

type PricingNotes = {
  rate: string;
  weeklyDiscount: string;
  monthlyDiscount: string;
  paymentMethods: string;
  deposit: string;
  cancellation: string;
};

type PropertyFaq = { question: string; answer: string };

export type PropertySeoContent = {
  slug: string;
  seoTitle: string;
  seoDescription: string;
  tagline: string;
  heroSummary: string;
  description: string;
  bestForSegments: BestForSegment[];
  amenityDetails: AmenitySection[];
  neighborhoodPlaces: NeighborhoodGroup[];
  housePolicies: HousePolicies;
  pricingNotes: PricingNotes;
  propertyFaqs: PropertyFaq[];
  imageAlts: string[];
  aggregateReviewCount: number;
  aggregateReviewRating: number;
};

export const TWO_BR: PropertySeoContent = {
  slug: "spacious-2-bedroom",
  seoTitle:
    "Spacious 2BR Vacation Rental in Lipa City, Batangas — Sleeps 10 | Haven in Lipa",
  seoDescription:
    "Family-friendly 2-bedroom vacation rental in Lipa City. Sleeps 10, full kitchen, fast WiFi, parking. ₱2,800/night. Book direct and save 15–20%.",
  tagline: "For barkadas and two families — up to 10",
  heroSummary:
    "A two-bedroom vacation rental in a quiet gated village in Lipa City, Batangas — built for families, barkadas, and group trips. Sleeps up to 10 across two private bedrooms and a living-room daybed, a full kitchen for cooking real meals, fast WiFi, Netflix, and parking inside the village. From ₱2,800 per night. Twenty-one verified guest reviews and counting. One hour from Manila via SLEX/STAR Tollway.",
  description:
    "This isn't a hotel suite and it isn't a generic short-term rental. It's a real two-bedroom unit in a quiet residential village — the kind of place a Manila family rents for a weekend, leaves with everyone in a better mood, and books again.\n\nTwo private bedrooms mean parents and kids (or two couples on a barkada trip) get real sleep. The full kitchen means breakfast happens on your schedule and you don't burn ₱2,000 every morning at a hotel restaurant. The fiber WiFi, 500+ Mbps, means everyone streams Netflix on different devices without the buffering arguments. Parking is in a garage that fits a full-size SUV.\n\nLipa City sits at about 300 meters elevation — cool air, quiet streets, real food. SM City Lipa is about 20 minutes away by car and Casa Marikit about 30, depending on traffic. Most guests don't go back to Manila on Sunday wishing they had a third night. They just rebook for the next month.",
  bestForSegments: [
    {
      title: "Families with kids",
      body: "Two bedrooms, one kitchen, one garage that fits a full-size SUV. Bunk the kids together, parents in their own room. The living area gives the toddler somewhere to play that isn't your bedroom. Induction cooktop and fridge mean snacks and milk on demand. SM Lipa for diaper runs is about 20 minutes away by car. Mary Mediatrix and Lipa Medix hospitals are within 10 minutes for peace of mind.",
      internalLinkLabel: "Read our family staycation guide",
      internalLinkUrl:
        "https://blog.haveninlipa.com/family-staycation-lipa-city-batangas/",
    },
    {
      title: "Barkada trips, 6 to 10 people",
      body: "Sleeping ten in this unit is comfortable, not crammed. The group splits across the two bedrooms plus the living room's IKEA daybed (sleeps 3). Cook breakfast as a team, drive to Taal Heritage Town for the afternoon, regroup at the unit for a karaoke-and-lechon dinner. The kitchen has the cookware to actually pull this off.",
      internalLinkLabel: "Taal Volcano day trip guide",
      internalLinkUrl:
        "https://blog.haveninlipa.com/taal-volcano-day-trip-from-lipa-city-2026-updated-guide/",
    },
    {
      title: "Work trips with extended family",
      body: "Some guests use this unit for hybrid trips — one couple sleeps in the master, in-laws or extended family in the second bedroom. The two private bedrooms make it work without anyone resenting the arrangement on Sunday morning.",
    },
  ],
  amenityDetails: [
    {
      section: "Bedrooms (sleeps 10)",
      items: [
        "Master bedroom — queen bed plus a floor mattress (sleeps 3), blackout curtains, AC, ample closet space",
        "Second bedroom — bunk bed plus a floor mattress (sleeps 4), AC, closet",
        "Living room — IKEA daybed (sleeps 3)",
        "All linens, pillows, blankets provided fresh per stay",
        "Bedside lamps and outlets for phone charging on both sides of each bed",
        "All beds, mattresses and furniture are from IKEA",
      ],
    },
    {
      section: "Kitchen (full)",
      body: "You can cook a full Filipino breakfast (tapsilog, longsilog, hot sinigang) without buying a single piece of equipment. Bring the groceries, that's it.",
      items: [
        "Induction cooktop with ventilation hood",
        "Refrigerator with freezer",
        "Microwave, electric kettle, rice cooker, drip coffee maker",
        "Pots, pans, cooking utensils, knives, chopping board",
        "Plates, glasses, mugs, cutlery for 10",
        "Dish soap, sponge, dish rack",
        "Dining table that seats 6 (additional folding chairs available)",
      ],
    },
    {
      section: "Bathroom",
      items: [
        "Shower with consistent water heater",
        "Hand soap and toilet paper provided",
        "Hairdryer available on request",
        "Bath towels per guest",
      ],
    },
    {
      section: "Living + work area",
      items: [
        "Smart TV with Netflix Premium included",
        "Fiber WiFi at 500+ Mbps (speed-tested by guests, real number)",
        "Sofa, coffee table, floor space for kids or yoga",
        "Dining table doubles as a work desk if needed",
      ],
    },
    {
      section: "Outdoor + village",
      items: [
        "Garage parking inside the gated village, fits a full-size SUV",
        "24-hour village security",
        "Walking distance to a sari-sari store and a small bakery",
        "About 20 minutes by car to SM Lipa; hospitals within 10 minutes",
      ],
    },
  ],
  neighborhoodPlaces: [
    {
      radiusLabel: "5 minutes by car",
      places: [
        "Cafe de Lipa",
        "Mary Mediatrix Medical Center",
        "Lipa Medix Medical Center",
      ],
    },
    {
      radiusLabel: "10 to 15 minutes by car",
      places: [
        "San Sebastian Cathedral",
        "Beegee's Lomi House",
        "Carmelite Monastery",
      ],
    },
    {
      radiusLabel: "About 20 to 30 minutes by car",
      places: [
        "SM Lipa (mall, grocery, pharmacy, food court) — about 20 minutes",
        "Casa Marikit Restaurant — about 30 minutes",
      ],
    },
    {
      radiusLabel: "30 to 45 minutes by car",
      places: [
        "Tagaytay Ridge restaurants and viewpoints",
        "Taal Heritage Town",
        "Taal Lake boat tour jump-off (Talisay)",
      ],
    },
    {
      radiusLabel: "Walking distance",
      places: ["Sari-sari store", "Small bakery", "Tricycle stop for short rides"],
    },
  ],
  housePolicies: {
    checkInTime: "2:00 PM onwards",
    checkOutTime: "12:00 PM (noon)",
    maxGuests: 10,
    smoking: "No smoking inside the unit — designated outdoor smoking area",
    parties: "No parties or events — this is a residential village, not an event venue",
    pets: "No pets allowed at this time",
    notes: ["Maximum guests strictly enforced for safety and insurance"],
  },
  pricingNotes: {
    rate: "₱2,800 per night",
    weeklyDiscount: "Weekly stays (7+ nights): ask about the discount when you message",
    monthlyDiscount: "Monthly stays: dedicated rate available — message for terms",
    paymentMethods:
      "GCash, BPI InstaPay (no fees), Credit/Debit Card (6% processing fee applies)",
    deposit: "Full payment required at the time of booking to secure your dates",
    cancellation: "100% refund 7+ days out; 50% refund 3–7 days out; no refund inside 3 days",
  },
  propertyFaqs: [
    {
      question: "Is the unit good for families with toddlers?",
      answer:
        "Yes — full kitchen for snacks and milk on demand, baby-safe living area, SM Lipa about 20 minutes away by car for diapers and supplies, and hospitals within 10 minutes. The unit has a loft accessed by an internal staircase, so for crawlers and very young toddlers we recommend a stair gate. Message us before booking and we'll advise based on your dates.",
    },
    {
      question: "How many guests can sleep here comfortably?",
      answer:
        "Ten guests fit comfortably: the master (queen + floor mattress, 3), the bunk room (bunk bed + floor mattress, 4) and the IKEA daybed in the living room (3). We strictly cap at 10.",
    },
    {
      question: "Is parking safe?",
      answer:
        "Parking is inside a gated village with 24-hour security. The garage fits a full-size SUV, such as a Toyota Fortuner, and there's also ample street parking directly in front of the property.",
    },
    {
      question: "How fast is the WiFi really?",
      answer:
        "Speed-tested at 500+ Mbps, with a backup internet connection available. Multiple Netflix streams, video calls, kids' tablets — all simultaneously, no buffering.",
    },
    {
      question: "Can we cook in the unit?",
      answer:
        "Yes. Induction cooktop, full kitchen, all cookware. Bring groceries from SM Lipa or the public market.",
    },
    {
      question: "Is the village quiet at night?",
      answer:
        "Yes. The village is residential and well-mannered — by 9 to 10 PM most evenings, you'll hear crickets, not parties.",
    },
    {
      question: "What if our plans change?",
      answer:
        "Booking direct, our cancellation policy is more flexible than most platforms. 100% refund 7+ days out, 50% inside 7 days, no refund inside 3 days. Special situations? Message Melody.",
    },
    {
      question: "Why book direct instead of through Airbnb?",
      answer:
        "You save the 14 to 20% Airbnb service fee, talk to a real host instead of a call center, and get more flexible cancellations and check-in.",
    },
  ],
  imageAlts: [
    "Spacious 2BR vacation rental living room in Lipa City Batangas with sofa Netflix TV",
    "Master bedroom with queen bed and AC at HavenInLipa 2BR rental Lipa City",
    "Second bedroom with double and single bed at HavenInLipa 2BR rental Lipa",
    "Full kitchen with induction cooktop, fridge and cookware at HavenInLipa 2BR Lipa City rental",
    "Dining table for 6 at HavenInLipa 2BR Lipa City vacation rental",
    "Bathroom with shower and water heater at HavenInLipa 2BR Lipa City rental",
    "HavenInLipa 2BR vacation rental exterior in gated Lipa City Batangas village",
    "Inside-village parking at HavenInLipa 2BR rental Lipa City Batangas",
  ],
  aggregateReviewCount: 21,
  aggregateReviewRating: 5.0,
};

export const ONE_BR: PropertySeoContent = {
  slug: "cozy-1-bedroom",
  seoTitle:
    "Cozy 1BR Vacation Rental in Lipa City, Batangas — Fiber WiFi at 500+ Mbps | Haven in Lipa",
  seoDescription:
    "Cozy 1-bedroom vacation rental in Lipa City. Sleeps 6, full kitchen, fiber WiFi at 500+ Mbps, Netflix, solar power. ₱1,500/night. Book direct, save 15–20%.",
  tagline: "For couples and remote workers — sleeps 6",
  heroSummary:
    "A one-bedroom vacation rental in a quiet gated village in Lipa City, Batangas — designed for couples, solo digital nomads, and small group stays. Sleeps up to 6, full kitchen, fiber WiFi at 500+ Mbps (speed-tested), Netflix Premium, solar-powered backup, and parking inside the village. From ₱1,500 per night. Thirty-two verified guest reviews. One hour from Manila via SLEX/STAR Tollway.",
  description:
    "This is the unit guests rebook. Couples on weekend getaways, remote workers logging Manila hours from a quieter address, single travelers who want a real apartment instead of a hotel room. The 1BR has a way of getting under people's skin — they come for one weekend and start asking about monthly rates.\n\nThe bedroom is genuinely restful. The kitchen is fully equipped, not symbolic. The WiFi runs at 500+ Mbps tested speeds, and during brownouts the solar backup keeps essentials running. The village is gated, quiet by 9 PM, and about 20 minutes by car from SM Lipa for groceries.\n\nIt's not a luxury suite. It's a comfortable, well-equipped private home. That turns out to be exactly what most people actually want.",
  bestForSegments: [
    {
      title: "Couples on a weekend getaway",
      body: "The 1BR is the right size for two people who want privacy without a hotel's hospitality theatre. Real bedroom, real kitchen, real living room, your own front door. Cook breakfast in your pajamas. Stream a movie at midnight. Sleep in.",
      internalLinkLabel: "Romantic getaway in Batangas — 2-day plan",
      internalLinkUrl:
        "https://blog.haveninlipa.com/romantic-getaway-batangas-lipa-city/",
    },
    {
      title: "Remote workers and digital nomads",
      body: "If you're tired of Manila WiFi, BGC office overhead, or just need a quiet place to grind for a week or a month — this is the unit built for it. Fiber WiFi at 500+ Mbps, dedicated workspace at the dining table, fast water heater for morning showers, no roommates, no co-working noise.",
      internalLinkLabel: "Remote work staycation guide",
      internalLinkUrl:
        "https://blog.haveninlipa.com/work-from-lipa-the-affordable-remote-work-staycation-near-manila/",
    },
    {
      title: "Small groups (up to 6)",
      body: "Three friends on a long weekend, a small family with one or two kids, a couple plus parents visiting from the province. The unit sleeps 6: the loft bedroom (queen bed + floor mattress, sleeps 3) and the living room's IKEA daybed (sleeps 3). For groups of 7+, the 2BR is the better fit.",
      internalLinkLabel: "See the Spacious 2BR",
      internalLinkUrl: "/properties/spacious-2-bedroom",
    },
  ],
  amenityDetails: [
    {
      section: "Loft bedroom (sleeps 3)",
      items: [
        "Queen-size bed plus a floor mattress, freshly made per stay",
        "Blackout curtains for late sleepers and shift workers",
        "AC, fan",
        "Bedside lamps and outlets on both sides",
        "Closet with hangers",
        "All beds, mattresses and furniture are from IKEA",
      ],
    },
    {
      section: "Living + sleeping area extension (additional 3 guests)",
      items: [
        "IKEA daybed (sleeps 3)",
        "Coffee table, smart TV with Netflix Premium",
        "Floor space for yoga mat or kid play",
      ],
    },
    {
      section: "Kitchen (full)",
      items: [
        "Induction cooktop with ventilation",
        "Refrigerator with freezer",
        "Microwave, electric kettle, drip coffee maker, rice cooker",
        "Pots, pans, knives, chopping board, cooking utensils",
        "Plates, glasses, mugs, cutlery for 6",
        "Dish soap, sponge, dish rack",
        "Compact dining table (seats 4)",
      ],
    },
    {
      section: "Bathroom",
      items: [
        "Shower with consistent water heater",
        "Hand soap, toilet paper provided",
        "Bath towels for each guest",
        "Hairdryer on request",
      ],
    },
    {
      section: "Work + entertainment",
      items: [
        "Fiber WiFi at 500+ Mbps (speed-tested, tested again, still 500+)",
        "Netflix Premium (4K, multiple devices)",
        "Smart TV in the living area",
        "Solar power backup — essentials stay on during a brownout",
      ],
    },
    {
      section: "Outdoor + village",
      items: [
        "Garage parking inside the gated village, fits a full-size SUV",
        "24-hour security",
        "Walking distance to a sari-sari, small bakery, tricycle stop",
        "About 20 minutes by car to SM Lipa; hospitals within 10 minutes",
      ],
    },
  ],
  neighborhoodPlaces: [
    {
      radiusLabel: "5 minutes by car",
      places: [
        "Cafe de Lipa",
        "Mary Mediatrix Medical Center",
      ],
    },
    {
      radiusLabel: "10 to 15 minutes by car",
      places: [
        "San Sebastian Cathedral",
        "Beegee's Lomi House",
        "Carmelite Monastery",
      ],
    },
    {
      radiusLabel: "About 20 to 30 minutes by car",
      places: [
        "SM Lipa (mall, supermarket, pharmacy, food court) — about 20 minutes",
        "Casa Marikit Restaurant — about 30 minutes",
      ],
    },
    {
      radiusLabel: "30 to 45 minutes by car",
      places: [
        "Tagaytay Ridge restaurants",
        "Taal Heritage Town",
        "Antonio's, Bag of Beans, Sonya's Garden (date-night options)",
      ],
    },
  ],
  housePolicies: {
    checkInTime: "2:00 PM onwards",
    checkOutTime: "12:00 PM (noon)",
    maxGuests: 6,
    smoking: "No smoking inside the unit — outdoor smoking only",
    parties: "No parties or events — residential village",
    pets: "No pets allowed at this time",
    notes: ["Maximum guests strictly enforced"],
  },
  pricingNotes: {
    rate: "₱1,500 per night",
    weeklyDiscount: "Weekly stays (7+ nights): ask about the discount when you message",
    monthlyDiscount:
      "Monthly stays (28+ nights): dedicated remote-work rate available — message for terms",
    paymentMethods:
      "GCash, BPI InstaPay (no fees), Credit/Debit Card (6% processing fee applies)",
    deposit: "Full payment required at the time of booking to secure your dates",
    cancellation: "100% refund 7+ days out; 50% refund 3–7 days out; no refund inside 3 days",
  },
  propertyFaqs: [
    {
      question: "Is the WiFi actually fast?",
      answer:
        "Yes — fiber at 500+ Mbps, speed-tested by guests on multiple devices, with a backup internet connection available. Designed for remote work and multi-device streaming.",
    },
    {
      question: "Is there a workspace?",
      answer:
        "The dining table doubles as a workspace and is comfortable for a laptop and external monitor if you bring one. Outlets are positioned within reach.",
    },
    {
      question: "How quiet is it for video calls?",
      answer:
        "Very. The village is residential, the unit has no shared walls in active use, and there's no construction or business noise nearby. Confirmed by remote workers who've taken full days of calls without issue.",
    },
    {
      question: "What if there's a brownout?",
      answer:
        "The unit has solar power backup that keeps essentials (WiFi, lights, phone charging) running during typical brownouts. Air conditioning is on the main grid.",
    },
    {
      question: "Is the bed comfortable?",
      answer:
        "Queen mattress, recently checked. If you need an extra firm or extra soft pillow, message us before check-in and we'll set it up.",
    },
    {
      question: "Can two couples share the unit?",
      answer:
        "Yes — the unit sleeps six: the queen bed and floor mattress in the loft bedroom (3) plus the IKEA daybed in the living room (3). Two couples is workable for a short stay, but most couples prefer the privacy of separate rooms — for that, the 2BR is the better fit.",
    },
    {
      question: "Can I do a long stay (1 week+ or 1 month+)?",
      answer:
        "Yes. We have weekly and monthly rates for extended stays — message us for availability and pricing.",
    },
    {
      question: "Why book direct instead of through Airbnb?",
      answer:
        "You save the 14 to 20% Airbnb service fee, talk to a real host instead of a call center, and get more flexible cancellations and check-in.",
    },
  ],
  imageAlts: [
    "Cozy 1BR vacation rental living room in Lipa City Batangas with smart TV and Netflix",
    "Bedroom with queen bed at HavenInLipa Cozy 1BR rental Lipa City",
    "Full kitchen at HavenInLipa Cozy 1BR vacation rental in Lipa City Batangas",
    "Workspace at HavenInLipa Cozy 1BR with fiber WiFi remote work setup",
    "Bathroom with shower and water heater at HavenInLipa Cozy 1BR Lipa City",
    "HavenInLipa Cozy 1BR vacation rental exterior in Lipa City gated village",
    "Solar power backup at HavenInLipa Cozy 1BR Lipa City vacation rental",
  ],
  aggregateReviewCount: 32,
  aggregateReviewRating: 5.0,
};
