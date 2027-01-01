// When the app was last used. A soft keyboard sends no touches, so typing reports itself.
let last = Date.now();
export const used = (): void => void (last = Date.now());
export const idleMs = (): number => Date.now() - last;
