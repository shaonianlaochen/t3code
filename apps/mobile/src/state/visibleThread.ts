import { Atom } from "effect/reactivity";
import { AppState, Platform } from "react-native";

export const focusedThreadAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);
const interactiveAtom = Atom.make((get) => {
  let focused = true;
  const update = () => get.setSelf(focused && AppState.currentState === "active");
  const subscriptions = [AppState.addEventListener("change", update)];
  if (Platform.OS === "android") {
    subscriptions.push(
      AppState.addEventListener("blur", () => {
        focused = false;
        update();
      }),
      AppState.addEventListener("focus", () => {
        focused = true;
        update();
      }),
    );
  }
  get.addFinalizer(() => subscriptions.forEach((sub) => sub.remove()));
  return AppState.currentState === "active";
}).pipe(Atom.keepAlive);

export const visibleThreadAtom = Atom.make((get) =>
  get(interactiveAtom) ? get(focusedThreadAtom) : null,
);
