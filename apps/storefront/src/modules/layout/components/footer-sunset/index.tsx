import type { CSSProperties, ReactNode, SVGProps } from "react"
import Sticker, { STICKER_FILL, STICKER_INK } from "@modules/common/icons/sticker"
import { SUNSET_POINTER_MARKUP } from "./pointer"

/**
 * Footer sunset: inline vector art (no raster logo, canvas or 3D library) that closes
 * the page above the footer's link band. Decorative only: the wrapper is aria-hidden and holds no text or link.
 *
 * The picture is the brand: the site's black for the sky, a sun that IS the round RF mark (the logo's own shape used
 * as one SVG symbol at full sun size, never redrawn: 28 CSS depth slices, a gradient face and a light rim), a pink
 * grid floor, near-black mountains and clouds with a pink rim, and six sticker accents in the product card bolt's
 * drawing style.
 *
 * It is a 2.5D scene: one CSS `perspective` box, every layer placed at its own depth (`--z`, in hundredths of the scene
 * width, positive is further away), and the floor is a real plane tilted back from the horizon. Each depth layer is
 * scaled back to its drawn size, so at rest the picture is exactly the flat composition and parallax comes from the
 * perspective alone when the scene tilts (pointer) or dollies (scroll). Styles: "Footer sunset" in styles/original/shell.css.
 * The scene is always 3:1 (viewBox 1440 x 480) and anchored to the bottom; a phone shows its middle.
 *
 * The scene also moves on its own while it is near the viewport (stylesheet only, transform and opacity only): the
 * sun's cut bands travel down, the grid flows toward the viewer, a few stars twinkle, the clouds drift, the bolts
 * flicker now and then, the leaves and the pre-roll float. The logo turns gently, a light circles its ring, a shine
 * crosses its letters and a static blurred glow pulses behind it. Only HTML containers or whole SVGs animate,
 * never SVG children or filters. All loops require data-live and no reduced motion, and the checkbox pauses them.
 * The markup is the finished picture with depth, rim and glow before activation and with reduced motion. No new script.
 */

/** The horizon is 332 of 480 units down (69.1667%): the stylesheet's vanishing point and floor hinge use the same figure. */
export const FOOTER_SUNSET_HORIZON = 332 / 480
const SUN = { x: 720, y: 222, r: 170 }
/** Two flat rings of light behind the sun (radius in scene units): the glow, with no gradient and no blur. */
const HALOS = [190, 216]
/** A square box around a circle of the scene, in percent of the 3:1 scene. */
const disc = (r: number) => ({ left: pct(SUN.x - r, 1440), top: pct(SUN.y - r, 480), width: pct(r * 2, 1440) })

const pct = (value: number, of: number) => `${Number(((value / of) * 100).toFixed(3))}%`

/** Small deterministic generator: the stars are the same on every render and every server. */
function stars(count: number) {
  let seed = 20261202
  const next = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  return Array.from({ length: count }, (_, i) => ({
    x: Math.round(-160 + next() * 1760),
    y: Math.round(6 + next() * next() * 250),
    r: Number((0.6 + next() * 0.9).toFixed(2)),
    o: Number((0.4 + next() * 0.6).toFixed(2)),
    pink: i % 7 === 3,
  }))
}
const STARS = stars(46)
/** Every fifth star twinkles: those are tiny elements of their own, the rest stay one still drawing. */
const twinkles = (i: number) => i % 5 === 2

/**
 * Cut bands of the sun, as progress (0 to 1) along their way down from under the letters to the horizon: a band is
 * thin where it appears and thick where it sinks behind the ridge. The stylesheet places each one from `--p` and,
 * when the scene is live, moves it along the same path, so the still is one frame of the motion.
 */
const SUN_BANDS = [0.1, 0.3, 0.5, 0.7, 0.9]

/** The approved master paths, copied exactly from public/brand/rf-mark.svg. Every depth and effect reuses them. */
function SunMark() {
  return (
    <>
      <svg width="0" height="0" className="rf-sunset-defs" focusable={false}>
        <defs>
          <symbol id="rf-sunset-logo" viewBox="0 0 1536 1536">
            <path id="rf-sunset-ring" fillRule="evenodd" d="M2 768a766 766 0 1 0 1532 0a766 766 0 1 0 -1532 0ZM137.61 768a630.39 630.39 0 1 0 1260.78 0a630.39 630.39 0 1 0 -1260.78 0Z" />
            <path id="rf-sunset-letters" fillRule="evenodd" d="M 440.500 459.383 C 429.830 462.082, 423.446 467.287, 420.427 475.748 C 418.342 481.589, 418.364 834.541, 420.449 839.532 C 422.743 845.023, 426.935 849.877, 431.906 852.800 L 436.500 855.500 508.500 855.500 L 580.500 855.500 585.216 852.728 C 590.022 849.903, 593.293 846.256, 596.632 840 C 598.337 836.806, 598.544 833.093, 599 797.470 L 599.500 758.439 602.058 753.470 C 609.126 739.739, 626.296 735.479, 643.953 743.075 C 653.476 747.172, 660.895 758.979, 666.493 778.948 C 667.950 784.145, 669.596 789.245, 670.151 790.282 C 670.706 791.319, 672.689 798.092, 674.558 805.334 C 678.747 821.568, 684.228 839.781, 685.782 842.632 C 686.421 843.805, 689.192 846.785, 691.939 849.255 C 697.312 854.086, 702.572 856, 710.475 856 C 712.999 856, 716.512 856.605, 718.282 857.345 C 724.953 860.134, 724.450 852.188, 725 963.403 C 725.497 1063.834, 725.514 1064.530, 727.624 1069.092 C 729.705 1073.591, 732.491 1076.142, 738.500 1079.049 C 742.398 1080.935, 879.591 1081.800, 887 1079.985 C 893.465 1078.402, 898.475 1074.749, 901.695 1069.272 L 904.500 1064.500 905 1019.500 C 905.560 969.099, 905.493 969.568, 912.824 964.754 C 920.954 959.416, 918.351 959.595, 996 959.029 C 1067.808 958.505, 1068.538 958.479, 1072.500 956.347 C 1083.407 950.478, 1083.703 949.158, 1084.139 904.438 L 1084.500 867.500 1081.751 862.824 C 1079.619 859.197, 1077.713 857.515, 1073.251 855.324 L 1067.500 852.500 994 852 L 920.500 851.500 916.308 849.259 C 905.126 843.282, 902.428 829.066, 910.731 819.876 C 917.919 811.919, 909.695 812.559, 1012 812 C 1113.413 811.446, 1105.842 811.985, 1112.699 804.835 C 1119.550 797.693, 1119.448 798.519, 1119.820 747 C 1120.178 697.324, 1120.039 695.576, 1115.270 689.909 C 1109.462 683.007, 1123.898 683.553, 932.786 683 C 769.313 682.527, 759.976 682.405, 758.302 680.731 C 755.511 677.940, 757.731 675.788, 766.079 673.192 C 788.503 666.218, 793.295 664.417, 801.653 659.824 C 818.888 650.351, 830.612 636.805, 838.334 617.443 C 847.753 593.826, 848.478 564.618, 840.339 536.595 C 834.897 517.853, 830.164 510.283, 814.208 494.800 C 805.104 485.966, 803.251 484.676, 791.725 479.147 C 784.817 475.833, 777.215 472.613, 774.832 471.991 C 772.449 471.369, 766.350 469.547, 761.278 467.943 C 751.826 464.953, 740.514 463.327, 708 460.284 C 684.571 458.091, 448.747 457.297, 440.500 459.383 M 616.764 589.957 C 595.486 596.664, 592.596 629.715, 612.364 640.288 C 616.325 642.406, 617.579 642.499, 642 642.481 C 673.142 642.457, 676.342 641.788, 684.542 633.589 C 698.219 619.911, 692.541 597.506, 673.845 591.383 C 667.874 589.428, 622.073 588.284, 616.764 589.957" />
          </symbol>
          <linearGradient id="rf-sunset-face" x1="0" y1="0" x2=".35" y2="1">
            <stop offset="0" stopColor="#ff9bd5" />
            <stop offset=".45" stopColor="#D1499B" />
            <stop offset="1" stopColor="#b32b80" />
          </linearGradient>
          {/* Object-bounding-box coordinates let an HTML shine move behind a stationary vector clip. */}
          <clipPath id="rf-sunset-shape" clipPathUnits="objectBoundingBox">
            <use href="#rf-sunset-ring" transform="scale(.000651041666667)" clipRule="evenodd" />
            <use href="#rf-sunset-letters" transform="scale(.000651041666667)" clipRule="evenodd" />
          </clipPath>
          <filter id="rf-sunset-rim" x="-5%" y="-5%" width="110%" height="110%">
            <feMorphology operator="erode" radius="5" in="SourceAlpha" result="eroded" />
            <feComposite in="SourceAlpha" in2="eroded" operator="out" result="edge" />
            <feOffset dx="-3" dy="-4" in="edge" result="offset" />
            <feComposite in="offset" in2="SourceAlpha" operator="in" result="rim" />
            <feFlood floodColor="#ffd6ee" />
            <feComposite in2="rim" operator="in" />
          </filter>
          <filter id="rf-sunset-trail"><feGaussianBlur stdDeviation="8" /></filter>
        </defs>
      </svg>
      <div className="rf-sunset-glow" />
      <div className="rf-sunset-mark">
        {Array.from({ length: 28 }, (_, i) => 28 - i).map((slice) => (
          <svg key={slice} className="rf-sunset-slice" viewBox="0 0 1536 1536" focusable={false} style={{ "--slice": slice } as CSSProperties}>
            <use href="#rf-sunset-logo" />
          </svg>
        ))}
        <div className="rf-sunset-front">
          <svg className="rf-sunset-flicker" viewBox="0 0 1536 1536" focusable={false}>
            <use href="#rf-sunset-logo" fill="url(#rf-sunset-face)" />
            <use href="#rf-sunset-logo" filter="url(#rf-sunset-rim)" />
          </svg>
          <div className="rf-sunset-shine"><div className="rf-sunset-sheen" /></div>
          <svg className="rf-sunset-comet" viewBox="0 0 1536 1536" focusable={false}>
            <circle cx="768" cy="768" r="699.2" fill="none" stroke="#ffd6ee" strokeWidth="44" strokeDasharray="260 4400" strokeLinecap="round" filter="url(#rf-sunset-trail)" opacity=".9" />
            <circle cx="768" cy="768" r="699.2" fill="none" stroke="#ffd6ee" strokeWidth="14" strokeDasharray="120 4400" strokeLinecap="round" />
          </svg>
          {SUN_BANDS.map((p) => (
            <div key={p} className="rf-sunset-cut" style={{ ["--p" as string]: p }} />
          ))}
        </div>
      </div>
    </>
  )
}

/** The ridge line, left to right. The low saddle in the middle lets the sun sit on the horizon. */
const RIDGE: [number, number][] = [
  [-220, 334], [-90, 296], [30, 280], [118, 300], [212, 258], [300, 290], [384, 268], [452, 302], [524, 314], [600, 326],
  [662, 318], [720, 327], [786, 316], [846, 324], [904, 306], [984, 274], [1062, 300], [1142, 254], [1232, 292], [1318, 270],
  [1404, 298], [1510, 278], [1660, 334],
]
const RIDGE_PATH = RIDGE.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join("")
/** Slopes that face the sun: a flat lighter facet and a full-strength rim. Each is peak, valley toward the sun, foot. */
const LIT: [number, number][][] = [
  [[30, 280], [118, 300], [84, 334], [44, 334]],
  [[212, 258], [300, 290], [262, 334], [224, 334]],
  [[384, 268], [452, 302], [524, 314], [470, 334], [400, 334]],
  [[984, 274], [904, 306], [846, 324], [900, 334], [970, 334]],
  [[1142, 254], [1062, 300], [1096, 334], [1130, 334]],
  [[1318, 270], [1232, 292], [1262, 334], [1304, 334]],
]
const points = (list: [number, number][]) => list.map(([x, y]) => `${x},${y}`).join(" ")

type Pill = { x: number; y: number; w: number }
/** A cloud bank is a stack of capsules, the same horizontal language as the sun's bands, with a fine rim on top. */
function Cloud({ pills, h = 16 }: { pills: Pill[]; h?: number }) {
  return (
    <g>
      {pills.map((p, i) => (
        <rect key={i} x={p.x} y={p.y} width={p.w} height={h} rx={h / 2} className="rf-sunset-bank" />
      ))}
      {pills.map((p, i) => (
        <path key={`r${i}`} d={`M${p.x + h / 2} ${p.y + 0.75}H${p.x + p.w - h / 2}`} className="rf-sunset-rim" />
      ))}
    </g>
  )
}

/** Every attribute a caller gives a scene (class, data hooks the stylesheet selects on) reaches the SVG element. */
const Scene = ({ children, ...rest }: SVGProps<SVGSVGElement>) => (
  <svg {...rest} viewBox="0 0 1440 480" focusable={false}>
    {children}
  </svg>
)

/** One full layer of the scene behind the horizon plane, at its own depth. */
const Depth = ({ z, children }: { z: number; children: ReactNode }) => (
  <div className="rf-sunset-depth" style={{ ["--z" as string]: z }}>
    {children}
  </div>
)

/** One leaflet pointing up from the origin; the leaf is seven of them fanned from the base. */
const LEAFLET = "M0 0C-4.4-9-4.6-22 0-34 4.6-22 4.4-9 0 0Z"
const LEAF_FAN = [
  { a: -100, s: 0.4 },
  { a: 100, s: 0.4 },
  { a: -66, s: 0.68 },
  { a: 66, s: 0.68 },
  { a: -33, s: 0.88 },
  { a: 33, s: 0.88 },
  { a: 0, s: 1 },
]

/** Leaf and pre-roll are drawn like the bolt sticker: flat fill, thin dark outline, round joins. */
function Leaf() {
  return (
    <svg viewBox="0 0 64 56" focusable={false}>
      <g className="rf-sunset-sticker" data-fill="pink" transform="translate(32 45)">
        <path d="M0-2V8" strokeLinecap="round" />
        {LEAF_FAN.map((l) => (
          <path key={l.a} d={LEAFLET} transform={`rotate(${l.a}) scale(${l.s})`} style={{ strokeWidth: Number((1.7 / l.s).toFixed(2)) }} />
        ))}
      </g>
    </svg>
  )
}

/**
 * An unlit cone pre-roll: narrow at the mouth, three times as wide at the far end, closed with a twist of paper.
 * The mouth end is a rolled paper crutch in the paper's own tone (two faint roll lines), never a coloured band:
 * a band is what makes a tube read as a filter cigarette. One fine seam runs along the paper. Nothing burns.
 */
export const PRE_ROLL = {
  /** Half heights of the cone at the mouth and at the wide end, in viewBox units. */
  mouth: 3.2,
  wide: 9.4,
  twist: "M86 9.5C90 12.6 92.2 15 94.4 15.4L106 9.8 102.4 17 107 23.6 94.4 18.6C92.2 19 90 21.4 86 24.5Z",
  cone: "M8.6 13.8 84 7.6C87.6 9.8 89.6 13.4 89.6 17 89.6 20.6 87.6 24.2 84 26.4L8.6 20.2A3.2 3.2 0 0 1 8.6 13.8Z",
  crutch: "M8.6 13.8 27 12.3V21.7L8.6 20.2A3.2 3.2 0 0 1 8.6 13.8Z",
  rolls: "M13 14.2 16.5 20.4M19.5 13.6 23 20.9",
  seam: "M33 13.6 80 10.6",
  fold: "M97.2 14.6 99.4 20.4",
}
function PreRoll() {
  return (
    <svg viewBox="0 0 112 34" focusable={false}>
      <g className="rf-sunset-sticker" data-fill="paper">
        <path d={PRE_ROLL.twist} data-part="twist" />
        <path d={PRE_ROLL.cone} data-part="cone" />
        <path d={PRE_ROLL.crutch} data-part="crutch" />
        <path d={PRE_ROLL.rolls} data-line="" />
        <path d={PRE_ROLL.seam} data-line="" />
        <path d={PRE_ROLL.fold} data-line="" />
      </g>
    </svg>
  )
}

type Place = { left: number; top: number; width: number }
type Accent = {
  kind: "bolt" | "leaf" | "preroll"
  /** Desktop placement, in percent of the 3:1 scene. */
  at: Place
  /** Phone placement (the phone shows the middle of the scene); null leaves the accent out on phones. */
  phone: Place | null
  turn: number
  from: string
  spin: number
  /** Depth: negative floats in front of the horizon plane. */
  z: number
  /** Its own motion while the scene is live: seconds per loop and seconds into the loop it starts at. */
  loop: number
  lead: number
}

/**
 * The accents: three bolts, two leaves and one pre-roll (six in total, never more; four on a phone).
 * `from` is where each one starts before it settles on scroll.
 */
const ACCENTS: Accent[] = [
  { kind: "bolt", at: { left: 32.4, top: 9.5, width: 7.4 }, phone: { left: 30.2, top: 7, width: 8.4 }, turn: -9, from: "-40%, -90%", spin: -18, z: -6, loop: 7, lead: 1 },
  { kind: "bolt", at: { left: 65.2, top: 6, width: 4.4 }, phone: { left: 61.8, top: 5, width: 5.2 }, turn: 11, from: "50%, -120%", spin: 20, z: -3.5, loop: 9, lead: 5 },
  { kind: "leaf", at: { left: 71, top: 24, width: 6.2 }, phone: { left: 62.6, top: 26, width: 7.4 }, turn: 15, from: "70%, -50%", spin: 24, z: -5, loop: 13, lead: 4 },
  { kind: "preroll", at: { left: 21, top: 43.5, width: 8.8 }, phone: { left: 28.2, top: 40, width: 9.8 }, turn: -21, from: "-60%, -160%", spin: -30, z: -4.5, loop: 16, lead: 9 },
  { kind: "bolt", at: { left: 86.4, top: 27, width: 3.1 }, phone: null, turn: -5, from: "80%, -60%", spin: 14, z: -2, loop: 11, lead: 8 },
  { kind: "leaf", at: { left: 12.6, top: 13, width: 4.6 }, phone: null, turn: -17, from: "-80%, -70%", spin: -22, z: -2.5, loop: 15, lead: 2 },
]

/**
 * The floor plane: 1320 x 240 units, hinged on the horizon. The grid drawing is `run` + 1 cells longer than the plane:
 * `run` cells for the scroll glide and one more for the endless flow, which repeats every cell.
 */
const FLOOR = { w: 1320, h: 240, cell: 40, run: 5 }
const GRID_H = FLOOR.h + FLOOR.cell * (FLOOR.run + 1)

/** A looping part's own tempo, handed to the stylesheet: seconds per loop and a negative delay into the loop. */
const tempo = (loop: number, lead: number) => ({ "--sunset-t": `${Number(loop.toFixed(1))}s`, "--sunset-d": `${-Number(lead.toFixed(1))}s` }) as CSSProperties

export default function FooterSunset() {
  return (
    <>
      {/* The pause control: a plain checkbox the stylesheet reads (no script). It comes first and is a sibling of the
          art, so it is outside the aria-hidden wrapper and `:checked ~ .rf-sunset` reaches every loop. */}
      <input type="checkbox" className="rf-sunset-pause" aria-label="Pause footer animation" title="Pause animation" />
      <FooterSunsetArt />
    </>
  )
}

function FooterSunsetArt() {
  return (
    <div
      className="rf-sunset"
      // The footer's own small script may set `data-live` before React takes over (pointer.ts).
      suppressHydrationWarning
      data-rf-accent="footer"
      aria-hidden="true"
      style={{ ["--rf-sunset-yellow" as string]: STICKER_FILL, ["--rf-sunset-ink" as string]: STICKER_INK }}
    >
      <div className="rf-sunset-stage">
        <div className="rf-sunset-tilt">
          <div className="rf-sunset-world">
            <Depth z={26}>
              <Scene className="rf-sunset-layer">
                {STARS.map((s, i) =>
                  twinkles(i) ? null : (
                    <circle key={i} cx={s.x} cy={s.y} r={s.r} opacity={s.o} className={s.pink ? "rf-sunset-star rf-sunset-pink" : "rf-sunset-star"} />
                  )
                )}
              </Scene>
              {STARS.map((s, i) =>
                twinkles(i) ? (
                  <i key={i} className="rf-sunset-twinkle" style={{ left: pct(s.x, 1440), top: pct(s.y, 480), ...tempo(3.4 + (i % 4) * 0.9, (i * 1.7) % 5) }} />
                ) : null
              )}
            </Depth>

            <Depth z={18}>
              <div className="rf-sunset-layer rf-sunset-sun">
                {HALOS.map((r, i) => (
                  <div key={r} className="rf-sunset-halo" data-ring={i} style={disc(r)} />
                ))}
                {/* The sun is the round RF mark at full size: the ring is its edge, the letters fill the centre. */}
                <div className="rf-sunset-orb" style={disc(SUN.r)}>
                  <SunMark />
                </div>
              </div>
            </Depth>

            <Depth z={12}>
              <div className="rf-sunset-layer rf-sunset-cloud" data-side="left">
                <Scene className="rf-sunset-layer rf-sunset-waft" style={tempo(26, 13)}>
                  <Cloud h={13} pills={[{ x: 120, y: 118, w: 150 }, { x: 60, y: 129, w: 290 }, { x: 150, y: 140, w: 170 }]} />
                  <Cloud h={11} pills={[{ x: 410, y: 70, w: 96 }, { x: 370, y: 79, w: 170 }]} />
                </Scene>
              </div>
            </Depth>
            <Depth z={12}>
              <div className="rf-sunset-layer rf-sunset-cloud" data-side="right">
                <Scene className="rf-sunset-layer rf-sunset-waft" style={tempo(28, 14)}>
                  <Cloud h={13} pills={[{ x: 1150, y: 96, w: 150 }, { x: 1070, y: 107, w: 300 }, { x: 1120, y: 118, w: 190 }]} />
                  <Cloud h={11} pills={[{ x: 930, y: 150, w: 110 }, { x: 900, y: 159, w: 180 }]} />
                </Scene>
              </div>
            </Depth>

            <Depth z={9}>
              <Scene className="rf-sunset-layer">
                <path d={`${RIDGE_PATH}V360H-220Z`} className="rf-sunset-rock" />
                {LIT.map((facet, i) => (
                  <polygon key={i} points={points(facet)} className="rf-sunset-lit" />
                ))}
              </Scene>
              {/* The rim light is a drawing of its own, so its shimmer is one opacity change and never a repaint. */}
              <Scene className="rf-sunset-layer rf-sunset-shimmer">
                <path d={RIDGE_PATH} className="rf-sunset-rim" data-soft="" />
                {LIT.map((facet, i) => (
                  <path key={i} d={`M${points(facet.slice(0, facet.length - 2)).replace(/ /g, "L")}`} className="rf-sunset-rim" />
                ))}
              </Scene>
            </Depth>

            <Depth z={5}>
              <div className="rf-sunset-layer rf-sunset-cloud" data-side="left" data-near="">
                <Scene className="rf-sunset-layer rf-sunset-waft" style={tempo(17, 8)}>
                  <Cloud pills={[{ x: 430, y: 232, w: 120 }, { x: 352, y: 246, w: 240 }, { x: 290, y: 260, w: 280 }, { x: 390, y: 274, w: 150 }]} />
                  <Cloud pills={[{ x: 70, y: 214, w: 170 }, { x: -10, y: 228, w: 300 }, { x: 50, y: 242, w: 200 }]} />
                </Scene>
              </div>
            </Depth>
            <Depth z={5}>
              <div className="rf-sunset-layer rf-sunset-cloud" data-side="right" data-near="">
                <Scene className="rf-sunset-layer rf-sunset-waft" style={tempo(19, 9)}>
                  <Cloud pills={[{ x: 882, y: 206, w: 130 }, { x: 852, y: 220, w: 250 }, { x: 876, y: 234, w: 290 }, { x: 940, y: 248, w: 160 }]} />
                  <Cloud pills={[{ x: 1230, y: 196, w: 150 }, { x: 1160, y: 210, w: 300 }, { x: 1250, y: 224, w: 200 }]} />
                </Scene>
              </div>
            </Depth>

            {/* The floor is a real plane, tilted back from the horizon; its grid runs toward the viewer, with scroll and on its own. */}
            <div className="rf-sunset-floor">
              <div className="rf-sunset-glide">
                <svg viewBox={`0 0 ${FLOOR.w} ${GRID_H}`} className="rf-sunset-flow" focusable={false}>
                  <defs>
                    <pattern id="rf-sunset-cell" width={FLOOR.cell} height={FLOOR.cell} patternUnits="userSpaceOnUse">
                      <path d={`M0 ${FLOOR.cell / 2}H${FLOOR.cell}M${FLOOR.cell / 2} 0V${FLOOR.cell}`} className="rf-sunset-grid" />
                    </pattern>
                  </defs>
                  <rect width={FLOOR.w} height={GRID_H} fill="url(#rf-sunset-cell)" />
                </svg>
              </div>
              <svg viewBox={`0 0 ${FLOOR.w} ${FLOOR.h}`} className="rf-sunset-layer" focusable={false}>
                <defs>
                  <linearGradient id="rf-sunset-far" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" className="rf-sunset-night" />
                    <stop offset="1" className="rf-sunset-night" stopOpacity="0" />
                  </linearGradient>
                  <linearGradient id="rf-sunset-foot" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" className="rf-sunset-night" stopOpacity="0" />
                    <stop offset="1" className="rf-sunset-night" />
                  </linearGradient>
                </defs>
                <rect width={FLOOR.w} height="46" fill="url(#rf-sunset-far)" opacity="0.8" />
                {/* The sun's light on the ground: three flat pools, no glow. */}
                {[
                  { rx: 380, ry: 92 },
                  { rx: 250, ry: 58 },
                  { rx: 130, ry: 28 },
                ].map((pool) => (
                  <ellipse key={pool.rx} cx={FLOOR.w / 2} cy="0" rx={pool.rx} ry={pool.ry} className="rf-sunset-pool" />
                ))}
                {/* The grid fades into the footer band just before the plane reaches the bottom edge (174 units out). */}
                <rect y="136" width={FLOOR.w} height="40" fill="url(#rf-sunset-foot)" />
                <rect y="175" width={FLOOR.w} height={FLOOR.h - 175} className="rf-sunset-night" />
              </svg>
            </div>
            <div className="rf-sunset-horizon" />

            {/* Each accent is its own small plane in front of the horizon, so none of them cuts through the floor. */}
            {ACCENTS.map((a, i) => (
              <div
                key={i}
                className="rf-sunset-float"
                data-phone={a.phone ? undefined : "off"}
                style={
                  {
                    "--z": a.z,
                    "--dx": a.at.left,
                    "--dy": a.at.top,
                    "--dw": a.at.width,
                    ...(a.phone ? { "--mx": a.phone.left, "--my": a.phone.top, "--mw": a.phone.width } : null),
                  } as CSSProperties
                }
              >
                <div
                  className="rf-sunset-accent"
                  data-kind={a.kind}
                  style={
                    {
                      rotate: `${a.turn}deg`,
                      "--rf-sunset-from": a.from,
                      "--rf-sunset-spin": `${a.spin}deg`,
                      "--rf-sunset-order": i,
                    } as CSSProperties
                  }
                >
                  <div className="rf-sunset-drift" style={tempo(a.loop, a.lead)}>
                    {a.kind === "bolt" ? <Sticker shape="bolt" size={20} /> : a.kind === "leaf" ? <Leaf /> : <PreRoll />}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      {/* The only script: a tiny inline initializer (see pointer.ts), so the art costs no route JavaScript. */}
      <span hidden dangerouslySetInnerHTML={{ __html: SUNSET_POINTER_MARKUP }} />
    </div>
  )
}

export const FOOTER_SUNSET_ACCENT_COUNT = ACCENTS.length
/** The grid drawing's geometry, for the stylesheet's two slides (scroll glide and endless flow) and their test. */
export const FOOTER_SUNSET_GRID = { height: GRID_H, cell: FLOOR.cell, run: FLOOR.run }
