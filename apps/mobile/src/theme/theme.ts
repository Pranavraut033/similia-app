// The colours of design/figma-plugin/code.js.
const light = {
  paper: '#F8F7F4', paperAlt: '#EFECE5', surface: '#FFFFFF', ink: '#16201D', inkMuted: '#4A5854',
  forest: '#1E4D3B', forestSoft: '#E6EFE9', onForest: '#FFFFFF', amber: '#9E500A', amberSoft: '#F6E7D6',
  rule: '#D4DAD5', danger: '#A62B2B', dangerSoft: '#FCEBEB',
};
export type Palette = typeof light;
export type Color = keyof Palette;
const dark: Palette = {
  paper: '#111614', paperAlt: '#1A211E', surface: '#1F2724', ink: '#EDF1EE', inkMuted: '#A9B7B1',
  forest: '#86C7A8', forestSoft: '#21382E', onForest: '#0C1A14', amber: '#F0A35C', amberSoft: '#3A2A18',
  rule: '#35413C', danger: '#FF9A92', dangerSoft: '#3D2222',
};
export const palettes = { light, dark };

export const fonts = {
  regular: 'InstrumentSans_400Regular',
  medium: 'InstrumentSans_500Medium',
  bold: 'InstrumentSans_700Bold',
} as const;

/** Milliseconds, from the mocks. Reanimated drops movement by itself when the phone asks for less of it. */
export const motion = { press: 100, fade: 150, enter: 180, move: 200 } as const;

export type ThemeChoice = 'system' | 'light' | 'dark';
