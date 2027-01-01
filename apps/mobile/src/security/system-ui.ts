// Android tells the app it is in the background even while its own permission question, file picker or share
// sheet is in front. Locking then would throw away what the person is in the middle of.
let open = 0;

export const systemUiOpen = (): boolean => open > 0;

export async function withSystemUi<T>(work: () => Promise<T>): Promise<T> {
  open++;
  try {
    return await work();
  } finally {
    // The app comes back to the front a moment after the answer.
    setTimeout(() => open--, 1500);
  }
}
