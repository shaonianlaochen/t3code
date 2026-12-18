// Independent bundles must not initialize a second protocol owner.
function unavailable(): never {
  throw new Error("T3 Connect is unavailable in this build.");
}
export {
  unavailable as createClerkBridge,
  unavailable as storage,
  unavailable as exposeClerkBridge,
};
