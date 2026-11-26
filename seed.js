/**
 * Seed catalog.
 *
 * All money is integer kobo (1 naira = 100 kobo) so no float ever touches a
 * price. Ratings are NOT stored here — they are derived from the reviews array
 * on every read, so an average can never drift from its own data.
 */

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

let seq = 0;
const review = (name, rating, body, days) => ({
  id: "rv_" + (++seq).toString(36).padStart(4, "0"),
  name,
  rating,
  body,
  at: daysAgo(days)
});

export const SEED = {
  version: 1,
  products: [
    {
      id: "mt-01",
      name: "Safety Matches, Pack of 10",
      cat: "Staples",
      priceKobo: 5000,
      wasKobo: null,
      stock: 240,
      badge: "",
      img: "/img/matches.jpg",
      desc: "Ten boxes, strike-anywhere heads. The box that lives by the stove.",
      reviews: [
        review("Ngozi E.", 5, "Cheap and it lights first strike. I buy ten every month.", 3),
        review("Tunde A.", 4, "Good matches. Box gets soft if the kitchen is damp.", 9),
        review("Halima Y.", 5, "No dud in the whole pack so far.", 21)
      ]
    },
    {
      id: "wt-02",
      name: "Pure Water Sachet, Bag of 20",
      cat: "Staples",
      priceKobo: 10000,
      wasKobo: null,
      stock: 120,
      badge: "",
      img: "/img/water.jpg",
      desc: "NAFDAC-sealed sachets, bagged cold. Delivered same day inside Lagos.",
      reviews: [
        review("Emeka U.", 5, "Cold when it landed. That is all I ask.", 1),
        review("Bola A.", 4, "Fine. One sachet was leaking in the bag.", 6),
        review("Sadiq M.", 5, "Cheaper than the kiosk downstairs.", 14)
      ]
    },
    {
      id: "cd-03",
      name: "Candle, Tall Pillar",
      cat: "Staples",
      priceKobo: 20000,
      wasKobo: 25000,
      stock: 88,
      badge: "sale",
      img: "/img/candle.jpg",
      desc: "Burns about six hours. Holds up when NEPA takes the light.",
      reviews: [
        review("Chinedu O.", 4, "Burns long. Waxes the plate if you don't put a saucer.", 2),
        review("Aisha B.", 5, "Bought three. Lasted the whole weekend outage.", 11),
        review("Femi D.", 3, "Good candle but the wick drowned halfway once.", 18)
      ]
    },
    {
      id: "sp-04",
      name: "Bar Soap, Pine",
      cat: "Staples",
      priceKobo: 40000,
      wasKobo: null,
      stock: 64,
      badge: "",
      img: "/img/soap.jpg",
      desc: "Hard milled, pine tar. Lasts longer than the soft ones.",
      reviews: [
        review("Grace I.", 5, "Smells clean, not perfumey. Whole family uses it.", 4),
        review("Yusuf M.", 4, "Lasts. A bit drying in harmattan.", 12)
      ]
    },
    {
      id: "cp-05",
      name: "Enamel Camp Cup",
      cat: "Camp",
      priceKobo: 45000,
      wasKobo: null,
      stock: 60,
      badge: "",
      img: "/img/cup.jpg",
      desc: "0.4 L, rolled rim, chip-resistant. Coffee tastes better with a dent in it.",
      reviews: [
        review("Ada N.", 5, "Dropped it twice on concrete. One small chip, still holds.", 2),
        review("Seyi O.", 4, "Handle gets hot. Wrap a cloth.", 8),
        review("Ibrahim K.", 5, "Bought four for the boys. Good weight.", 26)
      ]
    },
    {
      id: "sm-06",
      name: "Leather Strop + Compound",
      cat: "Tools",
      priceKobo: 60000,
      wasKobo: null,
      stock: 11,
      badge: "",
      img: "/img/strop.jpg",
      desc: "Vegetable-tanned cowhide on oak, green compound bar. Brings an edge back.",
      reviews: [
        review("Kunle A.", 5, "Took a dull knife back to shaving in ten minutes.", 5),
        review("Peter O.", 4, "Good leather. Compound is small but lasts.", 15)
      ]
    },
    {
      id: "bt-07",
      name: "Enamel Bottle 1 L",
      cat: "Camp",
      priceKobo: 65000,
      wasKobo: null,
      stock: 0,
      badge: "",
      img: "/img/bottle.jpg",
      desc: "Steel core, speckled enamel, cork stopper with a wire bail. Survives a pack.",
      reviews: [
        review("Amaka C.", 4, "Keeps water cold a while. Cork swells, so it seals.", 7),
        review("Musa B.", 5, "Two years old, one dent, zero leaks.", 40)
      ]
    },
    {
      id: "rp-08",
      name: "Tarred Bank Line, 100 m",
      cat: "Cordage",
      priceKobo: 70000,
      wasKobo: null,
      stock: 40,
      badge: "",
      img: "/img/rope.jpg",
      desc: "#36 nylon, tar-coated. Holds knots, resists rot, does not mind rain.",
      reviews: [
        review("Ifeanyi N.", 5, "Tied down a tarp through two storms. No slip.", 3),
        review("Zainab A.", 4, "Sticky on the hands first day. Fine after.", 10),
        review("Daniel E.", 5, "100 m is a lot of rope for this money.", 19)
      ]
    },
    {
      id: "hl-09",
      name: "Wool Field Cap",
      cat: "Apparel",
      priceKobo: 85000,
      wasKobo: null,
      stock: 18,
      badge: "new",
      img: "/img/cap.jpg",
      desc: "Merino melton, ear flaps, cotton lining. Warm when wet, which matters.",
      reviews: [
        review("Tayo F.", 5, "Warm on the plateau at night. No itch.", 6),
        review("Blessing O.", 4, "Runs a bit small. Order one up.", 13)
      ]
    },
    {
      id: "lk-10",
      name: "Brass Padlock, 50 mm",
      cat: "Hardware",
      priceKobo: 90000,
      wasKobo: null,
      stock: 22,
      badge: "",
      img: "/img/lock.jpg",
      desc: "Solid brass body, hardened shackle, three keys. Picks like a brass lock should.",
      reviews: [
        review("Samuel A.", 4, "Heavy, solid. Key turns clean.", 5),
        review("Chika U.", 5, "On the gate for eight months, no rust.", 22)
      ]
    },
    {
      id: "kn-11",
      name: "Bushcraft Knife 01",
      cat: "Tools",
      priceKobo: 180000,
      wasKobo: 220000,
      stock: 12,
      badge: "sale",
      img: "/img/knife.jpg",
      desc: "1095 high-carbon blade, full tang, micarta scales. Sharpens on a river stone.",
      reviews: [
        review("Obinna K.", 5, "Full tang is real. Batoned firewood, no play in the handle.", 1),
        review("Hauwa S.", 4, "Carbon steel rusts if you leave it wet. Oil it.", 9),
        review("Gbenga T.", 5, "Came sharp enough to shave arm hair.", 17)
      ]
    },
    {
      id: "cw-12",
      name: "Waxed Canvas Tote",
      cat: "Canvas",
      priceKobo: 190000,
      wasKobo: null,
      stock: 5,
      badge: "new",
      img: "/img/tote.jpg",
      desc: "18 oz waxed duck, copper rivets, saddle-stitched handles. Softens with age.",
      reviews: [
        review("Rita M.", 5, "Carries a laptop and a market run without sagging.", 4),
        review("Uche P.", 4, "Stiff at first. It softens up nicely.", 20)
      ]
    },
    {
      id: "lt-13",
      name: "Storm Lantern",
      cat: "Camp",
      priceKobo: 250000,
      wasKobo: null,
      stock: 9,
      badge: "",
      img: "/img/lantern.jpg",
      desc: "Brass burner, borosilicate globe, 9-hour burn on a fill. Cuts real wind.",
      reviews: [
        review("Victor N.", 5, "Light is warm and steady. Wind does not touch it.", 2),
        review("Esther B.", 4, "Globe is glass — pack it properly.", 16),
        review("Kelechi A.", 5, "Best thing in the house when light goes.", 31)
      ]
    },
    {
      id: "ax-14",
      name: "Felling Axe, 26\"",
      cat: "Tools",
      priceKobo: 320000,
      wasKobo: null,
      stock: 6,
      badge: "",
      img: "/img/axe.jpg",
      desc: "Forged carbon head, oiled hickory haft. Bites deep and holds an edge.",
      reviews: [
        review("Jacob O.", 5, "Split a season of firewood. Head has not loosened.", 8),
        review("Aliyu D.", 4, "Handle needed a light sanding out of the box.", 25)
      ]
    },
    {
      id: "lg-15",
      name: "Cast Iron Skillet 10\"",
      cat: "Kitchen",
      priceKobo: 420000,
      wasKobo: null,
      stock: 14,
      badge: "",
      img: "/img/skillet.jpg",
      desc: "Pre-seasoned, sand-cast, 2.4 kg. The last pan you buy if you treat it right.",
      reviews: [
        review("Funmi A.", 5, "Eggs slide. Nothing sticks after a month of use.", 3),
        review("Nnamdi C.", 4, "Heavy — that is the point, but know it.", 12),
        review("Hassan I.", 5, "Better than the non-stick that died in a year.", 28)
      ]
    },
    {
      id: "gr-16",
      name: "Cold-Handle Grinder",
      cat: "Kitchen",
      priceKobo: 550000,
      wasKobo: 620000,
      stock: 3,
      badge: "sale",
      img: "/img/grinder.jpg",
      desc: "Hand burr grinder, conical steel, walnut body. Consistent from espresso to press.",
      reviews: [
        review("Damilola R.", 5, "Grind is even. Worth the arm work.", 6),
        review("Suleiman B.", 4, "Slow for a full pot. Quiet and consistent though.", 14)
      ]
    }
  ],
  orders: []
};
