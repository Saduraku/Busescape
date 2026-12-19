/**
 * Static world artwork (pre-rendered once per layout) and the per-frame bay overlay.
 *
 * Original "toy diorama" look, light from the top-left (shadows fall down-right). Drawn
 * with Canvas 2D paths only. The image is painted in plain lot units; the 2.5D scene draws
 * it inside its tilted GROUND transform (projection.ts), so tall props (tree canopies, lamp
 * heads) are drawn raised by height * Z_TO_GROUND_Y above their ground point while their
 * shadows stay on the ground.
 *
 * Seven themes share the same layout and seeded decoration placement; they differ in paint
 * and in theme-specific dressing (the game changes theme every 10 levels, see themes.ts).
 * Dressing only ever goes in the margins: the lot, roads, bays, lane and platform keep the
 * same readable paint in every theme.
 *   park    - Parkside Depot: spring lawn, blossom, flowers (the original look).
 *   autumn  - Harvest Depot: ochre grass, orange/red/gold trees, fallen leaves.
 *   winter  - Frostgate Depot: snow ground with drifts, snow-capped trees and props, slushy kerbs.
 *   night   - Midnight Depot: navy ground, dark asphalt, lit lamps with warm light pools.
 *   seaside - Seaside Depot: sand and a promenade, beach huts, parasols, gulls, the sea
 *             lapping at the bottom margin.
 *   city    - Downtown Depot: plaza paving, street trees in grates, planters, bike racks,
 *             rooftops of the surrounding blocks at the margins.
 *   blossom - Blossom Depot: cherry trees in full bloom, petals drifting over the lawns.
 */
import type { ObstacleDef } from '../core/types';
import { Rng, hashSeed } from '../core/rng';
import { ROAD, type WorldLayout } from './layout';
import { roundRectPath, unitText, shadeColor, withAlpha } from './sprites';
import { Z_TO_GROUND_Y } from './projection';

export interface EnvironmentImage {
  canvas: HTMLCanvasElement;
  /** World-space rectangle (lot units) the canvas covers. */
  x0: number;
  y0: number;
  w: number;
  h: number;
}

type Ctx = CanvasRenderingContext2D;

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

// ---------------------------------------------------------------------------------------
// Themes
// ---------------------------------------------------------------------------------------

export type ThemeId = 'park' | 'autumn' | 'winter' | 'night' | 'seaside' | 'city' | 'blossom';

export interface ThemeInfo {
  /** Depot name for the UI. */
  name: string;
  /** CSS colour suited for tinting UI that belongs to this theme. */
  accent: string;
  /** Colour to clear the game canvas with behind the environment image. */
  letterbox: string;
}

export const THEME_IDS: readonly ThemeId[] = ['park', 'autumn', 'winter', 'night', 'seaside', 'city', 'blossom'];

export const THEMES: Record<ThemeId, ThemeInfo> = {
  park: { name: 'Parkside Depot', accent: '#57b65a', letterbox: '#1f2a36' },
  autumn: { name: 'Harvest Depot', accent: '#e08a2e', letterbox: '#2a2018' },
  winter: { name: 'Frostgate Depot', accent: '#8fc6f0', letterbox: '#1e2b3b' },
  night: { name: 'Midnight Depot', accent: '#8f7cf0', letterbox: '#0a101c' },
  seaside: { name: 'Seaside Depot', accent: '#3fb7d6', letterbox: '#123a4d' },
  city: { name: 'Downtown Depot', accent: '#c4a36a', letterbox: '#1b1f26' },
  blossom: { name: 'Blossom Depot', accent: '#f08cb4', letterbox: '#2a1d28' },
};

interface Foliage {
  dark: string;
  mid: string;
  light: string;
}

/** Every paint used by the pre-render; `park` holds the original values. */
interface Look {
  id: ThemeId;
  // Ground.
  grass: string;
  grassStripe: string | null;
  grassSpeckle: number;
  tuftDark: string;
  tuftLight: string;
  /** Tiny dots between the tufts (flowers / leaf bits / snow glints). */
  dots: readonly string[];
  // Kerbs.
  kerb: string;
  kerbEdge: string;
  kerbJoint: string;
  kerbShadow: string;
  // Asphalt.
  road: string;
  lane: string;
  bay: string;
  bayBox: string;
  lot: string;
  asphaltSpeckle: number;
  lotSpeckle: number;
  baySpeckle: number;
  wear: string;
  grid: string;
  gridCross: string;
  oil: string;
  oilClear: string;
  lotEdge: string;
  centreLine: string;
  edgeLine: string;
  // Paint.
  paint: string;
  yellowPaint: string;
  busText: string;
  bayRing: string;
  bayNum: string;
  arrow: string;
  /** Soft glow behind stop bars and bay numbers (night). */
  glow: boolean;
  // Platform.
  platShadow: string;
  paving: string;
  slabs: readonly [string, string, string];
  pavingSpeckle: number;
  tactile: string;
  tactileDot: string;
  tactileDotShadow: string;
  edgeStone: string;
  edgeShadow: string;
  edgeJoint: string;
  wall: string;
  wallTop: string;
  wallShadow: string;
  hedgeShadow: string;
  hedgeDark: string;
  hedgeLight: string;
  // Foliage and props.
  treeShadow: string;
  shrubShadow: string;
  benchShadow: string;
  pine: readonly [string, string, string];
  pineTip: string;
  round: readonly Foliage[];
  blossom: Foliage;
  blossomDots: readonly string[];
  leafHi: string;
  shrubs: readonly (readonly [string, string])[];
  shrubFlowers: readonly string[];
  benchFrame: string;
  benchSlats: readonly [string, string];
  bin: string;
  binInner: string;
  // Obstacles.
  planterShadow: string;
  planterRim: string;
  planterTop: string;
  soil: string;
  soilRim: string;
  pShrubShadow: string;
  pShrubDark: string;
  pShrubLight: string;
  pFlowers: readonly string[];
}

const PARK: Look = {
  id: 'park',
  grass: '#8dcf66',
  grassStripe: '#97d670',
  grassSpeckle: 0.45,
  tuftDark: 'rgba(60,130,40,0.45)',
  tuftLight: 'rgba(190,240,150,0.5)',
  dots: ['#ffffff', '#fff3a0', '#ffd0e4'],
  kerb: '#e2e4e8',
  kerbEdge: '#9da3ad',
  kerbJoint: 'rgba(140,146,156,0.45)',
  kerbShadow: 'rgba(30,60,20,0.22)',
  road: '#5b6372',
  lane: '#5b6372',
  bay: '#646c7b',
  bayBox: '#6a7381',
  lot: '#6e7785',
  asphaltSpeckle: 0.5,
  lotSpeckle: 0.4,
  baySpeckle: 0.3,
  wear: 'rgba(255,255,255,0.035)',
  grid: 'rgba(255,255,255,0.1)',
  gridCross: 'rgba(255,255,255,0.16)',
  oil: 'rgba(30,34,42,0.16)',
  oilClear: 'rgba(30,34,42,0)',
  lotEdge: 'rgba(255,255,255,0.7)',
  centreLine: 'rgba(255,255,255,0.75)',
  edgeLine: 'rgba(255,255,255,0.5)',
  paint: 'rgba(255,255,255,0.88)',
  yellowPaint: '#ffd23f',
  busText: 'rgba(255,255,255,0.42)',
  bayRing: 'rgba(255,255,255,0.55)',
  bayNum: 'rgba(255,255,255,0.9)',
  arrow: 'rgba(255,255,255,0.78)',
  glow: false,
  platShadow: 'rgba(0,0,0,0.32)',
  paving: '#eee6d6',
  slabs: ['#f3ecde', '#e9e0cf', '#efe7d8'],
  pavingSpeckle: 0.18,
  tactile: '#f6c12b',
  tactileDot: '#ffd95c',
  tactileDotShadow: 'rgba(150,100,0,0.35)',
  edgeStone: '#f8f6f1',
  edgeShadow: 'rgba(0,0,0,0.18)',
  edgeJoint: 'rgba(0,0,0,0.08)',
  wall: '#c9c2b4',
  wallTop: 'rgba(255,255,255,0.5)',
  wallShadow: 'rgba(0,0,0,0.12)',
  hedgeShadow: 'rgba(30,60,20,0.25)',
  hedgeDark: '#3f963f',
  hedgeLight: '#5db452',
  treeShadow: 'rgba(30,60,20,0.28)',
  shrubShadow: 'rgba(30,60,20,0.25)',
  benchShadow: 'rgba(30,50,20,0.28)',
  pine: ['#2f7d47', '#3c9455', '#52ad69'],
  pineTip: '#7cc98d',
  round: [{ dark: '#3f9a3f', mid: '#55b24c', light: '#7fcf63' }],
  blossom: { dark: '#4f9e45', mid: '#66b957', light: '#8fd47a' },
  blossomDots: ['#ffd1e6', '#ff9cc6', '#ffffff'],
  leafHi: 'rgba(255,255,230,0.25)',
  shrubs: [['#3f9a3f', '#62bb52']],
  shrubFlowers: ['#ffffff', '#ffe066', '#ff8fb8', '#c7a6ff'],
  benchFrame: '#3b3f47',
  benchSlats: ['#b97a45', '#cf8f55'],
  bin: '#2f7a55',
  binInner: '#1e5039',
  planterShadow: 'rgba(0,0,0,0.3)',
  planterRim: '#8f949c',
  planterTop: '#dfe2e6',
  soil: '#7b5a3f',
  soilRim: 'rgba(0,0,0,0.25)',
  pShrubShadow: 'rgba(20,50,15,0.35)',
  pShrubDark: '#3e9a42',
  pShrubLight: '#69c158',
  pFlowers: ['#ff7eb0', '#ffffff', '#ffd84a'],
};

const AUTUMN: Look = {
  ...PARK,
  id: 'autumn',
  grass: '#b8a955',
  grassStripe: '#c0b15d',
  tuftDark: 'rgba(122,104,36,0.45)',
  tuftLight: 'rgba(238,220,150,0.5)',
  dots: ['#e5582b', '#f3a33a', '#c93a2b'],
  kerb: '#e6e2da',
  kerbEdge: '#a39d93',
  kerbJoint: 'rgba(150,142,130,0.45)',
  kerbShadow: 'rgba(80,60,15,0.22)',
  road: '#64605f',
  lane: '#64605f',
  bay: '#6c6867',
  bayBox: '#726e6c',
  lot: '#797572',
  oil: 'rgba(40,32,28,0.16)',
  oilClear: 'rgba(40,32,28,0)',
  paving: '#efe5d2',
  slabs: ['#f4ebdb', '#e9dec9', '#efe5d4'],
  wall: '#c7b9a2',
  hedgeShadow: 'rgba(80,55,15,0.27)',
  hedgeDark: '#a0582a',
  hedgeLight: '#c98236',
  treeShadow: 'rgba(80,58,15,0.3)',
  shrubShadow: 'rgba(80,58,15,0.26)',
  benchShadow: 'rgba(80,58,15,0.28)',
  pine: ['#2f6b45', '#3b7f4f', '#4f945d'],
  pineTip: '#7fb37f',
  round: [
    { dark: '#c4541f', mid: '#e2792c', light: '#f6a548' },
    { dark: '#a9332a', mid: '#cb4a33', light: '#e8714b' },
    { dark: '#c88a1d', mid: '#e3ab2f', light: '#f7d05a' },
    { dark: '#b8661f', mid: '#d88b2b', light: '#f0b445' },
  ],
  blossom: { dark: '#8f7a2a', mid: '#ad9533', light: '#cdb44a' },
  blossomDots: ['#ffcf4a', '#ff8a3d', '#e2452b'],
  leafHi: 'rgba(255,240,200,0.22)',
  shrubs: [
    ['#a0582a', '#cf8a3a'],
    ['#8d8a30', '#b8b244'],
    ['#a33a2c', '#d0603c'],
  ],
  shrubFlowers: ['#d8322a', '#ffcf4a', '#7d1f2e', '#ff8a3d'],
  pShrubShadow: 'rgba(60,40,10,0.35)',
  pShrubDark: '#a65a28',
  pShrubLight: '#d98e3a',
  pFlowers: ['#d8322a', '#ffd24a', '#7d1f2e'],
};

const SNOW = '#f2f6fa';

const WINTER: Look = {
  ...PARK,
  id: 'winter',
  grass: '#e8eef5',
  grassStripe: null,
  grassSpeckle: 0.1,
  tuftDark: 'rgba(132,124,96,0.55)',
  tuftLight: 'rgba(132,124,96,0.55)',
  dots: ['#c9dcf0', '#ffffff', '#b7cde6'],
  kerb: '#f4f7fa',
  kerbEdge: '#a7b1bf',
  kerbJoint: 'rgba(160,170,184,0.4)',
  kerbShadow: 'rgba(80,100,135,0.22)',
  road: '#646e7e',
  lane: '#646e7e',
  bay: '#6d7787',
  bayBox: '#737d8c',
  lot: '#788395',
  asphaltSpeckle: 0.45,
  wear: 'rgba(255,255,255,0.05)',
  grid: 'rgba(255,255,255,0.12)',
  gridCross: 'rgba(255,255,255,0.18)',
  oil: 'rgba(40,50,66,0.14)',
  oilClear: 'rgba(40,50,66,0)',
  lotEdge: 'rgba(255,255,255,0.78)',
  centreLine: 'rgba(255,255,255,0.8)',
  edgeLine: 'rgba(255,255,255,0.55)',
  paint: 'rgba(255,255,255,0.92)',
  busText: 'rgba(255,255,255,0.45)',
  bayRing: 'rgba(255,255,255,0.65)',
  bayNum: 'rgba(255,255,255,0.95)',
  arrow: 'rgba(255,255,255,0.85)',
  platShadow: 'rgba(20,30,50,0.32)',
  paving: '#e4e8ed',
  slabs: ['#eaedf1', '#dde2e8', '#e5e9ee'],
  edgeStone: '#f6f8fa',
  wall: '#bac2cc',
  hedgeShadow: 'rgba(80,100,135,0.25)',
  hedgeDark: '#2c5a48',
  hedgeLight: '#3a6c56',
  treeShadow: 'rgba(80,100,140,0.3)',
  shrubShadow: 'rgba(80,100,140,0.25)',
  benchShadow: 'rgba(80,100,140,0.28)',
  pine: ['#24543f', '#2c6449', '#387655'],
  pineTip: '#ffffff',
  round: [{ dark: '#36604f', mid: '#d6e2ee', light: '#f7fafd' }],
  blossom: { dark: '#36604f', mid: '#d6e2ee', light: '#f7fafd' },
  leafHi: 'rgba(255,255,255,0.7)',
  shrubs: [['#2f5e4b', SNOW]],
  shrubFlowers: ['#d8323a', '#c8283a', '#e04848', '#d8323a'],
  soil: '#e6edf4',
  soilRim: 'rgba(90,110,140,0.25)',
  pShrubShadow: 'rgba(60,80,110,0.3)',
  pShrubDark: '#2f5e4b',
  pShrubLight: SNOW,
  pFlowers: ['#d8323a', '#c8283a', '#e04848'],
};

const NIGHT: Look = {
  ...PARK,
  id: 'night',
  grass: '#1b2a3c',
  grassStripe: '#1e2f42',
  grassSpeckle: 0.3,
  tuftDark: 'rgba(6,14,28,0.5)',
  tuftLight: 'rgba(110,150,195,0.2)',
  dots: ['#8fa3cc', '#a9b6de', '#7f95bd'],
  kerb: '#7c8697',
  kerbEdge: '#434c5c',
  kerbJoint: 'rgba(40,46,58,0.5)',
  kerbShadow: 'rgba(0,4,12,0.35)',
  road: '#2b3242',
  lane: '#2b3242',
  bay: '#303848',
  bayBox: '#353e4f',
  lot: '#3a4355',
  asphaltSpeckle: 0.35,
  lotSpeckle: 0.3,
  wear: 'rgba(255,255,255,0.03)',
  grid: 'rgba(255,255,255,0.12)',
  gridCross: 'rgba(255,255,255,0.2)',
  oil: 'rgba(5,8,16,0.22)',
  oilClear: 'rgba(5,8,16,0)',
  lotEdge: 'rgba(255,255,255,0.75)',
  centreLine: 'rgba(255,246,222,0.8)',
  edgeLine: 'rgba(255,255,255,0.45)',
  paint: 'rgba(255,255,255,0.9)',
  yellowPaint: '#ffd84a',
  busText: 'rgba(255,255,255,0.4)',
  bayRing: 'rgba(255,228,160,0.9)',
  bayNum: '#fff6dc',
  arrow: 'rgba(255,255,255,0.86)',
  glow: true,
  platShadow: 'rgba(0,0,0,0.42)',
  paving: '#4d505e',
  slabs: ['#535664', '#494c5a', '#4f5260'],
  pavingSpeckle: 0.2,
  tactile: '#d6a120',
  tactileDot: '#f0bf3f',
  tactileDotShadow: 'rgba(50,32,0,0.45)',
  edgeStone: '#8a909d',
  edgeShadow: 'rgba(0,0,0,0.3)',
  edgeJoint: 'rgba(0,0,0,0.14)',
  wall: '#393c48',
  wallTop: 'rgba(255,255,255,0.14)',
  wallShadow: 'rgba(0,0,0,0.25)',
  hedgeShadow: 'rgba(0,4,12,0.35)',
  hedgeDark: '#132a39',
  hedgeLight: '#1c3a48',
  treeShadow: 'rgba(0,4,14,0.4)',
  shrubShadow: 'rgba(0,4,14,0.35)',
  benchShadow: 'rgba(0,4,14,0.35)',
  pine: ['#10263a', '#163244', '#1d3f51'],
  pineTip: '#2b5466',
  round: [
    { dark: '#142d3c', mid: '#1a3947', light: '#234754' },
    { dark: '#162a40', mid: '#1d364d', light: '#27445b' },
  ],
  blossom: { dark: '#182c42', mid: '#20384f', light: '#2a465e' },
  blossomDots: ['#7d77b3', '#9a8fd0', '#c3bde6'],
  leafHi: 'rgba(170,200,255,0.1)',
  shrubs: [['#132a39', '#1d3d4b']],
  shrubFlowers: ['#8c86c4', '#a6b4dd', '#7a8fc0', '#b3a6e0'],
  benchFrame: '#1a1d25',
  benchSlats: ['#57402f', '#694c38'],
  bin: '#1c4637',
  binInner: '#0f281f',
  planterShadow: 'rgba(0,0,0,0.4)',
  planterRim: '#5b606b',
  planterTop: '#979ea9',
  soil: '#3b2c21',
  soilRim: 'rgba(0,0,0,0.3)',
  pShrubShadow: 'rgba(0,4,12,0.4)',
  pShrubDark: '#183a40',
  pShrubLight: '#24525a',
  pFlowers: ['#9a8fd0', '#c3bde6', '#e8d890'],
};

const SEASIDE: Look = {
  ...PARK,
  id: 'seaside',
  // Sand instead of grass; shells and pebbles instead of flowers; marram tufts.
  grass: '#ecd7a5',
  grassStripe: null,
  grassSpeckle: 0.32,
  tuftDark: 'rgba(104,132,66,0.6)',
  tuftLight: 'rgba(150,170,92,0.55)',
  dots: ['#ffffff', '#f4c6bb', '#bdb4a6'],
  kerb: '#eeeae0',
  kerbEdge: '#b5a98f',
  kerbJoint: 'rgba(160,148,120,0.45)',
  kerbShadow: 'rgba(130,98,40,0.22)',
  road: '#5e6571',
  lane: '#5e6571',
  bay: '#666d79',
  bayBox: '#6c7380',
  lot: '#727985',
  oil: 'rgba(32,36,44,0.15)',
  oilClear: 'rgba(32,36,44,0)',
  // Promenade: warm buff paving, sea-green railings.
  paving: '#efdccd',
  slabs: ['#f4e3d6', '#e8d2c2', '#f0ddcf'],
  wall: '#5fa7b8',
  wallTop: 'rgba(255,255,255,0.45)',
  wallShadow: 'rgba(40,60,70,0.16)',
  treeShadow: 'rgba(130,95,35,0.28)',
  shrubShadow: 'rgba(130,95,35,0.22)',
  benchShadow: 'rgba(130,95,35,0.28)',
  pine: ['#2f8a4f', '#3fa25e', '#58b872'],
  round: [{ dark: '#3f8f3f', mid: '#55a84c', light: '#7cc663' }],
  shrubs: [['#7e9a4c', '#a7bf6a']],
  shrubFlowers: ['#f2e7b8', '#ffffff', '#e8d9a0', '#f7f0d0'],
  benchFrame: '#35505a',
  benchSlats: ['#c49a6c', '#d8b083'],
  bin: '#2f7ea0',
  binInner: '#1d566e',
  soil: '#d8c08c',
  pShrubDark: '#6f9447',
  pShrubLight: '#9dbd63',
  pFlowers: ['#ffffff', '#f2e7b8', '#f6b9c9'],
};

const CITY: Look = {
  ...PARK,
  id: 'city',
  // Plaza paving everywhere off the road (painted by plazaPaving; this is the joint colour).
  grass: '#b9b2a6',
  grassStripe: null,
  grassSpeckle: 0.22,
  tuftDark: 'rgba(80,110,50,0.5)',
  tuftLight: 'rgba(120,150,80,0.45)',
  dots: ['#d9d3c8', '#a8a196', '#ffffff'],
  kerb: '#d8dade',
  kerbEdge: '#8d939c',
  kerbJoint: 'rgba(120,126,136,0.5)',
  kerbShadow: 'rgba(30,34,42,0.25)',
  road: '#535a68',
  lane: '#535a68',
  bay: '#5b6270',
  bayBox: '#616876',
  lot: '#69707d',
  oil: 'rgba(26,30,38,0.18)',
  oilClear: 'rgba(26,30,38,0)',
  paving: '#dfd9cf',
  slabs: ['#e5dfd6', '#d8d1c6', '#e1dbd1'],
  wall: '#a2a7ae',
  hedgeShadow: 'rgba(20,30,20,0.3)',
  hedgeDark: '#3a8445',
  hedgeLight: '#55a35a',
  treeShadow: 'rgba(30,32,38,0.3)',
  shrubShadow: 'rgba(30,32,38,0.26)',
  benchShadow: 'rgba(30,32,38,0.3)',
  pine: ['#2d6f45', '#3a8452', '#4f9a63'],
  round: [
    { dark: '#3f8a3e', mid: '#56a64c', light: '#7cc363' },
    { dark: '#4a7f32', mid: '#62993f', light: '#89b95a' },
  ],
  blossom: { dark: '#3f8a3e', mid: '#56a64c', light: '#7cc363' },
  shrubs: [['#3a8445', '#5aa95a']],
  shrubFlowers: ['#ffffff', '#ffd23f', '#ff7a6e', '#b89cff'],
  benchFrame: '#2f333a',
  benchSlats: ['#a8794d', '#bf8f60'],
  bin: '#3b4250',
  binInner: '#22262e',
  planterRim: '#8e939a',
  planterTop: '#c9ccd0',
};

const BLOSSOM: Look = {
  ...PARK,
  id: 'blossom',
  grass: '#a2d878',
  grassStripe: '#aade82',
  tuftDark: 'rgba(70,140,50,0.42)',
  tuftLight: 'rgba(205,245,170,0.5)',
  dots: ['#ffd1e6', '#ffffff', '#ffb0d0'],
  paving: '#f3e8e3',
  slabs: ['#f7eeea', '#ede1db', '#f3e9e4'],
  hedgeDark: '#43a047',
  hedgeLight: '#62b85a',
  round: [{ dark: '#47a245', mid: '#5fba55', light: '#86d270' }],
  blossom: { dark: '#dd76a3', mid: '#f19dc1', light: '#ffcde1' },
  blossomDots: ['#ffffff', '#ff7fb5', '#ffe6f0'],
  leafHi: 'rgba(255,255,255,0.3)',
  shrubs: [
    ['#43a047', '#67bd5c'],
    ['#c95f92', '#ef8fba'],
  ],
  shrubFlowers: ['#ffffff', '#ff8fc0', '#ffd1e6', '#f9e27a'],
  pFlowers: ['#ff8fc0', '#ffffff', '#ffd1e6'],
};

const LOOKS: Record<ThemeId, Look> = { park: PARK, autumn: AUTUMN, winter: WINTER, night: NIGHT, seaside: SEASIDE, city: CITY, blossom: BLOSSOM };

function lookOf(theme: ThemeId | undefined): Look {
  return (theme && LOOKS[theme]) || PARK;
}

/** Hard cap for the pre-rendered canvas (device pixels) to stay inside mobile limits. */
const MAX_ENV_PIXELS = 14e6;

// ---------------------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------------------

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

let noiseTile: HTMLCanvasElement | null = null;
/** 160x160 tile of fine speckles (device pixels) used to texture asphalt and grass. */
function getNoise(): HTMLCanvasElement {
  if (noiseTile) return noiseTile;
  const n = 160;
  const c = makeCanvas(n, n);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(n, n);
  const rng = new Rng(0x5eed);
  for (let i = 0; i < n * n; i++) {
    const r = rng.next();
    const o = i * 4;
    if (r < 0.06) {
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 255;
      img.data[o + 3] = 30 + Math.floor(rng.next() * 40);
    } else if (r < 0.14) {
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 0;
      img.data[o + 3] = 25 + Math.floor(rng.next() * 40);
    }
  }
  ctx.putImageData(img, 0, 0);
  noiseTile = c;
  return c;
}

/** Fill the current clip (or whole canvas) with the speckle pattern at device resolution. */
function speckle(ctx: Ctx, alpha: number): void {
  const pat = ctx.createPattern(getNoise(), 'repeat');
  if (!pat) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pat;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

function circleClear(cx: number, cy: number, r: number, rects: readonly Rect[]): boolean {
  for (const q of rects) {
    const dx = Math.max(q.x0 - cx, 0, cx - q.x1);
    const dy = Math.max(q.y0 - cy, 0, cy - q.y1);
    if (dx * dx + dy * dy < r * r) return false;
  }
  return true;
}

function rectClear(r: Rect, rects: readonly Rect[]): boolean {
  for (const q of rects) if (r.x0 < q.x1 && r.x1 > q.x0 && r.y0 < q.y1 && r.y1 > q.y0) return false;
  return true;
}

function inRect(x: number, y: number, q: Rect, e = 0): boolean {
  return x > q.x0 + e && x < q.x1 - e && y > q.y0 + e && y < q.y1 - e;
}

/** Adds a circle sub-path (for batching many blobs into one fill). */
function addCircle(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

const LEAF_COLS = ['#e5582b', '#f08b2c', '#f6b93c', '#c8372b', '#a8642a', '#ffd25e', '#d9482a'];

/** A small fallen leaf (almond with a midrib), length 2*s, rotated by a. */
function leaf(ctx: Ctx, x: number, y: number, s: number, a: number, col: string): void {
  const c = Math.cos(a) * s;
  const n = Math.sin(a) * s;
  // Local (u, v) -> world: x + u*c - v*n, y + u*n + v*c (in units of s).
  ctx.beginPath();
  ctx.moveTo(x - c, y - n);
  ctx.quadraticCurveTo(x + 1.1 * n, y - 1.1 * c, x + c, y + n);
  ctx.quadraticCurveTo(x - 1.1 * n, y + 1.1 * c, x - c, y - n);
  ctx.fillStyle = col;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x - c * 1.3, y - n * 1.3);
  ctx.lineTo(x + c * 0.75, y + n * 0.75);
  ctx.stroke();
}

/** Warm light pool, added on top ('lighter') of whatever is below. */
function lightPool(ctx: Ctx, x: number, y: number, r: number, a: number, squash = 1): void {
  if (squash !== 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, squash);
    lightPool(ctx, 0, 0, r, a);
    ctx.restore();
    return;
  }
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(255,200,118,${a})`);
  g.addColorStop(0.45, `rgba(255,184,98,${a * 0.6})`);
  g.addColorStop(0.78, `rgba(255,170,84,${a * 0.2})`);
  g.addColorStop(1, 'rgba(255,160,70,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

// ---------------------------------------------------------------------------------------
// Greenery & props
// ---------------------------------------------------------------------------------------

type TreeKind = 'round' | 'pine' | 'blossom';
interface Tree {
  x: number;
  y: number;
  r: number;
  kind: TreeKind;
  seed: number;
}

const TREE_SHADOW = { dx: 0.2, dy: 0.26 };

/** Blossom theme: most broadleaf trees are cherries in bloom. */
function isBlossomTree(t: Tree, T: Look): boolean {
  return t.kind === 'blossom' || (T.id === 'blossom' && t.kind === 'round' && t.seed % 4 !== 0);
}

function lobes(ctx: Ctx, x: number, y: number, r: number, n: number, rng: Rng): void {
  ctx.beginPath();
  ctx.moveTo(x + r * 0.62, y);
  ctx.arc(x, y, r * 0.62, 0, Math.PI * 2);
  const off = rng.next() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const a = off + (i / n) * Math.PI * 2;
    const rr = r * (0.4 + rng.next() * 0.08);
    const d = r - rr;
    const lx = x + Math.cos(a) * d;
    const ly = y + Math.sin(a) * d;
    ctx.moveTo(lx + rr, ly);
    ctx.arc(lx, ly, rr, 0, Math.PI * 2);
  }
}

/** Winter: leafless deciduous tree seen from above, branches dusted with snow. */
function bareTree(ctx: Ctx, t: Tree, T: Look, shadow: boolean): void {
  const rng = new Rng(t.seed ^ 0x5bd1e995);
  const ox = shadow ? TREE_SHADOW.dx * t.r * 1.6 : 0;
  const oy = shadow ? TREE_SHADOW.dy * t.r * 1.6 : 0;
  // Segments grouped by depth so each depth is a single stroke.
  const segs: number[][] = [[], [], [], []];
  const grow = (x: number, y: number, a: number, len: number, d: number) => {
    const ex = x + Math.cos(a) * len;
    const ey = y + Math.sin(a) * len;
    segs[d].push(x, y, ex, ey);
    if (d >= 3) return;
    for (let k = 0; k < 2; k++) {
      const da = (k === 0 ? -1 : 1) * rng.range(0.3, 0.65);
      grow(ex, ey, a + da, len * rng.range(0.55, 0.7), d + 1);
    }
  };
  const n = 5 + Math.floor(rng.next() * 2);
  const off = rng.next() * Math.PI * 2;
  for (let i = 0; i < n; i++) grow(t.x + ox, t.y + oy, off + (i / n) * Math.PI * 2 + rng.range(-0.25, 0.25), t.r * rng.range(0.36, 0.46), 0);
  const widths = [0.075, 0.045, 0.028, 0.016];
  ctx.save();
  ctx.lineCap = 'round';
  const strokeAll = (col: string, scale: number, dx: number, dy: number) => {
    ctx.strokeStyle = col;
    for (let d = 0; d < 4; d++) {
      const s = segs[d];
      ctx.lineWidth = widths[d] * scale * (t.r / 0.6);
      ctx.beginPath();
      for (let i = 0; i < s.length; i += 4) {
        ctx.moveTo(s[i] + dx, s[i + 1] + dy);
        ctx.lineTo(s[i + 2] + dx, s[i + 3] + dy);
      }
      ctx.stroke();
    }
  };
  if (shadow) {
    strokeAll(T.treeShadow, 1, 0, 0);
  } else {
    strokeAll('#5e5048', 1, 0, 0);
    strokeAll(SNOW, 0.5, -0.006, -0.008);
    ctx.beginPath();
    ctx.arc(t.x, t.y, t.r * 0.11, 0, Math.PI * 2);
    ctx.fillStyle = '#5e5048';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(t.x - t.r * 0.025, t.y - t.r * 0.03, t.r * 0.075, 0, Math.PI * 2);
    ctx.fillStyle = SNOW;
    ctx.fill();
  }
  ctx.restore();
}

function treeShadow(ctx: Ctx, t: Tree, T: Look): void {
  if (T.id === 'winter' && t.kind === 'blossom') {
    bareTree(ctx, t, T, true);
    return;
  }
  const rng = new Rng(t.seed);
  ctx.fillStyle = T.treeShadow;
  if (t.kind === 'pine') {
    ctx.beginPath();
    ctx.arc(t.x + TREE_SHADOW.dx * t.r * 1.6, t.y + TREE_SHADOW.dy * t.r * 1.6, t.r * 0.95, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  lobes(ctx, t.x + TREE_SHADOW.dx * t.r * 1.6, t.y + TREE_SHADOW.dy * t.r * 1.6, t.r, 7, rng);
  ctx.fill();
}

function starPath(ctx: Ctx, x: number, y: number, r: number, s: number, spikes: number, k: number): void {
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const a = (i / (spikes * 2)) * Math.PI * 2 + s;
    const rad = (i % 2 === 0 ? r : r * 0.68) * s * k;
    const px = x - (1 - s) * r * 0.12 + Math.cos(a) * rad;
    const py = y - (1 - s) * r * 0.16 + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/**
 * 2.5D: the scene draws this image in the tilted ground transform, so a canopy stands a
 * little above its ground point (its shadow stays on the ground), on a short trunk.
 */
function treeLift(t: Tree): number {
  return Math.min(0.3, t.r * 0.55);
}

function raisedTree(ctx: Ctx, t: Tree, T: Look): void {
  const lift = treeLift(t);
  ctx.strokeStyle = T.id === 'winter' ? '#5e5048' : '#6b4a32';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.05, t.r * 0.16);
  ctx.beginPath();
  ctx.moveTo(t.x, t.y + 0.02);
  ctx.lineTo(t.x, t.y - lift);
  ctx.stroke();
  drawTree(ctx, { ...t, y: t.y - lift }, T);
}

function drawTree(ctx: Ctx, t: Tree, T: Look): void {
  const rng = new Rng(t.seed);
  const { x, y, r } = t;
  if (t.kind === 'pine') {
    // Conifer: layered spiky stars, darker green (snow-laden in winter).
    const scales = [1, 0.72, 0.45];
    const snowCols = ['#d3dfeb', '#e4ecf4', '#f4f8fb'];
    const spikes = 9 + Math.floor(rng.next() * 3);
    for (let li = 0; li < 3; li++) {
      const s = scales[li];
      starPath(ctx, x, y, r, s, spikes, 1);
      ctx.fillStyle = T.pine[li];
      ctx.fill();
      if (T.id === 'winter') {
        starPath(ctx, x - r * 0.05, y - r * 0.06, r, s, spikes, 0.84);
        ctx.fillStyle = snowCols[li];
        ctx.fill();
      }
    }
    ctx.beginPath();
    ctx.arc(x - r * 0.12, y - r * 0.15, r * 0.12, 0, Math.PI * 2);
    ctx.fillStyle = T.pineTip;
    ctx.fill();
    return;
  }
  if (T.id === 'winter' && t.kind === 'blossom') {
    bareTree(ctx, t, T, false);
    return;
  }
  if (T.id === 'blossom' && t.kind === 'blossom') {
    cherryTree(ctx, t, T);
    return;
  }
  const pal = t.kind === 'blossom' ? T.blossom : T.round[t.seed % T.round.length];
  lobes(ctx, x, y, r, 7, new Rng(t.seed));
  ctx.fillStyle = pal.dark;
  ctx.fill();
  lobes(ctx, x - r * 0.08, y - r * 0.1, r * 0.82, 6, new Rng(t.seed + 1));
  ctx.fillStyle = pal.mid;
  ctx.fill();
  lobes(ctx, x - r * 0.2, y - r * 0.24, r * 0.45, 5, new Rng(t.seed + 2));
  ctx.fillStyle = pal.light;
  ctx.fill();
  // Leaf highlights (snow glints in winter).
  ctx.fillStyle = T.leafHi;
  for (let i = 0; i < 5; i++) {
    const a = rng.next() * Math.PI * 2;
    const d = rng.next() * r * 0.6;
    ctx.beginPath();
    ctx.arc(x - r * 0.15 + Math.cos(a) * d, y - r * 0.15 + Math.sin(a) * d, r * 0.07, 0, Math.PI * 2);
    ctx.fill();
  }
  if (t.kind === 'blossom') {
    const cols = T.blossomDots;
    for (let i = 0; i < 16; i++) {
      const a = rng.next() * Math.PI * 2;
      const d = Math.sqrt(rng.next()) * r * 0.85;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * 0.06, 0, Math.PI * 2);
      ctx.fillStyle = cols[i % 3];
      ctx.fill();
    }
  }
}

/** Cherry tree in full bloom: billowing pink canopy covered in florets, a few dark twigs. */
function cherryTree(ctx: Ctx, t: Tree, T: Look): void {
  const { x, y, r } = t;
  const rng = new Rng(t.seed ^ 0x2545f491);
  const pal = T.blossom;
  lobes(ctx, x, y, r, 9, new Rng(t.seed));
  ctx.fillStyle = pal.dark;
  ctx.fill();
  // Twigs showing between the blossom.
  ctx.strokeStyle = 'rgba(90,50,45,0.55)';
  ctx.lineWidth = r * 0.035;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const a = rng.next() * Math.PI * 2;
    ctx.moveTo(x + Math.cos(a) * r * 0.15, y + Math.sin(a) * r * 0.15);
    ctx.lineTo(x + Math.cos(a + 0.2) * r * 0.75, y + Math.sin(a + 0.2) * r * 0.75);
  }
  ctx.stroke();
  lobes(ctx, x - r * 0.07, y - r * 0.09, r * 0.84, 8, new Rng(t.seed + 1));
  ctx.fillStyle = pal.mid;
  ctx.fill();
  lobes(ctx, x - r * 0.2, y - r * 0.24, r * 0.5, 6, new Rng(t.seed + 2));
  ctx.fillStyle = pal.light;
  ctx.fill();
  // Florets: clusters of white and deep pink dots, denser toward the lit top-left.
  const cols = T.blossomDots;
  for (let c = 0; c < cols.length; c++) {
    ctx.beginPath();
    for (let i = 0; i < 12; i++) {
      const a = rng.next() * Math.PI * 2;
      const d = Math.sqrt(rng.next()) * r * 0.88;
      const fx = x + Math.cos(a) * d - r * 0.06;
      const fy = y + Math.sin(a) * d - r * 0.06;
      addCircle(ctx, fx, fy, r * (0.035 + rng.next() * 0.03));
    }
    ctx.fillStyle = cols[c];
    ctx.fill();
  }
}

function drawShrub(ctx: Ctx, x: number, y: number, r: number, seed: number, flowers: boolean, T: Look): void {
  const rng = new Rng(seed);
  const [dark, light] = T.shrubs[seed % T.shrubs.length];
  ctx.fillStyle = T.shrubShadow;
  lobes(ctx, x + r * 0.3, y + r * 0.38, r, 5, new Rng(seed));
  ctx.fill();
  lobes(ctx, x, y, r, 5, new Rng(seed));
  ctx.fillStyle = dark;
  ctx.fill();
  lobes(ctx, x - r * 0.12, y - r * 0.14, r * 0.7, 4, new Rng(seed + 3));
  ctx.fillStyle = light;
  ctx.fill();
  if (T.id === 'winter') {
    lobes(ctx, x - r * 0.22, y - r * 0.26, r * 0.36, 4, new Rng(seed + 4));
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
  if (flowers) {
    const cols = T.shrubFlowers;
    const c = cols[Math.floor(rng.next() * cols.length)];
    const n = T.id === 'winter' ? 4 : 7;
    for (let i = 0; i < n; i++) {
      const a = rng.next() * Math.PI * 2;
      const d = Math.sqrt(rng.next()) * r * 0.75;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * (T.id === 'winter' ? 0.08 : 0.1), 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    }
  }
}

/** Park bench seen from above. Horizontal when vertical=false (seat faces down). */
function drawBench(ctx: Ctx, x: number, y: number, vertical: boolean, T: Look): void {
  ctx.save();
  ctx.translate(x, y);
  if (vertical) ctx.rotate(Math.PI / 2);
  const w = 0.78;
  const h = 0.28;
  ctx.fillStyle = T.benchShadow;
  ctx.beginPath();
  roundRectPath(ctx, -w / 2 + 0.06, -h / 2 + 0.08, w, h, 0.04);
  ctx.fill();
  // Frame ends.
  ctx.fillStyle = T.benchFrame;
  ctx.fillRect(-w / 2, -h / 2 - 0.01, 0.06, h + 0.02);
  ctx.fillRect(w / 2 - 0.06, -h / 2 - 0.01, 0.06, h + 0.02);
  // Slats.
  const slats = 3;
  for (let i = 0; i < slats; i++) {
    const sy = -h / 2 + 0.02 + i * ((h - 0.04) / slats);
    ctx.beginPath();
    roundRectPath(ctx, -w / 2 + 0.03, sy, w - 0.06, (h - 0.04) / slats - 0.022, 0.015);
    ctx.fillStyle = i === 0 ? T.benchSlats[0] : T.benchSlats[1];
    ctx.fill();
  }
  if (T.id === 'winter') {
    // Snow cushion on the seat, a little bumpy, the front slat edge still showing.
    ctx.beginPath();
    roundRectPath(ctx, -w / 2 + 0.035, -h / 2 + 0.005, w - 0.07, h * 0.66, 0.06);
    addCircle(ctx, -w * 0.22, -h * 0.02, 0.07);
    addCircle(ctx, w * 0.12, 0, 0.06);
    ctx.fillStyle = '#dfe8f1';
    ctx.fill();
    ctx.beginPath();
    roundRectPath(ctx, -w / 2 + 0.05, -h / 2 + 0.0, w - 0.1, h * 0.5, 0.05);
    ctx.fillStyle = '#f8fbfd';
    ctx.fill();
  }
  ctx.restore();
}

/** Lamp post: the luminaire stands on a pole (2.5D), drawn at its raised position. */
const LAMP_POLE = 1.0;

function drawLamp(ctx: Ctx, x: number, gy: number, T: Look): void {
  const y = gy - LAMP_POLE * Z_TO_GROUND_Y;
  if (T.id !== 'night') {
    // Pole and head shadow on the ground, falling down-right like the vehicles'.
    ctx.strokeStyle = 'rgba(0,0,0,0.16)';
    ctx.lineWidth = 0.05;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, gy);
    ctx.lineTo(x + 0.26 * LAMP_POLE, gy + 0.17 * LAMP_POLE);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + 0.26 * LAMP_POLE, gy + 0.17 * LAMP_POLE, 0.08, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.13)';
    ctx.fill();
  }
  ctx.beginPath();
  ctx.ellipse(x, gy, 0.07, 0.045, 0, 0, Math.PI * 2);
  ctx.fillStyle = T.id === 'night' ? '#20242c' : '#3b4048';
  ctx.fill();
  ctx.strokeStyle = T.id === 'night' ? '#2a2e37' : '#4a5058';
  ctx.lineWidth = 0.045;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x, gy);
  ctx.lineTo(x, y + 0.05);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 0.012;
  ctx.beginPath();
  ctx.moveTo(x - 0.012, gy - 0.02);
  ctx.lineTo(x - 0.012, y + 0.06);
  ctx.stroke();
  if (T.id === 'night') {
    // Lit lamp: warm halo around the luminaire (its ground pool is drawn separately).
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(x, y, 0.03, x, y, 0.5);
    g.addColorStop(0, 'rgba(255,214,140,0.6)');
    g.addColorStop(0.35, 'rgba(255,190,100,0.2)');
    g.addColorStop(1, 'rgba(255,170,80,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(x, y, 0.085, 0, Math.PI * 2);
    ctx.fillStyle = '#2a2e37';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 0.06, 0, Math.PI * 2);
    ctx.fillStyle = '#ffe7a6';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x - 0.01, y - 0.01, 0.032, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    return;
  }

  const g = ctx.createRadialGradient(x, y, 0.02, x, y, 0.32);
  g.addColorStop(0, 'rgba(255,245,200,0.45)');
  g.addColorStop(1, 'rgba(255,245,200,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, 0.32, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 0.085, 0, Math.PI * 2);
  ctx.fillStyle = '#41464f';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x - 0.015, y - 0.015, 0.05, 0, Math.PI * 2);
  ctx.fillStyle = '#fff6cf';
  ctx.fill();
  if (T.id === 'winter') {
    // Snow cap on the luminaire's top-left rim.
    ctx.beginPath();
    ctx.arc(x - 0.012, y - 0.014, 0.075, Math.PI * 0.85, Math.PI * 1.75);
    ctx.lineWidth = 0.035;
    ctx.strokeStyle = SNOW;
    ctx.stroke();
  }
}

function drawBin(ctx: Ctx, x: number, y: number, T: Look): void {
  ctx.beginPath();
  ctx.arc(x + 0.05, y + 0.06, 0.11, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.2)';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 0.11, 0, Math.PI * 2);
  ctx.fillStyle = T.bin;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 0.075, 0, Math.PI * 2);
  ctx.fillStyle = T.binInner;
  ctx.fill();
  if (T.id === 'winter') {
    ctx.beginPath();
    ctx.arc(x - 0.012, y - 0.016, 0.082, 0, Math.PI * 2);
    ctx.fillStyle = SNOW;
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------------------
// Obstacles
// ---------------------------------------------------------------------------------------

function drawObstacle(ctx: Ctx, o: ObstacleDef, seed: number, T: Look): void {
  const x0 = o.x - o.w / 2;
  const y0 = o.y - o.h / 2;
  switch (o.kind) {
    case 'planter': {
      const r = Math.min(0.14, Math.min(o.w, o.h) * 0.3);
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.09, y0 + 0.12, o.w, o.h, r);
      ctx.fillStyle = T.planterShadow;
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, o.w, o.h, r);
      ctx.fillStyle = T.planterRim;
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.025, y0 + 0.025, o.w - 0.05, o.h - 0.05, r * 0.85);
      ctx.fillStyle = T.planterTop;
      ctx.fill();
      const ins = Math.min(0.09, Math.min(o.w, o.h) * 0.2);
      ctx.beginPath();
      roundRectPath(ctx, x0 + ins, y0 + ins, o.w - ins * 2, o.h - ins * 2, r * 0.6);
      ctx.fillStyle = T.soil;
      ctx.fill();
      ctx.save();
      ctx.clip();
      // Inner rim shadow (soil sits lower than the rim).
      ctx.strokeStyle = T.soilRim;
      ctx.lineWidth = 0.06;
      ctx.beginPath();
      ctx.moveTo(x0, y0 + ins + 0.02);
      ctx.lineTo(x0 + o.w, y0 + ins + 0.02);
      ctx.moveTo(x0 + ins + 0.02, y0);
      ctx.lineTo(x0 + ins + 0.02, y0 + o.h);
      ctx.stroke();
      ctx.restore();
      if (T.id === 'winter') {
        // Snow drifted along the rim.
        ctx.beginPath();
        roundRectPath(ctx, x0 + 0.01, y0 + 0.01, o.w - 0.02, o.h - 0.02, r * 0.9);
        ctx.lineWidth = 0.035;
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.stroke();
      }
      // Shrubs packed inside.
      const iw = o.w - ins * 2;
      const ih = o.h - ins * 2;
      const sr = Math.min(0.3, Math.max(0.12, Math.min(iw, ih) * 0.45));
      const nx = Math.max(1, Math.round(iw / (sr * 1.7)));
      const ny = Math.max(1, Math.round(ih / (sr * 1.7)));
      const rng = new Rng(seed);
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const cx = x0 + ins + (iw * (i + 0.5)) / nx + (rng.next() - 0.5) * 0.04;
          const cy = y0 + ins + (ih * (j + 0.5)) / ny + (rng.next() - 0.5) * 0.04;
          const rr = Math.min(iw / nx, ih / ny) * 0.55;
          drawShrubInPlanter(ctx, cx, cy, rr, seed * 31 + i * 7 + j * 13, T);
        }
      }
      break;
    }
    case 'bollard': {
      const long = Math.max(o.w, o.h);
      const short = Math.min(o.w, o.h);
      const horiz = o.w >= o.h;
      const n = long <= Math.max(0.6, short * 1.6) ? 1 : Math.max(2, Math.round(long / 0.42));
      const rad = Math.min(0.14, short * 0.42, (long / n) * 0.36);
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0.5 : (i + 0.5) / n;
        pts.push(horiz ? { x: x0 + o.w * t, y: o.y } : { x: o.x, y: y0 + o.h * t });
      }
      // Chain between posts.
      if (n > 1) {
        ctx.strokeStyle = 'rgba(0,0,0,0.2)';
        ctx.lineWidth = 0.03;
        ctx.beginPath();
        ctx.moveTo(pts[0].x + 0.06, pts[0].y + 0.08);
        for (const p of pts) ctx.lineTo(p.x + 0.06, p.y + 0.08);
        ctx.stroke();
        ctx.setLineDash([0.035, 0.025]);
        ctx.strokeStyle = '#3a3f47';
        ctx.lineWidth = 0.025;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (const p of pts) ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x + rad * 0.55, p.y + rad * 0.75, rad, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fillStyle = '#2d3139';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad * 0.8, 0, Math.PI * 2);
        ctx.fillStyle = '#ffc928';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad * 0.55, 0, Math.PI * 2);
        const g = ctx.createRadialGradient(p.x - rad * 0.2, p.y - rad * 0.2, rad * 0.05, p.x, p.y, rad * 0.55);
        g.addColorStop(0, '#7d848f');
        g.addColorStop(1, '#3c424b');
        ctx.fillStyle = g;
        ctx.fill();
        if (T.id === 'winter') {
          ctx.beginPath();
          ctx.arc(p.x - rad * 0.08, p.y - rad * 0.1, rad * 0.42, 0, Math.PI * 2);
          ctx.fillStyle = SNOW;
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(p.x - rad * 0.18, p.y - rad * 0.2, rad * 0.14, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,255,255,0.6)';
          ctx.fill();
        }
      }
      break;
    }
    case 'barrier': {
      const r = Math.min(o.w, o.h) * 0.3;
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.08, y0 + 0.1, o.w, o.h, r);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fill();
      ctx.beginPath();
      roundRectPath(ctx, x0, y0, o.w, o.h, r);
      ctx.fillStyle = '#7d1e1a';
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      roundRectPath(ctx, x0 + 0.03, y0 + 0.03, o.w - 0.06, o.h - 0.06, r * 0.8);
      ctx.clip();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x0, y0, o.w, o.h);
      ctx.fillStyle = '#e53b2f';
      const step = 0.26;
      const span = o.w + o.h;
      ctx.beginPath();
      for (let s = -span; s < span; s += step * 2) {
        ctx.moveTo(x0 + s, y0);
        ctx.lineTo(x0 + s + step, y0);
        ctx.lineTo(x0 + s + step + o.h, y0 + o.h);
        ctx.lineTo(x0 + s + o.h, y0 + o.h);
        ctx.closePath();
      }
      ctx.fill();
      // Rounded top highlight (symmetric ridge along the long axis).
      const horiz = o.w >= o.h;
      const g = horiz ? ctx.createLinearGradient(0, y0, 0, y0 + o.h) : ctx.createLinearGradient(x0, 0, x0 + o.w, 0);
      g.addColorStop(0, 'rgba(0,0,0,0.18)');
      g.addColorStop(0.35, 'rgba(255,255,255,0.18)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.3)');
      g.addColorStop(1, 'rgba(0,0,0,0.22)');
      ctx.fillStyle = g;
      ctx.fillRect(x0, y0, o.w, o.h);
      ctx.restore();
      // Reflector studs at the ends.
      const horizB = o.w >= o.h;
      for (const t of [0.12, 0.88]) {
        const px = horizB ? x0 + o.w * t : o.x;
        const py = horizB ? o.y : y0 + o.h * t;
        ctx.beginPath();
        ctx.arc(px, py, Math.min(o.w, o.h) * 0.13, 0, Math.PI * 2);
        ctx.fillStyle = '#ffb000';
        ctx.fill();
      }
      break;
    }
  }
}

function drawShrubInPlanter(ctx: Ctx, x: number, y: number, r: number, seed: number, T: Look): void {
  const rng = new Rng(seed);
  lobes(ctx, x + r * 0.12, y + r * 0.16, r, 5, new Rng(seed));
  ctx.fillStyle = T.pShrubShadow;
  ctx.fill();
  lobes(ctx, x, y, r, 5, new Rng(seed));
  ctx.fillStyle = T.pShrubDark;
  ctx.fill();
  lobes(ctx, x - r * 0.12, y - r * 0.14, r * 0.68, 4, new Rng(seed + 5));
  ctx.fillStyle = T.pShrubLight;
  ctx.fill();
  const cols = T.pFlowers;
  const c = cols[Math.floor(rng.next() * 3)];
  const n = T.id === 'winter' ? 3 : 5;
  for (let i = 0; i < n; i++) {
    const a = rng.next() * Math.PI * 2;
    const d = Math.sqrt(rng.next()) * r * 0.7;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * 0.11, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------------------
// Road paint helpers
// ---------------------------------------------------------------------------------------

function laneArrow(ctx: Ctx, x: number, y: number, dir: 1 | -1, len: number): void {
  const shaftW = 0.075;
  const headL = 0.26;
  const headW = 0.3;
  const tip = x + (dir * len) / 2;
  const tail = x - (dir * len) / 2;
  const neck = tip - dir * headL;
  ctx.beginPath();
  ctx.moveTo(tail, y - shaftW / 2);
  ctx.lineTo(neck, y - shaftW / 2);
  ctx.lineTo(neck, y - headW / 2);
  ctx.lineTo(tip, y);
  ctx.lineTo(neck, y + headW / 2);
  ctx.lineTo(neck, y + shaftW / 2);
  ctx.lineTo(tail, y + shaftW / 2);
  ctx.closePath();
  ctx.fill();
}

// ---------------------------------------------------------------------------------------
// Theme dressing
// ---------------------------------------------------------------------------------------

/** Winter ground: soft wind-blown drifts (blue shadow on the lee side) and ripples. */
function snowDrifts(ctx: Ctx, x0: number, y0: number, w: number, h: number, rng: Rng): void {
  const n = Math.round(w * h * 0.1);
  for (let i = 0; i < n; i++) {
    const cx = x0 + rng.next() * w;
    const cy = y0 + rng.next() * h;
    const rx = rng.range(0.6, 1.5);
    const k = rng.range(0.28, 0.42);
    const rot = rng.range(-0.4, -0.15);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.scale(1, k);
    const gs = ctx.createRadialGradient(rx * 0.12, rx * 0.4, 0, rx * 0.12, rx * 0.4, rx);
    gs.addColorStop(0, 'rgba(150,172,204,0.32)');
    gs.addColorStop(1, 'rgba(150,172,204,0)');
    ctx.fillStyle = gs;
    ctx.beginPath();
    ctx.arc(rx * 0.12, rx * 0.4, rx, 0, Math.PI * 2);
    ctx.fill();
    const gh = ctx.createRadialGradient(-rx * 0.08, -rx * 0.2, 0, -rx * 0.08, -rx * 0.2, rx * 0.85);
    gh.addColorStop(0, 'rgba(255,255,255,0.95)');
    gh.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gh;
    ctx.beginPath();
    ctx.arc(-rx * 0.08, -rx * 0.2, rx * 0.85, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // Wind ripples.
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.025;
  ctx.strokeStyle = 'rgba(150,172,204,0.28)';
  ctx.beginPath();
  const m = Math.round(w * h * 0.12);
  for (let i = 0; i < m; i++) {
    const cx = x0 + rng.next() * w;
    const cy = y0 + rng.next() * h;
    const len = rng.range(0.25, 0.6);
    ctx.moveTo(cx - len / 2, cy + len * 0.12);
    ctx.quadraticCurveTo(cx, cy - len * 0.08, cx + len / 2, cy - len * 0.1);
  }
  ctx.stroke();
  ctx.restore();
}

interface Edge {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

/** A (rounded) rectangle's outline as an ordered loop of points with inward normals. */
function outline(r: Rect, rad: number, step: number): Edge[] {
  const out: Edge[] = [];
  const seg = (ax: number, ay: number, bx: number, by: number, nx: number, ny: number) => {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
    for (let i = 0; i < n; i++) out.push({ x: ax + ((bx - ax) * i) / n, y: ay + ((by - ay) * i) / n, nx, ny });
  };
  const arc = (cx: number, cy: number, a0: number) => {
    if (rad <= 0) return;
    const n = Math.max(2, Math.round((rad * Math.PI) / 2 / step));
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * (Math.PI / 2);
      out.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad, nx: -Math.cos(a), ny: -Math.sin(a) });
    }
  };
  seg(r.x0 + rad, r.y0, r.x1 - rad, r.y0, 0, 1);
  arc(r.x1 - rad, r.y0 + rad, -Math.PI / 2);
  seg(r.x1, r.y0 + rad, r.x1, r.y1 - rad, -1, 0);
  arc(r.x1 - rad, r.y1 - rad, 0);
  seg(r.x1 - rad, r.y1, r.x0 + rad, r.y1, 0, -1);
  arc(r.x0 + rad, r.y1 - rad, Math.PI / 2);
  seg(r.x0, r.y1 - rad, r.x0, r.y0 + rad, 1, 0);
  arc(r.x0 + rad, r.y0 + rad, Math.PI);
  return out;
}

/**
 * Winter: banks of grey-white slush against the kerbs on the asphalt side, with clear gaps
 * between them (call inside the asphalt clip). `keep` rejects points that are not on an
 * outer kerb. Each bank is one polygon, so this stays cheap however long the kerbs are.
 */
const SLUSH_COLS = ['rgba(196,208,222,0.5)', 'rgba(236,242,248,0.92)', 'rgba(214,224,236,0.75)'] as const;
const SAND_DRIFT_COLS = ['rgba(196,164,104,0.35)', 'rgba(234,212,160,0.85)', 'rgba(222,196,140,0.7)'] as const;

function slush(ctx: Ctx, loops: readonly Edge[][], keep: (e: Edge) => boolean, rng: Rng, cols: readonly [string, string, string] = SLUSH_COLS): void {
  const p1 = rng.next() * 10;
  const p2 = rng.next() * 10;
  const runs: { e: Edge; t: number }[][] = [];
  const lumps: number[] = [];
  for (const lp of loops) {
    let run: { e: Edge; t: number }[] = [];
    let jPrev = rng.next();
    for (const e of lp) {
      const f = 0.5 + 0.5 * Math.sin(e.x * 1.3 + e.y * 0.7 + p1) * Math.cos(e.x * 0.5 - e.y * 1.1 + p2);
      const u = (f - 0.3) / 0.7;
      if (u <= 0 || !keep(e)) {
        if (run.length > 1) runs.push(run);
        run = [];
        continue;
      }
      const j = rng.next();
      const t = 0.09 * u * (3 - 2 * u) * u * (0.8 + 0.4 * (j + jPrev) * 0.5);
      jPrev = j;
      run.push({ e, t });
      if (rng.chance(0.12)) {
        const k = t + rng.range(0.025, 0.07);
        lumps.push(e.x + e.nx * k + rng.range(-0.02, 0.02), e.y + e.ny * k + rng.range(-0.02, 0.02), rng.range(0.012, 0.024));
      }
    }
    if (run.length > 1) runs.push(run);
  }
  const fillRuns = (scale: number, add: number, col: string) => {
    ctx.beginPath();
    for (const run of runs) {
      ctx.moveTo(run[0].e.x - run[0].e.nx * 0.05, run[0].e.y - run[0].e.ny * 0.05);
      for (const { e } of run) ctx.lineTo(e.x - e.nx * 0.05, e.y - e.ny * 0.05);
      for (let i = run.length - 1; i >= 0; i--) {
        const { e, t } = run[i];
        ctx.lineTo(e.x + e.nx * (t * scale + add), e.y + e.ny * (t * scale + add));
      }
      ctx.closePath();
    }
    ctx.fillStyle = col;
    ctx.fill();
  };
  fillRuns(1.45, 0.004, cols[0]);
  fillRuns(1, 0, cols[1]);
  ctx.beginPath();
  for (let i = 0; i < lumps.length; i += 3) addCircle(ctx, lumps[i], lumps[i + 1], lumps[i + 2]);
  ctx.fillStyle = cols[2];
  ctx.fill();
}

// ---------------------------------------------------------------------------------------
// Seaside dressing
// ---------------------------------------------------------------------------------------

/** Wind ripples on dry sand: short soft arcs, batched into two strokes. */
function sandRipples(ctx: Ctx, x0: number, y0: number, w: number, h: number, rng: Rng): void {
  const n = Math.round(w * h * 0.55);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.03;
  const pts: number[] = [];
  for (let i = 0; i < n; i++) pts.push(x0 + rng.next() * w, y0 + rng.next() * h, rng.range(0.25, 0.55));
  for (const [col, dy] of [
    ['rgba(176,140,80,0.22)', 0.018],
    ['rgba(255,248,226,0.5)', -0.012],
  ] as const) {
    ctx.strokeStyle = col;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 3) {
      const cx = pts[i];
      const cy = pts[i + 1] + dy;
      const len = pts[i + 2];
      ctx.moveTo(cx - len / 2, cy + len * 0.08);
      ctx.quadraticCurveTo(cx, cy - len * 0.1, cx + len / 2, cy + len * 0.06);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * The sea along the bottom margin: wet sand, a lacy swash line, shallow turquoise water
 * deepening to blue, broken wave crests parallel to the shore and a few glints.
 */
function drawSea(ctx: Ctx, x0: number, X1: number, shoreY: number, Y1: number, rng: Rng): void {
  const p1 = rng.next() * 6.28;
  const p2 = rng.next() * 6.28;
  const shore = (x: number, k = 1) => shoreY + (Math.sin(x * 0.7 + p1) * 0.13 + Math.sin(x * 1.9 + p2) * 0.05) * k;
  const xs: number[] = [];
  for (let x = x0 - 0.6; x <= X1 + 0.6; x += 0.12) xs.push(x);
  const edge = (dy: number, k = 1) => {
    xs.forEach((x, i) => (i === 0 ? ctx.moveTo(x, shore(x, k) + dy) : ctx.lineTo(x, shore(x, k) + dy)));
  };
  const bottom = Y1 + 1;
  // Wet sand darkening toward the water.
  ctx.beginPath();
  edge(-0.42, 0.8);
  ctx.lineTo(X1 + 0.6, bottom);
  ctx.lineTo(x0 - 0.6, bottom);
  ctx.closePath();
  const wg = ctx.createLinearGradient(0, shoreY - 0.5, 0, shoreY + 0.05);
  wg.addColorStop(0, 'rgba(196,160,98,0)');
  wg.addColorStop(1, 'rgba(176,138,78,0.55)');
  ctx.fillStyle = wg;
  ctx.fill();
  // Water.
  ctx.beginPath();
  edge(0);
  ctx.lineTo(X1 + 0.6, bottom);
  ctx.lineTo(x0 - 0.6, bottom);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, shoreY - 0.15, 0, shoreY + 4.5);
  g.addColorStop(0, '#9fe3d6');
  g.addColorStop(0.12, '#5cc7cf');
  g.addColorStop(0.45, '#2f99c0');
  g.addColorStop(1, '#1d6aa0');
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  ctx.clip();
  // Broken wave crests: dashed white lines following the shore, fading with depth.
  ctx.lineCap = 'round';
  const crests = [
    [0.55, 0.055, 0.5],
    [1.25, 0.045, 0.36],
    [2.15, 0.04, 0.26],
    [3.2, 0.035, 0.18],
    [4.4, 0.03, 0.12],
  ];
  crests.forEach(([d, lw, a], i) => {
    if (shoreY + d - 0.3 > Y1) return;
    ctx.setLineDash([0.9 + i * 0.3, 0.45 + i * 0.25]);
    ctx.lineDashOffset = rng.next() * 3;
    ctx.lineWidth = lw;
    ctx.strokeStyle = `rgba(255,255,255,${a})`;
    ctx.beginPath();
    xs.forEach((x, k) => {
      const y = shore(x, 1 - i * 0.12) + d + Math.sin(x * 1.3 + i * 2.1) * 0.06;
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  });
  ctx.setLineDash([]);
  // Sun glints.
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.beginPath();
  const glints = Math.round((X1 - x0) * Math.max(0, Y1 - shoreY) * 0.35);
  for (let i = 0; i < glints; i++) {
    const gx = x0 + rng.next() * (X1 - x0);
    const gy = shoreY + 0.5 + rng.next() * (Y1 - shoreY);
    const gl = rng.range(0.06, 0.16);
    ctx.rect(gx - gl / 2, gy, gl, 0.018);
  }
  ctx.fill();
  ctx.restore();
  // Swash: a soft foam band and a crisp lacy edge where the wave runs up the sand.
  ctx.lineJoin = 'round';
  ctx.beginPath();
  edge(0.05);
  ctx.lineWidth = 0.16;
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.stroke();
  ctx.beginPath();
  edge(-0.005);
  ctx.lineWidth = 0.055;
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.beginPath();
  for (const x of xs) {
    if (rng.next() < 0.5) addCircle(ctx, x + rng.range(-0.05, 0.05), shore(x) + rng.range(0.04, 0.14), rng.range(0.012, 0.03));
  }
  ctx.fill();
}

const HUT_COLS = ['#f07b7b', '#6ec0ea', '#f5cf5a', '#7fcf9f', '#c59be6', '#f59fc4', '#5fb8b0', '#f2a25a'];

/**
 * Beach hut seen from above, gable facing down (toward the promenade): a pitched roof in two
 * shaded halves either side of a white ridge, and a striped front fascia with its door.
 */
function beachHut(ctx: Ctx, x: number, y: number, w: number, d: number, col: string): void {
  const x0 = x - w / 2;
  const y0 = y - d / 2;
  ctx.fillStyle = 'rgba(120,86,30,0.32)';
  ctx.beginPath();
  roundRectPath(ctx, x0 + 0.07, y0 + 0.1, w, d, 0.03);
  ctx.fill();
  // Front fascia with vertical stripes (seen just below the roof edge).
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0 + 0.02, y0 + d - 0.12, w - 0.04, 0.12);
  ctx.clip();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x0, y0 + d - 0.12, w, 0.12);
  ctx.fillStyle = col;
  for (let sx = x0 + 0.02; sx < x0 + w; sx += 0.1) ctx.fillRect(sx, y0 + d - 0.12, 0.05, 0.12);
  ctx.fillStyle = shadeColor(col, -0.35);
  ctx.fillRect(x - 0.07, y0 + d - 0.1, 0.14, 0.1);
  ctx.restore();
  // Roof halves.
  const rd = d - 0.1;
  ctx.fillStyle = shadeColor(col, -0.14);
  ctx.fillRect(x0, y0, w / 2, rd);
  ctx.fillStyle = shadeColor(col, 0.12);
  ctx.fillRect(x, y0, w / 2, rd);
  // Roofing-felt seams and eaves.
  ctx.strokeStyle = 'rgba(0,0,0,0.12)';
  ctx.lineWidth = 0.012;
  ctx.beginPath();
  for (let k = 1; k < 3; k++) {
    ctx.moveTo(x0 + (w / 2) * (k / 3), y0);
    ctx.lineTo(x0 + (w / 2) * (k / 3), y0 + rd);
    ctx.moveTo(x + (w / 2) * (k / 3), y0);
    ctx.lineTo(x + (w / 2) * (k / 3), y0 + rd);
  }
  ctx.stroke();
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(x0, y0 + rd - 0.025, w, 0.025);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x - 0.022, y0, 0.044, rd);
}

/** Beach parasol from above: striped canopy with a centre finial, plus a towel beside it. */
function parasol(ctx: Ctx, x: number, y: number, r: number, seed: number): void {
  const rng = new Rng(seed);
  const pairs: readonly (readonly [string, string])[] = [
    ['#e8473f', '#ffffff'],
    ['#2f86d6', '#ffffff'],
    ['#f6c21c', '#1aa3a3'],
    ['#ff7fb0', '#ffffff'],
    ['#46b35c', '#fff2b0'],
  ];
  const [a, b] = pairs[Math.floor(rng.next() * pairs.length)];
  // Towel first (under the canopy edge).
  const ta = rng.range(-0.6, 0.6);
  const tx = x + Math.cos(ta) * r * 0.95;
  const ty = y + r * 0.55 + Math.sin(ta) * r * 0.2;
  ctx.save();
  ctx.translate(tx, ty);
  ctx.rotate(ta * 0.6 + rng.range(-0.3, 0.3));
  ctx.fillStyle = 'rgba(120,86,30,0.25)';
  ctx.fillRect(-0.16 + 0.03, -0.3 + 0.04, 0.32, 0.6);
  const tc = pairs[Math.floor(rng.next() * pairs.length)];
  ctx.fillStyle = tc[0];
  ctx.fillRect(-0.16, -0.3, 0.32, 0.6);
  ctx.fillStyle = tc[1];
  for (let k = -0.3 + 0.06; k < 0.3; k += 0.14) ctx.fillRect(-0.16, k, 0.32, 0.06);
  ctx.restore();
  // Canopy shadow, then the canopy in alternating wedges.
  ctx.fillStyle = 'rgba(120,86,30,0.3)';
  ctx.beginPath();
  ctx.arc(x + r * 0.35, y + r * 0.45, r, 0, Math.PI * 2);
  ctx.fill();
  const n = 8;
  const off = rng.next() * Math.PI;
  for (let i = 0; i < n; i++) {
    const a0 = off + (i / n) * Math.PI * 2;
    const a1 = off + ((i + 1) / n) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, r, a0, a1);
    ctx.closePath();
    ctx.fillStyle = i % 2 ? a : b;
    ctx.fill();
  }
  // Soft dome shading (light from the top-left) and the scalloped rim.
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
  g.addColorStop(0, 'rgba(255,255,255,0.3)');
  g.addColorStop(0.6, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.16)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.lineWidth = 0.015;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, r * 0.09, 0, Math.PI * 2);
  ctx.fillStyle = '#f4f1ea';
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.3)';
  ctx.lineWidth = 0.01;
  ctx.stroke();
}

/** Palm from above: a star of arching fronds with midribs around a coconut cluster. */
function palm(ctx: Ctx, x: number, y: number, r: number, seed: number, shadow: boolean): void {
  const rng = new Rng(seed);
  const n = 8 + (seed % 3);
  const off = rng.next() * Math.PI * 2;
  const fronds: number[] = [];
  for (let i = 0; i < n; i++) fronds.push(off + (i / n) * Math.PI * 2 + rng.range(-0.15, 0.15), r * rng.range(0.85, 1.05));
  const frond = (dx: number, dy: number, k: number) => {
    ctx.beginPath();
    for (let i = 0; i < fronds.length; i += 2) {
      const a = fronds[i];
      const len = fronds[i + 1] * k;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const wdt = len * 0.2;
      const tipx = x + dx + c * len;
      const tipy = y + dy + s * len;
      ctx.moveTo(x + dx, y + dy);
      ctx.quadraticCurveTo(x + dx + c * len * 0.5 - s * wdt, y + dy + s * len * 0.5 + c * wdt, tipx, tipy);
      ctx.quadraticCurveTo(x + dx + c * len * 0.5 + s * wdt, y + dy + s * len * 0.5 - c * wdt, x + dx, y + dy);
    }
  };
  if (shadow) {
    frond(r * 0.45, r * 0.6, 1);
    ctx.fillStyle = 'rgba(120,86,30,0.28)';
    ctx.fill();
    return;
  }
  frond(0, 0, 1);
  ctx.fillStyle = '#2f8a43';
  ctx.fill();
  frond(-r * 0.03, -r * 0.04, 0.8);
  ctx.fillStyle = '#4caf55';
  ctx.fill();
  // Midribs.
  ctx.strokeStyle = 'rgba(220,240,170,0.55)';
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  for (let i = 0; i < fronds.length; i += 2) {
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(fronds[i]) * fronds[i + 1] * 0.92, y + Math.sin(fronds[i]) * fronds[i + 1] * 0.92);
  }
  ctx.stroke();
  for (let i = 0; i < 3; i++) {
    const a = off + (i / 3) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * r * 0.09, y + Math.sin(a) * r * 0.09, r * 0.08, 0, Math.PI * 2);
    ctx.fillStyle = '#7a4d26';
    ctx.fill();
  }
}

/** Clump of marram grass on a little dune hump. */
function duneGrass(ctx: Ctx, x: number, y: number, r: number, seed: number): void {
  const rng = new Rng(seed);
  const g = ctx.createRadialGradient(x - r * 0.2, y - r * 0.25, r * 0.1, x, y, r * 1.2);
  g.addColorStop(0, 'rgba(255,246,214,0.55)');
  g.addColorStop(0.6, 'rgba(255,246,214,0)');
  g.addColorStop(0.85, 'rgba(170,130,70,0.18)');
  g.addColorStop(1, 'rgba(170,130,70,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 1.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineCap = 'round';
  for (const [col, wd] of [
    ['#7e9a4c', 0.028],
    ['#a9c16c', 0.018],
  ] as const) {
    ctx.strokeStyle = col;
    ctx.lineWidth = wd;
    ctx.beginPath();
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = rng.next() * Math.PI * 2;
      const len = r * rng.range(0.5, 1.0);
      const bx = x + rng.range(-0.04, 0.04);
      const by = y + rng.range(-0.04, 0.04);
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(bx + Math.cos(a) * len * 0.6, by + Math.sin(a) * len * 0.6 - 0.02, bx + Math.cos(a + 0.25) * len, by + Math.sin(a + 0.25) * len);
    }
    ctx.stroke();
  }
}

/** Herring gull: standing (wings folded) or gliding with its shadow far below. */
function gull(ctx: Ctx, x: number, y: number, a: number, flying: boolean): void {
  ctx.save();
  if (flying) {
    // Shadow on the ground, offset well down-right.
    ctx.save();
    ctx.translate(x + 0.45, y + 0.6);
    ctx.rotate(a);
    ctx.scale(1.35, 1.35);
    ctx.fillStyle = 'rgba(60,50,30,0.16)';
    ctx.beginPath();
    ctx.moveTo(-0.26, 0.04);
    ctx.quadraticCurveTo(-0.12, -0.06, 0, 0.02);
    ctx.quadraticCurveTo(0.12, -0.06, 0.26, 0.04);
    ctx.quadraticCurveTo(0.12, 0.0, 0, 0.07);
    ctx.quadraticCurveTo(-0.12, 0.0, -0.26, 0.04);
    ctx.fill();
    ctx.restore();
  }
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.scale(1.35, 1.35);
  if (flying) {
    // Spread wings (grey, black tips), white body, head forward (-y).
    ctx.fillStyle = '#aeb8c0';
    ctx.beginPath();
    ctx.moveTo(-0.3, 0.05);
    ctx.quadraticCurveTo(-0.15, -0.07, 0, -0.01);
    ctx.quadraticCurveTo(0.15, -0.07, 0.3, 0.05);
    ctx.quadraticCurveTo(0.15, 0.0, 0, 0.05);
    ctx.quadraticCurveTo(-0.15, 0.0, -0.3, 0.05);
    ctx.fill();
    ctx.fillStyle = '#2a2d33';
    ctx.beginPath();
    ctx.moveTo(-0.3, 0.05);
    ctx.lineTo(-0.23, 0.0);
    ctx.lineTo(-0.22, 0.04);
    ctx.closePath();
    ctx.moveTo(0.3, 0.05);
    ctx.lineTo(0.23, 0.0);
    ctx.lineTo(0.22, 0.04);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(0, 0.02, 0.03, 0.08, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.fillStyle = 'rgba(90,70,30,0.25)';
  ctx.beginPath();
  ctx.ellipse(0.025, 0.035, 0.05, 0.1, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.048, 0.1, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#a9b3bb';
  ctx.beginPath();
  ctx.ellipse(0, 0.035, 0.04, 0.07, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#25282e';
  ctx.beginPath();
  ctx.moveTo(-0.025, 0.085);
  ctx.lineTo(0.025, 0.085);
  ctx.lineTo(0, 0.13);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(0, -0.085, 0.032, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f4b41a';
  ctx.beginPath();
  ctx.moveTo(-0.01, -0.11);
  ctx.lineTo(0.01, -0.11);
  ctx.lineTo(0, -0.145);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------------------------
// City dressing
// ---------------------------------------------------------------------------------------

/**
 * Plaza paving over the whole ground: staggered stone slabs in three tones (batched into one
 * path per tone) with darker granite bands every few metres.
 */
function plazaPaving(ctx: Ctx, x0: number, y0: number, w: number, h: number, T: Look, rng: Rng): void {
  ctx.fillStyle = T.grass;
  ctx.fillRect(x0, y0, w, h);
  const tile = 0.6;
  const tones = ['#d3ccc0', '#c9c2b5', '#d8d2c7'];
  const paths: number[][] = [[], [], []];
  const X1 = x0 + w;
  const Y1 = y0 + h;
  const r0 = Math.floor(y0 / tile) - 1;
  for (let r = r0; r * tile < Y1; r++) {
    const yy = r * tile;
    const shift = r % 2 ? tile / 2 : 0;
    for (let xx = Math.floor(x0 / tile) * tile - tile + shift; xx < X1; xx += tile) paths[Math.floor(rng.next() * 3)].push(xx, yy);
  }
  paths.forEach((p, i) => {
    ctx.beginPath();
    for (let k = 0; k < p.length; k += 2) ctx.rect(p[k] + 0.015, p[k + 1] + 0.015, tile - 0.03, tile - 0.03);
    ctx.fillStyle = tones[i];
    ctx.fill();
  });
  // Granite bands on a 3.6-unit grid.
  ctx.fillStyle = 'rgba(120,112,100,0.38)';
  const band = 3.6;
  for (let bx = Math.floor(x0 / band) * band; bx < X1; bx += band) ctx.fillRect(bx - 0.09, y0, 0.18, h);
  for (let by = Math.floor(y0 / band) * band; by < Y1; by += band) ctx.fillRect(x0, by - 0.09, w, 0.18);
}

const ROOF_COLS = ['#9aa1aa', '#b5a68e', '#7d848f', '#c4c7cb', '#a88d78', '#8f9a8c'];

/** A flat roof of a neighbouring building, with parapet, plant and skylights. */
function rooftop(ctx: Ctx, b: Rect, rng: Rng): void {
  const col = ROOF_COLS[Math.floor(rng.next() * ROOF_COLS.length)];
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  ctx.fillStyle = shadeColor(col, -0.28);
  ctx.fillRect(b.x0, b.y0, w, h);
  ctx.fillStyle = shadeColor(col, 0.18);
  ctx.fillRect(b.x0 + 0.03, b.y0 + 0.03, w - 0.06, h - 0.06);
  ctx.fillStyle = col;
  ctx.fillRect(b.x0 + 0.1, b.y0 + 0.1, w - 0.2, h - 0.2);
  // Inner parapet shadow along the top and left edges.
  ctx.fillStyle = 'rgba(0,0,0,0.12)';
  ctx.fillRect(b.x0 + 0.1, b.y0 + 0.1, w - 0.2, 0.06);
  ctx.fillRect(b.x0 + 0.1, b.y0 + 0.1, 0.06, h - 0.2);
  const area = w * h;
  const n = Math.min(7, Math.max(1, Math.round(area / 1.6)));
  for (let i = 0; i < n; i++) {
    const kind = rng.next();
    const fx = rng.range(b.x0 + 0.35, b.x1 - 0.35);
    const fy = rng.range(b.y0 + 0.35, b.y1 - 0.35);
    if (kind < 0.4) {
      // AC unit with a fan.
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(fx - 0.17 + 0.05, fy - 0.13 + 0.06, 0.34, 0.26);
      ctx.fillStyle = '#e3e6ea';
      ctx.fillRect(fx - 0.17, fy - 0.13, 0.34, 0.26);
      ctx.beginPath();
      ctx.arc(fx, fy, 0.09, 0, Math.PI * 2);
      ctx.fillStyle = '#5d646e';
      ctx.fill();
      ctx.strokeStyle = '#c3c8ce';
      ctx.lineWidth = 0.015;
      ctx.beginPath();
      ctx.moveTo(fx - 0.08, fy);
      ctx.lineTo(fx + 0.08, fy);
      ctx.moveTo(fx, fy - 0.08);
      ctx.lineTo(fx, fy + 0.08);
      ctx.stroke();
    } else if (kind < 0.65) {
      // Skylight.
      const sw = rng.range(0.4, 0.8);
      const sh = rng.range(0.3, 0.5);
      ctx.fillStyle = '#d9dde2';
      ctx.fillRect(fx - sw / 2 - 0.03, fy - sh / 2 - 0.03, sw + 0.06, sh + 0.06);
      const g = ctx.createLinearGradient(fx - sw / 2, fy - sh / 2, fx + sw / 2, fy + sh / 2);
      g.addColorStop(0, '#9fc4dc');
      g.addColorStop(1, '#3d6a8a');
      ctx.fillStyle = g;
      ctx.fillRect(fx - sw / 2, fy - sh / 2, sw, sh);
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fillRect(fx - sw / 2 + 0.04, fy - sh / 2, 0.04, sh);
    } else if (kind < 0.8) {
      // Water tank.
      ctx.beginPath();
      ctx.arc(fx + 0.05, fy + 0.07, 0.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(fx, fy, 0.2, 0, Math.PI * 2);
      ctx.fillStyle = '#8a6a4c';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(fx - 0.02, fy - 0.02, 0.13, 0, Math.PI * 2);
      ctx.fillStyle = '#a7845f';
      ctx.fill();
    } else if (kind < 0.9) {
      // Vents.
      ctx.fillStyle = '#4e545d';
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.arc(fx + k * 0.16, fy, 0.05, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Small roof garden.
      const gw = rng.range(0.6, 1.0);
      const gh = rng.range(0.5, 0.8);
      ctx.fillStyle = '#7b5a3f';
      ctx.fillRect(fx - gw / 2, fy - gh / 2, gw, gh);
      ctx.beginPath();
      for (let k = 0; k < 6; k++) addCircle(ctx, fx + rng.range(-gw / 2 + 0.1, gw / 2 - 0.1), fy + rng.range(-gh / 2 + 0.1, gh / 2 - 0.1), rng.range(0.08, 0.14));
      ctx.fillStyle = '#5aa64f';
      ctx.fill();
    }
  }
}

/** Buildings tiling a margin zone. `face` is the side facing the depot. */
function cityBlocks(ctx: Ctx, z: Rect, face: 'down' | 'up' | 'left' | 'right', rng: Rng): Rect[] {
  const out: Rect[] = [];
  const horiz = face === 'down' || face === 'up';
  const a0 = horiz ? z.x0 : z.y0;
  const a1 = horiz ? z.x1 : z.y1;
  let a = a0 - rng.range(0, 1.5);
  while (a < a1) {
    const len = rng.range(1.8, 3.8);
    const set = rng.range(0, 0.3);
    let b: Rect;
    if (face === 'down') b = { x0: a, y0: z.y0, x1: a + len, y1: z.y1 - set };
    else if (face === 'up') b = { x0: a, y0: z.y0 + set, x1: a + len, y1: z.y1 };
    else if (face === 'right') b = { x0: z.x0, y0: a, x1: z.x1 - set, y1: a + len };
    else b = { x0: z.x0 + set, y0: a, x1: z.x1, y1: a + len };
    out.push(b);
    a += len + rng.range(0.22, 0.4);
  }
  // Cast shadows first (down-right, soft edge), then the roofs, then a gravel texture.
  for (const [dx, dy, a] of [
    [0.36, 0.46, 0.14],
    [0.26, 0.34, 0.2],
  ] as const) {
    ctx.fillStyle = `rgba(20,22,28,${a})`;
    for (const b of out) ctx.fillRect(b.x0 + dx, b.y0 + dy, b.x1 - b.x0, b.y1 - b.y0);
  }
  for (const b of out) rooftop(ctx, b, rng);
  ctx.save();
  ctx.beginPath();
  for (const b of out) ctx.rect(b.x0 + 0.1, b.y0 + 0.1, b.x1 - b.x0 - 0.2, b.y1 - b.y0 - 0.2);
  ctx.clip();
  speckle(ctx, 0.55);
  ctx.restore();
  return out;
}

/** Street tree pit: square cast-iron grate with radial slots (the canopy is drawn on top). */
function treeGrate(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.fillStyle = '#9c968b';
  ctx.fillRect(x - s / 2 - 0.04, y - s / 2 - 0.04, s + 0.08, s + 0.08);
  ctx.fillStyle = '#3d4047';
  ctx.fillRect(x - s / 2, y - s / 2, s, s);
  ctx.strokeStyle = '#2a2c31';
  ctx.lineWidth = 0.018;
  ctx.beginPath();
  for (let k = 0; k < 16; k++) {
    const an = (k / 16) * Math.PI * 2;
    ctx.moveTo(x + Math.cos(an) * s * 0.18, y + Math.sin(an) * s * 0.18);
    ctx.lineTo(x + Math.cos(an) * s * 0.46, y + Math.sin(an) * s * 0.46);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 0.012;
  ctx.strokeRect(x - s / 2 + 0.03, y - s / 2 + 0.03, s - 0.06, s - 0.06);
}

/** Raised square stone planter with a shrub. */
function squarePlanter(ctx: Ctx, x: number, y: number, s: number, seed: number, T: Look): void {
  ctx.fillStyle = 'rgba(20,22,28,0.3)';
  ctx.fillRect(x - s / 2 + 0.07, y - s / 2 + 0.09, s, s);
  ctx.fillStyle = '#8e939a';
  ctx.fillRect(x - s / 2, y - s / 2, s, s);
  ctx.fillStyle = '#d0d3d7';
  ctx.fillRect(x - s / 2 + 0.03, y - s / 2 + 0.03, s - 0.06, s - 0.06);
  ctx.fillStyle = '#6e5038';
  ctx.fillRect(x - s / 2 + 0.08, y - s / 2 + 0.08, s - 0.16, s - 0.16);
  drawShrubInPlanter(ctx, x, y, s * 0.36, seed, T);
}

const BIKE_COLS = ['#e8413c', '#2f7de1', '#2fb35a', '#f5c321', '#22252b', '#ef5fa7', '#1fc2c8', '#f2f2f2'];

/** A row of n bikes parked nose-up at Sheffield stands, centred on (x, y). */
function bikeRack(ctx: Ctx, x: number, y: number, n: number, rng: Rng): void {
  const sp = 0.22;
  const left = x - ((n - 1) * sp) / 2;
  ctx.lineCap = 'round';
  // Stands between the bikes.
  ctx.strokeStyle = 'rgba(0,0,0,0.25)';
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const sx = left - sp / 2 + i * sp;
    ctx.moveTo(sx + 0.03, y - 0.18 + 0.04);
    ctx.lineTo(sx + 0.03, y + 0.18 + 0.04);
  }
  ctx.stroke();
  ctx.strokeStyle = '#8d939b';
  ctx.lineWidth = 0.03;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const sx = left - sp / 2 + i * sp;
    ctx.moveTo(sx, y - 0.18);
    ctx.lineTo(sx, y + 0.18);
  }
  ctx.stroke();
  for (let i = 0; i < n; i++) {
    if (rng.next() < 0.2) continue; // an empty stand
    const bx = left + i * sp + rng.range(-0.02, 0.02);
    const by = y + rng.range(-0.05, 0.05);
    const col = BIKE_COLS[Math.floor(rng.next() * BIKE_COLS.length)];
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    ctx.moveTo(bx + 0.04, by - 0.3 + 0.05);
    ctx.lineTo(bx + 0.04, by + 0.3 + 0.05);
    ctx.stroke();
    // Tyres.
    ctx.strokeStyle = '#1f2227';
    ctx.lineWidth = 0.04;
    ctx.beginPath();
    ctx.moveTo(bx, by - 0.33);
    ctx.lineTo(bx, by - 0.13);
    ctx.moveTo(bx, by + 0.13);
    ctx.lineTo(bx, by + 0.33);
    ctx.stroke();
    // Frame, saddle and handlebar.
    ctx.strokeStyle = col;
    ctx.lineWidth = 0.028;
    ctx.beginPath();
    ctx.moveTo(bx, by - 0.2);
    ctx.lineTo(bx, by + 0.2);
    ctx.stroke();
    ctx.strokeStyle = '#2a2d33';
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.moveTo(bx - 0.1, by - 0.2);
    ctx.lineTo(bx + 0.1, by - 0.2);
    ctx.stroke();
    ctx.fillStyle = '#2a2d33';
    ctx.beginPath();
    ctx.ellipse(bx, by + 0.1, 0.025, 0.045, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------------------
// Blossom dressing
// ---------------------------------------------------------------------------------------

const PETAL_COLS = ['#ffc2da', '#ff9cc4', '#ffffff', '#ffe0ec'];

/**
 * Scattered cherry petals, batched into one path per colour. At 1-3 device pixels a
 * four-point lozenge reads exactly like an oval petal and is far cheaper than ellipse().
 */
function petals(ctx: Ctx, spots: readonly number[], rng: Rng): void {
  const paths: number[][] = PETAL_COLS.map(() => []);
  for (let i = 0; i < spots.length; i += 2) {
    const a = rng.next() * Math.PI;
    const r = rng.range(0.038, 0.06);
    paths[Math.floor(rng.next() * PETAL_COLS.length)].push(spots[i], spots[i + 1], Math.cos(a) * r, Math.sin(a) * r);
  }
  paths.forEach((p, ci) => {
    ctx.beginPath();
    for (let k = 0; k < p.length; k += 4) {
      const x = p[k];
      const y = p[k + 1];
      const c = p[k + 2];
      const sn = p[k + 3];
      ctx.moveTo(x + c, y + sn);
      ctx.lineTo(x - sn * 0.55, y + c * 0.55);
      ctx.lineTo(x - c, y - sn);
      ctx.lineTo(x + sn * 0.55, y - c * 0.55);
      // (fill() closes each sub-path; an explicit closePath per petal is measurably slower.)
    }
    ctx.fillStyle = PETAL_COLS[ci];
    ctx.fill();
  });
}

// ---------------------------------------------------------------------------------------
// Main pre-render
// ---------------------------------------------------------------------------------------

type PropOp = { kind: 'bench'; x: number; y: number; vertical: boolean } | { kind: 'lamp' | 'bin'; x: number; y: number } | { kind: 'bikes'; x: number; y: number; n: number };

/**
 * Pre-render everything static: grass/margins, platform, departure lane, bays (painted,
 * numbered, WITHOUT lock state), ring road, lot surface, obstacles.
 * Covers the world bounds plus `margin` units on every side.
 * `theme` only changes paint and dressing; layout and decoration placement are shared.
 */
export function renderEnvironment(L: WorldLayout, pxPerUnit: number, obstacles: readonly ObstacleDef[], margin: number, theme: ThemeId = 'park'): EnvironmentImage {
  const T = lookOf(theme);
  const x0 = L.minX - margin;
  const y0 = L.minY - margin;
  const w = L.maxX - L.minX + margin * 2;
  const h = L.maxY - L.minY + margin * 2;
  // A non-finite layout (e.g. maxLen of an empty level) would otherwise loop forever below.
  if (![x0, y0, w, h, L.bayTop, L.platformTop, pxPerUnit].every(Number.isFinite)) throw new Error('renderEnvironment: non-finite layout');
  let px = Math.max(1, pxPerUnit);
  if (w * h * px * px > MAX_ENV_PIXELS) px = Math.sqrt(MAX_ENV_PIXELS / (w * h));
  const canvas = makeCanvas(Math.ceil(w * px), Math.ceil(h * px));
  const ctx = canvas.getContext('2d')!;
  const sx = canvas.width / w;
  const sy = canvas.height / h;
  ctx.setTransform(sx, 0, 0, sy, -x0 * sx, -y0 * sy);
  const X1 = x0 + w;
  const Y1 = y0 + h;
  const seedKey = `env:${L.lotW}x${L.lotH}:${L.totalBays}`;
  const rng = new Rng(hashSeed(seedKey));
  // Theme dressing draws from its own stream so shared placement never shifts.
  const deco = new Rng(hashSeed(`${seedKey}:${T.id}`));

  // Regions.
  const road: Rect = { x0: L.ring.x0 - ROAD / 2, y0: L.ring.y0 - ROAD / 2, x1: L.ring.x1 + ROAD / 2, y1: L.ring.y1 + ROAD / 2 };
  const nb = L.totalBays;
  const bayL = nb > 0 ? L.bayX[0] - L.bayW / 2 : 0;
  const bayR = nb > 0 ? L.bayX[nb - 1] + L.bayW / 2 : 0;
  const bays: Rect = { x0: bayL, y0: L.bayTop, x1: bayR, y1: L.bayBottom };
  const lane: Rect = { x0: x0 - 1, y0: L.laneTop, x1: X1 + 1, y1: L.laneBottom };
  const plat: Rect = { x0: x0 - 1, y0: L.platformTop, x1: X1 + 1, y1: L.platformBottom };
  const roadR = 0.85;
  const bayPave: Rect = { x0: bays.x0, y0: bays.y0 - 0.05, x1: bays.x1, y1: bays.y1 + 0.25 };
  /** Paved (asphalt) areas, for keeping ground dressing off them. */
  const paved: Rect[] = nb > 0 ? [road, lane, bayPave] : [road, lane];

  // 1. Ground: grass with mowing stripes (snow with drifts in winter, sand at the seaside,
  //    plaza paving downtown), speckle, tufts.
  if (T.id === 'city') plazaPaving(ctx, x0, y0, w, h, T, deco);
  else {
    ctx.fillStyle = T.grass;
    ctx.fillRect(x0, y0, w, h);
  }
  if (T.grassStripe) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, w, h);
    ctx.clip();
    ctx.fillStyle = T.grassStripe;
    const stripe = 0.9;
    for (let s = Math.floor((x0 - h) / stripe) * stripe; s < X1; s += stripe * 2) {
      ctx.beginPath();
      ctx.moveTo(s, y0);
      ctx.lineTo(s + stripe, y0);
      ctx.lineTo(s + stripe + h * 0.5, Y1);
      ctx.lineTo(s + h * 0.5, Y1);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
  speckle(ctx, T.grassSpeckle);
  if (T.id === 'winter') snowDrifts(ctx, x0, y0, w, h, deco);
  if (T.id === 'seaside') sandRipples(ctx, x0, y0, w, h, deco);
  // Grass tufts and tiny flowers (leaf bits in autumn; a few dry blades through the snow;
  // shells and marram on sand; the odd weed between plaza slabs). The shared rng is consumed
  // identically in every theme so placement below never shifts.
  const tuftCount = Math.floor(w * h * 1.2);
  ctx.lineCap = 'round';
  for (let i = 0; i < tuftCount; i++) {
    const tx = x0 + rng.next() * w;
    const ty = y0 + rng.next() * h;
    const v = rng.next();
    if (v < 0.07) {
      const dot = rng.pick(T.dots);
      if (T.id === 'city') continue;
      ctx.fillStyle = dot;
      ctx.beginPath();
      ctx.arc(tx, ty, 0.03, 0, Math.PI * 2);
      ctx.fill();
    } else {
      if (T.id === 'winter' && v < 0.88) continue;
      if (T.id === 'seaside' && v < 0.8) continue;
      if (T.id === 'city' && v < 0.975) continue;
      ctx.strokeStyle = v < 0.5 ? T.tuftDark : T.tuftLight;
      ctx.lineWidth = 0.022;
      ctx.beginPath();
      ctx.moveTo(tx - 0.04, ty + 0.03);
      ctx.lineTo(tx - 0.025, ty - 0.03);
      ctx.moveTo(tx, ty + 0.03);
      ctx.lineTo(tx + 0.005, ty - 0.045);
      ctx.moveTo(tx + 0.04, ty + 0.03);
      ctx.lineTo(tx + 0.03, ty - 0.025);
      ctx.stroke();
    }
  }

  // Seaside: the sea fills the bottom margin beyond a strip of beach.
  const shoreY = road.y1 + 1.35;
  const hasSea = T.id === 'seaside' && shoreY < Y1 - 0.2;
  if (hasSea) drawSea(ctx, x0, X1, shoreY, Y1, deco);

  // 2. Kerbs: stroke every paved shape; asphalt fills then hide the inner halves so only
  //    the union's outer boundary keeps a kerb.
  const roadPath = () => {
    ctx.beginPath();
    roundRectPath(ctx, road.x0, road.y0, road.x1 - road.x0, road.y1 - road.y0, roadR);
  };
  const bayPath = () => {
    ctx.beginPath();
    ctx.rect(bays.x0, bays.y0 - 0.05, bays.x1 - bays.x0, bays.y1 - bays.y0 + 0.3);
  };
  const lanePath = () => {
    ctx.beginPath();
    ctx.rect(lane.x0, lane.y0, lane.x1 - lane.x0, lane.y1 - lane.y0);
  };
  const shapes = nb > 0 ? [roadPath, bayPath, lanePath] : [roadPath, lanePath];
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  // Kerb drop shadow onto the grass (down-right).
  ctx.save();
  ctx.translate(0.04, 0.05);
  for (const p of shapes) {
    p();
    ctx.lineWidth = 0.3;
    ctx.strokeStyle = T.kerbShadow;
    ctx.stroke();
  }
  ctx.restore();
  for (const p of shapes) {
    p();
    ctx.lineWidth = 0.27;
    ctx.strokeStyle = T.kerbEdge;
    ctx.stroke();
  }
  for (const p of shapes) {
    p();
    ctx.lineWidth = 0.23;
    ctx.strokeStyle = T.kerb;
    ctx.stroke();
  }
  // Kerb-stone joints.
  ctx.setLineDash([0.014, 0.46]);
  for (const p of shapes) {
    p();
    ctx.lineWidth = 0.23;
    ctx.strokeStyle = T.kerbJoint;
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // 3. Asphalt.
  roadPath();
  ctx.fillStyle = T.road;
  ctx.fill();
  if (nb > 0) {
    bayPath();
    ctx.fillStyle = T.bay;
    ctx.fill();
  }
  lanePath();
  ctx.fillStyle = T.lane;
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  roundRectPath(ctx, road.x0, road.y0, road.x1 - road.x0, road.y1 - road.y0, roadR);
  if (nb > 0) ctx.rect(bays.x0, bays.y0, bays.x1 - bays.x0, bays.y1 - bays.y0 + 0.3);
  ctx.rect(lane.x0, lane.y0, lane.x1 - lane.x0, lane.y1 - lane.y0);
  ctx.clip();
  speckle(ctx, T.asphaltSpeckle);
  // Subtle wear in the wheel tracks of the ring road (lighter bands).
  ctx.strokeStyle = T.wear;
  ctx.lineWidth = 0.22;
  for (const off of [-0.27, 0.27]) {
    ctx.beginPath();
    roundRectPath(ctx, L.ring.x0 - off, L.ring.y0 - off, L.ring.x1 - L.ring.x0 + off * 2, L.ring.y1 - L.ring.y0 + off * 2, Math.max(0.1, 0.6 + off));
    ctx.stroke();
  }
  if (T.id === 'winter' || T.id === 'seaside') {
    // Slush (or blown sand) along the outer kerbs only (skip seams where two paved shapes meet).
    const loops = paved.map((q) => outline(q, q === road ? roadR : 0, 0.065));
    const view: Rect = { x0: x0 - 0.2, y0: plat.y1 - 0.2, x1: X1 + 0.2, y1: Y1 + 0.2 };
    slush(ctx, loops, (e) => inRect(e.x, e.y, view) && !paved.some((q) => inRect(e.x, e.y, q, 0.02)), deco, T.id === 'winter' ? SLUSH_COLS : SAND_DRIFT_COLS);
  }
  ctx.restore();

  // 4. Lot surface.
  ctx.fillStyle = T.lot;
  ctx.fillRect(0, 0, L.lotW, L.lotH);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, L.lotW, L.lotH);
  ctx.clip();
  speckle(ctx, T.lotSpeckle);
  // Faint painted lane grid on integer coordinates.
  ctx.strokeStyle = T.grid;
  ctx.lineWidth = 0.03;
  ctx.setLineDash([0.22, 0.12]);
  ctx.beginPath();
  for (let gx = 1; gx < L.lotW; gx++) {
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, L.lotH);
  }
  for (let gy = 1; gy < L.lotH; gy++) {
    ctx.moveTo(0, gy);
    ctx.lineTo(L.lotW, gy);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = T.gridCross;
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  for (let gx = 1; gx < L.lotW; gx++) {
    for (let gy = 1; gy < L.lotH; gy++) {
      ctx.moveTo(gx - 0.08, gy);
      ctx.lineTo(gx + 0.08, gy);
      ctx.moveTo(gx, gy - 0.08);
      ctx.lineTo(gx, gy + 0.08);
    }
  }
  ctx.stroke();
  // A few oil stains for character.
  for (let i = 0; i < Math.round(L.lotW * L.lotH * 0.04); i++) {
    const ox = rng.range(0.5, L.lotW - 0.5);
    const oy = rng.range(0.5, L.lotH - 0.5);
    const or = rng.range(0.12, 0.28);
    const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, or);
    g.addColorStop(0, T.oil);
    g.addColorStop(1, T.oilClear);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(ox, oy, or, or * 0.7, rng.next() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  // Lot boundary line.
  ctx.strokeStyle = T.lotEdge;
  ctx.lineWidth = 0.045;
  ctx.strokeRect(0.03, 0.03, L.lotW - 0.06, L.lotH - 0.06);

  // 5. Ring road centre line (follows L.ring, corner radius matches the dispatch path).
  ctx.strokeStyle = T.centreLine;
  ctx.lineWidth = 0.05;
  ctx.setLineDash([0.3, 0.24]);
  ctx.beginPath();
  roundRectPath(ctx, L.ring.x0, L.ring.y0, L.ring.x1 - L.ring.x0, L.ring.y1 - L.ring.y0, 0.6);
  ctx.stroke();
  ctx.setLineDash([]);
  // Edge lines along the outer kerb (not across the bay openings).
  ctx.strokeStyle = T.edgeLine;
  ctx.lineWidth = 0.035;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, w, h);
  if (nb > 0) {
    // Cut out the bay openings (counter-clockwise rect = hole with nonzero rule).
    ctx.moveTo(bays.x0, bays.y1 - 0.3);
    ctx.lineTo(bays.x0, bays.y1 + 0.3);
    ctx.lineTo(bays.x1, bays.y1 + 0.3);
    ctx.lineTo(bays.x1, bays.y1 - 0.3);
    ctx.closePath();
  }
  ctx.clip('evenodd');
  ctx.beginPath();
  roundRectPath(ctx, road.x0 + 0.12, road.y0 + 0.12, road.x1 - road.x0 - 0.24, road.y1 - road.y0 - 0.24, roadR - 0.12);
  ctx.stroke();
  ctx.restore();

  // 6. Bays.
  if (nb > 0) {
    for (let b = 0; b < nb; b++) {
      const bx = L.bayX[b];
      ctx.fillStyle = T.bayBox;
      ctx.fillRect(bx - L.bayW / 2 + 0.06, L.bayTop + 0.02, L.bayW - 0.12, L.bayBottom - L.bayTop - 0.02);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(bays.x0, bays.y0, bays.x1 - bays.x0, bays.y1 - bays.y0);
    ctx.clip();
    speckle(ctx, T.baySpeckle);
    ctx.restore();
    // Separator lines.
    ctx.fillStyle = T.paint;
    for (let i = 0; i <= nb; i++) {
      const lx = bayL + i * L.bayW;
      ctx.fillRect(lx - 0.028, L.bayTop + 0.02, 0.056, L.bayBottom - L.bayTop - 0.1);
    }
    for (let b = 0; b < nb; b++) {
      const bx = L.bayX[b];
      const half = L.bayW / 2;
      const ny = L.bayBottom - 0.52;
      if (T.glow) {
        // Reflective paint catching the lamplight: soft halo under the stop bar and number.
        ctx.fillStyle = withAlpha(T.yellowPaint, 0.14);
        ctx.fillRect(bx - half + 0.04, L.bayTop + 0.0, L.bayW - 0.08, 0.16);
        ctx.fillRect(bx - half + 0.05, L.bayTop, 0.15, 0.36);
        ctx.fillRect(bx + half - 0.2, L.bayTop, 0.15, 0.36);
        const g = ctx.createRadialGradient(bx, ny, 0.2, bx, ny, 0.52);
        g.addColorStop(0, 'rgba(255,226,150,0.24)');
        g.addColorStop(1, 'rgba(255,226,150,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(bx, ny, 0.52, 0, Math.PI * 2);
        ctx.fill();
      }
      // Yellow stop bar with a "T" at the nose position.
      ctx.fillStyle = T.yellowPaint;
      ctx.fillRect(bx - half + 0.1, L.bayTop + 0.05, L.bayW - 0.2, 0.06);
      // Short yellow kerb-side ticks either side of the stop bar.
      ctx.fillRect(bx - half + 0.1, L.bayTop + 0.05, 0.05, 0.26);
      ctx.fillRect(bx + half - 0.15, L.bayTop + 0.05, 0.05, 0.26);
      unitText(ctx, 'BUS', bx, L.bayTop + 0.48, 0.2, T.busText, { weight: 800, spacing: 0.04 });
      // Bay number at the entrance (visible below most parked buses).
      ctx.beginPath();
      ctx.arc(bx, ny, 0.3, 0, Math.PI * 2);
      ctx.lineWidth = 0.04;
      ctx.strokeStyle = T.bayRing;
      ctx.stroke();
      unitText(ctx, String(b + 1), bx, ny, 0.36, T.bayNum, { weight: 800 });
    }
  }

  // 7. Departure lane markings.
  if (nb > 0) {
    // Give-way dashes across the bay exits.
    ctx.fillStyle = T.paint;
    for (let gx = bays.x0 + 0.05; gx < bays.x1 - 0.05; gx += 0.24) {
      ctx.fillRect(gx, L.laneBottom - 0.075, 0.14, 0.05);
    }
  }
  // Double yellow "no stopping" line along the platform edge.
  ctx.fillStyle = T.yellowPaint;
  ctx.fillRect(x0, L.laneTop + 0.2, w, 0.035);
  ctx.fillRect(x0, L.laneTop + 0.27, w, 0.035);
  // Arrows point toward the nearer side (matches departPath).
  const mid = (L.ring.x0 + L.ring.x1) / 2;
  ctx.fillStyle = T.arrow;
  const ay = L.laneY + 0.12;
  const spacing = 1.8;
  for (let k = 0; ; k++) {
    const d = 0.95 + k * spacing;
    if (mid - d < x0 - 1 && mid + d > X1 + 1) break;
    laneArrow(ctx, mid - d, ay, -1, 0.7);
    laneArrow(ctx, mid + d, ay, 1, 0.7);
  }
  // Centre divider dot where the flows split.
  ctx.beginPath();
  ctx.arc(mid, ay, 0.06, 0, Math.PI * 2);
  ctx.fill();

  // 8. Platform (raised paving) with its drop shadow onto the lane.
  {
    const g = ctx.createLinearGradient(0, plat.y1, 0, plat.y1 + 0.18);
    g.addColorStop(0, T.platShadow);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x0, plat.y1, w, 0.18);
    ctx.fillStyle = T.paving;
    ctx.fillRect(x0, plat.y0, w, plat.y1 - plat.y0);
    // Paving slabs with gentle tone variation.
    const tile = 0.5;
    const top = plat.y0 + 0.12;
    const bot = plat.y1 - 0.26;
    const rows = Math.ceil((bot - top) / tile);
    const startX = Math.floor((x0 - L.minX) / tile) * tile + L.minX - tile;
    for (let r = 0; r < rows; r++) {
      const yy = top + r * tile;
      const hh = Math.min(tile, bot - yy);
      const shift = r % 2 ? tile / 2 : 0;
      for (let xx = startX + shift; xx < X1; xx += tile) {
        const v = rng.next();
        ctx.fillStyle = v < 0.33 ? T.slabs[0] : v < 0.66 ? T.slabs[1] : T.slabs[2];
        ctx.fillRect(xx + 0.012, yy + 0.012, tile - 0.024, hh - 0.024);
      }
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, plat.y0, w, plat.y1 - plat.y0);
    ctx.clip();
    speckle(ctx, T.pavingSpeckle);
    ctx.restore();
    // Tactile warning strip along the platform edge.
    const ty0 = plat.y1 - 0.25;
    const ty1 = plat.y1 - 0.085;
    ctx.fillStyle = T.tactile;
    ctx.fillRect(x0, ty0, w, ty1 - ty0);
    const dot = 0.062;
    for (let yy = ty0 + dot / 2 + 0.01; yy < ty1 - 0.01; yy += dot) {
      const off = Math.round((yy - ty0) / dot) % 2 ? dot / 2 : 0;
      for (let xx = x0 + off; xx < X1; xx += dot) {
        ctx.beginPath();
        ctx.arc(xx + 0.006, yy + 0.008, 0.017, 0, Math.PI * 2);
        ctx.fillStyle = T.tactileDotShadow;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(xx, yy, 0.016, 0, Math.PI * 2);
        ctx.fillStyle = T.tactileDot;
        ctx.fill();
      }
    }
    // Edge stones.
    ctx.fillStyle = T.edgeStone;
    ctx.fillRect(x0, ty1, w, plat.y1 - ty1);
    ctx.fillStyle = T.edgeShadow;
    ctx.fillRect(x0, plat.y1 - 0.018, w, 0.018);
    ctx.fillStyle = T.edgeJoint;
    for (let xx = Math.floor(x0); xx < X1; xx += 0.6) ctx.fillRect(xx, ty1, 0.012, plat.y1 - ty1);
    // Back edge: low wall with a hedge behind it.
    ctx.fillStyle = T.wall;
    ctx.fillRect(x0, plat.y0, w, 0.09);
    ctx.fillStyle = T.wallTop;
    ctx.fillRect(x0, plat.y0, w, 0.02);
    ctx.fillStyle = T.wallShadow;
    ctx.fillRect(x0, plat.y0 + 0.09, w, 0.04);
    if (T.id === 'seaside') {
      // Promenade railing on the sea wall: posts with a rounded top rail.
      ctx.fillStyle = 'rgba(30,60,70,0.25)';
      ctx.fillRect(x0, plat.y0 + 0.075, w, 0.03);
      ctx.fillStyle = '#2f7486';
      for (let xx = Math.floor(x0 / 0.5) * 0.5; xx < X1; xx += 0.5) ctx.fillRect(xx - 0.03, plat.y0 + 0.005, 0.06, 0.07);
      ctx.fillStyle = '#e9f4f6';
      ctx.fillRect(x0, plat.y0 + 0.028, w, 0.024);
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fillRect(x0, plat.y0 + 0.03, w, 0.008);
    }

    if (T.id === 'winter') {
      // Gritted paving, and snow shovelled against the back wall.
      ctx.beginPath();
      const nGrit = Math.round(w * (plat.y1 - plat.y0) * 2.5);
      for (let i = 0; i < nGrit; i++) addCircle(ctx, x0 + deco.next() * w, plat.y0 + 0.4 + deco.next() * (ty0 - plat.y0 - 0.45), deco.range(0.008, 0.014));
      ctx.fillStyle = 'rgba(122,104,88,0.4)';
      ctx.fill();
      const blobs: number[] = [];
      for (let xx = x0 - 0.2; xx < X1 + 0.2; xx += 0.15) blobs.push(xx, plat.y0 + 0.1 + deco.range(0, 0.07), deco.range(0.09, 0.16));
      ctx.save();
      ctx.translate(0.015, 0.04);
      ctx.beginPath();
      for (let i = 0; i < blobs.length; i += 3) addCircle(ctx, blobs[i], blobs[i + 1], blobs[i + 2]);
      ctx.rect(x0, plat.y0, w, 0.1);
      ctx.fillStyle = 'rgba(110,130,165,0.28)';
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
      for (let i = 0; i < blobs.length; i += 3) addCircle(ctx, blobs[i], blobs[i + 1], blobs[i + 2]);
      ctx.rect(x0, plat.y0, w, 0.1);
      ctx.fillStyle = '#e9eff5';
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < blobs.length; i += 3) addCircle(ctx, blobs[i] - 0.02, blobs[i + 1] - 0.03, blobs[i + 2] * 0.7);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    } else if (T.id === 'blossom') {
      // A light sprinkle of petals on the paving, thicker against the back wall.
      const spots: number[] = [];
      const nWall = Math.round(w * 3);
      for (let i = 0; i < nWall; i++) spots.push(x0 + deco.next() * w, plat.y0 + 0.16 + Math.pow(deco.next(), 1.8) * 0.3);
      const nLoose = Math.round(w * (plat.y1 - plat.y0) * 0.6);
      for (let i = 0; i < nLoose; i++) spots.push(x0 + deco.next() * w, plat.y0 + 0.2 + deco.next() * (ty0 - plat.y0 - 0.25));
      petals(ctx, spots, deco);
    } else if (T.id === 'autumn') {
      // A few leaves blown against the back wall and onto the edge stones.
      ctx.lineWidth = 0.008;
      ctx.strokeStyle = 'rgba(90,40,10,0.45)';
      const nBack = Math.round(w * 2.2);
      for (let i = 0; i < nBack; i++) {
        const lx = x0 + deco.next() * w;
        const ly = plat.y0 + 0.17 + Math.pow(deco.next(), 1.8) * 0.3;
        leaf(ctx, lx, ly, deco.range(0.04, 0.065), deco.next() * Math.PI * 2, deco.pick(LEAF_COLS));
      }
      const nEdge = Math.round(w * 0.35);
      for (let i = 0; i < nEdge; i++) {
        const lx = x0 + deco.next() * w;
        leaf(ctx, lx, ty1 + 0.042, deco.range(0.03, 0.04), deco.range(-0.4, 0.4), deco.pick(LEAF_COLS));
      }
    }
  }

  // Hedge just behind the platform (a row of beach huts at the seaside; downtown the hedge
  // sits in a long stone planter).
  if (T.id === 'seaside') {
    const hw = 0.56;
    const gap = 0.14;
    const n0 = Math.floor((x0 - L.minX) / (hw + gap)) - 1;
    for (let i = n0; L.minX + i * (hw + gap) < X1 + hw; i++) {
      const hx = L.minX + 0.35 + i * (hw + gap);
      beachHut(ctx, hx, plat.y0 - 0.5, hw, 0.62, HUT_COLS[((i % HUT_COLS.length) + HUT_COLS.length) % HUT_COLS.length]);
    }
  } else {
    const hy = plat.y0 - 0.22;
    if (T.id === 'city') {
      ctx.fillStyle = 'rgba(20,22,28,0.25)';
      ctx.fillRect(x0, hy - 0.26, w, 0.5);
      ctx.fillStyle = '#9a9fa6';
      ctx.fillRect(x0, hy - 0.3, w, 0.5);
      ctx.fillStyle = '#c9ccd0';
      ctx.fillRect(x0, hy - 0.27, w, 0.44);
      ctx.fillStyle = '#6e5038';
      ctx.fillRect(x0, hy - 0.21, w, 0.32);
    }
    ctx.fillStyle = T.hedgeShadow;
    ctx.fillRect(x0, hy - 0.12, w, 0.34);
    for (let xx = x0 - 0.2; xx < X1 + 0.2; xx += 0.26) {
      const rr = 0.2 + rng.next() * 0.05;
      ctx.beginPath();
      ctx.arc(xx, hy + rng.next() * 0.03, rr, 0, Math.PI * 2);
      ctx.fillStyle = T.hedgeDark;
      ctx.fill();
    }
    for (let xx = x0 - 0.2; xx < X1 + 0.2; xx += 0.26) {
      ctx.beginPath();
      ctx.arc(xx - 0.04, hy - 0.06 + rng.next() * 0.03, 0.12, 0, Math.PI * 2);
      ctx.fillStyle = T.hedgeLight;
      ctx.fill();
    }
    if (T.id === 'autumn') {
      // Copper beech: scattered brighter leaf clusters.
      ctx.beginPath();
      for (let xx = x0 - 0.1; xx < X1 + 0.2; xx += 0.13) addCircle(ctx, xx + deco.range(-0.04, 0.04), hy + deco.range(-0.14, 0.08), deco.range(0.035, 0.06));
      ctx.fillStyle = 'rgba(240,168,70,0.55)';
      ctx.fill();
    } else if (T.id === 'winter') {
      // A soft, uneven snow cap with the hedge showing along its lower edge.
      const caps: number[] = [];
      for (let xx = x0 - 0.3; xx < X1 + 0.3; xx += 0.14) caps.push(xx, hy - 0.11 + deco.range(-0.03, 0.05), deco.range(0.11, 0.17));
      const blobs = (dx: number, dy: number, k: number, col: string) => {
        ctx.beginPath();
        for (let i = 0; i < caps.length; i += 3) addCircle(ctx, caps[i] + dx, caps[i + 1] + dy, caps[i + 2] * k);
        ctx.fillStyle = col;
        ctx.fill();
      };
      blobs(0.02, 0.05, 1, 'rgba(40,70,80,0.35)');
      blobs(0, 0, 1, '#e3ebf3');
      blobs(-0.025, -0.035, 0.66, '#fbfdff');
    } else if (T.id === 'blossom') {
      // Flowering hedge: clusters of pink and white blooms.
      for (const col of ['#ff9cc6', '#ffffff', '#ffc9de']) {
        ctx.beginPath();
        for (let xx = x0 - 0.1; xx < X1 + 0.2; xx += 0.2) addCircle(ctx, xx + deco.range(-0.06, 0.06), hy + deco.range(-0.15, 0.08), deco.range(0.025, 0.045));
        ctx.fillStyle = col;
        ctx.fill();
      }
    }
  }

  // 9. Decorations in free space (never over platform, lane, bays, road or lot).
  const forbid: Rect[] = [
    { x0: plat.x0, y0: plat.y0 - (T.id === 'seaside' ? 0.98 : 0.45), x1: plat.x1, y1: plat.y1 },
    lane,
    road,
  ];
  if (nb > 0) forbid.push({ x0: bays.x0, y0: bays.y0, x1: bays.x1, y1: bays.y1 });
  const seaRect: Rect = { x0: x0 - 1, y0: shoreY - 0.3, x1: X1 + 1, y1: Y1 + 1 };
  if (hasSea) forbid.push(seaRect);
  if (T.id === 'city') {
    // Neighbouring blocks fill the margins beyond a pavement strip (only where there is room).
    const zones: { z: Rect; face: 'down' | 'up' | 'left' | 'right' }[] = [];
    const topY = plat.y0 - 1.45;
    const botY = road.y1 + 1.3;
    if (topY - y0 > 0.4) zones.push({ z: { x0: x0 - 0.5, y0: y0 - 0.5, x1: X1 + 0.5, y1: topY }, face: 'down' });
    if (Y1 - botY > 0.4) zones.push({ z: { x0: x0 - 0.5, y0: botY, x1: X1 + 0.5, y1: Y1 + 0.5 }, face: 'up' });
    const leftX = road.x0 - 1.3;
    const rightX = road.x1 + 1.3;
    if (leftX - x0 > 0.6) zones.push({ z: { x0: x0 - 0.5, y0: topY + 0.25, x1: leftX, y1: botY - 0.25 }, face: 'right' });
    if (X1 - rightX > 0.6) zones.push({ z: { x0: rightX, y0: topY + 0.25, x1: X1 + 0.5, y1: botY - 0.25 }, face: 'left' });
    for (const { z, face } of zones) {
      cityBlocks(ctx, z, face, deco);
      forbid.push(z);
    }
  }
  const pad = 0.14;
  const forbidPad = forbid.map((q) => ({ x0: q.x0 - pad, y0: q.y0 - pad, x1: q.x1 + pad, y1: q.y1 + pad }));

  // Side areas beside the bays: benches, a lamp, a bin, shrubs.
  const sideAreas: Rect[] = [];
  if (nb > 0) {
    sideAreas.push({ x0: x0, y0: L.bayTop, x1: bays.x0 - 0.15, y1: road.y0 - 0.15 });
    sideAreas.push({ x0: bays.x1 + 0.15, y0: L.bayTop, x1: X1, y1: road.y0 - 0.15 });
  }
  const props: Rect[] = [];
  const propOps: PropOp[] = [];
  /** Lamps that cast a light pool at night: x, y, radius, strength, vertical squash. */
  const pools: number[] = [];
  for (const a of sideAreas) {
    const aw = a.x1 - a.x0;
    const ah = a.y1 - a.y0;
    if (aw < 0.5 || ah < 1) continue;
    const nearX = a.x0 < bays.x0 ? a.x1 - 0.32 : a.x0 + 0.32;
    // Bench facing the bays.
    const benchR: Rect = { x0: nearX - 0.18, y0: a.y0 + 1.05, x1: nearX + 0.18, y1: a.y0 + 1.9 };
    if (rectClear(benchR, forbidPad)) {
      propOps.push({ kind: 'bench', x: nearX, y: (benchR.y0 + benchR.y1) / 2, vertical: true });
      props.push(benchR);
    }
    const lampY = a.y0 + 0.62;
    if (circleClear(nearX, lampY, 0.2, forbidPad)) {
      propOps.push({ kind: 'lamp', x: nearX, y: lampY });
      props.push({ x0: nearX - 0.15, y0: lampY - 0.15, x1: nearX + 0.15, y1: lampY + 0.15 });
      pools.push(nearX, lampY, 1.45, 0.42, 1);
    }
    const binY = a.y0 + 2.25;
    if (circleClear(nearX, binY, 0.16, forbidPad)) {
      propOps.push({ kind: 'bin', x: nearX, y: binY });
      props.push({ x0: nearX - 0.15, y0: binY - 0.15, x1: nearX + 0.15, y1: binY + 0.15 });
    }
  }
  // Benches on the grass behind the platform hedge.
  for (let bx = L.minX + 1.4; bx < L.maxX - 0.8; bx += 3.6) {
    const by = plat.y0 - 0.9;
    const r: Rect = { x0: bx - 0.42, y0: by - 0.16, x1: bx + 0.42, y1: by + 0.2 };
    if (r.y0 > y0 && rectClear(r, forbidPad)) {
      propOps.push({ kind: 'bench', x: bx, y: by, vertical: false });
      props.push(r);
    }
  }
  if (T.id === 'night') {
    // Extra street lamps: along the back of the platform and around the outside of the ring road.
    const cx = (L.minX + L.maxX) / 2;
    for (let k = 0; ; k++) {
      const d = (k + 0.5) * 3.4;
      if (cx - d < x0 - 1 && cx + d > X1 + 1) break;
      for (const lx of [cx - d, cx + d]) {
        if (lx < x0 - 0.5 || lx > X1 + 0.5) continue;
        propOps.push({ kind: 'lamp', x: lx, y: plat.y0 + 0.045 });
        pools.push(lx, plat.y0 + 0.75, 2.0, 0.36, 0.6);
      }
    }
    const off = 0.42;
    const cand: { x: number; y: number }[] = [];
    for (let k = 0; ; k++) {
      const d = (k + 0.5) * 3.2;
      if (cx - d < road.x0 + 0.6) break;
      cand.push({ x: cx - d, y: road.y1 + off }, { x: cx + d, y: road.y1 + off });
    }
    const cyMid = (road.y0 + road.y1) / 2 + 0.6;
    for (let k = 0; ; k++) {
      const d = (k + 0.5) * 3.2;
      if (cyMid - d < road.y0 + 0.9 && cyMid + d > road.y1 - 0.6) break;
      for (const yy of [cyMid - d, cyMid + d]) {
        if (yy < road.y0 + 0.9 || yy > road.y1 - 0.6) continue;
        cand.push({ x: road.x0 - off, y: yy }, { x: road.x1 + off, y: yy });
      }
    }
    for (const c of cand) {
      if (c.x < x0 + 0.15 || c.x > X1 - 0.15 || c.y < y0 + 0.15 || c.y > Y1 - 0.15) continue;
      if (!circleClear(c.x, c.y, 0.18, forbidPad) || !circleClear(c.x, c.y, 0.3, props)) continue;
      propOps.push({ kind: 'lamp', x: c.x, y: c.y });
      props.push({ x0: c.x - 0.15, y0: c.y - 0.15, x1: c.x + 0.15, y1: c.y + 0.15 });
      pools.push(c.x, c.y, 1.45, 0.42, 1);
    }
  }
  if (T.id === 'city') {
    // Bike racks on the pavement strips beside the blocks.
    for (let bx = L.minX + 0.9; bx < X1 - 0.6; bx += 2.7) {
      for (const [cx, cy, n] of [
        [bx, road.y1 + 0.66, 5],
        [bx + 1.35, plat.y0 - 0.92, 4],
      ] as const) {
        const r: Rect = { x0: cx - n * 0.11 - 0.06, y0: cy - 0.36, x1: cx + n * 0.11 + 0.06, y1: cy + 0.38 };
        if (r.x0 < x0 || r.x1 > X1 || !rectClear(r, forbidPad) || !rectClear(r, props)) continue;
        propOps.push({ kind: 'bikes', x: cx, y: cy, n });
        props.push(r);
      }
    }
  }
  const blocked = [...forbidPad, ...props.map((q) => ({ x0: q.x0 - 0.1, y0: q.y0 - 0.1, x1: q.x1 + 0.1, y1: q.y1 + 0.1 }))];
  /** Downtown: street trees planted at regular spacing along the pavement strips. */
  const streetTrees: Tree[] = [];
  if (T.id === 'city') {
    for (let bx = L.minX + 0.2; bx < X1; bx += 1.35) {
      for (const cy of [road.y1 + 0.68, plat.y0 - 0.95]) {
        const r = 0.46;
        if (bx - r < x0 || bx + r > X1 || cy + r > Y1 || cy - r < y0) continue;
        if (!circleClear(bx, cy, 0.3, forbidPad) || !circleClear(bx, cy, 0.42, props)) continue;
        if (streetTrees.some((t) => Math.hypot(t.x - bx, t.y - cy) < 1.2)) continue;
        streetTrees.push({ x: bx, y: cy, r, kind: 'round', seed: hashSeed(`st:${bx.toFixed(2)}:${cy.toFixed(2)}`) });
        blocked.push({ x0: bx - 0.45, y0: cy - 0.45, x1: bx + 0.45, y1: cy + 0.45 });
      }
    }
  }

  // Trees (rejection sampled), then shrubs to fill gaps.
  const trees: Tree[] = [];
  if (T.id === 'blossom') {
    // Cherry avenues: a staggered row on the lawn behind the platform and below the ring road.
    const rows = [plat.y0 - 1.75, road.y1 + 1.15];
    rows.forEach((ry, k) => {
      for (let ax = L.minX + 0.6 + k * 0.9; ax < X1 + 0.6; ax += 1.8) {
        const r = 0.62 + ((Math.floor(ax * 7) % 3) * 0.06);
        const ty = ry + ((Math.round(ax / 1.8) % 2) * 2 - 1) * 0.18 * (k === 0 ? -1 : 1);
        if (ty - r * 0.4 < y0 - 0.2 || ty + r * 0.4 > Y1 + 0.2 || ax < x0 - 0.3) continue;
        if (!circleClear(ax + TREE_SHADOW.dx * r * 0.8, ty + TREE_SHADOW.dy * r * 0.8, r * 1.15, blocked)) continue;
        trees.push({ x: ax, y: ty, r, kind: 'blossom', seed: hashSeed(`cherry:${ax.toFixed(2)}:${ty.toFixed(2)}`) });
      }
    });
  }
  const attempts = Math.ceil(w * h * 3);
  for (let i = 0; i < attempts; i++) {
    const r = rng.range(0.42, 0.78);
    const tx = rng.range(x0 - r * 0.4, X1 + r * 0.4);
    const ty = rng.range(y0 - r * 0.4, Y1 + r * 0.4);
    // The cast shadow must stay off the play area too.
    const sx2 = tx + TREE_SHADOW.dx * r * 0.8;
    const sy2 = ty + TREE_SHADOW.dy * r * 0.8;
    if (!circleClear(sx2, sy2, r * 1.25, blocked)) continue;
    let ok = true;
    for (const t of trees) {
      if (Math.hypot(t.x - tx, t.y - ty) < (t.r + r) * 0.92) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const k = rng.next();
    trees.push({ x: tx, y: ty, r, kind: k < 0.2 ? 'pine' : k < 0.33 ? 'blossom' : 'round', seed: rng.u32() });
    if (trees.length > w * h * 0.08) break;
  }
  const shrubs: { x: number; y: number; r: number; seed: number; fl: boolean }[] = [];
  for (let i = 0; i < attempts; i++) {
    const r = rng.range(0.16, 0.3);
    const tx = rng.range(x0, X1);
    const ty = rng.range(y0, Y1);
    if (!circleClear(tx + r * 0.2, ty + r * 0.25, r * 1.35, blocked)) continue;
    let ok = true;
    for (const t of trees) if (Math.hypot(t.x - tx, t.y - ty) < t.r + r * 0.6) ok = false;
    for (const s of shrubs) if (Math.hypot(s.x - tx, s.y - ty) < (s.r + r) * 1.1) ok = false;
    if (!ok) continue;
    shrubs.push({ x: tx, y: ty, r, seed: rng.u32(), fl: rng.chance(0.45) });
    if (shrubs.length > w * h * 0.06) break;
  }

  if (T.id === 'autumn') {
    // Fallen leaves on the grass (thicker under the trees), never on asphalt or the platform.
    const keepOff: Rect[] = [...paved.map((q) => ({ x0: q.x0 - 0.04, y0: q.y0 - 0.04, x1: q.x1 + 0.04, y1: q.y1 + 0.04 })), { x0: plat.x0, y0: plat.y0 - 0.48, x1: plat.x1, y1: plat.y1 }];
    const spots: number[] = [];
    const nLoose = Math.round(w * h * 0.6);
    for (let i = 0; i < nLoose; i++) spots.push(x0 + deco.next() * w, y0 + deco.next() * h);
    for (const t of trees) {
      if (t.kind === 'pine') continue;
      const n = 10 + Math.floor(deco.next() * 8);
      for (let i = 0; i < n; i++) {
        const a = deco.next() * Math.PI * 2;
        const d = t.r * (0.75 + deco.next() * 0.75);
        spots.push(t.x + TREE_SHADOW.dx * t.r + Math.cos(a) * d, t.y + TREE_SHADOW.dy * t.r + Math.sin(a) * d);
      }
    }
    ctx.lineWidth = 0.008;
    ctx.strokeStyle = 'rgba(90,40,10,0.45)';
    for (let i = 0; i < spots.length; i += 2) {
      const lx = spots[i];
      const ly = spots[i + 1];
      const s = deco.range(0.045, 0.075);
      const a = deco.next() * Math.PI * 2;
      const col = deco.pick(LEAF_COLS);
      if (keepOff.some((q) => inRect(lx, ly, q, -s))) continue;
      leaf(ctx, lx, ly, s, a, col);
    }
  }
  if (T.id === 'blossom') {
    // Petals on the lawns, drifted thickly under the cherry trees, never on the asphalt.
    const keepOff: Rect[] = [...paved.map((q) => ({ x0: q.x0 - 0.04, y0: q.y0 - 0.04, x1: q.x1 + 0.04, y1: q.y1 + 0.04 })), { x0: plat.x0, y0: plat.y0 - 0.45, x1: plat.x1, y1: plat.y1 }];
    const spots: number[] = [];
    const nLoose = Math.round(w * h * 1.1);
    for (let i = 0; i < nLoose; i++) spots.push(x0 + deco.next() * w, y0 + deco.next() * h);
    for (const t of trees) {
      if (!isBlossomTree(t, T)) continue;
      const n = 45 + Math.floor(deco.next() * 25);
      for (let i = 0; i < n; i++) {
        const a = deco.next() * Math.PI * 2;
        const d = t.r * (0.5 + Math.pow(deco.next(), 1.4) * 1.1);
        spots.push(t.x + TREE_SHADOW.dx * t.r + Math.cos(a) * d, t.y + TREE_SHADOW.dy * t.r + Math.sin(a) * d);
      }
    }
    const kept: number[] = [];
    for (let i = 0; i < spots.length; i += 2) if (!keepOff.some((q) => inRect(spots[i], spots[i + 1], q, -0.04))) kept.push(spots[i], spots[i + 1]);
    petals(ctx, kept, deco);
  }
  if (T.id === 'night') {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < pools.length; i += 5) lightPool(ctx, pools[i], pools[i + 1], pools[i + 2], pools[i + 3], pools[i + 4]);
    ctx.restore();
  }

  for (const p of propOps) {
    if (p.kind === 'bench') drawBench(ctx, p.x, p.y, p.vertical, T);
    else if (p.kind === 'lamp') drawLamp(ctx, p.x, p.y, T);
    else if (p.kind === 'bikes') bikeRack(ctx, p.x, p.y, p.n, deco);
    else drawBin(ctx, p.x, p.y, T);
  }
  trees.sort((a, b) => a.y - b.y);
  if (T.id === 'seaside') {
    // Dune grass for shrubs; palms, parasols with towels and more dune grass for trees.
    for (const s of shrubs) duneGrass(ctx, s.x, s.y, s.r * 1.25, s.seed);
    for (const t of trees) if (t.kind === 'pine') palm(ctx, t.x, t.y, t.r, t.seed, true);
    for (const t of trees) {
      if (t.kind === 'pine') palm(ctx, t.x, t.y, t.r, t.seed, false);
      else if (t.seed % 3 !== 1) parasol(ctx, t.x, t.y, t.r * 0.62, t.seed);
      else duneGrass(ctx, t.x, t.y, t.r * 0.75, t.seed);
    }
    // Gulls: a few standing about on the beach, a couple gliding over the margins.
    const avoid = [...blocked, ...trees.map((t) => ({ x0: t.x - t.r, y0: t.y - t.r, x1: t.x + t.r, y1: t.y + t.r }))];
    const want = Math.max(3, Math.round(w * h * 0.012));
    let placed = 0;
    for (let i = 0; i < want * 8 && placed < want; i++) {
      const gx = x0 + 0.3 + deco.next() * (w - 0.6);
      const gy = y0 + 0.3 + deco.next() * (h - 0.6);
      const a = deco.range(-Math.PI, Math.PI);
      const onShore = hasSea && gy > shoreY - 0.7 && gy < shoreY - 0.15;
      if (!onShore && !circleClear(gx, gy, 0.2, avoid)) continue;
      if (onShore && !circleClear(gx, gy, 0.2, forbidPad.filter((_, k) => forbid[k] !== seaRect))) continue;
      gull(ctx, gx, gy, a, false);
      placed++;
    }
    const fly = forbidPad.filter((_, k) => forbid[k] !== seaRect);
    for (let i = 0, f = 0; i < 30 && f < 3; i++) {
      const gx = x0 + 0.5 + deco.next() * (w - 1);
      const gy = y0 + 0.5 + deco.next() * (h - 1);
      if (!circleClear(gx, gy, 0.4, fly) || !circleClear(gx + 0.45, gy + 0.6, 0.35, fly)) continue;
      gull(ctx, gx, gy, deco.range(-0.8, 0.8), true);
      f++;
    }
  } else if (T.id === 'city') {
    // Square stone planters for shrubs; street trees stand in cast-iron grates.
    for (const s of shrubs) squarePlanter(ctx, s.x, s.y, s.r * 2.2, s.seed, T);
    const street = [...streetTrees, ...trees.map((t) => ({ ...t, r: t.r * 0.8, kind: 'round' as TreeKind }))].sort((a, b) => a.y - b.y);
    for (const t of street) treeGrate(ctx, t.x, t.y, Math.min(0.8, t.r * 1.5));
    for (const t of street) treeShadow(ctx, t, T);
    for (const t of street) raisedTree(ctx, t, T);
  } else {
    for (const s of shrubs) drawShrub(ctx, s.x, s.y, s.r, s.seed, s.fl, T);
    const shown = T.id === 'blossom' ? trees.map((t) => (isBlossomTree(t, T) ? { ...t, kind: 'blossom' as TreeKind } : t)) : trees;
    for (const t of shown) treeShadow(ctx, t, T);
    for (const t of shown) raisedTree(ctx, t, T);
  }

  if (T.id === 'night') {
    // A few fireflies drifting over the lawns.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const n = Math.round(w * h * 0.025);
    for (let i = 0; i < n; i++) {
      const fx = x0 + deco.next() * w;
      const fy = y0 + deco.next() * h;
      if (!circleClear(fx, fy, 0.15, forbidPad)) continue;
      const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, 0.12);
      g.addColorStop(0, 'rgba(225,255,150,0.55)');
      g.addColorStop(0.3, 'rgba(200,255,120,0.18)');
      g.addColorStop(1, 'rgba(200,255,120,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(fx, fy, 0.12, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 10. Obstacles in the lot.
  obstacles.forEach((o, i) => drawObstacle(ctx, o, 1000 + i * 17, T));

  return { canvas, x0, y0, w, h };
}

export type BayState = 'locked' | 'open';

interface OverlayLook {
  cover: string;
  hatch: string;
  border: string;
  highlight: string;
}

const OVERLAY: Record<ThemeId, OverlayLook> = {
  park: { cover: 'rgba(18,22,32,0.62)', hatch: 'rgba(255,255,255,0.07)', border: 'rgba(255,255,255,0.4)', highlight: '#ffd400' },
  autumn: { cover: 'rgba(36,22,12,0.6)', hatch: 'rgba(255,214,160,0.08)', border: 'rgba(255,228,186,0.45)', highlight: '#ffb21f' },
  winter: { cover: 'rgba(26,42,66,0.58)', hatch: 'rgba(220,238,255,0.1)', border: 'rgba(228,243,255,0.6)', highlight: '#5fd3ff' },
  night: { cover: 'rgba(4,7,16,0.66)', hatch: 'rgba(170,190,255,0.06)', border: 'rgba(255,214,130,0.42)', highlight: '#ffd84a' },
  seaside: { cover: 'rgba(12,38,56,0.6)', hatch: 'rgba(200,240,255,0.08)', border: 'rgba(220,245,255,0.55)', highlight: '#ffd400' },
  city: { cover: 'rgba(16,18,24,0.64)', hatch: 'rgba(255,255,255,0.07)', border: 'rgba(255,255,255,0.42)', highlight: '#ffd400' },
  blossom: { cover: 'rgba(40,16,32,0.58)', hatch: 'rgba(255,210,230,0.09)', border: 'rgba(255,220,236,0.55)', highlight: '#ff8fc4' },
};

function drawPadlock(ctx: Ctx, cx: number, cy: number, s: number, theme: ThemeId, time: number): void {
  if (theme === 'night') {
    // Soft amber glow behind the lock, breathing slowly.
    const a = 0.3 + 0.08 * Math.sin(time * 2.4);
    const g = ctx.createRadialGradient(cx, cy + s * 0.15, s * 0.1, cx, cy + s * 0.15, s * 0.9);
    g.addColorStop(0, `rgba(255,200,80,${a})`);
    g.addColorStop(1, 'rgba(255,200,80,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy + s * 0.15, s * 0.9, 0, Math.PI * 2);
    ctx.fill();
  }
  // Shadow.
  ctx.beginPath();
  roundRectPath(ctx, cx - s * 0.36 + s * 0.06, cy - s * 0.08 + s * 0.08, s * 0.72, s * 0.56, s * 0.12);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fill();
  // Shackle.
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.22, cy - 0.0);
  ctx.lineTo(cx - s * 0.22, cy - s * 0.2);
  ctx.arc(cx, cy - s * 0.2, s * 0.22, Math.PI, 0);
  ctx.lineTo(cx + s * 0.22, cy);
  ctx.lineWidth = s * 0.14;
  ctx.strokeStyle = '#59606b';
  ctx.stroke();
  ctx.lineWidth = s * 0.08;
  ctx.strokeStyle = '#d7dde5';
  ctx.stroke();
  // Body.
  ctx.beginPath();
  roundRectPath(ctx, cx - s * 0.36, cy - s * 0.08, s * 0.72, s * 0.56, s * 0.12);
  ctx.fillStyle = '#8a5a00';
  ctx.fill();
  ctx.beginPath();
  roundRectPath(ctx, cx - s * 0.33, cy - s * 0.05, s * 0.66, s * 0.5, s * 0.1);
  const g = ctx.createLinearGradient(0, cy - s * 0.05, 0, cy + s * 0.45);
  g.addColorStop(0, theme === 'night' ? '#fff0a8' : '#ffe27a');
  g.addColorStop(1, theme === 'night' ? '#ffb21a' : '#f0a400');
  ctx.fillStyle = g;
  ctx.fill();
  // Keyhole.
  ctx.fillStyle = '#5c3b00';
  ctx.beginPath();
  ctx.arc(cx, cy + s * 0.14, s * 0.07, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.04, cy + s * 0.16);
  ctx.lineTo(cx + s * 0.04, cy + s * 0.16);
  ctx.lineTo(cx + s * 0.055, cy + s * 0.32);
  ctx.lineTo(cx - s * 0.055, cy + s * 0.32);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillRect(cx - s * 0.27, cy - s * 0.01, s * 0.08, s * 0.36);
  if (theme === 'winter') {
    // Snow settled on the shackle and the top of the body.
    ctx.beginPath();
    ctx.arc(cx - s * 0.02, cy - s * 0.4, s * 0.09, 0, Math.PI * 2);
    ctx.fillStyle = '#f4f8fb';
    ctx.fill();
    ctx.beginPath();
    roundRectPath(ctx, cx - s * 0.37, cy - s * 0.12, s * 0.74, s * 0.11, s * 0.055);
    addCircle(ctx, cx - s * 0.16, cy - s * 0.1, s * 0.07);
    addCircle(ctx, cx + s * 0.12, cy - s * 0.095, s * 0.06);
    ctx.fill();
  }
}

/** Dynamic per-bay overlay drawn every frame in world space (lot units). */
export function drawBayOverlay(ctx: CanvasRenderingContext2D, L: WorldLayout, bay: number, state: BayState, highlight: number, time: number, theme: ThemeId = 'park'): void {
  const bx = L.bayX[bay];
  if (bx === undefined) return;
  const O = OVERLAY[theme] ?? OVERLAY.park;
  const x = bx - L.bayW / 2 + 0.07;
  const y = L.bayTop + 0.03;
  const w = L.bayW - 0.14;
  const h = L.bayBottom - L.bayTop - 0.1;
  if (state === 'locked') {
    ctx.save();
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, 0.1);
    ctx.fillStyle = O.cover;
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = O.hatch;
    ctx.lineWidth = 0.09;
    ctx.beginPath();
    for (let s = -w; s < h + w; s += 0.3) {
      ctx.moveTo(x - 0.1, y + s);
      ctx.lineTo(x + w + 0.1, y + s - w - 0.2);
    }
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, 0.1);
    ctx.setLineDash([0.12, 0.09]);
    ctx.lineWidth = 0.035;
    ctx.strokeStyle = O.border;
    ctx.stroke();
    ctx.setLineDash([]);
    const s = Math.min(0.78, w * 0.75);
    drawPadlock(ctx, bx, (L.bayTop + L.bayBottom) / 2 - s * 0.12, s, theme, time + bay * 0.7);
  }
  if (highlight > 0) {
    const a = Math.min(1, highlight);
    const pulse = 0.65 + 0.35 * Math.sin(time * 6.5);
    ctx.save();
    ctx.lineJoin = 'round';
    for (const [lw, al] of [
      [0.26, 0.12],
      [0.16, 0.25],
    ] as const) {
      ctx.beginPath();
      roundRectPath(ctx, x, y, w, h, 0.1);
      ctx.lineWidth = lw;
      ctx.strokeStyle = withAlpha(O.highlight, al * a * pulse * (theme === 'night' ? 1.35 : 1));
      ctx.stroke();
    }
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, 0.1);
    ctx.lineWidth = 0.07;
    ctx.strokeStyle = withAlpha(shadeColor(O.highlight, 0.2 * pulse), a);
    ctx.stroke();
    ctx.restore();
  }
}
