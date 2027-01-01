import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Keyboard, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

// KeyboardAvoidingView compares its place in its parent with the keyboard's place on the screen, which is
// wrong for anything below a header or in a split window. This measures both in the window.
let height = 0;
let rootHeight = 0;
const watchers = new Set<() => void>();
const set = (h: number) => {
  height = h;
  for (const w of [...watchers]) w();
};
Keyboard.addListener('keyboardDidShow', (e) => set(e.endCoordinates.height));
Keyboard.addListener('keyboardDidHide', () => set(0));
const watch = (w: () => void) => {
  watchers.add(w);
  return () => void watchers.delete(w);
};

/** The app's whole height, told by its outermost view. */
export const setRootHeight = (h: number): void => void (rootHeight = h);

/** From the bottom of the window to the top of the keyboard. 0 while there is none. */
export function useKeyboard(): number {
  const h = useSyncExternalStore(watch, () => height);
  const { bottom } = useSafeAreaInsets();
  return h ? h + bottom : 0;
}

/** Leaves free whatever part of it the keyboard covers. */
export function Avoid({ children, style, pointerEvents }: { children: ReactNode; style?: StyleProp<ViewStyle>; pointerEvents?: 'box-none' }) {
  const keyboard = useKeyboard();
  const view = useRef<React.ComponentRef<typeof View>>(null);
  const [covered, setCovered] = useState(0);
  const measure = useCallback(() => {
    if (!keyboard) return setCovered(0);
    view.current?.measureInWindow((_x, y, _w, h) => setCovered(Math.max(0, keyboard - (rootHeight - (y + h)))));
  }, [keyboard]);
  useEffect(measure, [measure]);
  return (
    <View ref={view} onLayout={measure} pointerEvents={pointerEvents} style={[style, { paddingBottom: covered }]}>
      {children}
    </View>
  );
}

// How far the buttons at the bottom of each open page reach up, so a message with Undo never lies on top of them.
const feet = new Map<object, number>();
const top = () => (feet.size ? Math.max(0, rootHeight - Math.min(...feet.values())) : 0);

/** From the bottom of the window to the top of the highest button bar. 0 while there is none. */
export const useFoot = (): number => useSyncExternalStore(watch, top);

export function Foot({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const view = useRef<React.ComponentRef<typeof View>>(null);
  const tell = (y: number) => {
    feet.set(view, y);
    for (const w of [...watchers]) w();
  };
  useEffect(() => () => {
    feet.delete(view);
    for (const w of [...watchers]) w();
  }, []);
  return <View ref={view} style={style} onLayout={() => view.current?.measureInWindow((_x, y, _w, h) => tell(h ? y : Infinity))}>{children}</View>;
}
