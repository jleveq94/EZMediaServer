// Built-in fixture library. These are generic profiles that match the
// channel modes most LED fixtures offer. Check your fixture's manual for its
// DMX channel list and pick (or build) the matching profile.

export const KINDS = {
  bar:    { label: 'Pixel Bar / Tube',         icon: '▮', desc: 'Pixel sticks, tubes, battens and pixel tape. Each pixel is mapped separately.' },
  light:  { label: 'Light (Par / Wash / Batten)', icon: '●', desc: 'A normal DMX light that shows one colour – the colour of the video where it sits.' },
  matrix: { label: 'Pixel Matrix / Panel',     icon: '▦', desc: 'A grid of pixels on a pixel controller (DIY pixel wall, LED panel).' },
  screen: { label: 'Video Screen / LED Wall (HDMI)', icon: '🖥', desc: 'An LED wall or projector fed from the Output Window. No DMX – shown in the stage visualizer.' },
};

export const BUILTIN_PROFILES = [
  // pixel products
  { id: 'pix-rgb',  kind: 'bar', name: 'Pixel bar – RGB',  channels: 'RGB',  pixels: 30, note: 'Set the pixel count to match your bars.' },
  { id: 'pix-grb',  kind: 'bar', name: 'Pixel bar – GRB (WS2811/WS2812 style)', channels: 'GRB', pixels: 30 },
  { id: 'pix-rgbw', kind: 'bar', name: 'Pixel bar – RGBW', channels: 'RGBW', pixels: 30 },
  { id: 'pix-grbw', kind: 'bar', name: 'Pixel bar – GRBW (SK6812 style)', channels: 'GRBW', pixels: 30 },
  { id: 'mtx-rgb',  kind: 'matrix', name: 'Pixel matrix – RGB', channels: 'RGB', cols: 32, rows: 16 },
  { id: 'mtx-grb',  kind: 'matrix', name: 'Pixel matrix – GRB', channels: 'GRB', cols: 32, rows: 16 },
  // single-cell lights, named by channel count like most manuals
  { id: 'par-3',  kind: 'light', name: 'LED par – 3 ch (R G B)', channels: 'R G B' },
  { id: 'par-4',  kind: 'light', name: 'LED par – 4 ch (R G B W)', channels: 'R G B W' },
  { id: 'par-4d', kind: 'light', name: 'LED par – 4 ch (Dim R G B)', channels: 'D R G B' },
  { id: 'par-5',  kind: 'light', name: 'LED par – 5 ch (Dim R G B Strobe)', channels: 'D R G B 0' },
  { id: 'par-5w', kind: 'light', name: 'LED par – 5 ch (Dim R G B W)', channels: 'D R G B W' },
  { id: 'par-6',  kind: 'light', name: 'LED par – 6 ch (Dim R G B W Strobe)', channels: 'D R G B W 0' },
  { id: 'par-6a', kind: 'light', name: 'LED par – 6 ch (R G B W A UV)', channels: 'R G B W A UV' },
  { id: 'par-7',  kind: 'light', name: 'LED par – 7 ch (Dim R G B W Strobe Macro)', channels: 'D R G B W 0 0' },
  { id: 'par-8',  kind: 'light', name: 'LED par – 8 ch (Dim R G B W A UV Strobe)', channels: 'D R G B W A UV 0' },
  { id: 'par-10', kind: 'light', name: 'LED par – 10 ch (Dim R G B W A UV Strobe Macro Speed)', channels: 'D R G B W A UV 0 0 0' },
  { id: 'dim-1',  kind: 'light', name: 'Dimmer / white light – 1 ch', channels: 'I' },
  { id: 'cmy-3',  kind: 'light', name: 'CMY colour mixing – 3 ch (C M Y)', channels: 'C M Y' },
  // video
  { id: 'screen', kind: 'screen', name: 'LED wall / projector screen', channels: '' },
];

// Where fixtures are hung, as positions in the stage picture (0..1) and depth in metres.
export const POSITIONS = {
  backwall: { label: 'Across the back wall',  y: 0.5,  z: 0.3 },
  truss:    { label: 'Overhead truss',        y: 0.08, z: 2.5 },
  floor:    { label: 'On the stage floor',    y: 0.92, z: 1.0 },
  sides:    { label: 'Down the sides',        y: 0.5,  z: 1.5 },
};
