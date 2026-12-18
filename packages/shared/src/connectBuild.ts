// One source-level build choice for the server, Electron, Web and Metro. A distribution
// without Connect must ignore legacy runtime settings without treating them as a logout.
import distribution from "./distribution.json" with { type: "json" };
export const T3_CONNECT_INCLUDED: boolean = distribution.connect;
