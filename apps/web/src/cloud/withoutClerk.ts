// Build alias for shared components that also render outside a signed-in account.
const signedOut = {
  isSignedIn: false,
  isLoaded: true,
  userId: null,
  getToken: async () => null,
};
const unavailable = { status: "error", session: null };
const readAuth = () => signedOut;
const readClerk = () => unavailable;
export { readAuth as useAuth, readClerk as useClerk };
export const UserButton = () => null;
export const passkeys = undefined;
export function ClerkProvider(): never {
  throw new Error("T3 Connect is unavailable in this build.");
}
