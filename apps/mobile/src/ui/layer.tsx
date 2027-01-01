import React, { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

// Sheets are drawn in the app's own window and not in a Modal, which is a second window: there the keyboard's
// size, the lock timer and messages about errors would not reach them.
let layers: readonly { id: number; node: ReactNode }[] = [];
let next = 1;
const watchers = new Set<() => void>();
const change = (to: typeof layers) => {
  layers = to;
  for (const w of [...watchers]) w();
};
const watch = (w: () => void) => {
  watchers.add(w);
  return () => void watchers.delete(w);
};
const useLayers = () => useSyncExternalStore(watch, () => layers);

/** Only yes or no: following the layers themselves would draw the page again for every letter typed in a sheet. */
export const useCovered = (): boolean => useSyncExternalStore(watch, () => layers.length > 0);

/** Draws its children above everything else, for as long as it is there. */
export function Layer({ children }: { children: ReactNode }) {
  const id = useRef(0);
  if (!id.current) id.current = next++;
  useLayoutEffect(() => {
    const mine = { id: id.current, node: children };
    change(layers.some((l) => l.id === mine.id) ? layers.map((l) => (l.id === mine.id ? mine : l)) : [...layers, mine]);
  }, [children]);
  useLayoutEffect(() => () => change(layers.filter((l) => l.id !== id.current)), []);
  return null;
}

export function Layers() {
  return <>{useLayers().map((l) => <View key={l.id} style={StyleSheet.absoluteFill}>{l.node}</View>)}</>;
}
